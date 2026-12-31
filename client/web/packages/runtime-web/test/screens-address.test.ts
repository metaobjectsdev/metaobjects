import { describe, expect, test } from "bun:test";
import { addressState, createGridState, hashAddress, memoryAddress, webOpen, withoutAddressFilter } from "../src/index.js";

describe("the whole page address after the #", () => {
  test("a place reads and writes only what follows the #", () => {
    const page = memoryAddress("/app/?theme=dark#/authors?find=ann");
    const address = hashAddress({ address: page });
    expect(address.current()).toBe("/authors?find=ann");
    address.push("/authors/4");
    expect(page.current()).toBe("/app/?theme=dark#/authors/4");
    address.replace("/authors");
    expect(page.history).toEqual(["/app/?theme=dark#/authors?find=ann", "/app/?theme=dark#/authors"]);
  });

  test("an address with no # is the first place", () => {
    expect(hashAddress({ address: memoryAddress("/app/") }).current()).toBe("/");
  });

  test("webOpen writes links a browser can follow, and parses them back", () => {
    const page = memoryAddress("/app/#/authors/4?open=9");
    const open = webOpen({ address: hashAddress({ address: page }), places: ["Author.list", "Author.view"] });
    expect(open.current()).toMatchObject({ place: "Author.view", key: "4", values: { open: "9" } });
    expect(open.href("Author.view", 7)).toBe("#/authors/7");
    expect(open.parse("#/authors/7")).toMatchObject({ place: "Author.view", key: "7" });
    open("Author.list");
    expect(page.current()).toBe("/app/#/authors");
  });

  test("a listener hears its own places and Back", () => {
    const page = memoryAddress("/#/a");
    const address = hashAddress({ address: page });
    const heard: string[] = [];
    const stop = address.subscribe!((a) => heard.push(a));
    address.push("/b");
    page.back();
    stop();
    address.push("/c");
    expect(heard).toEqual(["/b", "/a"]);
  });
});

describe("short names in the address", () => {
  const names = { search: "search", sort: "sort", filters: { status: "status" } } as const;
  const make = (at: string, extra: object = {}) => {
    const address = memoryAddress(at);
    return { address, state: addressState({ address, names, ...extra }) };
  };

  test("writes the names the application chose and reads them back", () => {
    const { address, state } = make("/books?open=7");
    const kept = createGridState({ search: "blue sky", sort: [{ field: "title", order: "desc" }], filters: { status: { eq: "OPEN" } } });
    state.write("Book.list", kept);
    expect(address.current()).toBe("/books?open=7&sort=title%3Adesc&search=blue%20sky&status=OPEN");
    expect(state.read("Book.list")).toMatchObject({ search: "blue sky", sort: kept.sort, filters: { status: { eq: "OPEN" } } });
  });

  test("sort can be written as field_asc", () => {
    const { address, state } = make("/books", { sortStyle: "underscore" });
    state.write("Book.list", createGridState({ sort: [{ field: "list_price", order: "asc" }, { field: "id", order: "desc" }] }));
    expect(address.current()).toBe("/books?sort=list_price_asc%2Cid_desc");
    expect(state.read("Book.list")!.sort).toEqual([{ field: "list_price", order: "asc" }, { field: "id", order: "desc" }]);
  });

  test("leaves what the list starts with out of the address", () => {
    const { address, state } = make("/books?open=7");
    const defaults = { sort: [{ field: "title", order: "asc" as const }], pageSize: 25 };
    state.write("Book.list", createGridState(defaults), defaults);
    expect(address.current()).toBe("/books?open=7");
    state.write("Book.list", createGridState({ ...defaults, pageSize: 50 }), defaults);
    expect(address.current()).toBe("/books?open=7&Book.list.limit=50");
  });

  test("a part with no short name keeps the list's own, and false keeps a part out", () => {
    const { address, state } = make("/books", { names: { ...names, limit: false } });
    state.write("Book.list", createGridState({
      pageSize: 50, page: 3, filters: { status: { ne: "OPEN" }, price: { gte: 5 } },
    }));
    expect(decodeURIComponent(address.current())).toBe("/books?Book.list.filter[status][ne]=OPEN&Book.list.filter[price][gte]=5&Book.list.page=3");
    expect(state.read("Book.list")).toMatchObject({ page: 3, filters: { status: { ne: "OPEN" }, price: { gte: "5" } } });
  });

  test("two lists on one page: only the list with short names takes them", () => {
    const address = memoryAddress("/authors?search=ann&Book.list.search=blue");
    const state = addressState({ address, names: (key) => (key === "Author.list" ? names : undefined) });
    expect(state.read("Author.list")!.search).toBe("ann");
    expect(state.read("Book.list")!.search).toBe("blue");
    state.clear!("Author.list");
    expect(address.current()).toBe("/authors?Book.list.search=blue");
  });

  test("without names the address is written as before, and the position beside its cursor", () => {
    const address = memoryAddress("/books");
    const state = addressState({ address });
    const defaults = { sort: [{ field: "title", order: "asc" as const }] };
    state.write("Book.list", createGridState({ ...defaults, cursor: "abc", position: 50 }), defaults);
    expect(decodeURIComponent(address.current())).toBe("/books?Book.list.sort=title:asc&Book.list.after=abc&Book.list.position=50");
    expect(state.read("Book.list")).toMatchObject({ cursor: "abc", position: 50 });
  });

  test("a listener hears a change of its own list on its own page only", () => {
    const { address, state } = make("/books?search=a");
    let heard = 0;
    const stop = state.subscribe!("Book.list", () => { heard += 1; });
    address.push("/books?search=b");
    expect(heard).toBe(1);
    address.push("/books/7");
    expect(heard).toBe(1);
    address.back();
    expect(heard).toBe(2);
    stop();
  });
});

test("the conditions of a list leave the address one field at a time, or together", () => {
  const at = "/books?filter[status]=open&filter%5Bstate%5D%5Beq%5D=x&sort=title&open=2#top";
  expect(withoutAddressFilter(at, "status")).toBe("/books?filter%5Bstate%5D%5Beq%5D=x&sort=title&open=2#top");
  expect(withoutAddressFilter(at)).toBe("/books?sort=title&open=2#top");
  expect(withoutAddressFilter("/books?filter[status][in]=a", "status")).toBe("/books");
});
