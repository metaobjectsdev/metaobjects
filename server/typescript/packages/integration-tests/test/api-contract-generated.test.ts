// bun:test entry — the GENERATED-routes api-contract lane.
//
// Mirrors api-contract.test.ts (the hand-rolled reference lane) one-for-one,
// but the server under test is the EMITTED Author.routes.ts artifact (Drizzle
// table + Zod schemas + filter/sort allowlists + drizzle-fastify
// mountCrudRoutes), booted over HTTP. Same corpus, same expects → proves the
// deployed artifact implements the cross-port contract, not just the
// golden-snapshot structure.
//
// The lane itself is `src/api-contract-generated-lane.ts`, shared with the service lane.

import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describeGeneratedLane } from "../src/api-contract-generated-lane.ts";
import { startGeneratedServer, type GeneratedServerHandle } from "../src/api-contract-generated-server.ts";
import type { AuthorRow } from "../src/api-contract-server.ts";
import { postgresFor } from "../src/output-layout.ts";
import { API_CONTRACT_DIR } from "../src/paths.ts";

describeGeneratedLane("routes", "routes");

test("runtime browser screen against live generated TypeScript server", async () => {
  const startPostgres = postgresFor("flat");
  const seed = JSON.parse(readFileSync(join(API_CONTRACT_DIR, "seed.json"), "utf8")) as { rows: AuthorRow[] };
  const metaPath = join(API_CONTRACT_DIR, "meta.json");
  const repoRoot = resolve(API_CONTRACT_DIR, "..", "..");
  const script = join(repoRoot, "examples", "dynamic-grid", "scripts", "prove-runtime-screen.tsx");
  const pg = await startPostgres();
  let server: GeneratedServerHandle | null = null;
  try {
    server = await startGeneratedServer(pg.connectionUri, metaPath, "flat", "routes");
    await server.applySeed(seed.rows);
    const res = spawnSync(process.execPath, ["run", script], {
      cwd: repoRoot,
      env: { ...process.env, MO_LIVE_BASE_URL: `${server.baseUrl}/api`, MO_LIVE_BACKEND: "typescript" },
      encoding: "utf8",
      timeout: 60_000,
    });
    if (res.stdout) console.log(res.stdout.trim());
    if (res.status !== 0) {
      throw new Error(`runtime screen proof failed (status=${res.status}):\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
    }
    expect(res.stdout).toContain("[runtime-screen] backend=typescript ");
  } finally {
    if (server) await server.close();
    await pg.stop();
  }
}, { timeout: 60_000 });
