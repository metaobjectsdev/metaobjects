// The merge base for `meta gen` on a machine that has no `.gen-state/` snapshot bodies.
//
// The bodies are gitignored, so a fresh clone holds a hand-edited file and the hash of what
// was generated, but not the generated text a three-way merge needs. That text can be made
// again: the metadata committed at HEAD, run through the same generators, gives it back.
//
// This module only OFFERS text. The runner uses a file's text only when it hashes to the
// committed manifest's record (`DecideAndWriteOpts.rebuiltBase`), so a different engine
// version or a manifest older than HEAD's model can only mean "refused, as before". HEAD is
// the one commit read, never the history behind it, so a shallow clone works like a full one.
//
// Nothing here writes to the project, its index or its working tree: HEAD's metadata is
// checked out into a temporary directory through a temporary index.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { Collection } from "@metaobjectsdev/sdk";
import { computeGenInputs, extraEntries, type FingerprintEntry } from "./gen-fingerprint.js";
import { toPosix } from "./rel-posix.js";

export interface HeadMergeBaseOptions {
  /** The directory whose `metaobjects.config.ts` governs the run. */
  projectRoot: string;
  /** The collection the run discovered, and the one it generates from. */
  discovered: Collection;
  collection: Collection;
  /** Files the wired generators declare they read (`Generator.inputs`). */
  generatorInputs: readonly string[];
  /**
   * Renders the project from HEAD's metadata without writing, by absolute output path.
   * `configDir` is the directory in the temporary tree that mirrors `collection.configDir`;
   * `emptyGenStateDir` is a directory with no record of any run.
   */
  render: (configDir: string, emptyGenStateDir: string) => Promise<ReadonlyMap<string, string> | undefined>;
}

/**
 * What the run would have generated at HEAD, or undefined when that cannot be said: no git,
 * no commit, metadata outside the repository, HEAD's metadata does not load, or the
 * generators or the config differ from HEAD's (the text would then be this run's
 * generators' output, not the last one's).
 *
 * Every failure is the same answer on purpose, and none is reported: the caller then refuses
 * the file with the message it has always given, which already names the recovery.
 */
export async function rebuildMergeBaseFromHead(
  opts: HeadMergeBaseOptions,
): Promise<ReadonlyMap<string, string> | undefined> {
  let scratch: string | undefined;
  try {
    const top = realpathSync(git(opts.projectRoot, ["rev-parse", "--show-toplevel"]).replace(/\r?\n$/, ""));
    scratch = mkdtempSync(join(tmpdir(), "meta-gen-head-"));
    const env = { GIT_INDEX_FILE: join(scratch, "index") };
    git(top, ["read-tree", "HEAD"], { env });

    if (!generatorHalfMatchesHead(top, env, opts)) return undefined;

    const { collection } = opts;
    const metadata = [
      join(collection.configDir, ".metaobjects"),
      ...collection.sourceRoots,
      ...collection.files,
    ].map((p) => repoPath(top, p));
    // A source outside the repository has no version at HEAD.
    if (metadata.some((p) => p === undefined)) return undefined;
    const paths = git(top, ["--literal-pathspecs", "ls-files", "-z", "--", ...new Set(metadata as string[])], { env });
    const tree = join(scratch, "tree");
    git(top, ["checkout-index", "-z", "--stdin", `--prefix=${toPosix(tree)}/`], { env, input: paths });

    return await opts.render(
      join(tree, repoPath(top, collection.configDir)!),
      join(scratch, "gen-state"),
    );
  } catch {
    return undefined;
  } finally {
    // Best effort: a temporary directory that will not delete must not fail the run.
    try { if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true }); } catch { /* left for the OS */ }
  }
}

/** Run git, returning stdout; throws when it cannot run or fails. */
function git(dir: string, args: readonly string[], opts: { env?: Record<string, string>; input?: string } = {}): string {
  const res = spawnSync(process.env.META_GEN_GIT ?? "git", ["-C", dir, ...args], {
    encoding: "utf-8",
    maxBuffer: 1 << 30,
    env: { ...process.env, ...opts.env },
    ...(opts.input !== undefined && { input: opts.input }),
  });
  if (res.error !== undefined) throw res.error;
  if (res.status !== 0) throw new Error(`git ${args[0]} failed: ${res.stderr}`);
  return res.stdout;
}

/** `path` relative to the repository, as git names it ("." for the root itself); undefined outside it. */
function repoPath(top: string, path: string): string | undefined {
  // The nearest existing ancestor is resolved, so a path deleted since HEAD still maps, and a
  // project reached through a symlink maps to the name git knows it by.
  let existing = resolve(path);
  while (!existsSync(existing) && dirname(existing) !== existing) existing = dirname(existing);
  const real = resolve(realpathSync(existing), relative(existing, resolve(path)));
  const rel = relative(top, real);
  if (rel === "") return ".";
  return rel === ".." || /^\.\.[\\/]/.test(rel) || isAbsolute(rel) ? undefined : toPosix(rel);
}

/**
 * True when every file in the generator half of the skip key (ADR-0064: both configs, the
 * config's local import graph, `codegen/`, `templates/`, manifests and lockfiles) and every
 * declared generator input is what HEAD holds. Content is compared, not timestamps, through
 * the repository's own filters, so a line-ending setting is not a change. An untracked or
 * deleted file is one.
 *
 * Installed packages are not compared (their version moves with the lockfile, and git does
 * not hold them); the recorded hash still rejects output a different version wrote.
 */
function generatorHalfMatchesHead(top: string, env: Record<string, string>, opts: HeadMergeBaseOptions): boolean {
  const { projectRoot, discovered, collection, generatorInputs } = opts;
  const { entries } = computeGenInputs(
    projectRoot, discovered, collection,
    { entities: [], generators: undefined, strict: false, baseline: "default" },
    [],
  );
  const FILE_KINDS = new Set(["config", "generator-source", "templates", "project", "extra"]);
  const inputs = [...entries, ...extraEntries(projectRoot, generatorInputs)]
    // An import that resolves to no file is named `<file> -> <specifier>`; the importing file
    // has its own entry, and that one is compared.
    .filter((e: FingerprintEntry) => FILE_KINDS.has(e.kind) && e.hash !== "unresolved")
    .map((e) => resolve(projectRoot, e.name));

  const present = new Set<string>();
  const roots = [join(projectRoot, "codegen"), join(projectRoot, "templates"), ...inputs];
  for (const file of inputs) {
    const rel = repoPath(top, file);
    if (rel === undefined) return false;
    if (existsSync(file)) present.add(rel);
  }
  for (const input of generatorInputs) roots.push(resolve(projectRoot, input));
  const specs = new Set(roots.map((r) => repoPath(top, r)).filter((p) => p !== undefined));

  const head = new Map<string, string>();
  const listing = git(top, ["--literal-pathspecs", "ls-files", "-s", "-z", "--", ...specs], { env });
  for (const line of listing.split("\0")) {
    const m = /^\d+ ([0-9a-f]+) \d\t(.*)$/s.exec(line);
    if (m !== null) head.set(m[2]!, m[1]!);
  }

  if (head.size !== present.size) return false;
  const files = [...present];
  if (files.some((f) => !head.has(f) || f.includes("\n"))) return false;
  const hashes = git(top, ["hash-object", "--stdin-paths"], { input: files.join("\n") + "\n" }).trim().split("\n");
  return files.every((f, i) => head.get(f) === hashes[i]);
}
