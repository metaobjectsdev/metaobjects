// Places, record keys, and target navigation (`open`, `open.href`, `webOpen`, `useOpen`).
//
// A place is a generated name (`today`, `Contact.list`, `Contact.create`), never a URL.
// `open(place, key?, values?)` is supplied once per target; `webOpen(...)` is the web
// implementation over a router-free `AddressAdapter`, giving every place an address and
// parsing every address back to its place.

import qs from "qs";
import { buildFilterQs } from "../filter-qs.js";

/** A primitive record key segment (string or integer/numeric id). */
export type KeyPrimitive = string | number;

/** A record key: one primitive value, or a composite key with several named fields. */
export type RecordKey = KeyPrimitive | Readonly<Record<string, KeyPrimitive>>;

/** The five kinds of place a target must know how to open (§7.7). */
export type PlaceKind = "list" | "record" | "create" | "update" | "page";

/** Reserved derived screen group names (§3.3, §6.1). */
export type DerivedPlaceAction = "list" | "view" | "create" | "update";

/**
 * A place name — either a derived `<Object>.<group>` place or a written hand-page name.
 * Parameterized by the generated union of place names `P` so an unknown object or page
 * name fails to compile.
 */
export type Place<P extends string = string> = P;

/** Helper for building derived `<Object>.<action>` place names. */
export type DerivedPlace<
  Objects extends string,
  Actions extends string = DerivedPlaceAction,
> = `${Objects}.${Actions}`;

/** How a place opens on the web: as a full page or as a panel over the current screen. */
export type OpenPresentation = "page" | "panel";

/** Move options orthogonal to the place's own values. */
export interface OpenOptions {
  /** Replace the current history entry instead of pushing a new one (e.g. after an action). */
  readonly replace?: boolean | undefined;
}

/** Extra values carried on a move (a list filter, pre-filled fields, or bound component params). */
export type PlaceValues = Readonly<Record<string, unknown>> & {
  readonly filter?: Readonly<Record<string, unknown>> | undefined;
  readonly replace?: boolean | undefined;
};

type ValuesForPlace<
  P extends string,
  ValuesMap extends Partial<Record<string, Readonly<Record<string, unknown>>>>,
> = P extends keyof ValuesMap
  ? ValuesMap[P] extends Readonly<Record<string, unknown>>
    ? ValuesMap[P] & { readonly filter?: Readonly<Record<string, unknown>> | undefined; readonly replace?: boolean | undefined }
    : PlaceValues
  : PlaceValues;

/**
 * Target navigation function: opens a place, and computes its address with `open.href`.
 * Generic over the allowed place union `P` and optional per-place value map `ValuesMap`.
 */
export interface OpenFn<
  P extends string = string,
  ValuesMap extends Partial<Record<string, Readonly<Record<string, unknown>>>> = Record<string, Readonly<Record<string, unknown>>>,
> {
  <T extends P>(place: T, key?: RecordKey | undefined, values?: ValuesForPlace<T, ValuesMap> | undefined, options?: OpenOptions | undefined): void;
  /** Returns the web/deep-link address for a place so links stay real links (`<a href>`). */
  href<T extends P>(place: T, key?: RecordKey | undefined, values?: ValuesForPlace<T, ValuesMap> | undefined): string;
  /** Whether the application has this place. Left out, every place is taken to exist. */
  has?(place: string): boolean;
}

/** Whether a button or link to `place` leads somewhere: there is an `open`, and it knows the place. */
export function opensPlace(open: OpenFn<any, any> | undefined, place: string): boolean {
  return open !== undefined && open.has?.(place) !== false;
}

/** Map from a place name to the union of places it is declared to open (`@opens`). */
export type OpensMap<P extends string = string> = Readonly<Partial<Record<P, P>>>;

/** The union of places that `From` is declared to open. */
export type AllowedOpens<P extends string, Opens extends OpensMap<P>, From extends P> =
  From extends keyof Opens ? Extract<Opens[From], P> : never;

/** An `open` function narrowed to only the places `From` is declared to open. */
export type ScopedOpen<
  P extends string,
  Opens extends OpensMap<P>,
  From extends P,
  ValuesMap extends Partial<Record<string, Readonly<Record<string, unknown>>>> = Record<string, Readonly<Record<string, unknown>>>,
> = OpenFn<AllowedOpens<P, Opens, From>, ValuesMap>;

/**
 * The type behind `useOpen('<place>')`: accepts a valid place `From` and returns an `open`
 * function that compiles ONLY for the places `From` is declared to open.
 */
export type UseOpenHook<
  P extends string,
  Opens extends OpensMap<P>,
  ValuesMap extends Partial<Record<string, Readonly<Record<string, unknown>>>> = Record<string, Readonly<Record<string, unknown>>>,
> = <From extends P>(from: From) => ScopedOpen<P, Opens, From, ValuesMap>;

/**
 * Narrow an app-wide `open` function to the places declared under `from` at type level.
 * At runtime this returns `open` unchanged; the guarantee is enforced by TypeScript.
 */
export function scopeOpen<
  P extends string,
  Opens extends OpensMap<P>,
  From extends P,
  ValuesMap extends Partial<Record<string, Readonly<Record<string, unknown>>>> = Record<string, Readonly<Record<string, unknown>>>,
>(
  open: OpenFn<P, ValuesMap>,
  _from: From,
): ScopedOpen<P, Opens, From, ValuesMap> {
  return open as unknown as ScopedOpen<P, Opens, From, ValuesMap>;
}

/** Parsed place information returned from an address. */
export interface ResolvedPlace<P extends string = string> {
  readonly place: P;
  readonly kind: PlaceKind;
  readonly presentation: OpenPresentation;
  readonly key?: RecordKey | undefined;
  readonly filter?: Readonly<Record<string, unknown>> | undefined;
  readonly values?: Readonly<Record<string, unknown>> | undefined;
}

/** Minimal router-free address adapter for the web target. */
export interface AddressAdapter {
  /** Current address: pathname plus optional `?query` and optional `#hash` (e.g. `"/orders/42?filter%5Bstatus%5D=open"`, `"/#/orders"`). */
  current(): string;
  /** Navigate to `address`, adding a history entry. */
  push(address: string): void;
  /** Navigate to `address`, replacing the current history entry. */
  replace(address: string): void;
  /** Subscribe to address changes (push, replace, Back/Forward). Returns an unsubscribe function. */
  subscribe?(listener: (address: string) => void): () => void;
  /** The link a browser follows to `address`, when it is not the address itself (`"#/orders"`). */
  href?(address: string): string;
  /** The address a link leads to: the reverse of `href`. */
  parse?(link: string): string;
}

/** In-memory `AddressAdapter` for tests, SSR, and non-browser targets. */
export interface MemoryAddressAdapter extends AddressAdapter {
  /** The entries up to the current one. */
  readonly history: readonly string[];
  back(): void;
  forward(): void;
}

/** Create an in-memory `AddressAdapter` starting at `initial` (default `"/"`). */
export function memoryAddress(initial = "/"): MemoryAddressAdapter {
  let stack: string[] = [normalizeAddress(initial)];
  let at = 0;
  const listeners = new Set<(address: string) => void>();
  const current = (): string => stack[at] ?? "/";
  const notify = (): void => {
    for (const fn of listeners) fn(current());
  };
  const move = (to: number): void => {
    if (to < 0 || to >= stack.length) return;
    at = to;
    notify();
  };
  return {
    get history() {
      return stack.slice(0, at + 1);
    },
    current,
    push(address: string) {
      stack = [...stack.slice(0, at + 1), normalizeAddress(address)];
      move(at + 1);
    },
    replace(address: string) {
      stack[at] = normalizeAddress(address);
      notify();
    },
    back: () => move(at - 1),
    forward: () => move(at + 1),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const browserListeners = new Set<() => void>();

/** Create a browser `AddressAdapter` backed by `window.location` and `window.history`. */
export function browserAddress(): AddressAdapter {
  const hasWindow = typeof window !== "undefined" && typeof window.history !== "undefined";
  if (!hasWindow) return memoryAddress("/");
  const current = (): string => `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const notify = (): void => {
    for (const fn of browserListeners) fn();
  };
  return {
    current,
    push(address: string) {
      window.history.pushState(null, "", normalizeAddress(address));
      notify();
    },
    replace(address: string) {
      window.history.replaceState(null, "", normalizeAddress(address));
      notify();
    },
    subscribe(listener) {
      const onChange = (): void => listener(current());
      browserListeners.add(onChange);
      window.addEventListener("popstate", onChange);
      return () => {
        browserListeners.delete(onChange);
        window.removeEventListener("popstate", onChange);
      };
    },
  };
}

/** Configuration for {@link webOpen}. */
export interface WebOpenOptions<P extends string = string> {
  /** How a record (`<Object>.view`) opens. Default `"page"`. */
  readonly record?: OpenPresentation | undefined;
  /** How a create form (`<Object>.create`) opens. Default `"page"`. */
  readonly create?: OpenPresentation | undefined;
  /** How an update form (`<Object>.update`) opens. Default matches `record`. */
  readonly update?: OpenPresentation | undefined;
  /** Router-free address adapter. Defaults to `browserAddress()`. */
  readonly address?: AddressAdapter | undefined;
  /** Optional leading path prefix (e.g. `"/admin"`). */
  readonly basePath?: string | undefined;
  /** Explicit path overrides per place (e.g. `{ today: "/", "Member.list": "/admin/people" }`). */
  readonly paths?: Readonly<Partial<Record<P, string>>> | undefined;
  /** Known place names, used for exact reverse-resolution of irregular object/page names. */
  readonly places?: readonly P[] | undefined;
  /**
   * `true` when `places` and `paths` name every place the application has: the generated lists and
   * records then offer no button or link to another, such as New where there is no form.
   */
  readonly onlyPlaces?: boolean | undefined;
  /** Explicit object-name to collection-segment overrides (for `@collectionName`). */
  readonly collections?: Readonly<Record<string, string>> | undefined;
  /** Declared filter field names per place or object, so fields sharing a list-option name stay filters. */
  readonly filterFields?: Readonly<Record<string, readonly string[]>> | undefined;
  /** Callback fired when opening a place whose presentation is `"panel"`. */
  readonly onPanel?: ((target: ResolvedPlace<P>) => void) | undefined;
}

/** The web target's `open` function, with address parsing and presentation inspection. */
export interface WebOpen<
  P extends string = string,
  ValuesMap extends Partial<Record<string, Readonly<Record<string, unknown>>>> = Record<string, Readonly<Record<string, unknown>>>,
> extends OpenFn<P, ValuesMap> {
  /** Parse an address back into its place, key, list filter, and extra values. */
  parse(address: string): ResolvedPlace<P> | null;
  /** Parse the address adapter's current address. */
  current(): ResolvedPlace<P> | null;
  /** Return whether `place` opens as a `"page"` or a `"panel"`. */
  presentation(place: P): OpenPresentation;
  /** The underlying address adapter. */
  readonly address: AddressAdapter;
}

// ---------------------------------------------------------------------------
// Naming & key codecs (mirrors MetaObjects' canonical REST collection rule)
// ---------------------------------------------------------------------------

const ALREADY_PLURAL_EXCLUDED = new Set(["s", "u", "i", "a"]);

function toSnakeCase(s: string): string {
  return s
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase();
}

function isAlreadyPlural(s: string): boolean {
  if (!/s$/i.test(s) || s.length < 2) return false;
  return !ALREADY_PLURAL_EXCLUDED.has(s[s.length - 2]!.toLowerCase());
}

export function pluralizeWord(s: string): string {
  if (isAlreadyPlural(s)) return s;
  if (/(s|x|z|ch|sh)$/i.test(s)) return `${s}es`;
  if (/[^aeiou]y$/i.test(s)) return `${s.slice(0, -1)}ies`;
  return `${s}s`;
}

/** Derive the canonical REST collection segment for an object name (`WorkOrder` -> `work_orders`). */
export function collectionSegmentFor(objectName: string): string {
  return pluralizeWord(toSnakeCase(objectName));
}

function singularizeSegment(seg: string): string {
  const parts = seg.split("_").filter(Boolean);
  if (parts.length === 0) return "";
  const last = parts[parts.length - 1]!;
  let singular = last;
  if (last.endsWith("ies") && last.length > 3) {
    singular = `${last.slice(0, -3)}y`;
  } else if (/(ses|xes|zes|ches|shes)$/i.test(last) && last.length > 3) {
    singular = last.slice(0, -2);
  } else if (last.endsWith("s") && last.length > 1 && !last.endsWith("ss")) {
    singular = last.slice(0, -1);
  }
  parts[parts.length - 1] = singular;
  return parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join("");
}

/** True when `key` is a multi-field object key rather than a single primitive. */
export function isCompositeKey(key: RecordKey): key is Readonly<Record<string, KeyPrimitive>> {
  return typeof key === "object" && key !== null;
}

/**
 * Encode a single or composite {@link RecordKey} into one RFC 3986 path segment.
 *
 * Single primitive keys are percent-encoded (`encodeURIComponent`, which encodes `=` and `;`).
 * Composite object keys are encoded in sorted field order as `k1=v1;k2=v2` with each name and
 * value percent-encoded, so single and composite keys round-trip unambiguously.
 */
export function encodeRecordKey(key: RecordKey): string {
  if (!isCompositeKey(key)) return encodeURIComponent(String(key));
  const entries = Object.entries(key)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (entries.length === 0) {
    throw new Error("Composite record key must contain at least one field.");
  }
  return entries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join(";");
}

/** Decode a path segment produced by {@link encodeRecordKey} back to a `RecordKey`. */
export function decodeRecordKey(segment: string): RecordKey {
  if (segment.includes("=")) {
    const out: Record<string, string> = {};
    for (const pair of segment.split(";")) {
      const idx = pair.indexOf("=");
      if (idx <= 0) continue;
      const k = decodeURIComponent(pair.slice(0, idx));
      const v = decodeURIComponent(pair.slice(idx + 1));
      out[k] = v;
    }
    return out;
  }
  return decodeURIComponent(segment);
}

/** Classify a place name into its structural parts. */
export function parsePlaceName(place: string): {
  readonly kind: PlaceKind;
  readonly object?: string | undefined;
  readonly group?: string | undefined;
} {
  const dot = place.indexOf(".");
  if (dot === -1) return { kind: "page" };
  const object = place.slice(0, dot);
  const group = place.slice(dot + 1);
  if (group === "list") return { kind: "list", object, group };
  if (group === "view") return { kind: "record", object, group };
  if (group === "create") return { kind: "create", object, group };
  if (group === "update") return { kind: "update", object, group };
  // Extra screen groups on an object (e.g. `Order.brief`) default to `"list"` unless keyed.
  return { kind: "list", object, group };
}

function normalizeAddress(addr: string): string {
  if (addr === "") return "/";
  return addr.startsWith("/") ? addr : `/${addr}`;
}

function normalizeBasePath(basePath: string | undefined): string {
  if (!basePath || basePath === "/") return "";
  const withLead = basePath.startsWith("/") ? basePath : `/${basePath}`;
  return withLead.endsWith("/") ? withLead.slice(0, -1) : withLead;
}

function splitAddress(address: string): { pathname: string; search: string } {
  // A hash is never part of a place's address: `browserAddress().current()` reports it, and a
  // `#` after the path or the query must not leak into a record key or a filter value.
  const h = address.indexOf("#");
  if (h !== -1) address = address.slice(0, h);
  const q = address.indexOf("?");
  if (q === -1) return { pathname: normalizeAddress(address), search: "" };
  return { pathname: normalizeAddress(address.slice(0, q)), search: address.slice(q + 1) };
}

function normalizeStaticPath(path: string): string {
  if (path === "" || path === "/") return "/";
  const p = path.startsWith("/") ? path : `/${path}`;
  return p.endsWith("/") ? p.slice(0, -1) : p;
}

const KEY_PARAM = /\/:(?:key|id)(?=\/|$)/;

function takesKey(place: string): boolean {
  const { group } = parsePlaceName(place);
  return group !== "list" && group !== "create";
}

/**
 * Create the web target's `open` function over a router-free {@link AddressAdapter}.
 *
 * Every place has a deterministic address (`open.href`) and every address parses back to
 * its place (`open.parse`). List filters travel in the query string in the list API's own
 * bracketed `qs` form (`filter[field][op]=value`).
 */
export function webOpen<
  P extends string = string,
  ValuesMap extends Partial<Record<string, Readonly<Record<string, unknown>>>> = Record<string, Readonly<Record<string, unknown>>>,
>(options: WebOpenOptions<P> = {}): WebOpen<P, ValuesMap> {
  const recordPres: OpenPresentation = options.record ?? "page";
  const createPres: OpenPresentation = options.create ?? "page";
  const updatePres: OpenPresentation = options.update ?? recordPres;
  const address = options.address ?? browserAddress();
  const basePath = normalizeBasePath(options.basePath);
  const paths = options.paths ?? ({} as Readonly<Partial<Record<P, string>>>);
  const collections = options.collections ?? {};

  // Reverse index: collection segment -> canonical ObjectName (for exact irregular round-trips).
  const segmentToObject = new Map<string, string>();
  const knownPages = new Set<string>();
  const registerPlace = (place: string): void => {
    const parsed = parsePlaceName(place);
    if (parsed.object !== undefined) {
      const seg = collections[parsed.object] ?? collectionSegmentFor(parsed.object);
      if (!segmentToObject.has(seg)) segmentToObject.set(seg, parsed.object);
    } else {
      knownPages.add(place);
    }
  };
  for (const [obj, seg] of Object.entries(collections)) segmentToObject.set(seg, obj);
  for (const p of options.places ?? []) registerPlace(p);
  for (const p of Object.keys(paths)) registerPlace(p);

  // Reverse index for explicit path overrides (most literal text first).
  const pathOverrides: Array<{ place: P; template: string; segments: string[]; keyIndex: number }> = [];
  for (const [place, rawPath] of Object.entries(paths) as Array<[P, string | undefined]>) {
    if (rawPath === undefined) continue;
    const template = normalizeStaticPath(rawPath);
    const segments = template.split("/").filter(Boolean);
    const keyIndex = segments.findIndex((s) => s === ":key" || s === ":id");
    pathOverrides.push({ place, template, segments, keyIndex });
  }
  const literalLength = (template: string): number => template.replace(KEY_PARAM, "").length;
  pathOverrides.sort((a, b) => literalLength(b.template) - literalLength(a.template));

  const segmentOf = (obj: string): string => collections[obj] ?? collectionSegmentFor(obj);

  const presentation = (place: P): OpenPresentation => {
    const { kind } = parsePlaceName(place);
    if (kind === "record") return recordPres;
    if (kind === "create") return createPres;
    if (kind === "update") return updatePres;
    return "page";
  };

  const buildPath = (place: P, key?: RecordKey | undefined): string => {
    const override = paths[place];
    if (override !== undefined) {
      const norm = normalizeStaticPath(override);
      if (KEY_PARAM.test(norm)) {
        if (key === undefined) return `${basePath}${norm.replace(KEY_PARAM, "") || "/"}`;
        return `${basePath}${norm.replace(KEY_PARAM, `/${encodeRecordKey(key)}`)}`;
      }
      if (key !== undefined && takesKey(place)) {
        const joined = norm === "/" ? `/${encodeRecordKey(key)}` : `${norm}/${encodeRecordKey(key)}`;
        return `${basePath}${joined}`;
      }
      return `${basePath}${norm}` || "/";
    }

    const parsed = parsePlaceName(place);
    if (parsed.object === undefined) {
      // Written place with no path override: `/p/<name>` (and `/p/<name>/<key>` if keyed).
      const base = `/p/${encodeURIComponent(place)}`;
      return `${basePath}${key !== undefined ? `${base}/${encodeRecordKey(key)}` : base}`;
    }

    const seg = segmentOf(parsed.object);
    if (parsed.group === "list") return `${basePath}/${seg}`;
    if (parsed.group === "create") return `${basePath}/${seg}/new`;
    if (parsed.group === "view") {
      return key !== undefined ? `${basePath}/${seg}/${encodeRecordKey(key)}` : `${basePath}/${seg}`;
    }
    if (parsed.group === "update") {
      return key !== undefined ? `${basePath}/${seg}/${encodeRecordKey(key)}/edit` : `${basePath}/${seg}/edit`;
    }
    // Extra screen group on an object (e.g. `Order.brief`).
    const groupSeg = `~${encodeURIComponent(parsed.group ?? "")}`;
    return key !== undefined
      ? `${basePath}/${seg}/${encodeRecordKey(key)}/${groupSeg}`
      : `${basePath}/${seg}/${groupSeg}`;
  };

  const buildQuery = (place: P, values?: PlaceValues | undefined): string => {
    if (!values) return "";
    const parts: string[] = [];
    if (values.filter && Object.keys(values.filter).length > 0) {
      const parsed = parsePlaceName(place);
      const declaredFields = options.filterFields?.[place]
        ?? (parsed.object !== undefined ? options.filterFields?.[parsed.object] : undefined);
      const filterStr = buildFilterQs(values.filter, declaredFields);
      if (filterStr) parts.push(filterStr);
    }
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(values)) {
      if (k === "filter" || k === "replace" || v === undefined) continue;
      extra[k] = v;
    }
    if (Object.keys(extra).length > 0) {
      const extraStr = qs.stringify(extra);
      if (extraStr) parts.push(extraStr);
    }
    return parts.join("&");
  };

  const addressOf = <T extends P>(
    place: T,
    key?: RecordKey | undefined,
    values?: ValuesForPlace<T, ValuesMap> | undefined,
  ): string => {
    const pathname = buildPath(place, key);
    const query = buildQuery(place, values as PlaceValues | undefined);
    return query ? `${pathname}?${query}` : pathname;
  };
  const href: typeof addressOf = (place, key, values) => {
    const to = addressOf(place, key, values);
    return address.href?.(to) ?? to;
  };

  const parseQuery = (search: string): { filter?: Record<string, unknown> | undefined; values?: Record<string, unknown> | undefined } => {
    if (!search) return {};
    const parsed = qs.parse(search, { depth: 10 }) as Record<string, unknown>;
    const filter: Record<string, unknown> = {};
    const values: Record<string, unknown> = {};

    const rawFilter = parsed.filter;
    if (rawFilter && typeof rawFilter === "object" && !Array.isArray(rawFilter)) {
      Object.assign(filter, rawFilter);
    }
    // Preserve top-level list request params alongside `filter` when present.
    for (const topKey of ["sort", "limit", "offset", "withCount", "search"] as const) {
      if (parsed[topKey] !== undefined) filter[topKey] = parsed[topKey];
    }
    for (const [k, v] of Object.entries(parsed)) {
      if (k === "filter" || k === "sort" || k === "limit" || k === "offset" || k === "withCount" || k === "search") continue;
      values[k] = v;
    }
    return {
      ...(Object.keys(filter).length > 0 ? { filter } : {}),
      ...(Object.keys(values).length > 0 ? { values } : {}),
    };
  };

  const parse = (rawAddress: string): ResolvedPlace<P> | null => {
    const { pathname: fullPath, search } = splitAddress(address.parse?.(rawAddress) ?? rawAddress);
    let pathname = fullPath;
    if (basePath !== "") {
      if (pathname === basePath) pathname = "/";
      else if (pathname.startsWith(`${basePath}/`)) pathname = pathname.slice(basePath.length);
      else return null;
    }
    pathname = normalizeStaticPath(pathname);
    const { filter, values } = parseQuery(search);
    const extras = {
      ...(filter !== undefined ? { filter } : {}),
      ...(values !== undefined ? { values } : {}),
    };

    const segments = pathname.split("/").filter(Boolean);
    const overridden = (place: P, rawKey?: string | undefined): ResolvedPlace<P> => ({
      place,
      kind: parsePlaceName(place).kind,
      presentation: presentation(place),
      ...(rawKey !== undefined ? { key: decodeRecordKey(rawKey) } : {}),
      ...extras,
    });

    // 1. Explicit path overrides first.
    const exact = pathOverrides.find((e) => e.keyIndex === -1 && e.template === pathname);
    if (exact) return overridden(exact.place);

    const isDerivedLiteral =
      segments.length === 2 &&
      segmentToObject.has(segments[0]!) &&
      (segments[1] === "new" || segments[1]!.startsWith("~"));
    if (!isDerivedLiteral) {
      const templated = pathOverrides.find(
        (e) =>
          e.keyIndex !== -1 &&
          e.segments.length === segments.length &&
          e.segments.every((s, i) => i === e.keyIndex || s === segments[i]),
      );
      if (templated) return overridden(templated.place, segments[templated.keyIndex]);

      for (const entry of pathOverrides) {
        if (entry.keyIndex !== -1 || entry.template === "/" || !takesKey(entry.place)) continue;
        if (!pathname.startsWith(`${entry.template}/`)) continue;
        const rest = pathname.slice(entry.template.length + 1);
        if (!rest.includes("/")) return overridden(entry.place, rest);
      }
    }

    if (segments.length === 0) return null;

    // 2. Written places under `/p/<name>[/<key>]`.
    if (segments[0] === "p" && segments.length >= 2 && segments.length <= 3) {
      const place = decodeURIComponent(segments[1]!) as P;
      const key = segments[2] !== undefined ? decodeRecordKey(segments[2]) : undefined;
      return {
        place,
        kind: "page",
        presentation: "page",
        ...(key !== undefined ? { key } : {}),
        ...extras,
      };
    }

    // 3. Derived `<Object>.<group>` paths: `/<collection>`, `/<collection>/new`, `/<collection>/<key>`,
    //    `/<collection>/<key>/edit`, `/<collection>/~<group>`, `/<collection>/<key>/~<group>`.
    const collSeg = segments[0]!;
    const objectName = segmentToObject.get(collSeg) ?? singularizeSegment(collSeg);
    if (!objectName) return null;

    if (segments.length === 1) {
      // If a known written place shares the exact segment and no object claimed it, prefer the page.
      if (!segmentToObject.has(collSeg) && knownPages.has(collSeg)) {
        const place = collSeg as P;
        return { place, kind: "page", presentation: "page", ...extras };
      }
      const place = `${objectName}.list` as P;
      return { place, kind: "list", presentation: "page", ...extras };
    }

    if (segments.length === 2) {
      const second = segments[1]!;
      if (second === "new") {
        const place = `${objectName}.create` as P;
        return { place, kind: "create", presentation: createPres, ...extras };
      }
      if (second.startsWith("~")) {
        const group = decodeURIComponent(second.slice(1));
        const place = `${objectName}.${group}` as P;
        return { place, kind: "list", presentation: "page", ...extras };
      }
      const place = `${objectName}.view` as P;
      return { place, kind: "record", presentation: recordPres, key: decodeRecordKey(second), ...extras };
    }

    if (segments.length === 3) {
      const keySeg = segments[1]!;
      const third = segments[2]!;
      if (third === "edit") {
        const place = `${objectName}.update` as P;
        return { place, kind: "update", presentation: updatePres, key: decodeRecordKey(keySeg), ...extras };
      }
      if (third.startsWith("~")) {
        const group = decodeURIComponent(third.slice(1));
        const place = `${objectName}.${group}` as P;
        return { place, kind: "record", presentation: recordPres, key: decodeRecordKey(keySeg), ...extras };
      }
    }

    return null;
  };

  const openFn = (<T extends P>(
    place: T,
    key?: RecordKey | undefined,
    values?: ValuesForPlace<T, ValuesMap> | undefined,
    moveOptions?: OpenOptions | undefined,
  ): void => {
    const valObj = values as PlaceValues | undefined;
    const replace = moveOptions?.replace ?? (typeof valObj?.replace === "boolean" ? valObj.replace : false);
    const targetAddr = addressOf(place, key, values);
    if (replace) address.replace(targetAddr);
    else address.push(targetAddr);

    const pres = presentation(place);
    if (pres === "panel" && options.onPanel) {
      const { kind } = parsePlaceName(place);
      const extraValues: Record<string, unknown> = {};
      if (valObj) {
        for (const [k, v] of Object.entries(valObj)) {
          if (k !== "filter" && k !== "replace" && v !== undefined) extraValues[k] = v;
        }
      }
      options.onPanel({
        place,
        kind,
        presentation: pres,
        ...(key !== undefined ? { key } : {}),
        ...(valObj?.filter !== undefined ? { filter: valObj.filter } : {}),
        ...(Object.keys(extraValues).length > 0 ? { values: extraValues } : {}),
      });
    }
  }) as WebOpen<P, ValuesMap>;

  openFn.href = href;
  openFn.parse = parse;
  openFn.current = () => parse(address.current());
  openFn.presentation = presentation;
  if (options.onlyPlaces === true) {
    const known = new Set<string>([...(options.places ?? []), ...Object.keys(paths)]);
    openFn.has = (place) => known.has(place);
  }
  Object.defineProperty(openFn, "address", { value: address, enumerable: true });

  return openFn;
}
