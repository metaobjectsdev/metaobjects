// Logical-field <-> Drizzle-table-property mapping for TPH tables where sibling
// subtypes store the same logical field in different physical columns.

export interface SubtypeColumnMap {
  readonly fields?: Readonly<Record<string, string>>;
  readonly drop?: readonly string[];
}

export interface PolymorphicColumnMap {
  readonly discriminator: string;
  readonly fields?: Readonly<Record<string, string>>;
  readonly byValue: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly drop?: readonly string[];
}

export type ColumnMap = SubtypeColumnMap | PolymorphicColumnMap;

export function isPolymorphicColumnMap(map: ColumnMap): map is PolymorphicColumnMap {
  return "discriminator" in map;
}

/** Resolve a logical field name to its Drizzle table property key. */
export function tableKeyFor(field: string, map: ColumnMap | undefined): string {
  return map?.fields?.[field] ?? field;
}

/** Resolve a Drizzle table property key back to its wire JSON name (inverse of {@link tableKeyFor}). */
export function wireKeyFor(tableKey: string, map: ColumnMap | undefined): string {
  if (map?.fields === undefined) return tableKey;
  for (const [wire, tk] of Object.entries(map.fields)) {
    if (tk === tableKey) return wire;
  }
  return tableKey;
}

/** Rewrite a write payload's logical field keys to their Drizzle table property keys. */
export function toTableRow(
  values: Record<string, unknown>,
  map: ColumnMap | undefined,
): Record<string, unknown> {
  if (map?.fields === undefined) return values;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values)) out[map.fields[k] ?? k] = v;
  return out;
}

/** Rewrite a row read from the Drizzle table back to logical field names and drop disambiguated keys. */
export function fromTableRow(row: Record<string, unknown>, map: ColumnMap | undefined): Record<string, unknown>;
export function fromTableRow(row: unknown, map: ColumnMap | undefined): unknown;
export function fromTableRow(row: unknown, map: ColumnMap | undefined): unknown {
  if (map === undefined || row === null || typeof row !== "object") return row;
  const src = row as Record<string, unknown>;
  const out: Record<string, unknown> = { ...src };
  if (map.drop !== undefined) for (const k of map.drop) delete out[k];
  const poly = isPolymorphicColumnMap(map);
  const fields = poly ? map.byValue[String(src[map.discriminator])] : map.fields;
  const mapsToStrip = poly ? Object.values(map.byValue) : (fields === undefined ? [] : [fields]);
  const live = new Set(Object.values(fields ?? {}));
  for (const m of mapsToStrip) {
    for (const [logical, tableKey] of Object.entries(m)) {
      if (tableKey !== logical && (m === fields || !live.has(tableKey))) delete out[tableKey];
    }
  }
  if (fields !== undefined) {
    for (const [logical, tableKey] of Object.entries(fields)) {
      if (tableKey in src) out[logical] = src[tableKey];
    }
  }
  return out;
}
