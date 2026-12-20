// Write the blocks the MetaObjects skills share from one source (`agent-context/shared/`): the
// capability list joined with the generator and type registries, the requirement rules, and the
// per-port command tables. Each target page carries `<!-- shared:start NAME -->` markers; only the
// text between them is written.
//
//   bun scripts/build-agent-context-shared.ts           write the blocks (only files whose bytes changed)
//   bun scripts/build-agent-context-shared.ts --check   exit 1, naming each file, when one is stale,
//                                                       or when hand-written text states a port status
//                                                       or presents a non-live ledger promise as shipped
//
// Every capability row names the requirements-ledger nodes it covers (metaobjects/meta.requirements.yaml,
// read through the strict loader); src/agent-context/ledger-link.ts holds the checks on that link.
//
// The drift test (`test/agent-context/capabilities.test.ts`) runs the same comparison in memory.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { buildAgentContextShared } from "../src/agent-context/capabilities.js";
import { CLAIM_ALLOWLIST_FILE, lintClaims } from "../src/agent-context/claim-lint.js";
import { checkGuidanceIntegrity, GUIDANCE_ALLOWLIST_FILE } from "../src/agent-context/guidance-integrity.js";
import { type Ledger, loadLedger } from "../src/agent-context/ledger-link.js";

const REPO_ROOT = join(import.meta.dir, "../../../../..");
const CONTENT_ROOT = join(REPO_ROOT, "agent-context");
/** MetaObjects' own requirements ledger. */
const LEDGER_DIR = join(REPO_ROOT, "metaobjects");

let want: Map<string, string>;
let ledger: Ledger;
try {
  ledger = await loadLedger(LEDGER_DIR);
  want = buildAgentContextShared(REPO_ROOT, ledger);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
const stale = [...want].filter(([p, c]) => {
  const abs = join(CONTENT_ROOT, p);
  return !existsSync(abs) || readFileSync(abs, "utf8") !== c;
}).map(([p]) => p);

if (process.argv.includes("--check")) {
  const version = (JSON.parse(readFileSync(join(REPO_ROOT, "server/typescript/packages/cli/package.json"), "utf8")) as { version: string }).version;
  const { findings, unusedAllowed } = lintClaims(REPO_ROOT, version, ledger);
  for (const f of findings) console.error(`${f.kind}: ${f.file}\n  ${f.text.slice(0, 240)}`);
  for (const a of unusedAllowed) console.error(`unused entry in agent-context/${CLAIM_ALLOWLIST_FILE}: ${a.file}\n  ${a.text.slice(0, 240)}`);
  if (findings.length > 0) {
    console.error(
      "Move the port status into agent-context/shared/capabilities.yaml, or add the block to " +
        `agent-context/${CLAIM_ALLOWLIST_FILE} with a reason.`,
    );
  }
  const integrity = checkGuidanceIntegrity(REPO_ROOT);
  for (const f of integrity.findings) console.error(`${f.kind}: ${f.file}\n  ${f.text.slice(0, 240)}`);
  for (const a of integrity.unusedAllowed) console.error(`unused entry in agent-context/${GUIDANCE_ALLOWLIST_FILE}: ${a.file}\n  ${a.text.slice(0, 240)}`);
  if (integrity.findings.some((f) => f.kind === "forbidden-hand-write")) {
    console.error(
      "Replace hand-write route/auth guidance with declared operations (`operation.command` / `operation.query` + `@permission`), " +
        `or add a true negative to agent-context/${GUIDANCE_ALLOWLIST_FILE} with a reason.`,
    );
  }
  const failed =
    findings.length > 0 ||
    unusedAllowed.length > 0 ||
    integrity.findings.length > 0 ||
    integrity.unusedAllowed.length > 0;
  if (stale.length === 0 && !failed) {
    console.log(`agent-context shared blocks are current (${want.size} files)`);
    process.exit(0);
  }
  for (const p of stale) console.error(`stale: agent-context/${p}`);
  if (stale.length > 0) console.error("Run: bun server/typescript/packages/sdk/scripts/build-agent-context-shared.ts");
  process.exit(1);
}

for (const p of stale) {
  const abs = join(CONTENT_ROOT, p);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, want.get(p)!);
}
console.log(`agent-context shared blocks: ${stale.length} written, ${want.size} files`);
