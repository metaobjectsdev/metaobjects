// A dropped column or table beside an added one may be a rename nobody wrote down. Dropping it
// deletes its data, so `meta migrate` stops and prints the one line of metadata that keeps it:
// a `@renamedFrom` on the renamed item, naming the file to put it in. The line has to work
// exactly as printed, so everything here is read from the loaded model and the committed
// schema file, and nothing is offered when the item is not the project's to edit.

import { relative, sep } from "node:path";
import {
  ATTR_RENAMED_FROM,
  DEFAULT_DB_SCHEMA_POSTGRES,
  PACKAGE_SEPARATOR,
  RENAMED_FROM_KEY_NAME,
  ATTR_PREFIX,
  FIELD_ATTR_COLUMN,
  FIELD_ATTR_OBJECT_REF,
  SOURCE_ATTR_TABLE,
  formatOldName,
  isMetaObject,
  isWritableSource,
  oldNamesOf,
  presentNamePath,
  refTarget,
  type MetaData,
  type MetaObject,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import {
  columnRenameChoices, fullDropName, qualifiedDbName, suggestColumnRenames, suggestTableRenames, tableRenameChoices,
} from "@metaobjectsdev/migrate-ts/offline";
import type { AmbiguousChange, Change, ColumnDescriptor, ModelNames } from "@metaobjectsdev/migrate-ts/offline";

type DropColumn = Extract<Change, { kind: "drop-column" }>;
type DropTable = Extract<Change, { kind: "drop-table" }>;
type Drop = DropColumn | DropTable;

/** One `@renamedFrom` line to add to one item. */
export interface RenameEdit {
  /** `field`, `object` or `source`: what the item is called in the sentence. */
  itemType: string;
  /** The item's present full name. */
  item: string;
  /** Its old full name, when the committed schema file recorded one. */
  oldItem?: string;
  /** The file that declares the item, relative to the project root. */
  file: string;
  /** The line, as pasted into a JSON or a YAML model. */
  line: string;
}

/** A drop that may be a rename, with the line to add for each item it may have become. */
export interface ForgottenRename {
  /** `schema.table` or `schema.table.column`. */
  dropped: string;
  noun: "column" | "table";
  added: string[];
  edits: RenameEdit[];
  /** The `--allow` value that deletes this one and its data. */
  allow: string;
}

/** What the line is built from: the loaded model, and the project's own files. */
export interface RenameEditor {
  root: MetaRoot;
  /** The project's own metadata files, absolute (`Collection.ownFiles`). */
  ownFiles: readonly string[];
  /** What the printed path is relative to. */
  baseDir: string;
}

export function dropAllowToken(c: Drop): string {
  return `${c.kind}:${fullDropName(c)}`;
}

/** The file of an item, or undefined when it is not in one of the project's own files. */
function fileOf(node: MetaData, ed: RenameEditor): string | undefined {
  const declared = "files" in node.source ? node.source.files[0] : undefined;
  if (declared === undefined) return undefined;
  const tail = declared.split("/").join(sep);
  const matches = ed.ownFiles.filter((f) => f === tail || f.endsWith(`${sep}${tail}`));
  return matches.length === 0 ? undefined : matches.map((f) => relative(ed.baseDir, f) || f).join(" or ");
}

/** The whole `@renamedFrom` map of `node` with `old` added under `key`, as one line. */
function editFor(
  node: MetaData, itemType: string, key: string, old: string, oldItem: string | undefined, ed: RenameEditor,
): RenameEdit | undefined {
  const file = fileOf(node, ed);
  if (file === undefined) return undefined;
  // ADR-0039: own read, the map belongs to the node it is written on and is never inherited.
  const written = node.ownAttr(ATTR_RENAMED_FROM);
  const map: Record<string, unknown> =
    typeof written === "object" && written !== null && !Array.isArray(written) ? { ...written } : {};
  const listed = map[key];
  map[key] = typeof listed === "string" && listed.trim() !== "" ? `${old}, ${listed}` : old;
  const entries = Object.entries(map).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(", ");
  return {
    itemType,
    item: presentNamePath(node).join("."),
    ...(oldItem !== undefined ? { oldItem } : {}),
    file,
    line: `"${ATTR_PREFIX}${ATTR_RENAMED_FROM}": { ${entries} }`,
  };
}

/** `pkg::Object.a.b` as its object and the path under it. */
function splitOrigin(origin: string): { object: string; path: string[] } {
  const at = origin.lastIndexOf(PACKAGE_SEPARATOR);
  const [bare, ...path] = origin.slice(at < 0 ? 0 : at + PACKAGE_SEPARATOR.length).split(".");
  return { object: `${at < 0 ? "" : origin.slice(0, at + PACKAGE_SEPARATOR.length)}${bare}`, path };
}

/** The names `object` has or had, and the one it is getting back from the same plan. */
function knownNames(object: MetaObject, renamedFrom: string | undefined): Set<string> {
  return new Set([
    object.resolutionKey(),
    ...oldNamesOf(object, RENAMED_FROM_KEY_NAME).map((n) => n[n.length - 1]!),
    ...(renamedFrom !== undefined ? [renamedFrom] : []),
  ]);
}

/** The lines that say `dropped` became `added`. Empty when the item cannot be edited here. */
function columnEdits(
  dropped: { schema?: string | undefined; table: string; column: string; origin?: string | undefined },
  added: ColumnDescriptor,
  ed: RenameEditor,
  objectWas?: string,
): RenameEdit[] {
  if (added.origin === undefined) return [];
  const now = splitOrigin(added.origin);
  const object = ed.root.objects().find((o) => o.resolutionKey() === now.object);
  const outer = object?.fields().find((f) => f.name === now.path[0]);
  if (object === undefined || outer === undefined) return [];
  const target = now.path.length > 1 ? refTarget(outer, FIELD_ATTR_OBJECT_REF) : undefined;
  const inner = target !== undefined && isMetaObject(target) ? target.fields().find((f) => f.name === now.path[1]) : undefined;
  const nodes: MetaData[] = inner === undefined ? [outer] : [outer, inner];
  if (nodes.length !== now.path.length) return [];

  const was = dropped.origin === undefined ? undefined : splitOrigin(dropped.origin);
  if (was !== undefined && was.path.length === nodes.length && knownNames(object, objectWas).has(was.object)) {
    const holders = [object, target];
    const renamed = nodes.flatMap((node, i) => (was.path[i] === now.path[i] ? [] : [{ node, old: was.path[i]!, holder: holders[i]! }]));
    // An old name some field still uses says nothing about this column, and the loader refuses it.
    const free = renamed.every(({ old, holder }) => !isMetaObject(holder) || !holder.fields().some((f) => f.name === old));
    if (renamed.length > 0 && free) {
      const edits = renamed.map(({ node, old, holder }) => {
        // The name is written in terms of the object that declares the field, which for an
        // inherited one is the base, not the object whose table this is.
        const owner = node.parent !== undefined && node.parent !== holder
          ? presentNamePath(node.parent).join(".")
          : holder === object ? was.object : presentNamePath(holder).join(".");
        const oldName = formatOldName([owner, old]);
        return editFor(node, "field", RENAMED_FROM_KEY_NAME, oldName, oldName, ed);
      });
      return edits.some((e) => e === undefined) ? [] : edits.flatMap((e) => e ?? []);
    }
  }
  const edit = editFor(nodes[nodes.length - 1]!, "field", FIELD_ATTR_COLUMN,
    formatOldName([dropped.schema ?? DEFAULT_DB_SCHEMA_POSTGRES, dropped.table, dropped.column]), undefined, ed);
  return edit === undefined ? [] : [edit];
}

function tableEdits(
  dropped: { schema?: string | undefined; table: string; origin?: string | undefined },
  addedOrigin: string | undefined,
  ed: RenameEditor,
): RenameEdit[] {
  const objects = ed.root.objects();
  const object = objects.find((o) => o.resolutionKey() === addedOrigin);
  if (object === undefined) return [];
  const old = dropped.origin;
  if (old !== undefined && !objects.some((o) => o.resolutionKey() === old)) {
    const name = formatOldName([old]);
    const edit = editFor(object, "object", RENAMED_FROM_KEY_NAME, name, name, ed);
    return edit === undefined ? [] : [edit];
  }
  const source = object.children().find(isWritableSource);
  if (source === undefined || source.parent !== object) return [];
  const edit = editFor(source, "source", SOURCE_ATTR_TABLE,
    formatOldName([dropped.schema ?? DEFAULT_DB_SCHEMA_POSTGRES, dropped.table]), undefined, ed);
  // A source is usually unnamed, so the sentence names the object that holds it.
  return edit === undefined ? [] : [{ ...edit, item: object.resolutionKey() }];
}

/** What the drop in `changes` may have been renamed to, or undefined when nothing can be offered. */
export function forgottenRename(
  c: Change, changes: readonly Change[], names: ModelNames, ed: RenameEditor,
): ForgottenRename | undefined {
  if (c.kind === "drop-column") {
    const certain = suggestColumnRenames(changes)
      .filter((r) => r.from === c.column && r.table === c.table && r.schema === c.schema).map((r) => r.to);
    const choices = certain.length > 0 ? undefined : columnRenameChoices(changes, c.table, c.schema, names);
    const to = choices?.dropped.includes(c.column) === true ? choices.added.map((a) => a.name) : certain;
    const added = changes.flatMap((x) =>
      x.kind === "add-column" && x.table === c.table && x.schema === c.schema && to.includes(x.column.name) ? [x.column] : []);
    const edits = added.flatMap((a) =>
      columnEdits({ schema: c.schema, table: c.table, column: c.column, origin: c.restore?.origin }, a, ed));
    if (edits.length === 0) return undefined;
    const table = qualifiedDbName({ name: c.table, schema: c.schema });
    return {
      dropped: fullDropName(c), noun: "column", added: added.map((a) => `${table}.${a.name}`), edits, allow: dropAllowToken(c),
    };
  }
  if (c.kind === "drop-table") {
    const certain = suggestTableRenames(changes, names).find((r) => r.from === c.table && r.schema === c.schema);
    const choices = certain !== undefined ? undefined : tableRenameChoices(changes, c.schema, names);
    const to = certain !== undefined ? [certain.to]
      : choices?.dropped.includes(c.table) === true ? choices.added.map((a) => a.name) : [];
    const added = changes.flatMap((x) =>
      x.kind === "create-table" && x.table.schema === c.schema && to.includes(x.table.name) ? [x.table] : []);
    const edits = added.flatMap((t) => {
      const own = tableEdits({ schema: c.schema, table: c.table, origin: c.restore?.origin }, t.origin, ed);
      if (own.length === 0) return [];
      // The columns that were renamed with the table, so one more run is enough.
      return [...own, ...(certain?.columnRenames ?? []).flatMap((r) => {
        const column = t.columns.find((x) => x.name === r.to);
        const before = c.restore?.columns.find((x) => x.name === r.from);
        return column === undefined ? [] : columnEdits(
          { schema: c.schema, table: c.table, column: r.from, origin: before?.origin }, column, ed, c.restore?.origin);
      })];
    });
    if (edits.length === 0) return undefined;
    return { dropped: fullDropName(c), noun: "table", added: added.map((t) => qualifiedDbName(t)), edits, allow: dropAllowToken(c) };
  }
  return undefined;
}

/** True when `c` goes away with the rename: an index or constraint of what is renamed. */
export function followsRename(c: Change, renames: readonly ForgottenRename[]): boolean {
  if (c.kind !== "drop-index" && c.kind !== "drop-fk" && c.kind !== "drop-check") return false;
  const table = qualifiedDbName({ name: c.table, schema: c.schema });
  const columns = renames.flatMap((r) =>
    r.noun === "column" && r.dropped.startsWith(`${table}.`) ? [r.dropped.slice(table.length + 1)] : []);
  if (columns.length === 0 || c.restore === undefined) return false;
  if (c.kind === "drop-check") {
    const words: readonly string[] = c.restore.expression.match(/\w+/g) ?? [];
    return columns.some((name) => words.includes(name));
  }
  return c.restore.columns.some((name) => columns.includes(name));
}

/** The text a person or an agent acts on: what would be lost, the line that keeps it, the flag that does not. */
export function forgottenRenameText(renames: readonly ForgottenRename[]): string {
  const lines = renames.map((r) => `${r.dropped} would be dropped and ${r.added.join(", ")} added.`);
  lines.push("Nothing was written.", "");
  // One field can write several columns, and one base field a column in several tables.
  const said = new Set<string>();
  for (const r of renames) {
    for (const e of r.edits) {
      const what = e.itemType === "source" ? `source of ${e.item}` : `${e.itemType} ${e.item}`;
      const newName = e.itemType === "field" ? e.item.split(".").pop()! : e.item;
      const text = [
        e.oldItem !== undefined
          ? `If the ${e.itemType} ${e.oldItem} was renamed to ${newName}, add this`
          : `If the ${r.noun} ${r.dropped} now belongs to the ${what}, add this`,
        `to that ${e.itemType} in ${e.file} and run the same command again:`,
        "",
        `    ${e.line}`,
        "",
      ].join("\n");
      if (!said.has(text)) lines.push(text);
      said.add(text);
    }
  }
  const nouns = new Set(renames.map((r) => r.noun));
  lines.push(`If the ${[...nouns].join(" or ")} and its data should be deleted:`, "");
  for (const r of renames) lines.push(`    --allow ${r.allow}`);
  return lines.join("\n");
}

/**
 * The answer to a possible rename the diff asks about. With `--on-ambiguous` it is that answer.
 * Without it the pair is planned as a drop and an add and remembered, so the run can stop
 * afterwards and report every one of them at once; `unresolved` finds their drops in the plan.
 * A blanket `--allow drop-column` does not settle one, because it would delete data that a
 * rename keeps; naming the column does.
 */
export function ambiguousRenames(answer: "rename" | "drop-add" | "abort", allowed: { dropColumnNames?: readonly string[]; dropTableNames?: readonly string[] }) {
  const asked: AmbiguousChange[] = [];
  return {
    onAmbiguous: async (a: AmbiguousChange): Promise<"rename" | "drop+add"> => {
      if (answer === "rename") return "rename";
      if (answer === "abort") asked.push(a);
      return "drop+add";
    },
    unresolved: (changes: readonly Change[]): Drop[] => changes.filter((c): c is Drop => {
      if (c.kind !== "drop-column" && c.kind !== "drop-table") return false;
      const named = c.kind === "drop-column" ? allowed.dropColumnNames : allowed.dropTableNames;
      if (named?.includes(fullDropName(c)) === true) return false;
      return asked.some((a) => a.schema === c.schema && (a.kind === "possible-column-rename"
        ? c.kind === "drop-column" && a.table === c.table && a.from.name === c.column
        : c.kind === "drop-table" && a.from.name === c.table));
    }),
  };
}
