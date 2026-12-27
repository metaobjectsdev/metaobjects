import type { CellContext } from "@tanstack/react-table";
import type { ReactNode } from "react";
import { formatFieldValue, type ImageUploadAdapter } from "@metaobjectsdev/runtime-web";

export type CellRenderer = (ctx: CellContext<any, any>) => ReactNode;

function renderFormatted(viewKind: string, value: unknown, options?: { currency?: string; locale?: string }): ReactNode {
  const formatted = formatFieldValue(viewKind, value, options);
  if (formatted.kind === "link") {
    if (formatted.internal) return <a href={formatted.href}>{formatted.text}</a>;
    return (
      <a href={formatted.href} rel="noreferrer noopener" target="_blank">
        {formatted.text}
      </a>
    );
  }
  return formatted.text;
}

/**
 * Default cell renderers keyed by field `view` subtype.
 * Apps override per-key via <CellRendererProvider>.
 */
export const defaultCellRenderers: Record<string, CellRenderer> = {
  text:     (ctx) => renderFormatted("text", ctx.getValue()),
  textarea: (ctx) => renderFormatted("textarea", ctx.getValue()),
  number:   (ctx) => renderFormatted("number", ctx.getValue()),
  date:     (ctx) => renderFormatted("date", ctx.getValue()),
  // #355 — keyed by REGISTERED view subtype. `checkbox` is the registered subtype for a
  // boolean-valued view; this renderer previously sat under `boolean`, which no subtype
  // produces, so it was unreachable and a checkbox column rendered a raw true/false.
  checkbox: (ctx) => renderFormatted("checkbox", ctx.getValue()),
  // `view.month` is registered as "Month picker / month display", and rendered the raw
  // stored string. Parsed field-wise in `formatFieldValue` to avoid UTC-midnight shift.
  month:    (ctx) => renderFormatted("month", ctx.getValue()),
  // `view.hotlink` validates the URL scheme in `formatFieldValue` (http/https/mailto only).
  hotlink:  (ctx) => renderFormatted("hotlink", ctx.getValue()),
  currency: (ctx) => {
    const meta = (ctx.column.columnDef.meta ?? {}) as { currency?: string; locale?: string };
    return renderFormatted("currency", ctx.getValue(), meta);
  },
  dropdown: (ctx) => renderFormatted("dropdown", ctx.getValue()),
  // Same rendering as `dropdown` — a selection control's cell is its chosen value.
  radio:    (ctx) => renderFormatted("radio", ctx.getValue()),
  password: (ctx) => renderFormatted("password", ctx.getValue()),
  // Not a view: the renderer name a generated grid gives an enum column (`meta.renderer`).
  badge:    (ctx) => {
    const text = formatFieldValue("text", ctx.getValue()).text;
    if (text === "") return "";
    return (
      <span className="metaobjects-badge" data-value={text}>
        {text}
      </span>
    );
  },
};

/** Presentation knobs for {@link imageCell}. Both have defaults; neither is metadata —
 *  a column's `meta` carries only view/sortable/width/renderer, so `view.image`'s
 *  @aspectRatio / @maxEdge do not reach the grid. */
export interface ImageCellOptions {
  /** Rendered edge length in px (square thumbnail). Default 32. */
  size?: number;
  /** Alt text. Defaults to "" — the row around the cell already carries the meaning,
   *  and announcing an opaque storage key is worse than announcing nothing. */
  alt?: string;
}

/**
 * Cell renderer for a `view.image` column, closed over the app's upload/serve adapter.
 *
 * A FACTORY rather than a `defaultCellRenderers` key, and deliberately: the field stores
 * an opaque storage key, so turning it into a `src` requires `ImageUploadAdapter.imageUrl`
 * — and the adapter's React context lives in `@metaobjectsdev/react`, which declares
 * `react-hook-form` and `@hookform/resolvers` as REQUIRED peers. A dependency edge from
 * this package would make every grid-only consumer responsible for a form stack it never
 * uses, and `peerDependencies` are declared per PACKAGE, so no subpath or export-map change
 * reaches that. The app supplies the adapter instead:
 *
 *     <CellRendererProvider value={{ image: imageCell(adapter) }}>
 *
 * Only the adapter's TYPE is imported here, from a package this one already depends on, so
 * the helper costs nothing at install or bundle time.
 */
export function imageCell(adapter: ImageUploadAdapter, opts: ImageCellOptions = {}): CellRenderer {
  const size = opts.size ?? 32;
  const alt = opts.alt ?? "";
  return (ctx) => {
    const v = ctx.getValue();
    const key = v == null ? "" : String(v);
    if (key === "") return "";
    let src: string;
    try {
      src = adapter.imageUrl(key);
    } catch {
      // An adapter that cannot resolve the key: render the key as the text it is, the
      // same fall-back `hotlink` makes for a value that is not a URL. There is no
      // harmless empty-src alternative — an <img src=""> resolves to the PAGE url and
      // re-requests it.
      return key;
    }
    return (
      <img
        src={src}
        alt={alt}
        width={size}
        height={size}
        loading="lazy"
        style={{ objectFit: "cover" }}
      />
    );
  };
}
