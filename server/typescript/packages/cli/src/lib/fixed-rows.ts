// The fixed rows of a project (`rows/` beside the model) for `meta migrate` and `meta verify --db`.
// The files come from @metaobjectsdev/sdk; what they mean and the SQL come from migrate-ts.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { MetaData } from "@metaobjectsdev/metadata";
import {
  planRowsMigration,
  qualifiedDbName,
  isRowsFileError,
  readRows,
  RowsFileError,
  verifyRows,
  type Change,
  type Dialect,
  type EmitResult,
  type RowsMigration,
  type RowsPlan,
  type RowsQuery,
  type RowsRecords,
  type RowsVerifyResult,
  type SchemaSnapshot,
} from "@metaobjectsdev/migrate-ts";
import { loadRowsFiles, type Collection } from "@metaobjectsdev/sdk";

export const ROWS_FILE_HINT =
  "correct the rows file; nothing was written (docs/features/fixed-rows.md)";

export const ROWS_WITHOUT_SNAPSHOT_HINT =
  "run `meta migrate baseline --from-db --db <url>` first: the committed snapshot is where meta migrate " +
  "remembers the rows it loaded";

/** What `meta migrate` calls the rows in its count of changes. */
const LOAD_ROWS = "load-rows";

const ROLLBACK_NOTE =
  "-- A rollback leaves the fixed rows as they are. To undo them, change the rows file and migrate again.";

/** What a migration that only loads rows starts from. */
export const NO_SCHEMA_SQL: EmitResult = { up: "", down: "", recreatedTables: new Set() };

/** How long a statement may be: D1 refuses one over 100 KB, SQLite one over 1 MB. */
const STATEMENT_BYTES: Record<Dialect, number> = { d1: 90_000, sqlite: 900_000, postgres: 10_000_000 };

interface RowsContext {
  collection: Pick<Collection, "configDir" | "sourceRoots">;
  root: MetaData;
  dialect: Dialect;
  /** The tables this run governs. */
  expected: SchemaSnapshot;
}

/** The checked rows files, or `undefined` for a project without any. Throws `RowsFileError`. */
async function readFixedRows(context: RowsContext, previous?: RowsRecords): Promise<RowsPlan | undefined> {
  const { collection, ...model } = context;
  const { files, problems } = await loadRowsFiles(collection);
  if (problems.length > 0) throw new RowsFileError(problems);
  // With no file left, the rows of the last record are still owed a delete line.
  if (files.length === 0 && Object.keys(previous ?? {}).length === 0) return undefined;
  return readRows({ files, ...model });
}

export interface PlanFixedRowsArgs extends RowsContext {
  previous: RowsRecords | undefined;
  changes: readonly Change[];
  /** Reads the live database, where there is one: rows changed there are written again. */
  query?: RowsQuery;
}

/** The rows part of a migration, or `undefined` for a project without rows files. */
export async function planFixedRows(args: PlanFixedRowsArgs): Promise<RowsMigration | undefined> {
  const { previous, changes, query, ...context } = args;
  const plan = await readFixedRows(context, previous);
  if (plan === undefined) return undefined;
  const write = new Set<string>();
  for (const c of changes) if (c.kind === "create-table") write.add(qualifiedDbName(c.table));
  if (query !== undefined) {
    // A table or column this migration still has to create cannot be read, which counts as different.
    for (const e of plan.entities) {
      const live = await verifyRows({ plan: { ...plan, entities: [e] }, query, maxStatementBytes: STATEMENT_BYTES[args.dialect] });
      if (live.failures.length > 0) write.add(qualifiedDbName(e.entity.table));
    }
  }
  return planRowsMigration({ plan, previous, alsoWrite: (e) => write.has(qualifiedDbName(e.table)) });
}

/** Whether the migration has statements for rows. */
export function writesRows(rows: RowsMigration | undefined): rows is RowsMigration {
  return rows !== undefined && rows.statements.length > 0;
}

/** The migration with its rows after its schema changes, in the one file a tool runs as one transaction. */
export function withRowsSql<T extends { up: string; down: string }>(sql: T, rows: RowsMigration | undefined): T {
  if (!writesRows(rows)) return sql;
  const after = (first: string, second: string): string => (first.trim() === "" ? second : `${first.trimEnd()}\n\n${second}`);
  return { ...sql, up: after(sql.up, `${rows.statements.join("\n")}\n`), down: after(sql.down, `${ROLLBACK_NOTE}\n`) };
}

export function withRowsCount(counts: Record<string, number>, rows: RowsMigration | undefined): Record<string, number> {
  return writesRows(rows) ? { ...counts, [LOAD_ROWS]: rows.entities.length } : counts;
}

/** `snapshot` as it is committed: with the record of the rows the migrations have loaded. */
export function withRowsRecord(snapshot: SchemaSnapshot, records: RowsRecords | undefined): SchemaSnapshot {
  const { rows: _, ...schema } = snapshot;
  return records === undefined || Object.keys(records).length === 0 ? schema : { ...schema, rows: records };
}

/**
 * D1 is compared with its live schema and keeps no snapshot, so its record of rows has a file of
 * its own beside the migrations. Wrangler reads only `*.sql` there.
 */
export function d1RowsRecordPath(migrationsDir: string): string {
  return join(migrationsDir, ".rows.d1.json");
}

export async function readD1RowsRecord(path: string): Promise<RowsRecords | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if ((err as { code?: string }).code === "ENOENT") return undefined;
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new RowsFileError([`${path}: ${err instanceof Error ? err.message : String(err)}. Restore it from version control.`]);
  }
  const { version, rows } = parsed as { version?: unknown; rows?: RowsRecords };
  if (version !== 1 || rows === undefined) {
    throw new RowsFileError([`${path}: this version of meta cannot read it. Upgrade meta, or restore the file.`]);
  }
  return rows;
}

export async function writeD1RowsRecord(path: string, rows: RowsRecords): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify({ version: 1, rows }, null, 2)}\n`, "utf8");
}

/** Compares a database with the rows files; `undefined` for a project without any. */
export async function verifyFixedRows(context: RowsContext, query: RowsQuery): Promise<RowsVerifyResult | undefined> {
  let plan: RowsPlan | undefined;
  try {
    plan = await readFixedRows(context);
  } catch (err) {
    if (isRowsFileError(err)) return { failures: [...err.problems], lines: [] };
    throw err;
  }
  if (plan === undefined) return undefined;
  return verifyRows({ plan, query, maxStatementBytes: STATEMENT_BYTES[context.dialect] });
}
