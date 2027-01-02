import { dirname, join, relative } from "node:path";
import { parseGenArgs } from "../lib/args.js";
import { resolveGenConfig, resolveMigrateDefaults } from "../lib/config.js";
import { genMigrateAdvice } from "../lib/gen-migrate-advice.js";
import { loadMemoryOptionsFrom, loadMetaobjectsConfig, resolveGenCollection, resolveGenConfigDir } from "../lib/load-metaobjects-config.js";
import { collectionLoadOptions } from "../lib/collection-load-options.js";
import { formatGenResult, formatGenResultToon, type GenFileEntry, type GenFileStatus } from "../lib/output.js";
import { formatGenResultJson } from "../lib/output-json.js";
import type { OutputFormat } from "../lib/format.js";
import { log } from "../lib/log.js";
import { warnIfAgentContextMissesRequirements, warnIfAgentContextStale } from "../lib/agent-context-staleness.js";
import { requirementTestsAdvice } from "../lib/requirement-tests-advice.js";
import { warnIfManifestIgnored } from "../lib/manifest-ignored-check.js";
import { scanSourceForAntiPatterns, type AntiPatternScanOptions } from "../lib/anti-patterns.js";
import { enumLiteralFields } from "../lib/enum-literal-advisory.js";
import { declaredTables } from "../lib/table-name-advisory.js";
import {
  antiPatternRows, ranSection, RULE_ENUM_LITERAL, RULE_TABLE_NAME, skippedSection, warnAdvisory,
  type AdvisoryFindingRow, type AdvisorySection,
} from "../lib/advisory.js";
import { loadMemory, loadMemoryWithFindings, resolveCollection } from "@metaobjectsdev/sdk";
import {
  declaredGeneratorNames, modelHashTree, offGeneratorNames, resolveGenerators, runGen, undeclaredGeneratorsMessage, walkRequirements,
} from "@metaobjectsdev/codegen-ts";
import type { Generator } from "@metaobjectsdev/codegen-ts";
import type { WriteStatus } from "@metaobjectsdev/codegen-ts";
import { packageOfResolutionKey } from "@metaobjectsdev/metadata";
import { warnWidenedExtenders } from "../lib/widened-extenders.js";
import type { MetaRoot } from "@metaobjectsdev/metadata";
import type { Collection } from "@metaobjectsdev/sdk";
import { describeLoadError, FAILED_TO_LOAD_METADATA, reportLoadError } from "../lib/load-error.js";
import { isUnexpectedRuntimeFault, UNEXPECTED_FAULT_NOTICE } from "../lib/unexpected-fault.js";
import { STRICT_GEN_HINT, UNKNOWN_ATTR_GEN_ADVICE, unknownAttrWarnings } from "../lib/unknown-attr-warnings.js";
import { stockCopyNotice } from "./eject.js";
import { applyDeclines, parseAdvisoryIgnore } from "../lib/advisory-baseline.js";
import {
  buildCatalogListing, renderCatalogText, wiredGeneratorNames, offGeneratorNameSet, ownedGeneratorNames,
  declaredDepsOf,
} from "../lib/catalog-listing.js";
import { emitStructured, narrate } from "../lib/format.js";
import { composeCatalog } from "../lib/catalog.js";
import { describeError, describeErrorCause } from "../lib/error-text.js";
import { findRuntimeBoundaryCrossings, runtimeBoundaryWarnings } from "../lib/runtime-boundary-advisory.js";
import { hasLegacyDocsBlock, legacyDocsConfigMessage, NO_CONFIG_MESSAGE } from "../lib/docs-removed.js";
import { buildAgentSchemaInput } from "../lib/agent-schema.js";
import { schemaBuildOptions, schemaBuildOptionsOrWarn, type SchemaBuildOptions } from "../lib/schema-build-options.js";
import { isUnknownSchemaConventionsError } from "@metaobjectsdev/migrate-ts/offline";
import { requirementPayload } from "../lib/requirement-payload.js";
import {
  checkRequirements, formatDiagnostic, refusesBeforeGenerating, scanOptionsOf, scanRequirements,
} from "../lib/requirement-check.js";
import { existsSync } from "node:fs";
import { genMaySkip, reportGenSkip } from "../lib/gen-skip.js";
import {
  clearStoredFingerprint, computeGenInputs, decideGenSkip, keyFor, withModel, writeStoredFingerprint, type GenInputs,
} from "../lib/gen-fingerprint.js";
import { GEN_CONFIG_FILE } from "../lib/gen-collection.js";
import { rebuildMergeBaseFromHead } from "../lib/head-merge-base.js";
import { emittedTypeScriptProblems } from "../lib/emitted-ts-parse-check.js";

/**
 * Print a load failure with everything the loader's ADR-0009 envelope carried — the stable
 * code, the file, the json path, and the loader's own next steps — instead of the bare
 * `err.message` five commands used to print. See `lib/load-error.ts`.
 */


/** Write outcomes that change a file on disk — the ones that can carry a schema change. */
const CHANGED_STATUSES: ReadonlySet<WriteStatus> = new Set<WriteStatus>(["new", "overwrite", "merged", "conflict", "removed"]);

export function mapStatus(s: WriteStatus): GenFileStatus {
  switch (s) {
    case "new":       return "new";
    // NOT folded into "new": an existing artifact being rewritten is a different
    // fact from an entity appearing, and the engine has always distinguished them.
    case "overwrite": return "overwrite";
    case "merged":    return "merged";
    case "conflict":  return "conflict";
    case "unchanged":
    case "skipped":   return "unchanged";
    case "refused":   return "refused";
    // --baseline=adopt — recorded as the merge base, nothing written. Its own word,
    // for the same reason "overwrite" is not "new": the adopter has to know a manifest
    // now exists to commit.
    case "adopted":   return "adopted";
    // FR-038 §8 — a generated file deleted because it is no longer generated.
    // Shown as its own outcome, not folded into "unchanged": a run summary that
    // lists writes but hides deletions is how a silent deletion happens.
    case "removed":   return "removed";
  }
}

export async function genCommand(args: string[], cwd: string, fmt: OutputFormat = "text"): Promise<number> {
  let flags;
  try { flags = parseGenArgs(args); }
  catch (err) { log.error(describeError(err)); return 2; }

  // ADR-0021 D3 — `meta gen --list`: print the generator CATALOG and exit 0 WITHOUT
  // running codegen. No project is required (like `meta types`): "what can this engine
  // do" is a question about the installed engine. `--probe` adds "...and what would
  // each emit for MY model", which does need one.
  if (flags.list) {
    return listCatalogCommand(cwd, fmt, flags.probe);
  }
  if (flags.probe) {
    log.error("--probe is only meaningful with --list. Run: meta gen --list --probe");
    return 2;
  }

  const cliConfig = resolveGenConfig(flags);

  // Discovery and load are two separate failure modes, kept in separate try
  // blocks deliberately: a broad catch around both previously swallowed
  // genuine ParseErrors (e.g. `origin.@via "X.y" ...: no such relationship
  // "y" on X`) as "no metaobjects/ found", masking the real failure.
  // `resolveCollection` raises `ERR_COLLECTION_NOT_FOUND` with its own
  // message when nothing is discovered and no default directory exists.
  //
  // Discovery runs BEFORE the config read, deliberately: everything named BY the
  // metadata resolves against the directory `resolveCollection` decided the
  // metadata belongs to. Reading THAT from ambient cwd while the metadata came
  // from an ancestor is the divergence this design exists to remove (design
  // §4.6.1).
  let collection;
  try {
    collection = await resolveCollection(cwd);
  } catch (err) {
    log.error(describeError(err));
    return 2;
  }
  // ...but `metaobjects.config.ts` is not named by the metadata: it is this
  // package's own answer to a different question (design §4.6 — "how is code
  // generated here?", per-port, versus the port-neutral "where does metadata come
  // from?"). It gets its own nearest-ancestor walk, so a JS app under a Maven- or
  // pip-rooted repo generates with the config sitting beside it rather than
  // demanding one at the repo root that no such repo has (#326). Everything the
  // TS config names follows it — `outDir`, `targets`, and the
  // `.metaobjects/.gen-state/` merge base that mirrors that output, which must be
  // per-package or two apps sharing one collection would clobber each other's.
  // Nearest wins, so a subdirectory declaring nothing still walks up to the
  // project root's config exactly as before.
  const projectRoot = resolveGenConfigDir(cwd, collection.configDir);

  // ...and a package that declares its own sources GENERATES from them (#340). An
  // ancestor collection is the default for a package that declares none, never an
  // addition to one that does — otherwise a sub-project's output silently absorbs
  // metadata from unrelated trees. Identical object when the two configs sit together.
  const genCollection = await resolveGenCollection(collection, projectRoot);

  // ADR-0064 — the generator half of the skip key (engine, codegen config and owned
  // generators, templates, project config, output-changing flags), read now, before the run
  // can write anything. The model half is added once the metadata has loaded.
  // A run that names entities is narrowed and forces exactly those: it never skips, never
  // stores a key and leaves the stored full-run key alone, so it can neither write nor satisfy it.
  const skipBase: GenInputs | undefined = !cliConfig.dryRun && flags.entities.length === 0
    && existsSync(join(projectRoot, GEN_CONFIG_FILE))
    ? computeGenInputs(projectRoot, collection, genCollection, {
      entities: flags.entities,
      generators: flags.generators,
      strict: flags.strict,
      baseline: flags.baseline,
    })
    : undefined;

  // Advisory: nudge to refresh the agent context and skills if they predate this CLI.
  // Rooted at `projectRoot`, not ambient cwd — the scaffolded agent context sits
  // with the project that declares the metadata, so a run from a subdirectory
  // would find no manifest there and silently skip the nudge. `meta verify` makes
  // the same call for the same reason; the two commands describe this and the
  // anti-pattern scan below as one advisory pass, so they must scan one tree.
  //
  // EVERY warning this run prints is also collected here, in the order printed, because
  // the structured result carries them. They used to reach stderr only — and on a pipe,
  // where the default format is the document, a reader of that document saw a clean run
  // with every caveat missing. A new warning site adds to this list.
  const warnings: string[] = [];
  const advise = (line: string | undefined): void => { if (line !== undefined) warnings.push(line); };
  advise(warnIfAgentContextStale(projectRoot));
  // Advisory: the committed hash manifest is what makes hand-edit detection work on a
  // machine that did not generate the output. Silent unless it is ignored. Keyed on
  // projectRoot, not cwd, for the same reason its neighbour is — the manifest belongs to
  // whichever directory `resolveCollection` decided the metadata lives in.
  // Asked AFTER the run's own writes (or on the skip path, where nothing is written): the first 1.3 run
  // over a 1.2 tree migrates the manifest and rewrites `.metaobjects/.gitignore` to un-ignore it, so a
  // check made up front reported a rule this very run had just removed.
  const adviseManifestIgnored = (): void => advise(warnIfManifestIgnored(projectRoot));
  // Owned generator copies that are the shipped reference, unchanged: they miss every later fix.
  // Says nothing when the project owns none, and never affects the exit code.
  const stockNotice = await stockCopyNotice(projectRoot).catch(() => undefined);
  if (stockNotice !== undefined) { log.warn(stockNotice); advise(stockNotice); }

  // ADR-0034 Amendment 9: the config IS the list. With none there is nothing to generate,
  // documentation included, and a run that wrote nothing silently would read as a pass.
  if (!existsSync(join(projectRoot, "metaobjects.config.ts"))) {
    log.error(NO_CONFIG_MESSAGE);
    return 2;
  }
  let forgeConfig;
  try {
    forgeConfig = await loadMetaobjectsConfig(projectRoot);
  } catch (err) {
    log.error(describeError(err));
    return 2;
  }
  // A 1.0 `docs` block configured a command that no longer exists. Nothing reads it, so the
  // run would write no documentation; it fails before writing anything instead.
  if (hasLegacyDocsBlock(forgeConfig)) {
    log.error(legacyDocsConfigMessage("meta gen"));
    return 2;
  }
  // `--generators` narrows to DECLARED entries, by stable name; it never adds one.
  const catalog = composeCatalog();
  if (flags.generators !== undefined) {
    let declared: string[];
    try {
      declared = declaredGeneratorNames(forgeConfig, catalog);
    } catch (err) {
      log.error(describeError(err));
      return 2;
    }
    const unknown = flags.generators.filter((n) => !declared.includes(n));
    if (unknown.length > 0) {
      log.error(`meta gen: ${undeclaredGeneratorsMessage(unknown, declared, offGeneratorNames(forgeConfig, catalog))}`);
      return 2;
    }
  }

  let loaded;
  const loadOptions = {
    ...collectionLoadOptions(genCollection),
    ...loadMemoryOptionsFrom(forgeConfig),
  };
  try {
    // `--strict` is the load `meta verify` makes (ADR-0023): an unknown attribute stops the
    // run before anything is written, instead of being warned about and generated anyway.
    loaded = await loadMemoryWithFindings(genCollection.configDir, flags.strict ? { ...loadOptions, strict: true } : loadOptions);
  } catch (err) {
    reportLoadError(log, FAILED_TO_LOAD_METADATA, err);
    // The hint explains the strict-only rejection (an undeclared attribute); any other load
    // failure is not something `--strict` caused, so it gets no hint.
    if (flags.strict && describeLoadError(err).code === "ERR_UNKNOWN_ATTR") {
      log.error(STRICT_GEN_HINT);
    }
    return 1;
  }

  // ADR-0064 — the skip key's model half, from the same load the warnings below come from.
  // The skip decision itself runs below, after those warnings have been printed.
  const skipInputs = skipBase !== undefined ? withModel(skipBase, modelHashTree(loaded.root)) : undefined;

  // ADR-0023: gen loads leniently, so an unknown attribute (`isAbstrakt: true`, a
  // misspelt `@required`) used to pass without a word while `meta verify` rejected the
  // same file — and the typo changed what was generated. The unquoted comma is the same
  // gap from the value side: `description: hello, world` in a one-line YAML record splits
  // the value, the trailing `world` materializes as an attr that cannot convert, the
  // lenient load drops it silently and `meta verify` refuses it. Say so, naming attribute,
  // node and file. Advisory: the exit code is unchanged.
  // The findings come from the same load: the model is loaded once (a strict re-parse
  // only when the lenient load left a trace of either kind).
  const metadata = loaded.root;
  const unknownAttrFindings = unknownAttrWarnings(loaded.unknownAttributes, projectRoot);
  const unknownAttrs = unknownAttrFindings.length > 0
    ? [...unknownAttrFindings, UNKNOWN_ATTR_GEN_ADVICE]
    : [];
  for (const w of unknownAttrs) { log.warn(`warning: ${w}`); warnings.push(w); }

  // rc.21 part B (I2): an extender whose view now returns every row of a TPH base. Said before
  // the skip, so a skipped run still says it (as `dotnet meta gen` does): the finding is about the
  // model, and a warning that stops appearing once nothing changes is one the user never fixes.
  warnings.push(...warnWidenedExtenders(metadata, (line) => log.warn(line)));

  // ADR-0057 Amendment 3 — with a requirement setting on, a requirement error stops the run
  // here: before the skip (a run with nothing to render must not pass either) and before the
  // stored key is cleared, so nothing on disk changes, records included. The WHOLE model is
  // checked, whatever entities were asked for. Whether a live requirement's test has passed is
  // `meta verify`'s question: no test can have run on code that is not generated yet.
  if (refusesBeforeGenerating(genCollection.rulesSettings)) {
    const scan = scanRequirements(metadata, {
      coverable: genCollection.inCoverage,
      inLedger: genCollection.inLedger,
      imported: genCollection.imported,
      ...scanOptionsOf(genCollection.rulesSettings),
    });
    const errors = checkRequirements(metadata, scan).filter((d) => d.severity === "error");
    if (errors.length > 0) {
      for (const d of errors) log.error(formatDiagnostic(d));
      log.error(`meta gen — requirements: ${errors.length} error(s), no file was written.`);
      return 1;
    }
  }

  // ADR-0064 — skip rendering when the loaded model and every generator input match the last
  // successful run and every file it recorded exists. Nothing renders and nothing is written,
  // the manifest and the stored key included. `--force` (and every mode that does not write)
  // never skips.
  if (skipInputs !== undefined && genMaySkip(flags)) {
    const verdict = decideGenSkip(skipInputs);
    if (verdict.skip) {
      adviseManifestIgnored();
      await reportGenSkip(fmt, verdict.recorded.length, warnings);
      return 0;
    }
  }

  // The schema settings `meta migrate` builds with, for the Prisma schema, the schema page and
  // the migrate advice. A conventions preset that does not resolve is a config error here as in
  // `meta migrate` and `meta verify`: generating with the default names instead would write a
  // Prisma schema whose keys the database does not have.
  let schemaOptions: SchemaBuildOptions;
  try {
    schemaOptions = schemaBuildOptions(genCollection, forgeConfig);
  } catch (err) {
    if (!isUnknownSchemaConventionsError(err)) throw err;
    log.error(`gen: ${err.message}`);
    return 2;
  }

  // A positional that matches no loaded object is refused, exit 2, even beside names that
  // do match: the selection would silently generate less than was asked for. Every port
  // refuses it in the same words (Python and C# `--entities`, Maven `-Dmeta.entities`).
  const unknownRefusal = refuseUnknownPositional(cliConfig.entities, metadata);
  if (unknownRefusal !== undefined) {
    log.error(unknownRefusal);
    return 2;
  }

  // FR-023 §11.1 item 2 — refuse a positional that names ONLY objects imported
  // from a dependency and excluded from output by the default exclusion rule.
  // The refusal above covers a name matching nothing loaded at all; this
  // one covers a name that matches something real, just not something this
  // project generates.
  const importedRefusal = refuseImportedPositional(cliConfig.entities, metadata, genCollection);
  if (importedRefusal !== undefined) {
    log.error(importedRefusal);
    return 2;
  }

  // ADR-0064 — the key this run will store, from the inputs as read before it, plus the
  // extra inputs its generators declare (hashed now, before they run). A run that
  // includes a generator that cannot declare its inputs stores none and never skips. The
  // old fingerprint goes first: a run that fails half-way must not leave one that claims
  // its half-written output is current.
  const declaredGenerators = forgeConfig.generators ?? [];
  let resolvedGenerators: Generator[] | undefined;
  // A name the registry does not know fails the run below; until then it is uncacheable.
  try { resolvedGenerators = resolveGenerators(declaredGenerators); } catch { resolvedGenerators = undefined; }
  const cacheable = resolvedGenerators !== undefined && resolvedGenerators.every((g) => g.cache !== false);
  const extras = (resolvedGenerators ?? []).flatMap((g) => [
    ...(g.inputs ?? []),
    ...(g.readsMetadataSources === true ? genCollection.sourceRoots : []),
  ]);
  const nextKey = skipInputs !== undefined ? keyFor(skipInputs, extras) : undefined;
  if (skipInputs !== undefined) clearStoredFingerprint(skipInputs.genStateDir);

  let result;
  try {
    result = await runGen({
      config: forgeConfig,
      metadata,
      projectRoot,
      // Emitted TypeScript must parse before any of it is written (the same check verify runs).
      checkEmitted: (files) => emittedTypeScriptProblems(files, projectRoot),
      // The COMPOSED catalog, so the requires / api-framework gates can see the react
      // and tanstack entries too. codegen-ts only knows its own slice.
      catalog,
      ...(flags.generators !== undefined && { generatorNames: flags.generators }),
      baseline: flags.baseline,
      // No snapshot body on this machine (a fresh clone, CI) and a hand-edited file: render
      // what HEAD's metadata generated, so the edit can be merged instead of refused.
      rebuildMergeBase: () => rebuildMergeBaseFromHead({
        projectRoot,
        discovered: collection,
        collection: genCollection,
        generatorInputs: (resolvedGenerators ?? []).flatMap((g) => g.inputs ?? []),
        render: async (configDir, emptyGenStateDir) => {
          const head = await resolveCollection(configDir, { explicitDir: configDir });
          const { root } = await loadMemoryWithFindings(head.configDir, {
            ...collectionLoadOptions(head),
            ...loadMemoryOptionsFrom(forgeConfig),
          });
          const headSchema = schemaBuildOptions(head, forgeConfig);
          // Never narrowed to the named entities: the manifest records what a full run wrote.
          const rendered = await runGen({
            config: forgeConfig,
            metadata: root,
            projectRoot,
            genStateDir: emptyGenStateDir,
            dryRun: true,
            catalog,
            ...(flags.generators !== undefined && { generatorNames: flags.generators }),
            scope: head.inScope,
            imported: head.imported,
            inLedger: head.inLedger,
            sourceFiles: head.ownFiles,
            sourceRoots: sourceRootsOf(head),
            // This run's own render already said whatever these have to say.
            agentSchema: () => buildAgentSchemaInput(
              root, forgeConfig.dialect, () => {}, headSchema, head.migrateDialect !== undefined,
            ),
            schemaSettings: headSchema,
            libraries: head.libraries,
            requirementLedger: () => requirementPayload(root, head),
          });
          return rendered.rendered;
        },
      }),
      // --dry-run must actually preview. This was previously passed only to the
      // display object below, so a "preview" run wrote every file.
      dryRun: cliConfig.dryRun,
      // Collection-level `scope` (Task 12b) — the output filter over
      // GENERATED entities, never over what the collection loads. Always
      // passed: an unconfigured project's predicate admits everything, so this
      // is a no-op for the common case, not a behavior change.
      scope: genCollection.inScope,
      imported: genCollection.imported,
      // FR-023 — a dependency's requirement this project did not inherit gets no test.
      inLedger: genCollection.inLedger,
      // FR-023 §4.3 — the collection's own source files (never a dependency's
      // snapshot artifact), so sharedModelFile() defaults its `files` selection
      // to exactly what this project itself declares.
      sourceFiles: genCollection.ownFiles,
      // The source DIRECTORIES, with each dependency artifact's, for a generator that loads
      // the model with a loader of its own (the docs site).
      sourceRoots: sourceRootsOf(genCollection),
      // The physical schema `agent/schema.md` describes, built only if `agentDocsFile()` asks.
      agentSchema: () => schemaOptions === undefined ? undefined : buildAgentSchemaInput(
        metadata,
        forgeConfig.dialect,
        (m) => { const w = `[agent-docs] ${m}`; log.warn(w); warnings.push(w); },
        schemaOptions,
        genCollection.migrateDialect !== undefined,
      ),
      // The Prisma schema names its keys by the same conventions migrate uses.
      schemaSettings: schemaOptions,
      // FR-043 §6 — the shipped-library selection. Always passed, including as `[]`:
      // that is what tells the post-selection audit "this project opted into none",
      // which is a different statement from a programmatic caller that never said.
      libraries: genCollection.libraries,
      // The requirement ledger the docs site's model explorer shows, built only if it asks.
      requirementLedger: () => requirementPayload(metadata, genCollection),
      ...(cliConfig.entities.length > 0 ? { entityFilter: cliConfig.entities } : {}),
    });
  } catch (err) {
    log.error(`gen failed: ${describeError(err)}`);
    for (const line of describeErrorCause(err, flags.verbose)) log.error(line);
    if (isUnexpectedRuntimeFault(err, projectRoot)) log.error(UNEXPECTED_FAULT_NOTICE);
    return 1;
  }

  for (const w of result.warnings) { log.warn(w); warnings.push(w); }
  adviseManifestIgnored();

  // Requirements the project declares (its own and the inherited ones it keeps, as the
  // requirement-tests generator itself walks them) and nothing that tests them: say which line
  // to wire. And when the scaffolded agent context predates the requirements pages, say how to
  // install them. Both advisory; neither reaches the exit code.
  const requirementCount = walkRequirements(metadata, genCollection.inLedger).length;
  let declaredNames: string[] = [];
  try { declaredNames = declaredGeneratorNames(forgeConfig, catalog); } catch { /* reported by runGen */ }
  const testsAdvice = requirementTestsAdvice(declaredNames, requirementCount);
  if (testsAdvice !== undefined) { log.warn(testsAdvice); warnings.push(testsAdvice); }
  advise(warnIfAgentContextMissesRequirements(projectRoot, requirementCount > 0));

  // A first-run POINTER, not a warning: an empty selection is the designed state of a
  // fresh `meta init`, so calling it a problem would make every new project start with
  // one. It says what to do next and disappears the moment anything is wired.
  if ((forgeConfig.generators?.length ?? 0) === 0) {
    // stdout only in text format: a structured run carries the same pointer in the
    // document's `help`, and a sentence in front of the document breaks `| jq`.
    narrate(fmt,
      "\nNothing is generated until you choose it — `generators: []` is what `meta init` " +
        "scaffolds, by design.\n" +
        "  meta gen --list --probe    the catalog: the import that runs each generator as " +
        "shipped, and how many files it would emit for YOUR model\n" +
        "  meta eject <name>...       copy one into your repo to change what it emits; it " +
        "prints the import to swap in, the entry to wire, and what to install\n" +
        "Documentation is chosen the same way: docsSiteFile(), apiDocsFile() and the rest, with a " +
        "`docs` target.",
    );
  }

  // result.files[].path is the absolute full path from decideAndWrite. With
  // per-target output, show each path relative to the project root so files in
  // different targets are distinguishable.
  const files: GenFileEntry[] = result.files.map((f) => ({
    path: relative(projectRoot, f.path),
    status: mapStatus(f.status),
    info: "",
  }));

  // Advisory: generated code importing the owned adapter copy from outside its own
  // workspace package (a monorepo) or its tsconfig's `rootDir` will not build. Warning only.
  if (!cliConfig.dryRun) {
    for (const w of runtimeBoundaryWarnings(
      findRuntimeBoundaryCrossings(projectRoot, result.files.map((f) => f.path)),
    )) { log.warn(`warning: ${w}`); warnings.push(w); }
  }

  const targetDirs = Array.from(new Set(
    (forgeConfig.targets ? Object.values(forgeConfig.targets).map((t) => t.outDir) : [])
      .concat([forgeConfig.outDir]),
  ));

  // The advisory verify-as-teacher pass now runs BEFORE the result is rendered,
  // because its findings ride IN the result. It used to run after the payload was
  // printed and write only to stderr as text, so `meta gen --format json` on a run
  // with hundreds of findings emitted a document that mentioned none of them — the
  // structured output being the documented default for an agent on a pipe.
  // Warnings ONLY — nothing here reaches the exit code (bias to under-flagging).
  const antiPatterns = runAntiPatternScan(
    projectRoot, cliConfig.dryRun, flags.noAntipatterns, forgeConfig.verify?.antiPatternIgnore,
    () => ({
      enums: enumLiteralFields(metadata, declaredNames, genCollection.imported),
      tables: declaredTables(metadata, declaredNames, genCollection.imported),
    }));

  const migrateDefaults = await resolveMigrateDefaults(projectRoot);
  const migrateAdvice = await genMigrateAdvice({
    schema: schemaOptions,
    metadata,
    dialect: forgeConfig.dialect,
    migrateDialect: migrateDefaults.dialect,
    projectRoot,
    migrateOutDir: migrateDefaults.outDir,
    migrateFormat: migrateDefaults.format,
    changedFiles: result.files.filter((f) => CHANGED_STATUSES.has(f.status)).map((f) => f.path),
  });

  const genResult = {
    files,
    outDir: targetDirs.length > 1 ? targetDirs.join(", ") : forgeConfig.outDir,
    dialect: forgeConfig.dialect,
    dryRun: cliConfig.dryRun,
    // Text mode already printed these to stderr above; the structured forms carry them.
    warnings: fmt === "text" ? [] : warnings,
    antiPatterns,
    generatorCount: forgeConfig.generators?.length ?? 0,
    ...(migrateAdvice !== undefined ? { migrateAdvice } : {}),
  };
  const output =
    fmt === "toon" ? formatGenResultToon(genResult)
    : fmt === "json" ? formatGenResultJson(genResult)
    : formatGenResult(genResult, { isTTY: !!process.stdout.isTTY });

  log.info(output);

  // End-of-run conflict summary — surfaces in CI logs alongside the file
  // listing. The non-zero exit code below carries the failure signal.
  if (result.conflicts.length > 0) {
    const list = result.conflicts
      .map((c) => `  - ${relative(projectRoot, c.path)}`)
      .join("\n");
    log.warn(
      `meta gen completed with ${result.conflicts.length} conflict(s). ` +
        `Resolve and re-run to advance the canonical state.\n${list}`,
    );
  }

  // The human-readable half of the advisory pass, printed after the file listing
  // where a reader expects it. Capped for a terminal; the structured payload above
  // already carried every finding, so a structured run prints only a pointer here.
  const literals = antiPatterns.rows.filter((r) => r.rule === RULE_ENUM_LITERAL);
  const tableNames = antiPatterns.rows.filter((r) => r.rule === RULE_TABLE_NAME);
  const handRolled = antiPatterns.rows.filter((r) => r.rule !== RULE_ENUM_LITERAL && r.rule !== RULE_TABLE_NAME);
  for (const [rows, what] of [
    [handRolled, "place(s) hand-roll what MetaObjects can model (advisory — declaring the construct lets codegen own it)"],
    [literals, "enum member(s) typed as a string beside the generated constant (advisory)"],
    [tableNames, "declared table name(s) typed inside SQL (advisory)"],
  ] as const) {
    if (rows.length === 0) continue;
    log.warn(`\nmeta gen — ${rows.length} ${what}:`);
    warnAdvisory(rows.map((r) => `  ${r.message}`), flags.limit, { structured: fmt !== "text" });
  }

  const hasFailure = files.some((f) => f.status === "conflict" || f.status === "refused");
  if (!hasFailure && result.sweepRefused !== true && skipInputs !== undefined && nextKey !== undefined && cacheable && declaredGenerators.length > 0) {
    writeStoredFingerprint(projectRoot, skipInputs.genStateDir, nextKey, extras, result.outsidePaths);
  }
  return hasFailure ? 1 : 0;
}

/**
 * FR-023 §11.1 item 2 — the error message for `meta gen <Name>` when EVERY
 * loaded object named `<Name>` is imported from a dependency and excluded from
 * output (imported metadata is load-only by default; only the consumer's own
 * `scope.include` naming the package literally opts it in). Returns undefined
 * for every other case, INCLUDING a name matching nothing at all — that stays
 * the runner's existing "no entities matched" warning, unchanged.
 *
 * A bare positional is a NAME, not a fully-qualified one (`cliConfig.entities`
 * is matched against `entity.name` elsewhere in this file the same way), so two
 * packages declaring the same short name are both candidates; the refusal
 * fires only when NONE of them would generate.
 */
function refuseImportedPositional(
  entityNames: readonly string[],
  metadata: MetaRoot,
  collection: Collection,
): string | undefined {
  if (entityNames.length === 0) return undefined;
  const allObjects = metadata.objects();
  for (const name of entityNames) {
    const matches = allObjects.filter((o) => o.name === name);
    if (matches.length === 0) continue; // nothing loaded by this name — refuseUnknownPositional has already refused it
    const allExcludedImports = matches.every((o) => {
      const fqn = o.resolutionKey();
      return collection.imported(fqn) && !collection.inScope(fqn);
    });
    if (!allExcludedImports) continue;
    const fqn = matches[0]!.resolutionKey();
    const pkg = packageOfResolutionKey(fqn);
    const dependencyName = collection.dependencies.find((d) => d.packages.includes(pkg))?.name ?? pkg;
    return (
      `meta gen: '${name}' (${fqn}) is imported from dependency '${dependencyName}' and is not ` +
      `generated here — add its package to scope.include in .metaobjects/config.json to generate it`
    );
  }
  return undefined;
}

/**
 * The refusal for positionals that match no loaded object by short name, or `undefined`
 * when every name matches (or none is given). Names are matched as `refuseImportedPositional`
 * matches them: against `entity.name`, never a qualified name.
 */
function refuseUnknownPositional(entityNames: readonly string[], metadata: MetaRoot): string | undefined {
  if (entityNames.length === 0) return undefined;
  const known = new Set(metadata.objects().map((o) => o.name));
  const unknown = entityNames.filter((n) => !known.has(n));
  if (unknown.length === 0) return undefined;
  return `meta gen: names ${unknown.map((n) => `'${n}'`).join(", ")}, which matches no object in the metadata.`;
}

/**
 * Run the advisory verify-as-teacher scan (same pass `meta verify` runs): surface
 * authored source that hand-rolls what the metadata could model. `gen` is the
 * command an agent always runs, so this is where the teaching actually reaches it.
 *
 * Returns the section EITHER WAY — a skip is reported with its reason rather than
 * dropped, so a reader can tell "found nothing" from "never looked". Warnings only;
 * it can never affect the exit code. Suppress with --no-antipatterns or
 * META_NO_ANTIPATTERNS=1 (both opt-outs work on `meta gen` and `meta verify`).
 */
function runAntiPatternScan(
  projectRoot: string,
  dryRun: boolean,
  noAntipatterns: boolean,
  ignoreList: readonly unknown[] | undefined,
  modelRules: () => Pick<AntiPatternScanOptions, "enums" | "tables">,
): AdvisorySection<AdvisoryFindingRow> {
  // A --dry-run writes nothing, so it teaches nothing; the scan is skipped, as it
  // always has been. The payload now says that instead of looking clean.
  if (dryRun) return skippedSection("skipped on --dry-run (the advisory pass runs on a real write run)");
  if (noAntipatterns) return skippedSection("suppressed by --no-antipatterns");
  if (process.env.META_NO_ANTIPATTERNS === "1") return skippedSection("suppressed by META_NO_ANTIPATTERNS=1");
  try {
    // Plain string entries prune the scan; reasoned entries decline the rows they match.
    const parsed = parseAdvisoryIgnore(ignoreList);
    const rows = antiPatternRows(scanSourceForAntiPatterns(projectRoot, { ignore: parsed.globs, ...modelRules() }));
    return ranSection(applyDeclines(rows, parsed).kept);
  } catch (err) {
    // Never let an advisory scan break gen — but never claim it found nothing either.
    return skippedSection(`the scan failed: ${describeError(err)}`);
  }
}

/**
 * `meta gen --list` — the generator catalog (ADR-0021 D3; opt-in-codegen design §D3).
 *
 * Codegen is opt-in, so this is the door: the tool describes what it can do and the
 * builder decides what the app needs. Rows are grouped by `layer`, the axis you select
 * by; `--format json|toon` emits the same catalog as ONE document (nothing else on
 * stdout, per `meta types`' purity rule).
 *
 * With `--probe`, every catalog generator is constructed and dry-run against this
 * project's real model, so the `capability` layer stops being a list of labels and
 * becomes `output-parser: 3, callable: 0, requirement-tests: 7` — information that
 * cannot go stale, because it does not describe the generators, it runs them.
 */
async function listCatalogCommand(
  cwd: string,
  fmt: OutputFormat,
  probe: boolean,
): Promise<number> {
  let opts: Parameters<typeof buildCatalogListing>[0] = {};

  if (probe) {
    // A probe reports what YOUR model would produce, so a project is mandatory here
    // even though it is optional for a bare --list. Failing loudly beats a listing of
    // zeros that reads like "none of these apply to you".
    let collection;
    try {
      collection = await resolveCollection(cwd);
    } catch (err) {
      log.error(
        `meta gen --list --probe needs a project to probe: ${describeError(err)}\n` +
          "Run `meta gen --list` (no --probe) for the catalog on its own.",
      );
      return 2;
    }
    const projectRoot = resolveGenConfigDir(cwd, collection.configDir);
    const genCollection = await resolveGenCollection(collection, projectRoot);

    let forgeConfig;
    try {
      forgeConfig = await loadMetaobjectsConfig(projectRoot);
    } catch (err) {
      log.error(describeError(err));
      return 2;
    }

    let metadata;
    try {
      metadata = await loadMemory(genCollection.configDir, {
        ...collectionLoadOptions(genCollection),
        ...loadMemoryOptionsFrom(forgeConfig),
      });
    } catch (err) {
      reportLoadError(log, FAILED_TO_LOAD_METADATA, err);
      return 1;
    }
    const schemaOptions = schemaBuildOptionsOrWarn(genCollection, forgeConfig, () => {});

    opts = {
      project: {
        projectRoot,
        config: forgeConfig,
        wiredNames: wiredGeneratorNames(forgeConfig),
        offNames: offGeneratorNameSet(forgeConfig),
        ownedNames: ownedGeneratorNames(projectRoot),
        declaredDeps: declaredDepsOf(projectRoot),
        // FR-043 — the library rows read the selection from the COLLECTION, which is
        // where `libraries` lives now (`.metaobjects/config.json`), not from the
        // codegen config it was moved out of.
        libraries: genCollection.libraries,
      },
      // The run inputs `meta gen` supplies below: `shared-model` cannot be counted without the
      // collection's own files, `docs-site` without its source directories, and `agent-docs`
      // leaves out its schema page without the schema. The schema's skip reasons are not
      // printed: a count is what the probe reports.
      probe: {
        metadata,
        scope: genCollection.inScope,
        imported: genCollection.imported,
        inLedger: genCollection.inLedger,
        sourceFiles: genCollection.ownFiles,
        sourceRoots: sourceRootsOf(genCollection),
        agentSchema: () => schemaOptions === undefined ? undefined : buildAgentSchemaInput(
          metadata,
          forgeConfig.dialect,
          () => {},
          schemaOptions,
          genCollection.migrateDialect !== undefined,
        ),
        // The Prisma schema names its keys by the same conventions migrate uses.
        ...(schemaOptions !== undefined && { schemaSettings: schemaOptions }),
      },
    };
  } else {
    // No probe: still report `wired` / `owned` when a project happens to be here, since
    // both are free. A directory with no config is not an error — the catalog is a fact
    // about the installed engine.
    try {
      const collection = await resolveCollection(cwd);
      const projectRoot = resolveGenConfigDir(cwd, collection.configDir);
      const forgeConfig = await loadMetaobjectsConfig(projectRoot);
      opts = {
        project: {
          projectRoot,
          config: forgeConfig,
          wiredNames: wiredGeneratorNames(forgeConfig),
          offNames: offGeneratorNameSet(forgeConfig),
          ownedNames: ownedGeneratorNames(projectRoot),
          declaredDeps: declaredDepsOf(projectRoot),
          libraries: collection.libraries,
        },
      };
    } catch {
      // No project here — the catalog stands on its own.
    }
  }

  const rows = await buildCatalogListing(opts);
  if (fmt === "text") log.info(renderCatalogText(rows, probe));
  else emitStructured(rows, fmt);
  return 0;
}

/**
 * The collection's metadata source directories, followed by the directory of each dependency's
 * artifact: a loader that reads whole directories (the docs site's) needs both, or an
 * `extends` onto an imported abstract would not resolve in it.
 */
export function sourceRootsOf(collection: Collection): string[] {
  return [...collection.sourceRoots, ...new Set(collection.dependencies.map((d) => dirname(d.artifactPath)))];
}
