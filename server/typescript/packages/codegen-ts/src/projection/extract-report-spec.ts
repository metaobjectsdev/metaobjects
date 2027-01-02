// FR-044 Plan 2 — lower an `object.report` plus its shape to a dialect-neutral
// ReportViewSpec (contract Table F). Dimension joins reuse the projection walk
// (`walkViaPath` / `pathsToJoins`), so hop resolution, ambiguity errors and the
// LEFT OUTER join are one implementation. The renderer (report-ddl-emit) turns the spec to SQL.

import { CodegenError } from "../errors.js";
import {
  AGG_SUM,
  FIELD_SUBTYPE_BOOLEAN,
  FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_DECIMAL,
  FIELD_SUBTYPE_DOUBLE,
  FIELD_SUBTYPE_FLOAT,
  FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG,
  MEASURE_SUBTYPE_AGGREGATE,
  TYPE_MEASURE,
  type DerivedExprNode,
  measureDerivedSubType,
  resolveDimensionOf,
  reportShape,
  reportSpine,
  reportSpineHops,
  type MetaField,
  type MetaMeasure,
  type MetaObject,
  type MetaRoot,
  type ReportField,
  REPORTING_ATTR_VIA,
  OBJECT_REPORT_ATTR_SPINE,
} from "@metaobjectsdev/metadata";
import { columnNameFromField } from "../naming.js";
import { hasWritableRdbSource } from "../source-detect.js";
import { isTphSubtype, tphDiscriminatorBase, tphDiscriminatorPin } from "../tph.js";
import {
  joinStepKey,
  packageOf,
  pathsToJoins,
  projectionViewName,
  sourceColumnNameFor,
  shortAliasFor,
  walkViaPath,
  type ExtractContext,
  type Path,
} from "./extract-view-spec.js";
import {
  authoredText,
  reportColumnName,
  ratioOperand,
  resolveAggregate,
  resolveDimensionViaPath,
  viaHopError,
} from "./report-resolve.js";
import type { ReportAggregate, ReportColumn, ReportDerivedTerm, ReportViewSpec } from "./report-spec.js";
import { declared, reportScope, temporalOf } from "./report-sql.js";
import type { JoinNode } from "./view-spec.js";

// `temporalOf` lives with the other report SQL helpers; this module keeps exporting it.
export { temporalOf };

const INTEGRAL_SUM: ReadonlySet<string> = new Set([FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_CURRENCY]);
const FLOATING_SUM: ReadonlySet<string> = new Set([FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT]);
/** Table D: a measure whose derived subtype is one of these reads a REAL `@default` on SQLite. */
const REAL_SUBTYPES: ReadonlySet<string> = new Set([FIELD_SUBTYPE_DECIMAL, FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT]);

function castFor(agg: string, of: MetaField | undefined): ReportAggregate["cast"] {
  if (agg !== AGG_SUM || of === undefined) return undefined;
  if (INTEGRAL_SUM.has(of.subType)) return "bigint";
  if (FLOATING_SUM.has(of.subType)) return "double";
  return undefined;
}

/** One aggregate (Table C) for a `measure.aggregate` on `from`. */
function aggregateOf(
  measure: MetaMeasure,
  report: MetaObject,
  from: MetaObject,
  baseAlias: string,
  root: MetaRoot,
  ctx: ExtractContext,
): ReportAggregate {
  const where = `report '${report.name}' measure '${measure.name}'`;
  const { agg, distinct, fields, columns, condition } = resolveAggregate(measure, from, root, baseAlias, ctx, where);
  const cast = castFor(agg, fields[0]);
  // Table D: `@default` is read through the measure itself, so a ratio operand that the report
  // does not list still carries its own.
  const value = measure.defaultValue();
  const derived = value === undefined ? undefined : measureDerivedSubType(measure, from, root);
  const defaultValue =
    value === undefined || derived === undefined
      ? undefined
      : derived === FIELD_SUBTYPE_BOOLEAN
        ? { value, real: false, boolean: true as const }
        : { value, real: REAL_SUBTYPES.has(derived) };
  return {
    agg,
    distinct,
    refs: columns.map((c) => `${baseAlias}.${c}`),
    ...(condition !== undefined ? { filter: condition } : {}),
    ...(cast !== undefined ? { cast } : {}),
    ...(defaultValue !== undefined ? { defaultValue } : {}),
  };
}

/** The join alias a dimension's path ends on: walk the deduplicated tree by joinStepKey. */
function aliasAtEndOf(path: Path, joins: readonly JoinNode[]): string {
  let level = joins;
  let alias = "";
  for (const step of path) {
    const key = joinStepKey(step);
    const node = level.find((j) => joinStepKey(j) === key);
    if (node === undefined) throw new Error(`report join tree lost the hop '${step.relationship}'.`);
    alias = node.alias;
    level = node.children;
  }
  return alias;
}

/** The object a join step lands on, by the resolution key the walk recorded. */
function stepTarget(step: Path[number], root: MetaRoot): MetaObject | undefined {
  return root.objects().find((o) => o.resolutionKey() === step.targetEntity);
}

/**
 * Table D: a report's `@spine`, walked from `@from` as a dimension's `@via` is, and required
 * whole. Every entity on the chain contributes rows through its own table, so one with no table
 * (abstract, or no writable source.rdb) or a TPH subtype (it shares its base's table with every
 * other subtype) is refused, naming the report, the spine and the entity.
 */
function spinePathOf(
  report: MetaObject,
  hops: readonly string[],
  from: MetaObject,
  root: MetaRoot,
  ctx: ExtractContext,
): Path {
  // Refusals quote @spine as the author wrote it (ADR-0059).
  const spine = authoredText(report, OBJECT_REPORT_ATTR_SPINE) ?? reportSpine(report) ?? "";
  const where = `report '${report.name}':`;
  const path = walkViaPath([from.name, ...hops].join("."), root, packageOf(from), ctx);
  if (path.length !== hops.length) {
    const last = path[path.length - 1];
    const at = last === undefined ? from : stepTarget(last, root);
    throw viaHopError(where, "@spine", spine, hops[path.length]!, at ?? from, root);
  }
  for (const step of path) {
    const entity = stepTarget(step, root);
    if (entity === undefined) {
      // The walk resolved this hop, so it should be in the root. Skipping it would skip the no-table
      // and TPH refusals below for that entity, so fail closed instead.
      throw new CodegenError(
        `${where} @spine '${spine}' reaches '${step.targetEntity}', which is not an entity in the model, so ` +
          `its table cannot be checked. Fix the @spine path or declare the entity.`,
      );
    }
    const head = `${where} @spine '${spine}' reaches '${entity.name}'`;
    if (entity.isAbstract || !hasWritableRdbSource(entity)) {
      throw new CodegenError(
        `${head}, which has no table (it is abstract or declares no writable source.rdb), so its rows cannot ` +
          `be the report's rows. Give '${entity.name}' a source, or end @spine at an entity that has one.`,
      );
    }
    if (isTphSubtype(entity)) {
      throw new CodegenError(
        `${head}, a TPH subtype: it shares the table of '${tphDiscriminatorBase(entity)?.name ?? ""}' with every ` +
          `other subtype, so the report would have a row for each row of all of them. End @spine at an entity ` +
          `with a table of its own.`,
      );
    }
  }
  return path;
}

export function extractReportSpec(report: MetaObject, root: MetaRoot, ctx: ExtractContext): ReportViewSpec {
  const shape = reportShape(report, root);
  const from = shape.from;
  // A view over a table that does not exist: refuse, naming both, rather than emit SQL that fails at apply.
  if (from.isAbstract || !hasWritableRdbSource(from)) {
    throw new CodegenError(
      `report '${report.name}': @from '${from.name}' has no table (it is abstract or declares no writable ` +
        `source.rdb), so no view can be derived. Give '${from.name}' a source, or remove the report's source.`,
    );
  }
  // A TPH subtype has no table of its own: its rows sit in the discriminator base's table beside
  // every other subtype's. A derived view has no discriminator predicate, so it would aggregate
  // all of them and report wrong numbers with nothing failing. Refuse, and say how to scope it.
  if (isTphSubtype(from)) {
    const base = tphDiscriminatorBase(from);
    const pin = tphDiscriminatorPin(from);
    throw new CodegenError(
      `report '${report.name}': @from '${from.name}' is a TPH subtype: it shares the table of ` +
        `'${base?.name ?? ""}' with every other subtype, so a view derived from it would aggregate all of ` +
        `their rows. Declare the report @from '${base?.name ?? ""}' with an @filter on the discriminator ` +
        `field '${pin?.fieldName ?? ""}' (for example { ${JSON.stringify(pin?.fieldName ?? "")}: ` +
        `${JSON.stringify(pin?.value ?? "")} }).`,
    );
  }
  const used = new Set<string>();
  const baseAlias = shortAliasFor(from.name, used);

  // Table D: the @spine's own path. Walked before any dimension, so a broken spine is reported
  // as the spine's error rather than as the first dimension that crosses it.
  const spineHops = reportSpineHops(report, from, root);
  const spinePath = spineHops === undefined ? undefined : spinePathOf(report, spineHops, from, root, ctx);
  // Rule R9, which the loader enforces: under @spine every listed dimension is reached through it.
  // A tree built past the loader is refused here rather than given a join the view cannot place.
  const notThroughSpine = (where: string, why: string): Error =>
    new CodegenError(`${where} is not reached through @spine '${authoredText(report, OBJECT_REPORT_ATTR_SPINE) ?? reportSpine(report) ?? ""}': ${why}.`);

  // One path per LISTED dimension that has @via (Table F); an unlisted dimension adds no join.
  const pathOf = new Map<ReportField, Path>();
  for (const f of shape.fields) {
    const dim = f.dimension;
    const via = dim?.via();
    const where = `report '${report.name}': dimension '${f.name}'`;
    if (dim !== undefined && via === undefined && spineHops !== undefined) {
      throw notThroughSpine(where, `it has no @via, so it reads @from '${from.name}', which a spine row with no facts lacks`);
    }
    if (dim === undefined || via === undefined) continue;
    const throughSpine = (hops: readonly string[]): void => {
      if (spineHops !== undefined && !spineHops.every((h, i) => hops[i] === h)) {
        throw notThroughSpine(
          where,
          `its @via '${authoredText(dim, REPORTING_ATTR_VIA) ?? via}' does not begin with the spine's hops, so the view has no join to place it on`,
        );
      }
    };
    pathOf.set(f, resolveDimensionViaPath(dim, from, root, ctx, where, throughSpine));
  }
  // Under @spine its path goes in FIRST, so it is the first (and, by R9, the only) child at every
  // level of the trie down to the spine entity. Every dimension path begins with it, so inserting
  // it first creates no node and assigns no alias that the first dimension path would not have:
  // the aliases are exactly those of the same report without @spine, and no measure reference
  // moves. The emitter still checks the chain is single (spineFrom) rather than trust the order.
  const dimensionPaths = [...pathOf.values()];
  const tree = pathsToJoins(spinePath === undefined ? dimensionPaths : [spinePath, ...dimensionPaths], used);
  // Every join is LEFT OUTER, with or without @spine.
  const joins = tree;

  // R13: a derived measure reads a listed attribute dimension through the column the view groups by.
  const dimensionRefs = new Map<string, string>();
  const columns = shape.fields.map((f): ReportColumn => {
    const dbColAlias = columnNameFromField(f.name, ctx.columnNamingStrategy);
    if (f.tenantOwner === "added" && f.typeSource !== undefined) {
      // The tenant's own column of the row entity (ADR-0072): @from, or the entity @spine ends at.
      const alias = spinePath === undefined ? baseAlias : aliasAtEndOf(spinePath, joins);
      return { kind: "dimension", fieldName: f.name, dbColAlias, ref: `${alias}.${sourceColumnNameFor(f.typeSource, ctx)}` };
    }
    if (f.role === "dimension") {
      const dim = f.dimension;
      // Resolved by reportShape's rule; a member of a flattened value object reads its own column.
      const of = dim === undefined ? undefined : resolveDimensionOf(dim, from, root);
      if (of === undefined) throw new CodegenError(`report '${report.name}': dimension '${f.name}' @of does not resolve.`);
      const path = pathOf.get(f);
      const alias = path === undefined ? baseAlias : aliasAtEndOf(path, joins);
      const ref = `${alias}.${reportColumnName(of, ctx)}`;
      if (f.grain !== undefined) {
        return { kind: "timeDimension", fieldName: f.name, dbColAlias, ref, grain: f.grain, temporal: temporalOf(of.field) };
      }
      if (dim !== undefined) dimensionRefs.set(dim.name, ref);
      return { kind: "dimension", fieldName: f.name, dbColAlias, ref };
    }
    const measure = f.measure!;
    const ratioTerm = (ratio: MetaMeasure): Extract<ReportDerivedTerm, { kind: "ratio" }> => {
      const operand = (name: string | undefined): ReportAggregate =>
        aggregateOf(ratioOperand(from, ratio, name, `report '${report.name}'`), report, from, baseAlias, root, ctx);
      const defaultValue = ratio.defaultValue();
      return {
        kind: "ratio",
        numerator: operand(ratio.numerator()),
        denominator: operand(ratio.denominator()),
        ...(defaultValue !== undefined ? { defaultValue } : {}),
      };
    };
    if (measure.isRatio()) {
      const { kind: _kind, ...ratio } = ratioTerm(measure);
      return { kind: "ratio", fieldName: f.name, dbColAlias, ...ratio };
    }
    if (measure.isDerived()) {
      const where = `report '${report.name}': measure '${f.name}'`;
      const expr = measure.expr();
      if (expr === undefined) throw new CodegenError(`${where}: @expr is not an arithmetic expression.`);
      const term = (node: DerivedExprNode): ReportDerivedTerm => {
        if ("value" in node) return { kind: "value", value: node.value };
        if ("fn" in node) return { kind: "op", fn: node.fn, left: term(node.args[0]), right: term(node.args[1]) };
        const operand = declared(from, TYPE_MEASURE, node.field) as MetaMeasure | undefined;
        if (operand !== undefined) {
          if (operand.isRatio()) return ratioTerm(operand);
          if (operand.subType === MEASURE_SUBTYPE_AGGREGATE) {
            return { kind: "aggregate", aggregate: aggregateOf(operand, report, from, baseAlias, root, ctx) };
          }
          throw new CodegenError(`${where}: @expr names '${node.field}', a measure.${operand.subType}.`);
        }
        const ref = dimensionRefs.get(node.field);
        if (ref === undefined) {
          throw new CodegenError(`${where}: @expr names '${node.field}', which is no measure of '${from.name}' and no dimension the report lists.`);
        }
        return { kind: "ref", ref };
      };
      return { kind: "derived", fieldName: f.name, dbColAlias, term: term(expr) };
    }
    return { kind: "aggregate", fieldName: f.name, dbColAlias, aggregate: aggregateOf(measure, report, from, baseAlias, root, ctx) };
  });

  const { where } = reportScope(report, from, baseAlias, ctx, `report '${report.name}'`);
  return {
    viewName: projectionViewName(report, ctx.columnNamingStrategy),
    joinTree: { baseEntity: from.resolutionKey(), baseAlias, joins },
    columns,
    ...(where !== undefined ? { where } : {}),
    ...(spinePath !== undefined ? { spineDepth: spinePath.length } : {}),
  };
}
