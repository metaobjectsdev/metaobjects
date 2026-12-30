/**
 * The npm package of an independent pack (ADR-0069), laid out as it ships.
 *
 * `packs/<name>/typescript/package.json` is a workspace manifest: it is `private` until the pack
 * publishes, names its sibling packs as `workspace:`, and has no licence or changelog beside it.
 * What ships is built in a directory of its own, so no file in the repository is edited and put
 * back. The private pre-release (`pack-prerelease.mjs`), the release (`pack-release.mjs`) and the
 * floor test (`pack-core-floor-test.mjs`) all ship this layout.
 */
import { execFile, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

export const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "");
export const PACK_SCOPE = "@metaobjectsdev/pack-";
const REPO_URL = "https://github.com/metaobjectsdev/metaobjects/blob/main/";
const WORKSPACE = "workspace:";

/** @param {string} path */
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/**
 * A `package.json`, as far as packs use it.
 * @typedef {{ name: string, version: string, private?: boolean, scripts?: Record<string, string>, files: string[],
 *   dependencies?: Record<string, string>, devDependencies?: Record<string, string>,
 *   peerDependencies?: Record<string, string>, optionalDependencies?: Record<string, string> }} Pkg
 *
 * How a sibling pack is named in what ships, from its name and its `workspace:` range.
 * @typedef {(sibling: string, range: string) => string} SiblingRange
 *
 * @typedef {{ name: string, manifest: any, pkg: Pkg, dir: string, tsDir: string }} Pack
 */

/**
 * One pack with a TypeScript port.
 * @param {string} name
 * @returns {Pack}
 */
export function readPack(name, root = REPO_ROOT) {
  const dir = join(root, "packs", name);
  const tsDir = join(dir, "typescript");
  if (!existsSync(join(dir, "pack.json"))) throw new Error(`unknown pack "${name}": packs/${name}/pack.json not found`);
  if (!existsSync(join(tsDir, "package.json"))) throw new Error(`pack "${name}" has no TypeScript port`);
  return { name, manifest: readJson(join(dir, "pack.json")), pkg: readJson(join(tsDir, "package.json")), dir, tsDir };
}

/**
 * The names of the packs `pkg` depends on at run time.
 * @param {Pick<Pkg, "dependencies">} pkg
 */
export const siblingPacks = (pkg) =>
  Object.keys(pkg.dependencies ?? {}).filter((d) => d.startsWith(PACK_SCOPE)).map((d) => d.slice(PACK_SCOPE.length));

/**
 * `names` and every pack they depend on, each after the packs it depends on; ties are alphabetical.
 * @param {string[]} names
 */
export function inDependencyOrder(names, root = REPO_ROOT) {
  /** @type {string[]} */
  const out = [];
  const visiting = new Set();
  /** @param {string} name */
  const visit = (name) => {
    if (out.includes(name)) return;
    if (visiting.has(name)) throw new Error(`packs depend on each other in a circle at "${name}"`);
    visiting.add(name);
    for (const dep of siblingPacks(readPack(name, root).pkg).sort()) visit(dep);
    out.push(name);
  };
  for (const name of [...names].sort()) visit(name);
  return out;
}

/** The packs `pack.json` says are published on npm, in the order they have to be published. */
export function publishedPacks(root = REPO_ROOT) {
  const names = readdirSync(join(root, "packs")).filter((n) => {
    const file = join(root, "packs", n, "pack.json");
    return existsSync(file) && readJson(file).ports?.typescript?.publish === true;
  });
  return inDependencyOrder(names, root);
}

/**
 * The range a released pack names a sibling with. `workspace:^` becomes `^<the sibling's version>`,
 * as Bun writes it. `workspace:*` is refused: it pins one exact version, so a fix to `config` would
 * reach nobody until every pack above it is released again.
 * @param {string} range
 * @param {string} version
 */
export function releasedSiblingRange(range, version) {
  if (range === "workspace:^") return `^${version}`;
  throw new Error(`a pack names a sibling pack as "workspace:^", not "${range}"`);
}

/**
 * The manifest that ships: no `private`, no scripts, no dev dependencies, each sibling as `siblingRange` gives it.
 * @param {Pkg} pkg
 * @param {{ version?: string | undefined, siblingRange: SiblingRange }} how
 */
export function shippedManifest(pkg, { version = pkg.version, siblingRange }) {
  const { private: _private, scripts: _scripts, devDependencies: _dev, ...out } = pkg;
  out.version = version;
  if (out.dependencies !== undefined) {
    out.dependencies = Object.fromEntries(Object.entries(out.dependencies).map(([name, range]) =>
      [name, range.startsWith(WORKSPACE) ? siblingRange(name.slice(PACK_SCOPE.length), range) : range]));
  }
  if (Array.isArray(out.files) && !out.files.includes("CHANGELOG.md")) out.files = [...out.files, "CHANGELOG.md"];
  return out;
}

/**
 * What makes a shipped manifest wrong for a stranger's `npm install`, one line each.
 * @param {Pkg} pkg
 */
export function shippedProblems(pkg) {
  /** @type {string[]} */
  const problems = [];
  if (pkg.private !== undefined) problems.push(`${pkg.name} is private`);
  for (const kind of /** @type {const} */ (["dependencies", "peerDependencies", "optionalDependencies"])) {
    for (const [dep, range] of Object.entries(pkg[kind] ?? {})) {
      if (range.startsWith(WORKSPACE)) problems.push(`${pkg.name} ${kind} has ${dep}: ${range}`);
      if (kind !== "peerDependencies" && dep.startsWith("@metaobjectsdev/") && !dep.startsWith(PACK_SCOPE)) {
        problems.push(`${pkg.name} ${kind} has the core package ${dep}; core is a peer`);
      }
    }
  }
  return problems;
}

/**
 * The relative Markdown links of a page in `dir` as links to the repository, so they work on npm's page.
 * @param {string} markdown
 * @param {string} dir
 */
export function absoluteLinks(markdown, dir) {
  return markdown.replace(/\]\((?!https?:|mailto:|#)([^)\s]+)\)/g, (/** @type {string} */ _, /** @type {string} */ link) => `](${REPO_URL}${posix.join(dir, link)})`);
}

const exec = promisify(execFile);

/**
 * Build packs from nothing, so a file an older build left in `dist/` never ships. Each waits for
 * the packs it depends on, and the rest build side by side. Core is built already.
 * @param {string[]} names
 */
export async function buildPacks(names, root = REPO_ROOT) {
  /** @type {Map<string, Promise<void>>} */
  const builds = new Map();
  for (const name of inDependencyOrder(names, root)) {
    const { pkg, tsDir } = readPack(name, root);
    const needs = [...siblingPacks(pkg), ...siblingPacks({ dependencies: pkg.devDependencies ?? {} })].map((s) => builds.get(s));
    builds.set(name, Promise.all(needs).then(async () => {
      rmSync(join(tsDir, "dist"), { recursive: true, force: true });
      await exec("bun", ["run", "build"], { cwd: tsDir }).catch((e) => { throw new Error(`pack ${name} does not build:\n${e.stdout}${e.stderr}`); });
    }));
  }
  await Promise.all(builds.values());
}

/**
 * Write the package as it ships into `dest`, and return its manifest. The pack is built already.
 * @param {Pack} pack
 * @param {string} dest
 * @param {{ root?: string, version?: string, siblingRange: SiblingRange }} how
 */
export function assemblePack(pack, dest, { root = REPO_ROOT, version, siblingRange }) {
  const { name, pkg, dir, tsDir } = pack;
  const manifest = shippedManifest(pkg, { version, siblingRange });
  const problems = shippedProblems(manifest);
  if (problems.length > 0) throw new Error(`not publishable:\n  ${problems.join("\n  ")}`);
  mkdirSync(dest, { recursive: true });
  for (const entry of pkg.files.filter((f) => f !== "README.md")) cpSync(join(tsDir, entry), join(dest, entry), { recursive: true });
  const readme = existsSync(join(tsDir, "README.md")) ? `packs/${name}/typescript` : `packs/${name}`;
  writeFileSync(join(dest, "README.md"), absoluteLinks(readFileSync(join(root, readme, "README.md"), "utf8"), readme));
  cpSync(join(dir, "CHANGELOG.md"), join(dest, "CHANGELOG.md"));
  cpSync(join(root, "LICENSE"), join(dest, "LICENSE"));
  writeFileSync(join(dest, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/**
 * Pack an assembled directory into `outDir` and return the file's name.
 * @param {string} assembled
 * @param {string} outDir
 * @returns {string}
 */
export function packTarball(assembled, outDir) {
  mkdirSync(outDir, { recursive: true });
  const [made] = JSON.parse(execFileSync("npm", ["pack", assembled, "--pack-destination", outDir, "--json", "--ignore-scripts"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  return made.filename.replace("@", "").replace("/", "-");
}

/**
 * Pack `names`, already in dependency order, at their committed versions into `outDir`.
 * @param {string[]} names
 * @param {string} outDir
 * @param {string} workDir
 * @returns {Promise<{ name: string, version: string, file: string }[]>} the index `npm-tarballs.mjs` publishes from
 */
export async function packReleases(names, outDir, workDir, root = REPO_ROOT) {
  await buildPacks(names, root);
  return names.map((name) => {
    const pack = readPack(name, root);
    const dest = join(workDir, name);
    const manifest = assemblePack(pack, dest, {
      root,
      siblingRange: (sibling, range) => releasedSiblingRange(range, readPack(sibling, root).manifest.version),
    });
    return { name: manifest.name, version: manifest.version, file: packTarball(dest, outDir) };
  });
}
