import { describe, test, expect } from "bun:test";
import { parseInitArgs } from "../src/lib/args.js";
import { run } from "../src/index.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// wireRoot defaults TRUE (root-wiring is on by default so the scaffolded always-on actually loads; --no-wire-root opts out).
const defaultInitFlags = { force: false, quiet: false, printOnly: false, refreshDocs: false, d1: false, dialect: undefined, servers: [], clients: [], noSkills: false, wireRoot: true, docsOnly: false, configOnly: false, withDocs: false, withServices: false, withPlainContracts: false, skillsDir: undefined };

describe("parseInitArgs", () => {
  test("default flags (wireRoot on by default, others off)", () => {
    expect(parseInitArgs([])).toEqual(defaultInitFlags);
  });
  test("--force toggles force", () => {
    expect(parseInitArgs(["--force"])).toEqual({ ...defaultInitFlags, force: true });
  });
  test("--quiet toggles quiet", () => {
    expect(parseInitArgs(["--quiet"])).toEqual({ ...defaultInitFlags, quiet: true });
  });
  test("--print-only toggles printOnly", () => {
    expect(parseInitArgs(["--print-only"])).toEqual({ ...defaultInitFlags, printOnly: true });
  });
  test("multiple flags compose", () => {
    expect(parseInitArgs(["--force", "--quiet"])).toEqual({ ...defaultInitFlags, force: true, quiet: true });
  });
  test("--dialect is carried as given (init() validates it)", () => {
    expect(parseInitArgs(["--dialect", "postgres"])).toEqual({ ...defaultInitFlags, dialect: "postgres" });
  });
  test("--d1 toggles d1", () => {
    expect(parseInitArgs(["--d1"])).toEqual({ ...defaultInitFlags, d1: true });
  });
  test("--with-docs toggles withDocs", () => {
    expect(parseInitArgs(["--with-docs"])).toEqual({ ...defaultInitFlags, withDocs: true });
  });

  test("--with-services toggles withServices", () => {
    expect(parseInitArgs(["--with-services"])).toEqual({ ...defaultInitFlags, withServices: true });
  });
  test("--config-only toggles configOnly", () => {
    expect(parseInitArgs(["--config-only"])).toEqual({ ...defaultInitFlags, configOnly: true });
  });
  test("throws on unknown flag", () => {
    expect(() => parseInitArgs(["--foo"])).toThrow(/unknown flag --foo for `meta init`\. Valid flags: .*--force/);
  });
});

describe("run() — top-level dispatcher", () => {
  test("returns 0 for --version", async () => {
    expect(await run(["--version"])).toBe(0);
  });
  test("returns 0 for -v", async () => {
    expect(await run(["-v"])).toBe(0);
  });
  test("returns 0 for --help", async () => {
    expect(await run(["--help"])).toBe(0);
  });
  test("returns 0 for -h", async () => {
    expect(await run(["-h"])).toBe(0);
  });
  test("returns 0 for no args (prints help)", async () => {
    expect(await run([])).toBe(0);
  });
  test("returns 2 for unknown command", async () => {
    expect(await run(["bogus"])).toBe(2);
  });
  test("dispatches init", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "metaobjects-run-"));
    try {
      expect(await run(["init", "--cwd", tmp])).toBe(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("dispatches gen (returns 2 without metaobjects/ dir)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "metaobjects-run-gen-"));
    try {
      expect(await run(["gen", "--cwd", tmp])).toBe(2);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("dispatches migrate (returns 2 outside .meta/ context with no config)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "metaobjects-run-migrate-"));
    try {
      expect(await run(["migrate", "--cwd", tmp])).toBe(2);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("snapshot stability", () => {
  test("help output is stable (version-normalized)", async () => {
    const captured: string[] = [];
    const origLog = console.log;
    console.log = (msg: string) => { captured.push(msg); };
    try {
      await run(["--help"]);
    } finally {
      console.log = origLog;
    }
    // Normalize the dynamic version so the snapshot tracks help structure, not the release number.
    const normalized = captured.join("\n").replace(/\(v[^)]+\)/, "(vX.Y.Z)");
    expect(normalized).toMatchSnapshot();
  });

  test("help names no command that does not exist", async () => {
    const captured: string[] = [];
    const origLog = console.log;
    console.log = (msg: string) => { captured.push(msg); };
    try {
      await run(["--help"]);
    } finally {
      console.log = origLog;
    }
    const help = captured.join("\n");
    expect(help).not.toMatch(/sub-project/i);
    expect(help).not.toMatch(/\b(ingest|install-hooks)\b/);
  });

  test("version output is a valid semver", async () => {
    const captured: string[] = [];
    const origLog = console.log;
    console.log = (msg: string) => { captured.push(msg); };
    try {
      await run(["--version"]);
    } finally {
      console.log = origLog;
    }
    expect(captured.join("\n").trim()).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
  });
});
