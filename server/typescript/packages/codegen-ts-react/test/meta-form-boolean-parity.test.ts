import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { InMemoryStringSource, MetaDataLoader, canonicalSerializeEffective } from "@metaobjectsdev/metadata";
import { fromReact, generateForms, react, type Json } from "./generated-forms.js";

const React = fromReact("react");
const { cleanup, fireEvent, render, waitFor } = fromReact("@testing-library/react");
const { defineScreens, loadMetaModel } = await import(
  resolve(import.meta.dir, "../../../../../client/web/packages/runtime-web/src/index.ts")
);

const dirs: string[] = [];
afterEach(() => {
  cleanup();
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

const CHECKLIST_MODEL: Json[] = [
  {
    "object.entity": {
      name: "CheckItem",
      children: [
        { "source.rdb": { "@table": "check_items" } },
        { "field.long": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "field.string": { name: "title", "@required": true } },
        { "field.boolean": { name: "done", "@required": true } },
        { "field.boolean": { name: "active", "@required": true, "@default": true } },
        { "group.views": { name: "create", "@views": ["title", "done", "active"] } },
        { "group.views": { name: "update", "@views": ["title", "done", "active"] } },
      ],
    },
  },
];

const OPTIONAL_BOOLEAN_MODEL: Json[] = [
  {
    "object.entity": {
      name: "NoteItem",
      children: [
        { "source.rdb": { "@table": "note_items" } },
        { "field.long": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "field.string": { name: "title", "@required": true } },
        { "field.boolean": { name: "pinned" } },
        { "field.boolean": { name: "archived", "@default": false } },
        { "group.views": { name: "create", "@views": ["title", "pinned", "archived"] } },
        { "group.views": { name: "update", "@views": ["title", "pinned", "archived"] } },
      ],
    },
  },
];

const FLAT_BOOLEAN_AND_DEFAULT_MODEL: Json[] = [
  {
    "object.entity": {
      name: "FlatItem",
      children: [
        { "source.rdb": { "@table": "flat_items" } },
        { "field.long": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "field.string": { name: "title", "@required": true } },
        { "field.string": { name: "code", "@required": true, "@dbDefault": "'AUTO'" } },
        { "field.boolean": { name: "done", "@required": true } },
        { "field.boolean": { name: "active", "@required": true, "@default": true } },
        { "field.boolean": { name: "synced", "@required": true, "@dbDefault": "true" } },
        { "field.boolean": { name: "pinned" } },
        { "field.boolean": { name: "archived", "@default": false } },
      ],
    },
  },
];

const DB_DEFAULT_AND_TYPED_MODEL: Json[] = [
  {
    "object.entity": {
      name: "Ticket",
      children: [
        { "source.rdb": { "@table": "tickets" } },
        { "field.long": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "field.string": { name: "title", "@required": true } },
        { "field.string": { name: "code", "@required": true, "@dbDefault": "'AUTO'" } },
        { "field.int": { name: "count" } },
        { "field.double": { name: "ratio" } },
        { "field.decimal": { name: "weight", "@precision": 10, "@scale": 2 } },
        { "field.currency": { name: "priceCents", "@currency": "USD" } },
        { "field.boolean": { name: "done", "@required": true } },
        { "field.boolean": { name: "active", "@required": true, "@default": true } },
        { "field.boolean": { name: "synced", "@required": true, "@dbDefault": "true" } },
        { "field.boolean": { name: "pinned" } },
        { "group.views": { name: "create", "@views": ["title", "code", "count", "ratio", "weight", "priceCents", "done", "active", "synced", "pinned"] } },
        { "group.views": { name: "update", "@views": ["title", "code", "count", "ratio", "weight", "priceCents", "done", "active", "synced", "pinned"] } },
      ],
    },
  },
];

async function loadRuntimeModel(children: readonly Json[]) {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "shop", children } })),
  ]);
  expect(errors).toEqual([]);
  return loadMetaModel(canonicalSerializeEffective(root));
}

describe("create form boolean parity between generated form and <MetaForm>", () => {
  test("generated form and <MetaForm> both save an untouched required boolean as false", async () => {
    const { dir, load } = await generateForms(CHECKLIST_MODEL);
    dirs.push(dir);
    const { CheckItemForm } = load("CheckItem.form") as {
      CheckItemForm: (props: Record<string, unknown>) => unknown;
    };
    const model = await loadRuntimeModel(CHECKLIST_MODEL);

    const generatedPosts: unknown[] = [];
    const generatedFetcher = async <T,>(_path: string, init?: RequestInit): Promise<T> => {
      const body = JSON.parse(String(init?.body));
      generatedPosts.push(body);
      return { id: 1, ...body } as T;
    };
    const genUi = render(
      React.createElement(
        react.ScreensProvider,
        { screens: defineScreens({ fetcher: generatedFetcher, baseUrl: "/api" }) },
        React.createElement(CheckItemForm, { submitLabel: "Save" }),
      ),
    );
    fireEvent.change(genUi.getByLabelText(/Title/i), { target: { value: "Write tests" } });
    fireEvent.click(genUi.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(generatedPosts).toHaveLength(1);
    });
    expect(generatedPosts[0]).toEqual({ title: "Write tests", done: false, active: true });
    cleanup();

    const runtimePosts: unknown[] = [];
    const runtimeFetcher = async <T,>(_path: string, init?: RequestInit): Promise<T> => {
      const body = JSON.parse(String(init?.body));
      runtimePosts.push(body);
      return { id: 2, ...body } as T;
    };
    const rtUi = render(
      React.createElement(
        react.ScreensProvider,
        { screens: defineScreens({ fetcher: runtimeFetcher, baseUrl: "/api" }) },
        React.createElement(react.MetaForm, { entity: "CheckItem", model, submitLabel: "Save" }),
      ),
    );
    fireEvent.change(rtUi.getByLabelText(/Title/i), { target: { value: "Write tests" } });
    fireEvent.click(rtUi.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(runtimePosts).toHaveLength(1);
    });
    expect(runtimePosts[0]).toEqual(generatedPosts[0]);
  });

  test("optional boolean left untouched is omitted on create and unchanged on edit, and sends false when touched back to off (generated whole form and <MetaForm>)", async () => {
    const { dir, load } = await generateForms(OPTIONAL_BOOLEAN_MODEL);
    dirs.push(dir);
    const { NoteItemForm } = load("NoteItem.form") as {
      NoteItemForm: (props: Record<string, unknown>) => unknown;
    };
    const model = await loadRuntimeModel(OPTIONAL_BOOLEAN_MODEL);

    const runChecks = async (
      renderForm: (props: Record<string, unknown>) => ReturnType<typeof render>,
    ) => {
      const requests: Array<{ method: string; body: Record<string, unknown> }> = [];
      const fetcher = async <T,>(_path: string, init?: RequestInit): Promise<T> => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        requests.push({ method: init?.method ?? "POST", body });
        return { id: requests.length, ...body } as T;
      };
      const screens = defineScreens({ fetcher, baseUrl: "/api" });

      // 1. Create untouched: optional `pinned` omitted; `@default: false` `archived` sent as false.
      const createUi = renderForm({ screens, submitLabel: "Save" });
      fireEvent.change(createUi.getByLabelText(/Title/i), { target: { value: "Plain note" } });
      fireEvent.click(createUi.getByRole("button", { name: "Save" }));
      await waitFor(() => {
        expect(requests).toHaveLength(1);
      });
      expect(requests[0]).toEqual({ method: "POST", body: { title: "Plain note", archived: false } });

      // 2. Create touched on then back off: `pinned` sends false.
      fireEvent.change(createUi.getByLabelText(/Title/i), { target: { value: "Explicit false" } });
      const pinnedCb = createUi.getByLabelText(/Pinned/i);
      fireEvent.click(pinnedCb);
      fireEvent.click(pinnedCb);
      fireEvent.click(createUi.getByRole("button", { name: "Save" }));
      await waitFor(() => {
        expect(requests).toHaveLength(2);
      });
      expect(requests[1]).toEqual({ method: "POST", body: { title: "Explicit false", pinned: false, archived: false } });

      // 3. Subsequent create after reset without touching `pinned`: omitted again.
      fireEvent.change(createUi.getByLabelText(/Title/i), { target: { value: "After reset" } });
      fireEvent.click(createUi.getByRole("button", { name: "Save" }));
      await waitFor(() => {
        expect(requests).toHaveLength(3);
      });
      expect(requests[2]).toEqual({ method: "POST", body: { title: "After reset", archived: false } });
      cleanup();

      // 4. Create with explicit `initialValues: { pinned: false }`: sends false.
      const initUi = renderForm({ screens, initialValues: { title: "Preset false", pinned: false }, submitLabel: "Save" });
      fireEvent.click(initUi.getByRole("button", { name: "Save" }));
      await waitFor(() => {
        expect(requests).toHaveLength(4);
      });
      expect(requests[3]).toEqual({ method: "POST", body: { title: "Preset false", pinned: false, archived: false } });
      cleanup();

      // 5. Edit with `pinned` absent (e.g. wire.nullMembers: omit) left untouched -> PATCH omits `pinned`.
      const editAbsentUi = renderForm({
        screens,
        mode: "update",
        defaultValues: { id: 1, title: "Old", archived: false },
        submitLabel: "Save",
      });
      fireEvent.change(editAbsentUi.getByLabelText(/Title/i), { target: { value: "Renamed" } });
      fireEvent.click(editAbsentUi.getByRole("button", { name: "Save" }));
      await waitFor(() => {
        expect(requests).toHaveLength(5);
      });
      expect(requests[4]).toEqual({ method: "PATCH", body: { title: "Renamed" } });
      cleanup();

      // 6. Edit with `pinned: null` left untouched -> PATCH omits `pinned`; then touched on + back off -> PATCH sends `pinned: false`.
      const editNullUi = renderForm({
        screens,
        mode: "update",
        defaultValues: { id: 2, title: "Old2", pinned: null, archived: false },
        submitLabel: "Save",
      });
      fireEvent.change(editNullUi.getByLabelText(/Title/i), { target: { value: "Renamed2" } });
      fireEvent.click(editNullUi.getByRole("button", { name: "Save" }));
      await waitFor(() => {
        expect(requests).toHaveLength(6);
      });
      expect(requests[5]).toEqual({ method: "PATCH", body: { title: "Renamed2" } });

      const editPinnedCb = editNullUi.getByLabelText(/Pinned/i);
      fireEvent.click(editPinnedCb);
      fireEvent.click(editPinnedCb);
      fireEvent.click(editNullUi.getByRole("button", { name: "Save" }));
      await waitFor(() => {
        expect(requests).toHaveLength(7);
      });
      expect(requests[6]).toEqual({ method: "PATCH", body: { pinned: false } });
      cleanup();
    };

    await runChecks(({ screens, ...props }) =>
      render(
        React.createElement(
          react.ScreensProvider,
          { screens },
          React.createElement(NoteItemForm, props),
        ),
      ),
    );
    await runChecks(({ screens, ...props }) =>
      render(
        React.createElement(
          react.ScreensProvider,
          { screens },
          React.createElement(react.MetaForm, { entity: "NoteItem", model, ...props }),
        ),
      ),
    );
  });

  test("generated flat React form: untouched optional/@dbDefault booleans omitted, touched-back-to-off sends false, @dbDefault string omitted on create and required on edit", async () => {
    const { dir, load } = await generateForms(FLAT_BOOLEAN_AND_DEFAULT_MODEL);
    dirs.push(dir);
    const { FlatItemForm } = load("FlatItem.form") as {
      FlatItemForm: (props: Record<string, unknown>) => unknown;
    };

    // 1. Create untouched: required `done` -> false, `@default` active/archived -> true/false;
    // optional `pinned`, `@dbDefault` `code` and `synced` omitted.
    const submitted: Record<string, unknown>[] = [];
    const ui1 = render(
      React.createElement(FlatItemForm, { onSubmit: (v: Record<string, unknown>) => submitted.push(v), submitLabel: "Save" }),
    );
    fireEvent.change(ui1.getByLabelText(/Title/i), { target: { value: "Plain" } });
    fireEvent.click(ui1.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(submitted).toHaveLength(1);
    });
    expect(submitted[0]).toEqual({ title: "Plain", done: false, active: true, archived: false });

    // 2. Touching `pinned` on then back off sends `pinned: false`.
    const pinnedCb = ui1.getByLabelText(/Pinned/i);
    fireEvent.click(pinnedCb);
    fireEvent.click(pinnedCb);
    fireEvent.click(ui1.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(submitted).toHaveLength(2);
    });
    expect(submitted[1]).toEqual({ title: "Plain", done: false, active: true, archived: false, pinned: false });
    cleanup();

    // 3. Edit with `pinned` absent left untouched: stays absent (not fabricated as false).
    const editSubmitted: Record<string, unknown>[] = [];
    const ui2 = render(
      React.createElement(FlatItemForm, {
        defaultValues: { id: 1, title: "Old", code: "C1", done: true, active: true, archived: false, synced: true },
        onSubmit: (v: Record<string, unknown>) => editSubmitted.push(v),
        submitLabel: "Save",
      }),
    );
    fireEvent.change(ui2.getByLabelText(/Title/i), { target: { value: "New" } });
    fireEvent.click(ui2.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(editSubmitted).toHaveLength(1);
    });
    expect("pinned" in editSubmitted[0]!).toBe(false);
    cleanup();

    // 4. Edit clearing `@required @dbDefault` code is refused.
    const editRejected: Record<string, unknown>[] = [];
    const ui3 = render(
      React.createElement(FlatItemForm, {
        defaultValues: { id: 1, title: "Old", code: "C1", done: true, active: true, archived: false, synced: true },
        onSubmit: (v: Record<string, unknown>) => editRejected.push(v),
        submitLabel: "Save",
      }),
    );
    fireEvent.change(ui3.getByLabelText(/Code/i), { target: { value: "" } });
    fireEvent.click(ui3.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(ui3.container.querySelectorAll("[role=alert]").length).toBeGreaterThan(0);
    });
    expect(editRejected).toHaveLength(0);
    cleanup();
  });

  test("generated whole form and <MetaForm> both honor @dbDefault on create and convert text initialValues", async () => {
    const { dir, load } = await generateForms(DB_DEFAULT_AND_TYPED_MODEL);
    dirs.push(dir);
    const { TicketForm } = load("Ticket.form") as {
      TicketForm: (props: Record<string, unknown>) => unknown;
    };
    const model = await loadRuntimeModel(DB_DEFAULT_AND_TYPED_MODEL);

    const runChecks = async (
      renderForm: (props: Record<string, unknown>) => ReturnType<typeof render>,
    ) => {
      const posts: Record<string, unknown>[] = [];
      const fetcher = async <T,>(_path: string, init?: RequestInit): Promise<T> => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        posts.push(body);
        return { id: posts.length, ...body } as T;
      };
      const screens = defineScreens({ fetcher, baseUrl: "/api" });

      // 1. Create with @dbDefault string `code` left blank and @dbDefault bool `synced` untouched -> omitted.
      const ui1 = renderForm({ screens, submitLabel: "Save" });
      fireEvent.change(ui1.getByLabelText(/Title/i), { target: { value: "From defaults" } });
      fireEvent.change(ui1.getByLabelText(/Code/i), { target: { value: "X" } });
      fireEvent.change(ui1.getByLabelText(/Code/i), { target: { value: "" } });
      fireEvent.click(ui1.getByRole("button", { name: "Save" }));
      await waitFor(() => {
        expect(posts).toHaveLength(1);
      });
      expect(posts[0]).toEqual({ title: "From defaults", done: false, active: true });
      cleanup();

      // 2. Text initialValues convert numbers and booleans; decimal stays string.
      const ui2 = renderForm({
        screens,
        initialValues: {
          title: "Typed",
          count: "7",
          ratio: "2.5",
          weight: "12.25",
          priceCents: "1500",
          done: "true",
          pinned: "false",
        },
        submitLabel: "Save",
      });
      fireEvent.click(ui2.getByRole("button", { name: "Save" }));
      await waitFor(() => {
        expect(posts).toHaveLength(2);
      });
      expect(posts[1]).toEqual({
        title: "Typed",
        count: 7,
        ratio: 2.5,
        weight: "12.25",
        priceCents: 1500,
        done: true,
        active: true,
        pinned: false,
      });
      cleanup();

      // 3. Invalid text initialValues for number/boolean are NOT turned into 0 or false: refused as typed.
      const ui3 = renderForm({
        screens,
        initialValues: { title: "Bad", count: "abc", pinned: "maybe" },
        submitLabel: "Save",
      });
      fireEvent.click(ui3.getByRole("button", { name: "Save" }));
      await waitFor(() => {
        expect(ui3.container.querySelectorAll("[role=alert]").length).toBeGreaterThanOrEqual(2);
      });
      expect(posts).toHaveLength(2);
      cleanup();
    };

    await runChecks(({ screens, ...props }) =>
      render(
        React.createElement(
          react.ScreensProvider,
          { screens },
          React.createElement(TicketForm, props),
        ),
      ),
    );
    await runChecks(({ screens, ...props }) =>
      render(
        React.createElement(
          react.ScreensProvider,
          { screens },
          React.createElement(react.MetaForm, { entity: "Ticket", model, ...props }),
        ),
      ),
    );
  });
});
