#!/usr/bin/env bun
/**
 * Gate — every command block in a public guide pastes into a shell whole.
 *
 * A `# comment` inside a bash fence is prose to a reader and a failed line to the
 * shell: zsh ships interactive_comments OFF, so a pasted `# …` line is
 * `zsh: command not found: #`, and `cmd   # note` hands zsh a `#` word it cannot
 * parse. PR #1018 cleaned the README and the six port guides by hand; this gate is
 * what stops docs/ regrowing the shape — the same contract gate_doc_examples holds
 * for metadata examples, one layer over.
 *
 * What is read: `README.md`, every `.md` under `docs/` (not `docs/superpowers/`,
 * not a changelog, not the `docs/RELEASING*` pages — maintainer runbooks, not public
 * guides), the registry READMEs in PACKAGE_READMES and each example folder's README,
 * in fences marked bash, sh, shell, zsh or console — including a blockquoted
 * fence, whose `>` is markdown and whose rendered block is what gets
 * copied. A finding is (a) a line that starts with `#`, or (b) a `#` preceded by
 * whitespace. NOT comments: a `#` inside quotes, inside `${…}` (`${x#y}`,
 * `${#arr[@]}`), `$#`, or inside a here-document body — and a URL fragment is
 * mid-token, so the whitespace rule already passes it. A block whose first line is
 * `#!` is a script file shown whole, not something to paste, so it is skipped (and
 * counted, so the skip stays visible).
 *
 * scripts/ has no shell-aware helper to reuse (check-doc-examples.ts walks fences
 * for json/yaml only), so the scan is local; the root-argument override, the
 * missing-root-is-a-broken-gate posture, and the finding report follow it, which is
 * also how this file's own test points it at fixtures.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

const REPO_ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");

/** The READMEs a new user meets on a package registry. */
const PACKAGE_READMES = [
  "server/typescript/README.md",
  "server/typescript/packages/cli/README.md",
  "server/typescript/packages/runtime-ts/README.md",
  "server/java/README.md",
  "server/java/codegen-kotlin/README.md",
  "server/python/README.md",
  "server/rust/metaobjects-cli/README.md",
];
const EXAMPLE_READMES = readdirSync(join(REPO_ROOT, "examples"))
  .map((name) => `examples/${name}/README.md`)
  .filter((path) => existsSync(join(REPO_ROOT, path)));
/** The public guides: the root README, every docs page that is not a plan, a log, or a
 * maintainer release runbook, and the package and example READMEs. */
const SCAN_ROOTS = ["README.md", "docs", ...PACKAGE_READMES, ...EXAMPLE_READMES];
const SKIP_PREFIXES = ["docs/superpowers/", "docs/RELEASING"];
const isChangelog = (p: string) => /(^|\/)changelog[^/]*$/i.test(p);

/** Any fence line: blockquote markers are markdown, not shell. */
const FENCE = /^\s*(?:>\s?)*(`{3,}|~{3,})(.*)$/;
const SHELL_LANG = /^(bash|sh|shell|zsh|console)$/;
/** Strip blockquote markers so a `>`-quoted block is scanned as what it renders to. */
const stripQuote = (s: string) => s.replace(/^\s*(?:>\s?)+/, "");
/** A here-document opener: `<<EOF`, `<<'EOF'`, `<<"EOF"`, `<<-EOF`. */
const HEREDOC = /^<<-?\s*(?:(['"])([A-Za-z_]\w*)\1|([A-Za-z_]\w*))/;

interface BlockLine { readonly n: number; readonly text: string; }
interface Finding { readonly file: string; readonly line: number; readonly text: string; }

type Quote = "'" | '"' | undefined;

/**
 * One shell line: does it hold a COMMENT `#`, does it OPEN a here-document, and which
 * quote does it leave open for the next line?
 *
 * The walk skips quoted spans (a `#` there is literal text), `${…}` expansions
 * (a `#` there is `${x#y}` surgery), and `$#` (the positional count). A `#` counts
 * only at the line start or after whitespace, so a URL fragment (`…/page#anchor`)
 * and any mid-token `#` pass. `<<` is only a here-document opener outside quotes and
 * `((…))` arithmetic, and `<<<` is a here-string, so none of those swallows the rest
 * of the block. Nothing after a comment `#` is read: an apostrophe there opens nothing.
 */
function scanLine(line: string, quote: Quote): { comment: boolean; heredoc: string | undefined; quote: Quote } {
  let brace = 0;
  let paren = 0;
  let comment = false;
  let heredoc: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote !== undefined) {
      if (c === "\\" && quote === '"') { i++; continue; }
      if (c === quote) quote = undefined;
      continue;
    }
    if (c === "\\") { i++; continue; }
    if (c === "'" || c === '"') { quote = c; continue; }
    if (brace > 0) {
      if (c === "{") brace++;
      else if (c === "}") brace--;
      continue;
    }
    if (c === "$" && line[i + 1] === "{") { brace = 1; i++; continue; }
    if (c === "#" && line[i - 1] !== "$" && (i === 0 || /\s/.test(line[i - 1]!))) { comment = true; break; }
    if (paren > 0) {
      if (c === "(") paren++;
      else if (c === ")") paren--;
      continue;
    }
    if (c === "(" && line[i + 1] === "(") { paren = 2; i++; continue; }
    if (line.startsWith("<<<", i)) { i += 2; continue; }
    if (c === "<" && line[i + 1] === "<" && heredoc === undefined) {
      const m = HEREDOC.exec(line.slice(i));
      if (m) heredoc = m[2] ?? m[3];
    }
  }
  return { comment, heredoc, quote };
}

/** A block whose first non-blank line is `#!` is a script file shown whole, not paste-able commands. */
function isScriptBlock(body: readonly BlockLine[]): boolean {
  const first = body.find((l) => l.text.trim() !== "");
  return first !== undefined && first.text.trimStart().startsWith("#!");
}

/** The comment-holding line numbers (1-based file lines) of one shell fence body. */
function commentLines(body: readonly BlockLine[]): readonly number[] {
  const hits: number[] = [];
  let heredoc: string | undefined;
  let quote: Quote;
  for (const l of body) {
    const text = stripQuote(l.text);
    if (heredoc !== undefined) {
      if (text.trim() === heredoc) heredoc = undefined;
      continue;
    }
    const scan = scanLine(text.trim(), quote);
    quote = scan.quote;
    if (scan.comment) hits.push(l.n);
    if (scan.heredoc !== undefined) heredoc = scan.heredoc;
  }
  return hits;
}

/** Every fence in a file, with the shell ones separated out. */
function shellBlocks(lines: readonly string[]): { body: BlockLine[] }[] {
  const blocks: { body: BlockLine[] }[] = [];
  let open: { marker: string; shell: boolean; body: BlockLine[] } | undefined;
  for (let i = 0; i < lines.length; i++) {
    const fence = FENCE.exec(lines[i]!);
    if (open === undefined) {
      if (fence) open = { marker: fence[1]!, shell: SHELL_LANG.test(fence[2]!.trim().split(/\s+/)[0] ?? ""), body: [] };
      continue;
    }
    // A closing fence repeats the opener's character at least as many times and has
    // no info string; any other fence line is content.
    if (fence && fence[1]!.startsWith(open.marker) && fence[2]!.trim() === "") {
      if (open.shell) blocks.push({ body: open.body });
      open = undefined;
      continue;
    }
    open.body.push({ n: i + 1, text: lines[i]! });
  }
  // CommonMark runs an unclosed fence to the end of the document.
  if (open?.shell) blocks.push({ body: open.body });
  return blocks;
}

function documentFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) documentFiles(full, out);
    else if (entry.endsWith(".md")) out.push(full);
  }
  return out;
}

async function main(): Promise<void> {
  // Roots may be overridden on the command line so this gate's own test can point
  // it at fixtures — the same contract check-doc-examples.ts offers.
  const argRoots = process.argv.slice(2).filter((a) => !a.startsWith("-"));
  const roots = argRoots.length > 0 ? argRoots : SCAN_ROOTS;

  const findings: Finding[] = [];
  let blocks = 0;
  let scripts = 0;
  let files = 0;
  for (const root of roots) {
    const dir = isAbsolute(root) ? root : join(REPO_ROOT, root);
    // A missing root is a BROKEN GATE, never an empty one (check-doc-examples.ts).
    let st;
    try { st = statSync(dir); } catch {
      console.error(`\n✗ scan root not found: ${root}\n  A guide root this gate cannot read is a\n  broken gate, not an empty one. Fix SCAN_ROOTS or pass the roots you meant.`);
      process.exit(1);
    }
    const filesHere = st.isFile() ? [dir] : documentFiles(dir);
    for (const file of filesHere) {
      const rel = relative(REPO_ROOT, file);
      if (SKIP_PREFIXES.some((p) => rel.startsWith(p)) || isChangelog(rel)) continue;
      files++;
      const lines = readFileSync(file, "utf8").split("\n");
      for (const block of shellBlocks(lines)) {
        if (isScriptBlock(block.body)) { scripts++; continue; }
        blocks++;
        for (const n of commentLines(block.body)) findings.push({ file: rel, line: n, text: lines[n - 1]!.trim() });
      }
    }
  }

  if (findings.length > 0) {
    console.error(`✗ ${findings.length} commented line(s) in guide command blocks — pasted into zsh they fail:\n`);
    for (const f of findings) console.error(`  ${f.file}:${f.line}\n    ${f.text}`);
    console.error(
      "\nA `#` line inside a bash/sh/shell/zsh/console fence is prose to a reader and an error\n" +
      "to zsh (interactive_comments is off by default). Move a useful sentence into the prose\n" +
      "above the block — splitting the block when several commands each carry one — and drop a\n" +
      "comment that only repeats the command. PR #1018 did exactly this for the README and the\n" +
      "port guides. Never change the command, its order, or an output example.");
    process.exit(1);
  }

  console.log(`✓ ${blocks} command block(s) across ${files} guide file(s) paste into bash/zsh clean` +
    (scripts > 0 ? ` (${scripts} script-file block(s) skipped)` : ""));
}

await main();