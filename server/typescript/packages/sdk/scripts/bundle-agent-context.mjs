import { cpSync, rmSync, existsSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Paths under the monorepo agent-context/ that the bundle leaves out, because the bundle is what
 * the npm package ships and an installed project never reads them:
 * - evals/ is the test harness for the skills (trigger cases, the skill A/B).
 * - shared/capabilities.yaml, shared/claim-allowlist.yaml and shared/guidance-allowlist.yaml are
 *   the inputs of scripts/build-agent-context-shared.ts, and the answers file the pull request's
 *   last job reads (scripts/port-answers.mjs), which run in this repository only. What
 *   an install reads is its output: shared/generated/capabilities.json and the blocks it writes into
 *   the skills.
 */
export const BUNDLE_EXCLUDED = ["evals", "shared/capabilities.yaml", "shared/claim-allowlist.yaml", "shared/guidance-allowlist.yaml", "shared/generated/port-answers.json"];

function bundle() {
  // scripts/ → package root → walk up to the monorepo agent-context/
  const pkgDir = join(dirname(fileURLToPath(import.meta.url)), "..");
  let dir = pkgDir, src = "";
  for (let i = 0; i < 8; i++) {
    const cand = join(dir, "agent-context", "skills", "metaobjects-authoring", "SKILL.md");
    if (existsSync(cand) && dir !== pkgDir) { src = join(dir, "agent-context"); break; }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  if (!src) { console.error("monorepo agent-context/ not found to bundle"); process.exit(1); }
  const dest = join(pkgDir, "agent-context");
  rmSync(dest, { recursive: true, force: true });
  const excluded = new Set(BUNDLE_EXCLUDED);
  cpSync(src, dest, { recursive: true, filter: (from) => !excluded.has(relative(src, from).split(sep).join("/")) });
  console.log("bundled agent-context →", dest);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) bundle();
