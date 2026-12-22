// `meta eject <name>...` — many names, one consolidated install set, one document.
//
// The single-name behaviour (preserve / differs / replace, and the three-branch wiring
// message) is covered by eject.test.ts and is unchanged. This file covers what taking
// several names at once adds, and the one failure mode it introduces.

import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ejectCommand } from "../src/commands/eject.js";
import { cliVersion } from "../src/lib/version.js";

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

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "meta-eject-multi-"));
}

interface EjectPayload {
  ejected: Array<{
    name: string;
    path: string;
    status: string;
    wire: { import: string; entry: string; into?: string };
    requires: string[];
  }>;
  install: { dev: string[]; runtime: string[]; command: string };
  config: { keys: string[] };
}

function payload(): EjectPayload {
  return JSON.parse(logged.join("\n")) as EjectPayload;
}

describe("meta eject takes many names", () => {
  test("ejects each one, in the order given", async () => {
    const dir = tmp();
    try {
      expect(await ejectCommand(["entity", "queries", "routes"], dir, "text")).toBe(0);
      for (const n of ["entity", "queries", "routes"]) {
        expect(existsSync(join(dir, "codegen/generators", `${n}.ts`)), n).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an unknown name refuses the WHOLE call and copies nothing", async () => {
    // A partial eject is the worst outcome available: a non-zero exit over a repo that
    // is half-changed, where re-running the fixed command reports the already-copied
    // half as "preserved" and the adopter cannot tell what happened.
    const dir = tmp();
    try {
      expect(await ejectCommand(["entity", "nonesuch"], dir, "text")).toBe(2);
      expect(existsSync(join(dir, "codegen/generators/entity.ts"))).toBe(false);
      expect(erred.join("\n")).toContain("Nothing was ejected");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a package-only generator is named as such, not as unknown", async () => {
    // `template` is a real catalog entry with no reference template: it is the Mustache
    // primitive, the adopter already supplies its template, and there is no emit logic to
    // own (ADR-0034 Amendment 7). It is the only one left. Calling it "unknown" sends the
    // reader looking for a typo that is not there.
    const dir = tmp();
    try {
      expect(await ejectCommand(["template"], dir, "text")).toBe(2);
      const err = erred.join("\n");
      expect(err).toContain("package-only");
      expect(err).toContain("template");
      expect(err).not.toContain("unknown name(s): template");
      expect(err).toContain("@metaobjectsdev/codegen-ts");
      expect(err).toContain("Nothing was ejected");
      expect(existsSync(join(dir, "codegen/generators/template.ts"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("shared-model ejects with the builder of its artifact, and its entry carries the options it needs", async () => {
    // It used to answer `package-only`, then ejected as a thin generator over
    // `buildSharedModel`. The artifact builder is handed over now (ADR-0034 Amendment 8): the
    // selection, the closure, the bytes, the hash and the manifest are in the project, and
    // what stays in the package is the engine.
    const dir = tmp();
    try {
      expect(await ejectCommand(["shared-model"], dir, "json")).toBe(0);
      expect(erred.join("\n")).not.toContain("package-only");
      const [row] = payload().ejected;
      expect(row?.status).toBe("created");
      // Not `sharedModelFile()`: the factory cannot be called without these two.
      expect(row?.wire.entry).toBe("sharedModelFile({ name, include })");
      expect(row?.wire.import).toBe(
        'import { sharedModelFile } from "./codegen/generators/shared-model.js";',
      );
      // An ordinary `meta gen` generator: the entry goes in the top-level `generators`.
      expect(row?.wire.into).toBeUndefined();
      // The two emitted files import nothing. The copy imports the engine, and the metamodel
      // the builder it carries reads the source files with.
      const { install } = payload();
      expect(install.runtime).toEqual([]);
      expect(install.dev).toEqual([
        `@metaobjectsdev/codegen-ts@^${cliVersion()}`,
        `@metaobjectsdev/metadata@^${cliVersion()}`,
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // ADR-0034 Amendment 9: an owned docs generator is wired like every other owned copy, in
  // `generators`, and `meta gen` runs it.
  test("agent-docs and api-docs eject, wired in `generators` like any other copy", async () => {
    const dir = tmp();
    try {
      expect(await ejectCommand(["agent-docs", "api-docs"], dir, "json")).toBe(0);
      expect(erred.join("\n")).not.toContain("package-only");
      const rows = payload().ejected;
      expect(rows.map((r) => r.name)).toEqual(["agent-docs", "api-docs"]);
      expect(rows.map((r) => r.wire.entry)).toEqual(["agentDocsFile()", "apiDocsFile()"]);
      expect(rows.map((r) => r.wire.import)).toEqual([
        'import { agentDocsFile } from "./codegen/generators/agent-docs.js";',
        'import { apiDocsFile } from "./codegen/generators/api-docs.js";',
      ]);
      expect(rows.map((r) => Object.keys(r.wire).sort())).toEqual([["entry", "import"], ["entry", "import"]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the text report wires an ejected docs generator in `generators`, and names no docs command", async () => {
    const dir = tmp();
    try {
      expect(await ejectCommand(["agent-docs"], dir, "text")).toBe(0);
      const text = logged.join("\n");
      expect(text).toContain('Ejected "agent-docs" -> codegen/generators/agent-docs.ts');
      expect(text).toContain('import { agentDocsFile } from "./codegen/generators/agent-docs.js";');
      expect(text).toContain("in `generators` yet");
      expect(text).not.toContain("meta docs");
      expect(text).not.toContain("docs: { generators");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("docs is not a name any more: the Markdown generator was removed in 1.3.0, and nothing is copied", async () => {
    const dir = tmp();
    try {
      expect(await ejectCommand(["docs"], dir, "text")).toBe(2);
      const err = erred.join("\n");
      expect(err).toContain("unknown name(s): docs");
      expect(existsSync(join(dir, "codegen/generators/docs.ts"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("mermaid-er is not a name any more: the generator was removed, and nothing is copied", async () => {
    // 1.1 removed the standalone diagram generator, so
    // there is neither a reference template nor a catalog row to answer for it.
    const dir = tmp();
    try {
      expect(await ejectCommand(["mermaid-er"], dir, "text")).toBe(2);
      const err = erred.join("\n");
      expect(err).toContain("unknown name(s): mermaid-er");
      expect(err).not.toContain("package-only");
      expect(existsSync(join(dir, "codegen/generators/mermaid-er.ts"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("requirement-tests ejects — it ships a reference template", async () => {
    // It used to answer `package-only`: the registry listed it and no template existed.
    const dir = tmp();
    try {
      expect(await ejectCommand(["requirement-tests"], dir, "json")).toBe(0);
      expect(erred.join("\n")).not.toContain("package-only");
      const copy = join(dir, "codegen/generators/requirement-tests.ts");
      expect(existsSync(copy)).toBe(true);
      // One eject hands over the generator AND the default stub renderer.
      const source = readFileSync(copy, "utf8");
      expect(source).toContain("export function requirementTests(");
      expect(source).toContain("export function renderRequirementTest(");
      const [row] = payload().ejected;
      expect(row?.status).toBe("created");
      expect(row?.wire.entry).toBe("requirementTests()");
      expect(row?.wire.import).toBe(
        'import { requirementTests } from "./codegen/generators/requirement-tests.js";',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("cube-model ejects — it ships a reference template, and its YAML needs nothing installed", async () => {
    // FR-044 Plan 4: the owned part is which entities get a cube, the file layout and the YAML
    // call, with buildCubeModel and renderCubeYaml copied beside it (Amendment 8).
    const dir = tmp();
    try {
      expect(await ejectCommand(["cube-model"], dir, "json")).toBe(0);
      expect(erred.join("\n")).not.toContain("package-only");
      const copy = join(dir, "codegen/generators/cube-model.ts");
      expect(existsSync(copy)).toBe(true);
      const source = readFileSync(copy, "utf8");
      expect(source).toContain("export function cubeModel(");
      expect(source).toContain("buildCubeModel");
      expect(source).toContain("renderCubeYaml");
      const [row] = payload().ejected;
      expect(row?.status).toBe("created");
      expect(row?.wire.entry).toBe("cubeModel()");
      expect(row?.wire.import).toBe(
        'import { cubeModel } from "./codegen/generators/cube-model.js";',
      );
      // The emitted YAML imports no package, so there is nothing to install at runtime. The dev
      // installs are the packages the copy itself imports: the engine and the metadata types.
      const { install } = payload();
      expect(install.runtime).toEqual([]);
      expect(install.dev.some((d) => d.startsWith("@metaobjectsdev/codegen-ts@"))).toBe(true);
      expect(install.dev.some((d) => d.startsWith("@metaobjectsdev/metadata@"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("prisma-schema ejects with its mapping and renderers, and the schema needs nothing installed", async () => {
    // #479: the owned part is which objects get a model, the file layout and the blocks above
    // the models, with buildPrismaSchema and the renderers copied beside it (Amendment 8).
    const dir = tmp();
    try {
      expect(await ejectCommand(["prisma-schema"], dir, "json")).toBe(0);
      const source = readFileSync(join(dir, "codegen/generators/prisma-schema.ts"), "utf8");
      expect(source).toContain("export function prismaSchemaFile(");
      expect(source).toContain('from "../templates/prisma/build-prisma-schema.js"');
      for (const f of ["build-prisma-schema.ts", "prisma-errors.ts", "render-prisma-schema.ts"]) {
        expect(existsSync(join(dir, "codegen/templates/prisma", f))).toBe(true);
      }
      const [row] = payload().ejected;
      expect(row?.wire.entry).toBe("prismaSchemaFile()");
      expect(row?.wire.import).toBe('import { prismaSchemaFile } from "./codegen/generators/prisma-schema.js";');
      // A Prisma schema imports no package. The copy reads the expected schema `meta verify --db`
      // compares against, so migrate-ts is a dev install beside the engine.
      const { install } = payload();
      expect(install.runtime).toEqual([]);
      expect(install.dev.some((d) => d.startsWith("@metaobjectsdev/codegen-ts@"))).toBe(true);
      expect(install.dev.some((d) => d.startsWith("@metaobjectsdev/migrate-ts@"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("node-sqlite-queries ejects with both its templates, and the output needs nothing installed", async () => {
    const dir = tmp();
    try {
      expect(await ejectCommand(["node-sqlite-queries"], dir, "json")).toBe(0);
      expect(readFileSync(join(dir, "codegen/generators/node-sqlite-queries.ts"), "utf8")).toContain("export function nodeSqliteQueriesFile(");
      for (const f of ["node-sqlite-queries.ts", "node-sqlite-support.ts"]) {
        expect(existsSync(join(dir, "codegen/templates", f))).toBe(true);
      }
      const [row] = payload().ejected;
      expect(row?.wire.import).toBe('import { nodeSqliteQueriesFile } from "./codegen/generators/node-sqlite-queries.js";');
      expect(payload().install.runtime).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a repeated name is a usage error, not a silent second write", async () => {
    const dir = tmp();
    try {
      expect(await ejectCommand(["entity", "entity"], dir, "text")).toBe(2);
      expect(erred.join("\n")).toContain("repeated");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("no names at all points at the catalog rather than just refusing", async () => {
    const dir = tmp();
    try {
      expect(await ejectCommand([], dir, "text")).toBe(2);
      expect(erred.join("\n")).toContain("meta gen --list");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("--format json", () => {
  test("emits ONE document with the wire lines per file", async () => {
    const dir = tmp();
    try {
      expect(await ejectCommand(["hooks"], dir, "json")).toBe(0);
      const p = payload();
      expect(p.ejected.length).toBe(1);
      expect(p.ejected[0]!.name).toBe("hooks");
      expect(p.ejected[0]!.status).toBe("created");
      // The exported symbol does NOT follow the file name — hooks.ts exports
      // tanstackQuery — so the entry is read from the template's own header.
      expect(p.ejected[0]!.wire.entry).toBe("tanstackQuery()");
      expect(p.ejected[0]!.wire.import).toContain("./codegen/generators/hooks.js");
      expect(p.ejected[0]!.requires).toContain("entity");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the install set is CONSOLIDATED, not per name", async () => {
    const dir = tmp();
    try {
      await ejectCommand(["hooks", "grid"], dir, "json");
      const p = payload();
      const tanstack = p.install.dev.filter((d) =>
        d.startsWith("@metaobjectsdev/codegen-ts-tanstack@"));
      expect(tanstack.length, "the shared codegen package appears once").toBe(1);
      expect(tanstack[0]).toBe(`@metaobjectsdev/codegen-ts-tanstack@^${cliVersion()}`);
      // Both generators' third-party peers, unioned.
      expect(p.install.runtime.some((r) => r.startsWith("@tanstack/react-query"))).toBe(true);
      expect(p.install.runtime.some((r) => r.startsWith("@tanstack/react-table"))).toBe(true);
      expect(p.install.command).toContain("npm i -D");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("third-party ranges come from the runtime package's own peerDependencies", async () => {
    const dir = tmp();
    try {
      await ejectCommand(["routes"], dir, "json");
      const p = payload();
      const fastify = p.install.runtime.find((r) => r.startsWith("fastify"));
      // A RANGE, not a bare name and not the CLI's version: read off
      // @metaobjectsdev/runtime-ts, which is what routes' emitted code imports.
      expect(fastify, "fastify is in the runtime install set").toBeDefined();
      expect(fastify).toContain("@");
      expect(fastify).not.toBe(`fastify@^${cliVersion()}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("reports the config keys the ejected generators read", async () => {
    const dir = tmp();
    try {
      await ejectCommand(["routes"], dir, "json");
      expect(payload().config.keys).toContain("dbImport");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("nothing but the document reaches stdout", async () => {
    const dir = tmp();
    try {
      await ejectCommand(["entity"], dir, "json");
      // Would throw on any prose line — the `meta types` stdout-purity rule.
      expect(() => JSON.parse(logged.join("\n"))).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("text output", () => {
  test("names the requires edges the selection does not itself satisfy", async () => {
    const dir = tmp();
    try {
      await ejectCommand(["grid-hook"], dir, "text");
      const out = logged.join("\n");
      expect(out).toContain("Also needed:");
      for (const dep of ["entity", "grid", "hooks"]) {
        expect(out, `names "${dep}"`).toContain(dep);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("says nothing about requires once the selection covers them", async () => {
    const dir = tmp();
    try {
      await ejectCommand(["entity", "grid", "hooks", "grid-hook"], dir, "text");
      expect(logged.join("\n")).not.toContain("Also needed:");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("still never clobbers an owned copy without --force", async () => {
    const dir = tmp();
    try {
      await ejectCommand(["entity"], dir, "text");
      const owned = join(dir, "codegen/generators/entity.ts");
      writeFileSync(owned, "// mine\n");
      await ejectCommand(["entity", "queries"], dir, "text");
      expect(readFileSync(owned, "utf8")).toBe("// mine\n");
      // ...and the OTHER name in the same call still landed.
      expect(existsSync(join(dir, "codegen/generators/queries.ts"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// Each ejected file printed its own install line naming `@metaobjectsdev/metadata` (the
// reference templates import it at gen time), while the consolidated summary — built
// from the catalog alone — left it out, so an adopter who ran only the summary line got
// TS2307 on the files they had just been told they own.
describe("the install summary is the union of the per-generator lines", () => {
  function devSpecsIn(line: string): string[] {
    const m = /npm i -D ([^&]+)/.exec(line);
    return m === null ? [] : m[1]!.trim().split(/\s+/);
  }
  function runtimeSpecsIn(line: string): string[] {
    const m = /(?:^|&& )npm i (?!-D)(.+)$/.exec(line.trim());
    return m === null ? [] : m[1]!.trim().split(/\s+/);
  }

  test("text: every package a per-file line names is in the summary line", async () => {
    const dir = tmp();
    try {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", type: "module" }));
      expect(await ejectCommand(["entity", "queries", "routes"], dir, "text")).toBe(0);
      const idx = logged.findIndex((l) => l.includes("Install what the ejected generators"));
      expect(idx).toBeGreaterThan(-1);
      const summary = logged[idx + 1]!;
      const perFile = logged.slice(0, idx).filter((l) => l.trim().startsWith("npm i -D"));
      expect(perFile.length).toBeGreaterThan(0);
      // Either half of the summary satisfies a per-file line: since the entity and routes
      // generators also hand over the adapter source (ADR-0034 Amendment 3), whose copy
      // imports `@metaobjectsdev/metadata` at RUNTIME, that package moves to the `npm i`
      // half — which installs it for the build as well.
      const summarySpecs = new Set([...devSpecsIn(summary), ...runtimeSpecsIn(summary)]);
      for (const spec of perFile.flatMap(devSpecsIn)) {
        expect(summarySpecs.has(spec), `summary names ${spec}`).toBe(true);
      }
      expect(summarySpecs.has(`@metaobjectsdev/metadata@^${cliVersion()}`)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("json: install.dev carries the packages the ejected templates import", async () => {
    const dir = tmp();
    try {
      expect(await ejectCommand(["entity"], dir, "json")).toBe(0);
      // `entity` also hands over the allowlist-type source, which imports the core
      // `@metaobjectsdev/metadata` at runtime — so it lands in the runtime half.
      const { dev, runtime } = payload().install;
      expect([...dev, ...runtime]).toContain(`@metaobjectsdev/metadata@^${cliVersion()}`);
      expect(dev).toContain(`@metaobjectsdev/codegen-ts@^${cliVersion()}`);
      // ...and the generated entity module no longer needs the runtime package at all.
      expect(runtime.some((s: string) => s.startsWith("@metaobjectsdev/runtime-ts@"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
