// `meta migrate` connects as the role granted `owner` on the database (round 2 design slice 6,
// part 2). Every subcommand that connects is refused, before it connects, when the address
// names another login or when the owner's password is nowhere to be found. Connecting as the
// owner against a real PostgreSQL is the persistence-conformance migration corpus's
// (`owner-*.yaml`, integration-tests).

import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { genCommand } from "../src/commands/gen.js";
import { migrateCommand } from "../src/commands/migrate.js";
import { run } from "../src/index.js";
import { log } from "../src/lib/log.js";

const dirs: string[] = [];
afterAll(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); });

const MODEL = JSON.stringify({
  "metadata.root": {
    package: "acme::fit",
    children: [
      {
        "system.software": {
          name: "Fit",
          children: [
            { "resource.rdb": { name: "db" } },
            { "role.service": { name: "migrator", children: [{ "grant.rdb": { "@resource": "db", "@access": "owner" } }] } },
            { "role.service": { name: "api", children: [{ "grant.rdb": { "@resource": "db", "@access": "readWrite" } }] } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Program",
          children: [
            { "source.rdb": { "@resource": "Fit.db", "@table": "programs" } },
            { "field.long": { name: "id" } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
          ],
        },
      },
    ],
  },
});

async function project(): Promise<string> {
  const root = await mkdtemp(join(process.env.DEV_SCRATCH ?? tmpdir(), "migrate-owner-"));
  dirs.push(root);
  await mkdir(join(root, "metaobjects"), { recursive: true });
  await writeFile(join(root, "metaobjects", "meta.fit.json"), MODEL, "utf8");
  return root;
}

/** Port 1 on the loopback: nothing listens, so a run that got as far as connecting would fail differently. */
const ADDRESS = "127.0.0.1:1/fit";

let errors: string[] = [];
const spy = spyOn(log, "error").mockImplementation((m: string) => { errors.push(m); });
afterEach(() => { errors = []; });
afterAll(() => spy.mockRestore());

const SUBCOMMANDS: ReadonlyArray<readonly string[]> = [
  ["apply-pending"],
  ["status"],
  ["--from-db"],
  ["--apply"],
  ["baseline", "--from-db"],
];

describe("meta migrate runs as the owner", () => {
  for (const sub of SUBCOMMANDS) {
    test(`${sub.join(" ")}: a non-owner login is refused before connecting`, async () => {
      const root = await project();
      const rc = await migrateCommand([...sub, "--db", `postgres://fit_api:secret@${ADDRESS}`], root);
      expect(rc).toBe(2);
      const said = errors.join("\n");
      expect(said).toContain("ERR_MIGRATE_NOT_OWNER");
      expect(said).toContain(`"fit_api"`);
      expect(said).toContain(`"fit_migrator"`);
    });
  }

  test("an administrator's login is refused too: migrations run as the owner, never above it", async () => {
    const root = await project();
    expect(await migrateCommand(["apply-pending", "--db", `postgres://postgres:admin@${ADDRESS}`], root)).toBe(2);
    expect(errors.join("\n")).toContain("ERR_MIGRATE_NOT_OWNER");
  });

  test("no login and no password variable is refused, naming the variable", async () => {
    const root = await project();
    const saved = process.env.FIT_MIGRATOR_DB_PASSWORD;
    delete process.env.FIT_MIGRATOR_DB_PASSWORD;
    try {
      expect(await migrateCommand(["apply-pending", "--db", `postgres://${ADDRESS}`], root)).toBe(2);
    } finally {
      if (saved !== undefined) process.env.FIT_MIGRATOR_DB_PASSWORD = saved;
    }
    const said = errors.join("\n");
    expect(said).toContain("ERR_MIGRATE_OWNER_PASSWORD_UNSET");
    expect(said).toContain("FIT_MIGRATOR_DB_PASSWORD");
  });

  test("with the owner's login it goes on to connect, as the owner", async () => {
    const root = await project();
    const rc = await migrateCommand(["apply-pending", "--db", `postgres://fit_migrator:secret@${ADDRESS}`], root);
    expect(rc).toBe(2); // nothing listens on port 1
    const said = errors.join("\n");
    expect(said).not.toContain("ERR_MIGRATE_NOT_OWNER");
    expect(said).toContain(`connecting as "fit_migrator"`);
  });
});

const BROKEN_SUBTYPE_MODEL = JSON.stringify({
  "metadata.root": {
    package: "acme::widgets",
    children: [
      {
        "object.entity": {
          name: "Widget",
          children: [
            { "field.nonexistent": { name: "id" } },
          ],
        },
      },
    ],
  },
});

async function brokenProject(content: string): Promise<string> {
  const root = await mkdtemp(join(process.env.DEV_SCRATCH ?? tmpdir(), "migrate-unreadable-"));
  dirs.push(root);
  await mkdir(join(root, "metaobjects"), { recursive: true });
  await writeFile(join(root, "metaobjects.config.ts"), "export default { generators: [] };\n", "utf8");
  await writeFile(join(root, "metaobjects", "meta.widget.json"), content, "utf8");
  return root;
}

const UNREADABLE_SUBCOMMANDS: ReadonlyArray<readonly string[]> = [
  ["baseline", "--from-db", "--dialect", "postgres"],
  ["baseline", "--dialect", "postgres"],
  ["--from-db"],
  ["--apply"],
  ["apply-pending"],
  ["status"],
  ["--rollback", "0001"],
];

describe("meta migrate on an unreadable model with a Postgres address (no database needed)", () => {
  for (const sub of UNREADABLE_SUBCOMMANDS) {
    test(`${sub.join(" ")}: reports the model's own error like meta gen, never blaming database ownership`, async () => {
      const root = await brokenProject(BROKEN_SUBTYPE_MODEL);

      const genRc = await genCommand([], root);
      const genErrors = [...errors];
      expect(genRc).toBe(1);
      expect(genErrors.join("\n")).toContain("ERR_UNKNOWN_SUBTYPE");
      errors = [];

      const migrateRc = await migrateCommand([...sub, "--db", `postgres://${ADDRESS}`], root);
      expect(migrateRc).toBe(genRc);
      expect(errors).toEqual(genErrors);
      expect(errors.join("\n")).not.toContain("cannot tell which role owns the database");
    });
  }

  test("CLI entrypoint: baseline --from-db matches meta gen on malformed JSON without a database", async () => {
    const root = await brokenProject("{ not json");

    const genRc = await run(["gen", "--cwd", root]);
    const genErrors = [...errors];
    expect(genRc).toBe(1);
    expect(genErrors.join("\n")).toContain("ERR_MALFORMED_JSON");
    errors = [];

    const baselineRc = await run([
      "migrate", "baseline", "--from-db", "--dialect", "postgres",
      "--db", `postgres://${ADDRESS}`, "--cwd", root,
    ]);
    expect(baselineRc).toBe(genRc);
    expect(errors).toEqual(genErrors);
    expect(errors.join("\n")).not.toContain("cannot tell which role owns the database");
  });
});
