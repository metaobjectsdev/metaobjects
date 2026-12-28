import { Kysely } from "kysely";
import { BunSqliteDialect, isBun } from "./bun-sqlite-dialect.js";
import {
  hasNodeSqlite,
  isLocalSqliteUrl,
  NODE_SQLITE_MIN_VERSION,
  NodeSqliteDialect,
} from "./node-sqlite-dialect.js";
import { sep } from "node:path";
import { fileURLToPath } from "node:url";
import { installCommand } from "./pm-detect.js";

/**
 * The directory a dynamic `import()` of a DB driver resolves from: the project whose
 * `node_modules` holds `@metaobjectsdev/cli`. `undefined` when the CLI is not running from
 * an installed package (a source checkout), where there is no one place to name.
 */
export function cliInstallRoot(moduleUrl: string): string | undefined {
  const path = moduleUrl.startsWith("file:") ? fileURLToPath(moduleUrl) : moduleUrl;
  const marker = `${sep}node_modules${sep}@metaobjectsdev${sep}`;
  const i = path.lastIndexOf(marker);
  return i === -1 ? undefined : path.slice(0, i);
}

/**
 * A missing driver says WHERE it must be installed. In a monorepo the package that
 * depends on the CLI need not be the one that runs the app, and installing the driver in
 * the wrong one changes nothing.
 */
export function missingDriverMessage(
  dialect: string, pkg: string, root: string | undefined, cmd: string,
): string {
  const where = root === undefined
    ? "where @metaobjectsdev/cli is installed"
    : `where @metaobjectsdev/cli is installed (${root})`;
  return `dialect '${dialect}' requires '${pkg}', resolvable from ${where} — in a monorepo, ` +
    `the package that depends on the CLI, not necessarily the one that runs your app. ` +
    `Install it there: '${cmd}'`;
}

async function missingDriver(dialect: string, pkg: string): Promise<Error> {
  const root = cliInstallRoot(import.meta.url);
  const cmd = await installCommand(pkg, root ?? process.cwd());
  return new Error(missingDriverMessage(dialect, pkg, root, cmd));
}

/** The missing-driver error for a SQLite URL, naming the Node version that needs no driver. */
async function missingSqliteDriver(url: string): Promise<Error> {
  const err = await missingDriver("sqlite", LIBSQL_DRIVER);
  if (!isLocalSqliteUrl(url)) return err;
  return new Error(
    `${err.message}. Or run on Node ${NODE_SQLITE_MIN_VERSION} or later, whose built-in node:sqlite ` +
      `opens a local file with no driver installed (this is Node ${process.versions.node})`,
  );
}

const LIBSQL_DRIVER = "@libsql/kysely-libsql";

/**
 * True when `err` says the libsql driver itself is not installed. A driver that IS installed but
 * fails to load (its native addon is missing, say) is a broken install to report, not a reason to
 * open the database another way.
 */
export function isLibsqlNotInstalled(err: unknown): boolean {
  const { code, message } = err as { code?: unknown; message?: unknown };
  return code === "ERR_MODULE_NOT_FOUND" && String(message).includes(`package '${LIBSQL_DRIVER}'`);
}

export type Dialect = "sqlite" | "postgres" | "d1";

export interface KyselyHandle {
  db: Kysely<Record<string, unknown>>;
  dialect: Dialect;
  /** URL with credentials redacted, safe for display. */
  displayUrl: string;
  /** Idempotent — safe to call multiple times. */
  close: () => Promise<void>;
}

/** Minimal `pg.Pool` surface needed to drain its connections cleanly on close. */
export interface PgPoolLike {
  ending?: boolean;
  on(event: "connect" | "remove", listener: (client: unknown) => void): unknown;
  on(event: "error", listener: (err: unknown) => void): unknown;
  removeListener?(event: "connect" | "remove" | "error", listener: (arg: unknown) => void): unknown;
  off?(event: "connect" | "remove" | "error", listener: (arg: unknown) => void): unknown;
  end(): Promise<void>;
}

/**
 * Returns an idempotent `close()` for a `pg.Pool` that waits until every connected client has
 * actually closed (`remove` event, fired from `client.end(cb)`), rather than resolving as soon
 * as `pool.end()` removes idle clients from `_clients`. Dropping a temporary database or
 * stopping Postgres before those sockets close makes Postgres terminate the still-closing
 * backend (`57P01`) while `pg-pool`'s idle error listener is still attached, emitting an
 * unhandled `'error'` event on the pool.
 *
 * Attaches no `'error'` listener before `close()` begins so earlier connection errors still
 * surface. Once closing starts, shutdown errors on the draining pool are ignored. Attach
 * immediately after constructing the pool, before any connection is opened.
 */
export function pgPoolCloser(
  pool: PgPoolLike,
  endPool?: () => Promise<void>,
): () => Promise<void> {
  const live = new Set<unknown>();
  let closing = false;
  let closePromise: Promise<void> | undefined;
  let drained: (() => void) | undefined;

  const onConnect = (client: unknown): void => {
    live.add(client);
  };
  const onRemove = (client: unknown): void => {
    live.delete(client);
    if (closing && live.size === 0 && drained !== undefined) {
      const done = drained;
      drained = undefined;
      done();
    }
  };

  pool.on("connect", onConnect);
  pool.on("remove", onRemove);

  const ignoreClosingError = (): void => {
    /* expected if the server terminates a connection that is already closing */
  };

  return (): Promise<void> => {
    if (closePromise !== undefined) return closePromise;
    closing = true;
    pool.on("error", ignoreClosingError);

    closePromise = (async () => {
      try {
        if (endPool !== undefined) {
          try { await endPool(); } catch { /* swallow */ }
        }
        if (pool.ending !== true) {
          try { await pool.end(); } catch { /* swallow */ }
        }
      } finally {
        if (live.size > 0) {
          await new Promise<void>((resolve) => {
            drained = resolve;
          });
        }
        const off = pool.removeListener ?? pool.off;
        off?.call(pool, "connect", onConnect);
        off?.call(pool, "remove", onRemove);
      }
    })();

    return closePromise;
  };
}

/**
 * Infer dialect from URL scheme. Throws if the scheme isn't recognized.
 */
export function inferDialect(url: string): Dialect {
  const match = /^([a-z]+):/i.exec(url);
  if (match === null) {
    throw new Error(`unrecognized URL '${url}'; expected scheme prefix like file:, libsql:, postgres:, postgresql:`);
  }
  const scheme = match[1]!.toLowerCase();
  switch (scheme) {
    case "file":
    case "libsql":
      return "sqlite";
    case "postgres":
    case "postgresql":
      return "postgres";
    case "mysql":
      throw new Error(
        "URL scheme 'mysql' is not supported: MetaObjects does not own a MySQL schema, and the fixed rows in `rows/` " +
          "load on Postgres, SQLite and D1 only. Supported: file, libsql, postgres, postgresql",
      );
    default:
      throw new Error(
        `unrecognized URL scheme '${scheme}'; supported: file, libsql, postgres, postgresql`,
      );
  }
}

/**
 * Strip credentials from a URL for display. Returns unchanged if no userinfo.
 */
export function redactUrl(url: string): string {
  return url.replace(/^([a-z]+:\/\/)([^:@/]+):([^@]+)@/i, "$1$2:***@");
}

/**
 * Construct a Kysely instance from a URL.
 *
 * For sqlite/libsql, uses the `@libsql/kysely-libsql` peer dep; when it is not installed, a local
 * file or `:memory:` opens through Node's built-in `node:sqlite` instead.
 * For postgres, requires `pg` peer dep.
 *
 * Surfaces an install hint if the peer dep is missing.
 */
export async function buildKyselyFromUrl(
  url: string,
  dialectOverride?: Dialect,
): Promise<KyselyHandle> {
  const dialect = dialectOverride ?? inferDialect(url);
  const displayUrl = redactUrl(url);

  if (dialect === "d1") {
    throw new Error(
      `dialect 'd1' does not use a URL connection; use meta migrate --d1 <binding>`,
    );
  }

  if (dialect === "sqlite") {
    // Under Bun (notably the `bun build --compile` standalone binary), use the
    // built-in `bun:sqlite` driver. It ships inside the embedded Bun runtime,
    // so — unlike `@libsql/kysely-libsql`, whose platform-native `.node` addon
    // can't be bundled into a single-file binary — it works in the compiled
    // `meta` binary with no on-disk dependency. The Node/npm distribution falls
    // through to libsql below, and to Node's own `node:sqlite` when libsql is
    // not installed and the database is local.
    let sqliteDialect: ConstructorParameters<typeof Kysely<Record<string, unknown>>>[0]["dialect"];
    if (isBun()) {
      sqliteDialect = new BunSqliteDialect(url);
    } else {
      type LibsqlDialectCtor = new (opts: { url: string }) => ConstructorParameters<typeof Kysely<Record<string, unknown>>>[0]["dialect"];
      let LibsqlDialect: LibsqlDialectCtor | undefined;
      try {
        const mod = await import("@libsql/kysely-libsql");
        LibsqlDialect = mod.LibsqlDialect as unknown as LibsqlDialectCtor;
      } catch (err) {
        if (!isLibsqlNotInstalled(err)) throw await missingDriver("sqlite", LIBSQL_DRIVER);
        if (!isLocalSqliteUrl(url) || !(await hasNodeSqlite())) throw await missingSqliteDriver(url);
      }
      sqliteDialect = LibsqlDialect !== undefined ? new LibsqlDialect({ url }) : new NodeSqliteDialect(url);
    }
    const db = new Kysely<Record<string, unknown>>({ dialect: sqliteDialect });
    let closed = false;
    return {
      db,
      dialect,
      displayUrl,
      close: async () => {
        if (closed) return;
        closed = true;
        try { await db.destroy(); } catch { /* swallow */ }
      },
    };
  }

  // postgres
  type PgPoolModule = { Pool: new (opts: { connectionString: string }) => unknown; default?: { Pool: new (opts: { connectionString: string }) => unknown } };
  let pg: PgPoolModule;
  let PostgresDialect: typeof import("kysely").PostgresDialect;
  try {
    pg = await import("pg") as unknown as PgPoolModule;
    ({ PostgresDialect } = await import("kysely"));
  } catch {
    throw await missingDriver("postgres", "pg");
  }
  const PoolCtor = pg.Pool ?? pg.default?.Pool;
  if (PoolCtor === undefined) {
    throw new Error(`dialect 'postgres' requires 'pg' (no Pool export found)`);
  }
  const pool = new PoolCtor({ connectionString: url }) as PgPoolLike;
  const db = new Kysely<Record<string, unknown>>({ dialect: new PostgresDialect({ pool: pool as never }) });
  const close = pgPoolCloser(pool, () => db.destroy());
  return {
    db,
    dialect,
    displayUrl,
    close,
  };
}
