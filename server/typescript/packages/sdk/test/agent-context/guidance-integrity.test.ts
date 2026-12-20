// Proving tests for the repository guidance-integrity gate:
//   - real repository passes with zero findings and zero unused allowlist entries;
//   - one fixture per forbidden hand-write topic (route, endpoint, verb, controller, auth,
//     authentication, authorization, permission check), in agent-context, shipped trees and
//     route-doc helpers (including multi-line code comments/strings);
//   - allowlist accepts exact true negatives in source + shipped trees and rejects unused entries;
//   - one fixture per forbidden invisible / bidirectional Unicode code point (all 15:
//     U+200B-U+200F, U+202A-U+202E, U+2066-U+2069, U+FEFF inside a file), never allowlisted.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  checkGuidanceIntegrity,
  GUIDANCE_ALLOWLIST_FILE,
} from "../../src/agent-context/guidance-integrity.js";

const REPO_ROOT = join(import.meta.dir, "../../../../../..");

function withTempRepo(files: Record<string, string>, fn: (root: string) => void): void {
  const scratch = process.env["DEV_SCRATCH"] ?? tmpdir();
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, "guidance-integrity-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const abs = join(root, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    }
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const REQUIRED_FORBIDDEN_CODE_POINTS: readonly number[] = [
  0x200b, 0x200c, 0x200d, 0x200e, 0x200f,
  0x202a, 0x202b, 0x202c, 0x202d, 0x202e,
  0x2066, 0x2067, 0x2068, 0x2069,
  0xfeff,
];

describe("repository guidance-integrity gate", () => {
  test("the real repository passes with zero findings and zero unused allowlist entries", () => {
    const { findings, unusedAllowed } = checkGuidanceIntegrity(REPO_ROOT);
    expect(findings.map((f) => `${f.kind}: ${f.file}: ${f.text}`)).toEqual([]);
    expect(unusedAllowed.map((a) => `${a.file}: ${a.text}`)).toEqual([]);
  });

  const forbiddenPhraseFixtures: ReadonlyArray<{ label: string; sentence: string }> = [
    { label: "route", sentence: "For custom APIs, hand-write the route instead of declaring an operation." },
    { label: "endpoint", sentence: "Eject the generator and hand-write those endpoints." },
    { label: "verb", sentence: "The right move is to hand-write those verbs and narrow the file." },
    { label: "controller", sentence: "Just hand-write the Spring controller for that entity." },
    { label: "auth", sentence: "Hand-written auth logic belongs inside the handler." },
    { label: "authentication", sentence: "Hand-write authentication checks inside the generated endpoint." },
    { label: "authorization", sentence: "Keep hand-written authorization inside each handler." },
    { label: "permission check", sentence: "You can hand-write a permission check at the top of the handler." },
  ];

  for (const { label, sentence } of forbiddenPhraseFixtures) {
    test(`flags forbidden hand-write phrasing naming "${label}" in agent-context`, () => {
      withTempRepo(
        { "agent-context/skills/sample/SKILL.md": `# Sample\n\n${sentence}\n` },
        (root) => {
          const { findings } = checkGuidanceIntegrity(root);
          expect(findings).toEqual([
            {
              file: "agent-context/skills/sample/SKILL.md",
              kind: "forbidden-hand-write",
              text: sentence,
            },
          ]);
        },
      );
    });
  }

  test("flags forbidden hand-write phrasing inside shipped trees and route-doc helpers", () => {
    withTempRepo(
      {
        "agent-context-shipped/files/abc123.md":
          "For per-user rows, hand-write those routes instead of mounting CRUD.\n",
        "server/typescript/packages/codegen-ts/src/routes-expose.ts": [
          "export function doc() {",
          "  return [",
          '    "A row-ownership rule cannot be mounted.",',
          '    "Hand-write those verbs instead of",',
          '    "declaring an operation.",',
          "  ];",
          "}",
        ].join("\n"),
      },
      (root) => {
        const { findings } = checkGuidanceIntegrity(root);
        expect(findings).toEqual([
          {
            file: "agent-context-shipped/files/abc123.md",
            kind: "forbidden-hand-write",
            text: "For per-user rows, hand-write those routes instead of mounting CRUD.",
          },
          {
            file: "server/typescript/packages/codegen-ts/src/routes-expose.ts",
            kind: "forbidden-hand-write",
            text: "Hand-write those verbs instead of declaring an operation.",
          },
        ]);
      },
    );
  });

  test("permits benign hand-written body wording that does not name a forbidden topic", () => {
    withTempRepo(
      {
        "agent-context/skills/sample/SKILL.md":
          "A declared command keeps a hand-written body that filters by ctx.actor.\n",
      },
      (root) => {
        const { findings, unusedAllowed } = checkGuidanceIntegrity(root);
        expect(findings).toEqual([]);
        expect(unusedAllowed).toEqual([]);
      },
    );
  });

  test("allowlists exact true negatives in source and shipped copies, and fails unused entries", () => {
    const trueNegative = "Declared commands and queries served by generated routes over a hand-written body.";
    const staleEntry = "This sentence no longer exists beside a route.";
    withTempRepo(
      {
        "agent-context/skills/sample/SKILL.md": `${trueNegative}\n`,
        "agent-context-shipped/files/deadbeef.md": `${trueNegative}\n`,
        [`agent-context/${GUIDANCE_ALLOWLIST_FILE}`]: [
          "allowed:",
          "  - file: agent-context/skills/sample/SKILL.md",
          "    reason: Describes a hand-written body behind generated routes.",
          `    text: "${trueNegative}"`,
          "  - file: agent-context/skills/sample/SKILL.md",
          "    reason: Stale entry.",
          `    text: "${staleEntry}"`,
          "",
        ].join("\n"),
      },
      (root) => {
        const { findings, unusedAllowed } = checkGuidanceIntegrity(root);
        expect(findings).toEqual([]);
        expect(unusedAllowed.map((a) => a.text)).toEqual([staleEntry]);
      },
    );
  });

  for (const cp of REQUIRED_FORBIDDEN_CODE_POINTS) {
    const hex = `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
    test(`flags forbidden invisible/bidi Unicode ${hex} inside a file`, () => {
      const ch = String.fromCodePoint(cp);
      withTempRepo(
        {
          "agent-context/skills/sample/SKILL.md": `# Title\n\nSafe line with ${ch}hidden char.\n`,
        },
        (root) => {
          const { findings } = checkGuidanceIntegrity(root);
          expect(findings).toEqual([
            {
              file: "agent-context/skills/sample/SKILL.md",
              kind: "forbidden-unicode",
              text: `${hex} at line 3, column 16`,
            },
          ]);
        },
      );
    });
  }

  test("flags forbidden Unicode in shipped trees and route-doc helpers too, even if text is allowlisted", () => {
    const ch = String.fromCodePoint(0x202e);
    withTempRepo(
      {
        "server/python/src/metaobjects/agent_context/shipped/files/abc.md": `clean ${ch}text\n`,
        "server/python/src/metaobjects/codegen/generators/router_generator.py": `# comment ${ch}here\n`,
      },
      (root) => {
        const { findings } = checkGuidanceIntegrity(root);
        expect(findings).toEqual([
          {
            file: "server/python/src/metaobjects/agent_context/shipped/files/abc.md",
            kind: "forbidden-unicode",
            text: "U+202E at line 1, column 7",
          },
          {
            file: "server/python/src/metaobjects/codegen/generators/router_generator.py",
            kind: "forbidden-unicode",
            text: "U+202E at line 1, column 11",
          },
        ]);
      },
    );
  });
});
