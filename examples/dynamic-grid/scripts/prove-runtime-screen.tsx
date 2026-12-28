#!/usr/bin/env bun
/**
 * Live cross-backend browser runtime-screen proof.
 *
 * Driven by each language port's live `Author` HTTP server (`fixtures/api-contract-conformance`).
 * Reads the effective model from `GET ${MO_LIVE_BASE_URL}/_meta`, mounts the packaged runtime
 * React + TanStack components (`<MetaModelProvider>`, `<MetaList>`, `<MetaRecord>`, `<MetaForm>`)
 * inside jsdom, sends every request over real HTTP (`fetch`), and verifies every mutation by
 * reading back fresh from the server (fresh component mount, never local state).
 *
 * Env:
 *   MO_LIVE_BASE_URL  Base API URL including prefix, e.g. `http://127.0.0.1:41234/api`
 *   MO_LIVE_BACKEND   Port name for logging, e.g. `typescript` | `csharp` | `java` | `kotlin` | `python` | `rust`
 */

import { JSDOM } from "jsdom";

// Bootstrap jsdom before importing React / Testing Library, preserving Bun's real fetch.
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://127.0.0.1/" });
const win = dom.window as unknown as Record<string, unknown>;
const g = globalThis as unknown as Record<string, unknown>;
g["window"] = dom.window;
g["document"] = dom.window.document;
g["navigator"] = dom.window.navigator;
for (const key of [
  "HTMLElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLSelectElement",
  "HTMLButtonElement",
  "HTMLFormElement",
  "Element",
  "Node",
  "Event",
  "CustomEvent",
  "KeyboardEvent",
  "MouseEvent",
  "MutationObserver",
  "DOMParser",
  "getComputedStyle",
]) {
  if (win[key] !== undefined) g[key] = win[key];
}

const React = await import("react");
const { cleanup, fireEvent, render, waitFor } = await import("@testing-library/react");
const { loadMetaModel } = await import("@metaobjectsdev/runtime-web");
const { MetaForm, MetaModelProvider, MetaRecord } = await import("@metaobjectsdev/react");
const { EntityFetcherProvider, MetaList } = await import("@metaobjectsdev/tanstack");

type EntityFetcher = <T>(path: string, init?: RequestInit) => Promise<T>;
type Row = Record<string, unknown>;

const rawBaseUrl = process.env["MO_LIVE_BASE_URL"]?.trim() ?? "";
const backend = process.env["MO_LIVE_BACKEND"]?.trim() ?? "";
if (!rawBaseUrl || !backend) {
  console.error(
    "Usage: MO_LIVE_BASE_URL=http://127.0.0.1:<port>/api MO_LIVE_BACKEND=<lang> bun run examples/dynamic-grid/scripts/prove-runtime-screen.tsx",
  );
  process.exit(2);
}
const baseUrl = rawBaseUrl.replace(/\/+$/, "");

class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: unknown,
    url: string,
  ) {
    super(`${url} answered ${status}: ${JSON.stringify(body)}`);
  }
}

const httpFetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
  const headers = new Headers(init?.headers);
  if (!headers.has("accept")) headers.set("accept", "application/json");
  if (init?.body !== undefined && !headers.has("content-type")) headers.set("content-type", "application/json");
  const response = await fetch(path, { ...init, headers });
  const text = await response.text();
  let body: unknown = undefined;
  if (text !== "") {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  if (!response.ok) throw new HttpError(response.status, body, path);
  return body as T;
};

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`[${backend}] ${message}`);
}

function rowNamesInTable(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll("tbody tr")).map((tr) => tr.textContent ?? "");
}

async function run(): Promise<void> {
  const steps: string[] = [];

  // 1. Load effective model from the backend's own `/_meta` route over HTTP.
  const metaDoc = await httpFetcher<unknown>(`${baseUrl}/_meta`);
  const model = loadMetaModel(metaDoc);
  const author = model.object("Author");
  assert(author !== undefined, "served /_meta does not contain object Author");
  const fieldOf = (name: string) => author.fields().find((f) => f.name === name);
  assert(fieldOf("name")?.attr("required") === true, "served Author.name missing @required");
  assert(
    fieldOf("issuedCurrency")?.attr("mutability") === "writeOnce",
    "served Author.issuedCurrency missing @mutability: writeOnce",
  );
  assert(
    fieldOf("createdAt")?.attr("sortableDefaultOrder") === "desc",
    "served Author.createdAt missing @sortableDefaultOrder: desc",
  );
  steps.push("meta");

  const mount = (node: React.ReactElement) =>
    render(
      React.createElement(
        EntityFetcherProvider,
        { fetcher: httpFetcher, baseUrl },
        React.createElement(MetaModelProvider, { model }, node),
      ),
    );

  // 2. Render <MetaList entity="Author" /> from the served model; verify all 5 seeded rows render.
  {
    const view = mount(React.createElement(MetaList, { entity: "Author" }));
    await waitFor(
      () => {
        const texts = rowNamesInTable(view.container);
        assert(texts.length === 5, `expected 5 seeded rows, got ${texts.length}`);
        assert(texts[0]!.includes("Ada Lovelace"), `expected Ada Lovelace first, got: ${texts[0]}`);
        assert(texts[4]!.includes("Edsger Dijkstra"), `expected Edsger Dijkstra last, got: ${texts[4]}`);
      },
      { timeout: 10_000 },
    );
    cleanup();
    steps.push("list");
  }

  // 3. Render <MetaRecord entity="Author" id={1} /> and verify server GET /authors/1 renders.
  {
    const view = mount(React.createElement(MetaRecord, { entity: "Author", id: 1 }));
    await waitFor(
      () => {
        const text = view.container.textContent ?? "";
        assert(text.includes("Ada Lovelace"), "MetaRecord did not display Ada Lovelace");
        assert(text.includes("First computer programmer"), "MetaRecord did not display Ada Lovelace bio");
      },
      { timeout: 10_000 },
    );
    cleanup();
    steps.push("record");
  }

  // 4. Render create <MetaForm entity="Author" />: client-side validation blocks blank submit,
  //    then valid submit POSTs to the server and a fresh <MetaList> reads the created row back.
  let createdId: number | string | undefined;
  {
    let savedRow: Row | undefined;
    const view = mount(
      React.createElement(MetaForm, {
        entity: "Author",
        mode: "create",
        draft: false,
        onDone: (row: Row) => {
          savedRow = row;
        },
      }),
    );

    const nameInput = await waitFor(
      () => {
        const el = view.container.querySelector('input[name="name"]') as HTMLInputElement | null;
        assert(el !== null, "create form did not render name input");
        return el;
      },
      { timeout: 10_000 },
    );
    assert(view.container.querySelector('input[name="id"]') === null, "create form must not render auto-increment id input");
    assert(view.container.querySelector('input[name="autoCreatedAt"]') === null, "create form must not render @autoSet autoCreatedAt");
    assert(view.container.querySelector('input[name="autoUpdatedAt"]') === null, "create form must not render @autoSet autoUpdatedAt");

    const bioInput = view.container.querySelector('input[name="bio"], textarea[name="bio"]') as HTMLInputElement | HTMLTextAreaElement | null;
    const createdAtInput = view.container.querySelector('input[name="createdAt"]') as HTMLInputElement | null;
    const currencyInput = view.container.querySelector('input[name="issuedCurrency"]') as HTMLInputElement | null;
    assert(bioInput !== null && createdAtInput !== null && currencyInput !== null, "create form missing bio/createdAt/issuedCurrency inputs");

    // Submit with blank required fields -> client-side validation blocks POST.
    const form = view.container.querySelector("form") as HTMLFormElement;
    assert(form !== null, "create form element missing");
    fireEvent.submit(form);
    await waitFor(
      () => {
        assert(
          view.container.querySelector('[role="alert"]') !== null || (view.container.textContent ?? "").toLowerCase().includes("required"),
          "blank submit did not surface validation error",
        );
      },
      { timeout: 5_000 },
    );
    assert(savedRow === undefined, "blank submit must not invoke onDone");

    // Verify directly against the server that no row was created by the blocked submit.
    const afterInvalid = await httpFetcher<Row[] | { items: Row[] }>(`${baseUrl}/authors`);
    const rowsAfterInvalid = Array.isArray(afterInvalid) ? afterInvalid : afterInvalid.items;
    assert(rowsAfterInvalid.length === 5, `blocked submit leaked a row; server has ${rowsAfterInvalid.length} rows`);
    steps.push("validate");

    // Fill valid values and submit -> POST /authors.
    fireEvent.change(nameInput, { target: { value: "Margaret Hamilton" } });
    fireEvent.change(bioInput, { target: { value: "Apollo flight software" } });
    fireEvent.change(createdAtInput, { target: { value: "2026-06-15T12:30" } });
    fireEvent.change(currencyInput, { target: { value: "USD" } });
    fireEvent.submit(form);

    await waitFor(
      () => {
        assert(savedRow !== undefined, "create submit did not complete onDone");
      },
      { timeout: 10_000 },
    );
    assert(
      typeof savedRow!["id"] === "number" || typeof savedRow!["id"] === "string",
      `created row missing id: ${JSON.stringify(savedRow)}`,
    );
    createdId = savedRow!["id"] as number | string;
    cleanup();

    // Read back from server via a fresh <MetaList>.
    const listView = mount(React.createElement(MetaList, { entity: "Author" }));
    await waitFor(
      () => {
        const texts = rowNamesInTable(listView.container);
        assert(texts.length === 6, `expected 6 rows after create, got ${texts.length}`);
        assert(
          texts.some((t) => t.includes("Margaret Hamilton")),
          "created author Margaret Hamilton not returned by server list",
        );
      },
      { timeout: 10_000 },
    );
    cleanup();
    steps.push("create");
  }

  // 5. Render edit <MetaForm entity="Author" mode="update" id={createdId} />:
  //    verify writeOnce issuedCurrency is read-only, update name -> PATCH, and read back from server.
  {
    let updatedRow: Row | undefined;
    const view = mount(
      React.createElement(MetaForm, {
        entity: "Author",
        mode: "update",
        id: createdId,
        draft: false,
        onDone: (row: Row) => {
          updatedRow = row;
        },
      }),
    );

    const nameInput = await waitFor(
      () => {
        const el = view.container.querySelector('input[name="name"]') as HTMLInputElement | null;
        assert(el !== null && el.value === "Margaret Hamilton", `edit form not populated yet (value=${el?.value})`);
        return el;
      },
      { timeout: 10_000 },
    );

    // @mutability: "writeOnce" must not render an editable input in edit mode.
    assert(
      view.container.querySelector('input[name="issuedCurrency"]') === null,
      "edit form must not render an editable input for @mutability:writeOnce issuedCurrency",
    );

    fireEvent.change(nameInput, { target: { value: "Margaret H. Hamilton" } });
    fireEvent.submit(view.container.querySelector("form") as HTMLFormElement);

    await waitFor(
      () => {
        assert(updatedRow !== undefined, "edit submit did not complete onDone");
      },
      { timeout: 10_000 },
    );
    cleanup();

    // Read back from server via fresh <MetaRecord> AND fresh <MetaList>.
    const recordView = mount(React.createElement(MetaRecord, { entity: "Author", id: createdId }));
    await waitFor(
      () => {
        const text = recordView.container.textContent ?? "";
        assert(text.includes("Margaret H. Hamilton"), "server MetaRecord did not return updated name");
        assert(text.includes("Apollo flight software"), "server MetaRecord lost bio");
        assert(text.includes("USD"), "server MetaRecord lost writeOnce issuedCurrency USD");
      },
      { timeout: 10_000 },
    );
    cleanup();

    const listView = mount(React.createElement(MetaList, { entity: "Author" }));
    await waitFor(
      () => {
        const texts = rowNamesInTable(listView.container);
        assert(texts.length === 6, `expected 6 rows after edit, got ${texts.length}`);
        assert(
          texts.some((t) => t.includes("Margaret H. Hamilton")),
          "updated author Margaret H. Hamilton not returned by server list",
        );
      },
      { timeout: 10_000 },
    );
    cleanup();
    steps.push("edit");
  }

  console.log(`[runtime-screen] backend=${backend} baseUrl=${baseUrl} steps=${steps.join(",")}`);
}

setTimeout(() => {
  console.error(`[runtime-screen] FAILED backend=${backend} baseUrl=${baseUrl}: not finished after 60s`);
  process.exit(1);
}, 60_000);

try {
  await run();
  process.exit(0);
} catch (error) {
  console.error(`[runtime-screen] FAILED backend=${backend} baseUrl=${baseUrl}:`, error);
  process.exit(1);
}
