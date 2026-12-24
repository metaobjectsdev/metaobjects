// Tenant scoping mechanics (ADR-0072): where the tenant comes from, the conditions a read and a
// write carry, and the refusals.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { integer, sqliteTable, sqliteView, text } from "drizzle-orm/sqlite-core";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkReference, emitTenantWrite, inReadScope, keyCondition, listRows, m2mRelated, optionalTenant, readOne, readOnlyGet, readOnlyList,
  readThroughView, refuseBuiltIn, requireTenant, scoped, stampTenant, tenantContext, tenantOrBuiltInScope, tenantScope,
} from "../src/service/index.js";

const roles = sqliteTable("roles", {
  id: integer("id").primaryKey(),
  orgId: integer("org_id"),
  name: text("name").notNull(),
});
const grants = sqliteTable("grants", {
  id: integer("id").primaryKey(),
  orgId: integer("org_id").notNull(),
  fromId: integer("from_id").notNull(),
  toId: integer("to_id").notNull(),
});
const rolesView = sqliteView("v_roles", { id: integer("id"), orgId: integer("org_id"), name: text("name") }).existing();
const bareView = sqliteView("v_roles", {}).existing();
const allowlist = { name: { ops: ["eq", "like"], kind: "string", leadingWildcard: false } } as never;
const sortAllowlist = { name: true } as never;
const spec = { filterAllowlist: allowlist, sortAllowlist, dialect: "sqlite" as const };

let dir: string;
let client: Client;
let db: ReturnType<typeof drizzle>;

beforeAll(async () => {
  dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "runtime-ts-tenant-"));
  client = createClient({ url: `file:${join(dir, "tenant.db")}` });
  db = drizzle(client);
  await client.execute("CREATE TABLE roles (id INTEGER PRIMARY KEY, org_id INTEGER, name TEXT NOT NULL)");
  await client.execute("CREATE TABLE grants (id INTEGER PRIMARY KEY, org_id INTEGER NOT NULL, from_id INTEGER NOT NULL, to_id INTEGER NOT NULL)");
  await client.execute("CREATE VIEW v_roles AS SELECT id, org_id, name FROM roles");
});
afterAll(() => {
  client.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  await client.execute("DELETE FROM roles");
  await client.execute("DELETE FROM grants");
  await db.insert(roles).values([
    { id: 1, orgId: null, name: "admin" },
    { id: 2, orgId: 10, name: "mine" },
    { id: 3, orgId: 20, name: "theirs" },
  ]);
});

const refusal = async (fn: () => unknown) => {
  const r = await inReadScope(db, undefined, async () => fn());
  return r.ok ? "ok" : [r.status, r.error.error];
};
const ids = (rows: readonly Record<string, unknown>[]) => rows.map((r) => r["id"]);

describe("the tenant of the actor", () => {
  const tenantOf = (a: { org?: number | string }) => a.org;

  test("no actor is 401 and no tenant is 403", async () => {
    expect(await refusal(() => requireTenant(tenantOf, undefined))).toEqual([401, "unauthenticated"]);
    expect(await refusal(() => requireTenant(tenantOf, {}))).toEqual([403, "forbidden"]);
    expect(await requireTenant(tenantOf, { org: 10 })).toBe(10);
    expect(await requireTenant(async () => "x", {})).toBe("x");
  });

  test("a value that is no key is no tenant", async () => {
    expect(await refusal(() => requireTenant(tenantOf, { org: "" }))).toEqual([403, "forbidden"]);
    expect(await refusal(() => requireTenant(tenantOf, { org: Number.NaN }))).toEqual([403, "forbidden"]);
    expect(await refusal(() => tenantScope(roles, "orgId", "1 or 1"))).toEqual([403, "forbidden"]);
  });

  test("an operation on no tenant's rows runs without one", async () => {
    expect(await optionalTenant(tenantOf, undefined)).toBeUndefined();
    expect(await optionalTenant(tenantOf, {})).toBeUndefined();
    expect(await optionalTenant(tenantOf, { org: 10 })).toBe(10);
  });

  test("a scope with no tenant or no owner column throws instead of dropping the term", () => {
    expect(() => tenantScope(roles, "orgId", undefined as never)).toThrow("no tenant");
    expect(() => tenantScope(roles, "nope", 10)).toThrow('owner field "nope"');
  });
});

describe("reads", () => {
  test("a keyed read answers the tenant's row and no other", async () => {
    const get = (id: number) => readOne(db, roles, scoped(keyCondition(roles, "id", id), undefined, tenantScope(roles, "orgId", 10)));
    expect((await get(2))?.["name"]).toBe("mine");
    expect(await get(3)).toBeUndefined();
    expect(await get(1)).toBeUndefined();
  });

  test("a list and its total stay in the tenant when the caller sends an or", async () => {
    const query = { filter: { or: [{ name: { eq: "mine" } }, { name: { eq: "theirs" } }] }, withCount: "1" };
    const own = await listRows(db, roles, query, { ...spec, scope: tenantScope(roles, "orgId", 10) });
    expect([ids(own.rows), own.total]).toEqual([[2], 1]);
    const shared = await listRows(db, roles, { withCount: "1" }, { ...spec, scope: tenantOrBuiltInScope(roles, "orgId", 10) });
    expect([ids(shared.rows), shared.total]).toEqual([[1, 2], 2]);
  });

  test("a read-only list, its total and its row by key carry the scope", async () => {
    const scope = tenantScope(rolesView, "orgId", 10);
    const page = await readOnlyList(db, rolesView, { withCount: "1" }, { ...spec, scope });
    expect([ids(page.rows), page.total]).toEqual([[2], 1]);
    expect(await readOnlyGet(db, rolesView, 3, { dialect: "sqlite", scope })).toBeUndefined();
    expect((await readOnlyGet(db, rolesView, 2, { dialect: "sqlite", scope }))?.["name"]).toBe("mine");
  });

  test("a view declared with no columns is never read within a scope", async () => {
    const scope = tenantScope(roles, "orgId", 10);
    await expect(readOnlyList(db, bareView, {}, { ...spec, scope })).rejects.toThrow("no columns");
    await expect(readOnlyGet(db, bareView, 2, { dialect: "sqlite", scope })).rejects.toThrow("no columns");
  });

  test("a traversal carries the scope on the junction and on the target", async () => {
    await db.insert(grants).values([
      { id: 1, orgId: 10, fromId: 1, toId: 2 },
      { id: 2, orgId: 10, fromId: 1, toId: 3 },
      { id: 3, orgId: 20, fromId: 1, toId: 1 },
    ]);
    const m2m = { junctionTable: grants, targetTable: roles, sourceColumn: "from_id", targetColumn: "to_id", symmetric: false };
    const junction = tenantScope(grants, "orgId", 10);
    const target = tenantOrBuiltInScope(roles, "orgId", 10);
    expect(ids(await m2mRelated(db, m2m, 1))).toEqual([1, 2, 3]);
    expect(ids(await m2mRelated(db, m2m, 1, { junction }))).toEqual([2, 3]);
    expect(ids(await m2mRelated(db, m2m, 1, { target }))).toEqual([1, 2]);
    expect(ids(await m2mRelated(db, m2m, 1, { junction, target }))).toEqual([2]);
  });

  test("a write's read-back through a view carries the scope", async () => {
    const written = { id: 3, name: "written" };
    expect((await readThroughView(db, rolesView, "id", written))["name"]).toBe("theirs");
    expect(await readThroughView(db, rolesView, "id", written, tenantScope(rolesView, "orgId", 10))).toBe(written);
  });
});

describe("writes", () => {
  test("the stamp replaces whatever a body put there", () => {
    const values: Record<string, unknown> = { orgId: 20, name: "x" };
    stampTenant(values, roles, "orgId", "10");
    expect(values["orgId"]).toBe(10);
  });

  test("a built-in row is refused and a tenant's own is not", async () => {
    expect(await refusal(() => refuseBuiltIn({ orgId: null }, "orgId"))).toEqual([403, "forbidden"]);
    expect(await refusal(() => refuseBuiltIn({ orgId: 10 }, "orgId"))).toBe("ok");
  });

  test("a reference to another tenant's row answers what a reference to no row answers", async () => {
    const ref = { table: roles, fields: [["roleId", "id"]] as const, scope: tenantOrBuiltInScope(roles, "orgId", 10) };
    const check = async (values: Record<string, unknown>) => {
      const r = await inReadScope(db, undefined, (tx) => checkReference(tx, values, ref));
      return r.ok ? "ok" : [r.status, r.error];
    };
    const miss = [409, { error: "constraint_violation", constraint: "foreign_key" }];
    expect(await check({ roleId: 3 })).toEqual(miss);
    expect(await check({ roleId: 99 })).toEqual(miss);
    expect(await check({ roleId: 1 })).toBe("ok");
    expect(await check({ roleId: 2 })).toBe("ok");
    expect(await check({ roleId: null })).toBe("ok");
    expect(await check({})).toBe("ok");
  });

  test("a reference of several fields is completed from the row the write changes", async () => {
    const ref = { table: roles, fields: [["roleId", "id"], ["roleName", "name"]] as const, scope: tenantScope(roles, "orgId", 10) };
    const run = (values: Record<string, unknown>, current: Record<string, unknown>) => refusal(() => checkReference(db, values, ref, current));
    expect(await run({ roleId: 2 }, { roleId: 5, roleName: "mine" })).toBe("ok");
    expect(await run({ roleId: 2 }, { roleId: 5, roleName: "theirs" })).toEqual([409, "constraint_violation"]);
  });
});

test("hooks, bodies and the event hook receive the tenant", async () => {
  expect(tenantContext("tx", "me", 10)).toMatchObject({ tx: "tx", actor: "me", tenant: 10 });
  const seen: unknown[] = [];
  const event = { kind: "command", operation: "op", entity: undefined, key: undefined, actor: "me", at: new Date() } as const;
  await emitTenantWrite({ onWrite: (_e, ctx) => void seen.push(ctx.tenant) }, event, "tx", 10);
  await emitTenantWrite(undefined, event, "tx", 10);
  expect(seen).toEqual([10]);
});
