import { describe, expect, test } from "bun:test";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { COMPILE_TIMEOUT_MS, generateAngular, mountAngular, typeProblems } from "./support/generated-angular.js";

function ticketModel(grouped: boolean): string {
  return JSON.stringify({
    "metadata.root": {
      package: "shop",
      children: [
        {
          "object.entity": {
            name: "Ticket",
            children: [
              { "source.rdb": { "@table": "tickets" } },
              { "field.long": { name: "id" } },
              { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
              { "field.string": { name: "title", "@required": true } },
              { "field.string": { name: "code", "@required": true, "@dbDefault": "'AUTO'" } },
              { "field.int": { name: "count" } },
              { "field.decimal": { name: "amount", "@precision": 20, "@scale": 2 } },
              { "field.boolean": { name: "done", "@required": true } },
              { "field.boolean": { name: "active", "@required": true, "@default": true } },
              { "field.boolean": { name: "archived", "@default": false } },
              { "field.boolean": { name: "synced", "@required": true, "@dbDefault": "true" } },
              { "field.boolean": { name: "pinned" } },
              ...(grouped
                ? [
                    { "group.views": { name: "create", "@views": ["title", "code", "count", "amount", "done", "active", "archived", "synced", "pinned"] } },
                    { "group.views": { name: "update", "@views": ["title", "code", "count", "amount", "done", "active", "archived", "synced", "pinned"] } },
                  ]
                : []),
            ],
          },
        },
      ],
    },
  });
}

async function loadModel(grouped: boolean) {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(ticketModel(grouped), { id: "ticket.json" }),
  ]);
  expect(errors.map((e) => e.message)).toEqual([]);
  return root;
}

interface DomEl {
  hasAttribute(name: string): boolean;
  dispatchEvent(ev: unknown): boolean;
  querySelector(selector: string): DomInput | null;
}

interface DomInput extends DomEl {
  value: string;
}

const fire = (el: DomEl, type: string) => {
  const win = (globalThis as unknown as { window: { Event: new (t: string, i?: { bubbles?: boolean }) => unknown } }).window;
  el.dispatchEvent(new win.Event(type, { bubbles: true }));
};

describe("Angular generated forms — optional booleans, @dbDefault, and text start values", () => {
  test("whole form: @dbDefault is optional and omitted on create, stays required on edit; optional boolean omitted when untouched and false when set", async () => {
    const root = await loadModel(true);
    const { files } = await generateAngular(root);
    expect(typeProblems(files)).toEqual([]);

    const ng = await mountAngular(files);
    try {
      const { TicketFormComponent } = await ng.module("Ticket.form.component");
      const requests: Array<{ method: string; body: unknown }> = [];
      let storedRow: Record<string, unknown> = {
        id: 1, title: "Old", code: "C1", done: true, active: true, archived: false, synced: true, pinned: null,
      };
      const screens = ng.runtime.defineScreens({
        fetcher: async <T,>(_path: string, init?: RequestInit): Promise<T> => {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          const method = init?.method ?? "POST";
          requests.push({ method, body });
          if (method === "PATCH") {
            storedRow = { ...storedRow, ...body };
            return storedRow as T;
          }
          return { id: requests.length, ...body } as T;
        },
      });

      // Create: code (@required @dbDefault) and synced (@required @dbDefault) and pinned (optional) left alone -> omitted.
      // Required done -> false; @default active -> true, archived -> false.
      ng.TestBed.resetTestingModule();
      ng.TestBed.configureTestingModule({
        imports: [TicketFormComponent],
        providers: [ng.runtime.provideScreens(screens)],
      });
      const createFix = ng.TestBed.createComponent(TicketFormComponent);
      createFix.detectChanges();
      const createEl = createFix.nativeElement as DomEl;
      const codeInput = createEl.querySelector('input[name="code"]')!;
      expect(codeInput.hasAttribute("required")).toBe(false);
      const titleInput = createEl.querySelector('input[name="title"]')!;
      titleInput.value = "First";
      fire(titleInput, "input");
      createFix.detectChanges();
      expect(await createFix.componentInstance.submit()).toBe(true);
      expect(requests[0]).toEqual({
        method: "POST",
        body: { title: "First", done: false, active: true, archived: false },
      });

      // Create: typing into @dbDefault code and clearing it back to empty still omits code.
      // Selecting pinned Yes then No sends pinned: false.
      titleInput.value = "Second";
      fire(titleInput, "input");
      codeInput.value = "TEMP";
      fire(codeInput, "input");
      codeInput.value = "";
      fire(codeInput, "input");
      const pinnedSelect = createEl.querySelector('select[name="pinned"]')!;
      pinnedSelect.value = "true";
      fire(pinnedSelect, "change");
      pinnedSelect.value = "false";
      fire(pinnedSelect, "change");
      createFix.detectChanges();
      expect(await createFix.componentInstance.submit()).toBe(true);
      expect(requests[1]).toEqual({
        method: "POST",
        body: { title: "Second", done: false, active: true, archived: false, pinned: false },
      });

      // Edit: @required @dbDefault code stays required; untouched pinned stays out of PATCH; setting pinned to No sends false.
      ng.TestBed.resetTestingModule();
      ng.TestBed.configureTestingModule({
        imports: [TicketFormComponent],
        providers: [ng.runtime.provideScreens(screens)],
      });
      const editFix = ng.TestBed.createComponent(TicketFormComponent);
      editFix.componentInstance.mode = "update";
      editFix.componentInstance.defaultValues = {
        id: 1, title: "Old", code: "C1", done: true, active: true, archived: false, synced: true, pinned: null,
      };
      editFix.detectChanges();
      const editEl = editFix.nativeElement as DomEl;
      const editCode = editEl.querySelector('input[name="code"]')!;
      expect(editCode.hasAttribute("required")).toBe(true);
      editCode.value = "";
      fire(editCode, "input");
      editFix.detectChanges();
      expect(await editFix.componentInstance.submit()).toBe(false);
      expect(editFix.componentInstance.controller.errors().code).toBeDefined();

      editCode.value = "C1";
      fire(editCode, "input");
      const editTitle = editEl.querySelector('input[name="title"]')!;
      editTitle.value = "Renamed";
      fire(editTitle, "input");
      editFix.detectChanges();
      expect(await editFix.componentInstance.submit()).toBe(true);
      expect(requests[2]).toEqual({ method: "PATCH", body: { title: "Renamed" } });

      const editPinned = editEl.querySelector('select[name="pinned"]')!;
      editPinned.value = "true";
      fire(editPinned, "change");
      editPinned.value = "false";
      fire(editPinned, "change");
      editFix.detectChanges();
      expect(await editFix.componentInstance.submit()).toBe(true);
      expect(requests[3]).toEqual({ method: "PATCH", body: { pinned: false } });

      // Text initialValues convert numbers and booleans; decimal stays exact text; invalid text is not turned into 0 or false.
      ng.TestBed.resetTestingModule();
      ng.TestBed.configureTestingModule({
        imports: [TicketFormComponent],
        providers: [ng.runtime.provideScreens(screens)],
      });
      const initFix = ng.TestBed.createComponent(TicketFormComponent);
      initFix.componentInstance.initialValues = {
        title: "Preset",
        count: "12" as unknown as number,
        amount: "12345678901234567.10",
        done: "true" as unknown as boolean,
        pinned: "false" as unknown as boolean,
      };
      initFix.detectChanges();
      const amountInput = (initFix.nativeElement as DomEl).querySelector('input[name="amount"]')!;
      expect(amountInput.value).toBe("12345678901234567.10");
      expect(await initFix.componentInstance.submit()).toBe(true);
      expect(requests[4]).toEqual({
        method: "POST",
        body: {
          title: "Preset",
          count: 12,
          amount: "12345678901234567.10",
          done: true,
          active: true,
          archived: false,
          pinned: false,
        },
      });
      // Typing a high-precision decimal also stays exact text rather than rounding through Number().
      amountInput.value = "98765432109876543.20";
      fire(amountInput, "input");
      initFix.detectChanges();
      expect(await initFix.componentInstance.submit()).toBe(true);
      expect(requests[5]).toEqual({
        method: "POST",
        body: {
          title: "Preset",
          count: 12,
          amount: "98765432109876543.20",
          done: true,
          active: true,
          archived: false,
          pinned: false,
        },
      });

      ng.TestBed.resetTestingModule();
      ng.TestBed.configureTestingModule({
        imports: [TicketFormComponent],
        providers: [ng.runtime.provideScreens(screens)],
      });
      const badFix = ng.TestBed.createComponent(TicketFormComponent);
      badFix.componentInstance.initialValues = {
        title: "Bad", count: "abc" as unknown as number, pinned: "maybe" as unknown as boolean,
      };
      badFix.detectChanges();
      expect(badFix.componentInstance.controller.values().count).toBe("abc");
      expect(badFix.componentInstance.controller.values().pinned).toBe("maybe");
    } finally {
      ng.close();
    }
  }, COMPILE_TIMEOUT_MS);

  test("flat form: @dbDefault is not required and omitted when empty on create; untouched optional boolean is omitted, touched-back-to-off sends false", async () => {
    const root = await loadModel(false);
    const { files } = await generateAngular(root);
    expect(typeProblems(files)).toEqual([]);

    const ng = await mountAngular(files);
    try {
      const { TicketFormComponent } = await ng.module("Ticket.form.component");
      ng.TestBed.resetTestingModule();
      ng.TestBed.configureTestingModule({ imports: [TicketFormComponent] });
      const fix = ng.TestBed.createComponent(TicketFormComponent);
      const emitted: Record<string, unknown>[] = [];
      fix.componentInstance.submitted.subscribe((v: Record<string, unknown>) => emitted.push(v));
      fix.detectChanges();

      // Create: fill only title; @dbDefault code & synced and optional pinned are omitted;
      // required done -> false; @default active -> true, archived -> false.
      fix.componentInstance.form.controls.title.setValue("Plain");
      fix.componentInstance.form.controls.title.markAsDirty();
      fix.detectChanges();
      expect(fix.componentInstance.form.valid).toBe(true);
      fix.componentInstance.onSubmit();
      expect(emitted).toHaveLength(1);
      expect(emitted[0]?.title).toBe("Plain");
      expect(emitted[0]?.done).toBe(false);
      expect(emitted[0]?.active).toBe(true);
      expect(emitted[0]?.archived).toBe(false);
      expect("code" in emitted[0]!).toBe(false);
      expect("synced" in emitted[0]!).toBe(false);
      expect("pinned" in emitted[0]!).toBe(false);

      // Touching optional pinned on then back off sends pinned: false.
      fix.componentInstance.form.controls.pinned.setValue(true);
      fix.componentInstance.form.controls.pinned.markAsDirty();
      fix.componentInstance.form.controls.pinned.setValue(false);
      fix.componentInstance.form.controls.pinned.markAsDirty();
      fix.detectChanges();
      fix.componentInstance.onSubmit();
      expect(emitted).toHaveLength(2);
      expect(emitted[1]?.pinned).toBe(false);

      // Edit mode: empty @required @dbDefault code is not accepted.
      Object.defineProperty(fix.componentInstance, "mode", { value: () => "update" });
      fix.detectChanges();
      fix.componentInstance.onSubmit();
      expect(emitted).toHaveLength(2);
    } finally {
      ng.close();
    }
  }, COMPILE_TIMEOUT_MS);
});
