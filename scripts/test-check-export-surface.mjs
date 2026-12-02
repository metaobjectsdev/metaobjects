#!/usr/bin/env node
// Tests for scripts/check-export-surface.mjs: what counts as the upgrade list, and what counts as
// naming a removal in it. The listers are exercised by the check itself, in each port's lane.
//
//   node scripts/test-check-export-surface.mjs
import { compareSurface, entrySpellings, upgradeBullets } from "./check-export-surface.mjs";

let fails = 0;
const check = (cond, label) => (cond ? console.log(`ok:   ${label}`) : (console.error(`FAIL: ${label}`), fails++));
const unnamedOf = (r) => r.unnamed.map((u) => (u.name === undefined ? u.entry : `${u.entry}:${u.name}`));

const LOG = [
  "# Changelog", "", "## [Unreleased]", "", "## [1.3.0] — unreleased", "",
  "### Upgrading from 1.2.0", "",
  "- **`formatTs` is removed from `@metaobjectsdev/codegen-ts`.** Write through `TsWriter`.",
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

// ── compareSurface: a member needs its entry in the same bullet, and fences name nothing ──
const fenced = upgradeBullets([
  "## [Unreleased]", "", "### Upgrading from 1.3.0", "",
  "- **`@metaobjectsdev/codegen-ts` generators are owned.** Copy them, then call the copy:",
  "  ```ts",
  "  import { entityFile } from \"./codegen/generators/entity\";",
  "  import { generateSite } from \"@metaobjectsdev/docs-site\";",
  "  entityFile()",
  "  ```",
  "", "## [1.3.0] — 2026-11-20", "",
].join("\n"), "1.3.0");
r = compareSurface("ts",
  { entries: { "@metaobjectsdev/codegen-ts": ["entityFile", "TsWriter"], "@metaobjectsdev/docs-site": ["generateSite"] } },
  { entries: { "@metaobjectsdev/codegen-ts": ["TsWriter"] } }, fenced);
check(unnamedOf(r).includes("@metaobjectsdev/codegen-ts:entityFile"),
  "a removed name shown only in a fenced block is not named, even in a bullet that names its package");
check(unnamedOf(r).includes("@metaobjectsdev/docs-site"), "a removed entry shown only in a fenced block is not named");
r = compareSurface("ts", { entries: { "@metaobjectsdev/codegen-ts": ["joinCode"] } }, { entries: { "@metaobjectsdev/codegen-ts": [] } },
  ["- `joinCode` is gone; write through the writer.", "- `@metaobjectsdev/codegen-ts` keeps `TsWriter`."]);
check(unnamedOf(r).includes("@metaobjectsdev/codegen-ts:joinCode"), "a TypeScript name and its package in different bullets do not name it");
const pyBase = { entries: { "metaobjects.render": ["root", "render"], "metaobjects.runtime.manager": ["ObjectManagerDb"] } };
const pyLive = { entries: { "metaobjects.render": ["render"], "metaobjects.runtime.manager": ["ObjectManagerDb"] } };
r = compareSurface("python", pyBase, pyLive, ["- **`ObjectManagerDb` takes a driver.** Write `ObjectManagerDb(root, driver)`."]);
check(unnamedOf(r).includes("metaobjects.render:root"), "a Python name in another bullet's code does not name a removal from an unrelated module");
r = compareSurface("python", pyBase, pyLive, ["- `metaobjects.render`: `root` is removed; pass the model to `render`."]);
check(!unnamedOf(r).includes("metaobjects.render:root"), "a Python name in the bullet that names its module passes");

// ── unlisted entries ────────────────────────────────────────────────────────────────
r = compareSurface("ts", tsBase, { entries: {}, unimportable: { "@metaobjectsdev/codegen-ts": "Cannot find module" } }, bullets);
check(r.unlisted.includes("@metaobjectsdev/codegen-ts") && !unnamedOf(r).includes("@metaobjectsdev/codegen-ts"),
  "an entry that could not be listed is reported as unlisted, not as removed");

if (fails) { console.error(`\n${fails} failed`); process.exit(1); }
console.log("\nall passed");
