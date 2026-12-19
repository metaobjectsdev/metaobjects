// bun:test entry — `meta verify --uuid-values`'s SQL on a real engine: bun:sqlite and Cloudflare
// D1's local runtime (Miniflare runs the real workerd D1 binding, with D1's own limits: a LIKE/GLOB
// pattern over 50 bytes, a statement over 100 KB, a compound SELECT over five terms are refused).
//
// Oracle: an independent walk, in JavaScript, of the very values planted in each column, using the
// canonical 8-4-4-4-12 pattern the 1.3 write check applies. Each place's count from the SQL must
// equal the walk's count. A builder that a D1 limit refuses fails as `unreadable` here.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { loadString, type MetaData } from "@metaobjectsdev/metadata";
import {
  CANONICAL_UUID_PATTERN,
  scanUuidPlaces,
  uuidPlacesOf,
  uuidVerdict,
  type RowQuery,
  type UuidColumnResult,
  type UuidPlace,
  type UuidStep,
} from "../../cli/src/lib/uuid-values-check.ts";
import { startLocalD1 } from "../src/query-scenario-d1.ts";

const MODEL = { "metadata.root": { package: "acme", children: [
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
    { "field.object": { name: "geo", "@objectRef": "Geo" } },
    { "field.object": { name: "stops", "@objectRef": "Geo", isArray: true } },
    { "field.map": { name: "byKey", "@objectRef": "Tag" } },
  ] } },
  { "object.entity": { name: "Claim", children: [
    { "source.rdb": { "@table": "claims" } },
    { "field.uuid": { name: "id" } },
    { "field.uuid": { name: "witnessIds", isArray: true } },
    { "field.object": { name: "meta", "@objectRef": "ClaimMeta" } },
    { "field.object": { name: "history", "@objectRef": "ClaimMeta", "@storage": "jsonb", isArray: true } },
    { "field.map": { name: "byRegion", "@objectRef": "Geo" } },
    { "field.object": { name: "home", "@objectRef": "Address", "@storage": "flattened" } },
    { "identity.primary": { name: "pk", "@fields": ["id"] } },
  ] } },
  { "object.entity": { name: "Party", "@discriminator": "kind", children: [
    { "source.rdb": { "@table": "parties" } },
    { "field.uuid": { name: "id" } },
    { "field.string": { name: "kind" } },
    { "identity.primary": { name: "pk", "@fields": ["id"] } },
  ] } },
  { "object.entity": { name: "Person", extends: "Party", "@discriminatorValue": "person", children: [
    { "field.object": { name: "work", "@objectRef": "Address", "@storage": "flattened" } },
  ] } },
] } };

const RE = new RegExp(CANONICAL_UUID_PATTERN);

/** A seeded generator, so a failure reproduces. */
function rng(seed: number): { rnd: () => number; pick: <T>(xs: readonly T[]) => T } {
  let s = seed;
  const rnd = (): number => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  return { rnd, pick: (xs) => xs[Math.floor(rnd() * xs.length)]! };
}

/** Strings near the canonical shape, and a few far from it; a full-width digit; LIKE/GLOB metacharacters. */
const BAD_STRINGS = [
  "mbr1", "", "null", "00000000-0000-0000-0000-00000000000G", "00000000-0000-0000-0000-0000000000001",
  "00000000-0000-0000-0000-00000000000", "------------------------------------", "00000000_0000_0000_0000_000000000001",
  "{00000000-0000-0000-0000-000000000001}", "00000000-0000-0000-0000-000000000001\n", "0000000-00000-0000-0000-000000000001",
  "００００００００-0000-0000-0000-000000000001", "00000000-0000-0000-00000000-00000001", "it's", "%", "*",
];

interface Cell { column: string; stored: string | number | null; parsed: unknown; notJson: boolean }

function plant(places: readonly UuidPlace[], seed: number, rows: number): Map<string, Cell[][]> {
  const { rnd, pick } = rng(seed);
  const hex = (n: number): string => Array.from({ length: n }, () => pick([..."0123456789abcdefABCDEF"])).join("");
  const good = (): string => `${hex(8)}-${hex(4)}-${hex(4)}-${hex(4)}-${hex(12)}`;
  const uuidish = (): unknown => {
    const r = rnd();
    if (r < 0.55) return good();
    if (r < 0.85) return pick(BAD_STRINGS);
    return pick([null, 7, true, {}, [], ["a"]]);
  };
  const gen = (steps: readonly UuidStep[]): unknown => {
    if (steps.length === 0) return uuidish();
    const [s, ...rest] = steps as [UuidStep, ...UuidStep[]];
    if (rnd() < 0.12) return pick([null, "mbr1", 3, [], {}, [1, "x", null]]);
    if (s.kind === "member") return { [s.key]: gen(rest), other: "x" };
    if (s.kind === "elements") return Array.from({ length: Math.floor(rnd() * 4) }, () => gen(rest));
    return Object.fromEntries(Array.from({ length: Math.floor(rnd() * 3) }, (_, i) => [`k${i}`, gen(rest)]));
  };
  const plain = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
  const merge = (a: unknown, b: unknown): unknown => {
    if (plain(a) && plain(b)) {
      const o: Record<string, unknown> = { ...a };
      for (const [k, v] of Object.entries(b)) o[k] = k in o ? merge(o[k], v) : v;
      return o;
    }
    if (Array.isArray(a) && Array.isArray(b)) return (a.length >= b.length ? a : b).map((_, i) => (i < a.length && i < b.length ? merge(a[i], b[i]) : (a[i] ?? b[i])));
    return a;
  };
  const columns = new Map<string, Map<string, UuidPlace[]>>();
  for (const p of places) {
    const cols = columns.get(p.table) ?? new Map<string, UuidPlace[]>();
    cols.set(p.column, [...(cols.get(p.column) ?? []), p]);
    columns.set(p.table, cols);
  }
  const out = new Map<string, Cell[][]>();
  for (const [table, cols] of columns) {
    const tableRows: Cell[][] = [];
    for (let i = 0; i < rows; i++) {
      tableRows.push([...cols].map(([column, ps]) => {
        if (ps[0]!.steps.length === 0) {
          const v = rnd() < 0.1 ? null : rnd() < 0.05 ? 7 : rnd() < 0.7 ? good() : pick(BAD_STRINGS);
          return { column, stored: v, parsed: v, notJson: false };
        }
        const r = rnd();
        if (r < 0.06) return { column, stored: null, parsed: null, notJson: false };
        if (r < 0.12) return { column, stored: pick(["not json", "mbr1,mbr2", "{bad"]), parsed: undefined, notJson: true };
        let doc: unknown;
        for (const p of ps) doc = doc === undefined ? gen(p.steps) : merge(doc, gen(p.steps));
        return { column, stored: JSON.stringify(doc ?? null), parsed: doc ?? null, notJson: false };
      }));
    }
    out.set(table, tableRows);
  }
  return out;
}

/** The oracle: how many values at `steps` inside `value` the write check would refuse. */
function refused(value: unknown, steps: readonly UuidStep[]): number {
  const plain = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
  const canonical = (x: unknown): boolean => typeof x === "string" && RE.test(x);
  if (steps.length === 0) return value === undefined || value === null || canonical(value) ? 0 : 1;
  const [s, ...rest] = steps as [UuidStep, ...UuidStep[]];
  if (s.kind === "member") return plain(value) ? refused(value[s.key], rest) : 0;
  if (s.kind === "values") return plain(value) ? Object.values(value).reduce<number>((n, v) => n + refused(v, rest), 0) : 0;
  if (rest.length === 0) {
    // A uuid list: a stored value that is not a list counts once; each non-canonical element counts.
    if (value === undefined || value === null) return 0;
    if (!Array.isArray(value)) return 1;
    return value.filter((e) => !canonical(e)).length;
  }
  return Array.isArray(value) ? value.reduce<number>((n, v) => n + refused(v, rest), 0) : 0;
}

const pathOf = (steps: readonly UuidStep[]): string =>
  steps.length === 0 ? "" : `$${steps.map((s) => (s.kind === "member" ? `.${s.key}` : s.kind === "elements" ? "[*]" : ".*")).join("")}`;

async function loadModel(): Promise<MetaData> {
  const { root, errors } = await loadString(JSON.stringify(MODEL), "json");
  expect(errors).toEqual([]);
  return root;
}

/** Plant rows through `exec`, scan through `query`, and compare every place with the oracle. */
async function differential(
  create: (table: string, columns: string[], rows: (string | number | null)[][]) => Promise<void>,
  query: RowQuery,
): Promise<UuidColumnResult[]> {
  const places = uuidPlacesOf(await loadModel());
  const planted = plant(places, 42, 120);
  for (const [table, rows] of planted) await create(table, rows[0]!.map((c) => c.column), rows.map((r) => r.map((c) => c.stored)));

  const statements: string[] = [];
  const results = await scanUuidPlaces(places, "sqlite", async (sql) => {
    statements.push(sql);
    return query(sql);
  });
  // Read-only: every statement the scan sent is a SELECT.
  for (const sql of statements) expect(sql.startsWith("SELECT ")).toBe(true);

  for (const p of places) {
    const cells = planted.get(p.table)!.map((r) => r.find((c) => c.column === p.column)!);
    const rootList = p.steps.length === 1 && p.steps[0]!.kind === "elements";
    const want = cells.reduce((n, c) => n + (c.notJson ? (rootList ? 1 : 0) : refused(c.parsed, p.steps)), 0);
    const got = results.find((r) => r.table === p.table && r.column === p.column && (r.jsonPath ?? "") === pathOf(p.steps) && r.fields[0] === p.labels[0]);
    expect({ place: `${p.table}.${p.column} ${pathOf(p.steps)}`, status: got?.status, reason: got?.reason, n: got?.nonCanonical })
      .toEqual({ place: `${p.table}.${p.column} ${pathOf(p.steps)}`, status: "scanned", reason: undefined, n: want });
  }
  // Text that is not JSON in a value-object column: reported once per column as not read.
  for (const [table, rows] of planted) {
    for (const column of rows[0]!.map((c) => c.column)) {
      const ps = places.filter((p) => p.table === table && p.column === column);
      if (ps.every((p) => p.steps.length === 0 || (p.steps.length === 1 && p.steps[0]!.kind === "elements"))) continue;
      const notJson = rows.filter((r) => r.find((c) => c.column === column)!.notJson).length;
      const got = results.filter((r) => r.table === table && r.column === column && r.status === "unreadable");
      expect({ column: `${table}.${column}`, n: got[0]?.nonCanonical ?? 0, rows: got.length }).toEqual({ column: `${table}.${column}`, n: notJson, rows: notJson > 0 ? 1 : 0 });
    }
  }
  return results;
}

describe("meta verify --uuid-values — the scan's SQL against an independent walk of planted values", () => {
  test("bun:sqlite", async () => {
    const db = new Database(":memory:");
    try {
      const results = await differential(async (table, columns, rows) => {
        db.run(`CREATE TABLE "${table}" (${columns.map((c) => `"${c}" TEXT`).join(", ")})`);
        const insert = db.prepare(`INSERT INTO "${table}" VALUES (${columns.map(() => "?").join(", ")})`);
        for (const row of rows) insert.run(...row);
      }, async (sql) => db.query(sql).all() as Record<string, unknown>[]);
      expect(uuidVerdict(results)).toBe("found");
    } finally {
      db.close();
    }
  });

  test("Cloudflare D1 (local runtime)", async () => {
    const local = await startLocalD1();
    try {
      const d1 = local.d1 as unknown as {
        prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> }; all(): Promise<{ results?: Record<string, unknown>[] }> };
      };
      const results = await differential(async (table, columns, rows) => {
        await local.d1.exec(`CREATE TABLE "${table}" (${columns.map((c) => `"${c}" TEXT`).join(", ")})`);
        // Plant in multi-row batches, not one round-trip per row. CI run 50408675533 failed
        // the differential `toEqual` for `claims.meta $.byKey.*.tagId` with
        // `{ status: "unreadable", reason: "false == true", n: 0 }` against the expected
        // `{ status: "scanned", n: 22 }`: the scan caught a bare Miniflare assert
        // (`AssertionError: false == true`) and reported the place unreadable, so the
        // mismatch is that assert, not a D1/bun:sqlite difference. ~720 single-row inserts
        // made that the dominant exposure; batching plants the identical values in far
        // fewer round-trips, staying well under the bound-parameter budget.
        const placeholders = `(${columns.map(() => "?").join(", ")})`;
        const PARAM_BUDGET = 90;
        const rowsPerStmt = Math.max(1, Math.floor(PARAM_BUDGET / columns.length));
        for (let i = 0; i < rows.length; i += rowsPerStmt) {
          const chunk = rows.slice(i, i + rowsPerStmt);
          const sql = `INSERT INTO "${table}" VALUES ${chunk.map(() => placeholders).join(", ")}`;
          await d1.prepare(sql).bind(...chunk.flat()).run();
        }
      }, async (sql) => (await d1.prepare(sql).all()).results ?? []);
      expect(uuidVerdict(results)).toBe("found");
    } finally {
      await local.dispose();
    }
  }, { timeout: 120_000 });
});
