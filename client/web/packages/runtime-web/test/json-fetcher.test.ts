// The browser's door: a wrapped fetcher and the query builder (ADR-0079).
import { describe, expect, test } from "bun:test";
import type { JsonNames } from "@metaobjectsdev/metadata/json-names";
import { buildFilterQs, jsonFetcher, partStateFromError, sendAction, type EntityFetcher } from "../src/index.js";

const inner: JsonNames = { fields: { p: "q", q: "p" } };
const item: JsonNames = {
  fields: { a: "b", b: "a", geoLat: "geo.lat", one: "many", many: "one", total: "total" },
  nested: { one: { names: () => inner }, many: { names: () => inner } },
};

function answering(answer: unknown): { fetcher: EntityFetcher; sent: unknown[] } {
  const sent: unknown[] = [];
  const fetcher = (async (path: string, init?: RequestInit) => {
    sent.push([path, init?.body === undefined ? undefined : JSON.parse(String(init.body))]);
    if (answer instanceof Error) throw answer;
    return answer;
  }) as EntityFetcher;
  return { fetcher, sent };
}

describe("jsonFetcher", () => {
  test("a body goes out in JSON names and the answer comes back in model names", async () => {
    const { fetcher, sent } = answering({ b: 1, a: 2, "geo.lat": 3, one: [{ q: 1, p: 2 }] });
    const got = await jsonFetcher(fetcher, item)<unknown>("/items", { method: "POST", body: JSON.stringify({ a: 1, one: { p: 5 } }) });
    expect(sent).toEqual([["/items", { b: 1, many: { q: 5 } }]]);
    expect(got).toEqual({ a: 1, b: 2, geoLat: 3, many: [{ p: 1, q: 2 }] });
  });

  test("rows are converted in a bare list and in a page", async () => {
    expect(await jsonFetcher(answering([{ b: 1 }]).fetcher, item)<unknown>("/items")).toEqual([{ a: 1 }]);
    expect(await jsonFetcher(answering({ rows: [{ b: 1 }], total: 1 }).fetcher, item)<unknown>("/items?withCount=1")).toEqual({ rows: [{ a: 1 }], total: 1 });
  });

  test("a record's own list called `rows` is a field of it", async () => {
    const report: JsonNames = { fields: { lines: "rows", name: "title" } };
    expect(await jsonFetcher(answering({ rows: [1], title: "x" }).fetcher, report)<unknown>("/reports/1")).toEqual({ lines: [1], name: "x" });
  });

  test("a file and an empty answer come back as they are", async () => {
    const blob = new Blob(["b,a"]);
    expect(await jsonFetcher(answering(blob).fetcher, item)<unknown>("/items?format=csv")).toBe(blob);
    expect(await jsonFetcher(answering("b,a").fetcher, item)<unknown>("/items?format=csv")).toBe("b,a");
    expect(await jsonFetcher(answering(undefined).fetcher, item)<unknown>("/items/1")).toBeUndefined();
  });

  test("the paths of a refusal name the model's fields, on the error and in its body", async () => {
    class ApiError extends Error {
      constructor(readonly status: number, readonly body: unknown) { super("HTTP 400"); }
    }
    const refusal = new ApiError(400, { error: "validation", issues: [{ path: ["one", 0, "q"], message: "no" }, { path: ["geo.lat"], message: "no" }] });
    const error = await jsonFetcher(answering(refusal).fetcher, item)("/items").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    const state = partStateFromError(error);
    expect(state.status === "refused" ? state.issues?.map((i) => i.path) : undefined).toEqual([["many", 0, "p"], ["geoLat"]]);
    expect(refusal.body).toEqual({ error: "validation", issues: [{ path: ["one", 0, "q"], message: "no" }, { path: ["geo.lat"], message: "no" }] });
  });

  test("with no table the fetcher is the one given", () => {
    const { fetcher } = answering(1);
    expect(jsonFetcher(fetcher, undefined)).toBe(fetcher);
  });
});

describe("buildFilterQs with a names table", () => {
  test("filter, sort and nested conditions say JSON names", () => {
    const qs = buildFilterQs({ a: 1, geoLat: { gt: 2 }, or: [{ b: 1 }, { and: [{ a: 2 }] }], sort: ["a:desc", "b:asc:insensitive"], limit: 5 }, ["a", "b", "geoLat"], item);
    expect(decodeURIComponent(qs)).toBe("limit=5&sort=b:desc,a:asc:insensitive&filter[b]=1&filter[geo.lat][gt]=2&filter[or][0][a]=1&filter[or][1][and][0][b]=2");
  });

  test("a field called like a list option is told by its model name", () => {
    expect(decodeURIComponent(buildFilterQs({ total: 1, search: "x" }, ["total", "search"], { fields: { total: "limit", search: "find" } }))).toBe("filter[limit]=1&filter[find]=x");
  });
});

describe("sendAction with names tables", () => {
  const action = { path: "/items/:key/merge", keyField: "id", jsonNames: { input: { fields: { id: "item_id", a: "b" } }, result: item } } as const;

  test("a body", async () => {
    const { fetcher, sent } = answering({ b: 1 });
    expect(await sendAction<unknown>(fetcher, action, { recordKey: 7, values: { id: 7, a: 3 } })).toEqual({ a: 1 });
    expect(sent).toEqual([["/items/7/merge", { b: 3 }]]);
  });

  test("the address of a DELETE", async () => {
    const { fetcher, sent } = answering(undefined);
    await sendAction(fetcher, { ...action, method: "DELETE" }, { recordKey: 7, values: { a: 3 } });
    expect(sent).toEqual([["/items/7/merge?b=3", undefined]]);
  });
});
