// The Kysely SQLite dialect over a synchronous, in-process SQLite handle.
//
// Two runtimes ship SQLite inside themselves — Bun (`bun:sqlite`) and Node (`node:sqlite`) — and
// both expose one synchronous connection. Everything Kysely needs around that handle (one shared
// connection, begin/commit/rollback, the stock SQLite compiler, adapter and introspector) is the
// same for the two, so it lives here once. Each runtime's module says only how to open a database
// and how to run one statement.

import {
  type DatabaseConnection,
  type Dialect,
  type Driver,
  type QueryResult,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
  type CompiledQuery,
  type DatabaseIntrospector,
  type Kysely,
  type DialectAdapter,
  type QueryCompiler,
} from "kysely";

/** One open database: run a statement to completion, or close. */
export interface SyncSqliteDatabase {
  execute(sql: string, parameters: readonly unknown[]): QueryResult<unknown>;
  close(): void;
}

/** How a runtime opens its built-in SQLite. `name` is used in error messages. */
export interface SyncSqliteRuntime {
  name: string;
  open(url: string): Promise<SyncSqliteDatabase>;
}

/** SELECT-shaped statements return rows; everything else reports counts. */
export function isRowReturningSql(sql: string): boolean {
  return /^\s*(select|with|pragma)\b/i.test(sql);
}

class SyncSqliteConnection implements DatabaseConnection {
  constructor(
    private readonly db: SyncSqliteDatabase,
    private readonly runtimeName: string,
  ) {}

  async executeQuery<R>(compiledQuery: CompiledQuery): Promise<QueryResult<R>> {
    return this.db.execute(compiledQuery.sql, compiledQuery.parameters) as QueryResult<R>;
  }

  // Async generator that never yields by design — streaming is unsupported.
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error(`${this.runtimeName} dialect does not support streaming`);
  }
}

class SyncSqliteDriver implements Driver {
  private db: SyncSqliteDatabase | undefined;
  private connection: SyncSqliteConnection | undefined;

  constructor(
    private readonly runtime: SyncSqliteRuntime,
    private readonly url: string,
  ) {}

  async init(): Promise<void> {
    this.db = await this.runtime.open(this.url);
    this.connection = new SyncSqliteConnection(this.db, this.runtime.name);
  }

  async acquireConnection(): Promise<DatabaseConnection> {
    if (this.connection === undefined) throw new Error(`${this.runtime.name} driver not initialized`);
    return this.connection;
  }

  async beginTransaction(conn: DatabaseConnection): Promise<void> {
    await conn.executeQuery({ sql: "begin", parameters: [], query: { kind: "RawNode" } as never });
  }
  async commitTransaction(conn: DatabaseConnection): Promise<void> {
    await conn.executeQuery({ sql: "commit", parameters: [], query: { kind: "RawNode" } as never });
  }
  async rollbackTransaction(conn: DatabaseConnection): Promise<void> {
    await conn.executeQuery({ sql: "rollback", parameters: [], query: { kind: "RawNode" } as never });
  }

  async releaseConnection(): Promise<void> {
    /* single shared connection — nothing to release */
  }

  async destroy(): Promise<void> {
    this.db?.close();
    this.db = undefined;
    this.connection = undefined;
  }
}

/** Kysely Dialect over a runtime's built-in synchronous SQLite. */
export class SyncSqliteDialect implements Dialect {
  constructor(
    private readonly runtime: SyncSqliteRuntime,
    private readonly url: string,
  ) {}
  createDriver(): Driver {
    return new SyncSqliteDriver(this.runtime, this.url);
  }
  createQueryCompiler(): QueryCompiler {
    return new SqliteQueryCompiler();
  }
  createAdapter(): DialectAdapter {
    return new SqliteAdapter();
  }
  createIntrospector(db: Kysely<Record<string, unknown>>): DatabaseIntrospector {
    return new SqliteIntrospector(db);
  }
}
