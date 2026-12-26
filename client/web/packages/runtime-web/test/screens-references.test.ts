import { describe, test, expect } from "bun:test";
import {
  MAX_REFERENCE_BATCH_SIZE,
  buildReferenceBatchUrl,
  chunkReferenceIds,
  fetchReferenceRows,
  formatChoiceValue,
  type EntityFetcher,
} from "../src/index.js";

describe("reference batching and choice formatting", () => {
  test("chunkReferenceIds deduplicates, ignores nullish/empty, and splits at 100", () => {
    expect(MAX_REFERENCE_BATCH_SIZE).toBe(100);
    expect(chunkReferenceIds([null, undefined, "", 1, "1", 2, 1, 3])).toEqual([[1, 2, 3]]);

    const ids = Array.from({ length: 250 }, (_, i) => i + 1);
    const chunks = chunkReferenceIds([...ids, 1, 2, 3]);
    expect(chunks.map((c) => c.length)).toEqual([100, 100, 50]);
    expect(chunks[0]![0]).toBe(1);
    expect(chunks[2]![49]).toBe(250);
  });

  test("buildReferenceBatchUrl emits RFC 3986-valid filter[<pk>][in] query", () => {
    const url = buildReferenceBatchUrl("/authors", "id", [10, 20, 30]);
    expect(url.startsWith("/authors?")).toBe(true);
    expect(url).not.toMatch(/[[\]]/);
    const decoded = decodeURIComponent(url);
    expect(decoded).toContain("filter[id][in]=10,20,30");
    expect(decoded).toContain("limit=3");
  });

  test("fetchReferenceRows batches <=100 ids into 1 request and 250 ids into 3 requests", async () => {
    const calls: string[] = [];
    const fetcher: EntityFetcher = async <T,>(path: string): Promise<T> => {
      calls.push(path);
      const q = new URLSearchParams(path.split("?")[1] ?? "");
      const raw = q.get("filter[id][in]") ?? "";
      const rows = raw
        .split(",")
        .filter(Boolean)
        .map((id) => ({ id: Number(id), name: `Author ${id}` }));
      return rows as T;
    };

    const empty = await fetchReferenceRows(fetcher, { path: "/authors", pkField: "id" }, [null, undefined]);
    expect(empty.size).toBe(0);
    expect(calls.length).toBe(0);

    const small = await fetchReferenceRows(fetcher, { path: "/authors", pkField: "id" }, [5, 5, 6, 5]);
    expect(calls.length).toBe(1);
    expect(small.get("5")).toEqual({ id: 5, name: "Author 5" });
    expect(small.get("6")).toEqual({ id: 6, name: "Author 6" });

    calls.length = 0;
    const manyIds = Array.from({ length: 250 }, (_, i) => i + 1);
    const many = await fetchReferenceRows(fetcher, { path: "/authors", pkField: "id" }, manyIds);
    expect(calls.length).toBe(3);
    expect(many.size).toBe(250);
    expect(many.get("250")).toEqual({ id: 250, name: "Author 250" });
  });

  test("fetchReferenceRows settles empty on 403 refusal so callers fall back to raw id", async () => {
    const fetcher: EntityFetcher = async () => {
      throw Object.assign(new Error("Forbidden"), { status: 403, body: { error: "forbidden" } });
    };
    const rows = await fetchReferenceRows(fetcher, { path: "/authors", pkField: "id" }, [1, 2]);
    expect(rows.size).toBe(0);
  });

  test("formatChoiceValue joins multi-field choice entries with built-in formatting", () => {
    const label = formatChoiceValue(
      { code: "TS-101", title: "TypeScript Foundations", priceCents: 4900 },
      [
        { key: "code", field: "code", view: "text" },
        { key: "title", field: "title", view: "text" },
      ],
    );
    expect(label).toBe("TS-101 TypeScript Foundations");
  });
});
