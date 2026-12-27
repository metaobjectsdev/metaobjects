// The line a message gives to paste into a rows file.

import type { RecordValue, RowsFile } from "./types.js";

/** Text YAML reads back as the same text without quotes, inside `{ … }`. */
const PLAIN = /^[A-Za-z_][A-Za-z0-9_.\-/ ]*$/;
const NOT_TEXT = /^(true|false|null|yes|no|on|off|y|n|~)$/i;

/** A record value, or a whole number too large for the record to hold as a number. */
export type LineValue = RecordValue | bigint | { [name: string]: LineValue };

function yamlValue(value: LineValue): string {
  if (typeof value === "string") {
    return PLAIN.test(value) && !NOT_TEXT.test(value) && value.trim() === value ? value : JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(yamlValue).join(", ")}]`;
  if (value !== null && typeof value === "object") return yamlMap(value);
  return String(value);
}

function yamlMap(map: Record<string, LineValue>): string {
  return `{ ${Object.entries(map).map(([k, v]) => `${yamlValue(k)}: ${yamlValue(v)}`).join(", ")} }`;
}

function jsonValue(value: LineValue): string {
  if (typeof value === "bigint") return String(value);
  if (value === null || typeof value !== "object" || Array.isArray(value)) return JSON.stringify(value);
  return `{${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}:${jsonValue(v)}`).join(",")}}`;
}

/** A part named `address.city` is written inside `address`. */
function nested(key: Record<string, LineValue>): Record<string, LineValue> {
  const out: Record<string, LineValue> = {};
  for (const [name, value] of Object.entries(key)) {
    const dot = name.indexOf(".");
    if (dot < 0) { out[name] = value; continue; }
    const holder = name.slice(0, dot);
    out[holder] = { ...(out[holder] as Record<string, LineValue> | undefined), [name.slice(dot + 1)]: value };
  }
  return out;
}

export const APPEND_ONLY_ROW_STAYS = "Its table is append-only, so the row stays there. Put it back in the file.";

/** `To delete it everywhere, add under delete:` and the line. */
export function deleteAdvice(key: Record<string, LineValue>, format: RowsFile["format"]): string {
  const map = nested(key);
  return `To delete it everywhere, add under delete:\n    ${format === "json" ? jsonValue(map) : `- ${yamlMap(map)}`}`;
}
