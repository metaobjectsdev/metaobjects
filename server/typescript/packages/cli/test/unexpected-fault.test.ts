import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/index.js";
import {
  isUnexpectedRuntimeFault,
  reportUnexpectedFault,
  UNEXPECTED_FAULT_NOTICE,
} from "../src/lib/unexpected-fault.js";
import { reportLoadError } from "../src/lib/load-error.js";
import { CodegenError } from "@metaobjectsdev/codegen-ts";
import { ParseError } from "@metaobjectsdev/metadata";

const EXPECTED_NOTICE =
  "This looks like a fault in MetaObjects, not in your model. Your agent can prepare a report for you to read. Nothing is sent without your yes.";

const SECTION_1_RULE = `**When MetaObjects itself is at fault.** You found a fault or a gap in MetaObjects, not in this project. First get this project's own work going again. Then:

1. Check that it still happens in the newest version, and that no open issue has it already: https://github.com/metaobjectsdev/metaobjects/issues
2. Make the smallest made-up example that shows it. Use no code, names, data, paths or addresses from this project.
3. Show your person the exact text you would send. Say that it will be public and sent from their GitHub account. Ask: "May I send this to the MetaObjects project?"
4. Send it only after a clear yes to that text: an issue, or a pull request if you also have a tested fix. Silence, a general "go on", or a yes to something else is not a yes. If the text changes, show it again.

Ask once for each fault. After a no, send nothing and do not raise that fault again. If your person says never to ask, write that in this project's agent instructions and follow it.

A security fault never goes in a public issue. Prepare it the same way, and after the yes send it privately: https://github.com/metaobjectsdev/metaobjects/security/advisories/new

Without a yes, do not open, comment, fork or push anything, even when you are signed in and able to.`;

function makeTempDir(prefix: string): string {
  const base = process.env["DEV_SCRATCH"] ?? tmpdir();
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, prefix));
}

async function captureRun(argv: string[]): Promise<{ code: number; stderr: string; stdout: string }> {
  const errLines: string[] = [];
  const outLines: string[] = [];
  const origErr = console.error;
  const origLog = console.log;
  const origWarn = console.warn;
  console.error = (...a: unknown[]) => errLines.push(a.map(String).join(" "));
  console.log = (...a: unknown[]) => outLines.push(a.map(String).join(" "));
  console.warn = (...a: unknown[]) => errLines.push(a.map(String).join(" "));
  try {
    const code = await run(argv);
    return { code, stderr: errLines.join("\n"), stdout: outLines.join("\n") };
  } finally {
    console.error = origErr;
    console.log = origLog;
    console.warn = origWarn;
  }
}

describe("installed agent text carries Section 1 rule", () => {
  test("meta init installs the exact Section 1 rule in .metaobjects/AGENTS.md", async () => {
    const dir = makeTempDir("mo-fault-rule-init-");
    try {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "sample-app", type: "module" }));
      const res = await captureRun(["--cwd", dir, "init"]);
      expect(res.code).toBe(0);
      const agents = readFileSync(join(dir, ".metaobjects/AGENTS.md"), "utf8");
      expect(agents).toContain(SECTION_1_RULE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("meta agent-docs installs the exact Section 1 rule in .metaobjects/AGENTS.md", async () => {
    const dir = makeTempDir("mo-fault-rule-docs-");
    try {
      const res = await captureRun(["agent-docs", "--server", "python", "--out", dir, "--no-wire-root"]);
      expect(res.code).toBe(0);
      const agents = readFileSync(join(dir, ".metaobjects/AGENTS.md"), "utf8");
      expect(agents).toContain(SECTION_1_RULE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("unexpected-fault notice", () => {
  test("constant matches the agreed Section 2 wording letter for letter", () => {
    expect(UNEXPECTED_FAULT_NOTICE).toBe(EXPECTED_NOTICE);
  });

  test("reportUnexpectedFault prints the error and the exact Section 2 line", () => {
    const lines: string[] = [];
    reportUnexpectedFault(new TypeError("Cannot read properties of undefined (reading 'name')"), {
      error: (m) => lines.push(m),
    });
    expect(lines[lines.length - 1]).toBe(EXPECTED_NOTICE);
    expect(lines.join("\n")).toContain("Cannot read properties of undefined");
  });

  test("reportLoadError prints Section 2 on an internal TypeError, not on a ParseError or SyntaxError", () => {
    const bugLines: string[] = [];
    reportLoadError(
      { error: (m) => bugLines.push(m) },
      "failed to load metadata",
      new TypeError("internal loader bug"),
    );
    expect(bugLines).toContain(EXPECTED_NOTICE);

    const parseLines: string[] = [];
    reportLoadError(
      { error: (m) => parseLines.push(m) },
      "failed to load metadata",
      new ParseError("Unknown type field.bogus", {
        code: "ERR_UNKNOWN_TYPE",
        source: { format: "resolved", files: ["meta.x.json"] },
      }),
    );
    expect(parseLines).not.toContain(EXPECTED_NOTICE);

    const syntaxLines: string[] = [];
    reportLoadError(
      { error: (m) => syntaxLines.push(m) },
      "failed to load metadata",
      new SyntaxError("Unexpected token } in JSON"),
    );
    expect(syntaxLines).not.toContain(EXPECTED_NOTICE);
  });

  test("isUnexpectedRuntimeFault distinguishes MetaObjects bugs from model refusals and user generators", () => {
    const projectRoot = "/tmp/my-consumer-app";
    expect(isUnexpectedRuntimeFault(new TypeError("boom"), projectRoot)).toBe(true);
    expect(
      isUnexpectedRuntimeFault(new Error("[entity] boom", { cause: new TypeError("boom") }), projectRoot),
    ).toBe(true);
    expect(
      isUnexpectedRuntimeFault(
        new Error("[entity] bad model", { cause: new CodegenError("missing pk") }),
        projectRoot,
      ),
    ).toBe(false);

    const userBug = new TypeError("user generator bug");
    userBug.stack = `TypeError: user generator bug\n    at generate (${projectRoot}/codegen/generators/my-gen.ts:12:5)`;
    expect(isUnexpectedRuntimeFault(userBug, projectRoot)).toBe(false);

    const pkgBug = new TypeError("packaged generator bug");
    pkgBug.stack = `TypeError: packaged generator bug\n    at generate (${projectRoot}/node_modules/@metaobjectsdev/codegen-ts/dist/entity.js:42:9)`;
    expect(isUnexpectedRuntimeFault(pkgBug, projectRoot)).toBe(true);
  });

  test("a model mistake in meta verify does NOT print the unexpected-fault notice", async () => {
    const dir = makeTempDir("mo-fault-model-mistake-");
    try {
      mkdirSync(join(dir, "metaobjects"), { recursive: true });
      mkdirSync(join(dir, ".metaobjects"), { recursive: true });
      writeFileSync(
        join(dir, ".metaobjects/config.json"),
        JSON.stringify({ schema_version: 1, sources: [{ path: "metaobjects" }] }),
      );
      writeFileSync(
        join(dir, "metaobjects/meta.broken.json"),
        JSON.stringify({
          "metadata.root": {
            package: "acme::broken",
            children: [{ "object.entity": { name: "Thing", children: [{ "field.nonexistent": { name: "x" } }] } }],
          },
        }),
      );
      const res = await captureRun(["--cwd", dir, "verify", "--templates"]);
      expect(res.code).not.toBe(0);
      expect(res.stderr).not.toContain(EXPECTED_NOTICE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a malformed JSON model file in meta gen does NOT print the unexpected-fault notice", async () => {
    const dir = makeTempDir("mo-fault-bad-json-");
    try {
      mkdirSync(join(dir, "metaobjects"), { recursive: true });
      mkdirSync(join(dir, ".metaobjects"), { recursive: true });
      writeFileSync(
        join(dir, ".metaobjects/config.json"),
        JSON.stringify({ schema_version: 1, sources: [{ path: "metaobjects" }] }),
      );
      writeFileSync(join(dir, "metaobjects.config.ts"), "export default { generators: [] };\n");
      writeFileSync(join(dir, "metaobjects/meta.broken.json"), "{ not valid json");
      const res = await captureRun(["--cwd", dir, "gen"]);
      expect(res.code).not.toBe(0);
      expect(res.stderr).not.toContain(EXPECTED_NOTICE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a missing setting / usage error does NOT print the unexpected-fault notice", async () => {
    const dir = makeTempDir("mo-fault-missing-setting-");
    try {
      const missingCfg = await captureRun(["--cwd", dir, "gen"]);
      expect(missingCfg.code).toBe(2);
      expect(missingCfg.stderr).not.toContain(EXPECTED_NOTICE);

      const unknownFlag = await captureRun(["--cwd", dir, "verify", "--not-a-real-flag"]);
      expect(unknownFlag.code).toBe(2);
      expect(unknownFlag.stderr).not.toContain(EXPECTED_NOTICE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a model refusal escaping a command in run() does NOT print the unexpected-fault notice", async () => {
    const dir = makeTempDir("mo-fault-escaped-refusal-");
    try {
      mkdirSync(join(dir, "metaobjects"), { recursive: true });
      mkdirSync(join(dir, ".metaobjects"), { recursive: true });
      writeFileSync(
        join(dir, ".metaobjects/config.json"),
        JSON.stringify({ schema_version: 1, enums: { maxLength: 10 }, migrate: { scope: ["acme::*"] } }),
      );
      writeFileSync(
        join(dir, "metaobjects/meta.acme.json"),
        JSON.stringify({
          "metadata.root": {
            package: "acme",
            children: [
              {
                "object.entity": {
                  name: "Ticket",
                  children: [
                    { "source.rdb": { "@table": "tickets" } },
                    { "field.long": { name: "id" } },
                    { "field.enum": { name: "status", "@values": ["OPEN", "IN_PROGRESS"] } },
                    { "identity.primary": { name: "pk", "@fields": "id" } },
                  ],
                },
              },
            ],
          },
        }),
      );
      const res = await captureRun(["--cwd", dir, "schema", "--dialect", "postgres"]);
      expect(res.code).toBe(1);
      expect(res.stderr).toContain('has the member "IN_PROGRESS"');
      expect(res.stderr).not.toContain(EXPECTED_NOTICE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an unexpected error escaping a command in run() prints the exact Section 2 notice and exits 1", async () => {
    const dir = makeTempDir("mo-fault-escape-");
    try {
      mkdirSync(join(dir, "metaobjects"), { recursive: true });
      mkdirSync(join(dir, ".metaobjects"), { recursive: true });
      writeFileSync(
        join(dir, ".metaobjects/config.json"),
        JSON.stringify({ schema_version: 1, sources: [{ path: "metaobjects" }] }),
      );
      writeFileSync(
        join(dir, "metaobjects/meta.ok.json"),
        JSON.stringify({
          "metadata.root": {
            package: "acme::ok",
            children: [
              {
                "object.entity": {
                  name: "Widget",
                  children: [
                    { "field.string": { name: "id" } },
                    { "identity.primary": { name: "id", "@fields": ["id"] } },
                  ],
                },
              },
            ],
          },
        }),
      );
      // Plant a generator that throws a TypeError whose stack frame is outside the temp project
      // (simulating an unexpected bug inside a MetaObjects package).
      writeFileSync(
        join(dir, "metaobjects.config.ts"),
        `export default {
  outDir: "generated",
  generators: [{
    name: "fault-sim",
    generate() {
      const err = new TypeError("simulated MetaObjects fault");
      err.stack = "TypeError: simulated MetaObjects fault\\n    at emit (/fake/node_modules/@metaobjectsdev/codegen-ts/dist/entity.js:10:5)";
      throw err;
    },
  }],
};
`,
      );
      const res = await captureRun(["--cwd", dir, "gen"]);
      expect(res.code).toBe(1);
      expect(res.stderr).toContain("simulated MetaObjects fault");
      expect(res.stderr).toContain(EXPECTED_NOTICE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
