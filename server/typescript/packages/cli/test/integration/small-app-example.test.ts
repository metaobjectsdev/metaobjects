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
import { requirementTests, runGen } from "@metaobjectsdev/codegen-ts";
import { composeRegistry, coreProviders, MetaDataLoader, type MetaDataTypeProvider } from "@metaobjectsdev/metadata";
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
    // The declared system (the job, the server, the page, the data directory) is in the explorer.
    expect(readFileSync(join(root, "docs/generated/site/explorer.json"), "utf8")).toContain('"RunLog"');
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

  test("constant recipe: generates the rule constant, verifies passing and failing JUnit results, and refuses a broken ref link at load", async () => {
    const root = fresh();
    const logs: string[] = [];
    console.log = (...a: unknown[]) => logs.push(a.map(String).join(" "));
    console.error = (...a: unknown[]) => logs.push(a.map(String).join(" "));

    // 1. Load with the project's constant provider and generate.
    expect(await run(["gen", "--cwd", root])).toBe(0);
    const constFile = join(root, "src/generated/constants/maxEventLineBytes.ts");
    expect(existsSync(constFile)).toBe(true);
    expect(readFileSync(constFile, "utf8")).toContain("export const MAX_EVENT_LINE_BYTES = 4096;");
    const manifest = JSON.parse(
      readFileSync(join(root, ".metaobjects/.gen-state/.hashes/runlog.json"), "utf8"),
    ) as Record<string, { generatedBy?: string; sourceNode?: string }>;
    expect(manifest["src/generated/constants/maxEventLineBytes.ts"]).toMatchObject({
      generatedBy: "constants-file",
      sourceNode: "runlog::maxEventLineBytes",
    });

    // Confirm the bound test's name equals the exact identity requirement-tests generates.
    const { constantsProvider } = (await import(join(root, "codegen/constants-provider.ts"))) as {
      constantsProvider: MetaDataTypeProvider;
    };
    const registry = composeRegistry([...coreProviders, constantsProvider]);
    const loaded = await MetaDataLoader.fromDirectory(join(root, "metaobjects"), {
      strict: true,
      registry,
    });
    expect(loaded.errors).toEqual([]);
    const stubDir = join(root, ".stub-check");
    await runGen({
      metadata: loaded.root,
      projectRoot: root,
      config: {
        outDir: stubDir,
        generators: [requirementTests({ framework: "bun", warnUncovered: false })],
      },
    });
    const stubText = readFileSync(
      join(stubDir, "requirements", "EventLog.OversizedLinesRejected.test.ts"),
      "utf8",
    );
    expect(stubText).toContain('test("runlog::EventLog.OversizedLinesRejected [*]"');
    rmSync(stubDir, { recursive: true, force: true });

    // 2. Run the bound requirement test to produce passing JUnit XML, then verify strictly.
    const passXml = join(root, "results-pass.xml");
    const passRun = bun(root, "test", "tests/requirements.test.ts", "--reporter=junit", `--reporter-outfile=${passXml}`);
    expect(passRun.code).toBe(0);

    logs.length = 0;
    expect(
      await run([
        "verify",
        "--cwd",
        root,
        "--prompts",
        "templates",
        "--requirement-results",
        passXml,
        "--require-verified",
        "--require-implementers",
      ]),
    ).toBe(0);
    expect(logs.join("\n")).toContain("2 live: 1 linked, 1 verified");
    expect(logs.join("\n")).not.toContain("WARN_REQUIREMENT_LIVE_NOT_VERIFIED");
    expect(logs.join("\n")).not.toContain("WARN_REQUIREMENT_NOTHING_IMPLEMENTS");

    // 3. Break the size check in src/store.ts so the bound test fails, then verify with the failing JUnit XML.
    edit(
      root,
      "src/store.ts",
      "if (Buffer.byteLength(line, \"utf8\") > MAX_EVENT_LINE_BYTES) {",
      "if (false && Buffer.byteLength(line, \"utf8\") > MAX_EVENT_LINE_BYTES) {",
    );
    const failXml = join(root, "results-fail.xml");
    const failRun = bun(root, "test", "tests/requirements.test.ts", "--reporter=junit", `--reporter-outfile=${failXml}`);
    expect(failRun.code).toBe(1);

    logs.length = 0;
    expect(
      await run([
        "verify",
        "--cwd",
        root,
        "--prompts",
        "templates",
        "--requirement-results",
        failXml,
        "--require-verified",
      ]),
    ).toBe(1);
    const failOut = logs.join("\n");
    expect(failOut).toContain("WARN_REQUIREMENT_LIVE_NOT_VERIFIED");
    expect(failOut).toContain("EventLog.OversizedLinesRejected");

    // 4. Changing the constant in metadata without regenerating fails verify --codegen.
    edit(root, "metaobjects/meta.rules.yaml", "literal: 4096", "literal: 2048");
    logs.length = 0;
    expect(await run(["verify", "--cwd", root, "--codegen"])).toBe(1);
    expect(logs.join("\n")).toContain("constants/maxEventLineBytes.ts");

    // 5. Breaking the ref link fails at load time (unresolved, and wrong kind).
    edit(root, "metaobjects/meta.rules.yaml", "dependsOnValue: [maxEventLineBytes]", "dependsOnValue: [noSuchConstant]");
    logs.length = 0;
    expect(await run(["verify", "--cwd", root, "--prompts", "templates"])).toBe(1);
    expect(logs.join("\n")).toContain("ERR_REF_UNRESOLVED");

    edit(root, "metaobjects/meta.rules.yaml", "dependsOnValue: [noSuchConstant]", "dependsOnValue: [Run]");
    logs.length = 0;
    expect(await run(["verify", "--cwd", root, "--prompts", "templates"])).toBe(1);
    expect(logs.join("\n")).toContain("ERR_REF_WRONG_KIND");
  }, 120_000);
});
