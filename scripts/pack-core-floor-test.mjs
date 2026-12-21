#!/usr/bin/env bun
/**
 * ADR-0069 §8 — Lowest-published-core compatibility test for an independent pack.
 *
 * Installs the pack's packed tarball against the LOWEST published core version
 * allowed by `packs/<name>/pack.json` (`ports.typescript.core`, e.g. `1.3.0` for
 * `>=1.3.0 <2.0.0`) in an isolated scratch directory outside the repo, then loads
 * the pack's provider against that published core and runs a real smoke check.
 *
 * Usage:
 *   bun scripts/pack-core-floor-test.mjs <pack-name> [--core-version <X.Y.Z>]
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(fileURLToPath(new URL("..", import.meta.url)));

/** Extract the lowest X.Y.Z version floor from a bounded SemVer range (e.g. `>=1.3.0 <2.0.0` -> `1.3.0`). */
export function extractCoreFloor(range) {
  if (typeof range !== "string" || range.trim() === "") {
    throw new Error(`extractCoreFloor: range must be a non-empty string, got ${JSON.stringify(range)}`);
  }
  const match = range.match(/(?:>=|\^|~)?\s*(\d+\.\d+\.\d+)/);
  if (!match) {
    throw new Error(`extractCoreFloor: could not extract an X.Y.Z floor from range "${range}"`);
  }
  return match[1];
}

/** Collect core `@metaobjectsdev/*` peer dependencies (excluding sibling packs) pinned to `coreFloor`. */
export function floorCoreDependencies(pkg, coreFloor) {
  const peers = pkg.peerDependencies ?? {};
  const deps = {};
  for (const [name] of Object.entries(peers)) {
    if (!name.startsWith("@metaobjectsdev/")) continue;
    if (name.startsWith("@metaobjectsdev/pack-")) continue;
    deps[name] = coreFloor;
  }
  if (!deps["@metaobjectsdev/metadata"]) {
    deps["@metaobjectsdev/metadata"] = coreFloor;
  }
  return deps;
}

function runCmd(cmd, args, cwd, env = process.env) {
  return execFileSync(cmd, args, { cwd, env, encoding: "utf8", stdio: "pipe" });
}

export function runCoreFloorTest(packName, opts = {}) {
  const root = opts.root ?? REPO_ROOT;
  const packDir = join(root, "packs", packName);
  const manifestPath = join(packDir, "pack.json");
  const tsDir = join(packDir, "typescript");
  const pkgPath = join(tsDir, "package.json");

  if (!existsSync(manifestPath)) throw new Error(`pack ${packName}: missing ${manifestPath}`);
  if (!existsSync(pkgPath)) throw new Error(`pack ${packName}: no TypeScript port at ${tsDir}`);

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const tsPort = manifest.ports?.typescript;
  if (!tsPort?.core || !tsPort?.package) {
    throw new Error(`pack ${packName}: pack.json is missing ports.typescript.core or ports.typescript.package`);
  }

  const coreFloor = opts.coreVersion ?? extractCoreFloor(tsPort.core);
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const coreDeps = floorCoreDependencies(pkg, coreFloor);

  // Build the pack in-tree first so dist/ is current.
  runCmd("bun", ["run", "build"], tsDir);

  const scratch = mkdtempSync(join(tmpdir(), `mo-pack-floor-${packName}-`));
  try {
    const packOut = join(scratch, "tarballs");
    mkdirSync(packOut, { recursive: true });
    runCmd("bun", ["pm", "pack", "--destination", packOut], tsDir);
    const tarballs = readdirSync(packOut).filter((f) => f.endsWith(".tgz"));
    if (tarballs.length !== 1) {
      throw new Error(`pack ${packName}: expected 1 packed tarball, found ${tarballs.length}`);
    }
    const tarballPath = join(packOut, tarballs[0]);

    const appDir = join(scratch, "consumer");
    mkdirSync(appDir, { recursive: true });
    const appPkg = {
      name: `mo-pack-floor-check-${packName}`,
      private: true,
      type: "module",
      dependencies: {
        ...coreDeps,
        [tsPort.package]: `file:${tarballPath}`,
      },
    };
    writeFileSync(join(appDir, "package.json"), JSON.stringify(appPkg, null, 2) + "\n", "utf8");

    // Install published core floor packages + local pack tarball in complete isolation.
    runCmd("bun", ["install", "--no-cache"], appDir);

    const hasCodegen = Boolean(coreDeps["@metaobjectsdev/codegen-ts"]);
    const smokeLines = [
      `import { buildRegistryManifest, composeRegistry, coreProviders, MetaDataLoader } from "@metaobjectsdev/metadata";`,
      `import * as packMod from ${JSON.stringify(tsPort.package)};`,
      `const expectedId = ${JSON.stringify(manifest.id)};`,
      `if (!packMod.provider || packMod.provider.id !== expectedId) {`,
      `  throw new Error("provider.id mismatch: got " + packMod.provider?.id + ", expected " + expectedId);`,
      `}`,
      `const reg = composeRegistry([...coreProviders, packMod.provider]);`,
      `const m = buildRegistryManifest(reg);`,
      `if (m.types.length === 0) throw new Error("empty composed manifest");`,
    ];

    if (hasCodegen) {
      smokeLines.push(
        `if (typeof packMod.recordCodecFile === "function") {`,
        `  const { runGen } = await import("@metaobjectsdev/codegen-ts");`,
        `  const { mkdtempSync, rmSync } = await import("node:fs");`,
        `  const { join } = await import("node:path");`,
        `  const { tmpdir } = await import("node:os");`,
        `  const { pathToFileURL } = await import("node:url");`,
        `  const doc = JSON.stringify({`,
        `    "metadata.root": {`,
        `      package: "floor::smoke",`,
        `      children: [{`,
        `        "object.value": {`,
        `          name: "SmokeRecord",`,
        `          children: [`,
        `            { "field.timestamp": { name: "occurredAt", "@required": true, "@fileKey": "ts", "@fileFormat": "unixSeconds" } },`,
        `            { "field.boolean": { name: "enabled", "@default": true, "@fileFormat": "onOff" } }`,
        `          ]`,
        `        }`,
        `      }]`,
        `    }`,
        `  });`,
        `  const loaded = await MetaDataLoader.fromString(doc, "json", { registry: reg, strict: true });`,
        `  if (loaded.errors.length > 0 || !loaded.root) throw new Error("strict load failed: " + loaded.errors.map((e) => e.message).join("; "));`,
        `  const outDir = mkdtempSync(join(tmpdir(), "mo-floor-out-"));`,
        `  try {`,
        `    await runGen({ metadata: loaded.root, config: { outDir, generators: [packMod.recordCodecFile()] } });`,
        `    const codec = await import(pathToFileURL(join(outDir, "SmokeRecord.codec.ts")).href);`,
        `    const dec = codec.decodeSmokeRecord({ ts: 1766188800, enabled: "off" });`,
        `    if (!dec.ok || dec.value.occurredAt !== "2025-12-20T00:00:00Z" || dec.value.enabled !== false) {`,
        `      throw new Error("decode mismatch: " + JSON.stringify(dec));`,
        `    }`,
        `    const enc = codec.encodeSmokeRecord(dec.value);`,
        `    if (enc.ts !== 1766188800 || enc.enabled !== "off") {`,
        `      throw new Error("encode mismatch: " + JSON.stringify(enc));`,
        `    }`,
        `    const kv = codec.parseSmokeRecordKeyValue("ts=1766188800\\nenabled=on\\n");`,
        `    if (!kv.ok || kv.value.enabled !== true) throw new Error("kv parse mismatch: " + JSON.stringify(kv));`,
        `  } finally {`,
        `    rmSync(outDir, { recursive: true, force: true });`,
        `  }`,
        `}`,
      );
    }

    smokeLines.push(`console.log("OK floor=" + ${JSON.stringify(coreFloor)} + " pack=" + ${JSON.stringify(tsPort.package)});`);
    writeFileSync(join(appDir, "smoke.mjs"), smokeLines.join("\n") + "\n", "utf8");

    const out = runCmd("bun", ["smoke.mjs"], appDir);
    return { packName, packageName: tsPort.package, coreFloor, output: out.trim() };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const packName = argv.find((a, i) => !a.startsWith("--") && argv[i - 1] !== "--core-version");
  const floorIdx = argv.indexOf("--core-version");
  const coreVersion = floorIdx !== -1 ? argv[floorIdx + 1] : undefined;
  if (!packName) {
    console.error("Usage: bun scripts/pack-core-floor-test.mjs <pack-name> [--core-version <X.Y.Z>]");
    process.exit(2);
  }
  const res = runCoreFloorTest(packName, { coreVersion });
  console.log(`\x1b[32m✓\x1b[0m pack ${res.packName} (${res.packageName}) passed lowest-core floor test against ${res.coreFloor}`);
}
