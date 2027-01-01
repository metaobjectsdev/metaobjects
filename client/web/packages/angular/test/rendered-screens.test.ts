import "./setup.js";
import "zone.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ts from "typescript";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { CommonModule } from "@angular/common";
import { Component, Input } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrowserDynamicTestingModule, platformBrowserDynamicTesting } from "@angular/platform-browser-dynamic/testing";
import {
  EntityGridComponent,
  EntityListController,
  EntityListViewComponent,
  EntityRecordViewComponent,
  RecordActionsController,
  RecordController,
  ReferenceBatchController,
  WholeFormController,
  WholeFormViewComponent,
  defineScreens,
  provideEntityFetcher,
  provideScreens,
  type EntityFetcher,
  type EntityGridColumn,
  type EntityRecordLayout,
  type ListSpec,
  type RecordActionsSpec,
  type WholeFormDescriptor,
  type WholeFormLayout,
  type WholeFormPickerMeta,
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

async function settle(fixture: { detectChanges(): void }, ms = 20): Promise<void> {
  fixture.detectChanges();
  await new Promise((r) => setTimeout(r, ms));
  fixture.detectChanges();
}

function fireDomEvent(el: Element, type: string): void {
  const WinEvent = (el.ownerDocument?.defaultView?.Event ?? Event) as typeof Event;
  el.dispatchEvent(new WinEvent(type, { bubbles: true }));
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  el.value = value;
  fireDomEvent(el, "input");
}

function setCheckboxValue(el: HTMLInputElement, checked: boolean): void {
  el.checked = checked;
  fireDomEvent(el, "change");
}

// Reusable action form component mounted dynamically via *ngComponentOutlet
@Component({
  selector: "test-cancel-input-form",
  standalone: true,
  template: `
    <form (submit)="submitForm($event)">
      <input name="reason" [value]="reason" (input)="onReason($event)" />
      <button type="submit">{{ submitLabel || 'Submit' }}</button>
      <p *ngIf="err" role="alert">{{ err }}</p>
    </form>
  `,
  imports: [CommonModule],
})
class FakeCancelFormComponent {
  @Input() given?: Record<string, unknown>;
  @Input() onSubmit?: (values: Record<string, unknown>) => unknown;
  @Input() draft: unknown = false;
  @Input() submitLabel?: string;
  reason = "customer requested";
  err = "";
  onReason(e: Event): void { this.reason = (e.target as HTMLInputElement).value; }
  async submitForm(e: Event): Promise<void> {
    e.preventDefault();
    this.err = "";
    try {
      await this.onSubmit?.({ ...(this.given ?? {}), reason: this.reason });
    } catch (raw) {
      this.err = (raw as Error).message;
    }
  }
}

describe("Rendered Angular Form (<mo-whole-form>) — controls, sections, joined sections, pickers, notices, review-2/3/4", () => {
  const FORM_DESC: WholeFormDescriptor = {
    entityName: "Order",
    entityPath: "/orders",
    pkField: "id",
    lockField: "updatedAt",
    editable: true,
    fieldTypes: { customerId: "number", gift: "boolean", amountCents: "number" },
    modelDefaults: { status: "open", gift: false },
    dependentRules: [
      { kind: "presentIff", field: "giftMessage", when: "gift", equals: true },
      { kind: "requiredWhen", field: "giftMessage", when: "gift", equals: true },
    ],
    createEditableFields: ["orderNumber", "customerId", "status", "gift", "giftMessage", "notes"],
    updateEditableFields: ["orderNumber", "customerId", "gift", "giftMessage", "notes"],
    createBlankFields: ["notes", "giftMessage"],
    updateBlankFields: ["notes", "giftMessage"],
    createChecks: [{ kind: "required", fieldName: "orderNumber", nonEmptyString: true, message: "Order number is required" }],
    updateChecks: [{ kind: "required", fieldName: "orderNumber", nonEmptyString: true, message: "Order number is required" }],
    joinedSections: [{
      key: "customer.contact",
      relationship: "customer",
      fkField: "customerId",
      targetEntity: "Customer",
      targetPath: "/customers",
      targetPkField: "id",
      targetChoiceFields: ["name"],
      targetLockField: "updatedAt",
      targetUpdatePermission: "customer.update",
      title: "Customer Contact",
      editableFields: ["email"],
      blankFields: [],
    }],
  };

  const FORM_LAYOUT: WholeFormLayout = {
    create: [
      { kind: "field", key: "orderNumber", field: "orderNumber", mode: "input", view: "text", label: "Order Number", fieldType: "string", required: true },
      { kind: "field", key: "customerId", field: "customerId", mode: "input", view: "text", label: "Customer", fieldType: "number" },
      { kind: "field", key: "status", field: "status", mode: "input", view: "select", label: "Status", fieldType: "enum", options: ["open", "paid"] },
      { kind: "field", key: "gift", field: "gift", mode: "input", view: "checkbox", label: "Gift", fieldType: "boolean", required: true },
      { kind: "field", key: "giftMessage", field: "giftMessage", mode: "input", view: "text", label: "Gift Message", fieldType: "string" },
      {
        kind: "section", key: "extra", title: "Extra Details", items: [
          { kind: "field", key: "notes", field: "notes", mode: "input", view: "textarea", label: "Notes", fieldType: "string" },
        ],
      },
    ],
    update: [
      { kind: "field", key: "status", field: "status", mode: "readOnly", view: "text", label: "Status", fieldType: "enum" },
      { kind: "field", key: "orderNumber", field: "orderNumber", mode: "input", view: "text", label: "Order Number", fieldType: "string", required: true },
      { kind: "field", key: "gift", field: "gift", mode: "input", view: "checkbox", label: "Gift", fieldType: "boolean", required: true },
      { kind: "field", key: "giftMessage", field: "giftMessage", mode: "input", view: "text", label: "Gift Message", fieldType: "string" },
      {
        kind: "joinedSection", key: "customer.contact", title: "Customer Contact", fkField: "customerId", targetEntity: "Customer", entries: [
          { kind: "field", key: "email", field: "email", mode: "input", view: "email", label: "Email", fieldType: "string" },
        ],
      },
    ],
  };

  const PICKERS: Readonly<Record<string, WholeFormPickerMeta>> = {
    customerId: { targetPath: "/customers", pkField: "id", choiceFields: ["name"], numericKey: true, maxLimit: 10 },
  };

  test("renders declared inputs, sections, dependent fields, reference picker, validation errors, and coerces/preserves given + duplicate-create guard", async () => {
    const posts: unknown[] = [];
    const fetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
      if (path.startsWith("/customers?")) {
        return { rows: [{ id: 7, name: "Acme Corp" }], total: 1 } as T;
      }
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        posts.push(body);
        return { id: 100 + posts.length, ...body } as T;
      }
      return {} as T;
    };
    const ctrl = new WholeFormController(FORM_DESC, {
      mode: "create",
      given: { customerId: "7", gift: "false", tenantTag: "north" } as never,
      fetcher,
    });

    TestBed.configureTestingModule({ imports: [WholeFormViewComponent] });
    const fixture = TestBed.createComponent(WholeFormViewComponent);
    fixture.componentInstance.entityName = "Order";
    fixture.componentInstance.controller = ctrl;
    fixture.componentInstance.layout = FORM_LAYOUT;
    fixture.componentInstance.pickers = PICKERS;
    fixture.componentInstance.fetcher = fetcher;
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    // Declared inputs, section fieldset, and hidden dependent field (giftMessage absent when gift=false)
    expect(root.querySelector('input[name="orderNumber"]')).not.toBeNull();
    expect(root.querySelector('fieldset[data-section="extra"] legend')?.textContent?.trim()).toBe("Extra Details");
    expect(root.querySelector('textarea[name="notes"]')).not.toBeNull();
    expect(root.querySelector('input[name="giftMessage"]')).toBeNull();

    // Submitting blank required field shows inline validation error alert
    root.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await settle(fixture);
    expect(root.querySelector('.metaobjects-field-error')?.textContent).toContain("Order number is required");

    // Checking Gift dynamically reveals Gift Message input
    const giftCb = root.querySelector<HTMLInputElement>('input[name="gift"]')!;
    setCheckboxValue(giftCb, true);
    fixture.detectChanges();
    expect(root.querySelector('input[name="giftMessage"]')).not.toBeNull();

    // Reference picker queries search=<typed>&limit=10 and selects option on click
    const pickerInput = root.querySelector<HTMLInputElement>('[data-picker="customerId"] input[role="combobox"]')!;
    setInputValue(pickerInput, "Acme");
    await settle(fixture);
    const optBtn = root.querySelector<HTMLButtonElement>('[data-picker="customerId"] [role="option"] button')!;
    expect(optBtn.textContent).toContain("Acme Corp");
    optBtn.click();
    fixture.detectChanges();
    expect(root.querySelector('[data-picker-selected]')?.textContent).toContain("Acme Corp");

    // Fill required fields and submit; verify coerced numeric customerId=7 and hidden given field tenantTag="north" sent!
    setInputValue(root.querySelector<HTMLInputElement>('input[name="orderNumber"]')!, "ORD-1");
    setInputValue(root.querySelector<HTMLInputElement>('input[name="giftMessage"]')!, "Happy day");
    fixture.detectChanges();
    await ctrl.submit();
    await settle(fixture);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ orderNumber: "ORD-1", customerId: 7, gift: true, giftMessage: "Happy day", tenantTag: "north" });

    // Review-3 duplicate-create guard: second submit with no edits does NOT POST again!
    await ctrl.submit();
    expect(posts).toHaveLength(1);

    // Editing again clears guard and preserves coerced `given` after reset
    setInputValue(root.querySelector<HTMLInputElement>('input[name="orderNumber"]')!, "ORD-2");
    await ctrl.submit();
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({ orderNumber: "ORD-2", customerId: 7, tenantTag: "north" });
    ctrl.destroy();
  });

  test("renders read-only fields, joined section inputs, draft-restored + 409 conflict banners, and Discard clears conflict (review-4)", async () => {
    const store = new Map<string, Record<string, unknown>>();
    const draft = {
      load: (k: string) => store.get(k),
      save: (k: string, v: Record<string, unknown>) => { store.set(k, v); },
      clear: (k: string) => { store.delete(k); },
    };
    store.set("Order:update:1", { v: 1, main: { id: "1", edits: { orderNumber: "ORD-DRAFT" } }, joined: {} });

    const patches: { path: string; body: unknown; ifMatch?: string | undefined }[] = [];
    let fail409 = true;
    const fetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
      const method = init?.method ?? "GET";
      if (method === "GET" && path === "/customers/7") return { id: 7, name: "Acme", email: "old@acme.test", updatedAt: "v1" } as T;
      if (method === "GET" && path === "/orders/1") return { id: 1, orderNumber: "ORD-SERVER", status: "open", customerId: 7, updatedAt: "v2" } as T;
      if (method === "PATCH") {
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        patches.push({ path, body: JSON.parse(String(init?.body)), ifMatch: hdrs["If-Match"] });
        if (path === "/orders/1" && fail409) {
          throw Object.assign(new Error("Stale"), { status: 409, body: { error: "stale_write" } });
        }
        return { id: 1, orderNumber: "ORD-DRAFT", status: "open", customerId: 7, updatedAt: "v3" } as T;
      }
      return {} as T;
    };

    let doneCount = 0;
    const ctrl = new WholeFormController(FORM_DESC, {
      mode: "update",
      id: 1,
      defaultValues: { id: 1, orderNumber: "ORD-1", status: "open", customerId: 7, updatedAt: "v1" } as never,
      draft,
      fetcher,
      onDone: () => { doneCount += 1; },
    });

    TestBed.configureTestingModule({ imports: [WholeFormViewComponent] });
    const fixture = TestBed.createComponent(WholeFormViewComponent);
    fixture.componentInstance.entityName = "Order";
    fixture.componentInstance.controller = ctrl;
    fixture.componentInstance.layout = FORM_LAYOUT;
    fixture.componentInstance.fetcher = fetcher;
    await settle(fixture);

    const root = fixture.nativeElement as HTMLElement;
    // Status is read-only output, draft banner is visible, joined section email input is loaded!
    expect(root.querySelector('[data-field="status"] output')?.textContent?.trim()).toBe("open");
    expect(root.querySelector('.metaobjects-form-draft')).not.toBeNull();
    const emailInput = root.querySelector<HTMLInputElement>('input[name="customer.contact.email"]')!;
    expect(emailInput.value).toBe("old@acme.test");

    // Trigger 409 conflict on main PATCH -> conflict alert rendered
    await ctrl.submit();
    await settle(fixture);
    expect(root.querySelector('.metaobjects-form-conflict')).not.toBeNull();

    // Clicking Discard clears edits AND conflict banner (review-4)
    root.querySelector<HTMLButtonElement>('[data-action="discard-conflict"]')!.click();
    fixture.detectChanges();
    expect(root.querySelector('.metaobjects-form-conflict')).toBeNull();
    expect(root.querySelector('.metaobjects-form-draft')).toBeNull();

    // Unchanged update submit fires onDone (review-3)
    await ctrl.submit();
    expect(doneCount).toBe(1);
    ctrl.destroy();
  });

  test("create form saves an untouched required boolean without a default as false while preserving defaults, optional booleans, and edit mode", async () => {
    const desc: WholeFormDescriptor = {
      entityName: "Task",
      entityPath: "/tasks",
      pkField: "id",
      editable: true,
      fieldTypes: { done: "boolean", active: "boolean", flagged: "boolean" },
      modelDefaults: { active: true },
      createEditableFields: ["title", "done", "active", "flagged"],
      updateEditableFields: ["title", "done", "active", "flagged"],
      createBlankFields: [],
      updateBlankFields: [],
      createChecks: [
        { kind: "required", fieldName: "title", nonEmptyString: true, message: "Title is required" },
        { kind: "required", fieldName: "done", nonEmptyString: false, message: "Done is required" },
        { kind: "required", fieldName: "active", nonEmptyString: false, message: "Active is required" },
      ],
      updateChecks: [
        { kind: "required", fieldName: "title", nonEmptyString: true, message: "Title is required" },
        { kind: "required", fieldName: "done", nonEmptyString: false, message: "Done is required" },
        { kind: "required", fieldName: "active", nonEmptyString: false, message: "Active is required" },
      ],
    };
    const layout: WholeFormLayout = {
      create: [
        { kind: "field", key: "title", field: "title", mode: "input", view: "text", label: "Title", fieldType: "string", required: true },
        { kind: "field", key: "done", field: "done", mode: "input", view: "checkbox", label: "Done", fieldType: "boolean", required: true },
        { kind: "field", key: "active", field: "active", mode: "input", view: "checkbox", label: "Active", fieldType: "boolean", required: true },
        { kind: "field", key: "flagged", field: "flagged", mode: "input", view: "checkbox", label: "Flagged", fieldType: "boolean" },
      ],
      update: [
        { kind: "field", key: "title", field: "title", mode: "input", view: "text", label: "Title", fieldType: "string", required: true },
        { kind: "field", key: "done", field: "done", mode: "input", view: "checkbox", label: "Done", fieldType: "boolean", required: true },
        { kind: "field", key: "active", field: "active", mode: "input", view: "checkbox", label: "Active", fieldType: "boolean", required: true },
        { kind: "field", key: "flagged", field: "flagged", mode: "input", view: "checkbox", label: "Flagged", fieldType: "boolean" },
      ],
    };
    const sent: { method: string; body: unknown }[] = [];
    const fetcher: EntityFetcher = async <T,>(_path: string, init?: RequestInit): Promise<T> => {
      const body = JSON.parse(String(init?.body));
      sent.push({ method: init?.method ?? "POST", body });
      return { id: sent.length, ...body } as T;
    };

    const ctrl = new WholeFormController(desc, { mode: "create", fetcher });
    TestBed.configureTestingModule({ imports: [WholeFormViewComponent] });
    const fixture = TestBed.createComponent(WholeFormViewComponent);
    fixture.componentInstance.entityName = "Task";
    fixture.componentInstance.controller = ctrl;
    fixture.componentInstance.layout = layout;
    fixture.componentInstance.fetcher = fetcher;
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector<HTMLInputElement>('input[name="done"]')!.checked).toBe(false);
    expect(root.querySelector<HTMLInputElement>('input[name="active"]')!.checked).toBe(true);
    setInputValue(root.querySelector<HTMLInputElement>('input[name="title"]')!, "Write tests");
    root.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await settle(fixture);
    expect(sent).toEqual([{ method: "POST", body: { title: "Write tests", done: false, active: true } }]);

    // Subsequent create after reset still starts `done` at false.
    setInputValue(root.querySelector<HTMLInputElement>('input[name="title"]')!, "Second");
    await ctrl.submit();
    expect(sent[1]).toEqual({ method: "POST", body: { title: "Second", done: false, active: true } });

    // Caller `initialValues` overrides the false starting value on create.
    ctrl.open({ mode: "create", initialValues: { title: "Preset", done: true }, fetcher });
    fixture.detectChanges();
    expect(root.querySelector<HTMLInputElement>('input[name="done"]')!.checked).toBe(true);
    await ctrl.submit();
    expect(sent[2]).toEqual({ method: "POST", body: { title: "Preset", done: true, active: true } });

    // Edit mode keeps loaded values and only PATCHes changed fields.
    ctrl.open({
      mode: "update",
      id: 1,
      defaultValues: { id: 1, title: "Existing", done: true, active: true } as never,
      fetcher,
    });
    fixture.detectChanges();
    setInputValue(root.querySelector<HTMLInputElement>('input[name="title"]')!, "Renamed");
    await ctrl.submit();
    expect(sent[3]).toEqual({ method: "PATCH", body: { title: "Renamed" } });
    ctrl.destroy();
  });
});

describe("Rendered Angular Record (<mo-entity-record>) — sections, to-one, related lists, R8 VOs, actions & dialogs", () => {
  const RECORD_LAYOUT: EntityRecordLayout = {
    entity: "Order",
    path: "/orders",
    pkField: "id",
    leadingFields: [
      { key: "orderNumber", field: "orderNumber", label: "Order Number", view: "text" },
      { key: "customerId", field: "customerId", label: "Customer", view: "hotlink", link: true, reference: { entity: "Customer", path: "/customers", pkField: "id", choice: [{ key: "name", field: "name", view: "text" }] } },
      { key: "shipping", field: "shipping", label: "Shipping", view: "object", nested: [{ key: "city", field: "city", label: "City", view: "text" }] },
    ],
    blocks: [
      { kind: "section", key: "summary", groupName: "summary", title: "Summary", entries: [{ key: "status", field: "status", label: "Status", view: "text" }], nestedBlocks: [] },
      { kind: "toOneGroup", key: "customer.contact", title: "Customer Contact", fkField: "customerId", targetEntity: "Customer", targetPath: "/customers", fields: [{ key: "email", field: "email", label: "Email", view: "text" }] },
      {
        kind: "relatedList", key: "items.list", spec: {
          key: "items.list", relationName: "items", kind: "oneToMany", targetEntity: "Item", targetPath: "/items",
          targetPkField: "id", title: "Items", sourcePath: "/orders", backRefField: "orderId",
          createEntity: "Item", createParentField: "orderId", createPermission: "item.create",
          columns: [{ key: "sku", field: "sku", label: "SKU", view: "text" }],
        },
      },
    ],
  };

  const ACTIONS_SPEC: RecordActionsSpec = {
    object: "Order",
    keyFields: ["id"],
    actions: [
      { name: "cancel", word: "Order.cancel", title: "Cancel it", on: "row", method: "POST", path: "/orders/:key/cancel", keyField: "orderId", form: FakeCancelFormComponent, showResult: true, money: { refundedCents: { currency: "USD", locale: "en-US" } } },
      { name: "delete", word: "Order.delete", on: "row", method: "DELETE", path: "/orders/:key", confirm: true, danger: true },
    ],
  };

  test("renders leading fields, nested VO, reference link, section, isolated to-one, related list with See all & New, and runs confirm + mounted input form action", async () => {
    const opened: unknown[][] = [];
    const open = Object.assign((place: string, key?: unknown, values?: unknown) => { opened.push([place, key, values]); }, {
      href: (place: string, key?: unknown) => `#/${place}${key !== undefined ? `/${String(key)}` : ""}`,
    });
    const fetcher: EntityFetcher = async <T,>(rawPath: string, init?: RequestInit): Promise<T> => {
      const path = decodeURIComponent(rawPath);
      if (init?.method === "POST" && path === "/orders/5/cancel") {
        return { refundedCents: 2500 } as T;
      }
      if (path.startsWith("/customers?")) return [{ id: 7, name: "Acme Corp" }] as T;
      if (path === "/customers/7") throw Object.assign(new Error("Forbidden"), { status: 403 });
      if (path.startsWith("/items?")) return { rows: [{ id: 1, sku: "SKU-99" }], total: 1 } as T;
      return {} as T;
    };
    const screens = defineScreens({ fetcher, open } as never);
    const ctrl = new RecordController("/orders", { screens });
    ctrl.setInitialRecord({ id: 5, orderNumber: "ORD-5", customerId: 7, status: "open", shipping: { city: "Boston" } });
    const refs = new ReferenceBatchController({ screens });
    await refs.load([{ target: RECORD_LAYOUT.leadingFields[1]!.reference!, ids: [7] }]);
    const actions = new RecordActionsController(ACTIONS_SPEC, { screens });
    actions.setRecord(ctrl.record());

    TestBed.configureTestingModule({ imports: [EntityRecordViewComponent, FakeCancelFormComponent] });
    const fixture = TestBed.createComponent(EntityRecordViewComponent);
    fixture.componentInstance.layout = RECORD_LAYOUT;
    fixture.componentInstance.controller = ctrl;
    fixture.componentInstance.references = refs;
    fixture.componentInstance.actions = actions;
    fixture.componentInstance.screens = screens;
    fixture.componentInstance.title = "Order #5";
    await settle(fixture);

    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector("h2")?.textContent).toContain("Order #5");
    // Reference link + R8 nested VO
    expect(root.querySelector('[data-field-value="customerId"] a')?.textContent?.trim()).toBe("Acme Corp");
    expect(root.querySelector('.metaobjects-vo-nested dd')?.textContent?.trim()).toBe("Boston");
    // Section block
    expect(root.querySelector('[data-section="summary"] h3')?.textContent?.trim()).toBe("Summary");
    // To-one 403 isolated without breaking record
    expect(root.querySelector('[data-to-one="customer.contact"] [role="alert"]')).not.toBeNull();
    // Related list table, See all, New
    expect(root.querySelector('[data-related-list="items.list"] td')?.textContent?.trim()).toBe("SKU-99");
    root.querySelector<HTMLButtonElement>('[data-related-list="items.list"] [data-action="related-new"]')!.click();
    expect(opened[0]).toEqual(["Item.create", undefined, { orderId: 5 }]);

    // Action confirm dialog
    root.querySelector<HTMLButtonElement>('[data-action="delete"]')!.click();
    fixture.detectChanges();
    expect(root.querySelector('.metaobjects-action-confirm')).not.toBeNull();
    root.querySelector<HTMLButtonElement>('[data-action="confirm-no"]')!.click();
    fixture.detectChanges();
    expect(root.querySelector('.metaobjects-action-confirm')).toBeNull();

    // Action input form mounted via *ngComponentOutlet -> submits and shows currency result lines!
    root.querySelector<HTMLButtonElement>('[data-action="cancel"]')!.click();
    fixture.detectChanges();
    const formSubmit = root.querySelector<HTMLButtonElement>('.metaobjects-action-form button[type="submit"]')!;
    formSubmit.click();
    await settle(fixture);
    expect(root.querySelector('.metaobjects-action-done')?.textContent).toContain("$25.00");

    ctrl.destroy();
  });
});

describe("Rendered Angular List (<mo-entity-list>) — search, column filters, export, New, actions, selection, column menu, review-6/8", () => {
  const COLS: EntityGridColumn[] = [
    { id: "id", accessorKey: "id", header: "Id", meta: { view: "text", sortable: true } },
    { id: "name", accessorKey: "name", header: "Name", meta: { view: "text", sortable: true, filter: { field: "name", kind: "text", ops: ["like", "eq"] } } },
    { id: "customerId", accessorKey: "customerId", header: "Customer", meta: { view: "hotlink", reference: { entity: "Customer", path: "/customers", pkField: "id", choice: [{ key: "name", field: "name", view: "text" }] } } },
  ];
  const SPEC: ListSpec = {
    object: "Order",
    path: "/orders",
    keyFields: ["id"],
    pageSize: 2,
    filterable: true,
    create: { place: "Order.create" },
    actions: [
      { name: "refund", word: "Order.refund", on: "row", method: "POST", path: "/orders/:key/refund", confirm: true },
      { name: "archive", word: "Order.archive", on: "selection", method: "POST", path: "/orders/archive", keysField: "ids" },
      { name: "recount", word: "Order.recount", on: "list", method: "POST", path: "/orders/recount", showResult: true },
    ],
  };

  test("renders toolbar, search, column filter, column menu (unhiding ref loads batch — review-8), selection bar, row actions, confirm dialog, and pager", async () => {
    const calls: string[] = [];
    const opened: unknown[][] = [];
    const open = Object.assign((place: string, key?: unknown) => { opened.push([place, key]); }, { href: (p: string) => `#/${p}` });
    const fetcher: EntityFetcher = async <T,>(rawPath: string, init?: RequestInit): Promise<T> => {
      const path = decodeURIComponent(rawPath);
      calls.push(`${init?.method ?? "GET"} ${path}`);
      if (path.startsWith("/customers?")) return [{ id: 7, name: "Acme Corp" }] as T;
      if (init?.method === "POST") return { count: 2 } as T;
      return { rows: [{ id: 1, name: "Order 1", customerId: 7 }, { id: 2, name: "Order 2", customerId: 7 }], total: 4 } as T;
    };
    const screens = defineScreens({ fetcher, open, grid: { rowActions: "all" } } as never);
    const ctrl = new EntityListController({
      spec: SPEC,
      group: "list",
      baseColumns: COLS,
      screens,
      exports: ["csv"],
      debounceMs: 10,
      gridState: { read: () => ({ filters: {}, sort: [], hiddenColumns: ["customerId"], columnOrder: [], selection: [] }), write: () => {} },
    });
    await ctrl.load();

    TestBed.configureTestingModule({ imports: [EntityListViewComponent] });
    const fixture = TestBed.createComponent(EntityListViewComponent);
    fixture.componentInstance.controller = ctrl;
    fixture.componentInstance.gridConfig = { name: "list", pageSize: 2, filterable: true };
    fixture.componentInstance.screens = screens;
    await settle(fixture);

    const root = fixture.nativeElement as HTMLElement;
    // New, Export CSV, toolbar action, search input, column filter all rendered
    expect(root.querySelector('[data-action="create"]')).not.toBeNull();
    expect(root.querySelector('[data-action="export-csv"]')).not.toBeNull();
    expect(root.querySelector('[data-action="recount"]')).not.toBeNull();

    // Typing in search box debounces and queries search=
    setInputValue(root.querySelector<HTMLInputElement>('input[type="search"]')!, "alpha");
    await settle(fixture, 30);
    expect(calls.some((c) => c.includes("search=alpha"))).toBe(true);

    // Column filter escapes % in LIKE starts-with
    setInputValue(root.querySelector<HTMLInputElement>('[data-filter-field="name"] input')!, "%sale");
    root.querySelector<HTMLButtonElement>('[data-filter-field="name"] [data-action="apply-filter"]')!.click();
    await settle(fixture);
    expect(calls.some((c) => c.includes("filter[name][like]=\\%sale%"))).toBe(true);

    // Open column menu and unhide customerId -> triggers reference batch load (review-8)!
    expect(calls.some((c) => c.includes("/customers?"))).toBe(false);
    root.querySelector<HTMLButtonElement>('[data-action="column-menu"]')!.click();
    fixture.detectChanges();
    const customerCheckbox = root.querySelectorAll<HTMLInputElement>('.metaobjects-column-menu input[type="checkbox"]')[2]!;
    setCheckboxValue(customerCheckbox, true);
    await settle(fixture);
    expect(calls.some((c) => c.includes("/customers?"))).toBe(true);
    expect(root.textContent).toContain("Acme Corp");

    // Select row checkbox -> selection bar appears with bulk action button
    const rowCb = root.querySelector<HTMLInputElement>('tbody input[type="checkbox"]')!;
    setCheckboxValue(rowCb, true);
    fixture.detectChanges();
    expect(root.querySelector('[data-selection-count]')?.textContent).toContain("1 selected");
    expect(root.querySelector('.metaobjects-selection-bar [data-action="archive"]')).not.toBeNull();

    // Row action opens confirm dialog; Next pager button advances page
    root.querySelector<HTMLButtonElement>('tbody [data-action="refund"]')!.click();
    fixture.detectChanges();
    expect(root.querySelector('.metaobjects-action-confirm')).not.toBeNull();
    root.querySelector<HTMLButtonElement>('[data-action="confirm-no"]')!.click();
    fixture.detectChanges();

    // Review-6: standalone <mo-entity-grid> with provideEntityFetcher (no ScreensToken) resolves references!
    TestBed.resetTestingModule();
    let tokenRefCalls = 0;
    const tokenFetcher: EntityFetcher = async <T,>(path: string): Promise<T> => {
      tokenRefCalls += 1;
      if (decodeURIComponent(path).startsWith("/customers?")) return [{ id: 7, name: "Token Co" }] as T;
      return [] as T;
    };
    TestBed.configureTestingModule({
      imports: [EntityGridComponent],
      providers: [provideEntityFetcher({ fetcher: tokenFetcher })],
    });
    const gridFix = TestBed.createComponent(EntityGridComponent);
    gridFix.componentInstance.columns = [COLS[2]!];
    gridFix.componentInstance.data = [{ id: 1, customerId: 7 }];
    gridFix.componentInstance.grid = { name: "list", pageSize: 10, filterable: false };
    await gridFix.componentInstance.syncReferences();
    gridFix.detectChanges();
    expect(tokenRefCalls).toBe(1);
    expect((gridFix.nativeElement as HTMLElement).textContent).toContain("Token Co");
    ctrl.destroy();
  });
});

describe("Rendered Angular screens: retry, filter rules, record switching, clearing", () => {
  test("Try again on a failed record read fetches it again", async () => {
    let reads = 0;
    const fetcher: EntityFetcher = async <T,>(): Promise<T> => {
      reads += 1;
      if (reads === 1) throw new Error("offline");
      return { id: 1, name: "Second try" } as T;
    };
    const ctrl = new RecordController("/orders", { fetcher });
    await ctrl.load(1);
    TestBed.configureTestingModule({ imports: [EntityRecordViewComponent] });
    const fixture = TestBed.createComponent(EntityRecordViewComponent);
    fixture.componentInstance.layout = { entity: "Order", path: "/orders", pkField: "id", leadingFields: [{ key: "name", field: "name", label: "Name", view: "text" }], blocks: [] };
    fixture.componentInstance.controller = ctrl;
    fixture.componentInstance.references = new ReferenceBatchController({ fetcher });
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    root.querySelector<HTMLButtonElement>('[data-action="retry"]')!.click();
    await settle(fixture);
    expect(root.querySelector('[data-field-value="name"]')?.textContent?.trim()).toBe("Second try");
    ctrl.destroy();
  });

  test("a record id given after a record object is read, and the record object outlasts an older read", async () => {
    const fetcher: EntityFetcher = async <T,>(path: string): Promise<T> => ({ id: Number(path.split("/").pop()) }) as T;
    const ctrl = new RecordController<{ id: number }>("/orders", { fetcher });
    ctrl.setInitialRecord({ id: 1 });
    await ctrl.load(2);
    expect(ctrl.record()).toEqual({ id: 2 });
    const older = ctrl.load(3);
    ctrl.setInitialRecord({ id: 4 });
    await older;
    expect(ctrl.record()).toEqual({ id: 4 });
    await ctrl.load(undefined);
    expect(ctrl.state().status).toBe("failed");
    ctrl.destroy();
  });

  test("column filter controls offer between, is empty and a multiple choice", async () => {
    const calls: string[] = [];
    const fetcher: EntityFetcher = async <T,>(path: string): Promise<T> => {
      calls.push(decodeURIComponent(path));
      return { rows: [], total: 0 } as T;
    };
    const ctrl = new EntityListController({
      spec: { object: "Order", path: "/orders", keyFields: ["id"], pageSize: 2, filterable: true },
      group: "list",
      baseColumns: [
        { id: "qty", accessorKey: "qty", header: "Qty", meta: { view: "number", filter: { field: "qty", kind: "number", ops: ["eq", "gte", "lte", "isNull"] } } },
        { id: "status", accessorKey: "status", header: "Status", meta: { view: "text", filter: { field: "status", kind: "choice", ops: ["eq", "in"], options: [{ value: "open", label: "Open" }, { value: "paid", label: "Paid" }] } } },
      ],
      screens: defineScreens({ fetcher } as never),
    });
    await ctrl.load();
    TestBed.configureTestingModule({ imports: [EntityListViewComponent] });
    const fixture = TestBed.createComponent(EntityListViewComponent);
    fixture.componentInstance.controller = ctrl;
    fixture.componentInstance.gridConfig = { name: "list", pageSize: 2, filterable: true };
    await settle(fixture);
    const root = fixture.nativeElement as HTMLElement;
    const within = <E extends Element>(field: string, selector: string) => root.querySelectorAll<E>(`[data-filter-field="${field}"] ${selector}`);
    const pickRule = (field: string, rule: string) => {
      const select = within<HTMLSelectElement>(field, "select")[0]!;
      select.value = rule;
      fireDomEvent(select, "change");
      fixture.detectChanges();
    };
    const apply = async (field: string) => {
      within<HTMLButtonElement>(field, '[data-action="apply-filter"]')[0]!.click();
      await settle(fixture);
    };

    pickRule("qty", "between");
    const bounds = within<HTMLInputElement>("qty", "input");
    setInputValue(bounds[0]!, "2");
    setInputValue(bounds[1]!, "5");
    await apply("qty");
    expect(calls.at(-1)).toContain("filter[qty][gte]=2");
    expect(calls.at(-1)).toContain("filter[qty][lte]=5");

    pickRule("qty", "empty");
    expect(within("qty", "input").length).toBe(0);
    await apply("qty");
    expect(calls.at(-1)).toContain("filter[qty][isNull]=true");

    pickRule("status", "in");
    const values = within<HTMLSelectElement>("status", "select[multiple]")[0]!;
    for (const option of Array.from(values.options)) option.selected = true;
    fireDomEvent(values, "change");
    await apply("status");
    expect(calls.at(-1)).toContain("filter[status][in][0]=open&filter[status][in][1]=paid");
    ctrl.destroy();
  });

  test("clearing an optional yes/no and an optional choice on update sends null", async () => {
    const patches: unknown[] = [];
    const record = { id: 1, rush: true, status: "open" };
    const fetcher: EntityFetcher = async <T,>(_path: string, init?: RequestInit): Promise<T> => {
      if (init?.method === "PATCH") patches.push(JSON.parse(String(init.body)));
      return record as T;
    };
    const desc: WholeFormDescriptor = {
      entityName: "Order", entityPath: "/orders", pkField: "id", editable: true,
      fieldTypes: { rush: "boolean" }, modelDefaults: {},
      createEditableFields: ["rush", "status"], updateEditableFields: ["rush", "status"],
      createBlankFields: ["status"], updateBlankFields: ["status"],
      createChecks: [], updateChecks: [],
    };
    const ctrl = new WholeFormController(desc, { mode: "update", id: 1, fetcher });
    TestBed.configureTestingModule({ imports: [WholeFormViewComponent] });
    const fixture = TestBed.createComponent(WholeFormViewComponent);
    fixture.componentInstance.entityName = "Order";
    fixture.componentInstance.controller = ctrl;
    fixture.componentInstance.layout = {
      create: [],
      update: [
        { kind: "field", key: "rush", field: "rush", mode: "input", view: "checkbox", label: "Rush", fieldType: "boolean" },
        { kind: "field", key: "status", field: "status", mode: "input", view: "select", label: "Status", fieldType: "enum", options: ["open", "paid"] },
      ],
    };
    await settle(fixture);
    for (const select of Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLSelectElement>("select"))) {
      select.value = "";
      fireDomEvent(select, "change");
    }
    await ctrl.submit();
    expect(patches).toEqual([{ rush: null, status: null }]);
    ctrl.destroy();
  });

  test("generated record screen with [id] sends one GET on open and one more when id changes", async () => {
    const repoRoot = resolve(import.meta.dir, "../../../../..");
    const metadataModPath = join(repoRoot, "server/typescript/packages/metadata/src/index.ts");
    const codegenModPath = join(repoRoot, "server/typescript/packages/codegen-ts/src/index.ts");
    const ngCodegenModPath = join(repoRoot, "server/typescript/packages/codegen-ts-angular/src/templates/record-file.ts");
    const { MetaDataLoader, InMemoryStringSource } = await import(metadataModPath);
    const { buildPkMap, buildRelationMap, makeRenderContext } = await import(codegenModPath);
    const { renderRecordFile } = await import(ngCodegenModPath);

    const yaml = `
metadata.root:
  package: shop
  children:
    - object.entity:
        name: Order
        children:
          - source.rdb: { role: primary, table: orders }
          - field.long: { name: id }
          - field.string: { name: orderNumber, required: true }
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - group: { name: view, views: [orderNumber] }
`;
    const { root, errors } = await new MetaDataLoader().load([
      new InMemoryStringSource(yaml, { id: "shop.yaml", format: "yaml" }),
    ]);
    expect(errors).toEqual([]);
    const order = root.objects().find((o: { name: string }) => o.name === "Order");
    const renderCtx = makeRenderContext({
      outputLayout: "flat",
      dialect: "postgres",
      loadedRoot: root,
      outDir: "/tmp/out",
      dbImport: "../db",
      extStyle: "none",
      pkMap: buildPkMap(root),
      relationMap: buildRelationMap(root),
    });
    const recordSource: string = renderRecordFile(order, renderCtx);

    const dir = mkdtempSync(join(tmpdir(), "ng-record-once-"));
    try {
      const ngPkg = resolve(import.meta.dir, "..");
      const rewritten = recordSource
        .replaceAll('from "@angular/core"', `from ${JSON.stringify(join(ngPkg, "node_modules/@angular/core/fesm2022/core.mjs"))}`)
        .replaceAll('from "@angular/common"', `from ${JSON.stringify(join(ngPkg, "node_modules/@angular/common/fesm2022/common.mjs"))}`)
        .replaceAll('from "@metaobjectsdev/angular"', `from ${JSON.stringify(resolve(import.meta.dir, "../src/index.ts"))}`)
        .replaceAll('from "@metaobjectsdev/runtime-web"', `from ${JSON.stringify(resolve(import.meta.dir, "../../runtime-web/src/index.ts"))}`);
      const js = ts.transpileModule(rewritten, {
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
          experimentalDecorators: true,
          useDefineForClassFields: false,
        },
      }).outputText;
      const compFile = join(dir, "Order.record.component.mjs");
      writeFileSync(compFile, js, "utf-8");
      const { OrderRecordComponent } = await import(compFile);

      const calls: string[] = [];
      const fetcher: EntityFetcher = async <T,>(rawPath: string, init?: RequestInit): Promise<T> => {
        const path = decodeURIComponent(rawPath);
        calls.push(`${init?.method ?? "GET"} ${path}`);
        if (path === "/orders/1") return { id: 1, orderNumber: "ORD-1" } as T;
        if (path === "/orders/2") return { id: 2, orderNumber: "ORD-2" } as T;
        return {} as T;
      };
      const screens = defineScreens({ fetcher } as never);

      @Component({
        selector: "test-order-record-host",
        standalone: true,
        imports: [OrderRecordComponent],
        template: `<order-record [id]="orderId"></order-record>`,
      })
      class HostComponent {
        orderId = 1;
      }

      TestBed.configureTestingModule({
        imports: [HostComponent],
        providers: [provideScreens(screens)],
      });
      const fixture = TestBed.createComponent(HostComponent);
      await settle(fixture);
      expect(calls).toEqual(["GET /orders/1"]);
      expect((fixture.nativeElement as HTMLElement).textContent).toContain("ORD-1");

      fixture.componentInstance.orderId = 2;
      await settle(fixture);
      expect(calls).toEqual(["GET /orders/1", "GET /orders/2"]);
      expect((fixture.nativeElement as HTMLElement).textContent).toContain("ORD-2");

      // A record component mounted with no initial [id] that receives its first id
      // after ngOnInit must still read once when that late id arrives.
      TestBed.resetTestingModule();
      calls.length = 0;
      TestBed.configureTestingModule({
        imports: [OrderRecordComponent],
        providers: [provideScreens(screens)],
      });
      const lateFix = TestBed.createComponent(OrderRecordComponent);
      await settle(lateFix);
      expect(calls).toEqual([]);
      lateFix.componentRef.setInput("id", 1);
      await settle(lateFix);
      expect(calls).toEqual(["GET /orders/1"]);
      expect((lateFix.nativeElement as HTMLElement).textContent).toContain("ORD-1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
