// Cross-port FR-019 conformance (TS — the reference). Loads the shared fixture
// `fixtures/codegen-conformance/shared-provided-enum/input/meta.json`, checks every enum
// field's resolution against the port-neutral decision table beside it
// (`expected-enum-types.json`), and asserts the FR-019 behaviors on generated output (ADR-0026):
//   • Shared materialization — a package-level abstract `field.enum` (`Priority`) extended by
//     TWO entities is materialized ONCE in `enums.ts`; both entities reference it.
//   • `@provided` — a package-level abstract `field.enum` (`Currency`, `@provided: true`) is
//     NOT materialized; consumers import it from the configured `providedEnumModule`, while
//     `@values` still drive the z.enum validation + the DB CHECK.
//   • A `@provided` enum with no `providedEnumModule` config → a codegen-time error.

import { describe, test, expect, setDefaultTimeout } from "bun:test";
import { proveCase, proveTogether } from "@metaobjectsdev/conformance/proof";
import { readFileSync, readdirSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import ts from "typescript";
import { runGen, defineConfig, type ProvidedModuleConfig } from "../../src/index.js";
import { barrel } from "../../src/generators/barrel.js";
import { entityFile } from "../../src/generators/entity-file.js";
import { queriesFile } from "../../src/generators/queries-file.js";
import { routesFile } from "../../src/generators/routes-file.js";
import { contractTypes } from "../../src/generators/contract-types-file.js";
import { plainContracts } from "../../src/generators/plain-contracts-file.js";
import { promptRender } from "../../src/generators/prompt-render-file.js";
import { renderHelper } from "../../src/generators/render-helper-file.js";
import { outputParser } from "../../src/generators/output-parser-file.js";
import { extractor } from "../../src/generators/extractor-file.js";
import { MetaDataLoader, InMemoryStringSource, FIELD_SUBTYPE_ENUM, OBJECT_SUBTYPE_VALUE, type MetaObject, type MetaRoot } from "@metaobjectsdev/metadata";
import { sharedEnumForField, materializedSharedEnums } from "../../src/enum-shared.js";
import { isProvidedValueObject } from "../../src/enum-import.js";
import { renderSharedEnumsFile } from "../../src/templates/enums-file.js";
import { makeScratchDir, removeTree } from "../../src/scratch-dir.js";
import { COMPILE_TEST_TIMEOUT_MS } from "../compile-timeout.js";

setDefaultTimeout(COMPILE_TEST_TIMEOUT_MS);

function findRepoRoot(start: string): string {
  let dir = start;
  while (true) {
    if (existsSync(join(dir, "fixtures")) && existsSync(join(dir, "server"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) throw new Error("could not locate repo root from " + start);
    dir = parent;
  }
}

async function loadSharedFixture(): Promise<MetaRoot> {
  const fxDir = join(findRepoRoot(import.meta.dir), "fixtures", "codegen-conformance", "shared-provided-enum", "input");
  const sources = readdirSync(fxDir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => new InMemoryStringSource(readFileSync(join(fxDir, f), "utf-8"), { id: f, format: "json" }));
  const res = await new MetaDataLoader().load(sources);
  expect(res.errors, "shared FR-019 fixture must load cleanly").toEqual([]);
  return res.root;
}

function loadDecisionTable(): {
  fields: Record<string, { shared: string | null; provided: boolean }>;
  materialized: string[];
} {
  const file = join(findRepoRoot(import.meta.dir), "fixtures", "codegen-conformance", "shared-provided-enum", "expected-enum-types.json");
  return JSON.parse(readFileSync(file, "utf-8"));
}

/** `only`, when given, narrows the run to the objects it accepts (a generator `filter`). */
async function gen(
  root: MetaRoot,
  providedEnumModule?: ProvidedModuleConfig,
  only?: (entity: MetaObject) => boolean,
): Promise<Record<string, string>> {
  const tmp = makeScratchDir("fr019-conf-");
  try {
    await runGen({
      config: defineConfig({
        outDir: tmp,
        extStyle: "none",
        dbImport: "~/db",
        outputLayout: "flat" as const, dialect: "postgres",
        generators:
          only !== undefined ? [entityFile({ filter: only })] : [entityFile(), queriesFile(), barrel()],
        ...(providedEnumModule !== undefined && { providedEnumModule }),
      }),
      metadata: root,
    });
    const files: Record<string, string> = {};
    for (const name of readdirSync(tmp)) if (name.endsWith(".ts")) files[name] = readFileSync(join(tmp, name), "utf-8");
    return files;
  } finally {
    removeTree(tmp);
  }
}

describe("FR-019 shared + provided enum conformance (TS)", () => {
  const provedSharedEnum = proveTogether("codegen-conformance/shared-provided-enum", 3);
  test("shared abstract enum is materialized ONCE; both consumers reference it", async () => {
    const files = await gen(await loadSharedFixture(), "@acme/ext-enums");
    const enums = files["enums.ts"]!;
    expect(enums, "shared enums.ts must be emitted").toBeDefined();
    // Materialized exactly once.
    expect(enums.split('export type Priority =').length - 1).toBe(1);
    expect(enums).toContain('export type Priority = "LOW" | "MEDIUM" | "HIGH";');
    // Both entities reference it, neither redeclares the union.
    for (const name of ["Ticket.ts", "Order.ts"]) {
      const f = files[name]!;
      expect(f).toBeDefined();
      expect(f).toContain('from "./enums"');
      expect(f).toContain("PriorityEnum");
      expect(f).not.toContain("export type Priority =");
    }
    provedSharedEnum();
  });

  test("@provided enum is NOT materialized; referenced from the configured module; @values still drive validation + CHECK", async () => {
    const files = await gen(await loadSharedFixture(), "@acme/ext-enums");
    const enums = files["enums.ts"]!;
    // Currency is provided → never materialized.
    expect(enums).not.toContain("Currency");
    const t = files["Ticket.ts"]!;
    // Referenced from the configured external module.
    expect(t).toContain('export { type Currency } from "@acme/ext-enums";');
    // @values stay the SSOT: validation + CHECK are still emitted from the members.
    expect(t).toContain('z.enum(["USD", "EUR", "GBP"])');
    expect(t).toContain("currency IN ('USD', 'EUR', 'GBP')");
    provedSharedEnum();
  });

  // A CHAINED declaration: root abstract `Money extends` root abstract `@provided Currency`.
  // Per ADR-0026 §2 a materialized type is named for ITS OWN declaration, and ADR-0039 makes
  // @provided declaration-layer (it does not flow down the chain), so `Money` is its own type,
  // materialized from the members it inherits — NOT a reference to a hand-written `Money` the
  // adopter never declared. #246 guarantees the chain can rename the vocabulary but never
  // mutate it. All five ports must agree here.
  test("a root abstract enum extending a @provided enum is materialized under its OWN name", async () => {
    const files = await gen(await loadSharedFixture(), "@acme/ext-enums");
    const enums = files["enums.ts"]!;
    expect(enums).toContain('export type Money = "USD" | "EUR" | "GBP";');
    // Currency itself stays provided — the chain must not drag it into materialization.
    expect(enums).not.toContain("export type Currency =");
    const inv = files["Invoice.ts"]!;
    expect(inv).toBeDefined();
    expect(inv).toContain('from "./enums"');
    expect(inv).not.toContain('from "@acme/ext-enums"');
  });

  // The DECISION TABLE (`expected-enum-types.json`) is the port-neutral oracle: for every
  // object-hosted enum field in the shared input, which shared declaration its type resolves
  // to (or none), and whether that declaration is `@provided`. Every port computes the table
  // from the function its generators call and must match it exactly, in both directions, so a
  // case cannot be added to the input without all five ports answering it.
  test("every enum field resolves to the shared declaration the decision table names", async () => {
    const root = await loadSharedFixture();
    const expected = loadDecisionTable();
    const actual: Record<string, { shared: string | null; provided: boolean }> = {};
    for (const obj of root.objects()) {
      for (const field of obj.fields()) {
        if (field.subType !== FIELD_SUBTYPE_ENUM) continue;
        const shared = sharedEnumForField(field);
        actual[`${obj.resolutionKey()}.${field.name}`] = {
          shared: shared?.declaration ?? null,
          provided: shared?.provided ?? false,
        };
      }
    }
    expect(actual).toEqual(expected.fields);
    expect(materializedSharedEnums(root).map((e) => e.name).sort()).toEqual(expected.materialized);
    provedSharedEnum();
  });

  // MULTI-HOP, on generated output. Each consumer below reaches the shared `Priority` through
  // one or more intermediate fields whose NAME differs from the declaration's (`severity`,
  // `importance`), so naming the type after the immediate super would emit `Severity` /
  // `Importance` instead. The hosts are two entities and a value object.
  test("multi-hop consumers reference the shared type; it is materialized exactly once", async () => {
    const files = await gen(await loadSharedFixture(), "@acme/ext-enums");
    const enums = files["enums.ts"]!;
    expect(enums.split("export type Priority =").length - 1).toBe(1);
    expect(enums.split("export type Money =").length - 1).toBe(1);

    const task = files["Task.ts"]!;
    expect(task).toContain('export { type Priority, PriorityEnum } from "./enums";');
    expect(task).toContain("urgency: PriorityEnum.optional()");
    expect(task).toContain("importance: PriorityEnum.optional()");
    expect(task).not.toContain("export type Priority =");
    expect(task).not.toContain("TaskUrgency");
    expect(task).not.toContain("export type Importance");
    expect(task).not.toContain("ImportanceEnum");

    const subtask = files["Subtask.ts"]!;
    expect(subtask).toContain('export { type Priority, PriorityEnum } from "./enums";');
    expect(subtask).toContain("rank: PriorityEnum.optional()");
    expect(subtask).not.toContain("export type Priority =");
    expect(subtask).not.toContain("export type Importance");
    expect(subtask).not.toContain("export type Rank");
    expect(subtask).not.toContain("RankEnum");

    const badge = files["TicketBadge.ts"]!;
    expect(badge).toContain('import { type Priority, PriorityEnum } from "./enums";');
    expect(badge).toContain("badge?: Priority | undefined;");
    expect(badge).toContain("badge: PriorityEnum.optional()");
    expect(badge).not.toContain("export type Severity");
    expect(badge).not.toContain("SeverityEnum");
    expect(badge).not.toContain("TicketBadgeBadge");
  });

  // The projection over a view. Its read schema validates with the declaration's members and
  // declares no named enum of its own, so there is no per-projection enum type to drift from
  // the shared one (in TypeScript the row's field type is the same literal union structurally).
  test("a multi-hop projection field takes the shared declaration's members and no enum of its own", async () => {
    const files = await gen(await loadSharedFixture(), "@acme/ext-enums");
    const summary = files["TicketSummary.ts"]!;
    expect(summary).toBeDefined();
    expect(summary).toContain('level: z.enum(["LOW", "MEDIUM", "HIGH"])');
    expect(summary).not.toContain("TicketSummaryLevel");
    expect(summary).not.toContain("export type Level");
    expect(summary).not.toContain("export type Severity");
  });

  // Two fields of ONE object whose immediate supers are same-named fields (`tier`) of different
  // objects, resolving to DIFFERENT shared declarations. Naming by the immediate super gives both
  // the name `Tier`, and the per-file dedupe then drops one of them.
  test("same-named immediate supers resolving to different shared types stay distinct", async () => {
    const files = await gen(await loadSharedFixture(), "@acme/ext-enums");
    const refund = files["Refund.ts"]!;
    expect(refund).toBeDefined();
    expect(refund).not.toContain("export type Tier");
    expect(refund).not.toContain("TierEnum");
    expect(refund).toContain("ticketTier: PriorityEnum.optional()");
    expect(refund).toContain("invoiceTier: MoneyEnum.optional()");
    // `unit` reaches the materialized `Money`; `tender` reaches the @provided `Currency`,
    // which is referenced from the configured module and never materialized.
    expect(refund).toContain("unit: MoneyEnum.optional()");
    expect(refund).toContain('export { type Currency } from "@acme/ext-enums";');
    expect(refund).toContain('tender: z.enum(["USD", "EUR", "GBP"]).optional()');
    expect(files["enums.ts"]!).not.toContain("Currency");
  });

  // NEGATIVES. A field that redeclares `@values` or `@intValueMap` part-way down the chain
  // starts a new vocabulary, and so does everything extending it; an enum that never reaches a
  // shared declaration stays inline. Each keeps a locally declared union and takes nothing
  // from the shared module for that field.
  test("a mid-chain redeclaration and a chain with no shared declaration stay inline", async () => {
    const files = await gen(await loadSharedFixture(), "@acme/ext-enums");
    const task = files["Task.ts"]!;
    // `phase` redeclares @values: its own members, not the shared Priority's.
    expect(task).toContain('export type Tier = "OPEN" | "DONE";');
    // `weight` redeclares @intValueMap over the inherited members: its own inline union.
    expect(task).toContain('export type Severity = "LOW" | "MEDIUM" | "HIGH";');
    const subtask = files["Subtask.ts"]!;
    expect(subtask).toContain('export type Phase = "OPEN" | "DONE";');
    expect(subtask).toContain('export type Weight = "LOW" | "MEDIUM" | "HIGH";');
    const refund = files["Refund.ts"]!;
    expect(refund).toContain('export type Status = "NEW" | "PAID";');
  });

  // MUST-GENERATE. When the run is scoped to one object whose only enum reaches `Priority`
  // through `Ticket.severity`, the shared module must still carry `Priority` — otherwise a
  // consumer references a type nothing generated (the failure #259 reported). Scoping to the
  // projection, and to the value object, each leaves `Priority` as the one materialized enum.
  for (const only of ["TicketSummary", "TicketBadge"]) {
    test(`a run scoped to ${only} alone still materializes the shared enum`, async () => {
      const root = await loadSharedFixture();
      const enums = renderSharedEnumsFile(root, { select: (fqn) => fqn === `acme::shop::${only}` });
      expect(enums).not.toBeNull();
      expect(enums!).toContain('export type Priority = "LOW" | "MEDIUM" | "HIGH";');
      expect(enums!).not.toContain("Money");
    });
  }

  // A generator `filter` narrows which entity files are written, not which enums exist.
  test("an entity-file run filtered to the projection still writes the shared enums module", async () => {
    const files = await gen(await loadSharedFixture(), "@acme/ext-enums", (e) => e.name === "TicketSummary");
    expect(Object.keys(files).sort()).toEqual(["TicketSummary.ts", "enums.ts"]);
    expect(files["enums.ts"]!).toContain('export type Priority = "LOW" | "MEDIUM" | "HIGH";');
  });

  test("a @provided enum with no providedEnumModule config is a codegen-time error naming the enum", async () => {
    let err: unknown;
    try {
      await gen(await loadSharedFixture()); // no providedEnumModule
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("Currency");
  });

  test("two shared enums with one name in two packages are ERR_NAME_COLLISION, never one dropped", async () => {
    // One enums.ts holds every shared enum under its own name: keeping the first Tier would
    // type beta's fields with alpha's members.
    const pkg = (name: string, values: string[]) => new InMemoryStringSource(JSON.stringify({ "metadata.root": {
      package: name, children: [
        { "field.enum": { name: "Tier", abstract: true, "@values": values } },
        { "object.value": { name: "Plan", children: [ { "field.enum": { name: "tier", extends: `${name}::Tier` } } ] } },
      ] } }), { id: `${name}.json`, format: "json" });
    const res = await new MetaDataLoader().load([pkg("alpha", ["GOLD", "SILVER"]), pkg("beta", ["FREE", "PRO"])]);
    expect(res.errors).toEqual([]);
    expect(() => materializedSharedEnums(res.root)).toThrow('ERR_NAME_COLLISION: "alpha::Tier" and "beta::Tier"');
  });

  test("providedEnumModule package map resolves @provided enums by declaring package", async () => {
    const files = await gen(await loadSharedFixture(), { "acme::shop": "@acme/shop-enums" });
    expect(files["Ticket.ts"]!).toContain('export { type Currency } from "@acme/shop-enums";');
    expect(files["enums.ts"]!).not.toContain("Currency");
  });
});

function walkTsFiles(dir: string, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) Object.assign(out, walkTsFiles(full, rel));
    else if (entry.name.endsWith(".ts")) out[rel] = readFileSync(full, "utf-8");
  }
  return out;
}

async function loadProvidedVoFixture(): Promise<MetaRoot> {
  const fxDir = join(findRepoRoot(import.meta.dir), "fixtures", "codegen-conformance", "provided-value-object", "input");
  const sources = readdirSync(fxDir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => new InMemoryStringSource(readFileSync(join(fxDir, f), "utf-8"), { id: f, format: "json" }));
  const res = await new MetaDataLoader().load(sources);
  expect(res.errors, "shared provided-value-object fixture must load cleanly").toEqual([]);
  return res.root;
}

function loadProvidedVoDecisionTable(): {
  valueObjects: Record<string, { name: string; package: string; provided: boolean; materialized: boolean }>;
} {
  const file = join(
    findRepoRoot(import.meta.dir),
    "fixtures",
    "codegen-conformance",
    "provided-value-object",
    "expected-value-objects.json",
  );
  return JSON.parse(readFileSync(file, "utf-8"));
}

describe("ADR-0026 @provided value objects conformance (TS)", () => {
  const provedValueObject = proveTogether("codegen-conformance/provided-value-object", 2);
  test("every value object in the shared fixture matches the decision table (own-only @provided)", async () => {
    const root = await loadProvidedVoFixture();
    const expected = loadProvidedVoDecisionTable();
    const actual: Record<string, { name: string; package: string; provided: boolean; materialized: boolean }> = {};
    const materialized: string[] = [];
    for (const obj of root.objects()) {
      if (obj.subType !== OBJECT_SUBTYPE_VALUE) continue;
      const provided = isProvidedValueObject(obj);
      const key = obj.resolutionKey();
      const pkg = key.includes("::") ? key.slice(0, key.lastIndexOf("::")) : "";
      actual[key] = { name: obj.name, package: pkg, provided, materialized: !provided };
      if (!provided) materialized.push(obj.name);
    }
    expect(actual).toEqual(expected.valueObjects);
    const expectedMaterialized = Object.values(expected.valueObjects)
      .filter((v) => v.materialized)
      .map((v) => v.name)
      .sort();
    expect(materialized.sort()).toEqual(expectedMaterialized);
    provedValueObject();
  });

  test("emits no file for @provided value objects and points every generated use at the configured package module", async () => {
    const root = await loadProvidedVoFixture();
    const tmp = makeScratchDir("provided-vo-");
    try {
      await runGen({
        config: defineConfig({
          outDir: tmp,
          extStyle: "none",
          dbImport: "~/db",
          outputLayout: "flat",
          dialect: "postgres",
          providedEnumModule: {
            "acme::common": "@acme/money",
            "acme::geo": "@acme/geo",
          },
          generators: [
            entityFile(),
            queriesFile(),
            routesFile(),
            barrel(),
            contractTypes(),
            plainContracts(),
            promptRender(),
            renderHelper(),
            outputParser(),
            extractor(),
          ],
        }),
        metadata: root,
      });
      const files = walkTsFiles(tmp);

      // No class, schema or contract file is emitted for @provided value objects.
      expect(files["Money.ts"]).toBeUndefined();
      expect(files["Address.ts"]).toBeUndefined();
      expect(files["Money.plain.ts"]).toBeUndefined();
      expect(files["Address.plain.ts"]).toBeUndefined();

      // Non-@provided value objects (including a subtype extending a @provided one) ARE emitted.
      expect(files["LineItem.ts"]).toBeDefined();
      expect(files["DiscountedMoney.ts"]).toBeDefined();
      expect(files["LineItem.plain.ts"]).toBeDefined();
      expect(files["DiscountedMoney.plain.ts"]).toBeDefined();

      // Barrel excludes provided value objects and includes emitted ones.
      const index = files["index.ts"]!;
      expect(index).not.toContain('"./Money"');
      expect(index).not.toContain('"./Address"');
      expect(index).toContain('"./LineItem"');
      expect(index).toContain('"./DiscountedMoney"');
      expect(index).toContain('"./Order"');
      expect(index).toContain('"./Shipment"');
      expect(index).toContain('"./OrderSummary"');

      // Entity referencing @provided Money (single, array, map) and nested LineItem.
      const order = files["Order.ts"]!;
      expect(order).toContain('import type { Money } from "@acme/money";');
      expect(order).not.toContain("MoneyInsertSchema");
      expect(order).toContain(".$type<Money>()");
      expect(order).toContain(".$type<Money[]>()");
      expect(order).toContain(".$type<Record<string, Money>>()");
      expect(order).toContain("z.number().int().min(0)");
      expect(order).toContain("z.string().min(3).max(3)");

      // Nested VO referencing @provided Money.
      const lineItem = files["LineItem.ts"]!;
      expect(lineItem).toContain('import type { Money } from "@acme/money";');
      expect(lineItem).toContain("price: Money;");
      expect(lineItem).not.toContain("MoneyInsertSchema");

      // Flattened @provided Address emits flattened columns and never imports ./Address.
      const shipment = files["Shipment.ts"]!;
      expect(shipment).toContain("destinationStreet");
      expect(shipment).toContain("destinationCity");
      expect(shipment).not.toContain('./Address"');

      // Projection references @provided Money and validates inline.
      const summary = files["OrderSummary.ts"]!;
      expect(summary).toContain('import type { Money } from "@acme/money";');
      expect(summary).not.toContain("MoneyInsertSchema");

      // Prompt tier (render handle, response parser, extractor) imports external Money.
      const promptFile = (suffix: string) =>
        Object.entries(files).find(([k]) => k.endsWith(suffix))?.[1];
      expect(promptFile("prompts.ts")).toContain('from "@acme/money"');
      expect(promptFile("SummarizeOrder.response.ts")).toContain('from "@acme/money"');
      expect(promptFile("SummarizeOrder.extractor.ts")).toContain('from "@acme/money"');

      // Contract types & plain contracts import external Money and never import ./Money.
      expect(files["Order.contract.ts"]!).toContain('import type { Money } from "@acme/money";');
      expect(files["Order.contract.ts"]!).not.toContain("MoneyInsertSchema");
      expect(files["Order.plain.ts"]!).toContain('import type { Money } from "@acme/money";');
      expect(files["Order.plain.ts"]!).not.toContain("./Money.plain");
    } finally {
      removeTree(tmp);
    }
    provedValueObject();
  });

  test("missing or unmapped providedEnumModule stops generation naming the value object and its package", async () => {
    const root = await loadProvidedVoFixture();
    // 1. Completely unset
    let unsetErr: unknown;
    try {
      await gen(root);
    } catch (e) {
      unsetErr = e;
    }
    expect(unsetErr).toBeInstanceOf(Error);
    expect((unsetErr as Error).message).toContain("Money");
    expect((unsetErr as Error).message).toContain("acme::common");

    // 2. Map present, missing acme::common
    let unmappedErr: unknown;
    try {
      await gen(root, { "acme::geo": "@acme/geo" });
    } catch (e) {
      unmappedErr = e;
    }
    expect(unmappedErr).toBeInstanceOf(Error);
    expect((unmappedErr as Error).message).toContain("Money");
    expect((unmappedErr as Error).message).toContain("acme::common");
  });

  test("real TypeScript build compiles and runs model validation against hand-written Money and Address classes", async () => {
    const root = await loadProvidedVoFixture();
    // Place temp dir inside test/ so ts.createProgram resolves workspace node_modules (zod, drizzle-orm, etc.).
    const tmp = mkdtempSync(join(import.meta.dir, "tmp-provided-vo-compile-"));
    const outDir = join(tmp, "generated");
    const extDir = join(tmp, "external");
    mkdirSync(extDir, { recursive: true });
    // Hand-written external classes/types supplied by the adopter.
    writeFileSync(
      join(extDir, "money.ts"),
      [
        "export class Money {",
        "  constructor(public readonly amount: number, public readonly currency: string) {}",
        "}",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(extDir, "geo.ts"),
      [
        "export interface Address {",
        "  street: string;",
        "  city: string;",
        "}",
        "",
      ].join("\n"),
    );
    try {
      await runGen({
        config: defineConfig({
          outDir,
          extStyle: "none",
          dbImport: "../external/db",
          outputLayout: "package",
          dialect: "postgres",
          providedEnumModule: {
            "acme::common": "../external/money",
            "acme::geo": "../external/geo",
          },
          generators: [
            entityFile({ allowlists: false }),
            queriesFile(),
            barrel(),
            contractTypes(),
            plainContracts(),
            promptRender(),
            renderHelper(),
            outputParser(),
            extractor(),
          ],
        }),
        metadata: root,
      });

      // Consumer file proving hand-written Money works seamlessly with generated Order/LineItem/OrderSummary/Prompt types.
      writeFileSync(
        join(tmp, "consumer.ts"),
        [
          'import { Money } from "./external/money";',
          'import type { Order, OrderCreate } from "./generated/acme/shop/Order";',
          'import type { LineItem } from "./generated/acme/shop/LineItem";',
          'import type { OrderSummary } from "./generated/acme/shop/OrderSummary";',
          'import type { Order as PlainOrder } from "./generated/acme/shop/Order.plain";',
          "const price = new Money(1250, \"USD\");",
          "const item: LineItem = { sku: \"SKU-1\", price };",
          "const create: OrderCreate = { total: price, items: [item], adjustments: [price], breakdown: { tax: price } };",
          "const check = (o: Order, s: OrderSummary, p: PlainOrder): [Money, Money, Money] => [o.total, s.total, p.total];",
          "export { create, check };",
          "",
        ].join("\n"),
      );

      const emitted = Object.keys(walkTsFiles(outDir)).map((rel) => join(outDir, rel));
      const allPaths = [
        join(extDir, "money.ts"),
        join(extDir, "geo.ts"),
        ...emitted,
        join(tmp, "consumer.ts"),
      ];
      const program = ts.createProgram(allPaths, {
        strict: true,
        noEmit: true,
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        skipLibCheck: true,
      });
      const diags = ts.getPreEmitDiagnostics(program).map((d) => {
        const where = d.file && d.start !== undefined
          ? `${d.file.fileName.slice(tmp.length + 1)}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1} `
          : "";
        return `${where}${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
      });
      expect(diags).toEqual([]);

      // Runtime validation proof: model rules on @provided Money MUST still run (both Zod and plain contracts).
      const orderMod = await import(join(outDir, "acme/shop/Order.ts"));
      const plainMod = await import(join(outDir, "acme/shop/Order.plain.ts"));
      const valid = { total: { amount: 500, currency: "USD" } };
      expect(orderMod.OrderInsertSchema.safeParse(valid).success).toBe(true);
      expect(plainMod.parseOrderCreate(valid).ok).toBe(true);

      const negativeAmount = { total: { amount: -1, currency: "USD" } };
      expect(orderMod.OrderInsertSchema.safeParse(negativeAmount).success).toBe(false);
      expect(plainMod.parseOrderCreate(negativeAmount).ok).toBe(false);

      const badCurrency = { total: { amount: 500, currency: "US" } };
      expect(orderMod.OrderInsertSchema.safeParse(badCurrency).success).toBe(false);
      expect(plainMod.parseOrderCreate(badCurrency).ok).toBe(false);

      const missingCurrency = { total: { amount: 500 } };
      expect(orderMod.OrderInsertSchema.safeParse(missingCurrency).success).toBe(false);
      expect(plainMod.parseOrderCreate(missingCurrency).ok).toBe(false);
    } finally {
      removeTree(tmp);
    }
  });

  test("refuses every value in the shared provided-value-object-rules cases", async () => {
    const fxDir = join(findRepoRoot(import.meta.dir), "fixtures", "codegen-conformance", "provided-value-object-rules");
    const res = await new MetaDataLoader().load([
      new InMemoryStringSource(readFileSync(join(fxDir, "input", "meta.rules.json"), "utf-8"), { id: "meta.rules.json", format: "json" }),
    ]);
    expect(res.errors).toEqual([]);
    const cases = JSON.parse(readFileSync(join(fxDir, "cases.json"), "utf-8")) as {
      valid: unknown;
      invalid: Record<string, unknown>;
    };
    const tmp = mkdtempSync(join(import.meta.dir, "tmp-provided-vo-rules-"));
    const outDir = join(tmp, "generated");
    mkdirSync(join(tmp, "external"), { recursive: true });
    writeFileSync(
      join(tmp, "external", "ticket.ts"),
      "export interface Ticket { code: string; status: string; weight: number; replies?: Ticket[] }\n",
    );
    try {
      await runGen({
        config: defineConfig({
          outDir,
          extStyle: "none",
          dbImport: "../external/db",
          dialect: "postgres",
          providedEnumModule: "../external/ticket",
          generators: [entityFile({ allowlists: false }), plainContracts()],
        }),
        metadata: res.root,
      });
      const zod = await import(join(outDir, "Desk.ts"));
      const plain = await import(join(outDir, "Desk.plain.ts"));

      expect(zod.DeskInsertSchema.safeParse({ ticket: cases.valid }).success).toBe(true);
      expect(plain.parseDeskCreate({ ticket: cases.valid }).ok).toBe(true);
      for (const [name, ticket] of Object.entries(cases.invalid)) {
        expect(zod.DeskInsertSchema.safeParse({ ticket }).success, name).toBe(false);
        expect(plain.parseDeskCreate({ ticket }).ok, name).toBe(false);
      }
    } finally {
      removeTree(tmp);
    }
    proveCase("codegen-conformance/provided-value-object-rules");
  });
});
