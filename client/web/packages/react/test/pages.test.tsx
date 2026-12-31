// The record page, the drawer beside a list, the tabs, and the pages an address names.
import "./setup.js";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { useEffect, type ReactElement, type ReactNode } from "react";
import {
  defineScreens,
  memoryAddress,
  webOpen,
  type EntityFetcher,
  type RecordKey,
  type UiRecordProps,
} from "@metaobjectsdev/runtime-web";
import {
  FormPage,
  ListPage,
  RecordPage,
  ScreenRoutes,
  ScreensProvider,
  defaultComponents,
  useOptionalScreens,
  type OpenRowHooks,
  type RecordPageSlots,
  type RecordPageSpec,
} from "../src/index.js";

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(globalThis, "matchMedia");
});

interface Book { id: number; title: string; status: string; chapters: number }
const BOOKS: Book[] = [1, 2, 3].map((id) => ({ id, title: `Book ${id}`, status: "OPEN", chapters: id * 10 }));

const SPEC: RecordPageSpec<Book> = {
  entity: "Book",
  path: "/books",
  titleField: "title",
  listPlace: "Book.list",
  related: [
    { key: "chapters", title: "Chapters", words: ["Book.chapters.title"], count: (b) => b.chapters },
    { key: "loans", title: "Loans", content: (_b, { onTotal }) => <Loans onTotal={onTotal} /> },
  ],
};
let loansRead = 0;
function Loans({ onTotal }: { onTotal: (n: number) => void }): ReactElement {
  useEffect(() => { loansRead += 1; onTotal(65); }, []);
  return <p>loans here</p>;
}

/** What the generator writes, in short: it draws the `Record` part of the mounted screens. */
function BookRecord({ record }: { record: Book }): ReactElement {
  const Part = (useOptionalScreens()?.parts?.Record ?? defaultComponents.Record) as (p: UiRecordProps<ReactNode>) => ReactElement;
  const Action = defaultComponents.Action;
  return (
    <Part
      entity="Book"
      title="Book"
      actions={["update", "lend", "delete"].map((n) => <Action key={n} name={n} label={n} confirm={n === "delete" ? "Sure?" : undefined} onRun={() => {}} />)}
      fields={[{ key: "status", label: "Status", value: record.status }, { key: "title", label: "Title", value: record.title }]}
      sections={[
        { key: "money", title: "Money", fields: [{ key: "price", label: "Price", value: "$4" }] },
        { key: "chapters", content: <p>chapters of {record.title}</p> },
        { key: "loans", content: null },
      ]}
    />
  );
}

function setup(at: string, options: { slots?: RecordPageSlots<Book>; narrow?: boolean; page?: object; words?: object; fail?: () => boolean } = {}) {
  if (options.narrow === true) {
    globalThis.matchMedia = (() => ({ matches: true, addEventListener() {}, removeEventListener() {} })) as never;
  }
  const address = memoryAddress(at);
  const reads: string[] = [];
  const fetcher: EntityFetcher = async <T,>(path: string): Promise<T> => {
    reads.push(path);
    if (options.fail?.() === true) throw new Error("the server is away");
    const book = BOOKS.find((b) => path === `/books/${b.id}`);
    if (book === undefined) throw Object.assign(new Error("HTTP 404"), { status: 404 });
    return book as T;
  };
  const screens = defineScreens({
    fetcher, open: webOpen({ address, places: ["Book.list", "Book.view"] }), page: options.page, words: options.words,
  } as never);
  const Record = ({ recordKey, layout }: { recordKey?: RecordKey; layout?: "page" | "drawer" }): ReactElement => (
    <RecordPage<Book> spec={SPEC} recordKey={recordKey} layout={layout} {...options.slots}>
      {(record) => <BookRecord record={record} />}
    </RecordPage>
  );
  const Table = ({ onRowClick, onRowKeys, table }: Partial<OpenRowHooks<Book>>): ReactElement => {
    useEffect(() => onRowKeys?.(BOOKS.map((b) => b.id)), []);
    return (
      <ul>
        {BOOKS.map((b) => (
          <li key={b.id} aria-current={table?.isCurrent?.(b) === true}>
            <button type="button" onClick={() => onRowClick?.(b)}>{`row ${b.id}`}</button>
          </li>
        ))}
      </ul>
    );
  };
  const List = (): ReactElement => (
    <ListPage<Book>
      spec={{ entity: "Book", group: "list", keyFields: ["id"], viewPlace: "Book.view" }}
      description="All of them"
      actions={<button type="button">Import</button>}
      record={(key) => <Record recordKey={key} layout="drawer" />}
    >
      {(hooks) => <Table {...hooks} />}
    </ListPage>
  );
  const view = render(
    <ScreensProvider screens={screens as never}>
      <ScreenRoutes pages={{ "Book.list": List, "Book.view": Record }} otherwise={<p>no such page</p>} />
    </ScreensProvider>,
  );
  return { view, address, reads };
}

const key = (name: string, target: Element = document.activeElement!): void => { fireEvent.keyDown(target, { key: name }); };

describe("a record page", () => {
  test("has the record's title, its facts, one action with the rest under More actions, and a way back", async () => {
    const { view, address, reads } = setup("/books/2", { slots: { facts: ["price"], omit: ["title"], extras: <p>my own</p> } });
    const title = await view.findByRole("heading", { level: 1 });
    expect(title.textContent).toBe("Book 2");
    expect(reads).toEqual(["/books/2"]);
    expect(view.container.querySelector(".metaobjects-page-facts")?.textContent).toBe("Price$4");
    // A fact stands once, and a section with nothing left in it goes.
    expect(view.queryByText("Money") === null).toBe(true);
    expect(view.container.querySelector('[data-field="title"]') === null).toBe(true);
    expect(view.getByText("my own")).toBeDefined();

    const names = (): (string | null)[] => within(view.container.querySelector("header")!).getAllByRole("button").map((b) => b.textContent);
    expect(names()).toEqual(["update", "More actions"]);
    fireEvent.click(view.getByRole("button", { name: "More actions" }));
    expect(names()).toEqual(["update", "More actions", "lend", "delete"]);
    // The question an action asks closes on its own; the next Escape closes the actions.
    fireEvent.click(view.getByRole("button", { name: "delete" }));
    key("Escape", view.getByText("Sure?"));
    expect(names()).toEqual(["update", "More actions", "lend", "delete"]);
    key("Escape", view.getByRole("button", { name: "lend" }));
    expect(names()).toEqual(["update", "More actions"]);
    expect(document.activeElement?.textContent).toBe("More actions");

    fireEvent.click(view.getByRole("link", { name: "Back" }));
    expect(address.current()).toBe("/books");
    await view.findByText("All of them");
  });

  test("names the actions beside the title, and takes the application's own", async () => {
    const { view } = setup("/books/2", {
      slots: { leadActions: ["lend"], actions: (b, defaults) => [...defaults, <button key="p" type="button">{`Print ${b.id}`}</button>] },
    });
    await view.findByRole("heading", { level: 1 });
    expect(within(view.container.querySelector("header")!).getAllByRole("button").map((b) => b.textContent)).toEqual(["lend", "More actions"]);
    fireEvent.click(view.getByRole("button", { name: "More actions" }));
    expect(view.getByRole("button", { name: "Print 2" })).toBeDefined();
  });

  test("shows related lists as tabs with counts, by mouse, keyboard and address", async () => {
    loansRead = 0;
    const { view, address } = setup("/books/2", { slots: { tabs: { notes: { title: "Notes", content: () => <p>my notes</p> } } } });
    await view.findByRole("heading", { level: 1 });
    const tabs = (): string[] => view.getAllByRole("tab").map((t) => `${t.textContent}${t.getAttribute("aria-selected") === "true" ? "*" : ""}`);
    expect(tabs()).toEqual(["Chapters 20*", "Loans", "Notes"]);
    expect(view.getByRole("tabpanel", { name: /Chapters/ }).textContent).toBe("chapters of Book 2");
    expect(loansRead).toBe(0);

    view.getByRole("tab", { name: /Chapters/ }).focus();
    key("ArrowRight");
    expect(document.activeElement?.getAttribute("role")).toBe("tab");
    await waitFor(() => expect(tabs()).toEqual(["Chapters 20", "Loans 65*", "Notes"]));
    expect(address.current()).toBe("/books/2?tab=loans");
    key("End");
    expect(view.getByRole("tabpanel").textContent).toBe("my notes");
    key("ArrowRight");
    expect(tabs()[0]).toBe("Chapters 20*");
    fireEvent.click(view.getByRole("tab", { name: /Loans/ }));
    // Shown before: it is not read again.
    expect(loansRead).toBe(1);
  });

  test("opens on the tab of the address", async () => {
    const { view } = setup("/books/2?tab=loans");
    await waitFor(() => expect(view.getByRole("tab", { selected: true }).textContent).toBe("Loans 65"));
  });

  test("a tab can be renamed or taken away, and words win over the model's title", async () => {
    const { view } = setup("/books/2", {
      slots: { tabs: { loans: false } },
      words: { "Book.chapters.title": "Kapitel", "Book.view.title": (b: Book) => `Buch ${b.id}` },
    });
    expect((await view.findByRole("heading", { level: 1 })).textContent).toBe("Buch 2");
    expect(view.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Kapitel 20"]);
  });

  test("another record on the same page starts without the last one's counts", () => {
    const page = (book: Book): ReactElement => (
      <RecordPage<Book> spec={SPEC} record={book} tabParameter={false}>{(record) => <BookRecord record={record} />}</RecordPage>
    );
    const view = render(page(BOOKS[1]!));
    fireEvent.click(view.getByRole("tab", { name: /Loans/ }));
    expect(view.getByRole("tab", { selected: true }).textContent).toBe("Loans 65");
    fireEvent.click(view.getByRole("tab", { name: /Chapters/ }));
    view.rerender(page(BOOKS[2]!));
    expect(view.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Chapters 30", "Loans"]);
  });

  test("a record that is gone, and one that could not be read", async () => {
    const gone = setup("/books/9");
    await waitFor(() => expect(gone.view.container.querySelector('[data-state="gone"]') !== null).toBe(true));
    expect(gone.view.getByRole("link", { name: "Back" })).toBeDefined();
    gone.view.unmount();
    let away = true;
    const { view } = setup("/books/2", { fail: () => away });
    const again = await view.findByRole("button", { name: "Try again" });
    away = false;
    fireEvent.click(again);
    expect((await view.findByRole("heading", { level: 1 })).textContent).toBe("Book 2");
  });

  test("takes the application's class names, and then none of the built-in style", async () => {
    const { view } = setup("/books?open=2", {
      page: { attrs: { drawer: { className: "sheet", "data-testid": "sheet" }, title: ({ layout }: { layout?: string }) => ({ className: `t-${layout}` }) }, labels: { close: "Schließen" } },
    });
    await waitFor(() => expect(view.container.querySelector(".t-drawer")?.textContent).toBe("Book 2"));
    const sheet = view.getByTestId("sheet");
    expect(sheet.className).toBe("sheet");
    expect(sheet.getAttribute("style")).toBeNull();
    expect(view.getByRole("button", { name: "Schließen" })).toBeDefined();
  });
});

describe("a drawer beside a list", () => {
  test("a row opens it in the address; Back closes it; the list and its filters stay", async () => {
    const { view, address } = setup("/books?Book.list.sort=title:asc");
    expect(view.getByRole("heading", { level: 1 }).textContent).toBe("Books");
    const row = view.getByRole("button", { name: "row 2" });
    row.focus();
    fireEvent.click(row);
    expect(address.current()).toBe("/books?Book.list.sort=title:asc&open=2");
    const drawer = await view.findByRole("dialog", { name: "Book 2" });
    expect(drawer.contains(document.activeElement)).toBe(true);
    expect(view.container.querySelector('li[aria-current="true"]')?.textContent).toBe("row 2");
    expect(view.queryAllByRole("tab").length).toBe(0);
    await waitFor(() => expect(within(drawer).getByRole("region", { name: "Loans" }).textContent).toContain("65"));
    act(() => address.back());
    expect(view.queryByRole("dialog") === null).toBe(true);
    expect(address.current()).toBe("/books?Book.list.sort=title:asc");
    expect(document.activeElement?.textContent).toBe("row 2");
    act(() => address.forward());
    expect(view.queryByRole("dialog") !== null).toBe(true);
  });

  test("arrows step through the rows, Tab stays inside, Escape closes", async () => {
    const { view, address } = setup("/books?open=2");
    const drawer = await view.findByRole("dialog", { name: "Book 2" });
    key("ArrowDown");
    expect(address.current()).toBe("/books?open=3");
    await view.findByRole("dialog", { name: "Book 3" });
    key("ArrowDown");
    expect(address.current()).toBe("/books?open=3");
    expect(view.getByRole("button", { name: "Next" }).getAttribute("aria-disabled")).toBe("true");
    key("ArrowUp");
    key("ArrowUp");
    expect(address.current()).toBe("/books?open=1");
    await view.findByRole("dialog", { name: "Book 1" });

    view.getByRole("button", { name: "Previous" }).focus();
    fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey: true });
    expect(drawer.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.textContent).toBe("More actions");
    key("Tab");
    expect(document.activeElement?.textContent).toBe("Previous");
    // One entry in the history for all of it.
    expect(address.history.length).toBe(1);
    key("Escape");
    expect(view.queryByRole("dialog") === null).toBe(true);
    expect(address.current()).toBe("/books");
  });

  test("a question asked in the drawer keeps its own Escape", async () => {
    const { view } = setup("/books?open=2");
    const drawer = await view.findByRole("dialog", { name: "Book 2" });
    fireEvent.click(within(drawer).getByRole("button", { name: "More actions" }));
    fireEvent.click(within(drawer).getByRole("button", { name: "delete" }));
    key("Escape", view.getByText("Sure?"));
    expect(view.queryByRole("dialog", { name: "Book 2" }) !== null).toBe(true);
  });

  test("goes to the record's own page", async () => {
    const { view, address } = setup("/books?open=2");
    await view.findByRole("dialog", { name: "Book 2" });
    const link = view.getByRole("link", { name: "Open page" });
    expect(link.getAttribute("href")).toBe("/books/2");
    fireEvent.click(link);
    expect(address.current()).toBe("/books/2");
    expect((await view.findByRole("heading", { level: 1 })).textContent).toBe("Book 2");
  });

  test("on a phone a row does not open beside the list", () => {
    const { view, address } = setup("/books", { narrow: true });
    fireEvent.click(view.getByRole("button", { name: "row 2" }));
    expect(address.current()).toBe("/books");
  });
});

test("saving goes to the list when the record has no page", () => {
  const address = memoryAddress("/books/new");
  const screens = defineScreens({ open: webOpen({ address, places: ["Book.list", "Book.create"], onlyPlaces: true }) } as never);
  const view = render(
    <FormPage screens={screens as never} spec={{ entity: "Book", kind: "create", viewPlace: "Book.view", listPlace: "Book.list" }}>
      {(saved) => <button type="button" onClick={() => saved(7)}>save</button>}
    </FormPage>,
  );
  fireEvent.click(view.getByRole("button", { name: "save" }));
  expect(address.current()).toBe("/books");
});

test("an address without a page", () => {
  expect(setup("/nowhere/at/all").view.getByText("no such page")).toBeDefined();
});
