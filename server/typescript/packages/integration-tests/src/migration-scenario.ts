// migration-scenario.ts — execute a MigrationScenario end-to-end against a
// fresh Postgres testcontainer. Mirrors the C# MigrationScenarioRunner.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { proveFile } from "@metaobjectsdev/conformance/proof";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  assertConnectedAsOwner,
  buildExpectedSchema,
  diff,
  emit,
  introspectPostgres,
  isMigrationOwnerError,
  migrationOwner,
  ownerConnectionUrl,
  postgresExprCanonProbe,
  type MigrationOwner,
} from "@metaobjectsdev/migrate-ts";
import { buildProjectionViews } from "@metaobjectsdev/codegen-ts";
import type { MetaRoot } from "@metaobjectsdev/metadata";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Pool } from "pg";

import { applyNearestNaming, loadMetadataDir } from "./load-metadata.ts";
import { canonicalJson, normalizeRow } from "./normalization.ts";
import { pgPoolCloser } from "./pg-pool-close.ts";
import { executeSql, queryRows } from "./postgres-sql.ts";
import type { MigrationScenario, MigrationSchemaSettings } from "./scenario.ts";

export async function runMigrationScenario(scenario: MigrationScenario, connectionUri: string): Promise<void> {
  if (scenario.provision === null) return runScenario(scenario, connectionUri);
  // Roles belong to the cluster, not to the scenario's database: on the shared CI sidecar
  // (METAOBJECTS_TEST_PG_URL) dropping the database leaves them behind, and the next scenario
  // that provisions the same role fails with "role already exists". Drop the ones this
  // scenario created, and only those.
  const before = await roleNames(connectionUri);
  try {
    await runScenario(scenario, connectionUri);
  } finally {
    await dropRolesCreatedSince(connectionUri, before, scenario.provision);
  }
}

async function runScenario(scenario: MigrationScenario, connectionUri: string): Promise<void> {
  // 0. The roles the model grants, created by the administrator (the provisioning step).
  if (scenario.provision !== null) await executeSql(connectionUri, scenario.provision);
  // 1. Bootstrap the starting schema, if any.
  if (scenario.seedMetadataDir) {
    const seedSql = await buildFullCreate(scenario.seedMetadataDir, scenario.seedSchemaSettings);
    await executeSql(connectionUri, seedSql);
  }
  // 2. Seed data.
  if (scenario.seedData && scenario.seedData.trim().length > 0)
    await executeSql(connectionUri, scenario.seedData);

  // 3. Run the incremental migration against the target.
  const targetRoot = await loadTargetMetadata(scenario);
  // The cross-port corpus is authored with field names = column names verbatim
  // (it mirrors the C# adopter's EF schema), so it declares `"naming": { "columns":
  // "literal" }` in its .metaobjects/config.json (ADR-0058), which the load applied;
  // without it `programId` would become `program_id` and the bootstrap up-SQL assertion
  // for `weeks_programId_fk` would never match.
  const expected = buildExpectedSchema(targetRoot, {
    ...scenario.schemaSettings,
    views: buildProjectionViews(targetRoot, { dialect: "postgres" }),
  });

  // Who the migration runs as: the administrator, or, with `connect-as`, the login the model's
  // owner rule gives it (round 2 design slice 6, part 2) — the address `meta migrate` connects to.
  const run = runAs(scenario, targetRoot, connectionUri);
  assertRefused(scenario, run.refused);
  if (run.refused !== undefined) {
    proveFile(scenario.sourcePath);
    return;
  }

  const pool = new Pool({ connectionString: run.uri });
  const kysely = new Kysely<Record<string, unknown>>({
    dialect: new PostgresDialect({ pool }),
  });
  const closePool = pgPoolCloser(pool, () => kysely.destroy());
  try {
    if (run.owner !== undefined) await assertConnectedAsOwner(kysely, run.owner);
    await assertSessionUser(scenario, kysely);
    const actual = await introspectPostgres(kysely);
    // `dialect` is not optional in practice — the CLI always passes it, and real diff
    // behavior hangs off it. Omitting it here silently ran a DIFFERENT pipeline than
    // production: CHECK constraints were never diffed, and views fell back to comparing
    // body TEXT against Postgres's deparsed output (which can never match), so every
    // view reported as changed on every run.
    const result = await diff({
      expected, actual, dialect: "postgres",
      // As the CLI does: Postgres re-spells a default's expression, and answers how.
      exprCanonProbe: postgresExprCanonProbe(kysely),
    });

    const emittable = result.changes.filter((c) => c.status.state !== "blocked");
    const emitted = emittable.length === 0
      ? { up: "", down: "" }
      : emit(emittable, { dialect: "postgres" });

    // 4. Assertions.
    assertBlocked(scenario, result.blocked);
    assertUpContains(scenario, emitted.up);
    assertUpEmpty(scenario, emitted.up);

    // 5. Apply + post-query.
    if (
      scenario.expect.applyUpThenQuery &&
      result.blocked.length === 0 &&
      emitted.up.trim().length > 0
    ) {
      await executeSql(run.uri, emitted.up);
      const actualRows = await queryRows(connectionUri, scenario.expect.applyUpThenQuery.sql);
      assertRows(scenario.sourcePath, "apply-up-then-query", scenario.expect.applyUpThenQuery.rows, actualRows);
    }
  } finally {
    await closePool();
  }
  proveFile(scenario.sourcePath);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function roleNames(connectionUri: string): Promise<Set<string>> {
  const rows = await queryRows(connectionUri, `SELECT "rolname" FROM "pg_roles"`);
  return new Set(rows.map((r) => String(r["rolname"])));
}

/** Drop only roles created since `before` whose name appears in `provision`, so concurrent tests on the shared CI server keep theirs. */
export async function dropRolesCreatedSince(connectionUri: string, before: Set<string>, provision: string): Promise<void> {
  const created = [...(await roleNames(connectionUri))].filter((r) => !before.has(r) && provision.includes(r));
  if (created.length === 0) return;
  const names = created.map((r) => `"${r.replace(/"/g, '""')}"`).join(", ");
  await executeSql(
    connectionUri,
    `REASSIGN OWNED BY ${names} TO CURRENT_USER; DROP OWNED BY ${names}; DROP ROLE ${names};`,
  );
}

interface RunAs {
  readonly uri: string;
  readonly owner?: MigrationOwner;
  /** The refusal's code, when the run was refused before it connected. */
  readonly refused?: string;
}

/** The address the migration connects to, as `meta migrate` resolves it. */
function runAs(s: MigrationScenario, root: MetaRoot, adminUri: string): RunAs {
  if (s.connectAs === null) return { uri: adminUri };
  const owner = migrationOwner(root);
  const u = new URL(adminUri);
  u.username = "";
  u.password = "";
  if (s.connectAs !== "owner") {
    u.username = s.connectAs;
    const password = s.env[`${s.connectAs.toUpperCase()}_PASSWORD`];
    if (password !== undefined) u.password = encodeURIComponent(password);
  }
  if (owner === undefined) {
    if (s.connectAs === "owner") throw new Error(`${s.sourcePath}: connect-as owner, and the target model names no owner`);
    return { uri: u.toString() };
  }
  try {
    return { uri: ownerConnectionUrl(u.toString(), owner, s.env), owner };
  } catch (err) {
    if (isMigrationOwnerError(err)) return { uri: "", refused: err.code };
    throw err;
  }
}

function assertRefused(s: MigrationScenario, refused: string | undefined): void {
  if (s.expect.refused === (refused ?? null)) return;
  throw new Error(
    s.expect.refused === null
      ? `${s.sourcePath}: the run was refused (${refused}); expected it to run`
      : `${s.sourcePath}: expected the run to be refused with ${s.expect.refused}; got ${refused ?? "no refusal"}`,
  );
}

async function assertSessionUser(s: MigrationScenario, db: Kysely<Record<string, unknown>>): Promise<void> {
  if (s.expect.sessionUser === null) return;
  const r = await sql<{ login: string }>`SELECT session_user AS login`.execute(db);
  const login = r.rows[0]?.login;
  if (login !== s.expect.sessionUser)
    throw new Error(`${s.sourcePath}: expected the migration to run as '${s.expect.sessionUser}'; it ran as '${login}'`);
}

async function buildFullCreate(metadataDir: string, settings: MigrationSchemaSettings): Promise<string> {
  const root = await loadMetadataDir(metadataDir);
  const expected = buildExpectedSchema(root, {
    ...settings,
    views: buildProjectionViews(root, { dialect: "postgres" }),
  });
  const result = await diff({ expected, actual: { tables: [], views: [] } });
  return emit(result.changes, { dialect: "postgres" }).up;
}

async function loadTargetMetadata(s: MigrationScenario): Promise<MetaRoot> {
  if (s.targetMetadataDir) return loadMetadataDir(s.targetMetadataDir);
  if (s.targetMetadataInline !== null) {
    const tmp = mkdtempSync(join(tmpdir(), "metaobjects-scenario-"));
    mkdirSync(tmp, { recursive: true });
    writeFileSync(join(tmp, "meta.json"), s.targetMetadataInline);
    return applyNearestNaming(await loadMetadataDir(tmp), dirname(s.sourcePath));
  }
  throw new Error(`${s.sourcePath}: missing target-metadata / target-metadata-inline`);
}

// ---------------------------------------------------------------------------
// Assertions
// ---------------------------------------------------------------------------

function assertBlocked(s: MigrationScenario, actualBlocked: ReadonlyArray<unknown>): void {
  if (s.expect.blocked.length === 0) {
    if (actualBlocked.length > 0)
      throw new Error(
        `${s.sourcePath}: expected no blocked changes; got ${actualBlocked.length}: ${JSON.stringify(actualBlocked)}`,
      );
    return;
  }
  const formatted = actualBlocked.map(formatBlockedChange);
  for (const want of s.expect.blocked) {
    const hit = formatted.some((b) => b.startsWith(want.kind) && b.includes(want.reasonContains));
    if (!hit)
      throw new Error(
        `${s.sourcePath}: expected blocked '${want.kind}' with reason containing '${want.reasonContains}'; got: ${formatted.join(
          "; ",
        )}`,
      );
  }
}

function formatBlockedChange(c: unknown): string {
  const obj = c as { kind?: string; status?: { blockedReason?: string } };
  // TS change kinds are kebab-case ("drop-table"); the C# format uses PascalCase
  // ("DropTable"). Normalize to PascalCase for the cross-port-shared "kind"
  // assertion vocabulary so both runners agree on what `kind: DropTable` means.
  const kebab = obj.kind ?? "?";
  const pascal = kebab.split("-").map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join("");
  return `${pascal}: ${obj.status?.blockedReason ?? ""}`;
}

function assertUpContains(s: MigrationScenario, up: string): void {
  for (const needle of s.expect.upContains) {
    if (!up.includes(needle))
      throw new Error(`${s.sourcePath}: up SQL did not contain '${needle}'.\n--- up SQL ---\n${up}`);
  }
}

function assertUpEmpty(s: MigrationScenario, up: string): void {
  if (s.expect.upEmpty !== true) return;
  if (up.trim().length > 0)
    throw new Error(`${s.sourcePath}: expected up-empty: true but got non-empty SQL:\n${up}`);
}

function assertRows(
  scenarioPath: string,
  queryName: string,
  expected: ReadonlyArray<Record<string, unknown>>,
  actual: ReadonlyArray<Record<string, unknown>>,
): void {
  const expectedJson = canonicalJson(expected.map(normalizeRow));
  const actualJson = canonicalJson(actual.map(normalizeRow));
  if (expectedJson !== actualJson)
    throw new Error(
      `${scenarioPath} / ${queryName}: row mismatch\n  expected: ${expectedJson}\n  actual:   ${actualJson}`,
    );
}
