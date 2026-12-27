// From the parsed `rows/` files to a checked plan: every row with its matching key, every
// reference resolved to the row it points at, and the order the tables load in. Everything that
// can be known without a database is refused here, all problems in one run.

import {
  ATTR_RENAMED_FROM,
  FIELD_ATTR_SECRET,
  FIELD_SUBTYPE_BOOLEAN,
  FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_DOUBLE,
  FIELD_SUBTYPE_ENUM,
  FIELD_SUBTYPE_FLOAT,
  FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG,
  OBJECT_ATTR_DISCRIMINATOR,
  OBJECT_SUBTYPE_ENTITY,
  isAppendOnly,
  parseOldNames,
  type MetaField,
  type MetaObject,
} from "@metaobjectsdev/metadata";
import { discriminatorBaseOf, intValueMapOf } from "../expected-schema.js";
import { encodeValue, show, ValueRefused, type Encoded } from "./encode.js";
import type { RowsColumn, RowsEntity, RowsKey, RowsModel, RowsReference } from "./model.js";
import { RowsFileError, type RecordValue, type RowsFile } from "./types.js";

const WORD_KEY = "key";
const WORD_ONCE = "once";
const WORD_ROWS = "rows";
const WORD_DELETE = "delete";
const WORD_RENAMED_FROM = `@${ATTR_RENAMED_FROM}`;
const WORDS: readonly string[] = [WORD_KEY, WORD_ONCE, WORD_ROWS, WORD_DELETE];

/** One part of a matching key: a field's own value, or the row a reference points at. */
export type KeyPart =
  | { kind: "field"; name: string; column: RowsColumn }
  | { kind: "reference"; name: string; reference: RowsReference };

export interface MatchKey {
  name: string;
  columns: string[];
  parts: KeyPart[];
}

/** The key of one row, with a value for each part. */
export interface KeyValue {
  entity: RowsEntity;
  key: MatchKey;
  values: (Encoded | KeyValue)[];
}

export type GivenColumn =
  | { kind: "value"; column: RowsColumn; value: Encoded }
  /** Column `index` of a reference; no target means the file empties the reference. */
  | { kind: "reference"; reference: RowsReference; index: number; target: KeyValue | null };

export interface PlannedRow {
  file: string;
  key: KeyValue;
  id: string;
  /** What the file gives each column, in the model's column order. */
  given: Map<string, GivenColumn>;
  /** The whole row as the committed record holds it. */
  record: Record<string, RecordValue>;
  oldKeys: KeyValue[];
  /** 0 for a row that needs no other row of its own table, else one more than the row it needs. */
  level: number;
}

export interface PlannedDelete { file: string; key: KeyValue; id: string }

export interface PlannedEntity {
  entity: RowsEntity;
  name: string;
  key: MatchKey;
  once: boolean;
  rows: PlannedRow[];
  deletes: PlannedDelete[];
  files: string[];
  format: RowsFile["format"];
}

export interface RowsPlan {
  model: RowsModel;
  /** In load order: a table comes after every table it points at. */
  entities: PlannedEntity[];
}

export const isKeyValue = (v: Encoded | KeyValue): v is KeyValue => "entity" in v;

/** The key's values as a person reads them: `US WA`. */
export function displayKey(key: KeyValue): string {
  return key.values.map((v) => (isKeyValue(v) ? displayKey(v) : show(v.record))).join(" ");
}

/** The key as the record and a `delete:` line hold it: a one-part key of a target is the bare value. */
export function keyRecord(key: KeyValue): Record<string, RecordValue> {
  return Object.fromEntries(key.key.parts.map((p, i) => [p.name, partRecord(key.values[i]!)]));
}

export function partRecord(value: Encoded | KeyValue): RecordValue {
  if (!isKeyValue(value)) return value.record;
  const only = value.values.length === 1 ? value.values[0]! : undefined;
  return only !== undefined ? partRecord(only) : keyRecord(value);
}

export function recordId(record: RecordValue): string {
  if (record !== null && typeof record === "object" && !Array.isArray(record)) {
    return `{${Object.keys(record).sort().map((k) => `${JSON.stringify(k)}:${recordId(record[k]!)}`).join(",")}}`;
  }
  return JSON.stringify(record);
}

export const keyId = (key: KeyValue): string => recordId(keyRecord(key));

/** Every reference a key goes through, outermost first. */
function* keyTargets(value: Encoded | KeyValue): Generator<KeyValue> {
  if (!isKeyValue(value)) return;
  yield value;
  for (const v of value.values) yield* keyTargets(v);
}

const isMap = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

interface RawEntry { file: string; values: Record<string, unknown>; renamedFrom?: unknown }

interface RawEntity {
  object: MetaObject;
  entity: RowsEntity;
  name: string;
  key?: string;
  once?: boolean;
  rows: RawEntry[];
  deletes: RawEntry[];
  files: string[];
  format: RowsFile["format"];
}

/** Reads the files against the model. Throws {@link RowsFileError} with every problem found. */
export function planRows(files: readonly RowsFile[], model: RowsModel): RowsPlan {
  return new Planner(model).plan(files);
}

class Planner {
  private readonly problems: string[] = [];
  private readonly raw = new Map<string, RawEntity>();
  private readonly keys = new Map<string, MatchKey | undefined>();
  private readonly partsOf = new Map<RowsKey, KeyPart[]>();

  constructor(private readonly model: RowsModel) {}

  plan(files: readonly RowsFile[]): RowsPlan {
    for (const file of files) this.gather(file);
    this.refuseSharedTables();
    const planned = new Map<string, PlannedEntity>();
    for (const raw of this.raw.values()) {
      if (raw.rows.length === 0 && raw.deletes.length === 0) continue;
      const entity = this.planEntity(raw);
      if (entity !== undefined) planned.set(raw.entity.fqn, entity);
    }
    // The checks between rows need every row; with a problem already found they would only repeat it.
    if (this.problems.length === 0) for (const e of planned.values()) this.checkBetweenRows(e, planned);
    this.stopOnProblems();
    const entities = this.loadOrder([...planned.values()]);
    for (const e of entities) this.setLevels(e);
    this.stopOnProblems();
    return { model: this.model, entities };
  }

  private stopOnProblems(): void {
    if (this.problems.length > 0) throw new RowsFileError([...new Set(this.problems)]);
  }

  private problem(text: string, ...files: string[]): void {
    const named = [...new Set(files)];
    this.problems.push(named.length === 0 ? text : `${text}\n(${named.join(", ")})`);
  }

  /** Runs `read`; a refused value becomes a problem that starts with `where`. */
  private attempt<T>(where: string, file: string, read: () => T): T | undefined {
    try {
      return read();
    } catch (err) {
      if (!(err instanceof ValueRefused)) throw err;
      this.problem(`${where} ${err.message}.`, file);
      return undefined;
    }
  }

  // ---- the files -------------------------------------------------------------------------

  private gather({ file, format, data }: RowsFile): void {
    if (data === null || data === undefined) return;
    if (!isMap(data)) {
      this.problem("A rows file is a map from an entity's full name to its rows.", file);
      return;
    }
    for (const [fqn, body] of Object.entries(data)) {
      const raw = this.rawEntity(fqn, file, format);
      if (raw === undefined) continue;
      if (!isMap(body)) {
        this.problem(`${raw.name}: give a map with ${WORD_ROWS}: and ${WORD_DELETE}:.`, file);
        continue;
      }
      for (const word of Object.keys(body)) {
        if (!WORDS.includes(word)) {
          this.problem(`${raw.name}: ${word} is not a word of a rows file. The words are ${WORDS.join(", ")}.`, file);
        }
      }
      const key = body[WORD_KEY];
      if (key !== undefined) {
        if (typeof key !== "string") this.problem(`${raw.name}: ${WORD_KEY}: takes the name of a unique key.`, file);
        else if (raw.key !== undefined && raw.key !== key) {
          this.problem(`${raw.name}: two files name two keys, ${raw.key} and ${key}. Keep one.`, ...raw.files, file);
        } else raw.key = key;
      }
      const once = body[WORD_ONCE];
      if (once !== undefined) {
        if (typeof once !== "boolean") this.problem(`${raw.name}: ${WORD_ONCE}: is true or false.`, file);
        else if (raw.once !== undefined && raw.once !== once) {
          this.problem(`${raw.name}: one file says ${WORD_ONCE}: true and another ${WORD_ONCE}: false. Keep one.`, ...raw.files, file);
        } else raw.once = once;
      }
      for (const [word, into] of [[WORD_ROWS, raw.rows], [WORD_DELETE, raw.deletes]] as const) {
        const list = body[word];
        if (list === undefined || list === null) continue;
        if (!Array.isArray(list)) {
          this.problem(`${raw.name}: ${word}: takes a list.`, file);
          continue;
        }
        list.forEach((item: unknown, i) => {
          if (!isMap(item)) {
            this.problem(`${raw.name}: item ${i + 1} under ${word} is not a map of fields.`, file);
            return;
          }
          const { [WORD_RENAMED_FROM]: renamedFrom, ...values } = item;
          if (renamedFrom !== undefined && word === WORD_DELETE) {
            this.problem(`${raw.name}: ${WORD_RENAMED_FROM} belongs on a row, not under ${WORD_DELETE}.`, file);
          }
          into.push({ file, values, ...(renamedFrom !== undefined ? { renamedFrom } : {}) });
        });
      }
      if (!raw.files.includes(file)) raw.files.push(file);
    }
  }

  private rawEntity(fqn: string, file: string, format: RowsFile["format"]): RawEntity | undefined {
    const known = this.raw.get(fqn);
    if (known !== undefined) return known;
    const object = this.model.find(fqn);
    if (object === undefined) {
      const bare = fqn.split("::").at(-1)!.toLowerCase();
      const near = this.model.objects.filter((o) => o.name.toLowerCase() === bare).map((o) => o.resolutionKey());
      this.problem(`${fqn} is not in the model.${near.length > 0 ? ` Did you mean ${near.join(" or ")}?` : ""}`, file);
      return undefined;
    }
    const name = this.model.shortName(object);
    const why =
      object.subType !== OBJECT_SUBTYPE_ENTITY ? "only an entity has rows to load"
      : object.isAbstract ? "it is abstract, so it has no table"
      // ADR-0039: resolving, the discriminator may be inherited.
      : object.attr(OBJECT_ATTR_DISCRIMINATOR) !== undefined || discriminatorBaseOf(object) !== undefined
        ? "its table holds several kinds of rows, which fixed rows do not support"
      : !this.model.ownsTable(object) ? "it has no table of its own that this project's migrations build"
      : undefined;
    const entity = why === undefined ? this.model.entity(object) : undefined;
    if (entity === undefined) {
      this.problem(`${name}: no rows can be loaded for it, because ${why ?? "it has no table"}.`, file);
      return undefined;
    }
    const raw: RawEntity = { object, entity, name, rows: [], deletes: [], files: [], format };
    this.raw.set(fqn, raw);
    return raw;
  }

  private refuseSharedTables(): void {
    const byTable = new Map<string, RawEntity>();
    for (const raw of this.raw.values()) {
      const id = JSON.stringify([raw.entity.table.schema ?? "", raw.entity.table.name]);
      const other = byTable.get(id);
      if (other !== undefined) {
        this.problem(`${other.name} and ${raw.name} have the same table. Give its rows under one of them.`, ...other.files, ...raw.files);
      } else byTable.set(id, raw);
    }
  }

  // ---- keys ------------------------------------------------------------------------------

  /** A key's parts: a field that belongs to a reference is given through the reference. */
  private parts(entity: RowsEntity, key: RowsKey): KeyPart[] {
    const known = this.partsOf.get(key);
    if (known !== undefined) return known;
    const parts: KeyPart[] = [];
    const covered = new Set<string>();
    const inKey = (r: RowsReference): number => r.fields.filter((f) => key.fields.includes(f)).length;
    for (const field of key.fields) {
      if (covered.has(field)) continue;
      const references = entity.references
        .filter((r) => r.fields.includes(field))
        // One that lies wholly in the key first, then the shortest.
        .sort((a, b) =>
          Number(inKey(b) === b.fields.length) - Number(inKey(a) === a.fields.length) || a.fields.length - b.fields.length);
      const reference = references[0];
      if (reference !== undefined) {
        parts.push({ kind: "reference", name: reference.name, reference });
        reference.fields.forEach((f) => covered.add(f));
        continue;
      }
      const column = entity.columns.get(field);
      if (column !== undefined) parts.push({ kind: "field", name: field, column });
    }
    this.partsOf.set(key, parts);
    return parts;
  }

  private toMatchKey(entity: RowsEntity, key: RowsKey): MatchKey {
    return { name: key.name, columns: key.columns, parts: this.parts(entity, key) };
  }

  /** The names an entry gives, with the members of a flattened object by their path. */
  private givenNames(entity: RowsEntity, values: Record<string, unknown>): Set<string> {
    const names = new Set<string>();
    for (const [name, value] of Object.entries(values)) {
      names.add(name);
      if (isMap(value)) for (const member of Object.keys(value)) {
        if (entity.columns.has(`${name}.${member}`)) names.add(`${name}.${member}`);
      }
    }
    return names;
  }

  private keyLine(entity: RowsEntity, key: RowsKey): string {
    const parts = this.parts(entity, key).map((p) => p.name).join(", ");
    return parts === key.name ? key.name : `${key.name} (${parts})`;
  }

  /** The key an entity's rows are matched by, or undefined with the problem noted. */
  private matchKey(raw: RawEntity): MatchKey | undefined {
    const { entity, name } = raw;
    if (this.keys.has(entity.fqn)) return this.keys.get(entity.fqn);
    this.keys.set(entity.fqn, undefined);
    const entries = raw.rows.length > 0 ? raw.rows : raw.deletes;
    const given = entries.map((e) => this.givenNames(entity, e.values));
    const lines = (keys: readonly RowsKey[]): string => keys.map((k) => `  ${WORD_KEY}: ${k.name}`).join("\n");
    let chosen: RowsKey | undefined;
    if (entity.keys.length === 0) {
      this.problem(
        `${name}: the model gives it no unique key that a rows file can use. A generated primary key does not count. Add an identity.secondary on the fields that name a row.`,
        ...raw.files,
      );
    } else if (raw.key !== undefined) {
      chosen = entity.keys.find((k) => k.name === raw.key);
      if (chosen === undefined) {
        this.problem(`${name}: ${raw.key} is not one of its unique keys. They are:\n${lines(entity.keys)}`, ...raw.files);
      }
    } else {
      const fits = entity.keys.filter((k) => given.every((g) => this.parts(entity, k).every((p) => g.has(p.name))));
      if (fits.length === 1) chosen = fits[0];
      else if (fits.length === 0) {
        this.problem(
          `${name}: the rows do not give every field of any unique key. Its keys are:\n${entity.keys.map((k) => `  ${this.keyLine(entity, k)}`).join("\n")}`,
          ...raw.files,
        );
      } else {
        const names = fits.map((k) => k.name);
        this.problem(
          `${name}: the rows give ${fits.length === 2 ? "two" : fits.length} unique keys, ${names.slice(0, -1).join(", ")} and ${names.at(-1)}.\nAdd one of these lines:\n${lines(fits)}`,
          ...raw.files,
        );
      }
    }
    const key = chosen === undefined ? undefined : this.toMatchKey(entity, chosen);
    this.keys.set(entity.fqn, key);
    return key;
  }

  /** The key a reference's value is read by: the target's matching key, or the one the value fits. */
  private targetKey(target: RowsEntity, value: unknown): MatchKey {
    const name = this.model.shortName(target.object);
    const raw = this.raw.get(target.fqn);
    if (raw !== undefined && raw.rows.length + raw.deletes.length > 0) {
      const key = this.matchKey(raw);
      if (key === undefined) throw new ValueRefused(`points at ${name}, whose key is not settled`);
      return key;
    }
    const keys = target.keys.map((k) => this.toMatchKey(target, k));
    if (keys.length === 0) {
      throw new ValueRefused(`points at ${name}, and the model gives ${name} no unique key to name a row by`);
    }
    const fits = isMap(value)
      ? keys.filter((k) => k.parts.length === Object.keys(value).length && k.parts.every((p) => p.name in value))
      : keys.filter((k) => k.parts.length === 1);
    if (fits.length === 1) return fits[0]!;
    const forms = keys.map((k) => `{ ${k.parts.map((p) => `${p.name}: …`).join(", ")} }`).join(" or ");
    throw new ValueRefused(`points at ${name}; name the row as ${forms}`);
  }

  // ---- values ----------------------------------------------------------------------------

  private encode(column: RowsColumn, value: unknown): Encoded {
    return encodeValue(column.field, column.sqlType, value, this.model.dialect);
  }

  private keyValue(entity: RowsEntity, key: MatchKey, value: unknown): KeyValue {
    const only = key.parts.length === 1 ? key.parts[0]! : undefined;
    let named: Record<string, unknown>;
    if (only !== undefined && !(isMap(value) && Object.keys(value).length === 1 && only.name in value)) {
      named = { [only.name]: value };
    } else if (isMap(value)) named = value;
    else {
      throw new ValueRefused(`points at ${this.model.shortName(entity.object)}, which takes ${key.parts.map((p) => p.name).join(" and ")}`);
    }
    for (const name of Object.keys(named)) {
      if (!key.parts.some((p) => p.name === name)) {
        throw new ValueRefused(`gives ${name}, which is not part of the key of ${this.model.shortName(entity.object)} (${key.parts.map((p) => p.name).join(", ")})`);
      }
    }
    return { entity, key, values: key.parts.map((part) => this.partValue(part, named[part.name])) };
  }

  private partValue(part: KeyPart, value: unknown): Encoded | KeyValue {
    if (value === null || value === undefined) throw new ValueRefused(`needs a value for ${part.name}, because it names the row`);
    return part.kind === "field" ? this.encode(part.column, value) : this.pointAt(part.reference, value);
  }

  private pointAt(reference: RowsReference, value: unknown): KeyValue {
    const target = this.model.entity(reference.target)!;
    return this.keyValue(target, this.targetKey(target, value), value);
  }

  /** ADR-0074: a rows file may add rows to an append-only table, and nothing else. */
  private refuseChanges(raw: RawEntity): void {
    if (!isAppendOnly(raw.object)) return;
    const only = `${raw.name}: its table is append-only, so`;
    const filesOf = (entries: readonly RawEntry[]): string[] => entries.map((e) => e.file);
    if (raw.rows.length > 0 && raw.once !== true) {
      this.problem(`${only} a rows file may add rows and never change one. Add ${WORD_ONCE}: true.`, ...raw.files);
    }
    const renamed = raw.rows.filter((r) => r.renamedFrom !== undefined);
    if (renamed.length > 0) this.problem(`${only} no row can get a new key. Take out ${WORD_RENAMED_FROM}.`, ...filesOf(renamed));
    if (raw.deletes.length > 0) this.problem(`${only} no row can be deleted. Take out ${WORD_DELETE}:.`, ...filesOf(raw.deletes));
  }

  private planEntity(raw: RawEntity): PlannedEntity | undefined {
    this.refuseChanges(raw);
    const key = this.matchKey(raw);
    if (key === undefined) return undefined;
    const rows: PlannedRow[] = [];
    const deletes: PlannedDelete[] = [];
    const nameOf = (entry: RawEntry, i: number, word: string): string => {
      const parts = key.parts.map((p) => this.rawPart(entry.values, p.name));
      return parts.every((p) => p !== undefined && p !== null)
        ? `${raw.name} ${parts.map((p) => (isMap(p) ? Object.values(p).map(show).join(" ") : show(p))).join(" ")}:`
        : `${raw.name}: item ${i + 1} under ${word}:`;
    };
    raw.rows.forEach((entry, i) => {
      const row = this.planRow(raw, key, entry, nameOf(entry, i, WORD_ROWS));
      if (row !== undefined) rows.push(row);
    });
    raw.deletes.forEach((entry, i) => {
      const where = nameOf(entry, i, WORD_DELETE);
      const extra = [...Object.keys(entry.values)].filter((n) => !key.parts.some((p) => p.name === n || p.name.startsWith(`${n}.`)));
      if (extra.length > 0) {
        this.problem(`${where} a delete gives only the key (${key.parts.map((p) => p.name).join(", ")}), not ${extra.join(", ")}.`, entry.file);
        return;
      }
      const value = this.attempt(where, entry.file, () => this.rowKey(raw.entity, key, entry.values));
      if (value !== undefined) deletes.push({ file: entry.file, key: value, id: keyId(value) });
    });
    return { entity: raw.entity, name: raw.name, key, once: raw.once === true, rows, deletes, files: raw.files, format: raw.format };
  }

  private rawPart(values: Record<string, unknown>, name: string): unknown {
    if (name in values) return values[name];
    const dot = name.indexOf(".");
    const holder = dot < 0 ? undefined : values[name.slice(0, dot)];
    return isMap(holder) ? holder[name.slice(dot + 1)] : undefined;
  }

  private rowKey(entity: RowsEntity, key: MatchKey, values: Record<string, unknown>): KeyValue {
    const part = (p: KeyPart): Encoded | KeyValue => {
      const given = this.rawPart(values, p.name);
      if (given === null || given === undefined) throw new ValueRefused(`${p.name} is empty, and it names the row`);
      try {
        return this.partValue(p, given);
      } catch (err) {
        throw err instanceof ValueRefused ? new ValueRefused(`${p.name} ${err.message}`) : err;
      }
    };
    return { entity, key, values: key.parts.map(part) };
  }

  private planRow(raw: RawEntity, key: MatchKey, entry: RawEntry, where: string): PlannedRow | undefined {
    const { entity } = raw;
    const { file } = entry;
    const before = this.problems.length;
    const given = new Map<string, GivenColumn & { by: string; id: string }>();
    const record: Record<string, RecordValue> = {};

    const set = (column: string, by: string, id: string, value: GivenColumn): void => {
      const other = given.get(column);
      if (other === undefined) given.set(column, { ...value, by, id });
      else if (other.id !== id) this.problem(`${where} ${other.by} and ${by} give two values for one column.`, file);
    };
    const setField = (path: string, value: unknown): RecordValue | undefined => {
      const column = entity.columns.get(path)!;
      const via = entity.references.filter((r) => r.fields.includes(path));
      if (via.length > 0) {
        this.problem(`${where} ${path} is filled from a reference. Write ${via.map((r) => r.name).join(" or ")} instead, with the key of the row it points at.`, file);
        return undefined;
      }
      if (column.field.attr(FIELD_ATTR_SECRET) === true) {
        this.problem(`${where} ${path} is a secret, and a rows file is committed. Leave it out.`, file);
        return undefined;
      }
      const encoded = this.attempt(`${where} ${path}`, file, () => this.encode(column, value));
      if (encoded === undefined) return undefined;
      set(column.column, path, recordId(encoded.record), { kind: "value", column, value: encoded });
      return encoded.record;
    };

    for (const [name, value] of Object.entries(entry.values)) {
      const reference = entity.references.find((r) => r.name === name);
      if (reference !== undefined) {
        const target = value === null ? null : this.attempt(`${where} ${name}`, file, () => this.pointAt(reference, value));
        if (target === undefined) continue;
        reference.columns.forEach((column, index) => {
          const id = target === null ? "null" : recordId([keyId(target), reference.targetColumns[index]!]);
          const existing = given.get(column);
          // Two references may share a column (a tenant). Both rows then name the same tenant, which
          // only the database can check for a value that is looked up there.
          if (existing?.kind === "reference" && existing.target !== null && target !== null) return;
          set(column, name, id, { kind: "reference", reference, index, target });
        });
        record[name] = target === null ? null : partRecord(target);
        continue;
      }
      if (entity.columns.has(name)) {
        const written = setField(name, value);
        if (written !== undefined) record[name] = written;
        continue;
      }
      const members = [...entity.columns.keys()].filter((p) => p.startsWith(`${name}.`));
      if (members.length === 0) {
        this.problem(`${where} ${raw.name} has no field ${name}.${this.nearest(entity, name)}`, file);
        continue;
      }
      if (value === null) {
        for (const path of members) setField(path, null);
        record[name] = null;
        continue;
      }
      if (!isMap(value)) {
        this.problem(`${where} ${name} is an object; give a map of its fields.`, file);
        continue;
      }
      const nested: Record<string, RecordValue> = {};
      for (const [member, inner] of Object.entries(value)) {
        if (!members.includes(`${name}.${member}`)) {
          this.problem(`${where} ${name} has no field ${member}.`, file);
          continue;
        }
        const written = setField(`${name}.${member}`, inner);
        if (written !== undefined) nested[member] = written;
      }
      record[name] = nested;
    }

    // An INSERT is checked against NOT NULL even when the row is already there.
    const referenceOf = new Map(entity.references.flatMap((r) => r.columns.map((c) => [c, r.name] as const)));
    const needed = new Set<string>();
    for (const c of entity.columns.values()) {
      const d = c.descriptor;
      if (d === undefined || d.nullable) continue;
      const value = given.get(c.column);
      const emptied = value !== undefined && (value.kind === "value" ? value.value.record === null : value.target === null);
      const name = value?.by ?? referenceOf.get(c.column) ?? c.path;
      if (emptied) needed.add(`${where} ${name} is required, and the file empties it.`);
      else if (value === undefined && d.default === undefined && d.identity === undefined) {
        needed.add(`${where} ${name} is required, and the file does not give it.`);
      }
    }
    if (this.problems.length === before) for (const n of needed) this.problem(n, file);

    if (this.problems.length > before) return undefined;

    const value = this.attempt(where, file, () => this.rowKey(entity, key, entry.values));
    const oldKeys = value !== undefined && entry.renamedFrom !== undefined
      ? this.attempt(`${where} ${WORD_RENAMED_FROM}`, file, () => this.oldKeys(value, entry.renamedFrom)) : [];
    if (value === undefined || oldKeys === undefined || this.problems.length > before) return undefined;
    const ordered = new Map<string, GivenColumn>();
    for (const c of entity.columns.values()) {
      const g = given.get(c.column);
      if (g !== undefined) ordered.set(c.column, g);
    }
    return { file, key: value, id: keyId(value), given: ordered, record, oldKeys, level: 0 };
  }

  private nearest(entity: RowsEntity, name: string): string {
    const wanted = name.toLowerCase();
    const names = [...new Set([...entity.references.map((r) => r.name), ...[...entity.columns.keys()].map((p) => p.split(".")[0]!)])];
    const near = names.find((n) => n.toLowerCase() === wanted || n.toLowerCase().includes(wanted) || wanted.includes(n.toLowerCase()));
    return near === undefined ? ` Its fields are ${names.join(", ")}.` : ` Did you mean ${near}?`;
  }

  // ---- renames ---------------------------------------------------------------------------

  /** The keys a row had before, read as the model's `@renamedFrom` is: dotted parts, by comma. */
  private oldKeys(now: KeyValue, marker: unknown): KeyValue[] {
    const text = typeof marker === "number" || typeof marker === "bigint" ? `"${marker}"` : marker;
    const names = typeof text === "string" ? parseOldNames(text) : undefined;
    if (names === undefined) throw new ValueRefused("takes the old key as a text, and several old keys with a comma between them");
    const leaves = countLeaves(now);
    return names.map((parts) => {
      const values = leaves === 1 ? [parts.join(".")] : [...parts];
      if (values.length !== leaves) {
        throw new ValueRefused(`takes ${leaves} parts with a dot between them, as the key has ${leaves} values`);
      }
      const old = this.withLeaves(now, values);
      old.values.forEach((v, i) => {
        if (isKeyValue(v) && keyId(v) !== keyId(now.values[i] as KeyValue)) {
          throw new ValueRefused(`changes ${now.key.parts[i]!.name}, which points at another row; delete the old row and add the new one`);
        }
      });
      if (keyId(old) === keyId(now)) throw new ValueRefused(`gives ${displayKey(now)}, the key the row has now`);
      return old;
    });
  }

  private withLeaves(shape: KeyValue, leaves: string[]): KeyValue {
    return {
      ...shape,
      values: shape.values.map((v, i) => {
        if (isKeyValue(v)) return this.withLeaves(v, leaves);
        const part = shape.key.parts[i]!;
        const text = leaves.shift()!;
        return part.kind === "field" ? this.oldValue(part.column, text) : v;
      }),
    };
  }

  private oldValue(column: RowsColumn, text: string): Encoded {
    const { field } = column;
    if (field.subType === FIELD_SUBTYPE_ENUM && intValueMapOf(field) === undefined) {
      // A member the model no longer lists is still what the old rows hold.
      try { return this.encode(column, text); } catch { return { literal: { kind: "text", text }, record: text }; }
    }
    return this.encode(column, typedText(field, text));
  }

  // ---- between rows ----------------------------------------------------------------------

  private checkBetweenRows(e: PlannedEntity, planned: ReadonlyMap<string, PlannedEntity>): void {
    const rows = new Map<string, PlannedRow>();
    for (const row of e.rows) {
      const other = rows.get(row.id);
      if (other !== undefined) this.problem(`${e.name}: the row ${displayKey(row.key)} is given twice. Keep one.`, other.file, row.file);
      else rows.set(row.id, row);
    }
    const deletes = new Map<string, PlannedDelete>();
    for (const d of e.deletes) {
      const other = deletes.get(d.id);
      const row = rows.get(d.id);
      if (other !== undefined) this.problem(`${e.name}: the row ${displayKey(d.key)} is under ${WORD_DELETE} twice. Keep one.`, other.file, d.file);
      else if (row !== undefined) this.problem(`${e.name}: the row ${displayKey(d.key)} is under both ${WORD_ROWS} and ${WORD_DELETE}. Keep one.`, row.file, d.file);
      else deletes.set(d.id, d);
    }
    const oldIds = new Map<string, PlannedRow>();
    for (const row of e.rows) for (const old of row.oldKeys) {
      const id = keyId(old);
      const shown = displayKey(old);
      const other = oldIds.get(id);
      if (rows.has(id)) this.problem(`${e.name} ${displayKey(row.key)}: it was called ${shown}, and ${shown} is also a row. Keep one.`, row.file);
      else if (deletes.has(id)) this.problem(`${e.name} ${displayKey(row.key)}: it was called ${shown}, and ${shown} is also under ${WORD_DELETE}. Keep one.`, row.file);
      else if (other !== undefined) this.problem(`${e.name}: ${displayKey(other.key)} and ${displayKey(row.key)} were both called ${shown}. Keep one.`, other.file, row.file);
      else oldIds.set(id, row);
    }
    // Every row a file points at is one a file holds, or one that people add themselves.
    const check = (from: KeyValue, target: KeyValue, name: string, file: string, isDelete: boolean): void => {
      const held = planned.get(target.entity.fqn);
      if (held === undefined) return;
      const id = keyId(target);
      if (held.rows.some((r) => r.id === id)) return;
      const gone = held.deletes.some((d) => d.id === id);
      if (gone && isDelete) return;
      this.problem(
        `${e.name} ${displayKey(from)}: ${name} points at ${held.name} ${displayKey(target)}, ${gone ? `which is under ${WORD_DELETE}` : "and no rows file has that row"}.`,
        file, ...held.files,
      );
    };
    for (const row of e.rows) for (const target of rowTargets(row)) check(row.key, target.value, target.name, row.file, false);
    for (const d of e.deletes) d.key.values.forEach((v, i) => {
      for (const target of keyTargets(v)) check(d.key, target, d.key.key.parts[i]!.name, d.file, true);
    });
  }

  private loadOrder(entities: PlannedEntity[]): PlannedEntity[] {
    const byFqn = new Map(entities.map((e) => [e.entity.fqn, e]));
    const inModel = (e: PlannedEntity): Set<string> => new Set(e.entity.references.map((r) => r.target.resolutionKey()));
    const inRows = (e: PlannedEntity): Set<string> => {
      const used = new Set<string>();
      for (const row of e.rows) for (const t of rowTargets(row)) used.add(t.value.entity.fqn);
      for (const d of e.deletes) for (const v of d.key.values) for (const t of keyTargets(v)) used.add(t.entity.fqn);
      return used;
    };
    const sort = (needs: (e: PlannedEntity) => Set<string>): PlannedEntity[] | PlannedEntity[][] => {
      const done = new Set<PlannedEntity>();
      const path: PlannedEntity[] = [];
      let cycle: PlannedEntity[] | undefined;
      const visit = (e: PlannedEntity): void => {
        if (done.has(e) || cycle !== undefined) return;
        const at = path.indexOf(e);
        if (at >= 0) { cycle = [...path.slice(at), e]; return; }
        path.push(e);
        for (const fqn of needs(e)) {
          const next = byFqn.get(fqn);
          if (next !== undefined && next !== e) visit(next);
        }
        path.pop();
        done.add(e);
      };
      for (const e of entities) visit(e);
      return cycle === undefined ? [...done] : [cycle];
    };
    // The model's order also deletes a row before the row it points at. Only tables that point at
    // each other in a ring fall back to the references the rows use.
    for (const needs of [inModel, inRows]) {
      const order = sort(needs);
      if (!Array.isArray(order[0])) return order as PlannedEntity[];
      if (needs === inRows) {
        const ring = order[0];
        this.problem(`The rows of ${ring.map((e) => e.name).join(" need the rows of ")}. No order can load them. Leave out one of the references.`, ...ring.flatMap((e) => e.files));
      }
    }
    return entities;
  }

  private setLevels(e: PlannedEntity): void {
    const byId = new Map(e.rows.map((r) => [r.id, r]));
    const done = new Set<PlannedRow>();
    const path: PlannedRow[] = [];
    const visit = (row: PlannedRow): number => {
      if (done.has(row)) return row.level;
      const at = path.indexOf(row);
      if (at >= 0) {
        this.problem(`${e.name}: ${[...path.slice(at), row].map((r) => displayKey(r.key)).join(" needs ")}. No order can load them.`, row.file);
        return 0;
      }
      path.push(row);
      for (const t of rowTargets(row)) {
        const needed = t.value.entity === e.entity ? byId.get(keyId(t.value)) : undefined;
        if (needed !== undefined) row.level = Math.max(row.level, visit(needed) + 1);
      }
      path.pop();
      done.add(row);
      return row.level;
    };
    for (const row of e.rows) visit(row);
  }
}

function countLeaves(key: KeyValue): number {
  return key.values.reduce((n, v) => n + (isKeyValue(v) ? countLeaves(v) : 1), 0);
}

/** A value written as text in `@renamedFrom`, as the file would hold it for this field. */
function typedText(field: MetaField, text: string): unknown {
  switch (field.subType) {
    case FIELD_SUBTYPE_INT:
    case FIELD_SUBTYPE_LONG:
    case FIELD_SUBTYPE_CURRENCY: return /^-?\d+$/.test(text) ? BigInt(text) : text;
    case FIELD_SUBTYPE_DOUBLE:
    case FIELD_SUBTYPE_FLOAT: return Number(text);
    case FIELD_SUBTYPE_BOOLEAN: return text === "true" ? true : text === "false" ? false : text;
    default: return text;
  }
}

/** Every row a row points at, through any depth, with the name of the reference it starts at. */
export function* rowTargets(row: PlannedRow): Generator<{ name: string; value: KeyValue; direct?: RowsReference }> {
  const seen = new Set<RowsReference>();
  for (const g of row.given.values()) {
    if (g.kind !== "reference" || g.target === null || seen.has(g.reference)) continue;
    seen.add(g.reference);
    let first = true;
    for (const value of keyTargets(g.target)) {
      yield { name: g.reference.name, value, ...(first ? { direct: g.reference } : {}) };
      first = false;
    }
  }
}
