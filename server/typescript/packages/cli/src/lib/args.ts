import { parseCommandArgs } from "./strict-args.js";
import type { DeclaredRename } from "@metaobjectsdev/migrate-ts";
import { DEFAULT_DB_SCHEMA_POSTGRES } from "@metaobjectsdev/metadata/constants";
import { parseAdvisoryLimit } from "./advisory.js";
import { assertRepositoryName } from "./snapshot-paths.js";

// ---------------------------------------------------------------------------
// init flags
// ---------------------------------------------------------------------------

export interface InitFlags {
  force: boolean;
  quiet: boolean;
  printOnly: boolean;
  refreshDocs: boolean;
  d1: boolean;
  /** `--dialect`; validated by `init()`, not here, so every door refuses the same values. */
  dialect: string | undefined;
  servers: string[];
  clients: string[];
  noSkills: boolean;
  /** `--skills-dir`; validated by `init()`, not here, so every door refuses the same values. */
  skillsDir: string | undefined;
  wireRoot: boolean;
  docsOnly: boolean;
  configOnly: boolean;
  withDocs: boolean;
  withServices: boolean;
  withPlainContracts: boolean;
}

/** The flag table `parseInitArgs` parses. Exported so the help text can be gated against it. */
export const INIT_OPTIONS = {
  force: { type: "boolean", default: false },
  quiet: { type: "boolean", default: false },
  "print-only": { type: "boolean", default: false },
  "refresh-docs": { type: "boolean", default: false },
  d1: { type: "boolean", default: false },
  dialect: { type: "string" },
  server: { type: "string", multiple: true },
  client: { type: "string", multiple: true },
  "no-skills": { type: "boolean", default: false },
  "skills-dir": { type: "string" },
  "no-wire-root": { type: "boolean", default: false },
  "docs-only": { type: "boolean", default: false },
  "config-only": { type: "boolean", default: false },
  "with-docs": { type: "boolean", default: false },
  "with-services": { type: "boolean", default: false },
  "with-plain-contracts": { type: "boolean", default: false },
} as const;

export function parseInitArgs(argv: string[]): InitFlags {
  const { values } = parseCommandArgs("init", {
    args: argv,
    options: INIT_OPTIONS,
    strict: true,
    allowPositionals: false,
  });
  return {
    force: !!values.force,
    quiet: !!values.quiet,
    printOnly: !!values["print-only"],
    refreshDocs: !!values["refresh-docs"],
    d1: !!values.d1,
    dialect: values.dialect as string | undefined,
    servers: (values.server as string[] | undefined) ?? [],
    clients: (values.client as string[] | undefined) ?? [],
    noSkills: !!values["no-skills"],
    skillsDir: values["skills-dir"] as string | undefined,
    wireRoot: !values["no-wire-root"],
    docsOnly: !!values["docs-only"],
    configOnly: !!values["config-only"],
    withDocs: !!values["with-docs"],
    withServices: !!values["with-services"],
    withPlainContracts: !!values["with-plain-contracts"],
  };
}

// ---------------------------------------------------------------------------
// agent-docs flags — docs-only scaffold (always-on + skills), no metaobjects/ project
// ---------------------------------------------------------------------------

export interface AgentDocsFlags {
  servers: string[];
  clients: string[];
  out: string | undefined;
  noSkills: boolean;
  skillsDir: string | undefined;
  wireRoot: boolean;
  /** Undefined leaves .claude/settings.json alone. */
  endOfTurnCheck: "on" | "off" | undefined;
}

/** The flag table `parseAgentDocsArgs` parses. Exported so the help text can be gated against it. */
export const AGENT_DOCS_OPTIONS = {
  server: { type: "string", multiple: true },
  client: { type: "string", multiple: true },
  out: { type: "string" },
  "no-skills": { type: "boolean", default: false },
  "skills-dir": { type: "string" },
  "no-wire-root": { type: "boolean", default: false },
  "end-of-turn-check": { type: "string" },
} as const;

export function parseAgentDocsArgs(argv: string[]): AgentDocsFlags {
  const { values } = parseCommandArgs("agent-docs", {
    args: argv,
    options: AGENT_DOCS_OPTIONS,
    strict: true,
    allowPositionals: false,
  });
  const endOfTurnCheck = values["end-of-turn-check"] as string | undefined;
  if (endOfTurnCheck !== undefined && endOfTurnCheck !== "on" && endOfTurnCheck !== "off") {
    throw new Error(`--end-of-turn-check must be on or off (got '${endOfTurnCheck}')`);
  }
  return {
    endOfTurnCheck,
    servers: (values.server as string[] | undefined) ?? [],
    clients: (values.client as string[] | undefined) ?? [],
    out: values.out as string | undefined,
    noSkills: !!values["no-skills"],
    skillsDir: values["skills-dir"] as string | undefined,
    wireRoot: !values["no-wire-root"],
  };
}

// ---------------------------------------------------------------------------
// gen flags — minimal: metaobjects.config.ts holds outDir/dialect/dbImport/extStyle
// ---------------------------------------------------------------------------

export interface GenFlags {
  dryRun: boolean;
  /** ADR-0064 — run in full even when nothing changed since the last run. */
  force: boolean;
  entities: string[];
  /** First-time-on-existing-file behavior. Default: refuse a file that cannot be
   *  proved to be ours. "adopt" → record the file as the merge base and write
   *  nothing. "fresh" → overwrite from fresh output and re-baseline. */
  baseline: "default" | "fresh" | "adopt";
  /** ADR-0021 D3 — print the stable-name generator registry and exit without
   *  running codegen. */
  list: boolean;
  /**
   * `--list` only: construct every catalog generator and dry-run it against THIS
   * project's model, reporting a real file count per generator. Needs a project;
   * plain `--list` deliberately does not (it describes the installed engine).
   */
  probe: boolean;
  /** Suppress the advisory anti-pattern (verify-as-teacher) pass. */
  noAntipatterns: boolean;
  /**
   * How many advisory lines TEXT output prints before truncating
   * (`DEFAULT_ADVISORY_LIMIT`, or Infinity for `--limit all`). It never applies to
   * a structured payload, which carries every finding.
   */
  limit: number;
  /**
   * `--generators <names>`: narrow the run to these declared generators, by stable name
   * (ADR-0034 Amendment 9). Undefined runs everything the config declares. A name the
   * config does not declare is refused; a narrowing never adds a generator.
   */
  generators?: string[];
  /**
   * `--strict`: load the model strictly, as `meta verify` does (ADR-0023), so an unknown
   * attribute is an error and nothing is written. Without it `gen` loads leniently and
   * only warns.
   */
  strict: boolean;
  /**
   * `--verbose`: when a generator or template throws, print the stack of the error it threw
   * (and of each error on its `cause` chain), not only the `caused by:` line and the frame.
   */
  verbose: boolean;
}

/** The flag table `parseGenArgs` parses. Exported so the help text can be gated against it. */
export const GEN_OPTIONS = {
  "dry-run": { type: "boolean", default: false },
  "baseline": { type: "string" },
  "list": { type: "boolean", default: false },
  "probe": { type: "boolean", default: false },
  "no-antipatterns": { type: "boolean", default: false },
  "limit": { type: "string" },
  "generators": { type: "string" },
  "strict": { type: "boolean", default: false },
  "force": { type: "boolean", default: false },
  "verbose": { type: "boolean", default: false },
} as const;

export function parseGenArgs(argv: string[]): GenFlags {
  const { values, positionals } = parseCommandArgs("gen", {
    args: argv,
    options: GEN_OPTIONS,
    strict: true,
    allowPositionals: true,
  });
  const baselineRaw = values.baseline as string | undefined;
  if (
    baselineRaw !== undefined &&
    baselineRaw !== "default" &&
    baselineRaw !== "fresh" &&
    baselineRaw !== "adopt"
  ) {
    throw new Error(
      `invalid --baseline '${baselineRaw}'; expected 'default', 'adopt' or 'fresh'`,
    );
  }
  return {
    dryRun: !!values["dry-run"],
    entities: positionals,
    baseline: (baselineRaw as "default" | "fresh" | "adopt" | undefined) ?? "default",
    list: !!values.list,
    probe: !!values.probe,
    noAntipatterns: !!values["no-antipatterns"],
    strict: !!values.strict,
    force: !!values.force,
    verbose: !!values.verbose,
    // Throws on a bad value; the command layer reports it and exits 2, exactly as
    // it does for --baseline above.
    limit: parseAdvisoryLimit(values.limit as string | undefined),
    ...(values.generators !== undefined && { generators: parseGeneratorNames(values.generators as string) }),
  };
}

/** `docs,api-docs` → `["docs", "api-docs"]`; an empty list is refused, since it would run nothing. */
function parseGeneratorNames(raw: string): string[] {
  const names = raw.split(",").map((n) => n.trim()).filter((n) => n !== "");
  if (names.length === 0) {
    throw new Error("--generators needs at least one generator name, e.g. --generators docs,api-docs");
  }
  return names;
}

// ---------------------------------------------------------------------------
// export flags
// ---------------------------------------------------------------------------

export interface ExportFlags {
  out: string | undefined;
  /** Emit the EFFECTIVE tree: inherited members and attributes materialized, overlays merged. */
  effective: boolean;
}

/** The flag table `parseExportArgs` parses. Exported so the help text can be gated against it. */
export const EXPORT_OPTIONS = {
  out: { type: "string" },
  effective: { type: "boolean", default: false },
} as const;

export function parseExportArgs(argv: string[]): ExportFlags {
  const { values } = parseCommandArgs("export", {
    args: argv,
    options: EXPORT_OPTIONS,
    strict: true,
    allowPositionals: false,
  });
  return {
    out: values.out,
    effective: values.effective,
  };
}

// ---------------------------------------------------------------------------
// metadata-snapshot flags
// ---------------------------------------------------------------------------

export interface MetadataSnapshotFlags {
  out: string | undefined;
  application: string | undefined;
  organization: string | undefined;
  /** The environment the file is about: a declared one's short or full name. */
  environment: string | undefined;
  /** A file holding what `meta verify --format json` printed. */
  checks: string | undefined;
  /** `header.build`: the sender's own identifier for the build. */
  build: string | undefined;
  commit: string | undefined;
  buildVersion: string | undefined;
  builtAt: string | undefined;
  /** `sources.repository`: the sender's own name for the repository. */
  repository: string | undefined;
  /** The top of the repository, where there is no `.git` to find it by. */
  repositoryRoot: string | undefined;
}

/** The flag table `parseMetadataSnapshotArgs` parses. Exported so the help text can be gated against it. */
export const METADATA_SNAPSHOT_OPTIONS = {
  out: { type: "string" },
  application: { type: "string" },
  organization: { type: "string" },
  environment: { type: "string" },
  checks: { type: "string" },
  build: { type: "string" },
  commit: { type: "string" },
  "build-version": { type: "string" },
  "built-at": { type: "string" },
  repository: { type: "string" },
  "repository-root": { type: "string" },
} as const;

/** The format's timestamp: UTC, ending in Z. */
const UTC_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

export function parseMetadataSnapshotArgs(argv: string[]): MetadataSnapshotFlags {
  const { values } = parseCommandArgs("metadata-snapshot", {
    args: argv,
    options: METADATA_SNAPSHOT_OPTIONS,
    strict: true,
    allowPositionals: false,
  });
  // An empty value is most often an unset shell variable. Falling back to the model, or
  // leaving the fact out, would hide that.
  for (const [flag, value] of Object.entries(values)) {
    if (typeof value === "string" && value.trim() === "") throw new Error(`--${flag} needs a value; it was empty`);
  }
  const builtAt = values["built-at"];
  if (builtAt !== undefined && (!UTC_TIMESTAMP.test(builtAt) || Number.isNaN(Date.parse(builtAt)))) {
    throw new Error(`invalid --built-at '${builtAt}'; expected a UTC time such as 2026-12-23T09:00:00Z`);
  }
  if (values.repository !== undefined) assertRepositoryName(values.repository);
  return {
    out: values.out,
    application: values.application,
    organization: values.organization,
    environment: values.environment,
    checks: values.checks,
    build: values.build,
    commit: values.commit,
    buildVersion: values["build-version"],
    builtAt,
    repository: values.repository,
    repositoryRoot: values["repository-root"],
  };
}

// ---------------------------------------------------------------------------
// schema flags (1.3.0 T3)
// ---------------------------------------------------------------------------

export interface SchemaFlags {
  /** postgres | sqlite | d1; undefined takes `migrate.dialect` from `.metaobjects/config.json`. */
  dialect: string | undefined;
  /** `ddl` (the default) or `json`, the neutral document in the snapshot format. */
  as: string;
  out: string | undefined;
}

/** The flag table `parseSchemaArgs` parses. Exported so the help text can be gated against it. */
export const SCHEMA_OPTIONS = {
  dialect: { type: "string" },
  as: { type: "string", default: "ddl" },
  out: { type: "string" },
} as const;

export const SCHEMA_OUTPUTS = ["ddl", "json"] as const;

export function parseSchemaArgs(argv: string[]): SchemaFlags {
  const { values } = parseCommandArgs("schema", {
    args: argv,
    options: SCHEMA_OPTIONS,
    strict: true,
    allowPositionals: false,
  });
  if (!(SCHEMA_OUTPUTS as readonly string[]).includes(values.as)) {
    throw new Error(`--as takes ${SCHEMA_OUTPUTS.join(" or ")}, not '${values.as}'`);
  }
  return { dialect: values.dialect, as: values.as, out: values.out };
}

// ---------------------------------------------------------------------------
// fmt flags (#304)
// ---------------------------------------------------------------------------

export interface FmtFlags {
  check: boolean;
  /** Optional explicit file list — narrows the run to these files (must be
   *  members of the project's resolved metadata sources). Empty = every file. */
  files: string[];
}

/** The flag table `parseFmtArgs` parses. Exported so the help text can be gated against it. */
export const FMT_OPTIONS = {
  check: { type: "boolean", default: false },
} as const;

export function parseFmtArgs(argv: string[]): FmtFlags {
  const { values, positionals } = parseCommandArgs("fmt", {
    args: argv,
    options: FMT_OPTIONS,
    strict: true,
    allowPositionals: true,
  });
  return {
    check: !!values.check,
    files: positionals,
  };
}

// ---------------------------------------------------------------------------
// validate flags
// ---------------------------------------------------------------------------

/** `meta validate <Object> [file] [--jsonl]`. */
export interface ValidateFlags {
  /** The object's name, short or full. */
  object: string;
  /** The file to read; undefined reads stdin. */
  file: string | undefined;
  /** One document per line. */
  jsonl: boolean;
  lax: boolean;
}

/** The flag table `parseValidateArgs` parses. Exported so the help text can be gated against it. */
export const VALIDATE_OPTIONS = {
  jsonl: { type: "boolean", default: false },
  lax: { type: "boolean", default: false },
} as const;

export function parseValidateArgs(argv: string[]): ValidateFlags {
  const { values, positionals } = parseCommandArgs("validate", {
    args: argv,
    options: VALIDATE_OPTIONS,
    strict: true,
    allowPositionals: true,
  });
  const [object, file, ...more] = positionals;
  if (object === undefined || object === "") {
    throw new Error("name the object to check against. Run: meta validate <Object> [file]");
  }
  if (more.length > 0) {
    throw new Error(`one file is read, or stdin when none is named; got ${[file, ...more].join(", ")}.`);
  }
  return { object, file: file === "-" ? undefined : file, jsonl: !!values.jsonl, lax: !!values.lax };
}

// ---------------------------------------------------------------------------
// shared DB-connection vocab (used by both verify --db and migrate)
// ---------------------------------------------------------------------------

const DIALECTS = ["sqlite", "postgres", "d1"] as const;
type Dialect = (typeof DIALECTS)[number];

/**
 * `--dialect` names a database whose schema `meta migrate` / `meta verify --db` OWN. MySQL is
 * a codegen + runtime dialect (`dialect: "mysql"` in metaobjects.config.ts) and is refused
 * here by name, so the message says what to do instead of only listing the others.
 */
function assertSchemaDialect(dialect: string | undefined): void {
  if (dialect === undefined || DIALECTS.includes(dialect as Dialect)) return;
  if (dialect === "mysql") {
    throw new Error(
      "invalid --dialect 'mysql': MetaObjects does not own a MySQL schema. " +
        `Write the DDL yourself; \`dialect: "mysql"\` in metaobjects.config.ts is for generated code. ` +
        "The fixed rows in `rows/` load on Postgres, SQLite and D1 only. " +
        `Schema dialects: ${DIALECTS.join(", ")}`,
    );
  }
  throw new Error(`invalid --dialect '${dialect}'; expected: ${DIALECTS.join(", ")}`);
}

/**
 * #192 — migration output-format adapters. Orthogonal to dialect: a Flyway shop
 * is still on postgres or sqlite. "default" is the homegrown
 * `<ts>-<slug>/up.sql` layout; "flyway" is the `V<N>__`/`U<N>__` envelope.
 */
export const MIGRATE_FORMATS = ["default", "flyway"] as const;
export type MigrateFormat = (typeof MIGRATE_FORMATS)[number];

/**
 * A `--migration-format` value, validated. One parser for `meta migrate` and `meta verify`,
 * so the two accept the same formats and refuse a bad one with the same message.
 *
 * The flag is --migration-format, not --format: `--format` is already a GLOBAL cli flag
 * selecting output rendering (toon|json|text), consumed in index.ts.
 */
function parseMigrationFormat(raw: string | undefined): MigrateFormat | undefined {
  if (raw !== undefined && !MIGRATE_FORMATS.includes(raw as MigrateFormat)) {
    throw new Error(`invalid --migration-format '${raw}'; expected: ${MIGRATE_FORMATS.join(", ")}`);
  }
  return raw as MigrateFormat | undefined;
}

// Exported (not just module-local) so allow-tokens-pinned.test.ts can pin it
// against sdk's AllowTokenEnum (config.json's static migrate.allow validator)
// — the two lists drifted silently before that test existed: sdk's enum was
// missing 5 of these 11 tokens, so a token that worked fine on the CLI was
// REJECTED when set in .metaobjects/config.json.
export const ALLOW_TOKENS = [
  "drop-column",
  "drop-table",
  "type-change",
  "drop-index",
  "drop-fk",
  // drop-check gates CHECK evolution (an evolved `field.enum @values` is a
  // drop+add pair); drop-view gates a REAL view removal (the diff's internal
  // drop/create recreate pair around a column change is not gated).
  "drop-check",
  "drop-view",
  // drop-view-cascade is STRICTLY ADDITIONAL to drop-view: it permits
  // `DROP VIEW ... CASCADE`, which destroys every dependent object — including
  // views and materialized views owned by OTHER applications, which this tool
  // neither manages nor can restore. `--allow drop-view` alone never cascades.
  "drop-view-cascade",
  // drop-column-read-by-view permits dropping a column that a live view this tool
  // does not own (`@unmanaged`, or outside the scoped schemas) still reads. The tool
  // never rewrites such a view, so without this `migrate` refuses at plan time.
  "drop-column-read-by-view",
  // adopt-view permits overwriting an existing view that carries no MetaObjects
  // fingerprint — i.e. taking ownership of a hand-written view, or of one created
  // before fingerprinting existed. Every environment upgrading from an older
  // toolchain needs this exactly once, to stamp its existing views.
  "adopt-view",
  "nullable-to-not-null",
  // drop-identity-default permits dropping a live Postgres auto-sequence
  // default (a legacy `serial`/`bigserial` PK's `nextval(...)`) when the
  // metadata declares no @generation at all — ambiguous between "never
  // declared it" and "deliberately removing auto-increment".
  "drop-identity-default",
  // drop-unmanaged permits dropping an object the COMMITTED SNAPSHOT never
  // contained — i.e. one this toolchain never managed, typically a table another
  // tool owns. Without it such a drop is refused at generation time, because the
  // migration it writes cannot replay against a database where that object never
  // existed (#313). Unlike its neighbours this one is enforced by `migrate` itself
  // rather than by `diff()`'s status pass; see AllowOptions.dropUnmanaged.
  "drop-unmanaged",
  // drop-comment permits clearing a live table or column comment the metadata does not
  // declare (`COMMENT ON … IS NULL`); without it `migrate` leaves the comment and says so.
  "drop-comment",
] as const;

/** The tokens that also take one full database name: `drop-column:public.customers.email`. */
const NAMED_ALLOW_TOKENS = { "drop-column": 3, "drop-table": 2 } as const;
type NamedAllowToken = keyof typeof NAMED_ALLOW_TOKENS;
type AllowToken = (typeof ALLOW_TOKENS)[number] | `${NamedAllowToken}:${string}`;

/** `drop-column:public.customers.email` checked and in full form (an absent schema is `public`). */
function parseNamedAllowToken(tok: string): AllowToken | undefined {
  const at = tok.indexOf(":");
  const kind = tok.slice(0, Math.max(at, 0));
  if (!Object.hasOwn(NAMED_ALLOW_TOKENS, kind)) return undefined;
  const named = kind as NamedAllowToken;
  const count = NAMED_ALLOW_TOKENS[named];
  const parts = tok.slice(at + 1).split(".");
  if (parts.length < count - 1 || parts.length > count || parts.some((p) => p === "")) {
    throw new Error(`invalid --allow token '${tok}'; expected ${named}:${count === 3 ? "schema.table.column" : "schema.table"}`);
  }
  if (parts.length === count - 1) parts.unshift(DEFAULT_DB_SCHEMA_POSTGRES);
  return `${named}:${parts.join(".")}`;
}

// ---------------------------------------------------------------------------
// verify flags
// ---------------------------------------------------------------------------

export interface VerifyFlags {
  /** Directory (relative to cwd) holding provider-resolved template text. */
  prompts: string | undefined;
  /**
   * Live DB connection URL; when present, enables the schema-drift gate. Supplied by
   * `--db`, or — with `--db-from-env` — by the `DATABASE_URL` environment variable, so
   * the address (with its password) stays out of the process list. Without
   * `--db-from-env` the environment is never read: a `meta verify` that was not asked
   * for a database does not check one just because `DATABASE_URL` is set.
   */
  db: string | undefined;
  /** Postgres scratch database for the drift comparison (see `MigrateFlags.shadowDb`). */
  shadowDb?: string | undefined;
  /** Optional dialect override (auto-detected from --db URL scheme otherwise). */
  dialect: Dialect | undefined;
  /** Destructive-change permissions; only affects how drift is described. */
  allow: AllowToken[];
  /** Skip the schema-drift gate even when --db is present. */
  skipSchema: boolean;
  /**
   * The migration file layout the project uses, spelled as `meta migrate` spells it and
   * resolved with the same precedence (flag > `.metaobjects/config.json` > default). Under
   * `flyway` the schema-drift gate leaves Flyway's own history table out of the comparison.
   */
  migrationFormat: MigrateFormat | undefined;
  /**
   * #225 — D1 binding name from wrangler.toml, spelled/documented the same way
   * `meta migrate --d1 <binding>` does. Gated on `--dialect d1` (D1 has no URL
   * connection, so it can't go through --db); optional disambiguator when
   * wrangler.toml declares more than one D1 binding.
   */
  d1: string | undefined;
  /** Target remote D1 instead of local (only meaningful with --dialect d1). */
  remote: boolean;
  // ADR-0021 D2 — explicit verify subverbs. Each selects one drift mode; any
  // combination may be passed and the exit code aggregates (non-zero on any
  // drift). The boolean flags record which modes were explicitly requested; the
  // command layer applies the bare-verify default (= --codegen --templates) when none are.
  /** Run the template/prompt {{field}}↔payload drift gate. */
  templates: boolean;
  /** Run the codegen-drift gate: is the GENERATED contribution of each file current? */
  codegen: boolean;
  /**
   * With `--codegen`: exit 3 when the model or the generated code is wrong, a model that does
   * not load or that a generator refuses included, so 1 and 2 are left to mean that the check could not run.
   */
  detailedExitcode: boolean;
  /**
   * With `--codegen`: fail the build on any hand edit inside a generated file for THIS run,
   * whatever `verify.handEdits` in `.metaobjects/config.json` says. Refused without
   * `--codegen`: it modifies that gate and would otherwise parse cleanly and do nothing.
   */
  forbidHandEdits: boolean;
  /**
   * With `--codegen`: list hand edits as a notice and exit 0 for THIS run, relaxing a
   * project's `verify.handEdits: "fail"`. Refused without `--codegen`, and refused beside
   * `--forbid-hand-edits`, which asks the opposite.
   */
  allowHandEdits: boolean;
  /**
   * ADR-0064 — `--codegen` renders and compares everything, even where a local run could
   * answer from the stored `meta gen` fingerprint. CI always does; this is for a local run.
   */
  full: boolean;
  /**
   * `--docs`, removed in 1.1.0 (ADR-0034 Amendment 9): `--codegen` checks documentation with
   * everything else the generator list declares. Still parsed, so the command can say where
   * it went (exit 2) rather than "unknown flag".
   */
  docs: boolean;
  /**
   * Replay the committed migration chain into an empty throwaway database and assert
   * it applies (#313). Needs no `--db`: the engine is local and disposable (PGlite
   * for postgres, a temp sqlite file), so the gate provisions nothing.
   */
  replay: boolean;
  /**
   * `--replay` plus: assert the replayed schema EQUALS the committed snapshot. A
   * separate subverb rather than a `--strict` modifier, because `--lax` below is a
   * different axis (ADR-0023 attribute strictness) and `--strict` beside it would
   * read as that flag's opposite rather than as a replay depth.
   */
  replaySnapshot: boolean;
  /**
   * Dependency drift (Task 15, FR-023) — re-resolve each declared dependency and
   * compare its installed artifact's hash against `.metaobjects/deps.lock.json`
   * (the same comparison `meta deps check` runs). Deliberately NEVER part of the
   * bare-verify default, unlike --templates: it needs the publisher reachable,
   * which CI may not have. It is still counted in `anyExplicit`, same as
   * --codegen/--docs, so a lone `verify --deps` does not ALSO run the template
   * gate.
   */
  deps: boolean;
  /**
   * Read the values already stored in every `field.uuid` column of the `--db` (or
   * `--dialect d1`) database and report those that are not canonical 8-4-4-4-12 uuids —
   * the values the 1.3 write check refuses. Read-only. When it is passed the connection
   * serves this check alone: the schema gate is not also selected by `--db`, because a
   * pre-upgrade scan must not fail on schema drift the upgrade itself is about to settle.
   */
  uuidValues: boolean;
  /** Whether ANY explicit subverb flag (--templates/--db/--codegen/--docs/--deps/--replay, --replay-snapshot, --uuid-values) was passed. */
  anyExplicit: boolean;
  /** Suppress the advisory anti-pattern (verify-as-teacher) pass. */
  noAntipatterns: boolean;
  /**
   * Suppress the advisory requirement AUTHORING lint — the second, prose-quality
   * section, never the gate above it. Its own findings argue that a noisy advisory
   * gets switched off wholesale, and a ledger mid-migration can print its capped
   * twenty lines on every run for weeks; a mute for the advisory half is what keeps
   * the half that CAN fail a build switched on. Same shape as --no-antipatterns.
   */
  noRequirementLint: boolean;
  /**
   * The requirement gate's strict switch (ADR-0057): report a live functional
   * requirement that nothing implements (`WARN_REQUIREMENT_NOTHING_IMPLEMENTS`) at
   * severity `error`, so it fails the build. The code is unchanged and no other
   * diagnostic moves. Off by default because a ledger authored ahead of its links is
   * the normal incremental state.
   *
   * Named for what it requires, not `--strict`: `--lax` below is a different axis
   * (ADR-0023 attribute strictness), and a `--strict` beside it would read as that
   * flag's opposite rather than as a requirement-gate setting — the same reason
   * `--replay-snapshot` above is a subverb and not a `--strict` modifier. It is not
   * an explicit subverb either: the requirement gate runs on every `verify`, so this
   * flag modifies a gate that is already selected.
   */
  requireImplementers: boolean;
  /** JUnit XML test-results files to match against live L4/L5 functional requirements. */
  requirementResults: string[];
  /** Raise WARN_REQUIREMENT_LIVE_NOT_VERIFIED to severity "error" (and fail with no results). */
  requireVerified: boolean;
  /**
   * Suppress the advisory overlay AUTHORING lint (FR-023 §11.1 item 4) — the
   * finding that an unflagged cross-file redeclaration works today only
   * because the parser's default merge rule reuses the existing node by
   * (type, resolutionKey); it silently becomes a NEW object the day the
   * target is renamed or removed upstream. Same shape as
   * --no-requirement-lint: mutes the advisory half only, never a gate (this
   * lint has no gate half at all — it can never fail the build).
   */
  noOverlayLint: boolean;
  /**
   * Suppress the advisory node-NAME authoring lint — whitespace in a node's
   * `name` (a trailing space copied from legacy XML loads clean on every port).
   * Advisory only, like its siblings: it has no gate half and can never fail
   * the build.
   */
  noNameLint: boolean;
  /**
   * Suppress the advisory deprecated-REFERENCE authoring lint (#305) — a node
   * depending (extends/@objectRef/@references/origin @from/@of/@via) on a
   * `deprecated` node. Advisory only, like its siblings: it has no gate half
   * and can never fail the build.
   */
  noDeprecationLint: boolean;
  /**
   * Suppress the advisory FIELD authoring lint — a reference identity whose
   * `@fields` names a field the object lacks, a field name declared twice in one
   * children list, a field that restates another without `extends`, and copies
   * whose lengths differ. Advisory only, like its siblings: it has no gate half
   * and can never fail the build.
   */
  noFieldLint: boolean;
  /**
   * ADR-0023 strict-attr load opt-OUT (#96). `verify` is strict-by-default — an
   * undeclared/typo'd own `@attr` fails verify (ERR_UNKNOWN_ATTR). `--lax`
   * restores the legacy open-attr load (today's behavior). Default false (strict).
   */
  lax: boolean;
  /**
   * How many advisory lines TEXT output prints per printed LIST before truncating
   * (`DEFAULT_ADVISORY_LIMIT`, or Infinity for `--limit all`). Never shared across
   * lists — one shared budget lets the biggest list push every other finding off the
   * end. It never applies to a structured payload, which carries everything.
   *
   * Per LIST, not per section, and the distinction is real rather than pedantic: the
   * anti-pattern tier prints TWO separately-headed lists (the hand-rolling findings and
   * the F52 missing-`baseUrl` findings) while being ONE section everywhere else — one
   * structured list keyed by `rule`, one `--no-antipatterns` muting both. So that
   * section's text output can reach a MULTIPLE of the cap. Deliberate: a project with 200
   * money-float sites would otherwise never see its `baseUrl` advisory, which is the one
   * that silently drops the API prefix from every generated hook, and starving the small
   * list is the worse failure. Pinned in advisory-structured-output.test.ts.
   */
  limit: number;
  /**
   * Report only the advisory findings beyond the committed baseline
   * (`.metaobjects/advisory-baseline.json`): what a pull request added. The rest are counted,
   * not listed. With no baseline every finding is new, and the run says so.
   */
  newOnly: boolean;
  /**
   * Write every advisory finding this run found to `.metaobjects/advisory-baseline.json`
   * (stable order; the file is left alone when its bytes would not change).
   */
  writeAdvisoryBaseline: boolean;
}

/** The flag table `parseVerifyArgs` parses. Exported so the help text can be gated against it. */
export const VERIFY_OPTIONS = {
  prompts: { type: "string" },
  db: { type: "string" },
  "db-from-env": { type: "boolean", default: false },
  "shadow-db": { type: "string" },
  dialect: { type: "string" },
  allow: { type: "string", multiple: true },
  "skip-schema": { type: "boolean", default: false },
  "migration-format": { type: "string" },
  templates: { type: "boolean", default: false },
  codegen: { type: "boolean", default: false },
  "forbid-hand-edits": { type: "boolean", default: false },
  "allow-hand-edits": { type: "boolean", default: false },
  "detailed-exitcode": { type: "boolean", default: false },
  full: { type: "boolean", default: false },
  // Removed in 1.1.0 (ADR-0034 Amendment 9). Still parsed, so `meta verify --docs` prints
  // where the check went instead of an unknown-flag error.
  docs: { type: "boolean", default: false },
  deps: { type: "boolean", default: false },
  "uuid-values": { type: "boolean", default: false },
  replay: { type: "boolean", default: false },
  "replay-snapshot": { type: "boolean", default: false },
  "no-antipatterns": { type: "boolean", default: false },
  "no-requirement-lint": { type: "boolean", default: false },
  "require-implementers": { type: "boolean", default: false },
  "requirement-results": { type: "string", multiple: true },
  "require-verified": { type: "boolean", default: false },
  "no-overlay-lint": { type: "boolean", default: false },
  "no-name-lint": { type: "boolean", default: false },
  "no-deprecation-lint": { type: "boolean", default: false },
  "no-field-lint": { type: "boolean", default: false },
  lax: { type: "boolean", default: false },
  "d1": { type: "string" },
  "remote": { type: "boolean", default: false },
  "limit": { type: "string" },
  "new-only": { type: "boolean", default: false },
  "write-advisory-baseline": { type: "boolean", default: false },
} as const;

/**
 * The `--allow` tokens for one invocation, from EVERY occurrence of the flag.
 *
 * `--allow` is comma-separated, and repeating it is the natural reading (it is what
 * `--server` does). It used to take the LAST occurrence only, so
 * `--allow drop-fk --allow drop-view` silently discarded `drop-fk` and then printed
 * "re-run with --allow drop-fk to apply" seven times — an instruction the user had just
 * followed. Both spellings, and any mixture of them, now mean the union.
 *
 * Duplicates collapse: asking for the same permission twice is one permission.
 */
function parseAllowTokens(raw: string | string[] | undefined): AllowToken[] {
  const occurrences = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
  const seen = new Set<string>();
  for (const occurrence of occurrences) {
    for (const tok of occurrence.split(",").map((t) => t.trim()).filter((t) => t.length > 0)) {
      const named = parseNamedAllowToken(tok);
      if (named !== undefined) {
        seen.add(named);
        continue;
      }
      if (!(ALLOW_TOKENS as readonly string[]).includes(tok)) {
        throw new Error(
          `invalid --allow token '${tok}'; expected one of: ${ALLOW_TOKENS.join(", ")}`,
        );
      }
      seen.add(tok);
    }
  }
  return [...seen] as AllowToken[];
}

export function parseVerifyArgs(argv: string[]): VerifyFlags {
  const { values } = parseCommandArgs("verify", {
    args: argv,
    options: VERIFY_OPTIONS,
    strict: true,
    allowPositionals: false,
  });

  const dialect = values.dialect as string | undefined;
  assertSchemaDialect(dialect);

  const allowTokens = parseAllowTokens(values.allow as string | string[] | undefined);

  const templates = !!values.templates;
  const codegen = !!values.codegen;
  const forbidHandEdits = !!values["forbid-hand-edits"];
  if (forbidHandEdits && !codegen) {
    throw new Error(
      "--forbid-hand-edits only applies to the codegen gate. Run: meta verify --codegen --forbid-hand-edits",
    );
  }
  const allowHandEdits = !!values["allow-hand-edits"];
  if (allowHandEdits && !codegen) {
    throw new Error(
      "--allow-hand-edits only applies to the codegen gate. Run: meta verify --codegen --allow-hand-edits",
    );
  }
  if (allowHandEdits && forbidHandEdits) {
    throw new Error("--allow-hand-edits and --forbid-hand-edits ask for opposite things; pass one of them.");
  }
  const detailedExitcode = !!values["detailed-exitcode"];
  if (detailedExitcode && !codegen) {
    throw new Error(
      "--detailed-exitcode only applies to the codegen gate. Run: meta verify --codegen --detailed-exitcode",
    );
  }
  const docs = !!values.docs;
  const deps = !!values.deps;
  const replay = !!values.replay;
  const replaySnapshot = !!values["replay-snapshot"];
  // The database address, resolved ONCE here, before anything reads it: `--db` when
  // given, else `DATABASE_URL` when `--db-from-env` asks for it. The `--uuid-values`
  // check below, `anyExplicit` and the `db` the command receives all use this one
  // value, so a plain `meta verify` never checks a database just because
  // `DATABASE_URL` is set. None of the refusals prints the address: a password in
  // `DATABASE_URL` must not reach the output, the shell history or a CI log.
  const explicitDb = values.db as string | undefined;
  const dbFromEnv = !!values["db-from-env"];
  if (dbFromEnv && explicitDb !== undefined) {
    throw new Error(
      "--db and --db-from-env ask for the database address from two places; pass one of them. Run: meta verify --db <url> (or meta verify --db-from-env)",
    );
  }
  if (dbFromEnv && dialect === "d1") {
    throw new Error(
      "--db-from-env does not apply to dialect 'd1' — wrangler.toml owns the connection. Run: meta verify --dialect d1 --d1 <binding>",
    );
  }
  let db = explicitDb;
  if (dbFromEnv) {
    const envUrl = process.env.DATABASE_URL;
    if (envUrl === undefined || envUrl === "") {
      throw new Error(
        "--db-from-env needs DATABASE_URL, which is unset or empty: set DATABASE_URL to the database address, or pass --db <url>. Run: meta verify --db-from-env",
      );
    }
    db = envUrl;
  }

  const uuidValues = !!values["uuid-values"];
  if (uuidValues && db === undefined && dialect !== "d1") {
    throw new Error(
      "--uuid-values reads a database: pass --db <url>, --db-from-env (DATABASE_URL), or --dialect d1 [--d1 <binding>] [--remote]. Run: meta verify --uuid-values --db <url>",
    );
  }
  // --db is itself an explicit subverb selector: passing a connection URL means
  // "run the schema-drift mode". So is `--dialect d1` (D1 has no --db connection
  // URL — see the `d1` field doc above). The replay flags are subverbs too, and
  // must be listed here or `meta verify --replay` would ALSO run the template gate
  // as the bare-verify default. --deps joins the same list for the same reason —
  // it must NOT also be part of that default (see the VerifyFlags doc on `deps`).
  const anyExplicit =
    templates || codegen || docs || deps || db !== undefined || dialect === "d1" || replay || replaySnapshot;

  return {
    prompts: values.prompts,
    db,
    ...(values["shadow-db"] !== undefined ? { shadowDb: values["shadow-db"] as string } : {}),
    dialect: dialect as Dialect | undefined,
    allow: allowTokens as AllowToken[],
    skipSchema: !!values["skip-schema"],
    migrationFormat: parseMigrationFormat(values["migration-format"] as string | undefined),
    templates,
    codegen,
    forbidHandEdits,
    allowHandEdits,
    detailedExitcode,
    full: !!values.full,
    docs,
    deps,
    uuidValues,
    replay,
    replaySnapshot,
    anyExplicit,
    noAntipatterns: !!values["no-antipatterns"],
    noRequirementLint: !!values["no-requirement-lint"],
    requireImplementers: !!values["require-implementers"],
    requirementResults: (values["requirement-results"] as string[] | undefined) ?? [],
    requireVerified: !!values["require-verified"],
    noOverlayLint: !!values["no-overlay-lint"],
    noNameLint: !!values["no-name-lint"],
    noDeprecationLint: !!values["no-deprecation-lint"],
    noFieldLint: !!values["no-field-lint"],
    lax: !!values.lax,
    d1: values.d1 as string | undefined,
    remote: !!values.remote,
    // Throws on a bad value; the command layer reports it and exits 2, exactly as
    // it does for --dialect and --allow above.
    limit: parseAdvisoryLimit(values.limit as string | undefined),
    newOnly: !!values["new-only"],
    writeAdvisoryBaseline: !!values["write-advisory-baseline"],
  };
}

// ---------------------------------------------------------------------------
// prompt-snapshot flags
// ---------------------------------------------------------------------------

export interface PromptSnapshotFlags {
  /** Compare against committed snapshots and fail on drift; never write. */
  check: boolean;
  /** Directory (relative to cwd) holding provider-resolved template text. */
  prompts: string | undefined;
}

/** The flag table `parsePromptSnapshotArgs` parses. Exported so the help text can be gated against it. */
export const PROMPT_SNAPSHOT_OPTIONS = {
  check: { type: "boolean", default: false },
  prompts: { type: "string" },
} as const;

export function parsePromptSnapshotArgs(argv: string[]): PromptSnapshotFlags {
  const { values } = parseCommandArgs("prompt-snapshot", {
    args: argv,
    options: PROMPT_SNAPSHOT_OPTIONS,
    strict: true,
    allowPositionals: false,
  });
  return {
    check: !!values.check,
    prompts: values.prompts,
  };
}

// ---------------------------------------------------------------------------
// migrate flags
// ---------------------------------------------------------------------------

const ON_AMBIGUOUS = ["abort", "rename", "drop-add"] as const;
type OnAmbiguous = (typeof ON_AMBIGUOUS)[number];

export interface MigrateFlags {
  db: string | undefined;
  dialect: Dialect | undefined;
  /** Output-format adapter (#192); undefined means "not specified on the CLI". */
  format: MigrateFormat | undefined;
  outDir: string | undefined;
  slug: string | undefined;
  allow: AllowToken[];
  onAmbiguous: OnAmbiguous | undefined;
  /** `--rename-table` / `--rename-column`: renames the author declares (see `DeclaredRename`). */
  renames: DeclaredRename[];
  dryRun: boolean;
  // D1-specific:
  d1Binding: string | undefined;
  remote: boolean;
  apply: boolean;
  /**
   * Roll back all applied migrations NEWER than this target (the target itself
   * is retained), running each migration's down.sql in reverse order. Mutually
   * exclusive with --apply. postgres/sqlite only (not d1).
   */
  rollback: string | undefined;
  yes: boolean;
  /** Use live-DB introspection instead of the committed snapshot (legacy/adoption). */
  fromDb: boolean;
  /** `--shadow-db <url>`: the Postgres scratch database the expected schema is applied to. */
  shadowDb?: string | undefined;
  /** `migrate baseline` subcommand: seed the snapshot, emit no migration. */
  baseline: boolean;
  /** `migrate apply-pending` subcommand: replay committed migration files, no diff. */
  applyPending: boolean;
  /** `migrate status` subcommand: read-only report of applied, pending, and ahead migrations. */
  status: boolean;
}

/** The flag table `parseMigrateArgs` parses. Exported so the help text can be gated against it. */
export const MIGRATE_OPTIONS = {
  "db": { type: "string" },
  "dialect": { type: "string" },
  "migration-format": { type: "string" },
  "out-dir": { type: "string" },
  "slug": { type: "string" },
  "allow": { type: "string", multiple: true },
  "on-ambiguous": { type: "string" },
  "rename-table": { type: "string", multiple: true },
  "rename-column": { type: "string", multiple: true },
  "dry-run": { type: "boolean", default: false },
  "from-db": { type: "boolean", default: false },
  "shadow-db": { type: "string" },
  "d1": { type: "string" },
  "remote": { type: "boolean", default: false },
  "apply": { type: "boolean", default: false },
  "rollback": { type: "string" },
  "yes": { type: "boolean", default: false },
} as const;

export function parseMigrateArgs(argv: string[]): MigrateFlags {
  const { values, positionals } = parseCommandArgs("migrate", {
    args: argv,
    options: MIGRATE_OPTIONS,
    strict: true,
    allowPositionals: true,
  });

  const baseline = positionals[0] === "baseline";
  const applyPending = positionals[0] === "apply-pending";
  const status = positionals[0] === "status";
  if (positionals.length > 0 && !baseline && !applyPending && !status) {
    throw new Error(`unknown migrate subcommand '${positionals[0]}'; expected 'baseline', 'apply-pending', 'status', or no subcommand`);
  }

  if (values.rollback !== undefined && values.apply === true) {
    throw new Error(`--rollback and --apply are mutually exclusive`);
  }

  const dialect = values.dialect as string | undefined;
  assertSchemaDialect(dialect);

  const format = parseMigrationFormat(values["migration-format"] as string | undefined);

  const onAmb = values["on-ambiguous"] as string | undefined;
  if (onAmb !== undefined && !ON_AMBIGUOUS.includes(onAmb as OnAmbiguous)) {
    throw new Error(`invalid --on-ambiguous '${onAmb}'; expected: ${ON_AMBIGUOUS.join(", ")}`);
  }

  const allowTokens = parseAllowTokens(values.allow as string | string[] | undefined);

  return {
    db: values.db as string | undefined,
    dialect: dialect as Dialect | undefined,
    format,
    outDir: values["out-dir"] as string | undefined,
    slug: values.slug as string | undefined,
    allow: allowTokens as AllowToken[],
    onAmbiguous: onAmb as OnAmbiguous | undefined,
    renames: [
      ...((values["rename-table"] as string[] | undefined) ?? []).map(parseTableRename),
      ...((values["rename-column"] as string[] | undefined) ?? []).map(parseColumnRename),
    ],
    dryRun: !!values["dry-run"],
    d1Binding: values.d1 as string | undefined,
    remote: !!values.remote,
    apply: !!values.apply,
    rollback: values.rollback as string | undefined,
    yes: !!values.yes,
    fromDb: !!values["from-db"],
    ...(values["shadow-db"] !== undefined ? { shadowDb: values["shadow-db"] as string } : {}),
    baseline,
    applyPending,
    status,
  };
}

/** `--rename-table [schema.]old_table=new_table` — database table names; the new name is bare (a rename never moves schemas). */
function parseTableRename(v: string): DeclaredRename {
  const { path, to } = splitRename(v, "--rename-table", "[schema.]old=new (database table names)", 1, 2);
  const from = path[path.length - 1]!;
  return path.length === 2 ? { kind: "table", schema: path[0]!, from, to } : { kind: "table", from, to };
}

/** `--rename-column [schema.]table.old_column=new_column` — database table and column names; `table` is the target database table name (the new database name when the table is renamed in the same run). */
function parseColumnRename(v: string): DeclaredRename {
  const { path, to } = splitRename(v, "--rename-column", "[schema.]table.old=new (database table and column names)", 2, 3);
  const [from, table] = [path[path.length - 1]!, path[path.length - 2]!];
  return path.length === 3
    ? { kind: "column", schema: path[0]!, table, from, to }
    : { kind: "column", table, from, to };
}

/**
 * Split `<path>=<new>` into the dotted path and the new name, refusing anything the
 * flag's grammar cannot hold — including a path of [minPath, maxPath] segments, so the
 * `invalid <flag>` message has the one construction site its callers also use.
 */
function splitRename(
  v: string, flag: string, shape: string, minPath: number, maxPath: number,
): { path: string[]; to: string } {
  const eq = v.indexOf("=");
  const path = eq < 0 ? [] : v.slice(0, eq).split(".");
  const to = eq < 0 ? "" : v.slice(eq + 1);
  if (to === "" || to.includes(".") || to.includes("=") || path.some((p) => p === "")
      || path.length < minPath || path.length > maxPath) {
    throw new Error(`invalid ${flag} '${v}'; expected ${shape}`);
  }
  return { path, to };
}

// ---------------------------------------------------------------------------
// eject flags — FR-040 §4.2(a)
// ---------------------------------------------------------------------------

export interface EjectFlags {
  /**
   * The generator names to eject, in the order given. Empty when only --list was given.
   *
   * MANY, not one: choosing a client tier means `form hooks grid`, and three separate
   * invocations produce three separate install lines for the same package. The
   * consolidated install set is the point of taking them together.
   */
  names: string[];
  list: boolean;
  /** Overwrite an already-ejected file; default false — eject never clobbers. */
  force: boolean;
  /**
   * `--undo`: take back owned copies that are the shipped reference. With no names, every
   * such copy; with names, those, and a copy that differs is refused unless `force`.
   */
  undo: boolean;
}

/** The flag table `parseEjectArgs` parses. Exported so the help text can be gated against it. */
export const EJECT_OPTIONS = {
  "list": { type: "boolean", default: false },
  "force": { type: "boolean", default: false },
  "undo": { type: "boolean", default: false },
} as const;

export function parseEjectArgs(argv: string[]): EjectFlags {
  const { values, positionals } = parseCommandArgs("eject", {
    args: argv,
    options: EJECT_OPTIONS,
    strict: true,
    allowPositionals: true,
  });

  // `Set.add` returns the SET, which is always truthy — so the tempting
  // `positionals.filter((n) => !seen.add(n))` never reports anything.
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const n of positionals) {
    if (seen.has(n)) duplicates.push(n);
    else seen.add(n);
  }
  if (duplicates.length > 0) {
    throw new Error(
      `meta eject: repeated generator name(s): ${[...new Set(duplicates)].join(", ")}`,
    );
  }

  return {
    names: positionals,
    list: !!values.list,
    force: !!values.force,
    undo: !!values.undo,
  };
}

// ---------------------------------------------------------------------------
// deps flags — FR-023 Phase 1a Task 14
// ---------------------------------------------------------------------------

/** `meta deps`'s subcommand. `sync` and `list` are this task's; `check` is
 *  parsed (so the grammar and its usage errors are stable now) but not yet
 *  implemented — Task 15 wires its behavior. */
export type DepsSubverb = "sync" | "check" | "list";

const DEPS_SUBVERBS: readonly DepsSubverb[] = ["sync", "check", "list"];

export interface DepsFlags {
  subverb: DepsSubverb;
  /** Dependency names to narrow to — `sync`'s `[<name>…]`. Empty means "all
   *  declared dependencies." Accepted (and ignored) by every subverb rather
   *  than rejected outright: the positional grammar is one shape for all
   *  three, and only `sync` gives the list meaning today. */
  names: string[];
  /** `sync` only: plan and report, write nothing. */
  dryRun: boolean;
}

/** The flag table `parseDepsArgs` parses. Exported so the help text can be
 *  gated against it. Deliberately carries no "format" key: `--format` is a
 *  GLOBAL flag `index.ts` strips from argv before any command's parser ever
 *  runs (see `MIGRATE_OPTIONS`'s "--migration-format, not --format" note
 *  above) — `meta deps` becomes format-aware by index.ts adding "deps" to
 *  `FORMAT_AWARE_COMMANDS` and passing the resolved `fmt` through, exactly as
 *  gen/verify/migrate do, not by re-declaring the flag here. */
export const DEPS_OPTIONS = {
  "dry-run": { type: "boolean", default: false },
} as const;

export function parseDepsArgs(argv: string[]): DepsFlags {
  const { values, positionals } = parseCommandArgs("deps", {
    args: argv,
    options: DEPS_OPTIONS,
    strict: true,
    allowPositionals: true,
  });

  const [subverbRaw, ...names] = positionals;
  if (subverbRaw === undefined) {
    throw new Error(
      "meta deps requires a subcommand: sync | check | list. Try `meta deps sync`.",
    );
  }
  if (!DEPS_SUBVERBS.includes(subverbRaw as DepsSubverb)) {
    throw new Error(
      `meta deps: unknown subcommand "${subverbRaw}"; expected one of: ${DEPS_SUBVERBS.join(", ")}.`,
    );
  }

  return {
    subverb: subverbRaw as DepsSubverb,
    names,
    dryRun: !!values["dry-run"],
  };
}
