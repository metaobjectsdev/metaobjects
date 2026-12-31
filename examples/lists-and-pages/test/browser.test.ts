// The example in a real browser: the address, back and forward, the drawer, the tabs, the actions, a
// phone's width and the keyboard. The page is the committed one, over the stand-in API in `backend/`.
//
// Set MO_SCREENSHOT_DIR to an existing folder to keep a picture of each step.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startBackend, type Backend } from "../backend/server.ts";

setDefaultTimeout(20_000);

const SRC = join(import.meta.dir, "..", "src");
const PICTURES = process.env.MO_SCREENSHOT_DIR;
const CHROME = [
  process.env.BUN_CHROME_PATH,
  ...["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"].map((name) => Bun.which(name)),
].find((path): path is string => typeof path === "string" && existsSync(path));
// A hosted runner has a browser; without one there the proof is missing, so the suite fails.
const RUN = CHROME !== undefined || process.env.CI !== undefined;

let backend: Backend;
let view: Bun.WebView;

const js = <T>(code: string): Promise<T> => view.evaluate<T>(code);
const text = (): Promise<string> => js<string>("document.body.innerText");
const address = (): Promise<string> => js<string>("location.pathname + location.search");
const drawer = `document.querySelector('[role="dialog"]')`;

async function until(what: string, holds: () => Promise<boolean>): Promise<void> {
  const end = Date.now() + 4_000;
  while (!(await holds())) {
    if (Date.now() > end) throw new Error(`Never happened: ${what}. The address is ${await address()}. The page says:\n${await text()}`);
    await Bun.sleep(25);
  }
}
const says = (what: string): Promise<void> => until(`the page says "${what}"`, async () => (await text()).includes(what));
const at = (wanted: string): Promise<void> => until(`the address is ${wanted}`, async () => (await address()) === wanted);

/** Press the shown button, link or tab called `name` inside `scope`, as a person would. */
async function press(name: string, scope = "body"): Promise<void> {
  const mark = `(() => {
    document.querySelectorAll("[data-press]").forEach((el) => el.removeAttribute("data-press"));
    const el = [...document.querySelectorAll(${JSON.stringify(`${scope} :is(button,a,[role="tab"])`)})]
      .find((e) => e.checkVisibility() && !e.disabled && e.textContent.trim().startsWith(${JSON.stringify(name)}));
    el?.setAttribute("data-press", "");
    return el !== undefined;
  })()`;
  await until(`"${name}" can be pressed in ${scope}`, () => js<boolean>(mark));
  await view.scrollTo("[data-press]");
  await view.click("[data-press]");
}

async function open(path: string): Promise<void> {
  await view.navigate(`${backend.origin}${path}`);
}
async function picture(name: string): Promise<void> {
  if (PICTURES !== undefined) writeFileSync(join(PICTURES, `${name}.png`), await view.screenshot({ encoding: "buffer" }));
}
const focused = (): Promise<string> => js<string>("document.activeElement.textContent");
const pages = (): string[] => backend.calls.filter((call) => call.startsWith("GET /find-courses"));

test("the application wrote 100 lines or fewer", () => {
  const own = readdirSync(SRC).filter((name) => /\.(tsx?|css)$/.test(name));
  const lines = own.flatMap((name) => readFileSync(join(SRC, name), "utf8").split("\n")).filter((line) => line.trim() !== "");
  expect(own.sort()).toEqual(["app.css", "app.tsx", "screens.tsx"]);
  expect(lines.length).toBeLessThanOrEqual(100);
});

describe.skipIf(!RUN)("the lists and pages in a browser", () => {
  beforeAll(async () => {
    backend = await startBackend();
  });
  afterAll(async () => {
    Bun.WebView.closeAll();
    await backend?.stop();
  });
  beforeEach(() => {
    backend.calls.length = 0;
    view = new Bun.WebView({
      width: 1440,
      height: 900,
      backend: { type: "chrome", url: false, argv: ["--no-sandbox"], ...(CHROME !== undefined ? { path: CHROME } : {}) },
    });
  });
  afterEach(() => view?.close());

  test("a list that pages by cursor says 1-50 of 65 and reads once a page", async () => {
    await open("/courses");
    await says("1–50 of 65");
    await says("Our courses");
    // There are no forms here, so nothing offers one.
    expect(await js<boolean>(`[...document.querySelectorAll("button,a")].some((b) => /^(New|Edit)$/.test(b.textContent))`)).toBe(false);
    await picture("1-list");
    expect(pages()).toHaveLength(1);
    await press("Next");
    await says("51–65 of 65");
    expect(pages()).toHaveLength(2);
  });

  test("a row opens its record beside the list, and back, forward and Close follow", async () => {
    await open("/courses");
    await press("Course 02", "tbody");
    await at("/courses?open=2");
    await until("the drawer is open", () => js<boolean>(`${drawer} !== null`));
    await says("What course 2 covers.");
    await until("the drawer has the focus", () => js<boolean>(`${drawer}.contains(document.activeElement)`));
    expect(await text()).toContain("Course 01"); // the list stays
    const box = await js<{ left: number; right: number }>(`(({ left, right }) => ({ left, right }))(${drawer}.getBoundingClientRect())`);
    expect(box.left).toBeGreaterThan(500); // beside it, at the right edge
    expect(box.right).toBeGreaterThan(1400);
    await picture("2-drawer");
    await js("void setTimeout(() => history.back())");
    await at("/courses");
    await until("the drawer is closed", () => js<boolean>(`${drawer} === null`));
    await js("void setTimeout(() => history.forward())");
    await at("/courses?open=2");
    await says("What course 2 covers.");
    await press("Close", '[role="dialog"]');
    await until("the drawer is closed", () => js<boolean>(`${drawer} === null`));
    await at("/courses");
  });

  test("a filter stands in the address, narrows the list and shows a chip that takes it off", async () => {
    await open("/courses?filter[status]=draft");
    await says("13 rows");
    expect(pages().every((call) => call.includes("status=draft"))).toBe(true);
    await picture("3-filter");
    await js(`document.querySelector('[aria-label^="Remove"]').click()`);
    await says("1–50 of 65");
    await until("the address has no filter", async () => !(await address()).includes("status"));
  });

  test("a record page has its related lists as tabs, and the tab is in the address", async () => {
    await open("/courses/3");
    await says("What course 3 covers.");
    await says("Ada Reed");
    await press("Lessons");
    await says("First steps");
    const withLessons = await address();
    expect(withLessons).toContain("tab=lessons");
    await picture("4-lessons");
    await press("Tags");
    await says("Outdoors");
    await view.navigate(`${backend.origin}${withLessons}`); // the address on its own is enough
    await says("First steps");
  });

  test("an action moves the record, and the next one takes its place", async () => {
    await open("/courses/6");
    await press("Publish");
    await until("Retire is offered", async () => (await text()).includes("Retire"));
    expect(backend.calls).toContain("POST /course/6/publish");
    expect(await text()).toContain("published");
    expect(await js<boolean>(`[...document.querySelectorAll("button")].some((b) => b.textContent === "Publish")`)).toBe(false);
  });

  test("at a phone's width the rows are cards, nothing runs off the side, and a record fills the screen", async () => {
    await open("/courses");
    await view.resize(390, 844);
    await says("Course 01");
    await until("the rows are cards", () => js<boolean>(`document.querySelector("tbody") === null`));
    expect(await js<number>("document.documentElement.scrollWidth")).toBeLessThanOrEqual(390);
    await picture("5-phone-list");
    await press("Course 02");
    await says("What course 2 covers.");
    expect(await js<number>("document.documentElement.scrollWidth")).toBeLessThanOrEqual(390);
    await picture("6-phone-record");
  });

  test("the keyboard alone opens a record, stays in it, and closes it", async () => {
    await open("/courses");
    await says("Course 01");
    for (let i = 0; i < 60 && !(await focused()).startsWith("Course 01"); i++) await view.press("Tab");
    expect(await focused()).toBe("Course 01");
    await view.press("Enter");
    await at("/courses?open=1");
    await until("the drawer has the focus", () => js<boolean>(`${drawer}?.contains(document.activeElement) === true`));
    for (let i = 0; i < 20; i++) await view.press("Tab");
    expect(await js<boolean>(`${drawer}.contains(document.activeElement)`)).toBe(true);
    await view.press("Escape");
    await until("Escape closes the drawer", () => js<boolean>(`${drawer} === null`));
    await until("the focus is back on the row", async () => (await focused()) === "Course 01");
  });

  test("the arrow keys walk the tabs of a record", async () => {
    await open("/courses/3");
    await says("First steps");
    await js(`document.querySelector('[role="tab"]').focus()`);
    await view.press("ArrowRight");
    await until("the next tab is chosen", async () => (await focused()).startsWith("Tags"));
    expect(await js<string | null>(`document.activeElement.getAttribute("aria-selected")`)).toBe("true");
    await says("Outdoors");
  });

  test("an address that names no page says so", async () => {
    await open("/nowhere");
    await says("There is no such page.");
  });
});
