import { describe, expect, test } from "bun:test";
import {
  combineFilters,
  createWords,
  formatChoiceLabel,
  formatFieldValue,
  mergeFormDefaults,
  partStateFromError,
  resolveDraw,
  scopeOpen,
  sendAction,
  webOpen,
} from "../src/index.js";
import {
  TARGET_KIT_POINTS,
  assertScreensTargetKit,
  runScreensTargetKit,
  type ScreensTargetAdapter,
} from "../src/screens/target-test-kit.js";

function referenceAdapter(): ScreensTargetAdapter {
  return {
    open: {
      createOpen: (opts) => webOpen(opts),
      scopeOpen: (open, from) => scopeOpen(open, from),
      combineListFilter: (preset, addressFilter) => combineFilters(preset, addressFilter),
      applyCreateStartValues: ({ modelDefaults, addressValues, fieldTypes }) => {
        const coerced: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(addressValues)) {
          const kind = fieldTypes[k];
          if (kind === "number" && typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) {
            coerced[k] = Number(v);
          } else if (kind === "boolean" && typeof v === "string") {
            coerced[k] = v.toLowerCase() === "true";
          } else {
            coerced[k] = v;
          }
        }
        return {
          mode: "create",
          values: mergeFormDefaults(modelDefaults, undefined, coerced),
        };
      },
    },
    parts: {
      form: async ({ fetcher, initialValues }) => {
        const editable = { customerId: initialValues.customerId, orderNumber: initialValues.orderNumber };
        await fetcher("/orders", { method: "POST", body: JSON.stringify(editable) });
        return { submittedBody: editable };
      },
      record: async ({ fetcher, id }) => {
        const row = await fetcher<{ orderNumber: string }>(`/orders/${id}`);
        return { text: row.orderNumber };
      },
      list: async ({ fetcher, filter }) => {
        const qs = filter ? `?filter[status]=${encodeURIComponent(String(filter.status ?? ""))}` : "";
        const res = await fetcher<{ rows: Array<{ orderNumber: string }> }>(`/orders${qs}`);
        return { rowCount: res.rows.length, text: res.rows.map((r) => r.orderNumber).join(", ") };
      },
      relatedList: async ({ fetcher, can }) => {
        try {
          const res = await fetcher<{ rows: unknown[] }>("/line_items?filter[orderId]=1");
          return { rowCount: res.rows.length, offersCreate: can("LineItem.create"), status: "ready" };
        } catch (err) {
          return { rowCount: 0, offersCreate: false, status: partStateFromError(err).status };
        }
      },
      action: async ({ fetcher, words, can, input, beforeSubmit }) => {
        beforeSubmit();
        await sendAction(fetcher, { method: "POST", path: "/orders/:key/actions/hold" }, { recordKey: 1, values: input });
        const offeredWhenAllowed = can("Order.refund");
        const hiddenWhenDenied = !can("Order.cancel");
        const result = await fetcher<{ receiptCode: string }>("/orders/1/actions/refund", { method: "POST" });
        let refusalText = "";
        try {
          await fetcher("/orders/1/actions/refund", { method: "POST" });
        } catch (err) {
          const code = (err as { body?: { error?: string } }).body?.error;
          const override = code ? words[`Order.refund.${code}`] : undefined;
          refusalText = typeof override === "string" ? override : (err as Error).message;
        }
        return {
          inputFields: Object.keys(input),
          offeredWhenAllowed,
          hiddenWhenDenied,
          confirmsBeforeRun: true,
          resultText: result.receiptCode,
          refusalText,
        };
      },
      choicePicker: async ({ fetcher, query }) => {
        const path = `/customers?search=${encodeURIComponent(query)}&limit=20`;
        const res = await fetcher<{ rows: Array<Record<string, unknown>> }>(path);
        return {
          requestedPath: path,
          labels: res.rows.map((r) => formatChoiceLabel(r, "id", ["name"])),
        };
      },
      frame: async ({ title, items, can, open, bodyText }) => {
        const visible = items.filter((item) => item.permission === undefined || can(item.permission));
        const clickedPlace = visible[1]?.place;
        if (clickedPlace) open(clickedPlace);
        return {
          visiblePlaces: visible.map((i) => i.place),
          text: `${title} ${bodyText}`,
          clickedPlace,
        };
      },
    },
    draw: {
      drawValue: ({ surface, view, value, draw, currency }) => {
        const custom = resolveDraw(draw, view, surface);
        if (custom !== undefined) return { text: String(custom(value, { surface, view }) ?? "") };
        const formatted = formatFieldValue(view, value, currency);
        return formatted.kind === "link"
          ? { text: formatted.text, href: formatted.href }
          : { text: formatted.text };
      },
    },
    states: {
      probeState: async ({ scenario, fetcher, words }) => {
        if (scenario === "reading") {
          void fetcher("/orders/1");
          const msg = words?.["Order.view.loading"];
          return { status: "reading", text: typeof msg === "string" ? msg : "Loading…" };
        }
        try {
          const data = await fetcher<{ title: string }>("/orders/1");
          return { status: "ready", text: data.title };
        } catch (err) {
          const st = partStateFromError(err);
          return { status: st.status, text: st.message ?? st.status };
        }
      },
    },
    words: {
      resolveWord: ({ table, key, record }) => createWords({ words: table })(key, record),
    },
  };
}

describe("screens target test kit (design §7.7)", () => {
  test("passes all five points for a complete target adapter", async () => {
    const report = await assertScreensTargetKit(referenceAdapter());
    expect(report.passed).toBe(true);
    for (const point of TARGET_KIT_POINTS) {
      expect(report.points[point]).toBe(true);
    }
    expect(report.failures).toEqual([]);
  });

  for (const missingPoint of TARGET_KIT_POINTS) {
    test(`fails when point "${missingPoint}" is missing`, async () => {
      const partial: Partial<ScreensTargetAdapter> = { ...referenceAdapter() };
      delete partial[missingPoint];

      const report = await runScreensTargetKit(partial);
      expect(report.passed).toBe(false);
      expect(report.points[missingPoint]).toBe(false);
      expect(report.failures.some((f) => f.point === missingPoint)).toBe(true);

      for (const other of TARGET_KIT_POINTS) {
        if (other !== missingPoint) expect(report.points[other]).toBe(true);
      }

      await expect(assertScreensTargetKit(partial)).rejects.toThrow(new RegExp(`\\[${missingPoint}\\]`));
    });
  }

  test("fails when address filters are dropped or create start values switch to edit mode", async () => {
    const base = referenceAdapter();
    const brokenOpen: ScreensTargetAdapter = {
      ...base,
      open: {
        ...base.open,
        combineListFilter: (_preset, addressFilter) => addressFilter,
        applyCreateStartValues: ({ addressValues }) => ({ mode: "update", values: addressValues }),
      },
    };
    const report = await runScreensTargetKit(brokenOpen);
    expect(report.passed).toBe(false);
    expect(report.points.open).toBe(false);
    expect(report.failures.map((f) => f.id).sort()).toEqual([
      "open.address-filter",
      "open.create-start-values",
    ]);
  });

  test("fails when one part (frame) or one state (gone) is broken", async () => {
    const base = referenceAdapter();
    const broken: ScreensTargetAdapter = {
      ...base,
      parts: {
        ...base.parts,
        frame: async ({ title, items, bodyText }) => ({
          // Bug: ignores `can()` and exposes disallowed places.
          visiblePlaces: items.map((i) => i.place),
          text: `${title} ${bodyText}`,
        }),
      },
      states: {
        probeState: async ({ scenario, fetcher, words }) => {
          if (scenario === "gone") return { status: "failed", text: "Error" };
          return base.states.probeState({ scenario, fetcher, words });
        },
      },
    };
    const report = await runScreensTargetKit(broken);
    expect(report.passed).toBe(false);
    expect(report.points.parts).toBe(false);
    expect(report.points.states).toBe(false);
    expect(report.failures.map((f) => f.id).sort()).toEqual([
      "parts.frame-and-menu",
      "states.gone",
    ]);
  });

  type ActionPart = NonNullable<ScreensTargetAdapter["parts"]>["action"];
  const brokenInput: Record<string, (action: ActionPart) => ActionPart> = {
    "shows no input field": (action) => async (args) => ({ ...(await action(args)), inputFields: [] }),
    "drops the entered values": (action) => (args) => action({ ...args, input: { reason: "" } }),
    "never sends the input": (action) => (args) =>
      action({
        ...args,
        fetcher: <T,>(path: string, init?: RequestInit) =>
          path.endsWith("/actions/hold") ? Promise.resolve({} as T) : args.fetcher<T>(path, init),
      }),
    "sends before the input is submitted": (action) => (args) =>
      action({
        ...args,
        beforeSubmit: () => {
          void args.fetcher("/orders/1/actions/hold", { method: "POST" });
          args.beforeSubmit();
        },
      }),
  };

  for (const [fault, breakAction] of Object.entries(brokenInput)) {
    test(`fails parts.action when an action with input ${fault}`, async () => {
      const base = referenceAdapter();
      const report = await runScreensTargetKit({
        ...base,
        parts: { ...base.parts, action: breakAction(base.parts.action) },
      });
      expect(report.failures.map((f) => f.id)).toEqual(["parts.action"]);
    });
  }
});
