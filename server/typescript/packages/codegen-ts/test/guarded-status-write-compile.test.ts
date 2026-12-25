// The guarded status write the agent skills teach (agent-context/skills/metaobjects-runtime-ui),
// compiled against generated output, so the example cannot go stale unnoticed. The peer tests
// are GuardedStatusWrite* in the C#, Java, Kotlin and Python ports.

import { test, expect, setDefaultTimeout } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { entityFile } from "../src/generators/entity-file.js";
import { makeRenderContext } from "../src/render-context.js";
import { buildPkMap } from "../src/pk-resolver.js";
import { buildRelationMap } from "../src/relation-resolver.js";
import type { GenContext } from "../src/generator.js";
import { removeTree } from "../src/scratch-dir.js";
import { COMPILE_TEST_TIMEOUT_MS } from "./compile-timeout.js";

setDefaultTimeout(COMPILE_TEST_TIMEOUT_MS);

const MODEL = {
  "metadata.root": {
    package: "acme",
    children: [
      {
        "object.entity": {
          name: "Order",
          children: [
            { "source.rdb": { "@table": "orders" } },
            { "field.long": { name: "id" } },
            { "field.enum": { name: "status", "@values": ["PENDING", "PAID"], "@required": true } },
            { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
          ],
        },
      },
    ],
  },
};

const example = (member: string): string => `
import { and, eq } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { orders, OrderStatusEnum } from "./Order";

export async function markPaid(db: PgDatabase<PgQueryResultHKT>, id: number): Promise<boolean> {
  const moved = await db.update(orders)
    .set({ status: OrderStatusEnum.enum.${member} })
    .where(and(eq(orders.id, id), eq(orders.status, OrderStatusEnum.enum.PENDING)))
    .returning();
  return moved.length > 0;
}
`;

async function compileExample(member: string): Promise<string[]> {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify(MODEL), { id: "guarded-write.json" }),
  ]);
  expect(errors.map((e) => e.message)).toEqual([]);
  const dir = mkdtempSync(join(import.meta.dir, "tmp-guarded-write-"));
  try {
    const shared = { outputLayout: "flat", outDir: dir, dbImport: "~/db", dialect: "postgres" } as const;
    const ctx: GenContext = {
      entities: root.objects(),
      loadedRoot: root,
      matches: () => true,
      projectRoot: dir,
      config: { ...shared, extStyle: "none" } as never,
      renderContext: makeRenderContext({
        ...shared, loadedRoot: root, pkMap: buildPkMap(root), relationMap: buildRelationMap(root),
      }),
      warn: () => {},
    };
    const files = await entityFile({ allowlists: false }).generate(ctx);
    for (const f of files) writeFileSync(join(dir, f.path), f.content);
    writeFileSync(join(dir, "mark-paid.ts"), example(member));
    const program = ts.createProgram([join(dir, "mark-paid.ts")], {
      strict: true,
      noEmit: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      skipLibCheck: true,
    });
    return ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
  } finally {
    removeTree(dir);
  }
}

test("the taught guarded status write compiles against the generated entity", async () => {
  expect(await compileExample("PAID")).toEqual([]);
});

test("a member the model does not declare fails the build", async () => {
  expect((await compileExample("SETTLED")).join("\n")).toContain("SETTLED");
});
