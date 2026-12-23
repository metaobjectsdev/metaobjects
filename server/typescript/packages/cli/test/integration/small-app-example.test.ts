/**
 * examples/small-app/, end to end: an app with no database. A shell script appends events to a
 * JSON Lines file, a TypeScript server reads the file and sends the runs to a browser page as
 * JSON, a command line prints the same JSON for scripts, and a notice is rendered from a
 * template. One model declares every shape that crosses between those programs.
 *
 * Each test copies the example into a fresh project and does what its README says. What is
 * proved: the shell script's lines pass the generated check, a line the model does not allow is
 * refused with its line number, the server and the command line answer with the declared shape,
 * and a field renamed in the model fails `meta verify` and then the compiler in the server, the
 * store and the page.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { run } from "../../src/index.js";

const CLI_ROOT = resolve(import.meta.dirname, "../..");
const TSC_BIN = join(CLI_ROOT, "node_modules", ".bin", "tsc");
const EXAMPLE = resolve(CLI_ROOT, "../../../../examples/small-app");
// Under the cli package so the example resolves zod, @metaobjectsdev/render and @types/node
// through the workspace (gitignored). The example carries no package.json of its own.
const WORKSPACE_TMP = resolve(import.meta.dirname, "../fixtures/__tmp__");
const LOG = "data/events.jsonl";

function spawn(cmd: string, args: string[], root: string): { code: number; output: string } {
  const p = Bun.spawnSync([cmd, ...args], { cwd: root });
  return { code: p.exitCode ?? -1, output: `${p.stdout.toString()}${p.stderr.toString()}` };
}
const tsc = (root: string) => spawn(TSC_BIN, ["-p", join(root, "tsconfig.json")], root);
const bun = (root: string, ...args: string[]) => spawn(process.execPath, args, root);
const record = (root: string, ...args: string[]) => spawn("bash", ["bin/record-event.sh", LOG, ...args], root);

// The template bodies live in templates/, where `meta gen` reads them; `meta verify` looks in
// prompts/ unless told otherwise.
const verify = (root: string) => run(["verify", "--cwd", root, "--prompts", "templates"]);

function edit(root: string, file: string, from: string, to: string): void {
  const path = join(root, file);
  const text = readFileSync(path, "utf8");
  expect(text).toContain(from);
  writeFileSync(path, text.replaceAll(from, to));
}

let roots: string[] = [];
let servers: Server[] = [];
let quiet: { log: typeof console.log; error: typeof console.error };
beforeEach(() => {
  roots = [];
  servers = [];
  quiet = { log: console.log, error: console.error };
  console.log = () => {};
  console.error = () => {};
});
afterEach(() => {
  console.log = quiet.log;
  console.error = quiet.error;
  for (const server of servers) server.close();
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function fresh(): string {
  mkdirSync(WORKSPACE_TMP, { recursive: true });
  const root = mkdtempSync(join(WORKSPACE_TMP, "small-app-"));
  cpSync(EXAMPLE, root, { recursive: true });
  roots.push(root);
  return root;
}

/** A job that passed and a job that failed, written by the shell script. */
function twoRuns(root: string): void {
  expect(record(root, "r1", "nightly-backup", "started").code).toBe(0);
  expect(record(root, "r1", "nightly-backup", "finished", "0").code).toBe(0);
  expect(record(root, "r2", "site-build", "started").code).toBe(0);
  expect(record(root, "r2", "site-build", "finished", "3").code).toBe(0);
}

describe("small-app example — a file store, a server and a page, with no database", () => {
  test("gen needs no dialect and writes the contract, the JSON Schema, the render helper and the docs site", async () => {
    const root = fresh();
    expect(await run(["gen", "--cwd", root])).toBe(0);
    for (const file of [
      "src/generated/RunEvent.ts",
      "src/generated/Run.ts",
      "src/generated/RunFinishedNotice.render.ts",
      "schema/schemas/runlog/RunEvent.schema.json",
      "docs/generated/site/index.html",
    ]) {
      expect(existsSync(join(root, file))).toBe(true);
    }
    // Types and Zod only: no table, no ORM, and no import from MetaObjects in the entity modules.
    const imports = readFileSync(join(root, "src/generated/Run.ts"), "utf8").match(/^import .*$/gm);
    expect(imports).toEqual(['import { z } from "zod";']);
    // The declared objects are in the explorer.
    const explorer = readFileSync(join(root, "docs/generated/site/explorer.json"), "utf8");
    expect(explorer).toContain('"RunEvent"');
    expect(explorer).toContain('"Run"');
    expect(tsc(root)).toEqual({ code: 0, output: "" });
    expect(await verify(root)).toBe(0);
  }, 120_000);

  test("the shell script's lines are read, served and printed as the declared shape", async () => {
    const root = fresh();
    expect(await run(["gen", "--cwd", root])).toBe(0);
    twoRuns(root);

    const expected = [
      { id: "r1", job: "nightly-backup", status: "passed", exitCode: 0 },
      { id: "r2", job: "site-build", status: "failed", exitCode: 3 },
    ];

    // The command line, as a script reads it.
    const printed = bun(root, "src/cli.ts", "runs");
    expect(printed.code).toBe(0);
    expect(JSON.parse(printed.output)).toMatchObject(expected);

    // The server, as the page reads it.
    const { runLogServer } = (await import(join(root, "src/server.ts"))) as {
      runLogServer: (root: string) => Server;
    };
    const server = runLogServer(root);
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, done));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const sent = await fetch(`${base}/api/runs`);
    expect(sent.headers.get("content-type")).toBe("application/json");
    expect(await sent.json()).toMatchObject(expected);

    // The page bundles to a script with no import left in it, and the server sends both.
    const built = bun(root, "build", "src/page.ts", "--outdir", "public");
    expect(built.code).toBe(0);
    const script = await (await fetch(`${base}/page.js`)).text();
    expect(script).toContain("/api/runs");
    expect(script).not.toContain("zod");
    expect(script.length).toBeLessThan(2000);
    expect((await fetch(base)).status).toBe(200);

    // The notice comes from the template file and the declared payload.
    expect(bun(root, "src/cli.ts", "notice", "r2").output.trim()).toMatch(/^site-build failed after \d+s \(exit 3\)\.$/);
  }, 120_000);

  test("a line the model does not allow is refused with its line number; an undeclared key is not", async () => {
    const root = fresh();
    expect(await run(["gen", "--cwd", root])).toBe(0);
    twoRuns(root);

    // A writer may add a key before the reader knows it.
    appendFileSync(join(root, LOG), '{"runId":"r3","job":"deploy","kind":"started","at":"2026-01-05T10:00:00Z","host":"build-2"}\n');
    const tolerant = bun(root, "src/cli.ts", "runs");
    expect(tolerant.code).toBe(0);
    expect(JSON.parse(tolerant.output)).toHaveLength(3);

    appendFileSync(join(root, LOG), '{"runId":"r4","job":"deploy","kind":"exploded","at":"2026-01-05T10:00:00Z"}\n');
    const refused = bun(root, "src/cli.ts", "runs");
    expect(refused.code).not.toBe(0);
    expect(refused.output).toContain("events.jsonl:6: kind:");

    // The TypeScript writer goes through the same check, so it cannot write that line either.
    expect(bun(root, "src/cli.ts", "record", "r5", "deploy", "exploded").code).not.toBe(0);
  }, 120_000);

  test("a field renamed in the model fails verify, then the compiler in the store and the page", async () => {
    const root = fresh();
    expect(await run(["gen", "--cwd", root])).toBe(0);
    expect(tsc(root)).toEqual({ code: 0, output: "" });

    edit(root, "metaobjects/meta.runlog.yaml", "{ name: exitCode }", "{ name: exitStatus }");
    // The generated files no longer match the model.
    expect(await verify(root)).toBe(1);

    expect(await run(["gen", "--cwd", root])).toBe(0);
    const { code, output } = tsc(root);
    expect(code).not.toBe(0);
    expect(output).toContain("src/store.ts");
    expect(output).toContain("src/page.ts");
    expect(output).toContain("'exitCode' does not exist");
  }, 120_000);

  test("a template that names a field the payload does not declare fails verify", async () => {
    const root = fresh();
    expect(await run(["gen", "--cwd", root])).toBe(0);
    edit(root, "templates/notices/run-finished.mustache", "{{seconds}}", "{{minutes}}");
    expect(await verify(root)).toBe(1);
  }, 120_000);
});
