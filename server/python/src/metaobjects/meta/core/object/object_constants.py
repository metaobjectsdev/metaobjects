"""Object subtype vocabulary (colocated)."""
from ....shared.base_types import SUBTYPE_BASE

OBJECT_SUBTYPE_ENTITY = "entity"
OBJECT_SUBTYPE_VALUE = "value"
# FR-024 (ADR-0028): derived read-only representation of entities.
OBJECT_SUBTYPE_PROJECTION = "projection"
# FR-044: declared dimensions x measures of one entity, compiled to a read-only view.
OBJECT_SUBTYPE_REPORT = "report"
OBJECT_SUBTYPES = (
    SUBTYPE_BASE,
    OBJECT_SUBTYPE_ENTITY,
    OBJECT_SUBTYPE_VALUE,
    OBJECT_SUBTYPE_PROJECTION,
    OBJECT_SUBTYPE_REPORT,
)

# FR-014 — TPH (Table-per-Hierarchy single-table inheritance) discriminator attrs.
# On every object subtype (base/entity/value). Mirrors TS object-constants.ts.
#   @discriminator      — on a base entity: the field holding the subtype value.
#   @discriminatorValue — on a subtype: the value identifying its rows.
OBJECT_ATTR_DISCRIMINATOR = "discriminator"
OBJECT_ATTR_DISCRIMINATOR_VALUE = "discriminatorValue"
# The object's collection name, which the generated C# DbSet property takes (implementedIn
# ["csharp"]). Loaded and type-checked here on
# object.entity / projection / report; no Python generator acts on it yet.
OBJECT_ATTR_COLLECTION_NAME = "collectionName"
# ADR-0074 — rows of this entity are only ever added, never updated or deleted.
OBJECT_ATTR_APPEND_ONLY = "appendOnly"
# ADR-0026: marks an object.value as externally provided — codegen writes no class,
# schema type or file for it and references the outside type instead. Default false.
OBJECT_ATTR_PROVIDED = "provided"
# Deprecated alias of collectionName (ports ["csharp"]; rc.19): the EF Core DbSet property name.
# On object.base, so every object subtype carries them. ``@object`` (ADR-0001) and
# ``@objectAdapter`` (ADR-0005) are JVM-only (ports ["java", "kotlin"]). Python loads and type-checks both; it acts on neither.
OBJECT_ATTR_OBJECT = "object"
OBJECT_ATTR_OBJECT_ADAPTER = "objectAdapter"

# #207 — object.projection row-scope @filter (view-level WHERE). An optional
# row-scope predicate on an object.projection (a portable attr.filter object —
# the SAME attr subtype as origin.aggregate's @filter) that lowers to an outer
# SQL WHERE. Mirrors TS object-constants.ts OBJECT_PROJECTION_ATTR_FILTER.
OBJECT_PROJECTION_ATTR_FILTER = "filter"
# rc.21 part B: a projection UNIONed with others (U15), one with a row per array element (U14).
OBJECT_PROJECTION_ATTR_UNION = "union"
OBJECT_PROJECTION_ATTR_UNION_ALL = "unionAll"
OBJECT_PROJECTION_ATTR_GRAIN = "grain"
OBJECT_PROJECTION_ATTR_GRAIN_ORDINAL = "grainOrdinal"

# ---------------------------------------------------------------------------
# FR-044 — object.report attrs. Mirrors TS object-constants.ts.
# ---------------------------------------------------------------------------
#: The object.entity whose rows the report aggregates.
OBJECT_REPORT_ATTR_FROM = "from"
#: Dimension names of @from; a time dimension is written ``name:grain``.
OBJECT_REPORT_ATTR_DIMENSIONS = "dimensions"
#: Measure names of @from.
OBJECT_REPORT_ATTR_MEASURES = "measures"
#: Optional segment of @from scoping the rows.
OBJECT_REPORT_ATTR_SEGMENT = "segment"
#: Optional row scope over @from's fields (an attr.filter).
OBJECT_REPORT_ATTR_FILTER = "filter"
#: Optional to-one path from @from to the entity whose rows supply the report's rows (R8).
OBJECT_REPORT_ATTR_SPINE = "spine"
