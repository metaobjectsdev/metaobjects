import { describe, expect, test } from "bun:test";
import { extractCoreFloor, floorCoreDependencies } from "./pack-core-floor-test.mjs";
import {
  assertPackRegistryTarget,
  checkPackVersionGate,
  compareSemver,
  newestPackRc,
  nextPackRcIter,
  parseDryRunRegistry,
  pinSiblingPackVersions,
  preparePackPackageJson,
} from "./pack-prerelease.mjs";

describe("pack-core-floor-test helpers", () => {
  test("extractCoreFloor pulls the lowest X.Y.Z bound from bounded ranges", () => {
    expect(extractCoreFloor(">=1.3.0 <2.0.0")).toBe("1.3.0");
    expect(extractCoreFloor("^1.3.4")).toBe("1.3.4");
    expect(extractCoreFloor("~1.4.0")).toBe("1.4.0");
    expect(() => extractCoreFloor("")).toThrow();
    expect(() => extractCoreFloor(">=1.3 <2")).toThrow();
  });

  test("floorCoreDependencies pins core peerDependencies and skips sibling packs", () => {
    const deps = floorCoreDependencies(
      {
        peerDependencies: {
          "@metaobjectsdev/metadata": ">=1.3.0 <2.0.0",
          "@metaobjectsdev/codegen-ts": ">=1.3.0 <2.0.0",
          "@metaobjectsdev/pack-config": ">=0.1.0 <1.0.0",
          ajv: "^8.0.0",
        },
      },
      "1.3.0",
    );
    expect(deps).toEqual({
      "@metaobjectsdev/metadata": "1.3.0",
      "@metaobjectsdev/codegen-ts": "1.3.0",
    });
  });
});

describe("pack-prerelease safety gates", () => {
  test("assertPackRegistryTarget rejects every public registry and mismatched hosts", () => {
    expect(() => assertPackRegistryTarget("https://registry.npmjs.org/", "registry.npmjs.org", "npm")).toThrow(/PUBLIC/);
    expect(() => assertPackRegistryTarget("https://pypi.org/simple", "pypi.org", "pypi")).toThrow(/PUBLIC/);
    expect(() => assertPackRegistryTarget("https://other.example.com/npm/", "git.internal:3000", "npm")).toThrow(
      /configured registry/,
    );
    expect(assertPackRegistryTarget("https://git.internal:3000/api/packages/me/npm/", "git.internal:3000", "npm")).toBe(
      "https://git.internal:3000/api/packages/me/npm/",
    );
    expect(assertPackRegistryTarget("http://127.0.0.1:3000/api/packages/me/npm/", "git.internal:3000", "npm")).toBe(
      "http://127.0.0.1:3000/api/packages/me/npm/",
    );
  });

  test("compareSemver orders major, minor, and patch numerically", () => {
    expect(compareSemver("0.1.0", "0.2.0")).toBe(-1);
    expect(compareSemver("0.10.0", "0.2.0")).toBe(1);
    expect(compareSemver("1.3.0", "1.3.0")).toBe(0);
  });

  test("checkPackVersionGate allows initial line and bumped versions, refuses stale or behind versions", () => {
    expect(
      checkPackVersionGate({
        packName: "files",
        manifestVersion: "0.1.0",
        tags: [],
        hasChangesSinceTag: true,
      }),
    ).toEqual({ ok: true, lastTag: null });

    expect(
      checkPackVersionGate({
        packName: "files",
        manifestVersion: "0.2.0",
        tags: ["pack-files-v0.1.0", "pack-config-v0.9.0"],
        hasChangesSinceTag: true,
      }),
    ).toEqual({ ok: true, lastTag: "pack-files-v0.1.0" });

    const behind = checkPackVersionGate({
      packName: "files",
      manifestVersion: "0.1.0",
      tags: ["pack-files-v0.2.0"],
      hasChangesSinceTag: false,
    });
    expect(behind.ok).toBe(false);
    expect(behind.reason).toContain("behind last released tag");

    const unchangedVersionWithDiff = checkPackVersionGate({
      packName: "files",
      manifestVersion: "0.1.0",
      tags: ["pack-files-v0.1.0"],
      hasChangesSinceTag: true,
    });
    expect(unchangedVersionWithDiff.ok).toBe(false);
    expect(unchangedVersionWithDiff.reason).toContain("already tagged as pack-files-v0.1.0");
  });

  test("nextPackRcIter skips numbers burned on either private or public registries", () => {
    expect(nextPackRcIter({ baseVersion: "0.1.0", privateVersions: [], publicVersions: [] })).toBe(1);
    expect(
      nextPackRcIter({
        baseVersion: "0.1.0",
        privateVersions: ["0.1.0-rc.1", "0.1.0-rc.3", "0.2.0-rc.9"],
        publicVersions: ["0.1.0-rc.4"],
      }),
    ).toBe(5);
  });

  test("preparePackPackageJson drops private flag, sets rc version, and includes CHANGELOG.md", () => {
    const orig = {
      name: "@metaobjectsdev/pack-files",
      version: "0.1.0",
      private: true,
      files: ["dist", "README.md"],
    };
    const next = preparePackPackageJson(orig, "0.1.0-rc.2");
    expect("private" in next).toBe(false);
    expect(next.version).toBe("0.1.0-rc.2");
    expect(next.files).toEqual(["dist", "README.md", "CHANGELOG.md"]);
    // Original object is never mutated.
    expect(orig.private).toBe(true);
    expect(orig.files).toEqual(["dist", "README.md"]);
  });

  test("parseDryRunRegistry reads Registry line from bun publish --dry-run output", () => {
    const sample = [
      "bun publish v1.3.14",
      "packed 14.2KB @metaobjectsdev/pack-files@0.1.0-rc.1",
      "Registry: https://git.internal:3000/api/packages/me/npm/",
    ].join("\n");
    expect(parseDryRunRegistry(sample)).toBe("https://git.internal:3000/api/packages/me/npm/");
    expect(parseDryRunRegistry("no registry line")).toBeNull();
  });
});

describe("sibling pack version pinning", () => {
  test("newestPackRc picks the highest -rc.N, numerically, and skips what is not one", () => {
    expect(newestPackRc([])).toBeNull();
    expect(newestPackRc(["latest", "0.1.0", "0.1.0-rc.1", "0.1.0-rc.10", "0.2.0-rc.2"])).toBe("0.2.0-rc.2");
    expect(newestPackRc(["0.1.0-rc.2", "0.1.0-rc.10"])).toBe("0.1.0-rc.10");
    expect(newestPackRc(["0.9.0-rc.1", "0.10.0-rc.1"])).toBe("0.10.0-rc.1");
    expect(newestPackRc(["not-a-version", "1.2.3"])).toBeNull();
  });

  test("preparePackPackageJson names the exact private version of each workspace:* sibling", () => {
    const orig = {
      name: "@metaobjectsdev/pack-cloudflare",
      version: "0.1.0",
      dependencies: {
        "@metaobjectsdev/pack-config": "workspace:*",
        "@metaobjectsdev/pack-delivery": "workspace:*",
        ajv: "^8.20.0",
      },
    };
    const next = preparePackPackageJson(orig, "0.1.0-rc.1", {
      "@metaobjectsdev/pack-config": ["0.1.0-rc.1", "0.1.0-rc.2"],
      "@metaobjectsdev/pack-delivery": ["0.1.0-rc.5"],
    });
    expect(next.dependencies).toEqual({
      "@metaobjectsdev/pack-config": "0.1.0-rc.2",
      "@metaobjectsdev/pack-delivery": "0.1.0-rc.5",
      ajv: "^8.20.0",
    });
    // The original manifest is never mutated.
    expect(orig.dependencies["@metaobjectsdev/pack-config"]).toBe("workspace:*");
    // A sibling that is not workspace:* is left alone, whatever the registry holds.
    const ranged = pinSiblingPackVersions(
      { name: "@metaobjectsdev/pack-x", dependencies: { "@metaobjectsdev/pack-delivery": ">=0.1.0 <0.2.0" } },
      {},
    );
    expect(ranged.dependencies).toEqual({ "@metaobjectsdev/pack-delivery": ">=0.1.0 <0.2.0" });
  });

  test("a sibling the registry holds no -rc.N of is a refusal, not a guess", () => {
    const pkg = { name: "@metaobjectsdev/pack-cloudflare", dependencies: { "@metaobjectsdev/pack-delivery": "workspace:*" } };
    expect(() => preparePackPackageJson(pkg, "0.1.0-rc.1", { "@metaobjectsdev/pack-delivery": ["0.1.0", "1.2.3"] })).toThrow(
      /no -rc.N of it: publish @metaobjectsdev\/pack-delivery first/,
    );
    expect(() => preparePackPackageJson(pkg, "0.1.0-rc.1", {})).toThrow(/publish @metaobjectsdev\/pack-delivery first/);
  });
});
