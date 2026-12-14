// test/agent-context/conformance.test.ts
//
// The per-change conformance check `meta init` writes: the gate script and the review section,
// rendered per stack from the shared capability list. Pins the diff-scoped filter, that the gate
// script's shell matcher and the TypeScript one agree, what each stack is told to flag and never
// flag, and that the rendered script really fails a change whose generated code is stale.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assemble } from "../../src/agent-context/assemble.js";
import { loadGeneratorManifest, manifestLayers, readJoinedCapabilities, type JoinedRow } from "../../src/agent-context/capabilities.js";
import {
  CONFORMANCE_CHECK_PATH, CONFORMANCE_REVIEW_PATH, FALLBACK_LAYER, LAYER_HINTS,
  layersOfChange, layersOfPath, rowsForChange,
} from "../../src/agent-context/conformance.js";
import { makeStack } from "../../src/agent-context/resolve.js";
import type { ClientFramework, ServerLang } from "../../src/agent-context/types.js";

const REPO_ROOT = join(import.meta.dir, "../../../../../..");
const CONTENT_ROOT = join(REPO_ROOT, "agent-context");

function render(servers: ServerLang[], clients: ClientFramework[] = []): { check: string; review: string } {
  const files = assemble({ contentRoot: CONTENT_ROOT, stack: makeStack(servers, clients) });
  const get = (p: string): string => {
    const f = files.find((x) => x.path === p);
    if (f === undefined) throw new Error(`not assembled: ${p}`);
    return f.contents;
  };
  return { check: get(CONFORMANCE_CHECK_PATH), review: get(CONFORMANCE_REVIEW_PATH) };
}

/** The text of a numbered review section, up to the next one. */
function section(review: string, heading: string): string {
  const at = review.indexOf(heading);
  if (at < 0) throw new Error(`no section ${heading}`);
  const rest = review.slice(at + heading.length);
  const end = rest.search(/^## /m);
  return end < 0 ? rest : rest.slice(0, end);
}
const FLAG = "## 4. Flag a hand-written copy";
const NEVER = "## 5. Never flag these";

const joined = readJoinedCapabilities(CONTENT_ROOT)!;
const row = (id: string): JoinedRow => joined.rows.find((r) => r.id === id)!;

describe("layer hints", () => {
  test("cover exactly the generator registry's layers", () => {
    const registry = manifestLayers(loadGeneratorManifest(REPO_ROOT));
    expect(LAYER_HINTS.map((h) => h.layer).sort()).toEqual([...registry].sort());
  });

  test("every capability row's layers are registry layers", () => {
    const known = new Set(LAYER_HINTS.map((h) => h.layer));
    for (const r of joined.rows) for (const l of r.layers) expect(known.has(l)).toBe(true);
  });

  test("a row takes its section's layers and its generators' layers", () => {
    expect([...row("business-rules-services").layers].sort()).toEqual(["api", "service"]);
    // The rules section is service and api; its contract-types generator adds model.
    expect([...row("rules-contract-types").layers].sort()).toEqual(["api", "model", "service"]);
    expect(row("source-rdb").layers).toEqual(["persistence"]);
    expect(row("web-forms-grids-hooks").layers).toEqual(["client"]);
    // A section with no layers (requirements, cross-cutting) applies to every change.
    expect(row("requirement-functional").layers).toEqual([]);
    expect(row("json-bag").layers).toEqual([]);
  });
});

describe("the diff-scoped filter", () => {
  test("a path is in each layer whose hint matches it", () => {
    expect(layersOfPath("db/migrations/0001_init.sql")).toEqual(["persistence"]);
    expect(layersOfPath("migrations/0001_init.sql")).toEqual(["persistence"]);
    expect(layersOfPath("src/main/java/acme/web/OrderController.java")).toEqual(["api"]);
    expect(layersOfPath("app/services/order_service.py")).toEqual(["service"]);
    expect(layersOfPath("web/src/components/OrderForm.tsx")).toEqual(["client"]);
    expect(layersOfPath("src/models/order.py")).toEqual(["model"]);
    expect(layersOfPath("docs/guide.md")).toEqual(["docs"]);
    expect(layersOfPath("src/repositories/OrderRepository.cs")).toEqual(["persistence"]);
    expect(layersOfPath("src\\routes\\orders.ts")).toEqual(["api"]);
  });

  test("a path no hint matches is read as model", () => {
    expect(layersOfPath("src/main.rs")).toEqual([FALLBACK_LAYER]);
  });

  test("a change's layers are its paths' layers, once each, in hint order", () => {
    expect(layersOfChange(["web/OrderForm.tsx", "db/migrations/1.sql", "db/migrations/2.sql"])).toEqual(["persistence", "client"]);
  });

  test("keeps the rows of the touched layers and the rows of every change", () => {
    const rows = [
      { id: "db", layers: ["persistence"] },
      { id: "ui", layers: ["client"] },
      { id: "rules", layers: ["service", "api"] },
      { id: "always", layers: [] as string[] },
    ];
    expect(rowsForChange(rows, ["db/migrations/0002.sql"]).map((r) => r.id)).toEqual(["db", "always"]);
    expect(rowsForChange(rows, ["web/OrderForm.tsx", "src/api/orders.ts"]).map((r) => r.id)).toEqual(["ui", "rules", "always"]);
    expect(rowsForChange(rows, []).map((r) => r.id)).toEqual(["always"]);
  });

  test("on the real list, a migration-only change skips the client rows and keeps the requirement rows", () => {
    const ids = rowsForChange(joined.rows, ["db/migrations/0002.sql"]).map((r) => r.id);
    expect(ids).toContain("source-rdb");
    expect(ids).toContain("requirement-links");
    expect(ids).not.toContain("web-forms-grids-hooks");
  });

  test("the gate script's shell matcher agrees with layersOfPath", () => {
    const { check } = render(["typescript"]);
    const fn = /^mo_layers\(\) \{\n[\s\S]*?\n\}\n/m.exec(check)?.[0];
    expect(fn).toBeDefined();
    const paths = [
      "db/migrations/0001_init.sql", "migrations/0001.sql", "src/main/java/acme/web/OrderController.java",
      "app/services/order_service.py", "web/src/components/OrderForm.tsx", "src/models/order.py",
      "docs/guide.md", "README.md", "src/main.rs", "src/prompts/summary.mustache", "web/hooks/useOrders.ts",
      "src/api/orders.ts", "metaobjects/meta.commerce.json", "src/OrderTable.kt", "a b/c d.sql",
    ];
    const script = `${fn}\nwhile IFS= read -r p; do echo "$(mo_layers "$p")"; done\n`;
    const out = spawnSync("sh", ["-c", script], { input: paths.join("\n") + "\n", encoding: "utf8" });
    expect(out.status).toBe(0);
    expect(out.stdout.trim().split("\n")).toEqual(paths.map((p) => layersOfPath(p).join(" ")));
  });
});

describe("the review section, per stack", () => {
  test("TypeScript flags a hand-written service; Python never does", () => {
    const ts = render(["typescript"]).review;
    const py = render(["python"]).review;
    const service = "**Business rules enforced in a generated service layer**";
    expect(section(ts, FLAG)).toContain("hand-written");
    expect(section(ts, NEVER)).not.toContain(service);
    expect(section(py, NEVER)).toContain(service);
    expect(section(py, NEVER)).toContain(row("business-rules-services").whenMissing!.slice(0, 40));
  });

  test("a client row is the web client's whatever the backend", () => {
    const javaReact = render(["java"], ["react"]).review;
    const javaOnly = render(["java"]).review;
    expect(section(javaReact, NEVER)).not.toContain("**Web forms, grids and data hooks**");
    expect(section(javaOnly, NEVER)).toContain("**Web forms, grids and data hooks**");
  });

  test("a polyglot stack says which of its ports generate a row", () => {
    const review = render(["typescript", "python"]).review;
    expect(section(review, FLAG)).toContain("Generated in TypeScript only");
  });

  test("carries the shared same-commit rule and the path-to-layer table", () => {
    const { review } = render(["csharp"]);
    expect(review).toContain("A commit that adds, changes or removes behaviour updates the ledger in the same commit");
    for (const h of LAYER_HINTS) expect(review).toContain(`| \`${h.layer}\` |`);
  });

  test("names each port's commands from servers/<port>.meta.json, Java and Kotlin once", () => {
    const { check, review } = render(["java", "kotlin"]);
    expect(check).toContain("step 'Java / Kotlin' 'mvn metaobjects:verify' 'mvn metaobjects:generate'");
    expect(check.match(/^step /gm)).toHaveLength(1);
    expect(review).toContain("`mvn metaobjects:verify`, then `mvn metaobjects:generate`");
    expect(render(["python"], ["react"]).check).toContain("step 'web client' 'npx meta verify --codegen --new-only' 'npx meta gen'");
  });
});

describe("the gate script, run", () => {
  const scratchRoot = process.env.DEV_SCRATCH ?? tmpdir();

  function git(cwd: string, ...args: string[]): void {
    const r = spawnSync("git", args, { cwd, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  }

  /** The TypeScript script with its one step's commands swapped for `verify` and `gen`. */
  function runScript(
    verify: string, gen: string, env: Record<string, string> = {}, opts: { dirty?: boolean } = {},
  ): { status: number | null; out: string } {
    const dir = mkdtempSync(join(scratchRoot, "mo-conformance-"));
    // The script lives outside the repository, so writing it leaves the tree clean.
    const scriptDir = mkdtempSync(join(scratchRoot, "mo-conformance-script-"));
    try {
      git(dir, "init", "-q", "-b", "main");
      git(dir, "-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "base");
      mkdirSync(join(dir, "db", "migrations"), { recursive: true });
      writeFileSync(join(dir, "db", "migrations", "0001.sql"), "select 1;\n");
      git(dir, "add", ".");
      git(dir, "-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-q", "-m", "change");
      const script = render(["typescript"]).check.replace(
        /^step .*$/m,
        `step 'TypeScript' '${verify}' '${gen}'`,
      );
      writeFileSync(join(scriptDir, "check.sh"), script);
      if (opts.dirty) writeFileSync(join(dir, "uncommitted.ts"), "export {};\n");
      const r = spawnSync("sh", [join(scriptDir, "check.sh")], { cwd: dir, encoding: "utf8", env: { ...process.env, ...env } });
      return { status: r.status, out: r.stdout + r.stderr };
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(scriptDir, { recursive: true, force: true });
    }
  }

  test("passes when verify passes and the generator changes nothing", () => {
    const r = runScript("true", "true", { MO_CONFORMANCE_BASE: "HEAD~1" });
    expect(r.status).toBe(0);
    expect(r.out).toContain("layers this change touches (since HEAD~1): persistence");
  });

  test("a base it cannot compare with says so instead of reporting no layers", () => {
    const r = runScript("true", "true", { MO_CONFORMANCE_BASE: "no-such-ref" });
    expect(r.status).toBe(0);
    expect(r.out).toContain("cannot compare with no-such-ref");
  });

  test("with no MO_CONFORMANCE_BASE and no origin/HEAD it says why there is no base and what to do", () => {
    const r = runScript("true", "true");
    expect(r.status).toBe(0);
    expect(r.out).toContain("origin/HEAD is not set");
    expect(r.out).toContain("git remote set-head origin --auto");
    expect(r.out).not.toContain("layers this change touches");
  });

  test("a dirty tree is not current: it fails before the generator runs", () => {
    const r = runScript("true", "true", { MO_CONFORMANCE_BASE: "HEAD~1" }, { dirty: true });
    expect(r.status).toBe(1);
    expect(r.out).toContain("the working tree has uncommitted changes");
    expect(r.out).toContain("uncommitted.ts");
    expect(r.out).not.toContain("the generated code is current (");
  });

  test("MO_CONFORMANCE_SKIP_GEN runs verify on a dirty tree without failing it", () => {
    const r = runScript("true", "true", { MO_CONFORMANCE_SKIP_GEN: "1" }, { dirty: true });
    expect(r.status).toBe(0);
  });

  test("npx never downloads a package the project has not installed", () => {
    const r = runScript("echo yes=$npm_config_yes", "true", { npm_config_yes: "true" });
    expect(r.status).toBe(0);
    expect(r.out).toContain("yes=false");
  });

  test("fails when the generator changes the working tree", () => {
    const r = runScript("true", "echo stale > generated.ts");
    expect(r.status).toBe(1);
    expect(r.out).toContain("changed the working tree");
    expect(r.out).toContain("generated.ts");
  });

  test("fails when verify fails, and MO_CONFORMANCE_SKIP_GEN skips the generator", () => {
    const r = runScript("false", "echo stale > generated.ts", { MO_CONFORMANCE_SKIP_GEN: "1" });
    expect(r.status).toBe(1);
    expect(r.out).toContain("FAILED: false");
    expect(r.out).not.toContain("changed the working tree");
  });
});
