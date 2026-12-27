import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadRowsFiles, parseRowsText } from "../src/index.js";

const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

describe("the text of a rows file", () => {
  test("YAML and JSON give the same document, and a large number keeps every digit", () => {
    const expected = { "shop::OrderStatus": { rows: [{ code: "open", size: 9007199254740993n, day: "2027-01-31" }] } };
    expect(parseRowsText("shop::OrderStatus:\n  rows:\n    - { code: open, size: 9007199254740993, day: 2027-01-31 }\n", "yaml")).toEqual(expected);
    const json = '{\n\t"shop::OrderStatus": { "rows": [\n\t\t{ "code": "open", "size": 9007199254740993, "day": "2027-01-31" }\n\t] }\n}';
    expect(parseRowsText(json, "json")).toEqual(expected);
    expect(parseRowsText(`\uFEFF${json}`, "json")).toEqual(expected);
    expect(parseRowsText('{ "a": "x\\ty" }', "json")).toEqual({ a: "x\ty" });
  });

  test("bad syntax and a key given twice are refused", () => {
    expect(() => parseRowsText("a: 1\na: 2\n", "yaml")).toThrow(/unique/);
    expect(() => parseRowsText('{ "a": 1, "a": 2 }', "json")).toThrow(/unique/);
    expect(() => parseRowsText("a: [1", "yaml")).toThrow();
    expect(() => parseRowsText("a: 1", "json")).toThrow();
  });
});

test("the files stand in rows/ beside each source root, in path order", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rows-files-"));
  roots.push(dir);
  const put = (path: string, text: string): void => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  put("rows/b.yaml", "b: 1");
  put("rows/a/c.json", '{ "c": 1 }');
  put("rows/broken.yml", "x: [");
  put("rows/readme.md", "not rows");
  put("billing/rows/d.yaml", "d: 1");
  put("model/rows/inside.yaml", "not: read");
  const { files, problems } = await loadRowsFiles({
    configDir: dir, sourceRoots: [join(dir, "model"), join(dir, "other"), join(dir, "billing/model")],
  });
  expect(files.map((f) => [f.file, f.format])).toEqual([["billing/rows/d.yaml", "yaml"], ["rows/a/c.json", "json"], ["rows/b.yaml", "yaml"]]);
  expect(problems).toHaveLength(1);
  expect(problems[0]).toStartWith("rows/broken.yml: ");
  expect(await loadRowsFiles({ configDir: dir, sourceRoots: [join(dir, "none/model")] })).toEqual({ files: [], problems: [] });
});
