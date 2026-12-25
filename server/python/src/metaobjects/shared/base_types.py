"""The base metamodel type names + the shared base/root subtype names."""
TYPE_METADATA = "metadata"
TYPE_OBJECT = "object"
TYPE_FIELD = "field"
TYPE_ATTR = "attr"
TYPE_VALIDATOR = "validator"
TYPE_IDENTITY = "identity"
TYPE_INDEX = "index"
TYPE_RELATIONSHIP = "relationship"
TYPE_VIEW = "view"
TYPE_LAYOUT = "layout"
TYPE_SOURCE = "source"
TYPE_ORIGIN = "origin"
TYPE_TEMPLATE = "template"
TYPE_REQUIREMENT = "requirement"
# FR-044 reporting vocabulary — a named group-by attribute (dimension.attribute,
# dimension.time), a named aggregate (measure.aggregate, measure.ratio) and a named
# row filter (segment.filter), all declared on an object.entity. Mirrors TS
# shared/base-types.ts.
TYPE_DIMENSION = "dimension"
TYPE_MEASURE = "measure"
TYPE_SEGMENT = "segment"
# ADR-0030 / ADR-0066 — the declared API surface (api > operation > binding) and the
# lifecycle moves of a field.enum (transition). Mirrors TS shared/base-types.ts.
TYPE_API = "api"
TYPE_OPERATION = "operation"
TYPE_BINDING = "binding"
TYPE_TRANSITION = "transition"
# ADR-0070 -- the ``system`` type. Not a registered base type yet (core registers it in
# 1.4.0): the reference facet's ``sameSystem`` check reads it to find a node's system,
# its nearest ancestor of this type. Mirrors TS shared/base-types.ts.
TYPE_SYSTEM = "system"
# ADR-0070 -- the systems vocabulary's member types the core model rules read (apps,
# resources, roles and their grants). Mirrors the C# and TS base types.
TYPE_APP = "app"
TYPE_RESOURCE = "resource"
TYPE_ROLE = "role"
TYPE_GRANT = "grant"
# ADR-0070 -- the ``credential`` type: the reference facet's unresolved message adds how to
# declare one when a reference targets it.
TYPE_CREDENTIAL = "credential"
# ADR-0075 -- screens field groups (group.members) and field entries (member.field).
TYPE_GROUP = "group"
TYPE_MEMBER = "member"

SUBTYPE_BASE = "base"
SUBTYPE_ROOT = "root"
