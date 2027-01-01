// Drizzle schema template — emits a single sqliteTable() or pgTable() definition,
// with FK .references() on FK columns derived from relationship children,
// plus the relations() block auto-emitted at the end.

import { CodegenError, ERR_DRIZZLE_UNSUPPORTED_INDEX } from "@metaobjectsdev/codegen-ts/engine";
import { frag, importName, importType, type Frag } from "@metaobjectsdev/codegen-ts/engine";
import { MetaObject, MetaField, MetaIndex, isMetaObject } from "@metaobjectsdev/metadata";
import {
  IDENTITY_ATTR_FIELDS, IDENTITY_ATTR_GENERATION, IDENTITY_ATTR_SEQUENCE_START, IDENTITY_ATTR_SEQUENCE_NAME,
  IDENTITY_ATTR_EXPR, IDENTITY_ATTR_USING, IDENTITY_ATTR_ORDERS, IDENTITY_ATTR_WHERE,
  GENERATION_INCREMENT, GENERATION_UUID,
  FIELD_ATTR_AUTO_SET,
  FIELD_ATTR_OBJECT_REF,
  FIELD_SUBTYPE_TIMESTAMP,
  FIELD_SUBTYPE_DATE,
  IDENTITY_REFERENCE_ATTR_REFERENCES,
  refTarget,
} from "@metaobjectsdev/metadata";
import type { RenderContext } from "@metaobjectsdev/codegen-ts/engine";
import { crossEntitySpecifier, valueObjectFieldImport, valueObjectModuleSpecifier } from "@metaobjectsdev/codegen-ts/engine";
import {
  mapColumnType, PG_IDENTITY_CAPABLE_FNS, DURATION_COLUMN_FN,
  type ColumnSpec, type EnumIntCustomType,
} from "@metaobjectsdev/codegen-ts/engine";
import { tableNameFromEntity } from "@metaobjectsdev/codegen-ts/engine";
import { dialectModule } from "@metaobjectsdev/codegen-ts/engine";
import { mapTypeExpression } from "./record-shadow.js";
import {
  namesRef, physicalNameExpr, sourceSchemaExpr, indexNameExpr, columnExpr,
} from "@metaobjectsdev/codegen-ts/engine";
import { resolveTableSchema, resolveIndexName, storedEnumValue, tableLookupIndexesOf, VALIDATOR_ATTR_CONSTRAINT_NAME } from "@metaobjectsdev/metadata";
import { fitPgIdentifier } from "@metaobjectsdev/codegen-ts/engine";
import { intValueMapOf } from "@metaobjectsdev/codegen-ts/engine";
import { writeEnumIntCustomType } from "./enum-int-codec.js";
import { writeDurationCustomType } from "./duration-wire-helper.js";
import { documentNamesRef, jsonDocumentCodec, writeJsonDocumentCodec, type JsonDocumentCodec } from "@metaobjectsdev/codegen-ts/engine";
import { writeRelationsBlock } from "./relations-block.js";
import { arr, TsWriter } from "@metaobjectsdev/codegen-ts/engine";
import { writeDocsFor } from "./jsdoc.js";
import { entityModuleShadowsRecord, tphColumnPlan, tphConcreteSubtypes, tphPlan, type TphColumnPlan } from "./tph-discriminator.js";
import { tphStorageObject } from "@metaobjectsdev/codegen-ts/engine";
import { flattenedMembersOf } from "@metaobjectsdev/codegen-ts/engine";
import { effectivePackage } from "@metaobjectsdev/codegen-ts/engine";
import {
  foreignKeyIndexesOf,
  storedIndexName,
  subtypeUniqueIndexesOf,
  type SubtypeUniqueIndex,
} from "@metaobjectsdev/codegen-ts/engine";

/** One table-level CHECK: its name and expression as emitted, and their plain text (rc.21, N1). */
interface CheckEntry { name: Frag; expr: Frag; key: string; text: string }

/**
 * Render the Drizzle table definition for one entity, including:
 * - FK .references() on FK columns derived from relationship children
 * - relations() block at the end of the section
 *
 * Returns a Frag object so the writer can deduplicate imports when this composes
 * with the rest of the entity file.
 */
export function renderDrizzleSchema(
  obj: MetaObject,
  ctx: RenderContext,
  /**
   * OUT param: the local column-codec const names this table DECLARES (int-backed enums, and
   * the duration codec). A caller that
   * emits another artifact referencing the same codecs into the SAME module — entity-file's
   * write-through replica view — passes a set here and hands it to that emitter, which then
   * references the consts instead of re-declaring them. A duplicate module-scope `const` is
   * a JS parse error, so the module would not even load.
   */
  declaredEnumIntCodecs?: Set<string>,
): Frag {
  const w = new TsWriter();
  writeDrizzleSchema(w, obj, ctx, declaredEnumIntCodecs);
  return w.toFrag();
}

/** Write {@link renderDrizzleSchema}'s codecs, table and relations block into `w`. */
export function writeDrizzleSchema(
  w: TsWriter,
  obj: MetaObject,
  ctx: RenderContext,
  declaredEnumIntCodecs?: Set<string>,
): void {
  const dialect = ctx.dialect;
  const { tableFn, core: importModule } = dialectModule(dialect);
  const tableFnSym = importName(tableFn, importModule);

  const tableName = obj.dbTable ?? tableNameFromEntity(obj.name, ctx.columnNamingStrategy);
  const varName = ctx.collectionName(obj);

  // §A6/§B2 — reference `<Entity>Names` instead of embedding the physical names a SECOND
  // time. `namesRef` is undefined whenever the names generator is not active in this run
  // (opt-in under ADR-0034 scaffold-and-own — an unconditional import would break every
  // project that has not enabled it) or the object has no primary source — both PRESENCE
  // guards. No per-site equality check: whenever the constant exists, it IS the name;
  // `primaryRdbSource` (@metaobjectsdev/metadata) already refuses (throws) any object
  // whose `@role: primary` sources disagree on a name, and BOTH branches reach it — the
  // constant through `resolveObjectNames`, and `obj.dbTable` above on its own — so this
  // file never has to re-check, and the literal arm is refused too rather than silently
  // binding the inherited parent's table when the names generator is out of the run.
  const names = namesRef(obj, ctx);
  const tableNameExpr: Frag = physicalNameExpr(names, tableName, obj);

  // @schema — the table binding must land in the SAME schema the migration creates the table
  // in. migrate-ts qualifies every table, view, index and FK it emits (`CREATE TABLE
  // "sales"."widgets"`), and under ADR-0015 it owns where a table lives; codegen dropping the
  // schema meant generated queries hit `public.widgets` while the migration built
  // `sales.widgets`. Whether that surfaced depended entirely on the adopter's `search_path`,
  // which is the worst kind of bug — it works on the machine that has it configured.
  //
  // Drizzle expresses this with a DIFFERENT call shape rather than a third argument:
  // `pgSchema("sales").table(name, …)`. It is built inline rather than hoisted to a `const`
  // so two tables in one file sharing a schema cannot collide on a generated identifier; a
  // schema object is just a descriptor, so a second call costs nothing.
  //
  // sqlite/d1 are excluded because SQLite has no schema concept at all — migrate already
  // REFUSES a non-default @schema there (expected-schema.ts), so there is nothing to honour
  // and no divergence to close.
  const tableSchema = dialect === "sqlite" ? undefined : resolveTableSchema(obj);
  const schemaExpr: Frag | undefined =
    tableSchema === undefined ? undefined
    : sourceSchemaExpr(names) ?? frag(JSON.stringify(tableSchema));
  const tableCall: Frag = schemaExpr === undefined
    ? frag(tableFnSym)
    : frag(importName(dialect === "mysql" ? "mysqlSchema" : "pgSchema", importModule), "(", schemaExpr, ").table");
  // A column's constant, on the same terms — but resolved against the entity that DECLARES
  // the field, which is not always `obj`. Under TPH the fold below emits a subtype's own
  // columns into this base's table, and those columns live in the SUBTYPE's names artifact;
  // looking them up in the base's finds nothing.
  //
  // This used to pass `names` for every column and call the resulting miss "normal". It was
  // not: the base's artifact genuinely does not carry a subtype's column, so every TPH
  // subtype column fell through to the literal while `<Sub>Names.fields.<f>.column` sat
  // right there, already imported by the subtype's own artifact. C# never had the bug
  // because its emitter passes the subtype entity to `ColumnRef`; this is that shape.
  //
  // `fromPackage` stays `obj.package` so the import path is computed relative to the file
  // being emitted (this base's), not to the subtype's own package.
  // THIS entity's artifact first. It already carries every INHERITED field — a concrete
  // entity's artifact spreads its abstract parent's `fields` — so an `extends` chain needs
  // no redirect, and taking one would be a regression: an abstract base has no source, so
  // it has no artifact of its own to redirect TO, and the column would fall back to a
  // literal that `obj`'s artifact was carrying all along.
  //
  // A miss here means the field belongs to a different entity ENTIRELY, which under TPH is
  // exactly the subtype whose columns this base's table absorbs. Only then resolve against
  // the declaring entity, found through the field's own parent link.
  //
  // `isMetaObject`, never `instanceof`: two physical copies of @metaobjectsdev/metadata in
  // one process give the class object and the instance different identities, so the check
  // would return false for a real node — silently.
  // `obj` never changes across this function, so its effective package is computed once
  // and reused everywhere below (the `fromPackage` passed to `namesRef` here, and the
  // per-field `renderColumn` calls in both the own-field and TPH-subtype-fold loops).
  const pkg = effectivePackage(obj);
  const columnNameExpr = (field: MetaField, dbName: string, holder?: MetaObject): Frag => {
    if (names === undefined || names.resolved.fields[field.name] !== undefined) {
      return columnExpr(names, field.name, dbName);
    }
    const owner = field.parent;
    // `fromPackage` is obj's: the import path is relative to the file being emitted (this
    // base's), not to the subtype's own package.
    const ownerNames =
      owner !== undefined && isMetaObject(owner) && owner !== obj
        ? (namesRef(owner, ctx, pkg) ?? (holder !== undefined && holder !== owner ? namesRef(holder, ctx, pkg) : undefined))
        : (holder !== undefined && holder !== obj ? namesRef(holder, ctx, pkg) : undefined);
    return columnExpr(ownerNames, field.name, dbName);
  };

  const primary = obj.primaryIdentity();
  const rawPkFields = primary?.attr(IDENTITY_ATTR_FIELDS);
  const pkFieldsList: string[] = Array.isArray(rawPkFields)
    ? rawPkFields as string[]
    : typeof rawPkFields === "string"
      ? rawPkFields.split(",").map((f) => f.trim()).filter(Boolean)
      : [];
  const pkFieldNames = new Set<string>(pkFieldsList);
  const pkGeneration = primary?.attr(IDENTITY_ATTR_GENERATION) as string | undefined;
  // #544 — the increment key's declared sequence (ADR-0039: resolving reads), carried into
  // Drizzle's identity options so a schema Drizzle creates begins at `@sequenceStart` too.
  const seqStart = primary?.attr(IDENTITY_ATTR_SEQUENCE_START);
  const seqName = primary?.attr(IDENTITY_ATTR_SEQUENCE_NAME);
  const pkSequence = {
    ...(typeof seqStart === "number" ? { start: seqStart } : {}),
    ...(typeof seqName === "string" ? { name: seqName } : {}),
  };

  const recordShadowed = entityModuleShadowsRecord(obj, ctx.loadedRoot);
  const tphCols = tphColumnPlan(obj, ctx.loadedRoot, ctx.columnNamingStrategy);
  const { singleFks: fkMap, compositeFks } = buildFkMapForEntity(obj, ctx, tphCols);

  const isComposite = pkFieldNames.size > 1;

  // Collect secondary identities and the field names that need .unique() on
  // their column. identity.secondary is ALWAYS unique (no @unique attr) — only
  // An `identity.secondary` reaches the table ONLY as the `uniqueIndex(...)` callback
  // emitted further down — never additionally as `.unique()` on its column.
  //
  // It used to do both for a single-column identity, under a comment describing an
  // either/or ("single-column identities propagate .unique() to the column; multi-column
  // ones emit a callback uniqueIndex() entry instead") that the code did not implement:
  // the callback loop has no column-count condition, so a one-column secondary got a
  // column-level unique AND a table-level unique index. `migrate-ts` emits only the index
  // for that shape — it mirrors a `<table>_<col>_unique` constraint for `@unique` fields
  // and nothing extra for a secondary — so the generated schema declared a constraint the
  // database does not have, and `drizzle-kit push` run against it proposes creating one.
  //
  // `.unique()` still comes from the FIELD's own `@unique`, via the column mapper, which
  // is exactly the arm migrate mirrors.
  const secondaryIdentities = obj.secondaryIdentities();

  /** Each column, written into the table's column object: its docs, then its line. */
  const columnWriters: Array<(w: TsWriter) => void> = [];
  // Collect CHECK constraints for enum columns; emitted as table-level check() callbacks.
  const checkConstraints: CheckEntry[] = [];
  /**
   * One CHECK entry, composed against `<Entity>Names` when the artifact is in the run.
   *
   * #293 — migrate's `<table>_<col>_chk` is the shared convention and it is the AUTHORITY:
   * its suffix form is systematic across five constraint kinds and those names are already
   * in live databases, so flipping migrate instead would emit DROP/ADD CONSTRAINT churn
   * against production for a cosmetic difference. Referencing the constants therefore
   * composes the IDENTICAL string at runtime rather than changing the convention — the
   * template literal below evaluates to exactly what the literal arm spells.
   *
   * The expression's column goes through `sql.raw`, not `sql.identifier`: the latter QUOTES
   * the name, which changes the constraint text migrate compares against.
   */
  const checkEntry = (field: MetaField, spec: ColumnSpec): CheckEntry => {
    const colExpr = columnNameExpr(field, spec.dbName);
    const values = spec.checkConstraintValues;
    const sqlSym = importName("sql", "drizzle-orm");
    // A declared @constraintName (ADR-0039 resolving) names the CHECK, as migrate-ts's
    // withDeclaredName does: the literal name, the expression as either arm below spells it.
    const declared = field.attr(VALIDATOR_ATTR_CONSTRAINT_NAME);
    if (typeof declared === "string" && declared.length > 0) {
      return {
        name: frag(JSON.stringify(declared)),
        expr: names === undefined || values === undefined
          ? frag(spec.checkConstraint ?? "")
          : frag("${", sqlSym, ".raw(", colExpr, ")} IN (", values, ")"),
        key: declared,
        text: spec.checkConstraint ?? "",
      };
    }
    // No artifact in this run (the documented ADR-0034 opt-out) — spell both halves, which
    // is what this file did unconditionally before.
    if (names === undefined || values === undefined) {
      return {
        name: frag(JSON.stringify(`${tableName}_${spec.dbName}_chk`)),
        expr: frag(spec.checkConstraint ?? ""),
        key: `${tableName}_${spec.dbName}_chk`,
        text: spec.checkConstraint ?? "",
      };
    }
    // `\${` emits a literal `${` into the generated source: the name becomes a template
    // literal and the expression an interpolation, both evaluated at run time in the
    // consumer's code, where they produce the identical strings the literal arm spells.
    return {
      name: frag("`${", tableNameExpr, "}_${", colExpr, "}_chk`"),
      expr: frag("${", sqlSym, ".raw(", colExpr, ")} IN (", values, ")"),
      key: `${tableName}_${spec.dbName}_chk`,
      text: spec.checkConstraint ?? "",
    };
  };
  // Int-backed field.enum customType helpers, emitted ahead of the table. Keyed by
  // const name so a shared enum used by two fields of the SAME entity emits once.
  const enumIntTypes = new Map<string, EnumIntCustomType>();
  // The field.duration codec: one declaration serves every duration column of the table.
  let usesDurationCodec = false;
  // The codecs of JSON columns whose documents have renamed fields, by const name.
  const jsonDocuments = new Map<string, JsonDocumentCodec>();
  // One column per member of a flattened value object, keyed `<field><Member>` and named by
  // core naming (`resolveFlattenedColumnName`), the name `meta migrate` creates; the
  // `<Entity>Names` constant when the artifact carries it. No CHECK constraint: migrate derives
  // CHECKs from the entity's own fields only.
  // Database column → the Drizzle column key, for the foreign-key indexes below (they come off
  // migrate's schema, in column terms).
  const keyByColumn = new Map<string, string>();
  const pushFlattenedColumns = (
    owner: MetaField,
    members: NonNullable<ReturnType<typeof flattenedMembersOf>>,
  ): void => {
    for (const m of members) {
      const base = mapColumnType(m.flat, ctx.dialect, ctx.columnNamingStrategy, ctx.timestampMode);
      const spec: ColumnSpec = { ...base, dbName: m.column };
      keyByColumn.set(m.column, m.key);
      if (spec.enumIntCustomType !== undefined) {
        enumIntTypes.set(spec.enumIntCustomType.fnConstName, spec.enumIntCustomType);
      }
      if (spec.durationCustomType !== undefined) usesDurationCodec = true;
      const named = names?.resolved.fields[owner.name]?.members?.[m.member.name];
      const dbExpr: Frag = names !== undefined && named !== undefined
        ? frag(names.symbol, ".fields.", owner.name, ".members.", m.member.name, ".column")
        : frag(JSON.stringify(m.column));
      collectJsonDocument(jsonDocuments, spec, m.member, ctx, pkg, obj);
      const column = renderColumn(spec, dbExpr, m.member, ctx, false, undefined, undefined, isComposite, pkg, obj.name, false, m.key, undefined, recordShadowed);
      columnWriters.push((w) => writeColumn(w, column));
    }
  };
  for (const child of obj.fields()) {
    // #213 — a derived (origin-bearing) field is read-only, materialized on the
    // read (view) side, NOT a column on the entity's write table (FR-024 §7).
    // Emitting it here would declare a Drizzle column for a table column migrate
    // no longer creates.
    if (child.isDerived()) continue;
    // `field.object @storage: flattened` holds one column per member of its value object and
    // none of its own - exactly the columns `meta migrate` creates (flattened.ts).
    const flat = flattenedMembersOf(child, ctx.columnNamingStrategy);
    if (flat !== undefined) {
      pushFlattenedColumns(child, flat);
      continue;
    }
    const isPk = pkFieldNames.has(child.name);
    const fkInfo = fkMap.get(child.name);
    // Compute the column spec once per field and reuse it for both the column
    // line and the CHECK collection.
    const spec = mapColumnType(child, ctx.dialect, ctx.columnNamingStrategy, ctx.timestampMode, ctx.loadedRoot);
    keyByColumn.set(spec.dbName, child.name);
    if (spec.enumIntCustomType !== undefined) {
      enumIntTypes.set(spec.enumIntCustomType.fnConstName, spec.enumIntCustomType);
    }
    if (spec.durationCustomType !== undefined) usesDurationCodec = true;
    collectJsonDocument(jsonDocuments, spec, child, ctx, pkg, obj);
    const column = renderColumn(spec, columnNameExpr(child, spec.dbName), child, ctx, isPk, pkGeneration, fkInfo, isComposite, pkg, obj.name, false, child.name, pkSequence, recordShadowed);
    columnWriters.push((w) => writeColumn(w, column, child));
    if (spec.checkConstraint !== undefined) checkConstraints.push(checkEntry(child, spec));
  }

  // FR-017 Tier 2 — TPH single-table inheritance. When this entity is a
  // discriminator base, fold every concrete subtype's own columns into this
  // one table. Subtype-only columns are ALWAYS nullable (a row of any other
  // subtype stores NULL there) and never carry a DB default (a default would
  // stamp onto other-subtype inserts), regardless of the field's @required.
  // Subtype entities emit no table of their own (the value-object path).
  const seenCheckFields = new Set<string>();
  for (const { field: child, key, subtypes } of tphCols.columns) {
    // #213 — a TPH subtype's derived field is read-only too; never a table column.
    if (child.isDerived()) continue;
    const spec = mapColumnType(child, ctx.dialect, ctx.columnNamingStrategy, ctx.timestampMode, ctx.loadedRoot);
    keyByColumn.set(spec.dbName, key);
    if (spec.enumIntCustomType !== undefined) {
      enumIntTypes.set(spec.enumIntCustomType.fnConstName, spec.enumIntCustomType);
    }
    if (spec.durationCustomType !== undefined) usesDurationCodec = true;
    collectJsonDocument(jsonDocuments, spec, child, ctx, pkg, obj);
    const column = renderColumn(
      spec, columnNameExpr(child, spec.dbName, subtypes[0]), child, ctx, false, undefined, fkMap.get(key), isComposite, pkg, obj.name, true, key, undefined, recordShadowed,
    );
    columnWriters.push((w) => writeColumn(w, column, child));
    // Enum CHECK constraints stay valid under TPH: `NULL IN (...)` is NULL
    // (not false), so other-subtype rows with NULL pass the check. Sibling subtypes that
    // declare this column with DIFFERENT checks (rc.21 fix round, I1) each get their own,
    // guarded by their discriminator values — exactly as `meta migrate` derives them.
    if (!seenCheckFields.has(child.name)) {
      seenCheckFields.add(child.name);
      const guarded = guardedSiblingEnumChecks(obj, child.name, tableName, ctx);
      if (guarded !== undefined) checkConstraints.push(...guarded);
      else if (spec.checkConstraint !== undefined) checkConstraints.push(checkEntry(child, spec));
    }
  }

  // Build all table callback entries
  const callbackEntries: Frag[] = [];

  if (isComposite && primary !== undefined) {
    callbackEntries.push(buildCompositeKeyCallback(pkFieldNames, importModule));
  }
  for (const fk of compositeFks) {
    callbackEntries.push(buildCompositeFkCallback(fk, obj.name, pkg, ctx, importModule));
  }

  /**
   * One index callback entry, for BOTH `identity.secondary` (unique) and `index.lookup`
   * (non-unique). The two shapes differ only in that boolean, and migrate treats their
   * physical attributes identically — `@expr`/`@using`/`@orders`/`@where` are registered on
   * both by the same provider — so they are emitted by ONE function here. They used to be
   * two near-identical loops, which is how the physical attributes came to be honoured by
   * neither: a rule written twice is a rule that can be forgotten twice.
   *
   * What was missing is a SHAPE divergence, not a naming one (the names were reconciled
   * separately). An `@expr`-only index emitted NOTHING at all here, because both loops
   * required a non-empty `@fields` — while migrate emits it, keying off `@expr`. And
   * `@where` never reached this file, so a PARTIAL unique index read as a FULLY unique one
   * in the generated schema: `drizzle-kit push` would propose replacing the database's
   * partial index with a total one, and any diff written from generated source disagreed
   * with the database over a difference that was not real. Same class as the sqlite
   * emitter dropping these in 0.15.21.
   */
  const indexEntry = (
    // `type`/`subType` as well as `name`: the index-name resolver and the artifact's
    // `identities` / `indexes` collections both key off which KIND of node this is, and
    // ADR-0040 put that distinction in the type rather than in an attribute.
    node: { name: string; type: string; subType: string; attr: (n: string) => unknown },
    fieldNames: string[],
    unique: boolean,
    namesForNode: typeof names = names,
  ): Frag | undefined => {
    const str = (n: string): string | undefined => {
      const raw = node.attr(n);
      return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : undefined;
    };
    const expr = str(IDENTITY_ATTR_EXPR);
    // An expression index keys off @expr; a plain one needs @fields. Mirrors migrate's
    // `if (fieldNames.length === 0 && expr === undefined) continue`.
    if (fieldNames.length === 0 && expr === undefined) return undefined;

    const sqlSym = importName("sql", "drizzle-orm");
    const indexSym = importName(unique ? "uniqueIndex" : "index", importModule);

    // @orders is positional against @fields; migrate only serializes it when at least one
    // entry is `desc`, because an all-ascending array must be indistinguishable from no
    // orders at all for diff stability. Match that exactly or the two disagree on a
    // no-op.
    const ordersRaw = node.attr(IDENTITY_ATTR_ORDERS);
    const orders = Array.isArray(ordersRaw)
      ? fieldNames.map((_, i) => (ordersRaw[i] === "desc" ? "desc" : "asc"))
      : [];
    const anyDesc = orders.some((o) => o === "desc");
    const colRefs = fieldNames.map((f, i) =>
      anyDesc ? `table.${f}.${orders[i] === "desc" ? "desc" : "asc"}()` : `table.${f}`);

    // sqlite's `.on()` accepts only columns — no SQL — so an expression index is not
    // expressible there. It is skipped rather than emitted wrong; migrate still creates it,
    // and a Drizzle declaration that silently indexed a COLUMN instead of the expression
    // would be a worse answer than an absent one.
    if (expr !== undefined && dialect === "sqlite") return undefined;

    // @using selects the access method and takes the columns itself, so it REPLACES .on().
    // Postgres-only: SQLite has no USING clause, and MySQL's (btree/hash) is an index
    // option rather than an access method taking the columns. migrate omits a `btree`
    // value as the default, and so does this — emitting it would be a spurious difference.
    const using = dialect === "postgres" ? str(IDENTITY_ATTR_USING) : undefined;
    const target: Frag =
      expr !== undefined ? frag(sqlSym, "`", expr, "`")
      : frag(colRefs.join(", "));
    // The CONSTANT when the artifact is in the run, the literal otherwise — and the
    // literal arm goes through `resolveIndexName` too, so the two paths answer with one
    // function. Both halves matter: migrate's expected-schema resolves the same name and
    // the two spelled it independently until now, which is how codegen came to declare
    // `idx_<table>_<col>` against an index the database actually held under
    // `identity.name` (fdb4118f1); and an empty `index.lookup` name — which the loader
    // accepts, unlike an identity — is refused here rather than emitting `index("")`.
    //
    // Except past Postgres's 63-byte identifier limit: migrate creates and compares such an
    // index under the name Postgres stores (`storedIdentifier`, its first 63 bytes; SQLite
    // keeps the whole name), so the mapping spells that cut name as a literal. The names
    // artifact is dialect-neutral and keeps the declared name.
    const declaredIndexName = resolveIndexName(node);
    const storedName = storedIndexName(declaredIndexName, dialect);
    const indexName = storedName === declaredIndexName
      ? indexNameExpr(namesForNode, node)
      : frag(JSON.stringify(storedName));
    const head: Frag =
      using !== undefined && using !== "btree"
        ? frag(indexSym, "(", indexName, ").using(", JSON.stringify(using), ", ", target, ")")
        : frag(indexSym, "(", indexName, ").on(", target, ")");

    // @where — the partial-index predicate, on Postgres and SQLite. MySQL has no partial
    // indexes, so there the index is declared over the whole table; the adopter's DDL
    // cannot say otherwise either.
    const where = dialect === "mysql" ? undefined : str(IDENTITY_ATTR_WHERE);
    return where === undefined ? head : frag(head, ".where(", sqlSym, "`", where, "`)");
  };

  // identity.secondary — always unique (uniqueness is in the type, no boolean).
  for (const sec of secondaryIdentities) {
    const fields = sec.attr(IDENTITY_ATTR_FIELDS) as string[] | undefined;
    // The identity's OWN name, which is what migrate puts in the database
    // (`expected-schema.ts`, secondary-identity pass) and what `index.lookup` three
    // blocks below already emits. This used to compose `idx_<table>_<col>...` by running
    // the naming strategy over the FIELD names — two defects in one expression: the name
    // disagreed with migrate's (so a DROP INDEX written from generated source failed, and
    // any schema diff reported a difference that was not real), and running the strategy
    // over a field NAME cannot see `@column`, so a declared physical column was invisible
    // to it. Gated by `secondary-index-name-parity.test.ts`, whose fixture is de-blinded
    // against exactly that second defect.
    // Column refs use the callback param `table` (not the outer varName) so TS does not see
    // the table referencing itself inside its own initializer (TS7022/TS7024).
    const entry = indexEntry(sec, Array.isArray(fields) ? fields : [], /* unique */ true);
    if (entry !== undefined) callbackEntries.push(entry);
  }

  // FR-017 TPH: subtype `@unique` fields and subtype `identity.secondary` keys, derived by
  // `migrate-ts`'s own `subtypeUniqueIndexesOf` so index name, columns in order, expression,
  // and discriminator WHERE predicate match the migrated database from one source of truth.
  // MySQL has no partial indexes, so a subtype unique rule cannot be expressed without wrongly
  // binding rows of other subtypes; refuse clearly instead of silently omitting it.
  const subtypeUniques = subtypeUniqueIndexesOf(
    obj,
    tableName,
    ctx.loadedRoot,
    ctx.columnNamingStrategy,
    dialect === "mysql" ? undefined : dialect,
  );
  if (subtypeUniques.length > 0) {
    if (dialect === "mysql") {
      throw mysqlSubtypeUniqueError(obj, tableName, subtypeUniques);
    }
    for (const sub of subtypeUniques) {
      const entry = subtypeUniqueIndexEntry(sub, keyByColumn, names, ctx, pkg, dialect, importModule);
      if (entry !== undefined) callbackEntries.push(entry);
    }
  }

  // index.lookup — always non-unique. Shared `tableLookupIndexesOf` folds every concrete TPH
  // subtype's lookup indexes (at any depth) onto the base table, matching `migrate-ts`.
  for (const { lookup, declarer, holder } of tableLookupIndexesOf(obj, ctx.loadedRoot)) {
    const ownerNames =
      names === undefined || names.resolved.indexes[lookup.name] !== undefined
        ? names
        : (namesRef(declarer, ctx, pkg) ?? (holder !== declarer ? namesRef(holder, ctx, pkg) : undefined));
    const entry = indexEntry(lookup, lookup.fields().map((f) => tphCols.keyFor(holder, f)), /* unique */ false, ownerNames);
    if (entry !== undefined) callbackEntries.push(entry);
  }

  // `migrate.foreignKeyIndexes`: the index migrate gives each foreign key nothing else indexes,
  // under migrate's name, so the mapping declares the indexes the database has. Off (no entry)
  // for a project without the setting.
  for (const fkIndex of foreignKeyIndexesOf(obj, ctx.loadedRoot, ctx.schemaSettings, dialect)) {
    const keys = fkIndex.columns.map((c) => keyByColumn.get(c));
    if (keys.some((k) => k === undefined)) continue;
    callbackEntries.push(
      frag(importName("index", importModule), "(", JSON.stringify(fkIndex.name), ").on(", keys.map((k) => `table.${k}`).join(", "), ")"),
    );
  }

  // Emit table-level CHECK constraints for enum fields. Both halves are composed by
  // `checkEntry` above, which owns the constant-vs-literal decision for the pair.
  // rc.21 (N1): Postgres requires each constraint on a table to have its own name, so two
  // different CHECKs under one name are refused there, as `meta migrate` refuses them. SQLite
  // and D1 accept and enforce both, so both are kept there.
  if (dialect === "postgres") {
    const byName = new Map<string, string>();
    for (const c of checkConstraints) {
      const seen = byName.get(c.key);
      if (seen !== undefined && seen !== c.text) {
        throw new CodegenError(
          `object.entity '${obj.name}': two CHECK constraints are both named '${c.key}' (${seen} | ${c.text}); ` +
            "Postgres requires each constraint on a table to have its own name. Give one a @constraintName.",
        );
      }
      byName.set(c.key, c.text);
    }
  }
  for (const { name, expr } of checkConstraints) {
    const checkSym = importName("check", importModule);
    const sqlSym = importName("sql", "drizzle-orm");
    callbackEntries.push(frag(checkSym, "(", name, ", ", sqlSym, "`", expr, "`)"));
  }

  // Int-backed enum codecs are declared BEFORE the table that references them.
  // Sorted by const name so output is deterministic regardless of field order.
  if (declaredEnumIntCodecs !== undefined) {
    for (const name of enumIntTypes.keys()) declaredEnumIntCodecs.add(name);
    if (usesDurationCodec) declaredEnumIntCodecs.add(DURATION_COLUMN_FN);
    for (const name of jsonDocuments.keys()) declaredEnumIntCodecs.add(name);
  }
  if (usesDurationCodec) writeDurationCustomType(w, dialect, importModule);
  for (const t of [...enumIntTypes.values()].sort((a, b) => a.fnConstName.localeCompare(b.fnConstName))) {
    writeEnumIntCustomType(w, t, importModule, recordShadowed);
  }
  for (const codec of [...jsonDocuments.values()].sort((a, b) => a.fnConstName.localeCompare(b.fnConstName))) {
    writeJsonDocumentCodec(w, codec, importModule);
  }

  w.blank();
  w.open("export const ", varName, " = ", tableCall, "(", tableNameExpr, ", {");
  for (const write of columnWriters) write(w);
  if (callbackEntries.length > 0) {
    // Annotate the callback return type whenever the table declares a composite FK.
    // Two or more tables referencing each other via table-level foreignKey(...) form
    // a circular initializer that TypeScript cannot infer without an explicit return
    // type (TS7022 / TS7024 / TS2769). Tables without a composite FK keep the
    // unannotated callback so their output stays byte-for-byte unchanged.
    if (compositeFks.length > 0) {
      const extraConfigValSym = importType(dialectModule(dialect).extraConfigValue, importModule);
      w.close("}, (table): ", extraConfigValSym, "[] => ", arr(callbackEntries), ");");
    } else {
      w.close("}, (table) => ", arr(callbackEntries), ");");
    }
  } else {
    w.close("});");
  }

  // The relations() block (nothing when the entity has no relations).
  writeRelationsBlock(w, obj, ctx);
}

/** Remember the codec of a JSON column whose documents have renamed fields. */
function collectJsonDocument(
  codecs: Map<string, JsonDocumentCodec>, spec: ColumnSpec, field: MetaField, ctx: RenderContext, pkg: string | undefined, self: MetaObject,
): void {
  if (spec.jsonDocument === undefined) return;
  const codec = jsonDocumentCodec(documentNamesRef(ctx, field, pkg, self), spec.jsonDocument.map, spec.jsonDocument.dataType);
  codecs.set(codec.fnConstName, codec);
}

/** One column of the table: its leading comment and docs, then `<key>: <column expression>,`. */
function writeColumn(w: TsWriter, column: ColumnEntry, docsFor?: MetaField): void {
  if (docsFor !== undefined) writeDocsFor(w, docsFor);
  if (column.leadingComment !== undefined) w.line(`// ${column.leadingComment}`);
  w.line(column.line, ",");
}

/** A rendered column: the `<key>: <expression>` line and the comment the mapper put above it. */
interface ColumnEntry {
  readonly line: Frag;
  readonly leadingComment?: string | undefined;
}

interface FkInfo {
  targetVarName: string;    // e.g., "users"
  targetEntityName: string; // e.g., "User" — used for the import path
  targetPackage: string | undefined; // the target's effective package, for the import path
  targetPkField: string;    // e.g., "id"
}

interface CompositeFkInfo {
  localKeys: readonly string[];
  targetVarName: string;
  targetEntityName: string;
  targetPackage: string | undefined;
  targetKeys: readonly string[];
}

/** Pre-pass: split this entity's effective (own + inherited + TPH-folded) enforced identity.reference
 *  children into single-column FKs (inline `.references()`) and multi-column FKs (table-level `foreignKey()`). */
function buildFkMapForEntity(
  obj: MetaObject,
  ctx: RenderContext,
  tphCols: TphColumnPlan,
): { singleFks: Map<string, FkInfo>; compositeFks: CompositeFkInfo[] } {
  const singleFks = new Map<string, FkInfo>();
  const compositeFks: CompositeFkInfo[] = [];
  const seenComposite = new Set<string>();
  // FR-017 TPH: a discriminator base's table carries every concrete subtype's folded
  // columns (tphColumnPlan), so it carries their FKs too — otherwise a reference
  // declared on a subtype, or on an abstract level between it and the base, lands as a
  // plain column. Same effective, not-already-on-the-base rule as the column fold.
  // A copy: referenceIdentities() is the node's cached array, and loaded metadata is read-only.
  const refs: Array<{ ref: ReturnType<MetaObject["referenceIdentities"]>[number]; holder: MetaObject }> =
    obj.referenceIdentities().map((ref) => ({ ref, holder: obj }));
  const baseRefNames = new Set(refs.map((r) => r.ref.name));
  for (const sub of tphConcreteSubtypes(obj, ctx.loadedRoot)) {
    for (const ref of sub.referenceIdentities()) {
      if (!baseRefNames.has(ref.name)) refs.push({ ref, holder: sub });
    }
  }
  for (const { ref, holder } of refs) {
    // @enforce: false → logical-only reference. Skip the FK emission;
    // the columns stay plain. Drizzle's relations() block (driven by
    // relation-resolver) still includes the relationship for query navigation.
    if (!ref.enforce) continue;
    const fkFieldNames = ref.fields;
    if (fkFieldNames.length === 0) continue;
    // ADR-0059 R7 — the object `@references` binds to, never a short-name lookup.
    const targetObj = refTarget(ref, IDENTITY_REFERENCE_ATTR_REFERENCES);
    if (!isMetaObject(targetObj)) continue;
    // A TPH subtype has no table const of its own; its rows live in the base's table.
    const storage = tphStorageObject(targetObj);
    const targetPackage = effectivePackage(storage);
    if (fkFieldNames.length > 1) {
      const pairs = ref.keyPairs();
      if (pairs === undefined) continue;
      const targetCols = tphColumnPlan(storage, ctx.loadedRoot, ctx.columnNamingStrategy);
      const localKeys = pairs.map((p) => tphCols.keyFor(holder, p.field));
      const targetKeys = pairs.map((p) => targetCols.keyFor(targetObj, p.targetField));
      const dedupeKey = `${localKeys.join(",")}->${storage.resolutionKey()}:${targetKeys.join(",")}`;
      if (seenComposite.has(dedupeKey)) continue;
      seenComposite.add(dedupeKey);
      compositeFks.push({
        localKeys,
        targetVarName: ctx.collectionName(storage),
        targetEntityName: storage.name,
        targetPackage,
        targetKeys,
      });
      continue;
    }
    const fkField = tphCols.keyFor(holder, fkFieldNames[0]!);
    // Two subtypes declaring the same reference onto one column fold to one FK.
    if (singleFks.has(fkField)) continue;
    const targetPkField = ref.resolvedTargetPkField(ctx.loadedRoot) ?? "id";
    singleFks.set(fkField, {
      targetVarName: ctx.collectionName(storage),
      targetEntityName: storage.name,
      targetPackage,
      targetPkField,
    });
  }
  return { singleFks, compositeFks };
}

/**
 * Build a table-level `foreignKey({ columns: [...], foreignColumns: [...] })` entry
 * for a composite (multi-column) reference. Matches single-column `.references()`
 * delete/update rules (none emitted on the schema mapping; `migrate-ts` owns DDL actions).
 */
function buildCompositeFkCallback(
  fk: CompositeFkInfo,
  currentEntityName: string,
  entityPackage: string | undefined,
  ctx: RenderContext,
  importModule: string,
): Frag {
  const foreignKeySym = importName("foreignKey", importModule);
  const localCols = fk.localKeys.map((k) => `table.${k}`).join(", ");
  if (fk.targetEntityName === currentEntityName && fk.targetPackage === entityPackage) {
    const remoteCols = fk.targetKeys.map((k) => `table.${k}`).join(", ");
    return frag(foreignKeySym, "({ columns: [", localCols, "], foreignColumns: [", remoteCols, "] })");
  }
  const targetSpec = crossEntitySpecifier(
    ctx.outputLayout,
    entityPackage,
    fk.targetPackage,
    fk.targetEntityName,
    ctx.extStyle,
  );
  const targetVarSym = importName(fk.targetVarName, targetSpec);
  const remoteParts: Array<string | Frag> = fk.targetKeys.map((k, i) =>
    i === 0 ? frag(targetVarSym, `.${k}`) : frag(", ", targetVarSym, `.${k}`),
  );
  return frag(foreignKeySym, "({ columns: [", localCols, "], foreignColumns: [", ...remoteParts, "] })");
}

/**
 * Build the `primaryKey({ columns: [table.f1, table.f2] })` Frag expression
 * for composite primary keys. Uses an import symbol so the writer tracks the import.
 */
function buildCompositeKeyCallback(
  pkFieldNames: Set<string>,
  importModule: string,
): Frag {
  const primaryKeySym = importName("primaryKey", importModule);
  const columnRefs = Array.from(pkFieldNames)
    .map((f) => `table.${f}`)
    .join(", ");
  return frag(primaryKeySym, "({ columns: [", columnRefs, "] })");
}

/** Build a JS-style object literal string (not JSON.stringify, which quotes every key):
 *  `{ length: 200 }`, not `{ "length": 200 }`. A key that is not a bare identifier keeps
 *  its quotes. Array values get `as const` appended so Drizzle's text(...,{ enum: [...] })
 *  narrows the inferred column type to a literal union instead of bare `string`. Shared by
 *  the table template and the existing-view declaration (`view-decl.ts`). */
export function inlineObjectLiteral(obj: Record<string, unknown>): string {
  const entries = Object.entries(obj).map(([k, v]) => {
    const name = /^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k);
    const lit = inlineLiteral(v);
    return Array.isArray(v) ? `${name}: ${lit} as const` : `${name}: ${lit}`;
  });
  return `{ ${entries.join(", ")} }`;
}

/** A JSON value as a one-line TypeScript literal, spaced as it is written: `["a", "b"]`, `{ a: 1 }`. */
function inlineLiteral(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(inlineLiteral).join(", ")}]`;
  if (v !== null && typeof v === "object") {
    const members = Object.entries(v).map(([k, x]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${inlineLiteral(x)}`);
    return members.length === 0 ? "{}" : `{ ${members.join(", ")} }`;
  }
  return JSON.stringify(v);
}

/** Render one column line (field name + Drizzle column expression). */
/** SQLite "now" for a timestamp column, spelled like Date.toISOString(). Must stay
 *  byte-identical to migrate-ts `SQLITE_ISO_NOW`, which owns the DDL (ADR-0015). */
const SQLITE_ISO_NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

function renderColumn(
  spec: ColumnSpec,
  // §A6 — the column's physical name as an EXPRESSION: either the `<Entity>Names` constant
  // or the same literal as before. Passed in rather than derived here so one call site owns
  // the decision (and the equality check that makes it byte-safe).
  dbNameExpr: Frag,
  field: MetaField,
  ctx: RenderContext,
  isPk: boolean,
  pkGeneration: string | undefined,
  fkInfo: FkInfo | undefined,
  isComposite: boolean,
  entityPackage: string | undefined = undefined,
  // Name of the entity this column belongs to — used to detect a self-referential
  // FK (target entity === this entity), which Drizzle emits without a self-import.
  currentEntityName: string = "",
  // FR-017 Tier 2 — TPH subtype-only column: force nullable (drop .notNull())
  // and suppress any DB default (other-subtype rows must stay NULL here).
  forceNullable: boolean = false,
  // `field.object @storage: flattened`: the Drizzle KEY of a member's column (`shipToStreet`);
  // absent, the key is the field's own name.
  keyName: string = field.name,
  // An increment key's declared `@sequenceStart` / `@sequenceName` (#544); absent, none.
  pkSequence: { start?: number | undefined; name?: string | undefined } = {},
  recordShadowed: boolean = false,
): ColumnEntry {
  // An int-backed field.enum's column function is a LOCAL generated const (the
  // customType helper emitted into this same file), so it must not be imported
  // from drizzle-orm/*-core like a built-in column type would be.
  const fnSym =
    spec.enumIntCustomType !== undefined
      ? spec.enumIntCustomType.fnConstName
      : spec.durationCustomType !== undefined
        ? spec.durationCustomType.fnConstName
        : spec.jsonDocument !== undefined
          ? jsonDocumentCodec(documentNamesRef(ctx, field, entityPackage), spec.jsonDocument.map, spec.jsonDocument.dataType).fnConstName
          : importName(spec.fnName, spec.importModule);

  let baseCall: Frag;
  if (spec.jsonDocument === undefined && spec.fnOptions !== undefined && Object.keys(spec.fnOptions).length > 0) {
    baseCall = frag(fnSym, "(", dbNameExpr, ", ", inlineObjectLiteral(spec.fnOptions), ")");
  } else {
    baseCall = frag(fnSym, "(", dbNameExpr, ")");
  }

  let pkSuffix = "";
  if (isPk) {
    if (pkGeneration === GENERATION_INCREMENT) {
      if (ctx.dialect === "sqlite") {
        // Composite PKs don't use .primaryKey() per-column; table callback owns it.
        pkSuffix = isComposite ? "" : ".primaryKey({ autoIncrement: true })";
      } else if (ctx.dialect === "mysql") {
        // MySQL: an AUTO_INCREMENT column. The generated writes read the new key back
        // with Drizzle's `$returningId()` (MySQL has no RETURNING).
        pkSuffix = isComposite ? ".autoincrement()" : ".primaryKey().autoincrement()";
      } else {
        // Postgres: the column KEEPS the type the column-mapper derived and
        // GAINS the identity clause. It does not get a second spelling.
        //
        // This used to substitute `serial`/`bigserial` for the mapped
        // `integer`/`bigint`, and that was the 1.0 defect wearing another hat:
        // migrate emits `… GENERATED BY DEFAULT AS IDENTITY` (emit/postgres.ts
        // renderColumn) for the same field, and `serial` is NOT that column.
        // `serial` is historical sugar for integer + an owned sequence + a
        // genuine DEFAULT nextval(...); an identity column carries neither a
        // default nor a droppable sequence. So the generated Drizzle schema
        // misrepresented the live PK of every integer-keyed table migrate had
        // created — one question, two doors, two answers, and nothing compared
        // them. migrate owns the DDL (ADR-0015), so codegen is what changes —
        // the same call #293 made when the two named a CHECK constraint
        // differently.
        //
        // The clause is gated on the MAPPED column function rather than on the
        // field subtype, so the two cannot drift apart again: only Drizzle's
        // int family (integer/bigint/smallint, via PgIntColumnBaseBuilder)
        // carries .generatedByDefaultAsIdentity(). A subtype outside that
        // family with @generation:"increment" is a combination Postgres cannot
        // express at all — migrate emits `TEXT GENERATED BY DEFAULT AS
        // IDENTITY` and fails at apply — and the honest thing here is to leave
        // the declared type alone and let that failure be loud, rather than
        // silently substituting an integer column for the declared one.
        pkSuffix = isComposite ? "" : ".primaryKey()";
        if (
          spec.enumIntCustomType === undefined &&
          PG_IDENTITY_CAPABLE_FNS.has(spec.fnName)
        ) {
          pkSuffix += `.generatedByDefaultAsIdentity(${identityOptionsLiteral(pkSequence)})`;
        }
      }
    } else if (pkGeneration === GENERATION_UUID) {
      pkSuffix = isComposite
        ? ""
        : ctx.dialect === "postgres"
          ? ".primaryKey().defaultRandom()"
          // SQLite and MySQL have no uuid default: the id is minted client-side.
          : ".primaryKey().$defaultFn(() => crypto.randomUUID())";
    } else {
      // No generation: natural PK. Composite hands off to table callback.
      pkSuffix = isComposite ? "" : ".primaryKey()";
    }
  }

  let modifiersStr = pkSuffix;
  // No `isUnique` parameter here any more, and its absence is the fix rather than a tidy-up.
  // A single-column `identity.secondary` used to append `.unique()` on top of the constraint
  // migrate already emits under the identity's own name, so codegen declared one constraint
  // the database does not have. When that producer was removed both call sites started
  // passing a literal `false`, leaving a parameter whose every branch was unreachable — a
  // dead switch that reads like a live one. `spec.modifiers` carries whatever uniqueness the
  // column genuinely has, and the loop below is the only thing that applies it.
  for (const m of spec.modifiers) {
    // Single-column PKs imply notNull/unique; avoid emitting them twice.
    // Composite-PK columns are NOT declared with .primaryKey(), so they DO need .notNull().
    if (isPk && !isComposite && (m === ".notNull()" || m === ".unique()")) continue;
    // TPH subtype-only column: never .notNull() / .unique() — rows of other
    // subtypes store NULL, so neither constraint can hold across the table.
    if (forceNullable && (m === ".notNull()" || m === ".unique()")) continue;
    modifiersStr += m;
  }

  // sqlDefaultSegment must be a Frag segment (not a raw string) so the writer tracks
  // the `sql` import via importName(); a raw `.default(sql`...`)` would leave `sql`
  // unresolved in the generated file.
  let sqlDefaultSegment: Frag | null = null;
  if (spec.defaultExpr !== undefined && !isPk && !forceNullable) {
    if (spec.defaultExpr.kind === "now") {
      if (ctx.dialect === "sqlite") {
        const sqlSym = importName("sql", "drizzle-orm");
        // A timestamp column defaults to the ISO UTC form generated code writes, the same
        // expression `meta migrate` puts in the DDL (migrate-ts SQLITE_ISO_NOW).
        sqlDefaultSegment = field.subType === FIELD_SUBTYPE_TIMESTAMP
          ? frag(".default(", sqlSym, "`(", SQLITE_ISO_NOW, ")`)")
          : frag(".default(", sqlSym, "`CURRENT_TIMESTAMP`)");
      } else if (ctx.dialect === "mysql") {
        // MySQL's datetime builder has no defaultNow(); spell the expression default,
        // at the column's millisecond precision.
        const sqlSym = importName("sql", "drizzle-orm");
        sqlDefaultSegment = field.subType === FIELD_SUBTYPE_TIMESTAMP
          ? frag(".default(", sqlSym, "`(CURRENT_TIMESTAMP(3))`)")
          : field.subType === FIELD_SUBTYPE_DATE
            ? frag(".default(", sqlSym, "`(CURRENT_DATE)`)")
            : frag(".default(", sqlSym, "`(CURRENT_TIME)`)");
      } else {
        modifiersStr += `.defaultNow()`;
      }
    } else if (spec.defaultExpr.kind === "arrayLiteral") {
      // isArray field: Drizzle's .array().default(x) (postgres) and
      // .$type<E[]>().default(x) (sqlite json) want a JS array literal, not the
      // raw @default string. Elements are pre-rendered TS source literals.
      // MySQL cannot give a JSON column a literal DEFAULT, so there the array is filled in
      // client-side on insert.
      modifiersStr += ctx.dialect === "mysql"
        ? `.$defaultFn(() => [${spec.defaultExpr.elements.join(", ")}])`
        : `.default([${spec.defaultExpr.elements.join(", ")}])`;
    } else if (spec.defaultExpr.kind === "sqlExpr") {
      const sqlSym = importName("sql", "drizzle-orm");
      // Raw SQL keyword/expression — emit as sql`<raw>` for every dialect. This
      // is also the always-typechecks fallback for an array @default whose shape
      // parseArrayDefault couldn't safely model.
      sqlDefaultSegment = frag(".default(", sqlSym, "`", spec.defaultExpr.raw, "`)");
    } else {
      // literal
      modifiersStr += `.default(${JSON.stringify(spec.defaultExpr.value)})`;
    }
  }

  // FK .references() uses imp() so the writer tracks the cross-entity import.
  let fkRefSegment: Frag | null = null;
  if (fkInfo !== undefined && !isPk) {
    // Always annotate the .references() callback with the dialect's Any*Column return
    // type. Drizzle needs this to break circular type inference — not only for
    // self-referential FKs but also for cross-module circular references (table A → B
    // while B → A), which otherwise surface as TS7022 ("implicitly has type 'any'
    // because it does not have a type annotation and is referenced … in its own
    // initializer") under `strict`. The annotation is a harmless explicit supertype
    // for acyclic FKs, so emitting it unconditionally is safe.
    const anyColType = dialectModule(ctx.dialect).anyColumn;
    // Used only as a return-type annotation → type-only import (t:) so it emits
    // `import type` and doesn't fail tsc under `verbatimModuleSyntax` (TS1484). (#165)
    const anyColSym = importType(anyColType, spec.importModule);
    if (fkInfo.targetEntityName === currentEntityName) {
      // Self-referential FK (e.g. createdBy → this same table): reference the local
      // table const directly — NOT a self-import.
      fkRefSegment = frag(".references((): ", anyColSym, " => ", fkInfo.targetVarName, ".", fkInfo.targetPkField, ")");
    } else {
      const targetSpec = crossEntitySpecifier(
        ctx.outputLayout,
        entityPackage,
        fkInfo.targetPackage,
        fkInfo.targetEntityName,
        ctx.extStyle,
      );
      const targetVarSym = importName(fkInfo.targetVarName, targetSpec);
      fkRefSegment = frag(".references((): ", anyColSym, " => ", targetVarSym, ".", fkInfo.targetPkField, ")");
    }
  }

  // @autoSet fields: emit a $defaultFn so Drizzle inserts stamp the server-side timestamp
  // automatically. This means callers don't need to supply createdAt / updatedAt in INSERT
  // calls — Drizzle fills them in. The stamp's shape must match ctx.timestampMode — the base
  // column type already does (mapColumnType, above) — or a "date" column ends up with a
  // $defaultFn that hands Drizzle a string, which fails to typecheck (reported against an
  // adopting project: TS2322 "Type 'string' is not assignable to type 'Date | SQL<unknown>'",
  // cascading into every generated insert/update query touching the field).
  const autoSet = field.attr(FIELD_ATTR_AUTO_SET);
  const autoSetSuffix = (autoSet === "onCreate" || autoSet === "onUpdate")
    ? ctx.timestampMode === "date"
      ? `.$defaultFn(() => new Date())`
      : `.$defaultFn(() => new Date().toISOString())`
    : "";

  // $type<E[]>() chain — emitted as Frag (not a string modifier) so the writer can
  // hoist the cross-module type import for objectRef variants. Positioned
  // immediately after the baseCall so the chain reads `.text(...).$type<...>().notNull()...`
  // which Drizzle accepts in any order but is conventional for "type narrowing
  // first."
  // The field's `@objectRef` → an imported type symbol, through the shared
  // layout/package/extStyle-aware helper so the .$type<VO> import matches the field's TS type
  // + Zod schema. An unresolved ref falls back to the bare dollarTypeRef `name` in this package.
  const voSym = (name: string) => {
    const refRaw = field.attr(FIELD_ATTR_OBJECT_REF);
    return typeof refRaw === "string"
      ? valueObjectFieldImport(ctx, field, entityPackage, "", true)
      : importType(name, valueObjectModuleSpecifier(undefined, name, entityPackage, ctx.outputLayout, ctx.extStyle));
  };

  let dollarTypeSegment: Frag | string = "";
  if (spec.dollarTypeRef !== undefined) {
    const ref = spec.dollarTypeRef;
    if (ref.kind === "scalar") {
      dollarTypeSegment = `.$type<${ref.tsType}${ref.array ? "[]" : ""}>()`;
    } else if (ref.kind === "objectRef") {
      const refSym = voSym(ref.name);
      dollarTypeSegment = ref.array ? frag(".$type<", refSym, "[]>()") : frag(".$type<", refSym, ">()");
    } else {
      // field.map → Record<string, V>; V is a scalar or a hoisted value-object.
      // A module for an object named `Record` carries a local `Record` that shadows
      // the built-in utility (TS2315), so it emits the identical index signature.
      dollarTypeSegment = "scalar" in ref.value
        ? `.$type<${mapTypeExpression(ref.value.scalar, recordShadowed)}>()`
        : recordShadowed
          ? frag(".$type<{ [key: string]: ", voSym(ref.value.objectRef), " }>()")
          : frag(".$type<Record<string, ", voSym(ref.value.objectRef), ">>()");
    }
  }

  return {
    line: frag(keyName, ": ", baseCall, dollarTypeSegment, modifiersStr, autoSetSuffix, sqlDefaultSegment ?? "", fkRefSegment ?? ""),
    leadingComment: spec.leadingComment,
  };
}

/**
 * rc.21 fix round (I1) — the enum CHECKs of a TPH column several sibling subtypes declare with
 * different checks (each owner a distinct field node), one per owner, guarded by the discriminator
 * values of the subtypes carrying that node and named `<table>_<declarer>_<col>_chk` (a declared
 * `@constraintName` kept): the text `meta migrate` derives (expected-schema.ts buildChecks), up to
 * the quoting its comparator ignores. Undefined when one node owns the column, or every owner's
 * CHECK is the same: the caller emits the plain one.
 */
function guardedSiblingEnumChecks(
  obj: MetaObject, fieldName: string, tableName: string, ctx: RenderContext,
): CheckEntry[] | undefined {
  const plan = tphPlan(obj, ctx.loadedRoot);
  if (plan === null) return undefined;
  const subs = [...plan.subtypes].sort((a, b) => (a.entity.name < b.entity.name ? -1 : a.entity.name > b.entity.name ? 1 : 0));
  const owners: { node: MetaField; values: string[] }[] = [];
  for (const st of subs) {
    // ADR-0039: resolving — a field on an abstract level or a parent subtype is a column too.
    const node = st.entity.fields().find((f) => f.name === fieldName);
    if (node === undefined) continue;
    const owner = owners.find((o) => o.node === node);
    if (owner === undefined) owners.push({ node, values: [st.value] });
    else owner.values.push(st.value);
  }
  if (owners.length < 2) return undefined;
  const specs = owners.map((o) => mapColumnType(o.node, ctx.dialect, ctx.columnNamingStrategy, ctx.timestampMode));
  if (specs.every((sp) => sp.checkConstraint === specs[0]!.checkConstraint)) return undefined;
  const disc = obj.fields().find((f) => f.name === plan.discriminatorField);
  const discCol = disc === undefined ? plan.discriminatorField
    : mapColumnType(disc, ctx.dialect, ctx.columnNamingStrategy, ctx.timestampMode).dbName;
  const literal = (value: string): string => {
    const ints = disc === undefined ? undefined : intValueMapOf(disc);
    const n = ints?.[value];
    if (typeof n === "number") return String(n);
    const stored = disc === undefined ? value : storedEnumValue(disc, value);
    return `'${stored.replace(/'/g, "''")}'`;
  };
  const out: CheckEntry[] = [];
  owners.forEach((o, i) => {
    const check = specs[i]!.checkConstraint;
    if (check === undefined) return;
    const unless = o.values.length === 1
      ? `"${discCol}" <> ${literal(o.values[0]!)}`
      : o.values.map((v) => `("${discCol}" <> ${literal(v)})`).join(" AND ");
    const declared = o.node.attr(VALIDATOR_ATTR_CONSTRAINT_NAME);
    // rc.21 (N2): a qualified default name is fitted to Postgres's 63-byte limit, as migrate fits it.
    const qualified = `${tableName}_${(o.node.parent?.name ?? "subtype").toLowerCase()}_${specs[i]!.dbName}_chk`;
    const name = typeof declared === "string" && declared.length > 0
      ? declared
      : ctx.dialect === "postgres" ? fitPgIdentifier(qualified) : qualified;
    out.push({ name: frag(JSON.stringify(name)), expr: frag("(", unless, ") OR (", check, ")"), key: name, text: `(${unless}) OR (${check})` });
  });
  return out;
}

/**
 * Drizzle's identity options for what the model declares, the same two meta migrate writes
 * (`SEQUENCE NAME … START WITH n`): `{ name: "Old_Id_seq", startWith: 1000 }`, or nothing.
 */
function identityOptionsLiteral(seq: { start?: number | undefined; name?: string | undefined }): string {
  const parts: string[] = [];
  if (seq.name !== undefined) parts.push(`name: ${JSON.stringify(seq.name)}`);
  if (seq.start !== undefined) parts.push(`startWith: ${seq.start}`);
  return parts.length === 0 ? "" : `{ ${parts.join(", ")} }`;
}

/** Escape characters that would break a JS `sql\`...\`` tagged template literal. */
function escapeSqlTemplate(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
}

/** Render one TPH subtype unique index (from `migrate-ts` `subtypeUniqueIndexesOf`) as a Drizzle callback entry. */
function subtypeUniqueIndexEntry(
  sub: SubtypeUniqueIndex,
  keyByColumn: ReadonlyMap<string, string>,
  baseNames: ReturnType<typeof namesRef>,
  ctx: RenderContext,
  pkg: string | undefined,
  dialect: "postgres" | "sqlite",
  importModule: string,
): Frag | undefined {
  const { index: desc, source, kind, declarer, holder } = sub;
  const sqlSym = importName("sql", "drizzle-orm");
  const uniqueIndexSym = importName("uniqueIndex", importModule);

  let target: Frag;
  if (desc.expr !== undefined) {
    target = frag(sqlSym, "`", escapeSqlTemplate(desc.expr), "`");
  } else {
    const keys = desc.columns.map((c) => keyByColumn.get(c));
    if (keys.length === 0 || keys.some((k) => k === undefined)) return undefined;
    const orders = desc.orders;
    const anyDesc = dialect === "postgres" && orders !== undefined && orders.some((o) => o === "desc");
    const colRefs = (keys as string[]).map((k, i) =>
      anyDesc ? `table.${k}.${orders![i] === "desc" ? "desc" : "asc"}()` : `table.${k}`);
    target = frag(colRefs.join(", "));
  }

  let indexName: Frag;
  if (kind === "identity") {
    const declaredIndexName = resolveIndexName(source);
    const ownerNames =
      baseNames === undefined || baseNames.resolved.identities[source.name] !== undefined
        ? baseNames
        : (namesRef(declarer, ctx, pkg) ?? (holder !== declarer ? namesRef(holder, ctx, pkg) : undefined));
    indexName = desc.name === declaredIndexName
      ? indexNameExpr(ownerNames, source)
      : frag(JSON.stringify(desc.name));
  } else {
    indexName = frag(JSON.stringify(desc.name));
  }

  const using = dialect === "postgres" ? desc.using : undefined;
  const head: Frag =
    using !== undefined && using !== "btree"
      ? frag(uniqueIndexSym, "(", indexName, ").using(", JSON.stringify(using), ", ", target, ")")
      : frag(uniqueIndexSym, "(", indexName, ").on(", target, ")");

  return desc.where === undefined
    ? head
    : frag(head, ".where(", sqlSym, "`", escapeSqlTemplate(desc.where), "`)");
}

/** Format the MySQL refusal for TPH subtype unique keys that require partial indexes. */
function mysqlSubtypeUniqueError(
  base: MetaObject,
  tableName: string,
  subtypes: readonly SubtypeUniqueIndex[],
): CodegenError {
  const describeRule = (sub: SubtypeUniqueIndex): string => {
    const rule = sub.kind === "identity"
      ? `identity.secondary "${sub.source.name}" (index "${sub.index.name}")`
      : `field "${sub.declarer.name}.${sub.source.name}" @unique (index "${sub.index.name}")`;
    return `${sub.declarer.resolutionKey()} ${rule} [WHERE ${sub.index.where}]`;
  };
  const list = subtypes.map(describeRule).join("; ");
  return new CodegenError(
    `${ERR_DRIZZLE_UNSUPPORTED_INDEX}: TPH base "${base.resolutionKey()}" (table "${tableName}") has subtype ` +
      `unique key(s) that require a partial unique index, which MySQL does not support: ${list}. ` +
      `An unfiltered unique index on "${tableName}" would wrongly reject rows of other subtypes. ` +
      `Enforce uniqueness in application code or via a generated column in your MySQL DDL, remove the ` +
      `subtype unique key, or move it to "${base.name}" if it applies to every subtype.`,
    { code: ERR_DRIZZLE_UNSUPPORTED_INDEX },
  );
}
