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
  FIELD_ATTR_VALUE_TYPE,
  FIELD_SUBTYPE_CURRENCY, FIELD_SUBTYPE_DECIMAL, FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_MAP, FIELD_SUBTYPE_OBJECT, FIELD_SUBTYPE_TIMESTAMP,
  GENERATION_UUID, IDENTITY_ATTR_EXPR, IDENTITY_ATTR_GENERATION, IDENTITY_ATTR_WHERE,
  OBJECT_ATTR_DISCRIMINATOR, OBJECT_ATTR_DISCRIMINATOR_VALUE,
  apiPaginationOf,
  isMetaObject,
  type MetaField,
  type MetaObject,
} from "@metaobjectsdev/metadata";
import { hasByIdQuery } from "../api-surface.js";
import { isAppendOnlyObject } from "../append-only.js";
import { isRequired, mapColumnType } from "../column-mapper.js";
import { GENERATED_EDIT_NOTE, GENERATED_HEADER, sidecarComment } from "../constants.js";
import { effectivePackage } from "../docs-paths.js";
import { flatSurfaceFields, flattenedMembersOf } from "../flattened.js";
import {
  createFnName, deleteByIdFnName, findByIdFnName, findByKeyFnName, insertPreservingFnName, listFnName,
  reverseFinderFnName, reverseFinderInFnName, tableNameFromEntity, TS_RESERVED_WORDS, updateFnName,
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
import { writeFilterType } from "./filter-type.js";
import { fieldTsTypeString, mapValueTsType } from "./inferred-types.js";
import { NODE_SQLITE_SUPPORT_MODULE } from "./node-sqlite-support.js";
import { pkPartsOf, reverseFksFor } from "./queries.js";
import { isTphDiscriminatorBase, tphColumnPlan, tphConcreteSubtypes } from "./tph-discriminator.js";
import {
  createTakesNull, hasAutoSetFields, insertSchemaFields, isTphReadNullTolerant, primaryIdentityFieldNames, updateSchemaFields,
  type SchemaFieldShape,
} from "./zod-validators.js";

/** The largest `limit` a list takes when the metadata's `api.pagination` names none, as the routes have it. */
const DEFAULT_MAX_LIMIT = 1000;
/** The same for a report's list (runtime-ts `REPORT_MAX_ROWS`). */
const REPORT_MAX_LIMIT = 10_000;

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
  /** Names of the module's constants. */
  readonly columnsConst: string;
  readonly rulesConst: string;
  readonly selectConst: string;
  /** Turns a row into the type: an expression over `row`. */
  readonly decode: (row: string) => string;
  /** A condition every statement carries (a subtype's discriminator), as an expression. */
  readonly scope?: string;
}

export function renderNodeSqliteQueriesFile(obj: MetaObject, ctx: RenderContext): string {
  const w = new TsWriter();
  writeNodeSqliteQueriesFile(w, obj, ctx);
  return w.toString();
}

/** Write {@link renderNodeSqliteQueriesFile}'s module into `w`. */
export function writeNodeSqliteQueriesFile(w: TsWriter, obj: MetaObject, ctx: RenderContext): void {
  refuseTenantScoped("node-sqlite-queries", obj, ctx.loadedRoot, "Use queriesFile(), whose functions take the tenant, or leave the object out with this generator's `filter`.");
  if (isTphDiscriminatorBase(obj, ctx.loadedRoot)) {
    writeTphFile(w, obj, ctx);
  } else if (isProjection(obj)) {
    writeReadOnlyFile(w, obj, ctx);
  } else {
    writeEntityFile(w, obj, ctx);
  }
}

// ---------------------------------------------------------------------------
// The three shapes
// ---------------------------------------------------------------------------

/** A table's entity; a write-through entity reads its replica view and writes its table. */
function writeEntityFile(w: TsWriter, obj: MetaObject, ctx: RenderContext): void {
  const s = support(obj, ctx);
  const throughView = isWriteThrough(obj);
  writeHeader(w, obj, throughView ? "write-through entity (reads the view, writes the table)" : undefined);
  const written = tableColumns(obj, ctx);
  const read = throughView ? viewColumns(obj, ctx) : written;

  writeTypes(w, ctx, () => {
    writeReadType(w, obj.name, read, ctx);
    writeInputTypes(w, obj, written, ctx);
    writeFilterType(w, obj, undefined, ctx.loadedRoot);
  }, [...read, ...written]);

  writeColumns(w, "COLUMNS", read, obj, s);
  if (throughView) writeColumns(w, "TABLE_COLUMNS", written, obj, s);
  writeTable(w, "TABLE", tableName(obj, ctx), throughView ? "TABLE_COLUMNS" : "COLUMNS", obj, s);
  writeRules(w, "LIST", "COLUMNS", obj, ctx, s);
  writeSelect(w, "SELECT", read, throughView ? projectionViewName(obj, ctx.columnNamingStrategy) : tableName(obj, ctx));

  const surface: Surface = {
    obj, columns: read, columnsConst: "COLUMNS", rulesConst: "LIST", selectConst: "SELECT",
    decode: (row) => `${w.use("decodeRow", s)}<${obj.name}>(COLUMNS, ${row})`,
  };
  writeFindById(w, findByIdFnName(obj.name), surface, ctx);
  const reverse = reverseFksFor(obj).flatMap((fk) => [reverseFinderFnName(obj, fk.fkField), reverseFinderInFnName(obj, fk.fkField)]);
  writeFindByKeys(w, surface, ctx, obj, reverse);
  writeList(w, surface, ctx);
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
  if (!isAppendOnlyObject(obj)) {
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

/** A projection or a served report: `list`, and `find…ById` when a row has a key. */
function writeReadOnlyFile(w: TsWriter, obj: MetaObject, ctx: RenderContext): void {
  writeHeader(w, obj, `${isReport(obj) ? "report" : "projection"} (read-only)`);
  const s = support(obj, ctx);
  const read = viewColumns(obj, ctx);
  writeTypes(w, ctx, () => {
    writeReadType(w, obj.name, read, ctx);
    writeFilterType(w, obj, undefined, ctx.loadedRoot);
  }, read);
  writeColumns(w, "COLUMNS", read, obj, s);
  writeRules(w, "LIST", "COLUMNS", obj, ctx, s);
  writeSelect(w, "SELECT", read, projectionViewName(obj, ctx.columnNamingStrategy));
  const surface: Surface = {
    obj, columns: read, columnsConst: "COLUMNS", rulesConst: "LIST", selectConst: "SELECT",
    decode: (row) => `${w.use("decodeRow", s)}<${obj.name}>(COLUMNS, ${row})`,
  };
  if (hasByIdQuery(obj)) writeFindById(w, findByIdFnName(obj.name), surface, ctx);
  writeFindByKeys(w, surface, ctx);
  writeList(w, surface, ctx);
}

/** A single-table inheritance base: reads over the union, and each concrete subtype's own functions. */
function writeTphFile(w: TsWriter, base: MetaObject, ctx: RenderContext): void {
  // ADR-0039: own — the discriminator identifies the hierarchy level that declares it.
  const disc = base.ownAttr(OBJECT_ATTR_DISCRIMINATOR) as string;
  const s = support(base, ctx);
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

  writeTypes(w, ctx, () => {
    for (const { sub, value, columns } of subs) {
      writeReadType(w, sub.name, columns, ctx, { key: disc, value });
      writeInputTypes(w, sub, columns, ctx);
      writeFilterType(w, sub, disc, ctx.loadedRoot);
    }
    w.blank();
    w.line(`export type ${base.name} = ${subs.map((x) => x.sub.name).join(" | ") || "never"};`);
    writeFilterType(w, base, undefined, ctx.loadedRoot);
  }, subs.flatMap((x) => x.columns));

  writeColumns(w, "COLUMNS", shared, base, s);
  writeRules(w, "LIST", "COLUMNS", base, ctx, s);
  writeSelect(w, "SELECT", shared, tableName(base, ctx));
  for (const { sub, prefix, columns, value } of subs) {
    writeColumns(w, `${prefix}_COLUMNS`, columns, sub, s);
    writeTable(w, `${prefix}_TABLE`, tableName(base, ctx), `${prefix}_COLUMNS`, sub, s);
    writeRules(w, `${prefix}_LIST`, `${prefix}_COLUMNS`, sub, ctx, s, disc);
    writeSelect(w, `${prefix}_SELECT`, columns, tableName(base, ctx));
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

  const baseSurface: Surface = {
    obj: base, columns: shared, columnsConst: "COLUMNS", rulesConst: "LIST", selectConst: "SELECT",
    decode: (row) => `decode${base.name}(${row})`,
  };
  writeFindById(w, `find${base.name}ById`, baseSurface, ctx);
  writeFindByKeys(w, baseSurface, ctx);
  writeList(w, baseSurface, ctx);
  for (const { sub, prefix, columns, value } of subs) {
    const surface: Surface = {
      obj: sub, columns, columnsConst: `${prefix}_COLUMNS`, rulesConst: `${prefix}_LIST`, selectConst: `${prefix}_SELECT`,
      decode: (row) => `${w.use("decodeRow", s)}<${sub.name}>(${prefix}_COLUMNS, ${row})`,
      scope: `${prefix}_ROWS`,
    };
    writeSubtypeFns(w, surface, base, { table: `${prefix}_TABLE`, disc, value }, ctx);
  }
}

function writeSubtypeFns(
  w: TsWriter,
  surface: Surface,
  base: MetaObject,
  of: { readonly table: string; readonly disc: string; readonly value: string },
  ctx: RenderContext,
): void {
  const { name } = surface.obj;
  const s = support(base, ctx);
  const db = w.useType("DatabaseSync", "node:sqlite");
  const parts = pkPartsOf(base, ctx);
  const pkParams = parts.map((p) => `${p.fieldName}: ${p.tsType}`).join(", ");
  const pkArgs = parts.map((p) => p.fieldName).join(", ");
  const where = `${w.use("whereBoth", s)}(${keyWhere(w, s, surface.columnsConst, parts.map((p) => p.fieldName))}, ${surface.scope})`;
  writeList(w, surface, ctx, base);
  writeFindById(w, `find${name}ById`, surface, ctx, base);
  writeFindByKeys(w, surface, ctx, base);
  w.blank();
  w.block(`export function create${name}(db: ${db}, data: ${createInputName(surface.obj)}): ${name} {`, () => {
    w.line(`return ${surface.decode(`${w.use("insertRow", s)}(db, ${of.table}, { ...data, ${of.disc}: ${str(of.value)} })`)};`);
  });
  if (isAppendOnlyObject(surface.obj)) return;
  w.blank();
  w.block(`export function update${name}ById(db: ${db}, ${pkParams}, patch: ${name}Patch): ${name} | null {`, () => {
    writeUpdateBody(w, of.table, where, `find${name}ById(db, ${pkArgs})`, s, (row) => w.line(`return ${surface.decode(row)};`));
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

/**
 * `find<Entity>By<Key>` for each `identity.secondary`. One with a `@where` or an `@expr` is left out:
 * its fields alone do not name one row. Two keys over the same fields share the one function.
 * A name in `taken` (a reverse finder of the same module) stays with its owner, so that key gets none.
 */
function writeFindByKeys(w: TsWriter, surface: Surface, ctx: RenderContext, keyed: MetaObject = surface.obj, taken: readonly string[] = []): void {
  const { obj } = surface;
  const columns = new Map(surface.columns.map((c) => [c.key, c.field]));
  const written = new Set([findByIdFnName(obj.name), ...taken]);
  for (const identity of obj.secondaryIdentities()) {
    if (identity.attr(IDENTITY_ATTR_WHERE) !== undefined || identity.attr(IDENTITY_ATTR_EXPR) !== undefined) continue;
    const { fields } = identity;
    const fnName = findByKeyFnName(obj.name, fields);
    if (fields.length === 0 || written.has(fnName) || !fields.every((f) => columns.has(f))) continue;
    written.add(fnName);
    const key = fields.map((f) => ({ field: f, param: paramName(f), type: tsType(undefined, columns.get(f)!, ctx) }));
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

/** A key field as a parameter name. */
function paramName(field: string): string {
  return FINDER_LOCALS.has(field) || TS_RESERVED_WORDS.has(field) ? `${field}Value` : field;
}

function writeList(w: TsWriter, surface: Surface, ctx: RenderContext, keyed: MetaObject = surface.obj): void {
  const { name } = surface.obj;
  const s = support(keyed, ctx);
  const scope = surface.scope === undefined ? "" : `, ${surface.scope}`;
  w.blank();
  w.block(`export function ${listFnName(surface.obj)}(db: ${w.useType("DatabaseSync", "node:sqlite")}, opts?: ${name}Filter): ${name}[] {`, () => {
    w.line(`const query = ${w.use("listQuery", s)}(${surface.rulesConst}, ${surface.selectConst}, opts${scope});`);
    w.line(`return ${w.use("selectAll", s)}(db, query).map((row) => ${surface.decode("row")});`);
  });
}

function writeReverseFinders(w: TsWriter, surface: Surface, ctx: RenderContext): void {
  const { obj } = surface;
  const s = support(obj, ctx);
  for (const fk of reverseFksFor(obj)) {
    const db = w.useType("DatabaseSync", "node:sqlite");
    const key = fk.fkField;
    const target = fk.target === undefined ? undefined : pkInfoOf(fk.target);
    const type = subTypeToTsType(target?.fieldSubType ?? obj.findField(key)?.subType ?? FIELD_SUBTYPE_LONG);
    const body = (values: string): void => {
      w.line(`const where = ${w.use("whereField", s)}(${surface.columnsConst}, ${str(key)}, ${values});`);
      w.line(`const rows = ${w.use("selectAll", s)}(db, { sql: ${surface.selectConst} + " WHERE " + where.sql, params: where.params });`);
      w.line(`return rows.map((row) => ${surface.decode("row")});`);
    };
    w.blank();
    w.block(`export function ${reverseFinderFnName(obj, key)}(db: ${db}, ${key}: ${type}): ${obj.name}[] {`, () => body(key));
    w.blank();
    w.block(`export function ${reverseFinderInFnName(obj, key)}(db: ${db}, ${key}s: readonly ${type}[]): ${obj.name}[] {`, () => {
      w.block(`if (${key}s.length === 0) {`, () => w.line("return [];"));
      body(`...${key}s`);
    });
  }
}

// ---------------------------------------------------------------------------
// Constants: columns, tables, list rules, SELECT
// ---------------------------------------------------------------------------

function writeColumns(w: TsWriter, constName: string, columns: readonly Column[], obj: MetaObject, supportSpec: string): void {
  const s = w.useType("SqliteColumns", supportSpec);
  const keys = new Set(primaryIdentityFieldNames(obj));
  const uuidKey = obj.primaryIdentity()?.attr(IDENTITY_ATTR_GENERATION) === GENERATION_UUID;
  w.blank();
  w.block(`const ${constName} = {`, () => {
    for (const c of columns) {
      w.line(`${c.key}: ${columnLiteral(c, keys.has(c.key), uuidKey)},`);
    }
  }, `} as const satisfies ${s};`);
}

function columnLiteral(c: Column, isKey: boolean, uuidKey: boolean): string {
  const spec = mapColumnType(c.field, "sqlite");
  const codec = spec.enumIntCustomType;
  const parts = [`name: ${str(c.dbName)}`, `kind: ${str(kindOf(c.field))}`];
  if (isKey || isRequired(c.field)) parts.push("notNull: true");
  if (codec !== undefined) {
    const stored = codec.storedByMember ?? codec.intByMember;
    parts.push(`stored: { ${Object.entries(stored).map(([m, v]) => `${str(m)}: ${typeof v === "number" ? v : str(v)}`).join(", ")} }`);
  }
  const autoSet = c.field.attr(FIELD_ATTR_AUTO_SET);
  if (isKey && uuidKey) parts.push('auto: "uuid"');
  else if (autoSet === AUTO_SET_ON_CREATE || autoSet === AUTO_SET_ON_UPDATE) parts.push(`auto: ${str(autoSet)}`);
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
  const keys = obj.primaryIdentity()?.attr(IDENTITY_ATTR_GENERATION) === GENERATION_UUID ? primaryIdentityFieldNames(obj) : [];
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

function writeRules(w: TsWriter, constName: string, columnsConst: string, obj: MetaObject, ctx: RenderContext, supportSpec: string, exclude?: string): void {
  const filter = filterAllowlistRules(obj, exclude, ctx);
  const sort = sortAllowlistRules(obj, exclude, ctx);
  const maxLimit = apiPaginationOf(ctx.loadedRoot)?.maxLimit ?? DEFAULT_MAX_LIMIT;
  w.blank();
  w.block(`const ${constName}: ${w.useType("SqliteListRules", supportSpec)} = {`, () => {
    w.line(`columns: ${columnsConst},`);
    writeEntries(w, "filter", filter.map(([name, rule]) => {
      const members = rule.enumValues === undefined ? "" : `, members: ${list(rule.enumValues)}`;
      return `${name}: { ops: ${list(rule.ops)}${members} },`;
    }));
    writeEntries(w, "sort", sort.map(([name, rule]) => `${name}: ${str(rule.defaultOrder ?? "asc")},`));
    w.line(`key: ${list(primaryIdentityFieldNames(obj))},`);
    w.line(`maxLimit: ${isReport(obj) ? REPORT_MAX_LIMIT : maxLimit},`);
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

/** The module's types, then the value objects their JSON columns hold. */
function writeTypes(w: TsWriter, ctx: RenderContext, body: () => void, columns: readonly Column[]): void {
  body();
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
  for (const [name, vo] of seen) {
    w.blank();
    w.block(`export interface ${name} {`, () => {
      for (const f of vo.fields()) {
        w.line(isRequired(f) ? `${f.name}: ${tsType(vo, f, ctx)};` : `${f.name}?: ${tsType(vo, f, ctx)} | null | undefined;`);
      }
    });
  }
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

/** The type a create function of `obj` takes. */
function createInputName(obj: MetaObject): string {
  return `${obj.name}Create${createTakesNull(obj) ? "WithNulls" : ""}`;
}

function writeInputTypes(w: TsWriter, obj: MetaObject, columns: readonly Column[], ctx: RenderContext): void {
  const byKey = new Map(columns.map((c) => [c.key, c.field]));
  // A decimal is text, so it stays exact; a number is taken too, as the column's own NUMERIC does.
  const type = (key: string): string => {
    const field = byKey.get(key)!;
    const declared = tsType(undefined, field, ctx);
    return field.subType === FIELD_SUBTYPE_DECIMAL && !field.resolvedIsArray() ? `${declared} | number` : declared;
  };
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
