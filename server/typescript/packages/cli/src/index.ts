import { resolve } from "node:path";
import { log } from "./lib/log.js";
import { cliVersion, isVersionFlag } from "./lib/version.js";
import { resolveFormat, isValidFormat, VALID_FORMATS, type OutputFormat } from "./lib/format.js";
import { resolveCollection } from "@metaobjectsdev/sdk";
import { GENERATOR_HELP } from "./commands/generator-help.js";
import { describeError } from "./lib/error-text.js";
import { reportUnexpectedFault } from "./lib/unexpected-fault.js";
import { PACKAGED_MODEL_DIR } from "./lib/dependency-transports.js";
import { registerProjectNamingStrategies } from "./lib/naming-preload.js";
export { defineConfig } from "@metaobjectsdev/codegen-ts";
export type { MetaobjectsGenConfig } from "@metaobjectsdev/codegen-ts";

const VERSION = cliVersion();

/**
 * The commands that actually honor the global `--format`. Everything else prints
 * text whatever is passed.
 *
 * This list exists because the flag was advertised globally and threaded to two
 * commands: `meta verify --format json` parsed, validated, exited 0 and printed
 * human text. It is named ONCE and used by both the warning below and the help
 * text above, so the two cannot drift apart.
 */
const FORMAT_AWARE_COMMANDS: readonly string[] = ["gen", "verify", "migrate", "types", "deps", "eject", "validate"];

const HELP_TEXT = `meta — MetaObjects CLI (v${VERSION})

USAGE:
  meta <command> [flags]

COMMANDS:
  init                  Scaffold a MetaObjects project in the current repo
  init --refresh-docs   Refresh .metaobjects/AGENTS.md and the skills after CLI upgrades
  init --with-docs      Scaffold with documentation wired (docsSiteFile(), apiDocsFile()) so the first \`meta gen\` writes it
  init --with-plain-contracts
                        Scaffold with plainContracts() wired: TypeScript contracts that import no
                        package, MetaObjects in devDependencies only
  init --config-only    Write only .metaobjects/config.json — for a Maven- or pip-rooted project
  agent-check           The end-of-turn check for Claude Code (agent-docs --end-of-turn-check on)
  agent-docs            Scaffold only the agent-context (.metaobjects/AGENTS.md + skills) — canonical redirect target for all language ports
  gen [<entity>...]     Codegen TS targets from your declared metadata
  generator new <name>  Write a generator of your own into codegen/generators/ and wire it — the
                        way to get any output MetaObjects does not ship (Zod, a client, …)
  eject <generator>     Copy a reference generator into codegen/generators/ to own it (any time after init)
  eject --list          List every ejectable generator name, grouped by package
  eject --undo          Remove owned generator copies that are the shipped reference
  deps sync [<name>...] Resolve declared dependencies (path, npm, python): sync the committed
                        snapshot + sha256 lock (.metaobjects/deps/, .metaobjects/deps.lock.json)
  deps list             One line per locked dependency: name, version, hash, node/package summary
  types [query]         Search the metadata vocabulary (types, subtypes, @attrs) by name or description
  export                Flatten loaded metadata to one canonical JSON artifact
  metadata-snapshot     Write the model, its vocabulary and build facts to one file a server can read
  fmt [<file>...]       Rewrite metadata files into canonical form; --check lists drift, exits non-zero
  verify                Drift gate — subverbs: --templates / --db / --db-from-env / --codegen / --deps (bare = --codegen --templates)
  validate <Object> [<file>]
                        Check a JSON document (a file, or stdin) against an object of the model (preview)
  upgrade               Rewrite retired metadata vocabulary (previews; --apply writes)
  prompt-snapshot       Snapshot rendered template.* output; --check gates drift
  schema                Print the expected schema: DDL for a dialect, or --as json for the neutral document
  migrate               Diff metadata vs live DB; emit migration SQL files
  --version, -v, -V     Print version
  --help, -h            Print this help

GLOBAL OPTIONS:
  --cwd <path>, -C <path>   Run as if launched from <path> (default: current directory)
  --format <toon|json|text> Output format (default: toon on non-TTY, text on TTY).
                            Honored by ${FORMAT_AWARE_COMMANDS.join(", ")}; every other
                            command prints text and says so if you pass it.
                            \`types\` is the one exception to the default: it prints TEXT
                            unless you ask for a format, on a TTY or not, because its
                            text output is already the terse agent-facing rendering.
                            A structured payload is never truncated — --limit is a
                            TEXT-only display cap.

GEN FLAGS:
  --dry-run             Compute and print, don't write
  --list                Print the generator CATALOG (name, layer, tier, what it emits,
                        what to install) and exit. Codegen is opt-in: nothing runs until
                        you wire it, and this is where you choose. No config or metadata
                        required — add --format json for the same catalog, machine-readable.
  --probe               With --list: construct every catalog generator and dry-run it
                        against YOUR model, reporting how many files each would emit.
                        A count per generator beats any category label — and it
                        cannot go stale, because it runs the generators. Needs a project.
  --baseline <default|adopt|fresh>
                        First-time-on-existing-file behavior. Default: refuse a file that
                        cannot be proved to be generated output. "adopt" records the files
                        you have as the merge base and writes NOTHING — the first run a
                        project with no committed .hashes/ manifest can perform. "fresh"
                        overwrites them with fresh output and re-baselines (discards edits).
  --no-antipatterns     Suppress the advisory "hand-rolled what MetaObjects can model" pass
  --limit <n|all>       How many advisory lines TEXT output prints before it truncates
                        (default 20). Never applies to --format toon/json, which
                        carry every finding.
  --generators <names>  Narrow the run to these DECLARED generators, by stable name, comma-
                        separated (e.g. docs,api-docs to write only the documentation). A
                        name metaobjects.config.ts does not declare is refused: it never adds one.
  <entity> [<entity>]   Positional filter on entity names
  (outDir, dialect, dbImport, extStyle are read from metaobjects.config.ts. Every generator,
  documentation included, is an entry in its \`generators\`; nothing else is generated.)

EXPORT FLAGS:
  --out <file>          Write output to a file (default: stdout)

METADATA-SNAPSHOT FLAGS:
  --out <file>          Write output to a file (default: stdout)
  --application <name>  Which application this is (default: the project's declared system)
  --organization <name> Who runs it (default: that system's owner)
  --environment <name>  Which declared environment this is about (default: none)
  --checks <file>       Add a saved \`meta verify --format json\` result
  (run \`meta metadata-snapshot --help\` for the build flags)

FMT FLAGS:
  [<file>...]           Optional explicit file(s) to format — must be members of this
                        project's resolved metadata sources (resolveCollection()); omit
                        to format every one of them.
  --check               List files that are not canonical and exit non-zero; changes nothing.
                        A file whose formatting would change the LOADED MODEL's meaning
                        is never rewritten — reported as an error instead (safety check).
                        A YAML file is always reported as skipped: no canonical YAML
                        emitter exists yet (ADR-0006 — JSON is the canonical interchange
                        form). A file declaring 'overlay: true' anywhere — whether or not
                        a same-file base exists to merge into — is skipped too: a
                        formatter never changes structure, and buildTree's ordinary
                        find-or-reuse behavior would otherwise silently fold a same-file
                        base + overlay into one node, dropping the overlay marker.

VERIFY FLAGS (ADR-0021 D2 — explicit subverbs; combine any; exit 1 on ANY drift):
  --templates           Template/prompt {{field}}↔payload drift (the bare-verify default)
  --codegen             Codegen drift — regenerate to a temp dir and diff the committed
                        output (config outDir/targets), documentation included.
                        Needs metaobjects.config.ts; exit 2 if absent.
  --deps                Dependency drift — re-resolve each declared dependency and compare
                        its installed artifact's hash against .metaobjects/deps.lock.json
                        (the same check 'meta deps check' runs). Never part of the bare-verify
                        default — it needs the publisher reachable, which CI may not have.
  --db <url>            Schema drift — live DB URL enables the schema-drift gate,
                        and compares the fixed rows in rows/ with the database.
                        Supports: file:, libsql:, postgres:, postgresql:. Omit to skip.
                        D1 has no URL — use --dialect d1 / --d1 <binding> instead.
  --db-from-env         The same check with the address from DATABASE_URL instead of
                        --db, so the password stays out of the process list. Refused
                        beside --db and with --dialect d1; needs DATABASE_URL set.
                        'meta migrate' reads DATABASE_URL by itself; verify reads it
                        only with this flag.
  --shadow-db <url>     Postgres: a scratch database to apply the expected schema to, so CHECKs,
                        index expressions and defaults are compared in Postgres's own spelling.
                        Default: CREATE DATABASE on the --db server (dropped afterwards), else the
                        temp-object probe on the target. Also SHADOW_DATABASE_URL or
                        migrate.shadowDatabaseUrl in .metaobjects/config.json.
  --uuid-values         Pre-upgrade data check, read-only: with --db <url> (or --dialect d1),
                        read every place the model types field.uuid (in every table, value
                        objects stored as JSON included) and list each one whose stored
                        values are not canonical 8-4-4-4-12 uuids, with a count and samples.
                        Since 1.3.0 a create or update carrying such a value is refused.
                        Exits 1 when any is found, or when a place could not be read. A
                        native Postgres uuid column is not read (the type guarantees it). With this flag --db serves the scan
                        only; run 'meta verify --db <url>' for schema drift.
  --prompts <dir>       Directory of provider-resolved template text (default: prompts)
  --dialect sqlite|postgres|d1   Optional override (auto-detected from --db URL scheme)
  --allow <csv>         Accepted for parity with 'migrate'; does NOT affect the
                        verify drift gate (the gate fails on ANY detected change)
  --skip-schema         Skip the schema-drift gate even when --db is present
  --migration-format default|flyway
                        Migration file layout (default: default), as for 'meta migrate'.
                        Under 'flyway' the schema-drift gate leaves flyway_schema_history
                        out of the comparison, because Flyway owns it. Also settable
                        once as migrate.format in .metaobjects/config.json.
  --d1 <binding>        D1 binding name from wrangler.toml (only with --dialect d1)
  --remote              Target remote D1 instead of local (only with --dialect d1) —
                        the ONLY way to verify the actual deployed D1 database
  --no-antipatterns     Suppress the advisory "you hand-rolled what MetaObjects can
                        model" pass (aggregate/currency/enum hints; warnings only)
  --no-requirement-lint Suppress the advisory requirement AUTHORING lint (not the gate)
  --require-implementers
                        Fail (exit 1) when a live functional requirement has no typed
                        link. That finding is a warning without this flag; with it, the
                        same WARN_REQUIREMENT_NOTHING_IMPLEMENTS code is reported as an
                        error. Also: META_REQUIRE_IMPLEMENTERS=1.
  --requirement-results <file>
                        JUnit XML test-results file(s) (repeatable). Matches testcase
                        names by exact equality against each live L4/L5 functional
                        requirement's generated identity or witness key; reports
                        WARN_REQUIREMENT_LIVE_NOT_VERIFIED when failed, skipped, or
                        missing.
  --require-verified    Fail (exit 1) on WARN_REQUIREMENT_LIVE_NOT_VERIFIED — or when
                        no --requirement-results file is given for live L4/L5 functional
                        requirements. Also: META_REQUIRE_VERIFIED=1, or
                        verify.requirements.verified: "required" in config.
  --no-overlay-lint     Suppress the advisory overlay-redeclaration AUTHORING lint
                        (never a gate — this lint can't fail the build)
  --no-name-lint        Suppress the advisory node-name AUTHORING lint (whitespace
                        in a name; never a gate — this lint can't fail the build)
  --no-deprecation-lint Suppress the advisory deprecated-reference AUTHORING lint
                        (never a gate — this lint can't fail the build)
  --no-field-lint       Suppress the advisory field AUTHORING lint (a reference
                        identity over a missing field; a duplicate field name —
                        never a gate; this lint can't fail the build)
  --limit <n|all>       How many advisory lines TEXT output prints per section before
                        it truncates (default 20). Never applies to --format
                        toon/json, which carry every finding and every diagnostic.
  --new-only            Report only advisory findings beyond the committed baseline
                        (.metaobjects/advisory-baseline.json): what this change added.
                        For a pull-request review. Never changes the exit code.
  --write-advisory-baseline
                        Write every advisory finding to .metaobjects/advisory-baseline.json
                        (stable order; untouched when nothing changed). Commit it.

PROMPT-SNAPSHOT FLAGS:
  --check               Compare against committed snapshots; exit 1 on drift (CI gate)
  --prompts <dir>       Directory of provider-resolved template text (default: prompts)

MIGRATE FLAGS:
  --db <url>            DB connection URL (required, or set DATABASE_URL or config)
                        Supports: file:, libsql:, postgres:, postgresql:
                        D1 has no URL — use --dialect d1 / --d1 <binding> instead.
  --shadow-db <url>     Postgres: a scratch database to apply the expected schema to, so CHECKs,
                        index expressions and defaults are compared in Postgres's own spelling.
                        Default: CREATE DATABASE on the --db server (dropped afterwards), else the
                        temp-object probe on the target. Also SHADOW_DATABASE_URL or
                        migrate.shadowDatabaseUrl in .metaobjects/config.json.
  --dialect sqlite|postgres|d1   Optional override (auto-detected from URL scheme)
  --out-dir <path>      Migration directory (default: ./.metaobjects/migrations)
  --slug <name>         Required when changes are present (e.g., add-user-shipping)
  --allow <csv>         Comma-separated destructive-change permissions:
                        drop-column,drop-table,type-change,drop-index,drop-fk,
                        drop-check,drop-view,drop-view-cascade,drop-column-read-by-view,
                        adopt-view,nullable-to-not-null,drop-identity-default,
                        drop-comment,drop-unmanaged
                        drop-column DELETES the column's data; for a renamed
                        column record the old name with @renamedFrom, which keeps it.
                        drop-column:<schema.table.column> and
                        drop-table:<schema.table> permit that one drop only
  --on-ambiguous abort|rename|drop-add   Default abort (deprecated, use @renamedFrom)
  --rename-table [schema.]old_table=new_table        Declare a table rename using database table names (repeatable; deprecated, use @renamedFrom)
  --rename-column [schema.]table.old_column=new_column  Declare a column rename using database names; keeps its data (repeatable; deprecated, use @renamedFrom)
  --d1 <binding>        D1 binding name from wrangler.toml (only with --dialect d1)
  --remote              Target remote D1 instead of local (only with --dialect d1)
  --apply               Run 'wrangler d1 migrations apply' after writing files
  --yes                 Skip the --remote --apply confirmation pause
  --dry-run             Print the SQL, don't write (json/toon: in the document's sql field)

See https://metaobjects.dev for docs.
`;

/** Focused per-subcommand usage slices shown by `<cmd> --help`. */
export const COMMAND_HELP: Record<string, string> = {
  generator: GENERATOR_HELP,
  gen: `meta gen — codegen TS targets from your declared metadata

USAGE:
  meta gen [<entity>...] [flags]

FLAGS:
  --dry-run             Compute and print, don't write
  --list                Print the generator CATALOG (name, layer, tier, what it emits,
                        what to install) and exit. Codegen is opt-in: nothing runs until
                        you wire it, and this is where you choose. No config or metadata
                        required — add --format json for the same catalog, machine-readable.
  --probe               With --list: construct every catalog generator and dry-run it
                        against YOUR model, reporting how many files each would emit.
                        A count per generator beats any category label — and it cannot go
                        stale, because it runs the generators. Needs a project.
  --baseline <default|adopt|fresh>
                        First-time-on-existing-file behavior. Default: refuse a file that
                        cannot be proved to be generated output. "adopt" records the files
                        you have as the merge base and writes NOTHING — the first run a
                        project with no committed .hashes/ manifest can perform. "fresh"
                        overwrites them with fresh output and re-baselines (discards edits).
  --no-antipatterns     Suppress the advisory "hand-rolled what MetaObjects can model" pass
  --limit <n|all>       Advisory lines TEXT output prints before truncating (default 20)
  --generators <names>  Narrow the run to these DECLARED generators, by stable name, comma-
                        separated (e.g. docs,api-docs to write only the documentation). A
                        name metaobjects.config.ts does not declare is refused: it never adds one.
  --strict              Load the model strictly, as \`meta verify\` does (ADR-0023): an
                        unknown attribute (a typo'd \`@requird\`) is an error and nothing is
                        written, instead of a warning over output that silently changed.
  --force               Run in full even when nothing changed. Without it, a run whose
                        inputs (metadata, metaobjects.config.ts and what it imports,
                        templates/, codegen/, the engine version, these flags) all match
                        the last successful run's, and whose generated files all still
                        match what that run left, renders nothing and writes nothing
                        (ADR-0064; the metadata is still loaded, since the key is made of it).
  --verbose             When a generator or template throws, print the full stack of the
                        error it threw. Without it gen prints the message, a "caused by:"
                        line and the frame it was thrown at.
  --format <toon|json|text>   Output format (global flag; default toon off-TTY)
  <entity> [<entity>]   Positional filter on entity names
  --help, -h            Print this help

A real write run (not --dry-run) also runs an ADVISORY anti-pattern pass: it scans
your authored source for hand-rolled aggregates, money-as-float, and CHECK-IN enums
and points you at the construct that models them (origin.aggregate / field.currency /
field.enum). Warnings only — it never fails the build. Opt out with --no-antipatterns
or META_NO_ANTIPATTERNS=1.

Text output caps that list at --limit lines (default 20) and says how many it held
back. --format toon / --format json carry EVERY finding in the payload's
antiPatterns block, uncapped — --limit is a display cap for a terminal, never a
limit on the machine-readable result.

NOTE: outDir, dialect, dbImport, extStyle are read from metaobjects.config.ts
`,
  eject: `meta eject — copy reference generators into your repo so you own them

USAGE:
  meta eject <name>...   Copy each generator into codegen/generators/<name>.ts
  meta eject --list      List every ejectable generator name, grouped by package
  meta eject --undo [<name>...]
                         Take back owned copies that are the shipped reference

Eject a generator to CHANGE what it emits. To run one as shipped, import its factory
from its package instead — \`meta gen --list\` prints the import line — and copy
nothing. Take several at once: the install set is CONSOLIDATED, so
\`meta eject form hooks grid\` prints one install line, not three. An unknown name
refuses the whole call and copies nothing.

FLAGS:
  --list                 List ejectable generators instead of copying one
  --force                Overwrite an already-ejected file (default: never clobber).
                         With --undo: remove a named copy even if you changed it
  --undo                 Remove owned generator copies that are the shipped reference,
                         unchanged: with no names every such copy, with names those. A
                         copy you changed is kept (with no names) or refused (named, unless
                         --force). Their copied renderers and adapter source go too when
                         no remaining copy uses them. It never edits metaobjects.config.ts:
                         it prints the import to swap back. \`meta gen\` says when copies
                         qualify. There is no \`meta doctor\`; \`--list\` is the report.
  --format <toon|json|text>   Output format (global flag). The structured form carries
                         each file's wire lines, the consolidated install set and the
                         config keys the ejected generators read.
  --help, -h             Print this help

\`meta init\` copies NO generators — codegen is opt-in, and codegen/generators/
starts empty on purpose. An ejected file is YOURS to edit (ADR-0034
scaffold-and-own), and \`meta gen\` runs your copy, not the package's. Eject prints
the import line to swap in for the package one and the entry to add in
metaobjects.config.ts, and never overwrites a file you already own without --force.

Find names with \`meta gen --list\` — add --probe to see how many files each would
emit for your model.
`,
  deps: `meta deps — sync a declared metadata dependency's committed snapshot

USAGE:
  meta deps sync [<name>...]   Resolve each declared dependency (path, npm, python, maven
                                or nuget transport), validate its manifest + artifact, copy it into .metaobjects/deps/<name>/,
                                and pin it in .metaobjects/deps.lock.json. Naming one or more
                                <name>s syncs only those; bare 'sync' syncs everything
                                declared. A dependency removed from config is PRUNED from
                                the lock and its snapshot dir deleted, every run.
  meta deps list                One line per locked dependency: name, version, hash8,
                                node count, packages.
  meta deps check                Re-resolve each declared dependency (any transport, same
                                as sync steps 1-2) and compare its INSTALLED artifact's hash
                                against .metaobjects/deps.lock.json. Read-only — never
                                touches the lock or the snapshot. Exits 1 if any dependency
                                has drifted or cannot be resolved (ERR_DEPENDENCY_UPSTREAM_DRIFT).

FLAGS:
  --dry-run              Plan and report; write nothing (sync only)
  --format <toon|json|text>   Output format (global flag; default toon off-TTY)
  --help, -h              Print this help

Transports: "path" is a directory relative to the config's directory; "npm" is an installed
npm package, resolved from the config's directory the way Node resolves it; "python" is an
installed Python package, found with importlib.util.find_spec by the project's interpreter
($METAOBJECTS_PYTHON, else $VIRTUAL_ENV, else ./.venv, else python3 — the interpreter used is
printed); "maven" is a "groupId:artifactId" jar read from the local Maven repository
($MAVEN_REPO_LOCAL, else -Dmaven.repo.local in $MAVEN_ARGS / $MAVEN_OPTS, else
<localRepository> in ~/.m2/settings.xml, else ~/.m2/repository); "nuget" is a package id
read from the NuGet global packages folder ($NUGET_PACKAGES, else ~/.nuget/packages).
"maven" and "nuget" REQUIRE "version" (illegal beside the other transports) and are never
downloaded: fetch first (mvn dependency:get, dotnet restore). "dir" names the shared-model
directory inside the package (default: the package root for npm and python, "${PACKAGED_MODEL_DIR}"
for maven and nuget). Install the package with your package manager first; sync copies its
shared model into the committed snapshot, so nothing else needs it installed.

The lock is the ONLY thing 'meta deps sync' writes to besides the snapshot directory —
sync never touches your own metadata files. 'meta deps check' compares the lock against
what is installed right now (the same check 'meta verify --deps' runs); 'meta deps sync'
only ever compares against what config DECLARES.
`,
  verify: `meta verify — drift gate (templates / DB schema / codegen / migration replay)

USAGE:
  meta verify [flags]

FLAGS:
  --templates           Template/prompt {{field}}↔payload drift (default when bare)
  --codegen             Codegen drift — is the GENERATED contribution current? A hand
                        edit 'meta gen' preserves is not drift; a stale generated part is.
                        An <Entity>.names.ts artifact is the exception: it must match a
                        fresh regen exactly — a hand edit in it is itself the defect.
                        Needs metaobjects.config.ts; exit 2 if absent.
                        Every generated file that carries a hand edit is LISTED, so an
                        edit is never invisible. Whether that fails the run is the
                        project's verify.handEdits in .metaobjects/config.json: "fail"
                        exits 1 ('meta init' writes it for a new project); "notice", or
                        no key, lists them and leaves the exit code alone.
  --forbid-hand-edits   With --codegen: fail (exit 1) on ANY hand edit inside generated
                        code for this run, whatever verify.handEdits says.
  --allow-hand-edits    With --codegen: list hand edits as a notice and exit 0 for this
                        run, relaxing verify.handEdits: "fail".
  --detailed-exitcode   With --codegen: exit 3 when the model or the generated code is wrong
                        (a model that does not load, or that a generator refuses,
                        included); 1 and 2 then mean the check could not run. Without it, both exit 1.
  --full                With --codegen: render and compare everything. Without it, a LOCAL
                        run whose inputs match the last successful 'meta gen' and whose
                        generated files all still match their recorded hashes answers "no
                        drift" without rendering. CI (CI set) always renders (ADR-0064).
  --docs                Removed in 1.1.0: says so and exits 2. --codegen checks documentation
                        with everything else \`generators\` declares.
  --deps                Dependency drift — re-resolve each declared dependency exactly as
                        'meta deps check' does and compare its installed artifact's hash
                        against .metaobjects/deps.lock.json. Exits 1 if any dependency has
                        drifted or cannot be resolved (ERR_DEPENDENCY_UPSTREAM_DRIFT). NEVER
                        part of the bare-verify default — it needs the publisher reachable,
                        which CI may not have.
  --db <url>            Schema drift — live DB URL enables the schema-drift gate.
                        Supports: file:, libsql:, postgres:, postgresql:
                        D1 has no URL — use --dialect d1 / --d1 <binding> instead.
  --db-from-env         The same check with the address from DATABASE_URL instead of
                        --db, so the password stays out of the process list. Refused
                        beside --db and with --dialect d1; needs DATABASE_URL set.
                        'meta migrate' reads DATABASE_URL by itself; verify reads it
                        only with this flag.
  --shadow-db <url>     Postgres: a scratch database to apply the expected schema to, so CHECKs,
                        index expressions and defaults are compared in Postgres's own spelling.
                        Default: CREATE DATABASE on the --db server (dropped afterwards), else the
                        temp-object probe on the target. Also SHADOW_DATABASE_URL or
                        migrate.shadowDatabaseUrl in .metaobjects/config.json.
  --replay              Migration-chain drift — replay the committed chain into an
                        EMPTY throwaway database and assert it applies. Needs no --db:
                        the engine is in-process (PGlite for postgres, a temp file for
                        sqlite) and provisions nothing. Dialect comes from --dialect,
                        else migrate.dialect. flyway and d1 are refused.
                        Postgres needs the optional peer '@electric-sql/pglite'.
  --replay-snapshot     ...and assert the replayed schema EQUALS the committed
                        snapshot — catches a hand-edited up.sql that still applies but
                        no longer builds the recorded schema. Does NOT apply to a
                        project adopted with 'migrate baseline --from-db' (its chain
                        does not build the schema); use --replay there.
  --uuid-values         Pre-upgrade data check, read-only: with --db <url> (or --dialect d1),
                        read every place the model types field.uuid (in every table, value
                        objects stored as JSON included) and list each one whose stored
                        values are not canonical 8-4-4-4-12 uuids, with a count and samples.
                        Since 1.3.0 a create or update carrying such a value is refused.
                        Exits 1 when any is found, or when a place could not be read. A
                        native Postgres uuid column is not read (the type guarantees it). With this flag --db serves the scan
                        only; run 'meta verify --db <url>' for schema drift.
  --prompts <dir>       Directory of provider-resolved template text (default: prompts)
  --dialect sqlite|postgres|d1   Optional override (auto-detected from --db URL scheme)
  --allow <csv>         Accepted for parity with 'migrate'; does NOT affect the drift gate
  --skip-schema         Skip the schema-drift gate even when --db is present
  --migration-format default|flyway
                        Migration file layout (default: default), as for 'meta migrate'.
                        Under 'flyway' the schema-drift gate leaves flyway_schema_history
                        out of the comparison, because Flyway owns it. Also settable
                        once as migrate.format in .metaobjects/config.json.
  --d1 <binding>        D1 binding name from wrangler.toml (only with --dialect d1)
  --remote              Target remote D1 instead of local (only with --dialect d1) —
                        the ONLY way to verify the actual deployed D1 database
  --lax                 Load with the legacy OPEN attribute set instead of strict
                        (ADR-0023). Strict is the default: an undeclared or typo'd own
                        @attr fails verify with ERR_UNKNOWN_ATTR. Use only while
                        migrating a model onto a registered provider.
  --no-antipatterns     Suppress the advisory "hand-rolled what MetaObjects can model" pass
  --no-requirement-lint Suppress the advisory requirement AUTHORING lint (not the gate)
  --require-implementers
                        Fail (exit 1) when a live functional requirement has no typed
                        link. That finding is a warning without this flag; with it, the
                        same WARN_REQUIREMENT_NOTHING_IMPLEMENTS code is reported as an
                        error. Also: META_REQUIRE_IMPLEMENTERS=1.
  --requirement-results <file>
                        JUnit XML test-results file(s) (repeatable). Matches testcase
                        names by exact equality against each live L4/L5 functional
                        requirement's generated identity or witness key; reports
                        WARN_REQUIREMENT_LIVE_NOT_VERIFIED when failed, skipped, or
                        missing.
  --require-verified    Fail (exit 1) on WARN_REQUIREMENT_LIVE_NOT_VERIFIED — or when
                        no --requirement-results file is given for live L4/L5 functional
                        requirements. Also: META_REQUIRE_VERIFIED=1, or
                        verify.requirements.verified: "required" in config.
  --no-overlay-lint     Suppress the advisory overlay-redeclaration AUTHORING lint —
                        never a gate; this lint can't fail the build
  --no-name-lint        Suppress the advisory node-name AUTHORING lint (whitespace in
                        a name) — never a gate; this lint can't fail the build
  --no-deprecation-lint Suppress the advisory deprecated-reference AUTHORING lint —
                        never a gate; this lint can't fail the build
  --no-field-lint       Suppress the advisory field AUTHORING lint (a reference
                        identity over a missing field; a duplicate field name) —
                        never a gate; this lint can't fail the build
  --limit <n|all>       Advisory lines TEXT output prints PER SECTION before truncating
                        (default 20; per-section so the authoring lint can never push
                        the gate's own warnings off the end)
  --new-only            List only advisory findings beyond the committed
                        .metaobjects/advisory-baseline.json — what a pull request added.
                        Renders the codegen gate in full. Never changes the exit code.
  --write-advisory-baseline
                        Record every advisory finding in .metaobjects/advisory-baseline.json
                        (written only when it changes). Commit it.
  --format <toon|json|text>   Output format (global flag; default toon off-TTY).
                        Emits one machine-readable document on stdout — every gate's
                        verdict, every advisory finding, every requirement diagnostic,
                        UNCAPPED — and moves narration to stderr so the payload parses.
                        What it does NOT carry is listed in its own notRepresented[].
  --help, -h            Print this help

A bare 'meta verify' also runs an ADVISORY anti-pattern pass: it scans your authored
source for hand-rolled aggregates, money-as-float, and CHECK-IN enums and points you
at the construct that models them (origin.aggregate / field.currency / field.enum).
The same pass names every foreign key with no index on its referencing column(s)
and the index.lookup that would cover it (migrate adds one only when
.metaobjects/config.json sets "migrate": { "foreignKeyIndexes": true }).
Warnings only — it never fails the build. Opt out with --no-antipatterns or
META_NO_ANTIPATTERNS=1.

If the project declares requirement.* nodes, verify also prints an ADVISORY authoring
lint in its own section: names that are not addressable, prose slots holding one
sentence twice, content written where no surface reads it. Warnings only — it can
never fail the build. Opt out with --no-requirement-lint or META_NO_REQUIREMENT_LINT=1.
The requirements GATE itself (dangling refs, link floor, levels) always runs.
Three settings in .metaobjects/config.json make it refuse more: under
verify.requirements, "levels": "required" (a requirement with no level, or no level 1
above it), "levelOne": <number> (more functional level 1s than that) and "answered":
[<package>] (a default of that package nobody answered). With any of them on, meta gen
writes no file while the gate reports an error.
One of its findings is a warning you can raise: a live functional requirement that
nothing implements fails the build under --require-implementers or
META_REQUIRE_IMPLEMENTERS=1. The diagnostic keeps its code; only its severity moves.

verify also prints an ADVISORY overlay authoring lint, in its own section: a
top-level declaration redeclared in two or more files where more than one
redeclaration lacks 'overlay: true' — today's default merge rule reuses it
silently, but the same unflagged redeclaration silently becomes a NEW object
the day the target is renamed or removed upstream. Warnings only — it can
never fail the build. Opt out with --no-overlay-lint or META_NO_OVERLAY_LINT=1.

verify also prints an ADVISORY node-name authoring lint, in its own section: any
node (object, field, identity, relationship, ...) whose name contains whitespace.
Leading or trailing whitespace is almost certainly a copy-paste accident — rename
the node, and pin @column on a field whose physical column must keep its name.
Requirement names are left to the requirement lint above. Warnings only — it can
never fail the build. Opt out with --no-name-lint or META_NO_NAME_LINT=1.

verify also prints an ADVISORY deprecated-reference authoring lint, in its own
section: any node that depends on a node carrying the documentation @deprecated
attr, via extends, @objectRef, @references, or an origin's @from/@of/@via. Where
the deprecated node also carries @replacedBy, the finding names the replacement.
A node referencing itself (a recursive FK, a same-entity passthrough) is not a
finding. Warnings only — it can never fail the build. Opt out with
--no-deprecation-lint or META_NO_DEPRECATION_LINT=1.

verify also prints an ADVISORY field authoring lint, in its own section. It reports
an identity.reference whose @fields names a field the object does not have
(inherited and overlaid fields count as present), a field name declared more
than once in one object's children list, a template object's field that copies an
entity field with no link to it, and one string field name with differing
@maxLength on three or more objects. All load with no error. Warnings only —
it can never fail the build. Opt out with --no-field-lint or META_NO_FIELD_LINT=1.
`,
  schema: `meta schema — print the schema the metadata expects, changing nothing

USAGE:
  meta schema [flags]

Builds the expected schema exactly as 'meta migrate' does (the same conventions,
migrate.scope and dependency exclusions, and the views projections and reports
declare) and prints it. It reads no database and no snapshot, and writes nothing
unless --out is given. The expected schema is the contract: a native migration
tool (EF Core, Flyway, Liquibase, Alembic, sqlx) can take this output as its
starting point, and 'meta migrate' is one way to apply it, not the only one.

FLAGS:
  --dialect <name>      postgres | sqlite | d1 (default: migrate.dialect in
                        .metaobjects/config.json, else the dialect in
                        metaobjects.config.ts). The DDL and the column types in the
                        JSON document are both dialect-specific.
  --as <ddl|json>       ddl (default) prints CREATE statements; json prints the
                        neutral document, the snapshot format 'meta migrate'
                        commits (formatVersion 5,
                        docs/features/schema-snapshot-format.md)
  --out <file>          Write to a file instead of stdout
  --help, -h            Print this help
`,
  export: `meta export — flatten loaded metadata to one canonical JSON artifact

USAGE:
  meta export [flags]

FLAGS:
  --out <file>          Write output to a file (default: stdout)
  --effective           Write the effective tree: every inherited field, child and
                        attribute materialized on the node that inherits it (overlays
                        are merged either way). The input the explorer builder reads.
  --help, -h            Print this help
`,
  "metadata-snapshot": `meta metadata-snapshot — write the project's metadata snapshot

USAGE:
  meta metadata-snapshot [flags]

Writes one JSON file for a server that reads snapshots: who sent it, the model, the
definition of every type this build knows (your own providers' types included), and facts
about the build and the environments the project declares. It sends nothing. A model with errors is not written. No value from an
environment's settings is in the file. The format: docs/features/metadata-snapshot-format.md

FLAGS:
  --out <file>          Write output to a file (default: stdout)
  --application <name>  Which application this is. Default: the one system this project
                        declares. Required when it declares none, or more than one.
  --organization <name> Who runs the application. Default: the organization that owns that
                        system. Required when the model does not say.
                        For both names, the command line wins over the model.
  --environment <name>  Which environment this is about: the short or full name of one the
                        project declares (Staging, acme::estate::Staging). Adds its purpose,
                        lifespan and owner. A project that declares none may pass any name;
                        its purpose is then recorded as not declared. Without this flag the
                        file is about the repository, not a deployment.
  --checks <file>       Add a saved result of \`meta verify --format json\`. This command does
                        not run verify. Texts in it that can quote a setting, a host name or
                        stored data are withheld; every check's result is kept.
  --repository <name>   What you call the repository, such as acme/shop. A name and never an
                        address: '://', '@' or a token is refused. Never read from git.
                        Needs the top of the repository: see --repository-root.
  --repository-root <dir>
                        The top of the repository. Default: the nearest folder above the
                        project that holds .git. Give it where there is none.
  --build <id>          Your own identifier for the build (a version, a number or a commit)
  --commit <sha>        The commit the build was made from
  --build-version <v>   The application's version
  --built-at <time>     When it was built, in UTC (2026-12-23T09:00:00Z)
  --help, -h            Print this help

The dependencies in .metaobjects/deps.lock.json are added when that file exists, and every
environment the project declares is listed, with or without --environment.

The sources block says which file each declaration came from, with a hash of the file, and
which metadata packages the project publishes. A file of the project is named from the
project's folder, one elsewhere in the repository from the repository's top, so its path
shows the names of other folders there. For any other file only its own name is written.
`,
  validate: `meta validate — check a JSON document against an object of the model (preview)

USAGE:
  meta validate <Object> [<file>] [--jsonl]

Checks the JSON in <file>, or on stdin when no file (or -) is named, against the rules the
model declares for <Object>: a short name, or a full one (acme::shop::Order). A stored entity
is checked as a create. The rules are those of the validators plainContracts() generates, so
the JSON is the form the generated TypeScript reads and writes.

Each problem is one <file>:<line>: <path>: <reason> line on stderr. Exit 0 when every document
is valid, 1 when one is not, 2 when nothing was checked (an unknown object, no file, a model
that does not load). An empty --jsonl input is valid and exits 0. --format json prints the
same as one document on stdout.

FLAGS:
  --jsonl               One JSON document per line
  --lax                 Load the model with undeclared @attrs allowed, as meta verify --lax does
  --help, -h            Print this help
`,
  fmt: `meta fmt — rewrite metadata files into canonical form

USAGE:
  meta fmt [<file>...] [flags]

Formats every JSON metadata file this project's resolved sources contain
(resolveCollection() — never a hardcoded default directory), or just the
files named. Each file is formatted as its OWN content (own-mode,
declared-here layer only) — never inlining an inherited member or another
file's overlay.

FLAGS:
  [<file>...]           Optional explicit file(s) — must be members of this project's
                        resolved metadata sources; omit to format every one of them.
  --check               List files that are not canonical and exit non-zero; changes
                        nothing on disk.
  --help, -h            Print this help

SAFETY: before writing any file, fmt reloads the whole project with that file's
candidate content swapped in and requires the loaded model's canonical form to
be byte-identical to the untouched baseline. A file that fails this check is
left exactly as it was and reported as an error — fmt never changes meaning.

YAML: left untouched and reported as skipped — no canonical YAML emitter
exists yet (ADR-0006: JSON is the canonical interchange form; YAML is an
authoring format).

OVERLAY: a file declaring 'overlay: true' ANYWHERE in its tree is reported as
skipped — not only when no base exists in the same file. A formatter never
changes structure: even when a same-file base IS present, merging it with
the overlay (what the ordinary loader would do) would drop the overlay
marker from the output, so fmt refuses that too and leaves the file as-is.
`,
  init: `meta init — scaffold a MetaObjects project in the current repo

USAGE:
  meta init [flags]

FLAGS:
  --refresh-docs        Refresh .metaobjects/AGENTS.md and the skills after CLI upgrades
  --docs-only           Write only the agent-context files — no metadata sources, no
                        codegen scaffold, no config. Pair with --refresh-docs to update
                        an existing project after upgrading.
  --server <lang>       Declare a server language for the agent context (repeatable):
                        typescript | java | kotlin | csharp | python | rust
                        ('node' is accepted as an alias for typescript; an unknown
                        value is refused, never dropped)
  --client <fw>         Declare a client framework for the agent context (repeatable):
                        react | tanstack | angular
  --no-skills           Skip the skills scaffold
  --skills-dir <dir>    Where the skills install (default .claude/skills, which Claude Code
                        reads; .agents/skills for assistants that read that). Remembered
                        for later refreshes
  --force               Overwrite existing files
  --quiet               Suppress output
  --print-only          Print what would be written, don't write
  --dialect <d>         sqlite (default) | postgres | mysql | d1. Sets codegen's \`dialect\` in
                        metaobjects.config.ts and, for sqlite/postgres/d1, \`migrate.dialect\`
                        in .metaobjects/config.json, so neither is edited by hand. d1 is
                        --d1; mysql is codegen only (meta migrate does not own MySQL schema)
  --d1                  Include D1 (Cloudflare) migration config (same as --dialect d1)
  --no-wire-root        Skip wiring the .metaobjects/AGENTS.md import into the root
                        AGENTS.md / CLAUDE.md
  --config-only         Write only .metaobjects/config.json (no TS scaffold) — declares
                        metadata sources for the Node CLI from a Maven- or pip-rooted project
  --with-docs           Wire docsSiteFile() and apiDocsFile() and a docs target in the scaffolded
                        config, so the first \`meta gen\` writes documentation
  --with-services       Wire the recommended service list (entityFile(), rulesNamesFile(),
                        contractTypes(), serviceFile(), serviceRoutesFile()) instead of an
                        empty one: one transaction per write, the declared rules enforced
  --with-plain-contracts
                        For a package that ships no added dependency: wire plainContracts()
                        (interfaces and parse<Name>() validators that import no package) into
                        a target of its own, add MetaObjects to devDependencies only, and no
                        ORM, zod or database driver
  --help, -h            Print this help
`,
  "agent-docs": `meta agent-docs — scaffold the agent-context (.metaobjects/AGENTS.md + the metaobjects-* skills)

USAGE:
  meta agent-docs [--server <lang>]... [--client <fw>]... [--out <dir>] [flags]

FLAGS:
  --server <lang>       Server language (repeatable): typescript|java|kotlin|csharp|python|rust
  --client <fw>         Client framework (repeatable): react|tanstack|angular
  --out <dir>           Output directory (default: current directory)
  --no-skills           Skip the skills scaffold
  --skills-dir <dir>    Where the skills install (default .claude/skills; .agents/skills for
                        assistants that read that). Remembered for later refreshes
  --no-wire-root        Skip wiring the import into the root AGENTS.md / CLAUDE.md
  --end-of-turn-check <on|off>
                        Switch the end-of-turn check for Claude Code on or off, for a
                        TypeScript project (default: leave it as it is; it starts off). When
                        on, 'meta verify --codegen' runs as the agent finishes, if the model
                        or a generated file changed, and a failure goes back to the agent
                        once. Written to .claude/settings.json
  --help, -h            Print this help

NOTE: This is the canonical scaffolder for all language ports. Non-Node CLIs redirect here.
`,
  "agent-check": `meta agent-check — the end-of-turn check for Claude Code

USAGE:
  meta agent-check

Claude Code runs this as the agent finishes; 'meta agent-docs --end-of-turn-check on' sets that
up. It reads the event on stdin. When the model or a generated file changed since the last clean
check it runs 'meta verify --codegen', and prints a failure for the agent to repair. It prints
nothing when all is well, and always exits 0.

FLAGS:
  --help, -h            Print this help
`,
  "prompt-snapshot": `meta prompt-snapshot — snapshot rendered template.* output

USAGE:
  meta prompt-snapshot [flags]

FLAGS:
  --check               Compare against committed snapshots; exit 1 on drift (CI gate)
  --prompts <dir>       Directory of provider-resolved template text (default: prompts)
  --help, -h            Print this help
`,
};

export async function run(argv: string[]): Promise<number> {
  try {
    return await runDispatch(argv);
  } catch (err) {
    reportUnexpectedFault(err);
    return 1;
  }
}

async function runDispatch(argv: string[]): Promise<number> {
  // Extract the global --cwd / -C and --format flags (anywhere in argv).
  // A relative --cwd path resolves against the real process.cwd().
  // Absent --cwd → process.cwd(). Absent --format → TTY-aware default.
  let cwd = process.cwd();
  let formatFlag: string | undefined;
  const cleaned: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--cwd" || a === "-C") {
      const val = argv[i + 1];
      if (val === undefined) {
        log.error(`${a} requires a path argument`);
        return 2;
      }
      cwd = resolve(process.cwd(), val);
      i++; // consume the value
      continue;
    }
    if (a.startsWith("--cwd=")) {
      const val = a.slice("--cwd=".length);
      if (val === "") {
        log.error("--cwd= requires a path argument");
        return 2;
      }
      cwd = resolve(process.cwd(), val);
      continue;
    }
    if (a === "--format") {
      formatFlag = argv[i + 1];
      i++; // consume the value
      continue;
    }
    if (a.startsWith("--format=")) {
      formatFlag = a.slice("--format=".length);
      continue;
    }
    cleaned.push(a);
  }

  // An explicit but unrecognized --format is a usage error (exit 2) — mirrors the
  // --cwd missing-value handling above. Absent --format keeps the TTY-aware default.
  if (formatFlag !== undefined && !isValidFormat(formatFlag)) {
    log.error(`--format must be one of: ${VALID_FORMATS.join(", ")} (got '${formatFlag}')`);
    return 2;
  }
  const fmt = resolveFormat(formatFlag, process.stdout.isTTY ?? false);
  // The flag as PASSED, before the TTY-aware default is applied. `meta types` takes this
  // rather than `fmt`: its default is text whether or not stdout is a terminal, so that a
  // pipe does not silently change what every existing scripted caller reads. See
  // commands/types.ts for the reasoning; `gen` sets the same default on its own parameter.
  const explicitFormat: OutputFormat | undefined =
    formatFlag !== undefined && isValidFormat(formatFlag) ? formatFlag : undefined;

  const [cmd, ...rest] = cleaned;

  // A bare `--json` / `--toon` / `--text` is the spelling an adopter reaches for
  // when they want structured output, and every command's `parseArgs` runs
  // `strict: true`, so today it dies as `Unknown option '--json'` — a message that
  // names the flag that failed and not the flag that works. It is REJECTED rather
  // than aliased, deliberately: `--format` is validated once, globally, for all
  // three values, while an alias would have to be added to every command's own
  // option table — the per-command scattering that let `--format` be honored by
  // two commands and silently ignored by the rest. One spelling, and a refusal
  // that names it. Exit 2, the same usage-error code the unknown option produced.
  const formatAlias = cleaned.find((a) => a === "--json" || a === "--toon" || a === "--text");
  if (formatAlias !== undefined) {
    log.error(
      `${formatAlias} is not a flag. Use \`--format ${formatAlias.slice(2)}\` — one global spelling for all three formats.`,
    );
    return 2;
  }

  // A `--format` a command does not honor is a no-op, and a silent no-op is the
  // defect this release is fixing one level down: the adopter who guessed the right
  // flag still lost, because nothing said the command ignores it. Say it.
  if (formatFlag !== undefined && cmd !== undefined && !FORMAT_AWARE_COMMANDS.includes(cmd)) {
    log.warn(
      `--format is honored by: ${FORMAT_AWARE_COMMANDS.join(", ")}. \`meta ${cmd}\` ignores it and prints text.`,
    );
  }

  // Intercept per-subcommand --help / -h before dispatching (mirrors migrate's own pattern).
  if (cmd !== undefined && cmd !== "--help" && cmd !== "-h" && !isVersionFlag(cmd)) {
    if (rest.includes("--help") || rest.includes("-h")) {
      const helpText = COMMAND_HELP[cmd];
      if (helpText !== undefined) {
        log.info(helpText);
        return 0;
      }
      // Unknown command with --help → fall through to the default: branch below.
    }
  }

  // ADR-0058 Amendment 1: an application's naming strategies are registered before any
  // command reads .metaobjects/config.json, so its `naming` block can select one by name.
  // A no-op unless that block names a strategy nothing has registered yet.
  if (cmd !== undefined && cmd !== "--help" && cmd !== "-h" && !isVersionFlag(cmd) && cmd !== "init" && cmd !== "agent-check") {
    const failure = await registerProjectNamingStrategies(cwd);
    if (failure !== undefined) {
      log.error(failure);
      // For `validate`, 1 says the document is wrong; here it was never read.
      return cmd === "validate" ? 2 : 1;
    }
  }

  switch (cmd) {
    case undefined: {
      // Content-first no-args view: concise status + next-step help[] rather than
      // dumping the full manual (full manual is still available via `meta --help`).
      // "Is this a MetaObjects project?" routes through resolveCollection — the
      // single authority on where metadata lives — rather than assuming the
      // default `metaobjects/` directory name. The status line must not assert
      // it either: a project whose config points `sources` at
      // `../shared-model/metadata` would be told "metaobjects/ found", which is
      // false, and one that resolves nothing would be told there is no
      // `metaobjects/` here when the real problem may be a declared source that
      // failed to resolve.
      const metadataResolves = await resolveCollection(cwd).then(() => true).catch(() => false);
      const statusLine = metadataResolves
        ? `meta — MetaObjects CLI (v${VERSION})  ·  metadata found`
        : `meta — MetaObjects CLI (v${VERSION})  ·  no MetaObjects project here`;
      const nextSteps = metadataResolves
        ? [
            "  meta gen              Run codegen",
            "  meta verify           Check for drift",
            "  meta migrate          Diff vs DB and emit SQL",
            "  meta --help           Full command reference",
          ]
        : [
            "  meta init             Scaffold a MetaObjects project in this directory",
            "  meta --help           Full command reference",
          ];
      log.info(`${statusLine}\n\n${nextSteps.join("\n")}\n`);
      return 0;
    }
    case "--help":
    case "-h":
      log.info(HELP_TEXT);
      return 0;
    case "--version":
    case "-v":
    case "-V":
      log.info(VERSION);
      return 0;
    case "init": {
      const { initCommand } = await import("./commands/init.js");
      return initCommand(rest, cwd);
    }
    case "agent-docs": {
      const { parseAgentDocsArgs } = await import("./lib/args.js");
      const { init } = await import("./commands/init.js");
      let flags;
      try {
        flags = parseAgentDocsArgs(rest);
      } catch (err) {
        log.error(describeError(err));
        return 2;
      }
      if (flags.endOfTurnCheck === "on" && flags.servers.length > 0 && !flags.servers.includes("typescript")) {
        log.error("--end-of-turn-check here checks a TypeScript project. For another language, run that language's own agent-docs command.");
        return 2;
      }
      const targetCwd = flags.out !== undefined ? resolve(cwd, flags.out) : cwd;
      try {
        const result = await init({
          cwd: targetCwd,
          servers: flags.servers,
          clients: flags.clients,
          noSkills: flags.noSkills,
          ...(flags.skillsDir !== undefined && { skillsDir: flags.skillsDir }),
          wireRoot: flags.wireRoot,
          docsOnly: true,
        });
        log.info(`Scaffolded the MetaObjects agent context (${result.created.length} files): .metaobjects/AGENTS.md + the metaobjects-* skills.`);
        for (const w of result.warnings) log.info(`  ${w}`);
        log.info("Re-run agent-docs to update; --no-wire-root to skip the root AGENTS.md/CLAUDE.md @import.");
        if (flags.endOfTurnCheck === undefined) return 0;
        const { switchEndOfTurnCheck } = await import("./commands/end-of-turn-check.js");
        return switchEndOfTurnCheck(targetCwd, flags.endOfTurnCheck);
      } catch (err) {
        log.error(describeError(err));
        return 1;
      }
    }
    case "agent-check": {
      const { agentCheckCommand } = await import("./commands/agent-check.js");
      return agentCheckCommand(cwd);
    }
    case "gen": {
      const { genCommand } = await import("./commands/gen.js");
      return genCommand(rest, cwd, fmt);
    }
    case "generator": {
      const { generatorCommand } = await import("./commands/generator.js");
      return generatorCommand(rest, cwd);
    }
    case "eject": {
      const { ejectCommand } = await import("./commands/eject.js");
      return ejectCommand(rest, cwd, fmt);
    }
    case "deps": {
      const { depsCommand } = await import("./commands/deps.js");
      return depsCommand(rest, cwd, fmt);
    }
    case "export": {
      const { exportCommand } = await import("./commands/export.js");
      return exportCommand(rest, cwd);
    }
    case "metadata-snapshot": {
      const { metadataSnapshotCommand } = await import("./commands/metadata-snapshot.js");
      return metadataSnapshotCommand(rest, cwd);
    }
    case "fmt": {
      const { fmtCommand } = await import("./commands/fmt.js");
      return fmtCommand(rest, cwd);
    }
    case "types": {
      const { typesCommand } = await import("./commands/types.js");
      return typesCommand(rest, explicitFormat);
    }
    case "docs": {
      const { docsCommand } = await import("./commands/docs.js");
      return docsCommand(rest, cwd);
    }
    case "verify": {
      const { verifyCommand } = await import("./commands/verify.js");
      return verifyCommand(rest, cwd, undefined, fmt);
    }
    case "validate": {
      const { validateCommand } = await import("./commands/validate.js");
      return validateCommand(rest, cwd, fmt);
    }
    case "upgrade": {
      const { upgradeCommand } = await import("./commands/upgrade.js");
      return upgradeCommand(rest, cwd);
    }
    case "prompt-snapshot": {
      const { promptSnapshotCommand } = await import("./commands/prompt-snapshot.js");
      return promptSnapshotCommand(rest, cwd);
    }
    case "schema": {
      const { schemaCommand } = await import("./commands/schema.js");
      return schemaCommand(rest, cwd);
    }
    case "migrate": {
      const { migrateCommand } = await import("./commands/migrate.js");
      return migrateCommand(rest, cwd, undefined, fmt);
    }
    default:
      log.error(`Unknown command: ${cmd}. Run \`meta --help\` for available commands.`);
      return 2;
  }
}
