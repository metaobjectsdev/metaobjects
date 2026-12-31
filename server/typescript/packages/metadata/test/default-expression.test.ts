// The shared corpus every port runs: which @default spellings are read as SQL, and what
// @dbDefault answers (fixtures/default-expression-conformance).

import { describe, expect, test } from "bun:test";
import { proveTogether } from "@metaobjectsdev/conformance/proof";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DATABASE_DEFAULT_SPELLINGS,
  databaseDefaultExpression,
  defaultIsExpressionRule,
  hasStartingValue,
  plainDefault,
  rewriteDocument,
  isParenthesizedSql,
} from "../src/index.js";
import { rewriteYamlDocument } from "../src/core/vocabulary-rewrite-yaml.js";
import { MetaDataLoader } from "../src/loader/meta-data-loader.js";
import { InMemoryStringSource } from "../src/loader/meta-data-source.js";

const CORPUS = join(import.meta.dir, "../../../../../fixtures/default-expression-conformance");
const MODEL = readFileSync(join(CORPUS, "model.json"), "utf8");
const expected = JSON.parse(readFileSync(join(CORPUS, "expected.json"), "utf8")) as {
  spellings: string[];
  fields: { field: string; expression: string | null; plain: unknown; startingValue: boolean }[];
  advisoryCode: string;
  advisories: { field: string; message: string }[];
};

async function load(text: string) {
  const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(text, { id: "model.json" })]);
  expect(errors).toEqual([]);
  return root;
}

function advisories(root: Awaited<ReturnType<typeof load>>) {
  return [...defaultIsExpressionRule.check(root, {} as never)];
}

const proved = proveTogether("default-expression-conformance/expected", 4);

describe("default expressions", () => {
  test("the spellings are the shared list", () => {
    expect([...DATABASE_DEFAULT_SPELLINGS]).toEqual(expected.spellings as never);
    proved();
  });

  test("every field answers as the corpus says", async () => {
    const root = await load(MODEL);
    const sample = root.findObject("Sample")!;
    for (const want of expected.fields) {
      const f = sample.findField(want.field)!;
      expect({
        field: want.field,
        expression: databaseDefaultExpression(f) ?? null,
        plain: plainDefault(f) ?? null,
        startingValue: hasStartingValue(f),
      }).toEqual(want as never);
    }
    proved();
  });

  test("verify advises on each old spelling, once", async () => {
    const found = advisories(await load(MODEL));
    expect(found.map((a) => a.message)).toEqual(expected.advisories.map((a) => a.message));
    expect(new Set(found.map((a) => a.code))).toEqual(new Set([expected.advisoryCode]));
    proved();
  });
});

describe("meta upgrade", () => {
  test("rewrites every old spelling and nothing else, and the result is quiet", async () => {
    const { text, changes } = rewriteDocument(MODEL);
    expect(changes).toHaveLength(expected.advisories.length);
    const root = await load(text);
    expect(advisories(root)).toEqual([]);
    const sample = root.findObject("Sample")!;
    for (const want of expected.fields) {
      expect(databaseDefaultExpression(sample.findField(want.field)!) ?? null).toEqual(want.expression);
    }
    expect(rewriteDocument(text).changes).toEqual([]);
    expect(rewriteDocument(MODEL, { maxVersion: "1.3.6" }).text).toBe(MODEL);
    proved();
  });

  test("keeps YAML comments, quoting and flow style", () => {
    const source = [
      "metadata.root:",
      "  children:",
      "    - object.entity:",
      "        name: Order",
      "        children:",
      "          - field.timestamp: { name: a, default: now(), mutability: readOnly }",
      "          - field.timestamp:",
      "              name: b",
      "              default: 'now' # when it was made",
      "          - field.string[]: { name: c, \"default\": \"NOW()\" }",
      "          - field.string: { name: d, default: Untitled() }",
      "          - field.enum: { name: e, values: [now, later], default: now }",
      "          - field.timestamp: { name: f, default: now(), dbDefault: now() }",
      "",
    ].join("\n");
    const { text, changes } = rewriteYamlDocument(source);
    expect(changes).toHaveLength(3);
    expect(text).toBe(source
      .replace("name: a, default: now()", "name: a, dbDefault: now()")
      .replace("default: 'now' #", "dbDefault: 'now()' #")
      .replace('"default": "NOW()"', '"dbDefault": "NOW()"'));
    expect(rewriteYamlDocument(source, { maxVersion: "1.3.6" }).text).toBe(source);
  });
});

test("isParenthesizedSql wants one pair around the whole expression", () => {
  for (const yes of ["(a)", "((a) || (b))", "(')' || a)"]) expect(isParenthesizedSql(yes)).toBe(true);
  for (const no of ["a", "f(a)", "(a) || (b)", "('(' || a", "(a) b"]) expect(isParenthesizedSql(no)).toBe(false);
});
