#!/usr/bin/env bun
/**
 * ADR-0069 §8: do packs install and generate for somebody who has only npm?
 *
 * Installs packs with `npm install` into an empty project outside the repository, beside the LOWEST
 * published core their `pack.json` allows (`ports.typescript.core`, e.g. `1.4.0` for
 * `>=1.4.0 <2.0.0`). Then, under Node, `meta gen` runs on every estate a pack keeps under
 * `packs/<name>/fixtures/<estate>/`, the result has to match `test/golden/<estate>/` byte for byte,
 * and `meta verify --codegen` has to pass.
 *
 * Usage:
 *   bun scripts/pack-core-floor-test.mjs <pack>... | --all   # packages built and packed from this tree
 *       [--core-version <X.Y.Z>]      # another core than the lowest
 *       [--registry <url>]            # packages from a registry instead; https://registry.npmjs.org
 *                                     # is the check to run right after a publish
 *       [--tag <dist-tag>]            # with --registry: that tag, not the version in pack.json
 */
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { REPO_ROOT, inDependencyOrder, packReleases, publishedPacks, readPack } from "./lib/pack-package.mjs";
import { compareSemver } from "./lib/pack-versions.mjs";

/**
 * Extract the lowest X.Y.Z version floor from a bounded SemVer range (e.g. `>=1.3.0 <2.0.0` -> `1.3.0`).
 * @param {unknown} range
 */
export function extractCoreFloor(range) {
  if (typeof range !== "string" || range.trim() === "") {
    throw new Error(`extractCoreFloor: range must be a non-empty string, got ${JSON.stringify(range)}`);
  }
  const match = range.match(/(?:>=|\^|~)?\s*(\d+\.\d+\.\d+)/);
  if (match?.[1] === undefined) {
    throw new Error(`extractCoreFloor: could not extract an X.Y.Z floor from range "${range}"`);
  }
  return match[1];
}

/**
 * The estates of a pack that have a golden tree: what the check generates and compares.
 * @param {{ dir: string, tsDir: string }} pack
 */
export function goldenEstates({ dir, tsDir }) {
  const fixtures = join(dir, "fixtures");
  if (!existsSync(fixtures)) return [];
  return readdirSync(fixtures).filter((e) => existsSync(join(fixtures, e, `meta.${e}.yaml`)) && existsSync(join(tsDir, "test/golden", e))).sort();
}

const exec = promisify(execFile);

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {string} cwd
 */
async function run(cmd, args, cwd) {
  try {
    return (await exec(cmd, args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })).stdout;
  } catch (thrown) {
    const e = /** @type {{ stdout?: string, stderr?: string }} */ (thrown);
    throw new Error(`${[cmd, ...args].join(" ")} failed:\n${e.stdout ?? ""}${e.stderr ?? ""}`);
  }
}

/**
 * The config a stranger writes: the providers of the installed packs and the generators of one.
 * @param {string[]} packs
 * @param {string} from
 * @param {string[]} generators
 */
const configSource = (packs, from, generators) => [
  `import { defineConfig } from "@metaobjectsdev/cli";`,
  ...packs.map((p) => `import { provider as ${p} } from "@metaobjectsdev/pack-${p}";`),
  `import { ${generators.join(", ")} } from "@metaobjectsdev/pack-${from}";`,
  `export default defineConfig({`,
  `  outDir: "out", extStyle: "none", dbImport: "../db", dialect: "sqlite",`,
  `  providers: [${packs.join(", ")}],`,
  `  generators: [${generators.map((g) => `${g}()`).join(", ")}],`,
  `});`,
  ``,
].join("\n");

const CONFIG_MODEL = `metadata:
  package: floor::config
  children:
    - object.settings:
        name: Database
        children:
          - field.string: { name: url, required: true, secret: true }
          - field.int: { name: poolSize, default: 10 }
    - system.software:
        name: Floor
        children:
          - app.service: { name: Api, settings: [Database] }
`;

const FILES_CHECK = `import { readFileSync } from "node:fs";
import { decodeSampleEntry, encodeSampleEntry } from "./out/SampleEntry.codec.ts";
const read = (n) => JSON.parse(readFileSync(process.argv[2] + "/" + n, "utf8"));
const good = decodeSampleEntry(read("record-valid.json"));
if (!good.ok || !decodeSampleEntry(encodeSampleEntry(good.value)).ok) throw new Error("the valid record does not decode: " + JSON.stringify(good));
if (decodeSampleEntry(read("record-invalid.json")).ok) throw new Error("the invalid record decodes");
`;

/** How many projects generate at the same time. */
const JOBS = 3;

/**
 * Install `names` and the packs they depend on into one empty project, and generate with each.
 *
 * @param {string[]} names
 * @param {{ root?: string, coreVersion?: string | undefined, registry?: string | undefined, tag?: string | undefined }} [opts]
 */
export async function runCoreFloorTest(names, { root = REPO_ROOT, coreVersion, registry, tag } = {}) {
  const order = inDependencyOrder(names, root);
  const packs = order.map((n) => readPack(n, root));
  const core = coreVersion ?? packs.map((p) => extractCoreFloor(p.manifest.ports.typescript.core)).sort(compareSemver).at(-1);
  const scratch = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "mo-pack-floor-"));
  try {
    const wanted = registry === undefined
      ? (await packReleases(order, join(scratch, "tarballs"), join(scratch, "assembled"), root)).map((p) => join(scratch, "tarballs", p.file))
      : packs.map((p) => `${p.pkg.name}@${tag ?? p.manifest.version}`);
    const app = join(scratch, "project");
    mkdirSync(app);
    writeFileSync(join(app, "package.json"), `${JSON.stringify({ name: "pack-floor-check", private: true, type: "module" })}\n`);
    await run("npm", ["install", "--save-dev", "--no-audit", "--no-fund",
      ...(registry === undefined ? [] : ["--registry", registry, "--prefer-online"]), `@metaobjectsdev/cli@${core}`, ...wanted], app);

    // One copy of core, at the version asked for: with two, every node check fails without a word.
    const copies = (await run("find", ["node_modules", "-path", "*/@metaobjectsdev/metadata/package.json"], app)).trim().split("\n");
    const found = copies.map((c) => JSON.parse(readFileSync(join(app, c), "utf8")).version);
    if (found.length !== 1 || found[0] !== core) throw new Error(`expected one @metaobjectsdev/metadata at ${core}, found ${found.join(", ") || "none"}`);

    const meta = join(app, "node_modules/.bin/meta");
    /** @type {{ label: string, start: () => Promise<void> }[]} */
    const jobs = [];
    /**
     * @param {string} label
     * @param {string} from
     * @param {string[]} generators
     * @param {(project: string) => void} prepare
     * @param {(project: string) => unknown} check
     */
    const inProject = (label, from, generators, prepare, check) => jobs.push({ label, start: async () => {
      const project = join(app, label);
      mkdirSync(join(project, "metaobjects"), { recursive: true });
      mkdirSync(join(project, ".metaobjects"));
      prepare(project);
      writeFileSync(join(project, "metaobjects.config.ts"), configSource(order, from, generators));
      await run(meta, ["gen"], project);
      await check(project);
      await run(meta, ["verify", "--codegen"], project);
    } });

    for (const pack of packs) {
      const { name, dir, tsDir, manifest } = pack;
      const id = await run("node", ["--input-type=module", "-e", `import { provider } from "${manifest.ports.typescript.package}"; process.stdout.write(provider.id)`], app);
      if (id !== manifest.id) throw new Error(`${name}: provider.id is "${id}", pack.json says "${manifest.id}"`);
      for (const estate of goldenEstates(pack)) {
        const from = join(dir, "fixtures", estate);
        inProject(`${name}-${estate}`, name, [`${name}Files`], (project) => {
          cpSync(join(from, `meta.${estate}.yaml`), join(project, "metaobjects", `meta.${estate}.yaml`));
          cpSync(join(from, "settings.json"), join(project, ".metaobjects/settings.json"));
        }, (project) => run("diff", ["-r", join(tsDir, "test/golden", estate), join(project, "out")], app));
      }
    }
    if (order.includes("config")) {
      inProject("config-settings", "config", ["envExampleFile", "keyManifestFile"],
        (project) => writeFileSync(join(project, "metaobjects/meta.settings.yaml"), CONFIG_MODEL),
        (project) => {
          const env = readFileSync(join(project, "out/.env.example"), "utf8");
          if (!env.includes("DATABASE_URL=") || !env.includes("DATABASE_POOL_SIZE=10")) throw new Error(`.env.example is not as declared:\n${env}`);
        });
    }
    if (order.includes("files")) {
      const samples = join(readPack("files", root).tsDir, "samples");
      inProject("files-sample", "files", ["recordCodecFile"],
        (project) => cpSync(join(samples, "meta.sample.json"), join(project, "metaobjects/meta.sample.json")),
        (project) => {
          writeFileSync(join(project, "check.mjs"), FILES_CHECK);
          return run("bun", ["check.mjs", samples], project);
        });
    }
    const waiting = [...jobs];
    /** @type {string[]} */
    const failed = [];
    await Promise.all(Array.from({ length: JOBS }, async () => {
      for (let job = waiting.shift(); job !== undefined; job = waiting.shift()) {
        await job.start().catch((/** @type {Error} */ e) => failed.push(`${job.label}: ${e.message}`));
      }
    }));
    if (failed.length > 0) throw new Error(failed.join("\n\n"));
    return { packs: order, coreFloor: core, proved: jobs.map((j) => j.label) };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  /** @param {string} flag */
  const option = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  const names = argv.includes("--all") ? publishedPacks() : argv.filter((a, i) => !a.startsWith("--") && !["--core-version", "--registry", "--tag"].includes(argv[i - 1] ?? ""));
  if (names.length === 0) {
    console.error("Usage: bun scripts/pack-core-floor-test.mjs <pack>... | --all [--core-version <X.Y.Z>] [--registry <url> [--tag <dist-tag>]]");
    process.exit(2);
  }
  const registry = option("--registry");
  const res = await runCoreFloorTest(names, { coreVersion: option("--core-version"), registry, tag: option("--tag") });
  console.log(`\x1b[32m✓\x1b[0m ${res.packs.join(", ")} installed from ${registry ?? "this tree"} beside core ${res.coreFloor}; generated and verified: ${res.proved.join(", ")}`);
}
