// The service layer (ADR-0067 §1, layer 4) and its thin Fastify transport (layer 5).
//
// A package's service module is a folder of files, one per operation, and an index that declares
// the operations interface and the factory that binds them to their dependencies:
//
//   <pkg>/service/<operation>.ts  — one exported function: `(deps, ...args, opts) => OpResult`
//   <pkg>/service/index.ts        — `ServiceDeps`, the `<Pkg>Service` interface, `create<Pkg>Service`,
//                                   the policy, bodies, hooks and events interfaces hand-written
//                                   code implements, and each entity's wire mapper
//   <pkg>/transport/fastify.ts    — the routes: parse, resolve the actor, call the service, send
//
// Every write operation runs in one transaction (a savepoint inside a caller's), in ADR-0067 §4's
// order: load the row under a row lock, the before hook, validate and stamp the input (ADR-0045),
// the write (or the body, then the guarded update), the after hook, the event hook. A transition or
// a declared command checks in ADR-0066 §6's order: the row (404), the permission point (403), the
// state (409 `invalid_transition`), the body, the guarded update. A refusal anywhere rolls it all
// back. With `api.rowCheck: on` every operation on one record follows ADR-0073 §3 instead: the
// policy with no row, the row, the validated input, the policy again with both, and only then the
// state, the before hook and the write. Reads open no write transaction and call no hooks. The mechanics are
// `@metaobjectsdev/runtime-ts/service`; what runs, against which schema and table, is written here.

import { OBJECT_SUBTYPE_VALUE, TYPE_FIELD, crudPermission, resolveColumnName, timersGenerateOf, type MetaObject, type TenantScopedClass } from "@metaobjectsdev/metadata";
import { pkInfoOf } from "../pk-resolver.js";
import { tphDiscriminatorBase } from "../tph.js";
import { createBodySchema, createTakesNull, hasInsertRefinements } from "./zod-validators.js";
import { GENERATED_EDIT_NOTE, GENERATED_HEADER } from "../constants.js";
import { withExtIfRelative, type RenderContext } from "../render-context.js";
import { keyColumnsMembers, knownFieldsMembers, paginationMembers, refuseSecretOutput, refuseSentSecrets, restPath, sentRowHiddenNames, tphHierarchy, wireOptionMembers, writeDeniedColumnsMembers, listExportOption } from "../api-surface.js";
import { writeDbType } from "../dialect-module.js";
import { mapTypeExpression, recordNameShadowed } from "../record-shadow.js";
import { contractObjectPath, contractOperationsPath, contractSpecifier } from "../contract-walk.js";
import { toPascalCase } from "../naming.js";
import { DEFAULT_OUTPUT_LAYOUT, entityOutputPath } from "../import-path.js";
import { effectivePackage } from "../docs-paths.js";
import { isProvidedValueObject } from "../enum-import.js";
import {
  fastifyTransportPath,
  honoTransportPath,
  queryMemberKinds,
  operationNeedsTenant,
  serviceHonoRoutesName,
  runtimeSpecifierFrom,
  serviceFactoryName,
  serviceTypeName,
  servicePath,
  serviceRoutesName,
  SERVICE_INDEX_FILE,
  type ServiceEntity,
  type ServiceOperation,
  type ServiceRelation,
  type ServicePackage,
  type ServiceTransition,
  type ServiceTransitionCommand,
} from "../service-walk.js";
import { hasJsonNames, jsonNamesConst, writeProvidedJsonNames } from "./json-names.js";
import { TsWriter, str } from "../writer/ts-writer.js";
import { CodegenError } from "../errors.js";
import { readsBuiltIns, stampsTenant, type TenantReferenceModel } from "../service-tenancy.js";
import { formatPolymorphicColumnMap, formatSubtypeColumnMap, formatTargetColumnMap, tphColumnPlan } from "./tph-discriminator.js";

/** Trailing timer argument for `inReadScope` / `inWriteTransaction` / `withoutTransaction` when `timers.generate` is true; empty when off. */
function timerArg(ctx: RenderContext, name: string, op: string): string {
  return timersGenerateOf(ctx.loadedRoot) ? `, { name: ${str(name)}, op: ${str(op)} }` : "";
}

/** One emitted file of the service or transport layer. */
export interface ServiceFile {
  readonly path: string;
  readonly content: string;
}

/**
 * The input of a GET or DELETE operation, read from the query string with each member that is not a
 * lone string read as its type (`queryMemberKinds`), so the input schema checks typed values.
 * `listInput` (a `@many` operation) names the input's members, apart from the list query's keys; `names`
 * is the argument that gives their JSON names.
 */
function queryInputCall(w: TsWriter, runtime: string, input: MetaObject, raw: string, listInput: string | undefined, names: string): string {
  const members = queryMemberKinds(input).map(([name, kind]) => `${/^[A-Za-z_$][\w$]*$/.test(name) ? name : str(name)}: ${str(kind)}`);
  const list = listInput === undefined ? "" : `, ${listInput}`;
  return `${w.use("queryInput", runtime)}(${raw}, {${members.length === 0 ? "" : ` ${members.join(", ")} `}}${list}${names})`;
}

/** The names of the input members a `@many` GET or DELETE operation reads beside its list query. */
function listInputOf(op: ServiceOperation): string | undefined {
  const inQuery = op.method === "GET" || op.method === "DELETE";
  if (!inQuery || op.kind !== "query" || !op.many || op.input === undefined) return undefined;
  // ADR-0039: resolving, so a member the input inherits counts.
  return `[${op.input.fields().map((f) => str(f.name)).join(", ")}]`;
}

/** Where a module of `obj` (its entity module or its contract module) is, from the file at `from`. */
interface Modules {
  readonly entity: string;
  readonly contract: string;
}

function modulesOf(from: string, obj: MetaObject, ctx: RenderContext): Modules {
  const layout = ctx.outputLayout ?? DEFAULT_OUTPUT_LAYOUT;
  return {
    entity: contractSpecifier(from, entityOutputPath(layout, effectivePackage(obj), `${obj.name}.ts`), ctx.extStyle),
    contract: contractSpecifier(from, contractObjectPath(layout, obj), ctx.extStyle),
  };
}

function header(w: TsWriter, what: string): void {
  w.header(`// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`, `// Source metadata: ${what}`);
}

/** An object literal of `key: value,` entries, one per line: `head{}tail` when there are none, else a block. */
function objectLiteral(w: TsWriter, head: string, entries: readonly string[], tail: string): void {
  if (entries.length === 0) {
    w.line(`${head}{}${tail}`);
    return;
  }
  w.block(`${head}{`, () => {
    for (const l of entries) w.line(l);
  }, `}${tail}`);
}

const lowerFirst = (s: string): string => `${s.charAt(0).toLowerCase()}${s.slice(1)}`;

/** The wire mapper of an entity's rows, as the service index exports it. */
export function wireMapperName(entityName: string): string {
  return `${lowerFirst(entityName)}ToWire`;
}

/** The wire mapper of a write-through entity's write answers, as the service index exports it. */
export function writeWireMapperName(entityName: string): string {
  return `${lowerFirst(entityName)}WriteToWire`;
}

/** Does the store hold a transaction across application code? (`interactiveTransactions`, default true) */
function interactive(pkg: ServicePackage): boolean {
  return pkg.interactiveTransactions !== false;
}

/** The option a store without interactive transactions is declared with, as the refusal names it. */
export const NO_INTERACTIVE_TX_OPTION = "serviceFile({ interactiveTransactions: false })";

/** The code generation answers a declared command with under that option (ADR-0067 §4). */
export const ERR_STORE_NO_INTERACTIVE_TX = "ERR_STORE_NO_INTERACTIVE_TX";

/** Every file of package `pkg`'s service module. */
export function renderServiceFiles(pkg: ServicePackage, ctx: RenderContext): ServiceFile[] {
  if (!interactive(pkg)) {
    const command = pkg.operations.find((op) => op.kind === "command");
    if (command !== undefined) {
      throw new CodegenError(
        `${ERR_STORE_NO_INTERACTIVE_TX}: ${pkg.package === "" ? "the model's root package" : `package ${pkg.package}`} declares command ` +
          `${command.name}, and ${NO_INTERACTIVE_TX_OPTION} says the store cannot hold a transaction: a command's ` +
          "body runs in its write's transaction, so a refusal after the body wrote could not undo the write. " +
          "Run this package's service on a store with interactive transactions, or declare the operation a query.",
      );
    }
  }
  const files: ServiceFile[] = [];
  for (const e of pkg.entities) {
    for (const op of e.verbs) {
      const path = servicePath(pkg.package, `${e.operations[op]}.ts`);
      files.push({ path, content: renderOperation(op, e, path, ctx, pkg) });
    }
    for (const r of e.relations) {
      const path = servicePath(pkg.package, `${r.fn}.ts`);
      files.push({ path, content: renderRelation(r, e, path, ctx, pkg) });
    }
    for (const c of e.commands) {
      const path = servicePath(pkg.package, `${c.fn}.ts`);
      files.push({ path, content: renderTransitionCommand(c, e, path, ctx, pkg) });
    }
  }
  for (const op of pkg.operations) {
    const path = servicePath(pkg.package, `${op.name}.ts`);
    files.push({ path, content: renderDeclaredOperation(op, path, ctx, pkg) });
  }
  const index = servicePath(pkg.package, SERVICE_INDEX_FILE);
  files.push({ path: index, content: renderServiceIndex(pkg, index, ctx) });
  return files;
}

/** Where an entity's operations read and write, as the operation file imports them. */
interface Sources {
  /** The table writes go to (a single-table subtype's base table). */
  readonly table: string;
  /** What reads select from: the table, a write-through entity's replica view, or a read-only object's view. */
  readonly read: string;
  /** The replica view a write is read back through (write-through), else undefined. */
  readonly view: string | undefined;
}

function sourcesOf(w: TsWriter, e: ServiceEntity, path: string, ctx: RenderContext): Sources {
  const own = modulesOf(path, e.obj, ctx).entity;
  if (e.kind !== "entity") {
    const view = w.use(`${lowerFirst(e.obj.name)}View`, own);
    return { table: view, read: view, view: undefined };
  }
  const table = w.use(ctx.collectionName(e.storage), modulesOf(path, e.storage, ctx).entity);
  if (!e.readView) return { table, read: table, view: undefined };
  const view = w.use(`${lowerFirst(e.obj.name)}View`, own);
  return { table, read: view, view };
}

/**
 * The table a transition command or a keyed declared operation addresses, and its key condition:
 * the storage table, which for a single-table subtype is its base's, scoped to its discriminator
 * value. The loader admits only an `object.entity` as an operation's target (ADR-0066).
 */
function addressedOf(w: TsWriter, e: ServiceEntity, path: string, ctx: RenderContext, runtime: string): { table: string; cond: (reach: TenantReach) => string } {
  const table = w.use(ctx.collectionName(e.storage), modulesOf(path, e.storage, ctx).entity);
  return { table, cond: (reach) => addressedCond(w, e, table, table, runtime, reach) };
}

/**
 * Which rows a statement may reach (ADR-0072 §5): a `read` answers the built-in rows of a
 * shared-defaults object beside the tenant's own, a `write` reaches the tenant's own only.
 */
type TenantReach = "read" | "write";

/** The condition that keeps `on`'s rows to the tenant of the request, which the operation holds in `tenant`. */
function tenantTerm(w: TsWriter, c: TenantScopedClass, on: string, runtime: string, reach: TenantReach): string {
  const scope = reach === "read" && readsBuiltIns(c) ? "tenantOrBuiltInScope" : "tenantScope";
  return `${w.use(scope, runtime)}(${on}, ${str(c.ownerField)}, tenant)`;
}

/** Resolve the tenant of the request from its actor: 401 with no actor, 403 with no tenant (ADR-0072 §3). */
function emitRequireTenant(w: TsWriter, runtime: string): void {
  w.line(`const tenant = await ${w.use("requireTenant", runtime)}(deps.tenantOf, opts.actor);`);
}

/** The rows a write's references may name: each is read once, in the tenant's reach, before the write. */
function emitReferenceChecks(w: TsWriter, refs: readonly TenantReferenceModel[], values: string, current: string | undefined, path: string, ctx: RenderContext, runtime: string): void {
  if (refs.length === 0) return;
  w.line("// A reference names a row this tenant may see; another tenant's answers as one that does not exist.");
  for (const r of refs) {
    const table = w.use(ctx.collectionName(r.target), modulesOf(path, r.target, ctx).entity);
    const fields = JSON.stringify(r.fields);
    const spec = `{ table: ${table}, fields: ${fields}, scope: ${tenantTerm(w, r.scope, table, runtime, "read")} }`;
    w.line(`await ${w.use("checkReference", runtime)}(tx, ${values}, ${spec}${current === undefined ? "" : `, ${current}`});`);
  }
}

/** The context a hook or a body gets: with the tenant, in a package that has one. */
function contextCall(w: TsWriter, runtime: string, tenant: boolean): string {
  return tenant ? `${w.use("tenantContext", runtime)}(tx, opts.actor, tenant)` : `${w.use("handlerContext", runtime)}(tx, opts.actor)`;
}

/** Tell the event hook of a write: with the tenant, in a package that has one. */
function emitWriteCall(w: TsWriter, runtime: string, event: string, tenant: boolean): string {
  return tenant
    ? `await ${w.use("emitTenantWrite", runtime)}(deps.events, ${event}, tx, tenant);`
    : `await ${w.use("emitWrite", runtime)}(deps.events, ${event}, tx);`;
}

/** What a write says of a store that holds no transaction, in the generated header (ADR-0073 §3). */
const TWO_STATEMENTS_NOTE = [
  "The load and the write are two statements with no lock between them. The write carries the tenant",
  "itself, so it reaches no other tenant's row whatever happened in between.",
];

/** What the row check means on a store that holds no transaction, in the generated header (ADR-0073 §3). */
const STALE_ROW_NOTE = [
  "The policy judges the row as it was loaded, and nothing holds that row until the write: its answer",
  "can be one concurrent write out of date.",
];

/**
 * The key condition of a keyed operation on `on` (a table or a read view), scoped to the single-table
 * subtype's discriminator on `scopeTable` (the storage table).
 */
function addressedCond(w: TsWriter, e: ServiceEntity, on: string, scopeTable: string, runtime: string, reach: TenantReach): string {
  const key = `${w.use("keyCondition", runtime)}(${on}, ${str(e.keyField)}, id)`;
  const scopes = scopeExprs(w, e, on, scopeTable, runtime, reach);
  return scopes.length === 0 ? key : `${w.use("scoped", runtime)}(${[key, ...scopes].join(", ")})`;
}

/** The conditions every row of `e` meets: its single-table discriminator, then its tenant on `on`. */
function scopeExprs(w: TsWriter, e: ServiceEntity, on: string, scopeTable: string, runtime: string, reach: TenantReach): string[] {
  const discriminator = scopeExpr(w, e, scopeTable, runtime);
  return [...(discriminator === undefined ? [] : [discriminator]), ...(e.tenant === undefined ? [] : [tenantTerm(w, e.tenant, on, runtime, reach)])];
}

/** The row type of an entity's operations: its contract type, or a report's row type from its entity module. */
function rowTypeOf(w: TsWriter, e: ServiceEntity, path: string, ctx: RenderContext): string {
  const mods = modulesOf(path, e.obj, ctx);
  return w.useType(e.obj.name, e.kind === "report" ? mods.entity : mods.contract);
}

/** A single-table subtype's create input: its create shape without the discriminator, which the path names. */
function createInputType(w: TsWriter, e: ServiceEntity, path: string, ctx: RenderContext): string {
  const create = w.useType(`${e.obj.name}Create`, modulesOf(path, e.obj, ctx).contract);
  return e.discriminator === undefined ? create : `Omit<${create}, ${str(e.discriminator.field)}>`;
}

/** What a create accepts: {@link createInputType}, and null where the contract's schema takes one. Hooks
 *  are the project's code, so they keep the plain type. */
function createBodyType(w: TsWriter, e: ServiceEntity, path: string, ctx: RenderContext): string {
  if (!createAcceptsNull(e.obj, ctx)) return createInputType(w, e, path, ctx);
  const schema = w.useType(`${e.obj.name}InsertWithNullsSchema`, modulesOf(path, e.obj, ctx).contract);
  return `${w.useType("z", "zod")}.input<typeof ${schema}>`;
}

/** Whether `obj`'s contract module declares a create schema that takes null. */
function createAcceptsNull(obj: MetaObject, ctx: RenderContext): boolean {
  return ctx.contractCreateBody !== false && createTakesNull(obj);
}

/** The discriminator condition of a single-table subtype's operations, or undefined. */
function scopeExpr(w: TsWriter, e: ServiceEntity, table: string, runtime: string): string | undefined {
  if (e.discriminator === undefined) return undefined;
  return `${w.use("scopeCondition", runtime)}(${table}, ${str(e.discriminator.field)}, ${str(e.discriminator.value)})`;
}

/** The TPH `columnMap` literal for `e`, or undefined when its table has no colliding subtype columns. */
function serviceColumnMap(e: ServiceEntity, ctx: RenderContext): string | undefined {
  if (e.kind !== "entity") return undefined;
  const colPlan = tphColumnPlan(e.storage, ctx.loadedRoot, ctx.columnNamingStrategy);
  if (!colPlan.hasCollisions) return undefined;
  if (e.discriminator !== undefined) return formatSubtypeColumnMap(colPlan, e.obj);
  return e.hierarchy.length > 1 ? formatPolymorphicColumnMap(colPlan) : undefined;
}

function renderOperation(
  op: "list" | "get" | "create" | "update" | "delete",
  e: ServiceEntity,
  path: string,
  ctx: RenderContext,
  pkg: ServicePackage,
): string {
  const obj = e.obj;
  const name = obj.name;
  // A module for an entity named `Record` imports a local `Record` that shadows
  // the built-in utility (TS2315); its loose row shapes take the identical index
  // signature instead.
  const recordShadowed = recordNameShadowed(name);
  const fn = e.operations[op];
  const w = new TsWriter();
  header(w, `${name} (${obj.fqn()}) — service operation ${fn} (ADR-0067 layer 4)`);
  const runtime = runtimeSpecifierFrom(path, "service", ctx);
  const mods = modulesOf(path, obj, ctx);
  const src = sourcesOf(w, e, path, ctx);
  const table = src.table;
  const colMap = serviceColumnMap(e, ctx);
  const colMapArg = colMap === undefined ? "" : `, ${colMap}`;
  const row = rowTypeOf(w, e, path, ctx);
  const deps = `${w.useType("ServiceDeps", indexSpecifier(ctx))}<A>`;
  const opOptions = `${w.useType("OpOptions", runtime)}<A>`;
  const opResult = w.useType("OpResult", runtime);
  const dialect = str(ctx.dialect);
  const lifecycleFields = e.lifecycles.map((l) => l.field);
  const keyField = str(e.keyField);
  const id = "id: number | string";
  const addressed = (on: string, reach: TenantReach) => addressedCond(w, e, on, table, runtime, reach);
  const tenancy = e.tenant;
  // A subtype's operation file imports the discriminator helper whichever verb it holds, so the
  // output of a project with no `tenancy` stays byte-identical.
  if (tenancy === undefined) scopeExpr(w, e, table, runtime);
  const listScope = (on: string) => {
    const scopes = scopeExprs(w, e, on, table, runtime, "read");
    return scopes.length < 2 ? scopes[0] : `${w.use("scoped", runtime)}(${scopes.join(", ")})`;
  };
  const readOnly = e.kind !== "entity";
  const guardPerm = pkg.guarded ? crudPermission(obj, op) : undefined;
  const emitGuard = (txVar: string) => {
    if (guardPerm !== undefined) {
      w.line(`await ${w.use("checkPermission", runtime)}(deps.policy, ${str(guardPerm)}, opts.actor, undefined, undefined, ${txVar});`);
    }
    if (tenancy !== undefined) emitRequireTenant(w, runtime);
  };
  // ADR-0073: the same policy asked again, about the row (or, on a create, the values to insert).
  const rowCheck = pkg.rowCheck && guardPerm !== undefined;
  const emitRowCheck = (rowArg: string, valuesArg: string, txVar: string) => {
    if (rowCheck) w.line(`await ${w.use("checkPermission", runtime)}(deps.policy, ${str(guardPerm)}, opts.actor, ${rowArg}, ${valuesArg}, ${txVar});`);
  };
  const readRowDoc = rowCheck ? ["The policy is asked before the read, with no row, and again with the row (ADR-0073)."] : [];

  if (op === "list" && readOnly) {
    const readOnlyList = w.use("readOnlyList", runtime);
    const page = w.useType("ReadOnlyPage", runtime);
    const query = w.useType("ListQueryInput", runtime);
    const inReadScope = w.use("inReadScope", runtime);
    const filter = w.use(`${name}FilterAllowlist`, mods.entity);
    const sort = w.use(`${name}SortAllowlist`, mods.entity);
    const report = e.kind === "report";
    const exportOption = listExportOption(ctx, obj, () => w.use(`${name}Export`, exportSpecifier(path, obj, ctx)));
    const keyed = e.verbs.includes("get");
    w.doc(
      ...(report
        ? [
            `The ${name} report's rows: the filter, search and sort of \`query\`, checked against the allowlists.`,
            "It answers every row up to its cap and refuses above it (`report_too_large`); a `limit` pages it.",
            ...(ctx.exportsList(obj) ? ["`?format=` asks for an export (`format` on the page), capped by the export's own row cap."] : []),
          ]
        : [
            `A page of ${name} rows: the filter, search, sort and page of \`query\` (the bracketed tree a`,
            "query string parses to), checked against the allowlists.",
          ]),
    );
    w.block(
      `export async function ${fn}<A>(deps: ${deps}, query: ${query} = {}, opts: ${opOptions} = {}): Promise<${opResult}<${page}<${row}>>> {`,
      () => {
        w.block(`return ${inReadScope}(deps.db, opts.tx, async (db) => {`, () => {
          emitGuard("db");
          objectLiteral(
            w,
            `const spec: ${w.useType("ReadOnlySpec", runtime)} = `,
            [
              `filterAllowlist: ${filter},`,
              `sortAllowlist: ${sort},`,
              `dialect: ${dialect},`,
              ...(keyed && e.keyField !== "id" ? [`idColumn: ${keyField},`] : []),
              ...(keyed ? keyColumnsMembers(obj) : ["keyColumns: [],"]),
              ...(report ? ["report: true,"] : []),
              ...(report && pkg.reportMaxRows !== undefined ? [`reportMaxRows: ${pkg.reportMaxRows},`] : []),
              ...(exportOption === undefined ? [] : [`export: ${exportOption},`]),
              ...(report ? [] : paginationMembers(obj, ctx.loadedRoot)),
              ...(tenancy === undefined ? [] : [`scope: ${tenantTerm(w, tenancy, table, runtime, "read")},`]),
            ],
            ";",
          );
          w.line(`return (await ${readOnlyList}(db, ${table}, query, spec)) as ${page}<${row}>;`);
        }, `}${timerArg(ctx, obj.resolutionKey(), op)});`);
      },
    );
    return w.toString();
  }

  if (op === "get" && readOnly) {
    const inReadScope = w.use("inReadScope", runtime);
    const notFound = w.use("notFound", runtime);
    w.doc(`The ${name} row \`id\` names: \`not_found\` when there is none, \`invalid_id\` when \`id\` is no key.`, ...readRowDoc);
    w.block(`export async function ${fn}<A>(deps: ${deps}, ${id}, opts: ${opOptions} = {}): Promise<${opResult}<${row}>> {`, () => {
      w.block(`return ${inReadScope}(deps.db, opts.tx, async (db) => {`, () => {
        emitGuard("db");
        w.line(`const row = await ${w.use("readOnlyGet", runtime)}(db, ${table}, id, { dialect: ${dialect}${e.keyField !== "id" ? `, idColumn: ${keyField}` : ""}${tenancy === undefined ? "" : `, scope: ${tenantTerm(w, tenancy, table, runtime, "read")}`} });`);
        w.line(`if (row === undefined) ${notFound}();`);
        emitRowCheck("row", "undefined", "db");
        w.line(`return row as ${row};`);
      }, `}${timerArg(ctx, obj.resolutionKey(), op)});`);
    });
    return w.toString();
  }

  if (op === "list") {
    const listRows = w.use("listRows", runtime);
    const listPage = w.useType("ListPage", runtime);
    const query = w.useType("ListQueryInput", runtime);
    const inReadScope = w.use("inReadScope", runtime);
    const filter = w.use(`${name}FilterAllowlist`, mods.entity);
    const sort = w.use(`${name}SortAllowlist`, mods.entity);
    const exportOption = listExportOption(ctx, obj, () => w.use(`${name}Export`, exportSpecifier(path, obj, ctx)));
    w.doc(
      `A page of ${name} rows: the filter, search, sort and page of \`query\` (the bracketed tree a`,
      "query string parses to), checked against the allowlists; ordered by the key when it names no sort.",
      ...(e.discriminator !== undefined ? [`Only the rows of discriminator value ${e.discriminator.value}.`] : []),
      ...(e.readView ? ["Read through the replica view, so a row carries its derived fields."] : []),
    );
    w.block(
      `export async function ${fn}<A>(deps: ${deps}, query: ${query} = {}, opts: ${opOptions} = {}): Promise<${opResult}<${listPage}<${row}>>> {`,
      () => {
        w.block(`return ${inReadScope}(deps.db, opts.tx, async (db) => {`, () => {
          emitGuard("db");
          const scope = listScope(src.read);
          objectLiteral(
            w,
            `const spec: ${w.useType("ListSpec", runtime)} = `,
            [
              `filterAllowlist: ${filter},`,
              `sortAllowlist: ${sort},`,
              `dialect: ${dialect},`,
              `keyField: ${keyField},`,
              ...(exportOption === undefined ? [] : [`export: ${exportOption},`]),
              ...paginationMembers(obj, ctx.loadedRoot),
              ...(scope === undefined ? [] : [`scope: ${scope},`]),
              ...(colMap === undefined ? [] : [`columnMap: ${colMap},`]),
            ],
            ";",
          );
          w.line(`return (await ${listRows}(db, ${src.read}, query, spec)) as ${listPage}<${row}>;`);
        }, `}${timerArg(ctx, obj.resolutionKey(), op)});`);
      },
    );
    return w.toString();
  }

  if (op === "get") {
    const inReadScope = w.use("inReadScope", runtime);
    const readOne = w.use("readOne", runtime);
    const notFound = w.use("notFound", runtime);
    w.doc(`The ${name} row \`id\` names: \`not_found\` when there is none, \`invalid_id\` when \`id\` is no key.`, ...readRowDoc);
    w.block(`export async function ${fn}<A>(deps: ${deps}, ${id}, opts: ${opOptions} = {}): Promise<${opResult}<${row}>> {`, () => {
      w.block(`return ${inReadScope}(deps.db, opts.tx, async (db) => {`, () => {
        emitGuard("db");
        w.line(`const row = await ${readOne}(db, ${src.read}, ${addressed(src.read, "read")}${colMapArg});`);
        w.line(`if (row === undefined) ${notFound}();`);
        emitRowCheck("row", "undefined", "db");
        w.line(`return row as ${row};`);
      }, `}${timerArg(ctx, obj.resolutionKey(), op)});`);
    });
    return w.toString();
  }

  // A write to a write-through entity is read back through its replica view, so the answer
  // carries the view's derived fields.
  const readBack = (expr: string) =>
    src.view === undefined ? expr : `(await ${w.use("readThroughView", runtime)}(tx, ${src.view}, ${keyField}, ${expr}${tenancy === undefined ? "" : `, ${tenantTerm(w, tenancy, src.view, runtime, "write")}`})) as ${row}`;

  // Under `interactiveTransactions: false` a write opens no transaction and has no hooks or event
  // hook to run inside one (ADR-0067 §4): it is its one statement, after the load and the checks.
  const tx = interactive(pkg);
  const inWriteTransaction = tx ? w.use("inWriteTransaction", runtime) : w.use("withoutTransaction", runtime);
  const inOne = tx ? "In one transaction:" : "With no transaction (`interactiveTransactions: false`):";
  const disc = e.discriminator;
  // A shared-defaults object's built-in rows are read by every tenant and changed by none, so an
  // update and a delete load in the read's reach, refuse a built-in row, and write in the tenant's.
  const builtIns = tenancy !== undefined && readsBuiltIns(tenancy);
  const tenantDoc = [
    ...(tenancy === undefined ? [] : [`Within the tenant of the actor (ADR-0072): another tenant's row is \`not_found\`${builtIns ? ", a built-in one `forbidden`" : ""}.`]),
    ...(tenancy === undefined || tx ? [] : TWO_STATEMENTS_NOTE),
    ...(rowCheck ? [`The policy is asked before the load, with no row, and again with the row${op === "update" ? " and the validated patch" : ""} (ADR-0073).`] : []),
    ...(rowCheck && !tx ? STALE_ROW_NOTE : []),
  ];
  // Under the row check the caller's input is validated and judged before the before hook, so no hook
  // runs for a refused request (ADR-0073 §3). An input the hook replaced or changed is validated again.
  const emitJudgedInput = (into: string, given: string, emitPrepare: () => void, rowArg: string, hook: string, hookArgs: string, hookNote?: string, emitAfterJudge: () => void = () => {}) => {
    w.block(`const prepare = async (given: unknown): Promise<${mapTypeExpression("unknown", recordShadowed)}> => {`, () => {
      emitPrepare();
      w.line(`return ${into};`);
    }, "};");
    w.line(`let ${into} = await prepare(${given});`);
    emitRowCheck(rowArg, into, "tx");
    emitAfterJudge();
    w.line(`const ctx = ${contextCall(w, runtime, tenancy !== undefined)};`);
    w.block(`if (deps.hooks?.${hook} !== undefined) {`, () => {
      if (hookNote !== undefined) w.line(hookNote);
      w.line(`${into} = await prepare((await deps.hooks.${hook}(${hookArgs})) ?? ${given});`);
      emitAfterJudge();
    });
  };
  const emitLoad = (loadForWrite: string, notFound: string) => {
    if (builtIns) w.line(`const readable = ${addressed(table, "read")};`);
    w.line(`const cond = ${addressed(table, "write")};`);
    if (rowCheck && src.view !== undefined) {
      w.line(`const locked = (await ${loadForWrite}(tx, ${table}, ${builtIns ? "readable" : "cond"}, ${dialect}${colMapArg})) as ${row} | undefined;`);
      w.line(`if (locked === undefined) ${notFound}();`);
      if (builtIns) w.line(`${w.use("refuseBuiltIn", runtime)}(locked, ${str(tenancy!.ownerField)});`);
      w.line(`const current = ${readBack("locked")};`);
    } else {
      w.line(`const current = (await ${loadForWrite}(tx, ${table}, ${builtIns ? "readable" : "cond"}, ${dialect}${colMapArg})) as ${row} | undefined;`);
      w.line(`if (current === undefined) ${notFound}();`);
      if (builtIns) w.line(`${w.use("refuseBuiltIn", runtime)}(current, ${str(tenancy!.ownerField)});`);
    }
  };
  if (op === "create" || op === "update") {
    const writeRules = w.useType("WriteBodyRules", runtime);
    const validateBody = w.use("validateBody", runtime);
    // A before hook may replace the input; a refusal still names the fields the caller sent.
    const sent = (body: string): string => (tx && hasJsonNames(obj) ? `, ${body}` : "");
    w.doc("What a write body may name: every other key is refused, a server-owned one dropped.");
    objectLiteral(
      w,
      `const writeRules: ${writeRules} = `,
      [...knownFieldsMembers(obj, ctx.loadedRoot, e.hierarchy), ...writeDeniedColumnsMembers(obj, e.hierarchy)],
      ";",
    );
    w.blank();
    if (op === "create") {
      const insertRow = w.use("insertRow", runtime);
      // The contract's create schema. A single-table subtype's omits the discriminator: the path names
      // the subtype. A refined one's comes from the entity module when the contract writes no
      // null-taking body.
      const takesNull = createAcceptsNull(obj, ctx);
      const schemaModule = !takesNull && disc !== undefined && hasInsertRefinements(obj) ? mods.entity : mods.contract;
      const schema = createBodySchema(obj, (n) => w.use(n, schemaModule), takesNull);
      const input = createBodyType(w, e, path, ctx);
      w.doc(
        ...(tx
          ? [
              `Create a ${name}. ${inOne} the before hook (it may replace the input or refuse),`,
              "validate the input and stamp what the model declares (ADR-0045), insert it, the after hook",
              "and the event hook; answer the written row.",
            ]
          : [`Create a ${name}. ${inOne} validate the input and stamp what the model declares`, "(ADR-0045), insert it; answer the written row."]),
        ...(disc !== undefined ? [`The row is stamped with discriminator value ${disc.value}.`] : []),
        ...(tenancy === undefined ? [] : ["The row belongs to the tenant of the actor (ADR-0072), whatever the input says."]),
        ...(rowCheck
          ? [`The policy is asked first with nothing, then with no row and the validated input${tx ? ", before the hook" : ""} (ADR-0073).`]
          : []),
      );
      w.block(`export async function ${fn}<A>(deps: ${deps}, input: ${input}, opts: ${opOptions} = {}): Promise<${opResult}<${row}>> {`, () => {
        w.block(`return ${inWriteTransaction}(deps.db, opts.tx, async (tx) => {`, () => {
          emitGuard("tx");
          const emitPrepare = () => {
            w.line(`const values: ${mapTypeExpression("unknown", recordShadowed)} = ${validateBody}(${schema}, given, writeRules${sent("input")});`);
            if (disc !== undefined) w.line(`values[${str(disc.field)}] = ${str(disc.value)};`);
            if (e.lifecycles.length > 0) {
              if (pkg.settings.lifecycleCreate === "initial") {
                const initials = e.lifecycles.map((l) => `${l.field}: ${str(l.initial ?? "")}`).join(", ");
                w.line(`// rules.lifecycle.create: "initial" — a create starts each lifecycle in its initial state.`);
                w.line(`${w.use("checkCreateState", runtime)}(values, { ${initials} });`);
              } else {
                w.line(`// rules.lifecycle.create: "any" — a create may start a lifecycle in any of its states.`);
              }
            }
            if (tenancy !== undefined) {
              emitReferenceChecks(w, tenancy.references, "values", undefined, path, ctx, runtime);
              if (stampsTenant(tenancy)) w.line(`${w.use("stampTenant", runtime)}(values, ${table}, ${str(tenancy.ownerField)}, tenant);`);
            }
          };
          const hookInput = takesNull ? `input as ${createInputType(w, e, path, ctx)}` : "input";
          const hookNote = takesNull ? "// The hook sees the input as it was sent, so a null may still be in it." : undefined;
          if (tx && rowCheck) emitJudgedInput("values", "input", emitPrepare, "undefined", `before${toPascalCase(fn)}`, `${hookInput}, ctx`, hookNote);
          else {
            if (tx) {
              w.line(`const ctx = ${contextCall(w, runtime, tenancy !== undefined)};`);
              if (takesNull) w.line("// The hook sees the input before it is validated, so a null may still be in it.");
              w.line(`const given = (await deps.hooks?.before${toPascalCase(fn)}?.(${hookInput}, ctx)) ?? input;`);
            } else w.line("const given = input;");
            emitPrepare();
            emitRowCheck("undefined", "values", "tx");
          }
          w.line(`const row = ${readBack(`(await ${insertRow}(tx, ${table}, values, ${dialect}, ${keyField}${colMapArg}))`)} as ${row};`);
          if (tx) {
            w.line(`await deps.hooks?.after${toPascalCase(fn)}?.(row, ctx);`);
            w.line(
              emitWriteCall(w, runtime, `{ kind: "create", entity: ${str(name)}, key: row.${e.keyField}, row, actor: opts.actor, at: new Date() }`, tenancy !== undefined),
            );
          }
          w.line("return row;");
        }, `}${timerArg(ctx, obj.resolutionKey(), op)});`);
      });
      return w.toString();
    }
    const loadForWrite = w.use("loadForWrite", runtime);
    const updateRow = w.use("updateRow", runtime);
    const notFound = w.use("notFound", runtime);
    const schema = w.use(`${name}UpdateSchema`, mods.contract);
    const patch = w.useType(`${name}Patch`, mods.contract);
    w.doc(
      ...(tx
        ? [
            `Update the ${name} row \`id\` names with \`patch\`. ${inOne} load the row under a row`,
            "lock (`not_found` when there is none), the before hook, validate the patch and stamp what the",
            "model declares (ADR-0045), write it, the after hook and the event hook; answer the written row.",
            "A patch with nothing to write answers the row and calls no after or event hook.",
          ]
        : [
            `Update the ${name} row \`id\` names with \`patch\`. ${inOne} load the row`,
            "(`not_found` when there is none), validate the patch and stamp what the model declares",
            "(ADR-0045), write it; answer the written row. A patch with nothing to write answers the row.",
          ]),
      ...(disc !== undefined ? [`A row's subtype never changes: the discriminator is dropped from the patch.`] : []),
      ...tenantDoc,
    );
    w.block(
      `export async function ${fn}<A>(deps: ${deps}, ${id}, patch: ${patch}, opts: ${opOptions} = {}): Promise<${opResult}<${row}>> {`,
      () => {
        w.block(`return ${inWriteTransaction}(deps.db, opts.tx, async (tx) => {`, () => {
          emitGuard("tx");
          emitLoad(loadForWrite, notFound);
          const emitStateCheck = () => {
            if (lifecycleFields.length === 0) return;
            w.line("// A lifecycle moves only through its transitions (ADR-0066 §6 step 7).");
            w.line(`${w.use("checkStateManaged", runtime)}(data, current, ${JSON.stringify(lifecycleFields)});`);
          };
          const emitPrepare = () => {
            w.line(`const data: ${mapTypeExpression("unknown", recordShadowed)} = ${validateBody}(${schema}, given, writeRules${sent("patch")});`);
            if (disc !== undefined) w.line(`delete data[${str(disc.field)}];`);
            if (!rowCheck) emitStateCheck();
            if (tenancy !== undefined) emitReferenceChecks(w, tenancy.references, "data", "current", path, ctx, runtime);
          };
          if (tx && rowCheck) emitJudgedInput("data", "patch", emitPrepare, "current", `before${toPascalCase(fn)}`, "patch, current, ctx", undefined, emitStateCheck);
          else {
            if (tx) {
              w.line(`const ctx = ${contextCall(w, runtime, tenancy !== undefined)};`);
              w.line(`const given = (await deps.hooks?.before${toPascalCase(fn)}?.(patch, current, ctx)) ?? patch;`);
            } else w.line("const given = patch;");
            emitPrepare();
            emitRowCheck("current", "data", "tx");
            if (rowCheck) emitStateCheck();
          }
          w.line(`if (Object.keys(data).length === 0) return ${rowCheck && src.view !== undefined ? "current" : readBack("current")};`);
          w.line(`const written = (await ${updateRow}(tx, ${table}, data, cond, ${dialect}${colMapArg})) as ${row} | undefined;`);
          w.line(`if (written === undefined) ${notFound}();`);
          w.line(`const row = ${readBack("written")};`);
          if (tx) {
            w.line(`await deps.hooks?.after${toPascalCase(fn)}?.(row, current, ctx);`);
            w.line(
              emitWriteCall(w, runtime, `{ kind: "update", entity: ${str(name)}, key: row.${e.keyField}, row, previous: current, actor: opts.actor, at: new Date() }`, tenancy !== undefined),
            );
          }
          w.line("return row;");
        }, `}${timerArg(ctx, obj.resolutionKey(), op)});`);
      },
    );
    return w.toString();
  }

  const loadForWrite = w.use("loadForWrite", runtime);
  const deleteRows = w.use("deleteRows", runtime);
  const notFound = w.use("notFound", runtime);
  w.doc(
    ...(tx
      ? [
          `Delete the ${name} row \`id\` names. ${inOne} load it under a row lock (\`not_found\``,
          "when there is none), the before hook, the delete, the after hook and the event hook.",
        ]
      : [`Delete the ${name} row \`id\` names. ${inOne} load it (\`not_found\` when there is`, "none), then the delete."]),
    ...tenantDoc,
  );
  // With a tenant, the delete says itself whether it reached the row: none is `not_found`.
  const deleteLine = tenancy === undefined ? `await ${deleteRows}(tx, ${table}, cond);` : `if ((await ${deleteRows}(tx, ${table}, cond)) === 0) ${notFound}();`;
  w.block(`export async function ${fn}<A>(deps: ${deps}, ${id}, opts: ${opOptions} = {}): Promise<${opResult}<void>> {`, () => {
    w.block(`return ${inWriteTransaction}(deps.db, opts.tx, async (tx) => {`, () => {
      emitGuard("tx");
      emitLoad(loadForWrite, notFound);
      emitRowCheck("current", "undefined", "tx");
      if (!tx) {
        w.line(deleteLine);
        return;
      }
      w.line(`const ctx = ${contextCall(w, runtime, tenancy !== undefined)};`);
      w.line(`await deps.hooks?.before${toPascalCase(fn)}?.(current, ctx);`);
      w.line(deleteLine);
      w.line(`await deps.hooks?.after${toPascalCase(fn)}?.(current, ctx);`);
      w.line(
        emitWriteCall(w, runtime, `{ kind: "delete", entity: ${str(name)}, key: current.${e.keyField}, row: current, actor: opts.actor, at: new Date() }`, tenancy !== undefined),
      );
    }, `}${timerArg(ctx, obj.resolutionKey(), op)});`);
  });
  return w.toString();
}

/** Where a report's export spec module (`report-export`, `<Report>.export`) is, from the file at `from`. */
function exportSpecifier(from: string, obj: MetaObject, ctx: RenderContext): string {
  const layout = ctx.outputLayout ?? DEFAULT_OUTPUT_LAYOUT;
  return contractSpecifier(from, entityOutputPath(layout, effectivePackage(obj), `${obj.name}.export.ts`), ctx.extStyle);
}

/** The physical column of `obj`'s field `fieldName` (the field name when it declares none). */
function physicalColumn(obj: MetaObject, fieldName: string, ctx: RenderContext): string {
  // ADR-0039: resolving — a junction's key field may be inherited through extends.
  const field = obj.children().find((c) => c.type === TYPE_FIELD && c.name === fieldName);
  return field === undefined ? fieldName : resolveColumnName(field, ctx.columnNamingStrategy);
}

/** The TPH `columnMap` literal for an M:N target, or undefined when the target table has no colliding columns. */
function relationTargetColumnMap(r: ServiceRelation, ctx: RenderContext): string | undefined {
  return formatTargetColumnMap(r.target, r.targetObjects, r.targetDiscriminator !== undefined, ctx.loadedRoot, ctx.columnNamingStrategy);
}

/** A many-to-many traversal of `e`: the target rows the junction links a source row to. */
function renderRelation(r: ServiceRelation, e: ServiceEntity, path: string, ctx: RenderContext, pkg: ServicePackage): string {
  const w = new TsWriter();
  header(w, `${e.obj.name} (${e.obj.fqn()}) — service query ${r.fn}, the ${r.name} relationship (ADR-0067 layer 4)`);
  const runtime = runtimeSpecifierFrom(path, "service", ctx);
  const deps = `${w.useType("ServiceDeps", indexSpecifier(ctx))}<A>`;
  const opOptions = `${w.useType("OpOptions", runtime)}<A>`;
  const opResult = w.useType("OpResult", runtime);
  const listQueryInput = w.useType("ListQueryInput", runtime);
  const junction = w.use(ctx.collectionName(r.junction), modulesOf(path, r.junction, ctx).entity);
  const target = w.use(ctx.collectionName(r.target), modulesOf(path, r.target, ctx).entity);
  const targetRow = w.useType(r.target.name, modulesOf(path, r.target, ctx).contract);
  const relColMap = relationTargetColumnMap(r, ctx);
  const needsSourceTable = r.sourceKeyPairs !== undefined || (r.symmetric && r.targetKeyPairs !== undefined);
  const sourceTable = needsSourceTable
    ? (e.storage === r.target ? target : w.use(ctx.collectionName(e.storage), modulesOf(path, e.storage, ctx).entity))
    : undefined;
  const keyMembers = (member: string, referenced: MetaObject, pairs: ServiceRelation["targetKeyPairs"]): string[] =>
    pairs === undefined ? [] : [`${member}: [${pairs.map((p) =>
      `{ junction: ${str(physicalColumn(r.junction, p.field, ctx))}, target: ${str(physicalColumn(referenced, p.targetField, ctx))} }`).join(", ")}],`];
  w.doc(
    `The ${r.name} of the ${e.obj.name} row \`id\` names: the target rows its junction links it to.`,
    ...(e.discriminator !== undefined ? [`An id that is no ${e.obj.name} (another subtype's row) has none.`] : []),
    ...(r.junctionTenant !== undefined || r.targetTenant !== undefined ? ["Within the tenant of the actor (ADR-0072): another tenant's id has none."] : []),
  );
  objectLiteral(
    w,
    `const spec: ${w.useType("M2mSpec", runtime)} = `,
    [
      `junctionTable: ${junction},`,
      `targetTable: ${target},`,
      ...(needsSourceTable ? [
        `sourceTable: ${sourceTable!},`,
        `sourcePkColumn: ${str(physicalColumn(e.storage, e.keyField, ctx))},`,
      ] : []),
      `sourceColumn: ${str(physicalColumn(r.junction, r.sourceJoinField, ctx))},`,
      `targetColumn: ${str(physicalColumn(r.junction, r.targetJoinField, ctx))},`,
      `targetPkColumn: ${str(physicalColumn(r.target, pkInfoOf(r.target)?.fieldName ?? "id", ctx))},`,
      ...keyMembers("sourceKey", e.storage, r.sourceKeyPairs),
      ...keyMembers("targetKey", r.target, r.targetKeyPairs),
      `symmetric: ${r.symmetric},`,
      ...paginationMembers(e.obj, ctx.loadedRoot),
      ...(relColMap === undefined ? [] : [`columnMap: ${relColMap},`]),
      ...(r.targetDiscriminator === undefined
        ? []
        : [`targetDiscriminator: { column: ${str(physicalColumn(r.target, r.targetDiscriminator.field, ctx))}, value: ${str(r.targetDiscriminator.value)} },`]),
      ...(e.discriminator === undefined
        ? []
        : [
            `sourceDiscriminator: { table: ${w.use(ctx.collectionName(e.storage), modulesOf(path, e.storage, ctx).entity)}, pkColumn: ${str(
              physicalColumn(e.storage, e.keyField, ctx),
            )}, column: ${str(physicalColumn(e.storage, e.discriminator.field, ctx))}, value: ${str(e.discriminator.value)} },`,
          ]),
    ],
    ";",
  );
  w.blank();
  w.block(`export async function ${r.fn}<A>(deps: ${deps}, id: number | string, opts: ${opOptions} = {}, query: ${listQueryInput} = {}): Promise<${opResult}<${targetRow}[]>> {`, () => {
    const scopes = [
      ...(needsSourceTable && e.tenant !== undefined ? [`source: ${tenantTerm(w, e.tenant, sourceTable!, runtime, "read")}`] : []),
      ...(r.junctionTenant === undefined ? [] : [`junction: ${tenantTerm(w, r.junctionTenant, junction, runtime, "read")}`]),
      ...(r.targetTenant === undefined ? [] : [`target: ${tenantTerm(w, r.targetTenant, target, runtime, "read")}`]),
    ];
    const scopeArg = scopes.length === 0 ? "{}" : `{ ${scopes.join(", ")} }`;
    if (pkg.guarded || scopes.length > 0) {
      w.block(`return ${w.use("inReadScope", runtime)}(deps.db, opts.tx, async (db) => {`, () => {
        if (pkg.guarded) w.line(`await ${w.use("checkPermission", runtime)}(deps.policy, ${str(r.permission)}, opts.actor, undefined, undefined, db);`);
        if (scopes.length > 0) emitRequireTenant(w, runtime);
        w.line(`return (await ${w.use("m2mRelated", runtime)}(db, spec, id, ${scopeArg}, query)) as ${targetRow}[];`);
      }, `}${timerArg(ctx, e.obj.resolutionKey(), r.name)});`);
    } else {
      w.line(`return ${w.use("inReadScope", runtime)}(deps.db, opts.tx, async (db) => (await ${w.use("m2mRelated", runtime)}(db, spec, id, {}, query)) as ${targetRow}[]${timerArg(ctx, e.obj.resolutionKey(), r.name)});`);
    }
  });
  return w.toString();
}

/** The specifier of the package's service index, from a file in the same folder. */
function indexSpecifier(ctx: RenderContext): string {
  return withExtIfRelative(`./${SERVICE_INDEX_FILE.replace(/\.ts$/, "")}`, ctx.extStyle);
}

/** The specifier of the package's operations contract (`operations.contract.ts`), from `path`. */
function operationsSpecifier(path: string, pkg: ServicePackage, ctx: RenderContext): string {
  return contractSpecifier(path, contractOperationsPath(pkg.package), ctx.extStyle);
}

/** The move as the runtime's `TransitionSpec` literal. */
function transitionLiteral(t: ServiceTransition): string {
  const condition = t.condition === undefined ? "" : `, condition: ${JSON.stringify(t.condition)}`;
  return `{ name: ${str(t.name)}, field: ${str(t.field)}, from: ${JSON.stringify(t.from)}, to: ${str(t.to)}${condition} }`;
}

/** The type of a declared operation's input after validation: the contract's input schema's output. */
function inputType(w: TsWriter, op: ServiceOperation, path: string, pkg: ServicePackage, ctx: RenderContext): string {
  const z = w.useType("z", "zod");
  const schema = w.useType(`${toPascalCase(op.name)}InputSchema`, operationsSpecifier(path, pkg, ctx));
  return `${z}.output<typeof ${schema}>`;
}

/** The type a caller passes as a declared operation's input: the contract's, less a key the path carries. */
function callerInputType(w: TsWriter, op: ServiceOperation, path: string, pkg: ServicePackage, ctx: RenderContext): string {
  const t = w.useType(`${toPascalCase(op.name)}Input`, operationsSpecifier(path, pkg, ctx));
  return op.inputKeyField === undefined ? t : `Omit<${t}, ${str(op.inputKeyField)}>`;
}

/** What a declared operation answers: the target's row, the declared output, or nothing. */
function outputType(w: TsWriter, op: ServiceOperation, path: string, pkg: ServicePackage, ctx: RenderContext): string {
  if (outputIsTargetRow(op)) return w.useType(op.target!.obj.name, modulesOf(path, op.target!.obj, ctx).contract);
  if (op.output !== undefined) return w.useType(`${toPascalCase(op.name)}Output`, operationsSpecifier(path, pkg, ctx));
  return op.kind === "query" ? "unknown" : "void";
}

/** A command whose `@outputRef` is its target answers the target's row as the command left it. */
function outputIsTargetRow(op: ServiceOperation): boolean {
  return op.kind === "command" && op.target !== undefined && op.output === op.target.obj;
}

/** What a declared operation's body returns (ADR-0066 §6 step 4). */
function outcomeType(op: ServiceOperation, output: string): string {
  const moves = op.transitions.length === 0 ? undefined : [...op.transitions.map((t) => str(t.name)), str("none")].join(" | ");
  const bodyOutput = op.kind === "query" || (op.output !== undefined && !outputIsTargetRow(op)) ? output : undefined;
  if (moves !== undefined && bodyOutput !== undefined) return `{ readonly transition: ${moves}; readonly output: ${bodyOutput} }`;
  return moves ?? bodyOutput ?? "void";
}

/** The parameters a declared operation takes, before `opts`, as `name: type` pairs. */
function operationParams(w: TsWriter, op: ServiceOperation, path: string, pkg: ServicePackage, ctx: RenderContext): string[] {
  const params: string[] = [];
  if (op.keyed) params.push("id: number | string");
  if (op.input !== undefined) params.push(`input: ${callerInputType(w, op, path, pkg, ctx)}`);
  if (op.kind === "query" && op.many) params.push(`query: ${w.useType("ListQueryInput", runtimeSpecifierFrom(path, "service", ctx))}`);
  return params;
}

/** The derived command of a transition (ADR-0066 §2): it takes the key and makes the move. */
function renderTransitionCommand(c: ServiceTransitionCommand, e: ServiceEntity, path: string, ctx: RenderContext, pkg: ServicePackage): string {
  const obj = e.obj;
  const name = obj.name;
  const t = c.transition;
  const w = new TsWriter();
  header(w, `${name} (${obj.fqn()}) — transition ${t.field}.${t.name}, service operation ${c.fn} (ADR-0066 §2)`);
  const runtime = runtimeSpecifierFrom(path, "service", ctx);
  const { table, cond } = addressedOf(w, e, path, ctx, runtime);
  const colMap = serviceColumnMap(e, ctx);
  const colMapArg = colMap === undefined ? "" : `, ${colMap}`;
  const row = w.useType(name, modulesOf(path, obj, ctx).contract);
  const deps = `${w.useType("ServiceDeps", indexSpecifier(ctx))}<A>`;
  const opOptions = `${w.useType("OpOptions", runtime)}<A>`;
  const opResult = w.useType("OpResult", runtime);
  const dialect = str(ctx.dialect);
  const spec = w.useType("TransitionSpec", runtime);
  w.doc(`\`${t.field}\`: ${t.from.join(", ")} → ${t.to}.`);
  w.line(`const move: ${spec} = ${transitionLiteral(t)};`);
  w.blank();
  const inTx = interactive(pkg);
  const tenancy = e.tenant;
  const builtIns = tenancy !== undefined && readsBuiltIns(tenancy);
  // With a tenant or the row check the permission point is asked before the row is read, and passes
  // none; the row check asks again with the row (ADR-0073 §3).
  const rowCheck = pkg.rowCheck && c.permission !== undefined;
  const view = e.readView ? w.use(`${lowerFirst(name)}View`, modulesOf(path, obj, ctx).entity) : undefined;
  const readView = rowCheck ? view : undefined;
  const readBack = (expr: string) =>
    view === undefined ? expr : `(await ${w.use("readThroughView", runtime)}(tx, ${view}, ${str(e.keyField)}, ${expr}${tenancy === undefined ? "" : `, ${tenantTerm(w, tenancy, view, runtime, "write")}`})) as ${row}`;
  const emitPermission = (rowArg: string) => {
    if (c.permission === undefined) w.line("// @public: the policy is not asked.");
    else w.line(`await ${w.use("checkPermission", runtime)}(deps.policy, ${str(c.permission)}, opts.actor, ${rowArg}, undefined, tx);`);
  };
  w.doc(
    ...(inTx
      ? [
          `Make the ${name} row \`id\` names move \`${t.name}\`. In one transaction, in ADR-0066 §6's order: load it`,
          "under a row lock (`not_found`), the permission point (`forbidden`), the state check",
          "(`invalid_transition`), the guarded update (`invalid_transition` or",
          "`transition_condition_failed` when it matches no row), the event hook. Answers the written row.",
        ]
      : [
          `Make the ${name} row \`id\` names move \`${t.name}\`. With no transaction (\`interactiveTransactions: false\`),`,
          "in ADR-0066 §6's order: load it (`not_found`), the permission point (`forbidden`), the state check",
          "(`invalid_transition`), the guarded update, which holds on its own (`invalid_transition` or",
          "`transition_condition_failed` when it matches no row). Answers the written row.",
        ]),
    ...(tenancy === undefined
      ? []
      : ["The permission point is asked first and gets no row, then the tenant (ADR-0072): another tenant's", `row is \`not_found\`${builtIns ? ", a built-in one `forbidden`" : ""}.`, ...(inTx ? [] : TWO_STATEMENTS_NOTE)]),
    ...(rowCheck ? ["The permission point is asked before the load, with no row, and again with the row (ADR-0073).", ...(inTx ? [] : STALE_ROW_NOTE)] : []),
  );
  w.block(`export async function ${c.fn}<A>(deps: ${deps}, id: number | string, opts: ${opOptions} = {}): Promise<${opResult}<${row}>> {`, () => {
    w.block(`return ${w.use(inTx ? "inWriteTransaction" : "withoutTransaction", runtime)}(deps.db, opts.tx, async (tx) => {`, () => {
      if (tenancy !== undefined || rowCheck) emitPermission("undefined");
      if (tenancy !== undefined) emitRequireTenant(w, runtime);
      if (builtIns) w.line(`const readable = ${cond("read")};`);
      w.line(`const cond = ${cond("write")};`);
      if (readView !== undefined) {
        w.line(`const locked = (await ${w.use("loadForWrite", runtime)}(tx, ${table}, ${builtIns ? "readable" : "cond"}, ${dialect}${colMapArg})) as ${row} | undefined;`);
        w.line(`if (locked === undefined) ${w.use("notFound", runtime)}();`);
        if (builtIns) w.line(`${w.use("refuseBuiltIn", runtime)}(locked, ${str(tenancy!.ownerField)});`);
        w.line(`const current = ${readBack("locked")};`);
      } else {
        w.line(`const current = (await ${w.use("loadForWrite", runtime)}(tx, ${table}, ${builtIns ? "readable" : "cond"}, ${dialect}${colMapArg})) as ${row} | undefined;`);
        w.line(`if (current === undefined) ${w.use("notFound", runtime)}();`);
        if (builtIns) w.line(`${w.use("refuseBuiltIn", runtime)}(current, ${str(tenancy!.ownerField)});`);
      }
      if (tenancy === undefined || rowCheck) emitPermission("current");
      w.line(`${w.use("checkState", runtime)}(current, [move]);`);
      w.line(`const row = ${readBack(`(await ${w.use("makeTransition", runtime)}(tx, ${table}, cond, move, ${dialect}${colMapArg}))`)}${view === undefined ? ` as ${row}` : ""};`);
      if (inTx) {
        w.line(
          emitWriteCall(w, runtime, `{ kind: "transition", entity: ${str(name)}, key: current.${e.keyField}, lifecycle: move.field, transition: move.name, from: String(current.${t.field}), to: move.to, operation: ${str(c.fn)}, actor: opts.actor, at: new Date() }`, tenancy !== undefined),
        );
      }
      w.line("return row;");
    }, `}${timerArg(ctx, obj.resolutionKey(), t.name)});`);
  });
  return w.toString();
}

/** The members a hook's or a body's context gains in a package with a tenant. */
function tenantMember(w: TsWriter, runtime: string, type: string): string {
  return `${w.useType("TenantContext", runtime)}<${type}>`;
}

/** A declared command or query (ADR-0066 §1): the shell around its hand-written body. */
function renderDeclaredOperation(op: ServiceOperation, path: string, ctx: RenderContext, pkg: ServicePackage): string {
  const keyList = op.inputKeyListField;
  // Whether the shell loads rows of the target: the one the path names, or each one the input's key list does.
  const loads = op.keyed || keyList !== undefined;
  if (op.transitions.length > 0 && !loads) {
    throw new CodegenError(`service: command ${op.name} lists @transitions but addresses no row by key, so it has no row to move`);
  }
  if (keyList !== undefined && outputIsTargetRow(op)) {
    throw new CodegenError(
      `service: command ${op.name} acts on every ${op.target!.obj.name} its ${op.input!.name}.${keyList} names and answers one ${op.target!.obj.name} (@outputRef); answer a value object instead`,
    );
  }
  if (!op.keyed && outputIsTargetRow(op)) {
    throw new CodegenError(
      `service: command ${op.name} addresses no row by key and answers one ${op.target!.obj.name} (@outputRef); give it a key or answer a value object instead`,
    );
  }
  const w = new TsWriter();
  header(w, `${pkg.package === "" ? "the model" : pkg.package} — ${op.kind} ${op.name}, a service operation (ADR-0066 §1)`);
  const runtime = runtimeSpecifierFrom(path, "service", ctx);
  const deps = `${w.useType("ServiceDeps", indexSpecifier(ctx))}<A>`;
  const opOptions = `${w.useType("OpOptions", runtime)}<A>`;
  const opResult = w.useType("OpResult", runtime);
  const dialect = str(ctx.dialect);
  const target = op.target;
  // The target's table and row type, imported only by an operation that reads or answers its row.
  const usesRow = loads || outputIsTargetRow(op);
  const command = op.kind === "command";
  const rowCheck = pkg.rowCheck && loads && op.permission !== undefined;
  // A keyed query of an object with a read view reads its view alone, so it names no table.
  const viewQuery = !command && loads && target?.readView === true;
  const addressed = target === undefined || !usesRow || viewQuery ? undefined : addressedOf(w, target, path, ctx, runtime);
  const table = addressed?.table;
  const colMap = target === undefined ? undefined : serviceColumnMap(target, ctx);
  const colMapArg = colMap === undefined ? "" : `, ${colMap}`;
  const row = target === undefined || !usesRow ? undefined : w.useType(target.obj.name, modulesOf(path, target.obj, ctx).contract);
  // Every declared operation of a project with `tenancy` receives the tenant. One whose target's rows
  // carry one needs it; any other may run without, as the operation that creates a tenant does.
  const hasTenant = pkg.tenantId !== undefined;
  const needsTenant = operationNeedsTenant(op);
  const keyedTenant = loads ? target?.tenant : undefined;
  const builtIns = command && keyedTenant !== undefined && readsBuiltIns(keyedTenant);
  // A keyed operation with a tenant or the row check asks the permission point before the row is
  // read; the row check asks again with the row and the input (ADR-0073 §3).
  const gateFirst = (hasTenant && loads) || rowCheck;
  const emitPermission = (rowArg: string, valuesArg: string) => {
    if (op.permission === undefined) w.line("// @public: the policy is not asked.");
    else w.line(`await ${w.use("checkPermission", runtime)}(deps.policy, ${str(op.permission)}, opts.actor, ${rowArg}, ${valuesArg}, tx);`);
  };
  const emitTenant = () => {
    if (needsTenant) emitRequireTenant(w, runtime);
    else if (hasTenant) w.line(`const tenant = await ${w.use("optionalTenant", runtime)}(deps.tenantOf, opts.actor);`);
  };
  const permissionStep = op.permission === undefined ? "no permission point (it is `@public`)" : "the permission point (`forbidden`)";
  const tenantStep = hasTenant ? [needsTenant ? "the actor's tenant (`forbidden` when it has none)" : "the actor's tenant, if it has one"] : [];
  const output = outputType(w, op, path, pkg, ctx);
  const params = [...operationParams(w, op, path, pkg, ctx), `opts: ${opOptions} = {}`];

  if (op.input !== undefined) {
    w.doc("What the input may name: every other key is refused.");
    objectLiteral(w, `const inputRules: ${w.useType("WriteBodyRules", runtime)} = `, knownFieldsMembers(op.input, ctx.loadedRoot), ";");
    w.blank();
  }
  if (op.transitions.length > 0) {
    const spec = w.useType("TransitionSpec", runtime);
    w.doc("The moves the command may make (`@transitions`).");
    w.block(`const moves: ${mapTypeExpression(spec, op.target !== undefined && recordNameShadowed(op.target.obj.name))} = {`, () => {
      for (const t of op.transitions) w.line(`${t.name}: ${transitionLiteral(t)},`);
    }, "};");
    w.blank();
  }
  const steps = [
    ...(gateFirst ? [permissionStep, ...tenantStep] : []),
    ...(op.keyed ? [command ? "load the target row under a row lock (`not_found`)" : "read the target row (`not_found`)"] : []),
    ...(op.input !== undefined ? ["validate the input"] : []),
    ...(gateFirst ? [] : [permissionStep, ...tenantStep]),
    ...(keyList !== undefined
      ? [
          `load every ${target!.obj.name} \`${keyList}\` names${command ? " under a row lock" : ""} (\`not_found\` for the whole request when one is missing)`,
          ...(op.permission === undefined ? [] : ["the permission point again for each row (`forbidden`)"]),
        ]
      : []),
    ...(rowCheck && op.keyed ? ["the permission point again, with the row (`forbidden`)"] : []),
    ...(op.transitions.length > 0 ? [`the state check${keyList === undefined ? "" : " of each row"} (\`invalid_transition\`)`] : []),
    "the body",
    ...(op.transitions.length > 0 ? [`the guarded update${keyList === undefined ? "" : " of each row"}`] : []),
    ...(command ? ["the event hook"] : []),
  ];
  w.doc(
    command
      ? `\`${op.name}\` (command). In one transaction, in ADR-0066 §6's order:`
      : `\`${op.name}\` (query). In the read scope, opening no write transaction:`,
    `${steps.join(", ")}.`,
  );
  w.block(`export async function ${op.name}<A>(deps: ${deps}, ${params.join(", ")}): Promise<${opResult}<${output}>> {`, () => {
    const scope = command ? w.use("inWriteTransaction", runtime) : w.use("inReadScope", runtime);
    w.block(`return ${scope}(deps.db, opts.tx, async (tx) => {`, () => {
      if (gateFirst) {
        emitPermission("undefined", "undefined");
        emitTenant();
      }
      // The condition on the row `id` names, and `current`, that row: the one the path names, or each one of a key list.
      const readView = (viewQuery || (rowCheck && target?.readView === true))
        ? w.use(`${lowerFirst(target!.obj.name)}View`, modulesOf(path, target!.obj, ctx).entity)
        : undefined;
      const emitCond = () => {
        w.line(`const cond = ${viewQuery ? addressedCond(w, target!, readView!, readView!, runtime, "read") : addressed!.cond(command ? "write" : "read")};`);
      };
      const emitLoad = () => {
        if (builtIns) w.line(`const readable = ${addressed!.cond("read")};`);
        emitCond();
        if (readView !== undefined && command) {
          w.line(`const locked = (await ${w.use("loadForWrite", runtime)}(tx, ${table}, ${builtIns ? "readable" : "cond"}, ${dialect}${colMapArg})) as ${row} | undefined;`);
          w.line(`if (locked === undefined) ${w.use("notFound", runtime)}();`);
          if (builtIns) w.line(`${w.use("refuseBuiltIn", runtime)}(locked, ${str(keyedTenant!.ownerField)});`);
          const viewScope = keyedTenant === undefined ? "" : `, ${tenantTerm(w, keyedTenant, readView, runtime, "write")}`;
          w.line(`const current = (await ${w.use("readThroughView", runtime)}(tx, ${readView}, ${str(target!.keyField)}, locked${viewScope})) as ${row};`);
        } else {
          const load = command
            ? `await ${w.use("loadForWrite", runtime)}(tx, ${table}, ${builtIns ? "readable" : "cond"}, ${dialect}${colMapArg})`
            : `await ${w.use("readOne", runtime)}(tx, ${readView ?? table}, cond${readView === undefined ? colMapArg : ""})`;
          w.line(`const current = (${load}) as ${row} | undefined;`);
          w.line(`if (current === undefined) ${w.use("notFound", runtime)}();`);
          if (builtIns) w.line(`${w.use("refuseBuiltIn", runtime)}(current, ${str(keyedTenant!.ownerField)});`);
        }
      };
      if (op.keyed) emitLoad();
      let values = "undefined";
      if (op.input !== undefined) {
        const schema = w.use(`${toPascalCase(op.name)}InputSchema`, operationsSpecifier(path, pkg, ctx));
        const given = op.inputKeyField === undefined ? "input" : `{ ...input, ${op.inputKeyField}: current.${target!.keyField} }`;
        w.line(`const values: ${inputType(w, op, path, pkg, ctx)} = ${w.use("validateBody", runtime)}(${schema}, ${given}, inputRules);`);
        values = "values";
      }
      if (!gateFirst) {
        emitPermission(op.keyed ? "current" : "undefined", values);
        emitTenant();
      }
      const emitCheckState = () => w.line(`${w.use("checkState", runtime)}(current, Object.values(moves));`);
      if (keyList !== undefined) {
        w.line(`// All or nothing: one ${target!.obj.name} that is missing or refused refuses the whole request.`);
        w.line(`const rows: ${row}[] = [];`);
        w.block(`for (const id of ${w.use("distinctKeys", runtime)}(values.${keyList})) {`, () => {
          emitLoad();
          w.line("rows.push(current);");
        });
        if (op.permission !== undefined || op.transitions.length > 0) {
          w.block("for (const current of rows) {", () => {
            if (op.permission !== undefined) emitPermission("current", values);
            if (op.transitions.length > 0) emitCheckState();
          });
        }
      } else {
        if (rowCheck) emitPermission("current", values);
        if (op.transitions.length > 0) emitCheckState();
      }
      const bodyArgs = [
        ...(op.input !== undefined ? ["values"] : []),
        ...(op.kind === "query" && op.many ? ["query"] : []),
        loads ? `{ ...${contextCall(w, runtime, hasTenant)}, ${op.keyed ? "row: current" : "rows"} }` : contextCall(w, runtime, hasTenant),
      ];
      const call = `await deps.bodies.${op.name}(${bodyArgs.join(", ")})`;
      if (!command) {
        w.line(`return ${call};`);
        return;
      }
      const readsOutcome = op.transitions.length > 0 || (op.output !== undefined && !outputIsTargetRow(op));
      w.line(readsOutcome ? `const outcome = ${call};` : `${call};`);
      const entity = target === undefined ? "undefined" : str(target.obj.name);
      const key = loads ? `current.${target!.keyField}` : "undefined";
      const commandKey = keyList === undefined ? key : `rows.map((r) => r.${target!.keyField})`;
      const commandEvent = emitWriteCall(w, runtime, `{ kind: "command", operation: ${str(op.name)}, entity: ${entity}, key: ${commandKey}, actor: opts.actor, at: new Date() }`, hasTenant);
      const emitAnswerRow = () => {
        if (!target!.readView) {
          w.line(`return (await ${w.use("readOne", runtime)}(tx, ${table}, cond${colMapArg})) as ${row};`);
          return;
        }
        const answerView = readView ?? w.use(`${lowerFirst(target!.obj.name)}View`, modulesOf(path, target!.obj, ctx).entity);
        const viewCond = addressedCond(w, target!, answerView, answerView, runtime, "write");
        w.line(
          `return ((await ${w.use("readOne", runtime)}(tx, ${answerView}, ${viewCond})) ?? (await ${w.use("readOne", runtime)}(tx, ${table}, cond${colMapArg}))) as ${row};`,
        );
      };
      if (op.transitions.length > 0) {
        const both = op.output !== undefined && !outputIsTargetRow(op);
        w.line(`const made = ${both ? "outcome.transition" : "outcome"};`);
        w.block(`if (made === "none") {`, () => w.line(commandEvent));
        const emitMove = () => {
          w.line(`await ${w.use("makeTransition", runtime)}(tx, ${table}, cond, move, ${dialect}${colMapArg});`);
          w.line(
            emitWriteCall(
              w,
              runtime,
              `{ kind: "transition", entity: ${entity}, key: ${key}, lifecycle: move.field, transition: move.name, from: String(current[move.field as keyof typeof current]), to: move.to, operation: ${str(op.name)}, actor: opts.actor, at: new Date() }`,
              hasTenant,
            ),
          );
        };
        w.block(`if (made !== "none") {`, () => {
          w.line("const move = moves[made]!;");
          if (keyList === undefined) return emitMove();
          w.block("for (const current of rows) {", () => {
            w.line(`const id = current.${target!.keyField};`);
            emitCond();
            emitMove();
          });
        });
        if (outputIsTargetRow(op)) emitAnswerRow();
        else if (both) w.line("return outcome.output;");
        return;
      }
      w.line(commandEvent);
      if (outputIsTargetRow(op)) emitAnswerRow();
      else if (op.output !== undefined) w.line("return outcome;");
    }, `}${timerArg(ctx, op.ownerName, op.name)});`);
  });
  return w.toString();
}

function renderServiceIndex(pkg: ServicePackage, path: string, ctx: RenderContext): string {
  const w = new TsWriter();
  const label = pkg.package === "" ? "the model's root package" : `package ${pkg.package}`;
  header(w, `${label} — service module (ADR-0067 layer 4)`);
  const runtime = runtimeSpecifierFrom(path, "service", ctx);
  const opOptions = `${w.useType("OpOptions", runtime)}<A>`;
  const opResult = w.useType("OpResult", runtime);
  const listPage = w.useType("ListPage", runtime);
  const query = w.useType("ListQueryInput", runtime);
  const type = serviceTypeName(pkg.package);
  const stem = type.replace(/Service$/, "");

  // The dialect's Drizzle base type, the queries generator's. A sync SQLite driver (bun:sqlite,
  // better-sqlite3) is accepted: the runtime drives its transaction with statements.
  // The index imports each entity's row type for its hooks; a `Record` among them
  // shadows the built-in utility (TS2315), so the Db alias takes the index signature.
  writeDbType(w, ctx.dialect, pkg.entities.some((ent) => recordNameShadowed(ent.obj.name)));

  const hasPolicy = pkg.permissions.length > 0;
  const hasBodies = pkg.operations.length > 0;
  if (hasPolicy) {
    w.blank();
    w.doc("Every permission a point of the package asks the policy about (ADR-0066 §1).");
    w.line(`export type ${stem}Permission = ${pkg.permissions.map(str).join(" | ")};`);
    w.blank();
    w.doc(
      "The policy: whether the actor may pass a permission point, given the loaded row and the input.",
      "Asked before anything is written; refusing answers 403 `forbidden`. Who holds a permission is data,",
      "and what the policy decides is code: implement it, and pass it in `deps.policy`.",
      ...(pkg.rowCheck
        ? [
            "An operation on one record asks twice (`api.rowCheck`, ADR-0073): before the row is read, with no",
            "row, whether the actor may do this at all; then with the row, whether to this one. A create's second",
            "question has no row and the validated input. No row and no input is the first question: answer it",
            "from the permission and the actor alone. A list asks once and passes neither.",
          ]
        : []),
    );
    w.line(`export type ${stem}Policy<A> = ${w.useType("Policy", runtime)}<${stem}Permission, A, Db>;`);
  }

  // Under `interactiveTransactions: false` there are no hooks and no event hook: each would run in
  // the write's transaction, and the store holds none (ADR-0067 §4).
  if (interactive(pkg)) {
    const hookContext = `${w.useType("HookContext", runtime)}<A, Db>${pkg.tenantId === undefined ? "" : ` & ${tenantMember(w, runtime, pkg.tenantId)}`}`;
    w.blank();
    w.doc(
      "Hooks on the derived writes, all optional: an absent hook does nothing. Each runs in the write's",
      "transaction (`ctx.tx`); a before hook may return a replacement input, and any hook may refuse",
      "(`ctx.refuse(code)`, 409), which rolls the whole write back.",
      ...(pkg.rowCheck
        ? ["The input is validated and the policy asked about the row before a before hook runs; what a hook", "puts in the input's place is validated again, and the policy is not asked about it."]
        : []),
    );
    w.block(`export interface ${stem}Hooks<A> {`, () => {
      for (const e of pkg.entities) {
        const updates = e.verbs.includes("update");
        if (!updates && !e.appendOnly) continue;
        if (!updates && !e.verbs.includes("create")) continue;
        const mods = modulesOf(path, e.obj, ctx);
        const row = w.useType(e.obj.name, mods.contract);
        const o = e.operations;
        const P = (f: string) => toPascalCase(f);
        if (e.verbs.includes("create")) {
          const create = createInputType(w, e, path, ctx);
          w.line(`before${P(o.create)}?(input: ${create}, ctx: ${hookContext}): ${create} | void | Promise<${create} | void>;`);
          w.line(`after${P(o.create)}?(row: ${row}, ctx: ${hookContext}): void | Promise<void>;`);
        }
        if (!updates) continue;
        const patch = w.useType(`${e.obj.name}Patch`, mods.contract);
        w.line(`before${P(o.update)}?(patch: ${patch}, current: ${row}, ctx: ${hookContext}): ${patch} | void | Promise<${patch} | void>;`);
        w.line(`after${P(o.update)}?(row: ${row}, previous: ${row}, ctx: ${hookContext}): void | Promise<void>;`);
        w.line(`before${P(o.delete)}?(current: ${row}, ctx: ${hookContext}): void | Promise<void>;`);
        w.line(`after${P(o.delete)}?(row: ${row}, ctx: ${hookContext}): void | Promise<void>;`);
      }
    });

    w.blank();
    w.doc(
      "The write-event hook: told about every write, in its transaction, with the actor (ADR-0066 §7).",
      "An outbox, a history table or an audit log is written here. Absent, nothing is told.",
    );
    w.line(
      pkg.tenantId === undefined
        ? `export type ${stem}Events<A> = ${w.useType("WriteEvents", runtime)}<A, Db>;`
        : `export type ${stem}Events<A> = ${w.useType("TenantWriteEvents", runtime)}<A, Db, ${pkg.tenantId}>;`,
    );
  }

  if (hasBodies) {
    w.blank();
    w.doc(
      "The hand-written bodies of the declared operations. The shell calls each inside its guarantee,",
      "after the row, the input and the permission point are checked: a command's body in the write",
      "transaction, a query's in the read scope. A command with `@transitions` returns the move to make",
      "or `\"none\"`; `ctx.refuse(code)` answers one of its `@errors` (409) and rolls everything back.",
      ...(pkg.operations.some((op) => op.inputKeyListField !== undefined)
        ? ["An operation whose input holds a list of its target's keys finds each row they name in `ctx.rows`, once."]
        : []),
    );
    w.block(`export interface ${stem}Bodies<A> {`, () => {
      for (const op of pkg.operations) {
        const output = outputType(w, op, path, pkg, ctx);
        const outcome = outcomeType(op, output);
        const errors = op.errors.length === 0 ? "never" : w.useType(`${toPascalCase(op.name)}BusinessError`, operationsSpecifier(path, pkg, ctx));
        const tenantType = pkg.tenantId === undefined || operationNeedsTenant(op) ? pkg.tenantId : `${pkg.tenantId} | undefined`;
        const bodyCtx = `${w.useType("BodyContext", runtime)}<A, Db, ${errors}>${tenantType === undefined ? "" : ` & ${tenantMember(w, runtime, tenantType)}`}`;
        const loads = op.keyed || op.inputKeyListField !== undefined;
        const rowType = loads ? w.useType(op.target!.obj.name, modulesOf(path, op.target!.obj, ctx).contract) : undefined;
        const ctxType = rowType === undefined ? bodyCtx : `${bodyCtx} & { readonly ${op.keyed ? `row: ${rowType}` : `rows: readonly ${rowType}[]`} }`;
        const args = [
          ...(op.input !== undefined ? [`input: ${inputType(w, op, path, pkg, ctx)}`] : []),
          ...(op.kind === "query" && op.many ? [`query: ${query}`] : []),
          `ctx: ${ctxType}`,
        ];
        w.line(`${op.name}(${args.join(", ")}): ${outcome} | Promise<${outcome}>;`);
      }
    });
  }

  w.blank();
  w.doc("What the service needs from the composition root. `A` is the app's actor type (ADR-0067 §7).");
  w.block("export interface ServiceDeps<A = unknown> {", () => {
    w.doc("The database every operation runs on. A caller may pass a transaction of its own per call (`opts.tx`).");
    w.line("readonly db: Db;");
    if (pkg.tenantId !== undefined) {
      w.doc(
        "Which tenant an actor acts for (`tenancy` in .metaobjects/config.json, ADR-0072). Take it from the",
        "actor your own authentication resolved, never from the request: every read and write of a tenant's",
        "rows is kept to what this returns. Returning nothing answers 403 `forbidden`.",
      );
      w.line(`readonly tenantOf: ${w.useType("TenantOf", runtime)}<A, ${pkg.tenantId}>;`);
    }
    if (hasPolicy) w.line(`readonly policy: ${stem}Policy<A>;`);
    if (hasBodies) w.line(`readonly bodies: ${stem}Bodies<A>;`);
    if (interactive(pkg)) {
      w.line(`readonly hooks?: ${stem}Hooks<A>;`);
      w.line(`readonly events?: ${stem}Events<A>;`);
    }
  });

  const calls: string[] = [];
  w.blank();
  w.doc(
    `The operations of ${label}. A transport, a job or an agent tool calls these; each answers an`,
    "`OpResult`, and a failure carries the status the REST contract gives its code.",
  );
  w.block(`export interface ${type}<A = unknown> {`, () => {
    for (const e of pkg.entities) {
      const row = rowTypeOf(w, e, path, ctx);
      const o = e.operations;
      for (const v of e.verbs) w.use(o[v], withExtIfRelative(`./${o[v]}`, ctx.extStyle));
      const page = e.kind === "entity" ? listPage : w.useType("ReadOnlyPage", runtime);
      w.line(`${o.list}(query?: ${query}, opts?: ${opOptions}): Promise<${opResult}<${page}<${row}>>>;`);
      calls.push(`${o.list}: (query, opts) => ${o.list}(deps, query, opts),`);
      if (e.verbs.includes("get")) {
        w.line(`${o.get}(id: number | string, opts?: ${opOptions}): Promise<${opResult}<${row}>>;`);
        calls.push(`${o.get}: (id, opts) => ${o.get}(deps, id, opts),`);
      }
      if (e.verbs.includes("create")) {
        w.line(`${o.create}(input: ${createBodyType(w, e, path, ctx)}, opts?: ${opOptions}): Promise<${opResult}<${row}>>;`);
        calls.push(`${o.create}: (input, opts) => ${o.create}(deps, input, opts),`);
      }
      if (e.verbs.includes("update")) {
        const patch = w.useType(`${e.obj.name}Patch`, modulesOf(path, e.obj, ctx).contract);
        w.line(`${o.update}(id: number | string, patch: ${patch}, opts?: ${opOptions}): Promise<${opResult}<${row}>>;`);
        w.line(`${o.delete}(id: number | string, opts?: ${opOptions}): Promise<${opResult}<void>>;`);
        calls.push(
          `${o.update}: (id, patch, opts) => ${o.update}(deps, id, patch, opts),`,
          `${o.delete}: (id, opts) => ${o.delete}(deps, id, opts),`,
        );
      }
      for (const r of e.relations) {
        w.use(r.fn, withExtIfRelative(`./${r.fn}`, ctx.extStyle));
        const targetRow = w.useType(r.target.name, modulesOf(path, r.target, ctx).contract);
        w.line(`${r.fn}(id: number | string, opts?: ${opOptions}, query?: ${w.useType("ListQueryInput", runtime)}): Promise<${opResult}<${targetRow}[]>>;`);
        calls.push(`${r.fn}: (id, opts, query) => ${r.fn}(deps, id, opts, query),`);
      }
      for (const c of e.commands) {
        w.use(c.fn, withExtIfRelative(`./${c.fn}`, ctx.extStyle));
        w.line(`${c.fn}(id: number | string, opts?: ${opOptions}): Promise<${opResult}<${row}>>;`);
        calls.push(`${c.fn}: (id, opts) => ${c.fn}(deps, id, opts),`);
      }
    }
    for (const op of pkg.operations) {
      w.use(op.name, withExtIfRelative(`./${op.name}`, ctx.extStyle));
      const params = operationParams(w, op, path, pkg, ctx);
      const names = params.map((p) => p.slice(0, p.indexOf(":")));
      w.line(`${op.name}(${[...params, `opts?: ${opOptions}`].join(", ")}): Promise<${opResult}<${outputType(w, op, path, pkg, ctx)}>>;`);
      calls.push(`${op.name}: (${[...names, "opts"].join(", ")}) => ${op.name}(deps, ${[...names, "opts"].join(", ")}),`);
    }
  });

  w.blank();
  w.doc(`Bind the operations of ${label} to \`deps\`.`);
  w.block(`export function ${serviceFactoryName(pkg.package)}<A = unknown>(deps: ServiceDeps<A>): ${type}<A> {`, () => {
    w.block("return {", () => {
      for (const c of calls) w.line(c);
    }, "};");
  });

  const withWire = () => w.use("withWire", runtime);
  const timestampWire = () => w.use("timestampWire", runtime);
  for (const e of pkg.entities) {
    const src = sourcesOf(w, e, path, ctx);
    const decimals =
      e.discriminator !== undefined
        ? wireOptionMembers(e.obj, ctx.loadedRoot, e.hierarchy)
        : wireOptionMembers(e.hierarchy.length > 1 ? e.hierarchy : e.obj, ctx.loadedRoot);
    const colMap = serviceColumnMap(e, ctx);
    const tsWire = colMap === undefined ? `${timestampWire()}(${src.read})` : `${w.use("timestampWireMapped", runtime)}(${src.read}, ${colMap})`;
    w.blank();
    w.doc(`The wire form (ADR-0019) of a ${e.obj.name} row: what a transport sends.`);
    objectLiteral(w, `export const ${wireMapperName(e.obj.name)} = ${withWire()}(${tsWire}, `, decimals, ");");
    if (src.view !== undefined) {
      w.blank();
      w.doc(
        `The wire form of a ${e.obj.name} row a write answers: read back through the replica view, or the`,
        "table's row when the view has none, so it is mapped against both.",
      );
      objectLiteral(w, `export const ${writeWireMapperName(e.obj.name)} = ${withWire()}(${timestampWire()}(${src.table}, ${src.view}), `, decimals, ");");
    }
    for (const r of e.relations) {
      w.blank();
      w.doc(`The wire form of a row of ${e.obj.name}'s ${r.name}.`);
      const target = w.use(ctx.collectionName(r.target), modulesOf(path, r.target, ctx).entity);
      const relColMap = relationTargetColumnMap(r, ctx);
      const relTs = relColMap === undefined ? `${timestampWire()}(${target})` : `${w.use("timestampWireMapped", runtime)}(${target}, ${relColMap})`;
      objectLiteral(w, `export const ${wireMapperName(r.fn)} = ${withWire()}(${relTs}, `, wireOptionMembers(r.targetObjects, ctx.loadedRoot, tphHierarchy(r.targetObjects[0]!, ctx.loadedRoot)), ");");
    }
  }
  return w.toString();
}

/** One route the transport mounts: its method and Fastify path, before the API prefix. */
interface MountedRoute {
  readonly method: string;
  readonly path: string;
  readonly what: string;
}

/**
 * Refuse two routes on one method and path (placeholder names ignored): a declared binding on a
 * derived CRUD route, or two derived paths that meet (ADR-0066 §5: the transport generator that
 * mounts the routes refuses a collision the loader cannot see).
 */
function refuseRouteCollisions(routes: readonly MountedRoute[]): void {
  const seen = new Map<string, string>();
  for (const r of routes) {
    const key = `${r.method} ${r.path.replace(/:[^/]+/g, ":")}`;
    const prior = seen.get(key);
    if (prior !== undefined) throw new CodegenError(`service-routes: ${r.what} and ${prior} are both mounted on ${r.method} ${r.path}`);
    seen.set(key, r.what);
  }
}

/** Refuse the transport when any answer it sends would carry a `@secret` inside a value object. */
function refuseSecretAnswers(pkg: ServicePackage, ctx: RenderContext): void {
  for (const e of pkg.entities) {
    refuseSentSecrets(`"${e.obj.name}"`, e.discriminator !== undefined ? [e.obj] : e.hierarchy, e.hierarchy);
    for (const r of e.relations) refuseSentSecrets(`"${e.obj.name}.${r.name}"`, r.targetObjects, tphHierarchy(r.targetObjects[0]!, ctx.loadedRoot));
  }
  for (const op of pkg.operations) if (op.output !== undefined) refuseSecretOutput(op.name, op.output, ctx.loadedRoot);
}

/**
 * The wire argument of a declared operation's answer. The target's row goes through the target's
 * mapper, as the CRUD routes send it. Any other entity or projection answer is the body's own value,
 * sent as it is but for its credential fields, which are left out of every row.
 */
function outputWire(w: TsWriter, op: ServiceOperation, serviceIndex: string, runtime: string, ctx: RenderContext): string {
  if (outputIsTargetRow(op)) {
    const mapper = op.target!.readView ? writeWireMapperName(op.target!.obj.name) : wireMapperName(op.target!.obj.name);
    return `, ${w.use(mapper, serviceIndex)}`;
  }
  if (op.output === undefined || op.output.subType === OBJECT_SUBTYPE_VALUE) return "";
  const hidden = sentRowHiddenNames(op.output, ctx.loadedRoot);
  if (hidden.length === 0) return "";
  const omit = `${w.use("omitCredentials", runtime)}(${op.many ? "row" : "value"}, [${hidden.map((h) => str(h)).join(", ")}])`;
  return op.many ? `, (rows) => rows.map((row) => ${omit})` : `, (value) => ${omit}`;
}

/** Every route a transport of package `pkg` mounts, before the API prefix. */
function transportRoutes(pkg: ServicePackage): MountedRoute[] {
  const mounted: MountedRoute[] = [];
  for (const e of pkg.entities) {
    const base = e.path;
    const item = `${base}/:id`;
    const keyed = e.verbs.includes("get");
    mounted.push({ method: "GET", path: base, what: `${e.obj.name} list` });
    if (keyed) mounted.push({ method: "GET", path: item, what: `${e.obj.name} get` });
    // A read-only or shared object answers its writes 405; a single-table base serves no writes at all.
    const mounts = (verb: "create" | "update") => e.kind !== "entity" || e.verbs.includes(verb) || e.refusedVerbs.includes(verb);
    const what = (verb: "create" | "update" | "delete") => `${e.obj.name} ${e.verbs.includes(verb) ? verb : "405"}`;
    if (mounts("create")) mounted.push({ method: "POST", path: base, what: what("create") });
    if (mounts("update")) {
      if (keyed) {
        mounted.push(
          { method: "PATCH", path: item, what: what("update") },
          { method: "PUT", path: item, what: what("update") },
          { method: "DELETE", path: item, what: what("delete") },
        );
      }
    }
    for (const r of e.relations) mounted.push({ method: "GET", path: `${item}/${r.name}`, what: `${e.obj.name}.${r.name} traversal` });
    for (const c of e.commands) mounted.push({ method: "POST", path: `${item}/${c.transition.name}`, what: `transition ${e.obj.name}.${c.transition.name}` });
    for (const t of e.refusedTransitions) mounted.push({ method: "POST", path: `${item}/${t}`, what: `transition ${e.obj.name}.${t} 405` });
  }
  for (const op of pkg.operations) mounted.push({ method: op.method, path: op.path, what: `operation ${op.name}` });
  return mounted;
}

/** A create a project setting refuses, or a write of an existing row (update, delete, transition). */
type RefusedWrite = "create" | "change";

/** Why `write` of an entity answers 405: what the body names it, the handler's suffix, the comment above. */
function refusalOf(e: ServiceEntity, write: RefusedWrite): { resource: string; suffix: string; note: string } {
  // A shared object has no create either, so a missing create is never `appendOnly`'s doing.
  if (write === "change" && e.appendOnly && !e.refusedVerbs.includes("create")) return APPEND_ONLY_REFUSAL;
  if (e.tenant === undefined) {
    return { resource: str("shared object"), suffix: "ReadOnly", note: "// Shared by every tenant (tenancy.shared): every write answers 405." };
  }
  // Only the create is taken from a tenant; its update is refused when the project lists it too.
  if (write === "change") return APPEND_ONLY_REFUSAL;
  return { resource: str("tenant"), suffix: "NotCreated", note: "// A tenant is created by a declared operation, not here." };
}

const APPEND_ONLY_REFUSAL = {
  resource: str("append-only object"),
  suffix: "AppendOnly",
  note: "// Rows are only ever added (appendOnly): a change or a delete answers 405.",
} as const;

/** True when the transport cannot run without an actor: every route is guarded, or some need a tenant. */
function actorRequired(pkg: ServicePackage): boolean {
  return pkg.guarded || pkg.tenantId !== undefined;
}

/** The doc of the transport's `getActor` option. */
function getActorDoc(pkg: ServicePackage): string[] {
  if (pkg.guarded) {
    return [
      "Who a request is for (ADR-0067 §7, required under `api.guard: required`): the app's own",
      "resolver, from its own authentication. The service never looks inside the actor; it hands",
      "it to the policy, the bodies, the hooks and the event hook. Returning `undefined` answers",
      "401 `unauthenticated` on every guarded route.",
    ];
  }
  if (pkg.tenantId !== undefined) {
    return [
      "Who a request is for (ADR-0067 §7, required when the project has tenants): the app's own",
      "resolver, from its own authentication. The service asks `tenantOf` for the actor's tenant.",
      "Returning `undefined` answers 401 `unauthenticated` on every route of a tenant's rows.",
    ];
  }
  return [
    "Who a request is for (ADR-0067 §7): the app's own resolver, from its own authentication. The",
    "service never looks inside the actor; it hands it to the policy, the bodies, the hooks and the",
    "event hook. Absent, every operation runs with no actor, which a policy may refuse.",
  ];
}

/** How a transport writes the calls that convert JSON names (ADR-0079): the argument an object's table
 *  adds to a call, or the call as it is when the object's JSON has the model's names. */
function jsonNameCalls(w: TsWriter, path: string, runtime: string, ctx: RenderContext) {
  const generated = (obj: MetaObject): string => w.use(jsonNamesConst(obj), modulesOf(path, obj, ctx).entity);
  const table = (obj: MetaObject | undefined): string | undefined =>
    obj === undefined || !hasJsonNames(obj) ? undefined : isProvidedValueObject(obj) ? jsonNamesConst(obj) : generated(obj);
  return {
    /** Declare the tables of the operations' `@provided` inputs and outputs, which no generated module has. */
    writeProvided: (operations: readonly ServiceOperation[]): void =>
      writeProvidedJsonNames(w, operations.flatMap((op) => [op.input, op.output].filter((o) => o !== undefined)), generated),
    /** `body`, sent in the JSON names of `obj`, in model names. */
    body: (obj: MetaObject, body: string): string => {
      const names = table(obj);
      if (names === undefined) return body;
      const hierarchy = table(tphDiscriminatorBase(obj));
      return `${w.use("jsonBody", runtime)}(${names}, ${body}${hierarchy === undefined ? "" : `, ${hierarchy}`})`;
    },
    /** `query`, whose words are the JSON names of `obj`. */
    query: (obj: MetaObject | undefined, query: string): string => {
      const names = table(obj);
      return names === undefined ? query : `${w.use("jsonQuery", runtime)}(${names}, ${query})`;
    },
    /** The argument of a call that reads or answers `obj`; `missing` stands for an argument left out before it. */
    argument: (obj: MetaObject | undefined, missing = ""): string => {
      const names = table(obj);
      return names === undefined ? "" : `${missing}, ${names}`;
    },
  };
}

/** The thin Fastify transport of package `pkg`: parse, resolve the actor, call the service, send what it answered. */
export function renderFastifyTransport(pkg: ServicePackage, ctx: RenderContext): ServiceFile {
  const path = fastifyTransportPath(pkg.package);
  const w = new TsWriter();
  const label = pkg.package === "" ? "the model's root package" : `package ${pkg.package}`;
  header(w, `${label} — Fastify transport (ADR-0067 layer 5)`);
  const runtime = runtimeSpecifierFrom(path, "service-fastify", ctx);
  const serviceRuntime = runtimeSpecifierFrom(path, "service", ctx);
  const serviceIndex = contractSpecifier(path, servicePath(pkg.package, SERVICE_INDEX_FILE), ctx.extStyle);
  const fastifyInstance = w.useType("FastifyInstance", "fastify");
  const fastifyRequest = w.useType("FastifyRequest", "fastify");
  const send = w.use("sendOpResult", runtime);
  const handler = w.use("withContractErrorHandler", runtime);
  const parseQuery = w.use("parseListQueryString", runtime);
  const rawQuery = w.use("rawQueryOf", runtime);
  const type = w.useType(serviceTypeName(pkg.package), serviceIndex);
  const routes = serviceRoutesName(pkg.package);
  const json = jsonNameCalls(w, path, runtime, ctx);

  refuseRouteCollisions(transportRoutes(pkg));
  refuseSecretAnswers(pkg, ctx);

  json.writeProvided(pkg.operations);
  w.doc("What the routes need: the service they call, and who is calling.");
  w.block(`export interface ${type}RoutesOptions<A = unknown> {`, () => {
    w.line(`readonly service: ${type}<A>;`);
    w.doc(...getActorDoc(pkg));
    w.line(`readonly getActor${actorRequired(pkg) ? "" : "?"}: (request: ${fastifyRequest}) => A | undefined | Promise<A | undefined>;`);
  });
  w.blank();
  w.doc(
    `Mount the REST routes of ${label}. Each route parses the request, resolves the actor, calls one`,
    "operation of the service and sends what it answered; it holds no rules. Register it with the",
    `service: \`app.register(${routes}, { service, getActor })\`.`,
  );
  w.block(`export async function ${routes}<A = unknown>(fastify: ${fastifyInstance}, opts: ${type}RoutesOptions<A>): Promise<void> {`, () => {
    w.line("const { service } = opts;");
    w.line(`const actorOf = async (req: ${fastifyRequest}): Promise<${w.useType("OpOptions", serviceRuntime)}<A>> => ({ actor: (await opts.getActor${actorRequired(pkg) ? "" : "?."}(req)) as A | undefined });`);
    w.line(`const ro = ${handler}(undefined);`);
    const mount = (app: string) => {
      for (const e of pkg.entities) {
        const toWire = w.use(wireMapperName(e.obj.name), serviceIndex);
        const o = e.operations;
        const base = str(e.path);
        const item = str(`${e.path}/:id`);
        const params = "{ Params: { id: string } }";
        const keyed = e.verbs.includes("get");
        if (e.kind !== "entity") {
          const listPage = w.use("sendListPage", runtime);
          const exported = ctx.includeReportExport && ctx.exportsList(e.obj);
          const exportOf = exported ? `, { spec: ${w.use(`${e.obj.name}Export`, exportSpecifier(path, e.obj, ctx))}, path: ${base} }` : "";
          w.line(
            `${app}.get(${base}, ro, async (req, reply) => ${listPage}(reply, await service.${o.list}(${json.query(e.obj, `${parseQuery}(${rawQuery}(req.raw.url))`)}, await actorOf(req)), ${toWire}${exportOf}${json.argument(e.obj, exportOf === "" ? ", undefined" : "")}));`,
          );
          if (keyed) w.line(`${app}.get<${params}>(${item}, ro, async (req, reply) => ${send}(reply, await service.${o.get}(req.params.id, await actorOf(req)), 200, ${toWire}${json.argument(e.obj)}));`);
          const notAllowed = w.use("methodNotAllowed", runtime);
          w.line(`// A ${e.kind} is read-only: every write answers 405.`);
          w.line(`const ${lowerFirst(e.obj.name)}ReadOnly = async (req: ${fastifyRequest}, reply: ${w.useType("FastifyReply", "fastify")}) => reply.code(405).send(${notAllowed}(req.method, ${str(e.kind)}));`);
          w.line(`${app}.post(${base}, ro, ${lowerFirst(e.obj.name)}ReadOnly);`);
          if (keyed) for (const verb of ["patch", "put", "delete"]) w.line(`${app}.${verb}(${item}, ro, ${lowerFirst(e.obj.name)}ReadOnly);`);
          continue;
        }
        const listPage = w.use("sendListPage", runtime);
        const exported = ctx.includeReportExport && ctx.exportsList(e.obj);
        const exportOf = exported ? `, { spec: ${w.use(`${e.obj.name}Export`, exportSpecifier(path, e.obj, ctx))}, path: ${base} }` : "";
        w.line(
          `${app}.get(${base}, ro, async (req, reply) => ${listPage}(reply, await service.${o.list}(${json.query(e.obj, `${parseQuery}(${rawQuery}(req.raw.url))`)}, await actorOf(req)), ${toWire}${exportOf}${json.argument(e.obj, exportOf === "" ? ", undefined" : "")}));`,
        );
        w.line(`${app}.get<${params}>(${item}, ro, async (req, reply) => ${send}(reply, await service.${o.get}(req.params.id, await actorOf(req)), 200, ${toWire}${json.argument(e.obj)}));`);
        const writeWire = e.readView && (e.verbs.includes("create") || e.verbs.includes("update") || e.commands.length > 0) ? w.use(writeWireMapperName(e.obj.name), serviceIndex) : toWire;
        const declared = new Set<string>();
        /** The 405 handler for `write`, declared once per reason. */
        const refused = (write: RefusedWrite): string => {
          const { resource, suffix, note } = refusalOf(e, write);
          const name = `${lowerFirst(e.obj.name)}${suffix}`;
          if (!declared.has(name)) {
            declared.add(name);
            const notAllowed = w.use("methodNotAllowed", runtime);
            w.line(note);
            w.line(`const ${name} = async (req: ${fastifyRequest}, reply: ${w.useType("FastifyReply", "fastify")}) => reply.code(405).send(${notAllowed}(req.method, ${resource}));`);
          }
          return name;
        };
        if (e.refusedVerbs.includes("create")) {
          const handler = refused("create");
          w.line(`${app}.post(${base}, ro, ${handler});`);
        }
        if (e.refusedVerbs.includes("update")) {
          const handler = refused("change");
          for (const verb of ["patch", "put", "delete"]) w.line(`${app}.${verb}(${item}, ro, ${handler});`);
        }
        for (const t of e.refusedTransitions) {
          const handler = refused("change");
          w.line(`${app}.post(${str(`${e.path}/:id/${t}`)}, ro, ${handler});`);
        }
        if (e.verbs.includes("create")) {
          const create = createBodyType(w, e, path, ctx);
          w.line(`${app}.post(${base}, ro, async (req, reply) => ${send}(reply, await service.${o.create}(${json.body(e.obj, "req.body")} as ${create}, await actorOf(req)), 201, ${writeWire}${json.argument(e.obj)}));`);
        }
        if (e.verbs.includes("update")) {
          const patch = w.useType(`${e.obj.name}Patch`, modulesOf(path, e.obj, ctx).contract);
          w.line("// The update is reachable by PATCH and by PUT, as in every port.");
          for (const verb of ["patch", "put"]) {
            w.line(
              `${app}.${verb}<${params}>(${item}, ro, async (req, reply) => ${send}(reply, await service.${o.update}(req.params.id, ${json.body(e.obj, "req.body")} as ${patch}, await actorOf(req)), 200, ${writeWire}${json.argument(e.obj)}));`,
            );
          }
          w.line(`${app}.delete<${params}>(${item}, ro, async (req, reply) => ${send}(reply, await service.${o.delete}(req.params.id, await actorOf(req)), 204));`);
        }
        for (const c of e.commands) {
          w.line(
            `${app}.post<${params}>(${str(`${e.path}/:id/${c.transition.name}`)}, ro, async (req, reply) => ${send}(reply, await service.${c.fn}(req.params.id, await actorOf(req)), 200, ${writeWire}${json.argument(e.obj)}));`,
          );
        }
        for (const r of e.relations) {
          const relWire = w.use(wireMapperName(r.fn), serviceIndex);
          w.line(
            `${app}.get<${params}>(${str(`${e.path}/:id/${r.name}`)}, ro, async (req, reply) => ${send}(reply, await service.${r.fn}(req.params.id, await actorOf(req), ${json.query(r.target, `${parseQuery}(${rawQuery}(req.raw.url))`)}), 200, (rows) => rows.map(${relWire})${json.argument(r.target)}));`,
          );
        }
      }
      for (const op of pkg.operations) {
        const key = op.keyed ? op.target!.keyField : undefined;
        const generic = key === undefined ? "" : `<{ Params: { ${key}: string } }>`;
        const fromGet = op.method === "GET" || op.method === "DELETE";
        const listInput = listInputOf(op);
        const listQuery = `${parseQuery}(${rawQuery}(req.raw.url))`;
        const args = [
          ...(key === undefined ? [] : [`req.params.${key}`]),
          ...(op.input !== undefined ? [`(${json.body(op.input, fromGet ? queryInputCall(w, runtime, op.input, `${rawQuery}(req.raw.url)`, listInput, json.argument(op.input, listInput === undefined ? ", undefined" : "")) : "req.body ?? {}")}) as never`] : []),
          ...(op.kind === "query" && op.many ? [json.query(op.output, listInput === undefined ? listQuery : `${w.use("listQueryBeside", runtime)}(${listQuery}, ${listInput}${json.argument(op.input)})`)] : []),
          "await actorOf(req)",
        ];
        const result = `await service.${op.name}(${args.join(", ")})`;
        const mapped = outputWire(w, op, serviceIndex, runtime, ctx);
        const wire = `${mapped}${json.argument(op.output, mapped === "" ? ", undefined" : "")}`;
        const status = op.output === undefined && op.kind === "command" ? "204" : "200";
        w.line(`${app}.${op.method.toLowerCase()}${generic}(${str(op.path)}, ro, async (req, reply) => ${send}(reply, ${result}, ${status}${wire}));`);
      }
    };
    if (ctx.apiPrefix) {
      w.block("await fastify.register(async (app) => {", () => mount("app"), `}, { prefix: ${str(ctx.apiPrefix)} });`);
    } else {
      mount("fastify");
    }
  });
  return { path, content: w.toString() };
}

/** The thin Hono transport of package `pkg`: the Fastify transport's routes, on a Hono app. */
export function renderHonoTransport(pkg: ServicePackage, ctx: RenderContext): ServiceFile {
  const path = honoTransportPath(pkg.package);
  const w = new TsWriter();
  const label = pkg.package === "" ? "the model's root package" : `package ${pkg.package}`;
  header(w, `${label} — Hono transport (ADR-0067 layer 5)`);
  const runtime = runtimeSpecifierFrom(path, "service-hono", ctx);
  const serviceRuntime = runtimeSpecifierFrom(path, "service", ctx);
  const serviceIndex = contractSpecifier(path, servicePath(pkg.package, SERVICE_INDEX_FILE), ctx.extStyle);
  const hono = w.useType("Hono", "hono");
  const context = w.useType("Context", "hono");
  const send = w.use("sendOpResult", runtime);
  const guard = w.use("guardRoute", runtime);
  const readBody = w.use("readBody", runtime);
  const parseQuery = w.use("parseListQueryString", runtime);
  const rawQuery = w.use("rawQueryOf", runtime);
  const type = w.useType(serviceTypeName(pkg.package), serviceIndex);
  const routes = serviceHonoRoutesName(pkg.package);
  const json = jsonNameCalls(w, path, runtime, ctx);
  const prefix = ctx.apiPrefix ?? "";
  const at = (p: string) => str(`${prefix}${p}`);

  refuseRouteCollisions(transportRoutes(pkg));
  refuseSecretAnswers(pkg, ctx);

  json.writeProvided(pkg.operations);
  w.doc("What the routes need: the service they call, and who is calling.");
  w.block(`export interface ${type}HonoRoutesOptions<A = unknown> {`, () => {
    w.line(`readonly service: ${type}<A>;`);
    w.doc(...getActorDoc(pkg));
    w.line(`readonly getActor${actorRequired(pkg) ? "" : "?"}: (c: ${context}) => A | undefined | Promise<A | undefined>;`);
  });
  w.blank();
  w.doc(
    `Mount the REST routes of ${label} on \`app\`. Each route reads the request, resolves the actor,`,
    "calls one operation of the service and answers what it answered; it holds no rules. Call it",
    `with the service: \`${routes}(app, { service, getActor })\`.`,
  );
  w.block(`export function ${routes}<A = unknown>(app: ${hono}<any, any, any>, opts: ${type}HonoRoutesOptions<A>): void {`, () => {
    w.line("const { service } = opts;");
    w.line(`const actorOf = async (c: ${context}): Promise<${w.useType("OpOptions", serviceRuntime)}<A>> => ({ actor: (await opts.getActor${actorRequired(pkg) ? "" : "?."}(c)) as A | undefined });`);
    // Hono tries routes in the order they are added, where Fastify's router prefers a fixed path
    // segment to a parameter wherever two paths differ. So the routes are added in that order,
    // `/requests/totals` before `/requests/:id`, and answer as the Fastify transport's do.
    const routes: Array<{ path: string; emit: () => void }> = [];
    const route = (path: string, emit: () => void) => routes.push({ path, emit });
    for (const e of pkg.entities) {
      const toWire = w.use(wireMapperName(e.obj.name), serviceIndex);
      const o = e.operations;
      const basePath = e.path;
      const itemPath = `${basePath}/:id`;
      const base = at(basePath);
      const item = at(itemPath);
      const id = `c.req.param("id") ?? ""`;
      const keyed = e.verbs.includes("get");
      if (e.kind !== "entity") {
        const listPage = w.use("sendListPage", runtime);
        const notAllowed = w.use("methodNotAllowed", runtime);
        const exported = ctx.includeReportExport && ctx.exportsList(e.obj);
        const exportOf = exported ? `, { spec: ${w.use(`${e.obj.name}Export`, exportSpecifier(path, e.obj, ctx))}, path: ${str(basePath)} }` : "";
        const kind = str(e.kind);
        route(basePath, () => {
          w.line(`app.get(${base}, ${guard}(async (c) => ${listPage}(c, await service.${o.list}(${json.query(e.obj, `${parseQuery}(${rawQuery}(c.req.url))`)}, await actorOf(c)), ${toWire}${exportOf}${json.argument(e.obj, exportOf === "" ? ", undefined" : "")})));`);
          w.line(`// A ${e.kind} is read-only: every write answers 405.`);
          w.line(`app.post(${base}, (c) => ${notAllowed}(c, ${kind}));`);
        });
        if (keyed) {
          route(itemPath, () => {
            w.line(`app.get(${item}, ${guard}(async (c) => ${send}(c, await service.${o.get}(${id}, await actorOf(c)), 200, ${toWire}${json.argument(e.obj)})));`);
            for (const verb of ["patch", "put", "delete"]) w.line(`app.${verb}(${item}, (c) => ${notAllowed}(c, ${kind}));`);
          });
        }
        continue;
      }
      const creates = e.verbs.includes("create");
      const writable = e.verbs.includes("update");
      const mods = modulesOf(path, e.obj, ctx);
      const create = creates ? createBodyType(w, e, path, ctx) : "";
      const patch = writable ? w.useType(`${e.obj.name}Patch`, mods.contract) : "";
      const refuse = (write: RefusedWrite) => `(c) => ${w.use("methodNotAllowed", runtime)}(c, ${refusalOf(e, write).resource})`;
      const writeWire = e.readView && (creates || writable || e.commands.length > 0) ? w.use(writeWireMapperName(e.obj.name), serviceIndex) : toWire;
      const listPage = w.use("sendListPage", runtime);
      const exported = ctx.includeReportExport && ctx.exportsList(e.obj);
      const exportOf = exported ? `, { spec: ${w.use(`${e.obj.name}Export`, exportSpecifier(path, e.obj, ctx))}, path: ${str(basePath)} }` : "";
      route(basePath, () => {
        w.line(`app.get(${base}, ${guard}(async (c) => ${listPage}(c, await service.${o.list}(${json.query(e.obj, `${parseQuery}(${rawQuery}(c.req.url))`)}, await actorOf(c)), ${toWire}${exportOf}${json.argument(e.obj, exportOf === "" ? ", undefined" : "")})));`);
        if (e.refusedVerbs.includes("create")) {
          w.line(refusalOf(e, "create").note);
          w.line(`app.post(${base}, ${refuse("create")});`);
        }
        if (!creates) return;
        w.block(`app.post(${base}, ${guard}(async (c) => {`, () => {
          w.line(`const read = await ${readBody}(c);`);
          w.line("if (!read.ok) return read.response;");
          w.line(`return ${send}(c, await service.${o.create}(${json.body(e.obj, "read.body")} as ${create}, await actorOf(c)), 201, ${writeWire}${json.argument(e.obj)});`);
        }, "}));");
      });
      route(itemPath, () => {
        w.line(`app.get(${item}, ${guard}(async (c) => ${send}(c, await service.${o.get}(${id}, await actorOf(c)), 200, ${toWire}${json.argument(e.obj)})));`);
        if (e.refusedVerbs.includes("update")) {
          const { note } = refusalOf(e, "change");
          // A shared object's reason stands above its first refused route, the create.
          if (!e.refusedVerbs.includes("create") || note !== refusalOf(e, "create").note) w.line(note);
          for (const verb of ["patch", "put", "delete"]) w.line(`app.${verb}(${item}, ${refuse("change")});`);
        }
        if (!writable) return;
        w.line("// The update is reachable by PATCH and by PUT, as in every port.");
        for (const verb of ["patch", "put"]) {
          w.block(`app.${verb}(${item}, ${guard}(async (c) => {`, () => {
            w.line(`const read = await ${readBody}(c);`);
            w.line("if (!read.ok) return read.response;");
            w.line(`return ${send}(c, await service.${o.update}(${id}, ${json.body(e.obj, "read.body")} as ${patch}, await actorOf(c)), 200, ${writeWire}${json.argument(e.obj)});`);
          }, "}));");
        }
        w.line(`app.delete(${item}, ${guard}(async (c) => ${send}(c, await service.${o.delete}(${id}, await actorOf(c)), 204)));`);
      });
      for (const t of e.refusedTransitions) {
        const path = `${itemPath}/${t}`;
        route(path, () => w.line(`app.post(${at(path)}, ${refuse("change")});`));
      }
      for (const c of e.commands) {
        const path = `${itemPath}/${c.transition.name}`;
        route(path, () =>
          w.line(`app.post(${at(path)}, ${guard}(async (c) => ${send}(c, await service.${c.fn}(${id}, await actorOf(c)), 200, ${writeWire}${json.argument(e.obj)})));`),
        );
      }
      for (const r of e.relations) {
        const path = `${itemPath}/${r.name}`;
        const relWire = w.use(wireMapperName(r.fn), serviceIndex);
        route(path, () =>
          w.line(`app.get(${at(path)}, ${guard}(async (c) => ${send}(c, await service.${r.fn}(${id}, await actorOf(c), ${json.query(r.target, `${parseQuery}(${rawQuery}(c.req.url))`)}), 200, (rows) => rows.map(${relWire})${json.argument(r.target)})));`),
        );
      }
    }
    for (const op of pkg.operations) {
      const key = op.keyed ? op.target!.keyField : undefined;
      const fromGet = op.method === "GET" || op.method === "DELETE";
      const readsBody = op.input !== undefined && !fromGet;
      const listInput = listInputOf(op);
      const listQuery = `${parseQuery}(${rawQuery}(c.req.url))`;
      const args = [
        ...(key === undefined ? [] : [`c.req.param(${str(key)}) ?? ""`]),
        ...(op.input !== undefined ? [`(${json.body(op.input, fromGet ? queryInputCall(w, runtime, op.input, `${rawQuery}(c.req.url)`, listInput, json.argument(op.input, listInput === undefined ? ", undefined" : "")) : "read.body ?? {}")}) as never`] : []),
        ...(op.kind === "query" && op.many ? [json.query(op.output, listInput === undefined ? listQuery : `${w.use("listQueryBeside", runtime)}(${listQuery}, ${listInput}${json.argument(op.input)})`)] : []),
        "await actorOf(c)",
      ];
      const result = `await service.${op.name}(${args.join(", ")})`;
      const mapped = outputWire(w, op, serviceIndex, runtime, ctx);
      const wire = `${mapped}${json.argument(op.output, mapped === "" ? ", undefined" : "")}`;
      const status = op.output === undefined && op.kind === "command" ? "204" : "200";
      const head = `app.${op.method.toLowerCase()}(${at(op.path)}, ${guard}(async (c) => `;
      route(op.path, () => {
        if (!readsBody) {
          w.line(`${head}${send}(c, ${result}, ${status}${wire})));`);
          return;
        }
        w.block(`${head}{`, () => {
          w.line(`const read = await ${readBody}(c);`);
          w.line("if (!read.ok) return read.response;");
          w.line(`return ${send}(c, ${result}, ${status}${wire});`);
        }, "}));");
      });
    }
    for (const r of [...routes].sort((a, b) => fixedFirst(a.path, b.path))) r.emit();
  });
  return { path, content: w.toString() };
}

/**
 * Order two route paths so that, wherever two of them could match one request, the one with a
 * fixed segment comes first, as Fastify's router prefers it: at the first segment where they
 * differ, a parameter sorts after any fixed text, and two fixed segments compare as text. A
 * total order, so the emitted file is the same on every run.
 */
function fixedFirst(a: string, b: string): number {
  const sa = a.split("/");
  const sb = b.split("/");
  for (let i = 0; i < Math.min(sa.length, sb.length); i++) {
    const x = sa[i]!;
    const y = sb[i]!;
    if (x === y) continue;
    const px = x.startsWith(":");
    const py = y.startsWith(":");
    if (px !== py) return px ? 1 : -1;
    return x < y ? -1 : 1;
  }
  return sa.length - sb.length;
}
