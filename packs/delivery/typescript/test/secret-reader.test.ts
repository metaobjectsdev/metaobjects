// Which way a generated script reads a key, and what is said when a store's settings do not add up.
import { describe, expect, test } from "bun:test";
import type { ResolvedStore } from "@metaobjectsdev/sdk";
import { READER_ENVIRONMENT, READER_KEYS_AXI, placesProblem, readableKey, secretPlace, type SecretPlace } from "../src/index.js";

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
