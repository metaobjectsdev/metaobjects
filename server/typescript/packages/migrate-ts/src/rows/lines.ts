// The line a message gives to paste into a rows file.

import type { RecordValue, RowsFile } from "./types.js";

/** Text YAML reads back as the same text without quotes, inside `{ … }`. */
const PLAIN = /^[A-Za-z_][A-Za-z0-9_.\-/ ]*$/;
const NOT_TEXT = /^(true|false|null|yes|no|on|off|y|n|~)$/i;

function yamlValue(value: RecordValue): string {
  if (typeof value === "string") {
    return PLAIN.test(value) && !NOT_TEXT.test(value) && value.trim() === value ? value : JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(yamlValue).join(", ")}]`;
  if (value !== null && typeof value === "object") return yamlMap(value);
  return String(value);
}

function yamlMap(map: Record<string, RecordValue>): string {
  return `{ ${Object.entries(map).map(([k, v]) => `${yamlValue(k)}: ${yamlValue(v)}`).join(", ")} }`;
}

/** A part named `address.city` is written inside `address`. */
function nested(key: Record<string, RecordValue>): Record<string, RecordValue> {
  const out: Record<string, RecordValue> = {};
  for (const [name, value] of Object.entries(key)) {
    const dot = name.indexOf(".");
    if (dot < 0) { out[name] = value; continue; }
    const holder = name.slice(0, dot);
    out[holder] = { ...(out[holder] as Record<string, RecordValue> | undefined), [name.slice(dot + 1)]: value };
  }
  return out;
}

/** `To delete it everywhere, add under delete:` and the line. */
export function deleteAdvice(key: Record<string, RecordValue>, format: RowsFile["format"]): string {
  const map = nested(key);
  return `To delete it everywhere, add under delete:\n    ${format === "json" ? JSON.stringify(map) : `- ${yamlMap(map)}`}`;
}
