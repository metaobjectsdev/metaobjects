// FR-015 — render a typed wrapper function for an entity backed by a stored
// procedure or table function. One generated file per callable entity:
//
//   import { sql } from "drizzle-orm";
//   import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
//   import type { StageSummaryArgs } from "./StageSummaryArgs.js";
//   import { type StageSummary, StageSummarySchema } from "./StageSummary.js";
//
//   export async function callStageSummary(
//     db: PgDatabase<PgQueryResultHKT, Record<string, unknown>>,
//     args: StageSummaryArgs,
//   ): Promise<StageSummary[]> {
//     const r = await db.execute(
//       sql`SELECT * FROM fn_stage_summary(${args.consignmentId}, ${args.asOfDate})`,
//     );
//     return r.rows.map((row) => StageSummarySchema.parse(row));
//   }
//
// Zero-argument procs (no @parameterRef) emit a no-args version that drops the
// `args` parameter and calls `fn_x()`.

import {
  primaryRdbSource,
  type MetaObject,
  type MetaSource,
  isMetaRoot,
  isMetaSource,
  resolveColumnName,
  SOURCE_ATTR_PARAMETER_REF,
  SOURCE_KIND_STORED_PROC,
  SOURCE_KIND_TABLE_FUNCTION,
  TYPE_FIELD,
  TYPE_SOURCE,
  OBJECT_SUBTYPE_VALUE,
  refTarget,
} from "@metaobjectsdev/metadata";
import { GENERATED_HEADER } from "../constants.js";
import { crossEntitySpecifier, entityOutputPath } from "../import-path.js";
import { valueObjectImport } from "./value-object-import.js";
import { str, TsWriter } from "../writer/ts-writer.js";
import { documentNamesRef, JSON_NAMES_MODULE, nestedNames, renamedDocumentOf, siblingJsonNames, writeProvidedJsonNames } from "./json-names.js";
import { flatSurfaceFields } from "../flattened.js";
import { resolveObjectNames } from "../names.js";
import type { RenderContext } from "../render-context.js";
import { effectivePackage } from "../docs-paths.js";
import { subTypeToTsType } from "../pk-resolver.js";
import { readsBuiltIns, tenantOfModel, tenantScopedClassOf } from "../service-tenancy.js";

const CALLABLE_KINDS: ReadonlySet<string> = new Set([
  SOURCE_KIND_STORED_PROC,
  SOURCE_KIND_TABLE_FUNCTION,
]);

/** Return true when this entity is backed by a callable source (stored
 *  procedure or table function). Used by the generator factory to filter. */
export function isCallableEntity(entity: MetaObject): boolean {
  const src = callableSource(entity);
  return src !== undefined;
}

function callableSource(entity: MetaObject): MetaSource | undefined {
  // ADR-0039: resolving — an entity may inherit its callable source.rdb via extends.
  for (const child of entity.children()) {
    if (child.type !== TYPE_SOURCE) continue;
    // isMetaSource, not `instanceof`: a split @metaobjectsdev/metadata tree would
    // make the class check false and silently emit no callable wrapper.
    if (!isMetaSource(child)) continue;
    if (CALLABLE_KINDS.has(child.effectiveKind)) return child;
  }
  return undefined;
}

/** Render the full file content for an entity's callable wrapper. Caller
 *  is responsible for formatting (prettier / biome) and writing to disk.
 *
 *  `ctx` is optional only so the pre-existing callers that render a wrapper in isolation
 *  keep compiling; with it absent the physical name is spelled literally, which is the
 *  same documented fallback as running with `namesFile()` out of the suite. */
export function renderCallableFile(entity: MetaObject, ctx?: RenderContext): string {
  const w = new TsWriter();
  writeCallableFile(w, entity, ctx);
  return w.toString();
}

/** Write {@link renderCallableFile}'s module, header included, into `w`. */
export function writeCallableFile(w: TsWriter, entity: MetaObject, ctx?: RenderContext): void {
  // Run the primary-source DIVERGENCE refusal before resolving a physical name.
  // `callableSource` selects by @kind with NO role filter, so it is a THIRD door into
  // "what relation does this object name" — and it is reached by `callableFile()` alone,
  // with no table-name resolver anywhere on the path. Without this an object whose
  // @role: primary sources disagree emitted a wrapper bound to the inherited parent's
  // procedure, on a model every other tier refuses. A refusal that depends on which
  // generators ran is not a refusal.
  //
  // The SELECTION below is deliberately unchanged: divergence is about the NAME, while
  // this function additionally asks "which source is callable?". Same shape as
  // MetaObject.dbTable and the JVM/C# findPrimaryWritableSource.
  primaryRdbSource(entity);
  const source = callableSource(entity);
  if (source === undefined) {
    throw new Error(
      `renderCallableFile: entity "${entity.name}" has no source.rdb with @kind: "storedProc" or "tableFunction"`,
    );
  }

  const procName = source.physicalName;
  // ADR-0039: resolving — a source may inherit @parameterRef via extends.
  const argsRef = source.attr(SOURCE_ATTR_PARAMETER_REF);
  const argsRefValue = typeof argsRef === "string" && argsRef !== "" ? argsRef : undefined;

  // ADR-0059 R7: the parameter value-object the loader bound, never a short-name match.
  const argsTarget = argsRefValue !== undefined ? refTarget(source, SOURCE_ATTR_PARAMETER_REF) : undefined;
  const argsObject =
    argsTarget !== undefined && argsTarget.subType === OBJECT_SUBTYPE_VALUE
      ? (argsTarget as MetaObject)
      : undefined;
  // The generated type is named after the object, not the reference spelling.
  const argsObjectName = argsObject?.name ?? argsRefValue;

  // Build the parameter list for the SQL call site. Declaration order = arg
  // order. Empty when argsObject is undefined (zero-arg proc).
  // ADR-0039: resolving — a value object may inherit fields via extends (shape reuse).
  const paramFieldNames: string[] = argsObject
    ? argsObject.children()
        .filter((c) => c.type === TYPE_FIELD)
        .map((f) => f.name)
    : [];

  // Rows that carry a tenant (ADR-0072): the wrapper takes the tenant, keeps only its rows, and hands
  // it to the procedure when the parameters declare a field with the owner's name.
  const root = ctx?.loadedRoot ?? entity.root();
  const scope = isMetaRoot(root) ? tenantScopedClassOf(entity, root) : undefined;
  const tenantKey = scope !== undefined && isMetaRoot(root) ? tenantOfModel(root)?.keyField : undefined;
  const ownerParam = scope !== undefined && paramFieldNames.includes(scope.ownerField) ? scope.ownerField : undefined;

  w.header(`// ${GENERATED_HEADER}`);
  const sql = w.use("sql", "drizzle-orm");
  const pgDatabase = w.useType("PgDatabase", "drizzle-orm/pg-core");
  const pgQueryResult = w.useType("PgQueryResultHKT", "drizzle-orm/pg-core");
  const sqlArgList = paramFieldNames.map((n) => (n === ownerParam ? "\${tenantId}" : `\${args.${n}}`)).join(", ");

  // §A6 — reference `<Entity>Names.sources.primary.proc` rather than spelling the
  // procedure a SECOND time. `crossEntitySpecifier` is the same helper `namesRef` uses, so
  // the specifier (and its extension style) cannot drift from every other generator's.
  const namesConst =
    ctx !== undefined && ctx.includeNames &&
    resolveObjectNames(entity, ctx.columnNamingStrategy) !== undefined
      ? w.use(`${entity.name}Names`, crossEntitySpecifier(
        ctx.selfTarget.outputLayout, effectivePackage(entity), effectivePackage(entity),
        `${entity.name}.names`, ctx.extStyle,
      ))
      : undefined;
  // The identifier must stay an IDENTIFIER. A bare interpolation into drizzle's `sql` tag
  // binds a PARAMETER, so `sql`SELECT * FROM ${Names.sources.primary.proc}(…)`` would send the procedure
  // name as a query argument and produce SQL that cannot execute. `sql.raw` splices text.
  // `sql.identifier` is deliberately not used: it quotes, which changes the statement.
  const procNameExpr = namesConst === undefined ? procName : `\${${sql}.raw(${namesConst}.name)}`;

  const fnName = `call${entity.name}`;
  // The entity module's schema and type.
  const entityModule = `./${entity.name}.js`;
  const projectionSchemaName = w.use(`${entity.name}Schema`, entityModule);
  const projectionType = w.useType(entity.name, entityModule);

  // The args type lives in its own value object's module, which may be another package's: with a
  // render context it is imported from there, under its local name (aliased when another object
  // shares the short name — the result type can be one).
  const argsVo = argsObject !== undefined && ctx !== undefined
    ? valueObjectImport(ctx, argsObject, entityOutputPath(ctx.selfTarget.outputLayout, effectivePackage(entity), `${entity.name}.callable.ts`))
    : undefined;
  const argsTypeName = argsVo !== undefined
    ? w.useType(argsVo.exported, argsVo.specifier, argsVo.name)
    : argsObject
      ? w.useType(argsObjectName!, `./${argsObjectName}.js`)
      : undefined;

  // The `db` parameter type carries the same open-type-argument rule as the queries
  // file's `Db` alias (see dialect-module.ts `writeDbType`): `PgDatabase` is the
  // base every PG driver extends, and the schema parameter stays at Drizzle's own bound
  // `Record<string, unknown>` — NOT its `Record<string, never>` default, which rejects the
  // idiomatic `drizzle(client, { schema })` db with TS2345 and makes this callable
  // uninvokable. Uncompilable generated code is indistinguishable from unused generated
  // code, so this parameter must never be narrowed back.
  const db = `db: ${pgDatabase}<${pgQueryResult}, Record<string, unknown>>`;
  const tenantParam = tenantKey === undefined ? "" : `, tenantId: ${subTypeToTsType(tenantKey.subType)}`;
  const argsType = ownerParam === undefined ? argsTypeName : `Omit<${argsTypeName}, "${ownerParam}">`;
  const signature = argsType === undefined ? `${db}${tenantParam}` : `${db}${tenantParam}, args: ${argsType}`;
  const tenantWhere = (): string => {
    const owner = scope === undefined ? undefined : entity.findField(scope.ownerField);
    if (scope === undefined || owner === undefined) return "";
    const column = namesConst === undefined
      ? JSON.stringify(resolveColumnName(owner, ctx?.columnNamingStrategy))
      : `${namesConst}.fields.${owner.name}.column`;
    const ident = `\${${sql}.identifier(${column})}`;
    return readsBuiltIns(scope) ? ` WHERE (${ident} = \${tenantId} OR ${ident} IS NULL)` : ` WHERE ${ident} = \${tenantId}`;
  };

  const kind = source.effectiveKind === SOURCE_KIND_STORED_PROC ? "stored procedure" : "table function";
  const documents = ctx === undefined ? [] : flatSurfaceFields(entity).filter((f) => renamedDocumentOf(f) !== undefined);
  if (ctx !== undefined) {
    writeProvidedJsonNames(w, documents.map((f) => renamedDocumentOf(f)!.target), (obj) => {
      const table = siblingJsonNames(ctx, obj, effectivePackage(entity));
      return w.use(table.local, table.from);
    });
  }
  w.doc(
    `FR-015: typed wrapper around the ${kind} named by`,
    `\`${namesConst === undefined ? procName : `${namesConst}.name`}\`.`,
    "Drizzle passes a parameterised SELECT — args bind in declaration order from",
    `the @parameterRef value-object${argsObject ? `, here ${argsObjectName}` : ""}.`,
    ...(tenantKey === undefined ? [] : ["Only rows of `tenantId` come back; pass the signed-in actor's tenant, never one the caller sent."]),
  );
  w.block(`export async function ${fnName}(${signature}): Promise<${projectionType}[]> {`, () => {
    w.block("const r = await db.execute(", () => {
      w.line(`${sql}\`SELECT * FROM ${procNameExpr}(${sqlArgList})${tenantWhere()}\`,`);
    }, ");");
    if (documents.length === 0) {
      w.line(`return r.rows.map((row) => ${projectionSchemaName}.parse(row as unknown));`);
      return;
    }
    // A stored document keeps its JSON names (ADR-0079); the schema has the field names.
    const read = w.use("documentFromJson", JSON_NAMES_MODULE);
    w.block(`return r.rows.map((row) => ${projectionSchemaName}.parse({`, () => {
      w.line("...row,");
      for (const field of documents) {
        const names = documentNamesRef(ctx!, field, effectivePackage(entity));
        w.line(`${field.name}: ${read}(`, nestedNames(names, renamedDocumentOf(field)!.map), `, row[${str(field.name)}]),`);
      }
    }, "}));");
  });
}
