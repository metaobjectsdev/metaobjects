// The `sources` block of a metadata snapshot: which file each declaration came from, and what
// this project publishes (docs/features/metadata-snapshot-format.md, ADR-0071).
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { runGen, partitionGeneratorsOff, stableGeneratorName, normalizeConfig } from "@metaobjectsdev/codegen-ts";
import type { MetaData } from "@metaobjectsdev/metadata";
import { DependencyManifestSchema, MANIFEST_FILE, type Lock } from "@metaobjectsdev/sdk";
import { composeCatalog } from "./catalog.js";
import { fileIdOf, type WholeModel } from "./load-whole-model.js";
import { loadMetaobjectsConfig, resolveGenCollection, resolveGenConfigDir } from "./load-metaobjects-config.js";
import {
  foreignWindowsPath, projectInRepository, realPath, snapshotPath, type PathBases, type SnapshotPath,
} from "./snapshot-paths.js";

/** The stable name of the generator that writes the package a project publishes. */
const SHARED_MODEL_GENERATOR = "shared-model";
const GEN_CONFIG_FILE = "metaobjects.config.ts";

interface SourceFile extends SnapshotPath {
  hash: string;
  names: string[];
}

/**
 * The block's data. `cwd` is where the command runs: the project's `metaobjects.config.ts` is
 * looked for there, as `meta gen` does.
 */
export async function snapshotSources(
  model: WholeModel, cwd: string, bases: PathBases, repository: string | undefined,
): Promise<Record<string, unknown>> {
  const project = projectInRepository(bases);
  const publishes = await publishedPackages(model, cwd);
  return {
    ...(repository !== undefined ? { repository } : {}),
    ...(project !== undefined ? { project } : {}),
    files: await sourceFiles(model, bases),
    ...(Object.keys(publishes).length > 0 ? { publishes } : {}),
  };
}

/** The project's own files. A dependency's artifact and a library's files are not among them. */
async function sourceFiles(model: WholeModel, bases: PathBases): Promise<SourceFile[]> {
  const names = namesByFileId(model);
  const files = await Promise.all(
    model.collection.ownFiles.map(async (file): Promise<SourceFile> => ({
      ...snapshotPath(realPath(file), bases),
      hash: textHash(await readFile(file)),
      names: [...(names.get(fileIdOf(model.collection, file)) ?? [])].sort(),
    })),
  );
  // Two files outside the project can share a name, so a path alone does not settle the order.
  const key = (f: SourceFile): string => [f.path, f.from, f.hash, ...f.names].join("\u0000");
  return files.map((f) => ({ f, k: key(f) })).sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0)).map(({ f }) => f);
}

/** The hash of a file's bytes, with each CRLF read as LF: git may check a file out either way. */
function textHash(bytes: Buffer): string {
  // latin1 maps every byte to one character and back, so no other byte changes.
  const text = bytes.toString("latin1").replaceAll("\r\n", "\n");
  return `sha256-${createHash("sha256").update(text, "latin1").digest("hex")}`;
}

/** The full names of the top-level nodes each file declares or changes, by the file's load id. */
function namesByFileId({ root, warnings }: WholeModel): Map<string, Set<string>> {
  const names = new Map<string, Set<string>>();
  const add = (files: readonly string[], name: string): void => {
    for (const file of files) {
      const known = names.get(file);
      if (known === undefined) names.set(file, new Set([name]));
      else known.add(name);
    }
  };
  const visit = (node: MetaData, name: string): void => {
    if ("files" in node.source) add(node.source.files, name);
    // ADR-0039, sanctioned own read: the question is which file declares a node HERE. An
    // inherited child is its declaring object's, under that object's own name.
    for (const child of node.ownChildren()) visit(child, name);
  };
  const topLevel = root.children();
  for (const node of topLevel) visit(node, node.resolutionKey());

  // A file that repeats a declaration word for word changes nothing, so the node does not name
  // it: only the loader's duplicate warning does.
  for (const { node, source } of warnings) {
    if (node?.fqn === undefined || !("files" in source)) continue;
    const repeated = topLevel.some(
      (n) => n.type === node.type && n.subType === node.subtype && n.resolutionKey() === node.fqn,
    );
    if (repeated) add(source.files, node.fqn);
  }
  return names;
}

/**
 * What the project's `shared-model` generators publish, by package name: rendered in memory, as
 * `meta gen` would write it now, so it always matches the model in the snapshot.
 */
async function publishedPackages(model: WholeModel, cwd: string): Promise<Record<string, unknown>> {
  const configDir = resolveGenConfigDir(cwd, model.collection.configDir);
  if (!existsSync(path.join(configDir, GEN_CONFIG_FILE))) return {};
  const config = await loadMetaobjectsConfig(configDir);
  const catalog = composeCatalog();
  const on = partitionGeneratorsOff(config.generators, config.generatorsOff, catalog).on;
  const generators = normalizeConfig({ ...config, generators: on }).generators
    .filter((g) => stableGeneratorName(g, catalog) === SHARED_MODEL_GENERATOR);
  if (generators.length === 0) return {};

  const collection = await resolveGenCollection(model.collection, configDir);
  const { generatorsOff: _applied, ...rest } = config;
  const { rendered } = await runGen({
    config: { ...rest, generators },
    metadata: model.root,
    projectRoot: configDir,
    dryRun: true,
    catalog,
    sourceFiles: collection.ownFiles,
  });
  const manifests = [...(rendered ?? [])]
    .filter(([file]) => path.basename(file) === MANIFEST_FILE)
    .map(([, text]) => DependencyManifestSchema.parse(JSON.parse(text)))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return Object.fromEntries(manifests.map(({ name, version, metamodelVersion, artifact, integrity, packages, nodes }) => [
    name, { version, metamodelVersion, artifact, integrity, packages, nodes },
  ]));
}

/**
 * The lock file's data with each dependency's typed `path` written by the snapshot's own path
 * rule: what is in the lock is what somebody typed, a full local path included.
 */
export function snapshotDependencies(lock: Lock, configDir: string, bases: PathBases): Record<string, unknown> {
  return {
    ...lock,
    dependencies: Object.fromEntries(Object.entries(lock.dependencies).map(([name, entry]) => [
      name,
      "path" in entry.resolvedFrom
        ? { ...entry, resolvedFrom: { ...entry.resolvedFrom, ...dependencyPath(entry.resolvedFrom.path, configDir, bases) } }
        : entry,
    ])),
  };
}

/** The path was typed on some machine, not always one like this: `\` separates here too. */
function dependencyPath(typed: string, configDir: string, bases: PathBases): SnapshotPath {
  if (path.win32.isAbsolute(typed) && !path.isAbsolute(typed)) return foreignWindowsPath(typed);
  return snapshotPath(realPath(path.resolve(configDir, typed.replaceAll("\\", "/"))), bases);
}
