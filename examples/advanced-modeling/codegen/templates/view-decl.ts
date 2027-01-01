// Shared Drizzle `.existing()` view declaration builder.
//
// A view-backed read model — a projection (read-only, view-only) OR the replica
// view of a write-through entity (FR-024 §7, #214) — declares its physical SQL
// view to Drizzle via `<viewVar> = pgView/sqliteView(<name>, { …cols }).existing()`
// so `db.select().from(<viewVar>)` is typed and `.existing()` tells Drizzle not to
// attempt DDL (the SQL view is created/owned by migrate-ts). Both hosts emit the
// SAME declaration shape, so it lives here once (extracted from projection-decl).

import { frag, importName, type Frag, type TsImport } from "@metaobjectsdev/codegen-ts/engine";
import { TsWriter } from "@metaobjectsdev/codegen-ts/engine";
import { dialectModule } from "@metaobjectsdev/codegen-ts/engine";
import type { Dialect } from "@metaobjectsdev/codegen-ts/engine";
import {
  isMetaObject, type MetaField, FIELD_SUBTYPE_OBJECT, FIELD_SUBTYPE_MAP, FIELD_ATTR_OBJECT_REF,
} from "@metaobjectsdev/metadata";
import type { ColumnNamingStrategy } from "@metaobjectsdev/codegen-ts/engine";
import type { RenderContext } from "@metaobjectsdev/codegen-ts/engine";
import { isProvidedValueObject } from "@metaobjectsdev/codegen-ts/engine";
import { mapColumnType, DURATION_COLUMN_FN, type EnumIntCustomType } from "@metaobjectsdev/codegen-ts/engine";
import { writeEnumIntCustomType } from "./enum-int-codec.js";
import { mapTypeExpression } from "./record-shadow.js";
import { writeDurationCustomType } from "./duration-wire-helper.js";
import { documentNamesRef, jsonDocumentCodec, writeJsonDocumentCodec, type JsonDocumentCodec } from "@metaobjectsdev/codegen-ts/engine";
import { zodTypeFor } from "./field-meta.js";
import { inlineObjectLiteral } from "./drizzle-schema.js";
import { inlineProvidedValueObjectZod } from "./zod-validators.js";
import { columnExpr, type ObjectNames } from "@metaobjectsdev/codegen-ts/engine";

export interface ViewDeclOpts {
  readonly dialect: Dialect;
  readonly columnNamingStrategy: ColumnNamingStrategy;
  /** Drives the timestamp column TS type (Date vs string) in the view declaration. */
  readonly timestampMode: "date" | "string";
  /**
   * Local column-codec const names (int-backed enums, the duration codec) ALREADY declared in
   * the module this view lands in.
   * A write-through entity's table and its replica view share one file, and both reference
   * the same codecs — so the view references these by name and declares only what the table
   * did not (a derived field's codec, which the write table omits). Absent = the view owns
   * every codec it needs, which is the projection case.
   */
  readonly declaredEnumIntCodecs?: ReadonlySet<string>;
  /**
   * The import of `<VO><suffix>` for a `field.object` / `field.map`'s `@objectRef` (the
   * interface with `suffix` "", the Zod schema with "InsertSchema"): the bound value object's
   * module, under its local name, so the symbol and its module can never diverge. Callers
   * build this from `valueObjectFieldImport`.
   */
  readonly voRef: (field: MetaField, suffix: string, typeOnly: boolean) => TsImport;
  /**
   * Field names of the owning object's PRIMARY identity (see
   * `primaryIdentityFieldNames` in zod-validators). A PK column sits on the FROM
   * side of every synthesized view, so it is never NULL even when the field
   * carries no `@required` — the view column gets `.notNull()` and the read
   * schema stays non-nullable, matching the generated api-docs, queries and
   * UpdateSchema, all of which already treat the PK as non-null.
   */
  readonly pkFieldNames: ReadonlySet<string>;
  /** True when the module this view lands in declares or imports a `Record`. */
  readonly recordShadowed?: boolean | undefined;
  /**
   * §A6 — the resolved names artifact supplying this declaration's COLUMN constants,
   * plus the symbol reference (the imported `<Object>Names`), when the
   * names generator is in the run. Absent ⇒ every column stays a literal.
   *
   * Deliberately says nothing about the view's OWN physical name: the two answers come
   * apart on a write-through entity, whose artifact holds the TABLE's name (its primary
   * source) while this declaration binds the REPLICA view. Conflating them cost the
   * write-through read model its column constants — it had to omit `names` entirely to
   * stop the artifact's view name being emitted, and lost every
   * `.fields.<f>.column` reference with it. The view's name is now the caller's to pass
   * (see the `viewName` parameter), which is the only place that knows.
   */
  readonly names?: { readonly resolved: ObjectNames; readonly symbol: Frag } | undefined;
  /**
   * The view's `@schema` — a bare name, or an EXPRESSION for it (a names constant).
   *
   * Passed in rather than derived from `names`, and for the same reason `viewName` is: a
   * write-through entity's REPLICA view is a different source node from the one
   * `<Entity>Names` resolves, so the artifact's `schema` there is the WRITE TABLE's and
   * would be a confidently wrong answer. A caller whose artifact genuinely names this view
   * passes the constant expression; the replica-view caller passes its own literal, which
   * is consistent with that view's NAME already being a known literal for the same reason.
   */
  readonly schema?: string | Frag | undefined;
  /** Render context for resolving `@provided` value objects into inline read Zod schemas. */
  readonly ctx?: RenderContext | undefined;
  /** Package of the module containing the view (for relative imports of `@provided` value objects). */
  readonly fromPkg?: string | undefined;
}

/**
 * The typed view column map for a Drizzle `.existing()` declaration — keyed by
 * field name, valued by the column builder for the (renamed) physical view column,
 * so `db.select().from(<view>)` is typed. Honors `@dbColumnType`; `.existing()`
 * views carry type + physical name only (no PK/default/notNull DDL modifiers).
 */
function viewColumnLine(
  f: MetaField,
  opts: ViewDeclOpts,
  /** Codecs this view needs, collected for the caller to DECLARE — see below. */
  enumIntTypes: Map<string, EnumIntCustomType>,
  /** The duration codec's name, when a column needs it — declared by the caller, as above. */
  usesDuration: Set<string>,
  /** The codecs of JSON columns whose documents have renamed fields, declared by the caller too. */
  jsonDocuments: Map<string, JsonDocumentCodec>,
): Frag {
  const { dialect, columnNamingStrategy, timestampMode } = opts;
  const spec = mapColumnType(f, dialect, columnNamingStrategy, timestampMode);
  // An int-backed field.enum's column function is a LOCAL generated const (the
  // customType helper the caller emits into this same file), so it must not be
  // imported from drizzle-orm/*-core like a built-in column type would be. Same
  // rule the table template applies in `renderColumn`; a view reads the very same
  // integer column and needs the very same decode on the way out.
  if (spec.enumIntCustomType !== undefined) {
    enumIntTypes.set(spec.enumIntCustomType.fnConstName, spec.enumIntCustomType);
  }
  // The field.duration codec is a local const too; collected under its name, declared once.
  if (spec.durationCustomType !== undefined) usesDuration.add(spec.durationCustomType.fnConstName);
  const document = spec.jsonDocument === undefined ? undefined : jsonDocumentCodec(
    opts.ctx === undefined ? opts.voRef(f, "JsonNames", false) : documentNamesRef(opts.ctx, f, opts.fromPkg),
    spec.jsonDocument.map, spec.jsonDocument.dataType,
  );
  if (document !== undefined) jsonDocuments.set(document.fnConstName, document);
  const colSym =
    spec.enumIntCustomType !== undefined
      ? spec.enumIntCustomType.fnConstName
      : spec.durationCustomType !== undefined
        ? spec.durationCustomType.fnConstName
        : document !== undefined
          ? document.fnConstName
          : importName(spec.fnName, spec.importModule);
  const optsArg =
    document === undefined && spec.fnOptions && Object.keys(spec.fnOptions).length > 0
      ? `, ${inlineObjectLiteral(spec.fnOptions)}`
      : "";
  // #204 — of the table modifiers, only `.array()` (postgres native array element
  // typing) and `.notNull()` (shapes the SELECT type) carry to an existing view;
  // `.primaryKey()`/`.default()`/`.references()`/`.unique()` are table-DDL concerns
  // and invalid on a `.existing()` view declaration. Preserve the canonical order.
  // A primary-identity column additionally gains `.notNull()`: on the table side
  // its non-null comes from `.primaryKey()` (which the view cannot carry), so
  // without this the view SELECT type — and the Zod read schema derived from it —
  // typed the PK `T | null` for a column that can never be NULL.
  const kept = spec.modifiers.filter((m) => m === ".array()" || m === ".notNull()");
  if (opts.pkFieldNames.has(f.name) && !kept.includes(".notNull()")) kept.push(".notNull()");
  const viewModifiers = kept.join("");
  // Narrow the column to its resolved element/value type — `.$type<…>()` — mirroring
  // the entity column so the read row is typed (not `unknown`) and an array column
  // reads as `T[]`, not `T`.
  let dollarType: Frag | string = "";
  const dtr = spec.dollarTypeRef;
  if (dtr?.kind === "scalar") {
    dollarType = `.$type<${dtr.tsType}${dtr.array ? "[]" : ""}>()`;
  } else if (dtr?.kind === "objectRef") {
    // #228 — emitted name + module resolved together (lock-step) from the field's ref.
    const voTypeSym = opts.voRef(f, "", true);
    dollarType = frag(".$type<", voTypeSym, dtr.array ? "[]>()" : ">()");
  } else if (dtr?.kind === "map") {
    if ("scalar" in dtr.value) {
      dollarType = `.$type<${mapTypeExpression(dtr.value.scalar, opts.recordShadowed === true)}>()`;
    } else {
      const voTypeSym = opts.voRef(f, "", true);
      dollarType = opts.recordShadowed === true
        ? frag(".$type<{ [key: string]: ", voTypeSym, " }>()")
        : frag(".$type<Record<string, ", voTypeSym, ">>()");
    }
  }
  // A6 — reference the constant whenever the artifact is in the run AND carries this
  // field. A lookup MISS is normal, not a divergence — see ViewDeclOpts.names.
  const dbNameExpr = columnExpr(opts.names, f.name, spec.dbName);
  return frag(f.name, ": ", colSym, "(", dbNameExpr, optsArg, ")", dollarType, viewModifiers);
}

/**
 * Emit `export const <viewVar> = <viewFn>(<viewName>, { …cols }).existing();` for a
 * view-backed read model (projection or write-through replica view). `fields` are the
 * view's exposed columns (already resolved to effective fields by the caller).
 */
export function renderExistingViewDecl(
  fields: readonly MetaField[],
  /**
   * The view's own physical name: a plain string is emitted as a literal, a `Frag` is
   * emitted verbatim (a caller whose names artifact genuinely names THIS view passes
   * `physicalNameExpr(names, viewName)`). See `ViewDeclOpts.names` for why this is not
   * derived from that artifact here.
   */
  viewName: string | Frag,
  viewVar: string,
  opts: ViewDeclOpts,
): Frag {
  const w = new TsWriter();
  writeExistingViewDecl(w, fields, viewName, viewVar, opts);
  return w.toFrag();
}

/** Write {@link renderExistingViewDecl}'s codecs and view declaration into `w`. */
export function writeExistingViewDecl(
  w: TsWriter,
  fields: readonly MetaField[],
  viewName: string | Frag,
  viewVar: string,
  opts: ViewDeclOpts,
): void {
  const { viewFn, core: viewModule } = dialectModule(opts.dialect);
  const viewSym = importName(viewFn, viewModule);
  const enumIntTypes = new Map<string, EnumIntCustomType>();
  const usesDuration = new Set<string>();
  const jsonDocuments = new Map<string, JsonDocumentCodec>();
  const viewColumnLines = fields.map((f) => viewColumnLine(f, opts, enumIntTypes, usesDuration, jsonDocuments));
  const viewNameExpr = typeof viewName === "string" ? JSON.stringify(viewName) : viewName;

  // @schema — a view lands in a schema exactly as a table does, and migrate qualifies the
  // `CREATE VIEW` it emits. Fixing the table binding and leaving this one would be the more
  // dangerous half-job: the two would then disagree with each OTHER as well as with the
  // database. Drizzle spells it with the same shape as the table case, `pgSchema(s).view(...)`
  // — PgSchema carries `view` alongside `table`. sqlite is excluded for the same reason as
  // there: no schema concept, and migrate refuses a non-default @schema on that dialect.
  const viewSchemaExpr: Frag | string | undefined =
    opts.dialect === "sqlite" || opts.schema === undefined ? undefined
    : typeof opts.schema === "string" ? JSON.stringify(opts.schema)
    : opts.schema;
  const viewCall: Frag | TsImport = viewSchemaExpr === undefined
    ? viewSym
    : frag(importName(opts.dialect === "mysql" ? "mysqlSchema" : "pgSchema", viewModule), "(", viewSchemaExpr, ").view");
  // Int-backed enum codecs are declared BEFORE the view that references them, sorted
  // by const name so output is deterministic regardless of field order — the same
  // contract the table template holds.
  const alreadyDeclared = opts.declaredEnumIntCodecs;
  if (usesDuration.has(DURATION_COLUMN_FN) && (alreadyDeclared === undefined || !alreadyDeclared.has(DURATION_COLUMN_FN))) {
    writeDurationCustomType(w, opts.dialect, viewModule);
  }
  for (const t of [...enumIntTypes.values()]
    .filter((t) => alreadyDeclared === undefined || !alreadyDeclared.has(t.fnConstName))
    .sort((a, b) => a.fnConstName.localeCompare(b.fnConstName))) {
    writeEnumIntCustomType(w, t, viewModule, opts.recordShadowed);
  }
  for (const codec of [...jsonDocuments.values()]
    .filter((c) => alreadyDeclared === undefined || !alreadyDeclared.has(c.fnConstName))
    .sort((a, b) => a.fnConstName.localeCompare(b.fnConstName))) {
    writeJsonDocumentCodec(w, codec, viewModule);
  }

  w.blank();
  w.line("// View declaration — Drizzle uses this for typed SELECT queries.");
  w.line("// The SQL view is created/managed by migrate-ts; .existing() tells Drizzle");
  w.line("// not to attempt DDL for this declaration.");
  w.block(["export const ", viewVar, " = ", viewCall, "(", viewNameExpr, ", {"], () => {
    for (const line of viewColumnLines) w.line(line, ",");
  }, "}).existing();");
}

/**
 * The Zod object body for a view-backed read model — one `field: z.<type>[.nullable()]`
 * line per column, the read counterpart of {@link renderExistingViewDecl}. A column that
 * is not `.notNull()` in the view is `.nullable()` (Drizzle's SELECT infers `T | null`),
 * so `z.infer<>` of the object equals the view row type. This is the dialect-agnostic read
 * type (a Drizzle view exposes `$inferSelect` on Postgres but not SQLite). A `field.object`
 * passthrough carries the value-object's schema so the read type exposes the VO shape.
 * `voModule` resolves a value-object short name → its import module.
 */
export function renderViewReadZodObject(fields: readonly MetaField[], opts: ViewDeclOpts): Frag {
  const w = new TsWriter();
  writeViewReadZodObject(w, fields, opts);
  return w.toFrag();
}

/**
 * Write {@link renderViewReadZodObject}'s `z.object({ … })` into `w`. `head` is written before
 * it on its first line (`export const <R>Schema = `) and `tail` after its closing `})` (`;`).
 */
export function writeViewReadZodObject(w: TsWriter, fields: readonly MetaField[], opts: ViewDeclOpts, head = "", tail = ""): void {
  const { dialect, columnNamingStrategy, timestampMode } = opts;
  const z = w.use("z", "zod");
  w.block(`${head}${z}.object({`, () => {
    for (const f of fields) {
      // Non-null when the column is `.notNull()` OR it is a primary-identity
      // field — a PK is never NULL, but its table-side non-null is expressed via
      // `.primaryKey()`, not a `.notNull()` modifier (see viewColumnLine above).
      const nonNull =
        mapColumnType(f, dialect, columnNamingStrategy, timestampMode).modifiers.includes(".notNull()") ||
        opts.pkFieldNames.has(f.name);
      const nullable = nonNull ? "" : ".nullable()";
      const hasObjectRef =
        f.subType === FIELD_SUBTYPE_OBJECT &&
        typeof f.attr(FIELD_ATTR_OBJECT_REF) === "string" &&
        (f.attr(FIELD_ATTR_OBJECT_REF) as string).length > 0;
      if (hasObjectRef) {
        const target = opts.ctx?.resolveValueObject(f);
        if (opts.ctx && target !== undefined && isMetaObject(target) && isProvidedValueObject(target)) {
          const inline = inlineProvidedValueObjectZod(target, opts.ctx, opts.fromPkg, true);
          const expr = f.resolvedIsArray() ? frag(`${z}.array(`, inline, ")") : inline;
          w.line(`${f.name}: `, expr, `${nullable},`);
          continue;
        }
        // #228 — the <Ref>InsertSchema symbol + its module resolved together from the
        // field's ref, so a cross-package collision qualifies both consistently.
        const schema = w.useImport(opts.voRef(f, "InsertSchema", false));
        w.line(`${f.name}: ${f.resolvedIsArray() ? `${z}.array(${schema})` : schema}${nullable},`);
        continue;
      }
      if (
        f.subType === FIELD_SUBTYPE_MAP &&
        typeof f.attr(FIELD_ATTR_OBJECT_REF) === "string" &&
        (f.attr(FIELD_ATTR_OBJECT_REF) as string).length > 0 &&
        opts.ctx
      ) {
        const target = opts.ctx.resolveValueObject(f);
        if (target !== undefined && isMetaObject(target) && isProvidedValueObject(target)) {
          const inline = inlineProvidedValueObjectZod(target, opts.ctx, opts.fromPkg, true);
          w.line(`${f.name}: ${z}.record(${z}.string(), `, inline, `)${nullable},`);
          continue;
        }
      }
      // #204 — an array passthrough reads as `T[]`; zodTypeFor returns the ELEMENT type.
      // CRITICAL 3: thread timestampMode through so a FIELD_SUBTYPE_TIMESTAMP column
      // agrees with the Drizzle view column's mode (both sourced from `opts` above).
      const inner = `${z}.${zodTypeFor(f, timestampMode).replace(/^z\./, "")}`;
      w.line(`${f.name}: ${f.resolvedIsArray() ? `${z}.array(${inner})` : inner}${nullable},`);
    }
  }, `})${tail}`);
}
