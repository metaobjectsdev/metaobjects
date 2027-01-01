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
        { "group.views": { name: "create", "@views": ["title", "pinned"] } },
        { "group.views": { name: "update", "@views": ["title", "pinned"] } },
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

  test("optional boolean left untouched stays omitted on <MetaForm> (generated form sends false)", async () => {
    const { dir, load } = await generateForms(OPTIONAL_BOOLEAN_MODEL);
    dirs.push(dir);
    const { NoteItemForm } = load("NoteItem.form") as {
      NoteItemForm: (props: Record<string, unknown>) => unknown;
    };
    const model = await loadRuntimeModel(OPTIONAL_BOOLEAN_MODEL);

    const generatedPosts: unknown[] = [];
    const genUi = render(
      React.createElement(
        react.ScreensProvider,
        {
          screens: defineScreens({
            fetcher: async <T,>(_path: string, init?: RequestInit): Promise<T> => {
              const body = JSON.parse(String(init?.body));
              generatedPosts.push(body);
              return { id: 1, ...body } as T;
            },
            baseUrl: "/api",
          }),
        },
        React.createElement(NoteItemForm, { submitLabel: "Save" }),
      ),
    );
    fireEvent.change(genUi.getByLabelText(/Title/i), { target: { value: "Plain note" } });
    fireEvent.click(genUi.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(generatedPosts).toHaveLength(1);
    });
    expect(generatedPosts[0]).toEqual({ title: "Plain note", pinned: false });
    cleanup();

    const runtimePosts: unknown[] = [];
    const rtUi = render(
      React.createElement(
        react.ScreensProvider,
        {
          screens: defineScreens({
            fetcher: async <T,>(_path: string, init?: RequestInit): Promise<T> => {
              const body = JSON.parse(String(init?.body));
              runtimePosts.push(body);
              return { id: 2, ...body } as T;
            },
            baseUrl: "/api",
          }),
        },
        React.createElement(react.MetaForm, { entity: "NoteItem", model, submitLabel: "Save" }),
      ),
    );
    fireEvent.change(rtUi.getByLabelText(/Title/i), { target: { value: "Plain note" } });
    fireEvent.click(rtUi.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(runtimePosts).toHaveLength(1);
    });
    expect(runtimePosts[0]).toEqual({ title: "Plain note" });
  });
});
