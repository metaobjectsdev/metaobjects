// Which way a generated script reads a key, and what is said when a store's settings do not add up.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ResolvedStore } from "@metaobjectsdev/sdk";
import { READER_ENVIRONMENT, READER_KEYS_AXI, fileKeys, fileKeysReadme, placesProblem, readableKey, secretPlace, type SecretPlace } from "../src/index.js";

const store = (name: string, keys: Readonly<Record<string, string>>): ResolvedStore => ({ name, store: { product: "infisical", ...keys } }) as ResolvedStore;
const from = (name: string, key: string): SecretPlace => ({ reader: READER_ENVIRONMENT, store: name, key });

describe("one key", () => {
  test("is read from the environment unless the store says otherwise, whatever its product and with no project", () => {
    expect(secretPlace(store("vault", {}), "API_KEY")).toEqual(from("vault", "API_KEY"));
    expect(secretPlace(store("vault", { product: "openbao", reader: "environment" }), "API_KEY")).toEqual(from("vault", "API_KEY"));
  });

  test("is read with keys-axi where the store asks for it, in its own environment or the one of its name", () => {
    expect(secretPlace(store("prod", { project: "shop", env: "live", reader: "keys-axi" }), "API_KEY")).toEqual({ reader: READER_KEYS_AXI, store: "prod", key: "API_KEY", project: "shop", env: "live" });
    expect(secretPlace(store("prod", { project: "shop", reader: "keys-axi" }), "API_KEY")).toMatchObject({ env: "prod" });
  });

  test("has a name a shell can read, and in the environment one no script sets", () => {
    expect(readableKey(from("v", "API_KEY"))).toBe(true);
    for (const key of ["api-key", "1KEY", "TOKEN", "ENVIRONMENT", "RELEASE_VERSION"]) expect(readableKey(from("v", key))).toBe(false);
    expect(readableKey({ reader: READER_KEYS_AXI, key: "TOKEN" })).toBe(true);
  });
});

describe("the keys of one set of scripts", () => {
  test("two stores in one environment do not share a name; two environments may", () => {
    expect(placesProblem([{ name: "Production", places: [from("a", "API_KEY"), from("a", "API_KEY"), from("b", "OTHER")] }, { name: "Staging", places: [from("b", "API_KEY")] }])).toBeUndefined();
    expect(placesProblem([{ name: "Production", places: [from("b", "API_KEY"), from("a", "API_KEY")] }])).toBe(
      "key API_KEY is read from store a and from store b in Production, and the scripts read each from the environment variable API_KEY, which holds one value: keep one of them under another name",
    );
  });
});

describe("a private file on the machine that deploys", () => {
  const dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-delivery-file-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "my keys.env");
  const local = store("local", { product: "env-file", reader: "file", path });
  const place = (key: string): SecretPlace => secretPlace(local, key) as SecretPlace;
  const run = (text: string, keys: readonly string[], then: string, mode = 0o600, shell: readonly string[] = []) => {
    writeFileSync(path, text);
    chmodSync(path, mode);
    const lines = ["set -euo pipefail", "ENVIRONMENT=$1", ...fileKeys("sync-secrets", [{ name: "Production", places: keys.map(place) }]), then];
    return spawnSync("bash", [...shell, "-c", lines.join("\n"), "sync-secrets", "Production"], { encoding: "utf8", env: { PATH: process.env.PATH!, HOME: dir, API_KEY: "from-the-shell" } });
  };

  test("is named by its path, and after that its keys are the environment's", () => {
    expect(place("API_KEY")).toEqual({ reader: READER_ENVIRONMENT, store: "local", key: "API_KEY", file: path });
    expect(fileKeysReadme([place("B"), place("A")])).toEqual([expect.stringContaining("`A`, `B` from `")]);
  });

  test("needs a path from the root or the home directory, and an env-file store", () => {
    for (const keys of [{ product: "env-file" }, { product: "env-file", path: "keys.env" }]) expect(secretPlace(store("local", { ...keys, reader: "file" }), "K")).toEqual({ problem: expect.stringContaining("secrets.stores.local.path is ") });
    expect(secretPlace(store("vault", { reader: "file" }), "K")).toEqual({ problem: expect.stringContaining("reads an env-file store") });
  });

  test("adds nothing to a script that reads none", () => {
    expect(fileKeys("sync-secrets", [{ name: "Production", places: [from("vault", "API_KEY")] }])).toEqual([]);
  });

  test("fills the keys asked for, whatever the shell had, and exports none", () => {
    const r = run("API_KEY='it has $x and spaces'\nOTHER=not-asked\n", ["API_KEY"], 'printf "%s|%s|" "$API_KEY" "${OTHER:-}"; env | grep -c "it has" || true');
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe("it has $x and spaces||0\n");
  });

  test("says which key is not there, and leaves it unset", () => {
    const r = run("OTHER=value-of-other\n", ["API_KEY"], 'echo "[${API_KEY:-}]"');
    expect(r.stdout).toBe("[]\n");
    expect(r.stderr).toBe(`sync-secrets: API_KEY is not in ${path}, store local\n`);
  });

  test.each([0o644, 0o640, 0o620])("is refused when others can reach it (mode %o)", (mode) => {
    const r = run("API_KEY=value-of-key\n", ["API_KEY"], "echo went on", mode);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("chmod 600");
    expect(r.stderr).not.toContain("value-of-key");
  });

  test("is found from the home directory", () => {
    writeFileSync(join(dir, "k"), "API_KEY=home\n", { mode: 0o600 });
    const home = secretPlace(store("h", { product: "env-file", reader: "file", path: "~/k" }), "API_KEY") as SecretPlace;
    const script = ["set -eu", "ENVIRONMENT=P", ...fileKeys("s", [{ name: "P", places: [home] }]), 'echo "$API_KEY"'].join("\n");
    expect(spawnSync("bash", ["-c", script], { encoding: "utf8", env: { PATH: process.env.PATH!, HOME: dir } }).stdout).toBe("home\n");
  });
});
