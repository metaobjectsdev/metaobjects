#!/usr/bin/env node
// Tests for scripts/check-export-surface.mjs: what counts as the upgrade list, and what counts as
// naming a removal in it. The listers are exercised by the check itself, in each port's lane.
//
//   node scripts/test-check-export-surface.mjs
import { compareSurface, entrySpellings, readAllowlist, upgradeBullets } from "./check-export-surface.mjs";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

let fails = 0;
const check = (cond, label) => (cond ? console.log(`ok:   ${label}`) : (console.error(`FAIL: ${label}`), fails++));
const unnamedOf = (r) => r.unnamed.map((u) => (u.name === undefined ? u.entry : `${u.entry}:${u.name}`));

const LOG = [
  "# Changelog", "", "## [Unreleased]", "", "## [1.3.0] — unreleased", "",
  "### Upgrading from 1.2.0", "",
  "- **`formatTs` is removed.** Write through `TsWriter`.",
  "  - nested: `@metaobjectsdev/ai-runtime` is no longer published.",
  "- **Java: `SpringRecordBuilder` changes.** Call `SpringRecordBuilder.write` for `members`.",
  "- Prose that mentions joinCode without a code span.",
  "", "### Changed", "",
  "- `renderListFn` is renamed (under Changed only, so not in the upgrade list).",
  "", "## [1.2.3] — 2026-11-15", "", "### Upgrading", "", "- `oldHistoryName` was removed long ago.", "",
].join("\n");

// ── upgradeBullets ──────────────────────────────────────────────────────────────────
const bullets = upgradeBullets(LOG, "1.2.3");
check(bullets.length === 3, "one bullet per top-level item of the Upgrading subsection, nested lines kept with their parent");
check(bullets.some((b) => b.includes("ai-runtime") && b.includes("formatTs")), "a nested line belongs to the bullet above it");
check(!bullets.some((b) => b.includes("renderListFn")), "a subsection other than Upgrading is not the upgrade list");
check(!bullets.some((b) => b.includes("oldHistoryName")), "the baseline release's own section and below are history");
const withFragment = upgradeBullets(LOG, "1.2.3", [
  { name: "x.md", text: "- **A change.** `notAnUpgradeName` here.\n\n  Upgrading: replace `fragmentName` with `other`.\n" },
]);
check(withFragment.some((b) => b.includes("fragmentName")) && !withFragment.some((b) => b.includes("notAnUpgradeName")),
  "a fragment contributes its Upgrading: paragraph, not the rest of its entry");
let threw = false;
try { upgradeBullets(LOG, "9.9.9"); } catch { threw = true; }
check(threw, "a baseline release the CHANGELOG does not record is an error, not an empty list");

// ── compareSurface: TypeScript ──────────────────────────────────────────────────────
const tsBase = { entries: {
  "@metaobjectsdev/codegen-ts": ["TsWriter", "formatTs", "joinCode", "renderListFn"],
  "@metaobjectsdev/ai-runtime": ["callLlm"],
  "@metaobjectsdev/ai-runtime/otel": ["otelSink"],
  "@metaobjectsdev/docs-site": ["generateSite"],
} };
const tsLive = { entries: { "@metaobjectsdev/codegen-ts": ["TsWriter"] } };
let r = compareSurface("ts", tsBase, tsLive, bullets);
check(JSON.stringify(unnamedOf(r)) === JSON.stringify([
  "@metaobjectsdev/docs-site", "@metaobjectsdev/codegen-ts:joinCode", "@metaobjectsdev/codegen-ts:renderListFn",
]), `only the unnamed removals are reported (got ${JSON.stringify(unnamedOf(r))})`);
check(!unnamedOf(r).includes("@metaobjectsdev/codegen-ts:formatTs"), "a name in a code span in the upgrade list passes");
check(!unnamedOf(r).includes("@metaobjectsdev/ai-runtime/otel"), "an entry inside a removed entry is covered by the outer one");
check(unnamedOf(r).includes("@metaobjectsdev/codegen-ts:joinCode"), "a name in prose outside a code span does not count");
check(r.removed === 5, "removals are counted once each (two entries collapse into one)");

// ── compareSurface: an enclosing entry that still exists names nothing ───────────────
const pyBullets = ["- `metaobjects.apidocs.naming` stays, and `apidocs.paths` moved."];
r = compareSurface("python",
  { entries: { "metaobjects.apidocs": ["x"], "metaobjects.apidocs.builder": ["b"], "metaobjects.apidocs.paths": ["p"] } },
  { entries: { "metaobjects.apidocs": ["x"] } }, pyBullets);
check(JSON.stringify(unnamedOf(r)) === JSON.stringify(["metaobjects.apidocs.builder"]),
  "a surviving parent named in the list does not name a removed child; a two-segment trailing part does");
check(entrySpellings("python", "metaobjects.apidocs.paths").includes("apidocs.paths")
  && !entrySpellings("python", "metaobjects.apidocs.paths").includes("paths"), "a lone module segment is not a spelling");

// ── compareSurface: JVM members need their type in the same bullet ───────────────────
const jvmBase = { entries: { "com.metaobjects.SpringRecordBuilder": ["members", "of"], "com.metaobjects.Other": ["members"], "com.metaobjects.Gone": ["x"] } };
const jvmLive = { entries: { "com.metaobjects.SpringRecordBuilder": [], "com.metaobjects.Other": [] } };
r = compareSurface("jvm", jvmBase, jvmLive, bullets);
check(!unnamedOf(r).includes("com.metaobjects.SpringRecordBuilder:members"), "a member named in the bullet that names its type passes");
check(unnamedOf(r).includes("com.metaobjects.Other:members"), "the same member name under another type's bullet does not");
check(unnamedOf(r).includes("com.metaobjects.SpringRecordBuilder:of"), "a member no bullet names fails");
check(unnamedOf(r).includes("com.metaobjects.Gone"), "a removed type no bullet names fails");
r = compareSurface("jvm", jvmBase, jvmLive, ["- `Gone` is removed; use `SpringRecordBuilder`."]);
check(!unnamedOf(r).includes("com.metaobjects.Gone"), "a removed JVM type is named by its simple name");

// ── allowlist and unlisted entries ──────────────────────────────────────────────────
r = compareSurface("ts", tsBase, tsLive, bullets, [
  { port: "ts", entry: "@metaobjectsdev/docs-site", reason: "never public: an internal entry exported by mistake" },
  { port: "ts", entry: "@metaobjectsdev/codegen-ts", name: "nothingRemoved", reason: "a row that matches no removal at all" },
  { port: "python", entry: "@metaobjectsdev/codegen-ts", name: "joinCode", reason: "another port's row does not apply here" },
]);
check(!unnamedOf(r).includes("@metaobjectsdev/docs-site"), "an allowlisted removal passes");
check(unnamedOf(r).includes("@metaobjectsdev/codegen-ts:joinCode"), "an allowlist row for another port does not apply");
check(r.staleAllow.length === 1 && r.staleAllow[0].name === "nothingRemoved", "an allowlist row that matches no removal is reported");
r = compareSurface("ts", tsBase, { entries: {}, unimportable: { "@metaobjectsdev/codegen-ts": "Cannot find module" } }, bullets);
check(r.unlisted.includes("@metaobjectsdev/codegen-ts") && !unnamedOf(r).includes("@metaobjectsdev/codegen-ts"),
  "an entry that could not be listed is reported as unlisted, not as removed");

const dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "export-surface-"));
try {
  const f = join(dir, "allow.json");
  writeFileSync(f, JSON.stringify([{ port: "ts", entry: "x", reason: "short" }]));
  threw = false;
  try { readAllowlist(f); } catch { threw = true; }
  check(threw, "an allowlist row without a written reason is refused");
  check(readAllowlist(join(dir, "missing.json")).length === 0, "a missing allowlist is empty");
} finally {
  rmSync(dir, { recursive: true, force: true });
}

if (fails) { console.error(`\n${fails} failed`); process.exit(1); }
console.log("\nall passed");
