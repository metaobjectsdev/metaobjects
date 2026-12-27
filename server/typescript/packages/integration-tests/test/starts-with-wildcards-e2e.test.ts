// End-to-end check connecting the generated list's "starts with" filter (client/web/packages/tanstack)
// through buildFilterQs (client/web/packages/runtime-web) to a real Fastify server (@metaobjectsdev/runtime-ts):
// typing text that begins with `%` or contains `_` / `\` returns matching rows (200) instead of 400,
// while an unescaped `like` filter passed directly by application code keeps its raw wildcard meaning
// (including 400 filter.leading_wildcard_disallowed for a leading `%`).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { loadString } from "@metaobjectsdev/metadata";
import { ObjectManager } from "@metaobjectsdev/runtime-ts";
import { inMemoryDriver } from "@metaobjectsdev/runtime-ts/drivers";
import { mountCrudRoutes } from "@metaobjectsdev/runtime-ts/fastify";
import type { FilterAllowlist, SortAllowlist } from "@metaobjectsdev/runtime-ts";

const REPO = resolve(import.meta.dir, "../../../../..");
const { draftToFilter } = (await import(
  join(REPO, "client", "web", "packages", "tanstack", "src", "column-filter-value.ts")
)) as {
  draftToFilter(
    spec: { field: string; kind: string; ops: readonly string[] },
    draft: { rule: string; from: string; to: string; many: readonly string[] },
  ): { filter: unknown } | { error: string };
};
const { buildFilterQs } = (await import(
  join(REPO, "client", "web", "packages", "runtime-web", "src", "filter-qs.ts")
)) as {
  buildFilterQs(filter: Record<string, unknown>, fieldNames?: readonly string[]): string;
};

const META = JSON.stringify({
  "metadata.root": {
    package: "acme::catalog",
    children: [{
      "object.entity": {
        name: "Item",
        children: [
          { "source.rdb": { "@table": "items" } },
          { "field.long": { name: "id", "@filterable": true } },
          { "field.string": { name: "name", "@filterable": true } },
          { "identity.primary": { name: "id", "@fields": "id" } },
        ],
      },
    }],
  },
});

const FILTERS = {
  id: { ops: ["eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"], subType: "number", leadingWildcard: false, integer: true },
  name: { ops: ["eq", "ne", "in", "like", "isNull"], subType: "string", leadingWildcard: false },
} as const satisfies FilterAllowlist;
const SORTS = { id: {}, name: {} } as const satisfies SortAllowlist;
const NAME_SPEC = { field: "name", kind: "text", ops: ["eq", "ne", "in", "like", "isNull"] } as const;

describe("generated list starts-with filter -> Fastify server end-to-end", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const loaded = await loadString(META, "json");
    if (loaded.errors.length > 0) throw new Error(loaded.errors.map((e) => e.message).join("; "));
    const driver = inMemoryDriver({
      seed: {
        items: [
          { id: 1, name: "%off-deal" },
          { id: 2, name: "xoff-deal" },
          { id: 3, name: "A_10" },
          { id: 4, name: "AX10" },
          { id: 5, name: "100%Pure" },
          { id: 6, name: "1000Pure" },
          { id: 7, name: "a\\b" },
          { id: 8, name: "end\\" },
        ],
      },
      pkFields: { items: ["id"] },
    });
    const om = new ObjectManager({ metadata: loaded.root, driver });
    app = Fastify();
    mountCrudRoutes({
      fastify: app,
      path: "/items",
      entity: "Item",
      insertSchema: z.object({}),
      updateSchema: z.object({}),
      om: async () => om,
      filterAllowlist: FILTERS,
      sortAllowlist: SORTS,
      expose: ["list"] as const,
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  const queryStartsWith = async (typed: string) => {
    const made = draftToFilter(NAME_SPEC, { rule: "like", from: typed, to: "", many: [] });
    if ("error" in made) throw new Error(made.error);
    const qs = buildFilterQs({ name: made.filter, sort: "id:asc" }, ["id", "name"]);
    return app.inject({ method: "GET", url: `/items?${qs}` });
  };

  test("typing text beginning with % returns matching rows (200) instead of 400", async () => {
    const res = await queryStartsWith("%off");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ id: 1, name: "%off-deal" }]);
  });

  test("typing _, %, and backslash matches only literal characters", async () => {
    expect((await queryStartsWith("A_1")).json()).toEqual([{ id: 3, name: "A_10" }]);
    expect((await queryStartsWith("100%")).json()).toEqual([{ id: 5, name: "100%Pure" }]);
    expect((await queryStartsWith("a\\b")).json()).toEqual([{ id: 7, name: "a\\b" }]);
    expect((await queryStartsWith("end\\")).json()).toEqual([{ id: 8, name: "end\\" }]);
  });

  test("an app's own raw like filter is not escaped for it", async () => {
    const leading = buildFilterQs({ name: { like: "%off%" } }, ["id", "name"]);
    const res400 = await app.inject({ method: "GET", url: `/items?${leading}` });
    expect(res400.statusCode).toBe(400);
    expect(res400.json()).toEqual({ error: "filter.leading_wildcard_disallowed", field: "name" });

    const wild = buildFilterQs({ name: { like: "A_1%" }, sort: "id:asc" }, ["id", "name"]);
    const res200 = await app.inject({ method: "GET", url: `/items?${wild}` });
    expect(res200.statusCode).toBe(200);
    expect((res200.json() as { id: number }[]).map((r) => r.id)).toEqual([3, 4]);
  });
});
