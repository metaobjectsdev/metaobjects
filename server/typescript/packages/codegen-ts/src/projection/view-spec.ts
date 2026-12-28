import type { AggregateFunction } from "@metaobjectsdev/metadata";
import type { SqlType } from "@metaobjectsdev/migrate-ts/expected";
import type { RelativeNow } from "./report-spec.js";

/** One column pair of a hop's key: the FK holder's column and the referenced side's. */
export interface JoinKeyColumns {
  readonly fkColumn: string;
  readonly pkColumn: string;
}

/** The key a hop joins on: its first column pair, and the others of a composite key. */
export interface JoinKey extends JoinKeyColumns {
  readonly moreKeys?: readonly JoinKeyColumns[];
}

export function joinKeyColumns(key: JoinKey): readonly JoinKeyColumns[] {
  return [key, ...(key.moreKeys ?? [])];
}

/**
 * The equality of a hop between `child` and the alias before it, over every column of the key.
 *   referenceHolder "source": the FK is on the parent, `child.pk = parent.fk` (belongs-to)
 *   referenceHolder "target": the FK is on the child, `child.fk = parent.pk` (has-many)
 */
export function joinKeyPredicate(
  key: JoinKey & { readonly referenceHolder: "source" | "target" },
  child: string,
  parent: string,
  quote: (column: string) => string,
): string {
  return joinKeyColumns(key).map(({ fkColumn, pkColumn }) => key.referenceHolder === "source"
    ? `${child}.${quote(pkColumn)} = ${parent}.${quote(fkColumn)}`
    : `${child}.${quote(fkColumn)} = ${parent}.${quote(pkColumn)}`).join(" AND ");
}

/** One node in the JOIN tree. `alias` is an auto-generated unique short alias. */
export interface JoinNode {
  /** Relationship name on the parent object (e.g., "weeks"). */
  readonly relationship: string;
  /** Entity name this join lands on (e.g., "Week"). */
  readonly targetEntity: string;
  /** Auto-assigned SQL alias for this join (e.g., "w", "w0"). */
  readonly alias: string;
  /** Cardinality of the relationship being traversed. */
  readonly cardinality: "one" | "many";
  /** FK physical column (strategy + @column resolved); lives on whichever side `referenceHolder` indicates. */
  readonly fkColumn: string;
  /** PK physical column (strategy + @column resolved) on the side that does NOT hold the FK. */
  readonly pkColumn: string;
  /** The other column pairs of a composite key. */
  readonly moreKeys?: readonly JoinKeyColumns[];
  /** Which side of this hop physically holds the FK: the parent (source) or the child (target). */
  readonly referenceHolder: "source" | "target";
  /** rc.19 R62 — always `left`: a generated view join never drops a base row. A view that
   *  requires the related row filters on it (`@filter: { "<hop>.id": { isNull: false } }`). */
  readonly joinType: "left";
  /** TPH-scope: the target is a TPH subtype sharing its base's table, so the join keeps only
   *  its rows (`AND <alias>.<column> = <value>` on the ON clause). */
  readonly tphScope?: TphScope;
  /** Child joins. */
  readonly children: readonly JoinNode[];
}

/** A TPH level's rows of the shared table: the discriminator column and the values stored for
 *  it — a concrete subtype's own and those of every concrete subtype beneath it (an abstract
 *  intermediate level has only the latter). */
export interface TphScope {
  readonly column: string;
  readonly values: readonly (string | number)[];
}

/** Tree of JOINs rooted at the projection's base entity. */
export interface JoinTree {
  /** Base entity name (e.g., "Program"). */
  readonly baseEntity: string;
  /** SQL alias for the base entity (typically "p", "p0"). */
  readonly baseAlias: string;
  /** Joined entities (could be empty for a flat projection). */
  readonly joins: readonly JoinNode[];
}

/**
 * A resolved filter clause. Column refs are already resolved to `alias.column`
 * (naming-strategy applied), so the emitter is a pure renderer. Mirrors the
 * canonical attr.filter shape. Used both for an aggregate's scoping `@filter`
 * (which only ever produces `cmp`/`and`/`or`) and for #207's projection-level
 * row `@filter` (which may additionally compare an inlined computed expression —
 * the `exprCmp` node — when a filter ref names an `origin.computed` field).
 */
export type ViewFilterClause =
  | { readonly kind: "cmp"; readonly ref: string; readonly op: string; readonly value: unknown }
  // #207 — a comparison whose left-hand side is an inlined computed expression
  // (a resolved `origin.computed` field referenced by a projection-level @filter),
  // rather than a bare `alias.column`. Only the view-level WHERE resolver produces
  // it; aggregate `@filter` resolution never does.
  | { readonly kind: "exprCmp"; readonly expr: ViewExprNode; readonly op: string; readonly value: unknown }
  | { readonly kind: "and"; readonly clauses: readonly ViewFilterClause[] }
  | { readonly kind: "or"; readonly clauses: readonly ViewFilterClause[] };

/** A scalar literal in a resolved computed expression (mirrors attr.expression's ExprLiteral). */
export type ViewExprLiteral = string | number | boolean | null;

/**
 * A resolved node of an `origin.computed` expression (#195). Field refs are already
 * lowered to a physical `alias.column` (base alias + naming strategy applied), so the
 * emitter is a pure tree-walk. Mirrors the closed `attr.expression` node grammar.
 */
export type ViewExprNode =
  | { readonly kind: "col"; readonly ref: string }                                       // resolved base column `alias.column`
  | { readonly kind: "lit"; readonly value: ViewExprLiteral }                            // scalar literal
  | { readonly kind: "cmp"; readonly op: string; readonly left: ViewExprNode; readonly right: ViewExprNode } // eq/ne/gt/gte/lt/lte
  | { readonly kind: "nullTest"; readonly negated: boolean; readonly arg: ViewExprNode } // isNull / isNotNull
  | { readonly kind: "not"; readonly arg: ViewExprNode }
  | { readonly kind: "logic"; readonly op: "and" | "or"; readonly args: readonly ViewExprNode[] }
  | { readonly kind: "coalesce"; readonly args: readonly ViewExprNode[] }
  // entity-derived: an entity's origin.first, inlined where a projection reaches the entity —
  // its correlated scalar subquery, keyed on `column.outerAlias`.
  | { readonly kind: "first"; readonly column: FirstColumn }
  // rc.19 `now`: the current instant shifted, of the kind of the field it is compared with.
  | { readonly kind: "now"; readonly value: RelativeNow }
  // rc.19 `case`: searched (each `when` a predicate) or, with `operand`, simple (each `when` a value).
  | {
      readonly kind: "case";
      readonly operand?: ViewExprNode;
      readonly whens: readonly { readonly when: ViewExprNode; readonly then: ViewExprNode }[];
      readonly else?: ViewExprNode;
    }
  // rc.21 part B (U11, U13): one of the closed function set beside coalesce (lower, upper, btrim,
  // splitPart, concat, concatWs, substring, replace, left, right, length, nullif, greatest, least).
  | { readonly kind: "fn"; readonly name: string; readonly args: readonly ViewExprNode[] }
  // rc.21 part B (U12): a cast to a field subtype's column type (`spelling`: a text @dbColumnType).
  | { readonly kind: "cast"; readonly arg: ViewExprNode; readonly to: CastTarget }
  // rc.21 part B (U13): a scalar origin.aggregate of the projection, read on the grouped row.
  | { readonly kind: "agg"; readonly column: AggregateColumn }
  // rc.21 part B (U10): a call of a database function the project owns (origin.function).
  | { readonly kind: "call"; readonly schema?: string; readonly name: string; readonly args: readonly ViewExprNode[] };

/** A cast's target: a field subtype, and (for a string) a text @dbColumnType spelling. */
export interface CastTarget {
  readonly subType: string;
  readonly spelling?: { readonly kind: "text" | "varchar" | "char"; readonly length?: number };
  /** rc.21 part B (N1): the full column type, when the cast is to a field's own column (an
   *  `origin.function` call): the SqlType `meta migrate` gives that field's table column. */
  readonly column?: SqlType;
}

/** An aggregate column a computed expression may read (U13): a scalar reduce or an any/all. */
export type AggregateColumn = Extract<SelectColumn, { kind: "aggregate" | "predicateAgg" }>;

/** rc.19 correlated-filter: a filter operand that is a column of the base row (`alias.column`). */
export interface ColRef {
  readonly kind: "colRef";
  readonly ref: string;
}

/** A resolved ordering key: a physical column (naming-strategy applied) + direction. */
export interface ViewOrderKey {
  readonly column: string;
  readonly dir: "asc" | "desc";
}

/** One column of the SELECT list. */
export type SelectColumn =
  | GrainColumn
  | {
      readonly kind: "passthrough";
      readonly fieldName: string;        // projection field name
      readonly dbColAlias: string;       // SQL output column name
      readonly sourceAlias: string;      // join alias of the source
      readonly sourceColumn: string;     // source table's column name (already strategy-applied)
      /** bug `cast`: the declared field's column type when it differs from the source's (`@convert`). Postgres casts to it. */
      readonly castTo?: SqlType;
    }
  | {
      readonly kind: "aggregate";
      readonly fieldName: string;
      readonly dbColAlias: string;
      readonly agg: AggregateFunction;
      readonly sourceAlias: string;
      readonly sourceColumn: string;
      /** Optional scoping filter (origin.aggregate @filter) → SQL aggregate FILTER (WHERE …). */
      readonly filter?: ViewFilterClause;
    }
  | {
      // #195 — origin.aggregate @agg:any|all — a predicate quantifier over the related
      // row-set. Lowered to COALESCE(bool_or/bool_and(pred) FILTER (WHERE joined.pk IS
      // NOT NULL), FALSE/TRUE) on PG; MAX/MIN(CASE …) on SQLite. Empty set → false (any)
      // / true (all). Inflation-immune; never null.
      readonly kind: "predicateAgg";
      readonly fieldName: string;
      readonly dbColAlias: string;
      readonly quant: "any" | "all";
      readonly sourceAlias: string;      // alias of the related (aggregated) entity
      readonly joinedPkColumn: string;   // related entity's PK column — the LEFT-JOIN phantom guard
      readonly pred: ViewFilterClause;   // the quantified predicate (origin.aggregate @filter — required)
    }
  | {
      // #195 — origin.aggregate @agg:collect — array rollup of @of across the related set.
      // Lowered to COALESCE(array_agg(<of> [DISTINCT] ORDER BY …) FILTER (WHERE joined.pk
      // IS NOT NULL), '{}') on PG; json_group_array on SQLite. Empty set → []. Default
      // element order = value ascending (byte-stability); @distinct dedupes.
      readonly kind: "collectAgg";
      readonly fieldName: string;
      readonly dbColAlias: string;
      readonly sourceAlias: string;
      readonly sourceColumn: string;     // the @of column (collected value)
      readonly joinedPkColumn: string;   // related entity's PK column — the LEFT-JOIN phantom guard
      readonly distinct: boolean;
      /** Element ordering over the @of entity's columns; empty ⇒ value-ascending default. */
      readonly orderBy: readonly ViewOrderKey[];
    }
  | {
      // #335 — origin.aggregate @agg:collect with NO @of — a WHOLE-OBJECT rollup: each
      // related row is collected as the carrying field.object's declared @objectRef value
      // object rather than as one scalar column. Lowered to
      // COALESCE(jsonb_agg(jsonb_build_object(...) ORDER BY <pk> ASC) FILTER (WHERE
      // joined.pk IS NOT NULL), '[]'::jsonb) on PG; json_group_array(json_object(...)) on
      // SQLite. Empty set → []. Default element order is the RELATED entity's PK ascending
      // — ordering rows by a serialized object is meaningless, and on PG `json` it does not
      // even parse (no ordering operator), which is also why the column is jsonb not json.
      //
      // A separate kind rather than an arm of collectAgg: the payloads differ (a member
      // list vs one source column), so a union would force every consumer to re-narrow.
      // @distinct never appears — the loader refuses it on this form.
      readonly kind: "collectObjectAgg";
      readonly fieldName: string;
      readonly dbColAlias: string;
      readonly sourceAlias: string;
      readonly joinedPkColumn: string;   // related entity's PK column — the LEFT-JOIN phantom guard
      /** The declared value object's members, in declaration order. `memberName` is the
       *  emitted JSON key; `sourceColumn` is the TERMINAL entity's physical column it reads.
       *  The loader guarantees every member resolves (ERR_COLLECT_MEMBER_UNRESOLVED). */
      readonly members: readonly { readonly memberName: string; readonly sourceColumn: string }[];
      /** Element ordering over the @via terminal entity's columns; empty ⇒ PK ascending. */
      readonly orderBy: readonly ViewOrderKey[];
    }
  | {
      // #195 — origin.computed — a row-level value from the base entity's own fields via
      // a structured @expr tree (no related rows). Lowered by a tree-walk to a SQL scalar
      // expression over the base alias's columns.
      readonly kind: "computed";
      readonly fieldName: string;
      readonly dbColAlias: string;
      readonly expr: ViewExprNode;
      /** bug `cast`: the declared field's column type, for a bare NULL that would otherwise read as text. Postgres casts to it. */
      readonly castTo?: SqlType;
    }
  | {
      // #195 — origin.first — argmax-then-project: the single related row selected by
      // @orderBy along @via, projecting @of. Lowered to a CORRELATED scalar subquery
      // keyed on the base alias (coexists with the outer GROUP BY). Empty set → null.
      readonly kind: "first";
      readonly fieldName: string;
      readonly dbColAlias: string;
      readonly childEntity: string;      // entity name of the related rows (for table lookup)
      readonly childAlias: string;       // FRESH subquery alias (never a JOIN-tree alias)
      readonly sourceColumn: string;     // the @of column projected from the selected row
      /** Correlation direction (mirrors JoinNode.referenceHolder). */
      readonly referenceHolder: "source" | "target";
      readonly fkColumn: string;         // FK column (resolved) for the base↔child correlation
      readonly pkColumn: string;         // PK column (resolved) for the base↔child correlation
      readonly moreKeys?: readonly JoinKeyColumns[]; // the other column pairs of a composite key
      readonly childPkColumn: string;    // child's own PK column — the determinism tie-breaker
      /** Every column of a composite child PK, in key order (absent for single-column keys). */
      readonly childPkColumns?: readonly string[];
      readonly orderBy: readonly ViewOrderKey[]; // row-selection ordering over the child entity
      /** Optional scoping filter over the child entity (refs use `childAlias`). */
      readonly filter?: ViewFilterClause;
      /**
       * first-multihop: the hops of a multi-hop `@via` after the first, INNER-joined inside the
       * subquery (the selected row must exist along the whole path). `childEntity`/`childAlias`
       * are then the FIRST hop's (the one correlated to the base), and `sourceColumn`,
       * `childPkColumn`, `orderBy` and `filter` are over the LAST join's alias. Absent for one hop.
       */
      readonly innerJoins?: readonly FirstInnerJoin[];
      /** entity-derived: the alias the correlation keys on, when it is not the view's base alias. */
      readonly outerAlias?: string;
    };

/**
 * rc.21 part B (U14): a member of the array element a `@grain` projection's row is, read from the
 * element (`->>` on Postgres, `json_extract` on SQLite) and cast to the member's column type; or,
 * with `member` undefined, the element's 1-based position (`@grainOrdinal`).
 */
export interface GrainColumn {
  readonly kind: "element";
  readonly fieldName: string;
  readonly dbColAlias: string;
  readonly member?: string;
  readonly castTo: SqlType;
}

/** An `origin.first` column. */
export type FirstColumn = Extract<SelectColumn, { kind: "first" }>;

/** One inner join of a multi-hop `origin.first` subquery, from the alias before it. */
export interface FirstInnerJoin {
  readonly entity: string;            // entity key of the joined relation (for table lookup)
  readonly alias: string;
  readonly referenceHolder: "source" | "target"; // which side holds the FK: the previous alias, or this one
  readonly fkColumn: string;
  readonly pkColumn: string;
  readonly moreKeys?: readonly JoinKeyColumns[];
  /** The joined entity is a TPH level: keep only its rows of the shared table. */
  readonly tphScope?: TphScope;
}

export interface SelectSpec {
  readonly columns: readonly SelectColumn[];
}

/** Top-level view specification consumed by view-ddl-emit + Drizzle declaration. */
export interface ViewSpec {
  readonly viewName: string;        // already strategy-applied (e.g., "v_program_summary")
  readonly joinTree: JoinTree;
  readonly selectSpec: SelectSpec;
  /** non-aggregate column SQL fragments to put in GROUP BY (empty if no aggregates). */
  readonly groupBy: readonly string[];
  /**
   * #207 — a projection-level row `@filter` (view-level WHERE): a resolved predicate
   * over the projection's OWN fields (each ref already lowered to `alias.column`),
   * rendered as an outer `WHERE` BEFORE any `GROUP BY` — it scopes which base rows the
   * view returns (soft-delete / status / type views). Distinct from an aggregate's
   * `@filter`, which scopes the rows a single aggregate spans. Undefined = no filter.
   */
  readonly where?: ViewFilterClause;
  /**
   * rc.21 part B (U14): one row per element of the base row's jsonb array column `column`
   * (`CROSS JOIN LATERAL jsonb_array_elements(...) WITH ORDINALITY` / `json_each`), its element
   * and position under `alias`. A row with no element is not returned.
   */
  readonly grain?: { readonly column: string; readonly alias: string };
  /**
   * rc.21 part B (U15): the bodies UNIONed after this one, each the same shape; `all` keeps
   * duplicate rows (UNION ALL), else they are removed (UNION).
   */
  readonly union?: { readonly all: boolean; readonly members: readonly ViewSpec[] };
}
