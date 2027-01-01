// How a cut gets its npm packages published, and what the operator runs next.
//
// `workflow` (the default): `bun run release <version>` stops after the pushed release commit, and
// .github/workflows/publish-npm.yml publishes that commit with npm trusted publishing, started by
// scripts/publish-release.mjs with the rest of the release.
// `stage` (`--stage`, the fallback): the script uploads with `npm stage publish` from the
// workstation and the owner approves each package with 2FA.
//
// One version uses one route. Tests: scripts/test-npm-route.mjs.

import { YES_FLAG } from "./owner-yes.mjs";

export const NPM_WORKFLOW = "publish-npm.yml";
export const STAGE_FLAG = "--stage";

/** @param {readonly string[]} argv @returns {"workflow" | "stage"} */
export const npmRoute = (argv) => (argv.includes(STAGE_FLAG) ? "stage" : "workflow");

/**
 * What is printed after the release commit is on origin. A final version goes out with the whole
 * release, in one command; a committed candidate is npm's alone.
 *
 * @param {{ version: string, branch: string, sha: string }} cut
 */
export function workflowNextSteps({ version, branch, sha }) {
  const start = `gh workflow run ${NPM_WORKFLOW} --ref ${branch}`;
  const head = [`${version} is committed and pushed as ${sha}. Nothing is on npm yet.`, ""];
  const yes = `${YES_FLAG} ${version}`;
  if (!version.includes("-")) {
    return [...head,
      "1. Commit and push the rest of the release: the versions of PyPI, NuGet and Maven Central,",
      "   `bun run site:payload`, and the guides (docs/RELEASING.md).",
      "2. Ask every gate; this publishes nothing:",
      `     bun scripts/finish-release.mjs ${version} --check`,
      `3. With the owner's yes to ${version}, publish (IRREVERSIBLE). This is the last command:`,
      `     node scripts/publish-release.mjs ${version} ${yes}`,
      `   Merge nothing to ${branch} until it is done. If it stops, correct what it names and run it again.`,
      `   Never use ${STAGE_FLAG} for a version it has started to publish.`,
    ].join("\n");
  }
  return [...head,
    "1. Rehearse (builds, packs and checks; publishes nothing), and read the log:",
    `     ${start} -f dry_run=true`,
    `2. With the owner's yes to ${version}, publish (IRREVERSIBLE):`,
    `     ${start} -f dry_run=false -f owner_yes=${version}`,
    `   Both runs must show commit ${sha.slice(0, 9)}. Merge nothing to ${branch} until npm is live.`,
    "3. When every package is live, publish the crates it has and test the install:",
    `     bun run release ${version} --finalize ${yes}`,
  ].join("\n");
}
