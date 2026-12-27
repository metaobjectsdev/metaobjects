/**
 * CLI gate: `meta migrate` refuses two foreign keys on one table that resolve to
 * the same constraint name, naming both references and `@constraintName` (never
 * silently dropping one and never crashing as an "unexpected error").
 */
import { describe, test, expect, afterAll, beforeEach, afterEach, spyOn } from "bun:test";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshotPath, writeSnapshot, type Dialect } from "@metaobjectsdev/migrate-ts";
import { migrateCommand } from "../src/commands/migrate.js";
import { verifyCommand } from "../src/commands/verify.js";
import { log } from "../src/lib/log.js";

const dirs: string[] = [];
afterAll(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); });

function modelJson(estateConstraintName?: string): string {
  return JSON.stringify({
    "metadata.root": {
      package: "acme::platform",
      children: [
        {
          "object.entity": {
            name: "Organisation",
            children: [
              { "source.rdb": { name: "src", "@table": "organisations" } },
              { "field.long": { name: "id" } },
              { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            ],
          },
        },
        {
          "object.entity": {
            name: "Estate",
            children: [
              { "source.rdb": { name: "src", "@table": "estates" } },
              { "field.long": { name: "id" } },
              { "field.long": { name: "orgId", "@required": true } },
              { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
              { "identity.secondary": { name: "ux_estates_org_id", "@fields": ["orgId", "id"] } },
              { "identity.reference": { name: "fk_estate_org", "@fields": ["orgId"], "@references": "Organisation" } },
            ],
          },
        },
        {
          "object.entity": {
            name: "Push",
            children: [
              { "source.rdb": { name: "src", "@table": "pushes" } },
              { "field.long": { name: "id" } },
              { "field.long": { name: "orgId", "@required": true } },
              { "field.long": { name: "estateId", "@required": true } },
              { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
              { "identity.reference": { name: "fk_org", "@fields": ["orgId"], "@references": "Organisation" } },
              {
                "identity.reference": {
                  name: "fk_estate",
                  "@fields": ["orgId", "estateId"],
                  "@references": "Estate.orgId,id",
                  ...(estateConstraintName ? { "@constraintName": estateConstraintName } : {}),
                },
              },
            ],
          },
        },
      ],
    },
  });
}

const WRANGLER_TOML = [
  `name = "test-app"`,
  ``,
  `[[d1_databases]]`,
  `binding = "DB"`,
  `database_name = "test-db"`,
  `database_id = "test-id"`,
].join("\n");

const emptyD1Runner = async (args: string[], _cwd: string) => {
  const cmdIdx = args.indexOf("--command");
  const sql = cmdIdx >= 0 ? args[cmdIdx + 1] ?? "" : "";
  if (sql.includes("sqlite_version")) {
    return { stdout: JSON.stringify([{ success: true, results: [{ v: "3.44.2" }] }]), stderr: "" };
  }
  return { stdout: JSON.stringify([{ success: true, results: [] }]), stderr: "" };
};

async function offlineProject(dialect: Dialect, estateConstraintName?: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "fk-dup-name-"));
  dirs.push(root);
  await mkdir(join(root, "metaobjects"), { recursive: true });
  await writeFile(join(root, "metaobjects", "meta.platform.json"), modelJson(estateConstraintName), "utf8");
  const migDir = join(root, ".metaobjects", "migrations");
  await mkdir(migDir, { recursive: true });
  await writeFile(
    join(root, ".metaobjects", "config.json"),
    JSON.stringify({ schema_version: 1, migrate: { dialect } }),
    "utf8",
  );
  if (dialect === "d1") {
    await writeFile(join(root, "wrangler.toml"), WRANGLER_TOML, "utf8");
  } else {
    await writeSnapshot(snapshotPath(migDir, dialect), { tables: [], views: [] });
  }
  return root;
}

let out: string[] = [];
let infoSpy: ReturnType<typeof spyOn>;
let errSpy: ReturnType<typeof spyOn>;
let warnSpy: ReturnType<typeof spyOn>;
beforeEach(() => {
  out = [];
  infoSpy = spyOn(log, "info").mockImplementation((m: string) => { out.push(String(m)); });
  errSpy = spyOn(log, "error").mockImplementation((m: string) => { out.push(String(m)); });
  warnSpy = spyOn(log, "warn").mockImplementation((m: string) => { out.push(String(m)); });
});
afterEach(() => { infoSpy.mockRestore(); errSpy.mockRestore(); warnSpy.mockRestore(); });

describe("meta migrate refuses colliding foreign-key names on one table", () => {
  for (const dialect of ["postgres", "sqlite", "d1"] as const) {
    test(`${dialect}: exits 1 naming both FKs and @constraintName, not as an unexpected error`, async () => {
      const root = await offlineProject(dialect);
      const code = await migrateCommand(
        ["--dry-run"],
        root,
        dialect === "d1" ? emptyD1Runner : undefined,
      );

      const text = out.join("\n");
      expect(code).toBe(1);
      expect(text).toContain("ERR_DUPLICATE_SQL_NAME");
      expect(text).toContain("pushes_org_id_fk");
      expect(text).toContain("fk_org");
      expect(text).toContain("fk_estate");
      expect(text).toContain("@constraintName");
      expect(text).not.toContain("unexpected error");
      expect(text).not.toContain('CREATE TABLE "pushes"');
    });

    test(`${dialect}: with @constraintName set, exits 0 and emits both FKs`, async () => {
      const root = await offlineProject(dialect, "pushes_org_estate_fk");
      const code = await migrateCommand(
        ["--dry-run"],
        root,
        dialect === "d1" ? emptyD1Runner : undefined,
      );

      const text = out.join("\n");
      expect(code).toBe(0);
      expect(text).toContain('REFERENCES "organisations" ("id")');
      expect(text).toContain('REFERENCES "estates" ("org_id", "id")');
    });
  }

  test("meta verify --dialect d1 refuses colliding foreign-key names cleanly (exit 1)", async () => {
    const root = await offlineProject("d1");
    const code = await verifyCommand(["--dialect", "d1"], root, emptyD1Runner);

    const text = out.join("\n");
    expect(code).toBe(1);
    expect(text).toContain("pushes_org_id_fk");
    expect(text).toContain("fk_org");
    expect(text).toContain("fk_estate");
    expect(text).toContain("@constraintName");
  });

  test("meta verify --db sqlite refuses colliding foreign-key names cleanly (exit 1)", async () => {
    const root = await offlineProject("sqlite");
    const dbPath = join(root, "dev.db");
    const code = await verifyCommand(["--dialect", "sqlite", "--db", `file:${dbPath}`], root);

    const text = out.join("\n");
    expect(code).toBe(1);
    expect(text).toContain("pushes_org_id_fk");
    expect(text).toContain("fk_org");
    expect(text).toContain("fk_estate");
    expect(text).toContain("@constraintName");
    expect(text).not.toContain("failed to introspect");
  });
});
