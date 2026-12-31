// Queries template — individual CRUD function writers, laid out by the code writer (ADR-0063).
// Each writes one function into a TsWriter; composed into a file by queries-file.ts.

import {
  type MetaObject,
  IDENTITY_REFERENCE_ATTR_REFERENCES,
  isMetaObject,
  refTarget,
  stripPackage,
  timersGenerateOf,
} from "@metaobjectsdev/metadata";
import type { RenderContext } from "@metaobjectsdev/codegen-ts/engine";
import { getPkFields, getPkInfo, pkInfoOf, subTypeToTsType } from "@metaobjectsdev/codegen-ts/engine";
import { supportsReturning } from "@metaobjectsdev/codegen-ts/engine";
import { flatKeyOfPath } from "@metaobjectsdev/codegen-ts/engine";
import {
  findByIdFnName,
  listFnName,
  createFnName,
  insertPreservingFnName,
  updateFnName,
  deleteByIdFnName,
  reverseFinderFnName,
  reverseFinderInFnName,
  checkParamCollisions,
  safeParamName,
  singleRowVarName,
  jsonNameColumnMap,
} from "@metaobjectsdev/codegen-ts/engine";
import { str, TsWriter } from "@metaobjectsdev/codegen-ts/engine";
import { finderTenant, isTenantOwnerField, type FinderTenant } from "./finder-tenant.js";
import { entityModuleSpecifier } from "@metaobjectsdev/codegen-ts/engine";
import { effectivePackage } from "@metaobjectsdev/codegen-ts/engine";
import { httpRuntimeSpecifier } from "@metaobjectsdev/codegen-ts/engine";
import { createTakesNull, hasAutoSetFields } from "./zod-validators.js";

/**
 * Emit a query function block: bare `w.block(sig, body)` when `timers.generate` is off (byte-identical),
 * or wrapped in `return timed("<fqn>", "<op>", async () => { ... });` when `timers.generate` is true.
 */
export function writeQueryBlock(
  w: TsWriter,
  ctx: RenderContext,
  entity: MetaObject,
  op: string,
  signature: string,
  body: () => void,
): void {
  if (!timersGenerateOf(ctx.loadedRoot)) {
    w.block(signature, body);
    return;
  }
  const timed = w.use("timed", httpRuntimeSpecifier("timers", ctx, effectivePackage(entity)));
  w.block(signature, () => {
    w.block(`return ${timed}(${str(entity.resolutionKey())}, ${str(op)}, async () => {`, body, "});");
  });
}

export interface PkPart {
  readonly fieldName: string;
  readonly paramName: string;
  readonly tsType: string;
}

const QUERY_PARAM_LOCALS: ReadonlySet<string> = new Set(["db", "patch", "data", "opts"]);

/** Primary-key parts of `entity` in declared order (falls back to `getPkInfo` for single/implicit PK). */
export function pkPartsOf(entity: MetaObject, ctx: RenderContext): readonly PkPart[] {
  const fields = getPkFields(entity);
  if (fields.length <= 1) {
    const { fieldName, tsType } = getPkInfo(entity, ctx);
    return [{ fieldName, paramName: safeParamName(fieldName, QUERY_PARAM_LOCALS), tsType }];
  }
  const params = checkParamCollisions(entity.name, fields, QUERY_PARAM_LOCALS);
  return fields.map((fieldName) => ({
    fieldName,
    paramName: params.get(fieldName)!,
    tsType: subTypeToTsType(entity.findField(fieldName)?.subType ?? "long"),
  }));
}

/** `eq(v.k, k)` for a single key, or `and(eq(v.k1, k1), eq(v.k2, k2))` for a composite key. */
export function pkWhereExpr(w: TsWriter, varName: string, parts: readonly PkPart[]): string {
  const eq = w.use("eq", "drizzle-orm");
  if (parts.length <= 1) return `${eq}(${varName}.${parts[0]!.fieldName}, ${parts[0]!.paramName})`;
  const and = w.use("and", "drizzle-orm");
  return `${and}(${parts.map((p) => `${eq}(${varName}.${p.fieldName}, ${p.paramName})`).join(", ")})`;
}

// #214 — a write-through entity read-view routes READS to its replica view; the read
// writers below accept an optional `readVar` (the collection to SELECT from). Absent,
// they read the entity's own table (the vanilla path). Writes always target the table,
// so create/update/delete take no such override.
export function writeFindByIdFn(w: TsWriter, entity: MetaObject, ctx: RenderContext, readVar?: string): void {
  const varName = readVar ?? ctx.collectionName(entity);
  const entityName = entity.name;
  const singularVar = singleRowVarName(entityName, varName);
  const parts = pkPartsOf(entity, ctx);
  const pkParams = parts.map((p) => `${p.paramName}: ${p.tsType}`).join(", ");
  const tenant = finderTenant(w, entity, ctx, ...parts.map((p) => p.paramName));
  writeQueryBlock(w, ctx, entity, "findById", `export async function ${findByIdFnName(entityName)}(db: Db, ${tenant.param}${pkParams}): Promise<${entityName} | null> {`, () => {
    w.line(`const [${singularVar}] = await db.select().from(${varName}).where(${tenant.and(pkWhereExpr(w, varName, parts), varName, "read")}).limit(1);`);
    writeReturnRow(w, singularVar, readVar === undefined ? undefined : entity);
  });
}

export function writeListFn(w: TsWriter, entity: MetaObject, ctx: RenderContext, readVar?: string): void {
  const varName = readVar ?? ctx.collectionName(entity);
  // Pluralize the PascalCase entity name, preserving capitalization
  // (e.g., "Category" -> "Categories", not "Categorys").
  const tenant = finderTenant(w, entity, ctx);
  writeQueryBlock(w, ctx, entity, "list", `export async function ${listFnName(entity)}(db: Db, ${tenant.param}opts?: { limit?: number; offset?: number }): Promise<${entity.name}[]> {`, () => {
    writePagedSelect(w, `db.select().from(${varName})${tenant.where(varName, "read")}.$dynamic()`);
    writeReturnRows(w, "q", readVar === undefined ? undefined : entity);
  });
}

/** `if (<cond>) { <stmt> }` — every generated `if` carries braces, even a one-statement one. */
export function writeIf(w: TsWriter, cond: string, stmt: string): void {
  w.block(`if (${cond}) {`, () => w.line(stmt));
}

/** `let q = <select>;` then the optional `limit` / `offset`, the head of every list function. */
export function writePagedSelect(w: TsWriter, select: string): void {
  w.line(`let q = ${select};`);
  writeIf(w, "opts?.limit !== undefined", "q = q.limit(opts.limit);");
  writeIf(w, "opts?.offset !== undefined", "q = q.offset(opts.offset);");
}

/**
 * `z.input<typeof <schema>>` — a write function's typed input, spelled through the schema it
 * parses with. NOT through the entity module's `<Entity>Create` / `<Entity>CreatePreserving`
 * aliases: this primitive's output lands in whatever file an OWNED queries generator
 * composes, and the names in scope there are the ones that owned copy's import line brings
 * in. A copy ejected before 1.0.9 imports `<Entity>InsertSchema` (every version does) but not
 * the aliases, so `data: <Entity>Create` was TS2304 "Cannot find name" in every queries
 * module of an adopter who upgraded. `z` is recorded here as a type-only import.
 */
export function useSchemaInputType(w: TsWriter, schema: string): string {
  return `${w.useType("z", "zod")}.input<typeof ${schema}>`;
}

/**
 * The INSERT body for a dialect without `RETURNING` (MySQL): insert, take the key from the
 * validated row (an assigned key) or from `$returningId()` (an AUTO_INCREMENT or
 * `$defaultFn` key), and read the row back by it.
 */
function writeInsertThenReadBack(w: TsWriter, entity: MetaObject, ctx: RenderContext, varName: string, tenant: FinderTenant): void {
  const parts = pkPartsOf(entity, ctx);
  const source = tenant.stamped("validated");
  w.line(`const [inserted] = await db.insert(${varName}).values(${source}).$returningId();`);
  if (parts.length === 1) {
    const { fieldName: pkField, tsType: pkType } = parts[0]!;
    w.line(`const key = (${source} as { ${pkField}?: ${pkType} }).${pkField} ?? (inserted as { ${pkField}?: ${pkType} } | undefined)?.${pkField};`);
    writeIf(w, "key === undefined", `throw new Error("${entity.name}: the insert produced no ${pkField}");`);
    if (tenant.param !== tenant.insertParam) {
      // The tenant's own create takes no tenant to look the row up with: the new row is its own.
      w.line(`return (await ${findByIdFnName(entity.name)}(db, key, key))!;`);
      return;
    }
    w.line(`return (await ${findByIdFnName(entity.name)}(db, ${tenant.arg}key))!;`);
    return;
  }
  const keys = parts.map((p) => {
    const k = `key_${p.fieldName}`;
    w.line(`const ${k} = (${source} as { ${p.fieldName}?: ${p.tsType} }).${p.fieldName} ?? (inserted as { ${p.fieldName}?: ${p.tsType} } | undefined)?.${p.fieldName};`);
    writeIf(w, `${k} === undefined`, `throw new Error("${entity.name}: the insert produced no ${p.fieldName}");`);
    return k;
  });
  w.line(`return (await ${findByIdFnName(entity.name)}(db, ${tenant.arg}${keys.join(", ")}))!;`);
}

/**
 * The schemas `create<Entity>` and `insertPreserving<Entity>` parse with: the null-taking
 * schemas where the entity's module declares them, else the insert schemas. Recorded as imports
 * here, because an owned queries file composing these writers imports only the insert schemas.
 */
export function useCreateSchemas(w: TsWriter, entity: MetaObject, ctx: RenderContext): { create: string; preserving?: string } {
  const spec = entityModuleSpecifier(ctx.selfTarget, ctx.entityModuleTarget, effectivePackage(entity), entity.name, ctx.extStyle);
  const nulls = ctx.entityCreateBody !== false && createTakesNull(entity) ? "WithNulls" : "";
  return {
    create: w.use(`${entity.name}Insert${nulls}Schema`, spec),
    ...(hasAutoSetFields(entity) && { preserving: w.use(`${entity.name}InsertPreserving${nulls}Schema`, spec) }),
  };
}

/** `expr` with its members renamed by `names` and typed `type`; `expr` itself when there is none to rename. */
function rekeyed(expr: string, names: ReadonlyArray<readonly [string, string]>, type: string): string {
  if (names.length === 0) return expr;
  const mapLit = `{ ${names.map(([from, to]) => `${JSON.stringify(from)}: ${JSON.stringify(to)}`).join(", ")} }`;
  return `Object.fromEntries(Object.entries(${expr}).map(([k, v]) => [(${mapLit} as { [name: string]: string })[k] ?? k, v])) as unknown as ${type}`;
}

/** `const validated = <parsed>;`, with its JSON names turned into the field names the table is keyed by. */
export function writeValidated(w: TsWriter, entity: MetaObject, parsed: string, type: string): void {
  w.line(`const validated = ${rekeyed(parsed, Object.entries(jsonNameColumnMap(entity)), type)};`);
}

/** A row of `view`'s database view, keyed there by field name, as its read type declares it: by JSON name. */
export function viewRow(view: MetaObject, row: string): string {
  return rekeyed(row, Object.entries(jsonNameColumnMap(view)).map(([json, field]) => [field, json] as const), view.name);
}

/** Return the row read by key, or null. `view` is the object whose database view it was read from. */
export function writeReturnRow(w: TsWriter, row: string, view?: MetaObject): void {
  const read = view === undefined ? row : viewRow(view, row);
  w.line(read === row ? `return ${row} ?? null;` : `return ${row} ? ${read} : null;`);
}

/** Return the rows `query` answers. `view` is the object whose database view they are read from. */
export function writeReturnRows(w: TsWriter, query: string, view?: MetaObject): void {
  const read = view === undefined ? "r" : viewRow(view, "r");
  w.line(read === "r" ? `return ${query};` : `return (await ${query}).map((r) => ${read});`);
}

/** A create function over `schemaName`: parse, insert, return the row (read back where there is no `RETURNING`). */
function writeInsertFn(w: TsWriter, entity: MetaObject, ctx: RenderContext, fnName: string, schemaName: string, op: string): void {
  const varName = ctx.collectionName(entity);
  const entityName = entity.name;
  const tenant = finderTenant(w, entity, ctx, "data");
  // Typed with that schema's INPUT type (the entity module's `<Entity>Create`, and null where the
  // create takes one) so a renamed/misspelt field is a compile error at the call site, as
  // `<Entity>Patch` is for update. The schema still parses at runtime (a caller holding
  // `unknown` casts). Spelled via the schema, not the alias — see useSchemaInputType.
  writeQueryBlock(w, ctx, entity, op, `export async function ${fnName}(db: Db, ${tenant.insertParam}data: ${useSchemaInputType(w, schemaName)}): Promise<${entityName}> {`, () => {
    writeValidated(w, entity, `${schemaName}.parse(data)`, `typeof ${varName}.$inferInsert`);
    tenant.checkInsert();
    if (!supportsReturning(ctx.dialect)) {
      writeInsertThenReadBack(w, entity, ctx, varName, tenant);
      return;
    }
    const singularVar = singleRowVarName(entityName, varName);
    w.line(`const [${singularVar}] = await db.insert(${varName}).values(${tenant.stamped("validated")}).returning();`);
    w.line(`return ${singularVar}!;`);
  });
}

export function writeCreateFn(w: TsWriter, entity: MetaObject, ctx: RenderContext): void {
  writeInsertFn(w, entity, ctx, createFnName(entity.name), useCreateSchemas(w, entity, ctx).create, "create");
}

/**
 * #203 — the `insertPreserving<Entity>` escape hatch. Cross-port with the Java /
 * Kotlin / C# / Python ports: emitted ONLY for an entity that declares @autoSet
 * fields, it persists the row WITHOUT the create-time now() stamp — the @autoSet
 * columns are written verbatim from the caller's data — for import / restore /
 * replication paths that must keep the original timestamps. It validates through
 * `<Entity>InsertPreservingSchema` (the preserving-shape schema whose @autoSet
 * columns carry no transform); the normal `create<Entity>` always stamps now().
 */
export function writeInsertPreservingFn(w: TsWriter, entity: MetaObject, ctx: RenderContext): void {
  writeInsertFn(w, entity, ctx, insertPreservingFnName(entity.name), useCreateSchemas(w, entity, ctx).preserving ?? `${entity.name}InsertPreservingSchema`, "insertPreserving");
}

export function writeUpdateFn(w: TsWriter, entity: MetaObject, ctx: RenderContext): void {
  const varName = ctx.collectionName(entity);
  const entityName = entity.name;
  const singularVar = singleRowVarName(entityName, varName);
  const parts = pkPartsOf(entity, ctx);
  const pkNames = parts.map((p) => p.paramName);
  const pkParams = parts.map((p) => `${p.paramName}: ${p.tsType}`).join(", ");
  const pkArgs = pkNames.join(", ");
  const findByIdFn = findByIdFnName(entityName);
  // PATCH contract (FR-035): validate the caller's assignments against the
  // UPDATE schema (all-optional; PK, @mutability readOnly AND writeOnce excluded; no insert-time transforms
  // like @autoSet-onCreate → now() or the InsertSchema's discriminator handling)
  // — NOT `InsertSchema.partial()`. The typed `<Entity>Patch` param makes a
  // renamed/dropped field a compile error at every call site (PATCH-1..4);
  // `.set()` writes ONLY the assigned columns, so an omitted field is untouched.
  const tenant = finderTenant(w, entity, ctx, ...pkNames, "patch");
  const where = `.where(${tenant.and(pkWhereExpr(w, varName, parts), varName, "write")})`;
  writeQueryBlock(w, ctx, entity, "update", `export async function ${updateFnName(entityName)}(db: Db, ${tenant.param}${pkParams}, patch: ${entityName}Patch): Promise<${entityName} | null> {`, () => {
    writeValidated(w, entity, `${entityName}UpdateSchema.parse(patch)`, `Partial<typeof ${varName}.$inferInsert>`);
    w.line("// PATCH-5: an empty patch is a no-op — return the current row rather than let");
    w.line("// Drizzle throw on an empty SET clause.");
    // A built-in row is readable and not writable, so its read is by the write's condition.
    const readWritable = () => {
      w.line(`const [${singularVar}] = await db.select().from(${varName})${where}.limit(1);`);
      w.line(`return ${singularVar} ?? null;`);
    };
    if (tenant.builtIns) {
      w.block("if (Object.keys(validated).length === 0) {", readWritable);
    } else {
      writeIf(w, "Object.keys(validated).length === 0", `return ${findByIdFn}(db, ${tenant.arg}${pkArgs});`);
    }
    tenant.checkUpdate(pkArgs);
    if (supportsReturning(ctx.dialect)) {
      w.line(`const [${singularVar}] = await db.update(${varName}).set(validated)${where}.returning();`);
      w.line(`return ${singularVar} ?? null;`);
    } else {
      w.line("// No RETURNING on this dialect: update, then read the row back (null when absent).");
      w.line(`await db.update(${varName}).set(validated)${where};`);
      if (tenant.builtIns) {
        readWritable();
        return;
      }
      w.line(`return ${findByIdFn}(db, ${tenant.arg}${pkArgs});`);
    }
  });
}

export function writeDeleteByIdFn(w: TsWriter, entity: MetaObject, ctx: RenderContext): void {
  const varName = ctx.collectionName(entity);
  const entityName = entity.name;
  const parts = pkPartsOf(entity, ctx);
  const pkNames = parts.map((p) => p.paramName);
  const pkParams = parts.map((p) => `${p.paramName}: ${p.tsType}`).join(", ");
  const pkArgs = pkNames.join(", ");
  const tenant = finderTenant(w, entity, ctx, ...pkNames);
  const where = `.where(${tenant.and(pkWhereExpr(w, varName, parts), varName, "write")})`;
  writeQueryBlock(w, ctx, entity, "delete", `export async function ${deleteByIdFnName(entityName)}(db: Db, ${tenant.param}${pkParams}): Promise<boolean> {`, () => {
    if (!supportsReturning(ctx.dialect)) {
      w.line("// No RETURNING on this dialect, and the affected-row count's shape is driver-specific:");
      w.line("// report whether the row existed, then delete it.");
      if (tenant.builtIns) {
        w.line(`const existing = await db.select({ key: ${varName}.${parts[0]!.fieldName} }).from(${varName})${where}.limit(1);`);
        writeIf(w, "existing.length === 0", "return false;");
      } else {
        writeIf(w, `(await ${findByIdFnName(entityName)}(db, ${tenant.arg}${pkArgs})) === null`, "return false;");
      }
      w.line(`await db.delete(${varName})${where};`);
      w.line("return true;");
      return;
    }
    w.line("// Use .returning() unconditionally — supported on SQLite ≥3.35 (covers D1, libsql/Turso)");
    w.line("// and Postgres. Result is an array of deleted rows; presence implies success.");
    w.line(`const deleted = await db.delete(${varName})${where}.returning();`);
    w.line("return deleted.length > 0;");
  });
}

/**
 * One reverse FK finder pair (ADR-0038): the entity holding this FK (`E`) gains
 * `find<EPlural>By<FkField>(value)` (single, `WHERE fk = ?`) and
 * `find<EPlural>By<FkField>In(values)` (batched, `WHERE fk IN (…)`, anti-N+1) so
 * the referenced entity `T` can navigate to its referencing `E` rows by calling
 * the finder with a `T` id. Both are plain, framework-free, single-query reads.
 */
interface ReverseFk {
  /** FK FIELD name on this entity (logical), e.g. `currentSceneId`. */
  fkField: string;
  /** Target entity name (the `T` referenced), e.g. `Scene`. An identifier, never a lookup key. */
  targetEntity: string;
  /** The entity `@references` binds to (ADR-0059 R7). Its PK type drives the value TS type. */
  target?: MetaObject | undefined;
}

/** Collect this entity's OWN single-column reverse FK targets, in declaration order. */
export function reverseFksFor(entity: MetaObject): ReverseFk[] {
  const out: ReverseFk[] = [];
  for (const ref of entity.referenceIdentities()) {
    // Composite references cannot be queried safely by a single scalar column.
    if (ref.fields.length !== 1) continue;
    const fkPath = ref.fields[0];
    const targetRef = ref.targetEntity;
    if (!fkPath || !targetRef) continue;
    // A reference over a flattened value-object member names its flat key on the table.
    const fkField = flatKeyOfPath(entity, fkPath);
    const bound = refTarget(ref, IDENTITY_REFERENCE_ATTR_REFERENCES);
    const target = isMetaObject(bound) ? bound : undefined;
    out.push({ fkField, targetEntity: target?.name ?? stripPackage(targetRef), target });
  }
  return out;
}

/** Write the single + batched reverse finders for one FK on `entity`, a blank line between.
 *  `readVar` (#214) routes the SELECT to a write-through entity's replica view; absent, it
 *  reads the entity's own table (vanilla). */
export function writeReverseFinderFns(w: TsWriter, entity: MetaObject, fk: ReverseFk, ctx: RenderContext, readVar?: string): void {
  const varName = readVar ?? ctx.collectionName(entity);
  const entityName = entity.name;
  // The owner's finder would be the list of the one tenant a caller may name, and its batched
  // sibling a read across tenants (ADR-0072): neither is written.
  if (isTenantOwnerField(entity, fk.fkField, ctx)) return;
  const param = safeParamName(fk.fkField, QUERY_PARAM_LOCALS);
  const pluralParam = safeParamName(`${fk.fkField}s`, QUERY_PARAM_LOCALS);
  const tenant = finderTenant(w, entity, ctx, param, pluralParam);
  // The Drizzle table object is keyed by the LOGICAL field name (the DB column
  // name is the argument to integer()/text()), so column access uses fk.fkField.
  // The FK value type is the target entity's PK type (the FK references it). Fall
  // back to the FK field's own subType, then to number (long-shaped key default).
  const targetPk = fk.target === undefined ? undefined : pkInfoOf(fk.target);
  const ownField = entity.findField(fk.fkField);
  const valueType = subTypeToTsType(targetPk?.fieldSubType ?? ownField?.subType ?? "long");
  const eq = w.use("eq", "drizzle-orm");
  const inArray = w.use("inArray", "drizzle-orm");
  const col = `${varName}.${fk.fkField}`;
  const finderOp = `findBy${fk.fkField.charAt(0).toUpperCase()}${fk.fkField.slice(1)}`;
  writeQueryBlock(w, ctx, entity, finderOp, `export async function ${reverseFinderFnName(entity, fk.fkField)}(db: Db, ${tenant.param}${param}: ${valueType}): Promise<${entityName}[]> {`, () => {
    writeReturnRows(w, `db.select().from(${varName}).where(${tenant.and(`${eq}(${col}, ${param})`, varName, "read")})`, readVar === undefined ? undefined : entity);
  });
  w.blank();
  writeQueryBlock(w, ctx, entity, `${finderOp}In`, `export async function ${reverseFinderInFnName(entity, fk.fkField)}(db: Db, ${tenant.param}${pluralParam}: ${valueType}[]): Promise<${entityName}[]> {`, () => {
    writeIf(w, `${pluralParam}.length === 0`, "return [];");
    writeReturnRows(w, `db.select().from(${varName}).where(${tenant.and(`${inArray}(${col}, ${pluralParam})`, varName, "read")})`, readVar === undefined ? undefined : entity);
  });
}
