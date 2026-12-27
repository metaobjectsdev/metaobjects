import { InjectionToken, type Provider } from "@angular/core";
import {
  formatFieldValue, joinBaseUrl, lookupWordOverride, resolveDraw, scopeOpen,
  type AnyWordsTable, type DrawContext, type DrawRenderer, type EntityFetcher,
  type FormatFieldValueOptions, type OpenFn, type OpensMap, type PartState,
  type ScopedOpen, type ScreenDraw, type ScreenModelSpec, type ScreensConfig,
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

export type ResolvedRecordValue =
  | { readonly kind: "custom"; readonly value: unknown; readonly text: string }
  | { readonly kind: "link"; readonly text: string; readonly href: string; readonly internal: boolean }
  | { readonly kind: "text"; readonly text: string };

/** Draw one value on `"record"`: `draw` override first, else `formatFieldValue`. */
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
