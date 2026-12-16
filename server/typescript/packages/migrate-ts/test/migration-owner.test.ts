// Migrations run as the role granted `owner` on the database (round 2 design slice 6, part 2).
// The model says which role; the address and the environment say how to log in as it.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import {
  ERR_MIGRATE_NOT_OWNER,
  ERR_MIGRATE_OWNER_AMBIGUOUS,
  ERR_MIGRATE_OWNER_PASSWORD_UNSET,
  ERR_MIGRATE_RESOURCES_MIXED,
  isMigrationOwnerError,
  migrationOwner,
  ownerConnectionUrl,
  type MigrationOwner,
} from "../src/owner.js";

const FIXTURES = join(import.meta.dir, "../../../../../fixtures/conformance");

async function loadFixture(name: string): Promise<MetaRoot> {
  const result = await MetaDataLoader.fromDirectory(join(FIXTURES, name, "input"));
  if (result.errors.length > 0) throw new Error(result.errors.map((e) => e.message).join("\n"));
  return result.root as MetaRoot;
}

async function load(children: unknown[]): Promise<MetaRoot> {
  const result = await MetaDataLoader.fromString(JSON.stringify({ "metadata.root": { package: "acme::fit", children } }), "json");
  if (result.errors.length > 0) throw new Error(result.errors.map((e) => e.message).join("\n"));
  return result.root as MetaRoot;
}

const role = (name: string, grants: Record<string, unknown>[]) => ({
  "role.service": { name, children: grants.map((g) => ({ "grant.rdb": g })) },
});
const entity = (name: string, source: Record<string, unknown>) => ({
  "object.entity": {
    name,
    children: [
      { "source.rdb": source },
      { "field.long": { name: "id" } },
      { "identity.primary": { name: "pk", "@fields": ["id"] } },
    ],
  },
});
const system = (children: unknown[]) => ({ "system.software": { name: "Fit", children } });

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (isMigrationOwnerError(err)) return err.code;
    throw err;
  }
  return undefined;
}

describe("migrationOwner", () => {
  test("the role granted owner on the resource the sources name, with its login and password variable", async () => {
    const owner = migrationOwner(await loadFixture("systems-grants-and-sources"));
    expect(owner?.role.name).toBe("migrator");
    expect(owner?.resource.name).toBe("db");
    expect(owner?.login).toBe("parcels_migrator");
    expect(owner?.passwordVariable).toBe("PARCELS_MIGRATOR_DB_PASSWORD");
  });

  test("a model whose sources name no resource has no owner (today's behaviour)", async () => {
    const root = await load([
      system([{ "resource.rdb": { name: "db" } }, role("migrator", [{ "@resource": "db", "@access": "owner" }])]),
      entity("Program", { "@table": "programs" }),
    ]);
    expect(migrationOwner(root)).toBeUndefined();
  });

  test("a resource that grants owner to nobody has no owner", async () => {
    const root = await load([
      system([{ "resource.rdb": { name: "db" } }, role("api", [{ "@resource": "db", "@access": "readWrite" }])]),
      entity("Program", { "@resource": "Fit.db", "@table": "programs" }),
    ]);
    expect(migrationOwner(root)).toBeUndefined();
  });

  test("a schema owner counts only for the schemas the run migrates", async () => {
    const root = await load([
      system([
        { "resource.rdb": { name: "db", "@schemas": ["app", "reporting"] } },
        role("migrator", [{ "@resource": "db", "@schema": "app", "@access": "owner" }]),
        role("reporter", [{ "@resource": "db", "@schema": "reporting", "@access": "owner" }]),
      ]),
      entity("Program", { "@resource": "Fit.db", "@schema": "app", "@table": "programs" }),
    ]);
    expect(migrationOwner(root)?.login).toBe("fit_migrator");
  });

  test("two roles owning what the run migrates are refused", async () => {
    const root = await load([
      system([
        { "resource.rdb": { name: "db", "@schemas": ["app", "reporting"] } },
        role("migrator", [{ "@resource": "db", "@schema": "app", "@access": "owner" }]),
        role("reporter", [{ "@resource": "db", "@schema": "reporting", "@access": "owner" }]),
      ]),
      entity("Program", { "@resource": "Fit.db", "@schema": "app", "@table": "programs" }),
      entity("Summary", { "@resource": "Fit.db", "@schema": "reporting", "@table": "summaries" }),
    ]);
    expect(codeOf(() => migrationOwner(root))).toBe(ERR_MIGRATE_OWNER_AMBIGUOUS);
    // migrate.scope narrows the run to one owner's schema.
    expect(migrationOwner(root, { governs: (fqn) => fqn.endsWith("Program") })?.login).toBe("fit_migrator");
  });

  test("objects in two databases are refused", async () => {
    const root = await load([
      system([
        { "resource.rdb": { name: "db" } },
        { "resource.rdb": { name: "archive" } },
        role("migrator", [{ "@resource": "db", "@access": "owner" }, { "@resource": "archive", "@access": "owner" }]),
      ]),
      entity("Program", { "@resource": "Fit.db", "@table": "programs" }),
      entity("OldProgram", { "@resource": "Fit.archive", "@table": "old_programs" }),
    ]);
    expect(codeOf(() => migrationOwner(root))).toBe(ERR_MIGRATE_RESOURCES_MIXED);
  });

  test("objects in two databases that grant owner to nobody have no owner and are not refused", async () => {
    const root = await load([
      system([
        { "resource.rdb": { name: "db" } },
        { "resource.rdb": { name: "archive" } },
        role("api", [{ "@resource": "db", "@access": "readWrite" }, { "@resource": "archive", "@access": "readWrite" }]),
      ]),
      entity("Program", { "@resource": "Fit.db", "@table": "programs" }),
      entity("OldProgram", { "@resource": "Fit.archive", "@table": "old_programs" }),
    ]);
    expect(migrationOwner(root)).toBeUndefined();
  });

  test("objects in two databases where only one grants owner are refused", async () => {
    const root = await load([
      system([
        { "resource.rdb": { name: "db" } },
        { "resource.rdb": { name: "archive" } },
        role("migrator", [{ "@resource": "db", "@access": "owner" }, { "@resource": "archive", "@access": "readWrite" }]),
      ]),
      entity("Program", { "@resource": "Fit.db", "@table": "programs" }),
      entity("OldProgram", { "@resource": "Fit.archive", "@table": "old_programs" }),
    ]);
    expect(codeOf(() => migrationOwner(root))).toBe(ERR_MIGRATE_RESOURCES_MIXED);
  });
});

describe("ownerConnectionUrl", () => {
  let owner: MigrationOwner;
  test("setup", async () => {
    owner = migrationOwner(await loadFixture("systems-grants-and-sources"))!;
  });

  test("an address with no login gets the owner's, with the password from the environment", () => {
    const url = ownerConnectionUrl("postgres://db.example:5432/parcels", owner, { PARCELS_MIGRATOR_DB_PASSWORD: "p@ss:w%rd" });
    const u = new URL(url);
    expect(u.username).toBe("parcels_migrator");
    expect(decodeURIComponent(u.password)).toBe("p@ss:w%rd");
    expect(u.host).toBe("db.example:5432");
    expect(u.pathname).toBe("/parcels");
  });

  test("an address that names the owner's login is used as given", () => {
    const given = "postgres://parcels_migrator:secret@db.example/parcels";
    expect(ownerConnectionUrl(given, owner, {})).toBe(given);
  });

  test("an address that names another login is refused", () => {
    expect(codeOf(() => ownerConnectionUrl("postgres://parcels_api:secret@db.example/parcels", owner, {}))).toBe(ERR_MIGRATE_NOT_OWNER);
    expect(codeOf(() => ownerConnectionUrl("postgres://postgres:admin@db.example/parcels", owner, {}))).toBe(ERR_MIGRATE_NOT_OWNER);
  });

  test("no login and no password variable is refused, naming the variable", () => {
    let message = "";
    try {
      ownerConnectionUrl("postgres://db.example/parcels", owner, {});
    } catch (err) {
      if (!isMigrationOwnerError(err)) throw err;
      expect(err.code).toBe(ERR_MIGRATE_OWNER_PASSWORD_UNSET);
      message = err.message;
    }
    expect(message).toContain("PARCELS_MIGRATOR_DB_PASSWORD");
  });
});
