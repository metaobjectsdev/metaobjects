#!/usr/bin/env node
// Tests for scripts/npm-dist-tag.mjs — the local replacement for the deleted
// npm-dist-tag.yml workflow. The registry-touching loop is exercised by hand (it needs a
// login); what is pinned here is the argument grammar, so a malformed invocation fails
// before any package is touched.
//
//   node scripts/test-npm-dist-tag.mjs

import { parseArgs } from "./npm-dist-tag.mjs";

let fails = 0;
const check = (cond, label) => (cond ? console.log(`ok:   ${label}`) : (console.error(`FAIL: ${label}`), fails++));
const throws = (argv, fragment) => {
  try {
    parseArgs(argv);
    return false;
  } catch (e) {
    return String(e.message ?? e).includes(fragment);
  }
};

const ls = parseArgs([]);
check(ls.action === "ls" && ls.version === null && ls.tag === "", "no arguments is `ls` — the default reports and writes nothing");
check(parseArgs(["ls"]).action === "ls", "`ls` is accepted explicitly");
check(throws(["ls", "extra"], "no arguments"), "`ls` takes no arguments");

const add = parseArgs(["add", "1.4.0"]);
check(add.action === "add" && add.version === "1.4.0" && add.tag === "next", "`add <version>` defaults the tag to `next`");
check(parseArgs(["add", "1.4.0", "beta"]).tag === "beta", "`add <version> <tag>` takes the tag");
check(throws(["add"], "needs the version"), "`add` without a version is refused");
check(throws(["add", "1.4.0", "beta", "extra"], "<version> [tag]"), "`add` refuses extra arguments");

const rm = parseArgs(["rm", "next"]);
check(rm.action === "rm" && rm.tag === "next" && rm.version === null, "`rm <tag>` removes the named tag");
check(throws(["rm"], "needs the tag"), "`rm` without a tag is refused");
check(throws(["rm", "next", "extra"], "<tag>"), "`rm` refuses extra arguments");

check(throws(["publish"], "unknown action"), "an unknown action is refused");

if (fails > 0) {
  console.error(`\n${fails} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");