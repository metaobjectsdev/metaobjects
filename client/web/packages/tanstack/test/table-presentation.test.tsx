import "./setup.js";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ColumnDef } from "@tanstack/react-table";
import type { ReactNode } from "react";
import {
  defineScreens,
  memoryAddress,
  webOpen,
  type EntityFetcher,
  type GridPresentation,
} from "@metaobjectsdev/runtime-web";
import { EntityListView, useGridTable, type DataGridProps, type EntityListHooks, type ListSpec } from "../src/index.js";

interface Book { id: number; title: string; genre: string; pages: number }

const BOOKS: Book[] = Array.from({ length: 65 }, (_, i) => ({
  id: i + 1, title: `Book ${i + 1}`, genre: i % 2 === 0 ? "crime" : "travel", pages: 100 + i,
}));
const COLUMNS: ColumnDef<Book>[] = [
  { accessorKey: "title", header: "Title", meta: { view: "text" } },
  { accessorKey: "genre", header: "Genre", meta: { view: "text", filter: { field: "genre", kind: "choice", ops: ["eq", "in"], options: [{ value: "crime", label: "Crime" }, { value: "travel", label: "Travel" }] } } },
  { accessorKey: "pages", header: "Pages", meta: { view: "text" } },
  { accessorKey: "id", header: "Number", meta: { view: "text", sortable: false } },
];
const SPEC: ListSpec = {
  object: "Book", path: "/books", keyFields: ["id"], filterable: true, pageSize: 50, view: { place: "Book.view" },
};

const restore = globalThis.matchMedia;
afterEach(() => { cleanup(); globalThis.matchMedia = restore; });

function phone(): void {
  globalThis.matchMedia = ((query: string) => ({
    matches: true, media: query, addEventListener() {}, removeEventListener() {},
  })) as unknown as typeof globalThis.matchMedia;
}

function mount(table: GridPresentation<Book, ReactNode> | undefined, hooks: Partial<EntityListHooks<Book>> = {}, parts?: object) {
  const calls: string[] = [];
  const fetcher = (async (path: string) => {
    const asked = decodeURIComponent(path);
    calls.push(asked);
    const genre = /filter\[genre\](?:\[(?:eq|in)\](?:\[\d*\])?)?=(\w+)/.exec(asked)?.[1];
    const word = /search=(\w+)/.exec(asked)?.[1];
    const found = BOOKS.filter((b) => (genre === undefined || b.genre === genre) && (word === undefined || b.title.includes(word)));
    const at = Number(/after=(\d+)/.exec(asked)?.[1] ?? 0);
    const limit = Number(/limit=(\d+)/.exec(asked)?.[1] ?? 25);
    return { rows: found.slice(at, at + limit), total: found.length, next: at + limit < found.length ? String(at + limit) : null };
  }) as EntityFetcher;
  const address = memoryAddress("/books");
  const paths = { "Book.list": "/books" };
  const screens = defineScreens({
    fetcher, baseUrl: "", open: webOpen({ address, paths }), grid: { paging: "cursor", total: true }, ...(parts !== undefined ? { parts } : {}),
  } as never);
  render(
    <EntityListView<Book> spec={SPEC} group="list" baseColumns={COLUMNS} screens={screens as never} table={table} gridState={false} {...hooks} />,
  );
  return { calls, address };
}

describe("a list's table with a presentation", () => {
  test("takes class names, test ids, and attributes by row and by cell", async () => {
    mount({
      attrs: {
        table: { className: "tbl", "data-testid": "books" },
        row: ({ row }) => ({ "data-testid": `row-${row!.id}`, className: row!.pages > 102 ? "long" : "short" }),
        cell: ({ row, column }) => (column === "pages" ? { "data-pages": row!.pages } : undefined),
        headCell: ({ column }) => ({ "data-column": column }),
      },
    });
    const table = await screen.findByTestId("books");
    expect(table.className).toBe("tbl");
    const row = await screen.findByTestId("row-4");
    expect(row.className).toBe("long");
    expect(row.querySelector("[data-pages]")!.textContent).toBe("103");
    expect(table.querySelector("th[data-column=genre]")).not.toBeNull();
  });

  test("a row is a real link to its page, and the whole row can be pressed", async () => {
    const pressed: number[] = [];
    mount({}, { onRowClick: (b) => { pressed.push(b.id); } });
    const link = await screen.findByRole("link", { name: "Book 2" });
    expect(link.getAttribute("href")).toBe("/books/2");
    fireEvent.click(link);
    fireEvent.click(link.closest("tr")!.lastElementChild!);
    expect(pressed).toEqual([2, 2]);
    // The browser opens a new tab itself.
    fireEvent.click(link, { ctrlKey: true });
    expect(pressed).toEqual([2, 2]);
    // One stop for the keyboard, not two.
    expect(link.closest("tr")!.hasAttribute("tabindex")).toBe(false);
  });

  test("marks the open row", async () => {
    mount({ isCurrent: (b) => b.id === 3 });
    await screen.findByText("Book 3");
    const current = document.querySelectorAll("[aria-current=true]");
    expect(current).toHaveLength(1);
    expect(current[0]!.textContent).toContain("Book 3");
  });

  test("shows each filter as words with a way to take it off, the application's own among them", async () => {
    const taken: string[] = [];
    mount({ extraChips: [{ id: "shelf", label: "Shelf: top", onRemove: () => taken.push("shelf") }] });
    await screen.findByText("Book 1");
    fireEvent.click(screen.getByRole("button", { name: "Filters" }));
    fireEvent.change(screen.getByLabelText("Genre filter value"), { target: { value: "crime" } });
    await screen.findByText("Genre: Crime");
    const chips = screen.getByRole("list", { name: "Filters" });
    expect(within(chips).getByText("Shelf: top")).toBeTruthy();
    fireEvent.click(within(chips).getByRole("button", { name: "Remove Shelf: top" }));
    expect(taken).toEqual(["shelf"]);
    await waitFor(() => expect(screen.queryByText("Book 2") === null).toBe(true));
    fireEvent.click(within(chips).getByRole("button", { name: "Remove Genre: Crime" }));
    await screen.findByText("Book 2");
  });

  test("an empty answer to a filter offers to clear it, and one without a filter does not", async () => {
    const { calls } = mount({}, { emptyState: "No books yet." });
    await screen.findByText("Book 1");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zebra" } });
    await screen.findByText("Nothing matches these filters.");
    expect(screen.queryByText("No books yet.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear the filters" }));
    await screen.findByText("Book 1");
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");
    expect(calls.at(-1)).not.toContain("search=");
  });

  test("the simple pager says the range and the total", async () => {
    const { calls } = mount({ pager: "simple" });
    await screen.findByText("1–50 of 65");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("51–65 of 65");
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    await screen.findByText("1–50 of 65");
    expect(calls).toHaveLength(3);
  });

  test("the pager Next and Previous buttons accept class names and test ids from attrs", async () => {
    mount({
      pager: "simple",
      attrs: {
        pagerPrevious: { className: "pager-btn prev", "data-testid": "books-prev" },
        pagerNext: { className: "pager-btn next", "data-testid": "books-next" },
      },
    });
    await screen.findByText("1–50 of 65");
    const prev = screen.getByTestId("books-prev");
    const next = screen.getByTestId("books-next");
    expect(prev.className).toBe("pager-btn prev");
    expect(next.className).toBe("pager-btn next");
    fireEvent.click(next);
    await screen.findByText("51–65 of 65");
  });

  test("the compact table has no search and no filters, and says how many rows it has", async () => {
    mount({ compact: true }, { filter: { genre: { eq: "crime" } } });
    await screen.findByText("33 rows");
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Filters" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
  });

  test("on a phone the rows are cards with the chosen columns, a link and the order", async () => {
    phone();
    const { calls } = mount({ cards: ["title", "pages"], attrs: { card: ({ row }) => ({ "data-testid": `card-${row!.id}` }) } });
    const card = await screen.findByTestId("card-1");
    expect(screen.queryByRole("table")).toBeNull();
    expect(within(card).getByRole("link", { name: "Book 1" })).toBeTruthy();
    expect(card.querySelector("dt")!.textContent).toBe("Pages");
    expect(card.textContent).not.toContain("crime");
    fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "desc:title" } });
    await waitFor(() => expect(calls.at(-1)).toContain("sort=title:desc"));
  });

  test("a card keeps its link when the application names other columns", async () => {
    phone();
    mount({ cards: ["genre"] });
    expect(await screen.findByRole("link", { name: "Book 1" })).toBeTruthy();
  });

  test("shows placeholder rows before the first answer", async () => {
    mount({ skeletonRows: 3, attrs: { skeleton: { className: "wait" } } });
    expect(document.querySelectorAll("tr.wait")).toHaveLength(3);
    await screen.findByText("Book 1");
    expect(document.querySelectorAll("tr.wait")).toHaveLength(0);
  });

  test("a list without a presentation draws no link, no chips and no cards", async () => {
    phone();
    mount(undefined);
    await screen.findByText("Book 1");
    expect(screen.getByRole("table")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
    expect(document.querySelector("tbody tr")!.getAttribute("tabindex")).toBe("0");
  });
});

test("an application's own markup uses the same state through the hook", async () => {
  function OwnGrid(props: DataGridProps): ReactNode {
    const grid = useGridTable(props as never);
    return (
      <div>
        {grid.headings.map((h) => <button key={h.id} type="button" onClick={h.onSort}>{h.label}</button>)}
        {grid.rows.map((r) => <article key={r.id} {...r.props}>{r.cells.map((c) => <span key={c.id}>{c.content}</span>)}</article>)}
        <footer>{grid.range}</footer>
      </div>
    );
  }
  const { calls } = mount({}, {}, { DataGrid: OwnGrid });
  await screen.findByText("1–50 of 65");
  expect(screen.getAllByRole("article")).toHaveLength(50);
  expect(screen.getByRole("link", { name: "Book 1" }).getAttribute("href")).toBe("/books/1");
  act(() => { fireEvent.click(screen.getByRole("button", { name: "Title" })); });
  await waitFor(() => expect(calls.at(-1)).toContain("sort=title:asc"));
});
