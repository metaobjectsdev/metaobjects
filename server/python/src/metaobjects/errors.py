"""Stable error/warning vocabulary. Codes (not messages) are the conformance contract."""
from __future__ import annotations

from enum import Enum
from typing import TYPE_CHECKING, Optional

if TYPE_CHECKING:  # avoid runtime import cycles
    from .source import ErrorSource


class ErrorCode(str, Enum):
    ERR_MALFORMED_JSON = "ERR_MALFORMED_JSON"
    ERR_TOP_LEVEL_NOT_OBJECT = "ERR_TOP_LEVEL_NOT_OBJECT"
    # The document's top-level wrapper key is a registered type other than `metadata` /
    # `metadata.root` (for example `object.entity` at the top level without `metadata:`).
    ERR_ROOT_NOT_METADATA = "ERR_ROOT_NOT_METADATA"
    # A child wrapper's BODY is not a JSON object. Distinct from ERR_TOP_LEVEL_NOT_OBJECT,
    # which is about the document root — a code named TOP_LEVEL cannot honestly describe a
    # field three levels down, and the other ports borrowed it for that until 1.0.5. Raised
    # AFTER the wrapper key's type resolves, so a bad key is still diagnosed as a bad key.
    ERR_CHILD_NOT_OBJECT = "ERR_CHILD_NOT_OBJECT"
    ERR_UNKNOWN_TYPE = "ERR_UNKNOWN_TYPE"
    ERR_UNKNOWN_SUBTYPE = "ERR_UNKNOWN_SUBTYPE"
    # A document AUTHORS a `<type>.base` node. Every registered `base` subtype is an
    # abstract registry anchor — the shared root concrete subtypes inherit from, with no
    # runtime semantics of its own (spec/metamodel/object.json: "not authored directly").
    # The JVM enforced this by accident (its impl classes are abstract, so instantiation
    # fails); TypeScript, C# and Python accepted it, so one document loaded on three ports
    # and failed on two.
    ERR_ABSTRACT_SUBTYPE_AUTHORED = "ERR_ABSTRACT_SUBTYPE_AUTHORED"
    ERR_MISSING_SUBTYPE = "ERR_MISSING_SUBTYPE"
    ERR_DUPLICATE_NAME = "ERR_DUPLICATE_NAME"
    ERR_UNRESOLVED_SUPER = "ERR_UNRESOLVED_SUPER"
    # FR-024 (ADR-0029): a dotted extends ref resolved to a node whose type or
    # subtype does not match the extending node.
    ERR_EXTENDS_TARGET_MISMATCH = "ERR_EXTENDS_TARGET_MISMATCH"
    # FR-024: identity names required + projection identity pass-through.
    # Vocabulary-only here until FR-024 Phase E (the Python loader does not
    # enforce these yet); the enum tracks the shared corpus codes.
    ERR_IDENTITY_NAME_REQUIRED = "ERR_IDENTITY_NAME_REQUIRED"
    # A type.subType declared with maxOccurs (e.g. identity.primary) appears more than allowed under one parent.
    ERR_TOO_MANY_OCCURRENCES = "ERR_TOO_MANY_OCCURRENCES"
    ERR_PROJECTION_IDENTITY_NOT_EXTENDED = "ERR_PROJECTION_IDENTITY_NOT_EXTENDED"
    ERR_IDENTITY_KEY_MISMATCH = "ERR_IDENTITY_KEY_MISMATCH"
    # FR-024 (ADR-0028): a source.* on an object.projection has a writable
    # @kind — projection sources must be read-only kinds. Vocabulary-only
    # here until FR-024 Phase E.
    ERR_PROJECTION_SOURCE_WRITABLE = "ERR_PROJECTION_SOURCE_WRITABLE"
    ERR_PROJECTION_INHERITED_SOURCE = "ERR_PROJECTION_INHERITED_SOURCE"
    ERR_INVALID_SUBTYPE_CHILD = "ERR_INVALID_SUBTYPE_CHILD"
    ERR_UNKNOWN_ATTR = "ERR_UNKNOWN_ATTR"
    ERR_MISSING_REQUIRED_ATTR = "ERR_MISSING_REQUIRED_ATTR"
    ERR_BAD_ATTR_VALUE = "ERR_BAD_ATTR_VALUE"
    ERR_BAD_DEFAULT_SORT_FIELD = "ERR_BAD_DEFAULT_SORT_FIELD"
    ERR_PROVIDER_DEPENDENCY_CYCLE = "ERR_PROVIDER_DEPENDENCY_CYCLE"
    ERR_PROVIDER_DUPLICATE_ID = "ERR_PROVIDER_DUPLICATE_ID"
    ERR_PROVIDER_MISSING_DEPENDENCY = "ERR_PROVIDER_MISSING_DEPENDENCY"
    ERR_PROVIDER_ATTR_CONFLICT = "ERR_PROVIDER_ATTR_CONFLICT"
    # ADR-0062: a provider declared an attribute name another provider already declares
    # on the type it inherits from (or on a subtype that inherits from it).
    ERR_PROVIDER_ATTR_SHADOW = "ERR_PROVIDER_ATTR_SHADOW"
    # ADR-0050: a provider tried to PROJECT a REQUIRED attribute onto a type it does
    # not own (via TypeRegistry.extend). Projection is optional-only — a required
    # attr registered this way disappears silently whenever that provider is
    # composed out, taking its required-attr validation rule with it. This is
    # exactly how FR-033 broke template.*'s @payloadRef/@toolName in all five
    # ports. If an attr is genuinely required it is OWN: declare it with the type,
    # in the type's own provider.
    ERR_EXTEND_REQUIRED_ATTR = "ERR_EXTEND_REQUIRED_ATTR"
    ERR_SUBTYPE_RULE_VIOLATION = "ERR_SUBTYPE_RULE_VIOLATION"
    ERR_OVERLAY_NO_TARGET = "ERR_OVERLAY_NO_TARGET"
    # FR5c — two contributing files set the same @attr to different non-empty
    # values on the same node. Carries a `MergedSource` envelope with both
    # contributors listed (ADR-0009 §Overlay-merge).
    ERR_MERGE_CONFLICT = "ERR_MERGE_CONFLICT"
    ERR_MALFORMED_YAML = "ERR_MALFORMED_YAML"
    # YAML 1.2 silently coerced an unquoted scalar to a type incompatible with the
    # declared attr valueType (ADR-0006 D2). Authors should quote the value.
    ERR_YAML_COERCION = "ERR_YAML_COERCION"
    ERR_INVALID_ORIGIN = "ERR_INVALID_ORIGIN"
    # FR-024 (ADR-0029) — origin @via inference + cardinality checks. Vocabulary-only
    # here until FR-024 Phase E (the Python loader does not run the inference yet):
    # ERR_AMBIGUOUS_PATH — an implicit (omitted-@via) origin path is ambiguous
    # (multiple single-hop relationships to the @from/@of entity, or a projection's
    # base entity underivable without an extended identity); ERR_ORIGIN_CARDINALITY —
    # passthrough @via crosses a to-many hop (you meant aggregate) or aggregate @via
    # is to-one at every hop (you meant passthrough).
    ERR_AMBIGUOUS_PATH = "ERR_AMBIGUOUS_PATH"
    ERR_ORIGIN_CARDINALITY = "ERR_ORIGIN_CARDINALITY"
    # #195 — origin.computed @expr validation. ERR_UNKNOWN_EXPR_NODE: the expression
    # tree contains a node whose kind/op/fn is not in the closed grammar (fail-closed
    # per ADR-0023). ERR_COMPUTED_TYPE_MISMATCH: the @expr tree's inferred root type
    # does not equal the carrying field's declared field.<subType> (a computed column's
    # type is DERIVED from its expression, never asserted — no @convert escape).
    ERR_UNKNOWN_EXPR_NODE = "ERR_UNKNOWN_EXPR_NODE"
    ERR_COMPUTED_TYPE_MISMATCH = "ERR_COMPUTED_TYPE_MISMATCH"
    # FR-024 B6 — extends/origin agreement + derived-field providability. Vocabulary-
    # only here until FR-024 Phase E (the Python loader does not run these checks yet):
    # ERR_EXTENDS_ORIGIN_MISMATCH — a field's entity-nested extends (shape lineage)
    # disagrees with its origin.passthrough @from (data lineage); host-agnostic,
    # aggregates and top-level abstract extends targets never judged.
    # ERR_DERIVED_FIELD_NO_READ_SOURCE — an object.entity field carrying an origin.*
    # is derived and the entity declares no read-only-kind source to provide it
    # (projections and object.value hosts exempt).
    ERR_EXTENDS_ORIGIN_MISMATCH = "ERR_EXTENDS_ORIGIN_MISMATCH"
    ERR_DERIVED_FIELD_NO_READ_SOURCE = "ERR_DERIVED_FIELD_NO_READ_SOURCE"
    # FR-024 (ADR-0028) hard cutover: an entity's PRIMARY source has a read-only @kind —
    # read-only kinds only in non-primary roles; a derived read model is an object.projection.
    # Vocabulary-only here until Phase-E validation parity.
    ERR_ENTITY_PRIMARY_SOURCE_READONLY = "ERR_ENTITY_PRIMARY_SOURCE_READONLY"
    # FR-017 — M:N relationship slim-vocabulary validation (junction-missing-two-
    # references / sourceRefField-not-matching / M:N-attr-on-1:N). The symmetric-
    # on-hetero + symmetric+sourceRefField rules emit ERR_BAD_ATTR_VALUE instead.
    ERR_INVALID_INDEX = "ERR_INVALID_INDEX"
    # FR-039 -- @status: retired declares @implementedBy. Refused rather than exempted:
    # a retired capability has no implementation BY DEFINITION, so forbidding the
    # attribute makes the dangling-reference class unreachable instead of tolerated.
    ERR_REQUIREMENT_RETIRED_HAS_IMPLEMENTORS = "ERR_REQUIREMENT_RETIRED_HAS_IMPLEMENTORS"
    # FR-039 -- @supersededBy on a requirement whose @status is not `retired`.
    ERR_REQUIREMENT_SUPERSEDED_BY_NOT_RETIRED = "ERR_REQUIREMENT_SUPERSEDED_BY_NOT_RETIRED"
    ERR_INVALID_RELATIONSHIP = "ERR_INVALID_RELATIONSHIP"
    # identity.reference @references names an FK target object that does not resolve
    # to any object in the loaded tree (a dangling cross-reference between metadata).
    ERR_INVALID_REFERENCE = "ERR_INVALID_REFERENCE"
    ERR_BAD_ATTR_FILTER = "ERR_BAD_ATTR_FILTER"
    # FR-044 reporting vocabulary (loader/validate_reporting.py; rule ids D1-D4,
    # M1-M6, R1-R7 in the shared rule table). ERR_INVALID_DIMENSION: a dimension's
    # @of / @via does not resolve to a to-one path and a field of the right type.
    # ERR_INVALID_MEASURE: a measure's @of / @agg / @distinct / @segment /
    # ratio operands are inconsistent. ERR_INVALID_REPORT: an object.report's @from
    # / @dimensions / @measures / @segment / declared children / source are invalid.
    # ERR_REPORT_FOREIGN_MEASURE: a report lists a measure that belongs to a
    # different entity than @from.
    ERR_INVALID_DIMENSION = "ERR_INVALID_DIMENSION"
    ERR_INVALID_MEASURE = "ERR_INVALID_MEASURE"
    ERR_INVALID_REPORT = "ERR_INVALID_REPORT"
    ERR_REPORT_FOREIGN_MEASURE = "ERR_REPORT_FOREIGN_MEASURE"
    # ADR-0066 business rules (loader/validate_rules.py; rule ids L1-L7, P1, O0-O5, B1):
    # lifecycle transitions on a field.enum and the declared operations of an api.operational.
    ERR_TRANSITION_UNKNOWN_STATE = "ERR_TRANSITION_UNKNOWN_STATE"
    ERR_TRANSITION_NOT_ON_ENTITY = "ERR_TRANSITION_NOT_ON_ENTITY"
    ERR_LIFECYCLE_NO_INITIAL = "ERR_LIFECYCLE_NO_INITIAL"
    ERR_LIFECYCLE_REDECLARED = "ERR_LIFECYCLE_REDECLARED"
    ERR_TRANSITION_NAME_COLLISION = "ERR_TRANSITION_NAME_COLLISION"
    ERR_OPERATION_TARGET_UNRESOLVED = "ERR_OPERATION_TARGET_UNRESOLVED"
    ERR_OPERATION_TARGET_MISMATCH = "ERR_OPERATION_TARGET_MISMATCH"
    ERR_OPERATION_UNKNOWN_TRANSITION = "ERR_OPERATION_UNKNOWN_TRANSITION"
    ERR_OPERATION_SHAPE = "ERR_OPERATION_SHAPE"
    ERR_PERMISSION_PUBLIC_CONFLICT = "ERR_PERMISSION_PUBLIC_CONFLICT"
    ERR_BINDING_PATH_MISMATCH = "ERR_BINDING_PATH_MISMATCH"
    # Reserved structural body key authored as an @-attr (source-v2 / ADR-0007).
    ERR_RESERVED_ATTR = "ERR_RESERVED_ATTR"
    # Source-v2 multi-source one-primary rule (ADR-0007).
    ERR_SOURCE_NO_PRIMARY = "ERR_SOURCE_NO_PRIMARY"
    ERR_SOURCE_MULTIPLE_PRIMARY = "ERR_SOURCE_MULTIPLE_PRIMARY"
    # Phase-1 metadata-source-resolution — a path source declared in .metaobjects/config.json does not exist on disk.
    ERR_SOURCE_UNRESOLVED = "ERR_SOURCE_UNRESOLVED"
    # Phase-1 metadata-source-resolution — a declared source kind (resource or package) is not supported by this toolchain.
    ERR_SOURCE_KIND_UNSUPPORTED = "ERR_SOURCE_KIND_UNSUPPORTED"
    # Phase-1 metadata-source-resolution — a scope include/exclude package pattern is malformed (empty pattern or empty :: segment).
    ERR_SCOPE_PATTERN_INVALID = "ERR_SCOPE_PATTERN_INVALID"
    # Phase-1 metadata-source-resolution — no metadata collection was discovered: no config declaring sources, and no default metaobjects/ directory.
    ERR_COLLECTION_NOT_FOUND = "ERR_COLLECTION_NOT_FOUND"
    # FR-023 — a declared dependency's transport could not locate a directory holding
    # metaobjects.pkg.json.
    # FR-043: .metaobjects/config.json's `libraries` names a shipped library or layer
    # this build does not have. Refused with the available tokens rather than skipped —
    # skipped, it resurfaces as ERR_UNRESOLVED_SUPER against the adopter's own metadata.
    ERR_UNKNOWN_LIBRARY = "ERR_UNKNOWN_LIBRARY"
    # FR-043: a node is declared by BOTH an adopter's own metadata and a shipped library the project opts into — the `meta eject <lib>` copy with the library still in `libraries`. The two merge silently and ASYMMETRICALLY: additions take, deletions do not, because the library still declares what was removed.
    # Raised by the TypeScript SDK's load path; registered in every port so the shared corpus list stays one set.
    ERR_LIBRARY_PACKAGE_COLLISION = "ERR_LIBRARY_PACKAGE_COLLISION"
    # FR-043: a NEW top-level node is declared into a package a shipped library owns while that library is opted in — a later release of the library may ship a node of that name and merge into it. `overlay: true` on one of the library's OWN nodes is the documented amendment door and is untouched.
    ERR_LIBRARY_PACKAGE_NOT_OWNED = "ERR_LIBRARY_PACKAGE_NOT_OWNED"
    ERR_DEPENDENCY_UNRESOLVED = "ERR_DEPENDENCY_UNRESOLVED"
    # FR-023 — a dependency's metaobjects.pkg.json fails its schema, names a different
    # dependency, points at a missing/hash-mismatched artifact, or the artifact does not
    # load standalone / does not declare exactly the listed packages and nodes.
    ERR_DEPENDENCY_MANIFEST_INVALID = "ERR_DEPENDENCY_MANIFEST_INVALID"
    # FR-023 — the committed snapshot does not match .metaobjects/deps.lock.json (lock
    # missing, entry missing or extra, artifact missing, or hash mismatch).
    ERR_DEPENDENCY_SNAPSHOT_STALE = "ERR_DEPENDENCY_SNAPSHOT_STALE"
    # FR-023 — two dependencies export the same fully-qualified node.
    ERR_DEPENDENCY_NODE_COLLISION = "ERR_DEPENDENCY_NODE_COLLISION"
    # FR-023 — a local top-level node is declared into a package owned by a dependency
    # (§11.5 — imported-ness is package-keyed; a genuinely new object in a dependency's
    # package would otherwise silently never generate).
    ERR_DEPENDENCY_PACKAGE_NOT_OWNED = "ERR_DEPENDENCY_PACKAGE_NOT_OWNED"
    # A `template.*` is declared only in a reference source (`{"path": ..., "reference": true}`):
    # its parser and payload type would be generated by nobody.
    ERR_REFERENCE_SOURCE_TEMPLATE = "ERR_REFERENCE_SOURCE_TEMPLATE"
    # FR-023 — a dependency's metamodelVersion major differs from this toolchain's.
    ERR_DEPENDENCY_METAMODEL_INCOMPATIBLE = "ERR_DEPENDENCY_METAMODEL_INCOMPATIBLE"
    # FR-023 — `meta deps check` / `verify --deps` found the installed dependency differs
    # from the committed snapshot.
    ERR_DEPENDENCY_UPSTREAM_DRIFT = "ERR_DEPENDENCY_UPSTREAM_DRIFT"
    # FR-016 / ADR-0018 — per-kind physical-name aliases on source.rdb.
    ERR_PHYSICAL_NAME_KIND_MISMATCH = "ERR_PHYSICAL_NAME_KIND_MISMATCH"
    ERR_PHYSICAL_NAME_MULTIPLE = "ERR_PHYSICAL_NAME_MULTIPLE"
    # FR-037 R1 — field-level @mutability cross-attribute rules.
    ERR_MUTABILITY_AUTOSET_CONFLICT = "ERR_MUTABILITY_AUTOSET_CONFLICT"
    ERR_MUTABILITY_DOWNGRADE = "ERR_MUTABILITY_DOWNGRADE"
    ERR_READONLY_ASSIGNED_PRIMARY = "ERR_READONLY_ASSIGNED_PRIMARY"
    # FR-015 — source.rdb @parameterRef typed-input validation. Cross-language
    # vocabulary; Python loader does not emit these yet, but the enum tracks
    # the shared corpus codes.
    ERR_PARAMETER_REF_UNRESOLVED = "ERR_PARAMETER_REF_UNRESOLVED"
    ERR_PARAMETER_REF_NOT_VALUE_OBJECT = "ERR_PARAMETER_REF_NOT_VALUE_OBJECT"
    ERR_PARAMETER_REF_ON_NON_CALLABLE_KIND = "ERR_PARAMETER_REF_ON_NON_CALLABLE_KIND"
    # #185 — a field forwarding another field's value via origin.passthrough must
    # declare the SAME field.<subType> and array-ness as its resolved @from source
    # (a passthrough forwards the value unchanged). A differing subType or array-ness
    # → this error, unless @convert: true acknowledges a deliberate type change. This
    # GENERALIZES and RETIRES the FR-015-narrow ERR_PARAMETER_REF_PASSTHROUGH_TYPE_
    # MISMATCH (the origin-paths pass runs over every object, value hosts included).
    ERR_PASSTHROUGH_TYPE_MISMATCH = "ERR_PASSTHROUGH_TYPE_MISMATCH"
    # FR-014 — TPH discriminator cross-attribute validation. Cross-language
    # vocabulary; Python loader does not emit these yet.
    ERR_DISCRIMINATOR_FIELD_NOT_FOUND = "ERR_DISCRIMINATOR_FIELD_NOT_FOUND"
    ERR_DISCRIMINATOR_VALUE_DUPLICATE = "ERR_DISCRIMINATOR_VALUE_DUPLICATE"
    ERR_DISCRIMINATOR_VALUE_MISSING = "ERR_DISCRIMINATOR_VALUE_MISSING"
    ERR_DISCRIMINATOR_VALUE_TYPE_MISMATCH = "ERR_DISCRIMINATOR_VALUE_TYPE_MISMATCH"
    # Cross-language vocabulary for features other ports added (FR-003 storage, FR-004 template);
    # the Python loader does not emit these yet, but the enum tracks the shared corpus codes.
    ERR_INVALID_TEMPLATE = "ERR_INVALID_TEMPLATE"
    # A template.prompt's @payloadRef object reaches a credential field (@secret / view.password).
    ERR_PROMPT_PAYLOAD_CREDENTIAL = "ERR_PROMPT_PAYLOAD_CREDENTIAL"
    # ADR-0076 — a @renamedFrom entry names something that is in use now, or that two items claim.
    ERR_RENAMED_FROM_IN_USE = "ERR_RENAMED_FROM_IN_USE"
    # ADR-0076 — a member's old name in @renamedFrom is a member of another item.
    ERR_RENAMED_FROM_OTHER_OWNER = "ERR_RENAMED_FROM_OTHER_OWNER"
    # ADR-0075 — view groups (`group.views`) and places (`place.page`).
    ERR_GROUP_VIEW_UNRESOLVED = "ERR_GROUP_VIEW_UNRESOLVED"
    ERR_GROUP_VIEW_AMBIGUOUS = "ERR_GROUP_VIEW_AMBIGUOUS"
    ERR_GROUP_EXTENDS_NOT_GROUP = "ERR_GROUP_EXTENDS_NOT_GROUP"
    ERR_GROUP_EXTENDS_CYCLE = "ERR_GROUP_EXTENDS_CYCLE"
    ERR_GROUP_NESTING_CYCLE = "ERR_GROUP_NESTING_CYCLE"
    ERR_PLACE_UNRESOLVED = "ERR_PLACE_UNRESOLVED"
    # Two fields of one stored object resolve to the same PHYSICAL column (snake_case
    # folds `userId` and `userID` together, or two fields share an @column).
    ERR_COLUMN_NAME_COLLISION = "ERR_COLUMN_NAME_COLLISION"
    # ADR-0079: two fields of one object resolve to the same effective JSON name
    # (declared @jsonName or defaulted from field.name).
    ERR_JSON_NAME_COLLISION = "ERR_JSON_NAME_COLLISION"
    ERR_STORAGE_FLATTENED_ARRAY = "ERR_STORAGE_FLATTENED_ARRAY"
    ERR_ENUM_VALUE_EXCEEDS_MAX_LENGTH = "ERR_ENUM_VALUE_EXCEEDS_MAX_LENGTH"
    ERR_ENUM_MAX_LENGTH_WITH_INT_VALUE_MAP = "ERR_ENUM_MAX_LENGTH_WITH_INT_VALUE_MAP"
    ERR_SEQUENCE_WITHOUT_INCREMENT = "ERR_SEQUENCE_WITHOUT_INCREMENT"
    ERR_SEQUENCE_START_OUT_OF_RANGE = "ERR_SEQUENCE_START_OUT_OF_RANGE"
    # A CHECK-generating validator or field.enum sets @dbCheck: false and @constraintName.
    ERR_CONSTRAINT_NAME_WITHOUT_CHECK = "ERR_CONSTRAINT_NAME_WITHOUT_CHECK"
    # A cross-field validator (enforced only by its CHECK) sets @dbCheck: false.
    ERR_CROSS_FIELD_WITHOUT_CHECK = "ERR_CROSS_FIELD_WITHOUT_CHECK"
    # A field sets both @default (a plain value) and @dbDefault (a SQL expression).
    ERR_DEFAULT_AND_DB_DEFAULT = "ERR_DEFAULT_AND_DB_DEFAULT"
    ERR_FLATTENED_COLUMN_PREFIX_WITHOUT_FLATTENED_STORAGE = (
        "ERR_FLATTENED_COLUMN_PREFIX_WITHOUT_FLATTENED_STORAGE"
    )
    ERR_STORAGE_WITHOUT_OBJECT_REF = "ERR_STORAGE_WITHOUT_OBJECT_REF"
    # ADR-0013: a field.object REQUIRES @objectRef (open/untyped JSON uses the
    # physical @dbColumnType: jsonb escape hatch on field.string).
    ERR_OBJECT_FIELD_WITHOUT_OBJECT_REF = "ERR_OBJECT_FIELD_WITHOUT_OBJECT_REF"
    ERR_PARTIAL_UNRESOLVED = "ERR_PARTIAL_UNRESOLVED"
    ERR_REQUIRED_SLOT_UNUSED = "ERR_REQUIRED_SLOT_UNUSED"
    ERR_VAR_NOT_ON_PAYLOAD = "ERR_VAR_NOT_ON_PAYLOAD"
    # Codegen (ADR-0044): two value-object FQNs in one payload artifact derive the same
    # emitted record name even after package-qualification. Peer of ERR_VAR_NOT_ON_PAYLOAD.
    ERR_PAYLOAD_NAME_COLLISION = "ERR_PAYLOAD_NAME_COLLISION"
    # Codegen: two DISTINCT entities/projections in one generation run pluralize to the
    # SAME API-surface collection name (route path, generated router/finder names) —
    # e.g. "Address" and "Addresses" both resolving to "Addresses". A codegen-time (not
    # loader) error, peer of ERR_PAYLOAD_NAME_COLLISION: refused rather than silently
    # letting one entity's route win.
    ERR_COLLECTION_NAME_COLLISION = "ERR_COLLECTION_NAME_COLLISION"
    ERR_OUTPUT_TAG_MISSING = "ERR_OUTPUT_TAG_MISSING"
    # ADR-0061 template engines: a Jinja reference the check cannot settle statically, a
    # body that does not parse, and a body written for an engine a port does not ship.
    ERR_TEMPLATE_NOT_STATIC = "ERR_TEMPLATE_NOT_STATIC"
    ERR_TEMPLATE_SYNTAX = "ERR_TEMPLATE_SYNTAX"
    ERR_TEMPLATE_ENGINE_UNSUPPORTED = "ERR_TEMPLATE_ENGINE_UNSUPPORTED"
    # SP-H Unit9 — @filterable: true on a field subtype with no filter-operator
    # band (e.g. field.object). Would silently generate an empty-ops filter.
    ERR_FILTERABLE_UNSUPPORTED_SUBTYPE = "ERR_FILTERABLE_UNSUPPORTED_SUBTYPE"
    # #335 Half B — @sortable: true on an array field or a subtype with no
    # filter-operator band (e.g. field.object). Would silently emit a sort
    # entry over a column no dialect can ORDER BY.
    ERR_SORTABLE_UNSUPPORTED_SUBTYPE = "ERR_SORTABLE_UNSUPPORTED_SUBTYPE"
    # #335 Half A — a whole-object @agg:collect (no @of; the carrying field.object
    # rolls related rows up as its declared @objectRef value object) is malformed:
    # carrier is not a field.object with @objectRef, @via absent, @distinct declared
    # (refused — a no-op whenever the value object carries the primary key), an
    # @orderBy key not on the @via TERMINAL entity, or a member's declared type
    # disagreeing with the matched terminal field's. Distinct from ERR_INVALID_ORIGIN
    # so a fixture can tell this arm from a loader that still requires @of.
    ERR_COLLECT_WHOLE_OBJECT = "ERR_COLLECT_WHOLE_OBJECT"
    # #335 Half A — a whole-object @agg:collect's value-object member has no
    # matching field (by name) on the @via terminal entity. The lowering
    # projects exactly the declared members; failing open here is how #270
    # turned a curated value object into the full entity.
    ERR_COLLECT_MEMBER_UNRESOLVED = "ERR_COLLECT_MEMBER_UNRESOLVED"
    # ADR-0023 — a registration was attempted against a registry sealed after its
    # agreed metamodel-provider bootstrap. Codegen cannot invent metamodel attrs.
    ERR_REGISTRY_SEALED = "ERR_REGISTRY_SEALED"
    # ADR-0042 — a field.object / field.map @objectRef does not resolve to any
    # object in the loaded tree (a dangling target). Bare refs resolve
    # package-locally (referrer's package, else root-level); FQN refs resolve
    # exactly — a bare cross-package ref no longer binds elsewhere. Supersedes the
    # retired ADR-0041 ERR_AMBIGUOUS_REF (bare = package-local ⇒ ambiguity is
    # unreachable, so every unresolved ref fails closed with its per-attr code).
    ERR_UNRESOLVED_OBJECT_REF = "ERR_UNRESOLVED_OBJECT_REF"
    # spec/metamodel-definitions.md — the reference facet's default codes: the value
    # resolves to nothing, or to a node of the wrong type or subtype.
    ERR_REF_UNRESOLVED = "ERR_REF_UNRESOLVED"
    ERR_REF_WRONG_KIND = "ERR_REF_WRONG_KIND"
    # ADR-0070 — the systems vocabulary's wrong-system codes: a grant on another
    # system's resource, an app running as another system's role.
    ERR_GRANT_CROSSES_SYSTEM = "ERR_GRANT_CROSSES_SYSTEM"
    ERR_RUNSAS_OTHER_SYSTEM = "ERR_RUNSAS_OTHER_SYSTEM"
    # A role or grant presenting another system's credential; a grant.api naming an
    # operation its API does not declare.
    ERR_CREDENTIAL_OTHER_SYSTEM = "ERR_CREDENTIAL_OTHER_SYSTEM"
    ERR_GRANT_OPERATION_UNKNOWN = "ERR_GRANT_OPERATION_UNKNOWN"
    # ADR-0070 Amendment 9 — a job triggering on another system's queue/objectStore,
    # or a service role holding a token whose @heldBy does not name that role's system.
    ERR_TRIGGER_OTHER_SYSTEM = "ERR_TRIGGER_OTHER_SYSTEM"
    ERR_TOKEN_NOT_HELD_BY_SYSTEM = "ERR_TOKEN_NOT_HELD_BY_SYSTEM"
    # FR-033 — strict structural-placement vocabulary. ERR_CHILD_NOT_ALLOWED: a
    # structural child (field/identity/source/validator/… — not an attr) is placed
    # under a parent whose registered childRules do not admit it (the structural
    # analogue of ERR_UNKNOWN_ATTR; strict-load only). ERR_INVALID_METAMODEL_
    # CONSTRAINT: a provider set's merged constraint graph contains a contradiction
    # (dangling/unsatisfiable/bad-cardinality/closed-set-clash/cycle/attr conflict).
    # Cross-language vocabulary; the Python loader does not emit these yet, but the
    # enum tracks the shared corpus codes (S-B2 manifest scoping tightens placement;
    # the validate()-time structural enforcement is the next sub-step).
    ERR_CHILD_NOT_ALLOWED = "ERR_CHILD_NOT_ALLOWED"
    ERR_INVALID_METAMODEL_CONSTRAINT = "ERR_INVALID_METAMODEL_CONSTRAINT"
    # #208 — DDL-ownership escape valves (source.rdb @sql / @unmanaged).
    # ERR_SQL_BODY_WITH_UNMANAGED: @sql AND @unmanaged declared on the SAME
    # source — the two mutually exclusive non-default DDL-ownership states.
    # ERR_SQL_BODY_ON_WRITABLE_KIND: @sql set on a writable @kind ("table", the
    # default) — @sql is legal only on a read-only kind; a writable table is
    # either fully modeled or @unmanaged, never opaque-bodied.
    # ERR_ORIGIN_UNDER_SQL_BODY: an origin.*-bearing (derived) own field, or an
    # object.projection @filter (#207), under an @sql host — two sources of
    # truth for the same body. (R6's WARN_ORIGIN_UNDER_UNMANAGED sibling — an
    # origin.*-bearing field under an @unmanaged host — is a warning, not an
    # error code; it lives in the envelope-warnings channel.)
    ERR_SQL_BODY_WITH_UNMANAGED = "ERR_SQL_BODY_WITH_UNMANAGED"
    ERR_SQL_BODY_ON_WRITABLE_KIND = "ERR_SQL_BODY_ON_WRITABLE_KIND"
    ERR_ORIGIN_UNDER_SQL_BODY = "ERR_ORIGIN_UNDER_SQL_BODY"
    # #246 — a field.enum both extends a shared package-level abstract enum and
    # declares its own @values. One shared enum type has one member set — the
    # own @values would be silently dropped in codegen. Remove the own @values
    # to inherit the shared set, or extend a concrete (non-shared) enum instead.
    ERR_ENUM_EXTENDS_VALUES_CONFLICT = "ERR_ENUM_EXTENDS_VALUES_CONFLICT"
    # Two declared members of one field.enum normalize to the same key under the
    # default `@normalize: strip`; rename a member or set `collapse` / `none`.
    ERR_ENUM_NORMALIZE_COLLISION = "ERR_ENUM_NORMALIZE_COLLISION"
    ERR_UNKNOWN = "ERR_UNKNOWN"


class MetaError:
    """A loader error. ``code`` is the conformance-compared value; ``message`` is human text.

    FR5a / ADR-0009: ``envelope`` is the structured provenance envelope every
    cross-language port emits — populated by the parser (JSON tree-walk) and by
    validation passes that have access to a node's ``source``. Legacy ``source``
    (the file path) / ``path`` remain for backward-compat (the conformance
    adapter only inspects ``code``); new sites should pass ``envelope``.
    """

    def __init__(
        self,
        message: str,
        code: ErrorCode = ErrorCode.ERR_UNKNOWN,
        source: str | None = None,
        path: str | None = None,
        envelope: Optional[ErrorSource] = None,
        provider_code: str | None = None,
    ) -> None:
        self.message = message
        self.code = code
        self.source = source
        self.path = path
        self.envelope = envelope
        # A loader code a provider named that is not an ``ErrorCode`` member (a reference
        # facet's ``errorCode`` or ``wrongSystemCode``, such as ``ERR_GRANT_CROSSES_SYSTEM``).
        # ``code`` is then ``ERR_UNKNOWN``. ``None`` for a built-in code.
        self.provider_code = provider_code

    @property
    def code_name(self) -> str:
        """The code as the provider spelled it: ``provider_code`` when set, else ``code``'s name."""
        if self.provider_code is not None:
            return self.provider_code
        return str(getattr(self.code, "value", self.code))

    def __repr__(self) -> str:
        return f"MetaError({self.code_name}: {self.message!r})"


class ParseError(Exception):
    """Raised by the parser in strict mode; carries a code."""

    def __init__(self, message: str, code: ErrorCode = ErrorCode.ERR_UNKNOWN) -> None:
        super().__init__(message)
        self.code = code
