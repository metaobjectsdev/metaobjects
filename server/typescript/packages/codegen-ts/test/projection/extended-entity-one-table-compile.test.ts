// An entity that extends another stored entity and adds only a read-only view is stored in
// the base's table. TypeScript declares that table once, in the base's module: the extended
// module imports it, re-exports it, and adds its own view. Its reads go to the view, its
// writes to the base's table. The whole output, barrel included, is compiled with tsc.

import { describe, test, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { defineConfig, runGen } from "../../src/index.js";
import { barrel, entityFile, queriesFile, routesFile } from "../../src/generators/index.js";
import type { Dialect } from "../../src/metaobjects-config.js";
import { removeTree } from "../../src/scratch-dir.js";
import { COMPILE_TEST_TIMEOUT_MS } from "../compile-timeout.js";

setDefaultTimeout(COMPILE_TEST_TIMEOUT_MS);

const CORPUS = join(import.meta.dir, "../../../../../../fixtures/api-contract-conformance/extended/meta.json");

/** Generate the corpus model's TypeScript into a scratch directory and hand it to `use`. */
async function generated(dialect: Dialect, use: (dir: string, read: (name: string) => string, files: string[]) => void) {
  const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(readFileSync(CORPUS, "utf8"))]);
  expect(errors).toEqual([]);
  const dir = mkdtempSync(join(import.meta.dir, `tmp-extended-${dialect}-`));
  try {
    const run = await runGen({
      metadata: root,
      config: defineConfig({
        outDir: dir, extStyle: "none", dbImport: "./db", dialect,
        generators: [entityFile(), queriesFile(), routesFile(), barrel()],
      }),
    });
    expect(run.warnings).toEqual([]);
    const files = run.files.map((f) => (f.path.startsWith("/") ? f.path : join(dir, f.path)));
    use(dir, (name) => readFileSync(join(dir, name), "utf8"), files);
  } finally {
    removeTree(dir);
  }
}

describe("an extended entity that adds only a view", () => {
  test("declares no second table: it re-exports the base's and adds its view", async () => {
    await generated("postgres", (_dir, read) => {
      expect(read("Order.ts")).toContain('export const orders = pgTable("orders"');
      const extended = read("OrderListing.ts");
      expect(extended).not.toContain("pgTable(");
      expect(extended).toMatch(/import \{[^}]*\borders\b[^}]*\} from "\.\/Order"/);
      expect(extended).toMatch(/export \{ orders \};/);
      expect(extended).toContain('pgView("v_order_listing"');
      expect(extended).toContain('customerName: text("customer_name")');
    });
  });

  test("the insert schema of the extended entity leaves the added field out", async () => {
    await generated("postgres", (_dir, read) => {
      const insert = /export const OrderListingInsertSchema = [\s\S]*?\n\}\)/.exec(read("OrderListing.ts"))?.[0];
      expect(insert).toContain("customerId");
      expect(insert).not.toContain("customerName");
    });
  });

  test("reads go to the view and writes to the base's table", async () => {
    await generated("postgres", (_dir, read) => {
      const queries = read("OrderListing.queries.ts");
      expect(queries).toMatch(/findOrderListingById[\s\S]*from\(orderListingView\)/);
      expect(queries).toMatch(/createOrderListing[\s\S]*insert\(orders\)[\s\S]*from\(orderListingView\)/);
      expect(queries).toMatch(/updateOrderListing[\s\S]*update\(orders\)[\s\S]*from\(orderListingView\)/);
      expect(queries).toMatch(/deleteOrderListingById[\s\S]*delete\(orders\)/);
    });
  });

  for (const dialect of ["postgres", "sqlite"] as const) {
    test(`${dialect}: the entity, query and barrel files compile`, async () => {
      await generated(dialect, (_dir, _read, files) => {
        // The route files need a db module and Fastify; the api-contract lane runs those.
        const program = ts.createProgram(files.filter((f) => !f.endsWith(".routes.ts")), {
          strict: true, noEmit: true, verbatimModuleSyntax: true,
          target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
          moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true,
        });
        const messages = ts.getPreEmitDiagnostics(program).map((d) =>
          `${d.file?.fileName.split("/").pop()}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
        expect(messages).toEqual([]);
      });
    });
  }
});
