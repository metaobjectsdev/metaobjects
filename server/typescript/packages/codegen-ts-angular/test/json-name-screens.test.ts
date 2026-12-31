// The Angular half of the browser door of fixtures/json-name-conformance/doors: what the generators
// write for swapped JSON names compiles as well as the same model without them, and sends and shows
// what the React screens do (ADR-0079). `screens-groups.json` adds the view groups that make a form
// and a list read and save by themselves.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { proveCase } from "@metaobjectsdev/conformance/proof";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { COMPILE_TIMEOUT_MS, generateAngular, mountAngular, typeProblems } from "./support/generated-angular.js";

const DOORS = resolve(import.meta.dir, "../../../../../fixtures/json-name-conformance/doors");

async function generated(files: readonly string[], jsonNames: boolean): Promise<ReadonlyMap<string, string>> {
  const text = (id: string): string => {
    const json = readFileSync(join(DOORS, id), "utf8");
    return jsonNames ? json : JSON.stringify(JSON.parse(json), (key, value: unknown) => (key === "@jsonName" ? undefined : value));
  };
  const { root, errors } = await new MetaDataLoader().load(files.map((id) => new InMemoryStringSource(text(id), { id })));
  expect(errors).toEqual([]);
  return (await generateAngular(root)).files;
}

type Row = Record<string, unknown>;
interface ScreenCase {
  readonly name: string;
  readonly fill: Row;
  readonly sent: Row;
  readonly reply: unknown;
  readonly shows: Readonly<Record<string, string>>;
  readonly columns: Readonly<Record<string, readonly string[]>>;
}
const { cases } = JSON.parse(readFileSync(join(DOORS, "screens.json"), "utf8")) as { cases: readonly ScreenCase[] };
const caseOf = (name: string): ScreenCase => cases.find((c) => c.name === name)!;
const LABELS: Readonly<Record<string, string>> = { a: "A", b: "B", num: "Num", txt: "Txt", contentType: "Content Type" };
const PLAIN = ["meta.json"];
const GROUPED = [...PLAIN, "screens-groups.json"];

describe("Angular screens with JSON names", () => {
  for (const [label, files] of [["plain", PLAIN], ["grouped", GROUPED]] as const) {
    test(`the ${label} screens compile as well as those of the same model without a JSON name`, async () => {
      const renamed = await generated(files, true);
      expect([...renamed.values()].some((source) => source.includes("JsonNames"))).toBe(true);
      const problems = (set: ReadonlyMap<string, string>): string[] => typeProblems(set).map((p) => p.replace(/^.*\/set0\//, "")).sort();
      expect(problems(renamed)).toEqual(problems(await generated(files, false)));
    }, COMPILE_TIMEOUT_MS);
  }

  test("the form, the list and the record send and show the same as the React ones", async () => {
    const plain = await mountAngular(await generated(PLAIN, true));
    const grouped = await mountAngular(await generated(GROUPED, true));
    const created = caseOf("screen-form-submits");
    const listed = caseOf("screen-list-columns");
    const record = caseOf("screen-record");
    try {
      const calls: { method: string; path: string; body?: Row }[] = [];
      const fetcher = async (path: string, init?: RequestInit): Promise<unknown> => {
        const method = init?.method ?? "GET";
        calls.push({ method, path: decodeURIComponent(path), ...(init?.body == null ? {} : { body: JSON.parse(String(init.body)) as Row }) });
        if (method === "POST") return { item_id: 7 };
        return structuredClone(path === "/items/1" ? record.reply : { rows: listed.reply, total: (listed.reply as Row[]).length });
      };
      const settle = async (fixture: any): Promise<void> => {
        fixture.detectChanges();
        await new Promise((r) => setTimeout(r, 30));
        fixture.detectChanges();
      };
      /** `component` of `app`, mounted with its `inputs`, and the TestBed it stands in. */
      const mount = async (app: typeof plain, component: unknown, inputs: Row = {}): Promise<any> => {
        const { TestBed, runtime } = app;
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
          imports: [component],
          providers: [runtime.provideScreens(runtime.defineScreens({ fetcher })), runtime.provideEntityFetcher({ fetcher })],
        });
        const fixture = TestBed.createComponent(component);
        for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
        await settle(fixture);
        return fixture;
      };
      const fill = (el: any, attribute: string): void => {
        for (const [field, value] of Object.entries(created.fill)) {
          const input = el.querySelector(`[${attribute}="${field}"]`);
          expect([field, input === null]).toEqual([field, false]);
          input.value = String(value);
          input.dispatchEvent(new input.ownerDocument.defaultView.Event("input", { bubbles: true }));
        }
      };
      const posted = (): Row => {
        const post = calls.filter((c) => c.method === "POST");
        expect(post.map((c) => c.path)).toEqual(["/items"]);
        calls.length = 0;
        return post[0]!.body!;
      };

      // The plain form hands its values to the page, which sends them with the generated service.
      const { ItemFormComponent } = await plain.module("Item.form.component");
      const { ItemService } = await plain.module("Item.service");
      const form = await mount(plain, ItemFormComponent);
      const service = plain.TestBed.inject(ItemService);
      let sending: Promise<unknown> | undefined;
      form.componentInstance.submitted.subscribe((values: Row) => { sending = service.create(values); });
      fill(form.nativeElement, "formControlName");
      await settle(form);
      form.nativeElement.querySelector("button[type=submit]").click();
      expect(await sending).toEqual({ id: 7 });
      // It draws every field as a text input, so it sends text, and a blank for each field left alone.
      const typed = Object.entries(posted()).filter(([, value]) => value !== "");
      expect(Object.fromEntries(typed)).toEqual(Object.fromEntries(Object.entries(created.sent).map(([key, value]) => [key, String(value)])));

      const whole = await mount(grouped, (await grouped.module("Item.form.component")).ItemFormComponent);
      fill(whole.nativeElement, "name");
      await settle(whole);
      whole.nativeElement.querySelector("button[type=submit]").click();
      await settle(whole);
      expect(posted()).toEqual(created.sent);

      for (const app of [plain, grouped]) {
        const list = await mount(app, (await app.module("Item.grid.component")).ItemGridComponent);
        const texts = (selector: string, inside: any = list.nativeElement): string[] =>
          [...inside.querySelectorAll(selector)].map((el: any) => el.textContent.trim());
        const headings = texts("thead tr:first-child th").map((h) => h.replace(/[^\w ]/g, "").trim());
        const rows = [...list.nativeElement.querySelectorAll("tbody tr")].map((tr: any) => texts("td", tr));
        for (const [field, values] of Object.entries(listed.columns)) {
          expect([field, rows.map((row) => row[headings.indexOf(LABELS[field]!)])]).toEqual([field, [...values]]);
        }

        const shown = await mount(app, (await app.module("Item.record.component")).ItemRecordComponent, { id: 1 });
        const facts = new Map([...shown.nativeElement.querySelectorAll("dt")].map((dt: any) => [dt.textContent.trim(), dt.nextElementSibling?.textContent.trim()]));
        for (const [field, value] of Object.entries(record.shows)) expect([field, facts.get(LABELS[field]!)]).toEqual([field, value]);
      }
      proveCase("json-name-conformance/doors/screens#screen-angular");
    } finally {
      plain.TestBed.resetTestingModule();
      plain.close();
      grouped.close();
    }
  }, COMPILE_TIMEOUT_MS);
});
