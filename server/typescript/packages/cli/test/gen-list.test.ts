import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { genCommand } from "../src/commands/gen.js";
import { listCatalog } from "../src/lib/catalog.js";

// ADR-0021 D3 — `meta gen --list` discoverability surface.
//
// `--list` must print the registered generators (stable name + description),
// exit 0, and run NO codegen — in particular it must NOT require a
// metaobjects.config.ts or any metaobjects/ metadata. We run it from an empty
// temp dir to prove that.

let logged: string[];
let erred: string[];
const origLog = console.log;
const origErr = console.error;

beforeEach(() => {
  logged = [];
  erred = [];
  console.log = (...a: unknown[]) => { logged.push(a.join(" ")); };
  console.error = (...a: unknown[]) => { erred.push(a.join(" ")); };
});

afterEach(() => {
  console.log = origLog;
  console.error = origErr;
});

function out(): string {
  return logged.join("\n");
}

describe("meta gen --list (ADR-0021 D3)", () => {
  test("prints registered generators, exits 0, runs no codegen (no config needed)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "meta-gen-list-"));
    try {
      const code = await genCommand(["--list"], tmp);
      expect(code).toBe(0);
      // No "no metaobjects/ found" / load error — codegen did not run.
      expect(erred.join("\n")).not.toContain("no metaobjects/");
      expect(erred.join("\n")).not.toContain("failed to load");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("lists a few stable names with their descriptions", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "meta-gen-list-"));
    try {
      await genCommand(["--list"], tmp);
      const text = out();
      for (const name of ["entity", "routes", "render-helper", "extractor", "barrel"]) {
        expect(text, `lists '${name}'`).toContain(name);
      }
      // Each line carries a human description (em-dash separator + words).
      expect(text).toMatch(/entity\s+—\s+\S/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("lists the docs generators, marked neutral, with the import that wires each like any generator", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "meta-gen-list-"));
    try {
      await genCommand(["--list"], tmp);
      const text = out();
      // It appears (identity/discoverability) ...
      expect(text).toContain("docs-site");
      // ... marked neutral, and wired like the rest (ADR-0034 Amendment 9): its import is on
      // the row, and nothing points at a docs command. The standalone `mermaid-er`
      // generator was removed in 1.1, and the `docs` Markdown generator in 1.3.0.
      expect(text).not.toContain("mermaid-er");
      expect(text.toLowerCase()).toContain("neutral");
      expect(text).toContain('import { docsSiteFile } from "@metaobjectsdev/codegen-ts/generators";');
      expect(text).not.toContain("docsFile");
      expect(text).not.toContain("meta docs");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("says every generator is a reference helper you own (ADR-0034 Amendment 3)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "meta-gen-list-"));
    try {
      await genCommand(["--list"], tmp);
      const text = out();
      expect(text).toContain("reference helper, not a guarantee");
      expect(text).toContain("`meta eject <name>`");
      // An agent whose store or framework is not in this list must learn here that it is a
      // supported path, not a dead end — many never open the skills before deciding.
      expect(text).toContain("references/any-stack.md");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("marks exactly the generators that ship no reference copy as package-only, and says why", async () => {
    // The note above says `meta eject` copies a generator; for an entry with no
    // reference template that is false, so the row has to say so where it is read.
    // WHICH entries those are is the eject contract's to rule on (eject-contract.test.ts,
    // against the shared manifest); this holds the mark to the catalog, row by row.
    const tmp = mkdtempSync(join(tmpdir(), "meta-gen-list-"));
    try {
      await genCommand(["--list"], tmp);
      const text = out();
      const line = (name: string) => text.split("\n").find((l) => l.startsWith(`  ${name} `)) ?? "";
      const catalog = listCatalog();
      for (const entry of catalog) {
        expect(line(entry.name).includes("package-only"), entry.name).toBe(!entry.ejectable);
      }
      expect(text.includes("package-only = no reference template ships")).toBe(catalog.some((e) => !e.ejectable));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
