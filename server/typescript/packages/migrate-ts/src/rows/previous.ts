// The committed record of the fixed rows, and the one question it answers: was a row in a file
// at the last migration, and is it now in neither list?

import {
  FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG,
  RENAMED_FROM_KEY_NAME,
  isAppendOnly,
  oldNamesOf,
  type MetaObject,
} from "@metaobjectsdev/metadata";
import { objectNames } from "../expected-renames.js";
import { deleteAdvice, type LineValue } from "./lines.js";
import type { RowsModel } from "./model.js";
import { keyRecord, recordId, type PlannedEntity, type RowsPlan } from "./plan.js";
import type { RecordValue, RowsRecord, RowsRecords } from "./types.js";

type Rec = Record<string, RecordValue>;

const pick = (record: Rec, names: readonly string[]): Rec | undefined => {
  const out: Rec = {};
  for (const name of names) {
    let value = record[name];
    if (value === undefined && name.includes(".")) {
      const holder = record[name.slice(0, name.indexOf("."))];
      if (holder !== null && typeof holder === "object" && !Array.isArray(holder)) value = holder[name.slice(name.indexOf(".") + 1)];
    }
    if (value === undefined) return undefined;
    out[name] = value;
  }
  return out;
};

function recordOf(e: PlannedEntity): RowsRecord {
  const byKey = (a: Rec, b: Rec): number => {
    const [x, y] = [a, b].map((r) => recordId(pick(r, e.key.parts.map((p) => p.name)) ?? r)) as [string, string];
    return x < y ? -1 : x > y ? 1 : 0;
  };
  const renames = e.rows
    .filter((r) => r.oldKeys.length > 0)
    .map((r) => ({ row: keyRecord(r.key), old: r.oldKeys.map((k) => Object.values(keyRecord(k)).map((v) => (typeof v === "string" ? v : recordId(v)))) }))
    .sort((a, b) => (recordId(a.row) < recordId(b.row) ? -1 : 1));
  return {
    key: e.key.parts.map((p) => p.name),
    ...(e.once ? { once: true as const } : {}),
    rows: e.rows.map((r) => r.record).sort(byKey),
    deletes: e.deletes.map((d) => keyRecord(d.key)).sort(byKey),
    ...(renames.length > 0 ? { renames } : {}),
  };
}

/** What the next migration will compare with. */
export function rowsRecords(plan: RowsPlan): RowsRecords {
  return Object.fromEntries(
    plan.entities.map((e) => [e.entity.fqn, recordOf(e)] as const).sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

/** The record under the entity's present name, wherever the model says it was renamed. */
function previousRecord(object: MetaObject, records: RowsRecords): RowsRecord | undefined {
  for (const name of objectNames(object)) if (records[name] !== undefined) return records[name];
  return undefined;
}

/** An old row under the present names of its fields and references. */
function presentNames(object: MetaObject, row: Rec): Rec {
  const out: Rec = { ...row };
  for (const node of [...object.fields(), ...object.referenceIdentities()]) {
    if (out[node.name] !== undefined) continue;
    const old = oldNamesOf(node, RENAMED_FROM_KEY_NAME).map((n) => n.at(-1)!).find((n) => out[n] !== undefined);
    if (old === undefined) continue;
    out[node.name] = out[old]!;
    delete out[old];
  }
  return out;
}

export interface RemovedRows {
  /** Rows of the last record that are in neither list, each a complete message. */
  problems: string[];
  /** What could not be compared. */
  notices: string[];
}

export function findRemovedRows(plan: RowsPlan, records: RowsRecords | undefined): RemovedRows {
  const problems: string[] = [];
  const notices: string[] = [];
  if (records === undefined) return { problems, notices };
  const { model } = plan;
  const planned = new Map(plan.entities.map((e) => [e.entity.fqn, e]));
  const renamed = renameMaps(plan);

  // The record keeps a whole number past 2^53 as text; a `delete:` line takes the number.
  const lineKey = (object: MetaObject, key: Rec): Record<string, LineValue> => {
    const entity = model.entity(object);
    return Object.fromEntries(Object.entries(key).map(([name, value]): [string, LineValue] => {
      const target = entity?.references.find((r) => r.name === name)?.target;
      if (target !== undefined) {
        if (value !== null && typeof value === "object" && !Array.isArray(value)) return [name, lineKey(target, value)];
        const names = planned.get(target.resolutionKey())?.key.parts.map((p) => p.name) ?? previousRecord(target, records)?.key;
        return [name, names?.length === 1 ? lineKey(target, { [names[0]!]: value })[names[0]!]! : value];
      }
      const subType = entity?.columns.get(name)?.field.subType;
      const whole = subType === FIELD_SUBTYPE_INT || subType === FIELD_SUBTYPE_LONG || subType === FIELD_SUBTYPE_CURRENCY;
      return [name, whole && typeof value === "string" && /^-?\d+$/.test(value) ? BigInt(value) : value];
    }));
  };

  for (const object of model.objects) {
    const was = previousRecord(object, records);
    if (was === undefined || was.rows.length === 0) continue;
    const e = planned.get(object.resolutionKey());
    const name = model.shortName(object);
    const parts = e?.key.parts.map((p) => p.name) ?? was.key;
    const now = new Set<string>();
    if (e !== undefined) {
      for (const r of e.rows) now.add(recordId(keyRecord(r.key)));
      for (const d of e.deletes) now.add(recordId(keyRecord(d.key)));
    }
    for (const oldRow of was.rows) {
      const row = presentNames(object, oldRow);
      const key = pick(row, parts);
      if (key === undefined) {
        notices.push(`${name}: the rows are matched by another key now (${parts.join(", ")}), so a row taken out of the file since the last migration cannot be found.`);
        break;
      }
      const at = renamed.follow(object, parts, key);
      if (now.has(recordId(at))) continue;
      const shown = Object.values(at).map(showRecord).join(" ");
      const advice = isAppendOnly(object)
        ? "Its table is append-only, so the row stays there. Put it back in the file."
        : deleteAdvice(lineKey(object, at), e?.format ?? "yaml");
      problems.push(
        `${name}: the row ${shown} was in this file before and is now in neither list.\n${advice}${e !== undefined ? `\n(${e.files.join(", ")})` : ""}`,
      );
    }
  }
  return { problems, notices };
}

function showRecord(value: RecordValue): string {
  return value !== null && typeof value === "object" ? Object.values(value).map(showRecord).join(" ") : String(value);
}

/** Follows the `@renamedFrom` of rows: an old key, and an old key inside a reference. */
function renameMaps(plan: RowsPlan): { follow(object: MetaObject, parts: readonly string[], key: Rec): Rec } {
  const maps = new Map<string, Map<string, Rec>>();
  for (const e of plan.entities) {
    const map = new Map<string, Rec>();
    for (const r of e.rows) for (const old of r.oldKeys) map.set(recordId(keyRecord(old)), keyRecord(r.key));
    maps.set(e.entity.fqn, map);
  }
  const entities = new Map(plan.entities.map((e) => [e.entity.fqn, e]));
  const follow = (object: MetaObject, parts: readonly string[], key: Rec): Rec => {
    const inner: Rec = { ...key };
    const references = plan.model.entity(object)?.references ?? [];
    for (const part of parts) {
      const target = references.find((r) => r.name === part)?.target;
      const held = target === undefined ? undefined : entities.get(target.resolutionKey());
      if (target === undefined || held === undefined) continue;
      const names = held.key.parts.map((p) => p.name);
      const value = inner[part]!;
      const isMap = value !== null && typeof value === "object" && !Array.isArray(value);
      if (names.length !== 1 && !isMap) continue;
      const asKey = names.length === 1 ? { [names[0]!]: value } : (value as Rec);
      const next = follow(target, names, asKey);
      inner[part] = names.length === 1 ? next[names[0]!] ?? value : next;
    }
    return maps.get(object.resolutionKey())?.get(recordId(inner)) ?? inner;
  };
  return { follow };
}

/** The entities whose file changed since the record, or that have no record yet. */
export function changedEntities(plan: RowsPlan, records: RowsRecords | undefined): Set<string> {
  const next = rowsRecords(plan);
  const same = (a: RowsRecord, b: RowsRecord): boolean =>
    recordId(a as unknown as RecordValue) === recordId(b as unknown as RecordValue);
  return new Set(plan.entities
    .filter((e) => {
      const was = records === undefined ? undefined : previousRecord(e.entity.object, records);
      return was === undefined || !same(was, next[e.entity.fqn]!);
    })
    .map((e) => e.entity.fqn));
}
