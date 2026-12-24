/**
 * `meta verify` — the keys that tie a tenant's rows to one database (ADR-0072 section 4): a sequence
 * primary key, and a secondary key without the owner field unless `verify.tenancy.globalKeys` lists it.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot, type TenancySettings } from "@metaobjectsdev/metadata";
import { verifyCommand } from "../src/commands/verify.js";
import {
  WARN_TENANT_GLOBAL_KEY,
  WARN_TENANT_GLOBAL_KEY_UNKNOWN,
  WARN_TENANT_SEQUENCE_KEY,
  scanForTenancy,
} from "../src/lib/tenancy-advisory.js";

const TENANCY: TenancySettings = { tenant: "acme::Org", shared: ["acme::Country"], ownedBy: {}, sharedDefaults: ["acme::Role"] };

const entity = (name: string, generation: string, ...children: unknown[]) => ({
  "object.entity": {
    name,
    children: [
      { "source.rdb": { "@table": `${name.toLowerCase()}s` } },
      { "field.uuid": { name: "id" } },
      { "field.string": { name: "name", "@maxLength": 40 } },
      { "identity.primary": { name: "pk", "@fields": "id", "@generation": generation } },
      ...children,
    ],
  },
});
const owner = (required: boolean) => [
  { "field.uuid": { name: "orgId", ...(required ? { "@required": true } : {}) } },
  { "identity.reference": { name: "fkOrg", "@fields": "orgId", "@references": "Org" } },
];
const key = (name: string, ...fields: string[]) => ({ "identity.secondary": { name, "@fields": fields } });

const MODEL = {
  "metadata.root": {
    package: "acme",
    children: [
      entity("Org", "increment", key("byName", "name")),
      entity("Country", "increment", key("byName", "name")),
      entity("User", "uuid", ...owner(true), key("byEmail", "name"), key("byOrgName", "orgId", "name")),
      entity("Ticket", "increment", ...owner(true)),
      entity("Role", "uuid", ...owner(false), key("byName", "name")),
    ],
  },
};

async function load(tenancy: TenancySettings | undefined): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(JSON.stringify(MODEL), { id: "meta.json" })]);
  expect(errors).toEqual([]);
  root.tenancy = tenancy;
  return root;
}
const rows = (found: ReturnType<typeof scanForTenancy>) => found.map((f) => `${f.rule} ${f.construct}`).sort();

describe("the scan", () => {
  test("a tenant's sequence key and its keys without the owner; never the tenant's or a shared object's", async () => {
    expect(rows(scanForTenancy(await load(TENANCY)))).toEqual([
      `${WARN_TENANT_GLOBAL_KEY} acme::Role.byName`,
      `${WARN_TENANT_GLOBAL_KEY} acme::User.byEmail`,
      `${WARN_TENANT_SEQUENCE_KEY} acme::Ticket`,
    ]);
  });

  test("a listed key is silent, and an entry that names no key is reported", async () => {
    expect(rows(scanForTenancy(await load(TENANCY), { globalKeys: ["acme::User.byEmail", "acme::Role.byName", "acme::User.byPhone"] }))).toEqual([
      `${WARN_TENANT_GLOBAL_KEY_UNKNOWN} acme::User.byPhone`,
      `${WARN_TENANT_SEQUENCE_KEY} acme::Ticket`,
    ]);
  });

  test("no tenancy, no finding", async () => {
    expect(scanForTenancy(await load(undefined), { globalKeys: ["acme::User.byPhone"] })).toEqual([]);
  });
});

describe("meta verify", () => {
  const dirs: string[] = [];
  afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

  test("prints the findings, reads the list from the config, and exits 0", async () => {
    const dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "verify-tenancy-"));
    dirs.push(dir);
    mkdirSync(join(dir, "metaobjects"));
    mkdirSync(join(dir, ".metaobjects"));
    writeFileSync(join(dir, "metaobjects", "meta.acme.json"), JSON.stringify(MODEL));
    writeFileSync(join(dir, ".metaobjects", "config.json"), JSON.stringify({
      schema_version: 1, tenancy: TENANCY, verify: { tenancy: { globalKeys: ["acme::User.byEmail"] } },
    }));
    const out: string[] = [];
    const log = console.log;
    const error = console.error;
    const write = process.stdout.write;
    console.log = console.error = (...a: unknown[]) => { out.push(a.join(" ")); };
    process.stdout.write = ((s: string) => { out.push(s); return true; }) as typeof process.stdout.write;
    let exit: number;
    try {
      exit = await verifyCommand([], dir);
    } finally {
      console.log = log;
      console.error = error;
      process.stdout.write = write;
    }
    const text = out.join("\n");
    expect(exit).toBe(0);
    expect(text).toContain(`${WARN_TENANT_SEQUENCE_KEY}: the rows of acme::Ticket`);
    expect(text).toContain(`${WARN_TENANT_GLOBAL_KEY}: acme::Role.byName`);
    expect(text).not.toContain("acme::User.byEmail is unique");
  }, 60_000);
});
