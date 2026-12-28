import { describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  InMemoryStringSource,
  MetaDataLoader,
  MetaMeasure,
  OBJECT_REPORT_ATTR_DIMENSIONS,
  OBJECT_REPORT_ATTR_MEASURES,
  OBJECT_REPORT_ATTR_SPINE,
  TYPE_MEASURE,
  loadUris,
  measureDerivedSubType,
  reportMeasureItemName,
  reportReadModel,
  reportShape,
  reportSpineEntity,
  reportSpineHops,
  type MetaObject,
  type MetaRoot,
} from "../src/index.js";

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..", "..", "..");
const MODEL = join(REPO_ROOT, "fixtures", "conformance", "reporting-vocabulary", "input", "meta.shop.json");

async function load(): Promise<MetaRoot> {
  const result = await loadUris([pathToFileURL(MODEL).href]);
  expect(result.errors).toEqual([]);
  return result.root;
}
const report = (root: MetaRoot, name: string): MetaObject => {
  const found = root.objects().find((o) => o.name === name);
  if (found === undefined) throw new Error(`no object ${name}`);
  return found;
};
const brief = (root: MetaRoot, name: string) =>
  reportShape(report(root, name), root).fields.map((f) => [f.name, f.role, f.subType, f.required]);

describe("reportShape (FR-044 Table B)", () => {
  test("dimensions come first, in listed order, then measures", async () => {
    const root = await load();
    expect(brief(root, "ProgramEngagement")).toEqual([
      ["program", "dimension", "long", false],
      ["starters", "measure", "long", true],
      ["daysEngaged", "measure", "long", true],
      ["avgDaysPerStarter", "measure", "decimal", false],
      ["lastActivityAt", "measure", "timestamp", false],
    ]);
  });

  test("a time dimension derives <name><Grain> typed date", async () => {
    const root = await load();
    expect(brief(root, "DailyRevenue")).toEqual([
      ["purchasedAtDay", "dimension", "date", false],
      ["purchases", "measure", "long", true],
      ["revenue", "measure", "currency", false],
    ]);
  });

  test("sum of a currency keeps the currency field as its type source", async () => {
    const root = await load();
    const revenue = reportShape(report(root, "DailyRevenue"), root).fields.find((f) => f.name === "revenue");
    expect(revenue?.typeSource?.name).toBe("amountCents");
  });

  test("no dimensions yields measures only", async () => {
    const root = await load();
    expect(brief(root, "StoreTotals").map((f) => f[1])).toEqual(["measure", "measure", "measure"]);
  });
});

// ---------------------------------------------------------------------------
// Reference resolution (final fix wave A2 / A3 / A8). The shape must agree with the
// loader's `validateReporting` about what a reference names, or a model that loads
// clean fails (or is silently mistyped) when it is lowered or read.
// ---------------------------------------------------------------------------

const file = (pkg: string, children: unknown[]): InMemoryStringSource =>
  new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: pkg, children } }));

async function loadInline(files: InMemoryStringSource[]): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader().load(files);
  expect(errors).toEqual([]);
  return root;
}

/** `a::Base` (abstract): members whose bare `@of` names `Base`. */
const sharedBase = {
  "object.entity": {
    name: "Base",
    abstract: true,
    children: [
      { "field.long": { name: "id" } },
      { "field.string": { name: "kind" } },
      { "identity.primary": { name: "pk", "@fields": ["id"] } },
      { "dimension.attribute": { name: "kind", "@of": "Base.kind" } },
      { "measure.aggregate": { name: "events", "@agg": "count", "@of": "Base.id" } },
      { "measure.aggregate": { name: "lastKind", "@agg": "max", "@of": "Base.kind" } },
    ],
  },
};
const ev = (extra: unknown[] = []) => ({
  "object.entity": {
    name: "Ev",
    extends: "a::Base",
    children: [{ "source.rdb": { "@table": "evs" } }, ...extra],
  },
});
const evReport = (attrs: Record<string, unknown> = {}) => ({
  "object.report": {
    name: "R",
    "@from": "Ev",
    "@dimensions": ["kind"],
    "@measures": ["events", "lastKind"],
    ...attrs,
    children: [{ "source.rdb": { "@kind": "view", "@view": "v_r" } }],
  },
});
/** The report with one attr replaced, WITHOUT the loader (the loaded tree is frozen, and
 *  the loader refuses these values): what a caller building a tree in code can hand in. */
function withAttr(node: MetaObject, name: string, value: unknown): MetaObject {
  const stub = Object.create(node) as MetaObject;
  Object.defineProperty(stub, "attr", { value: (n: string) => (n === name ? value : node.attr(n)) });
  return stub;
}

const typed = (root: MetaRoot) =>
  reportShape(report(root, "R"), root).fields.map((f) => [f.name, f.subType, f.typeSource?.parent?.resolutionKey()]);

describe("reportShape reference resolution", () => {
  test("a bare @of on a member inherited from another package resolves in the DECLARING entity's package", async () => {
    const root = await loadInline([file("a", [sharedBase]), file("b", [ev(), evReport()])]);
    expect(typed(root)).toEqual([
      ["kind", "string", "a::Base"],
      ["events", "long", undefined],
      ["lastKind", "string", "a::Base"],
    ]);
  });

  test("a same-named decoy in the report's package does not capture the reference", async () => {
    const decoy = {
      "object.entity": { name: "Base", children: [{ "field.int": { name: "id" } }, { "field.int": { name: "kind" } }] },
    };
    const root = await loadInline([file("a", [sharedBase]), file("b", [decoy, ev(), evReport()])]);
    expect(typed(root)).toEqual([
      ["kind", "string", "a::Base"],
      ["events", "long", undefined],
      ["lastKind", "string", "a::Base"],
    ]);
  });

  test("without @via the field is read from @from, so a field @from redeclares wins (as in the loader)", async () => {
    const root = await loadInline([
      file("a", [sharedBase]),
      file("b", [ev([{ "field.int": { name: "kind" } }]), evReport()]),
    ]);
    expect(typed(root)).toEqual([
      ["kind", "int", "b::Ev"],
      ["events", "long", undefined],
      ["lastKind", "int", "b::Ev"],
    ]);
  });

  test("a dotted @measures item names the measure by its last segment (loader rule R3)", async () => {
    const root = await loadInline([
      file("a", [sharedBase]),
      file("b", [ev(), evReport({ "@measures": ["Ev.events", "a::Base.lastKind"] })]),
    ]);
    expect(typed(root).map((f) => f[0])).toEqual(["kind", "events", "lastKind"]);
  });

  test("reportMeasureItemName: bare, dotted and package-qualified", () => {
    expect(reportMeasureItemName("total")).toBe("total");
    expect(reportMeasureItemName("Sale.total")).toBe("total");
    expect(reportMeasureItemName("acme::shop::Sale.total")).toBe("total");
  });

  test("a dotted @measures item whose qualifier is not @from (or an ancestor of it) does not resolve", async () => {
    const root = await loadInline([file("a", [sharedBase]), file("b", [ev(), evReport()])]);
    // Past the loader, which refuses this as ERR_INVALID_REPORT / ERR_REPORT_FOREIGN_MEASURE.
    const r = withAttr(report(root, "R"), OBJECT_REPORT_ATTR_MEASURES, ["Nope.events"]);
    expect(() => reportShape(r, root)).toThrow("report 'R': measure 'Nope.events' on 'Ev' does not resolve.");
  });

  test("a time dimension item with no grain, or a grain outside the closed set, does not resolve", async () => {
    const root = await load();
    const r = report(root, "DailyRevenue");
    expect(() => reportShape(withAttr(r, OBJECT_REPORT_ATTR_DIMENSIONS, ["purchasedAt"]), root)).toThrow(
      "report 'DailyRevenue': time dimension 'purchasedAt' grain '' does not resolve.",
    );
    expect(() => reportShape(withAttr(r, OBJECT_REPORT_ATTR_DIMENSIONS, ["purchasedAt:fortnight"]), root)).toThrow(
      "report 'DailyRevenue': time dimension 'purchasedAt' grain 'fortnight' does not resolve.",
    );
  });
});

// ---------------------------------------------------------------------------
// Table C of docs/superpowers/plans/2026-10-09-fr-044-zero-rows-and-measure-defaults.md:
// under @spine a column of the spine entity is not nullable when it is @required or a
// primary-key column; a dimension beyond the spine is; a measure with @default is not.
// ---------------------------------------------------------------------------

const catalog = {
  "object.entity": {
    name: "Catalog",
    children: [
      { "source.rdb": { "@table": "catalogs" } },
      { "field.long": { name: "id" } },
      { "field.string": { name: "name", "@required": true } },
      { "identity.primary": { name: "pk", "@fields": ["id"] } },
    ],
  },
};
const program = {
  "object.entity": {
    name: "Program",
    children: [
      { "source.rdb": { "@table": "programs" } },
      // No @required: a key column is not nullable because it is the key.
      { "field.long": { name: "id" } },
      { "field.string": { name: "title", "@required": true } },
      { "field.string": { name: "subtitle" } },
      { "field.timestamp": { name: "publishedAt", "@required": true } },
      { "field.long": { name: "catalogId" } },
      { "identity.primary": { name: "pk", "@fields": ["id"] } },
      { "identity.reference": { name: "fkCatalog", "@references": "Catalog", "@fields": ["catalogId"] } },
      { "relationship.association": { name: "catalog", "@objectRef": "Catalog", "@cardinality": "one" } },
    ],
  },
};
const purchase = {
  "object.entity": {
    name: "Purchase",
    children: [
      { "source.rdb": { "@table": "purchases" } },
      { "field.long": { name: "id" } },
      { "field.long": { name: "programId" } },
      { "field.int": { name: "minutes", "@required": true } },
      { "field.currency": { name: "amountCents", "@currency": "USD" } },
      { "field.double": { name: "score" } },
      { "field.timestamp": { name: "purchasedAt" } },
      { "identity.primary": { name: "pk", "@fields": ["id"] } },
      { "identity.reference": { name: "fkProgram", "@references": "Program", "@fields": ["programId"] } },
      { "relationship.association": { name: "program", "@objectRef": "Program", "@cardinality": "one" } },
      { "dimension.attribute": { name: "programId", "@of": "Program.id", "@via": "Purchase.program" } },
      { "dimension.attribute": { name: "programTitle", "@of": "Program.title", "@via": "Purchase.program" } },
      { "dimension.attribute": { name: "programSubtitle", "@of": "Program.subtitle", "@via": "Purchase.program" } },
      { "dimension.time": { name: "publishedAt", "@of": "Program.publishedAt", "@via": "Purchase.program", "@grains": ["hour", "month"] } },
      { "dimension.attribute": { name: "catalogId", "@of": "Catalog.id", "@via": "Purchase.program.catalog" } },
      // Catalog.name is @required, but one hop beyond a Purchase.program spine its join is LEFT OUTER.
      { "dimension.attribute": { name: "catalogName", "@of": "Catalog.name", "@via": "Purchase.program.catalog" } },
      { "dimension.attribute": { name: "minutes", "@of": "Purchase.minutes" } },
      { "measure.aggregate": { name: "purchases", "@agg": "count", "@of": "Purchase.id" } },
      { "measure.aggregate": { name: "revenue", "@agg": "sum", "@of": "Purchase.amountCents", "@default": 0 } },
      { "measure.aggregate": { name: "revenueRaw", "@agg": "sum", "@of": "Purchase.amountCents" } },
      { "measure.aggregate": { name: "avgMinutes", "@agg": "avg", "@of": "Purchase.minutes", "@default": 0 } },
      { "measure.aggregate": { name: "avgMinutesRaw", "@agg": "avg", "@of": "Purchase.minutes" } },
      { "measure.aggregate": { name: "minMinutes", "@agg": "min", "@of": "Purchase.minutes", "@default": -1 } },
      { "measure.aggregate": { name: "minMinutesRaw", "@agg": "min", "@of": "Purchase.minutes" } },
      { "measure.aggregate": { name: "totalScore", "@agg": "sum", "@of": "Purchase.score" } },
      { "measure.aggregate": { name: "avgScore", "@agg": "avg", "@of": "Purchase.score" } },
      { "measure.aggregate": { name: "lastAt", "@agg": "max", "@of": "Purchase.purchasedAt" } },
      { "measure.ratio": { name: "share", "@numerator": "revenue", "@denominator": "purchases", "@default": 0 } },
      { "measure.ratio": { name: "shareRaw", "@numerator": "revenue", "@denominator": "purchases" } },
    ],
  },
};
const ALL_MEASURES = [
  "purchases",
  "revenue",
  "revenueRaw",
  "avgMinutes",
  "avgMinutesRaw",
  "minMinutes",
  "minMinutesRaw",
  "share",
  "shareRaw",
];
const spineSales = {
  "object.report": {
    name: "SpineSales",
    "@from": "Purchase",
    "@spine": "Purchase.program",
    "@dimensions": ["programId", "programTitle", "programSubtitle", "publishedAt:hour", "publishedAt:month", "catalogId", "catalogName"],
    "@measures": ALL_MEASURES,
  },
};
const plainSales = {
  "object.report": {
    name: "PlainSales",
    "@from": "Purchase",
    "@dimensions": ["programId", "programTitle", "programSubtitle", "catalogId", "catalogName", "minutes"],
    "@measures": ALL_MEASURES,
  },
};
const catalogSales = {
  "object.report": {
    name: "CatalogSales",
    "@from": "Purchase",
    "@spine": "Purchase.program.catalog",
    "@dimensions": ["catalogId", "catalogName"],
    "@measures": ["purchases", "revenue"],
  },
};
const salesModel = () => loadInline([file("acme", [catalog, program, purchase, spineSales, plainSales, catalogSales])]);
const requiredOf = (root: MetaRoot, name: string) =>
  Object.fromEntries(reportShape(report(root, name), root).fields.map((f) => [f.name, f.required]));
const measureNamed = (root: MetaRoot, entity: string, name: string): MetaMeasure => {
  const m = report(root, entity)
    .children()
    .find((c) => c.type === TYPE_MEASURE && c.name === name);
  if (!(m instanceof MetaMeasure)) throw new Error(`no measure ${entity}.${name}`);
  return m;
};

describe("reportShape Table C (FR-044 @spine and measure @default)", () => {
  test("under @spine, a column of the spine entity is required when it is a key or @required", async () => {
    const required = requiredOf(await salesModel(), "SpineSales");
    expect(required["programId"]).toBe(true); // Program.id: no @required, in identity.primary
    expect(required["programTitle"]).toBe(true); // Program.title: @required
    expect(required["programSubtitle"]).toBe(false); // Program.subtitle: optional
    // A time dimension over a @required spine column, at either grain path (timestamp / date).
    expect(required["publishedAtHour"]).toBe(true);
    expect(required["publishedAtMonth"]).toBe(true);
  });

  test("under @spine, a dimension one hop beyond the spine is not required, even over a key or a @required field", async () => {
    const required = requiredOf(await salesModel(), "SpineSales");
    expect(required["catalogId"]).toBe(false); // Catalog.id: a key, beyond the spine
    expect(required["catalogName"]).toBe(false); // Catalog.name: @required, beyond the spine
  });

  test("a validator.required child counts as @required for a dimension (spine and plain)", async () => {
    // Same model, but Program.title and Purchase.minutes are required by a validator child.
    const viaValidator = (e: typeof program | typeof purchase, field: string) => {
      const copy = structuredClone(e);
      const kids = copy["object.entity"].children as Record<string, Record<string, unknown>>[];
      for (const k of kids) {
        for (const body of Object.values(k)) {
          if (body["name"] === field) {
            delete body["@required"];
            body["children"] = [{ "validator.required": {} }];
          }
        }
      }
      return copy;
    };
    const root = await loadInline([
      file("acme", [
        catalog,
        viaValidator(program, "title"),
        viaValidator(purchase, "minutes"),
        spineSales,
        plainSales,
        catalogSales,
      ]),
    ]);
    expect(requiredOf(root, "SpineSales")["programTitle"]).toBe(true);
    expect(requiredOf(root, "PlainSales")["minutes"]).toBe(true);
  });

  test("a two-hop spine: a dimension whose @via equals the whole spine is on it", async () => {
    const required = requiredOf(await salesModel(), "CatalogSales");
    expect(required["catalogId"]).toBe(true);
    expect(required["catalogName"]).toBe(true);
  });

  test("the same dimensions in a report without @spine keep today's values (the key one is not required)", async () => {
    const required = requiredOf(await salesModel(), "PlainSales");
    expect(required["programId"]).toBe(false);
    expect(required["programTitle"]).toBe(false);
    expect(required["programSubtitle"]).toBe(false);
    expect(required["catalogId"]).toBe(false);
    expect(required["catalogName"]).toBe(false);
    expect(required["minutes"]).toBe(true); // no @via, @of @required: unchanged
  });

  test("a sum, an avg, a min and a ratio are required with @default and not without; a count always is", async () => {
    const root = await salesModel();
    for (const name of ["SpineSales", "PlainSales"]) {
      const required = requiredOf(root, name);
      expect([name, required]).toEqual([
        name,
        expect.objectContaining({
          purchases: true,
          revenue: true,
          revenueRaw: false,
          avgMinutes: true,
          avgMinutesRaw: false,
          minMinutes: true,
          minMinutesRaw: false,
          share: true,
          shareRaw: false,
        }),
      ]);
    }
  });

  test("a count with a @default (past the loader, which refuses it) is still required", async () => {
    const withCountDefault = JSON.parse(JSON.stringify(purchase)) as typeof purchase;
    const count = withCountDefault["object.entity"].children.find(
      (c) => "measure.aggregate" in c && c["measure.aggregate"].name === "purchases",
    ) as { "measure.aggregate": Record<string, unknown> };
    count["measure.aggregate"]["@default"] = 5;
    const { root, errors } = await new MetaDataLoader().load([
      file("acme", [catalog, program, withCountDefault, plainSales]),
    ]);
    expect(errors.map((e) => e.message.includes("@default cannot apply to @agg: count"))).toEqual([true]);
    expect(requiredOf(root, "PlainSales")["purchases"]).toBe(true);
  });

  test("subtypes and type sources are untouched by @default", async () => {
    const root = await salesModel();
    const shape = reportShape(report(root, "SpineSales"), root).fields;
    expect(shape.map((f) => [f.name, f.subType, f.typeSource?.name])).toEqual([
      ["programId", "long", "id"],
      ["programTitle", "string", "title"],
      ["programSubtitle", "string", "subtitle"],
      ["publishedAtHour", "timestamp", "publishedAt"],
      ["publishedAtMonth", "date", undefined],
      ["catalogId", "long", "id"],
      ["catalogName", "string", "name"],
      ["purchases", "long", undefined],
      ["revenue", "currency", "amountCents"],
      ["revenueRaw", "currency", "amountCents"],
      ["avgMinutes", "decimal", undefined],
      ["avgMinutesRaw", "decimal", undefined],
      ["minMinutes", "int", "minutes"],
      ["minMinutesRaw", "int", "minutes"],
      ["share", "decimal", undefined],
      ["shareRaw", "decimal", undefined],
    ]);
  });

  test("an identity.primary inherited from an abstract base makes the key column required (ADR-0039)", async () => {
    const keyed = {
      "object.entity": {
        name: "Keyed",
        abstract: true,
        children: [{ "field.long": { name: "id" } }, { "identity.primary": { name: "pk", "@fields": ["id"] } }],
      },
    };
    const inheritedProgram = {
      "object.entity": {
        name: "Program",
        extends: "Keyed",
        children: program["object.entity"].children.filter(
          (c) => !("identity.primary" in c) && !("field.long" in c && c["field.long"].name === "id"),
        ),
      },
    };
    const root = await loadInline([file("acme", [keyed, catalog, inheritedProgram, purchase, spineSales])]);
    expect(requiredOf(root, "SpineSales")["programId"]).toBe(true);
  });

  test("under @spine, a dimension whose @via does not resolve throws, naming the report", async () => {
    const broken = JSON.parse(JSON.stringify(purchase)) as typeof purchase;
    const dim = broken["object.entity"].children.find(
      (c) => "dimension.attribute" in c && c["dimension.attribute"].name === "programSubtitle",
    ) as { "dimension.attribute": Record<string, unknown> };
    // An owner that is not @from (or an entity it extends): reportingViaHops does not resolve it.
    dim["dimension.attribute"]["@via"] = "Program.catalog";
    // Past the loader, which refuses the @via under rule D2.
    const { root, errors } = await new MetaDataLoader().load([file("acme", [catalog, program, broken, spineSales])]);
    expect(errors.length).toBe(1);
    expect(() => reportShape(report(root, "SpineSales"), root)).toThrow(
      "report 'SpineSales': dimension 'programSubtitle' @via 'acme::Program.catalog' does not resolve.",
    );
  });

  test("a spine written with an abstract base as its owner, over a concrete @from (the inherited fixture)", async () => {
    const fixture = join(REPO_ROOT, "fixtures", "conformance", "reporting-spine-inherited", "input", "meta.shop.json");
    const { root, errors } = await loadUris([pathToFileURL(fixture).href]);
    expect(errors).toEqual([]);
    expect(reportShape(report(root, "ProgramMinutes"), root).fields.map((f) => [f.name, f.required])).toEqual([
      ["programId", true],
      ["programTitle", true],
      ["totalMinutes", true],
    ]);
  });
});

describe("reportSpineHops", () => {
  test("undefined without @spine; the hop names with one", async () => {
    const root = await salesModel();
    const from = report(root, "Purchase");
    expect(reportSpineHops(report(root, "PlainSales"), from, root)).toBeUndefined();
    expect(reportSpineHops(report(root, "SpineSales"), from, root)).toEqual(["program"]);
    expect(reportSpineHops(report(root, "CatalogSales"), from, root)).toEqual(["program", "catalog"]);
  });

  test("the owner may be an entity @from extends, resolved in the report's package", async () => {
    const fixture = join(REPO_ROOT, "fixtures", "conformance", "reporting-spine-inherited", "input", "meta.shop.json");
    const { root } = await loadUris([pathToFileURL(fixture).href]);
    expect(reportSpineHops(report(root, "ProgramMinutes"), report(root, "WorkoutEvent"), root)).toEqual(["program"]);
  });

  test("a @spine that does not resolve throws, naming the report (a tree built in code)", async () => {
    const root = await salesModel();
    const from = report(root, "Purchase");
    // Past the loader, which refuses these under rule R8.
    for (const spine of ["Program.catalog", "Purchase", "Purchase..program"]) {
      const r = withAttr(report(root, "SpineSales"), OBJECT_REPORT_ATTR_SPINE, spine);
      expect(() => reportSpineHops(r, from, root)).toThrow(`report 'SpineSales': @spine '${spine}' does not resolve.`);
      expect(() => reportShape(r, root)).toThrow(`report 'SpineSales': @spine '${spine}' does not resolve.`);
    }
  });
});

describe("reportSpineEntity", () => {
  test("undefined without @spine; the entity at the end of the path with one", async () => {
    const root = await salesModel();
    const from = report(root, "Purchase");
    expect(reportSpineEntity(report(root, "PlainSales"), from, root)).toBeUndefined();
    expect(reportSpineEntity(report(root, "SpineSales"), from, root)).toBe(report(root, "Program"));
    expect(reportSpineEntity(report(root, "CatalogSales"), from, root)).toBe(report(root, "Catalog"));
  });

  test("an identity.reference is a hop as well as a relationship (a tree built in code)", async () => {
    const root = await salesModel();
    const byReference = withAttr(report(root, "SpineSales"), OBJECT_REPORT_ATTR_SPINE, "Purchase.fkProgram");
    expect(reportSpineEntity(byReference, report(root, "Purchase"), root)).toBe(report(root, "Program"));
  });

  test("a hop inherited from an abstract base is followed (ADR-0039, the inherited fixture)", async () => {
    const fixture = join(REPO_ROOT, "fixtures", "conformance", "reporting-spine-inherited", "input", "meta.shop.json");
    const { root } = await loadUris([pathToFileURL(fixture).href]);
    expect(reportSpineEntity(report(root, "ProgramMinutes"), report(root, "WorkoutEvent"), root)?.name).toBe("Program");
  });

  test("a hop that names nothing throws, naming the report, the spine and the hop (a tree built in code)", async () => {
    const root = await salesModel();
    const r = withAttr(report(root, "SpineSales"), OBJECT_REPORT_ATTR_SPINE, "Purchase.nope");
    expect(() => reportSpineEntity(r, report(root, "Purchase"), root)).toThrow(
      "report 'SpineSales': @spine 'Purchase.nope' hop 'nope' does not resolve.",
    );
  });
});

describe("measureDerivedSubType (Table B for one measure, listed in a report or not)", () => {
  test("each aggregate and the ratio", async () => {
    const root = await salesModel();
    const from = report(root, "Purchase");
    const subType = (name: string) => measureDerivedSubType(measureNamed(root, "Purchase", name), from, root);
    expect(subType("purchases")).toBe("long"); // count
    expect(subType("revenue")).toBe("currency"); // sum of a currency
    expect(subType("totalScore")).toBe("double"); // sum of a double
    expect(subType("avgMinutes")).toBe("decimal"); // avg of an int
    expect(subType("avgScore")).toBe("double"); // avg of a double
    expect(subType("minMinutes")).toBe("int"); // min keeps the source type
    expect(subType("lastAt")).toBe("timestamp"); // max keeps the source type
    expect(subType("share")).toBe("decimal"); // ratio
  });

  test("agrees with reportShape for every measure a report lists", async () => {
    const root = await salesModel();
    const from = report(root, "Purchase");
    for (const f of reportShape(report(root, "SpineSales"), root).fields) {
      if (f.measure !== undefined) expect([f.name, measureDerivedSubType(f.measure, from, root)]).toEqual([f.name, f.subType]);
    }
  });
});

// ---------------------------------------------------------------------------
// Table C, a dimension reached through `@via` (adopter report D5). The view joins a
// belongs-to hop over a required foreign key INNER, so every row has a match and the column
// is as required as the field it reads.
// ---------------------------------------------------------------------------

describe("reportShape required of a dimension reached through @via", () => {
  const entity = (name: string, table: string, children: unknown[]) => ({
    "object.entity": {
      name,
      children: [
        { "source.rdb": { "@table": table } },
        { "field.long": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"] } },
        ...children,
      ],
    },
  });
  const realm = entity("Realm", "realms", [
    { "field.string": { name: "name", "@required": true } },
    { "field.string": { name: "motto" } },
  ]);
  const session = entity("Session", "sessions", [
    { "field.long": { name: "realmId", "@required": true } },
    { "field.long": { name: "maybeRealmId" } },
    { "identity.reference": { name: "fkRealm", "@fields": ["realmId"], "@references": "Realm" } },
    { "identity.reference": { name: "fkMaybeRealm", "@fields": ["maybeRealmId"], "@references": "Realm" } },
    { "relationship.association": { name: "realm", "@objectRef": "Realm", "@cardinality": "one", "@sourceRefField": "realmId" } },
    {
      "relationship.association": {
        name: "maybeRealm", "@objectRef": "Realm", "@cardinality": "one", "@sourceRefField": "maybeRealmId",
      },
    },
  ]);
  const snap = entity("Snap", "snaps", [
    { "field.long": { name: "sessionId", "@required": true } },
    { "field.long": { name: "unenforcedSessionId", "@required": true } },
    { "identity.reference": { name: "fkSession", "@fields": ["sessionId"], "@references": "Session" } },
    {
      "identity.reference": {
        name: "fkLoose", "@fields": ["unenforcedSessionId"], "@references": "Session", "@enforce": false,
      },
    },
    { "relationship.association": { name: "session", "@objectRef": "Session", "@cardinality": "one" } },
    { "relationship.association": { name: "stamp", "@objectRef": "Stamp", "@cardinality": "one" } },
    { "measure.aggregate": { name: "snaps", "@agg": "count", "@of": "Snap.id" } },
    { "dimension.attribute": { name: "realmName", "@of": "Realm.name", "@via": "Snap.fkSession.fkRealm" } },
    { "dimension.attribute": { name: "realmMotto", "@of": "Realm.motto", "@via": "Snap.fkSession.fkRealm" } },
    { "dimension.attribute": { name: "maybeRealmName", "@of": "Realm.name", "@via": "Snap.fkSession.fkMaybeRealm" } },
    { "dimension.attribute": { name: "looseRealmName", "@of": "Realm.name", "@via": "Snap.fkLoose.fkRealm" } },
    { "dimension.attribute": { name: "sessionRealmId", "@of": "Session.realmId", "@via": "Snap.fkSession" } },
    { "dimension.attribute": { name: "relRealmName", "@of": "Realm.name", "@via": "Snap.session.realm" } },
    { "dimension.attribute": { name: "relMaybeRealmName", "@of": "Realm.name", "@via": "Snap.session.maybeRealm" } },
    { "dimension.attribute": { name: "relSessionRealmId", "@of": "Session.realmId", "@via": "Snap.session" } },
    { "dimension.attribute": { name: "mixedRealmName", "@of": "Realm.name", "@via": "Snap.session.fkRealm" } },
    { "dimension.attribute": { name: "stampLabel", "@of": "Stamp.label", "@via": "Snap.stamp" } },
  ]);
  // The foreign key between Snap and Stamp is held by Stamp, the far side of Snap's `stamp`.
  const stamp = entity("Stamp", "stamps", [
    { "field.long": { name: "snapId", "@required": true } },
    { "field.string": { name: "label", "@required": true } },
    { "identity.reference": { name: "fkSnap", "@fields": ["snapId"], "@references": "Snap" } },
  ]);
  const realmReport = (name: string, extra: Record<string, unknown> = {}) => ({
    "object.report": {
      name,
      "@from": "Snap",
      "@dimensions": ["realmName", "realmMotto", "maybeRealmName", "looseRealmName", "sessionRealmId"],
      "@measures": ["snaps"],
      ...extra,
      children: [{ "source.rdb": { "@kind": "view", "@view": `v_${name.toLowerCase()}` } }],
    },
  });
  const requiredOf = (root: MetaRoot, name: string): Record<string, boolean> =>
    Object.fromEntries(reportShape(report(root, name), root).fields.map((f) => [f.name, f.required]));

  test("required when the target field and every hop's foreign key are required", async () => {
    const root = await loadInline([file("a", [realm, session, snap, stamp, realmReport("Plain")])]);
    const req = requiredOf(root, "Plain");
    expect(req["realmName"]).toBe(true);        // two required hops over a required field
    expect(req["sessionRealmId"]).toBe(true);   // one required hop
    expect(req["looseRealmName"]).toBe(false);  // an @enforce: false hop can name a missing row
    expect(req["realmMotto"]).toBe(false);      // the target field is optional
    expect(req["maybeRealmName"]).toBe(false);  // a hop over a nullable foreign key is a LEFT join
  });

  // The same rule when a hop is a `@cardinality: one` relationship instead of the reference it
  // crosses: the relationship resolves to that reference (by name pairing for `session`, by
  // `@sourceRefField` for the two onto Realm), and the foreign key it holds decides the join.
  test("a to-one relationship hop follows the reference it crosses", async () => {
    const related = realmReport("Related", {
      "@dimensions": ["relRealmName", "relMaybeRealmName", "relSessionRealmId", "mixedRealmName", "stampLabel"],
    });
    const root = await loadInline([file("a", [realm, session, snap, stamp, related])]);
    const req = requiredOf(root, "Related");
    expect(req["relRealmName"]).toBe(true);        // two relationship hops, both over a required foreign key
    expect(req["relSessionRealmId"]).toBe(true);   // one relationship hop
    expect(req["mixedRealmName"]).toBe(true);      // a relationship hop, then a reference hop
    expect(req["relMaybeRealmName"]).toBe(false);  // the second relationship crosses a nullable foreign key
    // The other entity holds the foreign key: a Snap with no Stamp has no match, so the join is
    // LEFT whatever that key and the target field require.
    expect(req["stampLabel"]).toBe(false);
  });

  // D6: the two accessors an adopter's schema digest needs, pinned so the docs stay true.
  test("fields() on a report is empty; the read model carries its columns; referenceIdentities() exposes enforce", async () => {
    const root = await loadInline([file("a", [realm, session, snap, stamp, realmReport("Plain")])]);
    expect(report(root, "Plain").fields()).toEqual([]);
    expect(reportReadModel(report(root, "Plain"), root).fields().map((f) => f.name)).toEqual(
      ["realmName", "realmMotto", "maybeRealmName", "looseRealmName", "sessionRealmId", "snaps"],
    );
    const refs = Object.fromEntries(report(root, "Snap").referenceIdentities().map((r) => [r.name, r.enforce]));
    expect(refs).toEqual({ fkSession: true, fkLoose: false });
  });

  test("a @spine report keeps its own rule: every join is LEFT", async () => {
    const root = await loadInline([file("a", [realm, session, snap, stamp, realmReport("Spined", { "@spine": "Snap.fkSession", "@dimensions": ["realmName", "sessionRealmId"] })])]);
    const req = requiredOf(root, "Spined");
    expect(req["realmName"]).toBe(false);
    expect(req["sessionRealmId"]).toBe(true);   // on the spine, a required field
  });

  test("a two-part reference hop is required only when every FK column is effectively required", async () => {
    const slot = {
      "object.entity": {
        name: "Slot",
        children: [
          { "field.string": { name: "zoneCode", "@required": true } },
          { "field.int": { name: "slotNo", "@required": true } },
          { "field.string": { name: "label", "@required": true } },
          { "identity.primary": { name: "pk", "@fields": ["zoneCode", "slotNo"], "@generation": "assigned" } },
        ],
      },
    };
    const booking = {
      "object.entity": {
        name: "Booking",
        children: [
          { "field.long": { name: "id" } },
          { "field.string": { name: "zoneCode", "@required": true } },
          { "field.int": { name: "slotNo", "@required": true } },
          { "field.string": { name: "valZoneCode", "@required": true } },
          { "field.int": { name: "valSlotNo", children: [{ "validator.required": {} }] } },
          { "field.string": { name: "optSecondZoneCode", "@required": true } },
          { "field.int": { name: "optSecondSlotNo" } },
          { "field.string": { name: "optFirstZoneCode" } },
          { "field.int": { name: "optFirstSlotNo", "@required": true } },
          { "identity.primary": { name: "pk", "@fields": ["id"] } },
          { "identity.reference": { name: "fkSlot", "@fields": ["zoneCode", "slotNo"], "@references": "Slot" } },
          { "identity.reference": { name: "fkValSlot", "@fields": ["valZoneCode", "valSlotNo"], "@references": "Slot" } },
          { "identity.reference": { name: "fkOptSecond", "@fields": ["optSecondZoneCode", "optSecondSlotNo"], "@references": "Slot" } },
          { "identity.reference": { name: "fkOptFirst", "@fields": ["optFirstZoneCode", "optFirstSlotNo"], "@references": "Slot" } },
          { "relationship.association": { name: "slot", "@objectRef": "Slot", "@cardinality": "one", "@sourceRefField": "zoneCode" } },
          { "relationship.association": { name: "optSecondSlot", "@objectRef": "Slot", "@cardinality": "one", "@sourceRefField": "optSecondZoneCode" } },
          { "measure.aggregate": { name: "bookings", "@agg": "count", "@of": "Booking.id" } },
          { "dimension.attribute": { name: "bothReq", "@of": "Slot.label", "@via": "Booking.fkSlot" } },
          { "dimension.attribute": { name: "validatorReq", "@of": "Slot.label", "@via": "Booking.fkValSlot" } },
          { "dimension.attribute": { name: "optSecond", "@of": "Slot.label", "@via": "Booking.fkOptSecond" } },
          { "dimension.attribute": { name: "optFirst", "@of": "Slot.label", "@via": "Booking.fkOptFirst" } },
          { "dimension.attribute": { name: "relBothReq", "@of": "Slot.label", "@via": "Booking.slot" } },
          { "dimension.attribute": { name: "relOptSecond", "@of": "Slot.label", "@via": "Booking.optSecondSlot" } },
        ],
      },
    };
    const r = {
      "object.report": {
        name: "BookingSlots",
        "@from": "Booking",
        "@dimensions": ["bothReq", "validatorReq", "optSecond", "optFirst", "relBothReq", "relOptSecond"],
        "@measures": ["bookings"],
      },
    };
    const root = await loadInline([file("a", [slot, booking, r])]);
    const req = requiredOf(root, "BookingSlots");
    expect(req["bothReq"]).toBe(true);
    expect(req["validatorReq"]).toBe(true);
    expect(req["optSecond"]).toBe(false);
    expect(req["optFirst"]).toBe(false);
    expect(req["relBothReq"]).toBe(true);
    expect(req["relOptSecond"]).toBe(false);
  });
});

describe("reportShape: bare owners the path already fixes (R5)", () => {
  const FIXTURE = join(REPO_ROOT, "fixtures", "conformance", "reporting-cross-package-short-names", "input");

  test("a via dimension's bare @of resolves in the reached entity's package; a @spine in @from's", async () => {
    const result = await loadUris(
      ["meta.world.json", "meta.play.json", "meta.reports.json"].map((f) => pathToFileURL(join(FIXTURE, f)).href),
    );
    expect(result.errors).toEqual([]);
    const root = result.root;
    const shape = reportShape(report(root, "GamesByRealm"), root);
    // realmName is Realm.name (required string): on the spine, over a required field.
    expect(shape.fields.map((f) => [f.name, f.role, f.subType, f.required])).toEqual([
      ["realmName", "dimension", "string", true],
      ["games", "measure", "long", true],
    ]);
    expect(reportSpineHops(report(root, "GamesByRealm"), shape.from, root)).toEqual(["fkRealm"]);
    expect(reportSpineEntity(report(root, "GamesByRealm"), shape.from, root)?.resolutionKey()).toBe("acme::world::Realm");
  });
});

describe("reportShape: @agg any / all without @of (R6)", () => {
  test("is a boolean measure, nullable without @default", async () => {
    const MODEL_R6 = join(REPO_ROOT, "fixtures", "conformance", "reporting-any-all-predicate", "input", "meta.ops.json");
    const result = await loadUris([pathToFileURL(MODEL_R6).href]);
    expect(result.errors).toEqual([]);
    const shape = reportShape(report(result.root, "CallsByGame"), result.root);
    expect(shape.fields.map((f) => [f.name, f.subType, f.required])).toEqual([
      ["game", "long", true],
      ["calls", "long", true],
      ["hasError", "boolean", false],
      ["allSlow", "boolean", true],
      ["anySlowFailure", "boolean", false],
    ]);
  });
});

describe("reportShape: measure.derived (FR-044 R13)", () => {
  test("a derived measure is a nullable decimal with no type source, whatever its operands", async () => {
    const fixture = join(REPO_ROOT, "fixtures", "conformance", "reporting-derived-measures", "input", "meta.studio.json");
    const result = await loadUris([pathToFileURL(fixture).href]);
    expect(result.errors).toEqual([]);
    const rows = (name: string) =>
      reportShape(report(result.root, name), result.root).fields.map(
        (f) => `${f.name} ${f.subType} ${f.required} ${f.typeSource ? `${f.typeSource.parent!.name}.${f.typeSource.name}` : "-"}`,
      );
    expect(rows("MemberUtilization")).toEqual([
      "memberId long false Member.id", "memberName string true Member.firstName",
      "weeklyCapacityHours decimal true Member.weeklyCapacityHours", "workedOnMonth date true -",
      "totalHours decimal true -", "billableHours decimal true -", "capacityHours decimal false -",
      "utilization decimal false -", "nonBillableHours decimal false -", "billableSharePct decimal false -",
    ]);
    expect(rows("ProjectBurn")).toEqual([
      "projectId long false Project.id", "projectBudget decimal false Project.budget", "cost decimal false -",
      "budgetBurn decimal false -",
    ]);
  });
});
