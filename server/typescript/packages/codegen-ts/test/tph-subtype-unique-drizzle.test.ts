// TPH subtype unique keys (`identity.secondary` and `@unique` on a subtype):
// - Postgres and SQLite: generated Drizzle table lists the exact same unique indexes
//   (name, columns in order or @expr, @using, @orders, and discriminator WHERE filter)
//   that `meta migrate` builds via `buildExpectedSchema`, with and without `namesFile()`,
//   in both the packaged generator and the ejectable reference copy, and compiles cleanly.
// - MySQL: refuses with CodegenError carrying ERR_DRIZZLE_UNSUPPORTED_INDEX, naming the
//   entity and the rule, rather than silently dropping it or emitting an unfiltered index.
// - Models without subtype unique keys stay byte-for-byte unchanged.

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { is, SQL, StringChunk } from "drizzle-orm";
import { getTableConfig as getPgTableConfig } from "drizzle-orm/pg-core";
import { getTableConfig as getSqliteTableConfig } from "drizzle-orm/sqlite-core";
import {
  InMemoryStringSource,
  MetaDataLoader,
  type MetaObject,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import { buildExpectedSchema, type IndexDescriptor } from "@metaobjectsdev/migrate-ts";
import { renderDrizzleSchema } from "../src/templates/drizzle-schema.js";
import { makeRenderContext } from "../src/render-context.js";
import { buildPkMap } from "../src/pk-resolver.js";
import { buildRelationMap } from "../src/relation-resolver.js";
import { runGen } from "../src/runner.js";
import { entityFile, namesFile } from "../src/generators/index.js";
import { entityFile as refEntityFile } from "../src/reference/entity.js";
import { defineConfig, type Dialect } from "../src/metaobjects-config.js";
import { ERR_DRIZZLE_UNSUPPORTED_INDEX, isModelRefusal } from "../src/errors.js";

const LONG_SUBTYPE_UNIQUE_NAME =
  "heavy_rig_interstate_operating_authority_registration_number_unique_idx";

interface NormalizedDrizzleIndex {
  readonly name: string;
  readonly unique: boolean;
  readonly columns: readonly string[];
  readonly expr?: string;
  readonly where?: string;
  readonly using?: string;
}

function sqlToText(value: SQL | undefined): string | undefined {
  if (value === undefined) return undefined;
  return value.queryChunks
    .map((chunk) => (chunk instanceof StringChunk ? chunk.value.join("") : String(chunk)))
    .join("");
}

function readDrizzleUniqueIndexes(
  table: unknown,
  dialect: "postgres" | "sqlite",
): NormalizedDrizzleIndex[] {
  const raw =
    dialect === "postgres"
      ? getPgTableConfig(table as Parameters<typeof getPgTableConfig>[0]).indexes
      : getSqliteTableConfig(table as Parameters<typeof getSqliteTableConfig>[0]).indexes;
  return raw
    .filter((idx) => idx.config.unique)
    .map((idx) => {
      const cols: string[] = [];
      let expr: string | undefined;
      for (const col of idx.config.columns) {
        if (is(col, SQL)) {
          expr = sqlToText(col);
        } else if (col && typeof col === "object" && "name" in col && typeof col.name === "string") {
          cols.push(col.name);
        }
      }
      const where = sqlToText(idx.config.where);
      const method =
        "method" in idx.config && typeof idx.config.method === "string" && idx.config.method !== "btree"
          ? idx.config.method
          : undefined;
      return {
        name: idx.config.name ?? "",
        unique: Boolean(idx.config.unique),
        columns: expr !== undefined ? [] : cols,
        ...(expr !== undefined ? { expr } : {}),
        ...(where !== undefined ? { where } : {}),
        ...(method !== undefined ? { using: method } : {}),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function normalizeMigrateUniqueIndexes(
  indexes: readonly IndexDescriptor[],
  tableName: string,
  columnUniques: ReadonlySet<string>,
): NormalizedDrizzleIndex[] {
  return indexes
    .filter((ix) => ix.unique && !columnUniques.has(ix.name))
    .map((ix) => ({
      name: ix.name,
      unique: true,
      columns: ix.expr !== undefined ? [] : [...ix.columns],
      ...(ix.expr !== undefined ? { expr: ix.expr } : {}),
      ...(ix.where !== undefined ? { where: ix.where } : {}),
      ...(ix.using !== undefined && ix.using !== "btree" ? { using: ix.using } : {}),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function fleetModel(opts: { includePgExtras?: boolean } = {}): unknown {
  return {
    "metadata.root": {
      package: "fleet",
      children: [
        {
          "object.entity": {
            name: "Vehicle",
            "@discriminator": "kind",
            children: [
              { "source.rdb": { "@table": "vehicles" } },
              { "field.long": { name: "id" } },
              {
                "field.enum": {
                  name: "kind",
                  "@values": ["FreightTruck", "PassengerVan", "HeavyRig"],
                  "@required": true,
                },
              },
              { "field.string": { name: "vin", "@unique": true } },
              // De-blinded @column override on an inherited base field.
              { "field.string": { name: "plateNumber", "@column": "reg_plate" } },
              { "field.string": { name: "fleetTag" } },
              { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
              { "identity.secondary": { name: "vehicleByFleetTag", "@fields": ["fleetTag"] } },
              { "index.lookup": { name: "vehicleByPlateLookup", "@fields": ["plateNumber"] } },
            ],
          },
        },
        {
          "object.entity": {
            name: "CommercialVehicle",
            extends: "Vehicle",
            abstract: true,
            children: [
              { "field.string": { name: "permitCode", "@unique": true } },
              { "field.string": { name: "depotCode" } },
              {
                "identity.secondary": {
                  name: "commercialByDepotPlate",
                  "@fields": ["depotCode", "plateNumber"],
                },
              },
            ],
          },
        },
        {
          "object.entity": {
            name: "FreightTruck",
            extends: "CommercialVehicle",
            "@discriminatorValue": "FreightTruck",
            children: [
              // Sibling-shared physical column name (`dispatch_code`).
              { "field.string": { name: "dispatchCode" } },
              // Sibling-colliding `@column` override on the same field name (`badge`).
              { "field.string": { name: "badge", "@column": "truck_badge", "@unique": true } },
              { "field.string": { name: "usdotCode" } },
              // Case 1: subtype secondary identity on inherited base field with @column override.
              { "identity.secondary": { name: "truckByPlate", "@fields": ["plateNumber"] } },
              // Case 2: subtype secondary identity on sibling-shared column with user @where.
              {
                "identity.secondary": {
                  name: "truckByDispatch",
                  "@fields": ["dispatchCode"],
                  "@where": "dispatch_code <> ''",
                },
              },
              // Case 3: subtype expression unique index.
              { "identity.secondary": { name: "truckUsdotNorm", "@expr": "coalesce(usdot_code, '')" } },
              ...(opts.includePgExtras
                ? [
                    {
                      "identity.secondary": {
                        name: "truckByDepotDesc",
                        "@fields": ["depotCode", "dispatchCode"],
                        "@orders": ["asc", "desc"],
                      },
                    },
                  ]
                : []),
            ],
          },
        },
        {
          "object.entity": {
            name: "HeavyRig",
            extends: "FreightTruck",
            "@discriminatorValue": "HeavyRig",
            children: [
              { "field.string": { name: "axleCert" } },
              {
                "identity.secondary": {
                  name: LONG_SUBTYPE_UNIQUE_NAME,
                  "@fields": ["axleCert"],
                },
              },
            ],
          },
        },
        {
          "object.entity": {
            name: "PassengerVan",
            extends: "Vehicle",
            "@discriminatorValue": "PassengerVan",
            children: [
              { "field.string": { name: "dispatchCode" } },
              // Distinct `@column` on same field name `badge`, also `@unique`.
              { "field.string": { name: "badge", "@column": "van_badge", "@unique": true } },
            ],
          },
        },
      ],
    },
  };
}

async function loadDoc(doc: unknown): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader().load([
    new InMemoryStringSource(JSON.stringify(doc), { id: "fleet.json" }),
  ]);
  expect(errors).toEqual([]);
  return root;
}

function makeScratch(): string {
  const genTmpRoot = join(dirname(fileURLToPath(import.meta.url)), "..", ".gen-tmp");
  mkdirSync(genTmpRoot, { recursive: true });
  return mkdtempSync(join(genTmpRoot, "tph-sub-uq-"));
}

function typecheckFiles(files: readonly string[]): string[] {
  const prog = ts.createProgram(files, {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
  });
  return ts
    .getPreEmitDiagnostics(prog)
    .map((d) => `${d.file?.fileName}:${d.start} ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
}

describe("TPH subtype unique keys in Drizzle schema — Postgres & SQLite parity with meta migrate", () => {
  for (const dialect of ["postgres", "sqlite"] as const) {
    for (const withNames of [false, true] as const) {
      test(`${dialect} (namesFile=${withNames}): generated Drizzle unique indexes equal buildExpectedSchema and compile cleanly`, async () => {
        const root = await loadDoc(fleetModel({ includePgExtras: dialect === "postgres" }));
        const expected = buildExpectedSchema(root, { dialect });
        const vehiclesTable = expected.tables.find((t) => t.name === "vehicles")!;
        // Base field `vin` is emitted via column-level `.unique()` (not a table callback index).
        const migrateUnique = normalizeMigrateUniqueIndexes(
          vehiclesTable.indexes,
          vehiclesTable.name,
          new Set(["vehicles_vin_unique"]),
        );

        const tmp = makeScratch();
        try {
          const generators = withNames ? [namesFile(), entityFile()] : [entityFile()];
          const res = await runGen({
            config: defineConfig({
              outDir: tmp,
              dialect,
              extStyle: "none",
              outputLayout: "flat",
              dbImport: "./db",
              generators,
            }),
            metadata: root,
          });

          const vehiclePath = join(tmp, "Vehicle.ts");
          const vehicleSource = readFileSync(vehiclePath, "utf8");
          if (dialect === "postgres") {
            expect(vehicleSource).toContain("table.depotCode.asc(), table.dispatchCode.desc()");
          }
          if (withNames) {
            expect(vehicleSource).toContain("FreightTruckNames.identities.truckByPlate.index");
            expect(vehicleSource).toContain("CommercialVehicleNames.identities.commercialByDepotPlate.index");
          }

          const mod = (await import(pathToFileURL(vehiclePath).href)) as Record<string, unknown>;
          const drizzleUnique = readDrizzleUniqueIndexes(mod.vehicles, dialect);

          expect(drizzleUnique).toEqual(migrateUnique);
          // Spot-check that every category is genuinely present (non-vacuous).
          const names = drizzleUnique.map((i) => i.name);
          expect(names).toContain("vehicleByFleetTag");
          expect(names).toContain("vehicles_commercialvehicle_permit_code_unique");
          expect(names).toContain("commercialByDepotPlate");
          expect(names).toContain("truckByPlate");
          expect(names).toContain("truckByDispatch");
          expect(names).toContain("truckUsdotNorm");
          expect(names).toContain("vehicles_freighttruck_truck_badge_unique");
          expect(names).toContain("vehicles_passengervan_van_badge_unique");

          // Verify exact column ordering for multi-column subtype index.
          expect(drizzleUnique.find((i) => i.name === "commercialByDepotPlate")).toEqual({
            name: "commercialByDepotPlate",
            unique: true,
            columns: ["depot_code", "reg_plate"],
            where: `"kind" IN ('FreightTruck', 'HeavyRig')`,
          });

          // Verify long name truncation matches migrate on Postgres, untruncated on SQLite.
          const longIdx = drizzleUnique.find((i) => i.columns.length === 1 && i.columns[0] === "axle_cert")!;
          expect(longIdx.name).toBe(
            dialect === "postgres" ? LONG_SUBTYPE_UNIQUE_NAME.slice(0, 63) : LONG_SUBTYPE_UNIQUE_NAME,
          );

          // Generated TypeScript compiles cleanly under strict mode.
          const tsFiles = res.files.map((f) => f.path).filter((p) => p.endsWith(".ts"));
          expect(typecheckFiles(tsFiles)).toEqual([]);
        } finally {
          rmSync(tmp, { recursive: true, force: true });
        }
      });
    }
  }

  test("ejectable reference entityFile() emits the exact same Vehicle.ts as packaged entityFile()", async () => {
    const root = await loadDoc(fleetModel());
    const tmpA = makeScratch();
    const tmpB = makeScratch();
    try {
      await runGen({
        config: defineConfig({
          outDir: tmpA,
          dialect: "postgres",
          extStyle: "js",
          outputLayout: "flat",
          dbImport: "./db",
          generators: [entityFile()],
        }),
        metadata: root,
      });
      await runGen({
        config: defineConfig({
          outDir: tmpB,
          dialect: "postgres",
          extStyle: "js",
          outputLayout: "flat",
          dbImport: "./db",
          generators: [refEntityFile({ runtimeImport: "@metaobjectsdev/runtime-ts" })],
        }),
        metadata: root,
      });
      expect(readFileSync(join(tmpB, "Vehicle.ts"), "utf8")).toBe(
        readFileSync(join(tmpA, "Vehicle.ts"), "utf8"),
      );
    } finally {
      rmSync(tmpA, { recursive: true, force: true });
      rmSync(tmpB, { recursive: true, force: true });
    }
  });
});

describe("TPH subtype unique keys on MySQL — clear refusal instead of silent omission", () => {
  test("refuses subtype identity.secondary on MySQL with CodegenError naming entity and rule", async () => {
    const root = await loadDoc({
      "metadata.root": {
        package: "fleet",
        children: [
          {
            "object.entity": {
              name: "Vehicle",
              "@discriminator": "kind",
              children: [
                { "source.rdb": { "@table": "vehicles" } },
                { "field.long": { name: "id" } },
                { "field.enum": { name: "kind", "@values": ["FreightTruck", "PassengerVan"], "@required": true } },
                { "field.string": { name: "plateNumber" } },
                { "identity.primary": { name: "pk", "@fields": ["id"] } },
              ],
            },
          },
          {
            "object.entity": {
              name: "FreightTruck",
              extends: "Vehicle",
              "@discriminatorValue": "FreightTruck",
              children: [
                { "identity.secondary": { name: "truckByPlate", "@fields": ["plateNumber"] } },
              ],
            },
          },
          {
            "object.entity": {
              name: "PassengerVan",
              extends: "Vehicle",
              "@discriminatorValue": "PassengerVan",
              children: [],
            },
          },
        ],
      },
    });
    const ctx = makeRenderContext({
      dialect: "mysql",
      loadedRoot: root,
      outDir: "/x",
      dbImport: "~/db",
      pkMap: buildPkMap(root),
      relationMap: buildRelationMap(root),
    });
    const base = root.findObject("Vehicle")! as MetaObject;
    let caught: unknown;
    try {
      renderDrizzleSchema(base, ctx);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(isModelRefusal(caught)).toBe(true);
    const msg = (caught as Error).message;
    expect(msg).toContain(ERR_DRIZZLE_UNSUPPORTED_INDEX);
    expect(msg).toContain("fleet::Vehicle");
    expect(msg).toContain("fleet::FreightTruck");
    expect(msg).toContain("truckByPlate");
    expect(msg).toMatch(/MySQL/i);
    expect(msg).toMatch(/partial/i);
  });

  test("refuses subtype @unique field on MySQL via runGen with CodegenError naming entity and rule", async () => {
    const root = await loadDoc({
      "metadata.root": {
        package: "fleet",
        children: [
          {
            "object.entity": {
              name: "Vehicle",
              "@discriminator": "kind",
              children: [
                { "source.rdb": { "@table": "vehicles" } },
                { "field.long": { name: "id" } },
                { "field.enum": { name: "kind", "@values": ["FreightTruck", "PassengerVan"], "@required": true } },
                { "identity.primary": { name: "pk", "@fields": ["id"] } },
              ],
            },
          },
          {
            "object.entity": {
              name: "FreightTruck",
              extends: "Vehicle",
              "@discriminatorValue": "FreightTruck",
              children: [{ "field.string": { name: "usdotCode", "@unique": true } }],
            },
          },
          {
            "object.entity": {
              name: "PassengerVan",
              extends: "Vehicle",
              "@discriminatorValue": "PassengerVan",
              children: [],
            },
          },
        ],
      },
    });
    const tmp = makeScratch();
    try {
      let caught: unknown;
      try {
        await runGen({
          config: defineConfig({
            outDir: tmp,
            dialect: "mysql",
            extStyle: "js",
            dbImport: "./db",
            generators: [entityFile()],
          }),
          metadata: root,
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(isModelRefusal(caught)).toBe(true);
      const msg = (caught as Error).message;
      expect(msg).toContain(ERR_DRIZZLE_UNSUPPORTED_INDEX);
      expect(msg).toContain("fleet::FreightTruck");
      expect(msg).toContain("usdotCode");
      expect(msg).toContain("vehicles_freighttruck_usdot_code_unique");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("MySQL still accepts TPH tables with base unique keys and subtype index.lookup", async () => {
    const root = await loadDoc({
      "metadata.root": {
        package: "fleet",
        children: [
          {
            "object.entity": {
              name: "Vehicle",
              "@discriminator": "kind",
              children: [
                { "source.rdb": { "@table": "vehicles" } },
                { "field.long": { name: "id" } },
                { "field.enum": { name: "kind", "@values": ["FreightTruck", "PassengerVan"], "@required": true } },
                { "field.string": { name: "vin", "@unique": true } },
                { "identity.primary": { name: "pk", "@fields": ["id"] } },
              ],
            },
          },
          {
            "object.entity": {
              name: "FreightTruck",
              extends: "Vehicle",
              "@discriminatorValue": "FreightTruck",
              children: [
                { "field.string": { name: "usdotCode" } },
                { "index.lookup": { name: "truckByUsdot", "@fields": ["usdotCode"] } },
              ],
            },
          },
          {
            "object.entity": {
              name: "PassengerVan",
              extends: "Vehicle",
              "@discriminatorValue": "PassengerVan",
              children: [],
            },
          },
        ],
      },
    });
    const ctx = makeRenderContext({
      dialect: "mysql",
      loadedRoot: root,
      outDir: "/x",
      dbImport: "~/db",
      pkMap: buildPkMap(root),
      relationMap: buildRelationMap(root),
    });
    const out = renderDrizzleSchema(root.findObject("Vehicle")! as MetaObject, ctx).toString();
    expect(out).toContain('index("truckByUsdot").on(table.usdotCode)');
    expect(out).toContain('.unique()');
  });
});
