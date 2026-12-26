// Shared destructive-change-permission parsing + change description, used by
// both `meta migrate` and `meta verify --db`. Keeping a single copy avoids the
// two commands drifting on which `--allow` tokens exist or how a change reads.

import {
  allowOptionFor, columnRenameChoices, columnRenameDecl, describeRenameChoices, describeSqlType, formatRenameFlags,
  isViewRecreateOnly, renameConditionText, renameShapeNote, suggestColumnRenames, suggestTableRenames,
  tableRenameChoices, tableRenameDecls, viewsNamingRenamedColumns,
} from "@metaobjectsdev/migrate-ts/offline";
import type { AllowOptions, Change, ModelNames, RenameChoices, ViewChangeReason } from "@metaobjectsdev/migrate-ts/offline";
import type { AmbiguousEntry, BlockedEntry } from "./output.js";

// Map CLI allow tokens → migrate-ts AllowOptions field names.
// Exported (not just module-local) so allow-tokens-pinned.test.ts can pin its
// key set against ALLOW_TOKENS (args.ts). ALLOW_TOKENS is the *validator* —
// this map is what actually *grants* the permission; a token present in
// ALLOW_TOKENS but missing here would pass validation and silently grant
// nothing, on a destructive operation.
export const ALLOW_TOKEN_MAP: Record<string, keyof AllowOptions> = {
  "drop-column": "dropColumn",
  "drop-table": "dropTable",
  "type-change": "typeChange",
  "drop-index": "dropIndex",
  "drop-fk": "dropFk",
  // drop-check gates CHECK evolution (an evolved `field.enum @values` is a
  // drop+add pair); it existed in AllowOptions but had no CLI token, so the
  // permission was impossible to grant from `--allow`.
  "drop-check": "dropCheck",
  // drop-view gates a REAL view removal (the diff's internal drop/create
  // recreate pair around a column change is not gated).
  "drop-view": "dropView",
  // Gates DROP VIEW ... CASCADE. Additional to drop-view, never implied by it.
  "drop-view-cascade": "dropViewCascade",
  // Gates dropping a column a view this tool does not own still reads.
  "drop-column-read-by-view": "dropColumnReadByView",
  // Gates overwriting an unfingerprinted (hand-written or pre-fingerprint) view.
  "adopt-view": "adoptView",
  "nullable-to-not-null": "nullableToNotNull",
  // Gates dropping a live Postgres auto-sequence default (a legacy `serial`/
  // `bigserial` PK's `nextval(...)`) when the metadata declares no
  // @generation at all — ambiguous between "never declared it" and
  // "deliberately removing auto-increment", so migrate refuses without it.
  "drop-identity-default": "dropIdentityDefault",
  // Gates dropping an object the committed snapshot never contained (#313). Read by
  // migrate's generation-time provenance guard, not by diff()'s status pass — see
  // AllowOptions.dropUnmanaged for why it still belongs in that shape.
  "drop-unmanaged": "dropUnmanaged",
  // Gates clearing a live table/column comment the metadata does not declare (shadow path only).
  "drop-comment": "dropComment",
};

/** Translate parsed `--allow` tokens into the migrate-ts `AllowOptions` shape. */
export function tokensToAllowOptions(tokens: string[]): AllowOptions {
  const opts: AllowOptions = {};
  for (const tok of tokens) {
    const field = ALLOW_TOKEN_MAP[tok];
    if (field !== undefined) {
      opts[field] = true;
    }
  }
  return opts;
}

/**
 * One-line, human-readable detail for a single change (table/column/index/fk/
 * view). This is the shared core: `migrate` prints it as-is; `verify` prefixes
 * a +/-/~ glyph and a noun (`table`/`column`/…) on top.
 */
export function describeChange(c: Change): string {
  switch (c.kind) {
    case "create-table": return c.table.name;
    case "drop-table": return c.table;
    case "rename-table": return `${c.from} → ${c.to}`;
    case "rename-constraints":
      return `${c.table} ${[...(c.constraintRenames ?? []), ...(c.indexRenames ?? [])].map((r) => `${r.from} → ${r.to}`).join(", ")}`;
    case "add-column": return `${c.table}.${c.column.name}`;
    case "drop-column":
      return c.readBy === undefined || c.readBy.length === 0
        ? `${c.table}.${c.column}`
        : `${c.table}.${c.column} (read by view ${c.readBy.join(", ")})`;
    case "rename-column": return `${c.table}.${c.from} → ${c.table}.${c.to}`;
    case "change-column-type": {
      // A type change carries its column's default change, so the default is reported here.
      const from = c.fromDefault?.value ?? "none";
      const to = c.toDefault?.value ?? "none";
      const dflt = from === to && c.fromDefault?.kind === c.toDefault?.kind ? "" : `, default ${from} → ${to}`;
      return `${c.table}.${c.column} (${describeSqlType(c.from)} → ${describeSqlType(c.to)}${dflt})`;
    }
    case "change-column-nullable": return `${c.table}.${c.column} (${c.from ? "NULL" : "NOT NULL"} → ${c.to ? "NULL" : "NOT NULL"})`;
    case "change-column-default": return `${c.table}.${c.column}`;
    case "change-column-identity": return `${c.table}.${c.column} (identity ${c.from ?? "none"} → ${c.to ?? "none"})`;
    case "change-comment": return `${c.column !== undefined ? `${c.table}.${c.column}` : c.table} (comment)`;
    case "alter-sequence": return `${c.table}.${c.column} (sequence ${c.sequence}: `
      + [
        ...(c.toStart !== undefined ? [`start ${c.fromStart} → ${c.toStart}`] : []),
        ...(c.toName !== undefined ? [`rename → ${c.toName}`] : []),
      ].join(", ") + ")";
    case "add-index": return `${c.table} idx ${c.index.name}`;
    case "drop-index": return `${c.table} idx ${c.index}`;
    case "add-fk": return `${c.table} fk ${c.fk.name}`;
    case "drop-fk": return `${c.table} fk ${c.fk}`;
    case "add-check": return `${c.table} check ${c.check.name} (${c.check.expression})`;
    case "drop-check":
      return c.restore !== undefined
        ? `${c.table} check ${c.check} (${c.restore.expression})`
        : `${c.table} check ${c.check}`;
    case "create-view": return withViewReason(c.view.name, c.reason);
    case "replace-view": return withViewReason(c.view.name, c.reason);
    case "drop-view": return withViewReason(c.view, c.reason);
  }
  // Exhaustive: a new Change kind fails to compile here rather than printing a JSON dump
  // of the change object to a person (which is what a blocked drop-check used to do).
  const unhandled: never = c;
  return unhandled;
}

/**
 * A view's name plus WHY the diff planned its change. A bare name was all a view change
 * ever printed, so a view whose definition matched the metadata — dropped and recreated only
 * because the migration alters a table it reads — read exactly like one that differed (D3).
 */
function withViewReason(name: string, reason: ViewChangeReason | undefined): string {
  return reason === undefined ? name : `${name} (${viewReasonText(reason)})`;
}

const STAR_HINT =
  "the view selects `*`, which Postgres expanded when the view was created, so a table it reads may have gained " +
  "columns since; to clear the drift, list the view's columns explicitly, or drop and recreate the view by hand " +
  "(offline meta migrate plans nothing for it; meta migrate --from-db compares through the shadow database and " +
  "can plan a replace, or a drop and create, so review that plan before --apply)";

function viewReasonText(r: ViewChangeReason): string {
  switch (r.kind) {
    case "missing": return "declared by the metadata, not in the database";
    case "undeclared": return "in the database, declared by no metadata object";
    case "definition": {
      const what = r.compared === "fingerprint"
        ? "definition differs: the database view's fingerprint does not match the metadata's"
        : r.firstDifference !== undefined
          ? `definition text differs: metadata «${r.firstDifference.expected}» vs database «${r.firstDifference.actual}»`
          : "definition text differs";
      const cause = r.starExpansion === true ? `; ${STAR_HINT}` : "";
      return `${recreatedAround(what, r.tables)}${cause}`;
    }
    case "unfingerprinted":
      return recreatedAround(
        "the database view carries no MetaObjects fingerprint, so its definition cannot be compared",
        r.tables,
      );
    case "unchanged":
      return `definition matches the metadata; recreated because the migration alters ${tableList(r.tables)}`;
  }
}

function recreatedAround(what: string, tables: readonly string[] | undefined): string {
  return tables === undefined ? what : `${what}; recreated around the change to ${tableList(tables)}`;
}

function tableList(tables: readonly string[]): string {
  return `${tables.length === 1 ? "table" : "tables"} ${tables.join(", ")}`;
}

/**
 * One line naming the views a migration drops and recreates only because it alters a table
 * they read. Their declared definitions are unchanged, and the migration needs the pair, but
 * without this line the DROP VIEW / CREATE VIEW in the SQL reads like a view change (D3).
 */
export function viewRecreateNote(changes: readonly Change[]): string | undefined {
  // A view whose body still names a column this migration renames does NOT match the change,
  // whatever its fingerprint says: an `@sql` body is compared with itself. The advisory
  // `viewsNamingRenamedColumns` reports it; this line must not vouch for it.
  const stale = new Set(viewsNamingRenamedColumns(changes).flatMap((a) =>
    a.kind === "view-names-renamed-column" ? [a.view] : []));
  const views = changes.flatMap((c) =>
    c.kind === "create-view" && isViewRecreateOnly(c) && !stale.has(c.view.name) ? [c.view.name] : []);
  if (views.length === 0) return undefined;
  return `${views.length} view(s) keep their declared definition and are recreated only because the migration ` +
    `alters a table they read: ${views.join(", ")}`;
}

/** The `--allow` token that unblocks `c`. migrate-ts picks the permission by what blocked the
 *  change (a type change can be blocked by the auto-sequence default it carries), so this only
 *  maps that permission back to its CLI token. */
export function allowFlagFor(c: Change): string {
  const option = allowOptionFor(c);
  const token = Object.keys(ALLOW_TOKEN_MAP).find((t) => ALLOW_TOKEN_MAP[t] === option);
  return token ?? c.kind;
}

const flagForm = (schema: string | undefined, table?: string): string => {
  const names = { ...(schema !== undefined ? { schema } : {}), from: "<old>", to: "<new>" };
  return formatRenameFlags([table === undefined ? { kind: "table", ...names } : { kind: "column", table, ...names }]);
};

/** The columns of one table that the author has to pair, with the flag form to fill in. */
export function columnChoicesText(table: string, schema: string | undefined, choices: RenameChoices): string {
  return describeRenameChoices("column", choices, `Re-run with ${flagForm(schema, table)}`);
}

/** The tables of one schema that the author has to pair, with the flag form to fill in. */
export function tableChoicesText(schema: string | undefined, choices: RenameChoices): string {
  return describeRenameChoices("table", choices, `Re-run with ${flagForm(schema)}`);
}

/** What goes next to a table rename command: its reshaped columns and the ones left to pair. */
export function tableRenameNote(
  table: string,
  schema: string | undefined,
  columnRenames: readonly { from: string; to: string; shapeChange?: string }[],
  unpairedColumns: RenameChoices | undefined,
): string | undefined {
  const shape = renameShapeNote(table, columnRenames);
  const notes = [
    shape !== undefined ? `(${shape})` : undefined,
    unpairedColumns !== undefined
      ? describeRenameChoices("column", unpairedColumns, `Add ${flagForm(schema, table)} for each renamed column`)
      : undefined,
  ].filter((n) => n !== undefined);
  return notes.length > 0 ? notes.join(" ") : undefined;
}

/**
 * One reportable entry per blocked change. `changes` is the whole diff the blocked ones came
 * from: a blocked drop-column next to an add-column in the same table, or a blocked
 * drop-table next to a create-table in the same schema, may be a rename — and
 * `--allow drop-column` / `--allow drop-table` would delete its data. That entry carries the
 * declared-rename flag(s) when structure makes the pair certain, and the names to choose
 * between when it does not. Every renderer prints either one FIRST.
 */
export function blockedEntriesFor(
  blocked: readonly Change[],
  changes: readonly Change[],
  names: ModelNames = {},
): BlockedEntry[] {
  const columnRenames = suggestColumnRenames(changes);
  const tableRenames = suggestTableRenames(changes, names);
  return blocked.map((c) => {
    const entry: BlockedEntry = { kind: c.kind, description: describeChange(c), allowFlag: allowFlagFor(c) };
    if (c.kind === "drop-column") {
      const r = columnRenames.find((x) => x.from === c.column && x.table === c.table && x.schema === c.schema);
      if (r === undefined) {
        const choices = columnRenameChoices(changes, c.table, c.schema, names);
        if (!choices?.dropped.includes(c.column)) return entry;
        return { ...entry, renameChoices: columnChoicesText(c.table, c.schema, choices) };
      }
      const decl = columnRenameDecl(r);
      const note = renameShapeNote(r.table, [r]);
      return {
        ...entry,
        renameFlag: formatRenameFlags([decl]),
        renameCondition: renameConditionText([decl]),
        renameTo: `${r.table}.${r.to}`,
        ...(note !== undefined ? { renameNote: `(${note})` } : {}),
      };
    }
    if (c.kind === "drop-table") {
      const r = tableRenames.find((x) => x.from === c.table && x.schema === c.schema);
      if (r === undefined) {
        const choices = tableRenameChoices(changes, c.schema, names);
        if (!choices?.dropped.includes(c.table)) return entry;
        return { ...entry, renameChoices: tableChoicesText(c.schema, choices) };
      }
      const decls = tableRenameDecls(r);
      const note = tableRenameNote(r.to, r.schema, r.columnRenames, r.unpairedColumns);
      return {
        ...entry,
        renameFlag: formatRenameFlags(decls),
        renameCondition: renameConditionText(decls),
        renameTo: r.to,
        ...(note !== undefined ? { renameNote: note } : {}),
      };
    }
    return entry;
  });
}

/**
 * The hint for one blocked entry, as the lines a renderer prints in order. A drop that may be
 * a rename leads with the rename and names `--allow drop-column`/`--allow drop-table` as what
 * deletes the data; every other entry is the one-line `--allow` hint.
 */
export function blockedHintLines(e: BlockedEntry): string[] {
  const table = e.kind === "drop-table";
  const subject = table ? `table ${e.description}` : e.description;
  const deletes = `  (--allow ${e.allowFlag} instead DELETES ${subject} and all its data)`;
  if (e.renameChoices !== undefined) return [`${subject} is dropped. ${e.renameChoices}`, deletes];
  if (e.renameFlag === undefined) {
    return [`blocked '${e.kind}' on ${e.description} (allow with --allow ${e.allowFlag})`];
  }
  const other = table
    ? `table ${e.renameTo ?? "a table"} is created`
    : `${e.renameTo ?? "a column"} is added in the same table`;
  const cond = e.renameCondition ?? (e.renameTo !== undefined ? `if ${e.description} became ${e.renameTo}` : "if this was a rename");
  const leadCond = `${cond[0]!.toUpperCase()}${cond.slice(1)}`;
  const note = e.renameNote !== undefined ? ` ${e.renameNote}` : "";
  return [
    `${subject} is dropped and ${other}. ${leadCond}, re-run with ${e.renameFlag}${note}`,
    deletes,
  ];
}

/**
 * The hint for one ambiguous rename entry: the working rename flag, or the names the author
 * chooses between, before the data-deleting option.
 */
export function ambiguousHintLines(a: AmbiguousEntry): string[] {
  if (a.renameFlag === undefined && a.renameChoices === undefined) {
    return [`${a.kind}  ${a.description}  (${a.hint})`];
  }
  const note = a.renameNote !== undefined ? ` ${a.renameNote}` : "";
  const dropAllow = a.dropAllowFlag ?? (a.kind === "possible-table-rename" ? "drop-table" : "drop-column");
  const orOnAmbiguous = a.allowOnAmbiguousRename === false ? "" : " (or --on-ambiguous rename)";
  const cond = a.renameCondition ?? "if this was a rename";
  return [
    `${a.kind}  ${a.description}`,
    a.renameChoices !== undefined
      ? `  ${a.renameChoices}`
      : `  ${cond}: re-run with ${a.renameFlag}${orOnAmbiguous}${note}`,
    `  drop and add (deletes data): --on-ambiguous drop-add --allow ${dropAllow}`,
  ];
}
