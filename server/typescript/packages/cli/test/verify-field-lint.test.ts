// `meta verify` — the field authoring lint, end to end: printed as its own advisory
// section, carried in full in the structured payload, never reaching the exit code, and
// muted by its own flag/env pair the way every sibling advisory is.
import { describe, test, expect, beforeEach, afterEach, afterAll } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { run } from "../src/index.js";
import { lintCopiedFields } from "../src/lib/copied-field-lint.js";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** A project whose `Item` references `Owner` through `referenceField`, and declares
 *  `label` once or twice. */
function project(referenceField: string, duplicateLabel: boolean, more: readonly object[] = []): string {
  const root = mkdtempSync(join(tmpdir(), "vfl-"));
  dirs.push(root);
  mkdirSync(join(root, "metaobjects"), { recursive: true });
  mkdirSync(join(root, ".metaobjects"), { recursive: true });
  writeFileSync(join(root, ".metaobjects", "config.json"), JSON.stringify({ schema_version: 1, sources: [] }));
  const label = { "field.string": { name: "label" } };
  writeFileSync(join(root, "metaobjects", "meta.app.json"), JSON.stringify({
    "metadata.root": {
      package: "app",
      children: [
        {
          "object.entity": {
            name: "Owner",
            children: [
              { "source.rdb": { "@table": "owners" } },
              { "field.long": { name: "id" } },
              { "identity.primary": { name: "pk", "@fields": ["id"] } },
            ],
          },
        },
        {
          "object.entity": {
            name: "Item",
            children: [
              { "source.rdb": { "@table": "items" } },
              { "field.long": { name: "id" } },
              { "field.long": { name: "ownerId" } },
              label,
              ...(duplicateLabel ? [label] : []),
              { "identity.primary": { name: "pk", "@fields": ["id"] } },
              { "identity.reference": { name: "owner_fk", "@fields": [referenceField], "@references": "Owner" } },
            ],
          },
        },
        ...more,
      ],
    },
  }));
  return root;
}

let out: string[];
let err: string[];
let origLog: typeof console.log;
let origErr: typeof console.error;
beforeEach(() => {
  out = [];
  err = [];
  origLog = console.log;
  origErr = console.error;
  console.log = (...a: unknown[]) => { out.push(a.map(String).join(" ")); };
  console.error = (...a: unknown[]) => { err.push(a.map(String).join(" ")); };
});
afterEach(() => {
  console.log = origLog;
  console.error = origErr;
});

describe("meta verify — the field authoring lint", () => {
  test("both findings are advisory in text output, exit 0", async () => {
    const exit = await run(["verify", "--format", "text", "--cwd", project("ownerIdd", true)]);
    expect(exit).toBe(0);
    const all = [...out, ...err].join("\n");
    expect(all).toContain("meta verify — fields: 2 authoring warning(s) (advisory — does not fail the build):");
    expect(all).toContain("WARN_REFERENCE_FIELD_NOT_FOUND [app::Item.owner_fk]");
    expect(all).toContain("WARN_DUPLICATE_FIELD_NAME [app::Item.label]");
  });

  test("the structured payload carries the findings in their own `fields` section", async () => {
    const exit = await run(["verify", "--format", "json", "--cwd", project("ownerIdd", true)]);
    expect(exit).toBe(0);
    const payload = JSON.parse(out.join("\n")) as {
      fields: { status: string; total: number; rows: { code: string; path: string; source: string }[] };
      summary: string;
    };
    expect(payload.fields.status).toBe("ran");
    expect(payload.fields.rows.map((r) => [r.code, r.path, r.source])).toEqual([
      ["WARN_REFERENCE_FIELD_NOT_FOUND", "app::Item.owner_fk", "lint"],
      ["WARN_DUPLICATE_FIELD_NAME", "app::Item.label", "lint"],
    ]);
    expect(payload.summary).toContain("2 field authoring finding(s)");
  });

  test("a clean model reports nothing and the section still says it ran", async () => {
    const exit = await run(["verify", "--format", "json", "--cwd", project("ownerId", false)]);
    expect(exit).toBe(0);
    const payload = JSON.parse(out.join("\n")) as { fields: { status: string; total: number } };
    expect(payload.fields).toMatchObject({ status: "ran", total: 0 });
  });

  test("--no-field-lint silences it", async () => {
    const exit = await run(["verify", "--format", "text", "--cwd", project("ownerIdd", true), "--no-field-lint"]);
    expect(exit).toBe(0);
    const all = [...out, ...err].join("\n");
    expect(all).not.toContain("WARN_REFERENCE_FIELD_NOT_FOUND");
    expect(all).not.toContain("WARN_DUPLICATE_FIELD_NAME");
  });

  test("META_NO_FIELD_LINT=1 silences it", async () => {
    const prev = process.env.META_NO_FIELD_LINT;
    process.env.META_NO_FIELD_LINT = "1";
    try {
      expect(await run(["verify", "--format", "text", "--cwd", project("ownerIdd", true)])).toBe(0);
    } finally {
      if (prev === undefined) delete process.env.META_NO_FIELD_LINT;
      else process.env.META_NO_FIELD_LINT = prev;
    }
    expect([...out, ...err].join("\n")).not.toContain("WARN_REFERENCE_FIELD_NOT_FOUND");
  });
});

const str = (name: string, attrs: object = {}): object => ({ "field.string": { name, ...attrs } });
const object = (kind: "entity" | "value", name: string, ...children: object[]): object =>
  ({ [`object.${kind}`]: { name, children } });
const prompt = (attrs: object): object =>
  ({ "template.prompt": { name: "Greet", "@textRef": "greet", "@format": "text", ...attrs } });
const CUSTOMER = object("entity", "Customer",
  str("email", { "@maxLength": 200 }), str("name"), { "field.enum": { name: "tier", "@values": ["free", "paid"] } });

async function copies(...children: object[]): Promise<string[]> {
  const r = await new MetaDataLoader().load([
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "app", children } })),
  ]);
  expect(r.errors).toEqual([]);
  return lintCopiedFields(r.root).map((d) => `${d.code} ${d.path}`);
}

describe("the unlinked-copy lint", () => {
  test("a payload or reply field with an entity field's name and no link is reported", async () => {
    const payload = object("value", "GreetPayload", str("email"), str("tier"), str("mood"));
    const reply = object("value", "GreetReply", str("email"));
    expect(await copies(CUSTOMER, payload, reply, prompt({
      "@payloadRef": "GreetPayload", "@responseRef": "GreetReply", "@responseFormat": "json",
    }))).toEqual([
      "WARN_UNLINKED_FIELD_COPY app::GreetPayload.email",
      "WARN_UNLINKED_FIELD_COPY app::GreetPayload.tier",
      "WARN_UNLINKED_FIELD_COPY app::GreetReply.email",
    ]);
  });

  test("silent on a linked field, another subtype, and an object no template reads", async () => {
    const payload = object("value", "GreetPayload",
      str("email", { extends: "Customer.email" }),
      { "field.enum": { name: "tier", "@values": ["free", "paid"], children: [{ "origin.passthrough": { "@from": "Customer.tier" } }] } },
      { "field.int": { name: "name" } });
    expect(await copies(CUSTOMER, payload, object("value", "Loose", str("email")), prompt({ "@payloadRef": "GreetPayload" })))
      .toEqual([]);
  });

  test("an everyday name counts only when one entity has it", async () => {
    const rest = [object("value", "GreetPayload", str("name")), prompt({ "@payloadRef": "GreetPayload" })];
    expect(await copies(CUSTOMER, ...rest)).toEqual(["WARN_UNLINKED_FIELD_COPY app::GreetPayload.name"]);
    expect(await copies(CUSTOMER, object("entity", "Store", str("name")), ...rest)).toEqual([]);
  });

  test("one name on three objects with differing lengths is reported once", async () => {
    const holds = (name: string, max: number, field = "contactEmail"): object => object("entity", name, str(field, { "@maxLength": max }));
    expect(await copies(holds("A", 200), holds("B", 200), holds("C", 80)))
      .toEqual(["WARN_FIELD_LENGTHS_DIFFER app::A.contactEmail"]);
    expect(await copies(holds("A", 200), holds("B", 80))).toEqual([]);
    expect(await copies(holds("A", 200), holds("B", 200), holds("C", 200))).toEqual([]);
    expect(await copies(holds("A", 200, "title"), holds("B", 200, "title"), holds("C", 80, "title"))).toEqual([]);
  });

  test("meta verify prints it in the fields section, exit 0, and --no-field-lint mutes it", async () => {
    const cwd = project("ownerId", false, [
      object("entity", "A", str("contactEmail", { "@maxLength": 200 })),
      object("entity", "B", str("contactEmail", { "@maxLength": 80 })),
      object("entity", "C", str("contactEmail", { "@maxLength": 80 })),
    ]);
    expect(await run(["verify", "--format", "text", "--cwd", cwd])).toBe(0);
    expect([...out, ...err].join("\n")).toContain("WARN_FIELD_LENGTHS_DIFFER [app::A.contactEmail]");
    out = [];
    err = [];
    expect(await run(["verify", "--format", "text", "--cwd", cwd, "--no-field-lint"])).toBe(0);
    expect([...out, ...err].join("\n")).not.toContain("WARN_FIELD_LENGTHS_DIFFER");
  });
});
