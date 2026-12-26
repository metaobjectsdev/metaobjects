// The text of an `<input type="datetime-local">` and the wire value of a `field.timestamp`.
// An instant is shown in the browser's local time and sent in UTC with a trailing `Z`.
// A `@localTime` wall clock is shown and sent as written, with no zone.

const TIMESTAMP_PARTS =
  /^(\d{4}-\d{2}-\d{2})(?:[Tt ](\d{2}:\d{2})(?::(\d{2}(?:\.\d+)?))?([Zz]|[+-]\d{2}(?::?\d{2})?)?)?$/;

function wireText(value: unknown): string | undefined {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  return typeof value === "string" ? value : undefined;
}

/** The instant a wire value names. A value with no zone is UTC, as the server reads it. */
function instantOf(parts: RegExpExecArray): Date | undefined {
  const [, date, minute = "00:00", second = "00", zone = "Z"] = parts;
  const offset = zone.length === 1 ? "Z" : `${zone.slice(0, 3)}:${zone.slice(3).replace(":", "") || "00"}`;
  const [whole, fraction = ""] = second.split(".");
  const time = new Date(`${date}T${minute}:${whole}.${fraction.slice(0, 3).padEnd(3, "0")}${offset}`);
  return Number.isNaN(time.getTime()) ? undefined : time;
}

function localMinute(time: Date): string {
  const pad = (n: number, width = 2): string => String(n).padStart(width, "0");
  const date = `${pad(time.getFullYear(), 4)}-${pad(time.getMonth() + 1)}-${pad(time.getDate())}`;
  return `${date}T${pad(time.getHours())}:${pad(time.getMinutes())}`;
}

/** What a `datetime-local` input shows for a timestamp value, to the minute; `""` for no value. */
export function timestampInputValue(value: unknown, localTime: boolean): string {
  const parts = TIMESTAMP_PARTS.exec(wireText(value) ?? "");
  if (parts === null) return "";
  if (localTime) return `${parts[1]}T${parts[2] ?? "00:00"}`;
  const time = instantOf(parts);
  return time === undefined ? "" : localMinute(time);
}

/**
 * The wire value of what a `datetime-local` input holds. `original` is the value the input was
 * filled from: an input that still shows it returns it unchanged, and an edit keeps its seconds
 * and fraction, which the input does not show.
 */
export function timestampWireValue(input: string, original: unknown, localTime: boolean): string {
  const parts = TIMESTAMP_PARTS.exec(input);
  if (parts === null) return input;
  const minute = `${parts[1]}T${parts[2] ?? "00:00"}`;
  const previous = wireText(original);
  const before = TIMESTAMP_PARTS.exec(previous ?? "");
  if (previous !== undefined && parts[3] === undefined && minute === timestampInputValue(previous, localTime)) {
    return previous;
  }
  const seconds = parts[3] ?? before?.[3] ?? "00";
  if (localTime) return `${minute}:${seconds}`;
  let time = new Date(minute);
  if (Number.isNaN(time.getTime())) return input;
  // A wall time the clocks pass twice keeps the side of the change the original was on.
  const was = before === null ? undefined : instantOf(before);
  if (was !== undefined) {
    const other = new Date(time.getTime() + (was.getTimezoneOffset() - time.getTimezoneOffset()) * 60_000);
    if (localMinute(other) === minute) time = other;
  }
  return `${time.toISOString().slice(0, 16)}:${seconds}Z`;
}
