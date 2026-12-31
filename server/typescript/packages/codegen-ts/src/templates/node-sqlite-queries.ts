// node-sqlite-queries.ts: the `<Entity>.sqlite.ts` module, the functions `queriesFile()` writes
// over Drizzle, written as parameterised SQL over a node:sqlite `DatabaseSync` the caller passes in,
// and a `find<Entity>By<Key>` for each unique key.
//
// The module declares its own types and imports the shared support module and nothing else, so it
// runs in a package that installs neither Drizzle, Zod nor MetaObjects. Which functions exist, their
// names and their arguments follow `writeQueriesFile`; which fields a write takes follows the Zod
// insert and update schemas; which fields a list filters and sorts by follows the route allowlists.

import {
  FIELD_ATTR_AUTO_SET, AUTO_SET_ON_CREATE, AUTO_SET_ON_UPDATE,
  FIELD_ATTR_LOCAL_TIME,
  FIELD_ATTR_UNIQUE,
  FIELD_ATTR_VALUE_TYPE,
  FIELD_SUBTYPE_BOOLEAN, FIELD_SUBTYPE_CURRENCY, FIELD_SUBTYPE_DECIMAL, FIELD_SUBTYPE_DOUBLE,
  FIELD_SUBTYPE_ENUM, FIELD_SUBTYPE_FLOAT, FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_MAP, FIELD_SUBTYPE_OBJECT, FIELD_SUBTYPE_TIMESTAMP,
  GENERATION_INCREMENT, GENERATION_UUID, IDENTITY_ATTR_EXPR, IDENTITY_ATTR_GENERATION, IDENTITY_ATTR_WHERE,
  OBJECT_ATTR_DISCRIMINATOR, OBJECT_ATTR_DISCRIMINATOR_VALUE,
  apiPaginationOf,
  isMetaObject,
  opsForField,
  type MetaField,
  type MetaObject,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import { hasByIdQuery, isCredentialField, sentRowHiddenNames, tphHierarchy } from "../api-surface.js";
import { isAppendOnlyObject } from "../append-only.js";
import { isRequired, mapColumnType } from "../column-mapper.js";
import { GENERATED_EDIT_NOTE, GENERATED_HEADER, sidecarComment } from "../constants.js";
import { effectivePackage } from "../docs-paths.js";
import { enumValues } from "../enum-meta.js";
import { flatSurfaceFields, flattenedMembersOf } from "../flattened.js";
import {
  checkParamCollisions, collectionPascal, createFnName, deleteByIdFnName, findByIdFnName, findByKeyFnName, insertPreservingFnName, listFnName,
  reverseFinderFnName, reverseFinderInFnName, safeParamName, tableNameFromEntity, updateFnName,
} from "../naming.js";
import { relativeModuleSpecifier } from "../import-path.js";
import { pkInfoOf, subTypeToTsType } from "../pk-resolver.js";
import { projectionViewName } from "../projection/extract-view-spec.js";
import { isProjection, isWriteThrough } from "../projection/projection-detector.js";
import type { RenderContext } from "../render-context.js";
import { refuseTenantScoped } from "../service-tenancy.js";
import { isReport } from "../source-detect.js";
import { str, TsWriter } from "../writer/ts-writer.js";
import { filterAllowlistRules, sortAllowlistRules } from "./filter-allowlist.js";
import { declaredSortDefaultOrder } from "./filter-shared.js";
import { writeFilterType } from "./filter-type.js";
import { fieldTsTypeString, mapValueTsType } from "./inferred-types.js";
import { localJsonNamesConst, renamedDocumentOf, writeLocalJsonNames } from "./json-names.js";
import { NODE_SQLITE_SUPPORT_MODULE } from "./node-sqlite-support.js";
import { pkPartsOf, reverseFksFor } from "./queries.js";
import { isTphDiscriminatorBase, tphColumnPlan, tphConcreteSubtypes } from "./tph-discriminator.js";
import {
  createTakesNull, hasAutoSetFields, insertSchemaFields, isTphReadNullTolerant, primaryIdentityFieldNames, updateSchemaFields,
  type SchemaFieldShape,
} from "./zod-validators.js";

/** Options controlling what `renderNodeSqliteQueriesFile` emits. */
export interface NodeSqliteQueriesRenderOpts { readonly allFields?: boolean | undefined; }

/** The largest `limit` a list takes when the metadata's `api.pagination` names none, as the routes have it. */
const DEFAULT_MAX_LIMIT = 1000;
/** The same for a report's list (runtime-ts `REPORT_MAX_ROWS`). */
const REPORT_MAX_LIMIT = 10_000;
const ALL_FIELDS_PAGE_KEYS: ReadonlySet<string> = new Set(["limit", "offset", "sort", "onBadRow"]);
const ALL_FIELDS_BRANCH_KEYS: ReadonlySet<string> = new Set(["or", "and"]);
const FILTER_NUMBER_SUBTYPES: ReadonlySet<string> = new Set([FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT, FIELD_SUBTYPE_CURRENCY]);

/** One column the module reads or writes: its field, the key it has in the type, its database name. */
interface Column {
  readonly key: string;
  readonly field: MetaField;
  readonly dbName: string;
  readonly nullable: boolean;
}

/** What the shared function writers need of one object (or one single-table subtype). */
interface Surface {
  readonly obj: MetaObject;
  /** The columns `selectConst` reads. */
  readonly columns: readonly Column[];
  /** The unquoted table or view name `selectConst` reads from. */
  readonly from: string;
  /** Names of the module's constants. */
  readonly columnsConst: string;
  readonly rulesConst: string;
  readonly selectConst: string;
  /** Turns a row into the type: an expression over `row`. */
  readonly decode: (row: string) => string;
  /** A condition every statement carries (a subtype's discriminator), as an expression. */
  readonly scope?: string;
}

export function renderNodeSqliteQueriesFile(obj: MetaObject, ctx: RenderContext, opts: NodeSqliteQueriesRenderOpts = {}): string {
  const w = new TsWriter();
  writeNodeSqliteQueriesFile(w, obj, ctx, opts);
  return w.toString();
}

/** Write {@link renderNodeSqliteQueriesFile}'s module into `w`. */
export function writeNodeSqliteQueriesFile(w: TsWriter, obj: MetaObject, ctx: RenderContext, opts: NodeSqliteQueriesRenderOpts = {}): void {
  refuseTenantScoped("node-sqlite-queries", obj, ctx.loadedRoot, "Use queriesFile(), whose functions take the tenant, or leave the object out with this generator's `filter`.");
  const allFields = opts.allFields === true;
  if (isTphDiscriminatorBase(obj, ctx.loadedRoot)) {
    writeTphFile(w, obj, ctx, allFields);
  } else if (isProjection(obj)) {
    writeReadOnlyFile(w, obj, ctx, allFields);
  } else {
    writeEntityFile(w, obj, ctx, allFields);
  }
}

// ---------------------------------------------------------------------------
// The three shapes
// ---------------------------------------------------------------------------

/** A table's entity; a write-through entity reads its replica view and writes its table. */
function writeEntityFile(w: TsWriter, obj: MetaObject, ctx: RenderContext, allFields: boolean): void {
  const s = support(obj, ctx);
  const throughView = isWriteThrough(obj);
  writeHeader(w, obj, throughView ? "write-through entity (reads the view, writes the table)" : undefined);
  const written = tableColumns(obj, ctx);
  const read = throughView ? viewColumns(obj, ctx) : written;
  const from = throughView ? projectionViewName(obj, ctx.columnNamingStrategy) : tableName(obj, ctx);
  const vos = collectValueObjects([...read, ...written], ctx);

  writeTypes(w, ctx, () => {
    writeReadType(w, obj.name, read, ctx);
    writeInputTypes(w, obj, written, ctx, vos);
    writeFilter(w, obj, read, undefined, ctx, allFields);
  }, vos, s);

  writeColumns(w, "COLUMNS", read, obj, s, ctx);
  if (throughView) writeColumns(w, "TABLE_COLUMNS", written, obj, s, ctx);
  writeTable(w, "TABLE", tableName(obj, ctx), throughView ? "TABLE_COLUMNS" : "COLUMNS", obj, s);
  writeRules(w, "LIST", "COLUMNS", read, obj, ctx, s, allFields);
  writeSelect(w, "SELECT", read, from);

  const surface: Surface = {
    obj, columns: read, from, columnsConst: "COLUMNS", rulesConst: "LIST", selectConst: "SELECT",
    decode: (row) => `${w.use("decodeRow", s)}<${obj.name}>(COLUMNS, ${row})`,
  };
  const reverse = reverseFksFor(obj).flatMap((fk) => [reverseFinderFnName(obj, fk.fkField), reverseFinderInFnName(obj, fk.fkField)]);
  const taken = new Set<string>([
    findByIdFnName(obj.name), listFnName(obj), createFnName(obj.name),
    ...(hasAutoSetFields(obj) ? [insertPreservingFnName(obj.name)] : []),
    ...(!isAppendOnlyObject(obj) ? [updateFnName(obj.name), deleteByIdFnName(obj.name)] : []),
    ...reverse,
  ]);

  writeFindById(w, findByIdFnName(obj.name), surface, ctx);
  writeFindByKeys(w, surface, ctx, obj, taken);
  writeList(w, surface, ctx);
  writeCount(w, surface, ctx, obj, taken);
  const parts = pkPartsOf(obj, ctx);
  const keys = parts.map((p) => p.fieldName);
  const pkParams = parts.map((p) => `${p.fieldName}: ${p.tsType}`).join(", ");
  const pkArgs = keys.join(", ");
  const db = w.useType("DatabaseSync", "node:sqlite");
  // A write-through write re-reads the row through the view, whose derived columns only it computes.
  const reread = (row: string): string[] => {
    return [
      `const written = ${w.use("decodeRow", s)}<${obj.name}>(TABLE_COLUMNS, ${row});`,
      `const where = ${keyWhere(w, s, "COLUMNS", keys, (k) => `written.${k}`)};`,
      `return ${surface.decode(`${w.use("selectOne", s)}(db, { sql: SELECT + " WHERE " + where.sql, params: where.params })!`)};`,
    ];
  };
  const returnRow = (row: string): void => {
    for (const line of throughView ? reread(row) : [`return ${surface.decode(row)};`]) w.line(line);
  };

  w.blank();
  w.block(`export function ${createFnName(obj.name)}(db: ${db}, data: ${createInputName(obj)}): ${obj.name} {`, () => {
    returnRow(`${w.use("insertRow", s)}(db, TABLE, data)`);
  });
  if (hasAutoSetFields(obj)) {
    w.blank();
    w.line("/** A create that keeps the automatic timestamps `data` carries, for an import or a restore. */");
    w.block(`export function ${insertPreservingFnName(obj.name)}(db: ${db}, data: ${createInputName(obj)}): ${obj.name} {`, () => {
      returnRow(`${w.use("insertRow", s)}(db, TABLE, data, true)`);
    });
  }
  writeImport(w, obj, "TABLE", s, ctx, vos, taken, undefined, returnRow);
  if (!isAppendOnlyObject(obj)) {
    writeUpserts(w, surface, written, "TABLE", ctx, obj, taken, undefined, returnRow);
    w.blank();
    w.block(`export function ${updateFnName(obj.name)}(db: ${db}, ${pkParams}, patch: ${obj.name}Patch): ${obj.name} | null {`, () => {
      writeUpdateBody(w, "TABLE", keyWhere(w, s, throughView ? "TABLE_COLUMNS" : "COLUMNS", keys), `${findByIdFnName(obj.name)}(db, ${pkArgs})`, s, returnRow);
    });
    w.blank();
    w.block(`export function ${deleteByIdFnName(obj.name)}(db: ${db}, ${pkParams}): boolean {`, () => {
      w.line(`return ${w.use("deleteRow", s)}(db, TABLE, ${keyWhere(w, s, throughView ? "TABLE_COLUMNS" : "COLUMNS", keys)});`);
    });
  }
  writeReverseFinders(w, surface, ctx);
}

/** A projection or a served report: `list`, `count`, and `find…ById` when a row has a key. */
function writeReadOnlyFile(w: TsWriter, obj: MetaObject, ctx: RenderContext, allFields: boolean): void {
  writeHeader(w, obj, `${isReport(obj) ? "report" : "projection"} (read-only)`);
  const s = support(obj, ctx);
  const read = viewColumns(obj, ctx);
  const from = projectionViewName(obj, ctx.columnNamingStrategy);
  const vos = collectValueObjects(read, ctx);
  writeTypes(w, ctx, () => {
    writeReadType(w, obj.name, read, ctx);
    writeFilter(w, obj, read, undefined, ctx, allFields);
  }, vos, s);
  writeColumns(w, "COLUMNS", read, obj, s, ctx);
  writeRules(w, "LIST", "COLUMNS", read, obj, ctx, s, allFields);
  writeSelect(w, "SELECT", read, from);
  const surface: Surface = {
    obj, columns: read, from, columnsConst: "COLUMNS", rulesConst: "LIST", selectConst: "SELECT",
    decode: (row) => `${w.use("decodeRow", s)}<${obj.name}>(COLUMNS, ${row})`,
  };
  const taken = new Set<string>([...(hasByIdQuery(obj) ? [findByIdFnName(obj.name)] : []), listFnName(obj)]);
  if (hasByIdQuery(obj)) writeFindById(w, findByIdFnName(obj.name), surface, ctx);
  writeFindByKeys(w, surface, ctx, obj, taken);
  writeList(w, surface, ctx);
  writeCount(w, surface, ctx, obj, taken);
}

/** A single-table inheritance base: reads over the union, and each concrete subtype's own functions. */
function writeTphFile(w: TsWriter, base: MetaObject, ctx: RenderContext, allFields: boolean): void {
  // ADR-0039: own — the discriminator identifies the hierarchy level that declares it.
  const disc = base.ownAttr(OBJECT_ATTR_DISCRIMINATOR) as string;
  const s = support(base, ctx);
  const from = tableName(base, ctx);
  const subs = tphConcreteSubtypes(base, ctx.loadedRoot).map((sub) => ({
    sub,
    // ADR-0039: own — the value names this subtype's rows, never a descendant's.
    value: sub.ownAttr(OBJECT_ATTR_DISCRIMINATOR_VALUE) as string,
    prefix: constantName(sub.name),
    columns: tableColumns(sub, ctx),
  }));
  writeHeader(w, base, "single-table inheritance base");
  const shared = [
    ...tableColumns(base, ctx),
    ...tphColumnPlan(base, ctx.loadedRoot, ctx.columnNamingStrategy).columns.map((c) => {
      const col = columnOf(c.field, ctx, base, true);
      return c.key === col.key ? col : { ...col, key: c.key };
    }),
  ];
  const vos = collectValueObjects(subs.flatMap((x) => x.columns), ctx);

  writeTypes(w, ctx, () => {
    for (const { sub, value, columns } of subs) {
      writeReadType(w, sub.name, columns, ctx, { key: disc, value });
      writeInputTypes(w, sub, columns, ctx, vos);
      writeFilter(w, sub, columns, disc, ctx, allFields);
    }
    w.blank();
    w.line(`export type ${base.name} = ${subs.map((x) => x.sub.name).join(" | ") || "never"};`);
    writeFilter(w, base, shared, undefined, ctx, allFields);
  }, vos, s);

  writeColumns(w, "COLUMNS", shared, base, s, ctx);
  writeRules(w, "LIST", "COLUMNS", shared, base, ctx, s, allFields);
  writeSelect(w, "SELECT", shared, from);
  for (const { sub, prefix, columns, value } of subs) {
    writeColumns(w, `${prefix}_COLUMNS`, columns, sub, s, ctx);
    writeTable(w, `${prefix}_TABLE`, from, `${prefix}_COLUMNS`, sub, s);
    writeRules(w, `${prefix}_LIST`, `${prefix}_COLUMNS`, columns, sub, ctx, s, allFields, disc);
    writeSelect(w, `${prefix}_SELECT`, columns, from);
    w.line(`const ${prefix}_ROWS = ${w.use("whereField", s)}(${prefix}_COLUMNS, ${str(disc)}, ${str(value)});`);
  }

  w.blank();
  w.line("/** A row as the subtype its discriminator names. */");
  w.block(`function decode${base.name}(row: ${w.useType("SqliteRow", s)}): ${base.name} {`, () => {
    const discColumn = `COLUMNS.${disc}`;
    w.line(`const type = ${w.use("fromSqlite", s)}(${discColumn}, ${str(disc)}, row[${discColumn}.name]);`);
    w.block("switch (type) {", () => {
      for (const { sub, prefix, value } of subs) {
        w.line(`case ${str(value)}:`);
        w.indented(() => w.line(`return ${w.use("decodeRow", s)}<${sub.name}>(${prefix}_COLUMNS, row);`));
      }
      w.line("default:");
      w.indented(() => w.line(`throw new RangeError(${str(`${base.name}: no subtype has the ${disc} `)} + String(type));`));
    });
  });

  // Seed with every fixed export of the whole TPH module so no generated finder/count/import/upsert collides.
  const taken = new Set<string>([
    `find${base.name}ById`, listFnName(base),
    ...subs.flatMap(({ sub }) => [
      listFnName(sub), `find${sub.name}ById`, `create${sub.name}`,
      ...(!isAppendOnlyObject(sub) ? [`update${sub.name}ById`, `delete${sub.name}ById`] : []),
    ]),
  ]);

  const baseSurface: Surface = {
    obj: base, columns: shared, from, columnsConst: "COLUMNS", rulesConst: "LIST", selectConst: "SELECT",
    decode: (row) => `decode${base.name}(${row})`,
  };
  writeFindById(w, `find${base.name}ById`, baseSurface, ctx);
  writeFindByKeys(w, baseSurface, ctx, base, taken);
  writeList(w, baseSurface, ctx);
  writeCount(w, baseSurface, ctx, base, taken);
  for (const { sub, prefix, columns, value } of subs) {
    const surface: Surface = {
      obj: sub, columns, from, columnsConst: `${prefix}_COLUMNS`, rulesConst: `${prefix}_LIST`, selectConst: `${prefix}_SELECT`,
      decode: (row) => `${w.use("decodeRow", s)}<${sub.name}>(${prefix}_COLUMNS, ${row})`,
      scope: `${prefix}_ROWS`,
    };
    writeSubtypeFns(w, surface, base, { table: `${prefix}_TABLE`, disc, value }, ctx, vos, taken);
  }
}

function writeSubtypeFns(
  w: TsWriter, surface: Surface, base: MetaObject,
  of: { readonly table: string; readonly disc: string; readonly value: string },
  ctx: RenderContext, vos: ReadonlyMap<string, MetaObject>, taken: Set<string>,
): void {
  const { name } = surface.obj;
  const s = support(base, ctx);
  const db = w.useType("DatabaseSync", "node:sqlite");
  const parts = pkPartsOf(base, ctx);
  const pkParams = parts.map((p) => `${p.fieldName}: ${p.tsType}`).join(", ");
  const pkArgs = parts.map((p) => p.fieldName).join(", ");
  const where = `${w.use("whereBoth", s)}(${keyWhere(w, s, surface.columnsConst, parts.map((p) => p.fieldName))}, ${surface.scope})`;
  const pin = { disc: of.disc, value: of.value };
  const returnRow = (row: string): void => { w.line(`return ${surface.decode(row)};`); };
  writeList(w, surface, ctx, base);
  writeCount(w, surface, ctx, base, taken);
  writeFindById(w, `find${name}ById`, surface, ctx, base);
  writeFindByKeys(w, surface, ctx, base, taken);
  w.blank();
  w.block(`export function create${name}(db: ${db}, data: ${createInputName(surface.obj)}): ${name} {`, () => {
    w.line(`return ${surface.decode(`${w.use("insertRow", s)}(db, ${of.table}, { ...data, ${of.disc}: ${str(of.value)} })`)};`);
  });
  writeImport(w, surface.obj, of.table, s, ctx, vos, taken, pin, returnRow);
  if (isAppendOnlyObject(surface.obj)) return;
  writeUpserts(w, surface, surface.columns, of.table, ctx, base, taken, pin, returnRow);
  w.blank();
  w.block(`export function update${name}ById(db: ${db}, ${pkParams}, patch: ${name}Patch): ${name} | null {`, () => {
    writeUpdateBody(w, of.table, where, `find${name}ById(db, ${pkArgs})`, s, returnRow);
  });
  w.blank();
  w.block(`export function delete${name}ById(db: ${db}, ${pkParams}): boolean {`, () => {
    w.line(`return ${w.use("deleteRow", s)}(db, ${of.table}, ${where});`);
  });
}

// ---------------------------------------------------------------------------
// Functions
// ---------------------------------------------------------------------------

function writeUpdateBody(
  w: TsWriter,
  table: string,
  where: string,
  current: string,
  supportSpec: string,
  returnRow: (row: string) => void,
): void {
  w.line(`const row = ${w.use("updateRow", supportSpec)}(db, ${table}, patch, ${where});`);
  w.block('if (row === "unchanged") {', () => w.line(`return ${current};`));
  w.block("if (row === undefined) {", () => w.line("return null;"));
  returnRow("row");
}

/** The condition that names one row: every key column. */
function keyWhere(
  w: TsWriter,
  supportSpec: string,
  columnsConst: string,
  keys: readonly string[],
  valueOf: (key: string) => string = (key) => key,
): string {
  return keys
    .map((k) => `${w.use("whereField", supportSpec)}(${columnsConst}, ${str(k)}, ${valueOf(k)})`)
    .reduce((a, b) => `${w.use("whereBoth", supportSpec)}(${a}, ${b})`);
}

/** `keyed` is the object whose key and package the module goes by: the base, for a subtype. */
function writeFindById(w: TsWriter, fnName: string, surface: Surface, ctx: RenderContext, keyed: MetaObject = surface.obj): void {
  const key = pkPartsOf(keyed, ctx).map((p) => ({ field: p.fieldName, param: p.fieldName, type: p.tsType }));
  writeFindOne(w, fnName, key, surface, support(keyed, ctx));
}

interface DeclaredUniqueKey {
  readonly fields: readonly string[];
  /** On a TPH subtype: true when inherited from the base (unfiltered index), false when subtype-declared (partial index). */
  readonly fromBase?: boolean;
  /** Concrete subtypes sharing a subtype-declared key (for its partial-index WHERE predicate). */
  readonly declarerSubs?: readonly MetaObject[];
}

/**
 * Every unconditional unique key of `obj`: each `identity.secondary` without `@where` or `@expr`,
 * followed by each non-derived field marked `@unique: true`.
 */
function declaredUniqueKeys(
  obj: MetaObject,
  keyed: MetaObject,
  concreteSubs: readonly MetaObject[] = [],
): DeclaredUniqueKey[] {
  const isSub = keyed !== obj;
  const baseSecondaries = isSub ? new Set(keyed.secondaryIdentities()) : undefined;
  const baseUniques = isSub
    ? new Set(keyed.fields().filter((f) => f.attr(FIELD_ATTR_UNIQUE) === true).map((f) => f.name))
    : undefined;
  const out: DeclaredUniqueKey[] = [];
  for (const identity of obj.secondaryIdentities()) {
    if (identity.attr(IDENTITY_ATTR_WHERE) !== undefined || identity.attr(IDENTITY_ATTR_EXPR) !== undefined) continue;
    if (identity.fields.length === 0) continue;
    if (!isSub) {
      out.push({ fields: identity.fields });
      continue;
    }
    const fromBase = baseSecondaries!.has(identity);
    out.push({
      fields: identity.fields,
      fromBase,
      ...(fromBase ? {} : { declarerSubs: concreteSubs.filter((sub) => sub.secondaryIdentities().includes(identity)) }),
    });
  }
  for (const field of obj.fields()) {
    if (field.isDerived() || field.attr(FIELD_ATTR_UNIQUE) !== true) continue;
    if (!isSub) {
      out.push({ fields: [field.name] });
      continue;
    }
    const fromBase = baseUniques!.has(field.name);
    out.push({
      fields: [field.name],
      fromBase,
      ...(fromBase ? {} : { declarerSubs: concreteSubs.filter((sub) => sub.fields().includes(field)) }),
    });
  }
  return out;
}

/**
 * `find<Entity>By<Key>` for each `identity.secondary` without `@where`/`@expr` and each `@unique: true`
 * field. Two keys over the same fields share one function; a name in `taken` stays with its owner.
 */
function writeFindByKeys(w: TsWriter, surface: Surface, ctx: RenderContext, keyed: MetaObject, taken: Set<string>): void {
  const { obj } = surface;
  const columns = new Map(surface.columns.map((c) => [c.key, c.field]));
  for (const { fields } of declaredUniqueKeys(obj, keyed)) {
    const fnName = findByKeyFnName(obj.name, fields);
    if (taken.has(fnName) || !fields.every((f) => columns.has(f))) continue;
    taken.add(fnName);
    const params = checkParamCollisions(obj.name, fields, FINDER_LOCALS);
    const key = fields.map((f) => ({ field: f, param: params.get(f)!, type: tsType(undefined, columns.get(f)!, ctx) }));
    writeFindOne(w, fnName, key, surface, support(keyed, ctx));
  }
}

function writeFindOne(
  w: TsWriter,
  fnName: string,
  key: readonly { readonly field: string; readonly param: string; readonly type: string }[],
  surface: Surface,
  supportSpec: string,
): void {
  const conditions = key.map((k) => `${w.use("whereField", supportSpec)}(${surface.columnsConst}, ${str(k.field)}, ${k.param})`);
  if (surface.scope !== undefined) conditions.push(surface.scope);
  const where = conditions.reduce((a, b) => `${w.use("whereBoth", supportSpec)}(${a}, ${b})`);
  const params = key.map((k) => `, ${k.param}: ${k.type}`).join("");
  w.blank();
  w.block(`export function ${fnName}(db: ${w.useType("DatabaseSync", "node:sqlite")}${params}): ${surface.obj.name} | null {`, () => {
    w.line(`const where = ${where};`);
    w.line(`const row = ${w.use("selectOne", supportSpec)}(db, { sql: ${surface.selectConst} + " WHERE " + where.sql + " LIMIT 1", params: where.params });`);
    w.line(`return row === undefined ? null : ${surface.decode("row")};`);
  });
}

/** The names a finder's body declares. */
const FINDER_LOCALS: ReadonlySet<string> = new Set(["db", "where", "row"]);

function rowKeyType(w: TsWriter, obj: MetaObject, supportSpec: string): string {
  const keys = primaryIdentityFieldNames(obj);
  if (keys.length === 0) return "null";
  const value = w.useType("SqliteValue", supportSpec);
  if (keys.length === 1) return value;
  return `{ ${keys.map((k) => `readonly ${k}: ${value}`).join("; ")} }`;
}

function writeList(w: TsWriter, surface: Surface, ctx: RenderContext, keyed: MetaObject = surface.obj): void {
  const { name } = surface.obj;
  const s = support(keyed, ctx);
  const scope = surface.scope === undefined ? "" : `, ${surface.scope}`;
  const filter = surface.columns.some((c) => c.key === "onBadRow") ? `Omit<${name}Filter, "onBadRow">` : `${name}Filter`;
  const listOpts = `${w.useType("SqliteListOptions", s)}<${rowKeyType(w, keyed, s)}>`;
  w.blank();
  w.block(`export function ${listFnName(surface.obj)}(db: ${w.useType("DatabaseSync", "node:sqlite")}, opts?: ${filter} & ${listOpts}): ${name}[] {`, () => {
    w.line(`const query = ${w.use("listQuery", s)}(${surface.rulesConst}, ${surface.selectConst}, opts${scope});`);
    w.line(`return ${w.use("decodeRows", s)}(${surface.rulesConst}, ${w.use("selectAll", s)}(db, query), (row) => ${surface.decode("row")}, opts?.onBadRow);`);
  });
}

function writeCount(w: TsWriter, surface: Surface, ctx: RenderContext, keyed: MetaObject, taken: Set<string>): void {
  const fnName = `count${collectionPascal(surface.obj)}`;
  if (taken.has(fnName)) return;
  taken.add(fnName);
  const s = support(keyed, ctx);
  const scope = surface.scope === undefined ? "" : `, ${surface.scope}`;
  w.blank();
  w.block(`export function ${fnName}(db: ${w.useType("DatabaseSync", "node:sqlite")}, opts?: ${surface.obj.name}Filter): number {`, () => {
    w.line(`return ${w.use("countRows", s)}(db, ${surface.rulesConst}, ${str(surface.from)}, opts${scope});`);
  });
}

function writeImport(
  w: TsWriter, obj: MetaObject, tableConst: string, supportSpec: string, ctx: RenderContext,
  vos: ReadonlyMap<string, MetaObject>, taken: Set<string>,
  pin: { readonly disc: string; readonly value: string } | undefined, returnRow: (row: string) => void,
): void {
  const genPk = generatedPkParts(obj, ctx);
  const fnName = `import${obj.name}`;
  if (genPk.length === 0 || taken.has(fnName)) return;
  taken.add(fnName);
  const payload = pin === undefined ? "data" : `{ ...data, ${pin.disc}: ${str(pin.value)} }`;
  w.blank();
  w.block(`export function ${fnName}(db: ${w.useType("DatabaseSync", "node:sqlite")}, data: ${importTypeExpr(obj, genPk, vos)}): ${obj.name} {`, () => {
    returnRow(`${w.use("insertRow", supportSpec)}(db, ${tableConst}, ${payload}, true, true)`);
  });
}

function writeUpserts(
  w: TsWriter, surface: Surface, written: readonly Column[], tableConst: string, ctx: RenderContext,
  keyed: MetaObject, taken: Set<string>,
  pin: { readonly disc: string; readonly value: string } | undefined, returnRow: (row: string) => void,
): void {
  const { obj } = surface;
  const s = support(keyed, ctx);
  const db = w.useType("DatabaseSync", "node:sqlite");
  const byKey = new Map(written.map((c) => [c.key, c.field]));
  const writableCreate = new Set(insertSchemaFields(obj).map((f) => f.name));
  const concreteSubs = pin === undefined ? [] : tphConcreteSubtypes(keyed, ctx.loadedRoot);
  const discColName = pin === undefined ? undefined : written.find((c) => c.key === pin.disc)?.dbName;
  const discField = pin === undefined ? undefined : keyed.findField(pin.disc);

  for (const key of declaredUniqueKeys(obj, keyed, concreteSubs)) {
    const { fields } = key;
    const fnName = `upsert${obj.name}By${fields.map((f) => f.charAt(0).toUpperCase() + f.slice(1)).join("And")}`;
    if (taken.has(fnName) || !fields.every((f) => byKey.has(f) && writableCreate.has(f))) continue;
    taken.add(fnName);
    const keyProps = fields.filter((f) => f !== pin?.disc).map((f) => `${f}: ${inputFieldType(byKey.get(f)!, ctx)}`).join("; ");
    const dataType = keyProps.length === 0 ? createInputName(obj) : `${createInputName(obj)} & { ${keyProps} }`;
    const payload = pin === undefined ? "data" : `{ ...data, ${pin.disc}: ${str(pin.value)} }`;
    let upsertOpts = "";
    if (pin !== undefined && surface.scope !== undefined) {
      if (key.fromBase === true) {
        upsertOpts = `, { updateWhere: ${surface.scope} }`;
      } else if (discColName !== undefined) {
        const values = (key.declarerSubs ?? [])
          .map((sub) => sub.ownAttr(OBJECT_ATTR_DISCRIMINATOR_VALUE)).filter((v): v is string => typeof v === "string").sort();
        const codec = discField === undefined ? undefined : mapColumnType(discField, "sqlite").enumIntCustomType;
        const lit = (v: string): string => {
          const stored = codec?.storedByMember?.[v] ?? codec?.intByMember?.[v];
          return typeof stored === "number" ? String(stored) : `'${(typeof stored === "string" ? stored : v).replaceAll("'", "''")}'`;
        };
        const cw = values.length === 1 ? `${quoted(discColName)} = ${lit(values[0]!)}` : `${quoted(discColName)} IN (${values.map(lit).join(", ")})`;
        upsertOpts = `, { conflictWhere: ${str(cw)}${values.length > 1 ? `, updateWhere: ${surface.scope}` : ""} }`;
      }
    }
    w.blank();
    w.block(`export function ${fnName}(db: ${db}, data: ${dataType}): ${obj.name} {`, () => {
      returnRow(`${w.use("upsertRow", s)}(db, ${tableConst}, ${payload}, ${list(fields)}${upsertOpts})`);
    });
  }
}

function writeReverseFinders(w: TsWriter, surface: Surface, ctx: RenderContext): void {
  const { obj } = surface;
  const s = support(obj, ctx);
  const listOpts = `${w.useType("SqliteListOptions", s)}<${rowKeyType(w, obj, s)}>`;
  for (const fk of reverseFksFor(obj)) {
    const db = w.useType("DatabaseSync", "node:sqlite");
    const key = fk.fkField;
    const param = safeParamName(key, FINDER_LOCALS);
    const pluralParam = safeParamName(`${key}s`, FINDER_LOCALS);
    const optsParam = param === "opts" || pluralParam === "opts" ? "listOpts" : "opts";
    const target = fk.target === undefined ? undefined : pkInfoOf(fk.target);
    const type = subTypeToTsType(target?.fieldSubType ?? obj.findField(key)?.subType ?? FIELD_SUBTYPE_LONG);
    const body = (values: string): void => {
      w.line(`const where = ${w.use("whereField", s)}(${surface.columnsConst}, ${str(key)}, ${values});`);
      w.line(`const rows = ${w.use("selectAll", s)}(db, ${w.use("listQuery", s)}(${surface.rulesConst}, ${surface.selectConst}, undefined, where));`);
      w.line(`return ${w.use("decodeRows", s)}(${surface.rulesConst}, rows, (row) => ${surface.decode("row")}, ${optsParam}?.onBadRow);`);
    };
    w.blank();
    w.block(`export function ${reverseFinderFnName(obj, key)}(db: ${db}, ${param}: ${type}, ${optsParam}?: ${listOpts}): ${obj.name}[] {`, () => body(param));
    w.blank();
    w.block(`export function ${reverseFinderInFnName(obj, key)}(db: ${db}, ${pluralParam}: readonly ${type}[], ${optsParam}?: ${listOpts}): ${obj.name}[] {`, () => {
      w.block(`if (${pluralParam}.length === 0) {`, () => w.line("return [];"));
      body(`...${pluralParam}`);
    });
  }
}

// ---------------------------------------------------------------------------
// Constants: columns, tables, list rules, SELECT
// ---------------------------------------------------------------------------

function writeColumns(w: TsWriter, constName: string, columns: readonly Column[], obj: MetaObject, supportSpec: string, ctx: RenderContext): void {
  const s = w.useType("SqliteColumns", supportSpec);
  const keys = new Set(primaryIdentityFieldNames(obj));
  const generation = obj.primaryIdentity()?.attr(IDENTITY_ATTR_GENERATION);
  const keyAuto = generation === GENERATION_UUID ? "uuid" : generation === GENERATION_INCREMENT ? "increment" : undefined;
  w.blank();
  w.block(`const ${constName} = {`, () => {
    for (const c of columns) {
      w.line(`${c.key}: ${columnLiteral(c, keys.has(c.key), keyAuto, ctx)},`);
    }
  }, `} as const satisfies ${s};`);
}

function columnLiteral(c: Column, isKey: boolean, keyAuto: "uuid" | "increment" | undefined, ctx: RenderContext): string {
  const spec = mapColumnType(c.field, "sqlite");
  const codec = spec.enumIntCustomType;
  const parts = [`name: ${str(c.dbName)}`, `kind: ${str(kindOf(c.field))}`];
  if (isKey || isRequired(c.field)) parts.push("notNull: true");
  if (codec !== undefined) {
    const stored = codec.storedByMember ?? codec.intByMember;
    parts.push(`stored: { ${Object.entries(stored).map(([m, v]) => `${str(m)}: ${typeof v === "number" ? v : str(v)}`).join(", ")} }`);
  }
  const autoSet = c.field.attr(FIELD_ATTR_AUTO_SET);
  if (isKey && keyAuto !== undefined) parts.push(`auto: ${str(keyAuto)}`);
  else if (autoSet === AUTO_SET_ON_CREATE || autoSet === AUTO_SET_ON_UPDATE) parts.push(`auto: ${str(autoSet)}`);
  const document = renamedDocumentOf(c.field);
  if (document !== undefined) {
    const names = localJsonNamesConst(ctx.resolveValueObjectName(c.field));
    parts.push(`document: { names: () => ${names}${document.map ? ", map: true" : ""} }`);
  }
  return `{ ${parts.join(", ")} }`;
}

/** The support module's name for how the column holds the field; read off the Drizzle column's own spec. */
function kindOf(field: MetaField): string {
  const spec = mapColumnType(field, "sqlite");
  if (spec.enumIntCustomType !== undefined) return spec.enumIntCustomType.array === undefined ? "enum" : "enumArray";
  if (spec.fnOptions?.["mode"] === "json") return "json";
  if (spec.fnOptions?.["mode"] === "boolean") return "boolean";
  if (spec.durationCustomType !== undefined) return "duration";
  switch (field.subType) {
    case FIELD_SUBTYPE_DECIMAL:
      return "decimal";
    case FIELD_SUBTYPE_TIMESTAMP:
      return field.attr(FIELD_ATTR_LOCAL_TIME) === true ? "text" : "timestamp";
    case FIELD_SUBTYPE_INT:
    case FIELD_SUBTYPE_LONG:
    case FIELD_SUBTYPE_CURRENCY:
      return "integer";
    default:
      return spec.fnName === "text" ? "text" : "number";
  }
}

function writeTable(w: TsWriter, constName: string, dbName: string, columnsConst: string, obj: MetaObject, supportSpec: string): void {
  const created = insertSchemaFields(obj);
  const generation = obj.primaryIdentity()?.attr(IDENTITY_ATTR_GENERATION);
  const keys = generation === GENERATION_UUID || generation === GENERATION_INCREMENT ? primaryIdentityFieldNames(obj) : [];
  const names = (fields: readonly SchemaFieldShape[]): string => list(fields.map((f) => f.name));
  w.blank();
  w.block(`const ${constName}: ${w.useType("SqliteTable", supportSpec)} = {`, () => {
    w.line(`name: ${str(dbName)},`);
    w.line(`columns: ${columnsConst},`);
    w.line(`create: ${list([...keys, ...created.map((f) => f.name)])},`);
    w.line(`required: ${names(created.filter((f) => !f.optional))},`);
    w.line(`update: ${names(updateSchemaFields(obj))},`);
  }, "};");
}

interface AllFieldsFilterEntry { readonly key: string; readonly field: MetaField; readonly ops: readonly string[]; readonly members?: readonly string[] | undefined; }

function allFieldsPlan(
  obj: MetaObject, columns: readonly Column[], exclude: string | undefined, ctx: RenderContext,
): { readonly filter: readonly AllFieldsFilterEntry[]; readonly sort: readonly { readonly key: string; readonly defaultOrder: "asc" | "desc" }[] } {
  const credentials = new Set(sentRowHiddenNames(obj, ctx.loadedRoot));
  const filter: AllFieldsFilterEntry[] = [];
  const sort: { readonly key: string; readonly defaultOrder: "asc" | "desc" }[] = [];
  for (const c of columns) {
    if (c.key === exclude || isCredentialField(c.field) || credentials.has(c.field.name) || ALL_FIELDS_BRANCH_KEYS.has(c.key)) continue;
    const kind = kindOf(c.field);
    const scalar = !c.field.resolvedIsArray() && kind !== "json" && kind !== "enumArray";
    const fieldOps = scalar ? opsForField(c.field) : [];
    const members = scalar && c.field.subType === FIELD_SUBTYPE_ENUM ? enumValues(c.field) : undefined;
    filter.push({ key: c.key, field: c.field, ops: fieldOps.length > 0 ? fieldOps : ["isNull"], ...(members?.length ? { members } : {}) });
    if (fieldOps.length > 0) sort.push({ key: c.key, defaultOrder: declaredSortDefaultOrder(c.field) ?? "asc" });
  }
  return { filter, sort };
}

function writeRules(
  w: TsWriter, constName: string, columnsConst: string, columns: readonly Column[],
  obj: MetaObject, ctx: RenderContext, supportSpec: string, allFields: boolean, exclude?: string,
): void {
  const plan = allFields ? allFieldsPlan(obj, columns, exclude, ctx) : undefined;
  const filterRows = plan !== undefined
    ? plan.filter.map((e) => `${e.key}: { ops: ${list(e.ops)}${e.members === undefined ? "" : `, members: ${list(e.members)}`} },`)
    : filterAllowlistRules(obj, exclude, ctx).map(([name, rule]) => `${name}: { ops: ${list(rule.ops)}${rule.enumValues === undefined ? "" : `, members: ${list(rule.enumValues)}`} },`);
  const sortRows = plan !== undefined
    ? plan.sort.map((e) => `${e.key}: ${str(e.defaultOrder)},`)
    : sortAllowlistRules(obj, exclude, ctx).map(([name, rule]) => `${name}: ${str(rule.defaultOrder ?? "asc")},`);
  const maxLimit = apiPaginationOf(ctx.loadedRoot)?.maxLimit ?? DEFAULT_MAX_LIMIT;
  w.blank();
  w.block(`const ${constName}: ${w.useType("SqliteListRules", supportSpec)} = {`, () => {
    w.line(`columns: ${columnsConst},`);
    writeEntries(w, "filter", filterRows);
    writeEntries(w, "sort", sortRows);
    w.line(`key: ${list(primaryIdentityFieldNames(obj))},`);
    if (!allFields) w.line(`maxLimit: ${isReport(obj) ? REPORT_MAX_LIMIT : maxLimit},`);
  }, "};");
}

function renderAllFieldsFilterMember(field: MetaField, ops: readonly string[]): string {
  const members = field.subType === FIELD_SUBTYPE_ENUM ? enumValues(field) : undefined;
  const tsName = field.subType === FIELD_SUBTYPE_BOOLEAN ? "boolean"
    : FILTER_NUMBER_SUBTYPES.has(field.subType) ? "number"
      : members !== undefined && members.length > 0 ? members.map((m) => str(m)).join(" | ") : "string";
  const elem = tsName.includes(" | ") ? `(${tsName})` : tsName;
  const opEntries = ops.map((op) =>
    op === "in" ? `in?: ${elem}[]` : op === "isNull" ? "isNull?: boolean" : op === "like" ? "like?: string" : `${op}?: ${tsName}`);
  return ops.includes("eq") ? `${tsName} | { ${opEntries.join("; ")} }` : `{ ${opEntries.join("; ")} }`;
}

function writeFilter(
  w: TsWriter, obj: MetaObject, columns: readonly Column[], exclude: string | undefined, ctx: RenderContext, allFields: boolean,
): void {
  if (!allFields) {
    writeFilterType(w, obj, exclude, ctx.loadedRoot);
    return;
  }
  const filterName = `${obj.name}Filter`;
  const plan = allFieldsPlan(obj, columns, exclude, ctx);
  const branchOnly = plan.filter.filter((e) => ALL_FIELDS_PAGE_KEYS.has(e.key));
  const sortUnion = plan.sort.map((e) => str(e.key)).join(" | ");
  const sortType = plan.sort.length === 0
    ? "string | readonly string[]"
    : `(\`\${${sortUnion}}:\${"asc" | "desc"}\` | ${sortUnion}) | readonly (\`\${${sortUnion}}:\${"asc" | "desc"}\` | ${sortUnion})[]`;
  const member = (e: AllFieldsFilterEntry): string => `${e.key}?: ${renderAllFieldsFilterMember(e.field, e.ops)};`;
  const branch = branchOnly.length === 0
    ? filterName
    : `(Omit<${filterName}, ${branchOnly.map((e) => str(e.key)).join(" | ")}> & { ${branchOnly.map(member).join(" ")} })`;

  w.blank();
  w.block(`export type ${filterName} = {`, () => {
    w.line("limit?: number;");
    w.line("offset?: number;");
    w.line(`sort?: ${sortType};`);
    for (const entry of plan.filter) if (!ALL_FIELDS_PAGE_KEYS.has(entry.key)) w.line(member(entry));
    w.line(`or?: ${branch}[];`);
    w.line(`and?: ${branch}[];`);
  }, "};");
}

function writeEntries(w: TsWriter, key: string, entries: readonly string[]): void {
  if (entries.length === 0) w.line(`${key}: {},`);
  else w.block(`${key}: {`, () => entries.forEach((entry) => w.line(entry)), "},");
}

function writeSelect(w: TsWriter, constName: string, columns: readonly Column[], from: string): void {
  w.blank();
  const sql = `SELECT ${columns.map((c) => quoted(c.dbName)).join(", ")} FROM ${quoted(from)}`;
  // Single quotes keep the SQL's own double quotes readable; a name holding a quote or backslash is escaped.
  w.line(`const ${constName} = ${/['\\\n\r]/.test(sql) ? str(sql) : `'${sql}'`};`);
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

function collectValueObjects(columns: readonly Column[], ctx: RenderContext): Map<string, MetaObject> {
  const seen = new Map<string, MetaObject>();
  const collect = (field: MetaField): void => {
    const vo = ctx.resolveValueObject(field);
    if (vo === undefined || !isMetaObject(vo)) return;
    const name = ctx.resolveValueObjectName(field);
    if (seen.has(name)) return;
    seen.set(name, vo);
    vo.fields().forEach(collect);
  };
  columns.forEach((c) => collect(c.field));
  return seen;
}

/** The module's types, then the value objects their JSON columns hold. */
function writeTypes(w: TsWriter, ctx: RenderContext, body: () => void, vos: ReadonlyMap<string, MetaObject>, supportSpec: string): void {
  body();
  for (const [name, vo] of vos) {
    w.blank();
    w.block(`export interface ${name} {`, () => {
      for (const f of vo.fields()) {
        w.line(isRequired(f) ? `${f.name}: ${tsType(vo, f, ctx)};` : `${f.name}?: ${tsType(vo, f, ctx)} | null | undefined;`);
      }
    });
  }
  writeLocalJsonNames(w, vos, () => w.useType("SqliteJsonNames", supportSpec));
}

/** True when a JSON column of `obj`'s rows holds documents whose stored members are renamed. */
export function storesRenamedDocuments(obj: MetaObject, root: MetaRoot): boolean {
  return tphHierarchy(obj, root).some((o) => flatSurfaceFields(o).some((f) => renamedDocumentOf(f) !== undefined));
}

function writeReadType(
  w: TsWriter,
  name: string,
  columns: readonly Column[],
  ctx: RenderContext,
  pin?: { readonly key: string; readonly value: string },
): void {
  w.blank();
  w.block(`export interface ${name} {`, () => {
    for (const c of columns) {
      const type = pin?.key === c.key ? str(pin.value) : `${tsType(undefined, c.field, ctx)}${c.nullable ? " | null" : ""}`;
      w.line(`${c.key}: ${type};`);
    }
  });
}

function generatedPkParts(obj: MetaObject, ctx: RenderContext): readonly { readonly fieldName: string; readonly tsType: string }[] {
  const generation = obj.primaryIdentity()?.attr(IDENTITY_ATTR_GENERATION);
  return generation === GENERATION_INCREMENT || generation === GENERATION_UUID ? pkPartsOf(obj, ctx) : [];
}

function importTypeExpr(
  obj: MetaObject, genPk: readonly { readonly fieldName: string; readonly tsType: string }[], vos: ReadonlyMap<string, MetaObject>,
): string {
  const alias = `${obj.name}Import`;
  return vos.has(alias) ? `${createInputName(obj)} & { ${genPk.map((p) => `${p.fieldName}?: ${p.tsType} | undefined`).join("; ")} }` : alias;
}

function inputFieldType(field: MetaField, ctx: RenderContext): string {
  const declared = tsType(undefined, field, ctx);
  return field.subType === FIELD_SUBTYPE_DECIMAL && !field.resolvedIsArray() ? `${declared} | number` : declared;
}

/** The type a create function of `obj` takes. */
function createInputName(obj: MetaObject): string {
  return `${obj.name}Create${createTakesNull(obj) ? "WithNulls" : ""}`;
}

function writeInputTypes(
  w: TsWriter, obj: MetaObject, columns: readonly Column[], ctx: RenderContext, vos: ReadonlyMap<string, MetaObject>,
): void {
  const byKey = new Map(columns.map((c) => [c.key, c.field]));
  // A decimal is text, so it stays exact; a number is taken too, as the column's own NUMERIC does.
  const type = (key: string): string => inputFieldType(byKey.get(key)!, ctx);
  w.blank();
  w.line(`/** What a create takes. An omitted field keeps its column default${hasAutoSetFields(obj) ? "; the automatic timestamps are stamped" : ""}. */`);
  w.block(`export interface ${obj.name}Create {`, () => {
    for (const f of insertSchemaFields(obj)) {
      if (f.pinnedLiteral !== undefined) continue;
      w.line(f.optional ? `${f.name}?: ${type(f.name)} | undefined;` : `${f.name}: ${type(f.name)};`);
    }
  });
  if (createTakesNull(obj)) {
    const keys = insertSchemaFields(obj).filter((f) => f.nullable === true).map((f) => str(f.name)).join(" | ");
    w.blank();
    w.line(`/** What the create functions accept: ${obj.name}Create, and an explicit null, which stores no value. */`);
    w.line(`export type ${createInputName(obj)} = { [K in keyof ${obj.name}Create]: ${obj.name}Create[K] | (K extends ${keys} ? null : never) };`);
  }
  const genPk = generatedPkParts(obj, ctx);
  if (genPk.length > 0 && !vos.has(`${obj.name}Import`)) {
    const keyProps = genPk.map((p) => `${p.fieldName}?: ${p.tsType} | undefined`).join("; ");
    w.blank();
    w.line(`/** What an import insert takes: ${createInputName(obj)}, plus an optional generated key to keep. */`);
    w.line(`export type ${obj.name}Import = ${createInputName(obj)} & { ${keyProps} };`);
  }
  if (isAppendOnlyObject(obj)) return;
  w.blank();
  w.line("/** What an update may change; an omitted field is left as it is. */");
  w.block(`export interface ${obj.name}Patch {`, () => {
    for (const f of updateSchemaFields(obj)) {
      if (f.autoSet === true) continue;
      w.line(`${f.name}?: ${type(f.name)}${isRequired(byKey.get(f.name)!) ? "" : " | null"} | undefined;`);
    }
  });
}

/** The declared type of a field, naming only types this module declares. */
function tsType(owner: MetaObject | undefined, field: MetaField, ctx: RenderContext): string {
  const vo = ctx.resolveValueObject(field);
  if (field.subType === FIELD_SUBTYPE_OBJECT && vo !== undefined) {
    return `${ctx.resolveValueObjectName(field)}${field.resolvedIsArray() ? "[]" : ""}`;
  }
  if (field.subType === FIELD_SUBTYPE_MAP) {
    return `Record<string, ${vo !== undefined ? ctx.resolveValueObjectName(field) : mapValueTsType(field.attr(FIELD_ATTR_VALUE_TYPE))}>`;
  }
  return fieldTsTypeString(owner?.name ?? "", field);
}

// ---------------------------------------------------------------------------
// Columns and names
// ---------------------------------------------------------------------------

/** The columns of the object's table: its effective fields, flattened value objects by member. */
function tableColumns(obj: MetaObject, ctx: RenderContext): Column[] {
  const flattened = new Map(
    obj.fields().flatMap((f) => flattenedMembersOf(f, ctx.columnNamingStrategy) ?? []).map((m) => [m.key, m.column]),
  );
  return flatSurfaceFields(obj)
    .filter((f) => !f.isDerived())
    .map((f) => columnOf(f, ctx, obj, false, flattened.get(f.name)));
}

/** The columns of the object's view, derived ones included. */
function viewColumns(obj: MetaObject, ctx: RenderContext): Column[] {
  return obj.fields().map((f) => columnOf(f, ctx, obj));
}

function columnOf(field: MetaField, ctx: RenderContext, owner: MetaObject, nullable = false, dbName?: string): Column {
  const spec = mapColumnType(field, "sqlite", ctx.columnNamingStrategy);
  const filled = spec.modifiers.includes(".notNull()") || primaryIdentityFieldNames(owner).includes(field.name);
  return {
    key: field.name,
    field,
    dbName: dbName ?? spec.dbName,
    nullable: nullable || !filled || isTphReadNullTolerant(owner, field),
  };
}

function tableName(obj: MetaObject, ctx: RenderContext): string {
  return obj.dbTable ?? tableNameFromEntity(obj.name, ctx.columnNamingStrategy);
}

function quoted(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function list(values: readonly string[]): string {
  return `[${values.map((v) => str(v)).join(", ")}]`;
}

function writeHeader(w: TsWriter, obj: MetaObject, note?: string): void {
  w.header(
    `// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`,
    `// Source metadata: ${obj.name} (${obj.fqn()})${note === undefined ? "" : ` — ${note}`}`,
    sidecarComment(`${obj.name}.extra.ts`),
  );
}

/** The shared support module's specifier; it sits at the target's root, whatever the object's package. */
function support(obj: MetaObject, ctx: RenderContext): string {
  return relativeModuleSpecifier(ctx.outputLayout, effectivePackage(obj), `./${NODE_SQLITE_SUPPORT_MODULE}`, ctx.extStyle);
}

/** `ToolAuditLog` as `TOOL_AUDIT_LOG`. */
function constantName(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();
}
