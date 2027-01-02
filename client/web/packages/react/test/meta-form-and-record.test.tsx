import "./setup.js";
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { defineScreens, loadMetaModel, type EntityFetcher } from "@metaobjectsdev/runtime-web";
import {
  MetaForm, MetaModelProvider, MetaRecord, ScreensProvider, createMetaActionForm,
} from "../src/index.js";

afterEach(() => {
  cleanup();
});

const EFFECTIVE_MODEL = {
  "metadata.root": {
    package: "shop",
    children: [
      {
        "object.entity": {
          name: "Customer",
          "@title": "Client",
          children: [
            { "source.rdb": { "@table": "customers" } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "name", "@required": true } },
            { "field.string": { name: "email", "@stringFormat": "email" } },
            { "field.timestamp": { name: "updatedAt", "@autoSet": "onUpdate" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            { "group.views": { name: "choice", "@views": ["name"] } },
            { "group.views": { name: "contact", "@title": "Contact", "@views": ["name", "email"] } },
            { "relationship.association": { name: "orders", "@objectRef": "Order", "@cardinality": "many" } },
            { "group.views": { name: "view", "@views": ["name", "email", "orders"] } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Order",
          children: [
            { "source.rdb": { "@table": "orders" } },
            { "field.long": { name: "id" } },
            { "field.long": { name: "customerId", "@required": true } },
            { "field.string": { name: "code", "@required": true, "@maxLength": 12 } },
            { "field.enum": { name: "kind", "@values": ["standard", "express"], "@default": "standard" } },
            { "field.string": { name: "rushNote" } },
            { "field.currency": { name: "total", "@currency": "USD" } },
            {
              "field.enum": {
                name: "status", "@values": ["open", "shipped"], "@default": "open",
                children: [{ "transition.action": { name: "ship", "@from": ["open"], "@to": "shipped" } }],
              },
            },
            { "field.timestamp": { name: "updatedAt", "@autoSet": "onUpdate" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            { "identity.reference": { name: "fkCust", "@fields": ["customerId"], "@references": "Customer" } },
            { "relationship.association": { name: "customer", "@objectRef": "Customer", "@cardinality": "one" } },
            { "validator.presentIff": { name: "rushOnly", "@field": "rushNote", "@when": "kind", "@equals": "express" } },
            { "group.views": { name: "details", "@title": "Details", "@views": ["code", "kind", "rushNote", "total"] } },
            { "group.views": { name: "create", "@views": ["customerId", "details"] } },
            { "group.views": { name: "update", "@views": ["code", "total", "customer.contact"] } },
            { "group.views": { name: "view", "@views": ["code", "customerId", "details", "customer.contact", "ship"] } },
          ],
        },
      },
      {
        "object.value": {
          name: "CancelInput",
          children: [
            { "field.long": { name: "id", "@required": true } },
            { "field.string": { name: "reason", "@required": true } },
          ],
        },
      },
    ],
  },
};

describe("<MetaForm> and <MetaRecord> over /_meta", () => {
  test("<MetaForm> validates in the browser, handles dependent fields, and creates via POST", async () => {
    const model = loadMetaModel(EFFECTIVE_MODEL);
    const calls: { path: string; method?: string; body?: unknown }[] = [];
    const fetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ path, method: init?.method ?? "GET", body });
      if (path.startsWith("/api/customers")) {
        return { rows: [{ id: 7, name: "Acme Corp" }], total: 1 } as T;
      }
      if (path === "/api/orders" && init?.method === "POST") {
        return { id: 101, ...(body as Record<string, unknown>) } as T;
      }
      throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${path}`);
    };
    const screens = defineScreens({ fetcher, baseUrl: "/api" });
    const doneRows: Record<string, unknown>[] = [];

    const ui = render(
      <ScreensProvider screens={screens}>
        <MetaModelProvider model={model}>
          <MetaForm entity="Order" initialValues={{ customerId: 7 }} onDone={(row) => doneRows.push(row)} />
        </MetaModelProvider>
      </ScreensProvider>,
    );

    // Submitting with empty required `code` fails client-side validation before any POST.
    fireEvent.click(ui.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(ui.container.textContent).toContain("Code is required");
    });
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);

    // `rushNote` is hidden when `kind` is "standard" and appears when switched to "express".
    expect(ui.queryByLabelText("Rush Note")).toBeNull();
    fireEvent.change(ui.getByLabelText("Kind"), { target: { value: "express" } });
    const rushInput = await waitFor(() => ui.getByLabelText("Rush Note"));
    fireEvent.change(rushInput, { target: { value: "Same day" } });
    fireEvent.change(ui.getByLabelText("Code"), { target: { value: "ORD-99" } });

    fireEvent.click(ui.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(doneRows.length).toBe(1);
    });
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.path).toBe("/api/orders");
    expect(post.body).toMatchObject({ customerId: 7, code: "ORD-99", kind: "express", rushNote: "Same day" });
  });

  test("<MetaForm> edits a record + joined to-one section with If-Match and builds command @inputRef forms", async () => {
    const model = loadMetaModel(EFFECTIVE_MODEL);
    const patches: { path: string; body: unknown; ifMatch: string | null }[] = [];
    const fetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
      if (path === "/api/orders/5" && (!init?.method || init.method === "GET")) {
        return { id: 5, customerId: 7, code: "ORD-5", total: 1000, status: "open", updatedAt: "2026-01-01T00:00:00Z" } as T;
      }
      if (path === "/api/customers/7" && (!init?.method || init.method === "GET")) {
        return { id: 7, name: "Acme", email: "old@acme.test", updatedAt: "2026-01-02T00:00:00Z" } as T;
      }
      if (init?.method === "PATCH") {
        const headers = new Headers(init.headers);
        const body = JSON.parse(String(init.body));
        patches.push({ path, body, ifMatch: headers.get("If-Match") });
        return { id: path.endsWith("/5") ? 5 : 7, ...body } as T;
      }
      throw new Error(`Unexpected: ${init?.method ?? "GET"} ${path}`);
    };
    const screens = defineScreens({ fetcher, baseUrl: "/api" });
    let saved = false;

    const ui = render(
      <ScreensProvider screens={screens}>
        <MetaModelProvider model={model}>
          <MetaForm entity="Order" mode="update" id={5} onDone={() => { saved = true; }} />
        </MetaModelProvider>
      </ScreensProvider>,
    );

    await waitFor(() => {
      expect((ui.getByLabelText("Code") as HTMLInputElement).value).toBe("ORD-5");
      expect((ui.getByLabelText("Email") as HTMLInputElement).value).toBe("old@acme.test");
    });

    fireEvent.change(ui.getByLabelText("Code"), { target: { value: "ORD-5B" } });
    fireEvent.change(ui.getByLabelText("Email"), { target: { value: "new@acme.test" } });
    fireEvent.click(ui.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(saved).toBe(true);
    });
    expect(patches).toEqual([
      { path: "/api/orders/5", body: { code: "ORD-5B" }, ifMatch: "2026-01-01T00:00:00Z" },
      { path: "/api/customers/7", body: { email: "new@acme.test" }, ifMatch: "2026-01-02T00:00:00Z" },
    ]);

    cleanup();

    // Command `@inputRef` form hides `given` fields and submits them merged with typed fields.
    const submitted: unknown[] = [];
    const CancelForm = createMetaActionForm(model, "CancelInput");
    const cmdUi = render(
      <CancelForm given={{ id: 5 }} draft={false} submitLabel="Confirm cancel" onSubmit={(vals) => submitted.push(vals)} />,
    );
    expect(cmdUi.queryByLabelText("Id")).toBeNull();
    fireEvent.change(cmdUi.getByLabelText("Reason"), { target: { value: "Duplicate" } });
    fireEvent.click(cmdUi.getByRole("button", { name: "Confirm cancel" }));
    await waitFor(() => {
      expect(submitted).toEqual([{ id: 5, reason: "Duplicate" }]);
    });
  });

  test("<MetaForm> PATCHes emptied fields as null and value-object members in their declared types", async () => {
    const model = loadMetaModel({
      "metadata.root": {
        package: "shop",
        children: [
          {
            "object.value": {
              name: "Packing",
              children: [
                { "field.int": { name: "count", "@required": true } },
                { "field.boolean": { name: "fragile" } },
              ],
            },
          },
          {
            "object.entity": {
              name: "Item",
              children: [
                { "source.rdb": { "@table": "items" } },
                { "field.long": { name: "id" } },
                { "field.int": { name: "stock" } },
                { "field.enum": { name: "grade", "@values": ["a", "b"] } },
                { "field.object": { name: "packing", "@objectRef": "Packing", "@storage": "jsonb" } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
              ],
            },
          },
        ],
      },
    });
    const bodies: unknown[] = [];
    const fetcher: EntityFetcher = async <T,>(_path: string, init?: RequestInit): Promise<T> => {
      if (init?.method === "PATCH") bodies.push(JSON.parse(String(init.body)));
      return { id: 1, stock: 3, grade: "a", packing: { count: 2, fragile: false } } as T;
    };
    const ui = render(
      <ScreensProvider screens={defineScreens({ fetcher, baseUrl: "/api" })}>
        <MetaForm entity="Item" model={model} mode="update" id={1} />
      </ScreensProvider>,
    );
    await waitFor(() => {
      expect((ui.getByLabelText("Count") as HTMLInputElement).value).toBe("2");
    });

    fireEvent.change(ui.getByLabelText("Stock"), { target: { value: "" } });
    fireEvent.change(ui.getByLabelText("Grade"), { target: { value: "" } });
    fireEvent.change(ui.getByLabelText("Count"), { target: { value: "5" } });
    fireEvent.click(ui.getByLabelText("Fragile"));
    fireEvent.click(ui.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(bodies).toEqual([{ stock: null, grade: null, packing: { count: 5, fragile: true } }]);
    });
  });

  test("<MetaRecord> renders leading fields, batched references, nested sections, to-one group, and actions", async () => {
    const model = loadMetaModel(EFFECTIVE_MODEL);
    const transitions: string[] = [];
    const fetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
      if (path === "/api/orders/5" && (!init?.method || init.method === "GET")) {
        return { id: 5, customerId: 7, code: "ORD-5", kind: "standard", total: 2500, status: "open" } as T;
      }
      if (path.startsWith("/api/customers?filter")) {
        return { rows: [{ id: 7, name: "Acme Corp" }], total: 1 } as T;
      }
      if (path === "/api/customers/7") {
        return { id: 7, name: "Acme Corp", email: "ops@acme.test" } as T;
      }
      if (path === "/api/orders/5/ship" && init?.method === "POST") {
        transitions.push(path);
        return { id: 5, status: "shipped" } as T;
      }
      throw new Error(`Unexpected: ${init?.method ?? "GET"} ${path}`);
    };
    const screens = defineScreens({ fetcher, baseUrl: "/api" });

    const ui = render(
      <ScreensProvider screens={screens}>
        <MetaModelProvider model={model}>
          <MetaRecord entity="Order" id={5} />
        </MetaModelProvider>
      </ScreensProvider>,
    );

    await waitFor(() => {
      expect(ui.container.textContent).toContain("ORD-5");
      expect(ui.container.textContent).toContain("Acme Corp");
      expect(ui.container.textContent).toContain("ops@acme.test");
      expect(ui.container.textContent).toContain("$25.00");
    });

    fireEvent.click(ui.getByRole("button", { name: "Ship" }));
    await waitFor(() => {
      expect(transitions).toEqual(["/api/orders/5/ship"]);
    });
  });

  test("<MetaForm> starts untouched required booleans without a default at false on create while preserving defaults, optional booleans, and edit mode", async () => {
    const model = loadMetaModel({
      "metadata.root": {
        package: "shop",
        children: [
          {
            "object.entity": {
              name: "Task",
              children: [
                { "source.rdb": { "@table": "tasks" } },
                { "field.long": { name: "id" } },
                { "field.string": { name: "title", "@required": true } },
                { "field.boolean": { name: "done", "@required": true } },
                { "field.boolean": { name: "active", "@required": true, "@default": true } },
                { "field.boolean": { name: "synced", "@required": true, "@dbDefault": "true" } },
                { "field.boolean": { name: "flagged" } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
              ],
            },
          },
        ],
      },
    });
    const requests: { method: string; body: unknown }[] = [];
    const fetcher: EntityFetcher = async <T,>(_path: string, init?: RequestInit): Promise<T> => {
      const method = init?.method ?? "GET";
      if (method === "GET") return { id: 1, title: "Existing", done: true, active: true, synced: true } as T;
      const body = JSON.parse(String(init?.body));
      requests.push({ method, body });
      return { id: 1, ...body } as T;
    };
    const screens = defineScreens({ fetcher, baseUrl: "/api" });

    // Create with no checkboxes touched: required `done` -> false, `@default: true` `active` -> true,
    // `@dbDefault` `synced` and optional `flagged` stay omitted.
    const createUi = render(
      <ScreensProvider screens={screens}>
        <MetaForm entity="Task" model={model} />
      </ScreensProvider>,
    );
    expect((createUi.getByLabelText("Done") as HTMLInputElement).checked).toBe(false);
    expect((createUi.getByLabelText("Active") as HTMLInputElement).checked).toBe(true);
    fireEvent.change(createUi.getByLabelText("Title"), { target: { value: "First" } });
    fireEvent.click(createUi.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(requests).toHaveLength(1);
    });
    expect(requests[0]).toEqual({ method: "POST", body: { title: "First", done: false, active: true } });

    // Second create after reset still starts `done` at false.
    fireEvent.change(createUi.getByLabelText("Title"), { target: { value: "Second" } });
    fireEvent.click(createUi.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(requests).toHaveLength(2);
    });
    expect(requests[1]).toEqual({ method: "POST", body: { title: "Second", done: false, active: true } });
    cleanup();

    // Caller `initialValues` overrides the false starting value on create.
    const initUi = render(
      <ScreensProvider screens={screens}>
        <MetaForm entity="Task" model={model} initialValues={{ title: "Preset", done: true }} />
      </ScreensProvider>,
    );
    expect((initUi.getByLabelText("Done") as HTMLInputElement).checked).toBe(true);
    fireEvent.click(initUi.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(requests).toHaveLength(3);
    });
    expect(requests[2]).toEqual({ method: "POST", body: { title: "Preset", done: true, active: true } });
    cleanup();

    // Edit mode keeps the loaded record and does not PATCH untouched booleans.
    const editUi = render(
      <ScreensProvider screens={screens}>
        <MetaForm entity="Task" model={model} mode="update" id={1} />
      </ScreensProvider>,
    );
    await waitFor(() => {
      expect((editUi.getByLabelText("Title") as HTMLInputElement).value).toBe("Existing");
    });
    expect((editUi.getByLabelText("Done") as HTMLInputElement).checked).toBe(true);
    fireEvent.change(editUi.getByLabelText("Title"), { target: { value: "Renamed" } });
    fireEvent.click(editUi.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(requests).toHaveLength(4);
    });
    expect(requests[3]).toEqual({ method: "PATCH", body: { title: "Renamed" } });
  });

  test("<MetaForm> converts text initialValues for numbers and booleans, rejects invalid text as typed, and omits cleared @dbDefault on create", async () => {
    const model = loadMetaModel({
      "metadata.root": {
        package: "shop",
        children: [
          {
            "object.entity": {
              name: "Job",
              children: [
                { "source.rdb": { "@table": "jobs" } },
                { "field.long": { name: "id" } },
                { "field.string": { name: "title", "@required": true } },
                { "field.string": { name: "code", "@required": true, "@dbDefault": "'JOB-AUTO'" } },
                { "field.int": { name: "retries" } },
                { "field.double": { name: "weight" } },
                { "field.decimal": { name: "rate", "@precision": 8, "@scale": 2 } },
                { "field.currency": { name: "budgetCents", "@currency": "USD" } },
                { "field.boolean": { name: "urgent", "@required": true } },
                { "field.boolean": { name: "notify" } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
              ],
            },
          },
        ],
      },
    });
    const requests: { method: string; body: unknown }[] = [];
    const fetcher: EntityFetcher = async <T,>(_path: string, init?: RequestInit): Promise<T> => {
      const body = JSON.parse(String(init?.body));
      requests.push({ method: init?.method ?? "POST", body });
      return { id: requests.length, ...body } as T;
    };
    const screens = defineScreens({ fetcher, baseUrl: "/api" });

    // Valid text start values become numbers / booleans; decimal stays string; cleared @dbDefault code is omitted.
    const validUi = render(
      <ScreensProvider screens={screens}>
        <MetaForm
          entity="Job"
          model={model}
          initialValues={{
            title: "Nightly",
            retries: "3" as unknown as number,
            weight: "1.5" as unknown as number,
            rate: "0.75",
            budgetCents: "2500" as unknown as number,
            urgent: "true" as unknown as boolean,
            notify: "false" as unknown as boolean,
          }}
        />
      </ScreensProvider>,
    );
    expect((validUi.getByLabelText("Urgent") as HTMLInputElement).checked).toBe(true);
    expect((validUi.getByLabelText("Notify") as HTMLInputElement).checked).toBe(false);
    fireEvent.change(validUi.getByLabelText("Code"), { target: { value: "TEMP" } });
    fireEvent.change(validUi.getByLabelText("Code"), { target: { value: "" } });
    fireEvent.click(validUi.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(requests).toHaveLength(1);
    });
    expect(requests[0]).toEqual({
      method: "POST",
      body: {
        title: "Nightly",
        retries: 3,
        weight: 1.5,
        rate: "0.75",
        budgetCents: 2500,
        urgent: true,
        notify: false,
      },
    });
    cleanup();

    // Invalid text start values are NOT turned into 0 or false: validation rejects them as if typed.
    const invalidUi = render(
      <ScreensProvider screens={screens}>
        <MetaForm
          entity="Job"
          model={model}
          initialValues={{
            title: "Broken",
            retries: "abc" as unknown as number,
            notify: "maybe" as unknown as boolean,
          }}
        />
      </ScreensProvider>,
    );
    fireEvent.click(invalidUi.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(invalidUi.container.textContent).toContain("Must be an integer");
      expect(invalidUi.container.textContent).toContain("Must be a boolean");
    });
    expect(requests).toHaveLength(1);
    cleanup();

    // Empty text start values for optional number/boolean are omitted, not 0 or false.
    const emptyUi = render(
      <ScreensProvider screens={screens}>
        <MetaForm
          entity="Job"
          model={model}
          initialValues={{
            title: "Empty text",
            retries: "" as unknown as number,
            notify: "" as unknown as boolean,
          }}
        />
      </ScreensProvider>,
    );
    fireEvent.click(emptyUi.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(requests).toHaveLength(2);
    });
    expect(requests[1]).toEqual({
      method: "POST",
      body: { title: "Empty text", urgent: false },
    });
  });
});
