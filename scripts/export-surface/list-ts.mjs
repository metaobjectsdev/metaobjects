#!/usr/bin/env node
// Lists the runtime export surface of a set of npm packages: for every entry their package.json
// `exports` map declares, the names `Object.keys(await import(entry))` returns. Type-only exports
// (interfaces, type aliases) have no runtime presence and are not listed.
//
//   bun  scripts/export-surface/list-ts.mjs --condition bun     --dirs <pkgdir>,...   # this tree (src)
//   node scripts/export-surface/list-ts.mjs --condition default --dirs <pkgdir>,...   # installed tarballs
//
// Prints JSON `{ entries: { "<package><subpath>": [names] }, unimportable: { "<entry>": "<error>" } }`.
// Used by scripts/check-export-surface.mjs; see its header for what the surface is checked against.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const argv = process.argv.slice(2);
const flag = (n) => { const i = argv.indexOf(`--${n}`); return i === -1 ? undefined : argv[i + 1]; };
const condition = flag("condition") ?? "default";
const dirs = (flag("dirs") ?? "").split(",").filter(Boolean);
if (!dirs.length) { console.error("list-ts: --dirs <package dir>,... is required"); process.exit(2); }

/** The file an export target resolves to under `condition` (then `import`, then `default`). */
function target(spec) {
  if (typeof spec === "string") return spec;
  if (spec === null || typeof spec !== "object") return undefined;
  for (const c of [condition, "import", "default"]) {
    if (c in spec) { const t = target(spec[c]); if (t !== undefined) return t; }
  }
  return undefined;
}

const RUNTIME = /\.(m?js|ts|tsx|mts)$/;
const entries = {};
const unimportable = {};
for (const dir of dirs) {
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const exportsMap = pkg.exports === undefined ? { ".": pkg.module ?? pkg.main ?? "./index.js" }
    : typeof pkg.exports === "string" ? { ".": pkg.exports } : pkg.exports;
  for (const [subpath, spec] of Object.entries(exportsMap)) {
    if (subpath.includes("*") || subpath === "./package.json") continue;
    const file = target(spec);
    if (file === undefined || !RUNTIME.test(file)) continue;
    const key = `${pkg.name}${subpath === "." ? "" : subpath.slice(1)}`;
    try {
      const mod = await import(pathToFileURL(join(dir, file)).href);
      entries[key] = Object.keys(mod).filter((n) => n !== "default" || mod.default !== undefined).sort();
    } catch (e) {
      unimportable[key] = String(e?.message ?? e).split("\n")[0];
    }
  }
}
process.stdout.write(JSON.stringify({ entries, unimportable }, null, 2) + "\n");
// Some entries start timers or servers on import; the listing is all this process is for.
process.exit(0);
