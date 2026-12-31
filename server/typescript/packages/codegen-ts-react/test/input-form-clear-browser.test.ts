// End-to-end test in a real browser (Chrome via Bun.WebView) against a real SQLite database
// and generated service/contract/form code: clearing optional text, number, date, and choice
// fields on an edit form made from an operation input object clears them in the database.

import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { defineConfig, runGen } from "@metaobjectsdev/codegen-ts";
import { contractTypes, entityFile, serviceFile } from "@metaobjectsdev/codegen-ts/generators";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { formFile } from "../src/index.js";

setDefaultTimeout(60_000);

const CHROME = [
  process.env.BUN_CHROME_PATH,
  ...["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"].map((n) => Bun.which(n)),
].find((p): p is string => typeof p === "string" && existsSync(p));
const RUN = CHROME !== undefined || process.env.CI !== undefined;

const REPO = resolve(import.meta.dir, "../../../../..");
const fromCodegen = createRequire(join(REPO, "server/typescript/packages/codegen-ts/package.json"));
const fromReact = createRequire(join(REPO, "client/web/packages/react/package.json"));
const { drizzle } = fromCodegen("drizzle-orm/bun-sqlite") as { drizzle: (db: Database) => any };
const { eq } = fromCodegen("drizzle-orm") as { eq: (col: unknown, val: unknown) => unknown };
const MODEL = {
  "metadata.root": {
    package: "shop",
    children: [
      {
        "object.entity": {
          name: "Task",
          children: [
            { "source.rdb": { "@table": "tasks" } },
            { "field.int": { name: "id" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            { "field.string": { name: "title", "@required": true } },
            { "field.string": { name: "note" } },
            { "field.int": { name: "estimate" } },
            { "field.date": { name: "dueDate" } },
            {
              "field.enum": {
                name: "priority",
                "@values": ["low", "medium", "high"],
                children: [{ "view.dropdown": { name: "form" } }],
              },
            },
            { "field.string": { name: "untouchedNote" } },
            { "field.string": { name: "untouchedEmpty" } },
            { "group.views": { name: "create", "@views": ["title", "note", "estimate", "dueDate", "priority", "untouchedNote", "untouchedEmpty"] } },
            { "group.views": { name: "update", "@views": ["title", "note", "estimate", "dueDate", "priority", "untouchedNote", "untouchedEmpty"] } },
          ],
        },
      },
      {
        "object.value": {
          name: "EditTaskInput",
          children: [
            { "field.int": { name: "taskId", extends: "Task.id" } },
            { "field.string": { name: "title", extends: "Task.title" } },
            { "field.string": { name: "note", extends: "Task.note" } },
            { "field.int": { name: "estimate", extends: "Task.estimate" } },
            { "field.date": { name: "dueDate", extends: "Task.dueDate" } },
            { "field.enum": { name: "priority", extends: "Task.priority" } },
            { "field.string": { name: "untouchedNote", extends: "Task.untouchedNote" } },
            { "field.string": { name: "untouchedEmpty", extends: "Task.untouchedEmpty" } },
          ],
        },
      },
      {
        "object.value": {
          name: "AddTaskInput",
          children: [
            { "field.string": { name: "title", extends: "Task.title" } },
            { "field.string": { name: "note", extends: "Task.note" } },
            { "field.int": { name: "estimate", extends: "Task.estimate" } },
            { "field.date": { name: "dueDate", extends: "Task.dueDate" } },
            { "field.enum": { name: "priority", extends: "Task.priority" } },
          ],
        },
      },
      {
        "object.value": {
          name: "PatchTaskInput",
          children: [
            { "field.int": { name: "taskId", extends: "Task.id" } },
            { "field.string": { name: "title", extends: "Task.title" } },
            { "field.string": { name: "note", extends: "Task.note" } },
            { "field.int": { name: "estimate", extends: "Task.estimate" } },
            { "field.date": { name: "dueDate", extends: "Task.dueDate" } },
            { "field.enum": { name: "priority", extends: "Task.priority" } },
          ],
        },
      },
      {
        "object.value": {
          name: "AppEditTaskInput",
          children: [
            { "field.string": { name: "title", "@required": true } },
            { "field.string": { name: "note" } },
            { "field.int": { name: "estimate" } },
            { "field.date": { name: "dueDate" } },
            {
              "field.enum": {
                name: "priority",
                "@values": ["low", "medium", "high"],
                children: [{ "view.dropdown": { name: "form" } }],
              },
            },
          ],
        },
      },
      {
        "api.operational": {
          name: "ShopApi",
          children: [
            {
              "operation.command": {
                name: "editTask",
                "@objectRef": "Task",
                "@inputRef": "EditTaskInput",
                "@outputRef": "Task",
                "@public": true,
              },
            },
            {
              "operation.command": {
                name: "patchTask",
                "@objectRef": "Task",
                "@inputRef": "PatchTaskInput",
                "@outputRef": "Task",
                "@public": true,
                children: [{ "binding.rest": { "@method": "PATCH", "@path": "/tasks/{id}/patch" } }],
              },
            },
            {
              "operation.command": {
                name: "addTask",
                "@inputRef": "AddTaskInput",
                "@public": true,
              },
            },
          ],
        },
      },
    ],
  },
};

const MODEL_JSON = JSON.stringify(MODEL);

interface Harness {
  readonly origin: string;
  readonly sqlite: Database;
  readonly requests: Array<{ path: string; body: Record<string, unknown> }>;
  resetDb(): void;
  readTask(id: number): Record<string, unknown> | undefined;
  stop(): Promise<void>;
}

async function startHarness(): Promise<Harness> {
  const dir = mkdtempSync(join(REPO, "server/typescript/packages/codegen-ts/test", "tmp-input-form-browser-"));
  try {
  const genDir = join(dir, "gen");
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(MODEL_JSON, { id: "shop.json" }),
  ]);
  if (errors.length > 0) throw new Error(errors.map((e) => e.message).join("\n"));

  await runGen({
    config: defineConfig({
      outDir: genDir,
      extStyle: "none",
      dialect: "sqlite",
      outputLayout: "flat",
      generators: [
        entityFile(),
        contractTypes(),
        serviceFile(),
        formFile({ guided: true, inputs: (o) => o.name === "AppEditTaskInput" }),
      ],
    }),
    metadata: root,
  });

  const sqlite = new Database(":memory:");
  sqlite.exec(`
    CREATE TABLE tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      note TEXT,
      estimate INTEGER,
      due_date TEXT,
      priority TEXT,
      untouched_note TEXT,
      untouched_empty TEXT
    );
  `);

  const taskMod = await import(pathToFileURL(join(genDir, "Task.ts")).href);
  const serviceMod = await import(pathToFileURL(join(genDir, "shop/service/index.ts")).href);
  const db = drizzle(sqlite);

  const service = serviceMod.createShopService({
    db,
    policy: { allow: async () => true },
    bodies: {
      editTask: async (values: Record<string, unknown>, ctx: { tx: typeof db; row: { id: number } }) => {
        // Only write keys that were sent (undefined = not sent, null = clear to SQL NULL).
        const patch: Record<string, unknown> = {};
        for (const key of ["title", "note", "estimate", "dueDate", "priority", "untouchedNote", "untouchedEmpty"]) {
          if (values[key] !== undefined) patch[key] = values[key];
        }
        if (Object.keys(patch).length > 0) {
          await ctx.tx.update(taskMod.tasks).set(patch).where(eq(taskMod.tasks.id, ctx.row.id));
        }
      },
      patchTask: async (values: Record<string, unknown>, ctx: { tx: typeof db; row: { id: number } }) => {
        const patch: Record<string, unknown> = {};
        for (const key of ["title", "note", "estimate", "dueDate", "priority"]) {
          if (values[key] !== undefined) patch[key] = values[key];
        }
        if (Object.keys(patch).length > 0) {
          await ctx.tx.update(taskMod.tasks).set(patch).where(eq(taskMod.tasks.id, ctx.row.id));
        }
      },
      addTask: async (values: Record<string, unknown>, ctx: { tx: typeof db }) => {
        await ctx.tx.insert(taskMod.tasks).values({
          title: values.title as string,
          ...(values.note !== undefined ? { note: values.note as string | null } : {}),
          ...(values.estimate !== undefined ? { estimate: values.estimate as number | null } : {}),
          ...(values.dueDate !== undefined ? { dueDate: values.dueDate as string | null } : {}),
          ...(values.priority !== undefined ? { priority: values.priority as string | null } : {}),
        });
      },
    },
  });

  const resetDb = () => {
    sqlite.exec("DELETE FROM tasks; DELETE FROM sqlite_sequence WHERE name='tasks';");
    sqlite.query(
      "INSERT INTO tasks (title, note, estimate, due_date, priority, untouched_note, untouched_empty) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run("Ship v1", "old note", 5, "2026-06-15", "high", "keep me", null);
  };
  resetDb();

  const readTask = (id: number): Record<string, unknown> | undefined => {
    const row = sqlite.query(
      "SELECT id, title, note, estimate, due_date AS dueDate, priority, untouched_note AS untouchedNote, untouched_empty AS untouchedEmpty FROM tasks WHERE id = ?",
    ).get(id) as Record<string, unknown> | null;
    return row ?? undefined;
  };

  // Write browser app entrypoint that renders the generated input form, runtime <MetaForm>,
  // create input form, or entity form depending on the URL path.
  const entryPath = join(dir, "app.tsx");
  writeFileSync(
    entryPath,
    `
import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { MetaForm } from "@metaobjectsdev/react";
import { loadMetaModel } from "@metaobjectsdev/runtime-web";
import { EditTaskInputForm } from "./gen/EditTaskInput.form";
import { PatchTaskInputForm } from "./gen/PatchTaskInput.form";
import { AppEditTaskInputForm } from "./gen/AppEditTaskInput.form";
import { AddTaskInputForm } from "./gen/AddTaskInput.form";
import { TaskForm } from "./gen/Task.form";

const MODEL = loadMetaModel(${JSON.stringify(MODEL)});

async function postJson(url: string, body: unknown, method = "POST"): Promise<unknown> {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.message ?? data.error ?? "Failed"), { status: res.status, body: data });
  return data;
}

function App() {
  const mode = new URLSearchParams(location.search).get("screen") ?? "edit-input";
  const [task, setTask] = useState<Record<string, unknown> | undefined>(undefined);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (mode === "create-input") return;
    void fetch("/api/tasks/1").then((r) => r.json()).then(setTask);
  }, [mode]);

  if (mode === "create-input") {
    return (
      <div>
        <AddTaskInputForm
          testId="form"
          onSubmit={async (values) => {
            await postJson("/api/tasks/add", values);
            setSaved(true);
          }}
        />
        {saved && <p data-testid="done">SAVED</p>}
      </div>
    );
  }

  if (task === undefined) return <p>Loading...</p>;

  if (mode === "meta-edit-input") {
    return (
      <div>
        <MetaForm
          entity="EditTaskInput"
          model={MODEL}
          guided
          testId="form"
          defaultValues={task}
          given={{ taskId: task.id as number }}
          onSubmit={async (values) => {
            await postJson("/api/tasks/1/edit", values);
            setSaved(true);
          }}
        />
        {saved && <p data-testid="done">SAVED</p>}
      </div>
    );
  }

  if (mode === "patch-initial-input") {
    return (
      <div>
        <PatchTaskInputForm
          testId="form"
          initialValues={task}
          given={{ taskId: task.id as number }}
          onSubmit={async (values) => {
            await postJson("/api/tasks/1/patch", values, "PATCH");
            setSaved(true);
          }}
        />
        {saved && <p data-testid="done">SAVED</p>}
      </div>
    );
  }

  if (mode === "app-input-edit") {
    return (
      <div>
        <AppEditTaskInputForm
          testId="form"
          defaultValues={task}
          onSubmit={async (values) => {
            await postJson("/api/tasks/1/edit", values);
            setSaved(true);
          }}
        />
        {saved && <p data-testid="done">SAVED</p>}
      </div>
    );
  }

  if (mode === "entity-edit") {
    return (
      <div>
        <TaskForm
          testId="form"
          defaultValues={task}
          onSubmit={async (values) => {
            await postJson("/api/tasks/1", values, "PATCH");
            setSaved(true);
          }}
        />
        {saved && <p data-testid="done">SAVED</p>}
      </div>
    );
  }

  return (
    <div>
      <EditTaskInputForm
        testId="form"
        defaultValues={task}
        given={{ taskId: task.id as number }}
        onSubmit={async (values) => {
          await postJson("/api/tasks/1/edit", values);
          setSaved(true);
        }}
      />
      {saved && <p data-testid="done">SAVED</p>}
    </div>
  );
}

createRoot(document.getElementById("app")!).render(<App />);
`,
  );

  // Resolve workspace packages directly from source so edits take effect immediately.
  const built = await Bun.build({
    entrypoints: [entryPath],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("development") },
    plugins: [
      {
        name: "workspace-src",
        setup(build) {
          build.onResolve({ filter: /^@metaobjectsdev\/react$/ }, () => ({
            path: join(REPO, "client/web/packages/react/src/index.ts"),
          }));
          build.onResolve({ filter: /^@metaobjectsdev\/runtime-web$/ }, () => ({
            path: join(REPO, "client/web/packages/runtime-web/src/index.ts"),
          }));
          build.onResolve({ filter: /^@metaobjectsdev\/metadata\/constants$/ }, () => ({
            path: join(REPO, "server/typescript/packages/metadata/src/constants.ts"),
          }));
          build.onResolve({ filter: /^(react|react\/jsx-runtime|react\/jsx-dev-runtime|react-dom|react-dom\/client|react-hook-form|zod)$/ }, (args) => ({
            path: fromReact.resolve(args.path),
          }));
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "Browser bundle failed");
  const script = await built.outputs[0]!.text();
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="app"></div><script type="module" src="/app.js"></script></body></html>`;

  const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/app.js") return new Response(script, { headers: { "content-type": "text/javascript" } });
      if (url.pathname === "/api/tasks/1" && req.method === "GET") {
        const row = readTask(1);
        return row ? Response.json(row) : new Response("not found", { status: 404 });
      }
      if (url.pathname === "/api/tasks/1/edit" && req.method === "POST") {
        const body = (await req.json()) as Record<string, unknown>;
        requests.push({ path: url.pathname, body });
        const result = await service.editTask(1, body);
        if (!result.ok) return Response.json(result.error, { status: result.status });
        return Response.json(result.value);
      }
      if (url.pathname === "/api/tasks/1/patch" && req.method === "PATCH") {
        const body = (await req.json()) as Record<string, unknown>;
        requests.push({ path: url.pathname, body });
        const result = await service.patchTask(1, body);
        if (!result.ok) return Response.json(result.error, { status: result.status });
        return Response.json(result.value);
      }
      if (url.pathname === "/api/tasks/add" && req.method === "POST") {
        const body = (await req.json()) as Record<string, unknown>;
        requests.push({ path: url.pathname, body });
        const result = await service.addTask(body);
        if (!result.ok) return Response.json(result.error, { status: result.status });
        return Response.json({ ok: true });
      }
      if (url.pathname === "/api/tasks/1" && req.method === "PATCH") {
        const body = (await req.json()) as Record<string, unknown>;
        requests.push({ path: url.pathname, body });
        const result = await service.updateTask(1, body);
        if (!result.ok) return Response.json(result.error, { status: result.status });
        return Response.json(result.value);
      }
      return new Response(html, { headers: { "content-type": "text/html" } });
    },
  });

  return {
    origin: `http://127.0.0.1:${server.port}`,
    sqlite,
    requests,
    resetDb,
    readTask,
    stop: async () => {
      await server.stop(true);
      sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}

describe.skipIf(!RUN)("input-object edit form clears optional fields in a real browser", () => {
  let harness: Harness;
  let view: Bun.WebView;

  beforeAll(async () => {
    harness = await startHarness();
  });
  afterAll(async () => {
    Bun.WebView.closeAll();
    await harness?.stop();
  });
  afterEach(() => {
    view?.close();
    harness.requests.length = 0;
    harness.resetDb();
  });

  const open = async (screen: string): Promise<void> => {
    view = new Bun.WebView({
      width: 1024,
      height: 768,
      backend: { type: "chrome", url: false, argv: ["--no-sandbox"], ...(CHROME !== undefined ? { path: CHROME } : {}) },
    });
    await view.navigate(`${harness.origin}/?screen=${screen}`);
  };

  const js = <T>(code: string): Promise<T> => view.evaluate<T>(code);

  const until = async (what: string, pred: () => Promise<boolean>): Promise<void> => {
    const end = Date.now() + 5_000;
    while (!(await pred())) {
      if (Date.now() > end) {
        const text = await js<string>("document.body.innerText").catch(() => "");
        throw new Error(`Timed out waiting for: ${what}. Page text:\n${text}`);
      }
      await Bun.sleep(25);
    }
  };

  const setControl = async (testId: string, value: string): Promise<void> => {
    await js(`(() => {
      const el = document.querySelector('[data-testid="${testId}"]');
      if (!el) throw new Error("missing ${testId}");
      const proto = el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
      setter.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
  };

  test("generated input form: emptying text, number, date, and choice clears them in SQLite while untouched fields stay", async () => {
    await open("edit-input");
    await until("form populated with existing record", () =>
      js<boolean>(`document.querySelector('[data-testid="form.field.note"]')?.value === "old note"`),
    );
    expect(await js<string>(`document.querySelector('[data-testid="form.field.estimate"]').value`)).toBe("5");
    expect(await js<string>(`document.querySelector('[data-testid="form.field.dueDate"]').value`)).toBe("2026-06-15");
    expect(await js<string>(`document.querySelector('[data-testid="form.field.priority"]').value`)).toBe("high");

    await setControl("form.field.note", "");
    await setControl("form.field.estimate", "");
    await setControl("form.field.dueDate", "");
    await setControl("form.field.priority", "");

    await view.click('[data-testid="form.save"]');
    await until("save completed", () => js<boolean>(`document.querySelector('[data-testid="done"]') !== null`));

    expect(harness.requests).toHaveLength(1);
    const sent = harness.requests[0]!.body;
    expect(sent.note).toBeNull();
    expect(sent.estimate).toBeNull();
    expect(sent.dueDate).toBeNull();
    expect(sent.priority).toBeNull();
    expect("untouchedEmpty" in sent).toBe(false);

    const row = harness.readTask(1);
    expect(row).toEqual({
      id: 1,
      title: "Ship v1",
      note: null,
      estimate: null,
      dueDate: null,
      priority: null,
      untouchedNote: "keep me",
      untouchedEmpty: null,
    });
  });

  test("generated input form: emptying a required field on edit still gives its validation error", async () => {
    await open("edit-input");
    await until("form populated", () =>
      js<boolean>(`document.querySelector('[data-testid="form.field.title"]')?.value === "Ship v1"`),
    );
    await setControl("form.field.title", "");
    await view.click('[data-testid="form.save"]');
    await until("validation summary shown", () =>
      js<boolean>(`document.querySelector('[data-testid="form.summary"]') !== null`),
    );
    expect(await js<string>(`document.querySelector('[data-testid="form.summary"]').textContent`)).toContain("Title");
    expect(harness.requests).toHaveLength(0);
    expect(harness.readTask(1)?.title).toBe("Ship v1");
  });

  test("generated input form: create form keeps empty optional fields omitted", async () => {
    await open("create-input");
    await until("create form ready", () =>
      js<boolean>(`document.querySelector('[data-testid="form.field.title"]') !== null`),
    );
    await setControl("form.field.title", "Fresh task");
    await view.click('[data-testid="form.save"]');
    await until("create saved", () => js<boolean>(`document.querySelector('[data-testid="done"]') !== null`));

    expect(harness.requests).toHaveLength(1);
    const sent = harness.requests[0]!.body;
    expect(sent.title).toBe("Fresh task");
    expect("note" in sent).toBe(false);
    expect("estimate" in sent).toBe(false);
    expect("dueDate" in sent).toBe(false);
    expect("priority" in sent).toBe(false);
  });

  test("runtime <MetaForm>: emptying text, number, date, and choice on an input object clears them in SQLite", async () => {
    await open("meta-edit-input");
    await until("meta form populated", () =>
      js<boolean>(`document.querySelector('[data-testid="form.field.note"]')?.value === "old note"`),
    );

    await setControl("form.field.note", "");
    await setControl("form.field.estimate", "");
    await setControl("form.field.dueDate", "");
    await setControl("form.field.priority", "");

    await view.click('[data-testid="form.save"]');
    await until("meta form save completed", () => js<boolean>(`document.querySelector('[data-testid="done"]') !== null`));

    expect(harness.requests).toHaveLength(1);
    const sent = harness.requests[0]!.body;
    expect(sent.note).toBeNull();
    expect(sent.estimate).toBeNull();
    expect(sent.dueDate).toBeNull();
    expect(sent.priority).toBeNull();

    const row = harness.readTask(1);
    expect(row).toEqual({
      id: 1,
      title: "Ship v1",
      note: null,
      estimate: null,
      dueDate: null,
      priority: null,
      untouchedNote: "keep me",
      untouchedEmpty: null,
    });
  });

  test("PATCH operation input form derives edit mode even with initialValues alone", async () => {
    await open("patch-initial-input");
    await until("patch input form populated", () =>
      js<boolean>(`document.querySelector('[data-testid="form.field.note"]')?.value === "old note"`),
    );
    await setControl("form.field.note", "");
    await setControl("form.field.estimate", "");
    await setControl("form.field.dueDate", "");
    await setControl("form.field.priority", "");

    await view.click('[data-testid="form.save"]');
    await until("patch saved", () => js<boolean>(`document.querySelector('[data-testid="done"]') !== null`));

    const row = harness.readTask(1);
    expect(row?.note).toBeNull();
    expect(row?.estimate).toBeNull();
    expect(row?.dueDate).toBeNull();
    expect(row?.priority).toBeNull();
    expect(row?.title).toBe("Ship v1");
  });

  test("app-owned input form (formFile({ inputs })) clears optional fields with local nullable schema", async () => {
    await open("app-input-edit");
    await until("app input form populated", () =>
      js<boolean>(`document.querySelector('[data-testid="form.field.note"]')?.value === "old note"`),
    );
    await setControl("form.field.note", "");
    await setControl("form.field.estimate", "");
    await setControl("form.field.dueDate", "");
    await setControl("form.field.priority", "");

    await view.click('[data-testid="form.save"]');
    await until("app input saved", () => js<boolean>(`document.querySelector('[data-testid="done"]') !== null`));

    const row = harness.readTask(1);
    expect(row?.note).toBeNull();
    expect(row?.estimate).toBeNull();
    expect(row?.dueDate).toBeNull();
    expect(row?.priority).toBeNull();
    expect(row?.title).toBe("Ship v1");
  });

  test("generated entity form: continues to send only changed fields with null for cleared optionals", async () => {
    await open("entity-edit");
    await until("entity form populated", () =>
      js<boolean>(`document.querySelector('[data-testid="form.field.note"]')?.value === "old note"`),
    );
    await setControl("form.field.note", "");
    await view.click('[data-testid="form.save"]');
    await until("entity form saved", () => js<boolean>(`document.querySelector('[data-testid="done"]') !== null`));

    expect(harness.requests).toHaveLength(1);
    expect(harness.requests[0]!.body).toEqual({ note: null });
    expect(harness.readTask(1)?.note).toBeNull();
    expect(harness.readTask(1)?.untouchedNote).toBe("keep me");
  });
});
