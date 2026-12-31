// Runs the Quillhaven systems corpus (fixtures/systems-conformance/quillhaven/, ADR-0070)
// against the TypeScript reference implementation. Every port ships an equivalent runner
// reading the same files; the corpus README is the contract.
//
// Four arms:
//   1. Publish: each entry of publish.json goes through the shared-model engine from its
//      own repository, alone, and must produce exactly the snapshot every consumer has
//      committed (and the lock entry that pins it). The three `…::api` entries are the
//      "contract packages stand alone" assertion: each publishes from its own file.
//   2. Reader: each repository loads from its own root with only its own dependencies,
//      and serializes to expected/<repo>.canonical.json.
//   3. Packages: every package reads the same whoever loads it. Each package's document,
//      cut from every root that loads it, equals expected/packages/<package>.json.
//   4. Rules: each repository, loaded from its own root, raises no finding from the model
//      rules `meta verify` runs (the systems provider's, over its own sources), nor from the
//      business-rules gate under its own `rules` and `verify` settings.
//   5. Cases: each entry of cases.json applied to a scratch copy of one repository. A
//      "load" case is judged by the loader; a "verify" case loads clean and is judged by
//      the model rules, a "rules" case by the business-rules gate under the repository's
//      settings; either pins every finding as (severity, code, path).
//
// UPDATE_SYSTEMS_CONFORMANCE=1 rewrites what the engine produces (snapshots, locks,
// artifacts/, expected/) instead of comparing. Review the diff: it is the contract.
import { afterAll, describe, expect, test } from "bun:test";
import { proveCase, proveTogether } from "@metaobjectsdev/conformance/proof";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  type MetaData,
  type MetaRoot,
  METAMODEL_VERSION,
  packageOfResolutionKey,
  rulesSettingsOf,
  serializeSharedDocument,
} from "@metaobjectsdev/metadata";
import {
  DEFAULT_METAOBJECTS_DIR,
  DEPS_DIR,
  LOCK_FILE,
  type Lock,
  type LockEntry,
  ConfigSchema,
  loadMemory,
  resolveCollection,
  sha256Integrity,
  writeLock,
} from "@metaobjectsdev/sdk";
import { buildSharedModel, renderSharedModelFiles } from "@metaobjectsdev/codegen-ts";
import { checkModelRules } from "../src/lib/model-rules-check.js";
import { checkRules } from "../src/lib/rules-check.js";

const CORPUS = resolve(import.meta.dir, "../../../../../fixtures/systems-conformance/quillhaven");
const REPOS = join(CORPUS, "repos");
const UPDATE = process.env.UPDATE_SYSTEMS_CONFORMANCE === "1";
const CONFIG_FILE = "config.json";

interface Publish {
  readonly repo: string;
  readonly name: string;
  readonly files: readonly string[];
  readonly include: readonly string[];
  readonly version: string;
}

interface DependencySpec {
  readonly name: string;
  readonly path: string;
}

/** One node in a file, by the steps from the document root: `type.subType:name`, or
 *  `type.subType#n` for the n-th (from 0) child of that type and subtype. */
type NodePath = readonly string[];

type Change =
  | { readonly op: "set"; readonly file: string; readonly node: NodePath; readonly attr: string; readonly value: unknown }
  | { readonly op: "unset"; readonly file: string; readonly node: NodePath; readonly attr: string }
  | { readonly op: "addChild"; readonly file: string; readonly node: NodePath; readonly child: Record<string, unknown> }
  | { readonly op: "removeNode"; readonly file: string; readonly node: NodePath }
  | { readonly op: "deleteFile"; readonly file: string }
  | { readonly op: "addDependency"; readonly dependency: DependencySpec; readonly artifact: string };

interface Case {
  readonly name: string;
  readonly repo: string;
  readonly stage: string;
  readonly changes: readonly Change[];
  readonly expectError?: string;
  readonly expectCanonical?: string;
  /** A verify case: every finding of the model rules, in order. A rules case: of the rules gate. */
  readonly expectFindings?: readonly Finding[];
  /** A case the design asks for that main does not do yet: skipped, with the reason. */
  readonly knownGap?: string;
}

interface Finding {
  readonly severity: string;
  readonly code: string;
  readonly path?: string;
}

const STAGE_LOAD = "load";
const STAGE_VERIFY = "verify";
const STAGE_RULES = "rules";

/** The model rules' findings over a loaded root, as (severity, code, path). */
function findings(root: MetaRoot): Finding[] {
  return checkModelRules(root).diagnostics.map((d) => ({
    severity: d.severity,
    code: d.code,
    ...(d.path !== undefined ? { path: d.path } : {}),
  }));
}

/** The business-rules gate's findings over a loaded root, under the repository's own `rules`
 *  and `verify` settings, read through the real config schema. */
function rulesFindings(root: MetaRoot, repoDir: string): Finding[] {
  const config = ConfigSchema.parse(readJson<unknown>(join(repoDir, DEFAULT_METAOBJECTS_DIR, CONFIG_FILE)));
  return checkRules(root, rulesSettingsOf(config)).diagnostics.map((d) => ({
    severity: d.severity,
    code: d.code,
    ...(d.path !== undefined ? { path: d.path } : {}),
  }));
}

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;
const publishes = readJson<{ publishes: Publish[] }>(join(CORPUS, "publish.json")).publishes;
const cases = readJson<{ cases: Case[] }>(join(CORPUS, "cases.json")).cases;
const baseFindings = readJson<Record<string, readonly Finding[]>>(join(CORPUS, "expected", "base-findings.json"));
const repos = readdirSync(REPOS).sort();

function dependenciesOf(repoDir: string): DependencySpec[] {
  const config = readJson<{ dependencies?: DependencySpec[] }>(join(repoDir, DEFAULT_METAOBJECTS_DIR, CONFIG_FILE));
  return config.dependencies ?? [];
}

function snapshotPath(repoDir: string, name: string, artifact: string): string {
  return join(repoDir, DEFAULT_METAOBJECTS_DIR, DEPS_DIR, name, artifact);
}

/** The lock entry a `meta deps sync` writes for an artifact: read off the artifact itself. */
function lockEntryFor(artifactBytes: string, artifact: string, version: string, path: string): LockEntry {
  const doc = JSON.parse(artifactBytes) as Record<string, { children: Record<string, { name: string; package: string }>[] }>;
  const nodes = Object.values(doc)[0]!.children.map((c) => {
    const body = Object.values(c)[0]!;
    return `${body.package}::${body.name}`;
  });
  const sorted = (xs: string[]) => [...new Set(xs)].sort();
  return {
    version,
    metamodelVersion: METAMODEL_VERSION,
    artifact,
    integrity: sha256Integrity(artifactBytes),
    packages: sorted(nodes.map(packageOfResolutionKey)),
    nodes: sorted(nodes),
    resolvedFrom: { path },
  };
}

async function load(repoDir: string): Promise<MetaRoot> {
  const collection = await resolveCollection(repoDir, { explicitDir: repoDir });
  return loadMemory(repoDir, {
    files: collection.files,
    fileIds: collection.fileIds,
    importedPackages: collection.importedPackages,
    importedPackageOwners: collection.importedPackageOwners,
    importedNodes: collection.importedNodes,
  });
}

/** Every top-level node of the loaded root. ADR-0039 sanctioned own-only case: the root has
 *  no super chain, so its own children are its effective children. */
function topLevel(root: MetaRoot): readonly MetaData[] {
  return root.ownChildren();
}

function packageDocuments(root: MetaRoot): Map<string, string> {
  const byPackage = new Map<string, MetaData[]>();
  for (const node of topLevel(root)) {
    const pkg = packageOfResolutionKey(node.resolutionKey());
    byPackage.set(pkg, [...(byPackage.get(pkg) ?? []), node]);
  }
  return new Map([...byPackage].map(([pkg, nodes]) => [pkg, serializeSharedDocument(nodes)]));
}

function packageFile(pkg: string): string {
  return join(CORPUS, "expected", "packages", `${pkg.replaceAll("::", ".")}.json`);
}

function compareOrWrite(path: string, got: string): void {
  if (UPDATE) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, got);
    return;
  }
  expect(got).toBe(readFileSync(path, "utf8"));
}

async function publish(p: Publish): Promise<{ artifact: string; artifactName: string }> {
  const model = await buildSharedModel({
    name: p.name,
    files: p.files.map((f) => join(REPOS, p.repo, f)),
    include: p.include,
  });
  const { artifact } = renderSharedModelFiles(model, p.version);
  return { artifact: artifact.content, artifactName: artifact.path };
}

// ---- case application -------------------------------------------------------------------

type YamlMap = Record<string, unknown>;

function stepMatches(key: string, body: unknown, step: string, index: Map<string, number>): boolean {
  const hash = step.indexOf("#");
  if (hash !== -1) {
    const fused = step.slice(0, hash);
    if (key !== fused) return false;
    const seen = index.get(fused) ?? 0;
    index.set(fused, seen + 1);
    return seen === Number(step.slice(hash + 1));
  }
  const colon = step.indexOf(":");
  return key === step.slice(0, colon) && (body as YamlMap | null)?.name === step.slice(colon + 1);
}

function findNode(doc: YamlMap, path: NodePath): { body: YamlMap; parent: unknown[]; at: number } {
  let children = (doc.metadata as YamlMap).children as unknown[];
  let found: { body: YamlMap; parent: unknown[]; at: number } | undefined;
  for (const step of path) {
    const index = new Map<string, number>();
    const at = children.findIndex((item) => {
      const [key, body] = Object.entries(item as YamlMap)[0]!;
      return stepMatches(key, body, step, index);
    });
    if (at === -1) throw new Error(`no node at step "${step}" of [${path.join(" / ")}]`);
    const body = Object.values(children[at] as YamlMap)[0] as YamlMap;
    found = { body, parent: children, at };
    children = (body.children as unknown[] | undefined) ?? [];
  }
  if (found === undefined) throw new Error("a node path names at least one step");
  return found;
}

function editFile(repoDir: string, file: string, edit: (doc: YamlMap) => void): void {
  const path = join(repoDir, file);
  const doc = Bun.YAML.parse(readFileSync(path, "utf8")) as YamlMap;
  edit(doc);
  // JSON is YAML: the edited document is written back as JSON text under the same name.
  writeFileSync(path, JSON.stringify(doc, null, 2) + "\n");
}

function apply(repoDir: string, change: Change): void {
  switch (change.op) {
    case "set":
      editFile(repoDir, change.file, (doc) => {
        findNode(doc, change.node).body[change.attr] = change.value;
      });
      return;
    case "unset":
      editFile(repoDir, change.file, (doc) => {
        const { body } = findNode(doc, change.node);
        if (!(change.attr in body)) throw new Error(`no "${change.attr}" to unset`);
        delete body[change.attr];
      });
      return;
    case "addChild":
      editFile(repoDir, change.file, (doc) => {
        const { body } = findNode(doc, change.node);
        body.children = [...((body.children as unknown[] | undefined) ?? []), change.child];
      });
      return;
    case "removeNode":
      editFile(repoDir, change.file, (doc) => {
        const { parent, at } = findNode(doc, change.node);
        parent.splice(at, 1);
      });
      return;
    case "deleteFile":
      rmSync(join(repoDir, change.file));
      return;
    case "addDependency": {
      const configPath = join(repoDir, DEFAULT_METAOBJECTS_DIR, CONFIG_FILE);
      const config = readJson<{ dependencies?: DependencySpec[] }>(configPath);
      config.dependencies = [...(config.dependencies ?? []), change.dependency];
      writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");
      const bytes = readFileSync(join(CORPUS, change.artifact), "utf8");
      const artifact = `${change.dependency.name}.metaobjects.json`;
      const snapshot = snapshotPath(repoDir, change.dependency.name, artifact);
      mkdirSync(dirname(snapshot), { recursive: true });
      writeFileSync(snapshot, bytes);
      const lockPath = join(repoDir, DEFAULT_METAOBJECTS_DIR, LOCK_FILE);
      const lock: Lock = existsSync(lockPath) ? readJson<Lock>(lockPath) : { schema_version: 1, dependencies: {} };
      const entry = lockEntryFor(bytes, artifact, "1.0.0", change.dependency.path);
      const dependencies = Object.fromEntries(
        Object.entries({ ...lock.dependencies, [change.dependency.name]: entry }).sort(([a], [b]) => (a < b ? -1 : 1)),
      );
      writeFileSync(lockPath, JSON.stringify({ ...lock, dependencies }, null, 2) + "\n");
      return;
    }
  }
}

// ---- the arms ---------------------------------------------------------------------------

const scratch = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "mo-systems-conf-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("systems conformance (Quillhaven)", () => {
  test("the corpus is non-empty (a silent zero-case run is a failed gate)", () => {
    expect(repos.length).toBe(6);
    expect(publishes.length).toBeGreaterThan(0);
    expect(cases.length).toBeGreaterThan(0);
  });

  test("publish: every published selection is exactly the snapshot each consumer committed", async () => {
    for (const p of publishes) {
      const { artifact, artifactName } = await publish(p);
      const consumers = repos.filter((r) => dependenciesOf(join(REPOS, r)).some((d) => d.name === p.name));
      for (const consumer of consumers) {
        const repoDir = join(REPOS, consumer);
        const dep = dependenciesOf(repoDir).find((d) => d.name === p.name)!;
        compareOrWrite(snapshotPath(repoDir, p.name, artifactName), artifact);
        const entry = lockEntryFor(artifact, artifactName, p.version, dep.path);
        if (UPDATE) {
          const lockPath = join(repoDir, DEFAULT_METAOBJECTS_DIR, LOCK_FILE);
          const lock: Lock = existsSync(lockPath) ? readJson<Lock>(lockPath) : { schema_version: 1, dependencies: {} };
          await writeLock(repoDir, { ...lock, dependencies: { ...lock.dependencies, [p.name]: entry } });
        } else {
          const lock = readJson<Lock>(join(repoDir, DEFAULT_METAOBJECTS_DIR, LOCK_FILE));
          expect(lock.dependencies[p.name]).toEqual(entry);
        }
      }
      // A selection no repository depends on is a case's artifact: pinned under artifacts/.
      if (consumers.length === 0) compareOrWrite(join(CORPUS, "artifacts", artifactName), artifact);
    }
  });

  test("publish: a published contract package loads with nothing beside it", async () => {
    for (const p of publishes) {
      const { artifact } = await publish(p);
      const dir = mkdtempSync(join(scratch, "alone-"));
      mkdirSync(join(dir, "metaobjects"));
      writeFileSync(join(dir, "metaobjects", "meta.shared.json"), artifact);
      const root = await load(dir);
      expect(serializeSharedDocument(topLevel(root))).toBe(artifact);
    }
  });

  const provedRepo = new Map(repos.map((r) => [r, proveTogether(`systems-conformance/quillhaven/repos/${r}`, 2)]));
  for (const repo of repos) {
    test(`reader: ${repo} loads from its own root`, async () => {
      const root = await load(join(REPOS, repo));
      compareOrWrite(join(CORPUS, "expected", `${repo}.canonical.json`), serializeSharedDocument(topLevel(root)));
      provedRepo.get(repo)!();
    });
  }

  for (const repo of repos) {
    test(`rules: ${repo} raises no error and matches expected base findings`, async () => {
      const root = await load(join(REPOS, repo));
      const got = findings(root);
      expect(got.filter((f) => f.severity === "error")).toEqual([]);
      expect(got).toEqual([...(baseFindings[repo] ?? [])]);
      expect(rulesFindings(root, join(REPOS, repo))).toEqual([]);
      provedRepo.get(repo)!();
    });
  }

  test("packages: every package reads the same from every root that loads it", async () => {
    const seen = new Set<string>();
    for (const repo of repos) {
      for (const [pkg, doc] of packageDocuments(await load(join(REPOS, repo)))) {
        // The first root to load a package writes it in update mode; every other compares.
        if (UPDATE && !seen.has(pkg)) {
          mkdirSync(dirname(packageFile(pkg)), { recursive: true });
          writeFileSync(packageFile(pkg), doc);
        } else {
          expect({ repo, pkg, doc }).toEqual({ repo, pkg, doc: readFileSync(packageFile(pkg), "utf8") });
        }
        seen.add(pkg);
      }
    }
    const files = readdirSync(join(CORPUS, "expected", "packages")).sort();
    expect(files).toEqual([...seen].map((p) => `${p.replaceAll("::", ".")}.json`).sort());
  });

  for (const c of cases) {
    if (c.knownGap !== undefined) {
      test.skip(`case: ${c.name} (known gap: ${c.knownGap})`, () => {});
      continue;
    }
    test(`case: ${c.name}`, async () => {
      expect([STAGE_LOAD, STAGE_VERIFY, STAGE_RULES]).toContain(c.stage);
      const copy = mkdtempSync(join(scratch, "case-"));
      cpSync(REPOS, copy, { recursive: true });
      const repoDir = join(copy, c.repo);
      for (const change of c.changes) apply(repoDir, change);
      if (c.stage === STAGE_VERIFY || c.stage === STAGE_RULES) {
        if (c.expectFindings === undefined) throw new Error(`${c.stage} case "${c.name}" has no expectFindings`);
        const root = await load(repoDir);
        const got = c.stage === STAGE_VERIFY ? findings(root) : rulesFindings(root, repoDir);
        if (c.expectError !== undefined) expect(got.map((f) => f.code)).toContain(c.expectError);
        expect(got).toEqual([...c.expectFindings]);
        proveCase(`systems-conformance/quillhaven/cases#${c.name}`);
        return;
      }
      if (c.expectError !== undefined) {
        await expect(load(repoDir)).rejects.toMatchObject({ code: c.expectError });
        proveCase(`systems-conformance/quillhaven/cases#${c.name}`);
        return;
      }
      if (c.expectCanonical === undefined) throw new Error(`case "${c.name}" has neither expectError nor expectCanonical`);
      const root = await load(repoDir);
      expect(serializeSharedDocument(topLevel(root))).toBe(readFileSync(join(CORPUS, c.expectCanonical), "utf8"));
      proveCase(`systems-conformance/quillhaven/cases#${c.name}`);
    });
  }
});
