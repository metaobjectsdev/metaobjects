/**
 * Regression gate: two foreign keys on one table whose names collide must NEVER
 * silently drop the second foreign key.
 *
 * Under default conventions (`<table>_<firstCol>_fk`), a table with a single-column
 * FK on `org_id` and a composite FK on `(org_id, estate_id)` generates the same name
 * for both. Silently deduplicating by name dropped the second FK without a word across
 * Postgres, SQLite, and D1.
 *
 * Refusing at schema-build time names both colliding references and the fix
 * (`@constraintName`), leaves every existing non-colliding database untouched, and
 * keeps TPH sibling-subtype folding of an identical FK working.
 */
import { describe, test, expect } from "bun:test";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { buildExpectedSchema } from "../../src/expected-schema.js";
import { DuplicateSqlNameError, isDuplicateSqlNameError } from "../../src/errors.js";
import { diff } from "../../src/diff/index.js";
import { emit } from "../../src/emit/index.js";

async function load(doc: unknown) {
  const { root, errors } = await new MetaDataLoader().load([
    new InMemoryStringSource(JSON.stringify(doc)),
  ]);
  expect(errors).toEqual([]);
  return root;
}

const ID_PK = { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } };

/**
 * Organisation + Estate(unique on orgId, id) + Push with two FKs that share
 * leading column `org_id`:
 *   - fk_org:    [orgId]           -> Organisation
 *   - fk_estate: [orgId, estateId] -> Estate.orgId,id
 */
function tenantModel(opts?: {
  orgConstraintName?: string;
  estateConstraintName?: string;
  pushTable?: string;
}) {
  return {
    "metadata.root": {
      package: "acme",
      children: [
        {
          "object.entity": {
            name: "Organisation",
            children: [
              { "source.rdb": { "@table": "organisations" } },
              { "field.long": { name: "id" } },
              ID_PK,
            ],
          },
        },
        {
          "object.entity": {
            name: "Estate",
            children: [
              { "source.rdb": { "@table": "estates" } },
              { "field.long": { name: "id" } },
              { "field.long": { name: "orgId", "@required": true } },
              ID_PK,
              { "identity.secondary": { name: "ux_estates_org_id", "@fields": ["orgId", "id"] } },
              { "identity.reference": { name: "fk_estate_org", "@fields": ["orgId"], "@references": "Organisation" } },
            ],
          },
        },
        {
          "object.entity": {
            name: "Push",
            children: [
              { "source.rdb": { "@table": opts?.pushTable ?? "pushes" } },
              { "field.long": { name: "id" } },
              { "field.long": { name: "orgId", "@required": true } },
              { "field.long": { name: "estateId", "@required": true } },
              ID_PK,
              {
                "identity.reference": {
                  name: "fk_org",
                  "@fields": ["orgId"],
                  "@references": "Organisation",
                  ...(opts?.orgConstraintName ? { "@constraintName": opts.orgConstraintName } : {}),
                },
              },
              {
                "identity.reference": {
                  name: "fk_estate",
                  "@fields": ["orgId", "estateId"],
                  "@references": "Estate.orgId,id",
                  ...(opts?.estateConstraintName ? { "@constraintName": opts.estateConstraintName } : {}),
                },
              },
            ],
          },
        },
      ],
    },
  };
}

describe("buildExpectedSchema — colliding foreign key names on one table", () => {
  for (const dialect of ["postgres", "sqlite", "d1"] as const) {
    test(`${dialect}: two FKs with the same generated name throw DuplicateSqlNameError naming both and @constraintName`, async () => {
      const root = await load(tenantModel());

      let caught: unknown;
      try {
        buildExpectedSchema(root, { dialect });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(DuplicateSqlNameError);
      expect(isDuplicateSqlNameError(caught)).toBe(true);
      const err = caught as DuplicateSqlNameError;
      expect(err.message).toContain("pushes_org_id_fk");
      expect(err.message).toContain("fk_org");
      expect(err.message).toContain("fk_estate");
      expect(err.message).toContain("@constraintName");
    });
  }

  for (const dialect of ["postgres", "sqlite", "d1"] as const) {
    test(`${dialect}: two composite FKs sharing their first column are refused rather than dropping one`, async () => {
      const doc = {
        "metadata.root": {
          package: "acme",
          children: [
            {
              "object.entity": {
                name: "Estate",
                children: [
                  { "source.rdb": { "@table": "estates" } },
                  { "field.long": { name: "id" } },
                  { "field.long": { name: "orgId", "@required": true } },
                  ID_PK,
                  { "identity.secondary": { name: "ux_estates_org_id", "@fields": ["orgId", "id"] } },
                ],
              },
            },
            {
              "object.entity": {
                name: "Token",
                children: [
                  { "source.rdb": { "@table": "tokens" } },
                  { "field.long": { name: "id" } },
                  { "field.long": { name: "orgId", "@required": true } },
                  ID_PK,
                  { "identity.secondary": { name: "ux_tokens_org_id", "@fields": ["orgId", "id"] } },
                ],
              },
            },
            {
              "object.entity": {
                name: "Push",
                children: [
                  { "source.rdb": { "@table": "pushes" } },
                  { "field.long": { name: "id" } },
                  { "field.long": { name: "orgId", "@required": true } },
                  { "field.long": { name: "estateId", "@required": true } },
                  { "field.long": { name: "tokenId", "@required": true } },
                  ID_PK,
                  { "identity.reference": { name: "fk_estate", "@fields": ["orgId", "estateId"], "@references": "Estate.orgId,id" } },
                  { "identity.reference": { name: "fk_token", "@fields": ["orgId", "tokenId"], "@references": "Token.orgId,id" } },
                ],
              },
            },
          ],
        },
      };
      const root = await load(doc);
      expect(() => buildExpectedSchema(root, { dialect })).toThrow(DuplicateSqlNameError);
      expect(() => buildExpectedSchema(root, { dialect })).toThrow(/fk_estate.*fk_token|fk_token.*fk_estate/);
      expect(() => buildExpectedSchema(root, { dialect })).toThrow(/@constraintName/);
    });
  }

  test("explicit @constraintName collision on the same table is refused", async () => {
    const root = await load(tenantModel({ orgConstraintName: "same_fk", estateConstraintName: "same_fk" }));
    expect(() => buildExpectedSchema(root, { dialect: "postgres" })).toThrow(DuplicateSqlNameError);
    expect(() => buildExpectedSchema(root, { dialect: "sqlite" })).toThrow(DuplicateSqlNameError);
  });

  test("Postgres: two FK names that truncate to the same 63-byte identifier are refused", async () => {
    const prefix = "a".repeat(60);
    // Distinct within 63 bytes (`${prefix}_fi` vs `${prefix}_se`): accepted on Postgres.
    const rootDistinct = await load(tenantModel({
      orgConstraintName: `${prefix}_first_fk`,
      estateConstraintName: `${prefix}_second_fk`,
    }));
    // Identical first 63 bytes: Postgres truncates both to the same stored name and refuses.
    const shared63 = "a".repeat(63);
    const rootTrunc = await load(tenantModel({
      orgConstraintName: `${shared63}_one`,
      estateConstraintName: `${shared63}_two`,
    }));
    expect(() => buildExpectedSchema(rootDistinct, { dialect: "postgres" })).not.toThrow();
    expect(() => buildExpectedSchema(rootTrunc, { dialect: "postgres" })).toThrow(DuplicateSqlNameError);
    expect(() => buildExpectedSchema(rootTrunc, { dialect: "postgres" })).toThrow(/fk_org/);
    expect(() => buildExpectedSchema(rootTrunc, { dialect: "postgres" })).toThrow(/fk_estate/);
    // SQLite/D1 do not truncate at 63 bytes, so the full names stay distinct there.
    expect(() => buildExpectedSchema(rootTrunc, { dialect: "sqlite" })).not.toThrow();
    expect(() => buildExpectedSchema(rootTrunc, { dialect: "d1" })).not.toThrow();
  });

  for (const dialect of ["postgres", "sqlite", "d1"] as const) {
    test(`${dialect}: disambiguating with @constraintName keeps both FKs and emits both`, async () => {
      const root = await load(tenantModel({ estateConstraintName: "pushes_org_estate_fk" }));
      const snap = buildExpectedSchema(root, { dialect });
      const pushes = snap.tables.find((t) => t.name === "pushes")!;
      expect(pushes.foreignKeys.map((fk) => fk.name).sort()).toEqual([
        "pushes_org_estate_fk",
        "pushes_org_id_fk",
      ]);

      const d = await diff({ expected: snap, actual: { tables: [], views: [] }, dialect });
      const { up } = emit(d.changes, { dialect, expectedSchema: snap });
      expect(up).toContain('REFERENCES "organisations" ("id")');
      expect(up).toContain('REFERENCES "estates" ("org_id", "id")');
    });
  }

  test("existing non-colliding composite FK keeps its exact generated name unchanged", async () => {
    const doc = {
      "metadata.root": {
        package: "acme",
        children: [
          {
            "object.entity": {
              name: "Region",
              children: [
                { "source.rdb": { "@table": "regions" } },
                { "field.string": { name: "code", "@required": true } },
                { "field.string": { name: "country", "@required": true } },
                { "identity.primary": { name: "pk", "@fields": ["code", "country"] } },
              ],
            },
          },
          {
            "object.entity": {
              name: "City",
              children: [
                { "source.rdb": { "@table": "cities" } },
                { "field.long": { name: "id" } },
                { "field.string": { name: "regionCode", "@required": true } },
                { "field.string": { name: "regionCountry", "@required": true } },
                ID_PK,
                { "identity.reference": { name: "fk_region", "@fields": ["regionCode", "regionCountry"], "@references": "Region.code,country" } },
              ],
            },
          },
        ],
      },
    };
    const root = await load(doc);
    for (const dialect of ["postgres", "sqlite", "d1"] as const) {
      const snap = buildExpectedSchema(root, { dialect });
      const cities = snap.tables.find((t) => t.name === "cities")!;
      expect(cities.foreignKeys.map((fk) => fk.name)).toEqual(["cities_region_code_fk"]);
    }
  });

  test("same @constraintName on two DIFFERENT tables is allowed (FK names are table-scoped)", async () => {
    const doc = {
      "metadata.root": {
        package: "acme",
        children: [
          {
            "object.entity": {
              name: "Organisation",
              children: [
                { "source.rdb": { "@table": "organisations" } },
                { "field.long": { name: "id" } },
                ID_PK,
              ],
            },
          },
          {
            "object.entity": {
              name: "Alpha",
              children: [
                { "source.rdb": { "@table": "alphas" } },
                { "field.long": { name: "id" } },
                { "field.long": { name: "orgId", "@required": true } },
                ID_PK,
                { "identity.reference": { name: "fk_org", "@fields": ["orgId"], "@references": "Organisation", "@constraintName": "fk_org" } },
              ],
            },
          },
          {
            "object.entity": {
              name: "Beta",
              children: [
                { "source.rdb": { "@table": "betas" } },
                { "field.long": { name: "id" } },
                { "field.long": { name: "orgId", "@required": true } },
                ID_PK,
                { "identity.reference": { name: "fk_org", "@fields": ["orgId"], "@references": "Organisation", "@constraintName": "fk_org" } },
              ],
            },
          },
        ],
      },
    };
    const root = await load(doc);
    expect(() => buildExpectedSchema(root, { dialect: "postgres" })).not.toThrow();
  });

  test("TPH: sibling subtypes declaring DIFFERENT FKs with the same generated name are refused", async () => {
    const doc = {
      "metadata.root": {
        package: "acme",
        children: [
          {
            "object.entity": {
              name: "Depot",
              children: [
                { "source.rdb": { "@table": "depots" } },
                { "field.long": { name: "id" } },
                ID_PK,
              ],
            },
          },
          {
            "object.entity": {
              name: "Warehouse",
              children: [
                { "source.rdb": { "@table": "warehouses" } },
                { "field.long": { name: "id" } },
                ID_PK,
              ],
            },
          },
          {
            "object.entity": {
              name: "Party",
              "@discriminator": "kind",
              children: [
                { "source.rdb": { "@table": "parties" } },
                { "field.long": { name: "id" } },
                { "field.enum": { name: "kind", "@values": ["Carrier", "Broker"] } },
                ID_PK,
              ],
            },
          },
          {
            "object.entity": {
              name: "Carrier",
              extends: "Party",
              "@discriminatorValue": "Carrier",
              children: [
                { "field.long": { name: "siteId" } },
                { "identity.reference": { name: "fk_depot", "@fields": ["siteId"], "@references": "Depot" } },
              ],
            },
          },
          {
            "object.entity": {
              name: "Broker",
              extends: "Party",
              "@discriminatorValue": "Broker",
              children: [
                { "field.long": { name: "siteId" } },
                { "identity.reference": { name: "fk_warehouse", "@fields": ["siteId"], "@references": "Warehouse" } },
              ],
            },
          },
        ],
      },
    };
    const root = await load(doc);
    expect(() => buildExpectedSchema(root, { dialect: "postgres" })).toThrow(DuplicateSqlNameError);
    expect(() => buildExpectedSchema(root, { dialect: "postgres" })).toThrow(/fk_depot/);
    expect(() => buildExpectedSchema(root, { dialect: "postgres" })).toThrow(/fk_warehouse/);
  });
});
