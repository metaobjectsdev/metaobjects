// `meta verify --codegen` — the codegen-drift gate (ADR-0021 D2).
//
// Renders the configured codegen IN MEMORY (a dry run of the exact `runGen` pipeline
// `meta gen` uses, against the real project paths) and compares the rendered files with
// the committed output (the config's outDir / per-target outDirs). Nothing is written:
// no temp tree, no snapshot, no manifest (ADR-0064).
//
// A DIFFERENCE IS NOT AUTOMATICALLY DRIFT. This gate used to treat "metadata
// changed but `meta gen` wasn't re-run" and "a generated file was hand-edited" as
// one verdict. Only the first is drift; the second is the documented workflow —
// `meta gen` three-way-merges hand edits and reports "merged", and the product
// says in as many words that anything inside a generated file is fair game to
// edit. Convicting both made the gate unusable for anyone who took that offer,
// and its printed remedy was a LOOP: running `meta gen` merges the edit back in,
// so the next run failed identically. Requirement-test stubs were the worst case,
// being worthless until hand-edited.
//
// The discriminator is the manifest under `.gen-state/.hashes/`, which records what the GENERATOR
// WROTE rather than what the file became, and is the committed half of `.gen-state`
// precisely so this is answerable on a machine that did not generate the output.
// When a fresh regen hashes to what we recorded writing, the generator's
// contribution is current and the on-disk difference is a preserved hand edit.
// Design: spec/design-docs/2026-08-27-codegen-drift-hand-edits-design.md
//
// Faithfulness note: generated content can embed import paths computed RELATIVE
// to a target's outDir (and between targets). The dry run renders at the real paths,
// so those imports come out exactly as `meta gen` writes them.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, isAbsolute } from "node:path";
import {
  runGen,
  contentHash,
  withCurrentEditNote,
  withRetiredEditNotes,
  DOCS_TARGET_NAME,
  readGeneratedHashes,
  orphanVerdict,
  NAMES_FILE_SUFFIX,
  generatorRegistry,
  normalizeConfig,
  stableGeneratorName,
  partitionGeneratorsOff,
} from "@metaobjectsdev/codegen-ts";
import { composeCatalog } from "./catalog.js";
import type { MetaobjectsGenConfig, RunGenOpts } from "@metaobjectsdev/codegen-ts";
import { DEFAULT_TARGET_NAME } from "@metaobjectsdev/codegen-ts/engine";
import { gitIgnored } from "./git-ignore.js";
import { toPosix } from "./rel-posix.js";
import { emittedTypeScriptProblems } from "./emitted-ts-parse-check.js";
import type { MetaData } from "@metaobjectsdev/metadata";

/** Per-target config as carried on MetaobjectsGenConfig (TargetConfig isn't
 *  re-exported from the package index, so derive it from the config type). */
type TargetConfig = NonNullable<MetaobjectsGenConfig["targets"]>[string];

export interface CodegenDriftResult {
  /** True when the committed output matches a fresh regen exactly. */
  clean: boolean;
  /** Project-relative paths that differ (changed / missing / extra), sorted. */
  driftedFiles: string[];
  /** Human-readable, one-line-per-file drift summary. */
  lines: string[];
  /**
   * The subset of `driftedFiles` convicted for being a HAND-EDITED names artifact,
   * sorted. Reported rather than left to the caller to re-derive, because the remedy
   * differs in kind: `meta gen` MERGES a hand edit and exits 0, so prescribing it for
   * one of these is an unbreakable loop — the same loop the hand-edit exemption exists
   * to end. Two doors asking one question must not answer it twice.
   */
  handEditedNames: string[];
  /**
   * The subset of `driftedFiles` that no generator emits any more AND that was edited
   * since `meta gen` wrote it, sorted. `meta gen` deletes an untouched orphan but refuses
   * one of these, so prescribing it would loop: the remedy is to delete the file.
   */
  editedOrphans: string[];
  /**
   * The subset of `driftedFiles` whose generated part differs from a fresh regen only in the
   * header note an earlier version stamped, sorted. Still drift, and `meta gen` still fixes it;
   * apart so the report can say the upgrade is the cause and the model is not stale.
   */
  outdatedNotes: string[];
  /**
   * Project-relative paths of generated files that carry a PRESERVED hand edit, sorted:
   * the generated contribution is current (a fresh regen hashes to what we recorded
   * writing) but the committed file differs from it. Not drift — `meta gen` keeps these
   * edits by design — so they never set `clean` to false. Reported so the edits are
   * VISIBLE: a validator weakened inside a generated file used to pass this gate in
   * silence. The command decides whether they fail the build (`--forbid-hand-edits`).
   * Never overlaps `driftedFiles`.
   */
  handEdited: string[];
  /**
   * Generated documentation pages the repository git-ignores, and so did not check. Only
   * the directories documentation generators write to are asked: a project that generates
   * many pages and commits a few on purpose is checked on the few it chose. Reported on
   * the pass and the fail line so a gate that checked two of 589 pages cannot read as one
   * that checked them all.
   */
  docsIgnored: number;
  /**
   * Documentation directories, project-relative, whose every freshly generated page the
   * repository git-ignores. Not compared at all: a project that generates its documentation
   * without committing it passes, as it did when 1.0's `verify --codegen` never looked at
   * documentation.
   */
  docsIgnoredDirs: string[];
  /** Why git could not be asked which pages are ignored (every page was then checked). */
  docsIgnoreUnavailable?: string;
  /**
   * Whether every drifted file exists and is still generated, so that only its CONTENT differs.
   * False when a file is missing or no generator emits it any more: no setting that changes only
   * content (`wire`) can explain that.
   */
  onlyContentDiffers: boolean;
  /** What the fresh render wrote for each drifted file it wrote, by project-relative path. */
  driftedRender?: ReadonlyMap<string, string>;
  /** Set when the gate could not run (e.g. no outDir to compare against). */
  error?: string;
  /** Every file the fresh render produced (absolute path) and the generator that rendered it
   *  (implementation name). The self-cleanup advisory groups output by category from it. */
  renderedBy?: ReadonlyMap<string, string>;
}

/**
 * The output directories a documentation generator writes to, absolute. A generator is
 * documentation when its registry row's layer is `docs`; an owned copy keeps its packaged
 * name, so it is recognised too.
 */
function docsOutDirs(config: MetaobjectsGenConfig, projectRoot: string): Set<string> {
  const dirs = new Set<string>();
  for (const g of normalizeConfig(config).generators) {
    if (generatorRegistry[stableGeneratorName(g, generatorRegistry)]?.layer !== "docs") continue;
    const target = g.target ?? DOCS_TARGET_NAME;
    const outDir = target === DEFAULT_TARGET_NAME ? config.outDir : config.targets?.[target]?.outDir;
    if (outDir !== undefined && outDir.length > 0) dirs.add(resolve(projectRoot, outDir));
  }
  return dirs;
}

/**
 * Whether the generators, run as they are now, could explain every file in `paths`
 * (project-relative), which drifted in `previous`: each one's output is new since then and is
 * what is committed, apart from an old header note or a kept hand edit.
 *
 * Runs only the generators that wrote those files in `previous`; every run-level fact still
 * comes from the complete list, as under `meta gen --generators`. A no is final. A yes is about
 * `paths` only: the caller confirms it over the complete output with {@link computeCodegenDrift}.
 */
export async function generatorsReproduce(
  paths: readonly string[],
  previous: CodegenDriftResult,
  ...[declaredConfig, metadata, projectRoot, scope, sourceFiles, run]: Parameters<typeof computeCodegenDrift>
): Promise<boolean> {
  const root = resolve(projectRoot);
  const writers = new Set(paths.map((p) => previous.renderedBy?.get(join(root, p))));
  const config = generatorsOn(declaredConfig);
  const regen = await runGen({
    ...regenOptions(config, metadata, root, scope, sourceFiles, run),
    generatorNames: [...new Set(
      normalizeConfig(config).generators
        .filter((g) => writers.has(g.name))
        .map((g) => stableGeneratorName(g, generatorRegistry)),
    )],
  });
  const recorded = readGeneratedHashes(join(root, ".metaobjects", ".gen-state"));
  return paths.every((p) => {
    const fresh = regen.rendered?.get(join(root, p));
    // The same text as before is the text the committed file already differed from.
    if (fresh === undefined || fresh === previous.driftedRender?.get(p)) return false;
    if (withCurrentEditNote(readFileSync(join(root, p), "utf8"), fresh) === fresh) return true;
    // A kept hand edit: the committed file differs, and what we recorded writing is this text.
    return [fresh, ...withRetiredEditNotes(fresh)].some((text) => contentHash(text) === recorded.get(p));
  });
}

/** Collect the committed outDirs declared by the config (default + per-target),
 *  resolved against `projectRoot` — a relative outDir (the common, portable,
 *  `meta init`-scaffolded shape) must resolve against the project the CLI's
 *  `--cwd` flag says to run as, not the ambient process.cwd() (which differs
 *  whenever `verify --codegen` runs from outside the target project, e.g. a
 *  test suite or a CI job invoking the CLI against another directory). */
function committedOutDirs(config: MetaobjectsGenConfig, projectRoot: string): string[] {
  const dirs = new Set<string>();
  if (typeof config.outDir === "string" && config.outDir.length > 0) {
    dirs.add(resolve(projectRoot, config.outDir));
  }
  for (const t of Object.values(config.targets ?? {})) {
    if (t.outDir && t.outDir.length > 0) dirs.add(resolve(projectRoot, t.outDir));
  }
  return [...dirs];
}

/** Directories no generator writes into, and which can hold tens of thousands of files. */
const NEVER_WALKED: ReadonlySet<string> = new Set(["node_modules", ".git"]);

/**
 * The files under `dir` this gate compares, as paths relative to it.
 *
 * With write records, those are the recorded paths and the freshly rendered ones that exist on
 * disk: any other file was never ours (see the JURISDICTION note below), so the directory is not
 * walked. An `outDir` of `.` holds the whole repository, `node_modules` included. With no
 * records the directory is walked, because nothing else can name a stale file.
 */
function committedFilesUnder(
  dir: string,
  root: string,
  recorded: ReadonlyMap<string, string>,
  fresh: Iterable<string>,
): Set<string> {
  if (recorded.size === 0) return new Set(listFiles(dir));
  const candidates = new Set(fresh);
  for (const path of recorded.keys()) {
    const rel = relative(dir, join(root, path));
    if (rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)) candidates.add(rel);
  }
  return new Set([...candidates].filter((rel) => statSync(join(dir, rel), { throwIfNoEntry: false })?.isFile() === true));
}

/** Recursively list files under `dir` as paths relative to `dir` (POSIX-ish). */
function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const entry of readdirSync(d)) {
      if (NEVER_WALKED.has(entry)) continue;
      const full = join(d, entry);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(relative(dir, full));
    }
  };
  walk(dir);
  return out;
}

/**
 * The config with `generatorsOff` applied. Resolved against the COMPOSED catalog (the runner here
 * gets only codegen-ts's slice), so a react or tanstack category turned off is off in this check
 * as in `meta gen`: nothing is expected of it, and the files it wrote before read as orphans.
 */
function generatorsOn(declared: MetaobjectsGenConfig): MetaobjectsGenConfig {
  return {
    ...declared,
    generators: partitionGeneratorsOff(declared.generators, declared.generatorsOff, composeCatalog()).on,
    generatorsOff: [],
  };
}

/** What `meta gen` hands the runner, as a dry run that writes nothing. */
function regenOptions(
  config: MetaobjectsGenConfig,
  metadata: MetaData,
  root: string,
  scope: ((fqn: string) => boolean) | undefined,
  sourceFiles: readonly string[] | undefined,
  run: Partial<RunGenOpts> | undefined,
): RunGenOpts {
  return {
    config,
    metadata,
    projectRoot: root,
    dryRun: true,
    // A generator that reads the project's files (`ctx.inputRoot`) reads them here.
    inputRoot: root,
    ...(scope !== undefined ? { scope } : {}),
    ...(sourceFiles !== undefined ? { sourceFiles } : {}),
    ...(run?.sourceRoots !== undefined ? { sourceRoots: run.sourceRoots } : {}),
    ...(run?.agentSchema !== undefined ? { agentSchema: run.agentSchema } : {}),
    ...(run?.schemaSettings !== undefined ? { schemaSettings: run.schemaSettings } : {}),
    ...(run?.requirementLedger !== undefined ? { requirementLedger: run.requirementLedger } : {}),
    ...(run?.inLedger !== undefined ? { inLedger: run.inLedger } : {}),
    ...(run?.imported !== undefined ? { imported: run.imported } : {}),
  };
}

/**
 * Render codegen in memory and diff it against the committed output.
 *
 * @param config   the loaded metaobjects config (provides outDir/targets).
 * @param metadata the loaded MetaRoot (same object `meta gen` would use).
 * @param projectRoot absolute project root (committed outDirs are keyed off it).
 * @param scope    the SAME output-scope predicate `meta gen` used to produce the
 *   committed output (Task 12b / design §7 open question 3). A `verify --codegen`
 *   that regenerates unscoped while the committed output was scoped would read
 *   every out-of-scope entity as drift — regen would try to emit it, but it was
 *   never committed because the `meta gen` that produced the committed tree
 *   never emitted it either. Undefined ⇒ everything is in scope (byte-identical
 *   to a project with no `scope` declared).
 * @param sourceFiles the collection's OWN source files, the same list `meta gen`
 *   threads onto `ctx.sourceFiles`. `shared-model` loads them standalone to build its
 *   artifact, so without them the regen asked it to publish nothing and this gate
 *   failed with "no source files to load" on every project that wires it.
 * @param run what `meta gen` also hands the run and this regen must hand it the same way:
 *   the source directories (the docs site loads them) and the agent pages' schema builder.
 */
export async function computeCodegenDrift(
  declaredConfig: MetaobjectsGenConfig,
  metadata: MetaData,
  projectRoot: string,
  scope?: (fqn: string) => boolean,
  sourceFiles?: readonly string[],
  run?: Pick<RunGenOpts, "sourceRoots" | "agentSchema" | "schemaSettings" | "requirementLedger" | "inLedger" | "imported">,
): Promise<CodegenDriftResult> {
  const root = isAbsolute(projectRoot) ? projectRoot : resolve(projectRoot);
  const config = generatorsOn(declaredConfig);

  // The PROJECT's snapshot manifest, never the temp one built below — that temp
  // manifest only describes the regen that just ran, so it can say nothing about
  // what `meta gen` last wrote here. Same default location runner.ts derives.
  const projectGenStateDir = join(root, ".metaobjects", ".gen-state");

  const committedDirs = committedOutDirs(config, root);
  if (committedDirs.length === 0) {
    return {
      clean: false,
      driftedFiles: [],
      lines: [],
      handEditedNames: [],
      editedOrphans: [],
      outdatedNotes: [],
      handEdited: [],
      docsIgnored: 0,
      docsIgnoredDirs: [],
      onlyContentDiffers: false,
      error:
        "verify --codegen: no outDir configured — cannot locate the committed " +
        "generated output to diff against. Set 'outDir' (and/or per-target " +
        "outDir) in metaobjects.config.ts.",
    };
  }

  // Render what `meta gen` would write right now, IN MEMORY (ADR-0064, item 9): a dry run
  // against the real project renders exactly what a real run renders (same paths, so the
  // same relative imports) and writes nothing — no temp tree, no snapshot, no manifest.
  {
    const regen = await runGen({
      ...regenOptions(config, metadata, root, scope, sourceFiles, run),
      // A render that does not parse fails the gate, as it fails `meta gen`.
      checkEmitted: (files) => emittedTypeScriptProblems(files, root),
    });
    const rendered = regen.rendered ?? new Map<string, string>();
    /** The rendered files under `dir`, by path relative to it. */
    const renderedUnder = (dir: string): Map<string, string> => {
      const out = new Map<string, string>();
      for (const [full, content] of rendered) {
        const rel = relative(dir, full);
        if (rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)) out.set(rel, content);
      }
      return out;
    };

    // Where gen discards hand edits instead of keeping them (handEdits: "overwrite").
    const overwrite = regen.handEditsOverwrite;

    // Diff each committed outDir against its temp mirror.
    const driftedFiles = new Set<string>();
    const lines: string[] = [];
    const handEditedNames = new Set<string>();
    const handEdited = new Set<string>();
    const editedOrphans = new Set<string>();
    let onlyContentDiffers = true;
    const outdatedNotes = new Set<string>();

    // Whether we have any record of what we wrote here. With records, the orphan
    // branch below can scope itself to our own output; with none, it cannot tell
    // our stale output from a stranger's file, so the old verdict stands.
    const recordedHashes = readGeneratedHashes(projectGenStateDir);
    const haveWriteRecords = recordedHashes.size > 0;
    const docsDirs = docsOutDirs(config, root);
    let docsIgnored = 0;
    const docsIgnoredDirs: string[] = [];
    let docsIgnoreUnavailable: string | undefined;
    for (const committed of committedDirs) {
      const freshContent = renderedUnder(committed);
      const freshFiles = new Set(freshContent.keys());
      const committedFiles = committedFilesUnder(committed, root, recordedHashes, freshFiles);
      const all = new Set([...committedFiles, ...freshFiles]);

      // Documentation the project git-ignores is not checked (carried from 1.0's
      // `verify --docs`). Asked of the FRESH set by name, present on disk or not, so the
      // verdict is a property of the repository and not of the machine: a box that ran
      // `meta gen` has every page on disk and a CI runner has the committed few. A TRACKED
      // page is never reported ignored by git, so a committed page is always compared.
      // honourGlobalExcludes: false — a personal ignore file must not change a gate.
      //
      // A documentation page is recognised BY WHERE IT LANDS, not by which directory is
      // being walked. A docs target's outDir may sit inside a WIDER target's outDir, and
      // then the folder compared is the wider one while the pages inside it are still
      // documentation. Gating the question on `docsDirs.has(committed)` missed exactly that
      // shape — the pages were compared as code, and on a machine that never generated them
      // every ignored page read as missing. Only the pages are exempted: an ignored generated
      // CODE file that is missing is still reported.
      const isDocsPage = (rel: string): boolean =>
        [...docsDirs].some((dir) => {
          const under = relative(dir, join(committed, rel));
          return under !== "" && !under.startsWith("..") && !isAbsolute(under);
        });
      const docsPages = [...all].filter(isDocsPage).map(toPosix);
      let ignored: ReadonlySet<string> = new Set<string>();
      if (docsPages.length > 0) {
        const prefix = toPosix(relative(root, committed));
        const fromRoot = (rel: string): string => (prefix === "" ? toPosix(rel) : `${prefix}/${toPosix(rel)}`);
        const lookup = gitIgnored(root, docsPages.map(fromRoot), { honourGlobalExcludes: false });
        if ("ignored" in lookup) ignored = new Set(docsPages.filter((rel) => lookup.ignored.has(fromRoot(rel))));
        else docsIgnoreUnavailable = lookup.unavailable;
        // A docs directory the repository ignores WHOLE is not compared at all — but only
        // when this directory IS that one. Inside a wider outDir the rest of the folder is
        // still compared; only the pages themselves are exempted.
        if (docsDirs.has(committed) && freshFiles.size > 0) {
          const checked = [...freshFiles].map(toPosix).filter((rel) => !ignored.has(rel));
          if (checked.length === 0) {
            docsIgnoredDirs.push(relative(root, committed) || ".");
            continue;
          }
        }
      }
      for (const rel of [...all].sort()) {
        const relKey = relative(root, join(committed, rel));
        const inCommitted = committedFiles.has(rel);
        const inFresh = freshFiles.has(rel);
        if (ignored.has(toPosix(rel))) {
          docsIgnored++;
          continue;
        }
        if (inCommitted && !inFresh) {
          // JURISDICTION, not staleness. A regen not emitting a path means
          // "stale generated output" only for a path we have ever WRITTEN; for
          // anything else it means the file was never ours. outDir is a
          // directory, not a namespace we own: the documented quickstart itself
          // fills it with strangers — `npx tsc` under a stock tsconfig (no
          // `outDir` of its own) drops .js/.d.ts/.map beside the sources — and
          // convicting those failed a project with no drift of any kind.
          // `meta gen`'s orphan sweep already scopes itself this way via
          // `listGeneratedPaths` before it will delete anything; the gate asks
          // the same question of the same evidence so the two doors agree.
          if (haveWriteRecords && recordedHashes.get(relKey) === undefined) {
            continue;
          }
          const verdict = haveWriteRecords
            ? orphanVerdict(regen.orphanSweepJobs ?? [], root, relKey)
            : undefined;
          if (verdict?.kept === true) continue;
          onlyContentDiffers = false;
          driftedFiles.add(relKey);
          // `meta gen` deletes an orphan it can prove untouched and REFUSES one edited
          // since it was written, so the remedy differs by which this is. Asked of the
          // same evidence the sweep asks (the recorded hash), so the two cannot disagree.
          // With no write records at all, neither verdict can be proven, so the line
          // stays the plain one.
          if (!haveWriteRecords) {
            lines.push(`- ${relKey} (committed but regen would not emit it)`);
          } else if (recordedHashes.get(relKey) === contentHash(readFileSync(join(committed, rel), "utf8"))) {
            lines.push(`- ${relKey} (committed but regen would not emit it; 'meta gen' deletes it)`);
          } else if (verdict?.force === true) {
            // The sweep force-deletes an edited orphan here, so gen deletes it.
            lines.push(
              `- ${relKey} (no generator emits it any more, and it was edited by hand; ` +
                `a force or handEdits: "overwrite" orphan policy owns it, so 'meta gen' deletes it)`,
            );
          } else {
            editedOrphans.add(relKey);
            lines.push(
              `- ${relKey} (no generator emits it any more, and it was edited by hand: ` +
                `delete it, or move your edits into a file of your own and then delete it)`,
            );
          }
        } else if (!inCommitted && inFresh) {
          onlyContentDiffers = false;
          driftedFiles.add(relKey);
          lines.push(`+ ${relKey} (regen would emit it; not committed — run 'meta gen')`);
        } else {
          const a = readFileSync(join(committed, rel), "utf8");
          const b = freshContent.get(rel)!;
          if (a !== b) {
            const recorded = recordedHashes.get(relKey);
            const isOverwritten = overwrite?.paths.has(join(committed, rel)) === true;
            // Only the header note moved between versions: the whole file, or (for a file with
            // a kept hand edit) what the record says the generator wrote.
            if (
              withCurrentEditNote(a, b) === b ||
              (!isOverwritten && !rel.endsWith(NAMES_FILE_SUFFIX) &&
                withRetiredEditNotes(b).some((old) => contentHash(old) === recorded))
            ) {
              driftedFiles.add(relKey);
              outdatedNotes.add(relKey);
              continue;
            }
            // A `<Entity>Names` artifact is the ONE generated file where a hand edit is
            // itself the defect, so the exemption below does not reach it. RULED: if you
            // want a constant of your own, put it in a file of your own.
            //
            // The exemption exists because `meta gen` MERGES a hand edit and reports
            // "merged", so convicting it printed a remedy that could not work — gen
            // merges again and the next verify fails identically. A names artifact is not
            // that shape. It is a module of physical database names, every value a string:
            // no compiler can see a wrong one, no test reads it, and the whole point of
            // the artifact is that a name is spelled ONCE per run and referenced. So an
            // edited one silently renames a column for every consumer of it, while the
            // gate reports "generated output is in sync with the metadata" — the exact
            // failure the artifact was added to prevent, committed inside the artifact.
            //
            // Keyed on the suffix the emitter and the reference template both spell from
            // one constant. An adopter who owns the generator and RENAMES the artifact
            // opts out of this — stated rather than hidden; the gate cannot recognise a
            // file shape it was never told about.
            //
            // A names file that is still exactly what we recorded writing was not edited:
            // the MODEL moved a physical name and nobody re-ran gen. That is ordinary stale
            // output, and `meta gen` is its fix — convicting it as hand-edited printed
            // "'meta gen' will NOT help" as the only remedy for a column rename. Fails
            // closed: with no recorded hash, the hand-edit verdict stands.
            if (
              rel.endsWith(NAMES_FILE_SUFFIX) &&
              recorded !== contentHash(a)
            ) {
              driftedFiles.add(relKey);
              handEditedNames.add(relKey);
              lines.push(
                `~ ${relKey} (hand-edited; a names artifact must match a fresh regen exactly — ` +
                  `put constants of your own in a file of your own)`,
              );
            } else if (recorded !== contentHash(b)) {
              // Not `a !== b` alone: that convicts the hand edit `meta gen` preserved.
              // The question this gate can honestly answer is "is the GENERATED
              // contribution current?", and the recorded hash answers exactly it.
              // FAILS CLOSED, matching `isPristineGenerated`: with no recorded hash
              // nothing is proven, so the old byte verdict stands.
              driftedFiles.add(relKey);
              lines.push(`~ ${relKey} (committed content differs from a fresh regen)`);
            } else if (isOverwritten) {
              // Its generator says handEdits: "overwrite": `meta gen` replaces the edit
              // with fresh output, so it is drift that gen fixes, not a kept edit.
              driftedFiles.add(relKey);
              lines.push(
                `~ ${relKey} (edited by hand; its generator sets handEdits: "overwrite", so ` +
                  `'meta gen' replaces it with fresh output)`,
              );
            } else {
              // The generated contribution is current and the bytes still differ: a
              // hand edit `meta gen` preserved. Not drift, but never silent either.
              handEdited.add(relKey);
            }
          }
        }
      }
    }

    const sorted = [...driftedFiles].sort();
    return {
      clean: sorted.length === 0,
      driftedFiles: sorted,
      lines,
      handEditedNames: [...handEditedNames].sort(),
      editedOrphans: [...editedOrphans].sort(),
      outdatedNotes: [...outdatedNotes].sort(),
      handEdited: [...handEdited].sort(),
      docsIgnored,
      docsIgnoredDirs,
      onlyContentDiffers,
      ...(docsIgnoreUnavailable !== undefined ? { docsIgnoreUnavailable } : {}),
      driftedRender: new Map(sorted.flatMap((path) => {
        const text = rendered.get(join(root, path));
        return text === undefined ? [] : [[path, text] as const];
      })),
      ...(regen.renderedBy !== undefined ? { renderedBy: regen.renderedBy } : {}),
    };
  }
}
