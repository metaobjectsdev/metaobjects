/**
 * `meta verify --uuid-values` — the read-only pre-upgrade scan of stored `field.uuid` values.
 *
 * 1.3.0 refuses a create or update whose `field.uuid` value is not the 8-4-4-4-12 shape. SQLite
 * and D1 store a uuid as text and accepted anything, so a database can already hold ids such as
 * "mbr1" that no client can write again after the upgrade. The scan lists them, per column, and
 * exits 1; it never writes. On Postgres a native uuid column is reported as guaranteed, not read.
 */
import { describe, test, expect, afterAll } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, mkdir, writeFile, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { runGen } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import { verifyCommand } from "../src/commands/verify.js";
import { defineConfig } from "../src/index.js";
import { scanUuidPlaces, uuidPlacesOf, uuidValuesReport, uuidVerdict, type UuidPlace } from "../src/lib/uuid-values-check.js";
import { parseVerifyArgs } from "../src/lib/args.js";
import { loadMemory } from "@metaobjectsdev/sdk";
import { buildExpectedSchema } from "@metaobjectsdev/migrate-ts";

const dirs: string[] = [];
afterAll(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); });

const CANONICAL_A = "3f2b8c1e-9d4a-4b7e-8c21-5a6f0e9d1b23";
const CANONICAL_B = "00000000-0000-0000-0000-000000000001";

/** Claim keeps a value object `meta` and a list of them, `history`, in JSON columns. */
const VO_MODEL = { "metadata.root": { package: "acme", children: [
  { "object.value": { name: "Owner", children: [
    { "field.uuid": { name: "ownerId" } },
  ] } },
  { "object.value": { name: "ClaimMeta", children: [
    { "field.uuid": { name: "memberId" } },
    { "field.uuid": { name: "tagIds", isArray: true } },
    { "field.string": { name: "note" } },
    { "field.object": { name: "owner", "@objectRef": "Owner" } },
  ] } },
  { "object.entity": { name: "Claim", children: [
    { "source.rdb": { "@table": "claims" } },
    { "field.uuid": { name: "id" } },
    { "field.object": { name: "meta", "@objectRef": "ClaimMeta" } },
    { "field.object": { name: "history", "@objectRef": "ClaimMeta", "@storage": "jsonb", isArray: true } },
    { "identity.primary": { name: "pk", "@fields": ["id"] } },
  ] } },
] } };

/** Member (uuid key), Claim (uuid key, uuid FK, uuid list, a string column the scan must ignore). */
const MODEL = { "metadata.root": { package: "acme", children: [
  { "object.entity": { name: "Member", children: [
    { "source.rdb": { "@table": "members" } },
    { "field.uuid": { name: "id" } },
    { "field.string": { name: "name" } },
    { "identity.primary": { name: "pk", "@fields": ["id"] } },
  ] } },
  { "object.entity": { name: "Claim", children: [
    { "source.rdb": { "@table": "claims" } },
    { "field.uuid": { name: "id" } },
    { "field.uuid": { name: "memberId" } },
    { "field.uuid": { name: "witnessIds", isArray: true } },
    { "field.string": { name: "legacyRef", "@dbColumnType": "uuid" } },
    { "identity.primary": { name: "pk", "@fields": ["id"] } },
    { "identity.reference": { name: "ref_member", "@fields": ["memberId"], "@references": "Member" } },
  ] } },
] } };

async function project(model: unknown = MODEL, config: unknown = { schema_version: 1 }): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "verify-uuid-values-"));
  dirs.push(root);
  await mkdir(join(root, "metaobjects"), { recursive: true });
  await writeFile(join(root, "metaobjects", "meta.acme.json"), JSON.stringify(model), "utf8");
  await mkdir(join(root, ".metaobjects"), { recursive: true });
  await writeFile(join(root, ".metaobjects", "config.json"), JSON.stringify(config), "utf8");
  return root;
}

/** A SQLite file shaped like the model's tables, holding the given rows. */
function sqliteDb(path: string, members: string[], claims: [string, string, string | null, string | null][]): void {
  const db = new Database(path);
  db.run("CREATE TABLE members (id TEXT PRIMARY KEY, name TEXT)");
  db.run("CREATE TABLE claims (id TEXT PRIMARY KEY, member_id TEXT, witness_ids TEXT, legacy_ref TEXT)");
  for (const id of members) db.run("INSERT INTO members (id, name) VALUES (?, 'x')", [id]);
  for (const row of claims) db.run("INSERT INTO claims (id, member_id, witness_ids, legacy_ref) VALUES (?, ?, ?, ?)", row);
  db.close();
}

async function capture(fn: () => Promise<number>): Promise<{ code: number; out: string; stdout: string }> {
  const lines: string[] = [];
  const stdout: string[] = [];
  const log = console.log;
  const err = console.error;
  const write = process.stdout.write.bind(process.stdout);
  console.log = (...a: unknown[]) => { const s = a.map(String).join(" "); lines.push(s); stdout.push(s); };
  console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  process.stdout.write = ((chunk: string | Uint8Array) => { stdout.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    const code = await fn();
    return { code, out: lines.join("\n"), stdout: stdout.join("") };
  } finally {
    console.log = log;
    console.error = err;
    process.stdout.write = write;
  }
}

/**
 * Every place a uuid can sit: map values, flattened members (scalar, object, map), a flattened
 * value object on a TPH subtype (stored as one JSON column), a map of uuids (no check), an
 * `@unmanaged` table.
 */
const KITCHEN = { "metadata.root": { package: "acme", children: [
  { "object.value": { name: "Geo", children: [{ "field.uuid": { name: "regionId" } }, { "field.string": { name: "label" } }] } },
  { "object.value": { name: "Tag", children: [{ "field.uuid": { name: "tagId" } }, { "field.uuid": { name: "aliasIds", isArray: true } }] } },
  { "object.value": { name: "Address", children: [
    { "field.uuid": { name: "placeId" } },
    { "field.uuid": { name: "altIds", isArray: true } },
    { "field.object": { name: "geo", "@objectRef": "Geo" } },
    { "field.map": { name: "tags", "@objectRef": "Tag" } },
  ] } },
  { "object.value": { name: "ClaimMeta", children: [
    { "field.uuid": { name: "memberId" } },
    { "field.uuid": { name: "tagIds", isArray: true } },
    { "field.string": { name: "note" } },
    { "field.object": { name: "geo", "@objectRef": "Geo" } },
    { "field.object": { name: "stops", "@objectRef": "Geo", isArray: true } },
    { "field.map": { name: "byKey", "@objectRef": "Tag" } },
  ] } },
  { "object.entity": { name: "Member", children: [
    { "source.rdb": { "@table": "members" } },
    { "field.uuid": { name: "id" } },
    { "field.string": { name: "name" } },
    { "identity.primary": { name: "pk", "@fields": ["id"] } },
  ] } },
  { "object.entity": { name: "Claim", children: [
    { "source.rdb": { "@table": "claims" } },
    { "field.uuid": { name: "id" } },
    { "field.uuid": { name: "memberId" } },
    { "field.uuid": { name: "witnessIds", isArray: true } },
    { "field.string": { name: "legacyRef", "@dbColumnType": "uuid" } },
    { "field.object": { name: "meta", "@objectRef": "ClaimMeta" } },
    { "field.object": { name: "history", "@objectRef": "ClaimMeta", "@storage": "jsonb", isArray: true } },
    { "field.map": { name: "byRegion", "@objectRef": "Geo" } },
    { "field.map": { name: "plainMap", "@valueType": "uuid" } },
    { "field.object": { name: "home", "@objectRef": "Address", "@storage": "flattened" } },
    { "identity.primary": { name: "pk", "@fields": ["id"] } },
    { "identity.reference": { name: "ref_member", "@fields": ["memberId"], "@references": "Member" } },
  ] } },
  { "object.entity": { name: "Party", "@discriminator": "kind", children: [
    { "source.rdb": { "@table": "parties" } },
    { "field.uuid": { name: "id" } },
    { "field.string": { name: "kind" } },
    { "identity.primary": { name: "pk", "@fields": ["id"] } },
  ] } },
  { "object.entity": { name: "Person", extends: "Party", "@discriminatorValue": "person", children: [
    { "field.uuid": { name: "householdId" } },
    { "field.object": { name: "work", "@objectRef": "Address", "@storage": "flattened" } },
  ] } },
  { "object.entity": { name: "Legacy", children: [
    { "source.rdb": { "@table": "legacy_things", "@unmanaged": true } },
    { "field.uuid": { name: "id" } },
    { "field.uuid": { name: "ownerId" } },
    { "identity.primary": { name: "pk", "@fields": ["id"] } },
  ] } },
] } };

/** A place as `table.column $path Labels`, for comparing enumerations. */
const placeKey = (p: UuidPlace): string =>
  `${p.table}.${p.column}${p.steps.length > 0 ? ` $${p.steps.map((s) => (s.kind === "member" ? `.${s.key}` : s.kind === "elements" ? "[*]" : ".*")).join("")}` : ""} ${p.labels.join(",")}` +
  `${p.unmanaged ? " @unmanaged" : ""}${p.rows !== undefined ? ` [${p.rows.column} ${p.rows.exclude ? "not in" : "in"} ${p.rows.values.join(",")}]` : ""}`;

describe("meta verify --uuid-values — which places it reads", () => {
  test("every field.uuid column: keys, foreign keys and lists; never a field.string, even one stored as uuid", async () => {
    const loaded = await loadMemory(await project());
    expect(uuidPlacesOf(loaded).map(placeKey).sort()).toEqual([
      "claims.id Claim.id",
      "claims.member_id Claim.memberId",
      "claims.witness_ids $[*] Claim.witnessIds",
      "members.id Member.id",
    ]);
  });

  test("a TPH subtype's uuid field is read in its base's table, and an inherited one where the extender stores it", async () => {
    const root = await project({ "metadata.root": { package: "acme", children: [
      { "object.entity": { name: "Keyed", abstract: true, children: [
        { "field.uuid": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"] } },
      ] } },
      { "object.entity": { name: "Party", extends: "Keyed", "@discriminator": "kind", children: [
        { "source.rdb": { "@table": "parties" } },
        { "field.string": { name: "kind" } },
      ] } },
      { "object.entity": { name: "Person", extends: "Party", "@discriminatorValue": "person", children: [
        { "field.uuid": { name: "householdId" } },
      ] } },
    ] } });
    expect(uuidPlacesOf(await loadMemory(root)).map(placeKey).sort()).toEqual([
      "parties.household_id Person.householdId",
      "parties.id Party.id",
    ]);
  });

  test("a field.uuid member of a value object stored as JSON is read inside its column, nested and in lists", async () => {
    const loaded = await loadMemory(await project(VO_MODEL));
    expect(uuidPlacesOf(loaded).map(placeKey).sort()).toEqual([
      "claims.history $[*].memberId Claim.history.memberId",
      "claims.history $[*].owner.ownerId Claim.history.owner.ownerId",
      "claims.history $[*].tagIds[*] Claim.history.tagIds",
      "claims.id Claim.id",
      "claims.meta $.memberId Claim.meta.memberId",
      "claims.meta $.owner.ownerId Claim.meta.owner.ownerId",
      "claims.meta $.tagIds[*] Claim.meta.tagIds",
    ]);
  });

  test("map values, flattened members that hold JSON, a TPH subtype's flattened value object, and an @unmanaged table", async () => {
    const places = uuidPlacesOf(await loadMemory(await project(KITCHEN))).map(placeKey);
    expect(places).toEqual(expect.arrayContaining([
      // field.map of value objects: each value's members.
      "claims.by_region $.*.regionId Claim.byRegion.regionId",
      // A flattened value object: a uuid member is its own column, an object or map member a JSON column.
      "claims.home_place_id Claim.home.placeId",
      "claims.home_alt_ids $[*] Claim.home.altIds",
      "claims.home_geo $.regionId Claim.home.geo.regionId",
      "claims.home_tags $.*.tagId Claim.home.tags.tagId",
      "claims.home_tags $.*.aliasIds[*] Claim.home.tags.aliasIds",
      // migrate stores a TPH subtype's flattened value object as ONE JSON column.
      "parties.work $.placeId Person.work.placeId",
      "parties.work $.geo.regionId Person.work.geo.regionId",
      "parties.work $.tags.*.tagId Person.work.tags.tagId",
      // An @unmanaged table holds rows the write check applies to.
      "legacy_things.id Legacy.id @unmanaged",
      "legacy_things.owner_id Legacy.ownerId @unmanaged",
    ]));
    // A map of uuids is a plain string map in the write schema: not checked, so not read.
    expect(places.some((p) => p.includes("plain_map"))).toBe(false);
  });

  test("the places equal the positions the generated insert schemas check for the uuid shape", async () => {
    // Oracle: the real entity module the reference generator writes, imported and walked as live
    // Zod schemas. A nesting the write schema checks and the scan does not read fails here.
    const loaded = await loadMemory(await project(KITCHEN));
    const dir = await mkdtemp(join(import.meta.dir, "tmp-uuid-write-schema-"));
    dirs.push(dir);
    await runGen({
      config: defineConfig({ outDir: join(dir, "out"), outputLayout: "flat", extStyle: "none", dbImport: "../db", dialect: "sqlite", generators: [entityFile()] }),
      metadata: loaded,
      projectRoot: dir,
      sourceFiles: [],
    });
    const mods: Record<string, unknown> = {};
    for (const f of (await readdir(join(dir, "out"), { recursive: true })).filter((x) => x.endsWith(".ts"))) {
      Object.assign(mods, await import(pathToFileURL(join(dir, "out", f)).href));
    }
    type Schema = { _def?: Record<string, unknown>; def?: Record<string, unknown>; safeParse(v: unknown): { success: boolean } };
    const checksUuid = (s: Schema): boolean =>
      s.safeParse(CANONICAL_B).success && s.safeParse(CANONICAL_A.toUpperCase()).success && !s.safeParse("mbr1").success;
    const checked = new Set<string>();
    const visit = (s: Schema | undefined, path: string): void => {
      const def = (s?._def ?? s?.def) as Record<string, unknown> | undefined;
      if (s === undefined || def === undefined) return;
      const t = String(def.typeName ?? def.type ?? "").toLowerCase().replace(/^zod/, "");
      if (t === "object") {
        const shape = (typeof def.shape === "function" ? (def.shape as () => unknown)() : def.shape) as Record<string, Schema>;
        for (const [k, v] of Object.entries(shape)) visit(v, `${path}.${k}`);
      } else if (t === "array") visit((def.element ?? def.type) as Schema, `${path}[*]`);
      else if (t === "record") visit(def.valueType as Schema, `${path}.*`);
      else if (["optional", "nullable", "default", "readonly", "nonoptional"].includes(t)) visit(def.innerType as Schema, path);
      else if (["effects", "pipe", "pipeline"].includes(t)) visit((def.schema ?? def.in) as Schema, path);
      else if (t === "string" && checksUuid(s)) checked.add(path);
    };
    for (const e of ["Member", "Claim", "Party", "Person", "Legacy"]) {
      const schema = mods[`${e}InsertSchema`] as Schema | undefined;
      expect(schema).toBeDefined();
      visit(schema, e);
    }
    // A subtype's schema repeats its base's fields, which are the base's places.
    const written = [...checked].filter((p) => !(p.startsWith("Person.") && checked.has(`Party.${p.slice("Person.".length)}`)));
    // The same notation for a place: a flattened member is a row key (home.placeId is homePlaceId).
    const scanned = uuidPlacesOf(loaded).flatMap((p) => p.labels.map((label) => {
      const names = label.split(".");
      const flat = names.length - 2 - p.steps.filter((s) => s.kind === "member").length;
      let out = `${names[0]}.${names.slice(1, 2 + flat).map((n, k) => (k === 0 ? n : `${n[0]!.toUpperCase()}${n.slice(1)}`)).join("")}`;
      let i = 2 + flat;
      for (const s of p.steps) out += s.kind === "member" ? `.${names[i++]}` : s.kind === "elements" ? "[*]" : ".*";
      return out;
    }));
    expect(written.length).toBeGreaterThan(20);
    expect(scanned.sort()).toEqual(written.sort());
  });

  test("a value object that contains itself is one place marked as not read past that depth", async () => {
    const root = await project({ "metadata.root": { package: "acme", children: [
      { "object.value": { name: "Node", children: [
        { "field.uuid": { name: "nodeId" } },
        { "field.object": { name: "kids", "@objectRef": "Node", isArray: true } },
      ] } },
      { "object.entity": { name: "Tree", children: [
        { "source.rdb": { "@table": "trees" } },
        { "field.uuid": { name: "id" } },
        { "field.object": { name: "top", "@objectRef": "Node" } },
        { "identity.primary": { name: "pk", "@fields": ["id"] } },
      ] } },
    ] } });
    const places = uuidPlacesOf(await loadMemory(root));
    expect(places.map(placeKey).sort()).toEqual([
      "trees.id Tree.id",
      "trees.top $.kids[*] Tree.top.kids",
      "trees.top $.nodeId Tree.top.nodeId",
    ]);
    expect(places.find((p) => p.labels.includes("Tree.top.kids"))?.truncated).toContain("contains itself");

    const file = join(root, "trees.db");
    const db = new Database(file);
    db.run("CREATE TABLE trees (id TEXT PRIMARY KEY, top TEXT)");
    db.run("INSERT INTO trees VALUES (?, ?)", [CANONICAL_A, JSON.stringify({ nodeId: CANONICAL_B, kids: [{ nodeId: "deep-bad" }] })]);
    db.close();
    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root));
    expect(code).toBe(1);
    expect(out).toContain("trees.top $.kids[*] (Tree.top.kids): NOT READ — value object Node contains itself");
    expect(out).toContain("incomplete");
    expect(out).not.toContain("every stored field.uuid value is canonical");
  });

  test("a value object that contains itself with no field.uuid inside is no place: nothing to scan", async () => {
    const root = await project({ "metadata.root": { package: "acme", children: [
      { "object.value": { name: "MenuItem", children: [
        { "field.string": { name: "label" } },
        { "field.object": { name: "children", "@objectRef": "MenuItem", isArray: true } },
      ] } },
      // Mutual recursion, one way through a map of value objects.
      { "object.value": { name: "Left", children: [{ "field.object": { name: "right", "@objectRef": "Right" } }] } },
      { "object.value": { name: "Right", children: [{ "field.map": { name: "lefts", "@objectRef": "Left" } }] } },
      { "object.entity": { name: "Menu", children: [
        { "source.rdb": { "@table": "menus" } },
        { "field.long": { name: "id" } },
        { "field.object": { name: "root", "@objectRef": "MenuItem" } },
        { "field.object": { name: "pair", "@objectRef": "Left" } },
        { "identity.primary": { name: "pk", "@fields": ["id"] } },
      ] } },
    ] } });
    expect(uuidPlacesOf(await loadMemory(root))).toEqual([]);
    const file = join(root, "menus.db");
    const db = new Database(file);
    db.run("CREATE TABLE menus (id INTEGER PRIMARY KEY, root TEXT, pair TEXT)");
    db.close();
    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root));
    expect(code).toBe(0);
    expect(out).toContain("this model declares no stored field.uuid; nothing to scan");
    expect(out).not.toContain("NOT READ");
  });

  test("--uuid-values without a database is refused at parse time", () => {
    expect(() => parseVerifyArgs(["--uuid-values"])).toThrow(/--uuid-values reads a database/);
    expect(parseVerifyArgs(["--uuid-values", "--dialect", "d1"]).uuidValues).toBe(true);
  });

  test("the verdict: nothing declared, clear, found, and incomplete when any place was not read", () => {
    const row = { table: "t", column: "id", fields: ["T.id"], unmanaged: false, nonCanonical: 0, samples: [] as string[] };
    expect(uuidValuesReport([], "file:x").failed).toBe(false);
    expect(uuidValuesReport([], "file:x").lines.join("\n")).toContain("declares no stored field.uuid");

    const clean = uuidValuesReport([{ ...row, status: "scanned" }, { ...row, column: "n", status: "native" }], "file:x");
    expect(clean.failed).toBe(false);
    expect(clean.lines.join("\n")).toContain("every stored field.uuid value is canonical");

    const bad = uuidValuesReport([{ ...row, status: "scanned", nonCanonical: 2, samples: ["a", "b"] }], "file:x");
    expect(bad.failed).toBe(true);
    expect(bad.error).toBeUndefined();
    expect(bad.lines.join("\n")).toContain(`t.id (T.id): 2 value(s) not a canonical uuid, e.g. "a", "b"`);

    const missing = [{ ...row, status: "scanned" as const }, { ...row, table: "u", status: "missing" as const, reason: "table not in this database" }];
    expect(uuidVerdict(missing)).toBe("incomplete");
    const incomplete = uuidValuesReport(missing, "file:x");
    expect(incomplete.failed).toBe(true);
    expect(incomplete.error).toContain("1 of 2 field.uuid place(s)");
    expect(incomplete.lines.join("\n")).toContain("u.id (T.id): NOT READ — table not in this database");
    expect(incomplete.lines.join("\n")).not.toContain("every stored field.uuid value is canonical");

    // Findings and an unread place: both are named.
    const both = uuidValuesReport([{ ...row, status: "scanned", nonCanonical: 1, samples: ["a"] }, { ...row, table: "u", status: "unreadable", reason: "boom" }], "file:x");
    expect(uuidVerdict([{ ...row, status: "scanned", nonCanonical: 1, samples: ["a"] }, { ...row, table: "u", status: "unreadable", reason: "boom" }])).toBe("found");
    expect(both.failed).toBe(true);
    expect(both.lines.join("\n")).toContain("u.id (T.id): NOT READ — boom");
    expect(both.lines.at(-1)).toContain("1 place(s) were not read (listed above): u.id");
  });
});

describe("meta verify --uuid-values — SQLite", () => {
  test("non-canonical keys, foreign keys and list elements are counted and quoted; exit 1", async () => {
    const root = await project();
    const file = join(root, "app.db");
    sqliteDb(file, ["mbr1", CANONICAL_A], [
      [CANONICAL_B, "mbr1", JSON.stringify([CANONICAL_A, "w-1"]), "not-checked"],
      ["clm2", CANONICAL_A, "not json", null],
      [CANONICAL_A.toUpperCase().replace("3F", "4F"), CANONICAL_A, null, null],
    ]);
    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root));

    expect(code).toBe(1);
    expect(out).toContain(`members.id (Member.id): 1 value(s) not a canonical uuid, e.g. "mbr1"`);
    expect(out).toContain(`claims.member_id (Claim.memberId): 1 value(s) not a canonical uuid, e.g. "mbr1"`);
    expect(out).toContain(`claims.id (Claim.id): 1 value(s) not a canonical uuid, e.g. "clm2"`);
    // One bad element of a well-formed list, and one stored value that is not a JSON list at all.
    expect(out).toContain(`claims.witness_ids $[*] (Claim.witnessIds): 2 value(s) not a canonical uuid, e.g. "not json", "w-1"`);
    expect(out).not.toContain("legacy_ref");
    expect(out).toContain("5 stored value(s) in 4 place(s) are not canonical");
    // `--db` served the scan alone: the hand-made tables differ from the expected schema,
    // and the schema gate was not run to say so.
    expect(out).not.toContain("schema drift");
  });

  test("a database holding only canonical uuids (either case) passes; the database is unchanged", async () => {
    const root = await project();
    const file = join(root, "clean.db");
    sqliteDb(file, [CANONICAL_A, CANONICAL_A.toUpperCase().replace("3F", "5F")], [
      [CANONICAL_B, CANONICAL_A, JSON.stringify([CANONICAL_B]), "anything"],
    ]);
    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root));
    expect(code).toBe(0);
    expect(out).toContain("every stored field.uuid value is canonical");
    const db = new Database(file, { readonly: true });
    expect((db.query("SELECT COUNT(*) AS n FROM members").get() as { n: number }).n).toBe(2);
    db.close();
  });

  test("--format json carries one row per column and the gate verdict", async () => {
    const root = await project();
    const file = join(root, "json.db");
    sqliteDb(file, ["mbr1"], []);
    const { code, stdout } = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root, undefined, "json"));
    expect(code).toBe(1);
    const payload = JSON.parse(stdout) as {
      verify: { gate: string; ran: boolean; ok: boolean }[];
      uuidValues: { table: string; column: string; status: string; nonCanonical: number; samples: string[] }[];
      help: string[];
    };
    expect(payload.verify).toContainEqual({ gate: "uuid-values", ran: true, ok: false });
    expect(payload.verify.find((g) => g.gate === "schema")?.ran).toBe(false);
    expect(payload.uuidValues.find((r) => r.table === "members")).toMatchObject({ status: "scanned", nonCanonical: 1, samples: ["mbr1"] });
    expect(payload.help.some((h) => h.includes("uuidValues[]"))).toBe(true);
  });

  test("a table missing from the database is named, not read, and makes the run incomplete: exit 1", async () => {
    const root = await project();
    const file = join(root, "partial.db");
    const db = new Database(file);
    db.run("CREATE TABLE members (id TEXT PRIMARY KEY, name TEXT)");
    db.close();
    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root));
    expect(code).toBe(1);
    expect(out).toContain("members.id (Member.id): every stored value is a canonical uuid");
    expect(out).toContain("claims.member_id (Claim.memberId): NOT READ — table not in this database");
    expect(out).toContain("incomplete — 3 of 4 field.uuid place(s)");
    expect(out).not.toContain("every stored field.uuid value is canonical");
  });

  test("a column missing from a table that exists is named as such", async () => {
    const root = await project();
    const file = join(root, "nocol.db");
    const db = new Database(file);
    db.run("CREATE TABLE members (id TEXT PRIMARY KEY, name TEXT)");
    db.run("CREATE TABLE claims (id TEXT PRIMARY KEY, member_id TEXT, legacy_ref TEXT)");
    db.close();
    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root));
    expect(code).toBe(1);
    expect(out).toContain("claims.witness_ids $[*] (Claim.witnessIds): NOT READ — column not in this database");
    expect(out).toContain("incomplete — 1 of 4 field.uuid place(s)");
  });

  test("a database holding none of the tables is incomplete, not a pass", async () => {
    const root = await project();
    const file = join(root, "app.dbb");
    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root));
    expect(code).toBe(1);
    expect(out).toContain(`incomplete — 4 of 4 field.uuid place(s) in file:${file} were not read`);
    expect(out).not.toContain("every stored field.uuid value");

    const json = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root, undefined, "json"));
    expect(json.code).toBe(1);
    const payload = JSON.parse(json.stdout) as { verify: { gate: string; ok: boolean }[]; errors: { gate: string; error: string }[] };
    expect(payload.verify).toContainEqual(expect.objectContaining({ gate: "uuid-values", ok: false }));
    expect(payload.errors).toContainEqual(expect.objectContaining({ gate: "uuid-values", error: expect.stringContaining("were not read") }));
  });

  test("one place's failing query is recorded on that place; the others are still read", async () => {
    const root = await project();
    const db = new Database(":memory:");
    db.run("CREATE TABLE members (id TEXT PRIMARY KEY, name TEXT)");
    db.run("CREATE TABLE claims (id TEXT PRIMARY KEY, member_id TEXT, witness_ids TEXT, legacy_ref TEXT)");
    db.run("INSERT INTO members VALUES ('mbr1', 'x')");
    const results = await scanUuidPlaces(uuidPlacesOf(await loadMemory(root)), "sqlite", async (q) => {
      if (q.includes(`"member_id"`) && !q.includes("pragma_table_info")) throw new Error("simulated transport failure");
      return db.query(q).all() as Record<string, unknown>[];
    });
    db.close();
    expect(results.find((r) => r.column === "member_id")).toMatchObject({ status: "unreadable", reason: "simulated transport failure" });
    expect(results.find((r) => r.table === "members")).toMatchObject({ status: "scanned", nonCanonical: 1, samples: ["mbr1"] });
    expect(results.find((r) => r.table === "claims" && r.column === "id")).toMatchObject({ status: "scanned", nonCanonical: 0 });
    expect(uuidVerdict(results)).toBe("found");
  });

  test("text that is not JSON in a value-object column is unreadable, never clear", async () => {
    const root = await project(VO_MODEL);
    const file = join(root, "notjson.db");
    const db = new Database(file);
    db.run("CREATE TABLE claims (id TEXT PRIMARY KEY, meta TEXT, history TEXT)");
    db.run("INSERT INTO claims VALUES (?, ?, NULL)", [CANONICAL_A, "memberId=mbr1"]);
    db.close();
    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root));
    expect(code).toBe(1);
    expect(out).toContain(`claims.meta (Claim.meta): NOT READ — stored text is not JSON: the uuids inside could not be read; 1 value(s), e.g. "memberId=mbr1"`);
    expect(out).toContain("incomplete");
  });

  test("an @unmanaged table and a table outside migrate.scope are read like any other", async () => {
    const model = { "metadata.root": { package: "acme", children: [
      { "object.entity": { name: "Member", children: [
        { "source.rdb": { "@table": "members" } },
        { "field.uuid": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"] } },
      ] } },
      { "object.entity": { name: "Legacy", children: [
        { "source.rdb": { "@table": "legacy_things", "@unmanaged": true } },
        { "field.uuid": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"] } },
      ] } },
    ] } };
    // migrate.scope matches nothing: meta migrate governs no table here, and the scan reads both.
    const root = await project(model, { schema_version: 1, migrate: { scope: ["other::**"] } });
    const file = join(root, "scoped.db");
    const db = new Database(file);
    db.run("CREATE TABLE members (id TEXT PRIMARY KEY)");
    db.run("CREATE TABLE legacy_things (id TEXT PRIMARY KEY)");
    db.run("INSERT INTO members VALUES ('mbr1')");
    db.run("INSERT INTO legacy_things VALUES ('leg1')");
    db.close();
    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root));
    expect(code).toBe(1);
    expect(out).toContain(`members.id (Member.id): 1 value(s) not a canonical uuid, e.g. "mbr1"`);
    expect(out).toContain(`legacy_things.id (Legacy.id, @unmanaged): 1 value(s) not a canonical uuid, e.g. "leg1"`);
  });

  test("TPH siblings that declare different fields on one column: each is read, in its own subtypes' rows only", async () => {
    // Auto, Home and Cabin share `detail` and Auto and Home share `external_id`, each with its own
    // field node. Only Home's and Cabin's detail holds a uuid, and only Home's externalId is one.
    const root = await project({ "metadata.root": { package: "acme", children: [
      { "object.value": { name: "AutoDetail", children: [{ "field.string": { name: "plate" } }] } },
      { "object.value": { name: "HomeDetail", children: [{ "field.uuid": { name: "ownerId" } }] } },
      { "object.entity": { name: "Party", "@discriminator": "kind", children: [
        { "source.rdb": { "@table": "parties" } },
        { "field.uuid": { name: "id" } },
        { "field.string": { name: "kind" } },
        { "identity.primary": { name: "pk", "@fields": ["id"] } },
      ] } },
      { "object.entity": { name: "Auto", extends: "Party", "@discriminatorValue": "auto", children: [
        { "field.object": { name: "detail", "@objectRef": "AutoDetail" } },
        { "field.string": { name: "externalId" } },
      ] } },
      { "object.entity": { name: "Home", extends: "Party", "@discriminatorValue": "home", children: [
        { "field.object": { name: "detail", "@objectRef": "HomeDetail" } },
        { "field.uuid": { name: "externalId" } },
      ] } },
      { "object.entity": { name: "Cabin", extends: "Party", "@discriminatorValue": "cabin", children: [
        { "field.object": { name: "detail", "@objectRef": "HomeDetail" } },
      ] } },
    ] } });
    const loaded = await loadMemory(root);
    // migrate's table is unchanged: one column per name, whichever sibling declares it.
    expect(buildExpectedSchema(loaded, { dialect: "sqlite" }).tables.find((t) => t.name === "parties")?.columns.map((c) => c.name))
      .toEqual(["id", "kind", "detail", "external_id"]);
    expect(uuidPlacesOf(loaded).map(placeKey).sort()).toEqual([
      "parties.detail $.ownerId Home.detail.ownerId,Cabin.detail.ownerId [kind in cabin,home]",
      "parties.external_id Home.externalId [kind in home]",
      "parties.id Party.id",
    ]);

    const file = join(root, "parties.db");
    const db = new Database(file);
    db.run("CREATE TABLE parties (id TEXT PRIMARY KEY, kind TEXT, detail TEXT, external_id TEXT)");
    const insert = (id: string, kind: string, detail: unknown, externalId: string | null): void => {
      db.run("INSERT INTO parties VALUES (?, ?, ?, ?)", [id, kind, JSON.stringify(detail), externalId]);
    };
    // An Auto's externalId is a field.string and its detail has no uuid member: never findings.
    insert("00000000-0000-0000-0000-00000000000a", "auto", { plate: "AB-1", ownerId: "not-a-member" }, "ext-auto");
    insert("00000000-0000-0000-0000-00000000000b", "home", { ownerId: "mbr2" }, "mbr1");
    insert("00000000-0000-0000-0000-00000000000c", "cabin", { ownerId: "mbr3" }, null);
    insert("00000000-0000-0000-0000-00000000000d", "home", { ownerId: CANONICAL_A }, CANONICAL_B);
    db.close();
    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root));
    expect(code).toBe(1);
    expect(out).toContain(`parties.detail $.ownerId (Home.detail.ownerId, Cabin.detail.ownerId): 2 value(s) not a canonical uuid, e.g. "mbr2", "mbr3"`);
    expect(out).toContain(`parties.external_id (Home.externalId): 1 value(s) not a canonical uuid, e.g. "mbr1"`);
    expect(out).not.toContain("ext-auto");
    expect(out).not.toContain("not-a-member");
  });

  test("a TPH subtype that redeclares a base field: its node is read in its rows, the base's in every other row", async () => {
    // Party stores `detail` (no uuid inside) and `ref` (a string). Home redeclares both with uuids;
    // Auto inherits them. Party also stores `ownerId` as a uuid, which Cabin redeclares as a string.
    const root = await project({ "metadata.root": { package: "acme", children: [
      { "object.value": { name: "A", children: [{ "field.string": { name: "plate" } }] } },
      { "object.value": { name: "B", children: [{ "field.uuid": { name: "ownerId" } }] } },
      { "object.entity": { name: "Party", "@discriminator": "kind", children: [
        { "source.rdb": { "@table": "parties" } },
        { "field.uuid": { name: "id" } },
        { "field.string": { name: "kind" } },
        { "field.object": { name: "detail", "@objectRef": "A" } },
        { "field.string": { name: "ref" } },
        { "field.uuid": { name: "ownerId" } },
        { "identity.primary": { name: "pk", "@fields": ["id"] } },
      ] } },
      { "object.entity": { name: "Auto", extends: "Party", "@discriminatorValue": "auto" } },
      { "object.entity": { name: "Home", extends: "Party", "@discriminatorValue": "home", children: [
        { "field.object": { name: "detail", "@objectRef": "B" } },
        { "field.uuid": { name: "ref" } },
      ] } },
      { "object.entity": { name: "Cabin", extends: "Party", "@discriminatorValue": "cabin", children: [
        { "field.string": { name: "ownerId" } },
      ] } },
    ] } });
    const loaded = await loadMemory(root);
    // migrate's table is unchanged: the base declares every column, and a redeclaration adds none.
    expect(buildExpectedSchema(loaded, { dialect: "sqlite" }).tables.find((t) => t.name === "parties")?.columns.map((c) => c.name))
      .toEqual(["id", "kind", "detail", "ref", "owner_id"]);
    expect(uuidPlacesOf(loaded).map(placeKey).sort()).toEqual([
      "parties.detail $.ownerId Home.detail.ownerId [kind in home]",
      "parties.id Party.id",
      "parties.owner_id Party.ownerId [kind not in cabin]",
      "parties.ref Home.ref [kind in home]",
    ]);

    const file = join(root, "override.db");
    const db = new Database(file);
    db.run("CREATE TABLE parties (id TEXT PRIMARY KEY, kind TEXT, detail TEXT, ref TEXT, owner_id TEXT)");
    const insert = (id: string, kind: string, detail: unknown, ref: string | null, ownerId: string | null): void => {
      db.run("INSERT INTO parties VALUES (?, ?, ?, ?, ?)", [id, kind, JSON.stringify(detail), ref, ownerId]);
    };
    // Auto rows hold the base's nodes: a string ref and a detail with no uuid member.
    insert("00000000-0000-0000-0000-00000000000a", "auto", { plate: "AB-1", ownerId: "not-a-member" }, "ext-auto", "own1");
    insert("00000000-0000-0000-0000-00000000000b", "home", { ownerId: "mbr2" }, "mbr1", null);
    // A Cabin's ownerId is a field.string: never a finding.
    insert("00000000-0000-0000-0000-00000000000c", "cabin", { plate: "C" }, "cab-ref", "cabin-owner");
    insert("00000000-0000-0000-0000-00000000000d", "home", { ownerId: CANONICAL_A }, CANONICAL_B, CANONICAL_A);
    db.close();
    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root));
    expect(code).toBe(1);
    expect(out).toContain(`parties.detail $.ownerId (Home.detail.ownerId): 1 value(s) not a canonical uuid, e.g. "mbr2"`);
    expect(out).toContain(`parties.ref (Home.ref): 1 value(s) not a canonical uuid, e.g. "mbr1"`);
    expect(out).toContain(`parties.owner_id (Party.ownerId): 1 value(s) not a canonical uuid, e.g. "own1"`);
    for (const absent of ["ext-auto", "not-a-member", "cab-ref", "cabin-owner"]) expect(out).not.toContain(absent);
  });

  test("a --db with no URL scheme is a run error, not an uncaught throw", async () => {
    const root = await project();
    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", "./app.db"], root));
    expect(code).toBe(1);
    expect(out).toContain("unrecognized URL './app.db'");
    const json = await capture(() => verifyCommand(["--uuid-values", "--db", "./app.db"], root, undefined, "json"));
    expect(json.code).toBe(1);
    const payload = JSON.parse(json.stdout) as { errors: { gate: string; error: string }[] };
    expect(payload.errors).toContainEqual({ gate: "uuid-values", error: expect.stringContaining("unrecognized URL './app.db'") });
  });

  test("map values, flattened members holding JSON and a TPH subtype's flattened value object are read", async () => {
    const root = await project(KITCHEN);
    const file = join(root, "kitchen.db");
    const db = new Database(file);
    db.run("CREATE TABLE claims (id TEXT, member_id TEXT, witness_ids TEXT, meta TEXT, history TEXT, by_region TEXT, home_place_id TEXT, home_alt_ids TEXT, home_geo TEXT, home_tags TEXT)");
    db.run("CREATE TABLE parties (id TEXT, kind TEXT, household_id TEXT, work TEXT)");
    db.run("INSERT INTO claims (id, by_region, home_geo, home_tags) VALUES (?, ?, ?, ?)", [
      CANONICAL_A,
      JSON.stringify({ east: { regionId: "reg1" }, west: { regionId: CANONICAL_B } }),
      JSON.stringify({ regionId: "geo1" }),
      JSON.stringify({ a: { tagId: "tag1", aliasIds: [CANONICAL_A, "alias1"] } }),
    ]);
    db.run("INSERT INTO parties (id, kind, work) VALUES (?, 'person', ?)", [
      CANONICAL_B,
      JSON.stringify({ placeId: "plc1", geo: { regionId: CANONICAL_A }, tags: { x: { tagId: "wtag1" } } }),
    ]);
    db.close();
    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root));
    expect(code).toBe(1);
    expect(out).toContain(`claims.by_region $.*.regionId (Claim.byRegion.regionId): 1 value(s) not a canonical uuid, e.g. "reg1"`);
    expect(out).toContain(`claims.home_geo $.regionId (Claim.home.geo.regionId): 1 value(s) not a canonical uuid, e.g. "geo1"`);
    expect(out).toContain(`claims.home_tags $.*.tagId (Claim.home.tags.tagId): 1 value(s) not a canonical uuid, e.g. "tag1"`);
    expect(out).toContain(`claims.home_tags $.*.aliasIds[*] (Claim.home.tags.aliasIds): 1 value(s) not a canonical uuid, e.g. "alias1"`);
    expect(out).toContain(`parties.work $.placeId (Person.work.placeId): 1 value(s) not a canonical uuid, e.g. "plc1"`);
    expect(out).toContain(`parties.work $.tags.*.tagId (Person.work.tags.tagId): 1 value(s) not a canonical uuid, e.g. "wtag1"`);
    expect(out).toContain("parties.work $.geo.regionId (Person.work.geo.regionId): every stored value is a canonical uuid");
    // members and legacy_things are not in this database: named, never silently skipped.
    expect(out).toContain("members.id (Member.id): NOT READ — table not in this database");
    expect(out).toContain("legacy_things.id (Legacy.id, @unmanaged): NOT READ — table not in this database");
  });

  test("a JSON null element of a uuid list is counted: the write check refuses it", async () => {
    const root = await project();
    const file = join(root, "nulls.db");
    sqliteDb(file, [CANONICAL_A], [[CANONICAL_B, CANONICAL_A, JSON.stringify([CANONICAL_A, null]), null]]);
    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root));
    expect(code).toBe(1);
    expect(out).toContain(`claims.witness_ids $[*] (Claim.witnessIds): 1 value(s) not a canonical uuid, e.g. "null"`);
  });

  test("a file inside wrangler's local D1 state warns that it is the LOCAL database", async () => {
    const root = await project();
    const dir = join(root, ".wrangler", "state", "v3", "d1", "miniflare-D1DatabaseObject");
    await mkdir(dir, { recursive: true });
    const file = join(dir, "local.sqlite");
    sqliteDb(file, [CANONICAL_A], []);
    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root));
    expect(code).toBe(0);
    expect(out).toContain("reads the LOCAL database, not the deployed one");
    expect(out).toContain("--uuid-values --dialect d1 --d1 <binding> --remote");
  });

  test("value-object members stored as JSON are read: scalar, list, nested, and inside a list of value objects", async () => {
    const root = await project(VO_MODEL);
    const file = join(root, "vo.db");
    const db = new Database(file);
    db.run("CREATE TABLE claims (id TEXT PRIMARY KEY, meta TEXT, history TEXT)");
    const insert = (id: string, meta: unknown, history: unknown): void => {
      db.run("INSERT INTO claims (id, meta, history) VALUES (?, ?, ?)", [id, meta === undefined ? null : JSON.stringify(meta), history === undefined ? null : JSON.stringify(history)]);
    };
    // Clean: canonical members, an absent member, a null member and an empty list.
    insert(CANONICAL_A, { memberId: CANONICAL_B, tagIds: [CANONICAL_A], note: "mbr-note", owner: { ownerId: CANONICAL_A } }, [{ memberId: null, tagIds: [] }, {}]);
    // Offending: one per member path.
    insert(CANONICAL_B, { memberId: "mbr1", tagIds: [CANONICAL_A, "tag-2", null], owner: { ownerId: "own1" } }, [{ memberId: CANONICAL_A }, { memberId: "mbr9", tagIds: "not-a-list", owner: { ownerId: 7 } }]);
    insert("00000000-0000-0000-0000-000000000002", undefined, undefined);
    db.close();

    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", `file:${file}`], root));
    expect(code).toBe(1);
    expect(out).toContain(`claims.meta $.memberId (Claim.meta.memberId): 1 value(s) not a canonical uuid, e.g. "mbr1"`);
    expect(out).toContain(`claims.meta $.tagIds[*] (Claim.meta.tagIds): 2 value(s) not a canonical uuid, e.g. "null", "tag-2"`);
    expect(out).toContain(`claims.meta $.owner.ownerId (Claim.meta.owner.ownerId): 1 value(s) not a canonical uuid, e.g. "own1"`);
    expect(out).toContain(`claims.history $[*].memberId (Claim.history.memberId): 1 value(s) not a canonical uuid, e.g. "mbr9"`);
    expect(out).toContain(`claims.history $[*].tagIds[*] (Claim.history.tagIds): 1 value(s) not a canonical uuid, e.g. "not-a-list"`);
    expect(out).toContain(`claims.history $[*].owner.ownerId (Claim.history.owner.ownerId): 1 value(s) not a canonical uuid, e.g. "7"`);
    expect(out).toContain("claims.id (Claim.id): every stored value is a canonical uuid");
    expect(out).toContain("7 stored value(s) in 6 place(s) are not canonical");
  });
});

describe("meta verify --uuid-values — D1", () => {
  const WRANGLER_TOML = [
    `name = "test-app"`,
    `[[d1_databases]]`,
    `binding = "DB"`,
    `database_name = "test-db"`,
    `database_id = "test-id"`,
  ].join("\n");

  test("reads through wrangler with the SQLite queries, and fails on what it finds", async () => {
    const root = await project();
    await writeFile(join(root, "wrangler.toml"), WRANGLER_TOML, "utf8");
    const seen: string[] = [];
    const runner = async (args: string[]): Promise<{ stdout: string; stderr: string }> => {
      const q = args[args.indexOf("--command") + 1] ?? "";
      seen.push(q);
      const results =
        q.includes("pragma_table_info") ? [{ column_name: "id" }, { column_name: "member_id" }, { column_name: "witness_ids" }]
        : q === "SELECT 1 AS ok" ? [{ ok: 1 }]
        : q.startsWith("SELECT COUNT(*)") ? [{ n: q.includes(`"members"`) ? 2 : 0 }]
        : q.startsWith("SELECT DISTINCT") ? [{ v: "mbr1" }, { v: "mbr2" }]
        : [];
      return { stdout: JSON.stringify([{ success: true, results }]), stderr: "" };
    };
    const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--dialect", "d1"], root, runner));
    expect(code).toBe(1);
    expect(out).toContain(`members.id (Member.id): 2 value(s) not a canonical uuid, e.g. "mbr1", "mbr2"`);
    expect(out).toContain("d1:DB (local)");
    // Read-only: every statement it sent is a SELECT.
    expect(seen.length).toBeGreaterThan(0);
    for (const q of seen) expect(q.trimStart().startsWith("SELECT")).toBe(true);
  });
});

describe("meta verify --uuid-values — Postgres (env-gated: MIGRATE_TS_PG_URL)", () => {
  /** A fresh database, set up by `statements`, its URL passed to `run`; dropped afterwards. */
  async function withPgDatabase(statements: string[], run: (url: string) => Promise<void>): Promise<void> {
    const pgUrl = process.env.MIGRATE_TS_PG_URL;
    if (pgUrl === undefined || pgUrl.length === 0) return;
    const admin = new pg.Client({ connectionString: pgUrl });
    await admin.connect();
    const name = `mt_uuidv_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    await admin.query(`CREATE DATABASE ${name}`);
    try {
      const url = new URL(pgUrl);
      url.pathname = `/${name}`;
      const c = new pg.Client({ connectionString: url.toString() });
      await c.connect();
      try {
        for (const q of statements) await c.query(q);
      } finally {
        await c.end();
      }
      await run(url.toString());
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.end();
    }
  }

  test("a native uuid column is guaranteed and not read; a text column is scanned", async () => {
    await withPgDatabase([
      // members.id native uuid; claims stored as text, as an older hand-made schema might.
      "CREATE TABLE members (id uuid PRIMARY KEY, name text)",
      "CREATE TABLE claims (id uuid PRIMARY KEY, member_id text, witness_ids uuid[], legacy_ref uuid)",
      `INSERT INTO members VALUES ('${CANONICAL_A}', 'x')`,
      `INSERT INTO claims VALUES ('${CANONICAL_B}', 'mbr1', ARRAY['${CANONICAL_A}']::uuid[], NULL)`,
    ], async (url) => {
      const root = await project();
      const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", url], root));
      expect(code).toBe(1);
      expect(out).toContain("members.id (Member.id): native uuid column");
      expect(out).toContain("claims.witness_ids $[*] (Claim.witnessIds): native uuid column");
      expect(out).toContain(`claims.member_id (Claim.memberId): 1 value(s) not a canonical uuid, e.g. "mbr1"`);
    });
  });

  test("a jsonb uuid list counts a null element and a stored value that is not a list", async () => {
    await withPgDatabase([
      "CREATE TABLE members (id uuid PRIMARY KEY, name text)",
      "CREATE TABLE claims (id uuid PRIMARY KEY, member_id uuid, witness_ids jsonb, legacy_ref uuid)",
      `INSERT INTO claims VALUES ('${CANONICAL_A}', NULL, '["${CANONICAL_B}", null, "w-1"]', NULL)`,
      `INSERT INTO claims VALUES ('${CANONICAL_B}', NULL, '"solo"', NULL)`,
    ], async (url) => {
      const root = await project();
      const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", url], root));
      expect(code).toBe(1);
      const line = out.split("\n").find((l) => l.includes("claims.witness_ids $[*] (Claim.witnessIds)")) ?? "";
      expect(line).toContain("3 value(s) not a canonical uuid");
      // The sample order follows the database's collation.
      for (const sample of [`"null"`, `"w-1"`, `"\\"solo\\""`]) expect(line).toContain(sample);
    });
  });

  test("TPH siblings on one column: a uuid sibling is read in its own subtype's rows only", async () => {
    await withPgDatabase([
      "CREATE TABLE parties (id uuid PRIMARY KEY, kind text, external_id text, detail jsonb)",
      `INSERT INTO parties VALUES ('${CANONICAL_A}', 'auto', 'ext-auto', '{"ownerId":"not-a-member"}')`,
      `INSERT INTO parties VALUES ('${CANONICAL_B}', 'home', 'mbr1', '{"ownerId":"mbr2"}')`,
    ], async (url) => {
      const root = await project({ "metadata.root": { package: "acme", children: [
        { "object.value": { name: "AutoDetail", children: [{ "field.string": { name: "plate" } }] } },
        { "object.value": { name: "HomeDetail", children: [{ "field.uuid": { name: "ownerId" } }] } },
        { "object.entity": { name: "Party", "@discriminator": "kind", children: [
          { "source.rdb": { "@table": "parties" } },
          { "field.uuid": { name: "id" } },
          { "field.string": { name: "kind" } },
          { "identity.primary": { name: "pk", "@fields": ["id"] } },
        ] } },
        { "object.entity": { name: "Auto", extends: "Party", "@discriminatorValue": "auto", children: [
          { "field.string": { name: "externalId" } },
          { "field.object": { name: "detail", "@objectRef": "AutoDetail" } },
        ] } },
        { "object.entity": { name: "Home", extends: "Party", "@discriminatorValue": "home", children: [
          { "field.uuid": { name: "externalId" } },
          { "field.object": { name: "detail", "@objectRef": "HomeDetail" } },
        ] } },
      ] } });
      const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", url], root));
      expect(code).toBe(1);
      expect(out).toContain(`parties.external_id (Home.externalId): 1 value(s) not a canonical uuid, e.g. "mbr1"`);
      expect(out).toContain(`parties.detail $.ownerId (Home.detail.ownerId): 1 value(s) not a canonical uuid, e.g. "mbr2"`);
      expect(out).not.toContain("ext-auto");
      expect(out).not.toContain("not-a-member");
    });
  });

  test("a value object in a column that is not json is unreadable; a table in another schema is read", async () => {
    await withPgDatabase([
      "CREATE SCHEMA crm",
      "CREATE TABLE claims (id uuid PRIMARY KEY, meta text, history jsonb)",
      `INSERT INTO claims VALUES ('${CANONICAL_A}', '{"memberId":"mbr1"}', NULL)`,
      "CREATE TABLE crm.members (id text PRIMARY KEY)",
      "INSERT INTO crm.members VALUES ('mbr2')",
    ], async (url) => {
      const root = await project({ "metadata.root": { package: "acme", children: [
        ...VO_MODEL["metadata.root"].children,
        { "object.entity": { name: "Member", children: [
          { "source.rdb": { "@table": "members", "@schema": "crm" } },
          { "field.uuid": { name: "id" } },
          { "identity.primary": { name: "pk", "@fields": ["id"] } },
        ] } },
      ] } });
      const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", url], root));
      expect(code).toBe(1);
      expect(out).toContain("claims.meta $.memberId (Claim.meta.memberId): NOT READ — column type text is not json or jsonb");
      expect(out).toContain(`members.id (Member.id): 1 value(s) not a canonical uuid, e.g. "mbr2"`);
      expect(out).toContain("3 place(s) were not read (listed above): claims.meta $.memberId");
    });
  });

  test("value-object members stored as jsonb are read: scalar, list, nested, and inside a list of value objects", async () => {
    const meta = (v: unknown): string => `'${JSON.stringify(v)}'::jsonb`;
    await withPgDatabase([
      "CREATE TABLE claims (id uuid PRIMARY KEY, meta jsonb, history jsonb)",
      `INSERT INTO claims VALUES ('${CANONICAL_A}', ${meta({ memberId: CANONICAL_B, tagIds: [CANONICAL_A], owner: { ownerId: CANONICAL_A } })}, ${meta([{ memberId: null, tagIds: [] }, {}])})`,
      `INSERT INTO claims VALUES ('${CANONICAL_B}', ${meta({ memberId: "mbr1", tagIds: [CANONICAL_A, "tag-2", null], owner: { ownerId: "own1" } })}, ${meta([{ memberId: CANONICAL_A }, { memberId: "mbr9", tagIds: "not-a-list", owner: { ownerId: 7 } }])})`,
      `INSERT INTO claims VALUES ('00000000-0000-0000-0000-000000000002', NULL, NULL)`,
    ], async (url) => {
      const root = await project(VO_MODEL);
      const { code, out } = await capture(() => verifyCommand(["--uuid-values", "--db", url], root));
      expect(code).toBe(1);
      expect(out).toContain(`claims.meta $.memberId (Claim.meta.memberId): 1 value(s) not a canonical uuid, e.g. "mbr1"`);
      expect(out).toContain(`claims.meta $.tagIds[*] (Claim.meta.tagIds): 2 value(s) not a canonical uuid, e.g. "null", "tag-2"`);
      expect(out).toContain(`claims.meta $.owner.ownerId (Claim.meta.owner.ownerId): 1 value(s) not a canonical uuid, e.g. "own1"`);
      expect(out).toContain(`claims.history $[*].memberId (Claim.history.memberId): 1 value(s) not a canonical uuid, e.g. "mbr9"`);
      expect(out).toContain(`claims.history $[*].tagIds[*] (Claim.history.tagIds): 1 value(s) not a canonical uuid, e.g. "\\"not-a-list\\""`);
      expect(out).toContain(`claims.history $[*].owner.ownerId (Claim.history.owner.ownerId): 1 value(s) not a canonical uuid, e.g. "7"`);
      expect(out).toContain("claims.id (Claim.id): native uuid column");
    });
  });
});
