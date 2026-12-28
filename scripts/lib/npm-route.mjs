// How a cut gets its npm packages published, and what the operator runs next.
//
// `workflow` (the default): `bun run release <version>` stops after the pushed release commit, and
// .github/workflows/publish-npm.yml publishes that commit with npm trusted publishing.
// `stage` (`--stage`, the fallback): the script uploads with `npm stage publish` from the
// workstation and the owner approves each package with 2FA.
//
// One version uses one route. Tests: scripts/test-npm-route.mjs.

export const NPM_WORKFLOW = "publish-npm.yml";
export const STAGE_FLAG = "--stage";

/** @param {readonly string[]} argv @returns {"workflow" | "stage"} */
export const npmRoute = (argv) => (argv.includes(STAGE_FLAG) ? "stage" : "workflow");

/**
 * What is printed after the release commit is on origin. A workflow is started on a branch, not on
 * a commit, so the text names the commit the run must show.
 *
 * @param {{ version: string, branch: string, sha: string }} cut
 */
export function workflowNextSteps({ version, branch, sha }) {
  const start = `gh workflow run ${NPM_WORKFLOW} --ref ${branch}`;
  return [
    `${version} is committed and pushed as ${sha}. Nothing is on npm yet.`,
    "",
    "1. Rehearse (builds, packs and checks; publishes nothing), and read the log:",
    `     ${start} -f dry_run=true`,
    "2. Publish (IRREVERSIBLE):",
    `     ${start} -f dry_run=false`,
    `   Both runs must show commit ${sha.slice(0, 9)}. Merge nothing to ${branch} until npm is live.`,
    "   If the publish stops part way, use GitHub's \"Re-run failed jobs\": it skips what is live.",
    `   Never use ${STAGE_FLAG} for a version this workflow has started to publish.`,
    "3. When every package is live, finish this cut:",
    `     bun run release ${version} --finalize`,
  ].join("\n");
}
