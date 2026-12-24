import { mkdir, writeFile, readFile, readdir, stat, rm, rmdir } from "node:fs/promises";
import { join, dirname, posix } from "node:path";
import { existsSync as existsSyncWrap, readFileSync as readFileSyncWrap } from "node:fs";
import { API_GUARD_REQUIRED, INIT_DEFAULT_LIMIT, INIT_MAX_LIMIT, UNKNOWN_FIELDS_REJECT } from "@metaobjectsdev/metadata";
import { DEFAULT_CONFIG, ConfigSchema, saveConfig, PACKAGE_MANIFEST_FILE, DEFAULT_METADATA_DIR, DEFAULT_METAOBJECTS_DIR, DEPS_DIR, LOCK_FILE } from "@metaobjectsdev/sdk";
import {
  assemble, resolveAgentContextRoot, planScaffold,
  ALWAYS_ON_PATH, AGENT_PAGES_TEMPLATE, renderAgentPagesSection, wiredAgentPages, withAgentPagesSection,
  AGENT_CONTEXT_MANIFEST_PATH, DEFAULT_SKILLS_DIR, normalizeSkillsDir, type Manifest, type ServerLang, type Stack,
} from "@metaobjectsdev/sdk/agent-context";
import { assertKnownStackValues, canonicalServer, resolveStack } from "../lib/detect-stack.js";
import { resolveMigrateDefaults } from "../lib/config.js";
import { reportIgnoredScaffold } from "../lib/ignored-scaffold-check.js";
import { parseInitArgs } from "../lib/args.js";
import { log } from "../lib/log.js";
import { cliVersion, isPrereleaseVersion } from "../lib/version.js";
import { currentContentHash } from "../lib/agent-context-staleness.js";
import { findWranglerConfig, parseWranglerConfig } from "@metaobjectsdev/migrate-ts";
import { DEFAULT_DOCS_DIR, generatorRegistry } from "@metaobjectsdev/codegen-ts";
import { packageOf } from "../lib/catalog.js";
import { describeError } from "../lib/error-text.js";
import { installSetFor, ownPeerRange } from "../lib/install-set.js";
import {
  RECOMMENDED_SERVICE_GENERATORS,
  RECOMMENDED_SERVICE_IMPORT,
  recommendedServiceCalls,
  recommendedServiceEntries,
  recommendedServiceListText,
} from "../lib/recommended-services.js";
import { declaredDependencyNames, type PackageManifest } from "../lib/package-manifest.js";
import { SUBTYPE_ROOT, TYPE_METADATA, TYPE_SUBTYPE_SEPARATOR } from "@metaobjectsdev/metadata/constants";
import { docsRefForVersion } from "@metaobjectsdev/metadata";

// ADR-0034 scaffold-and-own — where `meta eject` and `meta generator new` put a generator
// the consumer OWNS. `meta init` scaffolds it empty; metaobjects.config.ts imports from it
// locally, or imports a stock generator from its package (Amendment 5).
const OWNED_GENERATORS_DIR = "codegen/generators";


// The scaffolded config's outDir, as a named constant so the config template and
// anything derived from it cannot drift.
//
// `dbImport` is deliberately NOT here any more. It existed only because the scaffold
// wired `routesFile()`, whose output emits `import { db } from …`; with nothing wired
// there is no such import, so the throwing `src/db.ts` stub that made it resolve has
// gone too. `dbImport` is now a `configKey` on the `routes` catalog entry — reported by
// `meta gen --list` and by `meta eject routes`, to the adopter who actually chose it.
const SCAFFOLD_OUT_DIR = "src/generated";

// The canonical form of an empty root, byte-for-byte what `meta fmt` writes, so a
// freshly scaffolded project passes `meta fmt --check` (it used to fail it at once).
const META_COMMON_JSON = JSON.stringify(
  { [`${TYPE_METADATA}${TYPE_SUBTYPE_SEPARATOR}${SUBTYPE_ROOT}`]: {} },
  null,
  2,
) + "\n";

// The requirement ledger, empty: the same canonical empty root as meta.common.json, so it
// loads clean and passes `meta fmt --check`. An empty ledger is no requirement: once the project
// declares a writable entity, `meta verify` advises it (WARN_REQUIREMENT_LEDGER_EMPTY, silenced by
// `verify.requirements.missing: off`); the project adds its first level-1 node when it opts in. The config names
// `requirementTests()` without wiring it (ADR-0034 Amendment 2: init wires no generator).
const META_REQUIREMENTS_FILE = "meta.requirements.json";
const META_REQUIREMENTS_JSON = META_COMMON_JSON;

// Issue #75 — a multi-target codegen config can route a target's outDir under
// `.metaobjects/<targetName>/src/generated/`. That output is the regenerable
// shadow (the canonical output lives at the configured outDir; re-running
// `meta gen` recreates the shadow), so it must NOT be committed by default. We
// ignore the per-target generated shadow with a narrow `*/src/generated/`
// pattern, then explicitly re-include `migrations/` and `config.json` so the
// tracked artifacts are never swept up even if a future broad pattern were added.
const METAOBJECTS_GITIGNORE_BODY = `# The codegen merge base. The snapshot BODIES are a second full copy of all
# generated output — never commit those. \`.hashes/\` is different: it holds one
# hash per generated path (a file per model package), and it is the only thing
# that lets \`meta gen\` tell "this file is exactly what I wrote" from "somebody
# edited this" on a machine that did not generate it. Without it committed, every
# fresh clone and every CI runner has no merge base, and a hand-edited generated
# file cannot be recognised as such.
#
# The glob form matters: \`.gen-state/\` (a directory) would stop git descending, and
# the negation below could never take effect.
.gen-state/*
!.gen-state/.hashes/

# Per-target codegen output routed under .metaobjects/<target>/ is regenerable
# (re-run \`meta gen\`); never commit it. The canonical output is your configured
# outDir, not this shadow.
*/src/generated/

# These ARE meant to be tracked — keep them even if a broad pattern matches.
!migrations/
!config.json
!${DEPS_DIR}/
!${LOCK_FILE}
`;

// A minimal root .gitignore for a fresh project — only written when none exists,
// never clobbering the user's own. Keeps a `git add -A` right after `meta init`
// from staging node_modules/, a local dev sqlite file, or build output.
const ROOT_GITIGNORE_BODY = `# Dependencies
node_modules/

# Local dev database
*.sqlite
*.sqlite-journal
*.db

# Build output
dist/
*.tsbuildinfo
`;

/** `meta init --dialect`: the database the project targets. */
export const INIT_DIALECTS = ["sqlite", "postgres", "mysql", "d1"] as const;
export type InitDialect = (typeof INIT_DIALECTS)[number];
type CodegenDialect = "sqlite" | "postgres" | "mysql";

/**
 * The dialect an init run targets, from `--dialect` and `--d1`. `--d1` is `--dialect d1`, so
 * the two may be combined only when they agree. Throws on an unknown value or a conflict,
 * before anything is written.
 */
export function resolveInitDialect(opts: { dialect?: string | undefined; d1?: boolean | undefined }): InitDialect {
  const { dialect, d1 } = opts;
  if (dialect !== undefined && !(INIT_DIALECTS as readonly string[]).includes(dialect)) {
    throw new Error(`--dialect ${dialect} is not one of ${INIT_DIALECTS.join(", ")}.`);
  }
  if (d1 === true && dialect !== undefined && dialect !== "d1") {
    throw new Error(`--d1 targets Cloudflare D1, and --dialect ${dialect} says otherwise. Pass one of them.`);
  }
  return d1 === true ? "d1" : ((dialect as InitDialect | undefined) ?? "sqlite");
}

/** Codegen's `dialect`: Cloudflare D1 is SQLite at the SQL level, and codegen refuses "d1"
 *  (the "d1" value lives in `migrate.dialect` of .metaobjects/config.json). */
function codegenDialectOf(dialect: InitDialect): CodegenDialect {
  return dialect === "d1" ? "sqlite" : dialect;
}

function buildMetaobjectsConfigBody(dialect: InitDialect = "sqlite", withDocs = false, withServices = false, withPlainContracts = false): string {
  // --with-services: the recommended service list (ADR-0067 §5.1, §8). D1 holds no transaction
  // across application code, so its service is generated without one.
  const serviceCalls = withServices ? recommendedServiceCalls({ interactiveTransactions: dialect !== "d1" }) : [];
  const factories = [
    ...(withServices ? recommendedServiceEntries().map((e) => e.factoryExport) : []),
    ...(withPlainContracts ? [generatorRegistry[PLAIN_CONTRACTS_GENERATOR]!.factoryExport] : []),
    ...(withDocs ? ["docsSiteFile", "apiDocsFile"] : []),
  ];
  const generatorsImport =
    factories.length > 0 ? `import { ${factories.join(", ")} } from "${RECOMMENDED_SERVICE_IMPORT}";\n` : "";
  const docsTarget = withDocs ? `  targets: { docs: { outDir: "${DEFAULT_DOCS_DIR}" } },\n` : "";
  const calls = [...serviceCalls, ...(withDocs ? ["docsSiteFile()", "apiDocsFile()"] : [])];
  const generators = `[${calls.join(", ")}]`;
  if (withPlainContracts) {
    const contractCall = `${generatorRegistry[PLAIN_CONTRACTS_GENERATOR]!.factoryExport}({ target: "${PLAIN_CONTRACTS_TARGET}" })`;
    return `import { defineConfig } from "@metaobjectsdev/cli";
${generatorsImport}
export default defineConfig({
  // Where a generator with no \`target\` of its own would write. Nothing listed here does.
  outDir:  "${SCAFFOLD_OUT_DIR}",
  dialect: "${codegenDialectOf(dialect)}",
  outputLayout: "package",

  // What this project ships: interfaces and parse<Name>() validators that import no package.
  // A generator that needs zod or an ORM goes to a target of its own.
  targets: {
    ${PLAIN_CONTRACTS_TARGET}: { outDir: "${PLAIN_CONTRACTS_OUT_DIR}", runtime: false },
${withDocs ? `    docs: { outDir: "${DEFAULT_DOCS_DIR}" },\n` : ""}  },

  // The catalog of other generators: meta gen --list --probe
  generators: [${[contractCall, ...calls].join(", ")}],
});
`;
  }
  return `import { defineConfig } from "@metaobjectsdev/cli";
${generatorsImport}
export default defineConfig({
  outDir:  "${SCAFFOLD_OUT_DIR}",
  dialect: "${codegenDialectOf(dialect)}",
  // One directory per metadata package (acme::commerce -> acme/commerce/), so two objects
  // with one name in two packages are two files. barrel() still exports every name from one
  // module, so with a barrel listed that pair is ERR_NAME_COLLISION. Omit it for the flat layout.
  outputLayout: "package",

  // Nothing is generated until it is listed in \`generators\`. The usual data layer
  // (Drizzle tables, Zod schemas, physical-name constants and a barrel):
  //
  //   import { entityFile, namesFile, barrel } from "@metaobjectsdev/codegen-ts/generators";
  //
  // then call each one in the list below: entityFile(), namesFile(), barrel().
  //
  // The catalog, with each generator's import line and what it would emit for this model:
  //
  //   meta gen --list --probe
  //
  // Requirements are opt-in. To start, add a first level-1 requirement.functional to
  // metaobjects/meta.requirements.json (empty as scaffolded), nest one functional requirement
  // per feature under it, and put the @implementedBy claims on level-4 (object) and level-5
  // (member: a transition or an operation) requirements; see docs/features/requirements.md.
  // Those claims get one test stub each (skipped while planned, failing once live until it is
  // written) from
  //
  //   import { requirementTests } from "@metaobjectsdev/codegen-ts/generators";
  //
  // listed as requirementTests(). Stubs land under ${SCAFFOLD_OUT_DIR}/requirements/ for vitest,
  // jest or bun:test (read from package.json); your test runner's include pattern must cover them.
  //
  // The service layers (one transaction per write, the declared rules enforced, a thin transport)
  // are a recommended list of their own: \`meta init --with-services\` writes it, or add
  // ${recommendedServiceListText()}.
  //
  // Documentation is chosen the same way (docsSiteFile(), apiDocsFile(), agentDocsFile()), with
  // a docs target beside \`generators\`: targets: { docs: { outDir: "${DEFAULT_DOCS_DIR}" } },
  //
  // To change what a generator emits, own it: \`meta eject entity\` copies it into
  // ./codegen/generators/ and prints the local import to swap in. Need an output nothing in
  // that catalog emits? Write your own: \`meta generator new <name> --scope model\`.
${docsTarget}  generators: ${generators},
});
`;
}

/** What `--with-plain-contracts` wires, and the target it writes to. */
const PLAIN_CONTRACTS_GENERATOR = "plain-contracts";
const PLAIN_CONTRACTS_TARGET = "contracts";
const PLAIN_CONTRACTS_OUT_DIR = "src/contracts";

/** The post-init message of `--with-plain-contracts`: no database step, and nothing to install to ship. */
const PLAIN_CONTRACTS_NEXT_STEPS = `
Initialized metaobjects/ + .metaobjects/ + metaobjects.config.ts for zero-dependency contracts

Next steps:
  1. Run your package manager's install: MetaObjects is a devDependency only
  2. Author objects under metaobjects/
  3. meta gen                  # writes interfaces and parse<Name>() to ${PLAIN_CONTRACTS_OUT_DIR}/
  4. meta verify --codegen     # in CI: fails when the generated files are out of date
`;

/**
 * Refuse `--with-plain-contracts` beside a flag that asks for something else. Shared by the command (a
 * usage error, exit 2) and `init()` (every other caller).
 */
export function assertPlainContractsFlags(
  opts: Pick<InitOptions, "withPlainContracts" | "withServices" | "docsOnly" | "configOnly">,
): void {
  if (opts.withPlainContracts !== true) return;
  if (opts.withServices === true) {
    throw new Error(
      "--with-plain-contracts ships no run-time dependency, and --with-services generates code that needs an ORM, zod and an HTTP framework. Pass one of them.",
    );
  }
  for (const [flag, on] of [["--docs-only", opts.docsOnly], ["--config-only", opts.configOnly]] as const) {
    if (on === true) throw new Error(`${flag} writes no metaobjects.config.ts, so it cannot be combined with --with-plain-contracts.`);
  }
}

/** Each non-TypeScript port's own project scaffold: the command a `--server` user is sent to. */
const NATIVE_INIT: Readonly<Record<Exclude<ServerLang, "typescript">, string>> = {
  java: "mvn metaobjects:init",
  kotlin: "mvn metaobjects:init",
  csharp: "dotnet meta init",
  python: "metaobjects init",
  rust: "cargo meta init",
};

/** Thrown when the full scaffold was asked for a stack with no TypeScript server. A usage error. */
export class NonTypeScriptInitError extends Error {}

/**
 * Refuse the full scaffold when every `--server` names another port. The full scaffold writes
 * `metaobjects.config.ts`, `codegen/generators/` and a TypeScript `package.json` setup, none of
 * which a Python, Java, Kotlin, C# or Rust project reads; each of those ports has its own init.
 * `--docs-only` (the agent context) and `--config-only` (the port-neutral
 * `.metaobjects/config.json`) stay open to every stack, and an unflagged `meta init` is unchanged.
 */
export function assertTypeScriptScaffold(servers: readonly string[] | undefined): void {
  if (servers === undefined || servers.length === 0) return;
  const langs = servers.map(canonicalServer).filter((l): l is ServerLang => l !== undefined);
  if (langs.length === 0 || langs.includes("typescript")) return;
  const natives = [...new Set(langs.map((l) => NATIVE_INIT[l as Exclude<ServerLang, "typescript">]))];
  const stack = langs.map((l) => `--server ${l}`).join(" ");
  throw new NonTypeScriptInitError(
    `meta init ${stack} would write a TypeScript project (metaobjects.config.ts, codegen/generators/), ` +
      `which that port does not read. Scaffold the project with ${natives.map((n) => `'${n}'`).join(" or ")}, ` +
      `and add the agent context with 'meta init --docs-only ${stack}' (or only the port-neutral ` +
      `.metaobjects/config.json with 'meta init --config-only').`,
  );
}

const SCAFFOLD_SUMMARY = `
Initialized metaobjects/ + .metaobjects/ + metaobjects.config.ts
codegen/generators/ is EMPTY on purpose: no code is generated until you choose it.
`;

function nextSteps(dialect: InitDialect | undefined): string {
  return `
Next steps:
  0. Everything here is ESM — package.json needs "type": "module" (init sets it
     unless the project has CommonJS sources; without it the first tsc fails).
  1. Author entities under metaobjects/ (start from the scaffolded meta.common.json).
     Requirements (opt-in): metaobjects/meta.requirements.json starts empty. Add a
     first level-1 requirement.functional, nest one per feature under it, put
     @implementedBy on level-4/5 claims (level 5 for a transition or operation) and
     wire requirementTests() for their stubs (docs/features/requirements.md).
  2. meta gen --list --probe    # the catalog: every generator, grouped by layer, with
                                #   how many files each would emit for YOUR model
  3. Wire the ones you want in metaobjects.config.ts: each catalog row prints the
     import that runs it as shipped.
     meta eject <name>...       # need to change what one emits? copies it into
                                #   codegen/generators/ (yours to edit) and prints the
                                #   import to swap in and what to install
     meta generator new <name>  # an output no reference emits? write your own — this
                                #   scaffolds a working one and wires it
  4. meta gen                  # generate from exactly what you wired, documentation
                                #   included (the docs layer of the catalog)
${dialect === undefined ? "" : MIGRATE_STEP[dialect]}`;
}

/**
 * Step 5 of the next steps, per dialect: the first migration and the replay. Written only when
 * the run names a dialect (`--dialect`, `--d1`): `meta migrate` is the reference migration
 * helper, one option, and a project that chose none keeps its own migration tool.
 */
const MIGRATE_STEP: Record<InitDialect, string> = {
  sqlite:
    "  5. Create your tables: meta migrate --from-db --db file:dev.sqlite --dialect sqlite --slug init --apply\n" +
    "     A new database later (a fresh clone, CI, tests) replays the committed migrations:\n" +
    "       meta migrate apply-pending --db file:other.sqlite\n",
  postgres:
    "  5. Create your tables (an empty, reachable database):\n" +
    "       meta migrate --from-db --db postgres://<user>@<host>/<db> --dialect postgres --slug init --apply\n" +
    "     A new database later (a fresh clone, CI, tests) replays the committed migrations:\n" +
    "       meta migrate apply-pending --db postgres://<user>@<host>/<other-db>\n",
  d1:
    "  5. Create your tables: meta migrate --dialect d1 --slug init writes migrations/<seq>_init.sql;\n" +
    "     apply it with wrangler d1 migrations apply <binding>.\n",
  mysql:
    "  5. Schema: meta migrate does not own MySQL schema, so create and change the tables with\n" +
    "     your own migration tool. The generated code targets MySQL.\n",
};

export interface InitOptions {
  cwd: string;
  force?: boolean;
  quiet?: boolean;
  printOnly?: boolean;
  refreshDocs?: boolean;
  d1?: boolean;
  /** `--dialect`: see {@link resolveInitDialect}. Unset with no `d1` is sqlite. */
  dialect?: string | undefined;
  servers?: string[];
  clients?: string[];
  noSkills?: boolean;
  /**
   * `--skills-dir`: where the skills install, relative to the project root. Unset reuses what
   * the prior manifest recorded, then {@link DEFAULT_SKILLS_DIR}. Claude Code reads
   * `.claude/skills`; other assistants read their own directory (`.agents/skills` is shared
   * by several), and the always-on text names the choice either way.
   */
  skillsDir?: string;
  wireRoot?: boolean;
  /** Scaffold ONLY the agent-context (always-on + skills + root wiring), skipping the metaobjects/ project scaffold — for dropping context into an existing/polyglot repo. */
  docsOnly?: boolean;
  /**
   * Write ONLY `.metaobjects/config.json` — no TypeScript scaffold (metaobjects.config.ts,
   * codegen/generators/, package.json edits, .gitignore, agent-context files, or a
   * metaobjects/ directory). For a Maven- or pip-rooted project that needs the Node CLI
   * (which owns `migrate` and `verify --db` under ADR-0015) to discover its metadata
   * without acquiring a TypeScript project it will never use.
   */
  configOnly?: boolean;
  /**
   * Wire the documentation generators (`docsSiteFile()`, `apiDocsFile()`) and the `docs`
   * target they write to, so the first `meta gen` produces documentation. Documentation
   * is a generator like any other; this only chooses the two that need no further setup.
   */
  withDocs?: boolean;
  /**
   * Wire the recommended service list (ADR-0067 §5.1, §8): `entityFile()`, `rulesNamesFile()`,
   * `contractTypes()`, `serviceFile()` and `serviceRoutesFile()`. On D1 the service is generated
   * with `interactiveTransactions: false`. Without the flag the list stays empty.
   */
  withServices?: boolean;
  /**
   * Scaffold for a project that ships no added dependency: `plainContracts()` writing to a
   * `runtime: false` target, and the MetaObjects packages declared in
   * `devDependencies` only.
   */
  withPlainContracts?: boolean;
  /**
   * Refuse the full TypeScript scaffold when every `servers` entry names another port
   * (`NonTypeScriptInitError`). `meta init` sets it: that door is where a Python, Java, Kotlin,
   * C# or Rust user arrives, and the TypeScript config it would write is read by nothing they
   * run. A programmatic caller composing its own scaffold leaves it unset.
   */
  refuseNonTypeScriptStack?: boolean;
}

export interface InitResult {
  created: string[];
  preserved: string[];
  /** agent-context files deleted because this stack no longer assembles them. */
  removed: string[];
  warnings: string[];
  /**
   * True when the run took the `--refresh-docs` refresh-ONLY branch: agent-context docs
   * (re)written, and nothing else touched — no `metaobjects/`, no `.metaobjects/config.json`,
   * no `codegen/generators/`, no `metaobjects.config.ts`, no `package.json`.
   *
   * The caller cannot infer this from the flags alone, which is what made the reporting wrong:
   * `--refresh-docs` on a repo that is NOT yet initialized deliberately falls through to a full
   * init, so the flag says what was asked for while this says what happened. Without it the
   * refresh path printed the whole first-run scaffold banner — "Initialized metaobjects/ + ...",
   * "Codegen generators copied to ...", and next-steps telling you to set `"type": "module"` —
   * describing actions it had not taken, on an established project, which reads as though it had
   * just scaffolded over your work.
   */
  refreshedDocsOnly?: boolean;
  /**
   * True when the project was already initialized (`metaobjects/` or `.metaobjects/`
   * exists) and the run was neither `--force` nor `--refresh-docs`: nothing was written.
   * A re-run asks for a state that already holds, so it is a no-op that exits 0, not
   * the error it used to be.
   */
  alreadyInitialized?: boolean;
}

async function readManifest(cwd: string): Promise<Manifest | undefined> {
  const p = join(cwd, AGENT_CONTEXT_MANIFEST_PATH);
  if (!(await fileExists(p))) return undefined;
  try { return JSON.parse(await readFile(p, "utf8")) as Manifest; } catch { return undefined; }
}

/**
 * Walk up from `start` looking for a `.git` directory; return the repo root, or
 * undefined when `start` is not inside a git working tree. (`.git` can be a file
 * in worktrees/submodules — accept either a dir or a file.)
 */
function findGitRoot(start: string): string | undefined {
  let dir = start;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    if (existsSyncWrap(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined; // reached filesystem root
    dir = parent;
  }
}

/**
 * Issue #77 — Claude Code discovers `.claude/skills/` only from cwd + ANCESTOR
 * dirs + the user level, and the assistants that read `.agents/skills/` search the
 * same way; none walks DOWN into subdirs. So scaffolding the agent-context into a
 * monorepo subdir means a root-launched session won't load the skills (the common case). When the init dir is inside a git repo whose
 * root is an ANCESTOR (i.e. a subdir init), warn and point the user at the repo
 * root. The metadata/config/migrations correctly stay in the subdir regardless.
 */
function warnIfMonorepoSubdir(opts: InitOptions, result: InitResult): void {
  if (opts.noSkills) return; // no skills written → nothing to warn about
  const gitRoot = findGitRoot(opts.cwd);
  if (gitRoot === undefined || gitRoot === opts.cwd) return; // repo root or non-git → fine
  const lang = opts.servers && opts.servers.length > 0 ? opts.servers[0]! : "<lang>";
  result.warnings.push(
    "agent-context skills scaffolded into a monorepo subdir won't be discovered from a " +
    "root-launched session (assistants search the working directory and its ancestors, not " +
    "subdirectories). Scaffold the context " +
    `at the repo root instead: cd <repo-root> && meta init --docs-only --server ${lang}`,
  );
}

/**
 * Resolve the stack for agent-context (re)scaffolding. Precedence:
 *   1. explicit --server/--client overrides — the user is (re)declaring the stack;
 *   2. the stack persisted in the prior manifest — ground truth from the last
 *      init/refresh, reused so a correct multi-package stack line is never REGRESSED
 *      by re-detecting from a root-only probe (issue #163: a monorepo's sibling-
 *      package client and its Maven-built Kotlin are invisible at the root);
 *   3. best-effort detection from the root probe — a fresh project with no prior.
 * This governs EVERY path that runs writeAgentContext — refresh, `init --force`, and
 * `--docs-only` — so a declared stack survives on all of them unless the user passes
 * explicit overrides. resolveStack filters servers/clients to the valid vocabularies
 * and self-detects when handed empty arrays, so passing the manifest's persisted
 * string[]s (or nothing) straight through is safe — no need to special-case an empty
 * or absent prior.
 */
async function stackForAgentContext(opts: InitOptions, prior: Manifest | undefined): Promise<Stack> {
  const hasOverride = (opts.servers?.length ?? 0) > 0 || (opts.clients?.length ?? 0) > 0;
  const overrides = hasOverride
    ? { servers: opts.servers ?? [], clients: opts.clients ?? [] }
    : { servers: prior?.servers ?? [], clients: prior?.clients ?? [] };
  return resolveStack(opts.cwd, overrides, await chosenMigrateDialect(opts));
}

/**
 * Whether the project chose a `meta migrate` dialect, which is what puts the reference migration
 * helper's steps in the always-on file. This run's `--dialect`/`--d1` says so for every dialect
 * migrate owns (MySQL schema is not migrate's); otherwise the project's own
 * `migrate.dialect` does. An unflagged init chooses none.
 */
async function chosenMigrateDialect(opts: InitOptions): Promise<boolean> {
  if (opts.dialect !== undefined || opts.d1 === true) return resolveInitDialect(opts) !== "mysql";
  return (await resolveMigrateDefaults(opts.cwd)).dialect !== undefined;
}

/** Writes `contents` to `path` (relative to `cwd`), unless `dryRun` — in which case
 *  the write is skipped entirely and the caller still records what WOULD have
 *  landed. Factors the mkdir+writeFile pair shared by every write site below. */
async function writeUnlessDryRun(cwd: string, dryRun: boolean, path: string, contents: string): Promise<void> {
  if (dryRun) return;
  const abs = join(cwd, path);
  // Identical bytes are left alone: a rewrite would only move the timestamp.
  if (existsSyncWrap(abs) && readFileSyncWrap(abs, "utf8") === contents) return;
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, contents, "utf8");
}

/** Delete twin of writeUnlessDryRun — a dry run must not remove anything either. */
async function removeUnlessDryRun(cwd: string, dryRun: boolean, path: string): Promise<void> {
  if (dryRun) return;
  await rm(join(cwd, path), { force: true });
}

/** Remove the directories above a pruned file `rel` (repo-relative, posix) that are now empty,
 *  walking up to, and never including, the skills directory that holds it. A file outside every
 *  skills directory is left alone, and the walk stops at the first directory with anything in it. */
async function removeEmptySkillDirs(cwd: string, rel: string, skillRoots: readonly string[]): Promise<void> {
  const root = skillRoots.find((r) => rel.startsWith(`${r}/`));
  if (root === undefined) return;
  for (let dir = posix.dirname(rel); dir !== root && dir.startsWith(`${root}/`); dir = posix.dirname(dir)) {
    try {
      if ((await readdir(join(cwd, dir))).length > 0) return;
      await rmdir(join(cwd, dir)); // removes only an empty directory, never anything in one
    } catch {
      return; // already gone, unreadable, or filled meanwhile: nothing more to tidy
    }
  }
}

/** "would be VERBED" during a dry run, plain VERBED otherwise — the one tense
 *  marker every reported write shares, so each call site states only its own
 *  past participle instead of writing out both tenses of the whole sentence. */
function verbed(dryRun: boolean, pastParticiple: string): string {
  return dryRun ? `would be ${pastParticiple}` : pastParticiple;
}

async function writeAgentContext(opts: InitOptions, result: InitResult): Promise<void> {
  warnIfMonorepoSubdir(opts, result);
  const prior = await readManifest(opts.cwd);
  const stack = await stackForAgentContext(opts, prior);
  // An explicit --skills-dir wins; otherwise the directory this project chose last time, so a
  // refresh never quietly moves the skills back to the default.
  const skillsDir = normalizeSkillsDir(opts.skillsDir ?? prior?.skillsDir ?? DEFAULT_SKILLS_DIR);
  const contentRoot = resolveAgentContextRoot();
  let assembled = assemble({ contentRoot, stack, docsRef: docsRefForVersion(cliVersion()), skillsDir });
  // The always-on file points at the agent pages only when the project's last `gen` wrote one.
  const pagesSection = renderAgentPagesSection(
    readFileSyncWrap(join(contentRoot, "templates", AGENT_PAGES_TEMPLATE), "utf8"),
    wiredAgentPages(opts.cwd),
  );
  assembled = assembled.map((f) => (f.path === ALWAYS_ON_PATH ? { ...f, contents: withAgentPagesSection(f.contents, pagesSection) } : f));
  if (opts.noSkills) assembled = assembled.filter((f) => !f.path.startsWith(`${skillsDir}/`));

  const generatedBy = cliVersion();
  const contentHash = currentContentHash().currentContentHash;
  const decision = planScaffold({
    stack, assembled, prior,
    readCurrent: (rel) => {
      const abs = join(opts.cwd, rel);
      return existsSyncWrap(abs) ? readFileSyncWrap(abs, "utf8") : undefined;
    },
    generatedBy,
    ...(contentHash !== undefined && { contentHash }),
    skillsDir,
  });
  // A pre-release CLI stamps its own pre-release version into the committed
  // .metaobjects/.agent-context.json ("generatedBy") and the skills/docs it scaffolds may
  // differ from the eventual release's. tools/prerelease/detect-prerelease-pins.sh now
  // flags that on the tree side; this is the other half — say so at the moment it is
  // written, not only when someone later runs the detector.
  if (isPrereleaseVersion(generatedBy)) {
    result.warnings.push(
      `agent context generated by pre-release CLI ${generatedBy} — refresh it again with ` +
        `the release CLI before merging ('meta init --refresh-docs --docs-only').`,
    );
  }

  // --force: overwrite hand-edited docs in place rather than parking the fresh copy
  // at <path>.new (issue #163 — a forced (re)scaffold means "I mean it"; applies to
  // refresh and full-init alike). planScaffold already hashed every assembled file
  // into the manifest, so the in-place write stays tracked and a later non-forced
  // refresh sees it as unmodified.
  const writes = opts.force
    ? [...decision.writes, ...decision.conflicts.map((c) => ({ path: c.path, contents: c.contents }))]
    : decision.writes;
  const conflicts = opts.force ? [] : decision.conflicts;

  // --print-only must win outright: a documented dry run must never write. Both
  // callers of this function (`--docs-only` and `--refresh-docs`) return from
  // `init()` ABOVE the full-scaffold path's own printOnly guard, so without this
  // the dry run silently scaffolded for real — the same defect `--config-only`
  // carried. The guard lives HERE rather than as a path list beside that one
  // because this write set is dynamic (it depends on the resolved stack), and
  // `decision` is already the complete plan: suppressing just the I/O reports
  // exactly the paths a real run would touch, with no second list to drift.
  const dryRun = opts.printOnly === true;

  for (const w of writes) {
    await writeUnlessDryRun(opts.cwd, dryRun, w.path, w.contents);
    result.created.push(w.path);
  }
  for (const c of conflicts) {
    await writeUnlessDryRun(opts.cwd, dryRun, c.newPath, c.contents);
    result.created.push(c.newPath);
    // Past tense only when it actually happened — a dry run that reports "written
    // to <path>.new" is claiming an edit-preserving side effect the user can go
    // look for and will not find.
    result.warnings.push(
      `${c.path} appears hand-edited; refreshed version ${verbed(dryRun, "written")} to ${c.newPath}`,
    );
  }
  // The manifest is rewritten only when its text changed, so a refresh that changed
  // nothing leaves every file, the manifest included, exactly as it was.
  const manifestText = JSON.stringify(decision.manifest, null, 2) + "\n";
  const manifestAbs = join(opts.cwd, AGENT_CONTEXT_MANIFEST_PATH);
  if (!existsSyncWrap(manifestAbs) || readFileSyncWrap(manifestAbs, "utf8") !== manifestText) {
    await writeUnlessDryRun(opts.cwd, dryRun, AGENT_CONTEXT_MANIFEST_PATH, manifestText);
    result.created.push(AGENT_CONTEXT_MANIFEST_PATH);
  }

  // A fragment this stack no longer assembles. `prunes` are ones we wrote that nobody has
  // touched — deleting is exactly as safe as the overwrite the same hash predicate already
  // authorises above, and leaving them contradicts every SKILL.md footer, which tells the
  // reader to read every references/*.md "one per server language in this project's stack".
  for (const orphan of decision.prunes) {
    await removeUnlessDryRun(opts.cwd, dryRun, orphan);
    result.removed.push(orphan);
  }
  // A skill directory whose every file was just pruned (the skills moved with --skills-dir, or
  // the stack dropped a skill) would otherwise stay behind as an empty husk that reads as "the
  // old copy is still there". Remove the ones left empty, never the skills directory itself:
  // it may hold the user's own skills.
  if (!dryRun) {
    const skillRoots = [skillsDir, normalizeSkillsDir(prior?.skillsDir ?? DEFAULT_SKILLS_DIR)];
    for (const orphan of decision.prunes) await removeEmptySkillDirs(opts.cwd, orphan, skillRoots);
  }
  // Hand-edited ones are never deleted — losing an adopter's writing is worse than leaving
  // a stale file behind — so they are named, with the reason and the remedy.
  for (const orphan of decision.removed) {
    result.warnings.push(
      `${orphan} is no longer part of this stack but appears hand-edited, so it was kept; ` +
      "delete it yourself once you have salvaged anything you want from it.",
    );
  }

  // A refresh never creates a root memory file the user did not ask for; a first init may
  // (see wireRootMemory). "Refresh" is the flag OR a prior agent-context manifest — `meta
  // agent-docs` carries no flag of its own and reaches this same path with docsOnly.
  const isRefresh = opts.refreshDocs === true || prior !== undefined;
  if (opts.wireRoot) await wireRootMemory(opts.cwd, result, dryRun, isRefresh);
}

const ROOT_IMPORT_LINE = "@.metaobjects/AGENTS.md";
/**
 * What the root file gains. The `@` line is Claude Code's import; the sentence before it is
 * what any other assistant acts on, since only Claude Code expands an `@` path.
 */
const ROOT_IMPORT_BLOCK =
  "Read `.metaobjects/AGENTS.md` before changing this project's metadata, generated code or schema.\n" +
  `${ROOT_IMPORT_LINE}\n`;
async function wireRootMemory(cwd: string, result: InitResult, dryRun = false, isRefresh = false): Promise<void> {
  const claudePath = join(cwd, "CLAUDE.md");
  const agentsPath = join(cwd, "AGENTS.md");
  const claudeExists = await fileExists(claudePath);
  const agentsExists = await fileExists(agentsPath);

  // If neither root memory file exists, create both: AGENTS.md for the assistants that read it,
  // CLAUDE.md for Claude Code.
  if (!claudeExists && !agentsExists) {
    for (const target of ["AGENTS.md", "CLAUDE.md"]) {
      await writeUnlessDryRun(cwd, dryRun, target, `# Project memory\n\n${ROOT_IMPORT_BLOCK}`);
      result.created.push(`${target} (${verbed(dryRun, "created")} with MetaObjects @import)`);
    }
    return;
  }
  // A repo that predates the assistant-neutral layout has CLAUDE.md but no AGENTS.md, so every
  // assistant other than Claude Code misses the context. A first init creates AGENTS.md too; a
  // refresh never creates a root file — it says so once and leaves the decision to the user.
  if (claudeExists && !agentsExists) {
    if (!isRefresh) {
      await writeUnlessDryRun(cwd, dryRun, "AGENTS.md", `# Project memory\n\n${ROOT_IMPORT_BLOCK}`);
      result.created.push(`AGENTS.md (${verbed(dryRun, "created")} with MetaObjects @import)`);
    } else {
      result.warnings.push(
        "no root AGENTS.md — assistants other than Claude Code will not load .metaobjects/AGENTS.md; " +
          "add a root AGENTS.md containing @.metaobjects/AGENTS.md",
      );
    }
  }
  // Otherwise append the import to whichever exist (idempotent — never double-add).
  for (const [path, exists] of [[claudePath, claudeExists], [agentsPath, agentsExists]] as const) {
    if (!exists) continue;
    const body = await readFile(path, "utf8");
    if (body.includes(ROOT_IMPORT_LINE)) continue;
    const target = path.endsWith("AGENTS.md") ? "AGENTS.md" : "CLAUDE.md";
    await writeUnlessDryRun(cwd, dryRun, target, `${body.replace(/\n*$/, "\n")}\n${ROOT_IMPORT_BLOCK}`);
    // Past tense only when it actually happened — this one mutates a file the user
    // owns, so a dry run reporting it as done is the most misleading of the three.
    result.warnings.push(`${verbed(dryRun, "wired")} ${ROOT_IMPORT_LINE} into ${target} so the MetaObjects context loads`);
  }
}

/**
 * Scaffold the owned-codegen TIER: the directory and its tsconfig, and nothing in it.
 *
 * `meta init` used to copy five reference generators here eagerly and wire all five in
 * the scaffolded config. Codegen is opt-in now, so it copies NONE: the directory exists
 * because it is part of the layout ADR-0034 promises (and `tsconfig.codegen.json`
 * covers it the moment something lands), and `meta eject <name>...` is the door.
 *
 * The empty directory is not a placeholder for a decision deferred — it is the decision.
 * A scaffold that wires a suite pre-empts the one judgement this design exists to leave
 * to whoever is building the app.
 */
async function writeOwnedGenerators(opts: InitOptions, result: InitResult): Promise<void> {
  await mkdir(join(opts.cwd, OWNED_GENERATORS_DIR), { recursive: true });
  await writeCodegenTsconfig(opts, result);
}

/** The owned codegen tier's own tsconfig — see writeCodegenTsconfig. */
const CODEGEN_TSCONFIG_REL = "tsconfig.codegen.json";

const CODEGEN_TSCONFIG_BODY = `{
  // The owned codegen tier typechecks itself.
  //
  // \`meta gen\` loads metaobjects.config.ts and ./codegen/** through jiti, which
  // TRANSPILES WITHOUT TYPECHECKING. So a generator here can import a symbol the
  // engine no longer exports, or call a method that does not exist, and every gate
  // stays green until the import is evaluated — which for a generator you have not
  // wired into \`generators: [...]\` may be never.
  //
  // A project's app tsconfig usually covers src/ and tests/ and NOT this tier, so
  // without this file nothing compiles the code your build depends on. Run it with:
  //   npx tsc -p tsconfig.codegen.json --noEmit
  "compilerOptions": {
    "target": "ES2022",
    "module": "nodenext",
    "moduleResolution": "nodenext",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true
  },
  "include": ["metaobjects.config.ts", "codegen/**/*.ts"]
}
`;

/**
 * Scaffold a tsconfig that covers the tier `meta init` just handed the adopter.
 *
 * Reported from an estate that found TWO real defects the moment one existed: a
 * generator importing `CODEGEN_ATTR_EMIT_ROUTES` (retired with the `@emit*` family,
 * and invisible because that generator was not in `generators: [...]`), and a wired
 * generator carrying five type errors including `ownFields()` on a node that has no
 * such method. Both found on the first run.
 *
 * Written only when absent, like every other scaffolded file — an adopter who has
 * their own arrangement keeps it, and it is reported as preserved rather than
 * silently skipped.
 */
async function writeCodegenTsconfig(opts: InitOptions, result: InitResult): Promise<void> {
  const abs = join(opts.cwd, CODEGEN_TSCONFIG_REL);
  if (await fileExists(abs)) {
    result.preserved.push(CODEGEN_TSCONFIG_REL);
    return;
  }
  await writeFile(abs, CODEGEN_TSCONFIG_BODY, "utf8");
  result.created.push(CODEGEN_TSCONFIG_REL);
}

/** The `migrate` settings a new project starts with (absent in an existing one: no FK indexes). */
export const NEW_PROJECT_MIGRATE_DEFAULTS = { foreignKeyIndexes: true } as const;
/** The `verify` settings a new project starts with (absent in an existing one: hand edits are a notice). */
export const NEW_PROJECT_VERIFY_DEFAULTS = { handEdits: "fail" } as const;

/**
 * .metaobjects/config.json — write fresh defaults, or preserve+merge an existing
 * valid config. Shared by the full scaffold and `--config-only` so the two paths
 * cannot drift on the config's default content.
 */
async function writeConfigFile(opts: InitOptions, result: InitResult, agentDir: string, agentDirExists: boolean): Promise<void> {
  // An explicit sqlite/postgres dialect is written so `meta migrate` needs no --dialect; an
  // unflagged init keeps the defaults it always wrote. MySQL schema is not migrate's.
  const dialect = resolveInitDialect(opts);
  const migrate = dialect === "d1"
    ? buildD1MigrateBlock(opts.cwd)
    : opts.dialect !== undefined ? { dialect } : {};
  // New-project defaults, each written as its own visible setting (a project that predates
  // a setting keeps the behaviour it had, because the key is absent there): every foreign key
  // gets an index, a hand edit to a generated file fails `meta verify --codegen`, and every
  // generated list route refuses a `?limit=` above 1000. They are written here and not into
  // DEFAULT_CONFIG: the merge below must not add them to an existing project on `--force` (a
  // maximum added on upgrade would refuse a client that asks for a large page; with no block a
  // list already answers 50 rows when `limit` is absent). `pagination.defaultLimit`,
  // `unknownFields` and `guard` are written out so each choice is visible where a project
  // would change it (`guard: "required"` makes every generated route ask the project's policy
  // on every verb, ADR-0066 Amendment 1).
  // MySQL writes no `migrate` block at all: MetaObjects does not own MySQL schema, and InnoDB
  // indexes every foreign key itself.
  const freshConfig = ConfigSchema.parse({
    ...DEFAULT_CONFIG,
    ...(dialect === "mysql" ? {} : { migrate: { ...migrate, ...NEW_PROJECT_MIGRATE_DEFAULTS } }),
    verify: NEW_PROJECT_VERIFY_DEFAULTS,
    api: {
      pagination: { defaultLimit: INIT_DEFAULT_LIMIT, maxLimit: INIT_MAX_LIMIT },
      unknownFields: UNKNOWN_FIELDS_REJECT,
      guard: API_GUARD_REQUIRED,
    },
  });
  const writeFresh = (): Promise<void> =>
    writeFile(join(agentDir, "config.json"), JSON.stringify(freshConfig, null, 2) + "\n", "utf8");

  if (!agentDirExists) {
    await writeFresh();
    result.created.push(".metaobjects/config.json");
    return;
  }

  const configPath = join(agentDir, "config.json");
  let priorContent: string | undefined;
  try {
    priorContent = await readFile(configPath, "utf8");
    const parsed = ConfigSchema.parse(JSON.parse(priorContent));
    const merged = ConfigSchema.parse({ ...DEFAULT_CONFIG, ...parsed });
    // When a valid .metaobjects/config.json already exists and the user passes --force,
    // we preserve the existing config and only re-scaffold support files. The --d1 flag
    // only takes effect on fresh inits — retro-fitting D1 onto an existing project is
    // the user's job (edit migrate.dialect and migrate.d1 in config.json directly).
    await saveConfig(agentDir, merged);
    result.preserved.push(".metaobjects/config.json");
    return;
  } catch {
    if (priorContent === undefined) {
      // The .metaobjects/ dir existed but config.json itself did not — a fresh write.
      await writeFresh();
      result.created.push(".metaobjects/config.json");
      return;
    }

    // In the full-scaffold path this is only reachable once the caller has
    // already required --force (the exists-guard at the top of `init()`
    // throws before writeConfigFile runs otherwise), so opts.force is always
    // true there. `--config-only` calls this function directly with no such
    // guard, so without this check it would silently destroy an existing,
    // merely-unparseable config on every run — the one thing `--force` is
    // supposed to gate.
    if (!opts.force) {
      throw new Error(
        `existing .metaobjects/config.json exists but could not be parsed; refusing to overwrite it. ` +
        `Use --force to replace it with defaults. Prior content:\n${priorContent}`,
      );
    }
    log.warn("existing .metaobjects/config.json was invalid — writing fresh defaults. Prior content:");
    log.warn(priorContent);
    result.warnings.push("invalid .metaobjects/config.json replaced with defaults");
    await writeFresh();
    // F11 — matches the OTHER two `writeFresh()` call sites above: this IS a
    // fresh write (a destructive one, replacing content that could not be
    // parsed), not a no-op. Omitting this left it in neither `created` nor
    // `preserved`, so the `--config-only` CLI summary (which keys on
    // `result.created.includes(...)` alone) reported "already exists — left
    // untouched" for a config it had just overwritten with defaults.
    result.created.push(".metaobjects/config.json");
  }
}

export async function init(opts: InitOptions): Promise<InitResult> {
  // Refused HERE, in the shared function, before anything is written — NOT at one CLI
  // entry point. It was at `initCommand`'s arg parse only, and `meta agent-docs` calls
  // this directly: `meta init --docs-only --server klingon` exited 2 with the message
  // while `meta agent-docs --server klingon` exited 0, reported "11 files", and recorded
  // `"servers": []`. That is the worse of the two doors to miss — `agent-docs` is the
  // canonical redirect target for every language port, so the ports used the unguarded
  // one. A non-empty override array suppresses both the prior manifest's stack AND
  // detection, so a dropped value does not degrade, it inverts three statements in the
  // generated context.
  assertKnownStackValues({ servers: opts.servers ?? [], clients: opts.clients ?? [] });
  resolveInitDialect(opts);
  assertPlainContractsFlags(opts);
  if (opts.skillsDir !== undefined) normalizeSkillsDir(opts.skillsDir);
  const result: InitResult = { created: [], preserved: [], removed: [], warnings: [] };
  const agentDir = join(opts.cwd, DEFAULT_METAOBJECTS_DIR);
  const metaobjectsDir = join(opts.cwd, DEFAULT_METADATA_DIR);

  const agentDirExists = await dirExists(agentDir);
  const metaobjectsExists = await dirExists(metaobjectsDir);
  const exists = agentDirExists || metaobjectsExists;

  if (opts.docsOnly) {
    // Agent-context only: scaffold the always-on + skills + root wiring, never the metaobjects/ project.
    await writeAgentContext(opts, result);
    return result;
  }

  if (opts.configOnly) {
    // --print-only must win outright: a documented dry run must never write, and
    // this branch used to return ABOVE the printOnly guard the full-scaffold path
    // uses below, so `--config-only --print-only` silently wrote the real file.
    if (opts.printOnly) {
      result.created.push(".metaobjects/config.json");
      return result;
    }
    // Config only: write/preserve .metaobjects/config.json and nothing else — no
    // metaobjects/ dir, no agent-context, no TypeScript scaffold. `agentDirExists` is
    // captured before the mkdir below so an existing valid config is still preserved.
    await mkdir(agentDir, { recursive: true });
    await writeConfigFile(opts, result, agentDir, agentDirExists);
    return result;
  }

  if (opts.refreshDocs && exists) {
    // Refresh-only path: (re)write the agent-context docs and NOTHING else — never
    // the project scaffold (metaobjects/, config.json, codegen/generators/,
    // metaobjects.config.ts). `--force` on this path means "overwrite hand-edited
    // docs in place instead of writing <path>.new" (handled in writeAgentContext),
    // NOT a full re-init — so refresh must short-circuit BEFORE the scaffold path
    // even when --force is set (issue #163). A refresh on a not-yet-initialized
    // repo (!exists) still falls through to a full init, matching prior behavior.
    await writeAgentContext(opts, result);
    result.refreshedDocsOnly = true;
    return result;
  }

  if (exists && !opts.force && !opts.refreshDocs) {
    if (metaobjectsExists) result.preserved.push(DEFAULT_METADATA_DIR);
    if (agentDirExists) result.preserved.push(DEFAULT_METAOBJECTS_DIR);
    result.alreadyInitialized = true;
    return result;
  }

  // Only the full scaffold writes TypeScript; every return above writes port-neutral files or nothing.
  if (opts.refuseNonTypeScriptStack) assertTypeScriptScaffold(opts.servers);

  const dirs = [
    DEFAULT_METADATA_DIR,
    DEFAULT_METAOBJECTS_DIR,
    `${DEFAULT_METAOBJECTS_DIR}/.gen-state`,
  ];

  if (opts.printOnly) {
    for (const d of dirs) result.created.push(d);
    result.created.push("metaobjects/meta.common.json");
    if (!metaobjectsExists) result.created.push(`metaobjects/${META_REQUIREMENTS_FILE}`);
    result.created.push(
      ".metaobjects/config.json",
      ".metaobjects/.gitignore",
    );
    // The agent context forecasts itself: writeAgentContext is dry-run aware and
    // reports exactly the paths a real run writes — the root CLAUDE.md/AGENTS.md wiring
    // included, which a hand-kept list here used to leave out.
    await writeAgentContext(opts, result);
    result.created.push(OWNED_GENERATORS_DIR, CODEGEN_TSCONFIG_REL);
    result.created.push("metaobjects.config.ts", ".gitignore");
    return result;
  }

  for (const d of dirs) {
    await mkdir(join(opts.cwd, d), { recursive: true });
    if (!result.created.includes(d)) result.created.push(d);
  }

  // metaobjects/meta.common.json — placeholder, only if absent
  const commonJsonPath = join(metaobjectsDir, "meta.common.json");
  if (!(await fileExists(commonJsonPath))) {
    await writeFile(commonJsonPath, META_COMMON_JSON, "utf8");
    result.created.push("metaobjects/meta.common.json");
  } else {
    result.preserved.push("metaobjects/meta.common.json");
  }

  // metaobjects/meta.requirements.json — the empty ledger, only in a NEW metadata directory:
  // a re-init over a model that already exists never adds a file to it.
  if (!metaobjectsExists) {
    const requirementsPath = join(metaobjectsDir, META_REQUIREMENTS_FILE);
    if (!(await fileExists(requirementsPath))) {
      await writeFile(requirementsPath, META_REQUIREMENTS_JSON, "utf8");
      result.created.push(`metaobjects/${META_REQUIREMENTS_FILE}`);
    }
  }

  // .metaobjects/config.json
  await writeConfigFile(opts, result, agentDir, agentDirExists);

  // .metaobjects/.gitignore
  await writeFile(join(agentDir, ".gitignore"), METAOBJECTS_GITIGNORE_BODY, "utf8");
  result.created.push(".metaobjects/.gitignore");

  // .metaobjects/package.meta.json — the v0.3 prototype manifest is deprecated
  // (nothing reads it; FR-023 metadata dependencies is its replacement), so
  // `meta init` no longer scaffolds it. A pre-existing one is left untouched;
  // just note the deprecation so an existing project sees it.
  const legacyManifestPath = join(agentDir, PACKAGE_MANIFEST_FILE);
  if (await fileExists(legacyManifestPath)) {
    result.warnings.push(
      `note: .metaobjects/${PACKAGE_MANIFEST_FILE} is deprecated (nothing reads it; removed in 2.0) — see docs/features/metadata-dependencies.md`,
    );
  }

  await writeAgentContext(opts, result);

  // ADR-0034 — the owned-codegen TIER: the directory and its tsconfig. Nothing is
  // copied into it; `meta eject <name>...` is the door (see writeOwnedGenerators).
  await writeOwnedGenerators(opts, result);

  // Scaffold metaobjects.config.ts at the project root. Never overwrite if it exists.
  const forgeConfigPath = join(opts.cwd, "metaobjects.config.ts");
  if (!(await fileExists(forgeConfigPath))) {
    await writeFile(
      forgeConfigPath,
      buildMetaobjectsConfigBody(resolveInitDialect(opts), opts.withDocs === true, opts.withServices === true, opts.withPlainContracts === true),
      "utf8",
    );
    result.created.push("metaobjects.config.ts");
    if (opts.withServices === true) {
      // The flag wires generators whose output imports runtime packages; say what to install now,
      // the way `meta eject` does, rather than at the first failing compile.
      result.warnings.push(
        `--with-services: wired ${RECOMMENDED_SERVICE_GENERATORS.join(", ")}. Their output needs: ` +
          installSetFor(recommendedServiceEntries()).command,
      );
    }
  } else {
    if (opts.withPlainContracts === true) {
      result.warnings.push(
        "--with-plain-contracts: metaobjects.config.ts already exists and was left alone. To generate the contracts, add " +
          `\`plainContracts({ target: "${PLAIN_CONTRACTS_TARGET}" })\` from @metaobjectsdev/codegen-ts/generators to its ` +
          `\`generators\`, and \`${PLAIN_CONTRACTS_TARGET}: { outDir: "${PLAIN_CONTRACTS_OUT_DIR}", runtime: false }\` to its \`targets\`.`,
      );
    }
    if (opts.withDocs === true) {
      result.warnings.push(
        "--with-docs: metaobjects.config.ts already exists and was left alone. To write the docs, add " +
          "`docsSiteFile()` and `apiDocsFile()` from @metaobjectsdev/codegen-ts/generators to its `generators` list.",
      );
    }
    if (opts.withServices === true) {
      result.warnings.push(
        "--with-services: metaobjects.config.ts already exists and was left alone. To generate the service " +
          `layers, add ${recommendedServiceListText()} to its \`generators\` list.`,
      );
    }
  }

  // Scaffold a minimal root .gitignore ONLY when the project has none — never
  // clobber a user's existing one (they may have their own rules).
  const rootGitignorePath = join(opts.cwd, ".gitignore");
  if (!(await fileExists(rootGitignorePath))) {
    await writeFile(rootGitignorePath, ROOT_GITIGNORE_BODY, "utf8");
    result.created.push(".gitignore");
  } else {
    result.preserved.push(".gitignore");
  }

  await prepareManifestForScaffold(opts.cwd, result, resolveInitDialect(opts), opts.withPlainContracts === true);

  return result;
}

/**
 * MetaObjects emits ESM only, and so does everything `meta init` scaffolds. If the
 * project's `package.json` does not say so, the FIRST `tsc` a new adopter runs fails
 * — not subtly:
 *
 *     codegen/generators/barrel.ts(14,3): error TS1295: ECMAScript imports and
 *     exports cannot be written in a CommonJS file under 'verbatimModuleSyntax'.
 *
 * …ninety-odd times, across the scaffolded generators and every generated file, on
 * the exact path the README and these next-steps prescribe. Two ecosystem defaults
 * conspire: `npm init -y` now writes `"type": "commonjs"` explicitly, and a stock
 * `tsc --init` on TypeScript 7 enables `verbatimModuleSyntax`.
 *
 * So set it — but never silently take a real CommonJS project with it. A project
 * that has actual CJS sources gets a loud, specific warning instead of an edit,
 * because changing a module system out from under working code is not ours to do.
 *
 * IT ALSO DECLARES WHAT THE SCAFFOLD AND THE GENERATED OUTPUT IMPORT, and the name it used
 * to carry (`ensureEsmPackageType`) is why that went wrong: a function named for one job
 * accreted a second, and the second silently inherited the first's early returns. The
 * declarations are unconditional on a readable manifest — see the comment at that point.
 */
async function prepareManifestForScaffold(cwd: string, result: InitResult, dialect: InitDialect, withPlainContracts: boolean): Promise<void> {
  const pkgPath = join(cwd, "package.json");
  if (!(await fileExists(pkgPath))) {
    // No package.json at all: say what is needed rather than inventing a manifest
    // (name/version/license are the user's to choose).
    result.warnings.push(
      'no package.json found — create one with `npm init -y`, then set `"type": "module"`: ' +
        "MetaObjects scaffolds and generates ESM, which will not compile in a CommonJS project.",
    );
    return;
  }

  let pkg: Record<string, unknown>;
  let raw: string;
  try {
    raw = await readFile(pkgPath, "utf8");
    pkg = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    result.warnings.push(
      'package.json could not be parsed — ensure it sets `"type": "module"` by hand ' +
        "(MetaObjects scaffolds and generates ESM).",
    );
    return;
  }

  // TWO INDEPENDENT JOBS FROM HERE, and they must not share an exit.
  //
  // The module system is one; declaring what the scaffold and the generated output import
  // is the other, and it is true of every project with a readable manifest — including the
  // one that already had `"type": "module"` and needs no module-system edit at all. Those
  // two were folded together, below this function's early returns, and the consequence was
  // that the adopter who had set their project up CORRECTLY got no declarations and no
  // warning: `meta gen` worked (the CLI aliases those specifiers for itself) while `tsc`
  // reported TS2307 on all five files `meta init` had just written. Under a strict
  // installer that is every one of them; npm's hoisting hid roughly half.
  //
  // `moduleSystemNote` is computed first and applied last so the two jobs share ONE write
  // of the manifest, rather than one job's early return deciding the other's fate.
  let moduleSystemNote: string | undefined;

  if (pkg.type !== "module") {
    if (await hasCommonJsSources(cwd)) {
      // `"type": "module"` is NOT set — changing a module system out from under working
      // CJS code is not ours to do. The dependency declarations below still apply: they
      // are about what the generated code imports, not about how it is loaded.
      result.warnings.push(
        'this project has CommonJS sources, so `"type": "module"` was NOT set for you — ' +
          "but the scaffolded generators and all generated code are ESM and will not " +
          "compile without it. Either migrate the project to ESM, or keep the generated " +
          "code in a sub-directory with its own package.json declaring `\"type\": \"module\"`.",
      );
    } else {
      const declaredType = pkg.type;   // read BEFORE the mutation below overwrites it
      pkg.type = "module";
      // Past tense, deliberately: this reports an edit already made. The imperative
      // ("set `\"type\": \"module\"`") read as a TODO on the one line a newcomer sees
      // last, so a scaffold that had just done the right thing looked like it had failed.
      //
      // And it must not claim the manifest was SILENT on the point: `npm init -y` writes
      // `"type": "commonjs"` explicitly (npm 11.x), which is the dominant first-touch path,
      // so "declared no module system" was false exactly where it is read most. Report what
      // was actually there.
      const previous = typeof declaredType === "string" ? declaredType : undefined;
      moduleSystemNote =
        `package.json ${previous === undefined ? "declared no module system" : `declared "type": "${previous}"`} — ` +
        'set `"type": "module"` for you, because MetaObjects scaffolds and generates ESM, ' +
        "which a CommonJS project cannot compile.";
    }
  }

  // THE DATABASE DRIVER IS THE ONE DEPENDENCY INIT DECLARES. It used to declare five packages,
  // codegen-ts and metadata for the generators it copied and drizzle-orm / zod / fastify for the
  // code those generators would write, and every one of them was a consequence of the scaffold
  // WIRING a suite. It wires nothing now, so those stay out: the need moved to the moment a
  // generator is chosen, where `meta eject <name>...` reports the exact install set for what you
  // took (lib/install-set.ts) and `meta gen --list --format json` carries it per entry.
  //
  // A driver is different: it belongs to the DATABASE the project named, not to a generator, and
  // `meta migrate` and `meta verify --db` need it before any generator exists. SQLite's driver
  // (libSQL, with a native binary per platform and libc) is not installed with the CLI, so a
  // sqlite project declares it here, at the range the CLI was tested against. Postgres, D1 and
  // MySQL have no driver of this kind to add: `pg` is the project's own, and D1 goes through
  // wrangler.
  //
  // `--with-plain-contracts` declares the opposite set: no driver (there is no database), and the
  // MetaObjects packages the scaffolded config imports, in devDependencies.
  const driverAdded = !withPlainContracts && dialect === "sqlite" ? declareSqliteDriver(pkg) : false;
  const devAdded = withPlainContracts ? declarePlainContractsPackages(pkg, result) : [];
  if (devAdded.length > 0) {
    result.warnings.push(`package.json: added ${devAdded.join(", ")} to devDependencies. Run your package manager's install to fetch them.`);
  }
  if (driverAdded) {
    result.warnings.push(
      `package.json: added ${SQLITE_DRIVER} to dependencies, the driver \`meta migrate\` and \`meta verify --db\` use for SQLite. ` +
        "Run your package manager's install to fetch it.",
    );
  }
  if (moduleSystemNote !== undefined || driverAdded || devAdded.length > 0) {
    // Preserve the file's existing indentation rather than reformatting someone's manifest.
    const indent = /\n(\s+)"/.exec(raw)?.[1] ?? "  ";
    await writeFile(pkgPath, `${JSON.stringify(pkg, null, indent)}\n`, "utf8");
    if (moduleSystemNote !== undefined) result.warnings.push(moduleSystemNote);
  }
}






/** The SQLite driver `meta migrate` loads on Node (under Bun the built-in `bun:sqlite` is used). */
const SQLITE_DRIVER = "@libsql/kysely-libsql";

/** Declare the SQLite driver unless the manifest already does, in any dependency field.
 *  True when the manifest changed. */
function declareSqliteDriver(pkg: Record<string, unknown>): boolean {
  if (declaredDependencyNames(pkg as PackageManifest).has(SQLITE_DRIVER)) return false;
  const range = ownPeerRange(SQLITE_DRIVER);
  const deps = (pkg.dependencies ?? {}) as Record<string, string>;
  // Without a readable range the driver is still declared, at any version, rather than not at all.
  deps[SQLITE_DRIVER] = range ?? "*";
  pkg.dependencies = Object.fromEntries(Object.entries(deps).sort(([a], [b]) => a.localeCompare(b)));
  return true;
}

/**
 * Declare the packages the `--with-plain-contracts` config imports in `devDependencies`, and return the
 * ones added. A package already declared is left where it is; one a consumer would install
 * (`dependencies`, `peerDependencies`, `optionalDependencies`) is named, because moving it is the
 * project's decision.
 */
function declarePlainContractsPackages(pkg: Record<string, unknown>, result: InitResult): string[] {
  const manifest = pkg as PackageManifest;
  const shipped = Object.keys({
    ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies,
  }).filter((name) => name.startsWith("@metaobjectsdev/"));
  if (shipped.length > 0) {
    result.warnings.push(
      `package.json: ${shipped.join(", ")} would be installed with this package. Move ${shipped.length === 1 ? "it" : "them"} to devDependencies: the generated contracts import nothing.`,
    );
  }
  const declared = declaredDependencyNames(manifest);
  const added = ["@metaobjectsdev/cli", packageOf(PLAIN_CONTRACTS_GENERATOR)!].filter((name) => !declared.has(name));
  if (added.length === 0) return [];
  const dev = { ...manifest.devDependencies };
  for (const name of added) dev[name] = `^${cliVersion()}`;
  pkg.devDependencies = Object.fromEntries(Object.entries(dev).sort(([a], [b]) => a.localeCompare(b)));
  return added;
}

/** True when the project has hand-written CommonJS at the root (excluding tooling dirs). */
async function hasCommonJsSources(cwd: string): Promise<boolean> {
  const SKIP = new Set(["node_modules", ".git", "dist", "build", ".metaobjects", "codegen"]);
  const stack = [cwd];
  let scanned = 0;
  while (stack.length > 0 && scanned < 400) {
    const dir = stack.pop()!;
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.isDirectory()) { if (!SKIP.has(e.name) && !e.name.startsWith(".")) stack.push(join(dir, e.name)); continue; }
      if (e.name.endsWith(".cjs")) return true;
      if (!e.name.endsWith(".js")) continue;
      scanned++;
      try {
        const body = await readFile(join(dir, e.name), "utf8");
        if (/\brequire\s*\(|\bmodule\.exports\b|\bexports\.\w/.test(body)) return true;
      } catch { /* unreadable — not evidence of CJS */ }
    }
  }
  return false;
}

function buildD1MigrateBlock(cwd: string): Record<string, unknown> {
  const block: Record<string, unknown> = { dialect: "d1" };
  const cfgPath = findWranglerConfig(cwd);
  if (cfgPath !== undefined) {
    try {
      const parsed = parseWranglerConfig(cfgPath);
      if (parsed.d1Bindings.length === 1) {
        block.d1 = { binding: parsed.d1Bindings[0]!.binding };
      }
      // Multi-binding case: omit d1 entirely. User picks the binding later with
      // `meta migrate --d1 <name>` (which prompts with the available names).
    } catch {
      // Parse failed; leave d1 sub-block absent.
    }
  }
  return block;
}

/**
 * The post-init message.
 *
 * `dialect` is the one the run chose with `--dialect` or `--d1`, undefined when it chose
 * none; only a chosen dialect gets the migrate step. (It once took `dbStubWritten`; with
 * nothing wired there is no `dbImport` and no stub, so nothing else varies.)
 */
export function nextStepsBlock(dialect?: InitDialect): string {
  return SCAFFOLD_SUMMARY + nextSteps(dialect);
}

async function dirExists(p: string): Promise<boolean> {
  try {
    const s = await stat(p);
    return s.isDirectory();
  } catch {
    return false;
  }
}

async function fileExists(p: string): Promise<boolean> {
  try {
    const s = await stat(p);
    return s.isFile();
  } catch {
    return false;
  }
}

export async function initCommand(args: string[], cwd: string): Promise<number> {
  let flags;
  try {
    flags = parseInitArgs(args);
    // Also here, so a bad value is a USAGE error (exit 2) rather than the exit 1 an
    // init failure gets. `init()` refuses it too, which is what covers every other door.
    assertKnownStackValues({ servers: flags.servers ?? [], clients: flags.clients ?? [] });
    resolveInitDialect(flags);
    assertPlainContractsFlags(flags);
    if (flags.skillsDir !== undefined) normalizeSkillsDir(flags.skillsDir);
  } catch (err) {
    log.error(describeError(err));
    return 2;
  }

  try {
    const result = await init({
      cwd,
      force: flags.force,
      quiet: flags.quiet,
      printOnly: flags.printOnly,
      refreshDocs: flags.refreshDocs,
      d1: flags.d1,
      dialect: flags.dialect,
      servers: flags.servers,
      clients: flags.clients,
      noSkills: flags.noSkills,
      ...(flags.skillsDir !== undefined && { skillsDir: flags.skillsDir }),
      wireRoot: flags.wireRoot,
      docsOnly: flags.docsOnly,
      configOnly: flags.configOnly,
      withDocs: flags.withDocs,
      withServices: flags.withServices,
      withPlainContracts: flags.withPlainContracts,
      refuseNonTypeScriptStack: true,
    });

    if (result.alreadyInitialized) {
      log.info(
        `meta init: already initialized (${result.preserved.join(" and ")} exist) — nothing written (no-op).\n` +
          "  meta init --refresh-docs   update the agent docs after a CLI upgrade\n" +
          "  meta init --force          re-scaffold the project files (your metadata is preserved)",
      );
      return 0;
    }

    if (flags.printOnly) {
      log.info("Would create:");
      for (const path of result.created) log.info(`  ${path}`);
      for (const w of result.warnings) log.info(`  ${w}`);
      return 0;
    }

    if (!flags.quiet) {
      // A count is not a guarantee that the files reached the repository. Many projects
      // git-ignore `.claude/` under a comment about credentials — a common and defensible
      // convention — and eight of the eleven files land there. Ignored, they exist only on
      // the machine that ran this: not committed, absent from CI and from a fresh clone,
      // invisible to a teammate, while `.agent-context.json` (which IS committed) tracks
      // them. That silently voids the whole downstream agent-context design, and the answer
      // was available from the outputs this command had just written.
      reportIgnoredScaffold(cwd, result.created);
      if (flags.docsOnly) {
        log.info(`Scaffolded the MetaObjects agent context (${result.created.length} files): .metaobjects/AGENTS.md + the metaobjects-* skills.`);
        for (const w of result.warnings) log.info(`  ${w}`);
        log.info("Re-run --docs-only --refresh-docs to update; --no-wire-root to skip the root AGENTS.md/CLAUDE.md @import.");
      } else if (result.refreshedDocsOnly) {
        // Report the refresh, not a scaffold. `result.refreshedDocsOnly` (not `flags.refreshDocs`)
        // because --refresh-docs on an uninitialized repo falls through to a full init, which
        // genuinely DID scaffold and must still say so.
        // `created` lists only what was written: an unchanged file is never rewritten.
        log.info(result.created.length === 0
          ? "The MetaObjects agent context is already current: no file changed."
          : `Refreshed the MetaObjects agent context in place (${result.created.length} files): .metaobjects/AGENTS.md + the metaobjects-* skills.`);
        log.info("Your metadata, .metaobjects/config.json, codegen/generators/ and metaobjects.config.ts were left untouched.");
        for (const w of result.warnings) log.warn(w);
      } else if (flags.configOnly) {
        if (result.created.includes(".metaobjects/config.json")) {
          log.info("Wrote .metaobjects/config.json — declare your metadata sources there for the Node CLI (migrate, verify --db).");
        } else {
          log.info(".metaobjects/config.json already exists — left untouched.");
        }
        for (const w of result.warnings) log.warn(w);
      } else {
        // The migrate step only for a chosen dialect: an unflagged init picks no migration tool.
        const chosen = flags.dialect !== undefined || flags.d1 === true;
        if (flags.withPlainContracts) log.info(PLAIN_CONTRACTS_NEXT_STEPS);
        else log.info(nextStepsBlock(chosen ? resolveInitDialect(flags) : undefined));
        // Surface any scaffold warnings (e.g. the #77 monorepo-subdir agent-context
        // discovery warning) — these are otherwise dropped on the normal init path.
        for (const w of result.warnings) log.warn(w);
      }
    }
    return 0;
  } catch (err) {
    log.error(describeError(err));
    return err instanceof NonTypeScriptInitError ? 2 : 1;
  }
}
