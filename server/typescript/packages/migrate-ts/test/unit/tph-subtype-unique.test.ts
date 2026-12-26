/**
 * TPH subtype unique keys (`identity.secondary` and `@unique` on a subtype):
 *  - emitted on the shared base table as discriminator-filtered (partial) unique indexes
 *  - covers @fields (base & subtype & sibling-shared), @expr, and @unique
 *  - base unique keys inherited by subtypes remain unfiltered
 *  - adding a new concrete descendant updates the discriminator list and auto-allows
 *    replacing the generated index, while any other index edit (including hand-written @where)
 *    still requires allow.dropIndex
 */
import { describe, test, expect } from "bun:test";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { buildExpectedSchema } from "../../src/expected-schema.js";
import { diff } from "../../src/diff/index.js";
import { emit } from "../../src/emit/index.js";
import { DuplicateSqlNameError } from "../../src/errors.js";

async function loadDoc(doc: unknown) {
  const { root, errors } = await new MetaDataLoader().load([
    new InMemoryStringSource(JSON.stringify(doc)),
  ]);
  expect(errors).toHaveLength(0);
  return root;
}

describe("TPH subtype unique keys — buildExpectedSchema", () => {
  test("case 1: subtype identity.secondary on an inherited base field emits a discriminator-filtered unique index", async () => {
    const root = await loadDoc({
      "metadata.root": {
        package: "demo",
        children: [
          {
            "object.entity": {
              name: "Party",
              "@discriminator": "kind",
              children: [
                { "source.rdb": { "@table": "parties" } },
                { "field.long": { name: "id" } },
                { "field.enum": { name: "kind", "@values": ["Carrier", "Broker"], "@required": true } },
                { "field.string": { name: "email" } },
                { "identity.primary": { name: "pk", "@fields": ["id"] } },
              ],
            },
          },
          {
            "object.entity": {
              name: "Carrier",
              extends: "Party",
              "@discriminatorValue": "Carrier",
              children: [
                { "identity.secondary": { name: "carrierByEmail", "@fields": ["email"] } },
              ],
            },
          },
          {
            "object.entity": {
              name: "Broker",
              extends: "Party",
              "@discriminatorValue": "Broker",
              children: [],
            },
          },
        ],
      },
    });

    for (const dialect of ["postgres", "sqlite"] as const) {
      const snap = buildExpectedSchema(root, { dialect });
      const parties = snap.tables.find((t) => t.name === "parties")!;
      const idx = parties.indexes.find((i) => i.name === "carrierByEmail");
      expect(idx).toBeDefined();
      expect(idx!.unique).toBe(true);
      expect(idx!.columns).toEqual(["email"]);
      expect(idx!.where).toBe(`"kind" = 'Carrier'`);
    }
  });

  test("case 2: subtype identity.secondary and @unique on a sibling-shared column emit filtered unique indexes", async () => {
    const root = await loadDoc({
      "metadata.root": {
        package: "demo",
        children: [
          {
            "object.entity": {
              name: "Party",
              "@discriminator": "kind",
              children: [
                { "source.rdb": { "@table": "parties" } },
                { "field.long": { name: "id" } },
                { "field.enum": { name: "kind", "@values": ["Carrier", "Broker"], "@required": true } },
                { "identity.primary": { name: "pk", "@fields": ["id"] } },
              ],
            },
          },
          {
            "object.entity": {
              name: "Carrier",
              extends: "Party",
              "@discriminatorValue": "Carrier",
              children: [
                { "field.string": { name: "code" } },
                { "field.string": { name: "mcNumber", "@unique": true } },
                { "identity.secondary": { name: "carrierByCode", "@fields": ["code"] } },
              ],
            },
          },
          {
            "object.entity": {
              name: "Broker",
              extends: "Party",
              "@discriminatorValue": "Broker",
              children: [
                { "field.string": { name: "code" } },
                { "field.string": { name: "mcNumber", "@unique": true } },
              ],
            },
          },
        ],
      },
    });

    const snap = buildExpectedSchema(root, { dialect: "postgres" });
    const parties = snap.tables.find((t) => t.name === "parties")!;
    expect(parties.indexes.find((i) => i.name === "carrierByCode")).toMatchObject({
      columns: ["code"],
      unique: true,
      where: `"kind" = 'Carrier'`,
    });
    // Both siblings declare @unique on mcNumber: each gets its own subtype-scoped filtered index without colliding.
    const carrierMc = parties.indexes.find((i) => i.name === "parties_carrier_mc_number_unique");
    const brokerMc = parties.indexes.find((i) => i.name === "parties_broker_mc_number_unique");
    expect(carrierMc).toMatchObject({ columns: ["mc_number"], unique: true, where: `"kind" = 'Carrier'` });
    expect(brokerMc).toMatchObject({ columns: ["mc_number"], unique: true, where: `"kind" = 'Broker'` });
  });

  test("case 3: subtype identity.secondary with @expr emits a discriminator-filtered unique expression index", async () => {
    const root = await loadDoc({
      "metadata.root": {
        package: "demo",
        children: [
          {
            "object.entity": {
              name: "Party",
              "@discriminator": "kind",
              children: [
                { "source.rdb": { "@table": "parties" } },
                { "field.long": { name: "id" } },
                { "field.enum": { name: "kind", "@values": ["Carrier", "Broker"], "@required": true } },
                { "identity.primary": { name: "pk", "@fields": ["id"] } },
              ],
            },
          },
          {
            "object.entity": {
              name: "Carrier",
              extends: "Party",
              "@discriminatorValue": "Carrier",
              children: [
                { "field.string": { name: "dotNumber" } },
                { "identity.secondary": { name: "carrierDotNorm", "@expr": "coalesce(dot_number, '')" } },
              ],
            },
          },
          {
            "object.entity": {
              name: "Broker",
              extends: "Party",
              "@discriminatorValue": "Broker",
              children: [],
            },
          },
        ],
      },
    });

    const snap = buildExpectedSchema(root, { dialect: "postgres" });
    const parties = snap.tables.find((t) => t.name === "parties")!;
    expect(parties.indexes.find((i) => i.name === "carrierDotNorm")).toMatchObject({
      columns: [],
      expr: "coalesce(dot_number, '')",
      unique: true,
      where: `"kind" = 'Carrier'`,
    });
  });

  test("abstract intermediate & concrete parent subtypes emit IN-list over all concrete descendants; base keys stay unfiltered", async () => {
    const root = await loadDoc({
      "metadata.root": {
        package: "billing",
        children: [
          {
            "object.entity": {
              name: "Auth",
              "@discriminator": "kind",
              children: [
                { "source.rdb": { "@table": "auths" } },
                { "field.long": { name: "id" } },
                { "field.enum": { name: "kind", "@values": ["Coupon", "Card", "CorporateCard"], "@required": true } },
                { "field.string": { name: "externalId", "@unique": true } },
                { "field.string": { name: "reference" } },
                { "identity.primary": { name: "pk", "@fields": ["id"] } },
                { "identity.secondary": { name: "authByRef", "@fields": ["reference"] } },
              ],
            },
          },
          {
            "object.entity": {
              name: "CouponAuth",
              extends: "Auth",
              "@discriminatorValue": "Coupon",
              children: [],
            },
          },
          {
            "object.entity": {
              name: "PaymentAuth",
              extends: "Auth",
              abstract: true,
              children: [
                { "field.string": { name: "processorRef", "@unique": true } },
                { "identity.secondary": { name: "paymentByRef", "@fields": ["reference"] } },
              ],
            },
          },
          {
            "object.entity": {
              name: "CardAuth",
              extends: "PaymentAuth",
              "@discriminatorValue": "Card",
              children: [
                { "field.string": { name: "cardToken" } },
                { "identity.secondary": { name: "cardByToken", "@fields": ["cardToken"], "@where": "card_token <> ''" } },
              ],
            },
          },
          {
            "object.entity": {
              name: "CorporateCardAuth",
              extends: "CardAuth",
              "@discriminatorValue": "CorporateCard",
              children: [
                { "field.string": { name: "costCenter" } },
                { "identity.secondary": { name: "corpByCostCenter", "@fields": ["costCenter"] } },
              ],
            },
          },
        ],
      },
    });

    const snap = buildExpectedSchema(root, { dialect: "postgres" });
    const auths = snap.tables.find((t) => t.name === "auths")!;
    // Base keys stay unfiltered.
    expect(auths.indexes.find((i) => i.name === "auths_external_id_unique")?.where).toBeUndefined();
    expect(auths.indexes.find((i) => i.name === "authByRef")?.where).toBeUndefined();
    // Abstract intermediate covers Card and CorporateCard.
    expect(auths.indexes.find((i) => i.name === "auths_paymentauth_processor_ref_unique")).toMatchObject({
      columns: ["processor_ref"],
      unique: true,
      where: `"kind" IN ('Card', 'CorporateCard')`,
    });
    expect(auths.indexes.find((i) => i.name === "paymentByRef")).toMatchObject({
      columns: ["reference"],
      unique: true,
      where: `"kind" IN ('Card', 'CorporateCard')`,
    });
    // Concrete parent with concrete descendant covers both AND combines its own @where.
    expect(auths.indexes.find((i) => i.name === "cardByToken")).toMatchObject({
      columns: ["card_token"],
      unique: true,
      where: `("kind" IN ('Card', 'CorporateCard')) AND (card_token <> '')`,
    });
    // Leaf concrete subtype gets equality.
    expect(auths.indexes.find((i) => i.name === "corpByCostCenter")).toMatchObject({
      columns: ["cost_center"],
      unique: true,
      where: `"kind" = 'CorporateCard'`,
    });
  });

  test("colliding identity.secondary names across sibling subtypes are refused with DuplicateSqlNameError", async () => {
    const root = await loadDoc({
      "metadata.root": {
        package: "demo",
        children: [
          {
            "object.entity": {
              name: "Party",
              "@discriminator": "kind",
              children: [
                { "source.rdb": { "@table": "parties" } },
                { "field.long": { name: "id" } },
                { "field.enum": { name: "kind", "@values": ["Carrier", "Broker"], "@required": true } },
                { "field.string": { name: "email" } },
                { "identity.primary": { name: "pk", "@fields": ["id"] } },
              ],
            },
          },
          {
            "object.entity": {
              name: "Carrier",
              extends: "Party",
              "@discriminatorValue": "Carrier",
              children: [{ "identity.secondary": { name: "byEmail", "@fields": ["email"] } }],
            },
          },
          {
            "object.entity": {
              name: "Broker",
              extends: "Party",
              "@discriminatorValue": "Broker",
              children: [{ "identity.secondary": { name: "byEmail", "@fields": ["email"] } }],
            },
          },
        ],
      },
    });
    expect(() => buildExpectedSchema(root, { dialect: "postgres" })).toThrow(DuplicateSqlNameError);
  });
});

describe("TPH subtype unique key — descendant update auto-allow vs hand-written @where gate", () => {
  function model(opts: { includeCorp: boolean; cardUserWhere?: string; baseWhere?: string }) {
    return {
      "metadata.root": {
        package: "billing",
        children: [
          {
            "object.entity": {
              name: "Auth",
              "@discriminator": "kind",
              children: [
                { "source.rdb": { "@table": "auths" } },
                { "field.long": { name: "id" } },
                {
                  "field.enum": {
                    name: "kind",
                    "@values": opts.includeCorp ? ["Coupon", "Card", "CorporateCard"] : ["Coupon", "Card"],
                    "@required": true,
                  },
                },
                { "field.string": { name: "reference" } },
                { "identity.primary": { name: "pk", "@fields": ["id"] } },
                ...(opts.baseWhere !== undefined
                  ? [{ "identity.secondary": { name: "authByRef", "@fields": ["reference"], "@where": opts.baseWhere } }]
                  : []),
              ],
            },
          },
          {
            "object.entity": {
              name: "CardAuth",
              extends: "Auth",
              "@discriminatorValue": "Card",
              children: [
                { "field.string": { name: "cardToken" } },
                {
                  "identity.secondary": {
                    name: "cardByToken",
                    "@fields": ["cardToken"],
                    ...(opts.cardUserWhere !== undefined ? { "@where": opts.cardUserWhere } : {}),
                  },
                },
              ],
            },
          },
          ...(opts.includeCorp
            ? [
                {
                  "object.entity": {
                    name: "CorporateCardAuth",
                    extends: "CardAuth",
                    "@discriminatorValue": "CorporateCard",
                    children: [],
                  },
                },
              ]
            : []),
        ],
      },
    };
  }

  test("adding a descendant subtype replaces the generated subtype unique index without allow.dropIndex", async () => {
    const before = buildExpectedSchema(await loadDoc(model({ includeCorp: false })), { dialect: "postgres" });
    const after = buildExpectedSchema(await loadDoc(model({ includeCorp: true })), { dialect: "postgres" });
    // Enum CHECK also changed on `kind`; allow dropCheck so we isolate dropIndex gating.
    const res = await diff({ expected: after, actual: before, dialect: "postgres", allow: { dropCheck: true } });
    expect(res.blocked).toEqual([]);
    expect(res.changes.filter((c) => c.kind === "drop-index" || c.kind === "add-index").map((c) => c.kind)).toEqual([
      "drop-index",
      "add-index",
    ]);
    const sql = emit(res.changes, { dialect: "postgres" });
    expect(sql.up).toContain(`DROP INDEX IF EXISTS "cardByToken";`);
    expect(sql.up).toContain(`CREATE UNIQUE INDEX "cardByToken" ON "auths" ("card_token") WHERE ("kind" IN ('Card', 'CorporateCard'));`);
    expect(sql.up).toContain(`-- WARNING: fails if existing rows of "auths" where ("kind" IN ('Card', 'CorporateCard')) have duplicate keys for "cardByToken".`);
  });

  test("editing a hand-written @where on a base index STILL requires allow.dropIndex", async () => {
    const before = buildExpectedSchema(
      await loadDoc(model({ includeCorp: false, baseWhere: `"kind" = 'Card'` })),
      { dialect: "postgres" },
    );
    const after = buildExpectedSchema(
      await loadDoc(model({ includeCorp: false, baseWhere: `"kind" IN ('Card', 'Coupon')` })),
      { dialect: "postgres" },
    );
    const res = await diff({ expected: after, actual: before, dialect: "postgres" });
    expect(res.blocked.map((c) => c.kind)).toEqual(["drop-index"]);
  });

  test("editing a subtype key's own hand-written @where STILL requires allow.dropIndex", async () => {
    const before = buildExpectedSchema(
      await loadDoc(model({ includeCorp: false, cardUserWhere: `card_token <> ''` })),
      { dialect: "postgres" },
    );
    const after = buildExpectedSchema(
      await loadDoc(model({ includeCorp: true, cardUserWhere: `card_token IS NOT NULL` })),
      { dialect: "postgres" },
    );
    const res = await diff({ expected: after, actual: before, dialect: "postgres", allow: { dropCheck: true } });
    expect(res.blocked.map((c) => c.kind)).toEqual(["drop-index"]);
  });

  test("Postgres-rewritten varchar ANY(ARRAY[...]::text[]) predicate converges without drift and supports descendant updates", async () => {
    const after = buildExpectedSchema(await loadDoc(model({ includeCorp: true })), { dialect: "postgres" });
    // Simulate Postgres catalog introspection of a varchar discriminator column without probe.
    const actualConverged = structuredClone(after);
    const authsTable = actualConverged.tables.find((t) => t.name === "auths")!;
    authsTable.columns.find((c) => c.name === "kind")!.udtName = "varchar";
    authsTable.indexes.find((i) => i.name === "cardByToken")!.where =
      `((kind)::text = ANY ((ARRAY['Card'::character varying, 'CorporateCard'::character varying])::text[]))`;
    const clean = await diff({ expected: after, actual: actualConverged, dialect: "postgres" });
    expect(clean.changes).toEqual([]);

    // And when the live PG database had only the single-subtype predicate, adding CorporateCard
    // still auto-allows the drop-index even on the string-normalizer fallback path.
    const actualOld = structuredClone(after);
    const oldTable = actualOld.tables.find((t) => t.name === "auths")!;
    oldTable.columns.find((c) => c.name === "kind")!.udtName = "varchar";
    oldTable.indexes.find((i) => i.name === "cardByToken")!.where = `((kind)::text = 'Card'::text)`;
    const updated = await diff({ expected: after, actual: actualOld, dialect: "postgres" });
    expect(updated.blocked).toEqual([]);
    expect(updated.changes.map((c) => c.kind)).toEqual(["drop-index", "add-index"]);
  });
});
