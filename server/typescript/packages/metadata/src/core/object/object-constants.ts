// Object concern constants — subtypes for the object.* type family.

import { SUBTYPE_BASE } from "../../shared/base-types.js";

// ---------------------------------------------------------------------------
// Object subtypes (cross-language, conceptual)
// ---------------------------------------------------------------------------
//
//   - base   : abstract template (no runtime semantics)
//   - entity : persistent record (typically has @primary identity)
//   - value  : value-object (no identity; equality by content)
//   - projection : derived read-only representation of entities (FR-024, ADR-0028)
//
export const OBJECT_SUBTYPE_ENTITY = "entity";
export const OBJECT_SUBTYPE_VALUE = "value";
export const OBJECT_SUBTYPE_PROJECTION = "projection";
//   - report : declared dimensions x measures of one entity, compiled to a read-only view (FR-044)
export const OBJECT_SUBTYPE_REPORT = "report";

export const OBJECT_SUBTYPES = [
  SUBTYPE_BASE,
  OBJECT_SUBTYPE_ENTITY,
  OBJECT_SUBTYPE_VALUE,
  OBJECT_SUBTYPE_PROJECTION,
  OBJECT_SUBTYPE_REPORT,
] as const;
export type ObjectSubType = (typeof OBJECT_SUBTYPES)[number];

// ---------------------------------------------------------------------------
// FR-014 — TPH discriminator (Table-per-Hierarchy single-table inheritance)
// ---------------------------------------------------------------------------
// Both attrs live on object.entity. Logical layer (ADR-0013): metadata
// describes the polymorphism; codegen / ORM emit the per-stack idiom
// (EF HasDiscriminator / JPA @DiscriminatorColumn / SQLAlchemy polymorphic_on
// / Kotlin sealed class / TS discriminated union).

/** FR-014: names the field on this entity (resolvable via extends) that holds
 *  the subtype-discriminator value. Subtypes declare @discriminatorValue to
 *  bind their rows to a value of that field. */
export const OBJECT_ATTR_DISCRIMINATOR = "discriminator";

/** FR-014: on a subtype of an entity with @discriminator: the value that
 *  identifies rows of this subtype in the shared discriminator field. */
export const OBJECT_ATTR_DISCRIMINATOR_VALUE = "discriminatorValue";
/** rc.19 (R57) — an object's collection name (DbSet, REST segment, TS exports, reverse hop). */
export const OBJECT_ATTR_COLLECTION_NAME = "collectionName";
/** ADR-0074 — rows of this entity are only ever added, never updated or deleted. */
export const OBJECT_ATTR_APPEND_ONLY = "appendOnly";

/** ADR-0026: marks an object.value as externally provided — codegen references the outside type
 *  (resolved via per-port codegen config bound to the declaring metadata package) instead of
 *  emitting a class, schema type or file for it. Default false. */
export const OBJECT_ATTR_PROVIDED = "provided";

// ---------------------------------------------------------------------------
// #207 — projection row-scope @filter (view-level WHERE)
// ---------------------------------------------------------------------------
/** #207: an optional row-scope predicate on an object.projection (an attr.filter
 *  object) selecting which rows the derived view returns — lowered to an outer
 *  SQL WHERE. Mirrors origin.aggregate's @filter placement (attr.filter subType),
 *  but resolves against the projection's OWN declared fields rather than one
 *  aggregated entity. An aggregate-derived field is not addressable (fail-closed). */
export const OBJECT_PROJECTION_ATTR_FILTER = "filter";
// rc.21 part B: a projection UNIONed with others (U15), and one with a row per array element (U14).
export const OBJECT_PROJECTION_ATTR_UNION = "union";
export const OBJECT_PROJECTION_ATTR_UNION_ALL = "unionAll";
export const OBJECT_PROJECTION_ATTR_GRAIN = "grain";
export const OBJECT_PROJECTION_ATTR_GRAIN_ORDINAL = "grainOrdinal";

// ---------------------------------------------------------------------------
// FR-044 — object.report attrs
// ---------------------------------------------------------------------------
/** The object.entity whose rows the report aggregates. */
export const OBJECT_REPORT_ATTR_FROM = "from";
/** Dimension names of @from; a time dimension is written `name:grain`. */
export const OBJECT_REPORT_ATTR_DIMENSIONS = "dimensions";
/** Measure names of @from. */
export const OBJECT_REPORT_ATTR_MEASURES = "measures";
/** Optional segment of @from scoping the rows. */
export const OBJECT_REPORT_ATTR_SEGMENT = "segment";
/** Optional row scope over @from's fields (an attr.filter). */
export const OBJECT_REPORT_ATTR_FILTER = "filter";
/** Optional to-one path from @from to the entity whose rows supply the report's rows (R8). */
export const OBJECT_REPORT_ATTR_SPINE = "spine";
