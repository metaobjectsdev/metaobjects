// The single source of expected view descriptors. Walks every projection,
// extracts its ViewSpec, emits the CREATE VIEW DDL via the one canonical emitter
// (emitViewDdl), and returns the view BODY keyed by name — the shape migrate-ts's
// schema-diff/snapshot/drift pipeline expects on the EXPECTED side (it re-wraps the
// body in CREATE VIEW and the diff comparator strips any leading CREATE VIEW).
//
// migrate-ts stays dependency-pure: it never imports codegen-ts. Callers (the CLI,
// integration tests) compute views here and thread them into buildExpectedSchema /
// drift / snapshot as the `views` input. This is the ONE place view SQL is produced.

import { CodegenError } from "../errors.js";
import {
  type MetaData,
  MetaObject,
  type MetaRoot,
  type MetaSource,
  isMetaRoot,
  isReadOnlySource,
  OBJECT_REPORT_ATTR_FROM,
  refTarget,
  SOURCE_KIND_VIEW,
  TYPE_FIELD,
  TYPE_IDENTITY,
  TYPE_ORIGIN,
  resolveTableName,
  resolveTableSchema,
  physicalNamingOf,
} from "@metaobjectsdev/metadata";
import { isProjection, isWriteThrough } from "./projection-detector.js";
import { extractViewSpec, projectionViewSource, refNamedOwner } from "./extract-view-spec.js";
import { extractReportSpec } from "./extract-report-spec.js";
import { emitReportViewDdl } from "./report-ddl-emit.js";
import type { ReportViewSpec } from "./report-spec.js";
import type { ReportDialect } from "./time-sql.js";
import { isReport } from "../source-detect.js";
import { emitViewDdl } from "./view-ddl-emit.js";
import type { JoinNode, SelectColumn, ViewExprNode, ViewFilterClause, ViewSpec } from "./view-spec.js";
import type { ColumnNamingStrategy } from "../metaobjects-config.js";

/** Structurally matches migrate-ts's `ExpectedViewInput` (name + body sql + optional schema). */
export interface ExpectedView {
  name: string;
  schema?: string;
  sql: string;
  /**
   * `resolutionKey()` of the object that declared this view — the projection, or the
   * write-through entity hosting its own read view. migrate-ts records it as
   * PROVENANCE (never onto the view descriptor, never into the committed snapshot) so
   * a per-command `migrate.scope` can decide ownership on the declaring FQN rather
   * than on the physical view name, which no naming strategy can reverse.
   */
  fqn: string;
  /**
   * Physical tables this view reads (base + every joined table). The migrate-ts
   * diff uses this to recreate the view when one of its source tables undergoes a
   * column-altering change — postgres blocks ALTER on a column a view depends on,
   * so the view must be dropped before and recreated after.
   */
  dependsOn: string[];
  /**
   * The body is the author's `@sql`, verbatim. It may read tables `dependsOn` does not
   * list (ADR-0043), so migrate-ts does not replace it in place beside a table change.
   */
  opaque?: true;
}

export interface BuildProjectionViewsOptions {
  dialect: "postgres" | "sqlite" | "d1";
}

export function buildProjectionViews(
  root: MetaData,
  opts: BuildProjectionViewsOptions,
): ExpectedView[] {
  // isMetaRoot, not `instanceof`: under a split @metaobjectsdev/metadata tree the
  // class check rejects a perfectly good root, turning a working build into a throw.
  if (!isMetaRoot(root)) {
    throw new Error("buildProjectionViews: root must be a loaded MetaRoot.");
  }
  // D1 is SQLite at the SQL level.
  const dialect: "postgres" | "sqlite" = opts.dialect === "d1" ? "sqlite" : opts.dialect;
  // ADR-0058: the project's one column rule, from the loaded root.
  const columnNamingStrategy = physicalNamingOf(root).columns;

  // Keyed by resolutionKey() (FQN), NOT bare name — two packages may declare a
  // same-named entity, and the view-spec's join targets are FQN so they bind the exact
  // one (#244). Keying by bare name let a cross-package same-name entity overwrite the map.
  const joinTables: Record<string, string> = {};
  for (const obj of root.objects()) joinTables[obj.resolutionKey()] = resolveTableName(obj);
  const tableSchemas = tableSchemasOf(root);

  const out: ExpectedView[] = [];
  // A view-backed object.report satisfies isProjection (a read-only source, no writable one)
  // but is lowered by buildReportViews below, not here: name it out rather than rely on
  // viewIsDerived happening to drop it.
  for (const projection of root.objects().filter((o) => isProjection(o) && !isReport(o))) {
    // #208 §6 — classify DDL ownership BEFORE viewIsDerived (see classifyReadOnlySource),
    // so an escape-valve view carrying extends-bound identity/fields (pure shape / row
    // identity) is never mis-synthesized into a wrong base-table passthrough SELECT.
    const cls = classifyReadOnlySource(projection);
    if (cls.kind === "skip") continue;
    if (cls.kind === "sql") {
      emitSqlView(projection, cls.source, root, joinTables, out);
      continue;
    }
    // A plain-view projection with no extends anchor and no origin.* is a STANDALONE
    // read-model that hand-authors its own SQL — viewIsDerived returns false and we skip
    // it (feeding it to extractViewSpec throws "cannot derive the base entity", and the
    // CLI calls this unconditionally, so ONE such projection would abort `meta migrate`
    // for the whole model). Codegen already treats this shape as intended in
    // projection-decl.ts ("standalone views hand-author their SQL").
    if (!viewIsDerived(projection)) continue;
    emitViewFor(projection, root, joinTables, tableSchemas, dialect, columnNamingStrategy, out);
  }

  // #213 hole 2 — a write-through ENTITY (FR-024 §7 read-view: a writable table
  // source PLUS a non-primary read-only view source, with derived origin.* fields)
  // hosts its OWN view. Emit it through the SAME canonical emitter — "one emitter,
  // two hosts". `isWriteThrough` had zero call sites, so this replica view was never
  // generated or owned by migrate. Unlike a projection there is no extends anchor
  // and no viewIsDerived gate: the entity IS the base (extractViewSpec detects the
  // write-through host), and it always has a derived view to emit. Only a plain
  // `view` read source synthesizes CREATE VIEW DDL — a matview/proc/tableFunction
  // read source is hand-managed, exactly as for projections above.
  for (const entity of root.objects().filter(isWriteThrough)) {
    // #208 §6 — same DDL-ownership classification as the projection loop. Unlike a
    // projection there is no viewIsDerived gate: a write-through entity IS the base and
    // always has a derived view to emit (extractViewSpec detects the write-through host).
    const cls = classifyReadOnlySource(entity);
    if (cls.kind === "skip") continue;
    if (cls.kind === "sql") {
      emitSqlView(entity, cls.source, root, joinTables, out);
      continue;
    }
    emitViewFor(entity, root, joinTables, tableSchemas, dialect, columnNamingStrategy, out);
  }

  // FR-044 — the view of every view-backed object.report, appended AFTER the two loops
  // above so the views a report-free model returns keep their order.
  out.push(...buildReportViews(root, { dialect: opts.dialect }));
  return out;
}

/** Every object's declared `@schema`, keyed like `joinTables` (FQN); Postgres qualifies a relation with it when declared. */
function tableSchemasOf(root: MetaRoot): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const obj of root.objects()) out[obj.resolutionKey()] = resolveTableSchema(obj);
  return out;
}

export interface BuildReportViewsOptions {
  dialect: "postgres" | "sqlite" | "d1" | "mysql";
}

/**
 * The view of every view-backed `object.report` (contract Table A). Called by
 * buildProjectionViews; exported separately because MySQL is accepted here and nowhere
 * else (migrate does not target MySQL; the SQL ships through this function and a recipe).
 *
 * The Table A gate (classifySource, over the source `projectionViewSource` selects) runs
 * BEFORE extractReportSpec: a sourceless
 * report must never reach it, because projectionViewName falls back to `v_<name>` and
 * would invent a view nobody declared. A report whose `@from` has no table, or whose
 * `@via` chain does not resolve, throws out of extractReportSpec naming the report; that
 * propagates so `meta migrate` fails loudly instead of emitting a view over nothing.
 */
export function buildReportViews(root: MetaData, opts: BuildReportViewsOptions): ExpectedView[] {
  if (!isMetaRoot(root)) {
    throw new Error("buildReportViews: root must be a loaded MetaRoot.");
  }
  // D1 is SQLite at the SQL level.
  const dialect: ReportDialect = opts.dialect === "d1" ? "sqlite" : opts.dialect;
  // ADR-0058: the project's one column rule, from the loaded root.
  const columnNamingStrategy = physicalNamingOf(root).columns;
  const joinTables: Record<string, string> = {};
  for (const obj of root.objects()) joinTables[obj.resolutionKey()] = resolveTableName(obj);
  const tableSchemas = tableSchemasOf(root);

  const out: ExpectedView[] = [];
  for (const report of root.objects().filter(isReport)) {
    // Table A, decided by the SAME source the view is named by (`projectionViewName`) and
    // the runtime reads (`reportReadModel`): the own read-only source with role primary,
    // else the first own read-only source. Reports only: the projection and write-through
    // loops above keep classifying their FIRST own read-only source.
    const cls = classifySource(projectionViewSource(report));
    if (cls.kind === "skip") continue;
    if (cls.kind === "sql") {
      emitSqlView(report, cls.source, root, joinTables, out);
      continue;
    }
    const spec = extractReportSpec(report, root, { columnNamingStrategy });
    const baseTableName = joinTables[spec.joinTree.baseEntity];
    if (!baseTableName) {
      // extractReportSpec refuses a table-less @from first, so this is a defect, not an
      // authoring error; skipping would silently drop a view the report declares.
      throw new CodegenError(
        `report '${report.name}': no table name is known for its @from entity '${spec.joinTree.baseEntity}', ` +
          `so its view '${spec.viewName}' cannot be emitted.`,
      );
    }
    const schema = resolveTableSchema(report);
    out.push({
      name: spec.viewName,
      sql: emitReportViewDdl(spec, { dialect, baseTableName, joinTables, tableSchemas, bodyOnly: true }),
      dependsOn: reportDependsOn(spec, baseTableName, joinTables),
      fqn: report.resolutionKey(),
      ...(schema !== undefined ? { schema } : {}),
    });
  }
  return out;
}

/** The base table plus every joined table, deduped — the physical tables a report view reads. */
function reportDependsOn(
  spec: ReportViewSpec,
  baseTableName: string,
  joinTables: Readonly<Record<string, string>>,
): string[] {
  const tables = new Set<string>([baseTableName]);
  const walk = (node: JoinNode): void => {
    const t = joinTables[node.targetEntity];
    if (t) tables.add(t);
    for (const child of node.children) walk(child);
  };
  for (const j of spec.joinTree.joins) walk(j);
  return [...tables];
}

/**
 * #208 §6 — classify a host's read-only source by DDL OWNERSHIP, BEFORE any derivation
 * decision. Shared by the projection and write-through loops so the ownership rules can
 * never diverge between the two host kinds (the emit TAIL is already shared via emitViewFor).
 *
 *   - no read-only source, OR @unmanaged (external), OR a non-`view` read-only kind →
 *     "skip". The non-view read-only kinds are hand-managed and MUST NOT reach
 *     extractViewSpec:
 *       · storedProc / tableFunction (FR-015) are CALLABLES, base-less → extractViewSpec
 *         throws (and the CLI calls this unconditionally, so one proc crashed migrate);
 *       · materializedView has no CREATE-MATVIEW emit and is invisible to
 *         information_schema.views, so a "managed" matview re-proposes create every run;
 *       · @unmanaged: Flyway / a hand-migration owns the DDL (§7).
 *   - @sql read source → "sql": the author owns a verbatim body (emitSqlView).
 *   - a plain `view` read source → "derive": a tool-synthesized body (the caller applies
 *     its own viewIsDerived / standalone-read-model gate).
 *
 * ADR-0039: own — mirrors isProjection/viewName's own-source classification.
 */
type ReadOnlySourceClass =
  | { kind: "skip" }
  | { kind: "sql"; source: MetaSource }
  | { kind: "derive"; source: MetaSource };

function classifyReadOnlySource(host: MetaObject): ReadOnlySourceClass {
  return classifySource(host.ownChildren().find(isReadOnlySource));
}

/** The classification itself, for a source the caller has already selected. */
function classifySource(source: MetaSource | undefined): ReadOnlySourceClass {
  if (source === undefined) return { kind: "skip" };
  if (source.isUnmanaged) return { kind: "skip" }; // external — Flyway/hand-migration owns it
  if (source.sqlBody !== undefined) return { kind: "sql", source }; // author-supplied body
  if (source.effectiveKind !== SOURCE_KIND_VIEW) return { kind: "skip" }; // matview/proc/tableFunction
  return { kind: "derive", source };
}

/** Extract + emit one host's (projection or write-through entity) view body and
 *  push it onto `out`. The single tail shared by both walks in buildProjectionViews. */
function emitViewFor(
  host: MetaObject,
  root: MetaRoot,
  joinTables: Record<string, string>,
  tableSchemas: Readonly<Record<string, string | undefined>>,
  dialect: "postgres" | "sqlite",
  columnNamingStrategy: ColumnNamingStrategy,
  out: ExpectedView[],
): void {
  const spec = extractViewSpec(host, root, { columnNamingStrategy });
  const baseTableName = joinTables[spec.joinTree.baseEntity];
  if (!baseTableName) return; // unresolved base — skip (loader/codegen surface the error elsewhere)
  const body = emitViewDdl(spec, { dialect, baseTableName, joinTables, tableSchemas, bodyOnly: true });
  const schema = resolveTableSchema(host);
  const dependsOn = collectDependsOn(spec, baseTableName, joinTables);
  out.push({
    name: spec.viewName,
    sql: body,
    dependsOn,
    fqn: host.resolutionKey(),
    ...(schema !== undefined ? { schema } : {}),
  });
}

/**
 * #208 §7 — an `@sql` read source declares a hand-written view body. Push it VERBATIM
 * into the exact same `ExpectedView` pipeline the synthesized body rides — almost no
 * new machinery:
 *   - buildExpectedSchema Pass 4 fingerprints `v.sql` (hash of the body);
 *   - emit stamps the COMMENT marker; author re-indentation does not re-stamp;
 *   - a pre-existing unstamped view at this name → `replace-view` blocked pending
 *     `migrate --allow adopt-view` (the one-time adoption ceremony).
 * `dependsOn` is derived from the host's own writable table (a write-through host) plus
 * its extends-bound anchor entities (a projection, D7) — no `@dependsOn` attr.
 */
function emitSqlView(
  host: MetaObject,
  source: MetaSource,
  root: MetaRoot,
  joinTables: Record<string, string>,
  out: ExpectedView[],
): void {
  // D4 — v1 migrate lowering accepts @sql only on a plain @kind: view. matview / proc /
  // tableFunction need genuinely new introspection (pg_matviews, pg_get_functiondef,
  // COMMENT-on-matview, a REFRESH story) and stay hand-managed for now — an actionable
  // hard error, same tiering as SQLite's @schema rejection.
  if (source.effectiveKind !== SOURCE_KIND_VIEW) {
    throw new CodegenError(
      `@sql is not yet migrate-managed on @kind: "${source.effectiveKind}" ` +
        `(source of "${host.name}"). Mark the source @unmanaged, or track the ` +
        `matview/callable managed path as a follow-up (#208 D4).`,
    );
  }
  const schema = resolveTableSchema(host);
  const dependsOn = collectSqlDependsOn(host, root, joinTables);
  out.push({
    name: source.physicalName, // FR-016 four-step physical name
    sql: source.sqlBody!, // verbatim — never parsed, never re-wrapped
    dependsOn,
    opaque: true,
    fqn: host.resolutionKey(),
    ...(schema !== undefined ? { schema } : {}),
  });
}

/**
 * The physical tables an `@sql` view depends on. migrate-ts uses this to drop+recreate
 * the view around a column-altering change on a source table (Postgres blocks ALTER on a
 * column a view depends on). Three sources, no `@dependsOn` attr:
 *
 *   - A **write-through host** (a writable table source + an `@sql` read-view source)
 *     reads from its OWN table — its one certain dependency. It has NO extends anchors
 *     (an entity declares its own identity/fields), so without this its `@sql` view's
 *     dependsOn would be empty and a column ALTER on the host table would fail at apply.
 *   - A **projection** `@sql` view's dependencies are its extends-bound anchor tables
 *     (D7 — the `extends` bindings that anchor the read model's shape ARE the dependency
 *     declaration).
 *   - A **report** `@sql` view reads its `@from` entity's table (FR-044). A report has
 *     neither a writable table nor extends anchors, so without this its dependsOn would
 *     be empty and a column ALTER on the `@from` table would fail at apply.
 *
 * Deduped. (A table the opaque body JOINs but neither hosts nor anchors is NOT tracked —
 * the deferred `@dependsOn` escape, ADR-0043.)
 */
function collectSqlDependsOn(
  host: MetaObject,
  root: MetaRoot,
  joinTables: Readonly<Record<string, string>>,
): string[] {
  const tables = new Set<string>();
  // The write-through host's own writable table (keyed the way the diff keys descriptors).
  // An extending entity's table is the one it inherits (isWriteThrough resolves it).
  if (isWriteThrough(host)) {
    const t = joinTables[host.resolutionKey()];
    if (t !== undefined) tables.add(t);
  }
  // Extends-bound anchor tables (a projection's read-model base). ADR-0039: resolving — a
  // projection extending another projection inherits its anchors, and so its dependencies
  // (rc.21, U5 audit: an `@sql` extender with no anchor of its own had none).
  for (const child of host.children()) {
    if (child.type !== TYPE_IDENTITY && child.type !== TYPE_FIELD) continue;
    const owner = refNamedOwner(child, root);
    if (owner === undefined) continue;
    const t = joinTables[owner.resolutionKey()];
    if (t !== undefined) tables.add(t);
  }
  // A report's `@from` table (ADR-0059 R7: the entity the loader bound for @from).
  if (isReport(host)) {
    const from = refTarget(host, OBJECT_REPORT_ATTR_FROM);
    const t = from === undefined ? undefined : joinTables[from.resolutionKey()];
    if (t !== undefined) tables.add(t);
  }
  return [...tables];
}

/**
 * Is this projection's view DERIVED from the model — i.e. does migrate own its DDL?
 *
 * A derived view is synthesized from a BASE entity, and the base is anchored by an
 * `extends` binding on the projection's own identity or one of its own fields (that is
 * exactly what `baseEntityFor` resolves). So:
 *
 *   - ANCHORED (any own identity/field carries `extends`) → derived. Migrate generates
 *     and owns the view. If the anchor is ambiguous, extractViewSpec throws — correctly,
 *     that is a real authoring error.
 *
 *   - NOT anchored, but carries `origin.*` children → the author clearly MEANT a derived
 *     view (an origin says "this column comes from that entity's column") but gave it
 *     nothing to derive FROM. That is a malformed projection: fall through to
 *     extractViewSpec so it throws its actionable message ("declare an extends-bound
 *     identity to anchor the base"). Do NOT silently skip it.
 *
 *   - NOT anchored and NO origins → a STANDALONE read-model: it declares its own columns
 *     and says nothing about where they come from, so there is nothing to synthesize a
 *     body from. Its SQL is hand-authored. Codegen already treats this shape as
 *     legitimate and intended (projection-decl.ts generates its read model and notes
 *     "standalone views hand-author … their SQL") — the schema path simply never agreed,
 *     and threw, which aborted `meta migrate` for the WHOLE model.
 *
 * Trade-off, stated plainly: a hand-authored view is UNMANAGED, so `meta verify --db`
 * cannot drift-check it. That is the same bounded exception the docs already carve out
 * for custom SQL views and matviews — not a new hole. What changes is only that ONE
 * such view no longer blocks migration of every other entity in the tree.
 *
 * ADR-0039: resolving — a projection that extends another projection (G13) inherits its
 * anchors and its fields' origins, and its view is derived from them exactly as the base's is
 * (`extractViewSpec` reads the effective fields, and `baseEntityFor` falls back to the super's
 * anchor). Reading own children here dropped an extender that declares nothing but its own
 * source, silently (rc.21, U5). Each field's origin is still read from that field node's own
 * children: origin.* never inherits (ADR-0029), and an inherited field IS the parent's node.
 */
function viewIsDerived(projection: MetaObject): boolean {
  const effective = projection.children();
  const anchored = effective.some(
    (c) => (c.type === TYPE_IDENTITY || c.type === TYPE_FIELD) && c.superRef !== undefined,
  );
  if (anchored) return true;
  // Origins without an anchor = malformed, not standalone. Let extractViewSpec say so.
  return effective.some(
    // ADR-0039: own (category 4) — origin.* never inherits (ADR-0029).
    (f) => f.type === TYPE_FIELD && f.ownChildren().some((c) => c.type === TYPE_ORIGIN),
  );
}

/** The base table plus every joined table AND every origin.first child table, deduped —
 *  the physical tables the view reads. A `first` column is a correlated subquery, so its
 *  child table is NOT in the join tree (#195) yet the view still depends on it: if the
 *  child's columns change, the view must be dropped+recreated. Missing it would let a
 *  column-altering change on that table fail at apply. */
function collectDependsOn(
  spec: ViewSpec,
  baseTableName: string,
  joinTables: Readonly<Record<string, string>>,
): string[] {
  const tables = new Set<string>([baseTableName]);
  const walk = (node: JoinNode): void => {
    const t = joinTables[node.targetEntity];
    if (t) tables.add(t);
    for (const child of node.children) walk(child);
  };
  for (const j of spec.joinTree.joins) walk(j);
  // origin.first subqueries — a column's, and (rc.19 entity-derived, computed-over-joined) one
  // inlined in an expression or a filter — read their tables too.
  const first = (c: Extract<SelectColumn, { kind: "first" }>): void => {
    const t = joinTables[c.childEntity];
    if (t) tables.add(t);
    // first-multihop: every table the subquery joins along its @via.
    for (const j of c.innerJoins ?? []) {
      const jt = joinTables[j.entity];
      if (jt) tables.add(jt);
    }
    if (c.filter !== undefined) clause(c.filter);
  };
  const expr = (e: ViewExprNode): void => {
    switch (e.kind) {
      case "first": first(e.column); return;
      case "cmp": expr(e.left); expr(e.right); return;
      case "nullTest": case "not": expr(e.arg); return;
      case "logic": case "coalesce": case "fn": case "call": e.args.forEach(expr); return;
      case "cast": expr(e.arg); return;
      case "agg":
        if (e.column.kind === "aggregate" && e.column.filter !== undefined) clause(e.column.filter);
        if (e.column.kind === "predicateAgg") clause(e.column.pred);
        return;
      case "case":
        if (e.operand !== undefined) expr(e.operand);
        for (const w of e.whens) { expr(w.when); expr(w.then); }
        if (e.else !== undefined) expr(e.else);
        return;
      default: return;
    }
  };
  const clause = (f: ViewFilterClause): void => {
    if (f.kind === "and" || f.kind === "or") f.clauses.forEach(clause);
    else if (f.kind === "exprCmp") expr(f.expr);
  };
  for (const c of spec.selectSpec.columns) {
    if (c.kind === "first") first(c);
    else if (c.kind === "computed") expr(c.expr);
    else if (c.kind === "aggregate" && c.filter !== undefined) clause(c.filter);
    else if (c.kind === "predicateAgg") clause(c.pred);
  }
  if (spec.where !== undefined) clause(spec.where);
  // rc.21 part B (U15): a union reads every member's tables too.
  for (const m of spec.union?.members ?? []) {
    const t = joinTables[m.joinTree.baseEntity];
    for (const mt of collectDependsOn(m, t ?? baseTableName, joinTables)) tables.add(mt);
  }
  if (spec.where !== undefined) clause(spec.where);
  return [...tables];
}
