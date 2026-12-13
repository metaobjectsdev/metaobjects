// The Jinja path keeps what it works out from a template's text. The kept code must render what
// a fresh compile renders, whatever provider, format or payload the next render brings, and the
// cache must stay bounded. What each template renders to is pinned by jinja-conformance.test.ts.

import { describe, expect, test } from "bun:test";
import { InMemoryProvider, render, type RenderFormat } from "../src/index.js";
import { MAX_TEMPLATES, TemplateCache } from "../src/template-cache.js";

const jinja = (
  template: string,
  payload: Record<string, unknown> = {},
  partials: Record<string, string> = {},
  format: RenderFormat = "text",
): string =>
  render({ template, payload, provider: new InMemoryProvider(partials, { engine: "jinja" }), engine: "jinja", format });

/** The failure's message, so a first and a repeated render can be compared. */
function failure(run: () => string): string {
  try {
    run();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("expected a failure");
}

describe("TemplateCache", () => {
  test("is bounded, and drops the entry used longest ago", () => {
    const cache = new TemplateCache<{ key: string }>();
    let computed = 0;
    const get = (key: string): { key: string } => cache.get(key, () => { computed++; return { key }; });
    for (let i = 0; i < MAX_TEMPLATES; i++) get(`t${i}`);
    get("t0"); // used again, so t1 is now the oldest
    get("one more");
    expect(cache.size).toBe(MAX_TEMPLATES);
    computed = 0;
    get("t0");
    expect(computed).toBe(0);
    get("t1");
    expect(computed).toBe(1);
    expect(cache.size).toBe(MAX_TEMPLATES);
  });

  test("does not keep a failure", () => {
    const cache = new TemplateCache<object>();
    expect(() => cache.get("x", () => { throw new Error("no"); })).toThrow("no");
    expect(cache.size).toBe(0);
  });
});

describe("a Jinja template rendered again", () => {
  const BLOCKS = '{% extends "base" %}{% block body %}{% set x %}<{{ v }}>{% endset %}{{ x }}{% endblock %}';

  test("gives the same text, with each render's own payload", () => {
    const partials = { base: "[{% block body %}{% endblock %}]" };
    for (const v of ["a", "b", "a"]) expect(jinja(BLOCKS, { v }, partials)).toBe(`[<${v}>]`);
  });

  test("uses its own render's provider", () => {
    const text = '{% include "part" %}';
    expect(jinja(text, {}, { part: "one" })).toBe("one");
    expect(jinja(text, {}, { part: "two" })).toBe("two");
    expect(failure(() => jinja(text))).toContain("unresolved partial: part");
    expect(jinja(text, {}, { part: "one" })).toBe("one");
  });

  test("escapes for its own render's format, a constant included", () => {
    const text = '{{ v }}{{ "<" }}{% include "part" %}';
    const partials = { part: "{{ v }}" };
    for (let i = 0; i < 2; i++) {
      expect(jinja(text, { v: "&" }, partials, "text")).toBe("&<&");
      expect(jinja(text, { v: "&" }, partials, "html")).toBe("&amp;&lt;&amp;");
    }
  });

  test("fails with the same message each time", () => {
    for (const run of [
      () => jinja("{{ missing }}"),
      () => jinja("{% if %}"),
      () => jinja('{% include "a" %}', {}, { a: '{% include "a" %}' }),
    ]) {
      const first = failure(run);
      expect(failure(run)).toBe(first);
    }
  });

  test("a syntax error in an include named at run time is thrown to the caller", () => {
    // nunjucks compiles such an include late and raises after the render has returned null.
    const run = (): string => jinja("{% include name %}", { name: "bad" }, { bad: "{% if %}" });
    expect(failure(run)).toContain("unexpected token: %}");
    expect(failure(run)).toContain("unexpected token: %}");
  });

  test("a render started inside another render keeps both right", () => {
    const provider = new InMemoryProvider({ part: "{{ v }}" }, { engine: "jinja" });
    const nested = { resolve: (ref: string) => { jinja("{{ v }}!", { v: "<" }, {}, "html"); return provider.resolve(ref); } };
    const out = (): string =>
      render({ template: '{{ v }}{% include "part" %}', payload: { v: "&" }, provider: nested, engine: "jinja", format: "xml" });
    expect(out()).toBe("&amp;&amp;");
    expect(out()).toBe("&amp;&amp;");
  });

  test("many concurrent callers each get their own text", async () => {
    const outs = await Promise.all(
      Array.from({ length: 200 }, async (_, i) => {
        await Promise.resolve();
        return jinja("{{ v }}", { v: `${i % 7}<` }, {}, i % 2 ? "html" : "text");
      }),
    );
    outs.forEach((o, i) => expect(o).toBe(`${i % 7}${i % 2 ? "&lt;" : "<"}`));
  });
});
