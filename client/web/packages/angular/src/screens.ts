import { InjectionToken, type Provider } from "@angular/core";
import {
  formatFieldValue, joinBaseUrl, lookupWordOverride, resolveDraw, scopeOpen,
  type AnyWordsTable, type DrawContext, type DrawRenderer, type EntityFetcher,
  type FormatFieldValueOptions, type OpenFn, type OpensMap, type PartState,
  type ReferenceTargetSpec, type ScopedOpen, type ScreenDraw, type ScreenModelSpec,
  type ScreensConfig,
} from "@metaobjectsdev/runtime-web";
import { provideEntityFetcher } from "./entity-fetcher.token.js";

/** Angular DI token for the shared `defineScreens(...)` configuration. */
export const ScreensToken = new InjectionToken<ScreensConfig<any>>("metaobjects.Screens");

/** Provide `defineScreens(...)` and its bound `EntityFetcherToken` to Angular DI. */
export function provideScreens<M extends ScreenModelSpec = ScreenModelSpec>(screens: ScreensConfig<M>): Provider[] {
  return [
    { provide: ScreensToken, useValue: screens },
    provideEntityFetcher({ fetcher: screens.fetcher, baseUrl: screens.baseUrl }),
  ];
}

/** Resolve an entity-relative fetcher from `screens` (binding `baseUrl`), else `fallback`. */
export function resolveAngularFetcher(screens?: ScreensConfig<any>, fallback?: EntityFetcher): EntityFetcher | undefined {
  if (screens?.fetcher === undefined) return fallback;
  const { fetcher, baseUrl } = screens;
  return (<T,>(path: string, init?: RequestInit) => fetcher<T>(joinBaseUrl(baseUrl, path), init)) as EntityFetcher;
}

/** Narrow `screens.open` to places declared under `from` (mirrors React's `useOpen`). */
export function scopeAngularOpen<
  P extends string,
  Opens extends OpensMap<P>,
  From extends P,
  ValuesMap extends Partial<Record<string, Readonly<Record<string, unknown>>>> = Record<string, Readonly<Record<string, unknown>>>,
>(screens: ScreensConfig<any>, from: From): ScopedOpen<P, Opens, From, ValuesMap> {
  if (!screens.open) throw new Error("scopeAngularOpen() requires `open` to be configured in defineScreens().");
  return scopeOpen<P, Opens, From, ValuesMap>(screens.open as unknown as OpenFn<P, ValuesMap>, from);
}

/** Metadata descriptor for a record field (including recursive nested/repeated value objects). */
export interface RecordFieldDescriptor {
  readonly key: string;
  readonly field: string;
  /** The field's name in a word key, when its JSON name in `field` differs. */
  readonly wordName?: string | undefined;
  readonly label: string;
  readonly view: string;
  readonly currency?: { readonly currency: string; readonly locale: string } | undefined;
  readonly reference?: ReferenceTargetSpec | undefined;
  readonly link?: boolean | undefined;
  readonly isArray?: boolean | undefined;
  readonly nested?: readonly RecordFieldDescriptor[] | undefined;
}

export interface ResolvedRecordNestedField {
  readonly key: string;
  readonly label: string;
  readonly value: ResolvedRecordValue;
}

export type ResolvedRecordValue =
  | { readonly kind: "custom"; readonly value: unknown; readonly text: string }
  | { readonly kind: "link"; readonly text: string; readonly href: string; readonly internal: boolean }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "nested"; readonly fields: readonly ResolvedRecordNestedField[]; readonly text: string }
  | { readonly kind: "nestedList"; readonly items: readonly (readonly ResolvedRecordNestedField[])[]; readonly text: string };

/** Draw one scalar value on `"record"`: `draw` override first, else `formatFieldValue`. */
export function resolveRecordFieldValue(
  draw: ScreenDraw<string, DrawRenderer<any, unknown>> | undefined,
  viewKind: string,
  value: unknown,
  context: Omit<DrawContext, "surface" | "view">,
  options?: FormatFieldValueOptions,
): ResolvedRecordValue {
  const custom = resolveDraw(draw, viewKind, "record");
  if (custom !== undefined) {
    const out = custom(value, { ...context, surface: "record", view: viewKind });
    return { kind: "custom", value: out, text: out == null ? "" : String(out) };
  }
  const f = formatFieldValue(viewKind, value, options);
  return f.kind === "link" ? { kind: "link", text: f.text, href: f.href, internal: f.internal === true } : { kind: "text", text: f.text };
}

/**
 * Draw a record field value, recursively expanding single and repeated value objects
 * (`field.object @objectRef`) when no `draw` entry claims the object field's view on `"record"`.
 * Mirrors React's `recordValueExpr` / `MAX_RECORD_VO_DEPTH`.
 */
export function resolveNestedRecordValue(
  draw: ScreenDraw<string, DrawRenderer<any, unknown>> | undefined,
  desc: RecordFieldDescriptor,
  value: unknown,
  fieldPath: string,
  record: Readonly<Record<string, unknown>>,
): ResolvedRecordValue {
  const custom = resolveDraw(draw, desc.view, "record");
  if (custom !== undefined) {
    const out = custom(value, { surface: "record", field: fieldPath, view: desc.view, record });
    return { kind: "custom", value: out, text: out == null ? "" : String(out) };
  }
  if (desc.nested !== undefined && desc.nested.length > 0) {
    if (desc.isArray === true) {
      if (!Array.isArray(value)) return { kind: "text", text: "" };
      const items: ResolvedRecordNestedField[][] = value.map((item, idx) => {
        if (item == null || typeof item !== "object") return [];
        const obj = item as Record<string, unknown>;
        return desc.nested!.map((sub) => ({
          key: sub.key,
          label: sub.label,
          value: resolveNestedRecordValue(draw, sub, obj[sub.field], `${fieldPath}.${idx}.${sub.field}`, record),
        }));
      });
      const text = items.map((item) => item.map((f) => `${f.label}: ${f.value.text}`).join(", ")).join("; ");
      return { kind: "nestedList", items, text };
    }
    if (value == null || typeof value !== "object") return { kind: "text", text: "" };
    const obj = value as Record<string, unknown>;
    const fields: ResolvedRecordNestedField[] = desc.nested.map((sub) => ({
      key: sub.key,
      label: sub.label,
      value: resolveNestedRecordValue(draw, sub, obj[sub.field], `${fieldPath}.${sub.field}`, record),
    }));
    const text = fields.map((f) => `${f.label}: ${f.value.text}`).join(", ");
    return { kind: "nested", fields, text };
  }
  return resolveRecordFieldValue(draw, desc.view, value, { field: fieldPath, record }, desc.currency);
}

export type ResolvedGridCell =
  | { readonly kind: "custom"; readonly value: unknown; readonly text: string }
  | { readonly kind: "badge"; readonly text: string }
  | { readonly kind: "link"; readonly text: string; readonly href: string; readonly internal: boolean }
  | { readonly kind: "text"; readonly text: string };

export interface GridCellFormatMeta {
  readonly view?: string | undefined;
  readonly renderer?: string | undefined;
  readonly currency?: string | undefined;
  readonly locale?: string | undefined;
}

/**
 * Draw one grid cell on `"grid"` (falling back to `"cell"` via `resolveDraw`):
 * `draw` override first (renderer then view), else badge / built-in `formatFieldValue`
 * (including JSON text fallback for value objects and internal/external hotlinks).
 */
export function resolveGridCellValue(
  draw: ScreenDraw<string, DrawRenderer<any, unknown>> | undefined,
  colId: string,
  meta: GridCellFormatMeta | undefined,
  value: unknown,
  record: Readonly<Record<string, unknown>>,
  linked = false,
): ResolvedGridCell {
  const custom = resolveDraw(draw, meta?.renderer, "grid") ?? resolveDraw(draw, meta?.view, "grid");
  if (custom !== undefined) {
    const out = custom(value, { surface: "grid", field: colId, view: meta?.view, record });
    return { kind: "custom", value: out, text: out == null ? "" : String(out) };
  }
  if (meta?.renderer === "badge" && !linked) {
    return { kind: "badge", text: value == null ? "" : String(value) };
  }
  const f = formatFieldValue(
    meta?.view ?? "text",
    value,
    meta?.currency !== undefined ? { currency: meta.currency, locale: meta.locale } : undefined,
  );
  // A linked cell renders text only so an address view does not put a link inside a link.
  if (linked && meta?.view === "hotlink") return { kind: "text", text: f.text };
  return f.kind === "link"
    ? { kind: "link", text: f.text, href: f.href, internal: f.internal === true }
    : { kind: "text", text: f.text };
}

export interface PartStateNotice {
  readonly status: "reading" | "gone" | "refused" | "failed";
  readonly tone: "info" | "warning" | "error";
  readonly message: string;
  readonly reason?: string | undefined;
}

/** Map a non-ready `PartState` to tone and `words`-resolved message (matches React `RecordStateNotice`). */
export function resolvePartNotice(
  state: Exclude<PartState<any>, { status: "ready" }>,
  entity: string,
  group = "view",
  words?: AnyWordsTable,
): PartStateNotice {
  if (state.status === "reading") return { status: "reading", tone: "info", message: lookupWordOverride(words, `${entity}.${group}.loading`) ?? "Loading…" };
  if (state.status === "gone") return { status: "gone", tone: "warning", message: lookupWordOverride(words, `${entity}.${group}.gone`) ?? state.message ?? "Not found." };
  if (state.status === "refused") {
    const fallback = state.reason === "unauthenticated" ? "Sign in required." : "You do not have permission to view this.";
    const byCode = state.code !== undefined ? lookupWordOverride(words, `${entity}.${group}.${state.code}`) : undefined;
    return { status: "refused", tone: "error", message: byCode ?? lookupWordOverride(words, `${entity}.${group}.refused`) ?? fallback, reason: state.reason };
  }
  return { status: "failed", tone: "error", message: lookupWordOverride(words, `${entity}.${group}.failed`) ?? (state.message || "Could not load.") };
}
