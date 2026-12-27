// Fixed rows: the small tables an app needs to run, loaded from files beside the model.

import type { MetaData } from "@metaobjectsdev/metadata";
import type { Dialect, SchemaSnapshot } from "../types.js";
import { buildRowsModel } from "./model.js";
import { planRows, recordId, type RowsPlan } from "./plan.js";
import { changedEntities, findRemovedRows, rowsRecords } from "./previous.js";
import { rowsStatements } from "./script.js";
import { RowsFileError, type RecordValue, type RowsFile, type RowsRecords } from "./types.js";

export { RowsFileError, isRowsFileError } from "./types.js";
export type { RecordValue, RowsFile, RowsRecord, RowsRecords } from "./types.js";
export type { RowsPlan } from "./plan.js";
export { verifyRows, type RowsQuery, type RowsVerifyResult, type VerifyRowsArgs } from "./verify.js";

export interface ReadRowsArgs {
  files: readonly RowsFile[];
  root: MetaData;
  dialect: Dialect;
  /** The governed expected schema: the tables this run builds. */
  expected: SchemaSnapshot;
}

/** Checks the files against the model. Throws `RowsFileError` naming every problem. */
export function readRows({ files, root, dialect, expected }: ReadRowsArgs): RowsPlan {
  return planRows(files, buildRowsModel({ root, dialect, expected }));
}

export interface RowsMigrationArgs {
  plan: RowsPlan;
  /** The committed record of the last migration; absent when there is none. */
  previous: RowsRecords | undefined;
  /** Entities to write even when their file is as it was: a table this migration creates, or rows that drifted. */
  alsoWrite?: (entity: { fqn: string; table: { name: string; schema?: string } }) => boolean;
}

export interface RowsMigration {
  /** The statements to append to the migration; empty when nothing changed. */
  statements: string[];
  /** The record to commit with the migration. */
  records: RowsRecords;
  /** The record differs from the committed one, though it may need no statement. */
  recordChanged: boolean;
  /** The entities the statements write, for a summary line. */
  entities: string[];
  notices: string[];
}

/** The rows part of a migration. Throws `RowsFileError` for a row that left the files. */
export function planRowsMigration({ plan, previous, alsoWrite }: RowsMigrationArgs): RowsMigration {
  const removed = findRemovedRows(plan, previous);
  if (removed.problems.length > 0) throw new RowsFileError(removed.problems);
  const loading = changedEntities(plan, previous);
  for (const e of plan.entities) if (alsoWrite?.(e.entity) === true) loading.add(e.entity.fqn);
  const records = rowsRecords(plan);
  return {
    statements: rowsStatements(plan, loading),
    records,
    recordChanged: recordId(records as unknown as RecordValue) !== recordId((previous ?? {}) as unknown as RecordValue),
    entities: plan.entities.filter((e) => loading.has(e.entity.fqn)).map((e) => e.name),
    notices: removed.notices,
  };
}
