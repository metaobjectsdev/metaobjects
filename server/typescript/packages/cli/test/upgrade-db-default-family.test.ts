// `meta upgrade` moves an old @default spelling to @dbDefault only where the model still loads
// afterwards: a field cannot hold both, itself or through `extends`.

import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { upgradeCommand } from "../src/commands/upgrade.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

const doc = (...children: unknown[]) => JSON.stringify({ "metadata.root": { package: "acme", children } }, null, 2);

const field = (name: string, body: Record<string, unknown> = {}) => ({ "field.string": { name, ...body } });

const object = (name: string, fields: unknown[], body: Record<string, unknown> = {}) => ({
  "object.value": { name, ...body, children: fields },
});

/** `Stamped.createdAt` sets `value`, and `Note.createdAt` extends it. */
const stampedNote = (value: string) =>
  doc(
    object("Stamped", [field("createdAt", { "@default": value })], { abstract: true }),
    object("Note", [field("createdAt", { extends: "Stamped.createdAt" })]),
  );

/** Writes the files, applies the upgrade and loads what is left. */
async function upgrade(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "meta-db-default-"));
  dirs.push(root);
  await mkdir(join(root, "metaobjects"), { recursive: true });
  const names = Object.keys(files);
  for (const name of names) await writeFile(join(root, "metaobjects", name), files[name]!, "utf8");

  const code = await upgradeCommand([root, "--apply"], root);

  const after: Record<string, string> = {};
  for (const name of names) after[name] = await readFile(join(root, "metaobjects", name), "utf8");
  const loaded = await new MetaDataLoader().load(
    names.map((name) => new InMemoryStringSource(after[name]!, { id: name, ...(name.endsWith(".yaml") ? { format: "yaml" } : {}) })),
  );
  return { code, after, errors: loaded.errors.map((e) => e.message) };
}

describe("meta upgrade leaves a field family with a plain @default as written", () => {
  const cases: Record<string, Record<string, string>> = {
    "base holds the database spelling, child a plain value": {
      "meta.a.json": doc(
        object("Stamped", [field("createdAt", { "@default": "now()" })], { abstract: true }),
        object("Note", [field("createdAt", { extends: "Stamped.createdAt", "@default": "never" })]),
      ),
    },
    "base holds a plain value, child the database spelling": {
      "meta.a.json": doc(
        object("Stamped", [field("createdAt", { "@default": "never" })], { abstract: true }),
        object("Note", [field("createdAt", { extends: "Stamped.createdAt", "@default": "now()" })]),
      ),
    },
    "another file overlays the extending field with a plain value": {
      "meta.a.json": stampedNote("now()"),
      "meta.b.json": doc(object("Note", [field("createdAt", { "@default": "never" })], { overlay: true })),
    },
    "one base has a database child and a plain child": {
      "meta.a.json": doc(
        object("Stamped", [field("createdAt")], { abstract: true }),
        object("Note", [field("createdAt", { extends: "Stamped.createdAt", "@default": "now()" })]),
        object("Memo", [field("createdAt", { extends: "Stamped.createdAt", "@default": "never" })]),
      ),
    },
    "the base field is reached through the object that inherits it": {
      "meta.a.json": doc(
        object("Stamped", [field("createdAt", { "@default": "never" })], { abstract: true }),
        object("Base", [], { abstract: true, extends: "Stamped" }),
        object("Note", [field("createdAt", { extends: "Base.createdAt", "@default": "now()" })]),
      ),
    },
    "a YAML overlay holds the plain value": {
      "meta.a.json": stampedNote("now()"),
      "meta.b.yaml": [
        "metadata.root:",
        "  package: acme",
        "  children:",
        "    - object.value:",
        "        name: Note",
        "        overlay: true",
        "        children:",
        "          - field.string: { name: createdAt, default: never }",
        "",
      ].join("\n"),
    },
    "a YAML file holds the database spelling": {
      "meta.a.yaml": [
        "metadata.root:",
        "  package: acme",
        "  children:",
        "    - object.value:",
        "        name: Stamped",
        "        abstract: true",
        "        children:",
        "          - field.string: { name: createdAt, default: now() }",
        "    - object.value:",
        "        name: Note",
        "        children:",
        "          - field.string: { name: createdAt, extends: Stamped.createdAt }",
        "",
      ].join("\n"),
      "meta.b.json": doc(object("Note", [field("createdAt", { "@default": "never" })], { overlay: true })),
    },
  };

  for (const [title, files] of Object.entries(cases)) {
    test(title, async () => {
      const r = await upgrade(files);
      expect(r.errors).toEqual([]);
      expect(r.after).toEqual(files);
      expect(r.code).toBe(1);
    });
  }

  test("a family whose every @default is a database spelling is rewritten", async () => {
    const r = await upgrade({
      "meta.a.json": doc(
        object("Stamped", [field("createdAt", { "@default": "now()" })], { abstract: true }),
        object("Note", [field("createdAt", { extends: "Stamped.createdAt", "@default": "CURRENT_TIMESTAMP" })]),
      ),
      "meta.b.json": doc(object("Note", [field("createdAt", { "@default": "CURRENT_TIMESTAMP" })], { overlay: true })),
    });
    expect(r.errors).toEqual([]);
    expect(r.code).toBe(0);
    for (const text of Object.values(r.after)) {
      expect(text).toContain('"@dbDefault"');
      expect(text).not.toContain('"@default"');
    }
  });

  test("two unrelated objects with the same name in different packages do not clash (JSON)", async () => {
    const pkgDoc = (pkg: string, ...children: unknown[]) =>
      JSON.stringify({ "metadata.root": { package: pkg, children } }, null, 2);
    const plainDoc = pkgDoc("b", object("Order", [field("createdAt", { "@default": "never" })]));
    const r = await upgrade({
      "meta.a.json": pkgDoc("a", object("Order", [field("createdAt", { "@default": "now()" })])),
      "meta.b.json": plainDoc,
    });
    expect(r.errors).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.after["meta.a.json"]).toContain('"@dbDefault": "now()"');
    expect(r.after["meta.a.json"]).not.toContain('"@default"');
    expect(r.after["meta.b.json"]).toBe(plainDoc);
  });

  test("two unrelated objects with the same name in different packages do not clash (YAML)", async () => {
    const yamlA = [
      "metadata.root:",
      "  package: a",
      "  children:",
      "    - object.value:",
      "        name: Order",
      "        children:",
      "          - field.string: { name: createdAt, default: now() }",
      "",
    ].join("\n");
    const yamlB = [
      "metadata.root:",
      "  package: b",
      "  children:",
      "    - object.value:",
      "        name: Order",
      "        children:",
      "          - field.string: { name: createdAt, default: never }",
      "",
    ].join("\n");
    const r = await upgrade({ "meta.a.yaml": yamlA, "meta.b.yaml": yamlB });
    expect(r.errors).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.after["meta.a.yaml"]).toContain("dbDefault: now()");
    expect(r.after["meta.a.yaml"]).not.toContain("default: now()");
    expect(r.after["meta.b.yaml"]).toBe(yamlB);
  });

  test("same-named objects split by node-level package or root-level fields in different packages do not clash", async () => {
    const pkgDoc = (pkg: string, ...children: unknown[]) =>
      JSON.stringify({ "metadata.root": { package: pkg, children } }, null, 2);
    const files = {
      "meta.a.json": pkgDoc(
        "a",
        object("Order", [field("createdAt", { "@default": "now()" })]),
        object("Order", [field("createdAt", { "@default": "never" })], { package: "b" }),
        field("SharedStamp", { abstract: true, "@default": "now()" }),
      ),
      "meta.b.json": pkgDoc(
        "b",
        field("SharedStamp", { abstract: true, "@default": "never" }),
      ),
    };
    const r = await upgrade(files);
    expect(r.errors).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.after["meta.a.json"]).toContain('"@dbDefault": "now()"');
    expect(r.after["meta.a.json"]).toContain('"@default": "never"');
    expect(r.after["meta.b.json"]).toBe(files["meta.b.json"]);
  });

  test("cross-package extends between a database spelling and a plain value still clashes", async () => {
    const pkgDoc = (pkg: string, ...children: unknown[]) =>
      JSON.stringify({ "metadata.root": { package: pkg, children } }, null, 2);
    const files = {
      "meta.a.json": pkgDoc("a", object("Stamped", [field("createdAt", { "@default": "never" })], { abstract: true })),
      "meta.b.json": pkgDoc("b", object("Note", [field("createdAt", { extends: "a::Stamped.createdAt", "@default": "now()" })])),
    };
    const r = await upgrade(files);
    expect(r.errors).toEqual([]);
    expect(r.after).toEqual(files);
    expect(r.code).toBe(1);
  });
});
