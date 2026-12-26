// Shared plain value formatter for built-in view subtypes across grid cells and
// record views. Keeps `@metaobjectsdev/runtime-web` free of React imports by returning
// a small tagged value (`text` or `link`) that React/TanStack wrap in an anchor when needed.

import { formatCurrency } from "./currency.js";

/** Options controlling built-in value formatting (currency code & locale). */
export interface FormatFieldValueOptions {
  readonly currency?: string | undefined;
  readonly locale?: string | undefined;
}

/** Result of formatting a field value without framework elements. */
export type FormattedFieldValue =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "link";
      readonly href: string;
      readonly text: string;
      /** The address is inside this application, so it opens in the same tab. */
      readonly internal?: true | undefined;
    };

const PROBE_ORIGIN = "http://metaobjects.invalid";

/** `/x`, `./x`, `../x`, `?x` and `#x` — never `//host` or a spelling a browser reads as one. */
function isRelativeAddress(s: string): boolean {
  if (!/^(\/|\.\.?\/|\?|#)/.test(s)) return false;
  try {
    return new URL(s, PROBE_ORIGIN).origin === PROBE_ORIGIN;
  } catch {
    return false;
  }
}

/**
 * Format a field value using the built-in view rules shared by generated grids and records.
 *
 * - `password`: masked dots (`"•••••"`).
 * - Arrays (`Array.isArray(value)`): JSON-serialized so scalar formatters (`checkbox`,
 *   `currency`, `date`) never misread an array as a single truthy/numeric value.
 * - `checkbox`: `"Yes"` / `"No"` (matching the grid's truthiness rule).
 * - `currency`: formatted via {@link formatCurrency}, or `""` when null/non-finite.
 * - `date`: ISO date-only strings (`YYYY-MM-DD`) parsed field-wise to avoid west-of-UTC
 *   previous-day shifts; full timestamps parsed with `new Date`.
 * - `month`: `YYYY-MM` parsed field-wise to avoid UTC-midnight previous-month shifts.
 * - `hotlink`: `http:`, `https:`, and `mailto:` URLs return `{ kind: "link" }`, and so does an
 *   address relative to this application (`/orders/7`), marked `internal`; any other scheme or
 *   non-address returns plain text.
 * - All other views (including app-owned views with no custom `draw`): `""` for
 *   null/undefined, JSON for plain objects, else `String(value)`.
 */
export function formatFieldValue(
  viewKind: string,
  value: unknown,
  options?: FormatFieldValueOptions,
): FormattedFieldValue {
  if (viewKind === "password") return { kind: "text", text: "•••••" };
  if (Array.isArray(value)) return { kind: "text", text: JSON.stringify(value) };

  if (viewKind === "checkbox") {
    return { kind: "text", text: value ? "Yes" : "No" };
  }
  if (viewKind === "currency") {
    if (value == null || !Number.isFinite(Number(value))) {
      return { kind: "text", text: "" };
    }
    try {
      return { kind: "text", text: formatCurrency(Number(value), options?.currency, options?.locale) };
    } catch {
      return { kind: "text", text: String(value) };
    }
  }
  if (viewKind === "date") {
    if (value == null || value === "") return { kind: "text", text: "" };
    const s = String(value);
    const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    const d = dateOnly
      ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
      : new Date(s);
    return { kind: "text", text: Number.isNaN(d.getTime()) ? s : d.toLocaleDateString() };
  }
  if (viewKind === "month") {
    if (value == null || value === "") return { kind: "text", text: "" };
    const s = String(value);
    const m = /^(\d{4})-(\d{2})/.exec(s);
    const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, 1) : new Date(s);
    return {
      kind: "text",
      text: Number.isNaN(d.getTime())
        ? s
        : d.toLocaleDateString(undefined, { year: "numeric", month: "long" }),
    };
  }
  if (viewKind === "hotlink") {
    const s = value == null ? "" : String(value);
    if (s === "") return { kind: "text", text: "" };
    if (isRelativeAddress(s)) return { kind: "link", href: s, text: s, internal: true };
    try {
      const scheme = new URL(s).protocol;
      if (scheme === "http:" || scheme === "https:" || scheme === "mailto:") {
        return { kind: "link", href: s, text: s };
      }
    } catch {
      // Not an absolute URL — render as plain text.
    }
    return { kind: "text", text: s };
  }
  if (value == null) return { kind: "text", text: "" };
  if (typeof value === "object") return { kind: "text", text: JSON.stringify(value) };
  return { kind: "text", text: String(value) };
}
