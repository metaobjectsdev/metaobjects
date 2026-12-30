import { describe, expect, test } from "bun:test";
import { extractCoreFloor } from "./pack-core-floor-test.mjs";
import {
  assertPackRegistryTarget,
  newestPackRc,
  nextPackRcIter,
  packVersionRefusal,
  parseDryRunRegistry,
  siblingRc,
} from "./pack-prerelease.mjs";

describe("pack-core-floor-test helpers", () => {
  test("extractCoreFloor pulls the lowest X.Y.Z bound from bounded ranges", () => {
    expect(extractCoreFloor(">=1.3.0 <2.0.0")).toBe("1.3.0");
    expect(extractCoreFloor("^1.3.4")).toBe("1.3.4");
    expect(extractCoreFloor("~1.4.0")).toBe("1.4.0");
    expect(() => extractCoreFloor("")).toThrow();
    expect(() => extractCoreFloor(">=1.3 <2")).toThrow();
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

  test("packVersionRefusal takes a new line and a bumped version, and refuses a stale or behind one", () => {
    expect(packVersionRefusal("files", "0.1.0", { lastVersion: null, cmp: 1, changed: true })).toBeNull();
    expect(packVersionRefusal("files", "0.2.0", { lastVersion: "0.1.0", cmp: 1, changed: true })).toBeNull();
    expect(packVersionRefusal("files", "0.1.0", { lastVersion: "0.1.0", cmp: 0, changed: false })).toBeNull();
    expect(packVersionRefusal("files", "0.1.0", { lastVersion: "0.2.0", cmp: -1, changed: false })).toContain("behind the last released tag");
    expect(packVersionRefusal("files", "0.1.0", { lastVersion: "0.1.0", cmp: 0, changed: true })).toContain("already tagged as pack-files-v0.1.0");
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

  test("a sibling the registry holds no -rc.N of is a refusal, not a guess", () => {
    expect(siblingRc("config", ["0.1.0-rc.1", "0.1.0-rc.2"])).toBe("0.1.0-rc.2");
    expect(() => siblingRc("delivery", ["0.1.0", "1.2.3"])).toThrow(/no -rc.N of @metaobjectsdev\/pack-delivery: publish delivery first/);
    expect(() => siblingRc("delivery", [])).toThrow(/publish delivery first/);
  });
});
