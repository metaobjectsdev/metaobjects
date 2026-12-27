// The `agent` docs surface — the three pages an agent reads before touching a tier.
//
// What these tests are FOR, beyond "it renders": every one of them pins a way the surface
// could state something untrue. A page an agent is told to trust is worse than no page when
// it is wrong, so the assertions are about the claims, not the layout.

import { describe, test, expect } from "bun:test";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import type { MetaRoot } from "@metaobjectsdev/metadata";
import { agentDocsFile } from "../src/generators/agent-docs-file.js";
import { renderAgentSchemaPage } from "../src/generators/agent-schema-page.js";
import type { AgentSchemaInput, SchemaColumnLike } from "../src/generators/agent-schema-input.js";
import { makeRenderContext } from "../src/render-context.js";
import { buildPkMap } from "../src/pk-resolver.js";
import { buildRelationMap } from "../src/relation-resolver.js";
import type { GenContext } from "../src/generator.js";
import { CodegenError } from "../src/errors.js";
import {
  buildAgentUiFieldDescriptor,
  buildEntityUiDescriptor,
} from "../src/templates/entity-ui-descriptor.js";
import { VIEW_CONTEXT_FORM, VIEW_CONTEXT_GRID, viewForContext } from "../src/view-context.js";

async function load(model: unknown): Promise<MetaRoot> {
  const res = await new MetaDataLoader().load([
    new InMemoryStringSource(JSON.stringify(model), { id: "meta.json", format: "json" }),
  ]);
  expect(res.errors).toEqual([]);
  return res.root;
}

// `includeUiTier` defaults TRUE here because every model below describes a project whose
// suite emits forms and hooks; the page is gated on the RUN, not on the metadata, so the
// helper has to state which run it is. The false case is its own test.
function makeCtx(root: MetaRoot, apiPrefix = "", includeUiTier = true, includeEntityModule = true): GenContext {
  return {
    entities: root.objects(),
    loadedRoot: root,
    matches: () => true,
    config: { outDir: "/tmp", extStyle: "none", dbImport: "~/db", dialect: "sqlite", includeUiTier, includeEntityModule } as never,
    renderContext: makeRenderContext({
      dialect: "sqlite",
      loadedRoot: root,
      outDir: "/tmp",
      dbImport: "~/db",
      apiPrefix,
      pkMap: buildPkMap(root),
      relationMap: buildRelationMap(root),
    }),
    warn: () => {},
  };
}

async function emit(
  root: MetaRoot,
  opts?: Parameters<typeof agentDocsFile>[0],
  apiPrefix = "",
  includeUiTier = true,
  includeEntityModule = true,
): Promise<Map<string, string>> {
  const files = await agentDocsFile(opts).generate(makeCtx(root, apiPrefix, includeUiTier, includeEntityModule));
  return new Map(files.map((f) => [f.path, f.content]));
}

// A model with an entity that has a UI, a prompt payload that has none, and one claimed
// field. Deliberately small: each page is asserted on the claim it could get wrong.
const MODEL = {
  "metadata.root": {
    package: "acme::shop",
    children: [
      {
        "object.entity": {
          name: "Order",
          "@description": "A customer's placed order.",
          children: [
            { "source.rdb": { "@table": "orders" } },
            { "field.long": { name: "id", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            { "field.string": { name: "reference", "@required": true, "@filterable": true } },
            { "field.enum": { name: "status", "@values": ["open", "closed"] } },
            { "field.string": { name: "internalNote", "@formExclude": true } },
            {
              "layout.dataGrid": {
                name: "default",
                "@columns": ["reference", "status"],
                "@defaultSortField": "reference",
                "@defaultSortOrder": "desc",
                "@pageSize": 25,
              },
            },
          ],
        },
      },
      // No source ⇒ no endpoint ⇒ no generated UI. It must not appear on ui.md.
      {
        "object.value": {
          name: "OrderBlurbPayload",
          children: [{ "field.string": { name: "reference" } }],
        },
      },
      {
        "requirement.functional": {
          name: "orderReferenceIsStable",
          "@level": 5,
          "@status": "live",
          "@statement": "An order's reference never changes once issued",
          "@counterexample": "A reference rewritten by a later import",
          "@implementedBy": ["acme::shop::Order.reference"],
        },
      },
    ],
  },
};

describe("agent/ui.md", () => {
  test("documents only objects with a generated endpoint — never a sourceless value", async () => {
    const files = await emit(await load(MODEL));
    const ui = files.get("agent/ui.md");
    expect(ui).toBeDefined();
    expect(ui).toContain("acme::shop::Order");
    // The regression this replaces: gating on "has fields" put a prompt payload on the
    // page under a heading announcing an endpoint derived from its name — an address that
    // does not exist, stated as fact.
    expect(ui).not.toContain("OrderBlurbPayload");
    expect(ui).not.toContain("order_blurb_payloads");
  });

  test("names the control the FORM renders, and the enum is a dropdown", async () => {
    const ui = (await emit(await load(MODEL))).get("agent/ui.md") ?? "";
    expect(ui).toMatch(/\| `status` \|[^|]*\| `dropdown` \|/);
    expect(ui).toMatch(/\| `reference` \|[^|]*\| `text` \|/);
  });

  test("carries the three columns the descriptor does not: excluded, filter, sort", async () => {
    const ui = (await emit(await load(MODEL))).get("agent/ui.md") ?? "";
    // Asserted PER CELL. "the row contains a yes somewhere" passes when the flag landed in
    // the wrong column — and Excluded means the opposite of Filter/Sort, so a swap is
    // exactly the mistake worth catching.
    // `internalNote` is form-excluded and neither filterable nor sortable; `reference` is
    // filterable and therefore sortable by the documented default, which is the RESOLVED
    // answer a caller needs.
    const cellsOf = (name: string): string[] => {
      const row = ui.split("\n").find((l) => l.startsWith(`| \`${name}\``)) ?? "";
      return row.split("|").map((c) => c.trim());
    };
    // [ "", field, label, control, htmlType, rules, excluded, filter, sort, "" ]
    const note = cellsOf("internalNote");
    expect([note[6], note[7], note[8]]).toEqual(["yes", "", ""]);
    const ref = cellsOf("reference");
    expect([ref[6], ref[7], ref[8]]).toEqual(["", "yes", "yes"]);
  });

  test("renders the declared grid", async () => {
    const ui = (await emit(await load(MODEL))).get("agent/ui.md") ?? "";
    expect(ui).toContain("**Grid `default`**");
    expect(ui).toContain("default sort: `reference:desc`");
    expect(ui).toContain("page size: 25");
  });

  test("the grid's default sort line always carries a direction, including a FIELD-declared one", async () => {
    // MODEL above declares BOTH layout attrs, so it can only ever show the explicit
    // path — the same blind spot that let the grid tier ship with no read for
    // @sortableDefaultOrder. Here the grid names a field and gives NO order, and the
    // ORDER comes from the field. A page that printed `reference` bare would tell an
    // agent the grid has no stated direction, when both the endpoint and the generated
    // grid in fact sort it descending — prose that disagrees with generated code is the
    // failure mode this whole surface exists to prevent.
    // The literal type inferred from MODEL narrows each child to exactly the keys that
    // literal happens to carry — the wrong shape for a fixture this test MUTATES, since
    // it sets an attr no MODEL node declares. A local structural view keeps every edit
    // type-checked without an `any` escape hatch, and `load()` takes `unknown`, so
    // nothing downstream needs the literal type back.
    type NodeBody = { name?: string; children?: MetaNode[]; [k: string]: unknown };
    type MetaNode = Record<string, NodeBody>;

    const model = structuredClone(MODEL) as unknown as {
      "metadata.root": { children: MetaNode[] };
    };
    // Both `!`s are guarded by the `in` predicate above: the fixture declares exactly one
    // object.entity, so the find hits and the key is present (noUncheckedIndexedAccess
    // still types the index read as optional).
    const entity = model["metadata.root"].children.find((c) => "object.entity" in c)![
      "object.entity"
    ]!;
    entity.children = (entity.children ?? [])
      .filter((c) => !("layout.dataGrid" in c))
      // The direction now has ONE source: the field. Nothing on the layout says asc|desc.
      .map((c) => {
        if (!("field.string" in c) || c["field.string"].name !== "reference") return c;
        c["field.string"]["@sortableDefaultOrder"] = "desc";
        return c;
      });
    entity.children.push({
      "layout.dataGrid": {
        name: "default",
        "@columns": ["reference", "status"],
        "@defaultSortField": "reference",
      },
    });

    const ui = (await emit(await load(model))).get("agent/ui.md") ?? "";
    expect(ui).toContain("default sort: `reference:desc`");
    // Never a bare field name — the resolved direction is always spelled out.
    expect(ui).not.toContain("default sort: `reference`");
  });
});

describe("agent/requirements.md", () => {
  test("the node index keys a MEMBER claim by its full address, not the bare name", async () => {
    const page = (await emit(await load(MODEL))).get("agent/requirements.md") ?? "";
    expect(page).toContain("## Node index");
    // ASSERT THE ROW, not the token. The embedded ledger under this index prints
    // `acme::shop::Order.reference` too (requirements-markdown renders every claim with
    // its dotted path), so a `toContain` on the address alone passes even if `nodeAddress`
    // regressed to the bare name — the one thing this index exists to get right. The
    // literal FQN is the retrieval key: `Order.reference` alone would collide with another
    // package's Order in a multi-package model.
    const row = page.split("\n").find((l) => l.startsWith("| `acme::shop::Order.reference`"));
    expect(row).toBeDefined();
    expect(row).toBe("| `acme::shop::Order.reference` | `field.string` | `orderReferenceIsStable` L5 (live) |");
  });

  test("embeds the ledger WITHOUT a second H1, so the outline survives", async () => {
    const page = (await emit(await load(MODEL))).get("agent/requirements.md") ?? "";
    const h1s = page.split("\n").filter((l) => /^# /.test(l));
    expect(h1s).toEqual(["# Requirements"]);
    expect(page).toContain("## The ledger");
    // The entry nests UNDER that section rather than escaping it as a sibling.
    expect(page).toContain("### orderReferenceIsStable");
  });

  test("emits NO file for a model with no ledger — the on-by-default contract", async () => {
    const noLedger = {
      "metadata.root": {
        package: "acme::shop",
        children: [
          {
            "object.entity": {
              name: "Order",
              children: [
                { "source.rdb": { "@table": "orders" } },
                { "field.long": { name: "id" } },
              ],
            },
          },
        ],
      },
    };
    const files = await emit(await load(noLedger));
    expect(files.has("agent/requirements.md")).toBe(false);
  });
});

describe("agent/schema.md", () => {
  // A hand-built input rather than a real snapshot: the surface takes the physical schema
  // as an ARGUMENT precisely so codegen-ts owns none of it, and a test that reached for
  // migrate-ts would be asserting the dependency the design removed. The real snapshot is
  // exercised end-to-end by the CLI's docs-drift integration test.
  const column = (name: string, over: Partial<SchemaColumnLike> = {}): SchemaColumnLike => ({
    name,
    nullable: false,
    ...over,
  });
  const input = (over: Partial<AgentSchemaInput> = {}): AgentSchemaInput => ({
    dialect: "postgres",
    tables: [
      {
        name: "orders",
        columns: [column("id", { identity: "increment" }), column("reference")],
        indexes: [{ name: "orders_reference_uk", columns: ["reference"], unique: true }],
        foreignKeys: [],
        checks: [],
        primaryKey: ["id"],
      },
    ],
    views: [],
    provenance: new Map([["public.orders", "acme::shop::Order"]]),
    columnType: (c) => (c.name === "id" ? "BIGINT" : "VARCHAR(64)"),
    qualify: (o) => `${o.schema ?? "public"}.${o.name}`,
    migrate: true,
    ...over,
  });

  // T1 — `meta migrate` is one option. Only a project that chose its dialect is told to run it;
  // any other project changes the schema with its own tool, fed by `meta schema`.
  test("the page names meta migrate only for a project that chose a migrate dialect", async () => {
    const withMigrate = renderAgentSchemaPage(await load(MODEL), input(), "snake_case");
    expect(withMigrate).toContain("Change the schema by changing the **metadata** and running `meta migrate`.");
    const without = renderAgentSchemaPage(await load(MODEL), input({ migrate: false }), "snake_case");
    expect(without).toContain("otherwise with the project's own migration tool, from the schema `meta schema` prints.");
    // A project that runs `meta migrate` without setting `migrate.dialect` is still told it may.
    expect(without).toContain("with `meta migrate` when the project uses it");
    expect(without).not.toContain("{{");
  });

  // F76 — a `btree (ts DESC)` recency index rendered as "on `ts`", reading as ascending on the
  // page whose stated job is "the physical shape of the database … read it before writing a
  // query, a migration, or anything that names a table or a column". The ordering IS the index
  // for that shape. `@where`, `@expr` and `@using` were all already rendered; `orders` was the
  // one member of the set the input type never carried.
  test("a DESC index says desc — the ordering is not decoration", async () => {
    const page = renderAgentSchemaPage(await load(MODEL), input({
      tables: [{
        name: "wake_events",
        columns: [column("id", { identity: "increment" }), column("ts"), column("device_id")],
        indexes: [
          { name: "wake_events_ts_idx", columns: ["ts"], unique: false, orders: ["desc"] },
          { name: "wake_events_device_idx", columns: ["device_id", "ts"], unique: false, orders: ["asc", "desc"] },
          { name: "wake_events_plain_idx", columns: ["device_id"], unique: false },
        ],
        foreignKeys: [], checks: [], primaryKey: ["id"],
      }],
    }), "snake_case");
    expect(page).toContain("`ts` desc");
    // Mixed directions are per-COLUMN: `(device_id ASC, ts DESC)` is a different index from
    // `(device_id, ts)`, and a reader deciding whether it serves their ORDER BY needs that.
    expect(page).toContain("`device_id`, `ts` desc");
    // An all-ascending index stays plain — `asc` everywhere would be noise, not information.
    expect(page).toMatch(/wake_events_plain_idx.*`device_id`/);
    expect(page).not.toContain("`device_id` asc");
  });

  test("a composite unique is labelled composite — a bare `unique` here would be false", async () => {
    const composite = input({
      tables: [
        {
          name: "orders",
          columns: [column("id"), column("reference"), column("status")],
          indexes: [
            { name: "orders_ref_status_uk", columns: ["reference", "status"], unique: true },
          ],
          foreignKeys: [],
          checks: [],
          primaryKey: ["id"],
        },
      ],
    });
    const page = (await emit(await load(MODEL), { schema: composite })).get("agent/schema.md") ?? "";
    // `reference` alone is NOT unique. Saying it is sends a reader to write a lookup that
    // returns more than one row.
    const row = page.split("\n").find((l) => l.startsWith("| `reference`")) ?? "";
    expect(row).toContain("unique (composite)");
    expect(row).not.toMatch(/\| unique \|/);
    // A single-column unique still reads plainly.
    const single = (await emit(await load(MODEL), { schema: input() })).get("agent/schema.md") ?? "";
    expect(single.split("\n").find((l) => l.startsWith("| `reference`")) ?? "").toContain("| unique |");
  });

  test("names the declaring object and maps each column back to its field", async () => {
    const files = await emit(await load(MODEL), { schema: input() });
    const page = files.get("agent/schema.md") ?? "";
    expect(page).toContain("Declared by `acme::shop::Order`.");
    // The column→field mapping is the one thing the snapshot alone cannot supply, and it
    // is what an agent needs to go from a query it is reading to the metadata to edit.
    expect(page).toMatch(/\| `reference` \| `reference` \| `field.string` \| `VARCHAR\(64\)` \|/);
    expect(page).toContain("auto-increment");
    expect(page).toContain("orders_reference_uk");
  });

  test("nudges when the model declares no description — the highest-value content", async () => {
    const page = (await emit(await load(MODEL), { schema: input() })).get("agent/schema.md") ?? "";
    // The MODEL's `@description` lives on the entity, but this page reads descriptions off
    // the SNAPSHOT (where migrate threads them to emit COMMENT ON), and this hand-built
    // input carries none — so the nudge is correct here and its absence below proves it is
    // conditional rather than unconditional boilerplate.
    expect(page).toContain("Nothing in this model declares a `description`");

    const described = input({
      tables: [
        {
          name: "orders",
          description: "A customer's placed order.",
          columns: [column("id"), column("reference", { description: "The public order id." })],
          indexes: [],
          foreignKeys: [],
          checks: [],
          primaryKey: ["id"],
        },
      ],
    });
    const withDesc = (await emit(await load(MODEL), { schema: described })).get("agent/schema.md") ?? "";
    expect(withDesc).not.toContain("Nothing in this model declares a `description`");
    expect(withDesc).toContain("> A customer's placed order.");
    expect(withDesc).toContain("- `reference` — The public order id.");
  });

  test("cites the migrations instead of restating the DDL", async () => {
    const page = (await emit(await load(MODEL), { schema: input() })).get("agent/schema.md") ?? "";
    // The negative alone cannot fail — no input makes this renderer emit DDL. Pinned WITH
    // the positive half, so the pair says "it described the table AND did not restate the
    // statement", which is the property, and a renderer that emitted nothing at all would
    // now fail rather than pass on the absence.
    expect(page).toContain("The **DDL is not repeated here.**");
    expect(page).toContain("### `orders`");
    expect(page).toMatch(/\| `reference` \| `reference` \|/);
    expect(page).not.toContain("CREATE TABLE");
    expect(page).not.toContain("ALTER TABLE");
  });

  test("emits the model-only schema page when no schema is supplied", async () => {
    const files = await emit(await load(MODEL));
    const page = files.get("agent/schema.md") ?? "";
    // Built from the docs view, as every port writes it: no SQL type, no physical facts.
    expect(page).toContain("The tables, columns and keys this model declares.");
    // The other two still emit — a missing dialect must not take the whole surface down.
    expect(files.has("agent/ui.md")).toBe(true);
    expect(files.has("agent/requirements.md")).toBe(true);
  });

  test("renders nothing at all for an empty schema", async () => {
    expect(renderAgentSchemaPage(await load(MODEL), input({ tables: [], views: [] }), "snake_case")).toBe("");
  });
});

// A model exercising the shapes whose ENDPOINT, CONTROL or SCHEMA claim the page used to
// state wrongly: a TPH hierarchy (mounted under its base, never at its own name), a
// multi-word projection (whose segment is separated and irregularly pluralized), a `field.object`
// (rendered as a nested sub-form, not an input), a sourceless value carrying an enum (no
// column anywhere), and two relationships whose cardinality reads in opposite directions.
const SHAPES = {
  "metadata.root": {
    package: "acme::fleet",
    children: [
      {
        "object.entity": {
          name: "Owner",
          children: [
            { "source.rdb": { "@table": "owners" } },
            { "field.long": { name: "id", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
            { "field.string": { name: "name", "@required": true } },
            { "field.enum": { name: "tier", "@values": ["standard", "fleet"] } },
            {
              "relationship.aggregation": {
                name: "vehicles", "@cardinality": "many", "@objectRef": "Vehicle",
              },
            },
          ],
        },
      },
      {
        "object.entity": {
          name: "Vehicle",
          "@discriminator": "kind",
          children: [
            { "source.rdb": { "@table": "vehicles" } },
            { "field.long": { name: "id", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
            { "field.string": { name: "kind", "@required": true } },
            { "field.long": { name: "ownerId" } },
            { "identity.reference": { name: "ownerRef", "@fields": "ownerId", "@references": "Owner" } },
            {
              "relationship.association": {
                name: "owner", "@cardinality": "one", "@objectRef": "Owner",
              },
            },
            { "field.object": { name: "registeredTo", "@objectRef": "acme::fleet::Party" } },
            { "field.object": { name: "prior", isArray: true, "@objectRef": "acme::fleet::Party" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Car",
          extends: "Vehicle",
          "@discriminatorValue": "Car",
          children: [{ "field.int": { name: "doors" } }],
        },
      },
      // A sourceless value: it has no column anywhere, so its enum must not appear under
      // the schema page's Enums section, and it has no endpoint so it is not on ui.md.
      {
        "object.value": {
          name: "Party",
          children: [
            { "field.string": { name: "name" } },
            { "field.enum": { name: "kind", "@values": ["person", "company"] } },
          ],
        },
      },
      {
        "object.projection": {
          name: "OwnerSummary",
          children: [
            { "source.rdb": { "@kind": "view", "@view": "v_owner_summary" } },
            { "field.long": { name: "id", extends: "Owner.id" } },
            { "identity.primary": { name: "pk", extends: "Owner.pk" } },
            {
              "field.string": {
                name: "name",
                children: [{ "origin.passthrough": { "@from": "Owner.name" } }],
              },
            },
          ],
        },
      },
    ],
  },
};

describe("agent/ui.md — the endpoint it prints", () => {
  test("a TPH subtype is documented at the path the routes MOUNT it at", async () => {
    const ui = (await emit(await load(SHAPES))).get("agent/ui.md") ?? "";
    // `routes-file.ts` mounts the hierarchy from the BASE: the union at `Vehicle.$path`
    // and each subtype at `<base>/<lowercased @discriminatorValue>`. `Car` has no routes
    // file of its own, so `/cars` — its own `$path` — is an address nothing serves.
    expect(ui).toContain("Endpoint `/vehicles/car`.");
    expect(ui).not.toContain("`/cars`");
  });

  test("a TPH discriminator BASE is documented as having no form, not as writable", async () => {
    const ui = (await emit(await load(SHAPES))).get("agent/ui.md") ?? "";
    // `Vehicle` has a writable SOURCE but no write ENDPOINT (its mount is list/get only),
    // and gets NO form: the
    // form generator skips a discriminator base outright (you cannot create a base) and
    // the polymorphic mount is read-only by construction. Asking `servesWriteApi` here
    // announced a form for it. Its subtype `Car` DOES get one.
    expect(ui).toContain(
      "Endpoint `/vehicles` — **no form is generated** for a discriminator base — its own " +
        "mount is list/get only, and each concrete subtype below has its own form.",
    );
    expect(ui).toContain("Endpoint `/vehicles/car`.");
    // A read-only projection keeps its own reason.
    expect(ui).toContain("Endpoint `/owner_summaries` — **no form is generated** (read-only).");
  });

  test("a multi-word projection's endpoint is the segment its const emits", async () => {
    const ui = (await emit(await load(SHAPES))).get("agent/ui.md") ?? "";
    // `renderProjectionDecl` emits `$path: "/owner_summaries"` and the read-only routes
    // mount `OwnerSummary.$path`. A projection takes the SAME rule as an entity now, so
    // this no longer separates two spellings; what it still catches is a page printing an
    // unseparated or naively-pluralized segment. `OwnerSummary` is multi-word AND ends
    // consonant+y, so both wrong spellings are distinguishable here.
    expect(ui).toContain("Endpoint `/owner_summaries`");
    expect(ui).not.toContain("/owner-summaries");
    expect(ui).not.toContain("/ownersummaries");
    expect(ui).not.toContain("/ownersummarys");
  });
});

describe("agent/ui.md — the control it prints", () => {
  test("a resolvable `field.object` is a nested sub-form, never a text input", async () => {
    const ui = (await emit(await load(SHAPES))).get("agent/ui.md") ?? "";
    const cells = (name: string): string[] =>
      (ui.split("\n").find((l) => l.startsWith(`| \`${name}\``)) ?? "").split("|").map((c) => c.trim());
    // The form generator recurses into `Party` as a <fieldset> and emits no input at all,
    // so the field's view kind (`text`, the subtype fallback) is not the control.
    expect(cells("registeredTo")[3]).toBe("nested sub-form");
    expect(cells("prior")[3]).toBe("nested sub-form (repeatable)");
    // And no HTML input type, because there is no <input>.
    expect(cells("registeredTo")[4]).toBe("");
    expect(ui).toContain("- `registeredTo` — expands `Party`.");
    expect(ui).toContain("- `prior` — expands `Party`, one group per element.");
  });
});

describe("agent/schema.md — the claims it makes about the model", () => {
  // The snapshot the fleet model produces, hand-built for the same reason the one above
  // is: this surface takes the physical schema as an ARGUMENT so codegen-ts owns none of
  // it. `owners` and `vehicles` are tables; `v_owner_summary` is a view. `Party` is in the
  // model and in NO table, which is the point.
  const fleetSchema = (): AgentSchemaInput => ({
    dialect: "postgres",
    tables: [
      {
        name: "owners",
        columns: [
          { name: "id", nullable: false, identity: "increment" },
          { name: "name", nullable: false },
          { name: "tier", nullable: true },
        ],
        indexes: [],
        foreignKeys: [],
        checks: [{ name: "owners_tier_check", expression: "tier IN ('standard','fleet')" }],
        primaryKey: ["id"],
      },
      {
        name: "vehicles",
        columns: [
          { name: "id", nullable: false, identity: "increment" },
          { name: "kind", nullable: false },
          { name: "owner_id", nullable: true },
          { name: "doors", nullable: true },
        ],
        indexes: [],
        foreignKeys: [
          { name: "vehicles_owner_fk", columns: ["owner_id"], refTable: "owners", refColumns: ["id"] },
        ],
        checks: [],
        primaryKey: ["id"],
      },
    ],
    views: [{ name: "v_owner_summary" }],
    provenance: new Map([
      ["public.owners", "acme::fleet::Owner"],
      ["public.vehicles", "acme::fleet::Vehicle"],
      ["public.v_owner_summary", "acme::fleet::OwnerSummary"],
    ]),
    columnType: () => "TEXT",
    qualify: (o) => `${o.schema ?? "public"}.${o.name}`,
    migrate: true,
  });

  test("the Enums section covers only enums the physical schema HOLDS", async () => {
    const page = (await emit(await load(SHAPES), { schema: fleetSchema() })).get("agent/schema.md") ?? "";
    // `Owner.tier` is a real column on a real table.
    expect(page).toContain("| `acme::fleet::Owner.tier` |");
    // `Party` is a sourceless `object.value`: it has no column anywhere, so a row for it
    // on the page that describes the DATABASE asserts a column that does not exist. The
    // walk used to cover every loaded object — abstracts and projections included.
    expect(page).not.toContain("acme::fleet::Party.kind");
  });

  test("the Enums section names the constant to import, on both the physical and the model-only page", async () => {
    const root = await load(SHAPES);
    for (const opts of [{ schema: fleetSchema() }, undefined]) {
      const page = (await emit(root, opts)).get("agent/schema.md") ?? "";
      expect(page).toContain("| Field | Members | Storage | Constant |\n|---|---|---|---|\n");
      expect(page).toContain("| `acme::fleet::Owner.tier` | `standard`, `fleet` | string-backed | `OwnerTierEnum` |");
      expect(page).toContain("`<Constant>.enum.<member>`");
    }
  });

  test("the Enums section leaves out the Constant column and sentence when the run has no entity generator", async () => {
    const root = await load(SHAPES);
    for (const opts of [{ schema: fleetSchema() }, undefined]) {
      const page = (await emit(root, opts, "", true, false)).get("agent/schema.md") ?? "";
      expect(page).toContain("| Field | Members | Storage |\n|---|---|---|\n");
      expect(page).toContain("| `acme::fleet::Owner.tier` | `standard`, `fleet` | string-backed |");
      expect(page).not.toContain("| Constant |");
      expect(page).not.toContain("`<Constant>.enum.<member>`");
    }
  });

  test("an inherited TPH discriminator enum is listed once, on its base", async () => {
    const tph = await load({
      "metadata.root": {
        package: "acme::pay",
        children: [
          {
            "object.entity": {
              name: "Payment",
              "@discriminator": "kind",
              children: [
                { "source.rdb": { "@table": "payments" } },
                { "field.long": { name: "id", "@required": true } },
                { "field.enum": { name: "kind", "@values": ["card", "bank"] } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
              ],
            },
          },
          {
            "object.entity": {
              name: "CardPayment",
              extends: "Payment",
              "@discriminatorValue": "card",
              children: [{ "field.string": { name: "last4" } }],
            },
          },
          {
            "object.entity": {
              name: "BankPayment",
              extends: "Payment",
              "@discriminatorValue": "bank",
              children: [{ "field.string": { name: "routing" } }],
            },
          },
        ],
      },
    });
    const paySchema: AgentSchemaInput = {
      dialect: "sqlite",
      migrate: true,
      tables: [
        {
          name: "payments",
          columns: [
            { name: "id", logicalType: "long", nullable: false },
            { name: "kind", logicalType: "enum", nullable: false },
            { name: "last4", logicalType: "string", nullable: true },
            { name: "routing", logicalType: "string", nullable: true },
          ],
          primaryKey: ["id"],
          foreignKeys: [],
          indexes: [],
          checks: [],
        },
      ],
      views: [],
      provenance: new Map([["payments", "acme::pay::Payment"]]),
      qualify: (t) => t.name,
      columnType: (c) => c.logicalType.toUpperCase(),
    };
    const page = (await emit(tph, { schema: paySchema })).get("agent/schema.md") ?? "";
    expect(page).toContain("| `acme::pay::Payment.kind` | `card`, `bank` | string-backed | `PaymentKindEnum` |");
    expect(page).not.toContain("CardPayment.kind");
    expect(page).not.toContain("BankPayment.kind");
  });

  test("the Enums section does not promise a CHECK the database may not carry", async () => {
    const page = (await emit(await load(SHAPES), { schema: fleetSchema() })).get("agent/schema.md") ?? "";
    // The old copy said flatly "The column carries a `CHECK`, so a value outside the set
    // is refused by the database" — untrue for an `@isArray` enum (migrate skips it) and
    // for a view column, and a SECOND derivation of `table.checks`, which is on the page
    // already and is the truth.
    expect(page).not.toContain("so a value outside the set is refused by the database");
    expect(page).toContain("that table's **Checks** above");
    expect(page).toContain("- `owners_tier_check`");
  });

  test("cardinality reads from the DECLARING side — `one` is many-to-one, never one-to-one", async () => {
    const page = (await emit(await load(SHAPES), { schema: fleetSchema() })).get("agent/schema.md") ?? "";
    // `@cardinality: one` means THIS entity holds the FK: many vehicles → one owner. The
    // old label said one-to-one, which is the direction that makes a reader write a lookup
    // expecting a single vehicle per owner.
    expect(page).toContain("- `acme::fleet::Vehicle.owner` · `association` · many-to-one → `Owner`");
    expect(page).toContain("- `acme::fleet::Owner.vehicles` · `aggregation` · one-to-many → `Vehicle`");
    expect(page).not.toContain("one-to-one");
  });

  // FR-044 no-churn: the Views intro names a report only when a report-backed view is on the
  // page. A projection-only model must keep the wording it had before reports existed, or
  // `meta verify --docs` flags drift after an upgrade.
  test("the Views intro of a model with no report view is the pre-report sentence, byte for byte", async () => {
    const page = (await emit(await load(SHAPES), { schema: fleetSchema() })).get("agent/schema.md") ?? "";
    expect(page).toContain(
      "## Views\n\n" +
        "A view is generated from its projection's `origin.*` children — it is derived, never hand-written. " +
        "Editing the view SQL directly is drift the tool cannot see.\n\n",
    );
    expect(page).not.toContain("report");
  });

  test("the Views intro names a report's dimensions and measures once a report view is on the page", async () => {
    // The report's view is on the page, so the intro names reports too. The SAME schema
    // against a model without the report keeps the pre-report sentence: the wording keys on
    // a view-backed `object.report` owning one of the page's views, read from the model.
    const billing = (withReport: boolean) => ({
      "metadata.root": {
        package: "acme::billing",
        children: [
          { "object.entity": { name: "Invoice", children: [
            { "source.rdb": { "@table": "invoices" } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "status" } },
            { "identity.primary": { name: "id", "@fields": ["id"] } },
            { "dimension.attribute": { name: "invoiceStatus", "@of": "Invoice.status" } },
            { "measure.aggregate": { name: "invoiceCount", "@agg": "count", "@of": "Invoice.id" } },
          ] } },
          ...(withReport
            ? [{ "object.report": { name: "StatusTotals", "@from": "Invoice",
                "@dimensions": ["invoiceStatus"], "@measures": ["invoiceCount"],
                children: [{ "source.rdb": { "@kind": "view", "@view": "v_status_totals" } }] } }]
            : []),
        ],
      },
    });
    const schema: AgentSchemaInput = {
      dialect: "postgres",
      tables: [],
      views: [{ name: "v_status_totals" }],
      provenance: new Map([["public.v_status_totals", "acme::billing::StatusTotals"]]),
      columnType: () => "TEXT",
      qualify: (o) => `${o.schema ?? "public"}.${o.name}`,
      migrate: true,
    };
    const withReport = renderAgentSchemaPage(await load(billing(true)), schema, "snake_case");
    expect(withReport).toContain(
      "A view is generated from its projection's `origin.*` children or its report's dimensions and measures — " +
        "it is derived, never hand-written. ",
    );
    const without = renderAgentSchemaPage(await load(billing(false)), schema, "snake_case");
    expect(without).toContain("A view is generated from its projection's `origin.*` children — it is derived, never hand-written. ");
    expect(without).not.toContain("report's");
  });

  test("a view carries its `origin.*` lineage, which is what makes it a derived artifact", async () => {
    const page = (await emit(await load(SHAPES), { schema: fleetSchema() })).get("agent/schema.md") ?? "";
    expect(page).toContain("## Views");
    expect(page).toContain("### `v_owner_summary`");
    expect(page).toContain("Declared by `acme::fleet::OwnerSummary`.");
    expect(page).toContain("| `name` | passthrough from `Owner.name` |");
  });
});

describe("agent/ui.md — the address, in full", () => {
  test("the endpoint carries the project's apiPrefix, because the routes mount under it", async () => {
    const ui = (await emit(await load(SHAPES), undefined, "/api")).get("agent/ui.md") ?? "";
    // `routes-file.ts` registers every mount inside `{ prefix: apiPrefix }`, so a project
    // configuring `/api` serves `/api/vehicles/car` and NOTHING at `/vehicles/car`. This
    // page states its heading is the address the routes mount at; omitting the prefix made
    // that promise false for every project that sets one.
    expect(ui).toContain("Endpoint `/api/vehicles/car`.");
    expect(ui).toContain("Endpoint `/api/owner_summaries`");
    expect(ui).not.toContain("Endpoint `/vehicles/car`.");
  });

  test("a @discriminator with NO concrete subtype is not called a discriminator base", async () => {
    // A refactor-in-progress shape: `routes-file.ts` emits the VANILLA full-CRUD file for
    // it (its TPH branch needs at least one concrete subtype), so it HAS a write endpoint
    // and "each concrete subtype below has its own form" would name subtypes that do not
    // exist. `isTphDiscriminatorBase` — the predicate routes itself switches on — is the
    // one that knows the difference; `@discriminator` being present is not.
    const lone = {
      "metadata.root": {
        package: "acme::fleet",
        children: [
          {
            "object.entity": {
              name: "Vehicle",
              "@discriminator": "kind",
              children: [
                { "source.rdb": { "@table": "vehicles" } },
                { "field.long": { name: "id", "@required": true } },
                { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
                { "field.string": { name: "kind", "@required": true } },
              ],
            },
          },
        ],
      },
    };
    const ui = (await emit(await load(lone))).get("agent/ui.md") ?? "";
    expect(ui).not.toContain("discriminator base");
    // Nor "(read-only)" — the routes ARE the ordinary full CRUD set here; only the FORM
    // generator declines it. Both halves of that are said.
    expect(ui).not.toContain("(read-only)");
    expect(ui).toContain("the form generator declines any object declaring `@discriminator`");
    expect(ui).toContain("Its routes are the ordinary full CRUD set.");
  });
});

describe("the seven attributes codegen no longer reads", () => {
  // Each was read as an override by `entity-ui-descriptor.ts` and is registered by NO
  // provider, so `meta verify` — which loads STRICT (ADR-0023, #96) — refuses any model
  // authoring one. `meta gen` and `meta docs` do NOT load strict, which is exactly why
  // reading them was worse than useless: codegen honoured vocabulary the project's own
  // drift gate rejects, so the two halves of the product disagreed about the same model.
  //
  // This pins the REASON the reads went, which is the thing that could silently stop being
  // true: if one of these were ever registered, this test fails and the decision gets
  // re-made deliberately rather than by drift.
  const cases: { attr: string; model: unknown }[] = [
    {
      attr: "@routePath",
      model: {
        "metadata.root": {
          package: "acme",
          children: [{ "object.entity": { name: "A", "@routePath": "/custom", children: [
            { "source.rdb": { "@table": "a" } },
            { "field.long": { name: "id" } },
          ] } }],
        },
      },
    },
    ...["placeholder", "helpText", "htmlType"].map((attr) => ({
      attr: `@${attr} (view)`,
      model: {
        "metadata.root": {
          package: "acme",
          children: [{ "object.entity": { name: "A", children: [
            { "source.rdb": { "@table": "a" } },
            { "field.string": { name: "s", children: [{ "view.text": { name: "form", [`@${attr}`]: "x" } }] } },
          ] } }],
        },
      },
    })),
    ...["message", "minMessage", "maxMessage"].map((attr) => ({
      attr: `@${attr} (validator)`,
      model: {
        "metadata.root": {
          package: "acme",
          children: [{ "object.entity": { name: "A", children: [
            { "source.rdb": { "@table": "a" } },
            { "field.string": { name: "s", children: [
              { "validator.length": { name: "len", "@min": 1, "@max": 5, [`@${attr}`]: "x" } },
            ] } },
          ] } }],
        },
      },
    })),
  ];

  for (const { attr, model } of cases) {
    test(`${attr} does not load — no provider registers it`, async () => {
      const res = await new MetaDataLoader({ strict: true }).load([
        new InMemoryStringSource(JSON.stringify(model), { id: "meta.json", format: "json" }),
      ]);
      expect(res.errors.map(String).join("\n")).toMatch(/Unknown attribute/);
    });
  }
});

// F75 — `agent/ui.md` is gated on the RUN, not on the metadata.
//
// The page's own predicate (`hasUiSurface` = `servesReadApi`) answers "could a UI be
// generated for this object?" and can never answer "does this run generate one?". An
// estate with `generators: []`, no `view.*` node and no route anywhere got a confident
// page: a control/HTML-type/rules table per entity for forms that do not exist, and
// `Endpoint /wake_events` for an address nothing serves — read by an audience the surface
// explicitly instructs to trust it BEFORE touching a tier.
describe("agent/ui.md — gated on the run, not the metadata", () => {
  test("a model whose objects all serve a read API still emits NO ui.md when no UI generator is in the run", async () => {
    const root = await load(MODEL);
    // Same model, same objects, same `hasUiSurface` verdict — only the run differs.
    expect((await emit(root, undefined, "", true)).has("agent/ui.md")).toBe(true);
    expect((await emit(root, undefined, "", false)).has("agent/ui.md")).toBe(false);
  });

  test("ui.md is the ONLY page suppressed — a headless project keeps the artifacts that ARE true for it", async () => {
    // The finding turns on this: `agent/schema.md` was the single most valuable page the
    // release offered that estate, which is what made the sibling page's confidence cost
    // more, not less. Suppressing ui.md must not suppress its siblings, so the difference
    // between the two runs is asserted as a SET rather than one page at a time.
    const root = await load(MODEL);
    const withUi = [...(await emit(root, undefined, "", true)).keys()].sort();
    const without = [...(await emit(root, undefined, "", false)).keys()].sort();
    expect(withUi.filter((p) => !without.includes(p))).toEqual(["agent/ui.md"]);
    expect(without.filter((p) => !withUi.includes(p))).toEqual([]);
    expect(without.length).toBeGreaterThan(0);
  });
});

// A docs-only project (its own config generates no UI; a SEPARATE config generates
// it) lost `agent/ui.md` with no signal at all: `meta gen` exited 0 and listed only the
// pages it wrote. `agentDocsFile()` now advises through `ctx.warn` whenever the model has
// a UI surface (renderAgentUiPage would have written something) but the run skips it.
describe("agent/ui.md not written: advisory through ctx.warn", () => {
  test("warns once when the model has a UI surface but includeUiTier is off", async () => {
    const root = await load(MODEL);
    const warnings: string[] = [];
    const ctx: GenContext = { ...makeCtx(root, "", false), warn: (m) => warnings.push(m) };
    const files = await agentDocsFile().generate(ctx);
    expect(files.some((f) => f.path === "agent/ui.md")).toBe(false);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("agent/ui.md not written");
    expect(warnings[0]).toContain("includeUiTier: true");
  });

  test("does not warn when includeUiTier is on — the page is written instead", async () => {
    const root = await load(MODEL);
    const warnings: string[] = [];
    const ctx: GenContext = { ...makeCtx(root, "", true), warn: (m) => warnings.push(m) };
    const files = await agentDocsFile().generate(ctx);
    expect(files.some((f) => f.path === "agent/ui.md")).toBe(true);
    expect(warnings).toEqual([]);
  });

  test("does not warn when the model has no UI surface at all — nothing was skipped", async () => {
    const noUiModel = {
      "metadata.root": {
        package: "acme::ai",
        children: [
          { "object.value": { name: "Payload", children: [{ "field.string": { name: "q" } }] } },
        ],
      },
    };
    const root = await load(noUiModel);
    const warnings: string[] = [];
    const ctx: GenContext = { ...makeCtx(root, "", false), warn: (m) => warnings.push(m) };
    await agentDocsFile().generate(ctx);
    expect(warnings).toEqual([]);
  });
});

describe("agent/ui.md — inherited field with two named views and no group.views", () => {
  const MULTI_VIEW_MODEL = {
    "metadata.root": {
      package: "acme::shop",
      children: [
        {
          "object.entity": {
            name: "Tracked",
            abstract: true,
            children: [
              {
                "field.long": {
                  name: "id",
                  children: [
                    { "view.text": { name: "plain" } },
                    { "view.hotlink": { name: "link" } },
                  ],
                },
              },
              { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            ],
          },
        },
        // Inherits `id` (with `plain` + `link` views) via entity extends, declares NO group.views.
        {
          "object.entity": {
            name: "Customer",
            extends: "acme::shop::Tracked",
            children: [
              { "source.rdb": { "@table": "customers" } },
              { "field.string": { name: "name", "@required": true } },
            ],
          },
        },
        // Inherits `id` via field-level extends, declares NO group.views.
        {
          "object.entity": {
            name: "Invoice",
            children: [
              { "source.rdb": { "@table": "invoices" } },
              { "field.long": { name: "id", extends: "acme::shop::Tracked.id" } },
              { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
              { "field.string": { name: "number", "@required": true } },
            ],
          },
        },
        // Sibling that DOES declare group.views — keeps its exact single-view default behavior.
        {
          "object.entity": {
            name: "Order",
            extends: "acme::shop::Tracked",
            children: [
              { "source.rdb": { "@table": "orders" } },
              { "field.string": { name: "reference", "@required": true } },
              { "group.views": { name: "list", "@views": ["id", "id.link", "reference"] } },
            ],
          },
        },
      ],
    },
  };

  test("agentDocsFile() generates agent pages and ui.md names both views for entities without group.views", async () => {
    const root = await load(MULTI_VIEW_MODEL);
    const files = await emit(root, undefined, "", true);
    expect(files.has("agent/schema.md")).toBe(true);
    const ui = files.get("agent/ui.md");
    expect(ui).toBeDefined();

    for (const entityKey of ["acme::shop::Customer", "acme::shop::Invoice"]) {
      const start = ui!.indexOf(`## \`${entityKey}\``);
      expect(start).toBeGreaterThan(-1);
      const nextHeading = ui!.indexOf("\n## `", start + 1);
      const section = nextHeading === -1 ? ui!.slice(start) : ui!.slice(start, nextHeading);
      const idRow = section.split("\n").find((l) => l.startsWith("| `id` |"));
      expect(idRow).toBeDefined();
      const cells = idRow!.split("|").map((c) => c.trim());
      // Control cell (index 3) names both declared views (`plain` and `link`) with their controls.
      expect(cells[3]).toContain("plain");
      expect(cells[3]).toContain("text");
      expect(cells[3]).toContain("link");
      expect(cells[3]).toContain("hotlink");
      // HTML type cell (index 4) stays empty when no single form view is selected.
      expect(cells[4]).toBe("");
    }

    // Order declares group.views, so its `id` row keeps the single default control (`text`).
    const orderStart = ui!.indexOf("## `acme::shop::Order`");
    expect(orderStart).toBeGreaterThan(-1);
    const orderSection = ui!.slice(orderStart);
    const orderIdRow = orderSection.split("\n").find((l) => l.startsWith("| `id` |"));
    expect(orderIdRow).toBeDefined();
    expect(orderIdRow!.split("|").map((c) => c.trim())[3]).toBe("`text`");

    // Headless run (includeUiTier: false) also succeeds without throwing CodegenError.
    const headlessFiles = await emit(root, undefined, "", false);
    expect(headlessFiles.has("agent/schema.md")).toBe(true);
    expect(headlessFiles.has("agent/ui.md")).toBe(false);
  });

  test("viewForContext and buildEntityUiDescriptor still throw CodegenError where a screen must choose one view", async () => {
    const root = await load(MULTI_VIEW_MODEL);
    const customer = root.objects().find((o) => o.name === "Customer")!;
    const customerId = customer.fields().find((f) => f.name === "id")!;
    expect(() => viewForContext(customerId, VIEW_CONTEXT_FORM, customer)).toThrow(CodegenError);
    expect(() => viewForContext(customerId, VIEW_CONTEXT_GRID, customer)).toThrow(CodegenError);
    expect(() => buildEntityUiDescriptor(customer, root)).toThrow(CodegenError);
  });

  test("two unnamed views without group.views still throw CodegenError in agentDocsFile()", async () => {
    const unnamedModel = {
      "metadata.root": {
        package: "acme::shop",
        children: [
          {
            "object.entity": {
              name: "Broken",
              children: [
                { "source.rdb": { "@table": "broken" } },
                {
                  "field.string": {
                    name: "title",
                    children: [{ "view.text": {} }, { "view.textarea": {} }],
                  },
                },
              ],
            },
          },
        ],
      },
    };
    const root = await load(unnamedModel);
    await expect(emit(root, undefined, "", true)).rejects.toThrow(CodegenError);
  });

  test("buildAgentUiFieldDescriptor rethrows unrelated CodegenError even when a field has multiple named views", async () => {
    const root = await load(MULTI_VIEW_MODEL);
    // Order declares group.views over `id` (`plain` + `link`), so `hasAmbiguousNamedViewsForContext`
    // is false; an unrelated CodegenError from field metadata resolution must not be swallowed.
    const order = root.objects().find((o) => o.name === "Order")!;
    const orderId = order.fields().find((f) => f.name === "id")!;
    const sentinel = new CodegenError("unrelated descriptor failure", { code: "ERR_TEST_SENTINEL" });
    const throwingField = Object.create(orderId, {
      validators: {
        value: () => {
          throw sentinel;
        },
      },
    });
    expect(() => buildAgentUiFieldDescriptor(throwingField, root, order)).toThrow(sentinel);

    // Likewise on Customer (no group.views, two named views), a CodegenError from validators
    // must propagate instead of being masked as named views.
    const customer = root.objects().find((o) => o.name === "Customer")!;
    const customerId = customer.fields().find((f) => f.name === "id")!;
    const throwingCustomerField = Object.create(customerId, {
      validators: {
        value: () => {
          throw sentinel;
        },
      },
    });
    expect(() => buildAgentUiFieldDescriptor(throwingCustomerField, root, customer)).toThrow(sentinel);
  });
});
