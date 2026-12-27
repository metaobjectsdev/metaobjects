// The end-of-turn check over a real project: switched on through `agent-docs`, then run the way
// Claude Code runs it, as a process with the event on stdin.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { run } from "../../src/index.js";
import { AGENT_CHECK_COMMAND } from "../../src/lib/agent-check.js";

setDefaultTimeout(60_000);

const TMP = resolve(import.meta.dirname, "../fixtures/__tmp__");
const META_BIN = resolve(import.meta.dirname, "../../bin/meta.ts");
const OUT = "generated/Author.ts";
const MODEL = "metaobjects/meta.blog.json";
const STATE = ".metaobjects/.gen-state/agent-check-typescript.json";

const model = (attr: string): string => JSON.stringify({
  "metadata.root": {
    package: "acme::blog",
    children: [{
      "object.entity": {
        name: "Author",
        children: [
          { "source.rdb": { "@table": "authors" } },
          { "field.long": { name: "id" } },
          { "field.string": { name: "name", [attr]: 50 } },
          { "identity.primary": { name: "id", "@fields": ["id"] } },
        ],
      },
    }],
  },
});

let base: string;
let root: string;

function meta(args: string[], cwd: string, input = ""): { status: number | null; stdout: string; stderr: string } {
  return spawnSync("bun", [META_BIN, ...args], { cwd, input, encoding: "utf8" });
}

/** One end of turn. Returns the JSON the hook printed, or undefined when it said nothing. */
function endOfTurn(session: string, eventCwd = root): { decision?: string; reason?: string; systemMessage?: string } | undefined {
  const r = meta(["agent-check"], root, JSON.stringify({ session_id: session, cwd: eventCwd, hook_event_name: "Stop" }));
  expect(r.status).toBe(0);
  return r.stdout === "" ? undefined : JSON.parse(r.stdout);
}

beforeAll(() => {
  mkdirSync(TMP, { recursive: true });
  base = realpathSync(mkdtempSync(join(TMP, "agent-check-")));
  root = join(base, "app");
  for (const d of ["metaobjects", ".metaobjects"]) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, ".metaobjects/config.json"), JSON.stringify({ schema_version: 1, verify: { handEdits: "fail" } }));
  writeFileSync(join(root, ".metaobjects/.gitignore"), ".gen-state/*\n!.gen-state/.hashes/\n");
  writeFileSync(join(root, "metaobjects.config.ts"), `
    import { defineConfig } from "@metaobjectsdev/codegen-ts";
    export default defineConfig({ outDir: "generated", outputLayout: "flat", dialect: "sqlite", dbImport: "~/db", extStyle: "none", generators: ["entity"] });
  `);
  writeFileSync(join(root, MODEL), model("@maxLength"));
  spawnSync("git", ["init", "-q", root]);
  const r = meta(["gen"], root);
  if (r.status !== 0) throw new Error(r.stderr);
});
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

describe("meta agent-check", () => {
  test("a clean project is silent, and the second time verify does not run", () => {
    expect(endOfTurn("clean")).toBeUndefined();
    const state = readFileSync(join(root, STATE), "utf8");
    expect(JSON.parse(state).clean).toBeString();
    expect(endOfTurn("clean")).toBeUndefined();
    expect(readFileSync(join(root, STATE), "utf8")).toBe(state);
    expect(spawnSync("git", ["-C", root, "check-ignore", STATE]).status).toBe(0);
  });

  test("a hand edit is handed back once, then is one line, then nothing", () => {
    const before = readFileSync(join(root, OUT), "utf8");
    appendFileSync(join(root, OUT), "// mine\n");
    const first = endOfTurn("edit");
    expect(first?.decision).toBe("block");
    expect(first?.reason).toContain(OUT);
    const second = endOfTurn("edit");
    expect(second?.decision).toBeUndefined();
    expect(second?.systemMessage).toContain("still fails");
    expect(endOfTurn("edit")).toBeUndefined();
    writeFileSync(join(root, OUT), before);
    expect(endOfTurn("edit")).toBeUndefined();
  });

  test("a hand edit the project allows is not handed back", () => {
    const [config, before] = [join(root, ".metaobjects/config.json"), readFileSync(join(root, OUT), "utf8")];
    const settings = readFileSync(config, "utf8");
    writeFileSync(config, settings.replace('"fail"', '"notice"'));
    appendFileSync(join(root, OUT), "// mine\n");
    expect(endOfTurn("allowed")).toBeUndefined();
    writeFileSync(config, settings);
    writeFileSync(join(root, OUT), before);
  });

  test("out-of-date code and a model that does not load are handed back", () => {
    writeFileSync(join(root, MODEL), model("@maxLength").replace("50", "60"));
    const stale = endOfTurn("model");
    expect(stale?.decision).toBe("block");
    expect(stale?.reason).toContain("codegen drift");
    writeFileSync(join(root, MODEL), model("@maxLenght"));
    const broken = endOfTurn("model");
    expect(broken?.decision).toBe("block");
    expect(broken?.reason).toContain("ERR_UNKNOWN_ATTR");
    writeFileSync(join(root, MODEL), model("@maxLength"));
    expect(endOfTurn("model")).toBeUndefined();
  });

  test("a loaded model a generator refuses is handed back", () => {
    // Two packages with one entity name load; a flat layout writes both to one file.
    const twin = join(root, "metaobjects/meta.other.json");
    writeFileSync(twin, model("@maxLength").replace("acme::blog", "acme::other").replace('"authors"', '"other_authors"'));
    expect(meta(["verify", "--codegen"], root).status).toBe(1);
    const refused = endOfTurn("refused");
    expect(refused?.decision).toBe("block");
    expect(refused?.reason).toContain("regeneration failed");
    rmSync(twin);
    expect(endOfTurn("refused")).toBeUndefined();
  });

  test("a generator that crashes is one line, never handed back", () => {
    const config = join(root, "metaobjects.config.ts");
    const before = readFileSync(config, "utf8");
    writeFileSync(config, before.replace('["entity"]', '["entity", { name: "mine", generate() { throw new Error("boom"); } }]'));
    const crashed = endOfTurn("crash");
    expect(crashed?.decision).toBeUndefined();
    expect(crashed?.systemMessage).toContain("boom");
    writeFileSync(config, before);
  });

  test("advice about the project's own code is not handed back with a finding", () => {
    const own = join(root, "src/stats.ts");
    mkdirSync(join(root, "src"));
    writeFileSync(own, "const sum = ratings.reduce((acc, r) => acc + r.value, 0);\n");
    const before = readFileSync(join(root, OUT), "utf8");
    appendFileSync(join(root, OUT), "// mine\n");
    expect(meta(["verify", "--codegen"], root).stderr).toContain("hand-roll what");
    const found = endOfTurn("advice");
    expect(found?.reason).toContain(OUT);
    expect(found?.reason).not.toContain("hand-roll what");
    writeFileSync(join(root, OUT), before);
    rmSync(join(root, "src"), { recursive: true });
  });

  test("settings that cannot be read are one line, once in a session", () => {
    const config = join(root, ".metaobjects/config.json");
    const settings = readFileSync(config, "utf8");
    writeFileSync(config, "{}");
    expect(endOfTurn("settings")?.systemMessage).toStartWith("MetaObjects check skipped: ");
    expect(endOfTurn("settings")).toBeUndefined();
    writeFileSync(config, settings);
  });

  test("an agent working in another worktree has that worktree checked", () => {
    const git = (...a: string[]): void => {
      const r = spawnSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...a], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(r.stderr);
    };
    const other = join(base, "other");
    git("add", "-A");
    git("commit", "-qm", "x");
    git("worktree", "add", "-q", other);
    appendFileSync(join(other, OUT), "// mine\n");
    expect(endOfTurn("worktree")).toBeUndefined();
    expect(endOfTurn("worktree", other)?.decision).toBe("block");
  });
});

describe("meta agent-docs --end-of-turn-check", () => {
  const settingsOf = (dir: string): string => join(dir, ".claude/settings.json");
  const docs = (dir: string, ...args: string[]): Promise<number> => run(["agent-docs", "--server", "typescript", "--cwd", dir, ...args]);

  test("is off until asked for, and off again takes the entry out", async () => {
    const dir = mkdtempSync(join(base, "docs-"));
    expect(await docs(dir)).toBe(0);
    expect(existsSync(settingsOf(dir))).toBe(false);
    expect(await docs(dir, "--end-of-turn-check", "on")).toBe(0);
    const on = readFileSync(settingsOf(dir), "utf8");
    expect(JSON.parse(on).hooks.Stop[0].hooks[0].command).toBe(AGENT_CHECK_COMMAND);
    expect(await docs(dir)).toBe(0);
    expect(readFileSync(settingsOf(dir), "utf8")).toBe(on);
    expect(await docs(dir, "--end-of-turn-check", "off")).toBe(0);
    expect(readFileSync(settingsOf(dir), "utf8")).toBe("{}\n");
  });

  test("leaves settings it cannot read alone", async () => {
    const dir = mkdtempSync(join(base, "docs-"));
    mkdirSync(join(dir, ".claude"));
    writeFileSync(settingsOf(dir), "{ // mine\n}");
    expect(await docs(dir)).toBe(0);
    expect(await docs(dir, "--end-of-turn-check", "on")).toBe(1);
    expect(readFileSync(settingsOf(dir), "utf8")).toBe("{ // mine\n}");
  });

  test("refuses another value, and another language", async () => {
    const dir = mkdtempSync(join(base, "docs-"));
    expect(await docs(dir, "--end-of-turn-check", "maybe")).toBe(2);
    expect(await run(["agent-docs", "--server", "python", "--cwd", dir, "--end-of-turn-check", "on"])).toBe(2);
    expect(existsSync(settingsOf(dir))).toBe(false);
  });
});

test("--detailed-exitcode needs --codegen", async () => {
  expect(await run(["verify", "--detailed-exitcode", "--cwd", root])).toBe(2);
});
