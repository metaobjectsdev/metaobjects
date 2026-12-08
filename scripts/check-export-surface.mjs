#!/usr/bin/env node
// Export-surface check: every public name removed since the last release must be named in the
// CHANGELOG's upgrade list, or this fails.
//
//   node scripts/check-export-surface.mjs --port ts                 # one port (ts|python|jvm|csharp)
//   node scripts/check-export-surface.mjs --port ts,python,jvm,csharp
//   node scripts/check-export-surface.mjs --port csharp,jvm --build [--m2 <repo>]  # build what is listed first
//
// Why: in 1.3.0, five estates upgraded by following the CHANGELOG and hit names that were gone
// while the upgrade list said nothing (`formatTs`, the `render*Fn` query primitives, `docsFile`),
// or said they were "still exported". No check tied the upgrade list to the code.
//
// What it compares:
//   - The BASELINE, `scripts/export-surface/baseline/<port>.json`: the surface of the last
//     release, recorded from what the registries published (see scripts/export-surface/README.md).
//   - The LIVE surface of this tree, listed by the port's lister: `Object.keys` of every package
//     entry (TypeScript, scripts/export-surface/list-ts.mjs), the public names of every public
//     module (Python, list_python.py), public classes and their public and protected members
//     (Java and Kotlin, list-jvm.mjs, from the compiled classes), public types and members (C#,
//     the csharp/ lister, from the built assemblies). JVM and C# need the port built first.
//   - The UPGRADE TEXT: every `### Upgrading…` subsection of CHANGELOG.md above the baseline
//     release's own `## [<release>]` heading, plus the `Upgrading:` paragraph of every fragment in
//     changelog.d/ (the release author moves those under `### Upgrading`).
//
// A removal passes only when the upgrade text names it inside an inline code span (`name`); a
// fenced code block shows replacement code and never names anything:
//   - a removed entry (package entry, module, class, type) by its own name, written in full or as
//     a trailing part of two segments or more (`apidocs.builder`); for a JVM or C# type its simple
//     name is enough. An entry inside another removed entry (`@metaobjectsdev/ai-runtime/otel`) is
//     covered by the outer one, which is reported in its place;
//   - a removed name in an entry that is still there, by the name itself, in an upgrade bullet that
//     also names its entry: the package entry or module as above, or for a JVM or C# member its
//     type's simple name. A name alone (`of`, `root`, `entityFile`) is too common to mean anything.
// There is no other way to pass: a removed public name is in the upgrade list or the check fails.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { listJvmSurface } from "./export-surface/list-jvm.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HERE = join(ROOT, "scripts", "export-surface");
export const PORTS = ["ts", "python", "jvm", "csharp"];

/** Entry separator per port, for "an enclosing entry names this one". */
/** @type {Record<string, string>} */
const SEP = { ts: "/", python: ".", jvm: ".", csharp: "." };

// ── upgrade text ─────────────────────────────────────────────────────────────────────

/**
 * The upgrade text a removal must be named in: the `### Upgrading…` subsections above the
 * `## [<release>]` heading, and each fragment's `Upgrading:` paragraph. Returns one string per
 * bullet (a top-level `- ` item, with everything indented under it), so a JVM or C# member can be
 * required to share a bullet with its type.
 * @param {string} changelog
 * @param {string} release the baseline release; its section and everything below are history
 * @param {{ name: string, text: string }[]} fragments
 * @returns {string[]}
 */
export function upgradeBullets(changelog, release, fragments = []) {
  const lines = changelog.split("\n");
  const stop = lines.findIndex((l) => l.startsWith(`## [${release}]`));
  if (stop === -1) throw new Error(`CHANGELOG.md has no '## [${release}]' section; the baseline names a release it does not record`);
  /** @type {string[]} */
  const bullets = [];
  let inUpgrading = false;
  /** @type {string[] | undefined} */
  let current;
  const flush = () => { if (current !== undefined) bullets.push(current.join("\n")); current = undefined; };
  for (const line of lines.slice(0, stop)) {
    if (/^#{2,}\s/.test(line)) {
      flush();
      inUpgrading = /^#{3,}\s+Upgrading\b/.test(line);
      continue;
    }
    if (!inUpgrading) continue;
    if (/^[-*]\s/.test(line)) { flush(); current = [line]; }
    else if (current !== undefined) current.push(line);
    else if (line.trim() !== "") { current = [line]; }
  }
  flush();
  for (const f of fragments) {
    const at = f.text.search(/(^|\n)\s*(\*\*)?Upgrading\b/);
    if (at !== -1) bullets.push(f.text.slice(at));
  }
  return bullets;
}

/** Inline code spans of a text; fenced code blocks are left out. @param {string} text @returns {string[]} */
function codeSpans(text) {
  const withoutFences = text.replace(/```[^\n]*\n[\s\S]*?```/g, "");
  return [...withoutFences.matchAll(/`([^`\n]+)`/g)].map((m) => m[1] ?? "");
}

const IDENT = /[A-Za-z_$][A-Za-z0-9_$]*/g;
const tokens = (/** @type {string} */ s) => new Set(s.match(IDENT) ?? []);

/** True when `needle` occurs in `hay` not glued to more identifier or path characters.
 * @param {string} hay @param {string} needle */
function containsWhole(hay, needle) {
  let at = hay.indexOf(needle);
  while (at !== -1) {
    const before = at === 0 ? "" : hay[at - 1] ?? "";
    const after = hay[at + needle.length] ?? "";
    if (!/[A-Za-z0-9_$@/.-]/.test(before) && !/[A-Za-z0-9_$]/.test(after)) return true;
    at = hay.indexOf(needle, at + 1);
  }
  return false;
}

/**
 * The spellings that name an entry: itself, every trailing part with at least two segments
 * (`apidocs.builder`), the npm package or entry without its scope (`codegen-ts/engine`), and for
 * a JVM or C# type its simple name. An enclosing entry that still exists does not name a removed
 * one inside it; an enclosing entry removed too is reported in its place (see compareSurface).
 * @param {string} port @param {string} entry @returns {string[]}
 */
export function entrySpellings(port, entry) {
  const sep = SEP[port] ?? ".";
  const out = new Set([entry]);
  const unscoped = port === "ts" ? entry.replace(/^@[^/]+\//, "") : entry;
  out.add(unscoped);
  const parts = unscoped.split(sep);
  for (let i = 2; i < parts.length; i++) out.add(parts.slice(parts.length - i).join(sep));
  if (port === "jvm" || port === "csharp") out.add(parts[parts.length - 1] ?? entry);
  return [...out];
}

/**
 * Removals the upgrade text does not name.
 * @param {string} port
 * @param {{ entries: Record<string, string[]> }} baseline
 * @param {{ entries: Record<string, string[]>, unimportable?: Record<string, string> }} live
 * @param {string[]} bullets from upgradeBullets
 * @returns {{ unnamed: { entry: string, name?: string }[], removed: number, unlisted: string[] }}
 */
export function compareSurface(port, baseline, live, bullets) {
  const spansPerBullet = bullets.map(codeSpans);
  const typed = port === "jvm" || port === "csharp";
  const namesEntry = (/** @type {string[]} */ spans, /** @type {string} */ entry) => {
    const spellings = entrySpellings(port, entry);
    return spans.some((span) => spellings.some((s) => containsWhole(span, s)));
  };
  const entryNamed = (/** @type {string} */ entry) => spansPerBullet.some((spans) => namesEntry(spans, entry));
  const memberNamed = (/** @type {string} */ entry, /** @type {string} */ name) => spansPerBullet.some((spans) => {
    const t = new Set(spans.flatMap((s) => [...tokens(s)]));
    if (!t.has(name)) return false;
    return typed ? t.has(entry.slice(entry.lastIndexOf(".") + 1)) : namesEntry(spans, entry);
  });

  const removedEntries = Object.keys(baseline.entries).filter((e) => !(e in live.entries) && !(e in (live.unimportable ?? {})));
  const sep = SEP[port] ?? ".";
  // A removed entry inside another removed entry (a nested class, a module of a removed package)
  // is covered by naming the outer one.
  const topRemoved = removedEntries.filter((e) => !removedEntries.some((o) => o !== e && e.startsWith(o + sep)));
  /** @type {{ entry: string, name?: string }[]} */
  const removals = topRemoved.map((entry) => ({ entry }));
  for (const [entry, names] of Object.entries(baseline.entries)) {
    if (!(entry in live.entries)) continue;
    const now = new Set(live.entries[entry]);
    for (const name of names) if (!now.has(name)) removals.push({ entry, name });
  }
  const unlisted = Object.keys(live.unimportable ?? {}).filter((e) => e in baseline.entries);

  const unnamed = removals.filter((r) => (r.name === undefined ? !entryNamed(r.entry) : !memberNamed(r.entry, r.name)));
  return { unnamed, removed: removals.length, unlisted };
}

// ── live listers ─────────────────────────────────────────────────────────────────────

const run = (/** @type {string} */ cmd, /** @type {string[]} */ args, /** @type {import("node:child_process").ExecFileSyncOptions} */ opts = {}) => /** @type {string} */ ( execFileSync(cmd, args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"], ...opts }));

/** The Java reactor's modules: what Maven Central gets, each as `metaobjects-<module>`. */
export const JVM_MODULES = (() => {
  const pom = readFileSync(join(ROOT, "server/java/pom.xml"), "utf8");
  const block = pom.match(/<modules>([\s\S]*?)<\/modules>/)?.[1] ?? "";
  return [...block.matchAll(/<module>([^<]+)<\/module>/g)].map((m) => String(m[1]).trim());
})();
/** Each module's Maven artifact. */
export const JVM_ARTIFACTS = JVM_MODULES.map((m) => `metaobjects-${m}`);
/** The C# packages a project references: every packable project under server/csharp except the
 *  .NET tool, which nothing can reference, so its public types are not anyone's API. */
export const CSHARP_LIBRARIES = readdirSync(join(ROOT, "server/csharp"), { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(ROOT, "server/csharp", d.name, `${d.name}.csproj`)))
  .map((d) => d.name)
  .filter((n) => !/<IsPackable>\s*false|<PackAsTool>\s*true/i.test(readFileSync(join(ROOT, "server/csharp", n, `${n}.csproj`), "utf8")))
  .sort();

/** The built assembly for a C# library: the newest of its Release and Debug outputs. @param {string} name */
function csharpAssembly(name) {
  const found = ["Release", "Debug"].map((c) => join(ROOT, "server/csharp", name, "bin", c, "net8.0", `${name}.dll`)).filter(existsSync);
  if (!found.length) throw new Error(`no built ${name}.dll under server/csharp/${name}/bin: build the C# port first (dotnet build server/csharp/MetaObjects.sln)`);
  return /** @type {string} */ (found.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]);
}

/**
 * Builds what a port's listing reads, for `--build`: the C# library assemblies (Release), or the
 * Java reactor's classes (`mvn compile`, into the given local repository: never the user's ~/.m2).
 * TypeScript and Python are listed from source and need no build.
 * @param {string} port @param {{ m2?: string | undefined }} [opts]
 */
export function buildPort(port, { m2 } = {}) {
  if (port === "csharp") {
    for (const n of CSHARP_LIBRARIES) {
      run("dotnet", ["build", join("server/csharp", n, `${n}.csproj`), "-c", "Release", "--nologo", "-v", "q"], { stdio: ["ignore", "ignore", "inherit"] });
    }
  }
  if (port === "jvm") {
    const repo = m2 ?? process.env.METAOBJECTS_CI_M2_REPO;
    if (!repo) throw new Error("--build for jvm needs --m2 <local repository> or METAOBJECTS_CI_M2_REPO (never ~/.m2)");
    run("mvn", ["-B", "-q", "-f", "server/java/pom.xml", `-Dmaven.repo.local=${repo}`, "compile"], { stdio: ["ignore", "ignore", "inherit"] });
  }
}

/**
 * This tree's surface for a port.
 * @param {string} port
 * @returns {Promise<{ entries: Record<string, string[]>, unimportable?: Record<string, string> }>}
 */
export async function liveSurface(port) {
  if (port === "ts") {
    const { publishSet } = await import(pathToFileURL(join(ROOT, "scripts", "publish-set.mjs")).href);
    const dirs = publishSet().set.map((/** @type {{ dir: string }} */ p) => join(ROOT, p.dir));
    return JSON.parse(run("bun", [join(HERE, "list-ts.mjs"), "--condition", "bun", "--dirs", dirs.join(",")]));
  }
  if (port === "python") {
    return JSON.parse(run("uv", ["run", "--quiet", "python", "-I", join(HERE, "list_python.py")], { cwd: join(ROOT, "server/python") }));
  }
  if (port === "jvm") {
    // A module with no main sources (spring-boot-starter: a dependency bundle) compiles no classes.
    const dirs = JVM_MODULES.filter((m) => existsSync(join(ROOT, "server/java", m, "src", "main")))
      .map((m) => join(ROOT, "server/java", m, "target", "classes"));
    const missing = dirs.filter((d) => !existsSync(d));
    if (missing.length) throw new Error(`no compiled classes in ${missing.map((d) => d.slice(ROOT.length + 1)).join(", ")}: build the Java reactor first (mvn -f server/java/pom.xml compile)`);
    return listJvmSurface(dirs);
  }
  if (port === "csharp") {
    const dlls = CSHARP_LIBRARIES.map(csharpAssembly);
    return JSON.parse(run("dotnet", ["run", "--project", join(HERE, "csharp"), "-v", "q", "--", ...dlls]));
  }
  throw new Error(`unknown port '${port}' (expected ${PORTS.join("|")})`);
}

// ── CLI ──────────────────────────────────────────────────────────────────────────────

const baselinePath = (/** @type {string} */ port) => join(HERE, "baseline", `${port}.json`);

/** A baseline file's text: entries in code-point order, so a re-recording diffs by content only.
 * @param {{ release: string, source: string, entries: Record<string, string[]> }} baseline */
export function baselineJson({ release, source, entries }) {
  const sorted = Object.fromEntries(Object.keys(entries).sort().map((k) => [k, [...(entries[k] ?? [])].sort()]));
  return JSON.stringify({ release, source, entries: sorted }, null, 1) + "\n";
}

/** @param {string[]} argv */
async function main(argv) {
  const flag = (/** @type {string} */ n) => { const i = argv.indexOf(`--${n}`); return i === -1 ? undefined : argv[i + 1]; };
  const ports = (flag("port") ?? PORTS.join(",")).split(",").map((s) => s.trim()).filter(Boolean);
  const bad = ports.filter((p) => !PORTS.includes(p));
  if (bad.length) { console.error(`check-export-surface: unknown port ${bad.join(",")} (expected ${PORTS.join("|")})`); return 2; }
  if (argv.includes("--build")) for (const port of ports) buildPort(port, { m2: flag("m2") });

  const { readFragments, FRAGMENT_DIR } = await import(pathToFileURL(join(ROOT, "scripts", "lib", "changelog-fragments.mjs")).href);
  const changelog = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8");
  const fragments = readFragments(join(ROOT, FRAGMENT_DIR));
  let failed = false;
  for (const port of ports) {
    const baseline = JSON.parse(readFileSync(baselinePath(port), "utf8"));
    const live = await liveSurface(port);
    const bullets = upgradeBullets(changelog, baseline.release, fragments);
    const { unnamed, removed, unlisted } = compareSurface(port, baseline, live, bullets);
    const problems = [];
    for (const e of unlisted) problems.push(`  ${e}: could not be listed (${live.unimportable?.[e]}), so its removals cannot be checked`);
    for (const r of unnamed) problems.push(r.name === undefined ? `  ${r.entry}  (the whole entry is gone)` : `  ${r.entry}: ${r.name}`);
    if (problems.length) {
      failed = true;
      console.error(`✖ export surface (${port}): ${unnamed.length} of ${removed} public names removed since ${baseline.release} are not in the CHANGELOG upgrade list`);
      console.error(problems.join("\n"));
      console.error(`  Name each one in a code span (\`name\`) under the release's "### Upgrading from …" list, in the bullet that`
        + ` names its package, module or type, with what to use instead.`);
    } else {
      console.log(`✓ export surface (${port}): ${removed} removal${removed === 1 ? "" : "s"} since ${baseline.release}, every one named in the upgrade list`);
    }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(`check-export-surface: ${e.message}`); process.exit(2); });
}
