import "./setup.js";
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { StrictMode, type ReactNode } from "react";
import { defineScreens, memoryAddress, webOpen, type EntityFetcher, type UiRelatedListProps } from "@metaobjectsdev/runtime-web";
import {
  RecordRelatedListSection,
  RecordStateNotice,
  RecordToOneGroupSection,
  ScreensProvider,
  defaultComponents,
  useRecordData,
  useReferenceBatchLookup,
  useRelatedListData,
} from "../src/index.js";
import { RelatedListTotalContext } from "../src/record-runtime.js";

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

  test("a related list under its tab does not say its own name again", async () => {
    const screens = defineScreens({
      fetcher: (async <T,>() => ({ rows: [{ id: 1, sku: "A" }], total: 1 }) as T) as EntityFetcher,
      open: webOpen({ address: memoryAddress("/orders/1") }),
    });
    const section = (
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
      />
    );
    const totals: (number | undefined)[] = [];
    const view = render(
      <ScreensProvider screens={screens}>
        <RelatedListTotalContext.Provider value={(n) => totals.push(n)}>{section}</RelatedListTotalContext.Provider>
      </ScreensProvider>,
    );
    await view.findByText("A");
    expect(view.queryAllByRole("heading")).toHaveLength(0);
    expect(view.getByRole("link", { name: "See all" }).getAttribute("href")).toContain("/line_items?");
    expect(view.getByRole("button", { name: "New" })).toBeDefined();
    // The total is told in an effect, which can run after the row shows.
    await waitFor(() => expect(totals).toEqual([1]));
    view.rerender(<ScreensProvider screens={screens}>{section}</ScreensProvider>);
    expect(await view.findAllByRole("heading")).toHaveLength(1);
  });

  test("many-to-many RecordRelatedListSection asks for one row past its page and shows '20+'", async () => {
    const manyRows = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, label: `Tag ${i + 1}` }));
    const requested: string[] = [];
    const fetcher: EntityFetcher = async <T,>(path: string) => {
      requested.push(path);
      return manyRows.slice(0, Number(new URL(path, "http://app.test").searchParams.get("limit"))) as T;
    };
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
      expect(container.querySelector("h3")?.textContent).toContain("20+");
    });
    expect(requested).toEqual(["/api/programs/1/tags?limit=21"]);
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

describe("record-runtime lookups, links, counts and missing inputs", () => {
  const customer = {
    entity: "Customer",
    path: "/customers",
    pkField: "id",
    choice: [{ key: "name", field: "name", view: "text" }],
  };

  function Names({ ids }: { ids: readonly number[] }) {
    const lookup = useReferenceBatchLookup([{ target: customer, ids }]);
    return <div>{ids.map((id) => String(lookup("/customers", id)?.name ?? id)).join(",")}</div>;
  }

  const rowsFor = (path: string) =>
    [7, 8].filter((id) => decodeURIComponent(path).includes(String(id))).map((id) => ({ id, name: `Customer ${id}` }));

  test("a reference name arrives although the effect was cleaned up and run again", async () => {
    const fetcher: EntityFetcher = async <T,>(path: string): Promise<T> => rowsFor(path) as T;
    const { container } = render(
      <StrictMode>
        <ScreensProvider screens={defineScreens({ fetcher })}>
          <Names ids={[7]} />
        </ScreensProvider>
      </StrictMode>,
    );
    await waitFor(() => expect(container.textContent).toBe("Customer 7"));
  });

  test("a reference lookup that failed is asked again when the ids are needed again", async () => {
    let calls = 0;
    const fetcher: EntityFetcher = async <T,>(path: string): Promise<T> => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error("Boom"), { status: 500 });
      return rowsFor(path) as T;
    };
    const screens = defineScreens({ fetcher });
    const element = (ids: number[]) => (
      <ScreensProvider screens={screens}>
        <Names ids={ids} />
      </ScreensProvider>
    );
    const view = render(element([7]));
    await waitFor(() => expect(calls).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    view.rerender(element([7, 8]));
    await waitFor(() => expect(view.container.textContent).toBe("Customer 7,Customer 8"));
  });

  test("a click on a link in a related row opens the link only, not the row as well", async () => {
    const opened: string[] = [];
    const open = Object.assign((place: string, id?: unknown) => void opened.push(`${place}:${String(id)}`), {
      href: (place: string, id?: unknown) => `#/${place}/${String(id)}`,
    });
    const fetcher: EntityFetcher = async <T,>(): Promise<T> =>
      [{ id: 1, code: "A-1", site: "https://acme.test/" }] as T;
    const { container } = render(
      <ScreensProvider screens={defineScreens({ fetcher, open: open as never })}>
        <RecordRelatedListSection
          parentEntity="Program"
          relationName="lines"
          targetEntity="Line"
          targetGroup="list"
          targetPkField="id"
          title="Lines"
          fetchSpec={{ kind: "oneToMany", targetPath: "/lines", fkField: "programId", parentId: 5 }}
          columns={[
            { key: "code", field: "code", label: "Code", view: "text", link: true, linkTarget: "Product.view" },
            { key: "site", field: "site", label: "Site", view: "hotlink" },
          ]}
        />
      </ScreensProvider>,
    );
    await waitFor(() => expect(container.querySelector("tbody a")).not.toBeNull());
    const [code, site] = Array.from(container.querySelectorAll("tbody a"));
    fireEvent.click(code!);
    expect(opened).toEqual(["Product.view:A-1"]);
    fireEvent.click(site!);
    expect(opened).toEqual(["Product.view:A-1"]);
  });

  test("a many-to-many read returns one page and says whether rows exist past it", async () => {
    let available = 0;
    const requested: string[] = [];
    const fetcher: EntityFetcher = async <T,>(path: string): Promise<T> => {
      requested.push(path);
      const limit = Number(new URL(path, "http://app.test").searchParams.get("limit"));
      return Array.from({ length: Math.min(available, limit) }, (_, i) => ({ id: i + 1 })) as T;
    };
    function Related() {
      const { rows, total, hasMore } = useRelatedListData(
        { kind: "manyToMany", sourcePath: "/programs", relationName: "tags", parentId: 5, limit: 3 },
        { screens: defineScreens({ fetcher }) },
      );
      return <div>{`${rows.length}|${total}|${hasMore}`}</div>;
    }
    available = 3;
    const whole = render(<Related />);
    await waitFor(() => expect(whole.container.textContent).toBe("3|3|false"));
    cleanup();
    available = 9;
    const cut = render(<Related />);
    await waitFor(() => expect(cut.container.textContent).toBe("3|undefined|true"));
    expect(requested).toEqual(["/programs/5/tags?limit=4", "/programs/5/tags?limit=4"]);
  });

  test("a read with no fetcher or no id fails with the reason instead of loading for ever", () => {
    function Record({ id }: { id: number | undefined }) {
      const { state } = useRecordData("/items", id);
      return <div>{state.status === "failed" ? state.message : state.status}</div>;
    }
    function Related() {
      const { state } = useRelatedListData({ kind: "oneToMany", targetPath: "/lines", fkField: "programId", parentId: 5 });
      return <div>{state.status === "failed" ? state.message : state.status}</div>;
    }
    expect(render(<Record id={1} />).container.textContent).toContain("No fetcher");
    cleanup();
    expect(render(<Related />).container.textContent).toContain("No fetcher");
    cleanup();
    const fetcher: EntityFetcher = async <T,>(): Promise<T> => ({}) as T;
    const noId = render(
      <ScreensProvider screens={defineScreens({ fetcher })}>
        <Record id={undefined} />
      </ScreensProvider>,
    );
    expect(noId.container.textContent).toContain("No record id");
  });
});
