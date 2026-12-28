// Framework-free conformance test kit for MetaObjects screens targets (design §7.7).
//
// A target (React + TanStack, Angular, or any new framework) implements the five points:
//   1. `open(place)` for the five place kinds (list, record, create, update, hand page),
//      including list filters and create start values carried in an address.
//   2. The parts: form, record, list, related list, action (confirm, input, result,
//      refusal), choice picker, menu and frame.
//   3. A drawing for each `view.*` type on each of the three surfaces `form`, `grid`, `record`.
//   4. The five states: reading, ready, gone, refused, failed.
//   5. `words` (static overrides, record functions, humanized defaults, second language).
//
// Zero framework or test-runner dependencies: call `runScreensTargetKit(adapter)` or
// `assertScreensTargetKit(adapter)` from bun:test, Vitest, Jest, or node:test.

import type { EntityFetcher } from "./fetcher.js";
import type { UiMenuItem } from "./ui-catalog.js";
import type { WordsTable } from "./screens/words.js";
import type { DrawRenderer, ScreenDraw } from "./screens/define-screens.js";
import { PART_STATES, type PartStatus } from "./screens/part-state.js";
import {
  memoryAddress,
  scopeOpen as defaultScopeOpen,
  type MemoryAddressAdapter,
  type OpenFn,
  type OpenPresentation,
  type WebOpen,
} from "./screens/place.js";

/** The five points of section 7.7 every screens target implements. */
export const TARGET_KIT_POINTS = ["open", "parts", "draw", "states", "words"] as const;

export type TargetKitPoint = (typeof TARGET_KIT_POINTS)[number];

/** One check outcome produced by {@link runScreensTargetKit}. */
export interface TargetKitCheckResult {
  readonly point: TargetKitPoint;
  readonly id: string;
  readonly passed: boolean;
  readonly message?: string | undefined;
}

/** Aggregated result returned by {@link runScreensTargetKit}. */
export interface TargetKitReport {
  readonly passed: boolean;
  readonly points: Readonly<Record<TargetKitPoint, boolean>>;
  readonly results: readonly TargetKitCheckResult[];
  readonly failures: readonly TargetKitCheckResult[];
}

/** Point 1: `open(place)` for the five place kinds plus address filters and create start values. */
export interface ScreensTargetOpenAdapter {
  /** Create an `open` implementation backed by `address`. */
  readonly createOpen: (opts: {
    readonly address: MemoryAddressAdapter;
    readonly record?: OpenPresentation | undefined;
    readonly create?: OpenPresentation | undefined;
    readonly update?: OpenPresentation | undefined;
    readonly paths?: Readonly<Record<string, string>> | undefined;
  }) => WebOpen<string>;
  /** Narrow `open` to places declared under `from` (e.g. `createUseOpen` / `scopeAngularOpen`). */
  readonly scopeOpen?: ((open: OpenFn<string>, from: string) => OpenFn<string>) | undefined;
  /** Combine a list's preset filter with a filter parsed from the address without dropping either. */
  readonly combineListFilter: (
    preset: Readonly<Record<string, unknown>> | undefined,
    addressFilter: Readonly<Record<string, unknown>> | undefined,
  ) => Readonly<Record<string, unknown>> | undefined;
  /** Apply create start values from an address over model defaults while staying in create mode. */
  readonly applyCreateStartValues: (args: {
    readonly modelDefaults: Readonly<Record<string, unknown>>;
    readonly addressValues: Readonly<Record<string, unknown>>;
    readonly fieldTypes: Readonly<Record<string, "string" | "number" | "boolean">>;
  }) => { readonly mode: "create" | "update"; readonly values: Readonly<Record<string, unknown>> };
}

/** Point 2: the screen parts (form, record, list, related list, action, choice picker, menu and frame). */
export interface ScreensTargetPartsAdapter {
  /** Submit a create form with start values and return the body sent to `fetcher`. */
  readonly form: (args: {
    readonly fetcher: EntityFetcher;
    readonly initialValues: Readonly<Record<string, unknown>>;
  }) => Promise<{ readonly submittedBody: Readonly<Record<string, unknown>> }>;
  /** Load and render one record by key against `fetcher`. */
  readonly record: (args: {
    readonly fetcher: EntityFetcher;
    readonly id: number;
  }) => Promise<{ readonly text: string }>;
  /** Load and render a list with an optional filter against `fetcher`. */
  readonly list: (args: {
    readonly fetcher: EntityFetcher;
    readonly filter?: Readonly<Record<string, unknown>> | undefined;
  }) => Promise<{ readonly rowCount: number; readonly text: string }>;
  /** Load a related list under `can`, reporting row count, whether Create is offered, and final state. */
  readonly relatedList: (args: {
    readonly fetcher: EntityFetcher;
    readonly can: (permission: string) => boolean;
    readonly open: OpenFn<string>;
  }) => Promise<{ readonly rowCount: number; readonly offersCreate: boolean; readonly status: PartStatus }>;
  /**
   * Run an action part covering `can()` gating, confirm, input, result lines, and `words` refusal.
   *
   * Input is a second action, `Order.hold` (`POST /orders/:key/actions/hold`, an input form, no
   * confirm, no permission): show its form, type `input` into it, call `beforeSubmit()`, submit,
   * and report the names of the fields the form showed as `inputFields`.
   */
  readonly action: (args: {
    readonly fetcher: EntityFetcher;
    readonly words: WordsTable;
    readonly open: OpenFn<string>;
    readonly can: (permission: string) => boolean;
    readonly input: Readonly<Record<string, string>>;
    readonly beforeSubmit: () => void;
  }) => Promise<{
    readonly inputFields: readonly string[];
    readonly offeredWhenAllowed: boolean;
    readonly hiddenWhenDenied: boolean;
    readonly confirmsBeforeRun: boolean;
    readonly resultText: string;
    readonly refusalText: string;
  }>;
  /** Query a choice picker with `query` and return the requested URL and formatted option labels. */
  readonly choicePicker: (args: {
    readonly fetcher: EntityFetcher;
    readonly query: string;
  }) => Promise<{ readonly requestedPath: string; readonly labels: readonly string[] }>;
  /** Render a menu and frame, filtering disallowed items via `can` and calling `open` on navigation. */
  readonly frame: (args: {
    readonly title: string;
    readonly items: readonly (UiMenuItem & { readonly permission?: string | undefined })[];
    readonly can: (permission: string) => boolean;
    readonly open: OpenFn<string>;
    readonly currentPlace: string;
    readonly bodyText: string;
  }) => Promise<{
    readonly visiblePlaces: readonly string[];
    readonly text: string;
    readonly clickedPlace?: string | undefined;
  }>;
}

/** Point 3: drawing every `view.*` type on `form`, `grid`, and `record`. */
export interface ScreensTargetDrawAdapter {
  readonly drawValue: (args: {
    readonly surface: "form" | "grid" | "record";
    readonly view: string;
    readonly value: unknown;
    readonly draw?: ScreenDraw<string, DrawRenderer<any, unknown>> | undefined;
    readonly currency?: { readonly currency: string; readonly locale: string } | undefined;
  }) => { readonly text: string; readonly href?: string | undefined };
}

/** Point 4: the five part states (`reading`, `ready`, `gone`, `refused`, `failed`). */
export interface ScreensTargetStatesAdapter {
  readonly probeState: (args: {
    readonly scenario: PartStatus;
    readonly fetcher: EntityFetcher;
    readonly words?: WordsTable | undefined;
  }) => Promise<{ readonly status: PartStatus; readonly text: string }>;
}

/** Point 5: `words` (overrides, record functions, defaults, second language). */
export interface ScreensTargetWordsAdapter {
  readonly resolveWord: (args: {
    readonly table: WordsTable;
    readonly key: string;
    readonly record?: Readonly<Record<string, unknown>> | undefined;
  }) => string;
}

/** Adapter a screens target supplies to {@link runScreensTargetKit}. */
export interface ScreensTargetAdapter {
  readonly open: ScreensTargetOpenAdapter;
  readonly parts: ScreensTargetPartsAdapter;
  readonly draw: ScreensTargetDrawAdapter;
  readonly states: ScreensTargetStatesAdapter;
  readonly words: ScreensTargetWordsAdapter;
}

function fail(message: string): never {
  throw new Error(message);
}

function expectEqual(actual: unknown, expected: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) fail(`${label}: expected ${e}, got ${a}`);
}

function expectTrue(cond: boolean, message: string): void {
  if (!cond) fail(message);
}

async function runCheck(
  point: TargetKitPoint,
  id: string,
  fn: () => void | Promise<void>,
): Promise<TargetKitCheckResult> {
  try {
    await fn();
    return { point, id, passed: true };
  } catch (err) {
    return {
      point,
      id,
      passed: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

async function checkOpen(adapter: ScreensTargetOpenAdapter | undefined): Promise<TargetKitCheckResult[]> {
  if (!adapter) {
    return [{ point: "open", id: "open.implemented", passed: false, message: "Missing point 1 (`open`)" }];
  }
  const results: TargetKitCheckResult[] = [];

  results.push(await runCheck("open", "open.five-kinds", () => {
    const address = memoryAddress("/");
    const open = adapter.createOpen({
      address,
      record: "page",
      create: "panel",
      update: "page",
      paths: { today: "/" },
    });

    const cases: Array<{
      place: string;
      key?: number;
      expectedKind: "list" | "record" | "create" | "update" | "page";
      expectedPres: OpenPresentation;
    }> = [
      { place: "today", expectedKind: "page", expectedPres: "page" },
      { place: "Order.list", expectedKind: "list", expectedPres: "page" },
      { place: "Order.view", key: 42, expectedKind: "record", expectedPres: "page" },
      { place: "Order.create", expectedKind: "create", expectedPres: "panel" },
      { place: "Order.update", key: 42, expectedKind: "update", expectedPres: "page" },
    ];

    for (const c of cases) {
      const href = open.href(c.place, c.key);
      expectTrue(typeof href === "string" && href.startsWith("/"), `href for ${c.place} must start with "/"`);
      open(c.place, c.key);
      expectEqual(address.current(), href, `address after open(${c.place})`);
      const parsed = open.parse(href);
      expectTrue(parsed !== null, `parse(${href}) returned null`);
      expectEqual(parsed!.place, c.place, `parsed place for ${c.place}`);
      expectEqual(parsed!.kind, c.expectedKind, `parsed kind for ${c.place}`);
      expectEqual(parsed!.presentation, c.expectedPres, `presentation for ${c.place}`);
      if (c.key !== undefined) {
        expectEqual(String(parsed!.key), String(c.key), `parsed key for ${c.place}`);
      }
    }

    const beforeReplace = address.history.length;
    open("Order.list", undefined, undefined, { replace: true });
    expectEqual(address.history.length, beforeReplace, "open with replace:true must not push history");
  }));

  results.push(await runCheck("open", "open.address-filter", () => {
    const address = memoryAddress("/");
    const open = adapter.createOpen({ address });
    open("Order.list", undefined, { filter: { status: "open" } });
    const parsed = open.parse(address.current());
    expectTrue(parsed !== null, "list address with filter must parse");
    expectEqual(parsed!.filter, { status: "open" }, "parsed list address filter");
    const combined = adapter.combineListFilter({ status: "pending" }, parsed!.filter);
    expectTrue(combined !== undefined, "combined filter must be defined");
    expectTrue(
      JSON.stringify(combined).includes("pending") && JSON.stringify(combined).includes("open"),
      `combineListFilter must preserve both preset and address filter, got ${JSON.stringify(combined)}`,
    );
  }));

  results.push(await runCheck("open", "open.create-start-values", () => {
    const address = memoryAddress("/");
    const open = adapter.createOpen({ address });
    open("Order.create", undefined, { customerId: 7, rush: true });
    const parsed = open.parse(address.current());
    expectTrue(parsed !== null, "create address with start values must parse");
    expectTrue(parsed!.values !== undefined, "parsed create address must carry start values");
    const applied = adapter.applyCreateStartValues({
      modelDefaults: { status: "draft", rush: false },
      addressValues: parsed!.values!,
      fieldTypes: { customerId: "number", rush: "boolean", status: "string" },
    });
    expectEqual(applied.mode, "create", "create start values must keep create mode");
    expectEqual(applied.values.customerId, 7, "numeric start value coerced from address");
    expectEqual(applied.values.rush, true, "boolean start value overrides model default");
    expectEqual(applied.values.status, "draft", "unset model default preserved");
  }));

  results.push(await runCheck("open", "open.scoped", () => {
    const address = memoryAddress("/");
    const open = adapter.createOpen({ address });
    const scoped = (adapter.scopeOpen ?? defaultScopeOpen)(open, "today");
    const href = scoped.href("Order.list");
    scoped("Order.list");
    expectEqual(address.current(), href, "scoped open must navigate to declared destination");
  }));

  return results;
}

async function checkParts(adapter: ScreensTargetPartsAdapter | undefined): Promise<TargetKitCheckResult[]> {
  if (!adapter) {
    return [{ point: "parts", id: "parts.implemented", passed: false, message: "Missing point 2 (`parts`)" }];
  }
  const results: TargetKitCheckResult[] = [];

  results.push(await runCheck("parts", "parts.form", async () => {
    expectTrue(typeof adapter.form === "function", "missing `parts.form`");
    const fetcher: EntityFetcher = async <T,>(_path: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      return { id: 101, ...body } as T;
    };
    const res = await adapter.form({
      fetcher,
      initialValues: { customerId: 7, orderNumber: "ORD-101", customerName: "Northwind" },
    });
    expectEqual(res.submittedBody.customerId, 7, "form must submit initialValue customerId");
    expectEqual(res.submittedBody.orderNumber, "ORD-101", "form must submit editable orderNumber");
    expectTrue(
      !("customerName" in res.submittedBody),
      "form must omit joined/read-only fields on create",
    );
  }));

  results.push(await runCheck("parts", "parts.record", async () => {
    expectTrue(typeof adapter.record === "function", "missing `parts.record`");
    const fetcher: EntityFetcher = async <T,>(path: string) => {
      if (path.endsWith("/orders/1")) return { id: 1, orderNumber: "ORD-001", status: "open" } as T;
      throw Object.assign(new Error("Not found"), { status: 404, body: { error: "not_found" } });
    };
    const res = await adapter.record({ fetcher, id: 1 });
    expectTrue(res.text.includes("ORD-001"), `record text must include field value "ORD-001", got ${JSON.stringify(res.text)}`);
  }));

  results.push(await runCheck("parts", "parts.list", async () => {
    expectTrue(typeof adapter.list === "function", "missing `parts.list`");
    const seen: string[] = [];
    const fetcher: EntityFetcher = async <T,>(path: string) => {
      seen.push(path);
      return {
        rows: [
          { id: 1, orderNumber: "ORD-001", status: "open" },
          { id: 2, orderNumber: "ORD-002", status: "open" },
        ],
        total: 2,
      } as T;
    };
    const res = await adapter.list({ fetcher, filter: { status: "open" } });
    expectEqual(res.rowCount, 2, "list rowCount");
    expectTrue(res.text.includes("ORD-001") && res.text.includes("ORD-002"), "list text must render returned rows");
    expectTrue(seen.some((p) => p.includes("status") && p.includes("open")), `list must send filter in query, saw ${JSON.stringify(seen)}`);
  }));

  results.push(await runCheck("parts", "parts.relatedList", async () => {
    expectTrue(typeof adapter.relatedList === "function", "missing `parts.relatedList`");
    const addr = memoryAddress("/orders/1");
    const okFetcher: EntityFetcher = async <T,>() => ({ rows: [{ id: 10, sku: "SKU-10" }], total: 1 }) as T;
    const open = Object.assign(
      (place: string) => { addr.push(`/${place}`); },
      { href: (place: string) => `/${place}` },
    ) as OpenFn<string>;

    const ok = await adapter.relatedList({
      fetcher: okFetcher,
      can: (p) => p !== "LineItem.create",
      open,
    });
    expectEqual(ok.status, "ready", "relatedList ready status");
    expectEqual(ok.rowCount, 1, "relatedList rowCount");
    expectEqual(ok.offersCreate, false, "relatedList must hide Create when can() denies it");

    const denied = await adapter.relatedList({
      fetcher: async () => { throw Object.assign(new Error("Forbidden"), { status: 403, body: { error: "forbidden" } }); },
      can: () => true,
      open,
    });
    expectEqual(denied.status, "refused", "relatedList must isolate 403 as refused");
  }));

  results.push(await runCheck("parts", "parts.action", async () => {
    expectTrue(typeof adapter.action === "function", "missing `parts.action`");
    const addr = memoryAddress("/orders/1");
    const open = Object.assign(
      (place: string) => { addr.push(`/${place}`); },
      { href: (place: string) => `/${place}` },
    ) as OpenFn<string>;
    let calls = 0;
    const input = { reason: "Awaiting parts" };
    const held: unknown[] = [];
    let heldBeforeSubmit: number | undefined;
    const fetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit) => {
      if (path.endsWith("/actions/hold")) {
        held.push(init?.body ? JSON.parse(String(init.body)) : undefined);
        return {} as T;
      }
      calls += 1;
      if (calls === 1) return { receiptCode: "RC-99" } as T;
      throw Object.assign(new Error("Window closed"), { status: 409, body: { error: "refund_window_closed" } });
    };
    const res = await adapter.action({
      fetcher,
      words: { "Order.refund.refund_window_closed": "Refund window has closed." },
      open,
      can: (p) => p === "Order.refund",
      input,
      beforeSubmit: () => { heldBeforeSubmit = held.length; },
    });
    expectEqual(res.inputFields, Object.keys(input), "action with input shows its input fields");
    expectEqual(heldBeforeSubmit, 0, "action with input sends nothing before it is submitted");
    expectEqual(held, [input], "action with input sends the submitted values");
    expectEqual(res.offeredWhenAllowed, true, "action offered when allowed");
    expectEqual(res.hiddenWhenDenied, true, "action hidden when denied by can()");
    expectEqual(res.confirmsBeforeRun, true, "action with confirm asks before running");
    expectTrue(res.resultText.includes("RC-99"), `action result must show output value "RC-99", got ${JSON.stringify(res.resultText)}`);
    expectTrue(
      res.refusalText.includes("Refund window has closed."),
      `action refusal must resolve words override, got ${JSON.stringify(res.refusalText)}`,
    );
  }));

  results.push(await runCheck("parts", "parts.choicePicker", async () => {
    expectTrue(typeof adapter.choicePicker === "function", "missing `parts.choicePicker`");
    const fetcher: EntityFetcher = async <T,>() => ({
      rows: [
        { id: 7, name: "Northwind" },
        { id: 8, name: "Northstar" },
      ],
      total: 2,
    }) as T;
    const res = await adapter.choicePicker({ fetcher, query: "North" });
    expectTrue(
      res.requestedPath.includes("search=North") && res.requestedPath.includes("limit="),
      `choicePicker must query search=<typed>&limit=<N>, got ${JSON.stringify(res.requestedPath)}`,
    );
    expectEqual(res.labels, ["Northwind", "Northstar"], "choicePicker formatted labels");
  }));

  results.push(await runCheck("parts", "parts.frame-and-menu", async () => {
    expectTrue(typeof adapter.frame === "function", "missing `parts.frame`");
    const opened: string[] = [];
    const open = Object.assign(
      (place: string) => { opened.push(place); },
      { href: (place: string) => `/${place}` },
    ) as OpenFn<string>;
    const items: Array<UiMenuItem & { readonly permission?: string | undefined }> = [
      { place: "today", label: "Today", href: "/" },
      { place: "Order.list", label: "Orders", href: "/orders", permission: "Order.read" },
      { place: "Secret.list", label: "Secrets", href: "/secrets", permission: "Secret.read" },
    ];
    const res = await adapter.frame({
      title: "Workshop",
      items,
      can: (p) => p !== "Secret.read",
      open,
      currentPlace: "today",
      bodyText: "Main Content",
    });
    expectEqual(res.visiblePlaces, ["today", "Order.list"], "menu must omit disallowed places");
    expectTrue(res.text.includes("Workshop") && res.text.includes("Main Content"), "frame must render title and body");
    if (res.clickedPlace !== undefined) {
      expectTrue(opened.includes(res.clickedPlace), "clicking a menu item must invoke open(place)");
    }
  }));

  return results;
}

async function checkDraw(adapter: ScreensTargetDrawAdapter | undefined): Promise<TargetKitCheckResult[]> {
  if (!adapter) {
    return [{ point: "draw", id: "draw.implemented", passed: false, message: "Missing point 3 (`draw`)" }];
  }
  const results: TargetKitCheckResult[] = [];

  results.push(await runCheck("draw", "draw.custom-override-all-surfaces", () => {
    const draw: ScreenDraw<string, DrawRenderer<any, unknown>> = {
      badge: { cell: (v) => `CELL:${String(v)}`, record: (v) => `REC:${String(v)}`, form: (v) => `FORM:${String(v)}` },
      currency: { record: (v) => `AMT:${String(v)}` },
    };
    expectEqual(
      adapter.drawValue({ surface: "grid", view: "badge", value: "paid", draw }).text,
      "CELL:paid",
      "grid surface uses `{ cell }` draw fallback",
    );
    expectEqual(
      adapter.drawValue({ surface: "record", view: "badge", value: "paid", draw }).text,
      "REC:paid",
      "record surface uses `{ record }` draw override",
    );
    expectEqual(
      adapter.drawValue({ surface: "form", view: "badge", value: "paid", draw }).text,
      "FORM:paid",
      "form surface uses `{ form }` draw override",
    );
    expectEqual(
      adapter.drawValue({
        surface: "record",
        view: "currency",
        value: 4900,
        draw,
        currency: { currency: "USD", locale: "en-US" },
      }).text,
      "AMT:4900",
      "built-in view overridden on record surface",
    );
    // A form-only draw entry must not hijack the grid surface.
    const formOnly: ScreenDraw<string, DrawRenderer<any, unknown>> = {
      badge: { form: (v) => `FORM:${String(v)}` },
    };
    expectEqual(
      adapter.drawValue({ surface: "grid", view: "badge", value: "pending", draw: formOnly }).text,
      "pending",
      "form-only draw entry must fall back to text on grid",
    );
  }));

  results.push(await runCheck("draw", "draw.builtin-views", () => {
    for (const surface of ["grid", "record"] as const) {
      expectEqual(adapter.drawValue({ surface, view: "checkbox", value: true }).text, "Yes", `${surface} checkbox true`);
      expectEqual(adapter.drawValue({ surface, view: "checkbox", value: false }).text, "No", `${surface} checkbox false`);
      expectEqual(adapter.drawValue({ surface, view: "checkbox", value: null }).text, "No", `${surface} checkbox null`);
      expectEqual(adapter.drawValue({ surface, view: "password", value: "secret" }).text, "•••••", `${surface} password`);
      expectEqual(
        adapter.drawValue({ surface, view: "currency", value: 4900, currency: { currency: "USD", locale: "en-US" } }).text,
        "$49.00",
        `${surface} currency`,
      );
      expectEqual(
        adapter.drawValue({ surface, view: "currency", value: "not-a-number", currency: { currency: "USD", locale: "en-US" } }).text,
        "",
        `${surface} non-finite currency`,
      );
      const link = adapter.drawValue({ surface, view: "hotlink", value: "/orders/7" });
      expectEqual(link.href, "/orders/7", `${surface} hotlink href`);
    }
  }));

  results.push(await runCheck("draw", "draw.arrays-and-dates", () => {
    expectEqual(adapter.drawValue({ surface: "record", view: "checkbox", value: [false] }).text, "[false]", "checkbox array");
    expectEqual(adapter.drawValue({ surface: "record", view: "checkbox", value: [] }).text, "[]", "empty checkbox array");
    expectEqual(
      adapter.drawValue({ surface: "record", view: "currency", value: [500], currency: { currency: "USD", locale: "en-US" } }).text,
      "[500]",
      "currency array",
    );
    const dateOut = adapter.drawValue({ surface: "record", view: "date", value: "2026-03-05" }).text;
    expectTrue(dateOut.includes("5") && !/3\/4\/2026|Mar\s+4/.test(dateOut), `date-only must stay on day 5, got ${JSON.stringify(dateOut)}`);
  }));

  results.push(await runCheck("draw", "draw.unknown-app-view-fallback", () => {
    for (const surface of ["form", "grid", "record"] as const) {
      expectEqual(
        adapter.drawValue({ surface, view: "mapPin", value: "42.36,-71.06" }).text,
        "42.36,-71.06",
        `${surface} unknown app-owned view falls back to text`,
      );
    }
  }));

  return results;
}

async function checkStates(adapter: ScreensTargetStatesAdapter | undefined): Promise<TargetKitCheckResult[]> {
  if (!adapter) {
    return [{ point: "states", id: "states.implemented", passed: false, message: "Missing point 4 (`states`)" }];
  }
  const results: TargetKitCheckResult[] = [];

  for (const scenario of PART_STATES) {
    results.push(await runCheck("states", `states.${scenario}`, async () => {
      const fetcher: EntityFetcher = async <T,>() => {
        if (scenario === "reading") return await new Promise<T>(() => {});
        if (scenario === "ready") return { id: 1, title: "Found" } as T;
        if (scenario === "gone") throw Object.assign(new Error("Not found"), { status: 404, body: { error: "not_found" } });
        if (scenario === "refused") throw Object.assign(new Error("Forbidden"), { status: 403, body: { error: "forbidden" } });
        throw Object.assign(new Error("Server error"), { status: 500 });
      };
      const words: WordsTable = { "Order.view.loading": "Fetching order…" };
      const res = await adapter.probeState({ scenario, fetcher, words });
      expectEqual(res.status, scenario, `state status for ${scenario}`);
      expectTrue(res.text.trim().length > 0, `state ${scenario} must produce visible text`);
      if (scenario === "reading") {
        expectTrue(
          res.text.includes("Fetching order…") || res.text.toLowerCase().includes("loading"),
          `reading state should render loading notice, got ${JSON.stringify(res.text)}`,
        );
      }
    }));
  }

  return results;
}

async function checkWords(adapter: ScreensTargetWordsAdapter | undefined): Promise<TargetKitCheckResult[]> {
  if (!adapter) {
    return [{ point: "words", id: "words.implemented", passed: false, message: "Missing point 5 (`words`)" }];
  }
  const results: TargetKitCheckResult[] = [];

  results.push(await runCheck("words", "words.overrides-and-defaults", () => {
    const en: WordsTable = {
      "Order.list.empty": "No orders yet.",
      "Order.delete.confirm": (r: unknown) => `Delete order ${(r as { id: number }).id}?`,
    };
    expectEqual(adapter.resolveWord({ table: en, key: "Order.list.empty" }), "No orders yet.", "static word override");
    expectEqual(
      adapter.resolveWord({ table: en, key: "Order.delete.confirm", record: { id: 7 } }),
      "Delete order 7?",
      "record-function word override",
    );
    expectEqual(
      adapter.resolveWord({ table: en, key: "Order.status.label" }),
      "Status",
      "humanized default word when key omitted",
    );
  }));

  results.push(await runCheck("words", "words.second-language", () => {
    const fr: WordsTable = {
      "Order.list.empty": "Aucune commande pour le moment.",
      "Order.delete.confirm": (r: unknown) => `Supprimer la commande ${(r as { id: number }).id} ?`,
    };
    expectEqual(
      adapter.resolveWord({ table: fr, key: "Order.list.empty" }),
      "Aucune commande pour le moment.",
      "second-language static override",
    );
    expectEqual(
      adapter.resolveWord({ table: fr, key: "Order.delete.confirm", record: { id: 7 } }),
      "Supprimer la commande 7 ?",
      "second-language record-function override",
    );
  }));

  return results;
}

/**
 * Run all five points of the screens target contract against `adapter`.
 * Never throws on check failures; inspect `report.passed`, `report.points`, and `report.failures`.
 */
export async function runScreensTargetKit(
  adapter: Partial<ScreensTargetAdapter>,
): Promise<TargetKitReport> {
  const results: TargetKitCheckResult[] = [
    ...(await checkOpen(adapter.open)),
    ...(await checkParts(adapter.parts)),
    ...(await checkDraw(adapter.draw)),
    ...(await checkStates(adapter.states)),
    ...(await checkWords(adapter.words)),
  ];

  const failures = results.filter((r) => !r.passed);
  const points = {
    open: results.filter((r) => r.point === "open").every((r) => r.passed),
    parts: results.filter((r) => r.point === "parts").every((r) => r.passed),
    draw: results.filter((r) => r.point === "draw").every((r) => r.passed),
    states: results.filter((r) => r.point === "states").every((r) => r.passed),
    words: results.filter((r) => r.point === "words").every((r) => r.passed),
  } as const;

  return {
    passed: failures.length === 0,
    points,
    results,
    failures,
  };
}

/**
 * Run {@link runScreensTargetKit} and throw a descriptive `Error` if any point fails.
 */
export async function assertScreensTargetKit(
  adapter: Partial<ScreensTargetAdapter>,
): Promise<TargetKitReport> {
  const report = await runScreensTargetKit(adapter);
  if (!report.passed) {
    const lines = report.failures.map((f) => `  - [${f.point}] ${f.id}: ${f.message ?? "failed"}`);
    throw new Error(`Screens target kit failed (${report.failures.length} check(s)):\n${lines.join("\n")}`);
  }
  return report;
}
