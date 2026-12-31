#!/usr/bin/env bun
/**
 * Self-test for the guide-command gate (scripts/check-guide-commands.ts).
 *
 * A gate is only worth its runtime if it FAILS on the thing it exists to catch, so
 * this replays the two finding shapes — a line that starts with `#` and a command
 * followed by a space and `#` — as fixture documents and asserts a non-zero exit
 * each time, located at the right line. It also asserts the quiet cases stay quiet:
 * every exception the gate promises (`#` in quotes, in a URL, `$#`, `${x#y}`, a
 * here-document body, a `#!` script block, a non-shell fence) is a fixture of its
 * own, because a gate that flags those gets switched off and then catches nothing.
 *
 * Run: `bun scripts/test-guide-commands.ts` (the `gates` lane runs it beside the
 * gate itself, like test-doc-examples.ts).
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHECKER = new URL("check-guide-commands.ts", import.meta.url).pathname;

interface Case {
  readonly name: string;
  readonly markdown: string;
  /** true when the gate must reject this document. */
  readonly shouldFail: boolean;
  /** Substring the output must contain, proving it failed at the right place. */
  readonly because?: string;
  /** Substring the output must NOT contain — a finding on the wrong line is a bug. */
  readonly mustNotContain?: string;
  /** Extra scan roots appended after the fixture dir (exercises the broken-gate path). */
  readonly extraRoots?: readonly string[];
}

const CASES: readonly Case[] = [
  {
    // The shape PR #1018 removed from the README and the port guides: a comment
    // trailing a command, the most common form in the guides by far.
    name: "a command followed by a space and # is rejected",
    shouldFail: true,
    because: "example.md:4",
    markdown: [
      "# Fixture",
      "",
      "```bash",
      "metaobjects verify    # exits 1: lists drifted files",
      "```",
    ].join("\n"),
  },
  {
    // (a) a line that starts with # — the same failure in zsh, one line over.
    name: "a line that starts with # is rejected",
    shouldFail: true,
    because: "example.md:2",
    markdown: [
      "```bash",
      "# Build the package",
      "bun run build",
      "```",
    ].join("\n"),
  },
  {
    // Only the commented line is reported: a finding a reader cannot locate inside
    // the fence is a finding they will not act on.
    name: "the reported line is the commented one, not its neighbours",
    shouldFail: true,
    because: "example.md:3",
    mustNotContain: "example.md:2\n",
    markdown: [
      "```bash",
      "first ok",
      "second # not ok",
      "third ok",
      "```",
    ].join("\n"),
  },
  {
    // A blockquoted fence renders to the same pasteable block; the `>` is markdown.
    name: "a blockquoted fence is read too",
    shouldFail: true,
    because: "example.md:2",
    markdown: [
      "> ```bash",
      "> node scripts/release-verify.mjs --preflight       # auth + scope, no writes",
      "> ```",
    ].join("\n"),
  },
  {
    // A fence indented into a list item is still a fence (the guides use this shape).
    name: "an indented fence is read too",
    shouldFail: true,
    because: "example.md:3",
    markdown: [
      "1. Run:",
      "   ```bash",
      "   meta gen   # generate",
      "   ```",
    ].join("\n"),
  },
  {
    name: "a clean block is accepted",
    shouldFail: false,
    markdown: [
      "```bash",
      "bun run build",
      "bun test",
      "```",
    ].join("\n"),
  },
  {
    name: "# inside single quotes is literal, not a comment",
    shouldFail: false,
    markdown: ["```bash", "git commit -m '# fix the thing'", "```"].join("\n"),
  },
  {
    name: "# inside double quotes is literal, not a comment",
    shouldFail: false,
    markdown: ["```bash", 'echo "# not a comment"', "```"].join("\n"),
  },
  {
    name: "$# (the positional count) is not a comment",
    shouldFail: false,
    markdown: ["```bash", "set -- a b c", "echo $# items", "```"].join("\n"),
  },
  {
    name: "# inside ${…} is expansion surgery, not a comment",
    shouldFail: false,
    markdown: ["```bash", "echo ${name#prefix} and ${#arr[@]}", "```"].join("\n"),
  },
  {
    name: "a # in a URL fragment is not a comment",
    shouldFail: false,
    markdown: ["```bash", "curl -s https://example.com/page#anchor -o /dev/null", "```"].join("\n"),
  },
  {
    name: "a here-document body is not commands",
    shouldFail: false,
    markdown: [
      "```bash",
      "cat > /tmp/f <<'EOF'",
      "# not a comment, this is heredoc body",
      "text",
      "EOF",
      "```",
    ].join("\n"),
  },
  {
    // A `<<` inside quotes is not a here-document opener — otherwise it would
    // swallow the rest of the block and hide a real comment behind it.
    name: "a quoted << does not open a here-document",
    shouldFail: true,
    because: "example.md:3",
    markdown: [
      "```bash",
      'echo "a << b"',
      "real # comment",
      "```",
    ].join("\n"),
  },
  {
    name: "a <<< here-string does not open a here-document",
    shouldFail: true,
    because: "example.md:3",
    markdown: ["```bash", "grep a <<<hello", "meta gen # generate", "```"].join("\n"),
  },
  {
    name: "a << shift inside (( )) does not open a here-document",
    shouldFail: true,
    because: "example.md:3",
    markdown: ["```bash", "echo $(( (x + 1) << y ))", "meta gen # generate", "```"].join("\n"),
  },
  {
    name: "a shorter inner fence does not close a longer one",
    shouldFail: true,
    because: "example.md:4",
    markdown: ["````bash", "cat notes.md", "```", "meta gen # generate", "````"].join("\n"),
  },
  {
    name: "a ``` block shown inside a 4-backtick fence does not hide the next block",
    shouldFail: true,
    because: "example.md:7",
    markdown: ["````markdown", "```", "text", "````", "", "```bash", "meta gen # generate", "```"].join("\n"),
  },
  {
    name: "a ~~~ fence is read too",
    shouldFail: true,
    because: "example.md:2",
    markdown: ["~~~bash", "meta gen # generate", "~~~"].join("\n"),
  },
  {
    name: "an unclosed fence is read to the end of the document",
    shouldFail: true,
    because: "example.md:2",
    markdown: ["```bash", "meta gen # generate"].join("\n"),
  },
  {
    name: "a comment after a multi-line quoted argument is rejected",
    shouldFail: true,
    because: "example.md:3",
    markdown: ["```bash", "bash -c '", "  meta gen' # run it", "```"].join("\n"),
  },
  {
    name: "a # on a later line of a quoted argument is literal",
    shouldFail: false,
    markdown: ["```bash", 'git commit -m "subject', "", '# not a comment"', "```"].join("\n"),
  },
  {
    name: "an apostrophe inside a comment does not hide the next comment",
    shouldFail: true,
    because: "example.md:3",
    markdown: ["```bash", "meta gen # don't", "meta verify # check", "```"].join("\n"),
  },
  {
    name: "a script file shown whole (#! first line) is not a command block",
    shouldFail: false,
    markdown: [
      "```bash",
      "#!/usr/bin/env bash",
      "# explain the script",
      "set -euo pipefail",
      "```",
    ].join("\n"),
  },
  {
    name: "a non-shell fence is not scanned",
    shouldFail: false,
    markdown: ["```json", '{ "# not shell": true }', "```"].join("\n"),
  },
  {
    // A root the gate cannot read is a BROKEN gate, not an empty one.
    name: "a scan root that does not exist FAILS, rather than quietly grading less",
    shouldFail: true,
    because: "scan root not found",
    extraRoots: ["definitely/not/a/real/directory"],
    markdown: ["```bash", "bun run build", "```"].join("\n"),
  },
];

let failures = 0;

for (const testCase of CASES) {
  const dir = mkdtempSync(join(tmpdir(), "guide-commands-gate-"));
  try {
    writeFileSync(join(dir, "example.md"), testCase.markdown, "utf8");

    const proc = Bun.spawnSync(
      ["bun", CHECKER, dir, ...(testCase.extraRoots ?? [])],
      { stdout: "pipe", stderr: "pipe" },
    );
    const output = proc.stdout.toString() + proc.stderr.toString();
    const failed = proc.exitCode !== 0;

    if (failed !== testCase.shouldFail) {
      failures++;
      console.error(
        `✗ ${testCase.name}\n    expected the gate to ${testCase.shouldFail ? "REJECT" : "ACCEPT"}` +
        `, it ${failed ? "rejected" : "accepted"}\n${output.replace(/^/gm, "    ")}`);
      continue;
    }
    if (testCase.because !== undefined && !output.includes(testCase.because)) {
      failures++;
      console.error(
        `✗ ${testCase.name}\n    rejected, but not for ${testCase.because} — the gate may be ` +
        `failing for an unrelated reason\n${output.replace(/^/gm, "    ")}`);
      continue;
    }
    if (testCase.mustNotContain !== undefined && output.includes(testCase.mustNotContain)) {
      failures++;
      console.error(
        `✗ ${testCase.name}\n    output must not contain "${testCase.mustNotContain}"\n` +
        `${output.replace(/^/gm, "    ")}`);
      continue;
    }
    console.log(`✓ ${testCase.name}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (failures > 0) {
  console.error(`\n✗ ${failures} guide-command gate self-test(s) failed`);
  process.exit(1);
}
console.log(`\n✓ ${CASES.length} guide-command gate self-test(s) passed`);