// Record-surface value drawing — checks `draw` by view type on `"record"`, else delegates
// to the shared plain value formatter in `@metaobjectsdev/runtime-web`.

import type { ReactNode } from "react";
import {
  formatFieldValue,
  resolveDraw,
  type DrawContext,
  type DrawRenderer,
  type FormatFieldValueOptions,
  type ScreenDraw,
} from "@metaobjectsdev/runtime-web";

export type RecordFieldValueOptions = FormatFieldValueOptions;

/**
 * Draw one value on a record screen:
 *   1. If `draw` supplies a renderer for `viewKind` on the `"record"` surface, call it.
 *   2. Otherwise apply the shared built-in view formatter (`formatFieldValue`), falling
 *      back to the value as text for any app-owned `view.<name>` with no `"record"` drawing.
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
  const formatted = formatFieldValue(viewKind, value, options);
  if (formatted.kind === "link") {
    if (formatted.internal) {
      return <a href={formatted.href} onClick={(e) => e.stopPropagation()}>{formatted.text}</a>;
    }
    return (
      <a href={formatted.href} rel="noreferrer noopener" target="_blank" onClick={(e) => e.stopPropagation()}>
        {formatted.text}
      </a>
    );
  }
  return formatted.text;
}
