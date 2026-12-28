import "./setup.js";
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { z } from "zod";
import {
  combineFilters,
  createWords,
  defineScreens,
  resolveDraw,
  webOpen,
  type EntityFetcher,
  type OpenFn,
  type UiMenuItem,
} from "@metaobjectsdev/runtime-web";
import {
  assertScreensTargetKit,
  runScreensTargetKit,
  type ScreensTargetAdapter,
} from "@metaobjectsdev/runtime-web/target-test-kit";
import {
  RecordRelatedListSection,
  RecordStateNotice,
  ReferencePickerField,
  ScreensProvider,
  createUseOpen,
  defaultComponents,
  renderRecordFieldValue,
  resolveScreenWord,
  useEntityForm,
  useRecordActions,
  useRecordData,
  type EntityMeta,
  type RecordActionFormProps,
} from "../src/index.js";

afterEach(() => {
  cleanup();
});

const ORDER_META = {
  $entity: "Order",
  customerId: { name: "customerId", label: "Customer", view: "number", htmlType: "number" },
  orderNumber: { name: "orderNumber", label: "Order Number", view: "text", htmlType: "text" },
  rush: { name: "rush", label: "Rush", view: "checkbox", htmlType: "checkbox" },
  status: { name: "status", label: "Status", view: "text", htmlType: "text" },
} as const satisfies EntityMeta;

const ORDER_INSERT_SCHEMA = z.object({
  customerId: z.number(),
  orderNumber: z.string(),
  rush: z.boolean().optional(),
  status: z.string().optional(),
});

const HOLD_META = {
  $entity: "HoldInput",
  reason: { name: "reason", label: "Reason", view: "text", htmlType: "text" },
} as const satisfies EntityMeta;

const HOLD_SCHEMA = z.object({ reason: z.string().min(1) });

function HoldForm({ onSubmit, submitLabel }: RecordActionFormProps) {
  const form = useEntityForm(HOLD_META, HOLD_SCHEMA);
  return (
    <form data-entity="HoldInput" onSubmit={form.handleSubmit(async (values) => { await onSubmit(values); })}>
      <input {...form.input.reason} />
      <button type="submit">{submitLabel}</button>
    </form>
  );
}

function reactTargetAdapter(): ScreensTargetAdapter {
  const useOpen = createUseOpen<"today" | "Order.list", { today: "Order.list" }>();

  return {
    open: {
      createOpen: (opts) => webOpen(opts),
      scopeOpen: (open, from) => {
        let captured: OpenFn<string> | undefined;
        function Probe() {
          captured = useOpen(from as "today") as unknown as OpenFn<string>;
          return null;
        }
        const screens = defineScreens({
          fetcher: async <T,>() => ({} as T),
          open: open as unknown as OpenFn<"today" | "Order.list">,
        });
        render(
          <ScreensProvider screens={screens}>
            <Probe />
          </ScreensProvider>,
        );
        cleanup();
        return captured!;
      },
      combineListFilter: (preset, addressFilter) => combineFilters(preset, addressFilter),
      applyCreateStartValues: ({ modelDefaults, addressValues }) => {
        let capturedValues: Record<string, unknown> = {};
        function Probe() {
          const form = useEntityForm(ORDER_META, ORDER_INSERT_SCHEMA, {
            modelDefaults,
            initialValues: addressValues,
          });
          capturedValues = form.getValues();
          return null;
        }
        render(<Probe />);
        cleanup();
        return { mode: "create", values: capturedValues };
      },
    },

    parts: {
      form: async ({ fetcher, initialValues }) => {
        let submittedBody: Record<string, unknown> = {};
        function Probe() {
          const form = useEntityForm(ORDER_META, ORDER_INSERT_SCHEMA, {
            initialValues,
          });
          return (
            <form
              onSubmit={form.handleSubmit(async (vals) => {
                submittedBody = vals;
                await fetcher("/orders", { method: "POST", body: JSON.stringify(vals) });
              })}
            >
              <input {...form.input.customerId} />
              <input {...form.input.orderNumber} />
              <button type="submit">Save</button>
            </form>
          );
        }
        const { container } = render(<Probe />);
        fireEvent.submit(container.querySelector("form")!);
        await waitFor(() => expect(submittedBody.orderNumber).toBe("ORD-101"));
        cleanup();
        return { submittedBody };
      },

      record: async ({ fetcher, id }) => {
        const screens = defineScreens({ fetcher });
        function Probe() {
          const res = useRecordData<{ id: number; orderNumber: string }>("/orders", id);
          if (res.state.status !== "ready") {
            return <RecordStateNotice state={res.state} entity="Order" words={screens.words} />;
          }
          return (
            <defaultComponents.Record
              entity="Order"
              title="Order"
              fields={[{ key: "orderNumber", label: "Order Number", value: res.record?.orderNumber }]}
            />
          );
        }
        const { container } = render(
          <ScreensProvider screens={screens}>
            <Probe />
          </ScreensProvider>,
        );
        await waitFor(() => expect(container.textContent).toContain("ORD-001"));
        const text = container.textContent ?? "";
        cleanup();
        return { text };
      },

      list: async ({ fetcher, filter }) => {
        const qs = filter ? `?filter[status]=${encodeURIComponent(String(filter.status ?? ""))}` : "";
        const res = await fetcher<{ rows: Array<{ id: number; orderNumber: string }> }>(`/orders${qs}`);
        const { container } = render(
          <defaultComponents.Page title="Orders">
            <ul>{res.rows.map((r) => <li key={r.id}>{r.orderNumber}</li>)}</ul>
          </defaultComponents.Page>,
        );
        const text = container.textContent ?? "";
        cleanup();
        return { rowCount: res.rows.length, text };
      },

      relatedList: async ({ fetcher, can, open }) => {
        const screens = defineScreens({ fetcher, open, can });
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
              columns={[{ key: "sku", field: "sku", label: "SKU", view: "text" }]}
              backRefField="orderId"
              createEntity="LineItem"
              createParentField="orderId"
              createPermission="LineItem.create"
            />
          </ScreensProvider>,
        );
        await waitFor(() => {
          const ready = container.querySelectorAll("tbody tr").length > 0;
          const refused = container.querySelector('[data-state="refused"]') !== null;
          expect(ready || refused).toBe(true);
        });
        const isRefused = container.querySelector('[data-state="refused"]') !== null;
        const rowCount = container.querySelectorAll("tbody tr").length;
        const offersCreate = Array.from(container.querySelectorAll("button")).some((b) =>
          (b.textContent ?? "").includes("New"),
        );
        cleanup();
        return { rowCount, offersCreate, status: isRefused ? "refused" : "ready" };
      },

      action: async ({ fetcher, words, open, can, input, beforeSubmit }) => {
        const screens = defineScreens({ fetcher, words, open, can });
        function Probe() {
          const acting = useRecordActions(
            {
              object: "Order",
              keyFields: ["id"],
              actions: [
                {
                  name: "refund",
                  word: "Order.refund",
                  title: "Refund",
                  on: "row",
                  method: "POST",
                  path: "/orders/:key/actions/refund",
                  confirm: true,
                  permission: "Order.refund",
                  showResult: true,
                },
                {
                  name: "cancel",
                  word: "Order.cancel",
                  title: "Cancel",
                  on: "row",
                  method: "POST",
                  path: "/orders/:key/actions/cancel",
                  permission: "Order.cancel",
                },
                {
                  name: "hold",
                  word: "Order.hold",
                  title: "Hold",
                  on: "row",
                  method: "POST",
                  path: "/orders/:key/actions/hold",
                  form: HoldForm,
                },
              ],
            },
            { id: 1, status: "paid" },
          );
          return <>{acting.panel}{acting.buttons}</>;
        }
        const view = render(
          <ScreensProvider screens={screens}>
            <Probe />
          </ScreensProvider>,
        );
        const buttonTexts = () => view.queryAllByRole("button").map((b) => b.textContent ?? "");
        const offeredWhenAllowed = buttonTexts().includes("Refund");
        const hiddenWhenDenied = !buttonTexts().includes("Cancel");

        // Trigger refund -> confirm dialog -> click confirm button inside dialog (succeeds with RC-99)
        fireEvent.click(view.container.querySelector(".metaobjects-action-trigger")!);
        const dialog = await waitFor(() => view.getByRole("dialog"));
        const confirmBtn = dialog.querySelector("button")!;
        const confirmsBeforeRun = dialog !== null;
        fireEvent.click(confirmBtn);
        await waitFor(() => expect(view.container.textContent).toContain("RC-99"));
        const resultText = view.container.textContent ?? "";

        // Trigger second time -> confirm -> run (fails 409 refund_window_closed)
        fireEvent.click(view.container.querySelector(".metaobjects-action-trigger")!);
        const dialog2 = await waitFor(() => view.getByRole("dialog"));
        fireEvent.click(dialog2.querySelector("button")!);
        await waitFor(() => expect(view.container.textContent).toContain("Refund window has closed."));
        const refusalText = view.container.textContent ?? "";

        fireEvent.click(view.getByRole("button", { name: "Hold" }));
        const holdForm = () => view.container.querySelector('form[data-entity="HoldInput"]');
        const shown = await waitFor(() => {
          expect(holdForm()).not.toBeNull();
          return holdForm()!;
        });
        const fields = Array.from(shown.querySelectorAll("input"));
        for (const field of fields) fireEvent.change(field, { target: { value: input[field.name] } });
        const inputFields = fields.map((field) => field.name);
        beforeSubmit();
        fireEvent.submit(shown);
        await waitFor(() => expect(holdForm()).toBeNull());
        cleanup();

        return { inputFields, offeredWhenAllowed, hiddenWhenDenied, confirmsBeforeRun, resultText, refusalText };
      },

      choicePicker: async ({ fetcher, query }) => {
        let requestedPath = "";
        const trackingFetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit) => {
          requestedPath = path;
          return fetcher<T>(path, init);
        };
        const { container } = render(
          <ReferencePickerField
            name="customerId"
            label="Customer"
            targetPath="/customers"
            pkField="id"
            choiceFields={["name"]}
            numericKey
            isEdit={false}
            fetcher={trackingFetcher}
            value={undefined}
            onChange={() => {}}
          />,
        );
        const input = container.querySelector("input")!;
        fireEvent.change(input, { target: { value: query } });
        await waitFor(() => expect(container.textContent).toContain("Northwind"));
        const labels = Array.from(container.querySelectorAll("option"))
          .map((el) => (el.textContent ?? "").trim())
          .filter((t) => t === "Northwind" || t === "Northstar");
        cleanup();
        return { requestedPath, labels };
      },

      frame: async ({ title, items, can, open, currentPlace, bodyText }) => {
        const visible = items.filter((i) => i.permission === undefined || can(i.permission));
        const { container } = render(
          <defaultComponents.Frame
            title={title}
            menu={visible as readonly UiMenuItem[]}
            currentPlace={currentPlace}
            onNavigate={(place) => open(place)}
          >
            <p>{bodyText}</p>
          </defaultComponents.Frame>,
        );
        const links = Array.from(container.querySelectorAll("nav.metaobjects-menu a"));
        const targetLink = links[1];
        let clickedPlace: string | undefined;
        if (targetLink) {
          clickedPlace = visible[1]?.place;
          fireEvent.click(targetLink);
        }
        const text = container.textContent ?? "";
        cleanup();
        return { visiblePlaces: visible.map((i) => i.place), text, clickedPlace };
      },
    },

    draw: {
      drawValue: ({ surface, view, value, draw, currency }) => {
        if (surface === "form") {
          const custom = resolveDraw(draw, view, "form");
          if (custom !== undefined) return { text: String(custom(value, { surface: "form", view }) ?? "") };
          return { text: value == null ? "" : String(value) };
        }
        const effectiveDraw =
          surface === "grid" && draw !== undefined
            ? Object.fromEntries(
                Object.entries(draw).map(([k]) => {
                  const fn = resolveDraw(draw, k, "grid");
                  return [k, fn !== undefined ? { record: fn } : {}];
                }),
              )
            : draw;
        const node = renderRecordFieldValue(
          effectiveDraw as Record<string, any> | undefined,
          view,
          value,
          { field: "f" },
          currency,
        );
        const { container } = render(<div>{node as ReactNode}</div>);
        const anchor = container.querySelector("a");
        const out = {
          text: container.textContent ?? "",
          ...(anchor ? { href: anchor.getAttribute("href") ?? undefined } : {}),
        };
        cleanup();
        return out;
      },
    },

    states: {
      probeState: async ({ scenario, fetcher, words }) => {
        const screens = defineScreens({ fetcher, words });
        let latestStatus: "reading" | "ready" | "gone" | "refused" | "failed" = "reading";
        function Probe() {
          const res = useRecordData<{ id: number; title: string }>("/orders", 1);
          latestStatus = res.state.status;
          if (res.state.status !== "ready") {
            return <RecordStateNotice state={res.state} entity="Order" words={screens.words} />;
          }
          return <div data-ready="true">{res.record?.title}</div>;
        }
        const { container } = render(
          <ScreensProvider screens={screens}>
            <Probe />
          </ScreensProvider>,
        );
        if (scenario !== "reading") {
          await waitFor(() => expect(latestStatus).toBe(scenario));
        }
        const text = container.textContent ?? "";
        cleanup();
        return { status: latestStatus, text };
      },
    },

    words: {
      resolveWord: ({ table, key, record }) =>
        resolveScreenWord(table, key, record, createWords({ words: table })(key, record)),
    },
  };
}

describe("@metaobjectsdev/react passes the screens target test kit", () => {
  test("passes all five points of section 7.7", async () => {
    const report = await assertScreensTargetKit(reactTargetAdapter());
    expect(report.passed).toBe(true);
  });

  test("fails when a point is omitted from the React adapter", async () => {
    const { states: _dropped, ...withoutStates } = reactTargetAdapter();
    const report = await runScreensTargetKit(withoutStates);
    expect(report.passed).toBe(false);
    expect(report.points.states).toBe(false);
  });
});
