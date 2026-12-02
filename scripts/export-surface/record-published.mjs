#!/usr/bin/env node
// Records the export-surface baselines (scripts/export-surface/baseline/<port>.json) from what the
// public registries published for a release, with the same listers the check runs on this tree.
//
//   node scripts/export-surface/record-published.mjs 1.2.3 [--port ts,python,jvm,csharp]
//
// Run it after a release is published on every registry it went to. It downloads into a scratch
// directory ($DEV_SCRATCH, else the system temp directory) and deletes it afterwards. Needs npm,
// uv, curl, the JDK (jar, javap) and dotnet. The Maven version is the npm major + 7.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { listJvmSurface } from "./list-jvm.mjs";
import { baselineJson } from "../check-export-surface.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const argv = process.argv.slice(2);
const version = argv[0];
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) { console.error("usage: record-published.mjs <x.y.z> [--port ts,python,jvm,csharp]"); process.exit(2); }
const portFlag = argv.indexOf("--port");
const ports = portFlag === -1 ? ["ts", "python", "jvm", "csharp"] : argv[portFlag + 1].split(",");
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"], ...opts });

const scratch = mkdtempSync(join(process.env.DEV_SCRATCH || tmpdir(), "export-surface-"));
const baselinePath = (port) => join(HERE, "baseline", `${port}.json`);
const write = (port, entries, source) => {
  writeFileSync(baselinePath(port), baselineJson({ release: version, source, entries }));
  console.log(`recorded ${port} ${version}: ${Object.keys(entries).length} entries`);
};
// The packages a baseline already lists stay listed, so one that left the publish set since (and
// so was never published at this version) is reported missing instead of silently dropped.
const previous = (port, key) => existsSync(baselinePath(port))
  ? [...new Set(Object.keys(JSON.parse(readFileSync(baselinePath(port), "utf8")).entries).map(key))] : [];

try {
  if (ports.includes("ts")) {
    const { publishSet } = await import(pathToFileURL(join(ROOT, "scripts", "publish-set.mjs")).href);
    const names = new Set([...publishSet().set.map((p) => p.pkg.name),
      ...previous("ts", (e) => e.split("/").slice(0, 2).join("/"))]);
    const dir = join(scratch, "npm");
    mkdirSync(dir);
    writeFileSync(join(dir, "package.json"), '{"name":"export-surface","private":true,"type":"module"}\n');
    const wanted = [];
    for (const n of names) {
      try { run("npm", ["view", `${n}@${version}`, "version"], { cwd: dir }); wanted.push(n); }
      catch { console.log(`  ${n}@${version} was not published; not in the ts baseline`); }
    }
    run("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", ...wanted.map((n) => `${n}@${version}`)], { cwd: dir });
    const dirs = wanted.map((n) => join(dir, "node_modules", ...n.split("/")));
    // An entry that imports an optional peer (drizzle-orm under runtime-ts/drivers) only imports
    // with that peer installed, so install every peer the packages name, at the range they name.
    const peers = new Map();
    for (const d of dirs) {
      for (const [n, range] of Object.entries(JSON.parse(readFileSync(join(d, "package.json"), "utf8")).peerDependencies ?? {})) {
        if (!n.startsWith("@metaobjectsdev/") && !existsSync(join(dir, "node_modules", ...n.split("/")))) peers.set(n, range);
      }
    }
    // One install with the packages, so npm resolves the peers they require with them and prunes none.
    if (peers.size) run("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts",
      ...wanted.map((n) => `${n}@${version}`), ...[...peers].map(([n, range]) => `${n}@${range}`)], { cwd: dir });
    const out = JSON.parse(run("node", [join(HERE, "list-ts.mjs"), "--condition", "default", "--dirs", dirs.join(",")], { cwd: dir }));
    if (Object.keys(out.unimportable).length) throw new Error(`ts: entries that would not import: ${JSON.stringify(out.unimportable)}`);
    write("ts", out.entries, `the npm packages published as ${version}, listed by scripts/export-surface/record-published.mjs`);
  }
  if (ports.includes("python")) {
    const venv = join(scratch, "venv");
    run("uv", ["venv", "--quiet", venv]);
    run("uv", ["pip", "install", "--quiet", `metaobjects==${version}`], { env: { ...process.env, VIRTUAL_ENV: venv } });
    const out = JSON.parse(run(join(venv, "bin", "python"), ["-I", join(HERE, "list_python.py")]));
    if (Object.keys(out.unimportable).length) throw new Error(`python: modules that would not import: ${JSON.stringify(out.unimportable)}`);
    write("python", out.entries, `metaobjects ${version} from PyPI, listed by scripts/export-surface/record-published.mjs`);
  }
  if (ports.includes("jvm")) {
    const [major, rest] = [Number(version.split(".")[0]), version.split(".").slice(1).join(".")];
    const maven = `${major + 7}.${rest}`;
    const dir = join(scratch, "jars");
    mkdirSync(dir);
    const { JVM_ARTIFACTS } = await import(pathToFileURL(join(ROOT, "scripts", "check-export-surface.mjs")).href);
    for (const a of JVM_ARTIFACTS) {
      const url = `https://repo1.maven.org/maven2/com/metaobjects/${a}/${maven}/${a}-${maven}.jar`;
      run("curl", ["-fsSL", "-o", join(dir, `${a}.jar`), url]);
    }
    write("jvm", listJvmSurface(readdirSync(dir).map((f) => join(dir, f))).entries,
      `the com.metaobjects jars published to Maven Central as ${maven}, listed by scripts/export-surface/record-published.mjs`);
  }
  if (ports.includes("csharp")) {
    const { CSHARP_LIBRARIES } = await import(pathToFileURL(join(ROOT, "scripts", "check-export-surface.mjs")).href);
    const dlls = [];
    for (const name of CSHARP_LIBRARIES) {
      const id = name.toLowerCase();
      const pkg = join(scratch, `${name}.nupkg`);
      try { run("curl", ["-fsSL", "-o", pkg, `https://api.nuget.org/v3-flatcontainer/${id}/${version}/${id}.${version}.nupkg`]); }
      catch { console.log(`  ${name} ${version} was not published; not in the csharp baseline`); continue; }
      const out = join(scratch, name);
      run("unzip", ["-q", "-o", pkg, `lib/net8.0/${name}.dll`, "-d", out]);
      dlls.push(join(out, "lib", "net8.0", `${name}.dll`));
    }
    const out = JSON.parse(run("dotnet", ["run", "--project", join(HERE, "csharp"), "-v", "q", "--", ...dlls]));
    write("csharp", out.entries, `the NuGet packages published as ${version}, listed by scripts/export-surface/record-published.mjs`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
