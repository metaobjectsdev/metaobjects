import "./setup.js";
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { useLayoutEffect, useState, type ReactElement } from "react";
import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
import {
  ScreensProvider,
  useRecordActions,
  useRecordData,
  type RecordActionFormProps,
  type RecordActionsSpec,
} from "../src/index.js";

afterEach(() => { cleanup(); });

function CancelForm({ given, onSubmit, submitLabel }: RecordActionFormProps): ReactElement {
  const [error, setError] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void Promise.resolve(onSubmit({ ...given, reason: "late" })).catch((raw: Error) => setError(raw.message));
      }}
    >
      <input name="reason" defaultValue="late" />
      <button type="submit">{submitLabel} now</button>
      {error !== "" && <p role="alert">{error}</p>}
    </form>
  );
}

const SPEC: RecordActionsSpec = {
  object: "Order",
  keyFields: ["id"],
  actions: [
    { name: "update", word: "Order.update", title: "Edit", on: "row", place: "Order.update", permission: "shop.Order.update" },
    { name: "ship", word: "Order.ship", on: "row", method: "POST", path: "/orders/:key/ship", when: { field: "status", in: ["open"] } },
    { name: "cancel", word: "Order.cancel", title: "Cancel it", on: "row", method: "POST", path: "/orders/:key/cancel", keyField: "orderId", form: CancelForm, showResult: true, permission: "shop.cancel" },
    { name: "delete", word: "Order.delete", on: "row", method: "DELETE", path: "/orders/:key", confirm: true, danger: true, opens: { place: "Order.list", replace: true } },
  ],
};

interface Options { can?: (permission: string) => boolean; refuse?: string; guarded?: boolean; movedTo?: string; has?: (place: string) => boolean }

function mount({ can, refuse, guarded, movedTo, has }: Options = {}) {
  const sent: string[] = [];
  const opened: unknown[] = [];
  const done: string[] = [];
  let status = "open";
  const fetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
    if (init?.method === undefined) { sent.push(`GET ${path}`); return { id: 1, status } as T; }
    if (movedTo !== undefined) status = movedTo;
    if (refuse !== undefined) throw Object.assign(new Error("HTTP 409"), { status: 409, body: { error: refuse } });
    sent.push(`${init.method} ${path} ${String(init.body ?? "")}`.trim());
    if (path.endsWith("/ship")) status = "shipped";
    return (path.endsWith("/cancel") ? { refundCode: "R-1" } : undefined) as T;
  };
  const open = Object.assign((...args: unknown[]) => { opened.push(args); }, { href: () => "#", ...(has !== undefined ? { has } : {}) });
  const screens = defineScreens({
    fetcher, open: open as never, ...(can !== undefined ? { can } : {}),
    words: { "Order.cancel.too_late": "It has already left." },
  } as never) as object;
  function Page(): ReactElement {
    const { record } = useRecordData<{ id: number; status: string }>("/orders", 1);
    const acting = useRecordActions({ ...SPEC, guarded }, record, { onDone: (name) => done.push(name) });
    return <>{acting.panel}<p data-status="">{record?.status}</p>{acting.buttons}</>;
  }
  const page = (words?: object): ReactElement => (
    <ScreensProvider screens={{ ...screens, ...(words !== undefined ? { words } : {}) } as never}><Page /></ScreensProvider>
  );
  const view = render(page());
  const speak = (words: object): void => view.rerender(page(words));
  const names = (): (string | null)[] => view.queryAllByRole("button").map((b) => b.textContent);
  return { view, sent, opened, done, names, speak };
}

describe("useRecordActions", () => {
  test("a state change runs, is reported, and the record reads again and stops offering it", async () => {
    const { view, sent, done, names } = mount();
    const ship = await waitFor(() => view.getByRole("button", { name: "Ship" }));
    fireEvent.click(ship);
    await waitFor(() => expect(view.container.querySelector("[data-status]")?.textContent).toBe("shipped"));
    expect(sent).toEqual(["GET /orders/1", "POST /orders/1/ship", "GET /orders/1"]);
    expect(names()).not.toContain("Ship");
    expect(done).toEqual(["ship"]);
    expect(view.getByText("Ship: done.")).toBeDefined();
  });

  test("what was said quotes the record, and follows a change of language", async () => {
    const { view, speak } = mount();
    speak({ "Order.ship.done": (o: { id: number }) => `Order ${o.id} was sent.` });
    fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Ship" })));
    await waitFor(() => expect(view.getByText("Order 1 was sent.")).toBeDefined());
    speak({ "Order.ship.done": (o: { id: number }) => `La commande ${o.id} est partie.` });
    expect(view.getByText("La commande 1 est partie.")).toBeDefined();
  });

  test("a form knows the record already, and its answer is shown", async () => {
    const { view, sent } = mount();
    fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Cancel it" })));
    fireEvent.click(view.getByRole("button", { name: "Cancel it now" }));
    await waitFor(() => expect(view.getByText("R-1")).toBeDefined());
    expect(sent).toContain('POST /orders/1/cancel {"reason":"late"}');
    expect(view.container.querySelector("form")).toBeNull();
  });

  test("a click as soon as the button is there is not lost", async () => {
    function Page(): ReactElement {
      const [record, setRecord] = useState<{ id: number; status: string }>();
      const acting = useRecordActions(SPEC, record);
      useLayoutEffect(() => {
        if (record === undefined) setRecord({ id: 1, status: "open" });
        else Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Cancel it")?.click();
      }, [record]);
      return <>{acting.panel}{acting.buttons}</>;
    }
    const screens = defineScreens({ fetcher: async () => undefined as never } as never);
    const view = render(<ScreensProvider screens={screens as never}><Page /></ScreensProvider>);
    await waitFor(() => expect(view.getByRole("button", { name: "Cancel it now" })).toBeDefined());
  });

  test("a refused form stays open and says the app's sentence", async () => {
    const { view, done } = mount({ refuse: "too_late" });
    fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Cancel it" })));
    fireEvent.click(view.getByRole("button", { name: "Cancel it now" }));
    await waitFor(() => expect(view.getByText("It has already left.")).toBeDefined());
    expect(view.container.querySelector("form")).not.toBeNull();
    expect(done).toEqual([]);
  });

  test("after a 409 the record reads again, and the refusal stays though its button is gone", async () => {
    const { view, sent, names } = mount({ refuse: "invalid_transition", movedTo: "shipped" });
    fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Ship" })));
    await waitFor(() => expect(view.container.querySelector("[data-status]")?.textContent).toBe("shipped"));
    expect(sent).toEqual(["GET /orders/1", "GET /orders/1"]);
    expect(names()).not.toContain("Ship");
    expect(view.getByRole("alert").textContent).toContain("no longer possible");
  });

  test("delete asks first, and then leaves for the list", async () => {
    const { view, sent, opened } = mount();
    fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Delete" })));
    expect(sent).toEqual(["GET /orders/1"]);
    fireEvent.click(view.getAllByRole("button", { name: "Delete" })[1]!);
    await waitFor(() => expect(opened).toEqual([["Order.list", undefined, undefined, { replace: true }]]));
    expect(sent).toContain("DELETE /orders/1");
  });

  test("what a person may not do is not offered", async () => {
    const some = mount({ can: (permission) => permission !== "shop.cancel" });
    await waitFor(() => expect(some.names()).toEqual(["Edit", "Ship", "Delete"]));
    cleanup();
    const guarded = mount({ guarded: true });
    await waitFor(() => expect(guarded.names()).toEqual(["Ship", "Delete"]));
  });
});

test("a record offers no way to a place the application does not have", async () => {
  const { names, view } = mount({ has: () => false });
  await waitFor(() => expect(view.container.querySelector("[data-status]")?.textContent).toBe("open"));
  expect(names()).not.toContain("Edit");
  expect(names()).toContain("Cancel it");
});
