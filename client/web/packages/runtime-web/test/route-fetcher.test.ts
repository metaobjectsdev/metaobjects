import { describe, expect, test } from "bun:test";
import {
  buildFilterQs,
  encodeRecordKey,
  flatListParams,
  partStateFromError,
  readListRequest,
  routeFetcher,
  type ListRequest,
} from "../src/index.js";

const ask = (filter: Record<string, unknown>): ListRequest => readListRequest(`/places?${buildFilterQs(filter)}`);

const refusal = async (run: () => unknown): Promise<{ status?: number; code?: string; message: string }> => {
  try {
    await run();
  } catch (raw) {
    return raw as { status?: number; code?: string; message: string };
  }
  throw new Error("nothing was refused");
};

describe("readListRequest", () => {
  test("gives every part of a request", () => {
    const r = ask({
      city: "Paris",
      stars: { gte: 3, lte: 5 },
      sort: "name:desc,id",
      limit: 25,
      offset: 50,
      after: "c1",
      search: " tea ",
      withCount: 1,
      withNext: true,
    });
    expect(r.path).toBe("/places");
    expect(r.filters.map((f) => [f.field, f.op, f.value])).toEqual([
      ["city", "eq", "Paris"],
      ["stars", "gte", "3"],
      ["stars", "lte", "5"],
    ]);
    expect(r.sort).toEqual([{ field: "name", order: "desc" }, { field: "id", order: "asc" }]);
    expect([r.limit, r.offset, r.after, r.search]).toEqual([25, 50, "c1", "tea"]);
    expect([r.withCount, r.withMore, r.withNext]).toEqual([true, false, true]);
  });

  test("a like pattern also comes as the text the person typed", () => {
    expect(ask({ name: { like: "50\\%\\_a%" } }).filters[0]!.text).toBe("50%_a");
    expect(ask({ name: { like: "%tea%" } }).filters[0]!.text).toBe("tea");
    expect(ask({ name: { like: "a%b" } }).filters[0]!.text).toBe("a%b");
  });

  test("the values of `in` come apart however they were written", () => {
    expect(ask({ kind: { in: ["a", "b"] } }).filters[0]!.values).toEqual(["a", "b"]);
    expect(ask({ kind: { in: "a,b" } }).filters[0]!.values).toEqual(["a", "b"]);
    const many = Array.from({ length: 60 }, (_, i) => String(i));
    expect(ask({ kind: { in: many } }).filters[0]!.values).toEqual(many);
  });

  test("conditions joined with `and` are one list, and a choice stays a choice", () => {
    const r = ask({ and: [{ city: "Paris" }, { city: { ne: "Rome" } }], or: [{ a: 1 }, { b: 2, c: 3 }] });
    expect(r.filters.map((f) => f.op)).toEqual(["eq", "ne"]);
    expect(r.anyOf[0]!.map((alt) => alt.map((f) => f.field))).toEqual([["a"], ["b", "c"]]);
    expect(ask({ at: { or: [{ lt: 1 }, { gte: 2 }] } }).anyOf[0]!.map((alt) => alt[0]!.op)).toEqual(["lt", "gte"]);
  });
});

describe("flatListParams", () => {
  test("writes the route's own names, order and limit", () => {
    const params = flatListParams(ask({ limit: 500, after: "c1", sort: "name:desc", search: "tea", city: "Paris" }), {
      names: { after: "cursor", search: "q" },
      maxLimit: 50,
      sort: ([k]) => `${k!.field}_${k!.order}`,
    });
    expect(params).toEqual({ limit: "50", cursor: "c1", sort: "name_desc", q: "tea", city: "Paris" });
  });

  test("refuses what the route has no word for, in place of dropping it", async () => {
    const cases: [Record<string, unknown>, Parameters<typeof flatListParams>[1], string][] = [
      [{ stars: { gt: 3 } }, {}, "filter.not_supported"],
      [{ or: [{ a: 1 }, { b: 2 }] }, {}, "filter.not_supported"],
      [{ sort: "a" }, { sort: () => undefined }, "sort.not_supported"],
      [{ search: "x" }, { names: { search: false } }, "search.not_supported"],
      [{ offset: 25 }, { names: { offset: false } }, "paging.not_supported"],
      // Both would be `name=`, and one of them would be lost.
      [{ search: "x", name: "y" }, { names: { search: "name" } }, "filter.not_supported"],
    ];
    for (const [filter, options, code] of cases) {
      const said = await refusal(() => flatListParams(ask(filter), options));
      expect(said.code).toBe(code);
      expect(partStateFromError(said).status).toBe("refused");
    }
  });
});

describe("routeFetcher", () => {
  const fetcher = routeFetcher({
    prefix: "/api",
    routes: {
      "/places": {
        list: async (r) => ({ rows: [{ limit: r.limit }], total: 65, next: undefined }),
        record: async (key) => (key === "7" || typeof key === "object" ? { key } : null),
        related: async (key, name) => [{ key, name }],
      },
      "/places/open": { list: async () => [{ open: true }] },
      "/notes": { write: async (r) => r },
    },
  });

  test("finds a list, a record and a related list", async () => {
    expect(await fetcher<unknown>("/api/places?limit=5")).toEqual({ rows: [{ limit: 5 }], total: 65, next: null });
    expect(await fetcher<unknown>("/places/7")).toEqual({ key: "7" });
    expect(await fetcher<unknown>("/places/7/tags")).toEqual([{ key: "7", name: "tags" }]);
    expect(await fetcher<unknown>("/places/open")).toEqual([{ open: true }]);
  });

  test("a key of several fields arrives as its fields", async () => {
    const path = `/places/${encodeRecordKey({ shop: "a/b", no: 4 })}`;
    expect(await fetcher<unknown>(path)).toEqual({ key: { shop: "a/b", no: "4" } });
  });

  test("a record that is not there is gone", async () => {
    expect(partStateFromError(await refusal(() => fetcher("/places/8"))).status).toBe("gone");
  });

  test("an unknown path and a write nobody declared are refused", async () => {
    expect((await refusal(() => fetcher("/other"))).message).toBe("No route is declared for GET /other.");
    expect((await refusal(() => fetcher("/placesx"))).message).toContain("No route");
    expect(await refusal(() => fetcher("/places/7", { method: "DELETE" }))).toMatchObject({ status: 405 });
    expect((await refusal(() => fetcher("/notes"))).message).toContain("No route");
  });

  test("a declared write gets its method, path and body", async () => {
    const init = { method: "POST", body: JSON.stringify({ a: 1 }) };
    expect(await fetcher<unknown>("/notes/a%20b/close", init)).toEqual({ method: "POST", rest: ["a b", "close"], body: { a: 1 } });
  });

  test("`otherwise` takes what no route is declared for, unchanged", async () => {
    const seen: string[] = [];
    const both = routeFetcher({
      routes: { "/places": { list: async () => [] } },
      otherwise: async <T>(path: string) => { seen.push(path); return {} as T; },
    });
    await both("/other?x=1");
    await both("/places/7");
    expect(seen).toEqual(["/other?x=1", "/places/7"]);
  });
});
