import { describe, test, expect, spyOn } from "bun:test";
import { existsSync, mkdirSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { makeScratchDir, removeTree, scratchRoot, sweepDeadProcessDirs } from "../src/scratch-dir.js";

describe("scratch-dir", () => {
  test("makeScratchDir is unique, under the scratch root, and removeTree clears a populated tree", () => {
    const a = makeScratchDir("scratch-dir-test-");
    const b = makeScratchDir("scratch-dir-test-");
    expect(a).not.toBe(b);
    expect(a.startsWith(scratchRoot())).toBe(true);
    mkdirSync(join(a, "x", "y"), { recursive: true });
    writeFileSync(join(a, "x", "y", "f.txt"), "1");
    removeTree(a);
    removeTree(b);
    expect(existsSync(a)).toBe(false);
    expect(existsSync(b)).toBe(false);
  });

  test("removeTree of an absent path is not an error", () => {
    const a = makeScratchDir("scratch-dir-test-");
    removeTree(a);
    expect(() => removeTree(a)).not.toThrow();
  });

  // A run with no project keeps its gen-state in the scratch root for the process's later runs.
  // Before this, every such process left `meta-gen-state-<pid>` behind for good, and the test
  // harnesses that generate with no project filled a RAM-backed scratch root with them.
  test("a run with no project leaves no gen-state behind once its process exits", () => {
    const root = makeScratchDir("scratch-dir-exit-");
    try {
      const runner = resolve(import.meta.dir, "../src/runner.ts");
      writeFileSync(join(root, "meta.t.json"), JSON.stringify({ "metadata.root": { package: "t", children: [{ "object.entity": { name: "Thing", children: [{ "field.string": { name: "label" } }] } }] } }));
      const script = `
        import { runGen } from ${JSON.stringify(runner)};
        import { loadUris } from ${JSON.stringify(import.meta.resolve("@metaobjectsdev/metadata"))};
        import { pathToFileURL } from "node:url";
        const { root: metadata } = await loadUris([pathToFileURL(${JSON.stringify(join(root, "meta.t.json"))}).href]);
        const out = ${JSON.stringify(join(root, "out"))};
        await runGen({ metadata, config: { outDir: out, generators: [{ name: "one", generate: () => [{ path: "one.txt", content: "1" }] }] } });
        const state = (await import("node:fs")).readdirSync(${JSON.stringify(root)}).filter((n) => n.startsWith("meta-gen-state-"));
        if (state.length !== 1) throw new Error("expected the run's gen-state while the process runs, found " + (await import("node:fs")).readdirSync(${JSON.stringify(root)}).join(","));
      `;
      // Every import is resolved here, not by `bun -e` from its cwd, so the test passes from the
      // repo root, `server/typescript` or the package alike.
      const child = Bun.spawnSync(["bun", "-e", script], { env: { ...process.env, DEV_SCRATCH: root }, stderr: "pipe" });
      expect({ exit: child.exitCode, stderr: child.stderr.toString() }).toEqual({ exit: 0, stderr: "" });
      expect(existsSync(join(root, "out", "one.txt"))).toBe(true);
      expect(readdirSync(root).filter((n) => n.startsWith("meta-gen-"))).toEqual([]);
    } finally {
      removeTree(root);
    }
  });

  // `bun test` never fires `exit` (serial or --parallel worker, Bun 1.3.14), and a killed process
  // never does either, so the exit handler above cannot be the only cleanup: on the self-hosted
  // CI runners ~900 such directories (8.6 GiB) filled the 16 GiB RAM scratch root. The next run
  // with no project removes the directories of processes that no longer exist.
  test("a run with no project removes the gen-state that dead processes left behind", () => {
    const root = makeScratchDir("scratch-dir-sweep-");
    try {
      const dead = Bun.spawnSync(["true"]).pid; // exited: its PID names no process now
      const old = new Date(Date.now() - 60 * 60 * 1000);
      const make = (name: string, aged: boolean): string => {
        const dir = join(root, name);
        mkdirSync(join(dir, "nested"), { recursive: true });
        writeFileSync(join(dir, "nested", "snapshot"), "x");
        if (aged) utimesSync(dir, old, old);
        return name;
      };
      const deadState = make(`meta-gen-state-${dead}`, true);
      const deadUntracked = make(`meta-gen-untracked-${dead}-0b0e`, true);
      const recentDead = make(`meta-gen-untracked-${dead}-fresh`, false); // may belong to another PID namespace
      const live = make(`meta-gen-state-${process.pid}`, true); // this test's own process is alive
      const foreign = make("meta-gen-state-fallback", true); // not a PID: not ours to judge
      const runner = resolve(import.meta.dir, "../src/runner.ts");
      writeFileSync(join(root, "meta.t.json"), JSON.stringify({ "metadata.root": { package: "t", children: [{ "object.entity": { name: "Thing", children: [{ "field.string": { name: "label" } }] } }] } }));
      const script = `
        import { runGen } from ${JSON.stringify(runner)};
        import { loadUris } from ${JSON.stringify(import.meta.resolve("@metaobjectsdev/metadata"))};
        import { pathToFileURL } from "node:url";
        const { root: metadata } = await loadUris([pathToFileURL(${JSON.stringify(join(root, "meta.t.json"))}).href]);
        await runGen({ metadata, config: { outDir: ${JSON.stringify(join(root, "out"))}, generators: [{ name: "one", generate: () => [{ path: "one.txt", content: "1" }] }] } });
      `;
      const child = Bun.spawnSync(["bun", "-e", script], { env: { ...process.env, DEV_SCRATCH: root }, stderr: "pipe" });
      expect({ exit: child.exitCode, stderr: child.stderr.toString() }).toEqual({ exit: 0, stderr: "" });
      const left = readdirSync(root);
      expect(left).not.toContain(deadState);
      expect(left).not.toContain(deadUntracked);
      expect(left).toEqual(expect.arrayContaining([recentDead, live, foreign]));
    } finally {
      removeTree(root);
    }
  });

  // The scratch root can be the shared system temp directory, where another user controls what
  // is inside their own directories while a remover walks them.
  test.skipIf(process.getuid === undefined)("a sweep leaves another user's directory alone", () => {
    const prefix = `scratch-dir-owner-${process.pid}-`;
    const dir = join(scratchRoot(), `${prefix}${Bun.spawnSync(["true"]).pid}`);
    mkdirSync(dir);
    const old = new Date(Date.now() - 60 * 60 * 1000);
    utimesSync(dir, old, old);
    const getuid = spyOn(process, "getuid").mockReturnValue(statSync(dir).uid + 1);
    try {
      sweepDeadProcessDirs(prefix);
      expect(existsSync(dir)).toBe(true);
    } finally {
      getuid.mockRestore();
      removeTree(dir);
    }
  });
});
