// MysqlContainer — a throwaway MySQL 8.4 database for one test file, started with the docker
// CLI (the same approach, and the same reason, as postgres-container.ts: testcontainers-node
// hangs under Bun).
//
// Set METAOBJECTS_TEST_MYSQL_URL (mysql://user:pass@host:port/db) to use an existing server
// instead; the test then creates and drops its own tables in that database.
//
// MySQL's entrypoint runs a temporary server to initialise the data directory, stops it, and
// starts the real one. The temporary server listens on port 0, so readiness is "the final
// server logged `port: 3306`" plus a real connection to the created database.
//
// Every docker call is asynchronous and bounded, start to stop: docker-cli.ts says why.

import { randomUUID } from "node:crypto";
import { docker, publishedPort } from "./docker-cli.ts";
import { reaperLabelArgs } from "./test-reaper.ts";
import { MYSQL_8_DATA_DIR, ramVolume, removeOnExit } from "./throwaway.ts";
import mysql from "mysql2/promise";

const URL_ENV = "METAOBJECTS_TEST_MYSQL_URL";
const IMAGE = "mysql:8.4";
const PASSWORD = "test";
const DATABASE = "mo_test";
const READY_DEADLINE_MS = Number(process.env.MO_MYSQL_READY_TIMEOUT_MS ?? 180_000);

export interface MysqlContainerHandle {
  /** `mysql://…` URL for mysql2. */
  url: string;
  stop(): Promise<void>;
}

export async function startMysql(): Promise<MysqlContainerHandle> {
  const existing = process.env[URL_ENV];
  if (existing !== undefined && existing !== "") return { url: existing, stop: async () => {} };

  const name = `metaobjects-mysql-${randomUUID().slice(0, 8)}`;
  // Teardown is one quick call after the tests, the same as postgres-container.ts, and
  // removeOnExit covers a run interrupted before it (throwaway.ts).
  const forget = removeOnExit(name);
  const stop = async (): Promise<void> => {
    await docker(["rm", "-f", "-v", name], 60_000).catch(() => { /* already gone */ });
    forget();
  };
  // Docker assigns the host port at bind time; see the port note in postgres-container.ts.
  let url: string;
  try {
    await docker(["run", "-d", ...(await reaperLabelArgs()), "--name", name, ...ramVolume(MYSQL_8_DATA_DIR),
      "-e", `MYSQL_ROOT_PASSWORD=${PASSWORD}`,
      "-e", `MYSQL_DATABASE=${DATABASE}`, "-p", "127.0.0.1::3306", IMAGE, "--innodb-use-native-aio=0"]);
    // MySQL 8.4 authenticates root with caching_sha2_password, which on a non-TLS connection
    // needs the server's RSA key. mysql2 3.26 stopped fetching that key by default, so without
    // this flag every connection is refused (PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED) and the readiness
    // poll below waits out its whole deadline. The key-substitution risk it guards against does
    // not apply to a throwaway server on 127.0.0.1. The flag rides in the URL so that every
    // consumer — a bare URL or a `{ uri }` option — picks it up.
    url = `mysql://root:${PASSWORD}@127.0.0.1:${await publishedPort(name, 3306)}/${DATABASE}?allowPublicKeyRetrieval=true`;
  } catch (e) {
    await stop();
    throw e;
  }

  const deadline = Date.now() + READY_DEADLINE_MS;
  let connectError = "(no connection attempted: the final server never logged port 3306)";
  while (Date.now() < deadline) {
    const text = await docker(["logs", name]).catch(() => "");
    if (text.includes("ready for connections") && text.includes("port: 3306")) {
      const failure = await connectFailure(url);
      if (failure === undefined) return { url, stop };
      connectError = failure;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  const logs = await docker(["logs", "--tail", "40", name]).catch((e: unknown) => String(e));
  await stop();
  throw new Error(`mysql container ${name} not ready in ${READY_DEADLINE_MS}ms; last connect error: ${connectError}\n${logs}`);
}

/** Undefined when a real connection to the database succeeds, otherwise why it did not: a
 *  timeout report that shows only the server log reads as "never came up" when the server was
 *  ready and the client was refusing it. */
async function connectFailure(url: string): Promise<string | undefined> {
  try {
    const c = await mysql.createConnection(url);
    await c.query("SELECT 1");
    await c.end();
    return undefined;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
