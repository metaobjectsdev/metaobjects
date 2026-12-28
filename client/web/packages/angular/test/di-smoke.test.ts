import "./setup.js";
import { describe, test, expect } from "bun:test";
import { Injector } from "@angular/core";
import { EntityFetcherToken } from "../src/entity-fetcher.token.js";
import { CellRendererRegistry } from "../src/cell-renderer.registry.js";

describe("EntityFetcherToken", () => {
  test("throws a helpful error when nothing provided it", () => {
    const injector = Injector.create({ providers: [] });
    // The token declares no factory, so Angular's stock NullInjectorError fires; its
    // message carries the token description ("metaobjects.EntityFetcher").
    expect(() => injector.get(EntityFetcherToken)).toThrow(/No provider for.*EntityFetcher/);
  });
});

describe("CellRendererRegistry", () => {
  test("registers, resolves and clears a component class", () => {
    const registry = new CellRendererRegistry();
    class FakeRenderer {
      value: unknown = null;
    }
    expect(registry.resolve("currency")).toBeNull();
    registry.register("currency", FakeRenderer as never);
    expect(registry.resolve("currency")).toBe(FakeRenderer as never);
    registry.clear();
    expect(registry.resolve("currency")).toBeNull();
  });
});
