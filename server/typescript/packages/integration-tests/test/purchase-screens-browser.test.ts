// The generated purchase screens of `examples/advanced-modeling`, driven in a real browser against
// the API the same model generates: the committed list, record and form, and a service on SQLite with
// the two command bodies an app writes. One edit, one delete, one state change, one operation with
// input and output (refused once, then done), and one operation on several rows.
//
// Set MO_SCREENSHOT_DIR to an existing folder to keep a picture of each step at 390 and 1440 pixels.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { BunPlugin } from "bun";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import Fastify, { type FastifyInstance, type FastifyPluginAsync } from "fastify";
import { defineConfig, runGen } from "@metaobjectsdev/codegen-ts";
import { contractTypes, entityFile, rulesNamesFile, serviceFile, serviceRoutesFile } from "@metaobjectsdev/codegen-ts/generators";
import * as metadata from "@metaobjectsdev/metadata";
import { DirectorySource } from "@metaobjectsdev/metadata/core";

setDefaultTimeout(20_000);

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../../../..");
const EXAMPLE = join(REPO, "examples", "advanced-modeling");
const CLIENT = join(REPO, "client", "web", "packages");
const PICTURES = process.env.MO_SCREENSHOT_DIR;

const CHROME = [
  process.env.BUN_CHROME_PATH,
  ...["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"].map((name) => Bun.which(name)),
].find((path): path is string => typeof path === "string" && existsSync(path));
// A hosted runner has a browser; without one there the proof is missing, so the suite fails.
const RUN = CHROME !== undefined || process.env.CI !== undefined;

const DDL = `
CREATE TABLE authors (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, bio TEXT);
CREATE TABLE programs (id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT, summary TEXT, price_cents INTEGER,
  cover_key TEXT, author_id TEXT NOT NULL REFERENCES authors(id), syllabus TEXT, instructor_profile TEXT, updated_at TEXT);
CREATE TABLE purchases (id TEXT PRIMARY KEY, created_at TEXT, updated_at TEXT, program_id TEXT NOT NULL REFERENCES programs(id),
  amount_cents INTEGER, status TEXT DEFAULT 'pending', purchased_at TEXT, refund_reason TEXT, promo_note TEXT);
`;

const PURCHASE = {
  pending: "00000000-0000-4000-8000-000000000001",
  completed: "00000000-0000-4000-8000-000000000002",
  old: "00000000-0000-4000-8000-000000000003",
  spare: "00000000-0000-4000-8000-000000000004",
} as const;
const PROGRAM = "00000000-0000-4000-8000-0000000000a1";
const AUTHOR = "00000000-0000-4000-8000-0000000000b1";
const NOW = "2026-12-01T09:00:00.000Z";

let tmp: string;
let sqlite: Database;
let app: FastifyInstance;
let origin: string;
let view: Bun.WebView;

/** The example's `view.badge`. The example is no workspace package, so its import is bound here. */
function exampleProvider(): metadata.MetaDataTypeProvider {
  const source = readFileSync(join(EXAMPLE, "src", "views-provider.ts"), "utf8");
  const js = new Bun.Transpiler({ loader: "ts" }).transformSync(source)
    .replace(/import\s*(\{[^}]*\})\s*from\s*"@metaobjectsdev\/metadata";?/, "const $1 = metadata;")
    .replace(/export\s*\{[^}]*\};?/, "").replace("export const", "const");
  return new Function("metadata", `${js}\nreturn catalogViewsProvider;`)(metadata) as metadata.MetaDataTypeProvider;
}

async function generateService(outDir: string): Promise<void> {
  const registry = metadata.composeRegistry([...metadata.coreProviders, exampleProvider()], { validate: true });
  const sources = await new DirectorySource(join(EXAMPLE, "metaobjects")).expand();
  const { root, errors } = await new metadata.MetaDataLoader({ strict: true, registry }).load(sources);
  expect(errors).toEqual([]);
  await runGen({
    config: defineConfig({
      outDir,
      extStyle: "none",
      dialect: "sqlite",
      outputLayout: "flat",
      generators: [entityFile(), rulesNamesFile(), contractTypes(), serviceFile(), serviceRoutesFile()],
    }),
    metadata: root,
  });
}

async function buildPage(): Promise<string> {
  // The example has no node_modules: its packages are the workspace's.
  const roots = [join(CLIENT, "react"), join(CLIENT, "tanstack"), join(HERE, "..")].map((dir) => createRequire(join(dir, "package.json")));
  const workspace: BunPlugin = {
    name: "workspace-packages",
    setup(build) {
      build.onResolve({ filter: /^[^./]/ }, ({ path, importer }) => {
        if (!importer.startsWith(EXAMPLE)) return undefined;
        const own = /^@metaobjectsdev\/(react|tanstack|runtime-web)$/.exec(path);
        if (own !== null) return { path: join(CLIENT, own[1]!, "src", "index.ts") };
        for (const from of roots) {
          try { return { path: from.resolve(path) }; } catch { /* the next root may have it */ }
        }
        return undefined;
      });
    },
  };
  const built = await Bun.build({
    entrypoints: [join(EXAMPLE, "src", "app.tsx")],
    target: "browser",
    conditions: ["bun"],
    define: { "process.env.NODE_ENV": JSON.stringify("development") },
    plugins: [workspace],
  });
  expect(built.success).toBe(true);
  return built.outputs[0]!.text();
}

function seed(): void {
  sqlite.run("DELETE FROM purchases");
  const add = sqlite.prepare("INSERT INTO purchases VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)");
  add.run(PURCHASE.pending, NOW, NOW, PROGRAM, 12500, "pending", "2026-12-01T09:00:00.000Z", "spring offer");
  add.run(PURCHASE.completed, NOW, NOW, PROGRAM, 8900, "completed", "2026-11-28T09:00:00.000Z", "newsletter");
  add.run(PURCHASE.old, NOW, NOW, PROGRAM, 4500, "completed", "2026-06-02T09:00:00.000Z", "early bird");
  add.run(PURCHASE.spare, NOW, NOW, PROGRAM, 3000, "pending", "2026-11-20T09:00:00.000Z", "second seat");
}

const stored = (id: string): Record<string, unknown> | null =>
  sqlite.query("SELECT * FROM purchases WHERE id = ?").get(id) as Record<string, unknown> | null;

interface Shipped { readonly page: string }

/** What the two bodies written by hand here use of the generated service's context. */
interface RefundContext {
  readonly tx: ReturnType<typeof drizzle>;
  readonly row: { readonly id: string; readonly purchasedAt: string; readonly amountCents: number };
  refuse(code: string): never;
}
interface ArchiveContext { readonly tx: ReturnType<typeof drizzle>; readonly rows: readonly { readonly id: string }[] }

async function startApp({ page }: Shipped): Promise<void> {
  const out = join(tmp, "generated");
  const { createLearnService } = (await import(pathToFileURL(join(out, "acme/learn/service/index.ts")).href)) as {
    createLearnService: (deps: Record<string, unknown>) => unknown;
  };
  const { learnServiceRoutes } = (await import(pathToFileURL(join(out, "acme/learn/transport/fastify.ts")).href)) as {
    learnServiceRoutes: FastifyPluginAsync<Record<string, unknown>>;
  };
  const { purchases } = await import(pathToFileURL(join(out, "Purchase.ts")).href);
  const service = createLearnService({
    db: drizzle(sqlite),
    policy: { allows: () => true },
    bodies: {
      async refundPurchase(input: { readonly reason: string }, ctx: RefundContext) {
        if (String(ctx.row.purchasedAt) < "2026-11-01") ctx.refuse("refund_window_closed");
        await ctx.tx.update(purchases).set({ refundReason: input.reason }).where(eq(purchases.id, ctx.row.id));
        return {
          transition: "refund",
          output: { receiptNumber: "R-1042", refundedOn: "2026-12-02", refundedCents: ctx.row.amountCents },
        };
      },
      async archivePurchases(_input: unknown, ctx: ArchiveContext) {
        await ctx.tx.delete(purchases).where(inArray(purchases.id, ctx.rows.map((row) => row.id)));
      },
    },
  });
  app = Fastify({ logger: false });
  await app.register(learnServiceRoutes, { prefix: "/api", service, getActor: () => ({ id: "desk" }) });
  const css = readFileSync(join(EXAMPLE, "src", "app.css"), "utf8");
  app.get("/app.js", (_req, reply) => reply.type("text/javascript").send(page));
  app.get("/", (_req, reply) => reply.type("text/html").send(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Purchases</title><style>${css}</style><div id="app"></div><script type="module" src="/app.js"></script></html>`,
  ));
  origin = await app.listen({ port: 0, host: "127.0.0.1" });
}

const text = (): Promise<string> => view.evaluate<string>("document.body.innerText");

async function until(what: string, holds: () => Promise<boolean>): Promise<void> {
  const end = Date.now() + 8_000;
  while (!(await holds())) {
    if (Date.now() > end) throw new Error(`Never happened: ${what}. The page says:\n${await text()}`);
    await Bun.sleep(25);
  }
}
const says = (what: string): Promise<void> => until(`the page says "${what}"`, async () => (await text()).includes(what));
const at = (address: string): Promise<void> =>
  until(`the address is ${address}`, async () => (await view.evaluate<string>("location.hash")) === address);

/** Click what a person would: the shown button, link or option called `name`, inside `scope`. */
async function press(name: string, scope = "body"): Promise<void> {
  const mark = `(() => {
    document.querySelectorAll("[data-press]").forEach((el) => el.removeAttribute("data-press"));
    const el = [...document.querySelectorAll(${JSON.stringify(scope)} + " :is(button,a)")]
      .find((e) => e.checkVisibility() && !e.disabled && e.textContent.trim() === ${JSON.stringify(name)});
    el?.setAttribute("data-press", "");
    return el !== undefined;
  })()`;
  await until(`"${name}" can be pressed in ${scope}`, () => view.evaluate<boolean>(mark));
  await view.scrollTo("[data-press]");
  await view.click("[data-press]");
}

async function fill(field: string, value: string): Promise<void> {
  const selector = `form [name="${field}"]`;
  await until(`the form has ${field}`, () => view.evaluate<boolean>(`document.querySelector(${JSON.stringify(selector)}) !== null`));
  await view.scrollTo(selector);
  await view.click(selector);
  await view.evaluate(`document.querySelector(${JSON.stringify(selector)}).select?.()`);
  await view.type(value);
}

const row = (id: string): string => `tr:has(a[href$="${id}"])`;
const buttons = (scope: string): Promise<string[]> =>
  view.evaluate<string[]>(`[...document.querySelectorAll(${JSON.stringify(scope)} + " button")].filter((b) => b.checkVisibility()).map((b) => b.textContent.trim())`);

let opened = 0;
async function open(address: string): Promise<void> {
  await view.navigate(`${origin}/?t=${++opened}${address}`);
}

async function picture(name: string): Promise<void> {
  if (PICTURES === undefined) return;
  for (const width of [390, 1440]) {
    await view.resize(width, 900);
    await Bun.sleep(150);
    writeFileSync(join(PICTURES, `${name}-${width}.png`), await view.screenshot({ encoding: "buffer" }));
  }
}

describe.skipIf(!RUN)("the generated purchase screens in a browser", () => {
  beforeAll(async () => {
    const root = join(HERE, "..", ".gen-tmp");
    mkdirSync(root, { recursive: true });
    tmp = mkdtempSync(join(root, "purchase-screens-"));
    const [page] = await Promise.all([buildPage(), generateService(join(tmp, "generated"))]);
    sqlite = new Database(":memory:");
    sqlite.run(DDL);
    sqlite.run("INSERT INTO authors VALUES (?, 'Ada Reed', 'ada@example.com', NULL)", [AUTHOR]);
    sqlite.run("INSERT INTO programs VALUES (?, 'Watercolour basics', 'published', 'Six short lessons.', 12500, NULL, ?, NULL, NULL, ?)", [PROGRAM, AUTHOR, NOW]);
    await startApp({ page });
  });
  afterAll(async () => {
    Bun.WebView.closeAll();
    await app?.close();
    sqlite?.close();
    if (tmp !== undefined) rmSync(tmp, { recursive: true, force: true });
  });
  // A tab each: a form left half filled asks before its page is left, and keeps a draft.
  beforeEach(async () => {
    seed();
    view = new Bun.WebView({
      width: 1440,
      height: 900,
      backend: { type: "chrome", url: false, argv: ["--no-sandbox"], ...(CHROME !== undefined ? { path: CHROME } : {}) },
    });
    await view.navigate(origin);
  });
  afterEach(() => view?.close());

  test("each record offers the moves its state allows", async () => {
    await open("#/Purchase.list");
    await says("Watercolour basics");
    expect(await buttons(row(PURCHASE.pending))).toEqual(expect.arrayContaining(["Edit", "Mark as completed", "Delete"]));
    expect(await buttons(row(PURCHASE.pending))).not.toContain("Refund");
    expect(await buttons(row(PURCHASE.completed))).toEqual(expect.arrayContaining(["Edit", "Refund", "Delete"]));
    expect(await buttons(row(PURCHASE.completed))).not.toContain("Mark as completed");
    await picture("1-list");
  });

  test("edit: the form opens from the record, saves, and comes back to it", async () => {
    await open(`#/Purchase.view/${PURCHASE.pending}`);
    await says("spring offer");
    await picture("2-record-pending");
    await press("Edit");
    await at(`#/Purchase.update/${PURCHASE.pending}`);
    await fill("promoNote", "summer offer");
    // The state is read here: only its actions move it.
    const state = `document.querySelector('form [data-entry="status"]')`;
    expect(await view.evaluate<boolean>(`${state}.querySelector("input, select, textarea") === null`)).toBe(true);
    expect(await view.evaluate<string>(`${state}.textContent`)).toContain("pending");
    await picture("3-edit");
    await press("Submit");
    await at(`#/Purchase.view/${PURCHASE.pending}`);
    await says("summer offer");
    expect(stored(PURCHASE.pending)?.promo_note).toBe("summer offer");
  });

  test("state change: the record moves and offers its next moves without a reload", async () => {
    await open(`#/Purchase.view/${PURCHASE.pending}`);
    await press("Mark as completed");
    await until("a refund is offered", async () => (await buttons("main")).includes("Refund"));
    expect(await buttons("main")).not.toContain("Mark as completed");
    expect(stored(PURCHASE.pending)?.status).toBe("completed");
    await picture("4-state-changed");
  });

  test("a move the server refuses says why, and the record reads again", async () => {
    await open(`#/Purchase.view/${PURCHASE.pending}`);
    await says("Mark as completed");
    sqlite.run("UPDATE purchases SET status = 'refunded' WHERE id = ?", [PURCHASE.pending]);
    await press("Mark as completed");
    await until("the record is read again", async () => !(await buttons("main")).includes("Mark as completed"));
    await says("The record has changed in the meantime");
    await picture("10-move-refused");
  });

  test("operation: asks, takes its input, and shows what it answered", async () => {
    await open(`#/Purchase.view/${PURCHASE.completed}`);
    await press("Refund");
    await says(`Refund purchase ${PURCHASE.completed} (completed)?`);
    await fill("contactEmail", "ada@example.com");
    await fill("reason", "Bought twice");
    await picture("5-refund-form");
    await press("Refund", "form");
    await says(`Purchase ${PURCHASE.completed} was refunded.`);
    await says("R-1042");
    await says("2026-12-02");
    // The receipt writes its amount as the record does.
    expect((await text()).replaceAll(/\s+/g, " ")).toContain("Refunded Cents $89.00");
    await says("Bought twice");
    expect(stored(PURCHASE.completed)).toMatchObject({ status: "refunded", refund_reason: "Bought twice" });
    expect(await buttons("main")).not.toContain("Refund");
    await picture("6-refund-answer");
  });

  test("operation: a declared refusal is the app's sentence, and the form keeps what was typed", async () => {
    await open(`#/Purchase.view/${PURCHASE.old}`);
    await press("Refund");
    await fill("contactEmail", "ada@example.com");
    await fill("reason", "Too late");
    await press("Refund", "form");
    await says("This purchase is older than 30 days and can no longer be refunded.");
    expect(await view.evaluate<string>(`document.querySelector('form [name="reason"]').value`)).toBe("Too late");
    expect(stored(PURCHASE.old)?.status).toBe("completed");
    await picture("7-refund-refused");
  });

  test("several rows: the command runs on the selected ones and the list reads again", async () => {
    await open("#/Purchase.list");
    await says("Watercolour basics");
    for (const id of [PURCHASE.old, PURCHASE.spare]) await view.click(`${row(id)} input[type="checkbox"]`);
    await picture("8-selection");
    await press("Archive");
    await until("both rows are gone", async () =>
      view.evaluate<boolean>(`document.querySelectorAll('a[href$="${PURCHASE.old}"], a[href$="${PURCHASE.spare}"]').length === 0`));
    expect([stored(PURCHASE.old), stored(PURCHASE.spare)]).toEqual([null, null]);
    expect(stored(PURCHASE.pending)).not.toBeNull();
  });

  test("delete: asks first, then goes to the list, and back does not return to the record", async () => {
    await open("#/Purchase.list");
    await says("Watercolour basics");
    await view.click(`${row(PURCHASE.spare)} a[href$="${PURCHASE.spare}"]`);
    await at(`#/Purchase.view/${PURCHASE.spare}`);
    // The address changes a moment before the list, with its own Delete buttons, is gone.
    await until("the record is there", () => view.evaluate<boolean>(`document.querySelector("article") !== null`));
    await press("Delete");
    await until("it asks", async () => view.evaluate<boolean>(`document.querySelector("[role=dialog],[role=alertdialog],dialog[open]") !== null`));
    expect(stored(PURCHASE.spare)).not.toBeNull();
    await picture("9-delete-asks");
    await press("Delete", ":is([role=dialog],[role=alertdialog],dialog[open])");
    await at("#/Purchase.list");
    await until("the row is gone", async () => stored(PURCHASE.spare) === null);
    await view.evaluate("history.back()");
    await Bun.sleep(200);
    expect(await view.evaluate<string>("location.hash")).toBe("#/Purchase.list");
  });
});
