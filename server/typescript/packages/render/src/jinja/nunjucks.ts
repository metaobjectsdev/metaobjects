// The one place this package touches nunjucks (ADR-0061).
//
// nunjucks is the TypeScript port's Jinja engine. Its parser and node classes are
// public but untyped (`@types/nunjucks` types only the render API), so the small
// surface the render and verify paths read is declared here, once, instead of
// being cast at every call site.

import nunjucks from "nunjucks";
import { JINJA_EXTENSIONS } from "../engine.js";
import { hasField, readField } from "../fields.js";
import { ERR_VAR_NOT_ON_PAYLOAD } from "../verify-shared.js";
import type { Provider } from "../provider.js";
import { TemplateCache } from "../template-cache.js";

/** A parsed nunjucks node. `fields` names the node's own child slots, in order. */
export interface NjNode {
  readonly typename: string;
  readonly fields: readonly string[];
  readonly lineno?: number;
  readonly [field: string]: unknown;
}

interface CaptureCompiler {
  compileCapture(this: CaptureCompiler, node: unknown, frame: unknown): void;
  _emit(code: string): void;
}

interface NunjucksFrame {
  lookup(name: string): unknown;
}

interface NunjucksContext {
  readonly ctx: object;
  readonly env: { readonly globals: object };
}

interface NunjucksInternals {
  parser: { parse(src: string): NjNode };
  lib: {
    escape(value: string): string;
    getAttrGetter(attribute: unknown): (item: unknown) => unknown;
    extend(target: object, source: object): object;
  };
  compiler: { Compiler: { prototype: CaptureCompiler } };
  runtime: {
    SafeString: new (value: string) => object;
    ensureDefined(value: unknown, lineno: number, colno: number): unknown;
    memberLookup(value: unknown, key: PropertyKey): unknown;
    contextOrFrameLookup(context: NunjucksContext, frame: NunjucksFrame, name: string): unknown;
    inOperator(key: PropertyKey, value: unknown): boolean;
  };
}

const internals = nunjucks as unknown as NunjucksInternals;

/** Parse Jinja text into a nunjucks node tree. Throws on a syntax error. */
export function parseJinja(text: string): NjNode {
  return internals.parser.parse(text);
}

/** True for a parsed node (as opposed to a primitive slot value or null). */
export function isNode(value: unknown): value is NjNode {
  return typeof value === "object" && value !== null && typeof (value as NjNode).typename === "string";
}

/** The child nodes in a node's slots, in declaration order (a `children` list is flattened). */
export function childNodes(node: NjNode): NjNode[] {
  const out: NjNode[] = [];
  const push = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(push);
    else if (isNode(v)) out.push(v);
  };
  for (const f of node.fields) push(node[f]);
  // A block `{% set x %}…{% endset %}` keeps its body outside `fields`.
  if (node.typename === "Set") push(node["body"]);
  return out;
}

/**
 * The provider ref a Jinja template name addresses. Jinja code names files, so a
 * trailing `.jinja` / `.j2` / `.jinja2` is dropped: `{% include "parts/footer.jinja" %}`
 * and `{% include "parts/footer" %}` resolve the same `parts/footer` ref.
 */
export function refOfTemplateName(name: string): string {
  for (const ext of JINJA_EXTENSIONS) {
    if (name.toLowerCase().endsWith(ext)) return name.slice(0, -ext.length);
  }
  return name;
}

/**
 * nunjucks compiles a block `{% set x %}…{% endset %}` (and a `{% filter %}` body) to a
 * plain string, so printing it escapes its already-escaped values a second time. Jinja
 * marks that capture safe, and so does this render: the capture is wrapped in
 * `runtime.markSafe` while `renderJinjaText` compiles. Macro and `call` output is already
 * a safe string in nunjucks.
 */
function safeCapture(original: CaptureCompiler["compileCapture"]): CaptureCompiler["compileCapture"] {
  return function (this: CaptureCompiler, node: unknown, frame: unknown): void {
    this._emit("runtime.markSafe(");
    original.call(this, node, frame);
    this._emit(")");
  };
}

/** What nunjucks takes in place of a template's text once the text is compiled. */
interface CompiledTemplate {
  readonly type: "code";
  readonly obj: Record<string, unknown>;
}

const ENVIRONMENT_OPTIONS: nunjucks.ConfigureOptions = {
  autoescape: true,
  throwOnUndefined: true, // `{{ x }}` on an undefined value raises; see `ensureDefinedOnly`
  trimBlocks: false,
  lstripBlocks: false,
};

/**
 * Only compiles: it has no loader, and compiled code reads its environment at render. Made on
 * first use, because the explorer app bundles this module with a nunjucks that refuses every call.
 */
let compilerEnvironment: nunjucks.Environment | undefined;

const compiledTemplates = new TemplateCache<CompiledTemplate>();

/**
 * `text` compiled, for the template named `path` (the compiled code carries that name). Called
 * only inside `renderJinjaText`, whose compile hook the code is built with. The code holds no
 * provider, escaper or payload: those are read at render.
 */
function compiled(text: string, path = ""): CompiledTemplate {
  return compiledTemplates.get(`${path.length}:${path}${text}`, () => compile(text, path || undefined));
}

function compile(text: string, path: string | undefined): CompiledTemplate {
  compilerEnvironment ??= new nunjucks.Environment(null, ENVIRONMENT_OPTIONS);
  const t = new nunjucks.Template(text, compilerEnvironment, path, true) as unknown as {
    rootRenderFunc: unknown;
    blocks: Record<string, unknown>;
  };
  const obj: Record<string, unknown> = { root: t.rootRenderFunc };
  for (const [name, block] of Object.entries(t.blocks)) obj[`b_${name}`] = block;
  return { type: "code", obj };
}

/**
 * A nunjucks environment whose loader is `provider` and whose escaping is
 * `escaper`. `autoescape` is on so every `{{ … }}` goes through the escape hook —
 * which `renderJinja` points at the format's escaper for the duration of one
 * synchronous render, exactly as `render()` does with `Mustache.escape`.
 */
function environment(provider: Provider): nunjucks.Environment {
  const loader = {
    getSource(name: string): { src: CompiledTemplate; path: string; noCache: boolean } | null {
      const src = provider.resolve(refOfTemplateName(name));
      return src === undefined ? null : { src: compiled(src, name), path: name, noCache: true };
    },
  };
  const env = new nunjucks.Environment(loader as unknown as nunjucks.ILoader, ENVIRONMENT_OPTIONS);
  registeredNamesOnly(env);
  readAttributesAsFields(env);
  return env;
}

/** A filter or test name counts only when it is registered: each table holds its entries and no more. */
function registeredNamesOnly(env: nunjucks.Environment): void {
  const { filters, tests } = env as unknown as { filters: object; tests: object };
  Object.setPrototypeOf(filters, null);
  Object.setPrototypeOf(tests, null);
}

/** The filters that take an attribute name, reading it as a field of each item. */
function readAttributesAsFields(env: nunjucks.Environment): void {
  const join = env.getFilter("join");
  const sum = env.getFilter("sum");
  const read = (items: ArrayLike<unknown> | null | undefined, attr: string): unknown[] =>
    Array.from(items ?? [], (item) => readField(item, attr));
  env.addFilter("join", (items, separator, attr) =>
    attr ? join(read(items, attr), separator) : join(items, separator),
  );
  env.addFilter("sum", (items, attr, start) =>
    attr ? sum(read(items, attr), undefined, start) : sum(items, attr, start),
  );
  env.addFilter("selectattr", (items: unknown[], attr: string) =>
    items.filter((item) => readField(item, attr)),
  );
  env.addFilter("rejectattr", (items: unknown[], attr: string) =>
    items.filter((item) => !readField(item, attr)),
  );
  // `groupby` takes a getter in place of a name; `sort` asks `lib.getAttrGetter` for one.
  const groupby = env.getFilter("groupby");
  env.addFilter("groupby", function (this: unknown, items: unknown, attr: unknown) {
    return groupby.call(this, items, attributeGetter(attr));
  });
}

/**
 * The filter and test names the render environment knows — the engine's own plus the
 * ones this port adds (`readAttributesAsFields`). The verify check
 * (`./verify.ts`) asks an environment built exactly as the render one is, minus the
 * loader (which adds no name), so the check and the render can never disagree about
 * what exists; no list of names is written by hand. Built on first use, like
 * `compilerEnvironment`.
 */
let renderNames:
  | { readonly filters: ReadonlySet<string>; readonly tests: ReadonlySet<string> }
  | undefined;
export function renderEnvironmentNames(): {
  readonly filters: ReadonlySet<string>;
  readonly tests: ReadonlySet<string>;
} {
  renderNames ??= (() => {
    const env = new nunjucks.Environment(null, ENVIRONMENT_OPTIONS);
    registeredNamesOnly(env);
    readAttributesAsFields(env);
    const { filters, tests } = env as unknown as { filters: object; tests: object };
    return { filters: new Set(Object.keys(filters)), tests: new Set(Object.keys(tests)) };
  })();
  return renderNames;
}

/** A dotted attribute name, each part read as a field. It prints as the name, as an error quotes it. */
function attributeGetter(attribute: unknown): (item: unknown) => unknown {
  const name = String(attribute);
  const parts = name.split(".");
  return Object.assign((item: unknown) => parts.reduce<unknown>(readField, item), { toString: () => name });
}

/** `value.key` and `value[key]`: a field of the value, a method bound to it. */
function lookupMember(value: unknown, key: PropertyKey): unknown {
  // Text the template itself rendered is a string to the template.
  const owner: unknown = value instanceof internals.runtime.SafeString ? String(value) : value;
  const member = readField(owner, key);
  return typeof member === "function"
    ? (...args: unknown[]): unknown => Reflect.apply(member, owner, args)
    : member;
}

/** A bare name: a template local, then a field of the payload, then an engine global. */
function lookupName(context: NunjucksContext, frame: NunjucksFrame, name: string): unknown {
  const local = frame.lookup(name);
  if (local !== undefined) return local;
  return readField(hasField(context.ctx, name) ? context.ctx : context.env.globals, name);
}

/** nunjucks' copy of the payload, with each key defined as the copy's own, whatever it is called. */
function copyFields(target: object, source: object): object {
  for (const [key, value] of Object.entries(source)) {
    Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
  }
  return target;
}

/**
 * nunjucks' own `throwOnUndefined` check also refuses `null`, which Mustache (and Jinja's
 * default) render as empty. Narrowed to `undefined` only — plus the engine's own global
 * functions (`range`, `cycler`, `joiner`), which stay callable as functions while printing
 * them directly when absent from the payload raises the same missing-variable error. The
 * engine does not know the variable's name at this point, so the message carries none.
 */
function ensureDefinedOnly(value: unknown, engineGlobals: ReadonlySet<unknown>): unknown {
  if (value === undefined || engineGlobals.has(value)) {
    throw new Error(`render verify failed: ${ERR_VAR_NOT_ON_PAYLOAD}`);
  }
  return value;
}

/** Refuse `safe` / `escape` / `e` filters turning an absent engine global into printable text. */
function guardEngineGlobalFilters(env: nunjucks.Environment, engineGlobals: ReadonlySet<unknown>): void {
  for (const name of ["safe", "escape", "e"] as const) {
    const original = env.getFilter(name);
    env.addFilter(name, function (this: unknown, value: unknown, ...rest: unknown[]) {
      if (engineGlobals.has(value)) {
        throw new Error(`render verify failed: ${ERR_VAR_NOT_ON_PAYLOAD}`);
      }
      return original.call(this, value, ...rest);
    });
  }
}

/** Render Jinja `text` against `context`, escaping every `{{ … }}` with `escaper`. */
export function renderJinjaText(
  text: string,
  context: object,
  provider: Provider,
  escaper: (s: string) => string,
): string {
  const env = environment(provider);
  const engineGlobals = new Set<unknown>(
    Object.values((env as unknown as { globals: Record<string, unknown> }).globals),
  );
  guardEngineGlobalFilters(env, engineGlobals);
  // nunjucks has no per-environment escape or compile hook, so both are swapped on the
  // module for the length of this call. The render is synchronous (no async loader or
  // filter is registered, and every template is compiled by `compiled`, inside this call), so
  // nothing else can observe the swap.
  const compiler = internals.compiler.Compiler.prototype;
  const prevEscape = internals.lib.escape;
  const prevCapture = compiler.compileCapture;
  const prevExtend = internals.lib.extend;
  const prevAttrGetter = internals.lib.getAttrGetter;
  const { ensureDefined, memberLookup, contextOrFrameLookup, inOperator } = internals.runtime;
  Object.assign(internals.runtime, {
    ensureDefined: (value: unknown): unknown => ensureDefinedOnly(value, engineGlobals),
    memberLookup: lookupMember,
    contextOrFrameLookup: lookupName,
    inOperator: (key: PropertyKey, value: unknown): boolean =>
      typeof value === "object" && value !== null && !Array.isArray(value)
        ? hasField(value, key)
        : inOperator(key, value),
  });
  internals.lib.extend = copyFields;
  internals.lib.getAttrGetter = attributeGetter;
  internals.lib.escape = (v: unknown) => escaper(typeof v === "string" ? v : String(v));
  compiler.compileCapture = safeCapture(prevCapture);
  try {
    return new nunjucks.Template(compiled(text) as unknown as string, env).render(context);
  } finally {
    internals.lib.escape = prevEscape;
    compiler.compileCapture = prevCapture;
    internals.lib.extend = prevExtend;
    internals.lib.getAttrGetter = prevAttrGetter;
    Object.assign(internals.runtime, { ensureDefined, memberLookup, contextOrFrameLookup, inOperator });
  }
}
