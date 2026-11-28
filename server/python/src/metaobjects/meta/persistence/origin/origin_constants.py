"""Origin subtype vocabulary (colocated)."""
import re

from ....shared.base_types import SUBTYPE_BASE

ORIGIN_SUBTYPE_PASSTHROUGH = "passthrough"
ORIGIN_SUBTYPE_AGGREGATE = "aggregate"
# FR-037 R2 — `collection` is RESERVED, NOT REGISTERED. It duplicated
# `origin.aggregate @agg: collect` on a strictly smaller attr set (@via only), and
# nothing dispatched on it: its last real consumer, the payload-VO typing edge, was
# deleted in 0.20.16 (#270) for being actively wrong. Re-entry bar (ADR-0007
# Amendment 2): a member enters the registry only when a shipping consumer
# dispatches on it. The designated re-entry shape is `@agg: collect` with `@of`
# made OPTIONAL — filed as #335 — NOT a restored subtype.
# #195 — computed: a row-level value from the base entity's own fields via a
# structured @expr tree. first: the single related row picked by @orderBy along
# @via, projecting @of.
ORIGIN_SUBTYPE_COMPUTED = "computed"
ORIGIN_SUBTYPE_FIRST = "first"
# rc.21 part B (U10): a value computed by a database function the project owns.
ORIGIN_SUBTYPE_FUNCTION = "function"
ORIGIN_SUBTYPES = (
    SUBTYPE_BASE,
    ORIGIN_SUBTYPE_PASSTHROUGH,
    ORIGIN_SUBTYPE_AGGREGATE,
    ORIGIN_SUBTYPE_COMPUTED,
    ORIGIN_SUBTYPE_FIRST,
    ORIGIN_SUBTYPE_FUNCTION,
)
ORIGIN_ATTR_FUNCTION = "function"
ORIGIN_ATTR_SCHEMA = "schema"
ORIGIN_ATTR_ARGS = "args"
ORIGIN_ATTR_PARAMS = "params"
ORIGIN_ATTR_RETURNS = "returns"
#: A plain SQL identifier: what @function and @schema may hold (never free SQL).
ORIGIN_FUNCTION_IDENTIFIER = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*\Z")

# #210 — the ASSEMBLY origins: they derive a value by rolling up, computing, or
# collecting from a backing store, which is what an object.projection is for.
# They are illegal on an object.value-hosted field (ERR_SUBTYPE_RULE_VIOLATION);
# ORIGIN_SUBTYPE_PASSTHROUGH is NOT in this set — on a value it is FR-015
# parameter lineage, not an assembly path (ADR-0028). Mirrors the TS
# ASSEMBLY_ORIGIN_SUBTYPES.
ASSEMBLY_ORIGIN_SUBTYPES = (
    ORIGIN_SUBTYPE_AGGREGATE,
    ORIGIN_SUBTYPE_COMPUTED,
    ORIGIN_SUBTYPE_FIRST,
    ORIGIN_SUBTYPE_FUNCTION,
)

# passthrough attrs
ORIGIN_ATTR_FROM = "from"
ORIGIN_ATTR_VIA = "via"
# #185 — acknowledges a deliberate type change on origin.passthrough (opt out of
# the type-preserving ERR_PASSTHROUGH_TYPE_MISMATCH check). Mirrors the TS
# ORIGIN_PASSTHROUGH_ATTR_CONVERT.
ORIGIN_ATTR_CONVERT = "convert"

# aggregate attrs
ORIGIN_ATTR_AGG = "agg"
# #195 — @agg vocabulary: the scalar reducers (count|sum|avg|min|max) plus the
# predicate quantifiers any|all (→ boolean) and the array rollup collect (→ list).
# Mirrors the TS AGG_ANY / AGG_ALL / AGG_COLLECT.
AGG_ANY = "any"
AGG_ALL = "all"
AGG_COLLECT = "collect"
# The @agg values that reduce the VALUES of the @of column (count only counts
# non-null rows). Mirrors the TS COLUMN_VALUE_AGGREGATES.
COLUMN_VALUE_AGGREGATES = ("sum", "avg", "min", "max")
ORIGIN_ATTR_OF = "of"
# @filter (attr.filter object): an optional PORTABLE structured predicate scoping the
# aggregated rows (same shape as a preset filter). On @agg:any|all it is the QUANTIFIED
# predicate (required there); on origin.first it scopes the eligible rows. Codegen renders
# it per target -- the projection view emitter turns it into SQL FILTER (WHERE ...) / CASE WHEN.
ORIGIN_ATTR_FILTER = "filter"
# @segment (origin.first / origin.aggregate): names a segment.filter declared on the related
# entity, scoping the rows the origin spans by that segment's @filter.
ORIGIN_ATTR_SEGMENT = "segment"
# Correlated filter operands: an origin @filter value { field: "<name>" } compares a related
# row's column with the base row's. The null-safe ops take only such an operand.
FILTER_OP_IS_DISTINCT_FROM = "isDistinctFrom"
FILTER_OP_IS_NOT_DISTINCT_FROM = "isNotDistinctFrom"
FILTER_OPERAND_FIELD = "field"
CORRELATED_FILTER_OPS = ("eq", "ne", "gt", "gte", "lt", "lte", FILTER_OP_IS_DISTINCT_FROM, FILTER_OP_IS_NOT_DISTINCT_FROM)
# #195 — shared origin attrs. @distinct (collect-only) applies set semantics;
# @orderBy carries ordering keys ('field[:asc|desc]', nulls-last) used by
# @agg:collect (element order) and required by origin.first (row selection).
ORIGIN_ATTR_DISTINCT = "distinct"
ORIGIN_ATTR_ORDER_BY = "orderBy"
# computed attr — @expr is the structured expression tree (attr.expression).
ORIGIN_ATTR_EXPR = "expr"
