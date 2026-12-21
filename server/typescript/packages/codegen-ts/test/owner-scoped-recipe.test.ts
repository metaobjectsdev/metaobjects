// The owner-scoped recipe of `docs/recipes/guarding-generated-routes.md`, run end to end: `runGen`
// with the real generators on the recipe's model, the generated Fastify transport booted over
// SQLite, two users' rows seeded. Only the policy and the operation body are written here, as an
// adopter writes them.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { contractTypes, entityFile, serviceFile, serviceRoutesFile } from "../src/generators/index.js";
import { defineConfig, runGen } from "../src/index.js";
import { removeTree } from "../src/scratch-dir.js";

const MODEL = {
  "metadata.root": {
    package: "acme::notes",
    children: [
      {
        "object.entity": {
          name: "Note",
          children: [
            { "source.rdb": { "@table": "notes" } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "ownerId", "@required": true } },
            { "field.string": { name: "title", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
          ],
        },
      },
      {
        "object.value": {
          name: "NoteItem",
          children: [{ "field.long": { name: "id" } }, { "field.string": { name: "title" } }],
        },
      },
      {
        "api.operational": {
          name: "NoteApi",
          children: [
            { "operation.query": { name: "myNotes", "@outputRef": "NoteItem", "@many": true, "@permission": "notes.readOwn" } },
          ],
        },
      },
    ],
  },
};

interface Actor {
  id: string;
  grants: readonly string[];
}

// The generated modules are imported dynamically, so they have no static shape here.
// biome-ignore lint/suspicious/noExplicitAny: dynamically imported generated module
type Generated = Record<string, any>;

describe("owner-scoped recipe — the generated transport mounts the declared operation only", () => {
  let dir: string;
  let sqlite: Database;
  let app: FastifyInstance;

  beforeAll(async () => {
    const loaded = await new MetaDataLoader({ strict: true }).load([
      new InMemoryStringSource(JSON.stringify(MODEL), { id: "notes.json" }),
    ]);
    expect(loaded.errors.map((e) => e.message)).toEqual([]);

    // Inside this package, so the generated files' bare imports resolve.
    dir = mkdtempSync(join(import.meta.dir, "tmp-owner-recipe-"));
    const notOwned = (o: { name: string }) => o.name !== "Note";
    await runGen({
      config: defineConfig({
        outDir: "gen",
        extStyle: "js",
        dialect: "sqlite",
        apiPrefix: "/api",
        generators: [entityFile(), contractTypes(), serviceFile({ filter: notOwned }), serviceRoutesFile({ filter: notOwned })],
      }),
      metadata: loaded.root,
      projectRoot: dir,
    });
    const load = (file: string): Promise<Generated> => import(pathToFileURL(join(dir, "gen", file)).href);
    const { notes } = await load("Note.ts");
    const { createNotesService } = await load("acme/notes/service/index.ts");
    const { notesServiceRoutes } = await load("acme/notes/transport/fastify.ts");

    sqlite = new Database(":memory:");
    sqlite.run("CREATE TABLE notes (id INTEGER PRIMARY KEY, owner_id TEXT NOT NULL, title TEXT NOT NULL)");
    sqlite.run("INSERT INTO notes VALUES (1, 'alice', 'Alice private note'), (2, 'bob', 'Bob private note')");

    const service = createNotesService({
      db: drizzle(sqlite),
      policy: { allows: (permission: string, actor: Actor | undefined) => actor?.grants.includes(permission) ?? false },
      bodies: {
        myNotes: (_query: unknown, ctx: { tx: ReturnType<typeof drizzle>; actor: Actor }) =>
          ctx.tx.select({ id: notes.id, title: notes.title }).from(notes).where(eq(notes.ownerId, ctx.actor.id)).all(),
      },
    });

    app = Fastify();
    await app.register(notesServiceRoutes, {
      service,
      getActor: (req: FastifyRequest): Actor | undefined => {
        const id = req.headers["x-actor"];
        const grants = req.headers["x-grants"];
        if (typeof id !== "string") return undefined;
        return { id, grants: typeof grants === "string" ? grants.split(",") : [] };
      },
    });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    sqlite?.close();
    if (dir !== undefined) removeTree(dir);
  });

  for (const [method, url] of [
    ["GET", "/api/notes"],
    ["GET", "/api/notes/2"],
    ["PATCH", "/api/notes/2"],
    ["DELETE", "/api/notes/2"],
  ] as const) {
    test(`${method} ${url} is not mounted`, async () => {
      const res = await app.inject({
        method,
        url,
        headers: { "x-actor": "alice", "x-grants": "notes.readOwn" },
        ...(method === "PATCH" ? { payload: { title: "overwritten" } } : {}),
      });
      expect(res.statusCode).toBe(404);
    });
  }

  test("myNotes answers 403 to a caller without the grant", async () => {
    const res = await app.inject({ method: "GET", url: "/api/myNotes", headers: { "x-actor": "alice" } });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "forbidden" });
  });

  for (const [actor, row] of [
    ["alice", { id: 1, title: "Alice private note" }],
    ["bob", { id: 2, title: "Bob private note" }],
  ] as const) {
    test(`myNotes answers ${actor} with ${actor}'s own rows only`, async () => {
      const res = await app.inject({
        method: "GET",
        url: "/api/myNotes",
        headers: { "x-actor": actor, "x-grants": "notes.readOwn" },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual([row]);
    });
  }
});
