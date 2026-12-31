import { describe, it, expect } from "bun:test";
import { proveTogether } from "@metaobjectsdev/conformance/proof";
import {
  toPascalColumn,
  applyColumnNamingStrategy,
  applyTableNamingRule,
  columnNamingStrategy,
  tableNamingRule,
  registerColumnNamingStrategy,
  registerTableNamingRule,
  registeredColumnNamingStrategies,
  registeredTableNamingRules,
  resetNamingStrategiesForTesting,
  isRegisteredColumnNamingStrategy,
  isRegisteredTableNamingRule,
  unknownNamingStrategyMessage,
  BUILTIN_COLUMN_NAMING_STRATEGIES,
  BUILTIN_TABLE_NAMING_RULES,
} from "../src/naming.js";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MetaDataLoader } from "../src/loader/meta-data-loader.js";
import { InMemoryStringSource } from "../src/loader/meta-data-source.js";
import {
  resolveTableSchema, resolveTableName, primaryRdbSource,
  pluralize, pluralizeTableNameLegacy, collectionSegmentOf,
} from "../src/naming.js";
import { MetaModelError } from "../src/errors.js";
import { MetaObject } from "../src/core/object/meta-object.js";
import type { MetaSource } from "../src/persistence/source/meta-source.js";
import { isMetaSource } from "../src/shared/node-guards.js";
import { SOURCE_ROLE_PRIMARY } from "../src/persistence/source/source-constants.js";

async function load(doc: unknown) {
  const loader = new MetaDataLoader();
  const { root } = await loader.load([
    new InMemoryStringSource(JSON.stringify(doc), { id: "test.json" }),
  ]);
  return root;
}

describe("resolveTableSchema", () => {
  it("returns the explicit @schema attr when present on source.rdb (writable)", async () => {
    const root = await load({
      "metadata.root": {
        package: "acme",
        children: [
          {
            "object.entity": {
              name: "Order",
              children: [
                { "source.rdb": { "@table": "orders", "@schema": "sales" } },
              ],
            },
          },
        ],
      },
    });
    const entity = root.ownChildren().find((c) => c.name === "Order")!;
    expect(resolveTableSchema(entity)).toBe("sales");
  });

  it("returns undefined when @schema is omitted (default-aware callers decide what 'undefined' means)", async () => {
    const root = await load({
      "metadata.root": {
        package: "acme",
        children: [
          {
            "object.entity": {
              name: "Order",
              children: [
                { "source.rdb": { "@table": "orders" } },
              ],
            },
          },
        ],
      },
    });
    const entity = root.ownChildren().find((c) => c.name === "Order")!;
    expect(resolveTableSchema(entity)).toBeUndefined();
  });

  it("returns undefined when there is no source.rdb child at all", async () => {
    const root = await load({
      "metadata.root": {
        package: "acme",
        children: [
          {
            "object.entity": {
              name: "Order",
              children: [],
            },
          },
        ],
      },
    });
    const entity = root.ownChildren().find((c) => c.name === "Order")!;
    expect(resolveTableSchema(entity)).toBeUndefined();
  });

  it("reads @schema from source.rdb (@kind: view) for projection entities", async () => {
    const root = await load({
      "metadata.root": {
        package: "acme",
        children: [
          {
            "object.entity": {
              name: "OrderSummary",
              children: [
                { "source.rdb": { "@kind": "view", "@table": "v_order_summary", "@schema": "reporting" } },
              ],
            },
          },
        ],
      },
    });
    const entity = root.ownChildren().find((c) => c.name === "OrderSummary")!;
    expect(resolveTableSchema(entity)).toBe("reporting");
  });

  it("does not affect resolveTableName", async () => {
    const root = await load({
      "metadata.root": {
        package: "acme",
        children: [
          {
            "object.entity": {
              name: "Order",
              children: [
                { "source.rdb": { "@table": "orders", "@schema": "sales" } },
              ],
            },
          },
        ],
      },
    });
    const entity = root.ownChildren().find((c) => c.name === "Order")!;
    expect(resolveTableName(entity)).toBe("orders");
  });
});

// ---------------------------------------------------------------------------
// The primary-source divergence refusal.
//
// `primaryRdbSource` is THE primary-source lookup for this package, and the
// refusal lives inside it so that EVERY caller inherits it — `resolveTableName`
// (migrate-ts's expected schema, runtime-ts's ObjectManager and query builder,
// codegen-ts's entity constants and projection join map), `resolveTableSchema`,
// `MetaObject.dbTable`, and codegen-ts's `resolveObjectNames`. A refusal that
// depends on which consumer asked is not a refusal: before this moved here, the
// only caller that refused was `resolveObjectNames`, which runs only when the
// `names` generator is in the run — so `meta migrate` emitted DDL against the
// PARENT's table and `ObjectManager` read and wrote it, silently, on every run.
//
// Both shapes below load with ZERO errors, asserted first: a guard test whose
// fixture the loader would reject proves nothing. Two `@role: primary` sources
// survive on one object because `validateSourceRoles` enforces "exactly one
// primary" over ownChildren() only, and `_effectiveChildren` shadows an own
// child over a super child only on a (type, name) match — so two source.rdb
// nodes with DIFFERENT explicit names at two levels of an `extends` chain never
// collide.
// ---------------------------------------------------------------------------

async function loadClean(doc: unknown) {
  const loader = new MetaDataLoader();
  const { root, errors } = await loader.load([
    new InMemoryStringSource(JSON.stringify(doc), { id: "test.json" }),
  ]);
  expect(errors.map((e) => e.message)).toEqual([]);
  return root;
}

// Direction 1 — the inherited primary is READ-ONLY. An object.entity may not
// carry a read-only primary (ERR_ENTITY_PRIMARY_SOURCE_READONLY), so the
// read-only half is an abstract object.projection; an ENTITY extending one is
// legal (only a PROJECTION is restricted to extending projections).
const DIVERGENT_READONLY_INHERITED = {
  "metadata.root": {
    package: "acme",
    children: [
      { "object.entity": { name: "Base", children: [
        { "source.rdb": { name: "s", "@table": "bases" } },
        { "field.long": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": "id" } },
      ] } },
      { "object.projection": { name: "ParentWeird", abstract: true, children: [
        { "source.rdb": { name: "viewSrc", "@kind": "view", "@view": "v_parent" } },
        { "field.long": { name: "id", extends: "Base.id" } },
      ] } },
      { "object.entity": { name: "ChildWeird", extends: "ParentWeird", children: [
        { "source.rdb": { name: "tableSrc", "@table": "child_table" } },
        { "identity.primary": { name: "pk", "@fields": "id" } },
      ] } },
    ],
  },
};

// Direction 2 — BOTH primaries writable. Nothing exotic: two plain
// object.entity declarations, each naming its own table. This is the direction
// a writability-based comparison could never see.
const DIVERGENT_BOTH_WRITABLE = {
  "metadata.root": {
    package: "acme",
    children: [
      { "object.entity": { name: "ParentWeird", abstract: true, children: [
        { "source.rdb": { name: "parentSrc", "@table": "parent_table" } },
        { "field.long": { name: "id" } },
      ] } },
      { "object.entity": { name: "ChildWeird", extends: "ParentWeird", children: [
        { "source.rdb": { name: "childSrc", "@table": "child_table" } },
        { "identity.primary": { name: "pk", "@fields": "id" } },
      ] } },
    ],
  },
};

const DIVERGENT = [
  { id: "read-only inherited primary", doc: DIVERGENT_READONLY_INHERITED, other: "v_parent" },
  { id: "both primaries writable", doc: DIVERGENT_BOTH_WRITABLE, other: "parent_table" },
];

describe("primaryRdbSource — the divergence refusal", () => {
  for (const shape of DIVERGENT) {
    it(`refuses a divergent primary pair, naming both (${shape.id})`, async () => {
      const root = await loadClean(shape.doc);
      const child = root.ownChildren().find((c) => c.name === "ChildWeird")!;

      // Pin the reachability MECHANISM: both sources survive the child merge. If
      // one shadowed the other there would be no divergence and every assertion
      // below would pass vacuously.
      const primaries = child.children()
        .filter((c): c is MetaSource => isMetaSource(c) && c.role === SOURCE_ROLE_PRIMARY)
        .map((s) => s.physicalName)
        .sort();
      expect(primaries).toEqual([shape.other, "child_table"].sort());

      expect(() => primaryRdbSource(child)).toThrow(MetaModelError);
      // Each substring asserted separately, so a message dropping one still fails.
      expect(() => primaryRdbSource(child)).toThrow(/ChildWeird/);
      expect(() => primaryRdbSource(child)).toThrow(new RegExp(shape.other));
      expect(() => primaryRdbSource(child)).toThrow(/child_table/);
    });

    it(`every caller in this package inherits the refusal (${shape.id})`, async () => {
      const root = await loadClean(shape.doc);
      const child = root.ownChildren().find((c) => c.name === "ChildWeird")!;
      // resolveTableName is what migrate-ts's expected schema and runtime-ts's
      // ObjectManager/query builder call; resolveTableSchema and dbTable are the
      // other two doors into the same question.
      expect(() => resolveTableName(child)).toThrow(MetaModelError);
      expect(() => resolveTableSchema(child)).toThrow(MetaModelError);
      expect(() => (child as MetaObject).dbTable).toThrow(MetaModelError);
    });
  }

  it("two primaries AGREEING on a physical name are not refused", async () => {
    // The guard is about DISAGREEMENT, not about the count. Refusing two
    // primaries that name the same relation would make it stricter than the
    // invariant it protects: an object has ONE physical name, not one source.
    const root = await loadClean({
      "metadata.root": {
        package: "acme",
        children: [
          { "object.entity": { name: "ParentSame", abstract: true, children: [
            { "source.rdb": { name: "parentSrc", "@table": "same_table" } },
            { "field.long": { name: "id" } },
          ] } },
          { "object.entity": { name: "ChildSame", extends: "ParentSame", children: [
            { "source.rdb": { name: "childSrc", "@table": "same_table" } },
            { "identity.primary": { name: "pk", "@fields": "id" } },
          ] } },
        ],
      },
    });
    const child = root.ownChildren().find((c) => c.name === "ChildSame")!;
    expect(primaryRdbSource(child)?.physicalName).toBe("same_table");
    expect(resolveTableName(child)).toBe("same_table");
    expect((child as MetaObject).dbTable).toBe("same_table");
  });

  it("an object with no primary source resolves to undefined, not a refusal", async () => {
    // #248: participation in persistence derives from a declared source, never
    // from the object subtype — an object.value has none, ever.
    const root = await loadClean({
      "metadata.root": {
        package: "acme",
        children: [
          { "object.value": { name: "Money", children: [{ "field.long": { name: "cents" } }] } },
        ],
      },
    });
    const value = root.ownChildren().find((c) => c.name === "Money")!;
    expect(primaryRdbSource(value)).toBeUndefined();
    expect(resolveTableName(value)).toBe("moneys");
  });

  it("an already-plural entity name with no source still gets the LEGACY double-plural (frozen physical default)", async () => {
    // resolveTableName's no-source fallback must stay byte-for-byte the OLD rule: an
    // adopter's existing database was created with this default, and a change here
    // would make `meta migrate` propose a rename for every already-plural entity name.
    const root = await loadClean({
      "metadata.root": {
        package: "acme",
        children: [
          { "object.value": { name: "ProgramPurchaseStats", children: [{ "field.long": { name: "count" } }] } },
        ],
      },
    });
    const value = root.ownChildren().find((c) => c.name === "ProgramPurchaseStats")!;
    expect(primaryRdbSource(value)).toBeUndefined();
    // Old suffix rule only: "program_purchase_stats" ends in "s" -> +"es".
    expect(resolveTableName(value)).toBe("program_purchase_statses");
  });
});

describe("pluralizeTableNameLegacy", () => {
  it("is the frozen suffix-only rule — doubles an already-plural word", () => {
    expect(pluralizeTableNameLegacy("stats")).toBe("statses");
    expect(pluralizeTableNameLegacy("settings")).toBe("settingses");
  });

  it("matches ordinary suffix behavior unaffected by the already-plural fix", () => {
    expect(pluralizeTableNameLegacy("user")).toBe("users");
    expect(pluralizeTableNameLegacy("category")).toBe("categories");
    expect(pluralizeTableNameLegacy("box")).toBe("boxes");
    expect(pluralizeTableNameLegacy("status")).toBe("statuses");
    expect(pluralizeTableNameLegacy("address")).toBe("addresses");
  });
});

describe("pluralize (API/code-surface — already-plural aware)", () => {
  it("leaves an already-plural word unchanged instead of doubling it", () => {
    expect(pluralize("Stats")).toBe("Stats");
    expect(pluralize("Settings")).toBe("Settings");
    expect(pluralize("Details")).toBe("Details");
    expect(pluralize("News")).toBe("News");
    expect(pluralize("Analytics")).toBe("Analytics");
    expect(pluralize("Series")).toBe("Series");
    expect(pluralize("Photos")).toBe("Photos");
    expect(pluralize("ProgramPurchaseStats")).toBe("ProgramPurchaseStats");
  });

  it("keeps existing behavior for words whose singular ends in s/u/i/a + s", () => {
    expect(pluralize("Status")).toBe("Statuses");
    expect(pluralize("Address")).toBe("Addresses");
    expect(pluralize("Bonus")).toBe("Bonuses");
    expect(pluralize("Alias")).toBe("Aliases");
    expect(pluralize("Gas")).toBe("Gases");
    // Documented pre-existing imperfection, explicitly out of scope — not "Analyses".
    expect(pluralize("Analysis")).toBe("Analysises");
  });

  it("keeps existing behavior for every non-s ending", () => {
    expect(pluralize("user")).toBe("users");
    expect(pluralize("category")).toBe("categories");
    expect(pluralize("box")).toBe("boxes");
    expect(pluralize("class")).toBe("classes");
  });

  it("documented known miss: a genuinely singular word ending in a non-s/u/i/a + s reads as already-plural", () => {
    // Lens -> Lens (correct plural is Lenses). See the function doc for why this
    // heuristic is not a dictionary and does not attempt to fix this case.
    expect(pluralize("Lens")).toBe("Lens");
  });
});

// ---------------------------------------------------------------------------
// fixtures/naming-conformance/ — the shared cross-port data proving every
// port's API-surface pluralizer and frozen legacy pluralizer agree on the
// SAME inputs. See that corpus's README for the schema and the other ports'
// runners.
// ---------------------------------------------------------------------------
describe("fixtures/naming-conformance/already-plural-pluralize.json", () => {
  const fixturePath = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "..", "..", "..", "..", "..",
    "fixtures", "naming-conformance", "already-plural-pluralize.json",
  );
  const { cases } = JSON.parse(readFileSync(fixturePath, "utf8")) as {
    cases: { name: string; apiPlural: string; legacyPlural: string }[];
  };

  const proved = proveTogether("naming-conformance/already-plural-pluralize", cases.length);
  it.each(cases.map((c) => [c.name, c.apiPlural, c.legacyPlural] as const))(
    "%s -> api %s, legacy %s",
    (name, apiPlural, legacyPlural) => {
      expect(pluralize(name)).toBe(apiPlural);
      expect(pluralizeTableNameLegacy(name)).toBe(legacyPlural);
      proved();
    },
  );
});

// The REST collection segment, shared with C#: an unconfigured project keeps the segment every
// port has always served, and an acronym-ending name never splits its plural suffix off as a word.
describe("fixtures/naming-conformance/collection-segments.json", () => {
  const fixturePath = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "..", "..", "..", "..", "..",
    "fixtures", "naming-conformance", "collection-segments.json",
  );
  const { cases } = JSON.parse(readFileSync(fixturePath, "utf8")) as {
    cases: { name: string; collectionName?: string; pluralizer?: string; segment: string }[];
  };

  const proved = proveTogether("naming-conformance/collection-segments", cases.length);
  it.each(cases.map((c) => [c.name, c.collectionName ?? null, c.pluralizer ?? null, c.segment] as const))(
    "%s (declared %s, pluralizer %s) -> %s",
    (name, declared, configured, segment) => {
      expect(collectionSegmentOf(name, declared ?? undefined, configured ?? undefined)).toBe(segment);
      proved();
    },
  );
});

describe("toPascalColumn", () => {
  it("upper-cases the first letter only", () => {
    expect(toPascalColumn("requestURL")).toBe("RequestURL");
    expect(toPascalColumn("npi")).toBe("Npi");
    expect(toPascalColumn("")).toBe("");
  });

  // C#'s char.ToUpperInvariant and Java's Character.toUpperCase map one character to one
  // character, so `ß` stays `ß` there; JavaScript's toUpperCase gives "SS". Every port keeps a
  // first character whose upper case is not a single character, so all five name it alike.
  it("keeps a first character whose upper case is not one character", () => {
    expect(toPascalColumn("ßeta")).toBe("ßeta");
  });
});

describe("naming strategy registry", () => {
  it("registers every built-in by name", () => {
    expect([...BUILTIN_COLUMN_NAMING_STRATEGIES]).toEqual(["snake_case", "literal", "kebab-case", "pascal"]);
    expect([...BUILTIN_TABLE_NAMING_RULES]).toEqual(["snake_case", "literal"]);
    expect(applyColumnNamingStrategy("requestURL", "pascal")).toBe("RequestURL");
    expect(columnNamingStrategy("snake_case")("requestURL")).toBe("request_url");
    expect(tableNamingRule("literal")("OrderItem")).toBe("OrderItem");
  });

  it("resolves an application-registered strategy that delegates to a built-in", () => {
    const pascal = columnNamingStrategy("pascal");
    registerColumnNamingStrategy("test-acronyms", (n) => (n === "npi" ? "NPI" : pascal(n)));
    expect(applyColumnNamingStrategy("npi", "test-acronyms")).toBe("NPI");
    expect(applyColumnNamingStrategy("createdAt", "test-acronyms")).toBe("CreatedAt");
    expect(registeredColumnNamingStrategies()).toContain("test-acronyms");
    registerTableNamingRule("test-prefixed", (n) => "t_" + tableNamingRule("snake_case")(n));
    expect(applyTableNamingRule("OrderItem", "test-prefixed")).toBe("t_order_item");
    expect(registeredTableNamingRules()).toContain("test-prefixed");
    // A column strategy is not a table rule.
    expect(registeredTableNamingRules()).not.toContain("test-acronyms");
  });

  it("refuses to replace a built-in", () => {
    expect(() => registerColumnNamingStrategy("snake_case", (n) => n)).toThrow(/built in/);
    expect(() => registerTableNamingRule("literal", (n) => n)).toThrow(/built in/);
  });

  it("an unknown name fails loud, naming the strategy and the port", () => {
    expect(() => applyColumnNamingStrategy("x", "no-such-rule")).toThrow(
      unknownNamingStrategyMessage("columns", "no-such-rule"),
    );
    expect(() => applyTableNamingRule("X", "no-such-rule")).toThrow(/"naming.tables" names "no-such-rule"/);
    const message = unknownNamingStrategyMessage("columns", "no-such-rule");
    expect(message).toContain("TypeScript port");
    expect(message).toContain("built in: snake_case, literal, kebab-case, pascal");
  });

  it("resetNamingStrategiesForTesting forgets the application's strategies and keeps the built-ins", () => {
    registerColumnNamingStrategy("test-reset", (n) => n.toUpperCase());
    registerTableNamingRule("test-reset-tables", (n) => n.toUpperCase());
    expect(isRegisteredColumnNamingStrategy("test-reset")).toBe(true);

    resetNamingStrategiesForTesting();

    expect(isRegisteredColumnNamingStrategy("test-reset")).toBe(false);
    expect(isRegisteredTableNamingRule("test-reset-tables")).toBe(false);
    expect([...registeredColumnNamingStrategies()]).toEqual([...BUILTIN_COLUMN_NAMING_STRATEGIES]);
    expect([...registeredTableNamingRules()]).toEqual([...BUILTIN_TABLE_NAMING_RULES]);
    expect(() => applyColumnNamingStrategy("id", "test-reset")).toThrow(/"naming.columns" names "test-reset"/);
    expect(applyColumnNamingStrategy("requestURL", "snake_case")).toBe("request_url");
  });
});
