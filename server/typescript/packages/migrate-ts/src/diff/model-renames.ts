// Renames the model records (`@renamedFrom`) and those the snapshot proves (a recorded
// `origin`), resolved against the database BEFORE anything is compared.
//
// diff() pairs each table that is in the model but not in the database with one that is in the
// database but not in the model, and then does the same for the columns of each table. A pair is
// a rename; the rest goes through the ordinary comparison and its ordinary permissions.
//
// What decides a pair, in this order; the first stage that matches wins:
//   1. a `table` / `column` / `view` key: the old database name, as written;
//   2. a `name` key: the origin the snapshot recorded for that old name, or, for a database with
//      no recorded origin, the name the naming rule gives it;
//   3. nothing written: the recorded origin is this same model item, so only its database name
//      changed (a new `@column`, another naming rule, another schema).
// A stage of the author's own words (1, 2) that matches twice is refused, never guessed. The
// silent stage (3) then simply does not apply.

import { ModelRenameError } from "../errors.js";
import { qualifiedDbName } from "../qualified-name.js";
import type {
  Change, ColumnDescriptor, DeclaredRename, OldNameCandidate, OldNames, SchemaAdvisory,
  TableDescriptor, ViewDescriptor,
} from "../types.js";
import { schemaSpread } from "../schema-spread.js";

export interface Renamed<T> {
  from: T;
  to: T;
}

/** One side of a pair: what it is, its qualified database name, and what the model says of it. */
interface Side<T> {
  item: T;
  id: string;
}

/** A way for an old name to match. `writtenBy` names the item whose words they are. */
interface Stage<T> {
  matches: (actual: T) => boolean;
  writtenBy?: string;
}

interface Resolution<T> {
  pairs: Renamed<Side<T>>[];
  /** Items of the model that nothing in the database was renamed to. */
  unmatched: Side<T>[];
}

/** A flag of the same command: it settles what the model leaves open, and wins where they differ. */
type FlagPair = { from: string; to: string };

function resolvePairs<T>(
  what: "table" | "column" | "view",
  expected: readonly Side<T>[],
  actual: readonly Side<T>[],
  stagesOf: (expected: T) => Stage<T>[],
  flags: readonly FlagPair[],
): Resolution<T> {
  const mayPair = (e: Side<T>, a: Side<T>): boolean =>
    flags.every((f) => (f.to === e.id) === (f.from === a.id));
  const claims = new Map<Side<T>, { to: Side<T>; writtenBy: string }>();
  const pairs: Renamed<Side<T>>[] = [];
  const rest: { side: Side<T>; silent: Stage<T>[] }[] = [];

  for (const side of expected) {
    const stages = stagesOf(side.item);
    let found: Side<T>[] = [];
    let writtenBy = "";
    for (const s of stages) {
      if (s.writtenBy === undefined) continue;
      found = actual.filter((a) => mayPair(side, a) && s.matches(a.item));
      writtenBy = s.writtenBy;
      if (found.length > 0) break;
    }
    if (found.length > 1) {
      const names = found.map((a) => a.id).join(" and ");
      throw new ModelRenameError(
        `This database has both ${names}, and @renamedFrom of ${writtenBy} names both as old names of `
        + `${side.id}. One ${what} cannot take the data of two. Nothing was written. Move the data into one `
        + `of them and drop the other, or leave only one of the two in @renamedFrom.`,
      );
    }
    const from = found[0];
    if (from === undefined) {
      rest.push({ side, silent: stages.filter((s) => s.writtenBy === undefined) });
      continue;
    }
    const other = claims.get(from);
    if (other !== undefined) {
      throw new ModelRenameError(
        `Both ${other.writtenBy} (${other.to.id}) and ${writtenBy} (${side.id}) say in @renamedFrom that `
        + `they were ${from.id}. One ${what} cannot become two. Nothing was written. Keep the old name on `
        + `the one that takes the data.`,
      );
    }
    claims.set(from, { to: side, writtenBy });
    pairs.push({ from, to: side });
  }

  const unmatched: Side<T>[] = [];
  const silent: Renamed<Side<T>>[] = [];
  for (const { side, silent: stages } of rest) {
    let found: Side<T>[] = [];
    for (const s of stages) {
      found = actual.filter((a) => !claims.has(a) && mayPair(side, a) && s.matches(a.item));
      if (found.length > 0) break;
    }
    if (found.length === 1) silent.push({ from: found[0]!, to: side });
    else unmatched.push(side);
  }
  for (const p of silent) {
    if (silent.filter((q) => q.from === p.from).length === 1) pairs.push(p);
    else unmatched.push(p.to);
  }
  return { pairs, unmatched };
}

function nameCandidates(old: OldNames | undefined): OldNameCandidate[] {
  return (old?.candidates ?? []).filter((c) => c.origins !== undefined);
}

function physicalCandidates(old: OldNames | undefined): OldNameCandidate[] {
  return (old?.candidates ?? []).filter((c) => c.origins === undefined);
}

function writtenBy(candidates: readonly OldNameCandidate[]): string {
  return [...new Set(candidates.map((c) => c.item))].join(", ");
}

/** One stage per kind of old name written in the model. */
function stages<T>(
  physical: { on: OldNameCandidate[]; matches: (c: OldNameCandidate, actual: T) => boolean },
  named: { on: OldNameCandidate[]; ways: ((c: OldNameCandidate, actual: T) => boolean)[] },
  silent: Stage<T>[],
): Stage<T>[] {
  const out: Stage<T>[] = [];
  if (physical.on.length > 0) {
    out.push({
      writtenBy: writtenBy(physical.on),
      matches: (a) => physical.on.some((c) => physical.matches(c, a)),
    });
  }
  for (const way of named.on.length > 0 ? named.ways : []) {
    out.push({ writtenBy: writtenBy(named.on), matches: (a) => named.on.some((c) => way(c, a)) });
  }
  return [...out, ...silent];
}

const schemaOf = (x: { schema?: string }): string | undefined => x.schema;
const sameId = (name: string, schema: string | undefined, other: { name: string; schema?: string }): boolean =>
  qualifiedDbName({ name, schema }) === qualifiedDbName(other);

function notFound(
  sides: readonly { id: string; old: OldNames | undefined }[],
): SchemaAdvisory[] {
  return sides.flatMap(({ id, old }) => {
    const candidates = old?.candidates ?? [];
    if (candidates.length === 0) return [];
    return [{
      kind: "old-name-not-found" as const,
      item: writtenBy(candidates),
      oldNames: [...new Set(candidates.map((c) => c.text))],
      added: id,
    }];
  });
}

/**
 * Pairs the tables that are only in the model with those only in the database. `actual` may hold
 * tables of a schema the model no longer declares, so a table that moved out of one is found.
 */
export function resolveTableRenames(
  expected: ReadonlyMap<string, TableDescriptor>,
  actual: ReadonlyMap<string, TableDescriptor>,
  declared: readonly DeclaredRename[],
): { pairs: Renamed<TableDescriptor>[]; advisories: SchemaAdvisory[] } {
  const added = [...expected].filter(([id]) => !actual.has(id)).map(([id, item]) => ({ id, item }));
  const gone = [...actual].filter(([id]) => !expected.has(id)).map(([id, item]) => ({ id, item }));
  const flags = declared.flatMap((d) => d.kind !== "table" ? [] : [{
    from: qualifiedDbName({ name: d.from, schema: d.schema }),
    to: qualifiedDbName({ name: d.to, schema: d.schema }),
  }]);
  const { pairs, unmatched } = resolvePairs<TableDescriptor>("table", added, gone, (e) => {
    const present = e.oldNames?.origins ?? (e.origin !== undefined ? [e.origin] : []);
    return stages<TableDescriptor>(
      { on: physicalCandidates(e.oldNames), matches: (c, a) => sameId(c.table!, c.schema, a) },
      {
        on: nameCandidates(e.oldNames),
        ways: [
          (c, a) => a.origin !== undefined && c.origins!.includes(a.origin),
          (c, a) => a.origin === undefined && sameId(c.table!, schemaOf(e), a),
        ],
      },
      [{ matches: (a) => a.origin !== undefined && present.includes(a.origin) }],
    );
  }, flags);
  return {
    pairs: pairs.map((p) => ({ from: p.from.item, to: p.to.item })),
    // An empty database is not missing anything.
    advisories: actual.size === 0 ? [] : notFound(unmatched.map((u) => ({ id: u.id, old: u.item.oldNames }))),
  };
}

/** `Address.city` of `acme::crm::Customer.Address.city`: a member, whatever its object is called. */
function memberPath(origin: string): string {
  return origin.slice(origin.indexOf(".") + 1);
}

/** The same for the columns of one table that is on both sides, `live` under the name it still has. */
export function resolveColumnRenames(
  expected: TableDescriptor,
  live: TableDescriptor,
  declared: readonly DeclaredRename[],
): { pairs: Renamed<ColumnDescriptor>[]; advisories: SchemaAdvisory[] } {
  const table = qualifiedDbName(expected);
  const side = (item: ColumnDescriptor): Side<ColumnDescriptor> => ({ id: `${table}.${item.name}`, item });
  const has = (cols: readonly ColumnDescriptor[], name: string): boolean => cols.some((c) => c.name === name);
  const added = expected.columns.filter((c) => !has(live.columns, c.name)).map(side);
  if (added.length === 0) return { pairs: [], advisories: [] };
  const gone = live.columns.filter((c) => !has(expected.columns, c.name)).map(side);
  const flags = declared.flatMap((d) =>
    d.kind !== "column" || qualifiedDbName({ name: d.table, schema: d.schema }) !== table
      ? [] : [{ from: `${table}.${d.from}`, to: `${table}.${d.to}` }]);
  const here = (c: OldNameCandidate): boolean =>
    sameId(c.table!, c.schema, live) || sameId(c.table!, c.schema, expected);
  const { pairs, unmatched } = resolvePairs<ColumnDescriptor>("column", added, gone, (e) => {
    const present = e.oldNames?.origins ?? (e.origin !== undefined ? [e.origin] : []);
    const sameMember = (origins: readonly string[], a: ColumnDescriptor): boolean =>
      a.origin !== undefined && origins.some((o) => memberPath(o) === memberPath(a.origin!));
    return stages<ColumnDescriptor>(
      { on: physicalCandidates(e.oldNames).filter(here), matches: (c, a) => c.column === a.name },
      {
        on: nameCandidates(e.oldNames),
        ways: [
          (c, a) => a.origin !== undefined && c.origins!.includes(a.origin),
          // Recorded under an object name the model no longer mentions: the table is settled, so
          // the member alone says which column it is.
          (c, a) => sameMember(c.origins!, a),
          (c, a) => a.origin === undefined && c.column === a.name,
        ],
      },
      [
        { matches: (a) => a.origin !== undefined && present.includes(a.origin) },
        { matches: (a) => sameMember(present, a) },
      ],
    );
  }, flags);
  return {
    pairs: pairs.map((p) => ({ from: p.from.item, to: p.to.item })),
    advisories: notFound(unmatched.map((u) => ({ id: u.id, old: u.item.oldNames }))),
  };
}

/** Which dropped view each new view takes the place of. Views have no recorded origin. */
export function resolveViewRenames(
  expected: readonly ViewDescriptor[],
  actual: readonly ViewDescriptor[],
): Renamed<ViewDescriptor>[] {
  const side = (item: ViewDescriptor): Side<ViewDescriptor> => ({ id: qualifiedDbName(item), item });
  const ids = (views: readonly ViewDescriptor[]): Set<string> => new Set(views.map((v) => qualifiedDbName(v)));
  const live = ids(actual);
  const wanted = ids(expected);
  const { pairs } = resolvePairs<ViewDescriptor>(
    "view",
    expected.filter((v) => !live.has(qualifiedDbName(v))).map(side),
    actual.filter((v) => !wanted.has(qualifiedDbName(v))).map(side),
    (e) => stages<ViewDescriptor>(
      { on: physicalCandidates(e.oldNames), matches: (c, a) => sameId(c.table!, c.schema, a) },
      { on: nameCandidates(e.oldNames), ways: [(c, a) => sameId(c.table!, schemaOf(e), a)] },
      [],
    ),
    [],
  );
  return pairs.map((p) => ({ from: p.from.item, to: p.to.item }));
}

/** The flags still to apply once the model has settled its renames: a pair both name is done. */
export function flagsBeyondModel(
  declared: readonly DeclaredRename[] | undefined,
  tables: readonly Renamed<TableDescriptor>[],
  columns: ReadonlyMap<string, readonly Renamed<ColumnDescriptor>[]>,
): DeclaredRename[] | undefined {
  return declared?.filter((d) => {
    if (d.kind === "table") {
      return !tables.some((p) => sameId(d.from, d.schema, p.from) && sameId(d.to, d.schema, p.to));
    }
    const pairs = columns.get(qualifiedDbName({ name: d.table, schema: d.schema })) ?? [];
    return !pairs.some((p) => p.from.name === d.from && p.to.name === d.to);
  });
}

/** Turns each resolved pair's drop and create into one `rename-table`, in place. */
export function applyTableRenames(changes: Change[], pairs: readonly Renamed<TableDescriptor>[]): void {
  for (const { from, to } of pairs) {
    const drop = changes.findIndex((c) => c.kind === "drop-table" && sameId(c.table, c.schema, from));
    if (drop >= 0) changes.splice(drop, 1);
    const create = changes.findIndex((c) => c.kind === "create-table" && sameId(c.table.name, c.schema, to));
    const moved = qualifiedDbName({ name: "", schema: from.schema }) !== qualifiedDbName({ name: "", schema: to.schema });
    changes.splice(create, 1, {
      kind: "rename-table", from: from.name, to: to.name, ...schemaSpread(to.schema),
      ...(moved ? { fromSchema: qualifiedDbName({ name: "", schema: from.schema }).slice(0, -1) } : {}),
      status: { state: "allowed" },
    });
  }
}

/**
 * Turns each resolved pair's drop and add into one `rename-column`, in place, followed by what
 * else differs between the two (`reshape`): the rename runs first, so those changes name the
 * column as it is called afterwards and ask for the permission they always need.
 */
export function applyColumnRenames(
  changes: Change[],
  table: TableDescriptor,
  pairs: readonly Renamed<ColumnDescriptor>[],
  reshape: (pair: Renamed<ColumnDescriptor>) => Change[],
): void {
  for (const pair of pairs) {
    const { from, to } = pair;
    const drop = changes.findIndex((c) =>
      c.kind === "drop-column" && sameId(c.table, c.schema, table) && c.column === from.name);
    if (drop >= 0) changes.splice(drop, 1);
    const add = changes.findIndex((c) =>
      c.kind === "add-column" && sameId(c.table, c.schema, table) && c.column.name === to.name);
    changes.splice(add, 1, {
      kind: "rename-column", table: table.name, ...schemaSpread(table.schema),
      from: from.name, to: to.name, status: { state: "allowed" },
    }, ...reshape(pair));
  }
}
