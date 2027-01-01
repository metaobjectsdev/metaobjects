// The generated API client against the generated service routes (`api-client`, release row AC1).
//
// Generates the operations corpus's service, its transport and its API client in one run, boots
// the service over HTTP, and calls every declared operation through the client: each answers the
// value the corpus's scenarios expect, and each refusal answers its typed error body (a declared
// `@errors` code, the shell's `forbidden` and `not_found`, the REST contract's `validation`). The
// corpus's scenarios drive the same routes over raw HTTP in api-contract-operations.test.ts; this
// file proves the client calls them at the method, path and input placement the routes read.

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { DEFAULT_PHYSICAL_NAMING } from "@metaobjectsdev/metadata";
import { defineConfig, runGen } from "@metaobjectsdev/codegen-ts";
import { apiClientFile, entityFile } from "@metaobjectsdev/codegen-ts/generators";
import { apiGenerators, serveApi } from "../src/api-lane.ts";
import { loadMetadataFile } from "../src/load-metadata.ts";
import { API_CONTRACT_OPERATIONS_DIR } from "../src/paths.ts";
import { OUTPUT_LAYOUTS, postgresFor } from "../src/output-layout.ts";
import { pgPoolCloser } from "../src/pg-pool-close.ts";
import { laneLabel } from "../src/api-lane.ts";
import {
  startGeneratedOperationsServer,
  type GeneratedOperationsServerHandle,
  type OperationsSeed,
} from "../src/api-contract-operations-generated-server.ts";
import { proveCase } from "@metaobjectsdev/conformance/proof";

const SEED = JSON.parse(readFileSync(join(API_CONTRACT_OPERATIONS_DIR, "seed.json"), "utf8")) as OperationsSeed;
const META_PATH = join(API_CONTRACT_OPERATIONS_DIR, "meta.json");

type Result = { ok: boolean; status: number; value?: unknown; error?: unknown };
type Call = (...args: unknown[]) => Promise<Result>;
type NotesClient = Record<"noteCount" | "searchNotes" | "postMessage" | "clearDrafts" | "renameNote" | "pinNotes" | "noteDigest", Call>;
type ClientModule = { createNotesClient(options: Record<string, unknown>): NotesClient };

const as = (grants: string) => ({ headers: { "x-actor": "ann", "x-grants": grants } });

for (const lane of ["service", "service-hono"] as const) for (const layout of OUTPUT_LAYOUTS) describe(`api client round trip — ${laneLabel(lane)} [${layout}]`, () => {
  const startDb = postgresFor(layout);

  test("every declared operation, called through the generated client, answers its value or its typed error", async () => {
    const pg = await startDb();
    let server: GeneratedOperationsServerHandle | null = null;
    try {
      server = await startGeneratedOperationsServer(pg.connectionUri, META_PATH, API_CONTRACT_OPERATIONS_DIR, layout, lane, [apiClientFile()]);
      await server.applySeed(SEED);
      const file = join(server.genDir, "acme", "notes", "client", "NotesClient.ts");
      expect(existsSync(file)).toBe(true);
      const { createNotesClient } = (await import(pathToFileURL(file).href)) as ClientModule;
      // The address the names contract gives the API, as a deployment would set it.
      process.env.NOTES_ADDRESS = server.baseUrl;
      const notes = createNotesClient({});

      // A public query at its derived path, no actor.
      expect(await notes.noteCount()).toEqual({ ok: true, status: 200, value: { count: 3, pinned: 1 } });
      // A GET query's input in the query string; a missing required member is the contract's 400.
      expect(await notes.searchNotes({ q: "ship" })).toEqual({ ok: true, status: 200, value: { hits: 2 } });
      const invalid = await notes.searchNotes({});
      expect(invalid).toMatchObject({ ok: false, status: 400, error: { error: "validation", issues: [{ path: ["q"], code: "invalid_type" }] } });

      // A command's input in the body, its permission from the actor.
      expect(await notes.postMessage({ to: "bob", text: "hello" }, as("messages.post"))).toEqual({ ok: true, status: 200, value: { to: "bob", length: 5 } });
      expect(await notes.postMessage({ to: "nobody", text: "hello" }, as("messages.post"))).toEqual({ ok: false, status: 409, error: { error: "recipient_unknown" } });
      expect(await notes.postMessage({ to: "bob", text: "hello" }, as("notes.read"))).toEqual({ ok: false, status: 403, error: { error: "forbidden" } });

      // A command with no output answers 204.
      expect(await notes.clearDrafts()).toEqual({ ok: true, status: 204, value: undefined });

      // A keyed command: the key fills the bound path, the body carries the rest.
      expect(await notes.renameNote(2, { title: "Plan the retreat" }, as("notes.write"))).toEqual({ ok: true, status: 200, value: { id: 2, title: "Plan the retreat", length: 16 } });
      expect(await notes.renameNote(2, { title: "Plan the retreat" }, as("notes.write"))).toEqual({ ok: false, status: 409, error: { error: "title_unchanged" } });
      expect(await notes.renameNote(99, { title: "Anything" }, as("notes.write"))).toEqual({ ok: false, status: 404, error: { error: "not_found" } });

      // A keyed query at its derived path.
      expect(await notes.noteDigest(2, as("notes.read"))).toEqual({ ok: true, status: 200, value: { id: 2, title: "Plan the retreat", length: 16 } });
      expect(await notes.noteDigest(1, as("messages.post"))).toEqual({ ok: false, status: 403, error: { error: "forbidden" } });

      // A command over a list of keys: the list is the body, and one unknown key refuses it whole.
      expect(await notes.pinNotes({ noteIds: [2, 99] }, as("notes.write"))).toEqual({ ok: false, status: 404, error: { error: "not_found" } });
      expect(await notes.pinNotes({ noteIds: [2, 3] }, as("notes.write"))).toEqual({ ok: true, status: 200, value: { count: 3, pinned: 3 } });
    } finally {
      delete process.env.NOTES_ADDRESS;
      if (server) await server.close();
      await pg.stop();
    }
    proveCase("own/api-client");
  }, { timeout: 90_000 });
});

// A GET or DELETE operation's input travels in the query string, which carries only text. The
// transports read each member as its declared type before the input schema checks it: a number, a
// boolean, an array (every occurrence of its key) and an object member (its JSON text). This model
// declares one input of each, on a query (GET, derived path) and on a command bound to DELETE, and
// each body answers its input, so a value that did not survive the trip shows in the answer.
const QUERY_INPUTS = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "api-client-query-inputs.json");

type ProbesClient = Record<"lookup" | "matches" | "purge", Call>;

for (const lane of ["service", "service-hono"] as const) describe(`api client round trip, typed query inputs — ${laneLabel(lane)}`, () => {
  test("number, boolean, array and object members of a GET and a DELETE input arrive typed", async () => {
    const db = await postgresFor("flat")();
    const genRoot = join(dirname(fileURLToPath(import.meta.url)), "..", ".gen-tmp");
    mkdirSync(genRoot, { recursive: true });
    const dir = mkdtempSync(join(genRoot, "api-client-query-inputs-"));
    const pool = new pg.Pool({ connectionString: db.connectionUri });
    const closePool = pgPoolCloser(pool);
    let served: { baseUrl: string; close(): Promise<void> } | undefined;
    try {
      const root = await loadMetadataFile(QUERY_INPUTS);
      root.physicalNaming = DEFAULT_PHYSICAL_NAMING;
      const r = await runGen({
        config: defineConfig({
          outDir: dir,
          extStyle: "none",
          dialect: "postgres",
          dbImport: "./db",
          apiPrefix: "/api",
          generators: [...apiGenerators(lane, [entityFile()], () => []), apiClientFile()],
        }),
        metadata: root,
      });
      expect(r.warnings).toEqual([]);
      const echo = (input: unknown) => input;
      let listQuery: unknown;
      const matches = (input: unknown, query: unknown) => {
        listQuery = query;
        return [input];
      };
      served = await serveApi(lane, dir, drizzle(pool), async () => {
        throw new Error("service lanes only");
      }, { deps: { bodies: { lookup: echo, matches, purge: echo } } });
      const { createProbesClient } = (await import(pathToFileURL(join(dir, "acme", "probe", "client", "ProbesClient.ts")).href)) as {
        createProbesClient(options: Record<string, unknown>): ProbesClient;
      };
      const probes = createProbesClient({ baseUrl: served.baseUrl });

      const full = { limit: 5, pinned: false, ratio: 0.25, q: "a b&c", tags: ["x", "y z"], ids: [3, 1], range: { from: 1, to: 9 } };
      expect(await probes.lookup(full)).toEqual({ ok: true, status: 200, value: full });
      // One element of an array member is still an array; an absent optional member stays absent.
      expect(await probes.lookup({ limit: 0, pinned: true, tags: ["only"], ids: [7] })).toEqual({
        ok: true, status: 200, value: { limit: 0, pinned: true, tags: ["only"], ids: [7] },
      });
      // A value that does not read as its type is refused by the schema, as in a body.
      const bad = await probes.lookup({ limit: "many" });
      expect(bad).toMatchObject({ ok: false, status: 400, error: { error: "validation", issues: [{ path: ["limit"] }] } });
      // A @many query's input and list query share the query string; each arrives without the other.
      expect(await probes.matches({ label: "a" }, { limit: 10, sort: "label:desc" })).toEqual({ ok: true, status: 200, value: [{ label: "a" }] });
      expect(listQuery).toEqual({ limit: "10", sort: "label:desc" });
      // DELETE carries its input in the query string too.
      expect(await probes.purge({ olderThanDays: 30, dryRun: true })).toEqual({ ok: true, status: 200, value: { olderThanDays: 30, dryRun: true } });
    } finally {
      if (served) await served.close();
      await closePool();
      await db.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, { timeout: 90_000 });
});
