// src/snapshot/plan.ts
import type { MetaData } from "@metaobjectsdev/metadata";
import { buildExpectedSchema, buildExpectedSchemaWithProvenance } from "../expected-schema.js";
import { diff, type DiffArgs } from "../diff/index.js";
import { collectUnmanagedNames } from "../unmanaged.js";
import { carryForwardOutOfScope, scopeExpectedSchema, scopedDiffInputs, type ObjectScopePredicate } from "../scope.js";
import type { Dialect, DiffResult, SchemaSnapshot } from "../types.js";
import type { ExpectedViewInput, SchemaBuildSettings } from "../expected-schema.js";
import type { FkTargetViolation } from "../errors.js";

/** `conventions` and `skipRedundantChecks`: the project's schema settings, passed to the build. */
export interface PlanOfflineArgs extends Pick<DiffArgs, "allow" | "onAmbiguous" | "renames" | "ignoreTables">, SchemaBuildSettings {
  metadata: MetaData;
  dialect: Dialect;
  /** The stored reference snapshot (the "from" side). Use `{ tables: [], views: [] }` for a fresh project. */
  snapshot: SchemaSnapshot;
  /** Expected views (via codegen-ts `buildProjectionViews`) — threaded into buildExpectedSchema. */
  views?: readonly ExpectedViewInput[];
  /**
   * Per-command scope (`migrate.scope`): objects whose declaring FQN this predicate
   * rejects are governed by somebody else. They leave the expected side (so no
   * create/alter) AND the snapshot side (so no drop). Omit to govern everything
   * loaded (unchanged behavior).
   */
  inScope?: ObjectScopePredicate;
  /**
   * FR-023 — objects a DEPENDENCY owns. Imported metadata is loaded so this project's
   * own model can resolve against it and is governed by nobody here unless `inScope`
   * admits it, so such an object leaves BOTH sides of the diff and, unlike an
   * `inScope` exclusion, takes its database schema out of the run's scope with it
   * (migrate-ts `scope.ts` header). Omit for a project with no dependencies
   * (unchanged behavior).
   */
  imported?: ObjectScopePredicate;
}

export interface PlanOfflineResult {
  /** The change set to emit, from diffing metadata-expected against the snapshot. */
  diff: DiffResult;
  /**
   * The schema the migration brings us to — write this back as the new snapshot on
   * accept. Under a scope this is the governed schema PLUS the out-of-scope entries
   * the prior snapshot held: committing the narrowed schema would delete them, and a
   * later widening would then propose CREATE TABLE for a table that exists.
   */
  nextSnapshot: SchemaSnapshot;
  /**
   * The governed (narrowed) expected side — what the diff compared and what the
   * emitter renders against. Identical to `nextSnapshot` for an unscoped run; under
   * a scope it is deliberately the SMALLER of the two, since a run must emit DDL
   * only for what it governs.
   */
  expected: SchemaSnapshot;
  /** Qualified physical names excluded by `inScope` OR by `imported`; empty when
   *  neither was given. */
  outOfScope: readonly string[];
  /** The subset of `outOfScope` a dependency contributed (FR-023), so the CLI can say
   *  WHY those objects were excluded. `undefined` when no `imported` was given. */
  importedOutOfScope: readonly string[] | undefined;
  /** Foreign keys onto a non-unique target on a table this run does not govern: reported, not refused. */
  ungovernedFkTargetViolations?: readonly FkTargetViolation[];
  /** Foreign keys onto a non-unique target the run carries on past (SQLite, or `migrate.foreignKeyTargets: "warn"`). */
  unenforcedFkTargetViolations?: readonly FkTargetViolation[];
  /** Set with `unenforcedFkTargetViolations` when `migrate.foreignKeyTargets: "warn"` is the reason. */
  fkTargetsAllowed?: true;
}

/**
 * Plan a migration offline: build the expected schema from metadata and diff it
 * against the stored snapshot. No database. The caller emits `diff` and, on
 * accept, persists `nextSnapshot` via writeSnapshot.
 */
export async function planOffline(args: PlanOfflineArgs): Promise<PlanOfflineResult> {
  const built = buildExpectedSchemaWithProvenance(args.metadata, {
    dialect: args.dialect,
    ...(args.views !== undefined ? { views: args.views } : {}),
    conventions: args.conventions,
    skipRedundantChecks: args.skipRedundantChecks,
    foreignKeyIndexes: args.foreignKeyIndexes,
    foreignKeyTargets: args.foreignKeyTargets,
  });
  const scoped = scopeExpectedSchema(
    built,
    args.inScope,
    { prior: args.snapshot, ...(args.imported !== undefined ? { imported: args.imported } : {}) },
  );
  // The DIFF runs against the narrowed side; the SNAPSHOT keeps what this run
  // excluded. Committing the narrowed schema would delete every out-of-scope entry
  // the previous snapshot held, so removing or widening `migrate.scope` later would
  // propose CREATE TABLE for a table that exists and fail at apply. Byte-identical
  // for an unscoped run (`outOfScope` empty ⇒ the same object).
  const nextSnapshot = carryForwardOutOfScope(scoped.snapshot, args.snapshot, scoped.outOfScope);
  const result = await diff({
    // The three scoped-diff obligations as one value (see scope.ts's header). The
    // `unmanagedNames` merge matters as much on the OFFLINE path as anywhere: an
    // out-of-scope table already recorded in the snapshot must not be dropped just
    // because the scope excludes it, and neither must a declared-@unmanaged one a
    // `baseline --from-db` captured (#208 §7).
    ...scopedDiffInputs(scoped, collectUnmanagedNames(args.metadata)),
    provenance: built.provenance,
    ...(built.columnProvenance !== undefined ? { columnProvenance: built.columnProvenance } : {}),
    actual: args.snapshot,
    dialect: args.dialect,
    // #258 — migration generation refuses a primary-key MOVE (there is no primary-key
    // change kind to express it; it would otherwise silently drop the constraint). The
    // read-only verify/drift path does NOT set this, so `meta verify` still reports drift.
    refusePrimaryKeyChange: true,
    ...(args.allow ? { allow: args.allow } : {}),
    ...(args.onAmbiguous ? { onAmbiguous: args.onAmbiguous } : {}),
    ...(args.renames ? { renames: args.renames } : {}),
    ...(args.ignoreTables ? { ignoreTables: args.ignoreTables } : {}),
  });
  return {
    diff: result,
    nextSnapshot,
    expected: scoped.snapshot,
    outOfScope: scoped.outOfScope,
    importedOutOfScope: scoped.importedOutOfScope,
    ...(scoped.ungovernedFkTargetViolations !== undefined ? { ungovernedFkTargetViolations: scoped.ungovernedFkTargetViolations } : {}),
    ...(scoped.unenforcedFkTargetViolations !== undefined ? { unenforcedFkTargetViolations: scoped.unenforcedFkTargetViolations } : {}),
    ...(scoped.fkTargetsAllowed !== undefined ? { fkTargetsAllowed: true as const } : {}),
  };
}

/** Seed an initial reference snapshot from metadata (greenfield baseline). */
export function baselineFromMetadata(
  metadata: MetaData,
  dialect: Dialect,
  views?: readonly ExpectedViewInput[],
  settings?: SchemaBuildSettings,
): SchemaSnapshot {
  return buildExpectedSchema(metadata, {
    dialect,
    ...(views !== undefined ? { views } : {}),
    conventions: settings?.conventions,
    skipRedundantChecks: settings?.skipRedundantChecks,
    foreignKeyIndexes: settings?.foreignKeyIndexes,
    foreignKeyTargets: settings?.foreignKeyTargets,
  });
}
