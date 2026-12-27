// src/snapshot/serialize.ts
import { oldColumnNames, oldRelationNames } from "../expected-renames.js";
import { qualifiedDbName } from "../qualified-name.js";
import type { SchemaSnapshot, TableDescriptor, ViewDescriptor } from "../types.js";

/**
 * On-disk format version for the committed schema snapshot. Bump when the
 * SchemaSnapshot descriptor gains a field (a DDL-coverage feature); add the
 * matching upgrade branch in parseSnapshot at the same time.
 *
 * v3 — ViewDescriptor gained `fingerprint` and `dependents`. The
 * fingerprint is how Postgres decides whether a view is up to date (Postgres deparses
 * view SQL, so the emitted text can never be compared against what it stores). A
 * toolchain that does not understand these fields would silently fall back to the old
 * text comparison and re-propose every view on every migrate — so a v3 snapshot must
 * hard-fail on an older reader rather than be quietly misread. Reading an OLDER (v2)
 * snapshot stays fine: the missing fields read as `undefined`, which every consumer
 * treats as "unknown" and fails safe on.
 *
 * A v3 snapshot written before 1.1.0 also records a view's `columns` (the tool's guess at
 * the view's column types). Nothing reads it any more: whether a view can be replaced in
 * place is asked of the live database (view-replace.ts). It is no longer written, and
 * `parseSnapshot` drops it. The version does not move: a reader that still looks for
 * the field finds it absent, which it already treats as unknown.
 *
 * v4 — a snapshot records a table's and column's comment and a GENERATED identity as the
 * database holds them: `baseline --from-db` now reads them back (`pg_description`,
 * `attidentity`), where a v3 baseline left both out. Absence therefore means "none" only from
 * v4 on; `parseSnapshot` marks an older snapshot `identityAndCommentsUnknown`, and the shadow
 * comparison does not compare what it never recorded.
 *
 * v5 — a table and a column record their `origin`, the object and field they were built from,
 * so a name that changed while its object or field did not is seen as a rename. An older file
 * loads as it is: an absent origin is unknown, and only `@renamedFrom` can explain the change.
 * The version moves because an older reader would write the file back without the origins.
 * It also records `rows`, the fixed rows the last migration loaded; absent means none are known.
 */
export const SNAPSHOT_FORMAT_VERSION = 5;

interface SnapshotFile {
  formatVersion: number;
  snapshot: SchemaSnapshot;
}

function sortByName<T extends { name: string }>(arr: readonly T[]): T[] {
  return [...arr].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * Sort arrays by name so serialization is order-independent, and leave out the expected-only
 * facts that are not part of the on-disk format: a view's `opaque`, and what `@renamedFrom`
 * says a table, column or view was called (`oldNames`).
 */
function canonicalize(s: SchemaSnapshot): SchemaSnapshot {
  return {
    tables: sortByName(s.tables).map(({ oldNames: _table, ...t }) => ({
      ...t,
      columns: sortByName(t.columns).map(({ oldNames: _column, ...c }) => c),
      indexes: sortByName(t.indexes).map((ix) => {
        if (ix.subtypeFilter === undefined) return ix;
        const written = { ...ix };
        delete written.subtypeFilter;
        return written;
      }),
      foreignKeys: sortByName(t.foreignKeys),
      checks: sortByName(t.checks ?? []),
    })),
    views: sortByName(s.views).map((v) => {
      const written = { ...v };
      delete written.opaque;
      delete written.oldNames;
      return written;
    }),
    ...metaWritten(s.meta),
    ...(s.rows !== undefined && Object.keys(s.rows).length > 0 ? { rows: s.rows } : {}),
  };
}

/** `meta` as written: the parse-time `identityAndCommentsUnknown` marker is not part of the file. */
function metaWritten(meta: SchemaSnapshot["meta"]): Pick<SchemaSnapshot, "meta"> {
  if (meta === undefined) return {};
  const written = { ...meta };
  delete written.identityAndCommentsUnknown;
  return Object.keys(written).length > 0 ? { meta: written } : {};
}

/** JSON.stringify with object keys sorted recursively (arrays left as-is). */
function stableStringify(value: unknown): string {
  return JSON.stringify(
    value,
    (_key, v) => {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const obj = v as Record<string, unknown>;
        return Object.fromEntries(Object.keys(obj).sort().map((k) => [k, obj[k]]));
      }
      return v;
    },
    2,
  );
}

/**
 * A snapshot records what the model declares, never what introspection read: a live
 * sequence's name and start (`liveSequence`) is dropped, so a `baseline --from-db` writes the
 * same bytes it wrote before sequences were read. The format version does not move: the
 * declared `sequence` is written only when a model declares one, and a reader that does not
 * know it finds it absent, which it treats as undeclared.
 */
function withoutLiveSequences(snapshot: SchemaSnapshot): SchemaSnapshot {
  return {
    ...snapshot,
    tables: snapshot.tables.map((t) => ({
      ...t,
      columns: t.columns.map(({ liveSequence: _live, ...c }) => c),
    })),
  };
}

export function serializeSnapshot(snapshot: SchemaSnapshot): string {
  const file: SnapshotFile = {
    formatVersion: SNAPSHOT_FORMAT_VERSION,
    snapshot: canonicalize(withoutLiveSequences(snapshot)),
  };
  return stableStringify(file) + "\n";
}

/**
 * What `meta schema --as json` prints: the snapshot file, and on each table, column and view that
 * `@renamedFrom` gives an old name, `formerNames`: the full names it may still have in a database.
 * For a migration tool of the project's own. The committed file never has them.
 */
export function serializeExpectedSchema(schema: SchemaSnapshot): string {
  const file: SnapshotFile = {
    formatVersion: SNAPSHOT_FORMAT_VERSION,
    snapshot: canonicalize(withoutLiveSequences(schema)),
  };
  const named = (names: string[]) => (names.length > 0 ? { formerNames: names } : {});
  const relations = <T extends TableDescriptor | ViewDescriptor>(written: readonly T[], built: readonly T[]): Map<T, T> =>
    new Map(written.map((w) => [w, built.find((b) => qualifiedDbName(b) === qualifiedDbName(w))!] as const));
  const oldOf = (r: TableDescriptor | ViewDescriptor): string[] =>
    [...new Set(oldRelationNames(r))].filter((n) => n !== qualifiedDbName(r));
  const tables = [...relations(file.snapshot.tables, schema.tables)].map(([w, b]) => ({
    ...w,
    ...named(oldOf(b)),
    columns: w.columns.map((c) => ({ ...c, ...named(oldColumnNames(b, b.columns.find((x) => x.name === c.name)!)) })),
  }));
  const views = [...relations(file.snapshot.views, schema.views)].map(([w, b]) => ({ ...w, ...named(oldOf(b)) }));
  return stableStringify({ ...file, snapshot: { ...file.snapshot, tables, views } }) + "\n";
}

export function parseSnapshot(text: string): SchemaSnapshot {
  const file = JSON.parse(text) as SnapshotFile;
  if (typeof file.formatVersion !== "number") {
    throw new Error("snapshot file is missing a numeric 'formatVersion'");
  }
  if (file.formatVersion > SNAPSHOT_FORMAT_VERSION) {
    throw new Error(
      `snapshot formatVersion ${file.formatVersion} is newer than supported ` +
        `${SNAPSHOT_FORMAT_VERSION}; upgrade @metaobjectsdev/migrate-ts`,
    );
  }
  if (file.snapshot === null || typeof file.snapshot !== "object") {
    throw new Error("snapshot file is missing a 'snapshot' object");
  }
  if (file.formatVersion < 2) {
    // v1 → v2: the table descriptor gained `checks`; default older snapshots to [].
    for (const t of file.snapshot.tables) {
      if ((t as { checks?: unknown }).checks === undefined) {
        (t as { checks: unknown[] }).checks = [];
      }
    }
  }
  if (file.formatVersion < 4) {
    file.snapshot.meta = { ...file.snapshot.meta, identityAndCommentsUnknown: true };
  }
  for (const v of file.snapshot.views ?? []) delete (v as { columns?: unknown }).columns;
  return file.snapshot;
}
