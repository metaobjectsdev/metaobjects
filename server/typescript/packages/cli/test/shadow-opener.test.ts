/**
 * Where the Postgres scratch database comes from: an explicit URL, else a database CREATEd on
 * the target server and always dropped, else none. A run opens it once however many
 * comparisons it makes, and an explicit one that cannot be used is an error. The live-server
 * cases skip gracefully when MIGRATE_TS_PG_URL is not set.
 */
import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { sql } from "kysely";
import { parseSnapshot, serializeSnapshot, type SchemaSnapshot, type ViewDescriptor } from "@metaobjectsdev/migrate-ts";
import { parseMigrateArgs, parseVerifyArgs } from "../src/lib/args.js";
import { buildKyselyFromUrl } from "../src/lib/kysely.js";
import { describeExprCanonPath, shadowCatalogKey, shadowOpener, shadowSession, urlForDatabase } from "../src/lib/shadow.js";

const PG_URL = process.env["MIGRATE_TS_PG_URL"];

function pgMessage(type: number, body: Buffer): Buffer {
  const header = Buffer.alloc(5);
  header[0] = type;
  header.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([header, body]);
}

function pgErrorResponse(code: string, message: string, severity = "FATAL"): Buffer {
  return pgMessage(0x45, Buffer.from(`S${severity}\0V${severity}\0C${code}\0M${message}\0\0`, "utf8"));
}

function pgSelectOneReply(): Buffer {
  // RowDescription ('T'): 1 int4 column "?column?"
  const name = Buffer.from("?column?\0", "utf8");
  const colMeta = Buffer.alloc(18);
  colMeta.writeInt32BE(23, 6); // int4 oid
  colMeta.writeInt16BE(4, 10); // typelen
  colMeta.writeInt32BE(-1, 12); // typemod
  const rowDescBody = Buffer.concat([Buffer.from([0, 1]), name, colMeta]);
  // DataRow ('D'): 1 column, length 1, "1"
  const dataRowBody = Buffer.from([0, 1, 0, 0, 0, 1, 0x31]);
  return Buffer.concat([
    pgMessage(0x54, rowDescBody),
    pgMessage(0x44, dataRowBody),
    pgMessage(0x43, Buffer.from("SELECT 1\0", "utf8")),
    pgMessage(0x5a, Buffer.from("I", "utf8")),
  ]);
}

function pgCommandOkReply(tag: string): Buffer {
  return Buffer.concat([
    pgMessage(0x43, Buffer.from(`${tag}\0`, "utf8")),
    pgMessage(0x5a, Buffer.from("I", "utf8")),
  ]);
}

interface FakePgConn {
  socket: Socket;
  database: string;
  closed: boolean;
}

interface FakePgServer {
  url: string;
  openConnectionsAtDrop: number[];
  openCount(database: string): number;
  terminateIdle(database: string, code?: string, message?: string): number;
  close(): Promise<void>;
}

/**
 * Minimal Postgres v3 wire-protocol server on 127.0.0.1:0 with configurable `Terminate` close
 * delay and realistic `DROP DATABASE ... WITH (FORCE)` termination (`57P01`), so shutdown races
 * reproduce deterministically through the real `pg` client, `pg-pool`, Kysely and `shadowOpener`.
 */
async function startFakePgServer(opts: { closeDelayMs?: number; onQuery?: (db: string, sqlText: string) => void } = {}): Promise<FakePgServer> {
  const closeDelayMs = opts.closeDelayMs ?? 0;
  const conns: FakePgConn[] = [];
  const openConnectionsAtDrop: number[] = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const server = createServer({ allowHalfOpen: true }, (socket) => {
    const conn: FakePgConn = { socket, database: "", closed: false };
    conns.push(conn);
    socket.on("close", () => { conn.closed = true; });

    let buf = Buffer.alloc(0);
    let started = false;

    socket.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length > 0) {
        if (!started) {
          if (buf.length < 8) return;
          const len = buf.readInt32BE(0);
          if (buf.length < len) return;
          const code = buf.readInt32BE(4);
          const payload = buf.subarray(8, len);
          buf = buf.subarray(len);
          if (code === 80877103) {
            // SSLRequest -> decline
            socket.write(Buffer.from("N"));
            continue;
          }
          const parts = payload.toString("utf8").split("\0");
          for (let i = 0; i + 1 < parts.length; i += 2) {
            if (parts[i] === "database") conn.database = parts[i + 1] ?? "";
          }
          started = true;
          socket.write(Buffer.concat([
            pgMessage(0x52, Buffer.alloc(4)), // AuthenticationOk
            pgMessage(0x5a, Buffer.from("I", "utf8")), // ReadyForQuery
          ]));
          continue;
        }

        if (buf.length < 5) return;
        const type = buf[0]!;
        const len = buf.readInt32BE(1);
        if (buf.length < 1 + len) return;
        const body = buf.subarray(5, 1 + len);
        buf = buf.subarray(1 + len);

        if (type === 0x51) {
          // Simple Query ('Q')
          const sqlText = body.subarray(0, Math.max(0, body.length - 1)).toString("utf8");
          const dropMatch = /^DROP\s+DATABASE\s+(?:IF\s+EXISTS\s+)?(?:"([^"]+)"|([^\s;]+))/i.exec(sqlText.trim());
          if (dropMatch !== null) {
            const targetDb = dropMatch[1] ?? dropMatch[2] ?? "";
            const stillOpen = conns.filter((c) => c.database === targetDb && !c.closed);
            openConnectionsAtDrop.push(stillOpen.length);
            for (const victim of stillOpen) {
              if (victim.socket.writable) {
                victim.socket.write(pgErrorResponse("57P01", "terminating connection due to administrator command"));
              }
              victim.socket.destroy();
            }
          }
          if (/^\s*SELECT\s+1\b/i.test(sqlText)) {
            socket.write(pgSelectOneReply());
          } else {
            socket.write(pgCommandOkReply("OK"));
          }
          opts.onQuery?.(conn.database, sqlText);
        } else if (type === 0x58) {
          // Terminate ('X')
          if (closeDelayMs > 0) {
            const t = setTimeout(() => {
              timers.delete(t);
              conn.closed = true;
              if (!socket.destroyed) socket.end();
            }, closeDelayMs);
            timers.add(t);
          } else {
            conn.closed = true;
            socket.end();
          }
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;

  return {
    url: `postgres://postgres:x@127.0.0.1:${port}/postgres`,
    openConnectionsAtDrop,
    openCount: (database: string) => conns.filter((c) => c.database === database && !c.closed).length,
    terminateIdle: (database: string, code = "57P01", message = "terminating connection due to administrator command") => {
      const targets = conns.filter((c) => c.database === database && !c.closed);
      for (const target of targets) {
        if (target.socket.writable) {
          target.socket.write(pgErrorResponse(code, message));
        }
        target.socket.destroy();
      }
      return targets.length;
    },
    close: async () => {
      for (const t of timers) clearTimeout(t);
      timers.clear();
      for (const c of conns) c.socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe("shadow flags", () => {
  test("--shadow-db parses on migrate and verify", () => {
    expect(parseMigrateArgs(["--shadow-db", "postgres://h/s"]).shadowDb).toBe("postgres://h/s");
    const v = parseVerifyArgs(["--db", "postgres://h/d", "--shadow-db", "postgres://h/s"]);
    expect(v.shadowDb).toBe("postgres://h/s");
  });
});

/** `cols` in declaration order, so a snapshot (sorted by name) lists them differently. */
const schemaOf = (cols: string[], views: ViewDescriptor[] = []): SchemaSnapshot => ({
  tables: [{
    name: "gadgets",
    columns: cols.map((name) => ({ name, sqlType: { kind: "integer", bits: 32 } as const, nullable: true })),
    indexes: [], foreignKeys: [], checks: [], primaryKey: [],
  }],
  views,
});
const asCommitted = (s: SchemaSnapshot): SchemaSnapshot => parseSnapshot(serializeSnapshot(s));

describe("shadowCatalogKey", () => {
  const narrow: ViewDescriptor = { name: "v_narrow", sql: "SELECT size FROM gadgets", opaque: true };
  test("a model's schema and the snapshot committed from it are one schema", () => {
    const model = schemaOf(["size", "age"], [narrow]);
    expect(shadowCatalogKey(asCommitted(model))).toBe(shadowCatalogKey(model));
  });
  test("a different column, or a different view body, is a different schema", () => {
    const model = schemaOf(["size", "age"], [narrow]);
    expect(shadowCatalogKey(schemaOf(["size"], [narrow]))).not.toBe(shadowCatalogKey(model));
    expect(shadowCatalogKey(schemaOf(["size", "age"], [{ ...narrow, sql: "SELECT age FROM gadgets" }]))).not.toBe(shadowCatalogKey(model));
  });
  test("declaration order counts where a view's catalog text depends on it", () => {
    const star = schemaOf(["size", "age"], [{ name: "v_all", sql: "SELECT * FROM gadgets" }]);
    expect(shadowCatalogKey(asCommitted(star))).not.toBe(shadowCatalogKey(star));
    const chained = schemaOf(["size"], [narrow, { name: "v_above", sql: "SELECT size FROM v_narrow" }]);
    expect(shadowCatalogKey(asCommitted(chained))).not.toBe(shadowCatalogKey(chained));
    const folded = schemaOf(["size"], [narrow, { name: "v_above", sql: "SELECT size FROM V_NARROW" }]);
    expect(shadowCatalogKey(asCommitted(folded))).not.toBe(shadowCatalogKey(folded));
  });
});

describe("shadowOpener", () => {
  test("urlForDatabase keeps the server, credentials and options, and swaps the database", () => {
    expect(urlForDatabase("postgres://u:p@h:5433/live?sslmode=require", "mo_shadow_ab"))
      .toBe("postgres://u:p@h:5433/mo_shadow_ab?sslmode=require");
  });
  test("each source names itself, and a fallback says why the scratch database was not used", () => {
    expect(describeExprCanonPath("shadow")).toContain("scratch");
    expect(describeExprCanonPath("probe")).toContain("write privileges");
    expect(describeExprCanonPath("normaliser")).toContain("as text");
    expect(describeExprCanonPath("probe", "could not be opened: permission denied to create database"))
      .toContain("The scratch database was not used: could not be opened: permission denied to create database.");
  });

  if (!PG_URL) {
    test.skip("skipped — MIGRATE_TS_PG_URL not set", () => {});
    return;
  }
  const shadowDbs = async (target: Awaited<ReturnType<typeof buildKyselyFromUrl>>): Promise<string[]> =>
    (await sql<{ datname: string }>`SELECT datname FROM pg_database WHERE datname LIKE 'mo_shadow_%'`.execute(target.db))
      .rows.map((r) => r.datname);
  const EMPTY: SchemaSnapshot = { tables: [], views: [] };

  test("without a URL it CREATEs a database on the target and drops it on close", async () => {
    const target = await buildKyselyFromUrl(PG_URL, "postgres");
    try {
      const before = await shadowDbs(target);
      const handle = await shadowOpener(undefined, PG_URL)();
      expect((await shadowDbs(target)).length).toBe(before.length + 1);
      await sql`SELECT 1`.execute(handle.db);
      await handle.close();
      expect(await shadowDbs(target)).toEqual(before);
    } finally {
      await target.close();
    }
  });

  test("an explicit URL is opened as given and never dropped", async () => {
    const target = await buildKyselyFromUrl(PG_URL, "postgres");
    try {
      const handle = await shadowOpener(PG_URL, PG_URL)();
      await handle.close();
      // The explicit database is still there: the target itself answers.
      await sql`SELECT 1`.execute(target.db);
    } finally {
      await target.close();
    }
  });

  test("a session creates one database for every comparison of the run, and drops it on close", async () => {
    const target = await buildKyselyFromUrl(PG_URL, "postgres");
    try {
      const before = await shadowDbs(target);
      const session = shadowSession(undefined, PG_URL);
      expect("catalog" in (await session.schema(EMPTY))).toBe(true);
      expect("catalog" in (await session.schema(EMPTY))).toBe(true);
      expect((await shadowDbs(target)).length).toBe(before.length + 1);
      await session.close();
      expect(await shadowDbs(target)).toEqual(before);
    } finally {
      await target.close();
    }
  });

  test("a session applies one expected schema once, and a different one builds its own", async () => {
    const session = shadowSession(undefined, PG_URL);
    try {
      const model = schemaOf(["size", "age"]);
      const first = await session.schema(model);
      expect(await session.schema(asCommitted(model))).toBe(first);
      const other = await session.schema(schemaOf(["size"]));
      expect(other).not.toBe(first);
      const columns = "catalog" in other ? other.catalog.tables[0]?.columns.map((c) => c.name) : undefined;
      expect(columns).toEqual(["size"]);
    } finally {
      await session.close();
    }
  });

  test("an explicit URL that cannot be opened is an error naming it, without its password", async () => {
    const target = await buildKyselyFromUrl(PG_URL, "postgres");
    try {
      const bad = urlForDatabase(PG_URL, "mo_no_such_shadow_db");
      const session = shadowSession(bad, PG_URL);
      const err = await session.schema(EMPTY).then(() => undefined, (e: unknown) => e as Error);
      expect(err?.message).toMatch(/^shadow database: could not be opened: .*mo_no_such_shadow_db.*: .*does not exist/);
      const password = new URL(PG_URL).password;
      if (password !== "") expect(err?.message).not.toContain(password);
      await session.close();
    } finally {
      await target.close();
    }
  });
});

describe("shadowOpener and buildKyselyFromUrl shutdown order", () => {
  test("waits for a delayed connection close before running DROP DATABASE", async () => {
    const server = await startFakePgServer({ closeDelayMs: 60 });
    try {
      const handle = await shadowOpener(undefined, server.url)();
      await sql`SELECT 1`.execute(handle.db);
      await handle.close();
      expect(server.openConnectionsAtDrop).toEqual([0]);
      expect(server.openCount("postgres")).toBe(0);
    } finally {
      await server.close();
    }
  });

  test("a connection error arriving before close() has begun is still reported", async () => {
    const kyselyUrl = new URL("../src/lib/kysely.ts", import.meta.url);
    const kyselyPath = fileURLToPath(kyselyUrl);
    let terminated = false;
    const server = await startFakePgServer({
      onQuery: (db) => {
        if (!terminated && db === "postgres") {
          terminated = true;
          setTimeout(() => {
            server.terminateIdle("postgres", "57P01", "terminating connection due to administrator command");
          }, 20);
        }
      },
    });
    try {
      const script = [
        `import { sql } from "kysely";`,
        `import { buildKyselyFromUrl } from ${JSON.stringify(kyselyPath)};`,
        `const h = await buildKyselyFromUrl(${JSON.stringify(server.url)}, "postgres");`,
        `await sql\`SELECT 1\`.execute(h.db);`,
        `await new Promise((r) => setTimeout(r, 1000));`,
        `await h.close();`,
      ].join("\n");
      const result = await new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
        const child = spawn(process.execPath, ["-e", script], {
          cwd: fileURLToPath(new URL("..", import.meta.url)),
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stderr = "";
        child.stderr.on("data", (d: Buffer) => { stderr += d.toString("utf8"); });
        child.on("error", reject);
        child.on("close", (code) => resolve({ code, stderr }));
      });
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("terminating connection due to administrator command");
    } finally {
      await server.close();
    }
  });

  test("a server termination arriving while close() is already draining does not crash", async () => {
    const server = await startFakePgServer({ closeDelayMs: 80 });
    try {
      const h = await buildKyselyFromUrl(server.url, "postgres");
      await sql`SELECT 1`.execute(h.db);
      const closing = h.close();
      // While close() is waiting for the delayed Terminate handshake, kill the socket externally.
      setTimeout(() => {
        server.terminateIdle("postgres", "57P01", "terminating connection due to unexpected postmaster exit");
      }, 20);
      await closing;
      expect(server.openCount("postgres")).toBe(0);
    } finally {
      await server.close();
    }
  });
});
