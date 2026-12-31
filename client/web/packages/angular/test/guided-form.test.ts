// A guided Angular form, drawn and used: problems with a way to each field, plain messages, cancel,
// nothing changed, changed fields only, test ids, optional mark. And a form that asks for none of it.
import "./setup.js";
import "zone.js";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { TestBed } from "@angular/core/testing";
import { BrowserDynamicTestingModule, platformBrowserDynamicTesting } from "@angular/platform-browser-dynamic/testing";
import {
  WholeFormController, WholeFormViewComponent,
  type EntityFetcher, type WholeFormControllerOptions, type WholeFormDescriptor, type WholeFormLayout,
} from "../src/index.js";

const fromReact = createRequire(join(resolve(import.meta.dir, "../../react"), "package.json"));
const { JSDOM } = fromReact("jsdom") as { JSDOM: new (html: string, opts?: Record<string, unknown>) => { window: Record<string, unknown> } };

beforeAll(() => {
  const g = globalThis as Record<string, unknown>;
  if (g.document === undefined) {
    const { window } = new JSDOM("<!DOCTYPE html><html><body></body></html>", { url: "http://localhost/" });
    g.window = window;
    for (const k of [
      "document", "HTMLElement", "Element", "Node", "Event", "CustomEvent", "MouseEvent", "KeyboardEvent",
      "HTMLInputElement", "HTMLSelectElement", "HTMLTextAreaElement", "HTMLButtonElement", "HTMLAnchorElement",
      "DocumentFragment", "Text", "Comment", "MutationObserver", "DOMParser", "getComputedStyle", "NodeFilter", "navigator",
    ]) if (g[k] === undefined) g[k] = window[k];
  }
  try {
    TestBed.initTestEnvironment(BrowserDynamicTestingModule, platformBrowserDynamicTesting());
  } catch {
    // Already initialized in this process.
  }
});
afterEach(() => { TestBed.resetTestingModule(); });

const DESC: WholeFormDescriptor = {
  entityName: "Parcel", entityPath: "/parcels", pkField: "id", editable: true,
  createEditableFields: ["code", "note", "feeCents"], updateEditableFields: ["code", "note", "feeCents"],
  createBlankFields: ["note"], updateBlankFields: ["note"],
  createChecks: [
    { kind: "required", fieldName: "code", nonEmptyString: true, message: "code is required" },
    { kind: "maxLength", fieldName: "note", value: 8, message: "note: at most 8" },
    { kind: "numMin", fieldName: "feeCents", value: 500, message: "feeCents: min 500" },
  ],
  updateChecks: [{ kind: "maxLength", fieldName: "note", value: 8, message: "note: at most 8" }],
  joinedSections: [{
    key: "sender.contact", relationship: "sender", fkField: "senderId", targetEntity: "Person", targetPath: "/people",
    targetPkField: "id", targetChoiceFields: ["name"], targetUpdatePermission: "person.update", title: "Sender",
    editableFields: ["email"], blankFields: [],
    checks: [{ kind: "minLength", fieldName: "email", value: 5, message: "email: at least 5" }],
  }],
};
const CODE = { kind: "field", key: "code", field: "code", mode: "input", view: "text", label: "Code", fieldType: "string", required: true } as const;
const NOTE = { kind: "field", key: "note.entry", field: "note", mode: "input", view: "text", label: "Note", fieldType: "string" } as const;
const FEE = { kind: "field", key: "feeCents", field: "feeCents", mode: "input", view: "currency", label: "Fee", fieldType: "currency", currency: { currency: "USD", locale: "en-US" } } as const;
const LAYOUT: WholeFormLayout = {
  create: [CODE, { kind: "section", key: "more", title: "More", items: [NOTE, FEE] }],
  update: [CODE, NOTE, FEE, {
    kind: "joinedSection", key: "sender.contact", title: "Sender", fkField: "senderId", targetEntity: "Person",
    entries: [{ kind: "field", key: "email.entry", field: "email", mode: "input", view: "email", label: "Email", fieldType: "string" }],
  }],
};
const RECORD = { id: 4, code: "A1", note: "Ring", feeCents: 700, senderId: 9 };
const SENDER = { id: 9, name: "Ada", email: "ada@example.com" };

function draw(options: WholeFormControllerOptions, desc: WholeFormDescriptor = DESC) {
  const sent: { url: string; body: unknown }[] = [];
  const fetcher: EntityFetcher = async <T,>(url: string, init?: RequestInit): Promise<T> => {
    const body: unknown = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    sent.push({ url, body });
    return { ...RECORD, ...(body as object | undefined) } as T;
  };
  const controller = new WholeFormController(desc, { fetcher, ...options });
  TestBed.configureTestingModule({ imports: [WholeFormViewComponent] });
  const fixture = TestBed.createComponent(WholeFormViewComponent);
  document.body.appendChild(fixture.nativeElement as HTMLElement);
  for (const [name, value] of Object.entries({ entityName: "Parcel", controller, layout: LAYOUT, fetcher })) fixture.componentRef.setInput(name, value);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const settle = async (): Promise<void> => {
    await new Promise((r) => setTimeout(r, 5));
    fixture.detectChanges();
  };
  return {
    controller, root, sent, settle,
    byId: <E extends HTMLElement = HTMLElement>(id: string) => root.querySelector<E>(`[data-testid="${id}"]`),
    type: (el: HTMLInputElement, value: string): void => {
      el.value = value;
      el.dispatchEvent(new (el.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
      fixture.detectChanges();
    },
    submit: async (): Promise<void> => {
      root.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
      await settle();
    },
  };
}
const edit = { mode: "update", id: 4, defaultValues: RECORD, joinedValues: { "sender.contact": SENDER } } as const;
const text = (el: Element | null): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

describe("a guided Angular form", () => {
  test("lists each problem in plain words, in the form's order, and its button moves the focus there", async () => {
    const f = draw({ guided: true, testId: "parcel", initialValues: { note: "Ring the bell", feeCents: 100 } });
    await f.submit();
    expect(text(f.byId("parcel.summary"))).toBe(
      "Not saved: 3 fields need a fix.Code is needed.Note: At most 8 characters (13 now).Fee: At least $5.00.",
    );
    expect(f.sent).toEqual([]);
    const note = f.byId<HTMLInputElement>("parcel.field.note")!;
    f.byId("parcel.summary.note")!.click();
    expect(document.activeElement === note).toBe(true);
    expect(note.getAttribute("aria-invalid")).toBe("true");
    expect(text(f.root.querySelector(`[id="${note.getAttribute("aria-describedby")}"]`))).toBe("At most 8 characters (13 now).");

    const fee = f.byId<HTMLInputElement>("parcel.field.feeCents")!;
    f.byId("parcel.summary.feeCents")!.click();
    expect(document.activeElement === fee).toBe(true);
    expect(text(f.root.querySelector(`[id="${fee.getAttribute("aria-describedby")}"]`))).toBe("At least $5.00.");
  });

  test("an edit with nothing changed says so and sends nothing; the next edit ends the answer", async () => {
    const done: unknown[] = [];
    const f = draw({ ...edit, guided: true, onDone: (row) => { done.push(row); } });
    await f.submit();
    expect(text(f.root.querySelector(".metaobjects-form-unchanged"))).toBe("Not saved: nothing has changed yet.");
    expect([f.sent, done]).toEqual([[], []]);
    f.type(f.root.querySelector<HTMLInputElement>('input[name="note"]')!, "Knock");
    expect(f.root.querySelector(".metaobjects-form-unchanged")).toBeNull();
    await f.submit();
    expect(f.sent).toEqual([{ url: "/parcels/4", body: { note: "Knock" } }]);
    expect(done).toHaveLength(1);
  });

  test("a joined record's problem is in the list, with a way to it", async () => {
    const f = draw({ ...edit, guided: true, testId: "parcel" });
    const email = f.byId<HTMLInputElement>("parcel.field.sender.contact.email")!;
    f.type(email, "a@b");
    await f.submit();
    expect(text(f.byId("parcel.summary"))).toBe("Not saved: one field needs a fix.Email: At least 5 characters (3 now).");
    f.byId("parcel.summary.sender.contact.email")!.click();
    expect(document.activeElement === email).toBe(true);
  });

  test("cancel calls the page, and the optional mark is only on fields that may be empty", async () => {
    let cancelled = 0;
    const f = draw({ guided: true, testId: "parcel", optionalMark: true, onCancel: () => { cancelled += 1; } });
    expect(text(f.byId("parcel.cancel"))).toBe("Cancel");
    f.byId("parcel.cancel")!.click();
    expect(cancelled).toBe(1);
    expect(Array.from(f.root.querySelectorAll("label")).map(text)).toEqual(["Code *", "Note optional", "Fee optional"]);
  });

  test("the app's words replace any of the sentences", async () => {
    const words = {
      "form.problems": "Look again", "Parcel.code.label": "Tag", "Parcel.code.problem.required": "Give it a tag.", "form.cancel": "Back",
    };
    const f = draw({ guided: true, words, onCancel: () => {}, initialValues: { feeCents: 900 } });
    await f.submit();
    expect(text(f.root.querySelector(".metaobjects-form-summary"))).toBe("Look againTag: Give it a tag.");
    expect(text(f.root.querySelector('[data-action="cancel"]'))).toBe("Back");
  });

  test("the app's settings turn it on for every form, and the page can turn it off", async () => {
    const screens = { form: { guided: true, testId: "all" } } as unknown as WholeFormControllerOptions["screens"];
    expect(draw({ screens }).controller.guided()).toBe(true);
    TestBed.resetTestingModule();
    expect(draw({ screens, guided: false }).controller.guided()).toBe(false);
  });

  test("a form that asks for none of it keeps its messages and its markup", async () => {
    const f = draw({ initialValues: { note: "Ring the bell" } });
    await f.submit();
    expect(Array.from(f.root.querySelectorAll(".metaobjects-field-error")).map(text)).toEqual(["code is required", "note: at most 8"]);
    expect(f.root.querySelector("[data-testid],[aria-describedby],.metaobjects-form-summary,[data-action=cancel]")).toBeNull();
    TestBed.resetTestingModule();
    const done: unknown[] = [];
    const same = draw({ ...edit, onDone: (row) => { done.push(row); } });
    await same.submit();
    expect(done).toHaveLength(1);
  });
});
