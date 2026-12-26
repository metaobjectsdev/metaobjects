import "./setup.js";
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { defineScreens, memoryAddress, webOpen, type EntityFetcher, type UiRelatedListProps } from "@metaobjectsdev/runtime-web";
import {
  RecordRelatedListSection,
  RecordStateNotice,
  RecordToOneGroupSection,
  ScreensProvider,
  defaultComponents,
  useRecordData,
} from "../src/index.js";

afterEach(() => {
  cleanup();
});

describe("record-runtime hooks and parts", () => {
  test("useRecordData transitions through reading -> ready / gone / refused / failed", async () => {
    const fetcher: EntityFetcher = async <T,>(path: string): Promise<T> => {
      if (path === "/api/items/1") return { id: 1, title: "Found" } as T;
      if (path === "/api/items/404") throw Object.assign(new Error("Not found"), { status: 404, body: { error: "not_found" } });
      if (path === "/api/items/403") throw Object.assign(new Error("Forbidden"), { status: 403, body: { error: "forbidden" } });
      throw Object.assign(new Error("Boom"), { status: 500 });
    };
    const screens = defineScreens({ fetcher, baseUrl: "/api" });

    function Probe({ id }: { id: number }) {
      const res = useRecordData<{ id: number; title: string }>("/items", id);
      if (res.state.status !== "ready") {
        return <RecordStateNotice state={res.state} entity="Item" words={screens.words} />;
      }
      return <div data-ready="true">{res.record?.title}</div>;
    }

    const r1 = render(
      <ScreensProvider screens={screens}>
        <Probe id={1} />
      </ScreensProvider>,
    );
    await waitFor(() => expect(r1.container.querySelector('[data-ready="true"]')?.textContent).toBe("Found"));
    cleanup();

    const r404 = render(
      <ScreensProvider screens={screens}>
        <Probe id={404} />
      </ScreensProvider>,
    );
    await waitFor(() => expect(r404.container.querySelector('[data-state="gone"]')).not.toBeNull());
    cleanup();

    const r403 = render(
      <ScreensProvider screens={screens}>
        <Probe id={403} />
      </ScreensProvider>,
    );
    await waitFor(() => expect(r403.container.querySelector('[data-state="refused"]')).not.toBeNull());
    cleanup();

    const r500 = render(
      <ScreensProvider screens={screens}>
        <Probe id={500} />
      </ScreensProvider>,
    );
    await waitFor(() => expect(r500.container.querySelector('[data-state="failed"]')).not.toBeNull());
  });

  test("RecordRelatedListSection applies shared file parts, words, empty state, and can() gating", async () => {
    const fetcher: EntityFetcher = async <T,>() => ({ rows: [], total: 0 }) as T;
    const addr = memoryAddress("/orders/1");
    const open = webOpen({ address: addr });
    const screens = defineScreens({
      fetcher,
      baseUrl: "/api",
      open,
      can: (perm) => perm !== "LineItem.create",
      parts: {
        ...defaultComponents,
        RelatedList: (props: UiRelatedListProps<ReactNode>) => (
          <div data-custom-related="true">
            <h4>{props.title}</h4>
            {props.isEmpty ? props.emptyState : props.children}
            {props.onCreate !== undefined && <button type="button">New</button>}
          </div>
        ),
      },
      words: {
        "Order.items.title": "Order Lines",
        "LineItem.list.empty": "No lines yet.",
      },
    });

    const { container } = render(
      <ScreensProvider screens={screens}>
        <RecordRelatedListSection
          parentEntity="Order"
          relationName="items"
          targetEntity="LineItem"
          targetGroup="list"
          targetPkField="id"
          title="Items"
          fetchSpec={{ kind: "oneToMany", targetPath: "/line_items", fkField: "orderId", parentId: 1 }}
          columns={[{ key: "sku", field: "sku", label: "Sku", view: "text" }]}
          backRefField="orderId"
          createEntity="LineItem"
          createParentField="orderId"
          createPermission="LineItem.create"
        />
      </ScreensProvider>,
    );

    await waitFor(() => {
      expect(container.querySelector('[data-custom-related="true"] h4')?.textContent).toBe("Order Lines");
      expect(container.textContent).toContain("No lines yet.");
    });
    // `can("LineItem.create") === false` hides the New button.
    expect(container.querySelector("button")).toBeNull();
  });

  test("many-to-many RecordRelatedListSection omits See all and shows '20 of N' when >20 rows", async () => {
    const manyRows = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, label: `Tag ${i + 1}` }));
    const fetcher: EntityFetcher = async <T,>() => manyRows as T;
    const screens = defineScreens({
      fetcher,
      baseUrl: "/api",
      open: webOpen({ address: memoryAddress("/programs/1") }),
    });

    const { container } = render(
      <ScreensProvider screens={screens}>
        <RecordRelatedListSection
          parentEntity="Program"
          relationName="tags"
          targetEntity="Tag"
          targetGroup="list"
          targetPkField="id"
          title="Tags"
          fetchSpec={{ kind: "manyToMany", sourcePath: "/programs", relationName: "tags", parentId: 1 }}
          columns={[{ key: "label", field: "label", label: "Label", view: "text" }]}
          createEntity="ProgramTag"
          createParentField="programId"
        />
      </ScreensProvider>,
    );

    await waitFor(() => {
      expect(container.querySelectorAll("tbody tr").length).toBe(20);
      expect(container.querySelector("h3")?.textContent).toContain("20 of 25");
    });
    expect(container.querySelector("a.metaobjects-related-list-see-all")).toBeNull();
  });

  test("RecordToOneGroupSection fetches target record and isolates 403 refusal", async () => {
    const fetcher: EntityFetcher = async <T,>(path: string): Promise<T> => {
      if (path === "/api/customers/10") return { id: 10, name: "Acme", email: "hi@acme.test" } as T;
      throw Object.assign(new Error("Forbidden"), { status: 403, body: { error: "forbidden" } });
    };
    const screens = defineScreens({ fetcher, baseUrl: "/api" });
    const fields = [
      { key: "name", field: "name", label: "Name", view: "text" },
      { key: "email", field: "email", label: "Email", view: "text" },
    ];

    const ok = render(
      <ScreensProvider screens={screens}>
        <RecordToOneGroupSection
          targetEntity="Customer"
          targetPath="/customers"
          targetGroup="contact"
          fkValue={10}
          fields={fields}
        />
      </ScreensProvider>,
    );
    await waitFor(() => {
      expect(ok.container.textContent).toContain("Acme");
      expect(ok.container.textContent).toContain("hi@acme.test");
    });
    cleanup();

    const denied = render(
      <ScreensProvider screens={screens}>
        <RecordToOneGroupSection
          targetEntity="Customer"
          targetPath="/customers"
          targetGroup="contact"
          fkValue={99}
          fields={fields}
        />
      </ScreensProvider>,
    );
    await waitFor(() => {
      expect(denied.container.querySelector('[data-state="refused"]')).not.toBeNull();
    });
  });
});
