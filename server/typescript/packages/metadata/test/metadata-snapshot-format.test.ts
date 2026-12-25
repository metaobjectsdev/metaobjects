// The metadata snapshot format, version 1 (ADR-0071, docs/features/metadata-snapshot-format.md).
//
// spec/metadata-snapshot.schema.json is the format and spec/metadata-snapshot.sample.json is a
// file in it. The sample must match the schema, its hash must cover its model, and a reader
// with only the core providers must be able to load it by the documented steps. The sample is
// a file as it was once written: it is not regenerated when the vocabulary grows, because an
// older snapshot must still be readable.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import Ajv2020 from "ajv/dist/2020";
import {
  InMemoryStringSource,
  MetaDataLoader,
  canonicalSerialize,
  composeRegistry,
  coreProviders,
  providerFromManifest,
  type RegistryManifest,
} from "../src/index.js";

interface Snapshot {
  header: Record<string, unknown>;
  model: Record<string, unknown>;
  vocabulary: RegistryManifest;
  facts: Record<string, { version: number; data: Record<string, unknown> }>;
}

function repoRoot(): string {
  let dir = import.meta.dir;
  while (!existsSync(join(dir, "spec", "metadata-snapshot.schema.json"))) {
    if (dirname(dir) === dir) throw new Error("repo root not found");
    dir = dirname(dir);
  }
  return dir;
}
const spec = join(repoRoot(), "spec");
const schema = JSON.parse(readFileSync(join(spec, "metadata-snapshot.schema.json"), "utf8")) as object;
const sampleText = readFileSync(join(spec, "metadata-snapshot.sample.json"), "utf8");
const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);

/** The sample, with one change made to it. */
function sample(change: (s: Snapshot) => void = () => {}): Snapshot {
  const s = JSON.parse(sampleText) as Snapshot;
  change(s);
  return s;
}
/** The canonical form of a model part: two-space JSON and one final newline, as `meta export` writes it. */
const canonicalText = (model: unknown): string => `${JSON.stringify(model, null, 2)}\n`;
const HASH = `sha256-${"0".repeat(64)}`;
/** Give the sample a `sources` block with one file, with `file` and `data` laid over it. */
const sources = (file: Record<string, unknown> = {}, data: Record<string, unknown> = {}) => (s: Snapshot): void => {
  const one = { path: "metaobjects/meta.a.json", from: "project", hash: HASH, names: ["acme::A"], ...file };
  s.facts["sources"] = { version: 1, data: { files: [one], ...data } };
};
const errorsOf = (doc: unknown): string => (validate(doc) ? "" : JSON.stringify(validate.errors, null, 2));

describe("metadata snapshot format, version 1", () => {
  test("the sample matches the schema and carries the vocabulary and facts", () => {
    const s = sample();
    expect(errorsOf(s)).toBe("");
    expect(s.vocabulary.types.length).toBeGreaterThan(0);
    expect(Object.keys(s.facts)).toContain("build");
    expect(s.header["metamodelVersion"]).toBe(s.vocabulary.metamodelVersion);
  });

  test("the hash covers the model part in canonical form", () => {
    const { header, model } = sample();
    const hash = createHash("sha256").update(canonicalText(model)).digest("hex");
    expect(header["modelHash"]).toBe(`sha256-${hash}`);
  });

  test("a reader with only the core providers loads the sample's model and writes it back unchanged", async () => {
    const { model, vocabulary } = sample();
    const text = canonicalText(model);
    const registry = composeRegistry([...coreProviders, providerFromManifest(vocabulary)], { validate: true });
    const { root, errors, warnings } = await new MetaDataLoader({ registry, strict: true }).load([
      new InMemoryStringSource(text, { id: "snapshot.json" }),
    ]);
    expect(errors.map((e) => e.message)).toEqual([]);
    expect(warnings).toEqual([]);
    expect(canonicalSerialize(root)).toBe(text);
  });

  test("a block the format does not name, and a later version of one it does, are valid and stay in the file", () => {
    const s = sample((x) => {
      x.facts["acme.licences"] = { version: 7, data: { seats: 12 } };
      x.facts["build"] = { version: 2, data: { commit: { hash: "abc", dirty: false } } };
    });
    expect(errorsOf(s)).toBe("");
    expect(s.facts["acme.licences"]).toEqual({ version: 7, data: { seats: 12 } });
  });

  test("a sources block is valid, and so is a file without one", () => {
    expect(sample().facts).not.toHaveProperty("sources");
    expect(errorsOf(sample(sources()))).toBe("");
    expect(errorsOf(sample(sources({ path: "meta..a.json", from: "outside", names: [] }, {
      repository: "acme/shop",
      project: ".",
      publishes: { "acme-common": { version: "1.1.0", metamodelVersion: "1.4", artifact: "a.json", integrity: HASH, packages: ["acme"], nodes: ["acme::A"] } },
    })))).toBe("");
  });

  test.each<[string, (s: Snapshot) => void]>([
    ["a missing part", (s) => { delete (s as Partial<Snapshot>).vocabulary; }],
    ["a fifth part", (s) => { (s as unknown as Record<string, unknown>)["rows"] = []; }],
    ["another format version", (s) => { s.header["formatVersion"] = 2; }],
    ["no model hash", (s) => { delete s.header["modelHash"]; }],
    ["a header key the format does not have", (s) => { s.header["token"] = "x"; }],
    ["a block with no version", (s) => { delete (s.facts["build"] as { version?: number }).version; }],
    ["a known block whose data is the wrong shape", (s) => { s.facts["build"]!.data["commit"] = 5; }],
    ["a declared purpose that is not there", (s) => { s.facts["runtime"]!.data = { purposeDeclared: true }; }],
    ["a purpose that is also marked not declared", (s) => { s.facts["runtime"]!.data = { purposeDeclared: false, purpose: "test" }; }],
    ["a listed environment whose owner is not a name", (s) => {
      s.facts["environments"] = { version: 1, data: { "acme::Live": { purpose: "production", owner: { email: "x" } } } };
    }],
    ["a sources block with no files", (s) => { s.facts["sources"] = { version: 1, data: {} }; }],
    ["a source file from a root", sources({ path: "/srv/app/meta.a.json" })],
    ["a source file from a drive", sources({ path: "C:/app/meta.a.json" })],
    ["a source file from a home folder", sources({ path: "~/app/meta.a.json" })],
    ["a source file above the folder it starts from", sources({ path: "../shared/meta.a.json" })],
    ["a source file from a fourth place", sources({ from: "home" })],
    ["a source file with no hash", sources({ hash: undefined })],
    ["a repository that is an address", sources({}, { project: ".", repository: "https://git.example.com/acme/shop" })],
    ["a repository with no project folder", sources({}, { repository: "acme/shop" })],
    ["a published package with no integrity", sources({}, { publishes: { "acme-common": { version: "1.1.0" } } })],
  ])("%s is refused", (_name, change) => {
    expect(errorsOf(sample(change))).not.toBe("");
  });
});
