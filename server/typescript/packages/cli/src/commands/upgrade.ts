// server/typescript/packages/cli/src/commands/upgrade.ts
//
// `meta upgrade` — rewrite what the current loader no longer accepts in this project's
// metadata: RETIRED vocabulary (`retired-vocabulary.ts`) and ATTRIBUTE CONTRADICTIONS —
// pairs of live attributes that may not sit on one node (`attr-contradictions.ts`).
//
// DELIBERATELY NOT `meta migrate`. That command owns DATABASE SCHEMA (ADR-0015) and an
// adopter reading `migrate` expects DDL. Overloading it with a metadata rewrite would make
// the most destructive command in the toolchain ambiguous about what it touches.
//
// IT DOES NOT LOAD THE METADATA, and cannot. Once vocabulary is deregistered, metadata
// carrying it fails the load — which is exactly the state this command exists to repair. So
// it resolves the file SET through `resolveCollection` (the single authority on where
// metadata lives) and hands each file's RAW TEXT to the rewriter. See
// `metadata/src/vocabulary-rewrite.ts` for why that is the only workable shape.
//
// DRY-RUN BY DEFAULT, per this repo's convention for anything that edits committed files.
// `--apply` writes. Refusals exit NON-ZERO even when every mechanical change succeeded, so
// CI cannot mistake a partial upgrade for a finished one.

import { readFile, writeFile } from "node:fs/promises";
import { extname, relative } from "node:path";
import { resolveCollection } from "@metaobjectsdev/sdk";
import {
  jsonDeclaredNodes,
  rewriteDocument,
  valueObjectParts,
  databaseDefaultClashes,
  composeRegistry,
  coreProviders,
  SUBTYPE_BASE,
  retirementSuggestions,
  type MetaDataTypeProvider,
} from "@metaobjectsdev/metadata";
import { loadProjectProviders } from "../lib/load-metaobjects-config.js";
import { log } from "../lib/log.js";
import { describeError } from "../lib/error-text.js";
import { unknownFlagMessage } from "../lib/strict-args.js";

/** YAML authoring (ADR-0006). Rewritten by the `yaml`-backed arm, loaded on demand below. */
const YAML_EXTENSIONS = new Set([".yaml", ".yml"]);

interface UpgradeFlags {
  apply: boolean;
  maxVersion?: string;
  projectRoot?: string;
}

/** The flags `parseArgs` below accepts, for the unknown-flag refusal. */
const UPGRADE_FLAGS: readonly string[] = ["--apply", "--to"];

function parseArgs(argv: string[]): UpgradeFlags {
  const flags: UpgradeFlags = { apply: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--apply") flags.apply = true;
    else if (a === "--to") {
      const v = argv[++i];
      if (v === undefined) throw new Error("--to needs a version");
      flags.maxVersion = v;
    } else if (a.startsWith("--to=")) flags.maxVersion = a.slice("--to=".length);
    else if (a === "--help" || a === "-h") throw new Error("__help__");
    else if (!a.startsWith("-")) flags.projectRoot = a;
    else throw new Error(unknownFlagMessage("upgrade", a, UPGRADE_FLAGS));
  }
  return flags;
}

export async function upgradeCommand(args: string[], cwd: string): Promise<number> {
  let flags: UpgradeFlags;
  try {
    flags = parseArgs(args);
  } catch (err) {
    if (describeError(err) === "__help__") {
      log.info(
        "meta upgrade [<project>] [--to <version>] [--apply]\n\n" +
          "  Rewrites metadata the current loader no longer accepts, in JSON and YAML alike:\n" +
          "  retired vocabulary, and pairs of live attributes that may no longer sit together.\n" +
          "  Previews by default; --apply writes.\n" +
          "  Changes needing a human decision are REFUSED and listed with their guide.\n\n" +
          "  Exit: 0 clean · 1 refusals remain · 2 bad usage · 3 some files could not be read.",
      );
      return 0;
    }
    log.error(describeError(err));
    return 2;
  }

  const projectRoot = flags.projectRoot ?? cwd;

  // The agent context (the `metaobjects-*` skills) is versioned with the tool, and an agent
  // doing this upgrade reads it. Say so first, before anything else it will act on (#455).
  log.info(
    "First: refresh the agent context so the skills match this version: " +
      "`meta init --docs-only --refresh-docs` (C#, Java and Python projects run it through Node `meta` too). " +
      "Skills from an older version describe the old behaviour.\n",
  );

  let files: readonly string[];
  try {
    files = (await resolveCollection(projectRoot)).files;
  } catch (err) {
    log.error(describeError(err));
    return 1;
  }

  let totalChanges = 0;
  let totalRefusals = 0;
  let filesChanged = 0;
  let checked = 0;
  // Files we could not READ AT ALL. Distinct from "checked and clean" in every report and in
  // the exit code — conflating them is the whole of #339.
  const notChecked: string[] = [];

  // The YAML arm carries the `yaml` package, so it lives behind its own subpath and is
  // loaded only when the estate actually contains YAML. Importing it eagerly would pull a
  // Node-only dependency into every `meta` invocation.
  const hasYaml = files.some((f) => YAML_EXTENSIONS.has(extname(f).toLowerCase()));
  const yamlArm = hasYaml ? await import("@metaobjectsdev/metadata/vocabulary-rewrite-yaml") : undefined;

  // Whether a field reaches a value object, or a plain @default, can depend on another file, so every
  // document is read before the first is rewritten.
  const texts = new Map<string, string>();
  for (const file of files) texts.set(file, await readFile(file, "utf8"));
  const isYaml = (file: string): boolean => YAML_EXTENSIONS.has(extname(file).toLowerCase());
  const declared = [...texts].flatMap(([file, text]) =>
    (isYaml(file) ? (yamlArm?.yamlDeclaredNodes(text) ?? []) : jsonDeclaredNodes(text))
      .map((node) => ({ ...node, file: relative(projectRoot, file) })),
  );

  // Which types have an ABSTRACT ANCHOR at `<type>.base`, derived from the core registry
  // rather than listed here: `base` is an anchor exactly when the type registers some OTHER
  // subtype for it to anchor. The rewriter is registry-free on purpose, so the caller — this
  // command, which can build a registry — supplies the fact.
  //
  // Without it, `meta upgrade` answered "nothing to rewrite" on an estate whose
  // `{"object.base": …}` the loader refuses (ERR_ABSTRACT_SUBTYPE_AUTHORED) — the change
  // §10A of the 1.0 guide LEADS WITH. The one command whose job is "what does the new
  // version need me to change?" said "nothing", and the adopter then hit the load failure.
  //
  // A project's own providers count too: a custom type with a `base` plus another subtype
  // has an abstract anchor as well. Best-effort, though: this command exists to repair a
  // project that does not load, so an unloadable config must not block the rewrite — it
  // is reported once and the core vocabulary is used.
  let projectProviders: readonly MetaDataTypeProvider[] = [];
  try {
    projectProviders = await loadProjectProviders(projectRoot, projectRoot);
  } catch (err) {
    log.warn(`metaobjects.config.ts failed to load (${describeError(err)}); upgrading against the core vocabulary only.`);
  }
  const registry = composeRegistry([...coreProviders, ...projectProviders]);
  // `allTypes()` yields one TypeId per registered type.subType pair, so take the distinct
  // TYPE names off it.
  const abstractAnchorTypes = [...new Set(registry.allTypes().map((id) => id.type))]
    .filter((t) => {
      const subs = registry.allSubTypesOf(t);
      return subs.includes(SUBTYPE_BASE) && subs.some((sub) => sub !== SUBTYPE_BASE);
    })
    .sort();

  const opts = {
    abstractAnchorTypes,
    valueObjectParts: valueObjectParts(declared),
    databaseDefaultClashes: databaseDefaultClashes(declared),
    ...(flags.maxVersion !== undefined ? { maxVersion: flags.maxVersion } : {}),
  };

  // One retirement RULE, however many occurrences it has. An estate hit this with 24
  // `@forge*` attributes, and the per-occurrence rationale turned the output into ~96
  // lines saying one thing four times over — the wall that buries the instruction it is
  // made of, which is the exact failure `runGen`'s no-manifest refusal aggregates to
  // avoid. Keyed by the rendered text, so two rules that happen to read identically
  // collapse and two that differ anywhere do not.
  const rules = new Map<string, { why: string; suggestions: string[]; subjects: Set<string> }>();

  for (const [file, before] of texts) {
    const rel = relative(projectRoot, file);

    let r;
    if (isYaml(file)) {
      const y = yamlArm?.rewriteYamlDocument(before, opts);
      // A document that does not parse was not examined, and must never be counted as clean.
      if (y === undefined || y.unparseable) {
        notChecked.push(rel);
        continue;
      }
      r = y;
    } else {
      r = rewriteDocument(before, opts);
    }
    checked++;
    if (r.changes.length === 0 && r.refusals.length === 0 && r.notices.length === 0) continue;

    log.info(`\n${rel}`);
    for (const c of r.changes) {
      const lhs = c.from.includes(".") ? c.from : `@${c.from}`;
      log.info(`  ${c.line}: ${lhs} → ${c.to}`);
    }
    for (const f of r.refusals) {
      // The occurrence line is per-line information: file, line, subject, the value found.
      // The RATIONALE that goes with it is per RULE and prints once, after the listing —
      // see `rules` below.
      const status = f.stillAccepted === true ? "not rewritten" : `no longer accepted as of ${f.since}`;
      log.warn(`  ${f.line}: ${f.subject}${f.value !== undefined ? `: ${f.value}` : ""} — needs a decision (${status}).`);
      const key = `${f.why}\u0000${retirementSuggestions(f).join("\u0000")}`;
      const rule = rules.get(key);
      if (rule === undefined) {
        rules.set(key, {
          why: f.why,
          suggestions: retirementSuggestions(f),
          subjects: new Set([f.subject]),
        });
      } else {
        rule.subjects.add(f.subject);
      }
    }

    // The model loads as it stands, so a notice never changes the exit code.
    for (const n of r.notices) log.warn(`  ${n.line}: ${n.subject} — left as it is: ${n.why}`);

    totalChanges += r.changes.length;
    totalRefusals += r.refusals.length;
    if (r.changes.length > 0) {
      filesChanged++;
      if (flags.apply) await writeFile(file, r.text, "utf8");
    }
  }

  log.info("");

  // The WHY and the options, once per rule. Both print, and the guide is not an
  // alternative to them: this used to read `Retired in <since>. See <guide>`, dropping
  // `why` whenever a guide existed — which is almost always — and dropping `replacedBy`
  // unconditionally. For the `@forge*` entries that removed the only actionable sentence
  // there is ("opt the provider in explicitly"). The subject list is what lets a reader
  // connect the paragraph back to the lines above it now that it prints away from them.
  for (const rule of rules.values()) {
    const subjects = [...rule.subjects].sort().join(", ");
    log.warn(`\n  ${subjects} — why, and what to do:`);
    log.warn(`      ${rule.why}`);
    for (const line of rule.suggestions) log.warn(`      ${line}`);
  }
  if (rules.size > 0) log.info("");

  if (notChecked.length > 0) {
    log.warn(
      `${notChecked.length} file(s) could not be parsed and were NOT checked — fix these ` +
        `first, then re-run:\n  ${notChecked.join("\n  ")}`,
    );
  }

  // Every conclusion states how many files it is a conclusion ABOUT. A bare "nothing found"
  // read on its own says the estate is clean, and it is the last line, so it is the one that
  // sticks — on the estate that reported this, it was the opposite of the truth.
  //
  // It says "nothing to rewrite", not "your metadata loads": this command knows about retired
  // vocabulary and attribute contradictions, and nothing else. `meta verify` owns the verdict.
  const scope = `${checked} file(s) checked${notChecked.length > 0 ? `, ${notChecked.length} NOT checked` : ""}`;

  if (totalChanges === 0 && totalRefusals === 0) {
    log.info(`meta upgrade — nothing to rewrite (${scope}).`);
  } else if (totalChanges === 0) {
    // Refusals only. Reporting "rewrote 0 declarations", or advertising `--apply`, both
    // promise an action guaranteed to change nothing and bury the fact that the remaining
    // work is entirely human.
    log.info("meta upgrade — nothing here can be rewritten automatically.");
  } else if (flags.apply) {
    log.info(`meta upgrade — rewrote ${totalChanges} declaration(s) across ${filesChanged} file(s).`);
  } else {
    log.info(
      `meta upgrade — ${totalChanges} declaration(s) in ${filesChanged} file(s) can be rewritten. ` +
        `Re-run with --apply to write.`,
    );
  }

  // Non-zero while ANY refusal stands, applied or not. A partial upgrade that exited 0 would
  // let CI record the migration as done while metadata still fails to load.
  if (totalRefusals > 0) {
    log.error(
      `${totalRefusals} declaration(s) need a human decision and were left untouched — ` +
        `see the guides listed above.`,
    );
    return 1;
  }

  // "I could not look" gets its OWN code. It used to share exit 1 with "work remains", so a
  // script could not tell an estate needing decisions from one the tool never opened — and
  // an adopter whose whole estate was skipped got a failure exit next to a message saying
  // nothing was found.
  if (notChecked.length > 0) return 3;
  return 0;
}
