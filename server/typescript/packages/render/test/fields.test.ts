// A template name must be a field of the data, whatever shape the data arrives in.
import { describe, expect, test } from "bun:test";
import { hasField } from "../src/fields.js";
import { InMemoryProvider } from "../src/providers.js";
import { render } from "../src/render.js";

class Named {
  constructor(readonly name: string) {}
  get label(): string {
    return `label:${this.name}`;
  }
}

class Person extends Named {
  summary(): string {
    return `person ${this.name}`;
  }
}

const provider = new InMemoryProvider({});
const person = new Person("Ada");
const mustache = (template: string, payload: unknown): string => render({ template, payload, provider });
const jinja = (template: string, payload: unknown): string =>
  render({ template, payload, provider, engine: "jinja" });

describe("a template name must be a field of the data", () => {
  test("a class instance offers its properties, getters and methods, its base class's included", () => {
    expect(mustache("{{name}} {{label}} {{summary}}", person)).toBe("Ada label:Ada person Ada");
    expect(jinja("{{ p.name }} {{ p.label }} {{ p.summary() }}", { p: person })).toBe(
      "Ada label:Ada person Ada",
    );
  });

  test("a name the instance does not declare is absent", () => {
    for (const name of ["constructor", "toString", "valueOf", "hasOwnProperty", "__proto__"]) {
      expect(() => mustache(`{{${name}}}`, person)).toThrow(`ERR_VAR_NOT_ON_PAYLOAD (${name})`);
      expect(mustache(`{{#${name}}}yes{{/${name}}}{{^${name}}}no{{/${name}}}`, person)).toBe("no");
      expect(() => jinja(`{{ p.${name} }}`, { p: person })).toThrow("ERR_VAR_NOT_ON_PAYLOAD");
      expect(jinja(`{% if p["${name}"] or "${name}" in p %}yes{% else %}no{% endif %}`, { p: person })).toBe("no");
    }
  });

  test("a string has no fields; a list has its items and length", () => {
    expect(jinja("{{ l.length }} {{ l[1] }} {{ s | length }}", { s: "abc", l: [1, 2] })).toBe("2 2 3");
    for (const path of ["s.length", "s[0]", "s.trim", "l.join", "d.getTime"]) {
      expect(() => jinja(`{{ ${path} }}`, { s: "abc", l: [1, 2], d: new Date(0) })).toThrow(
        "ERR_VAR_NOT_ON_PAYLOAD",
      );
    }
  });

  test("a section over a string leaves `length` to the outer context", () => {
    expect(mustache("{{#s}}{{length}}{{/s}}", { s: "abc", length: "outer" })).toBe("outer");
    for (const name of ["s.length", "s.0"]) {
      expect(() => mustache(`{{${name}}}`, { s: "abc" })).toThrow(`ERR_VAR_NOT_ON_PAYLOAD (${name})`);
    }
  });

  test("the filters that take an attribute name read a field", () => {
    const items = [{ n: 1 }, { n: 2 }];
    expect(jinja('{{ items | join("-", "n") }} {{ items | sum("n") }}', { items })).toBe("1-2 3");
    expect(jinja('{{ items | selectattr("toString") | length }}', { items })).toBe("0");
    expect(jinja('{{ items | rejectattr("toString") | length }}', { items })).toBe("2");
    expect(jinja('{{ items | sort(true, false, "n") | join("-", "n") }}', { items })).toBe("2-1");
    expect(jinja('{% for n, g in items | groupby("n") %}{{ n }}{% endfor %}', { items })).toBe("12");
    for (const filter of ['sort(false, false, "length")', 'groupby("length")']) {
      expect(() => jinja(`{{ l | ${filter} }}`, { l: ["bb", "a"] })).toThrow("resolved to undefined");
    }
  });

  test("a filter or test name must be a registered one", () => {
    for (const name of ["constructor", "toString", "hasOwnProperty", "__proto__", "nosuch"]) {
      expect(() => jinja(`{{ x | ${name} }}`, { x: "v" })).toThrow(`filter not found: ${name}`);
      expect(() => jinja(`{% filter ${name} %}a{% endfilter %}`, {})).toThrow(`filter not found: ${name}`);
      expect(() => jinja(`{{ x is ${name} }}`, { x: "v" })).toThrow(`test not found: ${name}`);
      expect(() => jinja(`{{ l | select("${name}") }}`, { l: [1] })).toThrow(`test not found: ${name}`);
    }
    expect(jinja('{{ x | upper }} {{ x is string }} {{ l | select("odd") | join }}', { x: "v", l: [1, 2] })).toBe(
      "V true 1",
    );
  });

  test("a derived accessor is made from a field only", () => {
    expect(mustache("{{#hasName}}y{{/hasName}}{{^hasConstructor}}n{{/hasConstructor}}", person)).toBe("yn");
  });

  test("an object without a prototype offers its keys", () => {
    const bare = Object.assign(Object.create(null) as Record<string, unknown>, { toString: "own" });
    expect(hasField(bare, "toString")).toBe(true);
    expect(hasField(bare, "valueOf")).toBe(false);
  });
});
