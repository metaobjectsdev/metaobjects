import { describe, expect, test } from "bun:test";
import {
  actionDone,
  actionLabel,
  actionRefusal,
  actionResultLines,
  isActionOffered,
  onRecordsChanged,
  openAfterAction,
  recordKeyOf,
  recordsChanged,
  sendAction,
  type EntityFetcher,
} from "../src/index.js";

const t = (key: string): string => `t(${key})`;

function recorder(): { fetcher: EntityFetcher; sent: unknown[] } {
  const sent: unknown[] = [];
  const fetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
    sent.push([init?.method, path, typeof init?.body === "string" ? JSON.parse(init.body) : undefined]);
    return undefined as T;
  };
  return { fetcher, sent };
}

describe("screen actions", () => {
  test("a key over several fields goes into the path in order, encoded", async () => {
    const { fetcher, sent } = recorder();
    const recordKey = recordKeyOf({ region: "a/b", no: 7, other: 1 }, ["region", "no"]);
    await sendAction(fetcher, { method: "POST", path: "/orders/:key/ship" }, { recordKey });
    expect(sent).toEqual([["POST", "/orders/a%2Fb/7/ship", undefined]]);
    expect(recordKeyOf({ region: "a" }, ["region", "no"])).toBeUndefined();
  });

  test("the input travels in the body without the key the path carries; a DELETE's in the address", async () => {
    const { fetcher, sent } = recorder();
    await sendAction(fetcher, { path: "/o/:key/cancel", keyField: "id" }, { recordKey: 1, values: { id: 1, why: "x" } });
    await sendAction(fetcher, { path: "/o/hold", keysField: "ids" }, { selection: [1, 2], values: { why: "y" } });
    await sendAction(fetcher, { method: "DELETE", path: "/o/:key" }, { recordKey: 3, values: { tags: ["a", "b"], none: null } });
    expect(sent).toEqual([
      ["POST", "/o/1/cancel", { why: "x" }],
      ["POST", "/o/hold", { why: "y", ids: [1, 2] }],
      ["DELETE", "/o/3?tags=a&tags=b", undefined],
    ]);
  });

  test("an action is offered only from the states it starts in", () => {
    const when = { field: "status", in: ["open"] };
    expect(isActionOffered(when, { status: "open" })).toBe(true);
    expect(isActionOffered(when, { status: "closed" })).toBe(false);
    expect(isActionOffered(when, {})).toBe(false);
    expect(isActionOffered(undefined, {})).toBe(true);
  });

  test("the app's word wins over the model's title, for the button and for what is said after", () => {
    const action = { word: "Order.ship", title: "Ship it" };
    expect(actionLabel(action, undefined, t)).toBe("Ship it");
    expect(actionLabel(action, { "Order.ship.label": "Send" }, t)).toBe("Send");
    expect(actionDone(action, { "Order.ship.label": "Send" }, t)).toBe("Send: done.");
    expect(actionDone(action, { "Order.ship.done": "On its way." }, t)).toBe("On its way.");
  });

  test("a refusal: the app's sentence, then the server's, then a default", () => {
    const refused = (body: object) => Object.assign(new Error("HTTP 409"), { status: 409, body });
    const say = (body: object, words = {}): string => actionRefusal(refused(body), "Order.ship", words, t, {});
    expect(say({ error: "no_stock" }, { "Order.ship.no_stock": "Nothing left." })).toBe("Nothing left.");
    expect(say({ error: "no_stock", message: "Sold out." })).toBe("Sold out.");
    expect(say({ error: "invalid_transition" })).toContain("no longer possible");
    expect(say({ error: "no_stock" })).toBe("t(Order.ship.no_stock)");
  });

  test("goes where the model says, with the key of the answer, and replaces a page that is gone", () => {
    const opened: unknown[] = [];
    const open = Object.assign((...args: unknown[]) => { opened.push(args); }, { href: () => "" }) as never;
    expect(openAfterAction({ place: "Order.view", from: "result", key: ["id"] }, open, { id: 8 }, { id: 1 })).toBe(true);
    expect(openAfterAction({ place: "Order.list", replace: true }, open, undefined, { id: 1 })).toBe(true);
    expect(openAfterAction(undefined, open, undefined, {})).toBe(false);
    expect(opened).toEqual([
      ["Order.view", 8, undefined, undefined],
      ["Order.list", undefined, undefined, { replace: true }],
    ]);
  });

  test("tells its listeners until they stop", () => {
  test("writes the money of an answer as a record does, and a missing value as a dash", () => {
    const money = { refundedCents: { currency: "USD", locale: "en-US" }, feeCents: { currency: "USD", locale: "en-US" } };
    expect(actionResultLines({ refundedCents: 4500, feeCents: null, count: 4500 }, money).map(([, value]) => value))
      .toEqual(["$45.00", "—", "4500"]);
  });

  test("tells its listeners until they stop", () => {
  test("writes the money of an answer as a record does, and a missing value as a dash", () => {
    const money = { refundedCents: { currency: "USD", locale: "en-US" }, feeCents: { currency: "USD", locale: "en-US" } };
    expect(actionResultLines({ refundedCents: 4500, feeCents: null, count: 4500 }, money).map(([, value]) => value))
      .toEqual(["$45.00", "—", "4500"]);
  });

  test("a conflict makes the page read again; another refusal does not", () => {
    let told = 0;
    const stop = onRecordsChanged(() => { told += 1; });
    expect(readAgainOnConflict(Object.assign(new Error("HTTP 409"), { status: 409, body: { error: "no_stock" } }))).toBe(true);
    expect(readAgainOnConflict(Object.assign(new Error("HTTP 403"), { status: 403, body: { error: "forbidden" } }))).toBe(false);
    stop();
    expect(told).toBe(1);
  });

    let told = 0;
    const stop = onRecordsChanged(() => { told += 1; });
    recordsChanged();
    stop();
    recordsChanged();
    expect(told).toBe(1);
  });
});
