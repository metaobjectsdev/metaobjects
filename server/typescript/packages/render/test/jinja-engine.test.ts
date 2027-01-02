import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import nunjucks from "nunjucks";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  render,
  verify,
  InMemoryProvider,
  templateEngineOf,
  engineForExtension,
  jinjaReferenceLine,
  ERR_VAR_NOT_ON_PAYLOAD,
  ERR_TEMPLATE_ENGINE_UNSUPPORTED,
  ERR_TEMPLATE_SYNTAX,
} from "../src/index.js";
import { FilesystemProvider } from "../src/providers.js";

// ADR-0061: how a body's engine is chosen, and the Jinja render path's runtime behaviour.
// What a Jinja template renders to and what the check reports are pinned by the shared
// corpora (jinja-conformance.test.ts); this file covers the selection rules around them.

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "mo-jinja-"));
  mkdirSync(join(root, "p"), { recursive: true });
  writeFileSync(join(root, "p", "both.mustache"), "M {{name}}");
  writeFileSync(join(root, "p", "both.jinja"), "J {{ name }}");
  writeFileSync(join(root, "p", "only.j2"), "{% for t in tags %}{{ t }}{% if not loop.last %},{% endif %}{% endfor %}");
  writeFileSync(join(root, "p", "plain.mustache"), "{{name}}");
  writeFileSync(join(root, "p", "inc.jinja"), '{% include "p/part" %}!');
  writeFileSync(join(root, "p", "part.jinja2"), "<{{ name }}>");
  writeFileSync(join(root, "p", "mix-m.mustache"), "{{> p/only}}");
  writeFileSync(join(root, "p", "mix-j.jinja"), '{% include "p/plain" %}');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("engine selection", () => {
  test("an extension selects the engine; anything else is Mustache", () => {
    expect(engineForExtension(".jinja")).toBe("jinja");
    expect(engineForExtension(".J2")).toBe("jinja");
    expect(engineForExtension(".jinja2")).toBe("jinja");
    expect(engineForExtension(".mustache")).toBe("mustache");
    expect(engineForExtension(".txt")).toBe("mustache");
  });

  test("FilesystemProvider prefers Mustache, falls back to Jinja, and reports which it read", () => {
    const fs = new FilesystemProvider(root);
    expect(fs.resolve("p/both")).toBe("M {{name}}");
    expect(fs.engineOf("p/both")).toBe("mustache");
    expect(fs.engineOf("p/only")).toBe("jinja");
    expect(fs.engineOf("p/missing")).toBeUndefined();
  });

  test("an explicit extension reads that extension only", () => {
    const fs = new FilesystemProvider(root, ".jinja");
    expect(fs.resolve("p/both")).toBe("J {{ name }}");
    expect(fs.resolve("p/plain")).toBeUndefined();
  });

  test("an explicit .mustache does not fall back to a Jinja file", () => {
    const fs = new FilesystemProvider(root, ".mustache");
    expect(fs.resolve("p/only")).toBeUndefined();
    expect(fs.engineOf("p/only")).toBeUndefined();
    expect(fs.resolve("p/both")).toBe("M {{name}}");
  });

  test("an explicit engine wins over the provider; no provider knowledge means Mustache", () => {
    const fs = new FilesystemProvider(root);
    expect(templateEngineOf(fs, "p/only", "mustache")).toBe("mustache");
    expect(templateEngineOf(new InMemoryProvider({ a: "x" }), "a")).toBe("mustache");
    expect(templateEngineOf(new InMemoryProvider({ a: "x" }, { engine: "jinja" }), "a")).toBe("jinja");
  });
});

describe("render", () => {
  const fs = (): FilesystemProvider => new FilesystemProvider(root);

  test("a ref that resolves to a Jinja file renders with Jinja, includes and all", () => {
    expect(render({ ref: "p/only", payload: { tags: ["a", "b"] }, provider: fs() })).toBe("a,b");
    expect(render({ ref: "p/inc", payload: { name: "x&y" }, provider: fs(), format: "html" })).toBe("<x&amp;y>!");
  });

  test("inline template text is Mustache unless the caller names the engine", () => {
    const provider = new InMemoryProvider({});
    expect(render({ template: "{{ name }}", payload: { name: "a" }, provider })).toBe("a");
    expect(render({ template: "{{ name | upper }}", payload: { name: "a" }, provider, engine: "jinja" })).toBe("A");
  });

  test("the runtime check refuses a Jinja body that drifted from its payload", () => {
    expect(() =>
      render({ ref: "p/only", payload: { tags: [] }, provider: fs(), verify: [{ name: "labels", isArray: true }] }),
    ).toThrow(`render verify failed: ${ERR_VAR_NOT_ON_PAYLOAD} (tags)`);
    expect(render({ ref: "p/only", payload: { tags: ["a"] }, provider: fs(), verify: [{ name: "tags", isArray: true }] })).toBe("a");
  });

  test("maxChars applies to a Jinja render", () => {
    expect(() =>
      render({ template: "{{ name }}", payload: { name: "abcdef" }, provider: new InMemoryProvider({}), engine: "jinja", maxChars: 3 }),
    ).toThrow("render exceeded maxChars budget: 6 > 3");
  });

  test("a render leaves the engine's own escape function as it found it", () => {
    const provider = new InMemoryProvider({});
    render({ template: "{{ a }}", payload: { a: "<" }, provider, engine: "jinja", format: "text" });
    expect(new nunjucks.Environment(null, { autoescape: true }).renderString("{{ a }}", { a: "<" })).toBe("&lt;");
  });

  test("engine globals cannot be printed through filters or aliases when absent from the payload", () => {
    const provider = new InMemoryProvider({});
    for (const name of ["range", "dict", "lipsum", "cycler", "joiner", "namespace"]) {
      for (const template of [`{{ ${name} }}`, `{% set g = ${name} %}{{ g }}`]) {
        expect(() => render({ template, payload: { name: "Ada" }, provider, engine: "jinja" })).toThrow(
          `render verify failed: ${ERR_VAR_NOT_ON_PAYLOAD}`,
        );
      }
    }
    for (const name of ["range", "cycler", "joiner"]) {
      for (const template of [
        `{{ ${name} | safe }}`,
        `{{ ${name} | escape }}`,
        `{{ ${name} | e }}`,
        `{{ ${name} | forceescape }}`,
        `{{ ${name} | string }}`,
        `{{ ${name} ~ "" }}`,
        `{{ [${name}] }}`,
        `{{ [${name}] | join }}`,
      ]) {
        expect(() => render({ template, payload: { name: "Ada" }, provider, engine: "jinja" })).toThrow(
          `render verify failed: ${ERR_VAR_NOT_ON_PAYLOAD}`,
        );
      }
    }
  });
});

describe("an include chain stays in one engine", () => {
  const fields = [{ name: "name" }, { name: "tags", isArray: true }];

  test("a Mustache partial whose file is Jinja is refused, in render and in verify", () => {
    const provider = new FilesystemProvider(root);
    expect(() => render({ ref: "p/mix-m", payload: { tags: [] }, provider })).toThrow(ERR_TEMPLATE_ENGINE_UNSUPPORTED);
    expect(verify("{{> p/only}}", fields, { provider })).toEqual([
      { code: ERR_TEMPLATE_ENGINE_UNSUPPORTED, path: "p/only" },
    ]);
  });

  test("a Jinja include whose file is Mustache is refused, in render and in verify", () => {
    const provider = new FilesystemProvider(root);
    expect(() => render({ ref: "p/mix-j", payload: { name: "x" }, provider })).toThrow(ERR_TEMPLATE_ENGINE_UNSUPPORTED);
    expect(verify('{% include "p/plain" %}', fields, { provider, engine: "jinja" })).toEqual([
      { code: ERR_TEMPLATE_ENGINE_UNSUPPORTED, path: "p/plain" },
    ]);
  });
});

describe("explicit engine", () => {
  test("an unknown engine is refused, not read as Mustache", () => {
    expect(() =>
      render({ template: "{{ a }}", payload: {}, provider: new InMemoryProvider({}), engine: "Jinja" as never }),
    ).toThrow('unknown template engine "Jinja"');
  });
});

describe("verify", () => {
  test("engine: jinja checks Jinja syntax; the default stays Mustache", () => {
    const fields = [{ name: "user", fields: [{ name: "name" }] }];
    expect(verify("{{ user.nope }}", fields, { engine: "jinja" })).toEqual([
      { code: ERR_VAR_NOT_ON_PAYLOAD, path: "user.nope" },
    ]);
    expect(verify("{{user.name}}", fields)).toEqual([]);
  });

  test("jinjaReferenceLine finds the line a name is first used on", () => {
    expect(jinjaReferenceLine("a\n{% if x %}\n{{ user.nope }}\n{% endif %}", "user.nope")).toBe(3);
    expect(jinjaReferenceLine("{{ a }}", "b")).toBeUndefined();
    expect(jinjaReferenceLine("{{ broken", "a")).toBeUndefined();
  });
});

describe("verify reports a filter or test the engine does not know", () => {
  const fields = [{ name: "name" }, { name: "tags", isArray: true }];

  test("an unknown filter is ERR_TEMPLATE_SYNTAX naming the line and the filter", () => {
    expect(verify("{{ name }}\n{{ name | nosuchfilter }}", fields, { engine: "jinja" })).toEqual([
      { code: ERR_TEMPLATE_SYNTAX, path: 'unknown filter "nosuchfilter" (line 2)' },
    ]);
  });

  test("an unknown test is reported the same way", () => {
    expect(verify("{{ name is nosuchtest }}", fields, { engine: "jinja" })).toEqual([
      { code: ERR_TEMPLATE_SYNTAX, path: 'unknown test "nosuchtest" (line 1)' },
    ]);
  });

  test("a filter in a branch, a loop, a filter block and an include is found; the include names its template", () => {
    const provider = new InMemoryProvider({ "p/part": "{{ name | incbad }}" }, { engine: "jinja" });
    expect(
      verify(
        '{% if name %}{{ name | branchbad }}{% endif %}{% for t in tags %}{{ t | loopbad }}{% endfor %}{% filter blockbad %}{{ name }}{% endfilter %}{% include "p/part" %}',
        fields,
        { provider, engine: "jinja" },
      ),
    ).toEqual([
      { code: ERR_TEMPLATE_SYNTAX, path: 'unknown filter "branchbad" (line 1)' },
      { code: ERR_TEMPLATE_SYNTAX, path: 'unknown filter "loopbad" (line 1)' },
      { code: ERR_TEMPLATE_SYNTAX, path: 'unknown filter "blockbad" (line 1)' },
      { code: ERR_TEMPLATE_SYNTAX, path: 'p/part: unknown filter "incbad" (line 1)' },
    ]);
  });

  test("a test named by a string argument of select / reject is checked", () => {
    expect(
      verify(
        '{{ tags | select("od") | join }}{{ tags | reject("evn") | join }}{{ tags | select("string") | join }}',
        fields,
        { engine: "jinja" },
      ),
    ).toEqual([
      { code: ERR_TEMPLATE_SYNTAX, path: 'unknown test "od" (line 1)' },
      { code: ERR_TEMPLATE_SYNTAX, path: 'unknown test "evn" (line 1)' },
    ]);
  });

  test("the engine's own filters and tests, and the ones this port adds, are known", () => {
    // join / sum / selectattr / rejectattr / groupby are re-registered by this port's render
    // environment; the check asks that environment, so these and the engine's own stay clean.
    expect(
      verify(
        '{{ name | upper }} {{ tags | join(", ") }} {{ tags | sum }} {{ name | escape }} {{ name | default("x") }} {{ name is defined }}',
        fields,
        { engine: "jinja" },
      ),
    ).toEqual([]);
  });
});
