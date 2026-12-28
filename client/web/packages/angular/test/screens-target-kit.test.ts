import "./setup.js";
import "zone.js";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Component, Input } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrowserDynamicTestingModule, platformBrowserDynamicTesting } from "@angular/platform-browser-dynamic/testing";
import {
  combineFilters,
  createWords,
  defineScreens,
  mergeFormDefaults,
  resolveDraw,
  webOpen,
  type EntityFetcher,
  type OpenFn,
} from "@metaobjectsdev/runtime-web";
import {
  assertScreensTargetKit,
  runScreensTargetKit,
  type ScreensTargetAdapter,
} from "@metaobjectsdev/runtime-web/target-test-kit";
import {
  EntityListController,
  EntityRecordViewComponent,
  FrameComponent,
  RecordActionsController,
  RecordController,
  ReferenceBatchController,
  ReferencePickerController,
  RelatedListController,
  WholeFormController,
  provideScreens,
  resolveGridCellValue,
  resolvePartNotice,
  resolveRecordFieldValue,
  scopeAngularOpen,
  type AngularMenuItem,
} from "../src/index.js";

const fromReact = createRequire(join(resolve(import.meta.dir, "../../react"), "package.json"));
const { JSDOM } = fromReact("jsdom") as { JSDOM: new (html: string, opts?: Record<string, unknown>) => { window: Record<string, unknown> } };

let domReady = false;
function ensureDomAndTestBed(): void {
  if (domReady) return;
  domReady = true;
  if (typeof globalThis.document === "undefined") {
    const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", { url: "http://localhost/" });
    const g = globalThis as Record<string, unknown>;
    g.window = dom.window;
    g.document = dom.window.document;
    for (const k of [
      "HTMLElement", "Element", "Node", "Event", "CustomEvent", "MouseEvent", "KeyboardEvent",
      "HTMLInputElement", "HTMLSelectElement", "HTMLTextAreaElement", "HTMLButtonElement",
      "HTMLAnchorElement", "DocumentFragment", "Text", "Comment", "MutationObserver",
      "DOMParser", "getComputedStyle", "NodeFilter", "navigator",
    ]) {
      if (g[k] === undefined && (dom.window as unknown as Record<string, unknown>)[k] !== undefined) {
        g[k] = (dom.window as unknown as Record<string, unknown>)[k];
      }
    }
  }
  try {
    TestBed.initTestEnvironment(BrowserDynamicTestingModule, platformBrowserDynamicTesting());
  } catch {
    // Already initialized in this process.
  }
}

beforeAll(() => { ensureDomAndTestBed(); });
afterEach(() => { TestBed.resetTestingModule(); });

@Component({
  selector: "test-hold-form",
  standalone: true,
  template: `
    <form data-entity="HoldInput" (submit)="submit($event)">
      <input name="reason" (input)="onReason($event)" />
      <button type="submit">{{ submitLabel }}</button>
    </form>
  `,
})
class HoldFormComponent {
  @Input() given?: Record<string, unknown>;
  @Input() draft?: false;
  @Input() submitLabel?: string;
  @Input() onSubmit?: (values: Record<string, unknown>) => unknown;
  reason = "";
  onReason(e: Event): void { this.reason = (e.target as HTMLInputElement).value; }
  async submit(e: Event): Promise<void> {
    e.preventDefault();
    await this.onSubmit?.({ ...this.given, reason: this.reason });
  }
}

function angularTargetAdapter(): ScreensTargetAdapter {
  return {
    open: {
      createOpen: (opts) => webOpen(opts),
      scopeOpen: (open, from) =>
        scopeAngularOpen(
          defineScreens({ fetcher: async <T,>() => ({} as T), open }),
          from as never,
        ) as unknown as OpenFn<string>,
      combineListFilter: (preset, addressFilter) => combineFilters(preset, addressFilter),
      applyCreateStartValues: ({ modelDefaults, addressValues, fieldTypes }) => {
        const coercedTypes: Record<string, "number" | "boolean"> = {};
        for (const [k, v] of Object.entries(fieldTypes)) {
          if (v === "number" || v === "boolean") coercedTypes[k] = v;
        }
        const ctrl = new WholeFormController(
          {
            entityName: "Order",
            entityPath: "/orders",
            pkField: "id",
            editable: true,
            fieldTypes: coercedTypes,
            modelDefaults,
            dependentRules: [],
            createEditableFields: Object.keys(fieldTypes),
            updateEditableFields: Object.keys(fieldTypes),
            createBlankFields: [],
            updateBlankFields: [],
            createChecks: [],
            updateChecks: [],
            joinedSections: [],
          },
          { initialValues: addressValues },
        );
        const out = { mode: ctrl.mode(), values: ctrl.values() };
        ctrl.destroy();
        return out;
      },
    },

    parts: {
      form: async ({ fetcher, initialValues }) => {
        let submittedBody: Record<string, unknown> = {};
        const trackingFetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit) => {
          if (init?.method === "POST" && init.body) {
            submittedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
          }
          return fetcher<T>(path, init);
        };
        const ctrl = new WholeFormController(
          {
            entityName: "Order",
            entityPath: "/orders",
            pkField: "id",
            editable: true,
            fieldTypes: { customerId: "number" },
            modelDefaults: {},
            dependentRules: [],
            createEditableFields: ["customerId", "orderNumber"],
            createOmittedFields: ["customerName"],
            updateEditableFields: ["customerId", "orderNumber"],
            createBlankFields: [],
            updateBlankFields: [],
            createChecks: [],
            updateChecks: [],
            joinedSections: [],
          },
          { mode: "create", initialValues, fetcher: trackingFetcher },
        );
        await ctrl.submit();
        ctrl.destroy();
        return { submittedBody };
      },

      record: async ({ fetcher, id }) => {
        const ctrl = new RecordController<{ id: number; orderNumber: string }>("/orders", { fetcher });
        await ctrl.load(id);
        const data = ctrl.state().status === "ready" ? (ctrl.state() as { status: "ready"; data: { orderNumber: string } }).data : undefined;
        ctrl.destroy();
        return { text: data?.orderNumber ?? "" };
      },

      list: async ({ fetcher, filter }) => {
        const ctrl = new EntityListController<{ id: number; orderNumber: string; status: string }>({
          spec: {
            object: "Order",
            path: "/orders",
            keyFields: ["id"],
            pageSize: 25,
            filterable: true,
          },
          group: "list",
          baseColumns: [
            { id: "orderNumber", accessorKey: "orderNumber", header: "Order Number", meta: { view: "text" } },
            { id: "status", accessorKey: "status", header: "Status", meta: { view: "text" } },
          ],
          fetcher,
          filter,
        });
        await ctrl.load();
        const st = ctrl.partState();
        const rows = st.status === "ready" ? st.data : [];
        ctrl.destroy();
        return { rowCount: rows.length, text: rows.map((r) => r.orderNumber).join(", ") };
      },

      relatedList: async ({ fetcher, can, open }) => {
        const screens = defineScreens({ fetcher, open, can });
        const ctrl = new RelatedListController(
          { kind: "oneToMany", targetPath: "/line_items", fkField: "orderId", parentId: 1 },
          {
            parentEntity: "Order",
            relationName: "items",
            targetEntity: "LineItem",
            targetPkField: "id",
            title: "Items",
            backRefField: "orderId",
            createEntity: "LineItem",
            createParentField: "orderId",
            createPermission: "LineItem.create",
            screens,
          },
        );
        await ctrl.load();
        const status = ctrl.state().status;
        const rowCount = ctrl.rows().length;
        const offersCreate = ctrl.canCreate();
        ctrl.destroy();
        return { rowCount, offersCreate, status };
      },

      action: async ({ fetcher, words, open, can, input, beforeSubmit }) => {
        const screens = defineScreens({ fetcher, words, open, can });
        const ctrl = new RecordActionsController(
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
                form: HoldFormComponent,
              },
            ],
          },
          { screens },
        );
        ctrl.setRecord({ id: 1, status: "paid" });
        const offered = ctrl.offered().map((a) => a.name);
        const offeredWhenAllowed = offered.includes("refund");
        const hiddenWhenDenied = !offered.includes("cancel");

        await ctrl.trigger("refund");
        const confirmsBeforeRun = ctrl.confirming() !== undefined;
        await ctrl.confirmRun();
        const resultText = ctrl.resultLines()?.map(([, v]) => v).join(" ") ?? "";

        await ctrl.trigger("refund");
        await ctrl.confirmRun();
        const refusalText = ctrl.refused()?.message ?? "";

        const record = new RecordController("/orders", { screens });
        record.setInitialRecord({ id: 1, status: "paid" });
        TestBed.configureTestingModule({ imports: [EntityRecordViewComponent, HoldFormComponent] });
        const fixture = TestBed.createComponent(EntityRecordViewComponent);
        fixture.componentInstance.layout = { entity: "Order", path: "/orders", pkField: "id", leadingFields: [], blocks: [] };
        fixture.componentInstance.controller = record;
        fixture.componentInstance.references = new ReferenceBatchController({ screens });
        fixture.componentInstance.actions = ctrl;
        fixture.componentInstance.screens = screens;
        const settle = async () => {
          fixture.detectChanges();
          await new Promise((done) => setTimeout(done, 0));
          fixture.detectChanges();
        };
        await settle();
        const root = fixture.nativeElement as HTMLElement;
        root.querySelector<HTMLButtonElement>('[data-action="hold"]')!.click();
        await settle();
        const fields = Array.from(root.querySelectorAll<HTMLInputElement>('form[data-entity="HoldInput"] input'));
        for (const field of fields) {
          field.value = input[field.name]!;
          field.dispatchEvent(new window.Event("input", { bubbles: true }));
        }
        const inputFields = fields.map((field) => field.name);
        beforeSubmit();
        root.querySelector<HTMLButtonElement>('form[data-entity="HoldInput"] button')!.click();
        await settle();
        record.destroy();
        TestBed.resetTestingModule();
        return { inputFields, offeredWhenAllowed, hiddenWhenDenied, confirmsBeforeRun, resultText, refusalText };
      },

      choicePicker: async ({ fetcher, query }) => {
        let requestedPath = "";
        const trackingFetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit) => {
          requestedPath = path;
          return fetcher<T>(path, init);
        };
        const ctrl = new ReferencePickerController({
          targetPath: "/customers",
          pkField: "id",
          choiceFields: ["name"],
          numericKey: true,
          isEdit: false,
          fetcher: trackingFetcher,
        });
        await ctrl.setSearch(query);
        const labels = ctrl.options().map((o) => o.label);
        return { requestedPath, labels };
      },

      frame: async ({ title, items, can, open, currentPlace, bodyText }) => {
        const screens = defineScreens({ fetcher: async <T,>() => ({} as T), open, can });
        @Component({
          standalone: true,
          imports: [FrameComponent],
          template: `<mo-frame [title]="title" [menu]="menu" [currentPlace]="currentPlace"><p>{{ bodyText }}</p></mo-frame>`,
        })
        class HostComponent {
          title = title;
          menu: readonly AngularMenuItem[] = items;
          currentPlace = currentPlace;
          bodyText = bodyText;
        }
        TestBed.configureTestingModule({
          imports: [HostComponent],
          providers: [...provideScreens(screens)],
        });
        const fixture = TestBed.createComponent(HostComponent);
        fixture.detectChanges();
        const el = fixture.nativeElement as HTMLElement;
        const links = Array.from(el.querySelectorAll("nav.metaobjects-menu a"));
        const visiblePlaces = items
          .filter((i) => i.permission === undefined || can(i.permission))
          .map((i) => i.place);
        expect(links.length).toBe(visiblePlaces.length);
        let clickedPlace: string | undefined;
        if (links[1]) {
          clickedPlace = visiblePlaces[1];
          (links[1] as HTMLAnchorElement).click();
          fixture.detectChanges();
        }
        const text = el.textContent ?? "";
        TestBed.resetTestingModule();
        return { visiblePlaces, text, clickedPlace };
      },
    },

    draw: {
      drawValue: ({ surface, view, value, draw, currency }) => {
        if (surface === "record") {
          const out = resolveRecordFieldValue(draw, view, value, { field: "f" }, currency);
          return out.kind === "link" ? { text: out.text, href: out.href } : { text: out.text };
        }
        if (surface === "grid") {
          const out = resolveGridCellValue(draw, "f", { view, ...currency }, value, {});
          return out.kind === "link" ? { text: out.text, href: out.href } : { text: out.text };
        }
        const custom = resolveDraw(draw, view, "form");
        if (custom !== undefined) return { text: String(custom(value, { surface: "form", view }) ?? "") };
        return { text: value == null ? "" : String(value) };
      },
    },

    states: {
      probeState: async ({ scenario, fetcher, words }) => {
        const ctrl = new RecordController<{ id: number; title: string }>("/orders", { fetcher });
        if (scenario === "reading") {
          void ctrl.load(1);
          const notice = resolvePartNotice(ctrl.state() as never, "Order", "view", words);
          ctrl.destroy();
          return { status: "reading", text: notice.message };
        }
        await ctrl.load(1);
        const st = ctrl.state();
        if (st.status === "ready") {
          ctrl.destroy();
          return { status: "ready", text: st.data.title };
        }
        const notice = resolvePartNotice(st as never, "Order", "view", words);
        ctrl.destroy();
        return { status: st.status, text: notice.message };
      },
    },

    words: {
      resolveWord: ({ table, key, record }) => createWords({ words: table })(key, record),
    },
  };
}

describe("@metaobjectsdev/angular passes the screens target test kit", () => {
  test("passes all five points of section 7.7", async () => {
    const report = await assertScreensTargetKit(angularTargetAdapter());
    expect(report.passed).toBe(true);
  });

  test("fails when a point is omitted from the Angular adapter", async () => {
    const { words: _dropped, ...withoutWords } = angularTargetAdapter();
    const report = await runScreensTargetKit(withoutWords);
    expect(report.passed).toBe(false);
    expect(report.points.words).toBe(false);
  });
});
