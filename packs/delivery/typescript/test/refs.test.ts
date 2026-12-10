// The pack's reference helpers. resolveIn and checkRefs must find what the loader finds
// (its reference facet's lookup), and checkRefs must say why a reference does not resolve:
// a node of another kind, two nodes of the wanted kinds, or nothing.
import { describe, expect, it } from "bun:test";
import {
  InMemoryStringSource,
  MetaDataLoader,
  composeRegistry,
  coreProviders,
  type MetaData,
  type ValidationContext,
} from "@metaobjectsdev/metadata";
import { checkRefs, resolveIn } from "../src/refs.js";

const MODEL = {
  "metadata.root": {
    package: "acme::g",
    children: [
      { "object.entity": { name: "Game" } },
      { "system.software": { name: "Game", children: [{ "app.service": { name: "server" } }] } },
      {
        "system.software": {
          name: "Shop",
          children: [
            { "app.service": { name: "api" } },
            { "app.service": { name: "store" } },
            { "resource.rdb": { name: "store" } },
            { "resource.rdb": { name: "db" } },
            { "resource.keyValue": { name: "cache" } },
          ],
        },
      },
      { "system.software": { name: "Other", children: [{ "app.job": { name: "nightly" } }] } },
    ],
  },
};

async function load(): Promise<MetaData> {
  const registry = composeRegistry([...coreProviders]);
  const res = await new MetaDataLoader({ registry, strict: true }).load([
    new InMemoryStringSource(JSON.stringify(MODEL), { id: "g.json", format: "json" }),
  ]);
  expect(res.errors.map((e) => e.message)).toEqual([]);
  return res.root!;
}

function at(root: MetaData, system: string, type: string, name: string): MetaData {
  const sys = root.children().find((c) => c.type === "system" && c.name === system)!;
  return sys.children().find((c) => c.type === type && c.name === name)!;
}

/** checkRefs over `values`, set as the referrer's `needs`, with the messages it reports. */
function check(from: MetaData, values: string[], kinds: string[]): string[] {
  const messages: string[] = [];
  const ctx = { error: (_code: string, _node: MetaData, message: string) => messages.push(message) };
  const attr = "needs";
  const probe = Object.create(from) as MetaData;
  probe.attr = ((name: string) => (name === attr ? values : from.attr(name))) as MetaData["attr"];
  checkRefs(probe, attr, kinds, "ERR_TEST", ctx as unknown as ValidationContext);
  return messages;
}

describe("resolveIn", () => {
  it("finds a bare name in the referrer's own system, by kind and by subtype", async () => {
    const root = await load();
    const api = at(root, "Shop", "app", "api");
    expect(resolveIn(api, "needs", "db", ["resource"])).toBe(at(root, "Shop", "resource", "db"));
    expect(resolveIn(api, "needs", "db", ["resource.rdb"])).toBe(at(root, "Shop", "resource", "db"));
    expect(resolveIn(api, "needs", "cache", ["resource.rdb"])).toBeUndefined();
  });

  it("finds `System.child` from another system", async () => {
    const root = await load();
    const nightly = at(root, "Other", "app", "nightly");
    expect(resolveIn(nightly, "needs", "Shop.db", ["resource"])).toBe(at(root, "Shop", "resource", "db"));
    expect(resolveIn(nightly, "needs", "db", ["resource"])).toBeUndefined();
  });

  it("picks the node of the wanted kind when an app and a resource share a name, and neither when both are wanted", async () => {
    const root = await load();
    const api = at(root, "Shop", "app", "api");
    expect(resolveIn(api, "needs", "store", ["resource"])).toBe(at(root, "Shop", "resource", "store"));
    expect(resolveIn(api, "needs", "store", ["app"])).toBe(at(root, "Shop", "app", "store"));
    expect(resolveIn(api, "needs", "store", ["resource", "app"])).toBeUndefined();
  });

  it("follows the loader where a system shares its name with a top-level entity: `Game.server` resolves to nothing", async () => {
    // The loader's rule 3 needs exactly one top-level node under the owner's name, of any type.
    const root = await load();
    const nightly = at(root, "Other", "app", "nightly");
    expect(resolveIn(nightly, "needs", "Game.server", ["app"])).toBeUndefined();
  });
});

describe("checkRefs", () => {
  it("reports nothing for references that resolve", async () => {
    const root = await load();
    expect(check(at(root, "Shop", "app", "api"), ["db", "cache"], ["resource"])).toEqual([]);
  });

  it("names the node of another kind a reference reaches", async () => {
    const root = await load();
    const [msg] = check(at(root, "Shop", "app", "api"), ["cache"], ["resource.rdb"]);
    expect(msg).toContain('"cache" resolves to resource.keyValue, not a resource.rdb.');
  });

  it("reports a name two nodes of the wanted kinds share as ambiguous, not as unresolved", async () => {
    const root = await load();
    const [msg] = check(at(root, "Shop", "app", "api"), ["store"], ["resource", "app"]);
    expect(msg).toContain("is ambiguous: it names");
    expect(msg).toContain("resource.rdb");
    expect(msg).toContain("app.service");
  });

  it("tells a bare name that misses how a node inside another system is named", async () => {
    const root = await load();
    const [msg] = check(at(root, "Other", "app", "nightly"), ["db"], ["resource"]);
    expect(msg).toContain('"db" does not resolve to a resource. A node inside a system is named System.db.');
  });
});
