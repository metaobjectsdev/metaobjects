// Angular 18 service template — emits `<Entity>.service.ts` with CRUD methods and
// (when the model uses view groups) typed state-change & command methods plus `recordsChanged()`.

import {
  actionJsonNames, crossEntitySpecifier, effectivePackage, entityModuleSpecifier,
  GENERATED_EDIT_NOTE, GENERATED_HEADER, getPkInfo, hasCompositeKey, importType, isAppendOnlyObject, localJsonNames,
  props, serviceEntityOf, serviceModelOf, str, TsWriter,
  type RenderContext, type ServiceOperation,
} from "@metaobjectsdev/codegen-ts/engine";
import { declaredFilterFieldNames } from "@metaobjectsdev/codegen-ts/templates/filter-type";
import { modelHasAnyGroup } from "@metaobjectsdev/codegen-ts/templates/record-groups";
import type { MetaObject } from "@metaobjectsdev/metadata";

const ANGULAR = "@metaobjectsdev/angular";
const JSON_NAMES_TYPE = importType("JsonNames", ANGULAR);
const PATH_KEY = /:[A-Za-z_]\w*/;

export function renderServiceFile(entity: MetaObject, ctx: RenderContext): string {
  const w = new TsWriter();
  writeServiceFile(w, entity, ctx);
  return w.toString();
}

function typeOf(w: TsWriter, obj: MetaObject, fromPkg: string | undefined, ctx: RenderContext): string {
  const name = ctx.valueObjectEmittedName(obj);
  const pkg = effectivePackage(obj);
  const mod = ctx.selfTarget.name === ctx.entityModuleTarget.name
    ? crossEntitySpecifier(ctx.outputLayout, fromPkg, pkg, name, ctx.extStyle)
    : entityModuleSpecifier(ctx.selfTarget, ctx.entityModuleTarget, pkg, name, ctx.extStyle);
  return w.useType(name, mod, `${name}Data`);
}

function writeCommandMethod(w: TsWriter, transport: string, op: ServiceOperation, entity: MetaObject, ctx: RenderContext): void {
  const fromPkg = effectivePackage(entity);
  const input = op.input ? typeOf(w, op.input, fromPkg, ctx) : undefined;
  const keyField = op.keyed ? op.inputKeyField : undefined;
  const asks = op.input?.fields().some((f) => f.name !== keyField) === true;
  const keyType = op.keyed ? getPkInfo(entity, ctx).tsType : undefined;
  const inputArg = input && asks ? (keyField ? `Omit<${input}, ${str(keyField)}>` : input) : undefined;
  const outType = op.output ? `${typeOf(w, op.output, fromPkg, ctx)}${op.many ? "[]" : ""}` : "void";
  const params = [...(keyType ? [`id: ${keyType}`] : []), ...(inputArg ? [`input: ${inputArg}`] : [])].join(", ");
  const route = props().set("method", str(op.method)).set("path", str(op.keyed ? op.path.replace(PATH_KEY, ":key") : op.path));
  if (keyField) route.set("keyField", str(keyField));
  const jsonNames = actionJsonNames(w, op.input, op.output, JSON_NAMES_TYPE);
  if (jsonNames !== undefined) route.set("jsonNames", jsonNames);
  const sent = [...(keyType ? ["recordKey: id"] : []), ...(inputArg ? ["values: input"] : [])];
  w.blank();
  w.block(`async ${op.name}(${params}): Promise<${outType}> {`, () => {
    w.line(`const res = await ${w.use("sendAction", ANGULAR)}<${outType}>(${transport}, `, route, sent.length > 0 ? `, { ${sent.join(", ")} });` : ");");
    w.line(`${w.use("recordsChanged", ANGULAR)}();`);
    w.line("return res;");
  });
}

export function writeServiceFile(w: TsWriter, entity: MetaObject, ctx: RenderContext): void {
  const entityName = entity.name;
  const entityFileSpec = entityModuleSpecifier(ctx.selfTarget, ctx.entityModuleTarget, effectivePackage(entity), entityName, ctx.extStyle);
  const grouped = modelHasAnyGroup(ctx.loadedRoot);

  w.header(`// ${GENERATED_HEADER}-angular — ${GENERATED_EDIT_NOTE}`, `// Source metadata: ${entityName} (${entity.fqn()})`);
  const row = w.useType(entityName, entityFileSpec, `${entityName}Row`);
  const meta = w.use(entityName, entityFileSpec);
  const path = `\${${meta}.$path}`;
  const filterFields = declaredFilterFieldNames(entity, undefined, ctx.loadedRoot).filter((n) => n !== "withCount").map(str).join(", ");

  const names = localJsonNames(w, entity, JSON_NAMES_TYPE);
  const namesArg = names === undefined ? "" : `, ${names}`;
  // An action converts by the types it names, so it takes the fetcher as the application gave it.
  const transport = names === undefined ? "this.fetcher" : "this.transport";

  w.blank();
  w.block(`export interface ${entityName}Page {`, () => { w.line(`rows: ${row}[];`); w.line("total: number;"); });
  w.blank();
  w.block(`export interface ${entityName}ListOpts {`, () => {
    w.line("filter?: Record<string, unknown>;"); w.line("sort?: string;"); w.line("limit?: number;"); w.line("offset?: number;"); w.line("withCount?: 0 | 1;");
  });
  w.blank();
  w.line(`@${w.use("Injectable", "@angular/core")}({ providedIn: "root" })`);
  w.block(`export class ${entityName}Service {`, () => {
    const injected = `${w.use("inject", "@angular/core")}(${w.use("EntityFetcherToken", ANGULAR)})`;
    if (names === undefined) {
      w.line(`private readonly fetcher = ${injected};`);
    } else {
      w.line(`private readonly transport = ${injected};`);
      w.line(`private readonly fetcher = ${w.use("jsonFetcher", ANGULAR)}(this.transport, ${names});`);
    }
    w.blank();
    w.block(`list(opts?: ${entityName}ListOpts): Promise<${row}[]> {`, () => {
      w.line("const params: Record<string, unknown> = { ...(opts?.filter ?? {}) };");
      for (const opt of ["sort", "limit", "offset", "withCount"]) w.block(`if (opts?.${opt} !== undefined) {`, () => w.line(`params["${opt}"] = opts.${opt};`));
      w.line(`const qs = Object.keys(params).length > 0 ? "?" + ${w.use("buildFilterQs", ANGULAR)}(params, [${filterFields}]${namesArg}) : "";`);
      w.line(`return this.fetcher<${row}[]>(\`${path}\${qs}\`);`);
    });
    w.blank();
    w.block(`listPage(opts?: Omit<${entityName}ListOpts, "withCount">): Promise<${entityName}Page> {`, () => {
      w.line("const params: Record<string, unknown> = { ...(opts?.filter ?? {}), withCount: 1 };");
      for (const opt of ["sort", "limit", "offset"]) w.block(`if (opts?.${opt} !== undefined) {`, () => w.line(`params["${opt}"] = opts.${opt};`));
      w.line(`const qs = "?" + ${w.use("buildFilterQs", ANGULAR)}(params, [${filterFields}]${namesArg});`);
      w.line(`return this.fetcher<${entityName}Page>(\`${path}\${qs}\`);`);
    });
    const keyed = !hasCompositeKey(entity);
    if (keyed) {
      w.blank();
      w.block(`get(id: number | string): Promise<${row}> {`, () => { w.line(`return this.fetcher<${row}>(\`${path}/\${id}\`);`); });
    }

    const writeMut = (head: string, url: string, method: string, body?: string): void => {
      w.blank();
      w.block(`${grouped ? "async " : ""}${head}`, () => {
        const init = body ? `{ method: "${method}", headers: { "Content-Type": "application/json" }, body: JSON.stringify(${body}) }` : `{ method: "${method}" }`;
        const call = `this.fetcher<${body ? row : "void"}>(\`${url}\`, ${init})`;
        if (!grouped) { w.line(`return ${call};`); return; }
        w.line(`const res = await ${call};`);
        w.line(`${w.use("recordsChanged", ANGULAR)}();`);
        w.line("return res;");
      });
    };
    writeMut(`create(dto: Partial<${row}>): Promise<${row}> {`, path, "POST", "dto");
    if (keyed && !isAppendOnlyObject(entity)) {
      writeMut(`update(id: number | string, patch: Partial<${row}>): Promise<${row}> {`, `${path}/\${id}`, "PATCH", "patch");
      writeMut("delete(id: number | string): Promise<void> {", `${path}/\${id}`, "DELETE");
    }

    if (!grouped) return;
    const service = serviceEntityOf(entity, ctx.loadedRoot);
    if (service) {
      const keyType = service.commands.length > 0 ? getPkInfo(entity, ctx).tsType : undefined;
      for (const c of service.commands) {
        w.blank();
        w.block(`async ${c.fn}(id: ${keyType}): Promise<${row}> {`, () => {
          const route = `method: "POST", path: ${str(`${service.path}/:key/${c.transition.name}`)}${names === undefined ? "" : `, jsonNames: { result: ${names} }`}`;
          w.line(`const res = await ${w.use("sendAction", ANGULAR)}<${row}>(${transport}, { ${route} }, { recordKey: id });`);
          w.line(`${w.use("recordsChanged", ANGULAR)}();`);
          w.line("return res;");
        });
      }
      for (const op of serviceModelOf(ctx.loadedRoot).flatMap((p) => [...p.operations])) {
        if (op.kind === "command" && op.target?.obj === entity) writeCommandMethod(w, transport, op, entity, ctx);
      }
    }
  });
}
