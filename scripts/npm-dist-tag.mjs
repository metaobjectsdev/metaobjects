#!/usr/bin/env node
// Repoint (or report on) an npm dist-tag across the whole lockstep set, from a machine with
// an npm login. The local replacement for the deleted .github/workflows/npm-dist-tag.yml:
// with staged publishing no token is needed to publish, and a dist-tag write is exactly the
// kind of action that should carry the owner's own 2FA session instead of a stored secret.
//
//   node scripts/npm-dist-tag.mjs ls                    # report only — the default, no writes
//   node scripts/npm-dist-tag.mjs add <version> [tag]   # repoint `tag` (default `next`) at <version>
//   node scripts/npm-dist-tag.mjs rm <tag>              # remove `tag` (may be refused — see below)
//
// The set and its order come from scripts/publish-set.mjs — the single source of truth for
// WHICH packages a release touches (never a list maintained here).
//
// WHY `rm` MAY BE REFUSED — measured, not assumed. Since npm's 2026-07-31 restriction a
// bypass-2FA token may still publish but may not change package access, and deleting a
// dist-tag is package access: every credential this project held got `403 Forbidden -
// DELETE .../dist-tags/<tag>` (2026-09-10). This script authenticates as the logged-in
// owner, which may not be refused — but if `rm` 403s, the working remedy is to REPOINT the
// tag at the current release with `add`, which removes the harm (a prerelease install path)
// and leaves the tag existing alongside an identical release tag.
//
// Auth is the local npm login (`npm whoami` is checked once, before any package is touched,
// so a dead session fails once with a clear message instead of per package).

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { publishSet } from "./publish-set.mjs";

/** @typedef {"ls" | "add" | "rm"} Action */

/**
 * The operation to run, validated. Pure, so the tests drive it without a registry.
 *
 * @param {readonly string[]} argv the arguments after the script name
 * @returns {{ action: Action, version: string | null, tag: string }}
 */
export function parseArgs(argv) {
  const [action = "ls", ...rest] = argv;
  if (action === "ls") {
    if (rest.length > 0) throw new Error(`'ls' takes no arguments (got: ${rest.join(" ")})`);
    return { action: "ls", version: null, tag: "" };
  }
  if (action === "add") {
    const [version, tag = "next", ...extra] = rest;
    if (version === undefined) throw new Error("'add' needs the version to point the tag at: npm-dist-tag.mjs add <version> [tag]");
    if (extra.length > 0) throw new Error(`'add' takes <version> [tag] (got: ${rest.join(" ")})`);
    return { action: "add", version, tag };
  }
  if (action === "rm") {
    const [tag, ...extra] = rest;
    if (tag === undefined) throw new Error("'rm' needs the tag to remove: npm-dist-tag.mjs rm <tag>");
    if (extra.length > 0) throw new Error(`'rm' takes <tag> (got: ${rest.join(" ")})`);
    return { action: "rm", version: null, tag };
  }
  throw new Error(`unknown action '${action}' (expected ls, add or rm)`);
}

/**
 * @param {string} name @param {string} tag
 * @returns {boolean} whether the package currently carries `tag`
 */
function hasTag(name, tag) {
  let listing;
  try {
    listing = execFileSync("npm", ["dist-tag", "ls", name], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch {
    return false; // an unreachable package carries no tag; the write below reports the real error
  }
  return listing.split("\n").some((l) => l.startsWith(`${tag}:`));
}

/**
 * @param {{ action: Action, version: string | null, tag: string }} plan
 * @returns {number} the process exit code: 0 when every package took the action
 */
function run(plan) {
  const { set } = publishSet();
  // Fail on the session, once, before touching any package — otherwise an auth problem
  // arrives as one identical error per package and reads like a registry-side refusal.
  try {
    const who = execFileSync("npm", ["whoami"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    console.log(`npm session: ${who}`);
  } catch {
    console.error("✗ npm is not logged in (`npm whoami` failed) — run `npm login` first.");
    return 1;
  }

  let failures = 0;
  for (const { pkg } of set) {
    const name = pkg.name;
    try {
      if (plan.action === "ls") {
        const listing = execFileSync("npm", ["dist-tag", "ls", name], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
        console.log(`${name.padEnd(42)} ${listing.split("\n").filter(Boolean).join("  ")}`);
      } else if (plan.action === "add") {
        execFileSync("npm", ["dist-tag", "add", `${name}@${plan.version}`, plan.tag], { stdio: "inherit" });
        console.log(`  ✓ ${name} — '${plan.tag}' -> ${plan.version}`);
      } else {
        // A tag that is already absent is the desired end state, not a failure.
        if (hasTag(name, plan.tag)) {
          execFileSync("npm", ["dist-tag", "rm", name, plan.tag], { stdio: "inherit" });
          console.log(`  ✓ ${name} — removed '${plan.tag}'`);
        } else {
          console.log(`  · ${name} — no '${plan.tag}' tag, nothing to do`);
        }
      }
    } catch (e) {
      console.error(`  ✗ ${name}: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
      failures++;
    }
  }

  if (failures > 0 && plan.action === "rm") {
    console.error(`\n${failures} package(s) refused. A 403 on DELETE is npm's 2026-07-31 restriction on\n` +
      "package access. The remedy that works is to repoint the tag at the current release:\n" +
      `  node scripts/npm-dist-tag.mjs add <version> ${plan.tag}`);
  }
  return failures === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = run(parseArgs(process.argv.slice(2)));
  } catch (e) {
    console.error(`✗ ${e instanceof Error ? e.message : String(e)}`);
    console.error("usage: npm-dist-tag.mjs ls | add <version> [tag] | rm <tag>");
    process.exitCode = 2;
  }
}