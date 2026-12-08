// test/agent-context/drift.test.ts
import { test, expect, describe } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { FIELD_SUBTYPES, OBJECT_SUBTYPES, SOURCE_SUBTYPES, TEMPLATE_SUBTYPES } from "@metaobjectsdev/metadata";

const CONTENT_ROOT = join(import.meta.dir, "../../../../../../agent-context");

function allMarkdown(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) allMarkdown(p, acc);
    else if (name.endsWith(".md") || name.endsWith(".mustache")) acc.push(p);
  }
  return acc;
}

describe("agent-context vocabulary drift", () => {
  // The `metaobjects-audit` skill is exempt from this drift scan by design: unlike the
  // teaching skills (which only ever name CORRECT vocabulary), the audit skill's job is to
  // recognize anti-patterns — so it deliberately names retired forms it hunts for
  // (`source.dbTable`, `@dbColumn`) and the cut stubs it warns against
  // (`field.byte`/`short`/`class`, flagged "do NOT audit for them"). Its real-vocabulary
  // claims are instead gated by the stricter, registry-grounded
  // `agent-context-capability-grounding.test.ts`, which validates every token in
  // SKILL.md + references/*.md (including capability-checklist.md) against
  // `expected-registry.json` with principled retired/cut/TS-only/planned exemptions.
  const files = allMarkdown(CONTENT_ROOT).filter((f) => !f.includes("/skills/metaobjects-audit/"));
  const corpus = files.map((f) => ({ f, text: readFileSync(f, "utf8") }));

  test("there is content to check", () => {
    expect(corpus.length).toBeGreaterThan(0);
  });

  test("never uses retired tokens (pre-v2 encoding / source subtypes / @dbColumn)", () => {
    const retired = [/source\.dbTable/, /source\.dbView/, /@dbColumn\b/, /"subType"\s*:/, /\bmerge:\s*true\b/];
    const hits: string[] = [];
    for (const { f, text } of corpus) {
      for (const re of retired) if (re.test(text)) hits.push(`${f} :: ${re}`);
    }
    expect(hits).toEqual([]);
  });

  test("every `field.<subtype>` mentioned is a real FIELD_SUBTYPE", () => {
    const known = new Set<string>(FIELD_SUBTYPES as readonly string[]);
    const bad: string[] = [];
    for (const { f, text } of corpus) {
      for (const m of text.matchAll(/(?<![A-Za-z0-9_.])\bfield\.([a-z][a-zA-Z0-9]*)\b/g)) {
        if (!known.has(m[1]!)) bad.push(`${f} :: field.${m[1]}`);
      }
    }
    expect(bad).toEqual([]);
  });

  test("every `object.`, `source.`, and `template.` subtype mentioned is real", () => {
    const objs = new Set<string>(OBJECT_SUBTYPES as readonly string[]);
    // The core constants hold \`rdb\`; the systems provider registers \`document\` and \`search\`,
    // which the cross-port registry carries.
    const registry = JSON.parse(readFileSync(join(CONTENT_ROOT, "../fixtures/registry-conformance/expected-registry.json"), "utf8")) as { types: Array<{ type: string; subType: string }> };
    const srcs = new Set<string>([
      ...(SOURCE_SUBTYPES as readonly string[]),
      ...registry.types.filter((t) => t.type === "source").map((t) => t.subType),
    ]);
    const tmpls = new Set<string>(TEMPLATE_SUBTYPES as readonly string[]);
    const bad: string[] = [];
    for (const { f, text } of corpus) {
      for (const m of text.matchAll(/(?<![A-Za-z0-9_.])\bobject\.([a-z][a-zA-Z0-9]*)\b/g)) if (!objs.has(m[1]!)) bad.push(`${f} :: object.${m[1]}`);
      for (const m of text.matchAll(/(?<![A-Za-z0-9_.])\bsource\.([a-z][a-zA-Z0-9]*)\b/g)) if (!srcs.has(m[1]!)) bad.push(`${f} :: source.${m[1]}`);
      for (const m of text.matchAll(/(?<![A-Za-z0-9_.])\btemplate\.([a-z][a-zA-Z0-9]*)\b/g)) if (!tmpls.has(m[1]!)) bad.push(`${f} :: template.${m[1]}`);
    }
    expect(bad).toEqual([]);
  });
});
