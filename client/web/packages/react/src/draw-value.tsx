// Record-surface value drawing — checks `draw` by view type on `"record"`, else keeps
// the default record drawing (matching the built-in view semantics and falling back to
// text for any app-owned view with no `"record"` drawing).

import type { ReactNode } from "react";
import {
  formatCurrency,
  resolveDraw,
  type DrawContext,
  type DrawRenderer,
  type ScreenDraw,
} from "@metaobjectsdev/runtime-web";

export interface RecordFieldValueOptions {
  readonly currency?: string | undefined;
  readonly locale?: string | undefined;
}

/**
 * Draw one value on a record screen:
 *   1. If `draw` supplies a renderer for `viewKind` on the `"record"` surface, call it.
 *   2. Otherwise apply the default built-in view drawing (checkbox -> Yes/No, currency ->
 *      formatted amount, hotlink -> safe anchor, date -> locale date, object/array -> JSON,
 *      password -> masked).
 *   3. Any other view (including an app-owned `view.<name>` with no `"record"` drawing)
 *      falls back to the value as text.
 */
export function renderRecordFieldValue(
  draw: ScreenDraw<string, DrawRenderer<any, ReactNode>> | undefined,
  viewKind: string,
  value: unknown,
  context: Omit<DrawContext, "surface" | "view">,
  options?: RecordFieldValueOptions,
): ReactNode {
  const custom = resolveDraw(draw, viewKind, "record");
  if (custom !== undefined) {
    return custom(value, { ...context, surface: "record", view: viewKind });
  }
  if (viewKind === "password") return "•••••";
  if (value === null || value === undefined) return "";
  if (viewKind === "checkbox") return value ? "Yes" : "No";
  if (viewKind === "currency" && Number.isFinite(Number(value))) {
    try {
      return formatCurrency(Number(value), options?.currency, options?.locale);
    } catch {
      return String(value);
    }
  }
  if (viewKind === "date") {
    const s = String(value);
    if (s === "") return "";
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? s : d.toLocaleDateString();
  }
  if (viewKind === "month") {
    const s = String(value);
    if (s === "") return "";
    const m = /^(\d{4})-(\d{2})/.exec(s);
    const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, 1) : new Date(s);
    return Number.isNaN(d.getTime())
      ? s
      : d.toLocaleDateString(undefined, { year: "numeric", month: "long" });
  }
  if (viewKind === "hotlink") {
    const s = String(value);
    if (s === "") return "";
    try {
      const scheme = new URL(s).protocol;
      if (scheme === "http:" || scheme === "https:" || scheme === "mailto:") {
        return (
          <a href={s} rel="noreferrer noopener" target="_blank">
            {s}
          </a>
        );
      }
    } catch {
      // Not an absolute URL — render as plain text.
    }
    return s;
  }
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}
