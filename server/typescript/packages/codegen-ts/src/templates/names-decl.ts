/**
 * §A1/§A2 — `<Entity>Names`: the physical database names for one object, as constants a
 * hand-written consumer references instead of a string literal.
 *
 * Shape copied from the FR-009 filter allowlist, which is the same problem (a per-entity
 * name artifact) already solved in all five ports. Deliberately NOT folded into the entity
 * descriptor: four of five ports have no descriptor to extend, and merging in TypeScript
 * alone would make TS the odd port out on the axis this project protects hardest.
 *
 * An artifact whose object EXTENDS another one that has an artifact of its own spreads it
 * rather than restating what it inherits — "extend from the parent, do not redo all the
 * names". Two shapes, decided structurally:
 *
 *   - the object declares its OWN source: spread only the super's `fields`, because the
 *     physical name, kind, schema and read-only-ness are this object's own. Spreading the
 *     whole super here would leak its `schema` onto a child that declares none.
 *   - the object INHERITS its source (a TPH subtype sharing its base's single table):
 *     spread the WHOLE super, so the table name is stated once, on the base.
 */
import type { ColumnNamingStrategy, MetaObject } from "@metaobjectsdev/metadata";
import { GENERATED_HEADER, NAMES_EDIT_NOTE } from "../constants.js";
import { PHYSICAL_NAME_ATTR_BY_KIND, primaryRdbSource } from "@metaobjectsdev/metadata";
import {
  resolveObjectNames, resolveSuperFragmentNames,
  type FieldNames, type KeyNames, type ObjectNames, type SourceNames,
} from "../names.js";
import { TsWriter } from "../writer/ts-writer.js";

/** The JSDoc on a flattened field's own `column`, which names no column of the table. */
export const FLATTENED_COLUMN_DEPRECATION =
  "/** @deprecated a flattened field has no column of its own; use members.<member>.column */";

/** The physical-name alias keys, in the metamodel's own order. */
const PHYSICAL_NAME_ALIASES = [...PHYSICAL_NAME_ATTR_BY_KIND.values()] as const;

/** What each of the object's two names is for, written above it in every names file. */
const SHORT_NAME_DOC = "/** Short name: unique inside its package; what the object manager takes. */";
const FULL_NAME_DOC =
  "/** Full name: package and name, unique in the whole model; what timers, logs and loader lookups take. */";

export interface NamesDeclOpts {
  readonly strategy?: ColumnNamingStrategy | undefined;
  /**
   * Module specifier for the super's names module (e.g. `"./BaseEntity.names"`), when this
   * artifact extends one. Computed by the CALLER, which is the only place that knows the
   * project's output layout and extension style. Omitted ⇒ the flat shape: every inherited
   * column restated, which is what an ejected reference template that has not been updated
   * still produces. Correct, just not deduplicated.
   */
  readonly superSpecifier?: string | undefined;
  /**
   * Render the FRAGMENT form — an abstract base that a sourced object extends, carrying
   * columns and no physical name. See `resolveSuperFragmentNames`.
   */
  readonly fragment?: boolean | undefined;
  /**
   * Render the form for an object stored in no table (a value object, a report with no view):
   * its type, its two names and its field names, and no source, column, identity or index.
   * Opt-in, because a caller that passes neither flag relies on `""` meaning "this object
   * takes no part in the database" (#248).
   */
  readonly logical?: boolean | undefined;
}

/** Back-compat: the second argument was the naming strategy, and an ejected copy still passes it. */
function normalize(opts?: ColumnNamingStrategy | NamesDeclOpts): NamesDeclOpts {
  return typeof opts === "string" || opts === undefined ? { strategy: opts } : opts;
}

export function renderNamesDecl(
  obj: MetaObject,
  opts?: ColumnNamingStrategy | NamesDeclOpts,
): string {
  const w = new TsWriter();
  return writeNamesDecl(w, obj, opts) ? w.toString() : "";
}

/**
 * Write `<Entity>Names` into `w`, header included. False, with nothing written, when the
 * object takes no part in the database (no primary source, #248) and the caller did not ask
 * for the `logical` form.
 */
export function writeNamesDecl(
  w: TsWriter,
  obj: MetaObject,
  opts?: ColumnNamingStrategy | NamesDeclOpts,
): boolean {
  const o = normalize(opts);
  if (o.logical === true) {
    writeLogicalNames(w, obj);
    return true;
  }
  // `fragment` says "this is an ANCESTOR render" — emit even though the walk reached this
  // object by climbing rather than by matching. It does NOT say which shape to render, and
  // it must not: a caller that hardcodes `true` is correct for an abstract base with
  // columns and no table, and wrong for the other ancestor this walk reaches — a TPH BASE
  // under `meta gen --entities <Subtype>`, which owns the shared table. Rendered as a
  // fragment it emits no source at all while the subtype still spreads it.
  //
  // Derived HERE rather than at the call site because the call sites are plural and one of
  // them is EJECTED: `src/reference/names.ts` is copied into an adopter's repo by
  // `meta init` and thereafter owned by them. Deciding it in the engine makes every copy
  // already on disk correct without an edit, and leaves no caller able to get it wrong.
  const n: ObjectNames | undefined = o.fragment === true && primaryRdbSource(obj) === undefined
    ? resolveSuperFragmentNames(obj, o.strategy)
    : resolveObjectNames(obj, o.strategy);
  if (n === undefined) return false;

  w.header(`// ${GENERATED_HEADER} — ${NAMES_EDIT_NOTE}`, `// Source metadata: ${obj.name}`);
  const superSym = n.superNames === undefined || o.superSpecifier === undefined
    ? undefined
    : w.use(`${n.superNames.name}Names`, o.superSpecifier);

  const q = (v: string): string => JSON.stringify(v);
  // A key is emitted bare only when it is a valid identifier. Field names always are;
  // an index name is author-chosen and routinely is not (`uq_cust_email` is, `2fa-idx`
  // is not), so quoting is decided per key rather than per collection — an unquoted
  // non-identifier key is a file that does not parse.
  const key = (k: string): string => (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? k : q(k));

  /**
   * One `name`-keyed collection — `fields`, `identities`, `indexes`, `sources`.
   *
   * With a super to spread, only what THIS object declares is emitted and the rest is
   * reached through the parent's artifact, so a physical name is stated once. Without one,
   * every member must be here: a consumer looks a column up by field name and an inherited
   * miss falls back to a literal, which is the defect the artifact exists to remove.
   *
   * The collection key is always emitted, even when empty, because a child spreads
   * `...Super.identities` unconditionally.
   */
  const collection = (label: string, spread: boolean, rows: Readonly<Record<string, unknown>>, row: (k: string, v: never) => void): void => {
    const keys = Object.keys(rows).sort();
    if (!spread && keys.length === 0) {
      w.line(`${label}: {},`);
      return;
    }
    w.block(`${label}: {`, () => {
      if (spread) w.line(`...${superSym}.${label},`);
      for (const k of keys) row(k, rows[k] as never);
    }, "},");
  };
  const ownOrAll = <T>(all: Readonly<Record<string, T>>, own: Readonly<Record<string, T>>): Readonly<Record<string, T>> =>
    superSym === undefined ? all : own;

  // `type` and `subType` on every entry, because the artifact mirrors the metadata tree
  // and because on these two collections the subType is the only thing that says whether
  // an index is unique — ADR-0040 put that in the type rather than in an attribute.
  const keyRow = (k: string, v: KeyNames): void => {
    w.line(`${key(k)}: { type: ${q(v.type)}, subType: ${q(v.subType)}, name: ${q(v.name)}` +
      (v.index === undefined ? " }," : `, index: ${q(v.index)} },`));
  };

  /** One source, under its role. The physical name sits under the alias for its `@kind`. */
  const sourceRow = (role: string, src: SourceNames): void => {
    const parts = [`type: ${q(src.type)}`, `subType: ${q(src.subType)}`, `kind: ${q(src.kind)}`];
    if (src.schema !== undefined) parts.push(`schema: ${q(src.schema)}`);
    for (const alias of PHYSICAL_NAME_ALIASES) {
      const v = src[alias as keyof SourceNames];
      if (typeof v === "string") parts.push(`${alias}: ${q(v)}`);
    }
    w.line(`${key(role)}: { ${parts.join(", ")} },`);
  };

  const fieldRow = (k: string, f: FieldNames): void => {
    if (f.members === undefined) {
      w.line(`${key(k)}: { name: ${q(f.name)}, column: ${q(f.column)} },`);
      return;
    }
    // A flattened value object: no column of its own, one per member of the value object.
    const members = Object.keys(f.members).sort()
      .map((m) => `${key(m)}: { name: ${q(f.members![m]!.name)}, column: ${q(f.members![m]!.column)} }`)
      .join(", ");
    w.block(`${key(k)}: {`, () => {
      w.line(`name: ${q(f.name)},`);
      w.line(`members: { ${members} },`);
    }, "},");
  };

  w.blank();
  w.block(`export const ${obj.name}Names = {`, () => {
    // The object's own identity. `name` is the METAMODEL name — it held the physical name
    // until 0.25.0, and that key changing meaning without changing shape is the one thing
    // here a hand-written consumer adopts without a compile error.
    w.line(`type: ${q(n.type)},`);
    w.line(`subType: ${q(n.subType)},`);
    w.line(SHORT_NAME_DOC);
    w.line(`name: ${q(n.name)},`);
    w.line(FULL_NAME_DOC);
    w.line(`fullName: ${q(n.fullName)},`);
    // A fragment declares no source and must never acquire one; a TPH subtype INHERITS its
    // base's, so it spreads rather than restating — structural (the two resolve to the SAME
    // node), never an equality test on the resolved strings.
    collection("sources", superSym !== undefined && n.inheritsSource, n.ownSources, sourceRow);
    collection("fields", superSym !== undefined, ownOrAll(n.fields, n.ownFields), fieldRow);
    collection("identities", superSym !== undefined, ownOrAll(n.identities, n.ownIdentities), keyRow);
    collection("indexes", superSym !== undefined, ownOrAll(n.indexes, n.ownIndexes), keyRow);
  }, "} as const;");
  return true;
}

/**
 * The `logical` form. Flat, with inherited fields included: it extends no other names file, so
 * it never depends on whether an ancestor has one.
 */
function writeLogicalNames(w: TsWriter, obj: MetaObject): void {
  const q = (v: string): string => JSON.stringify(v);
  w.header(`// ${GENERATED_HEADER} — ${NAMES_EDIT_NOTE}`, `// Source metadata: ${obj.name}`);
  w.blank();
  w.block(`export const ${obj.name}Names = {`, () => {
    w.line(`type: ${q(obj.type)},`);
    w.line(`subType: ${q(obj.subType)},`);
    w.line(SHORT_NAME_DOC);
    w.line(`name: ${q(obj.name)},`);
    w.line(FULL_NAME_DOC);
    w.line(`fullName: ${q(obj.resolutionKey())},`);
    // ADR-0039: fields() resolves, so an inherited field is here too.
    const fields = obj.fields().map((f) => f.name).sort();
    if (fields.length === 0) {
      w.line("fields: {},");
      return;
    }
    w.block("fields: {", () => {
      for (const f of fields) w.line(`${f}: { name: ${q(f)} },`);
    }, "},");
  }, "} as const;");
}
