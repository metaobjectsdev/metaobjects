// Fixed rows: the shapes shared by the reader of the `rows/` files, the script writer and
// `meta verify --db`. The files themselves are found and parsed by @metaobjectsdev/sdk.

/** One parsed `rows/` file, as plain data. */
export interface RowsFile {
  /** The path a message shows, relative to the project (`rows/OrderStatus.yaml`). */
  file: string;
  format: "yaml" | "json";
  /** The document: a map of entity name to `{ key?, once?, rows?, delete? }`. */
  data: unknown;
}

/** A value of a row as the committed record holds it. */
export type RecordValue =
  | string | number | boolean | null
  | RecordValue[]
  | { [name: string]: RecordValue };

/** What the last migration knew about one entity's fixed rows. */
export interface RowsRecord {
  /** The parts of the matching key, in key order: a field name or a reference name. */
  key: string[];
  once?: true;
  rows: Record<string, RecordValue>[];
  deletes: Record<string, RecordValue>[];
  /** For each renamed row, its present key and the key values it had before. */
  renames?: { row: Record<string, RecordValue>; old: string[][] }[];
}

/** The records of every entity with fixed rows, by full entity name. */
export type RowsRecords = Record<string, RowsRecord>;

/** The `rows/` files cannot be used as they stand. Each problem is one complete message. */
export class RowsFileError extends Error {
  readonly code = "ERR_ROWS_FILE";
  readonly problems: readonly string[];
  constructor(problems: readonly string[]) {
    super(problems.join("\n\n"));
    this.name = "RowsFileError";
    this.problems = problems;
  }
}

/** Works across two copies of this package in one process, where `instanceof` does not. */
export function isRowsFileError(err: unknown): err is RowsFileError {
  return err instanceof Error && (err as { code?: unknown }).code === "ERR_ROWS_FILE";
}
