// row-check api-contract conformance (GENERATED service lanes on Fastify and Hono).
//
// Drives `fixtures/api-contract-conformance/guarded/row-check/` over HTTP against the service
// generated with `api.rowCheck: "on"` (ADR-0073). The policy below is the one the corpus README
// specifies. One server per lane and layout; the seed is applied again before every scenario.

import { afterAll, beforeAll, beforeEach, describe, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { laneLabel } from "../src/api-lane.ts";
import { loadScenarios, runScenario } from "../src/api-contract-scenario.ts";
import {
  exec,
  startGeneratedTenantServer,
  type GeneratedTenantServerHandle,
  type TenantBodyCtx,
  type TenantDeps,
  type TenantLane,
  type TenantSeed,
} from "../src/api-contract-tenant-generated-server.ts";
import { OUTPUT_LAYOUTS } from "../src/output-layout.ts";
import { API_CONTRACT_ROW_CHECK_DIR, API_CONTRACT_ROW_CHECK_SCENARIOS_DIR } from "../src/paths.ts";
import { startPostgres, type RunningPg } from "../src/postgres-container.ts";

const SEED = JSON.parse(readFileSync(join(API_CONTRACT_ROW_CHECK_DIR, "seed.json"), "utf8")) as TenantSeed;
const META_PATH = join(API_CONTRACT_ROW_CHECK_DIR, "meta.json");
const SCENARIOS = loadScenarios(API_CONTRACT_ROW_CHECK_SCENARIOS_DIR);
const LANES: readonly TenantLane[] = ["service", "service-hono"];

const authorOf = (value: unknown): string | undefined => (value as { author?: string } | undefined)?.author;
const folderOwnerOf = (value: unknown): string | undefined => (value as { folderOwner?: string } | undefined)?.folderOwner;

const deps: TenantDeps = {
  policy: {
    allows: (permission, actor, row, input) => {
      if (actor === undefined || !(actor.grants.includes("*") || actor.grants.includes(permission))) return false;
      // CardExtended's owner lives on the joined Folder row (v_card_extended): require the joined field on every verb.
      if (permission.startsWith("acme::files.CardExtended.") && row !== undefined) {
        return folderOwnerOf(row) === actor.name;
      }
      // The README's limit: a note is its author's, before the change and after it.
      return [authorOf(row), authorOf(input)].every((author) => author === undefined || author === actor.name);
    },
  },
  bodies: {
    retitleNote: async (input: { noteId: number; title: string }, ctx: TenantBodyCtx) => {
      await exec(ctx.tx, sql`UPDATE "notes" SET "title" = ${input.title} WHERE "id" = ${input.noteId}`);
    },
    retitleNotes: async (input: { title: string }, ctx: TenantBodyCtx & { readonly rows: readonly { id: number }[] }) => {
      for (const row of ctx.rows) await exec(ctx.tx, sql`UPDATE "notes" SET "title" = ${input.title} WHERE "id" = ${row.id}`);
    },
  },
};

let pg: RunningPg;
beforeAll(async () => {
  pg = await startPostgres();
}, 120_000);
afterAll(async () => {
  await pg?.stop();
}, 60_000);

for (const lane of LANES) {
  for (const layout of OUTPUT_LAYOUTS) {
    describe(`api contract guarded/row-check — ${laneLabel(lane)} [${layout}]`, () => {
      let server: GeneratedTenantServerHandle;
      beforeAll(async () => {
        server = await startGeneratedTenantServer(pg.connectionUri, META_PATH, layout, lane, deps);
      }, 60_000);
      afterAll(async () => {
        await server?.close();
      });
      beforeEach(async () => {
        await server.applySeed(SEED);
      });
      for (const scenario of SCENARIOS) {
        test(scenario.name, async () => {
          await runScenario(scenario, server.baseUrl);
        }, { timeout: 30_000 });
      }
    });
  }
}
