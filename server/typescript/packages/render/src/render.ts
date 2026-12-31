import Mustache from "mustache";
import type { Provider } from "./provider.js";
import { ESCAPERS, type RenderFormat } from "./escapers.js";
import {
  verify,
  parseTemplate,
  partialTokens,
  delimiterConflict,
  ERR_REQUIRED_SLOT_UNUSED,
  type PayloadField,
} from "./verify.js";
import { hasField, readField } from "./fields.js";
import { withDerivedAccessors } from "./payload-accessors.js";
import {
  TEMPLATE_ENGINE_JINJA,
  TEMPLATE_ENGINE_MUSTACHE,
  partialEngineMessage,
  partialEngineMismatch,
  templateEngineOf,
  type TemplateEngine,
} from "./engine.js";
import { renderJinja } from "./jinja/render.js";
import { MAX_DEPTH, ERR_VAR_NOT_ON_PAYLOAD } from "./verify-shared.js";

// Resolve `{{> group/source }}` partials by inlining their text, recursively,
// BEFORE Mustache parses — giving us deterministic whitespace and true,
// path-based cycle/depth detection (no reliance on a per-lib partial loader).
// Inlined text still renders in the surrounding context (e.g. once per loop
// item), exactly like a native partial, because Mustache renders the result.
// Partial tags are located by Mustache's own parser, so a `{{> x}}` written inside
// a comment is not a partial, and a `{{=<% %>=}}` delimiter change is honoured.
function expand(text: string, provider: Provider, path: readonly string[], inlinedAs?: string): string {
  const tokens = parseTemplate(text);
  if (delimiterConflict(tokens, inlinedAs) !== undefined) {
    throw new Error("a template that uses partials cannot also change delimiters ({{=<% %>=}})");
  }
  const partials = partialTokens(tokens);
  if (partials.length === 0) return text;
  let out = "";
  let pos = 0;
  for (const [ref, start, end] of partials) {
    if (path.includes(ref)) throw new Error(`partial cycle: ${[...path, ref].join(" -> ")}`);
    if (path.length >= MAX_DEPTH) throw new Error(`partial depth exceeded ${MAX_DEPTH}: ${ref}`);
    const t = provider.resolve(ref);
    if (t === undefined) throw new Error(`unresolved partial: ${ref}`);
    if (partialEngineMismatch(provider, ref, TEMPLATE_ENGINE_MUSTACHE)) {
      throw new Error(partialEngineMessage(ref, TEMPLATE_ENGINE_MUSTACHE));
    }
    out += text.slice(pos, start) + expand(t, provider, [...path, ref], ref);
    pos = end;
  }
  return out + text.slice(pos);
}

export interface RenderOptions {
  /** Inline template text. Mutually exclusive with `ref`. */
  template?: string;
  /** A `group/source` reference resolved via `provider`. */
  ref?: string;
  /** The render payload (a plain object/array graph; pre-format primitives). */
  payload: unknown;
  provider: Provider;
  /** Output format; drives escaping. Defaults to "text" (raw). */
  format?: RenderFormat;
  /**
   * Fail-closed guard for dynamic/generated text: when given a payload field
   * tree, the RESOLVED template is `verify`'d before rendering and a drifted
   * variant throws — instead of silently rendering nothing.
   */
  verify?: PayloadField[];
  /**
   * Output budget in characters. Rendered length is data-dependent (only knowable
   * after rendering), so this is a render-time guard: a result longer than
   * `maxChars` throws. (Token budgets are out of scope — model-specific tokenizer.)
   */
  maxChars?: number;
  /**
   * The engine the body is written for (ADR-0061). Default: what the provider
   * reports for `ref` (a `.jinja` / `.j2` file is Jinja), else Mustache. Inline
   * `template` text has no file, so it is Mustache unless this says otherwise.
   */
  engine?: TemplateEngine;
}

/** Deterministic render: (template + payload + provider) → string. Mustache unless the body is Jinja. */
export function render(o: RenderOptions): string {
  const body = o.template ?? (o.ref !== undefined ? o.provider.resolve(o.ref) : undefined);
  if (body === undefined) throw new Error(`unresolved ref: ${o.ref ?? "(none)"}`);
  const engine = templateEngineOf(o.provider, o.template === undefined ? o.ref : undefined, o.engine);

  if (o.verify !== undefined) {
    const drift = verify(body, o.verify, { provider: o.provider, engine }).filter(
      (e) => e.code !== ERR_REQUIRED_SLOT_UNUSED,
    );
    if (drift.length > 0) {
      throw new Error(
        `render verify failed: ${drift.map((e) => `${e.code} (${e.path})`).join(", ")}`,
      );
    }
  }

  const escaper = ESCAPERS[o.format ?? "text"];
  const result =
    engine === TEMPLATE_ENGINE_JINJA
      ? renderJinja(body, o.template === undefined ? o.ref : undefined, o.payload, o.provider, escaper)
      : renderMustache(body, o, escaper);

  if (o.maxChars !== undefined && result.length > o.maxChars) {
    throw new Error(`render exceeded maxChars budget: ${result.length} > ${o.maxChars}`);
  }
  return result;
}

// A variable tag that resolves to `undefined` (the name is on no frame of the payload) is a
// missing variable. `null` is a present value and renders empty. Raised with the message the
// opt-in `verify` gate uses, so a typo like `{{nmae}}` fails on every render path.
interface WriterInternals {
  prototype: Record<"escapedValue" | "unescapedValue", (token: unknown[], context: { lookup(n: string): unknown }, ...r: unknown[]) => unknown>;
}

function failOnMissingVariable(): () => void {
  const proto = (Mustache as unknown as { Writer: WriterInternals }).Writer.prototype;
  const prev = { escapedValue: proto.escapedValue, unescapedValue: proto.unescapedValue };
  for (const key of ["escapedValue", "unescapedValue"] as const) {
    const original = prev[key];
    proto[key] = function (this: unknown, token, context, ...rest) {
      const name = String(token[1]);
      if (context.lookup(name) === undefined) {
        throw new Error(`render verify failed: ${ERR_VAR_NOT_ON_PAYLOAD} (${name})`);
      }
      return original.call(this, token, context, ...rest);
    };
  }
  return () => {
    proto.escapedValue = prev.escapedValue;
    proto.unescapedValue = prev.unescapedValue;
  };
}

interface MustacheContext {
  readonly view: unknown;
  readonly parent?: MustacheContext;
}

interface ContextInternals {
  prototype: { lookup(this: MustacheContext, name: string): unknown };
}

/**
 * mustache.js' own lookup, with each name read as a field of the data (fields.ts). The whole
 * dotted path is tried against each context, innermost outward. A one-part name is looked up on
 * objects only, so a section over a string does not hide an outer field called `length`.
 */
function lookupField(this: MustacheContext, name: string): unknown {
  let value: unknown;
  if (name === ".") {
    value = this.view;
  } else {
    const path = name.indexOf(".") > 0 ? name.split(".") : [name];
    const last = path.pop() as string;
    for (let context: MustacheContext | undefined = this; context; context = context.parent) {
      if (path.length === 0 && typeof context.view !== "object") continue;
      const owner = path.reduce<unknown>(readField, context.view);
      if (!hasField(owner, last)) continue;
      value = readField(owner, last);
      break;
    }
  }
  return typeof value === "function" ? (value.call(this.view) as unknown) : value;
}

function lookUpFieldsOnly(): () => void {
  const proto = (Mustache as unknown as { Context: ContextInternals }).Context.prototype;
  const prev = proto.lookup;
  proto.lookup = lookupField;
  return () => {
    proto.lookup = prev;
  };
}

function renderMustache(body: string, o: RenderOptions, escaper: (s: string) => string): string {
  const expanded = expand(body, o.provider, o.ref !== undefined ? [o.ref] : []);

  const prev = Mustache.escape;
  Mustache.escape = (v: unknown) => escaper(typeof v === "string" ? v : String(v));
  let result: string;
  const restoreLookup = lookUpFieldsOnly();
  const restore = failOnMissingVariable();
  try {
    // Derived `has<Field>` accessors are part of the payload contract, not of the
    // caller's object — see payload-accessors.ts. Injected here so a `{{#hasFoo}}`
    // section resolves the same way it does against a generated JVM payload record.
    result = Mustache.render(expanded, withDerivedAccessors(o.payload), {});
  } finally {
    Mustache.escape = prev;
    restore();
    restoreLookup();
  }
  return result;
}
