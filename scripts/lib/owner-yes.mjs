// The owner's yes to a release: one argument that names the exact version.
//
// Nothing goes public without it. Only the owner gives it; whoever runs the release passes it on
// as typed, once, to `scripts/publish-release.mjs`, and that script hands it to every command and
// workflow that makes something public. Each of them compares it with the version it is about to
// publish, and refuses before its first request when it is missing or names anything else.
//
// The yes always names the RELEASE version (npm's). Maven Central's own number (`8.5.0` for
// `1.5.0`) and PyPI's spelling of a candidate (`1.5.0rc1`) are derived, never typed.

import { mavenVersion } from "../maven-coordinate.mjs";

export const YES_FLAG = "--owner-yes";

/** The value after `--owner-yes`, or undefined. @param {readonly string[]} argv @returns {string | undefined} */
export function ownerYes(argv) {
  const at = argv.indexOf(YES_FLAG);
  const value = at === -1 ? argv.find((a) => a.startsWith(`${YES_FLAG}=`))?.slice(YES_FLAG.length + 1) : argv[at + 1];
  return value === undefined || value === "" || value.startsWith("--") ? undefined : value;
}

/**
 * Why `target` may not be made public, or `null` when the yes names exactly it.
 * @param {string | undefined} yes what was passed as the owner's yes
 * @param {string} target what is about to go public, as the yes has to name it
 * @returns {string | null}
 */
export function ownerYesRefusal(yes, target) {
  if (yes === target) return null;
  return `${yes ? `the owner's yes names ${yes}, not ${target}` : `${target} has no yes from the owner`}. Nothing was published.\n` +
    `  Only the owner gives it. With their yes to ${target}, pass: ${YES_FLAG} ${target}`;
}

/**
 * The version `port` publishes for the release `version`.
 * @param {string} port a key of `PORTS` in scripts/check-release-tag.mjs
 * @param {string} version the release version, as npm spells it
 */
export function portVersion(port, version) {
  if (port === "java") return mavenVersion(version);
  return port === "python" ? version.replace(/-rc\.(\d+)$/, "rc$1") : version;
}
