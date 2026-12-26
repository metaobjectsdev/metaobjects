import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadUris } from "@metaobjectsdev/metadata";
import { CodegenError, defineConfig, runGen } from "../src/index.js";
import { entityFile, plainContracts } from "../src/generators/index.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";

const GEN_TMP_ROOT = join(import.meta.dir, "..", ".gen-tmp");

async function loadModel(model: Record<string, unknown>, name: string) {
  const dir = makeScratchDir("write-groups-src-");
  const file = join(dir, name);
  writeFileSync(file, JSON.stringify(model), "utf8");
  try {
    const res = await loadUris([`file://${file}`]);
    if (res.errors.length > 0) throw new Error(res.errors.map((e) => e.message).join("; "));
    return res.root;
  } finally {
    removeTree(dir);
  }
}

async function generateAndImport(
  model: Record<string, unknown>,
  entityName: string,
  includePlain = false,
): Promise<{ mod: Record<string, any>; plainMod: Record<string, any> | undefined; cleanup: () => void }> {
  const root = await loadModel(model, "groups-test.json");
  mkdirSync(GEN_TMP_ROOT, { recursive: true });
  const outDir = mkdtempSync(join(GEN_TMP_ROOT, "write-groups-"));
  const generators = includePlain ? [entityFile(), plainContracts()] : [entityFile()];
  await runGen({
    config: defineConfig({
      outDir,
      extStyle: "none",
      dialect: "postgres",
      generators,
    }),
    metadata: root,
  });
  const mod = (await import(pathToFileURL(join(outDir, `${entityName}.ts`)).href)) as Record<string, any>;
  const plainMod = includePlain
    ? ((await import(pathToFileURL(join(outDir, `${entityName}.plain.ts`)).href)) as Record<string, any>)
    : undefined;
  return {
    mod,
    plainMod,
    cleanup: () => rmSync(outDir, { recursive: true, force: true }),
  };
}

describe("view groups on generated create and update schemas", () => {
  test("narrows create and update fields, drops fields outside the group, and enforces only create/update view validators", async () => {
    const model = {
      metadata: {
        package: "acme::grp",
        children: [
          {
            "object.entity": {
              name: "Contact",
              children: [
                { "source.rdb": { name: "contacts", "@table": "contacts" } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                { "field.long": { name: "id" } },
                { "field.string": { name: "name", "@required": true } },
                {
                  "field.string": {
                    name: "email",
                    "@required": true,
                    children: [
                      { "validator.regex": { name: "basic", "@pattern": "^[^@ ]+@[^@ ]+\\.[^@ ]+$" } },
                      {
                        "view.text": {
                          name: "entry",
                          children: [{ "validator.length": { name: "minLen", "@min": 6 } }],
                        },
                      },
                      {
                        "view.text": {
                          name: "corpOnly",
                          children: [{ "validator.regex": { name: "corp", "@pattern": "^[^@ ]+@corp\\.example$" } }],
                        },
                      },
                    ],
                  },
                },
                {
                  "field.string": {
                    name: "note",
                    children: [
                      { "view.textarea": { name: "plain" } },
                      {
                        "view.textarea": {
                          name: "tagged",
                          children: [{ "validator.length": { name: "minTag", "@min": 5 } }],
                        },
                      },
                    ],
                  },
                },
                { "field.string": { name: "internalCode", "@default": "AUTO" } },
                { "group.views": { name: "create", "@views": ["name", "email.entry", "email.corpOnly"] } },
                { "group.views": { name: "update", "@views": ["email.corpOnly", "note"] } },
                { "group.views": { name: "review", "@views": ["name", "note.tagged"] } },
              ],
            },
          },
        ],
      },
    };

    const { mod, plainMod, cleanup } = await generateAndImport(model, "Contact", true);
    try {
      // Create: drops internalCode and note (outside create group); runs email.entry (first entry wins, NOT email.corpOnly!)
      // Both fields in the create group (name, email) are required, so no InsertWithNullsSchema is emitted.
      expect(mod.ContactInsertWithNullsSchema).toBeUndefined();
      const createOk = mod.ContactInsertSchema.safeParse({
        name: "Ada",
        email: "ada@example.org",
        note: "hi",
        internalCode: "OVERRIDE",
      });
      expect(createOk.success).toBe(true);
      expect(createOk.data).toEqual({ name: "Ada", email: "ada@example.org" });

      // Create: email.entry view validator (@min: 6) refuses "a@b.c" (length 5)
      const createBad = mod.ContactInsertSchema.safeParse({
        name: "Ada",
        email: "a@b.c",
      });
      expect(createBad.success).toBe(false);

      // Update: drops name (even explicit null on @required name!) and internalCode
      const updateDrop = mod.ContactUpdateSchema.safeParse({
        name: null,
        internalCode: "OVERRIDE",
        note: "hi",
      });
      expect(updateDrop.success).toBe(true);
      expect(updateDrop.data).toEqual({ note: "hi" });

      // Update: email.corpOnly enforces BOTH field regex and view regex
      const updateBadEmail = mod.ContactUpdateSchema.safeParse({ email: "ada@other.org" });
      expect(updateBadEmail.success).toBe(false);
      const updateGoodEmail = mod.ContactUpdateSchema.safeParse({ email: "ada@corp.example" });
      expect(updateGoodEmail.success).toBe(true);

      // Plain contracts agree with Zod on multi-pattern view validator + narrowed fields
      expect(plainMod!.parseContactCreate({ name: "Ada", email: "a@b.c" }).ok).toBe(false);
      expect(plainMod!.parseContactCreate({ name: "Ada", email: "ada@example.org", internalCode: "X" })).toEqual({
        ok: true,
        value: { name: "Ada", email: "ada@example.org" },
      });
      expect(plainMod!.parseContactPatch({ email: "ada@other.org" }).ok).toBe(false);
      expect(plainMod!.parseContactPatch({ email: "ada@corp.example", name: null }).ok).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("refuses at codegen when an explicit create group omits a required field with no default or generated value", async () => {
    const model = {
      metadata: {
        package: "acme::grp",
        children: [
          {
            "object.entity": {
              name: "Broken",
              children: [
                { "source.rdb": { name: "broken", "@table": "broken" } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                { "field.long": { name: "id" } },
                { "field.string": { name: "title", "@required": true } },
                { "field.string": { name: "owner", "@required": true } },
                { "group.views": { name: "create", "@views": ["title"] } },
              ],
            },
          },
        ],
      },
    };
    const root = await loadModel(model, "broken.json");
    const outDir = makeScratchDir("write-groups-err-");
    try {
      let caught: unknown;
      try {
        await runGen({
          config: defineConfig({ outDir, extStyle: "none", dialect: "postgres", generators: [entityFile()] }),
          metadata: root,
        });
      } catch (e) {
        caught = e;
      }
      expect((caught as Error).cause).toBeInstanceOf(CodegenError);
      const msg = (caught as Error).message;
      expect(msg).toContain("Broken");
      expect(msg).toContain("owner");
      expect(msg).toContain("create");
    } finally {
      removeTree(outDir);
    }
  });

  test("allows omitting required fields that have defaults, autoSet, generated PK, readOnly, or secret/formExclude", async () => {
    const model = {
      metadata: {
        package: "acme::grp",
        children: [
          {
            "object.entity": {
              name: "Covered",
              children: [
                { "source.rdb": { name: "covered", "@table": "covered" } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                { "field.long": { name: "id" } },
                { "field.string": { name: "title", "@required": true } },
                { "field.string": { name: "status", "@required": true, "@default": "draft" } },
                { "field.timestamp": { name: "createdAt", "@required": true, "@autoSet": "onCreate" } },
                { "field.string": { name: "secretToken", "@required": true, "@secret": true } },
                { "field.string": { name: "systemFlag", "@required": true, "@mutability": "readOnly" } },
                { "group.views": { name: "create", "@views": ["title"] } },
              ],
            },
          },
        ],
      },
    };
    const { mod, cleanup } = await generateAndImport(model, "Covered");
    try {
      const res = mod.CoveredInsertSchema.safeParse({ title: "Hello" });
      expect(res.success).toBe(true);
      expect(res.data.title).toBe("Hello");
      expect(typeof res.data.createdAt).toBe("string");
    } finally {
      cleanup();
    }
  });

  test("view validator on a field's first view applies even without explicit group.views", async () => {
    const model = {
      metadata: {
        package: "acme::grp",
        children: [
          {
            "object.entity": {
              name: "ImplicitView",
              children: [
                { "source.rdb": { name: "implicit_views", "@table": "implicit_views" } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                { "field.long": { name: "id" } },
                {
                  "field.string": {
                    name: "code",
                    "@required": true,
                    children: [
                      {
                        "view.text": {
                          name: "primary",
                          children: [{ "validator.regex": { name: "fmt", "@pattern": "[A-Z]{3}" } }],
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    };
    const { mod, cleanup } = await generateAndImport(model, "ImplicitView");
    try {
      expect(mod.ImplicitViewInsertSchema.safeParse({ code: "abc" }).success).toBe(false);
      expect(mod.ImplicitViewInsertSchema.safeParse({ code: "ABC" }).success).toBe(true);
      expect(mod.ImplicitViewUpdateSchema.safeParse({ code: "abc" }).success).toBe(false);
      expect(mod.ImplicitViewUpdateSchema.safeParse({ code: "XYZ" }).success).toBe(true);
    } finally {
      cleanup();
    }
  });
});
