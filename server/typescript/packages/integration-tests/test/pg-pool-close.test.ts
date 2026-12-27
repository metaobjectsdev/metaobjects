import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { pgPoolCloser } from "../src/pg-pool-close.ts";
import { executeSql, queryRows } from "../src/postgres-sql.ts";

function pgMessage(type: number, body: Buffer): Buffer {
  const header = Buffer.alloc(5);
  header[0] = type;
  header.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([header, body]);
}

function pgErrorResponse(code: string, message: string): Buffer {
  return pgMessage(0x45, Buffer.from(`SFATAL\0VFATAL\0C${code}\0M${message}\0\0`, "utf8"));
}

function pgSelectOneReply(): Buffer {
  const name = Buffer.from("?column?\0", "utf8");
  const colMeta = Buffer.alloc(18);
  colMeta.writeInt32BE(23, 6); // int4 oid
  colMeta.writeInt16BE(4, 10); // typelen
  colMeta.writeInt32BE(-1, 12); // typemod
  const rowDescBody = Buffer.concat([Buffer.from([0, 1]), name, colMeta]);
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

interface FakePgServer {
  urlFor(database: string): string;
  openConnectionsAtDrop: number[];
  openCount(database: string): number;
  terminateIdle(database: string, code?: string, message?: string): number;
  close(): Promise<void>;
}

/**
 * Minimal Postgres v3 wire server with configurable `Terminate` close delay and
 * `DROP DATABASE ... WITH (FORCE)` 57P01 termination, reproducing the pool-close
 * race deterministically without Docker.
 */
async function startFakePgServer(opts: { closeDelayMs?: number } = {}): Promise<FakePgServer> {
  const closeDelayMs = opts.closeDelayMs ?? 0;
  const conns: Array<{ socket: Socket; database: string; closed: boolean }> = [];
  const openConnectionsAtDrop: number[] = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const server = createServer({ allowHalfOpen: true }, (socket) => {
    const conn = { socket, database: "", closed: false };
    conns.push(conn);
    socket.on("close", () => {
      conn.closed = true;
    });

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
            socket.write(Buffer.from("N"));
            continue;
          }
          const parts = payload.toString("utf8").split("\0");
          for (let i = 0; i + 1 < parts.length; i += 2) {
            if (parts[i] === "database") conn.database = parts[i + 1] ?? "";
          }
          started = true;
          socket.write(
            Buffer.concat([
              pgMessage(0x52, Buffer.alloc(4)), // AuthenticationOk
              pgMessage(0x5a, Buffer.from("I", "utf8")), // ReadyForQuery
            ]),
          );
          continue;
        }

        if (buf.length < 5) return;
        const type = buf[0]!;
        const len = buf.readInt32BE(1);
        if (buf.length < 1 + len) return;
        const body = buf.subarray(5, 1 + len);
        buf = buf.subarray(1 + len);

        if (type === 0x51) {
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
          socket.write(/^\s*SELECT\s+1\b/i.test(sqlText) ? pgSelectOneReply() : pgCommandOkReply("OK"));
        } else if (type === 0x58) {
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
    urlFor: (database: string) => `postgres://postgres:x@127.0.0.1:${port}/${database}`,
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

async function dropDatabase(adminUrl: string, dbName: string): Promise<void> {
  const drop = new pg.Client({ connectionString: adminUrl });
  await drop.connect();
  try {
    await drop.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  } finally {
    await drop.end();
  }
}

describe("pgPoolCloser and postgres-sql close order", () => {
  test("pgPoolCloser waits for a delayed pool socket close before DROP DATABASE", async () => {
    const server = await startFakePgServer({ closeDelayMs: 60 });
    try {
      const pool = new pg.Pool({ connectionString: server.urlFor("mo_pool_1") });
      const closePool = pgPoolCloser(pool);
      await pool.query("SELECT 1");
      await closePool();
      await closePool(); // idempotent
      await dropDatabase(server.urlFor("postgres"), "mo_pool_1");
      expect(server.openConnectionsAtDrop).toEqual([0]);
      expect(server.openCount("mo_pool_1")).toBe(0);
    } finally {
      await server.close();
    }
  });

  test("pgPoolCloser with Kysely destroy() waits for the pooled socket to close", async () => {
    const server = await startFakePgServer({ closeDelayMs: 60 });
    try {
      const pool = new pg.Pool({ connectionString: server.urlFor("mo_kysely_1") });
      const kysely = new Kysely<Record<string, never>>({
        dialect: new PostgresDialect({ pool }),
      });
      const closePool = pgPoolCloser(pool, () => kysely.destroy());
      await sql`SELECT 1`.execute(kysely);
      await closePool();
      await dropDatabase(server.urlFor("postgres"), "mo_kysely_1");
      expect(server.openConnectionsAtDrop).toEqual([0]);
      expect(server.openCount("mo_kysely_1")).toBe(0);
    } finally {
      await server.close();
    }
  });

  test("pgPoolCloser resolves immediately when no connection was ever opened", async () => {
    const server = await startFakePgServer({ closeDelayMs: 60 });
    try {
      const pool = new pg.Pool({ connectionString: server.urlFor("mo_unused") });
      const closePool = pgPoolCloser(pool);
      await closePool();
      expect(server.openCount("mo_unused")).toBe(0);
    } finally {
      await server.close();
    }
  });

  test("executeSql and queryRows close their connection before returning", async () => {
    const server = await startFakePgServer({ closeDelayMs: 60 });
    try {
      await executeSql(server.urlFor("mo_sql_1"), "SELECT 1");
      const rows = await queryRows(server.urlFor("mo_sql_1"), "SELECT 1");
      expect(rows.length).toBe(1);
      await dropDatabase(server.urlFor("postgres"), "mo_sql_1");
      expect(server.openConnectionsAtDrop).toEqual([0]);
      expect(server.openCount("mo_sql_1")).toBe(0);
    } finally {
      await server.close();
    }
  });

  test("pgPoolCloser does not attach an error listener that hides an unexpected 57P01", async () => {
    const helperPath = fileURLToPath(new URL("../src/pg-pool-close.ts", import.meta.url));
    const server = await startFakePgServer({ closeDelayMs: 0 });
    try {
      const script = [
        `import pg from "pg";`,
        `import { pgPoolCloser } from ${JSON.stringify(helperPath)};`,
        `const pool = new pg.Pool({ connectionString: ${JSON.stringify(server.urlFor("mo_err_1"))} });`,
        `const closePool = pgPoolCloser(pool);`,
        `await pool.query("SELECT 1");`,
        `console.log("READY");`,
        `await new Promise((r) => setTimeout(r, 1000));`,
        `await closePool();`,
      ].join("\n");
      const result = await new Promise<{ code: number | null; stderr: string }>((resolve, reject) => {
        const child = spawn(process.execPath, ["-e", script], {
          cwd: fileURLToPath(new URL("..", import.meta.url)),
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stderr = "";
        child.stdout.on("data", (d: Buffer) => {
          if (d.toString("utf8").includes("READY")) {
            server.terminateIdle("mo_err_1", "57P01", "terminating connection due to administrator command");
          }
        });
        child.stderr.on("data", (d: Buffer) => {
          stderr += d.toString("utf8");
        });
        child.on("error", reject);
        child.on("close", (code) => resolve({ code, stderr }));
      });
      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("terminating connection due to administrator command");
    } finally {
      await server.close();
    }
  });
});
