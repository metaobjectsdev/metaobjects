// A typed function and a hook for each command and each state change of an object, for a page
// written by hand. They send what the buttons of the generated screens send, and a success makes
// every query, list and record on the page read again.

import {
  crossEntitySpecifier,
  effectivePackage,
  entityModuleSpecifier,
  actionJsonNames,
  getPkInfo,
  props,
  serviceEntityOf,
  serviceModelOf,
  str,
  type RenderContext,
  type ServiceOperation,
  type TsWriter,
} from "@metaobjectsdev/codegen-ts/engine";
import { modelHasAnyGroup } from "@metaobjectsdev/codegen-ts/templates/record-groups";
import type { MetaObject } from "@metaobjectsdev/metadata";
import { JSON_NAMES_TYPE } from "./json-fetcher.js";

const TANSTACK_QUERY = "@tanstack/react-query";
const METAOBJECTS_TANSTACK = "@metaobjectsdev/tanstack";
const RUNTIME_WEB = "@metaobjectsdev/runtime-web";
const PATH_KEY = /:[A-Za-z_]\w*/;

interface ActionCall {
  /** The function; its hook is `use<Name>`. */
  readonly fn: string;
  readonly doc: string;
  readonly method: string;
  readonly path: string;
  /** The TypeScript type of the record's key, when it acts on one record. */
  readonly keyType: string | undefined;
  /** The input's field that carries the key; the path does, so nobody passes it twice. */
  readonly keyField?: string | undefined;
  readonly input?: string | undefined;
  readonly output: string;
  /** What the call sends and what it answers, whose JSON names it converts. */
  readonly sends?: MetaObject | undefined;
  readonly answers?: MetaObject | undefined;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The commands no entity's hooks file carries, for a file of their own. */
export function commandsWithoutTarget(ctx: RenderContext): readonly ServiceOperation[] {
  if (!modelHasAnyGroup(ctx.loadedRoot)) return [];
  return serviceModelOf(ctx.loadedRoot)
    .flatMap((p) => [...p.operations])
    .filter((op) => op.kind === "command" && op.target === undefined);
}

/** The type of `obj`, imported into a file of package `fromPkg` (the target's root when absent). */
function typeOf(w: TsWriter, obj: MetaObject, fromPkg: string | undefined, ctx: RenderContext): string {
  const name = ctx.valueObjectEmittedName(obj);
  const pkg = effectivePackage(obj);
  const module = ctx.selfTarget.name === ctx.entityModuleTarget.name
    ? crossEntitySpecifier(ctx.outputLayout, fromPkg, pkg, name, ctx.extStyle)
    : entityModuleSpecifier(ctx.selfTarget, ctx.entityModuleTarget, pkg, name, ctx.extStyle);
  return w.useType(name, module, `${name}Data`);
}

function commandCall(w: TsWriter, op: ServiceOperation, fromPkg: string | undefined, ctx: RenderContext): ActionCall {
  const input = op.input === undefined ? undefined : typeOf(w, op.input, fromPkg, ctx);
  const keyField = op.keyed ? op.inputKeyField : undefined;
  const asks = op.input?.fields().some((f) => f.name !== keyField) === true;
  const output = op.output === undefined ? "void" : typeOf(w, op.output, fromPkg, ctx);
  return {
    fn: op.name,
    doc: `Run \`${op.name}\`${op.keyed && op.target !== undefined ? ` on one ${op.target.obj.name}` : ""}.`,
    method: op.method,
    path: op.keyed ? op.path.replace(PATH_KEY, ":key") : op.path,
    keyType: op.keyed && op.target !== undefined ? getPkInfo(op.target.obj, ctx).tsType : undefined,
    keyField,
    input: input === undefined || !asks ? undefined : keyField === undefined ? input : `Omit<${input}, ${str(keyField)}>`,
    output: op.many ? `${output}[]` : output,
    sends: op.input,
    answers: op.output,
  };
}

function writeActionCall(w: TsWriter, call: ActionCall): void {
  const params = [
    ...(call.keyType !== undefined ? [["id", call.keyType] as const] : []),
    ...(call.input !== undefined ? [["input", call.input] as const] : []),
  ];
  const names = params.map(([name]) => name);
  const route = props().set("method", str(call.method)).set("path", str(call.path));
  if (call.keyField !== undefined) route.set("keyField", str(call.keyField));
  const jsonNames = actionJsonNames(w, call.sends, call.answers, JSON_NAMES_TYPE);
  if (jsonNames !== undefined) route.set("jsonNames", jsonNames);
  const sent = [...(call.keyType !== undefined ? ["recordKey: id"] : []), ...(call.input !== undefined ? ["values: input"] : [])];

  w.blank();
  w.doc(call.doc);
  w.block(
    `export function ${call.fn}(${[["fetcher", w.useType("EntityFetcher", RUNTIME_WEB)] as const, ...params].map(([n, t]) => `${n}: ${t}`).join(", ")}): Promise<${call.output}> {`,
    () => {
      w.line(`return ${w.use("sendAction", RUNTIME_WEB)}<${call.output}>(fetcher, `, route, sent.length > 0 ? `, { ${sent.join(", ")} });` : ");");
    },
  );

  // One argument is passed as it is; two travel as an object, as in the update hook.
  const vars = params.length === 0 ? "void" : params.length === 1 ? params[0]![1] : `{ ${params.map(([n, t]) => `${n}: ${t}`).join("; ")} }`;
  const args = params.length === 2 ? `({ ${names.join(", ")} })` : `(${names.join("")})`;
  const typeArgs = `${call.output}, Error, ${vars}`;
  const options = w.useType("UseMutationOptions", TANSTACK_QUERY);
  const result = w.useType("UseMutationResult", TANSTACK_QUERY);
  w.blank();
  w.block(`export function use${capitalize(call.fn)}(opts?: Omit<${options}<${typeArgs}>, "mutationFn">): ${result}<${typeArgs}> {`, () => {
    w.line(`const fetcher = ${w.use("useEntityPathFetcher", METAOBJECTS_TANSTACK)}();`);
    w.line(`const qc = ${w.use("useQueryClient", TANSTACK_QUERY)}();`);
    w.block(`return ${w.use("useMutation", TANSTACK_QUERY)}<${typeArgs}>({`, () => {
      w.line(`mutationFn: ${args} => ${call.fn}(${["fetcher", ...names].join(", ")}),`);
      w.line("...opts,");
      w.block("onSuccess: (...args) => {", () => {
        w.line("void qc.invalidateQueries();");
        w.line(`${w.use("recordsChanged", RUNTIME_WEB)}();`);
        w.line("opts?.onSuccess?.(...args);");
      }, "},");
    }, "});");
  });
}

/** Write `calls`; one whose hook would take a name in `taken` gets `Command` after its own. */
function writeActionCalls(w: TsWriter, calls: readonly ActionCall[], taken: Set<string>): void {
  for (const call of calls) {
    const fn = taken.has(`use${capitalize(call.fn)}`) ? `${call.fn}Command` : call.fn;
    taken.add(`use${capitalize(fn)}`);
    writeActionCall(w, { ...call, fn });
  }
}

/** The state changes and commands of `entities`, which share one hooks file. */
export function writeEntityActionHooks(
  w: TsWriter,
  entities: readonly MetaObject[],
  ctx: RenderContext,
  rowTypeOf: (entity: MetaObject) => string,
): void {
  const root = ctx.loadedRoot;
  if (!modelHasAnyGroup(root)) return;
  const operations = serviceModelOf(root).flatMap((p) => [...p.operations]);
  const taken = new Set(entities.flatMap((e) => ["", "Create", "Update", "Delete"].map((verb) => `use${verb}${e.name}`)));
  for (const entity of entities) {
    const service = serviceEntityOf(entity, root);
    if (service === undefined) continue;
    const keyType = service.commands.length > 0 ? getPkInfo(entity, ctx).tsType : undefined;
    writeActionCalls(w, [
      ...service.commands.map((c): ActionCall => ({
        fn: c.fn,
        doc: `Make the state change \`${c.transition.name}\` of one ${entity.name}.`,
        method: "POST",
        path: `${service.path}/:key/${c.transition.name}`,
        keyType,
        output: rowTypeOf(entity),
        answers: entity,
      })),
      ...operations.filter((op) => op.kind === "command" && op.target?.obj === entity)
        .map((op) => commandCall(w, op, effectivePackage(entities[0]!), ctx)),
    ], taken);
  }
}

/** Write the commands that act on no object. */
export function writeCommandHooks(w: TsWriter, operations: readonly ServiceOperation[], ctx: RenderContext): void {
  writeActionCalls(w, operations.map((op) => commandCall(w, op, undefined, ctx)), new Set());
}
