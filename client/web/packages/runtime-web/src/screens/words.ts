// Typed wording (`words`) and lookup with model defaults and second-language tables (§7.1).
//
// Key forms:
//   - `<Object>.<group>.title|description|empty`
//   - `<Object>.<field>.label|hint|placeholder`
//   - `<Object>.<field>.<enum value>`
//   - `<Object>.<action>.label|confirm|done|pending|<error code>`
//
// A value is either plain text or a function of the record. Defaults come from the node's
// `@title` / `@description` in the loaded model, falling back to the name in words. A
// second language is a second `words` table.

import { DOC_ATTR_DESCRIPTION, DOC_ATTR_TITLE } from "@metaobjectsdev/metadata/constants";
import type { MetaModelRead, MetaRead } from "../meta-read.js";

/** Slots under a view group key (`<Object>.<group>.<slot>`). */
export type GroupWordSlot = "title" | "description" | "empty";

/** Slots under a field key (`<Object>.<field>.<slot>`). */
export type FieldWordSlot = "label" | "hint" | "placeholder";

/** Fixed slots under an action key (`<Object>.<action>.<slot>`). */
export type ActionWordSlot = "label" | "confirm" | "done" | "pending";

/** Generated word keys for an object's view group. */
export type GroupWordKey<Obj extends string, Group extends string> = `${Obj}.${Group}.${GroupWordSlot}`;

/** Generated word keys for an object's field. */
export type FieldWordKey<Obj extends string, Field extends string> = `${Obj}.${Field}.${FieldWordSlot}`;

/** Generated word keys for an enum field's values. */
export type EnumWordKey<Obj extends string, Field extends string, Val extends string> = `${Obj}.${Field}.${Val}`;

/** Generated word keys for an object's action (including declared error codes). */
export type ActionWordKey<
  Obj extends string,
  Action extends string,
  Err extends string = never,
> = `${Obj}.${Action}.${ActionWordSlot | Err}`;

/** One entry in a `words` table: either static text or a function of the record. */
export type WordValue<Rec = unknown> = string | ((record: Rec) => string);

type ObjectPrefix<K extends string> = K extends `${infer Obj}.${string}` ? Obj : never;

type HasExplicitKey<K extends string, M> =
  string extends keyof M ? false : K extends keyof M ? true : false;

/**
 * Word keys drawn where there is never a single record (written place titles, empty
 * states, list group slots, create headings/buttons, and column/field labels). These
 * entries accept plain text (`string`) only.
 */
export type RecordlessWordKey<K extends string = string> =
  string extends K
    ? never
    : K extends `${string}.${string}.${string}`
      ? K extends
          | `${string}.empty`
          | `${string}.list.${string}`
          | `${string}.create.${"title" | "description" | "label" | "confirm"}`
          | `${string}.label`
        ? K
        : never
      : K;

/**
 * Resolve the record type for key `K` from a per-key or per-object record map.
 * Resolves to `never` when `K` is drawn without a record, so `WordsTable` restricts
 * that key to plain `string`.
 */
export type WordRecordForKey<K extends string, RecordMap> =
  HasExplicitKey<K, RecordMap> extends true
    ? RecordMap[K & keyof RecordMap]
    : K extends RecordlessWordKey<K>
      ? never
      : HasExplicitKey<ObjectPrefix<K>, RecordMap> extends true
        ? RecordMap[ObjectPrefix<K> & keyof RecordMap]
        : string extends keyof RecordMap
          ? unknown
          : never;

/** Value type for key `K` in a {@link WordsTable}: plain `string` when no record exists, else `WordValue<Rec>`. */
export type WordValueForKey<K extends string, RecordMap> =
  [WordRecordForKey<K, RecordMap>] extends [never]
    ? string
    : WordValue<WordRecordForKey<K, RecordMap>>;

/**
 * A table of wording overrides keyed by generated word keys `K`.
 * Entries drawn with a record accept text or a typed record function; entries drawn
 * where there is no record accept plain text only.
 */
export type WordsTable<
  K extends string = string,
  RecordMap extends Record<string, unknown> = Record<string, unknown>,
> = {
  readonly [P in K]?: WordValueForKey<P, RecordMap> | undefined;
};

/** Options for {@link createWords}. */
export interface CreateWordsOptions<
  K extends string = string,
  RecordMap extends Record<string, unknown> = Record<string, unknown>,
> {
  /** Primary (default) words table. */
  readonly words?: WordsTable<K, RecordMap> | undefined;
  /** Fallback words table consulted when `words` (or the active locale table) omits a key. */
  readonly fallback?: WordsTable<K, RecordMap> | undefined;
  /** Additional language tables keyed by locale tag (e.g. `"fr"`, `"es"`). */
  readonly locales?: Readonly<Record<string, WordsTable<K, RecordMap>>> | undefined;
  /** Active locale tag selecting a table from `locales`. */
  readonly locale?: string | undefined;
  /** Optional loaded model used for `@title` / `@description` defaults. */
  readonly model?: MetaModelRead | undefined;
}

/** Callable word lookup with helpers to switch to another language table. */
export interface WordsLookup<
  K extends string = string,
  RecordMap extends Record<string, unknown> = Record<string, unknown>,
> {
  <T extends K>(key: T, record?: WordRecordForKey<T, RecordMap> | undefined): string;
  /** Return a lookup bound to another locale registered in `locales`. */
  forLocale(locale: string): WordsLookup<K, RecordMap>;
  /** Return a lookup that checks `table` first, falling back to this lookup's tables and model defaults. */
  withTable(table: WordsTable<K, RecordMap>): WordsLookup<K, RecordMap>;
}

const ALREADY_PLURAL_EXCLUDED = new Set(["s", "u", "i", "a"]);

/** Turn a camelCase, PascalCase, or snake_case identifier into human words. */
export function humanizeWord(name: string): string {
  const spaced = name
    .replace(/[_-]+/g, " ")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim();
  if (!spaced) return "";
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function pluralizeDisplay(phrase: string): string {
  if (!phrase) return phrase;
  const parts = phrase.split(" ");
  const last = parts[parts.length - 1]!;
  if (/s$/i.test(last) && last.length >= 2 && !ALREADY_PLURAL_EXCLUDED.has(last[last.length - 2]!.toLowerCase())) {
    return phrase;
  }
  let plural: string;
  if (/(s|x|z|ch|sh)$/i.test(last)) plural = `${last}es`;
  else if (/[^aeiou]y$/i.test(last)) plural = `${last.slice(0, -1)}ies`;
  else plural = `${last}s`;
  parts[parts.length - 1] = plural;
  return parts.join(" ");
}

function stringAttr(reader: { attr(name: string): unknown } | undefined, name: string): string | undefined {
  if (!reader) return undefined;
  const v = reader.attr(name);
  return typeof v === "string" && v !== "" ? v : undefined;
}

function recordDisplayChoice(record: unknown): string | undefined {
  if (typeof record !== "object" || record === null) return undefined;
  const rec = record as Record<string, unknown>;
  for (const field of ["title", "name", "label", "email", "code", "id"]) {
    const v = rec[field];
    if (typeof v === "string" && v !== "") return v;
    if (typeof v === "number") return String(v);
  }
  return undefined;
}

function resolveFromTable(
  table: Readonly<Record<string, WordValue<unknown> | undefined>> | undefined,
  key: string,
  record: unknown,
): string | undefined {
  if (!table) return undefined;
  const entry = table[key];
  if (entry === undefined) return undefined;
  if (typeof entry === "function") {
    return record === undefined ? undefined : entry(record);
  }
  return entry;
}

function defaultWord(key: string, record: unknown, model: MetaModelRead | undefined): string {
  const parts = key.split(".");
  if (parts.length < 3) {
    const head = parts[0] ?? key;
    const obj = model?.object(head);
    const title = stringAttr(obj, DOC_ATTR_TITLE);
    if (parts[1] === "description") return stringAttr(obj, DOC_ATTR_DESCRIPTION) ?? "";
    return title ?? humanizeWord(head);
  }

  const objName = parts[0]!;
  const member = parts[1]!;
  const slot = parts.slice(2).join(".");
  const obj: MetaRead | undefined = model?.object(objName);
  const objLabel = stringAttr(obj, DOC_ATTR_TITLE) ?? humanizeWord(objName);

  // Field slots (`label`, `hint`, `placeholder`)
  if (slot === "label") {
    const field = obj?.fields().find((f) => f.name === member);
    const title = stringAttr(field, DOC_ATTR_TITLE) ?? stringAttr(field?.views()[0], DOC_ATTR_TITLE);
    return title ?? humanizeWord(member);
  }
  if (slot === "hint" || slot === "placeholder") {
    return "";
  }

  // Group slots (`title`, `description`, `empty`)
  if (slot === "title") {
    const layout = obj?.layouts().find((l) => l.name === member);
    const layoutTitle = stringAttr(layout, DOC_ATTR_TITLE);
    if (layoutTitle !== undefined) return layoutTitle;
    if (member === "list") return pluralizeDisplay(objLabel);
    if (member === "view") return objLabel;
    if (member === "create") return `New ${objLabel}`;
    if (member === "update") return `Edit ${objLabel}`;
    return humanizeWord(member);
  }
  if (slot === "description") {
    const layout = obj?.layouts().find((l) => l.name === member);
    return stringAttr(layout, DOC_ATTR_DESCRIPTION) ?? stringAttr(obj, DOC_ATTR_DESCRIPTION) ?? "";
  }
  if (slot === "empty") {
    return `No ${pluralizeDisplay(objLabel).toLowerCase()} found.`;
  }

  // Action slots (`confirm`, `done`, `pending`)
  if (slot === "confirm") {
    const choice = recordDisplayChoice(record);
    if (member === "delete") {
      return choice !== undefined ? `Delete ${choice}?` : `Delete this ${objLabel.toLowerCase()}?`;
    }
    const label = humanizeWord(member);
    return choice !== undefined ? `${label} ${choice}?` : `${label}?`;
  }
  if (slot === "done") return `${humanizeWord(member)} complete.`;
  if (slot === "pending") return `${humanizeWord(member)}…`;

  // Enum value (`<Object>.<field>.<enumValue>`) or action error code (`<Object>.<action>.<errorCode>`)
  return humanizeWord(slot);
}

/**
 * Create a typed word lookup with model defaults (`@title`, `@description`, else humanized
 * names) and optional second-language tables.
 */
export function createWords<
  K extends string = string,
  RecordMap extends Record<string, unknown> = Record<string, unknown>,
>(options: CreateWordsOptions<K, RecordMap> = {}): WordsLookup<K, RecordMap> {
  return layeredWords(options, []);
}

function layeredWords<K extends string, RecordMap extends Record<string, unknown>>(
  options: CreateWordsOptions<K, RecordMap>,
  overlays: ReadonlyArray<WordsTable<K, RecordMap>>,
): WordsLookup<K, RecordMap> {
  const localeTable = options.locale !== undefined ? options.locales?.[options.locale] : undefined;
  const tables: Array<Readonly<Record<string, WordValue<unknown> | undefined>> | undefined> = [
    ...(overlays as ReadonlyArray<Readonly<Record<string, WordValue<unknown> | undefined>>>),
    localeTable as Readonly<Record<string, WordValue<unknown> | undefined>> | undefined,
    options.words as Readonly<Record<string, WordValue<unknown> | undefined>> | undefined,
    options.fallback as Readonly<Record<string, WordValue<unknown> | undefined>> | undefined,
  ];

  const lookup = (<T extends K>(key: T, record?: WordRecordForKey<T, RecordMap> | undefined): string => {
    for (const table of tables) {
      const hit = resolveFromTable(table, key, record);
      if (hit !== undefined) return hit;
    }
    return defaultWord(key, record, options.model);
  }) as WordsLookup<K, RecordMap>;

  lookup.forLocale = (locale: string) => layeredWords({ ...options, locale }, overlays);

  lookup.withTable = (table: WordsTable<K, RecordMap>) => layeredWords(options, [table, ...overlays]);

  return lookup;
}
