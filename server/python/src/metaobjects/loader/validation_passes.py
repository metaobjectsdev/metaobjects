"""Loader validation passes — run after super-resolution, before freeze (ADR-0002).

Errors are cross-node checks that cannot live on a single node. Each pass
appends to `errors` (list[MetaError]) or `warnings` (list[str]).
Error message text is free; error CODES are the conformance contract.
Warning strings are byte-identical to the expected-warnings fixtures.
"""
from __future__ import annotations

import json
import math
import re
from collections.abc import Mapping
from typing import Any, Callable, NamedTuple

from ..errors import ErrorCode, MetaError
from ..source.error_source import LoaderWarning
from .validate_source_physical_names import validate_source_physical_names
from .validate_enum_normalize_ambiguity import (
    validate_enum_normalize_ambiguity,
    validate_enum_normalize_collision,
)
from .validate_field_mutability import validate_field_mutability
from .validate_discriminator import validate_discriminator
from .validate_source_parameter_ref import validate_source_parameter_ref
from .validate_source_escapes import validate_source_escapes
from .prompt_payload_credential import credentials_reached_by
from .validate_credentials import validate_credentials, validate_token_holds
from .validate_groups import validate_groups
from .validate_renamed_from import validate_renamed_from
from .validate_places import validate_places
from .validate_reporting import validate_reporting
from .validate_rules import validate_rules
from ..codegen.runtime.duration_wire import DURATION_RE
from ..meta.core.reporting.reporting_constants import (
    FILTER_RELATIVE_NOW,
    FILTER_RELATIVE_START_OF,
    ISO_DURATION_RE,
    RELATIVE_START_OF_UNITS,
)
from ..meta.core.field.field_constants import (
    ENUM_MEMBER_PATTERN,
    FIELD_ATTR_COERCE_DEFAULT,
    FIELD_ATTR_COLUMN,
    FIELD_ATTR_DEFAULT,
    FIELD_ATTR_INT_VALUE_MAP,
    FIELD_ATTR_STRING_VALUE_MAP,
    FIELD_ATTR_MAX_LENGTH,
    FIELD_ATTR_OBJECT_REF,
    FIELD_ATTR_REQUIRED,
    FIELD_ATTR_SORTABLE,
    FIELD_ATTR_FLATTENED_COLUMN_PREFIX,
    STORAGE_FLATTENED,
    STORAGE_JSONB,
    FIELD_ATTR_STORAGE,
    FIELD_ATTR_VALUE_TYPE,
    FIELD_ATTR_VALUES,
    FIELD_SUBTYPE_BOOLEAN,
    FIELD_SUBTYPE_CURRENCY,
    FIELD_SUBTYPE_DATE,
    FIELD_SUBTYPE_DECIMAL,
    FIELD_SUBTYPE_DOUBLE,
    FIELD_SUBTYPE_ENUM,
    FIELD_SUBTYPE_FLOAT,
    FIELD_SUBTYPE_INT,
    FIELD_SUBTYPE_LONG,
    FIELD_SUBTYPE_INET,
    FIELD_SUBTYPE_DURATION,
    FIELD_SUBTYPE_MAP,
    FIELD_SUBTYPE_OBJECT,
    FIELD_SUBTYPE_STRING,
    FIELD_SUBTYPE_TIME,
    FIELD_SUBTYPE_TIMESTAMP,
    FIELD_SUBTYPE_URI,
    FIELD_SUBTYPE_UUID,
)
from ..meta.core.field.meta_field import is_shared_enum_declaration
from ..meta.persistence.db.db_constants import (
    DB_COLUMN_TYPE_JSONB,
    DB_COLUMN_TYPE_UUID,
    FIELD_ATTR_DB_COLUMN_TYPE,
    FIELD_ATTR_DB_DEFAULT,
    VALID_DB_COLUMN_TYPES,
    DB_COLUMN_TYPE_SIZED_SPELLINGS,
    parse_db_column_type,
)
from ..meta.core.object.collection_names import collection_name_of
from ..meta.core.object.meta_object import MetaObject
from ..meta.core.relationship.meta_relationship import MetaRelationship
from ..meta.core.renames.renames_constants import ATTR_RENAMED_FROM
from ..meta.meta_data import MetaData
from ..meta.persistence.source.meta_source import MetaSource
from ..meta.persistence.source.source_constants import (
    SOURCE_KIND_VIEW,
    SOURCE_READ_ONLY_KINDS,
    SOURCE_ROLE_PRIMARY,
    SOURCE_SUBTYPE_RDB,
)
from ..meta.core.attr.attr_constants import (
    ATTR_SUBTYPE_INT_MAP,
    ATTR_SUBTYPE_PROPERTIES,
    ATTR_SUBTYPE_STRINGARRAY,
)
from ..registry import AttrSchema, ChildRule, TypeRegistry
from ..shared.base_types import (
    TYPE_ATTR,
    TYPE_FIELD,
    TYPE_GROUP,
    TYPE_IDENTITY,
    TYPE_INDEX,
    TYPE_LAYOUT,
    TYPE_OBJECT,
    TYPE_ORIGIN,
    TYPE_RELATIONSHIP,
    TYPE_SEGMENT,
    TYPE_REQUIREMENT,
    TYPE_SOURCE,
    TYPE_TEMPLATE,
    TYPE_VALIDATOR,
    TYPE_VIEW,
)
from ..meta.presentation.screens.screens_constants import GROUP_SUBTYPE_VIEWS
from ..meta.template import template_constants as tc
from ..meta.presentation.layout.layout_constants import (
    LAYOUT_ATTR_DEFAULT_SORT_FIELD,
    LAYOUT_ATTR_FILTER,
    LAYOUT_SUBTYPE_DATA_GRID,
)
from ..meta.persistence.origin.origin_constants import (
    AGG_ALL,
    AGG_ANY,
    AGG_COLLECT,
    ASSEMBLY_ORIGIN_SUBTYPES,
    COLUMN_VALUE_AGGREGATES,
    ORIGIN_ATTR_AGG,
    ORIGIN_ATTR_CONVERT,
    ORIGIN_ATTR_DISTINCT,
    ORIGIN_ATTR_EXPR,
    ORIGIN_ATTR_ARGS,
    ORIGIN_ATTR_FILTER,
    ORIGIN_ATTR_FROM,
    ORIGIN_ATTR_FUNCTION,
    ORIGIN_ATTR_PARAMS,
    ORIGIN_ATTR_RETURNS,
    ORIGIN_ATTR_SCHEMA,
    ORIGIN_FUNCTION_IDENTIFIER,
    ORIGIN_ATTR_SEGMENT,
    CORRELATED_FILTER_OPS,
    FILTER_OP_IS_DISTINCT_FROM,
    FILTER_OP_IS_NOT_DISTINCT_FROM,
    FILTER_OPERAND_FIELD,
    ORIGIN_ATTR_OF,
    ORIGIN_ATTR_ORDER_BY,
    ORIGIN_ATTR_VIA,
    ORIGIN_SUBTYPE_AGGREGATE,
    ORIGIN_SUBTYPE_COMPUTED,
    ORIGIN_SUBTYPE_FIRST,
    ORIGIN_SUBTYPE_FUNCTION,
    ORIGIN_SUBTYPE_PASSTHROUGH,
)
from ..meta.core.relationship.relationship_constants import (
    CARDINALITY_MANY,
    CARDINALITY_ONE,
    RELATIONSHIP_ATTR_CARDINALITY,
    RELATIONSHIP_ATTR_OBJECT_REF,
    RELATIONSHIP_ATTR_SOURCE_REF_FIELD,
    RELATIONSHIP_ATTR_SYMMETRIC,
    RELATIONSHIP_ATTR_THROUGH,
)
from ..meta.core.identity.identity_constants import (
    IDENTITY_SUBTYPE_REFERENCE,
    IDENTITY_REFERENCE_ATTR_REFERENCES,
    IDENTITY_REFERENCE_ATTR_ENFORCE,
)
from ..shared.separators import PACKAGE_SEP
from ..meta.core.object.object_constants import (
    OBJECT_PROJECTION_ATTR_GRAIN,
    OBJECT_PROJECTION_ATTR_GRAIN_ORDINAL,
    OBJECT_PROJECTION_ATTR_UNION,
    OBJECT_PROJECTION_ATTR_UNION_ALL,
    OBJECT_SUBTYPE_ENTITY,
    OBJECT_SUBTYPE_PROJECTION,
    OBJECT_SUBTYPE_VALUE,
)
from ..meta.core.identity.identity_constants import (
    IDENTITY_ATTR_FIELDS,
    IDENTITY_SUBTYPE_SECONDARY,
)
from ..meta.core.index.index_constants import INDEX_ATTR_FIELDS, INDEX_SUBTYPE_LOOKUP
from ..meta.persistence.db.db_constants import (
    IDENTITY_SECONDARY_ATTR_EXPR as IDENTITY_ATTR_EXPR,
)
from ..source import resolved_source
from ..naming_refs import did_you_mean_hint, resolve_object_ref, referrer_package_of, split_child_tail, owner_candidate_keys, RefOverDropError
from ..naming_refs import ref_target as bound_ref_target
from ..meta.core.field.flattened_member import resolve_flattened_member
from ..meta.core.object.effective_projection_filter import effective_projection_filter
from ..meta.core.relationship.filter_path import resolve_filter_path
from ..meta.core.relationship.relationship_references import (
    format_reference_candidates,
    match_reference_by_source_ref_field,
    reference_candidates_for,
    reference_fields,
    resolve_relationship_reference,
)
# Rule (f) runs the REAL M:N derivation so the loader and codegen cannot drift.
from ..meta.core.relationship.derive_m2m_fields import M2MDerivationError, derive_m2m_fields

# A subtype-specific template attr is valid ONLY on the subtype(s) it is registered
# for. The metamodel registers these per-subtype (see the core_types template block),
# but the lenient loader does not reject a misplaced one — _validate_templates does.
# Mirrors the per-subtype TEMPLATE_ATTRS_MAP split across the other ports.
# #237: @maxTokens is registered on BOTH prompt AND toolcall (a vendor-agnostic token
# budget), so the value is a SET of allowed subtypes, not a single one.
_TEMPLATE_SUBTYPE_ONLY_ATTRS: dict[str, frozenset[str]] = {
    tc.TEMPLATE_ATTR_MAX_TOKENS: frozenset({tc.TEMPLATE_SUBTYPE_PROMPT, tc.TEMPLATE_SUBTYPE_TOOLCALL}),
    tc.TEMPLATE_ATTR_REQUIRED_SLOTS: frozenset({tc.TEMPLATE_SUBTYPE_PROMPT}),
    tc.TEMPLATE_ATTR_MODEL: frozenset({tc.TEMPLATE_SUBTYPE_PROMPT}),
    tc.TEMPLATE_ATTR_RESPONSE_REF: frozenset({tc.TEMPLATE_SUBTYPE_PROMPT}),
    # ADR-0052 / ADR-0053 — the inbound half belongs to template.prompt.
    tc.TEMPLATE_ATTR_PROMPT_STYLE: frozenset({tc.TEMPLATE_SUBTYPE_PROMPT}),
    tc.TEMPLATE_ATTR_RESPONSE_FORMAT: frozenset({tc.TEMPLATE_SUBTYPE_PROMPT}),
    tc.TEMPLATE_ATTR_KIND: frozenset({tc.TEMPLATE_SUBTYPE_OUTPUT}),
    tc.TEMPLATE_ATTR_SUBJECT_REF: frozenset({tc.TEMPLATE_SUBTYPE_OUTPUT}),
    tc.TEMPLATE_ATTR_HTML_BODY_REF: frozenset({tc.TEMPLATE_SUBTYPE_OUTPUT}),
    tc.TEMPLATE_ATTR_TEXT_BODY_REF: frozenset({tc.TEMPLATE_SUBTYPE_OUTPUT}),
    tc.TEMPLATE_ATTR_TOOL_NAME: frozenset({tc.TEMPLATE_SUBTYPE_TOOLCALL}),
}

_PROPERTIES_SCALAR_HINT = "each value must be a single text, number or true/false"

# ---------------------------------------------------------------------------
# Public entry point
# ---------------------------------------------------------------------------


def run_validations(
    root: MetaData,
    registry: TypeRegistry,
    errors: list[MetaError],
    warnings: list[str],
    envelope_warnings: list[LoaderWarning] | None = None,
    strict: bool = False,
) -> None:
    """Run all validation passes in order.

    Passes are designed to be additive: later tasks add passes here.

    ``envelope_warnings`` (optional) — FR5c-style envelope warning channel for
    validation passes that produce envelope-shaped warnings (e.g. FR-016's
    ``WARN_LEGACY_PHYSICAL_NAME_ALIAS``). When ``None``, those passes still
    push the warning code onto the legacy ``warnings`` channel so existing
    consumers see something.
    """
    _validate_attr_schema(root, registry, errors, strict)
    # ADR-0076 -- @renamedFrom: legal keys, full old names, none in use, none claimed twice,
    # a member's old name in its own object.
    validate_renamed_from(root, registry, errors)
    _validate_enum_values(root, errors)
    _validate_field_defaults(root, errors)
    _validate_db_column_type(root, errors)
    _validate_datagrid_sort_fields(root, errors)
    _validate_datagrid_filter_values(root, errors)
    # #207 — object.projection view-level @filter reference validation.
    _validate_projection_filter(root, errors)
    # Origin @segment names a segment of the related entity; a correlated @filter operand names
    # a base-row field.
    _validate_origin_segments_and_correlation(root, errors)
    # rc.21 part B — @union shapes and @grain projections.
    _validate_projection_union_and_grain(root, errors)
    # FR-044 — the reporting vocabulary (dimension / measure / segment /
    # object.report) and relative-date filter values (rules D1-F2).
    validate_reporting(root, errors)
    # ADR-0066 — business rules: operations and lifecycles.
    validate_rules(root, errors)
    # ADR-0070 Amendment 3 -- a credential has one issuer; its @maxAge is a duration.
    validate_credentials(root, errors)
    validate_groups(root, errors)
    validate_token_holds(root, errors)
    validate_places(root, errors)
    _validate_origin_paths(root, errors)
    # FR-024 B6 — an entity's origin-bearing field needs a read-capable source.
    _validate_derived_field_providability(root, errors)
    # rc.21 part B fix round 2 (N3): a derived field that depends on itself has no SQL.
    _validate_derived_cycles(root, errors)
    _validate_relationships(root, errors)
    # Rule (e) (#368) — registered alongside _validate_relationships (the M:N
    # slim-vocabulary pass, rule (d)): same deferred-resolution timing (after
    # all files load + extends resolution).
    _validate_one_side_reference_resolution(root, errors)
    # Rule (f) — a M:N junction must PAIR: one identity.reference to the
    # navigating entity, one to the @objectRef target. Rule (d) checks only
    # that there are TWO references, never what they point at, so an
    # unpairable junction loaded clean and then failed differently in every
    # port's codegen — a silent missing route in TS/C#, a failed build in
    # Java/Kotlin/Python.
    _validate_m2m_junction_pairing(root, errors)
    # Phase 2 — validation DERIVED FROM THE TYPE REGISTRY: each node's TypeDefinition
    # carries its reference descriptors (relationship @objectRef, identity.reference
    # @references for core; a downstream provider's type carries its own) + validator,
    # run as one recursive walk over a built-once symbol table.
    if registry is not None:
        from .registered_validation import run as _run_registered
        errors.extend(_run_registered(root, registry))
    _validate_one_primary_source(root, errors)
    # #208 — source.rdb @sql / @unmanaged DDL-ownership escape valves (R1-R6).
    # Wired AFTER the source-roles pass (_validate_one_primary_source), per
    # the shared cross-port fan-out contract.
    validate_source_escapes(root, errors, envelope_warnings, warnings)
    # FR-016 / ADR-0018 — per-kind physical-name aliases on source.rdb.
    validate_source_physical_names(root, errors, envelope_warnings, warnings)
    # FR-013 — field-level @readOnly cross-attribute rules.
    validate_field_mutability(root, errors, envelope_warnings, warnings)
    # Authoring guard — a field.enum vocabulary ambiguous under the default
    # @normalize: strip. WARN_ENUM_NORMALIZE_AMBIGUOUS.
    validate_enum_normalize_ambiguity(root, envelope_warnings, warnings)
    # Two members folding to one key under `strip` — ERR_ENUM_NORMALIZE_COLLISION.
    validate_enum_normalize_collision(root, errors)
    # FR-014 — TPH discriminator cross-attribute rules.
    validate_discriminator(root, errors)
    # FR-015 — source.rdb @parameterRef typed-input rules.
    validate_source_parameter_ref(root, errors)
    _validate_field_object_storage(root, errors)
    # field.enum @maxLength — every member fits; refused with @intValueMap.
    _validate_enum_max_length(root, errors)
    # identity.primary @sequenceStart / @sequenceName need @generation "increment".
    _validate_identity_sequence(root, errors)
    # cross-field validators — exactlyOne names two or more fields;
    # @condition names entity fields.
    _validate_cross_field_validators(root, errors, strict)
    # @dbCheck: false with @constraintName names a CHECK that is never created.
    _validate_db_check(root, errors)
    _validate_db_default(root, errors)
    # field.map — exactly one of @valueType (scalar) or @objectRef (VO), and
    # @valueType (when set) must name a known scalar subtype.
    _validate_field_map(root, errors)
    _validate_templates(root, errors)
    # ADR-0042 — the cross-package ambiguity pass (ERR_AMBIGUOUS_REF) is RETIRED.
    # A bare reference now resolves package-locally (referrer's package, else
    # root-level) at every ref site via resolve_object_ref, so cross-package
    # ambiguity is unreachable; an unresolved ref fails closed with its per-attr
    # code (ERR_INVALID_RELATIONSHIP / ERR_INVALID_REFERENCE / ERR_UNRESOLVED_
    # OBJECT_REF / ERR_INVALID_ORIGIN / ERR_INVALID_TEMPLATE).
    _validate_subtype_rules(root, errors, warnings)
    # FR-024 B3 — projection identity pass-through + key correspondence.
    _validate_identity_passthrough(root, errors)
    _validate_max_occurs(root, registry, errors)
    _validate_filterable_has_index(root, warnings)
    # SP-H Unit9 — @filterable on a subtype with no operator band, or an array → error.
    _validate_filterable_has_supported_ops(root, errors)
    # #335 Half B — @sortable on an array field, or a subtype with no operator band → error.
    _validate_sortable_has_supported_subtype(root, errors)
    _validate_index_lookup_fields(root, errors)
    # Two fields of one stored object resolving to the same physical column.
    _validate_column_name_collisions(root, errors)
    # ADR-0079: non-empty @jsonName and per-object JSON name uniqueness.
    _validate_json_name_collisions(root, errors)
    # FR-039 -- a retired requirement carries no @implementedBy (refused, not exempted,
    # so the dangling-ref class is unreachable) and @supersededBy is legal only there.
    _validate_retired_requirement_links(root, errors)


# ---------------------------------------------------------------------------
# Walk helper
# ---------------------------------------------------------------------------


def _walk(root: MetaData) -> list[MetaData]:
    """Return all authored nodes in the tree (BFS order, including root)."""
    # ADR-0039 sanctioned own: the tree-walk visits each DECLARED node once at its
    # declaration site (own children); inherited nodes are validated where declared.
    # Mirrors the TS validation walk (`node.ownChildren()`).
    result: list[MetaData] = []
    queue: list[MetaData] = [root]
    while queue:
        node = queue.pop(0)
        result.append(node)
        queue.extend(node.own_children())
    return result


# ---------------------------------------------------------------------------
# Pass: attr-schema validation
# ---------------------------------------------------------------------------
# Three checks per node:
#   1. Required attrs present (checks effective attr set — inherited attrs satisfy
#      the requirement, mirroring the TS reference in attr-schema-validate.ts).
#   2. Type check: for each OWN attr whose name matches a schema, validate the
#      stored (post-desugar) value type against schema.value_type.
#   3. Allowed-values check: for own attrs with a matching schema that declares
#      allowed_values, the value must be a member.


def _type_ok(value: object, value_type: str) -> bool:
    """Return True if *value* matches *value_type* (an attr subtype name)."""
    if value_type == "int":
        return isinstance(value, int) and not isinstance(value, bool)
    if value_type == "long":
        return isinstance(value, int) and not isinstance(value, bool)
    if value_type == "double":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if value_type == "boolean":
        return isinstance(value, bool)
    if value_type == "string":
        return isinstance(value, str)
    if value_type == "stringarray":
        return isinstance(value, list)
    if value_type in ("filter", "properties", "expression"):
        # Object-typed attrs must be a dict (not a string, not an array).
        # A legacy-string @filter (not desugared to a dict) is invalid:
        # FilterAttr.desugar only applies when the input IS a dict; if a string
        # was passed it remains a str. Mirrors C# ValueMatchesType (properties
        # + filter both require IReadOnlyDictionary) — feeds the FR-010
        # @enumAlias/@enumDoc shape guard.
        # #195: a non-object origin.computed @expr (e.g. a raw-SQL string) likewise
        # fails here → ERR_BAD_ATTR_VALUE, matching TS + Java (fail-closed); an object
        # @expr then flows to the closed-grammar check in the origin pass.
        return isinstance(value, dict)
    if value_type == ATTR_SUBTYPE_INT_MAP:
        # attr.intMap (int-backed-enum-values plan): an object whose every member
        # value is an integer (e.g. field.enum's @intValueMap). This port has no
        # per-attr-class validateValue dispatch (that's TS's architecture); the
        # generic shape check lives here, mirroring C#'s ValueMatchesType
        # ATTR_SUBTYPE_INT_MAP case. field.enum's own key-set/uniqueness content
        # rules run separately in _validate_enum_values (Rule 4), which skips
        # re-reporting a non-integer member already caught here.
        #
        # Final-review fix: also bound every value to the 32-bit signed int range
        # (inclusive) — the eventual DB column for an int-backed enum is a 32-bit
        # Postgres/SQLite `integer` (design doc D5), matching Java's
        # IntMapAttribute#setValueAsString bound check exactly. Python ints have
        # no fixed width, so this is the only place that boundary is enforced.
        return isinstance(value, dict) and all(
            isinstance(v, int)
            and not isinstance(v, bool)
            and -2147483648 <= v <= 2147483647
            for v in value.values()
        )
    # Unknown value types (e.g. "class") — allow anything.
    return True


def _node_label(node: MetaData) -> str:
    head = f"{node.type}.{node.sub_type}"
    return f"{head} '{node.name}'" if node.name else head


# The any-name / any-subtype wildcard a ChildRule field may carry. Mirrors TS's
# CHILD_RULE_WILDCARD in shared/structural.ts.
_CHILD_RULE_WILDCARD = "*"


def _child_rule_admits(rule: "ChildRule", child: MetaData) -> bool:
    """Whether *rule* admits *child* under the shared wildcard match semantics.

    childType / childName may be ``"*"``; childSubType may be ``"*"``, a single
    subtype, or a LIST of subtypes (FR-033). Mirrors the TS ``childRuleMatches``
    in registry.ts used by Check 0b in attr-schema-validate.ts.
    """
    if rule.child_type != _CHILD_RULE_WILDCARD and rule.child_type != child.type:
        return False

    sub = rule.child_sub_type
    if isinstance(sub, list):
        if child.sub_type not in sub:
            return False
    elif sub != _CHILD_RULE_WILDCARD and sub != child.sub_type:
        return False

    if rule.child_name != _CHILD_RULE_WILDCARD and rule.child_name != child.name:
        return False
    return True


def _effective_schemas(
    type_: str,
    sub_type: str,
    common_attrs: list[AttrSchema],
    registry: TypeRegistry,
    errors: list[MetaError],
    node: MetaData,
) -> tuple[list[AttrSchema], dict[str, AttrSchema]]:
    """Compute the effective attr schema for a (type, sub_type).

    Per-type attrs win over common attrs of the same name. If any collision
    exists, append a single ERR_PROVIDER_ATTR_CONFLICT for this (type, sub_type).
    *node* supplies the FR5a envelope for the conflict error (matches C#
    ValidationPasses.cs:593-596 — ``Envelope: node.Source``).
    """
    per_type_attrs = registry.attrs_of(type_, sub_type)
    per_type_names = {s.name for s in per_type_attrs}

    for ca in common_attrs:
        if ca.name in per_type_names:
            errors.append(
                MetaError(
                    f"{type_}.{sub_type} has a per-type attr '@{ca.name}' "
                    f"that conflicts with a common attr of the same name",
                    ErrorCode.ERR_PROVIDER_ATTR_CONFLICT,
                    envelope=node.source,
                )
            )
            break  # one error per (type, sub_type) is sufficient

    schemas = per_type_attrs + [ca for ca in common_attrs if ca.name not in per_type_names]
    return schemas, {s.name: s for s in schemas}


def _validate_attr_schema(
    root: MetaData,
    registry: TypeRegistry,
    errors: list[MetaError],
    strict: bool = False,
) -> None:
    common_attrs = registry.get_common_attrs()
    # Cache effective schemas per (type, sub_type) — also dedupes the per-type-vs-common
    # conflict report (the registry is global, so each (type, sub_type) yields one error).
    schema_cache: dict[tuple[str, str], tuple[list[AttrSchema], dict[str, AttrSchema]]] = {}

    for node in _walk(root):
        key = (node.type, node.sub_type)
        cached = schema_cache.get(key)
        if cached is None:
            cached = _effective_schemas(node.type, node.sub_type, common_attrs, registry, errors, node)
            schema_cache[key] = cached
        schemas, schema_by_name = cached

        # --- Check 0 (ADR-0023): strict-load undeclared-attr rejection ---
        #
        # Runs BEFORE the `not schemas` early-return: a node type with no
        # per-type schema and no common attrs must still reject an authored
        # @-attr under strict. Own-attrs only — an inherited/overlaid declared
        # attr was validated on its declaring node and never appears in
        # own_meta_attrs(). An own attr matching neither a per-type schema entry
        # nor a commonAttr is a made-up attribute → ERR_UNKNOWN_ATTR (closing the
        # open policy). In lax mode (the default) this is a no-op, preserving the
        # legacy open-attr behavior so downstream apps can loosen.
        if strict:
            # ADR-0039 sanctioned own: declaration-layer validation — an inherited
            # attr was validated on its declaring node; here we judge only the OWN
            # authored attrs (mirrors the TS Check-0 own_meta_attrs).
            for attr_node in node.own_meta_attrs():
                # attr.properties is a first-class, registered, canonical attr
                # subtype whose designed purpose is an arbitrary-named structural
                # property bag (its NAME is intentionally not declared by any
                # per-type schema). It is sanctioned vocabulary, not a made-up
                # attribute, so strict-attr exempts a materialized properties-attr
                # from ERR_UNKNOWN_ATTR. (A typo'd plain @-attr still fails — only
                # the `properties` subtype is exempt.) Mirrors the TS reference
                # Check-0 in attr-schema-validate.ts.
                if attr_node.sub_type == ATTR_SUBTYPE_PROPERTIES:
                    continue
                if attr_node.name not in schema_by_name:
                    errors.append(
                        MetaError(
                            f"Unknown attribute '@{attr_node.name}' on "
                            f"{_node_label(node)} — not declared by any registered "
                            f"provider for {node.type}.{node.sub_type}",
                            ErrorCode.ERR_UNKNOWN_ATTR,
                            envelope=node.source,
                        )
                    )

        # --- Check 0b (FR-033): strict-load structural-child placement ---
        #
        # The structural analogue of Check 0. A STRUCTURAL child (field/identity/
        # source/validator/… — attrs never appear in own_children(); they live in
        # own_meta_attrs()) must be admitted by the parent's registered child_rules
        # under the same wildcard match semantics used everywhere (childType /
        # childSubType / childName may be "*", and childSubType may be a list). A
        # child the rules do not admit → ERR_CHILD_NOT_ALLOWED (the structural
        # analogue of Check 0's ERR_UNKNOWN_ATTR). Strict-load only, except a
        # `view.*` child directly under `group.views`, which is always refused with
        # fix guidance naming the view, group and object. An UNREGISTERED parent
        # cannot be judged here (ERR_UNKNOWN_TYPE / ERR_UNKNOWN_SUBTYPE is reported
        # elsewhere) — skip so we never double-report. Mirrors the TS reference
        # Check 0b in attr-schema-validate.ts.
        parent_def = registry.find(node.type, node.sub_type)
        if parent_def is not None:
            rules = parent_def.child_rules
            # ADR-0039 sanctioned own: declaration-layer validation — judges the
            # children THIS node declares (own); inherited children were judged
            # under their own declaring parent. Mirrors the TS Check-0b.
            for child in node.own_children():
                is_view_under_views_group = (
                    node.type == TYPE_GROUP
                    and node.sub_type == GROUP_SUBTYPE_VIEWS
                    and child.type == TYPE_VIEW
                )
                if not strict and not is_view_under_views_group:
                    continue
                if not any(_child_rule_admits(r, child) for r in rules):
                    if is_view_under_views_group:
                        owner = node.parent
                        on_object = (
                            f" on object '{owner.name}'"
                            if owner is not None and owner.name
                            else ""
                        )
                        message = (
                            f"Child {_node_label(child)} is not allowed under "
                            f"{_node_label(node)}{on_object} — declare the view "
                            f"under its field and name it in @views"
                        )
                    else:
                        message = (
                            f"Child {_node_label(child)} is not allowed under "
                            f"{_node_label(node)} — no registered child rule for "
                            f"{node.type}.{node.sub_type} admits "
                            f"(type='{child.type}', subType='{child.sub_type}', "
                            f"name='{child.name}')"
                        )
                    errors.append(
                        MetaError(
                            message,
                            ErrorCode.ERR_CHILD_NOT_ALLOWED,
                            envelope=node.source,
                        )
                    )

        if not schemas:
            continue

        # --- Check 1: required attrs must be present (uses node.attrs() = effective,
        #     so an inherited attr from the super chain satisfies the requirement) ---
        # #236: an ABSTRACT node is a template, not instantiated — it may omit a required
        # attr for concrete subtypes / `extends` to supply. Enforcement stays at the
        # concrete level (a concrete's resolving attrs() must satisfy it). ADR-0039.
        if not node.is_abstract:
            present_attrs = node.attrs()
            for schema in schemas:
                if not schema.required:
                    continue
                if schema.name not in present_attrs:
                    errors.append(
                        MetaError(
                            f"{_node_label(node)} is missing required attribute '@{schema.name}'",
                            ErrorCode.ERR_MISSING_REQUIRED_ATTR,
                            envelope=node.source,
                        )
                    )

        # --- Checks 2 + 3: own attrs only (inherited attrs were already checked on
        #     the node that declared them; re-checking would double-report) ---
        # ADR-0039 sanctioned own: declaration-layer validation of each authored attr.
        for attr_node in node.own_meta_attrs():
            maybe_schema: AttrSchema | None = schema_by_name.get(attr_node.name)
            if maybe_schema is None:
                continue  # undeclared attr — open policy: ignore
            schema = maybe_schema

            raw_value = getattr(attr_node, "value", None)
            if raw_value is None:
                continue

            # Check 2: type validation. An array-valued attr (the `string` +
            # is_array model that replaced the `stringarray` subtype) is validated
            # as a string array.
            effective_value_type = (
                ATTR_SUBTYPE_STRINGARRAY
                if schema.value_type is not None
                and (schema.is_array or schema.value_type == ATTR_SUBTYPE_STRINGARRAY)
                else schema.value_type
            )
            if effective_value_type is not None:
                if not _type_ok(raw_value, effective_value_type):
                    errors.append(
                        MetaError(
                            f"{_node_label(node)} attribute '@{attr_node.name}' has value "
                            f"{raw_value!r} which does not match expected type '{effective_value_type}'"
                            + (
                                "; this attribute is integral, so write an integer (for a validator @min/@max, use an integer bound)"
                                if effective_value_type in ("int", "long") and isinstance(raw_value, float)
                                else ""
                            ),
                            ErrorCode.ERR_BAD_ATTR_VALUE,
                            envelope=node.source,
                        )
                    )
                    continue  # type wrong — skip allowed_values check
                # @renamedFrom has its own check, which says how to write several old names (ADR-0076).
                if (
                    effective_value_type == ATTR_SUBTYPE_PROPERTIES
                    and isinstance(raw_value, dict)
                    and attr_node.name != ATTR_RENAMED_FROM
                ):
                    bad_entries = [
                        (
                            k,
                            "empty (null)"
                            if v is None
                            else "a list"
                            if isinstance(v, list)
                            else "an object",
                        )
                        for k, v in raw_value.items()
                        if v is None or isinstance(v, (list, dict))
                    ]
                    if bad_entries:
                        for key, kind in bad_entries:
                            errors.append(
                                MetaError(
                                    f"{_node_label(node)} attribute '@{attr_node.name}' key '{key}' "
                                    f"cannot be {kind}; {_PROPERTIES_SCALAR_HINT}",
                                    ErrorCode.ERR_BAD_ATTR_VALUE,
                                    envelope=node.source,
                                )
                            )
                        continue

            # Check 3: allowed_values membership.
            #
            # @dbColumnType is EXEMPT: it carries allowed_values ONLY so the
            # value-set surfaces in the registry manifest (ADR-0036 Wave 1,
            # decision 5), but its real constraint is the (subtype × value)
            # pairing enforced by _validate_db_column_type — which emits the single
            # ERR_BAD_ATTR_VALUE for both an unrecognized value and an illegal
            # pairing. Running the flat membership check too would double-report
            # (tests assert exactly one error). Mirrors the TS reference.
            #
            # For array-valued attrs (is_array=True) the raw_value is a list;
            # check each element individually against allowed_values (e.g.
            # @orders: ["asc","desc"] — each element must be in {"asc","desc"}).
            if (
                attr_node.name != FIELD_ATTR_DB_COLUMN_TYPE
                and schema.allowed_values is not None
                and len(schema.allowed_values) > 0
            ):
                allowed_str = ", ".join(str(v) for v in schema.allowed_values)
                values_to_check: list = (
                    list(raw_value) if isinstance(raw_value, list) else [raw_value]
                )
                for elem in values_to_check:
                    if elem not in schema.allowed_values:
                        errors.append(
                            MetaError(
                                f"{_node_label(node)} attribute '@{attr_node.name}' has value "
                                f"'{elem}' which is not one of the allowed values: {allowed_str}",
                                ErrorCode.ERR_BAD_ATTR_VALUE,
                                envelope=node.source,
                            )
                        )


def strict_unknown_attr_errors(root: MetaData, registry: TypeRegistry) -> list[MetaError]:
    """The ERR_UNKNOWN_ATTR findings a STRICT load of this tree would raise, computed
    IN MEMORY from an already-loaded root — Check 0 re-run, no second parse.

    Mirrors the TS ``loadMemoryWithFindings`` derivation (``sdk/src/memory.ts``): a strict
    load adds nothing over a lenient one for an ``@attr`` except Check 0's rejection of an
    own attr no registered provider declares, and Check 0 is a pure function of the tree and
    the registry — so a command that loaded leniently (``metaobjects gen``) can name what a strict
    load (``verify``) would reject from its ONE load instead of parsing the model twice.
    The whole Check-0-adjacent pass runs (required attrs, allowed values, …); everything
    except ERR_UNKNOWN_ATTR is filtered out, which is exactly what a strict load's findings
    channel keeps.
    """
    errors: list[MetaError] = []
    _validate_attr_schema(root, registry, errors, strict=True)
    return [e for e in errors if e.code == ErrorCode.ERR_UNKNOWN_ATTR]


# ---------------------------------------------------------------------------
# Pass: field.enum @values content validation (cross-language contract)
# ---------------------------------------------------------------------------
# Checks OWN @values only — inherited members were already validated on the node
# that declared them (own-only rule, mirrors TS/C#/Java behaviour).
#
# Three content rules, all → ERR_BAD_ATTR_VALUE:
#   1. Non-empty: @values must contain at least one member.
#   2. Identifier-safe: every member must match ENUM_MEMBER_PATTERN.
#   3. No duplicates.

_ENUM_MEMBER_RE = re.compile(ENUM_MEMBER_PATTERN)


def _validate_enum_values(
    root: MetaData,
    errors: list[MetaError],
) -> None:
    for node in _walk(root):
        if node.type != TYPE_FIELD or node.sub_type != FIELD_SUBTYPE_ENUM:
            continue

        # FR-011 own-attr checks apply to every enum node (a concrete enum can own
        # @coerceDefault / @default / @normalize while inheriting @values).
        _validate_enum_fr011_attrs(node, errors)

        # Rule 4 (@intValueMap content rules) is independent of whether @values is
        # own or inherited on THIS node — it must run whenever this node owns
        # @intValueMap, using the EFFECTIVE @values (own-or-inherited) as the
        # membership set. Mirrors TS/C#/Java, which all check this unconditionally
        # (Java's `validateEnumIntValueMap` is a standalone call at the top of
        # `validateEnumNode`). Deliberately called BEFORE the `own_values is None:
        # continue` gate below so a concrete field.enum that inherits @values via
        # `extends` but declares its own @intValueMap is still validated.
        _validate_enum_int_value_map(node, errors)
        _validate_enum_string_value_map(node, errors)

        # ADR-0039 sanctioned own: validates the AUTHORED @values membership on THIS
        # node (mirrors the TS attr-schema-validate `node.ownAttrs()`); an inherited
        # @values yields None here and is validated on its declaring node.
        own_values = node.attr(FIELD_ATTR_VALUES)
        if own_values is None:
            # No own @values — required-attr check (ERR_MISSING_REQUIRED_ATTR) is
            # handled by _validate_attr_schema.  Nothing more to do here.
            continue

        if not isinstance(own_values, list):
            # Type mismatch — already reported by _validate_attr_schema.
            continue

        label = _node_label(node)

        # Rule 1: non-empty
        if len(own_values) == 0:
            errors.append(
                MetaError(
                    f"{label} attribute '@{FIELD_ATTR_VALUES}' must not be empty",
                    ErrorCode.ERR_BAD_ATTR_VALUE,
                    envelope=node.source,
                )
            )
            continue  # further checks don't apply to empty list

        # Rule 2: identifier-safe members
        for member in own_values:
            if not isinstance(member, str) or not _ENUM_MEMBER_RE.match(member):
                errors.append(
                    MetaError(
                        f"{label} attribute '@{FIELD_ATTR_VALUES}' member {member!r} "
                        f"is not a valid identifier (must match {ENUM_MEMBER_PATTERN})",
                        ErrorCode.ERR_BAD_ATTR_VALUE,
                        envelope=node.source,
                    )
                )
                break  # one error per field is sufficient

        # Rule 3: no duplicates
        if len(own_values) != len(set(own_values)):
            errors.append(
                MetaError(
                    f"{label} attribute '@{FIELD_ATTR_VALUES}' contains duplicate members",
                    ErrorCode.ERR_BAD_ATTR_VALUE,
                    envelope=node.source,
                )
            )

        # #246: own @values AND extends a shared package-level abstract enum —
        # one shared enum type has one member set, so the own @values would be
        # silently dropped by the shared-enum codegen collapse. Mirrors the TS
        # reference (attr-schema-validate.ts). IMMEDIATE super only — the single
        # authority is ``is_shared_enum_declaration``
        # (``meta/core/field/meta_field.py``), the same predicate
        # ``resolve_shared_enum_declaration`` uses at every step of its walk, so a
        # mid-chain redeclaration further up still loads (only a value/map owned
        # directly under a shared declaration conflicts).
        if node.super_data is not None and is_shared_enum_declaration(node.super_data):
            errors.append(
                MetaError(
                    f"{label} declares its own '@{FIELD_ATTR_VALUES}' but extends "
                    f"a shared package-level abstract enum — one shared enum type "
                    f"has one member set. Remove the own '@{FIELD_ATTR_VALUES}' to "
                    f"inherit the shared set, or extend a concrete (non-shared) "
                    f"enum instead",
                    ErrorCode.ERR_ENUM_EXTENDS_VALUES_CONFLICT,
                    envelope=node.source,
                )
            )


def _validate_enum_int_value_map(node: MetaData, errors: list[MetaError]) -> None:
    """``@intValueMap`` content rules (optional), independent of whether ``@values``
    is own or inherited on this node. Mirrors TS/C#/Java, which all run this check
    unconditionally against the node's EFFECTIVE ``@values`` — a concrete
    ``field.enum`` that inherits ``@values`` via ``extends`` but declares its own
    ``@intValueMap`` locally must still have that map validated.

      a. Key set must exactly match the EFFECTIVE ``@values`` (own or inherited).
      b. No two members may share the same int (protobuf's stance — no alias
         opt-in). Every-value-is-an-integer is already enforced by ``_type_ok``'s
         ATTR_SUBTYPE_INT_MAP case at parse time.
    """
    int_value_map = node.attr(FIELD_ATTR_INT_VALUE_MAP)
    if not isinstance(int_value_map, dict):
        return

    label = _node_label(node)

    # #246 (int-backed twin): the symbol->int mapping is a property of the enum
    # VOCABULARY, not of one column that uses it -- it is @values' numeric half. A
    # shared enum is materialized once as a single type, so a per-field map would
    # give one logical type N storage encodings (and, where a port emits per-TYPE
    # codec artifacts, two same-named declarations). Same remedy as the @values
    # half: declare it on the shared declaration and inherit it. IMMEDIATE super
    # only — same ``is_shared_enum_declaration`` authority as the @values check
    # above.
    if node.super_data is not None and is_shared_enum_declaration(node.super_data):
        errors.append(
            MetaError(
                f"{label} declares its own '@{FIELD_ATTR_INT_VALUE_MAP}' but extends "
                f"a shared package-level abstract enum — a shared enum's integer "
                f"backing is owned by the shared declaration. Move "
                f"'@{FIELD_ATTR_INT_VALUE_MAP}' onto the shared declaration to "
                f"inherit it, or extend a concrete (non-shared) enum instead",
                ErrorCode.ERR_ENUM_EXTENDS_VALUES_CONFLICT,
                envelope=node.source,
            )
        )
    effective_values = _effective_enum_values(node)
    member_set = set(effective_values)
    key_set = set(int_value_map.keys())
    missing = [m for m in effective_values if m not in key_set]
    extra = [k for k in int_value_map if k not in member_set]
    if missing or extra:
        parts = []
        if missing:
            parts.append(f"missing: {', '.join(missing)}")
        if extra:
            parts.append(f"unknown: {', '.join(extra)}")
        errors.append(
            MetaError(
                f"{label} attribute '@{FIELD_ATTR_INT_VALUE_MAP}' keys must exactly match "
                f"'@{FIELD_ATTR_VALUES}' members ({'; '.join(parts)}).",
                ErrorCode.ERR_BAD_ATTR_VALUE,
                envelope=node.source,
            )
        )

    seen_values: dict[int, str] = {}
    for member, value in int_value_map.items():
        if not isinstance(value, int) or isinstance(value, bool):
            continue  # _type_ok already reported this
        owner = seen_values.get(value)
        if owner is not None:
            errors.append(
                MetaError(
                    f"{label} attribute '@{FIELD_ATTR_INT_VALUE_MAP}' members {owner!r} and {member!r} "
                    f"share the same value {value}; every member must have a unique int.",
                    ErrorCode.ERR_BAD_ATTR_VALUE,
                    envelope=node.source,
                )
            )
        else:
            seen_values[value] = member


def _validate_enum_string_value_map(node: MetaData, errors: list[MetaError]) -> None:
    """rc.21 — ``@stringValueMap`` content rules: the string twin of
    :func:`_validate_enum_int_value_map`, with its policies (own-only; a shared enum's
    backing owned by the shared declaration). Keys must exactly match the EFFECTIVE
    ``@values``; values are unique non-empty strings. Refused beside ``@intValueMap`` and
    on an array enum (ERR_BAD_ATTR_VALUE). Mirrors TS ``attr-schema-validate`` Check 5c.
    """
    # ADR-0039 sanctioned own: validates the map DECLARED on this node.
    raw = node.attr(FIELD_ATTR_STRING_VALUE_MAP)
    if raw is None:
        return
    label = _node_label(node)
    prefix = f"{label} attribute '@{FIELD_ATTR_STRING_VALUE_MAP}'"

    def bad(message: str, code: ErrorCode = ErrorCode.ERR_BAD_ATTR_VALUE) -> None:
        errors.append(MetaError(f"{prefix} {message}", code, envelope=node.source))

    if node.super_data is not None and is_shared_enum_declaration(node.super_data):
        bad("is declared on a field extending a shared abstract enum — a shared enum's stored "
            "strings are owned by the shared declaration; move it onto the shared declaration.",
            ErrorCode.ERR_ENUM_EXTENDS_VALUES_CONFLICT)
        return
    if node.attrs().get(FIELD_ATTR_INT_VALUE_MAP) is not None:
        bad(f"is refused beside '@{FIELD_ATTR_INT_VALUE_MAP}': an @intValueMap enum is stored as integers, not strings. Keep one.")
        return
    if node.resolved_is_array():
        bad(f"is refused on an array enum: its column holds the members as text[] elements, which no port maps through @{FIELD_ATTR_STRING_VALUE_MAP}.")
        return
    if not isinstance(raw, dict):
        bad("must be an object of { member: storedString }.")
        return
    effective_values = _effective_enum_values(node)
    member_set = set(effective_values)
    missing = [m for m in effective_values if m not in raw]
    extra = [k for k in raw if k not in member_set]
    if missing or extra:
        parts = ([f"missing: {', '.join(missing)}"] if missing else []) + ([f"unknown: {', '.join(extra)}"] if extra else [])
        bad(f"keys must exactly match '@{FIELD_ATTR_VALUES}' members ({'; '.join(parts)}).")
    seen: dict[str, str] = {}
    for member, value in raw.items():
        if value is None or isinstance(value, (list, dict)):
            continue  # Check 2 already reported null/list/object value in properties map
        if not isinstance(value, str) or value == "":
            bad(f"member {member!r} must map to a non-empty string.")
            continue
        owner = seen.get(value)
        if owner is not None:
            bad(f"members {owner!r} and {member!r} share the stored string {value!r}; every member must have a unique one.")
        else:
            seen[value] = member


def _effective_enum_values(node: MetaData) -> list[str]:
    """The effective ``@values`` members of an enum node (own or inherited via
    ``extends:``). Empty list when absent. Mirrors Java ``effectiveEnumValues``."""
    v = node.attrs().get(FIELD_ATTR_VALUES)
    if isinstance(v, (list, tuple)):
        return [str(x) for x in v if x is not None]
    if isinstance(v, str):
        return [t for t in (s.strip() for s in v.split(",")) if t]
    return []


def _validate_enum_fr011_attrs(node: MetaData, errors: list[MetaError]) -> None:
    """FR-011 own-attr validation for a ``field.enum`` node.

    * ``@coerceDefault`` (own) must be a member of the EFFECTIVE ``@values``
      (own or inherited) → ``ERR_BAD_ATTR_VALUE``.
    * ``@default`` (own, the absent-fill member) must likewise be a member of the
      effective ``@values`` → ``ERR_BAD_ATTR_VALUE``.
    ``@normalize`` mode validation is NOT done here: it is a closed enum gated by the
    registered ``allowed_values=NORMALIZE_MODES`` on the ``field.enum`` attr schema, so the
    generic attr-schema pass already emits the single ``ERR_BAD_ATTR_VALUE``. Re-checking it
    here double-reported the same node (one envelope entry per port is the cross-port contract).

    Own-only policy: only checks attrs declared on THIS node, matching the ``@values``
    pass. The membership set is read effectively so an enum that owns ``@coerceDefault``
    / ``@default`` while inheriting ``@values`` still validates correctly.
    """
    label = _node_label(node)
    members: list[str] | None = None  # lazily computed (only when a member attr is owned)

    for attr_name in (FIELD_ATTR_COERCE_DEFAULT, FIELD_ATTR_DEFAULT):
        # ADR-0039 sanctioned own: validates the AUTHORED @coerceDefault/@default on
        # THIS node against the EFFECTIVE @values (resolved below). Mirrors the TS
        # Check-5 (`node.ownAttrs().get(attrName)` own vs `node.attrs()` values).
        own = node.attr(attr_name)
        if not isinstance(own, str):
            continue
        if members is None:
            members = _effective_enum_values(node)
        if own not in members:
            errors.append(
                MetaError(
                    f"{label} attribute '@{attr_name}' value {own!r} "
                    f"is not one of '@{FIELD_ATTR_VALUES}': {', '.join(members)}",
                    ErrorCode.ERR_BAD_ATTR_VALUE,
                    envelope=node.source,
                )
            )


# ---------------------------------------------------------------------------
# Pass: generalized @default per-type validation (Phase B)
# ---------------------------------------------------------------------------
# @default is registered on the field base (FIELD_ATTR_DEFAULT) so any field subtype
# may declare it. Its string value must coerce to the field's type:
#   - int / long / currency    → integer parse (or finite-number truncation fallback)
#   - double / float / decimal → finite-number parse
#   - boolean                  → exact "true"|"false"
#   - enum                     → member of @values (handled by _validate_enum_fr011_attrs)
#   - string / date / time / object / others → any value allowed
# A violation emits ERR_BAD_ATTR_VALUE, mirroring the enum @default membership check.
# Own-only: validates @default declared on THIS node. Mirrors Java ValidationPhase
# .validateFieldDefaults (cross-port) + the engine's Coerce.scalar parse semantics.

_INT_SUBTYPES = (FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_CURRENCY)
_NUM_SUBTYPES = (FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT, FIELD_SUBTYPE_DECIMAL)


def _parses_as_finite_number(s: str) -> bool:
    try:
        return math.isfinite(float(s.strip()))
    except ValueError:
        return False


def _parses_as_long(s: str) -> bool:
    t = s.strip()
    try:
        int(t)
        return True
    except ValueError:
        # Accept a finite decimal that truncates to an integer value (matches the
        # engine's Coerce.scalar INT/LONG fallback).
        return _parses_as_finite_number(t)


def _validate_field_defaults(root: MetaData, errors: list[MetaError]) -> None:
    for node in _walk(root):
        if node.type != TYPE_FIELD:
            continue
        # Enum @default membership is validated by _validate_enum_fr011_attrs.
        if node.sub_type == FIELD_SUBTYPE_ENUM:
            continue
        # ADR-0039 sanctioned own: validates the AUTHORED @default on THIS node
        # (mirrors the TS _walkFieldDefaults `node.ownAttr`); an inherited @default
        # was validated on its declaring node.
        own = node.attr(FIELD_ATTR_DEFAULT)
        if not isinstance(own, str):
            continue

        sub = node.sub_type
        if sub in _INT_SUBTYPES:
            ok = _parses_as_long(own)
        elif sub in _NUM_SUBTYPES:
            ok = _parses_as_finite_number(own)
        elif sub == FIELD_SUBTYPE_BOOLEAN:
            ok = own in ("true", "false")
        else:
            ok = True  # string / date / time / object / others — any value allowed

        if not ok:
            errors.append(
                MetaError(
                    f"{_node_label(node)} attribute '@{FIELD_ATTR_DEFAULT}' value "
                    f"{own!r} is not coercible to the field's type",
                    ErrorCode.ERR_BAD_ATTR_VALUE,
                    envelope=node.source,
                )
            )


# ---------------------------------------------------------------------------
# Pass: @dbColumnType physical column-type validation (R6 Plan 2b, ADR-0013)
# ---------------------------------------------------------------------------
# Own-only validation of the @dbColumnType physical column-type attribute,
# mirroring the field.enum @values precedent. Two rules, both → ERR_BAD_ATTR_VALUE:
#
#   1. The value must be one of the closed set uuid|jsonb.
#      (@dbColumnType is registered as a bare string attr — no allowed_values — so
#      this pass is the SOLE enforcer of the closed set: an unknown value fires
#      exactly one ERR_BAD_ATTR_VALUE, matching TS/Java/C#.)
#   2. The (logical subtype × value) pairing must be legal:
#        uuid  → field.string
#        jsonb → field.string
#
# ADR-0036 Wave 2: timestamp_with_tz is RETIRED — timezone-awareness moved to
# field.timestamp (instant by default) + @localTime (the naive opt-out), so it is
# no longer a legal @dbColumnType value or pairing.
#
# Own-only: only @dbColumnType declared on THIS node is validated (a physical
# attr is never inherited via extends:). Cross-port: TS/C#/Java run the identical
# own-only check.

# value → the field subtype it is legal on (uuid/jsonb on field.string).
# uuid_array / text_array are REMOVED — derive from field.uuid/field.string + isArray.
_DB_COLUMN_TYPE_REQUIRED_SUBTYPE: dict[str, str] = {
    DB_COLUMN_TYPE_UUID: FIELD_SUBTYPE_STRING,
    DB_COLUMN_TYPE_JSONB: FIELD_SUBTYPE_STRING,
}


def _validate_db_column_type(root: MetaData, errors: list[MetaError]) -> None:
    for node in _walk(root):
        if node.type != TYPE_FIELD:
            continue
        # ADR-0039 sanctioned own: @dbColumnType is the deliberately NEVER-inherited
        # attr (a physical column-type override, not a logical property) — read own,
        # matching the TS Check-6 `node.ownAttrs()`. An inherited value yields None
        # here and is validated on its declaring node.
        value = node.attr(FIELD_ATTR_DB_COLUMN_TYPE)
        if not isinstance(value, str):
            continue

        # Rule 1: recognized value (rc.21: the text spellings, sized ones included).
        parsed = parse_db_column_type(value)
        if parsed is None:
            errors.append(
                MetaError(
                    f"field '{node.name}' attribute '@{FIELD_ATTR_DB_COLUMN_TYPE}' "
                    f"value {value!r} is not a valid value; allowed: "
                    f"{', '.join((*VALID_DB_COLUMN_TYPES, *DB_COLUMN_TYPE_SIZED_SPELLINGS))}",
                    ErrorCode.ERR_BAD_ATTR_VALUE,
                    envelope=node.source,
                )
            )
            continue
        # Rule 3 (rc.21): a sized spelling holds n characters; a longer @maxLength (resolving)
        # would let the app accept a value the column refuses.
        max_length = node.get_meta_attr(FIELD_ATTR_MAX_LENGTH)
        if parsed[1] is not None and isinstance(max_length, int) and max_length > parsed[1]:
            errors.append(
                MetaError(
                    f"field.string '{node.name}' declares @{FIELD_ATTR_MAX_LENGTH}: {max_length} over "
                    f"'@{FIELD_ATTR_DB_COLUMN_TYPE}: {value}', which holds {parsed[1]}; a value the field "
                    f"accepts would not fit the column.",
                    ErrorCode.ERR_BAD_ATTR_VALUE,
                    envelope=node.source,
                )
            )

        # Rule 2: legal (subtype × value) pairing — every value is field.string's.
        required_subtype = FIELD_SUBTYPE_STRING
        if node.sub_type != required_subtype:
            # Derive the allowed-pairings list from the map so it stays the single
            # source of truth for pairing legality.
            pairings = ", ".join(
                f"{v}→field.{st}" for v, st in _DB_COLUMN_TYPE_REQUIRED_SUBTYPE.items()
            )
            errors.append(
                MetaError(
                    f"field '{node.name}' attribute '@{FIELD_ATTR_DB_COLUMN_TYPE}' "
                    f"value {value!r} is not valid on field.{node.sub_type} "
                    f"(requires field.{required_subtype}); allowed pairings: {pairings}",
                    ErrorCode.ERR_BAD_ATTR_VALUE,
                    envelope=node.source,
                )
            )


# ---------------------------------------------------------------------------
# Pass: dataGrid @defaultSortField validation
# ---------------------------------------------------------------------------
# For each object.* node, check each layout.dataGrid child: if @defaultSortField
# is set and not in the object's effective field names → ERR_BAD_DEFAULT_SORT_FIELD.


def _validate_datagrid_sort_fields(
    root: MetaData,
    errors: list[MetaError],
) -> None:
    for node in _walk(root):
        if node.type != TYPE_OBJECT:
            continue
        if not isinstance(node, MetaObject):
            continue

        field_names: set[str] = {f.name for f in node.fields()}

        for child in node.children():
            if child.type != TYPE_LAYOUT or child.sub_type != LAYOUT_SUBTYPE_DATA_GRID:
                continue
            # ADR-0039: resolving — a layout may inherit its @defaultSortField via
            # extends (mirrors the TS validateDataGridSortFields `layout.attr`, which
            # resolves — validation-passes.ts:120).
            sort_field = child.get_meta_attr(LAYOUT_ATTR_DEFAULT_SORT_FIELD)
            if sort_field is None:
                continue
            if not isinstance(sort_field, str):
                continue
            if sort_field not in field_names:
                errors.append(
                    MetaError(
                        f"{_node_label(node)} layout.dataGrid '{child.name}' references "
                        f"@defaultSortField='{sort_field}' which is not a field on this object "
                        f"(known fields: {sorted(field_names)})",
                        ErrorCode.ERR_BAD_DEFAULT_SORT_FIELD,
                        envelope=child.source,
                    )
                )


# ---------------------------------------------------------------------------
# Ops-per-field-subtype allow-table (from query-constants.ts)
# ---------------------------------------------------------------------------
# string / enum  → eq, ne, in, like, isNull
# uuid           → eq, ne, in, isNull  (no like — not a substring type, no ordering)
# boolean        → eq, isNull
# numerics + currency + temporal → eq, ne, gt, gte, lt, lte, in, isNull

_OPS_STRING: frozenset[str] = frozenset({"eq", "ne", "in", "like", "isNull"})
_OPS_UUID: frozenset[str] = frozenset({"eq", "ne", "in", "isNull"})
_OPS_BOOLEAN: frozenset[str] = frozenset({"eq", "isNull"})
_OPS_NUMERIC_TEMPORAL: frozenset[str] = frozenset({"eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"})

# string-shaped subtypes (string op band): string + enum.
_STRING_SUBTYPES: frozenset[str] = frozenset({"string", "enum"})
# currency = integer minor units (an orderable number) → numeric band.
_NUMERIC_TEMPORAL_SUBTYPES: frozenset[str] = frozenset(
    {"int", "long", "double", "float", "decimal", "currency", "date", "time", "timestamp"}
)


def ops_for_subtype(field_subtype: str) -> frozenset[str]:
    """Return the set of allowed filter operators for a given field subtype.

    Mirrors the ops-per-subtype allow-table from query-constants.ts.
    """
    if field_subtype in _STRING_SUBTYPES:
        return _OPS_STRING
    # ADR-0036/0037 Wave 3 — field.uri is string-like (substring searchable):
    # eq/ne/in/like/isNull. field.inet is uuid-like (an identity value, no
    # substring search, no ordering): eq/ne/in/isNull.
    if field_subtype == FIELD_SUBTYPE_URI:
        return _OPS_STRING
    if field_subtype in ("uuid", FIELD_SUBTYPE_INET):
        return _OPS_UUID
    # field.duration is an orderable span: the numeric/temporal band. Every engine orders it
    # (a Postgres interval; a microsecond integer on SQLite, D1 and MySQL).
    if field_subtype == FIELD_SUBTYPE_DURATION:
        return _OPS_NUMERIC_TEMPORAL
    if field_subtype == "boolean":
        return _OPS_BOOLEAN
    if field_subtype in _NUMERIC_TEMPORAL_SUBTYPES:
        return _OPS_NUMERIC_TEMPORAL
    # Unknown/extension subtypes: closed allowlist — no operators permitted.
    return frozenset()


# The int-backed-enum band: the enum band minus `like`. Named so the narrowing is
# one constant rather than a set rebuilt at every call.
_OPS_ENUM_INT_BACKED: frozenset[str] = frozenset({"eq", "ne", "in", "isNull"})


def ops_for_field(field: MetaData) -> frozenset[str]:
    """The filter-operator band for a FIELD.

    The entry point every consumer that has a field in hand must use (loader
    validation, the codegen filter-allowlist generator, the cross-port
    ``field.filter-ops`` capability).

    Identical to :func:`ops_for_subtype` except for ONE case: an int-backed
    ``field.enum`` (one declaring ``@intValueMap``, design D5) persists as an
    INTEGER column, so ``like`` -- a substring match -- is dropped.
    ``eq``/``ne``/``in`` survive because the member symbol encodes to its integer
    before it reaches SQL; ``like`` has no such encoding, and an unencoded
    ``LIKE 'DRAFT'`` against an integer column is a request-time type error.

    ``ops_for_subtype`` cannot express this -- it only ever sees the subtype
    ``"enum"`` -- and is deliberately left unchanged for the one caller that
    genuinely has no field: the expression grammar's declared operand type.

    ADR-0039: the ``@intValueMap`` read is RESOLVING (``attrs()``, NOT ``attr()``
    -- Python inverts the TS naming, ``attr()`` here is own-only). Post-#246 the
    map lives on a shared root-level abstract declaration and consuming fields
    INHERIT it, so an own-only read would see it absent on exactly the shape
    adopters are steered toward and wrongly keep ``like``.

    Cross-port: ``fixtures/conformance/filter-ops-matrix`` pins ``fEnum`` vs
    ``fEnumInt`` in all five ports.
    """
    if field.sub_type == FIELD_SUBTYPE_ENUM and isinstance(
        field.attrs().get(FIELD_ATTR_INT_VALUE_MAP), dict
    ):
        return _OPS_ENUM_INT_BACKED
    return ops_for_subtype(field.sub_type)


# ---------------------------------------------------------------------------
# #195 — attr.expression closed grammar (validate + infer)
# ---------------------------------------------------------------------------
# The closed structured-expression node grammar backing origin.computed: a
# row-level value computed from a base entity's own fields. Mirrors the TS
# reference meta-attr-expression.ts (validateExprNode + inferExprType). Both the
# structural well-formedness check and the entity-aware type inference are called
# from the origin.computed validation pass (NOT the attr class), so every port
# validates the closed grammar identically (the other ports store @expr verbatim).

# Ordering keys carry an optional 'asc'|'desc' direction suffix (nulls-last is
# pinned and carries no vocabulary). Mirrors the TS SORT_ORDER_VALUES.
SORT_ORDER_VALUES: tuple[str, ...] = ("asc", "desc")

# Expression-only op/fn names (comparisons + and/or/isNull are the shared filter
# vocabulary; these three are new). Mirrors the TS EXPR_OP_* / EXPR_FN_COALESCE.
EXPR_OP_IS_NOT_NULL = "isNotNull"
EXPR_OP_NOT = "not"
EXPR_FN_COALESCE = "coalesce"
# { case: [{ when, then }, …], else?, operand? } — searched, or simple with operand; and
# { now: "<ISO-8601 duration>", startOf? } — the relative-date value, as a leaf.
EXPR_CASE = "case"
EXPR_CASE_WHEN = "when"
EXPR_CASE_THEN = "then"
EXPR_CASE_ELSE = "else"
EXPR_CASE_OPERAND = "operand"
EXPR_NOW = FILTER_RELATIVE_NOW
EXPR_NOW_START_OF = FILTER_RELATIVE_START_OF
# { cast: <expr>, as: "<field subtype>", dbColumnType?: "<text spelling>" }.
EXPR_CAST = "cast"
EXPR_CAST_AS = "as"
EXPR_CAST_DB_COLUMN_TYPE = "dbColumnType"
# The closed, typed function set beside coalesce. Mirrors the TS EXPR_FN_*.
EXPR_FN_GREATEST = "greatest"
EXPR_FN_LEAST = "least"
EXPR_FN_NULLIF = "nullif"
EXPR_FN_LOWER = "lower"
EXPR_FN_UPPER = "upper"
EXPR_FN_BTRIM = "btrim"
EXPR_FN_SPLIT_PART = "splitPart"
EXPR_FN_CONCAT = "concat"
EXPR_FN_CONCAT_WS = "concatWs"
EXPR_FN_SUBSTRING = "substring"
EXPR_FN_REPLACE = "replace"
EXPR_FN_LEFT = "left"
EXPR_FN_RIGHT = "right"
EXPR_FN_LENGTH = "length"


class ExprFnSignature(NamedTuple):
    """One expression function's signature: its arity, each parameter's kind (the last one
    repeats), and its result. A parameter kind is ``string``, ``int``, ``scalar`` (any scalar) or
    ``same`` (the type every ``same`` parameter shares). ``max_args`` is None for a variadic."""

    min_args: int
    max_args: int | None
    params: tuple[str, ...]
    result: str  # "string" | "int" | "same"
    ordered: bool = False  # the "same" type must be orderable (greatest / least)


# Every expression function, by name. A closed set, never free SQL; each lowers to the dialect's
# own function in the view emitter. Mirrors the TS EXPR_FUNCTIONS.
EXPR_FUNCTIONS: dict[str, ExprFnSignature] = {
    EXPR_FN_COALESCE: ExprFnSignature(1, None, ("same",), "same"),
    EXPR_FN_GREATEST: ExprFnSignature(1, None, ("same",), "same", True),
    EXPR_FN_LEAST: ExprFnSignature(1, None, ("same",), "same", True),
    EXPR_FN_NULLIF: ExprFnSignature(2, 2, ("same", "same"), "same"),
    EXPR_FN_LOWER: ExprFnSignature(1, 1, ("string",), "string"),
    EXPR_FN_UPPER: ExprFnSignature(1, 1, ("string",), "string"),
    EXPR_FN_BTRIM: ExprFnSignature(1, 2, ("string", "string"), "string"),
    EXPR_FN_SPLIT_PART: ExprFnSignature(3, 3, ("string", "string", "int"), "string"),
    EXPR_FN_CONCAT: ExprFnSignature(1, None, ("scalar",), "string"),
    EXPR_FN_CONCAT_WS: ExprFnSignature(2, None, ("string", "scalar"), "string"),
    EXPR_FN_SUBSTRING: ExprFnSignature(2, 3, ("string", "int", "int"), "string"),
    EXPR_FN_REPLACE: ExprFnSignature(3, 3, ("string", "string", "string"), "string"),
    EXPR_FN_LEFT: ExprFnSignature(2, 2, ("string", "int"), "string"),
    EXPR_FN_RIGHT: ExprFnSignature(2, 2, ("string", "int"), "string"),
    EXPR_FN_LENGTH: ExprFnSignature(1, 1, ("string",), "int"),
}

# The field subtypes a cast may name in ``as``.
EXPR_CAST_TARGETS: tuple[str, ...] = (
    FIELD_SUBTYPE_STRING, FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_DOUBLE,
    FIELD_SUBTYPE_FLOAT, FIELD_SUBTYPE_DECIMAL, FIELD_SUBTYPE_BOOLEAN, FIELD_SUBTYPE_DATE,
    FIELD_SUBTYPE_TIMESTAMP, FIELD_SUBTYPE_UUID,
)
_EXPR_NON_SCALAR_SUBTYPES: frozenset[str] = frozenset({FIELD_SUBTYPE_OBJECT, FIELD_SUBTYPE_MAP})
_EXPR_INTEGER_SUBTYPES: frozenset[str] = frozenset({FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG})

# Filter-op / compose names shared with the filter vocabulary (see query-constants.ts).
_FILTER_OP_EQ = "eq"
_FILTER_OP_NE = "ne"
_FILTER_OP_GT = "gt"
_FILTER_OP_GTE = "gte"
_FILTER_OP_LT = "lt"
_FILTER_OP_LTE = "lte"
_FILTER_OP_IS_NULL = "isNull"
_FILTER_COMPOSE_AND = "and"
_FILTER_COMPOSE_OR = "or"

_COMPARISON_OPS: frozenset[str] = frozenset(
    {_FILTER_OP_EQ, _FILTER_OP_NE, _FILTER_OP_GT, _FILTER_OP_GTE, _FILTER_OP_LT, _FILTER_OP_LTE}
)
_NULL_OPS: frozenset[str] = frozenset({_FILTER_OP_IS_NULL, EXPR_OP_IS_NOT_NULL})
_VARIADIC_LOGIC_OPS: frozenset[str] = frozenset({_FILTER_COMPOSE_AND, _FILTER_COMPOSE_OR})

# Each node kind (keyed by the key that names it) and the only keys it may carry.
_NODE_KEYS: dict[str, tuple[str, ...]] = {
    "field": ("field",),
    "value": ("value",),
    EXPR_NOW: (EXPR_NOW, EXPR_NOW_START_OF),
    EXPR_CASE: (EXPR_CASE, EXPR_CASE_ELSE, EXPR_CASE_OPERAND),
    "fn": ("fn", "args"),
    "op": ("op", "left", "right", "arg", "args"),
}
_EXPR_NUMERIC_SUBTYPES: frozenset[str] = frozenset({
    FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT,
    FIELD_SUBTYPE_DECIMAL, FIELD_SUBTYPE_CURRENCY,
})


def cast_problem(from_type: str | None, to: str, int_stored_enum: bool) -> str | None:
    """Why a value of ``from_type`` cannot be cast to ``to``, or None when it can.
    ``int_stored_enum`` is whether the operand is an enum field stored as an integer
    (``@intValueMap``). The same table in every port: a cast never makes a value of a kind the
    source cannot hold. Mirrors the TS castProblem."""
    if from_type is None:
        return None  # a null literal casts to anything
    if from_type in _EXPR_NON_SCALAR_SUBTYPES:
        return f"a field.{from_type} value cannot be cast"
    if from_type == to:
        return None
    if from_type == FIELD_SUBTYPE_ENUM:
        if to == FIELD_SUBTYPE_STRING:
            return (
                "an int-stored enum (@intValueMap) cast to string gives its integer, not its "
                "member; cast it to int"
            ) if int_stored_enum else None
        if to in _EXPR_INTEGER_SUBTYPES:
            return None if int_stored_enum else (
                "only an enum stored as an integer (@intValueMap) can be cast to a number"
            )
        return f"an enum cannot be cast to {to}"
    if to == FIELD_SUBTYPE_STRING or from_type == FIELD_SUBTYPE_STRING:
        return None  # anything prints; the database parses a string
    # Postgres casts a boolean only to and from integer (int4), so those are the only number casts.
    if to in _EXPR_NUMERIC_SUBTYPES:
        if from_type == FIELD_SUBTYPE_BOOLEAN:
            return None if to == FIELD_SUBTYPE_INT else f"a boolean casts only to int, not {to}"
        return None if from_type in _EXPR_NUMERIC_SUBTYPES else f"a {from_type} cannot be cast to {to}"
    if to == FIELD_SUBTYPE_BOOLEAN:
        return None if from_type == FIELD_SUBTYPE_INT else (
            f"a {from_type} cannot be cast to boolean; only an int can"
        )
    if to in (FIELD_SUBTYPE_DATE, FIELD_SUBTYPE_TIMESTAMP):
        return None if from_type in (FIELD_SUBTYPE_DATE, FIELD_SUBTYPE_TIMESTAMP) else (
            f"a {from_type} cannot be cast to {to}"
        )
    return f"a {from_type} cannot be cast to {to}"


def expr_view_only_node(node: object) -> str | None:
    """What in an expression tree only a view can hold (a cast, a case, ``now``, a function other
    than coalesce, a dotted path), or None: the CHECK-condition subset. Mirrors TS exprViewOnlyNode."""
    if not isinstance(node, dict):
        return None
    if EXPR_CAST in node:
        return EXPR_CAST
    if EXPR_CASE in node:
        return EXPR_CASE
    if EXPR_NOW in node:
        return EXPR_NOW
    if "fn" in node and node["fn"] != EXPR_FN_COALESCE:
        return str(node["fn"])
    field = node.get("field")
    if isinstance(field, str) and "." in field:
        return f'the path "{field}"'
    for key in ("left", "right", "arg"):
        hit = expr_view_only_node(node.get(key))
        if hit is not None:
            return hit
    args = node.get("args")
    if isinstance(args, list):
        for a in args:
            hit = expr_view_only_node(a)
            if hit is not None:
                return hit
    return None


def validate_expr_node(node: object) -> list[str]:
    """Structural well-formedness of an expression tree (known node kinds, ops,
    arity). Returns [] when valid. No entity/type context — see infer_expr_type
    for typing. Mirrors the TS validateExprNode."""
    if not isinstance(node, dict):
        kind = (
            "null" if node is None
            else "array" if isinstance(node, list)
            else type(node).__name__
        )
        return [f"expression node must be an object, got {kind}"]
    node_kind = next((k for k in _NODE_KEYS if k in node), None)
    if node_kind is not None:
        extra = [k for k in node if k not in _NODE_KEYS[node_kind]]
        if extra:
            return [f"expression '{node_kind}' node takes only {', '.join(_NODE_KEYS[node_kind])}, not {', '.join(extra)}"]
    if "field" in node:
        f = node["field"]
        return [] if isinstance(f, str) and len(f) > 0 else ["expression 'field' must be a non-empty string"]
    if "value" in node:
        v = node["value"]
        return (
            []
            if (v is None or isinstance(v, (str, int, float, bool)))
            else ["expression 'value' must be a scalar literal (string/number/boolean/null)"]
        )
    if EXPR_NOW in node:
        duration = node[EXPR_NOW]
        if not isinstance(duration, str) or ISO_DURATION_RE.match(duration) is None:
            return [f"expression '{EXPR_NOW}' must be an ISO-8601 duration string (e.g. '-P7D'), got {duration!r}"]
        start_of = node.get(EXPR_NOW_START_OF)
        if EXPR_NOW_START_OF in node and not (isinstance(start_of, str) and start_of in RELATIVE_START_OF_UNITS):
            return [
                f"expression '{EXPR_NOW_START_OF}' must be one of "
                f"{', '.join(RELATIVE_START_OF_UNITS)}, got {start_of!r}"
            ]
        return []
    if EXPR_CASE in node:
        arms = node[EXPR_CASE]
        if not isinstance(arms, list) or not arms:
            return [f"'{EXPR_CASE}' requires a non-empty array of {{ {EXPR_CASE_WHEN}, {EXPR_CASE_THEN} }} arms"]
        errs: list[str] = []
        for arm in arms:
            if not isinstance(arm, dict) or set(arm) != {EXPR_CASE_WHEN, EXPR_CASE_THEN}:
                errs.append(f"every '{EXPR_CASE}' arm must be {{ {EXPR_CASE_WHEN}, {EXPR_CASE_THEN} }}")
                continue
            errs.extend(validate_expr_node(arm[EXPR_CASE_WHEN]))
            errs.extend(validate_expr_node(arm[EXPR_CASE_THEN]))
        if EXPR_CASE_ELSE in node:
            errs.extend(validate_expr_node(node[EXPR_CASE_ELSE]))
        if EXPR_CASE_OPERAND in node:
            errs.extend(validate_expr_node(node[EXPR_CASE_OPERAND]))
        return errs
    if EXPR_CAST in node:
        extra = [k for k in node if k not in (EXPR_CAST, EXPR_CAST_AS, EXPR_CAST_DB_COLUMN_TYPE)]
        if extra:
            return [
                f"expression '{EXPR_CAST}' takes only '{EXPR_CAST_AS}' and "
                f"'{EXPR_CAST_DB_COLUMN_TYPE}' beside it, not {', '.join(extra)}"
            ]
        to = node.get(EXPR_CAST_AS)
        if not isinstance(to, str) or to not in EXPR_CAST_TARGETS:
            return [f"'{EXPR_CAST}' requires '{EXPR_CAST_AS}': one of {', '.join(EXPR_CAST_TARGETS)}"]
        if EXPR_CAST_DB_COLUMN_TYPE in node:
            spelling = node[EXPR_CAST_DB_COLUMN_TYPE]
            parsed = parse_db_column_type(spelling) if isinstance(spelling, str) else None
            if parsed is None or parsed[0] in ("uuid", "jsonb") or to != FIELD_SUBTYPE_STRING:
                return [
                    f"'{EXPR_CAST}' '{EXPR_CAST_DB_COLUMN_TYPE}' is a text spelling of @dbColumnType "
                    "(text, varchar, character varying, varchar(n), character varying(n), "
                    f"character(n)) with '{EXPR_CAST_AS}: {FIELD_SUBTYPE_STRING}'"
                ]
        return validate_expr_node(node[EXPR_CAST])
    if "fn" in node:
        name = node["fn"]
        sig = EXPR_FUNCTIONS.get(name) if isinstance(name, str) else None
        if sig is None:
            return [f"unknown expression fn '{name}'"]
        args = node.get("args")
        if not isinstance(args, list) or len(args) < max(sig.min_args, 1):
            return [
                f"'{name}' requires a non-empty args array" if sig.min_args <= 1
                else f"'{name}' requires at least {sig.min_args} args"
            ]
        if sig.max_args is not None and len(args) > sig.max_args:
            return [f"'{name}' takes at most {sig.max_args} args, got {len(args)}"]
        return [m for a in args for m in validate_expr_node(a)]
    if "op" in node:
        op = node["op"]
        if not isinstance(op, str):
            return ["expression 'op' must be a string"]
        if op in _COMPARISON_OPS:
            if "left" in node and "right" in node:
                return [*validate_expr_node(node["left"]), *validate_expr_node(node["right"])]
            return [f"comparison op '{op}' requires 'left' and 'right'"]
        if op in _NULL_OPS or op == EXPR_OP_NOT:
            if "arg" in node:
                return validate_expr_node(node["arg"])
            return [f"op '{op}' requires 'arg'"]
        if op in _VARIADIC_LOGIC_OPS:
            args = node.get("args")
            if isinstance(args, list) and len(args) >= 1:
                return [m for a in args for m in validate_expr_node(a)]
            return [f"op '{op}' requires a non-empty args array"]
        return [f"unknown expression op '{op}'"]
    return ["expression node must be one of {field}, {value}, {op,…}, {fn,…}, {case,…}, {now}, {cast,…}"]


def _literal_type(v: object) -> str | None:
    """The subtype of a scalar literal (coarse: a whole number → int, else double)."""
    # bool is a subclass of int in Python — check it FIRST (mirrors TS boolean-before-number).
    if isinstance(v, bool):
        return FIELD_SUBTYPE_BOOLEAN
    if isinstance(v, str):
        return FIELD_SUBTYPE_STRING
    if isinstance(v, (int, float)):
        return FIELD_SUBTYPE_INT if float(v).is_integer() else FIELD_SUBTYPE_DOUBLE
    return None  # null literal


def _is_adaptable(node: object) -> bool:
    """A numeric literal or a ``now`` node: it takes the type of the result it sits beside."""
    assert isinstance(node, dict)
    value = node.get("value")
    return ("value" in node and isinstance(value, (int, float)) and not isinstance(value, bool)) or EXPR_NOW in node


def _adapts_to(node: object, to: str) -> bool:
    """Whether an adaptable node takes ``to``: a whole number any numeric type, a fractional number only
    double, float or decimal, ``now`` a date or timestamp."""
    assert isinstance(node, dict)
    if EXPR_NOW in node:
        return to in (FIELD_SUBTYPE_DATE, FIELD_SUBTYPE_TIMESTAMP)
    if _literal_type(node["value"]) == FIELD_SUBTYPE_INT:
        return to in _EXPR_NUMERIC_SUBTYPES
    return to in (FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT, FIELD_SUBTYPE_DECIMAL)


def _unify_types(nodes: list[object], types: list[str | None]) -> tuple[str | None, list[str] | None]:
    """The one type of a case's results or a coalesce's args, and every type when they do not unify."""
    typed = [(node, t) for node, t in zip(nodes, types) if t is not None]
    anchor = next((t for node, t in typed if not _is_adaptable(node)), None)
    unified = anchor if anchor is not None else (typed[0][1] if typed else None)
    fits = all(
        t == unified or (anchor is not None and _is_adaptable(node) and _adapts_to(node, anchor))
        for node, t in typed
    )
    return (unified, None) if fits else (unified, list(dict.fromkeys(t for _, t in typed)))


class InferResult(NamedTuple):
    """The inferred field subType of an expression's root (or None if untypable),
    plus any type/resolution/op-legality errors (empty when it types cleanly)."""

    type: str | None
    errors: list[str]


def infer_expr_type(
    node: object,
    resolve_field: Callable[[str], str | None],
    is_int_stored_enum: Callable[[str], bool] = lambda _name: False,
) -> InferResult:
    """Bottom-up type inference for a computed expression. ``resolve_field(name)``
    returns the subType of a base-entity field ref (None = unresolvable). Comparisons /
    null-tests / logic → boolean; a field ref → its subType; coalesce → the unified arg
    subType. Also enforces per-operand op legality against the same bands filters use.
    ``is_int_stored_enum(name)`` is whether a ``{field}`` names an enum stored as an integer
    (``@intValueMap``), which a cast needs. Mirrors the TS inferExprType."""
    structural = validate_expr_node(node)
    if structural:
        return InferResult(None, structural)
    n = node  # type: ignore[assignment]
    assert isinstance(n, dict)

    if "field" in n:
        t = resolve_field(n["field"])
        return (
            InferResult(None, [f"expression field '{n['field']}' does not resolve to a projection field (not an aggregate) or a base entity field"])
            if t is None
            else InferResult(t, [])
        )
    if "value" in n:
        return InferResult(_literal_type(n["value"]), [])
    # now: an instant; compared with a date or local timestamp it takes that kind at lowering.
    if EXPR_NOW in n:
        return InferResult(FIELD_SUBTYPE_TIMESTAMP, [])
    if EXPR_CASE in n:
        errors: list[str] = []
        operand = infer_expr_type(n[EXPR_CASE_OPERAND], resolve_field, is_int_stored_enum) if EXPR_CASE_OPERAND in n else None
        if operand is not None:
            errors.extend(operand.errors)
        results: list[str | None] = []
        result_nodes: list[object] = []
        for arm in n[EXPR_CASE]:
            w = infer_expr_type(arm[EXPR_CASE_WHEN], resolve_field, is_int_stored_enum)
            errors.extend(w.errors)
            if operand is None and w.type is not None and w.type != FIELD_SUBTYPE_BOOLEAN:
                errors.append(f"a searched '{EXPR_CASE}' needs a boolean '{EXPR_CASE_WHEN}', got {w.type}")
            if (
                operand is not None and operand.type is not None and w.type is not None
                and "value" not in arm[EXPR_CASE_WHEN] and w.type != operand.type
            ):
                errors.append(
                    f"a simple '{EXPR_CASE}' compares its {operand.type} '{EXPR_CASE_OPERAND}' "
                    f"with a {w.type} '{EXPR_CASE_WHEN}'"
                )
            t = infer_expr_type(arm[EXPR_CASE_THEN], resolve_field, is_int_stored_enum)
            errors.extend(t.errors)
            results.append(t.type)
            result_nodes.append(arm[EXPR_CASE_THEN])
        if EXPR_CASE_ELSE in n:
            e = infer_expr_type(n[EXPR_CASE_ELSE], resolve_field, is_int_stored_enum)
            errors.extend(e.errors)
            results.append(e.type)
            result_nodes.append(n[EXPR_CASE_ELSE])
        unified, differing = _unify_types(result_nodes, results)
        if differing is not None:
            errors.append(f"'{EXPR_CASE}' results have differing types ({', '.join(differing)})")
        return InferResult(unified, errors)

    if EXPR_CAST in n:
        inner = n[EXPR_CAST]
        operand = infer_expr_type(inner, resolve_field, is_int_stored_enum)
        to = n[EXPR_CAST_AS]
        field_ref = inner.get("field") if isinstance(inner, dict) else None
        problem = cast_problem(
            operand.type, to, isinstance(field_ref, str) and is_int_stored_enum(field_ref)
        )
        return InferResult(
            to, operand.errors if problem is None else [*operand.errors, f"'{EXPR_CAST}': {problem}"]
        )
    if "fn" in n:
        name = n["fn"]
        sig = EXPR_FUNCTIONS[name]
        args = n["args"]
        arg_results = [infer_expr_type(a, resolve_field, is_int_stored_enum) for a in args]
        errors = [e for r in arg_results for e in r.errors]
        same: list[str | None] = []
        same_nodes: list[object] = []
        for i, a in enumerate(arg_results):
            kind = sig.params[min(i, len(sig.params) - 1)]
            if a.type is None:
                continue  # a null literal fits any parameter
            if kind == "same":
                same.append(a.type)
                same_nodes.append(args[i])
            elif kind == "string" and a.type != FIELD_SUBTYPE_STRING:
                errors.append(f"'{name}' argument {i + 1} must be a string, got {a.type}")
            elif kind == "int" and a.type != FIELD_SUBTYPE_INT:
                # Postgres resolves these functions over int4 only (no implicit bigint -> int for a call).
                hint = f"; cast it ({{ cast: <expr>, as: int }})" if a.type == FIELD_SUBTYPE_LONG else ""
                errors.append(f"'{name}' argument {i + 1} must be an int, got {a.type}{hint}")
            elif kind == "scalar" and a.type in _EXPR_NON_SCALAR_SUBTYPES:
                errors.append(f"'{name}' argument {i + 1} must be a scalar, got {a.type}")
        # Adaptable literals (an int literal beside a decimal) fit the typed anchor.
        unified, differing = _unify_types(same_nodes, same)
        if differing is not None:
            errors.append(f"'{name}' arguments have differing types ({', '.join(differing)})")
        if sig.ordered and unified is not None and (
            unified == FIELD_SUBTYPE_BOOLEAN or unified in _EXPR_NON_SCALAR_SUBTYPES
        ):
            errors.append(f"'{name}' needs ordered arguments, got {unified}")
        result = (
            unified if sig.result == "same"
            else FIELD_SUBTYPE_INT if sig.result == "int"
            else FIELD_SUBTYPE_STRING
        )
        return InferResult(result, errors)

    op = n["op"]
    if op in _COMPARISON_OPS:
        left = infer_expr_type(n["left"], resolve_field, is_int_stored_enum)
        right = infer_expr_type(n["right"], resolve_field, is_int_stored_enum)
        errors = [*left.errors, *right.errors]
        if left.type is not None and op not in ops_for_subtype(left.type):
            errors.append(f"op '{op}' is not legal for a {left.type} operand")
        return InferResult(FIELD_SUBTYPE_BOOLEAN, errors)
    if op in _NULL_OPS:
        return InferResult(FIELD_SUBTYPE_BOOLEAN, infer_expr_type(n["arg"], resolve_field, is_int_stored_enum).errors)
    if op == EXPR_OP_NOT or op in _VARIADIC_LOGIC_OPS:
        kids = [n["arg"]] if op == EXPR_OP_NOT else n["args"]
        errors = []
        for k in kids:
            kt = infer_expr_type(k, resolve_field, is_int_stored_enum)
            errors.extend(kt.errors)
            if kt.type is not None and kt.type != FIELD_SUBTYPE_BOOLEAN:
                errors.append(f"op '{op}' requires boolean operands, got {kt.type}")
        return InferResult(FIELD_SUBTYPE_BOOLEAN, errors)
    return InferResult(None, [f"unknown expression op '{op}'"])


# ---------------------------------------------------------------------------
# Pass: dataGrid @filter field + op validation
# ---------------------------------------------------------------------------
# For each object.* node, build a filterable map from effective fields.
# For each layout.dataGrid child's @filter dict: check that each referenced
# field is filterable and that each operator is allowed for that field's subtype.


def _validate_datagrid_filter_values(
    root: MetaData,
    errors: list[MetaError],
) -> None:
    for node in _walk(root):
        if node.type != TYPE_OBJECT:
            continue
        if not isinstance(node, MetaObject):
            continue

        # Build filterable map: field_name → allowed ops set
        # ops_for_field, not ops_for_subtype — an int-backed field.enum
        # (@intValueMap) stores as an integer, so `like` is not in its band.
        filterable: dict[str, frozenset[str]] = {
            f.name: ops_for_field(f)
            for f in node.fields()
            if f.attrs().get("filterable") is True
        }

        for child in node.children():
            if child.type != TYPE_LAYOUT or child.sub_type != LAYOUT_SUBTYPE_DATA_GRID:
                continue
            # ADR-0039: resolving — a layout may inherit @filter via extends (mirrors
            # the TS validateDataGridFilterValues `layout.attr`, which resolves —
            # validation-passes.ts:1260).
            filter_value = child.get_meta_attr(LAYOUT_ATTR_FILTER)
            if filter_value is None:
                continue
            if not isinstance(filter_value, dict):
                # Type check handled by attr-schema pass (ERR_BAD_ATTR_VALUE).
                continue

            _check_datagrid_filter_clauses(node, child, filter_value, filterable, errors)


def _check_datagrid_filter_clauses(
    node: MetaObject,
    layout: MetaData,
    clauses: dict,
    filterable: dict[str, frozenset[str]],
    errors: list[MetaError],
) -> None:
    """Check one level of a dataGrid @filter. An ``and``/``or`` key is a composition
    whose list items are themselves filter objects -- recurse into each, never read
    the key as a field name (mirrors the TS reference ``checkFilterClauses``)."""
    for field_name, clause in clauses.items():
        if field_name == _FILTER_COMPOSE_AND or field_name == _FILTER_COMPOSE_OR:
            if isinstance(clause, list):
                for sub in clause:
                    if isinstance(sub, dict):
                        _check_datagrid_filter_clauses(node, layout, sub, filterable, errors)
            continue
        if field_name not in filterable:
            errors.append(
                MetaError(
                    f"{_node_label(node)} layout.dataGrid '{layout.name}' @filter "
                    f"references field '{field_name}' which is not a filterable field "
                    f"on this object",
                    ErrorCode.ERR_BAD_ATTR_FILTER,
                    envelope=layout.source,
                )
            )
            continue

        allowed_ops = filterable[field_name]
        if not isinstance(clause, dict):
            # Shorthand (scalar/list/null) desugared to op-object by FilterAttr;
            # if still not a dict here, skip (attr-schema pass covers type errors).
            continue
        for op in clause:
            if op not in allowed_ops:
                field_obj = node.find_field(field_name)
                sub_type = field_obj.sub_type if field_obj is not None else "?"
                errors.append(
                    MetaError(
                        f"{_node_label(node)} layout.dataGrid '{layout.name}' @filter "
                        f"uses operator '{op}' on field '{field_name}' which is not "
                        f"allowed for field subtype '{sub_type}'",
                        ErrorCode.ERR_BAD_ATTR_FILTER,
                        envelope=layout.source,
                    )
                )


# ---------------------------------------------------------------------------
# Pass: object.projection view-level @filter reference validation (#207)
# ---------------------------------------------------------------------------
# A projection's optional row-scope @filter (a portable attr.filter object,
# desugared to { field: { op: value }, and?: [...], or?: [...] }) lowers to the
# view's outer WHERE. Two fail-closed reference checks — the cross-port-gated
# core, mirroring the TS reference validateProjectionFilter. (The operator-band
# and malformed-compose-shape checks in the TS reference are TS-only hardening,
# NOT gated cross-port, and are deliberately NOT mirrored here.)
#
#   1. Dangling ref — a field-ref naming no OWN declared field of the projection
#      → ERR_BAD_ATTR_FILTER (a view-level @filter may only reference the
#      projection's own declared fields).
#   2. Aggregate-derived ref — a field-ref naming an OWN field whose origin child
#      is aggregate-derived (origin subType is anything OTHER than passthrough /
#      computed) → ERR_BAD_ATTR_FILTER (a WHERE runs before aggregation, so it
#      cannot filter on an aggregate).
#
# Own accessors throughout: the @filter is declared locally on the projection and
# origin.* never inherits (ADR-0029/0039), mirroring the TS ownAttr/ownChildren.


def _validate_origin_segments_and_correlation(root: MetaData, errors: list[MetaError]) -> None:
    """Origin segments and correlated filters, on every origin.first / origin.aggregate:

    * ``@segment`` names a segment.filter declared on the related entity (the ``@of`` entity,
      else the ``@via`` terminal) — ERR_INVALID_ORIGIN otherwise;
    * an ``@filter`` operand ``{ field: "<name>" }`` names a field of the base row (the
      projection's base entity, or the entity hosting the field), with an op that compares two
      columns; the null-safe ops take only such an operand — ERR_BAD_ATTR_FILTER otherwise.

    Mirrors the TS ``validateOriginSegmentsAndCorrelation``.
    """
    for obj in root.own_children():
        if obj.type != TYPE_OBJECT or obj.sub_type not in (OBJECT_SUBTYPE_PROJECTION, OBJECT_SUBTYPE_ENTITY):
            continue
        pkg = referrer_package_of(obj)
        # ADR-0039 sanctioned own: origin.* never inherits; each is judged where declared.
        for field in (c for c in obj.own_children() if c.type == TYPE_FIELD):
            for origin in field.own_children():
                if origin.type != TYPE_ORIGIN or origin.sub_type not in (
                    ORIGIN_SUBTYPE_FIRST, ORIGIN_SUBTYPE_AGGREGATE
                ):
                    continue
                where = f"origin.{origin.sub_type} on {obj.name}.{field.name}"
                segment = origin.attr(ORIGIN_ATTR_SEGMENT)
                if isinstance(segment, str):
                    related = _origin_related_entity(origin, root, pkg)
                    if related is not None and not any(
                        # ADR-0039: resolving — a segment may be inherited through extends.
                        c.type == TYPE_SEGMENT and c.name == segment for c in related.children()
                    ):
                        errors.append(MetaError(
                            f'{where}: @segment "{segment}" is not a segment declared on '
                            f'"{related.name}", the entity whose rows it scopes.',
                            ErrorCode.ERR_INVALID_ORIGIN, envelope=origin.source))
                filter_value = origin.attr(ORIGIN_ATTR_FILTER)
                if filter_value is None:
                    continue
                base = _derive_base_entity(obj, root, pkg, field.name, origin.source, [])
                if base is not None:
                    _check_correlated_operands(
                        filter_value, base, where, origin.source, errors,
                        obj.sub_type == OBJECT_SUBTYPE_PROJECTION,
                    )


def _origin_related_entity(origin: MetaData, root: MetaData, pkg: str) -> MetaData | None:
    """The entity an origin.first / origin.aggregate spans: its ``@of`` entity, else its ``@via``
    terminal. ``None`` when neither resolves (the origin pass reports why)."""
    of_ref = origin.attr(ORIGIN_ATTR_OF)
    if isinstance(of_ref, str):
        target = _validate_entity_field_ref(of_ref, ORIGIN_ATTR_OF, "", root, pkg, [], origin, "")
        if target is not None:
            return target[0]
    via = origin.attr(ORIGIN_ATTR_VIA)
    if isinstance(via, str):
        walked = _validate_via_path(via, "", root, pkg, [], origin, "")
        if walked is not None:
            return walked.terminal
    return None


def _check_correlated_operands(
    filter_value: object, base: MetaData, where: str, source: object, errors: list[MetaError],
    on_projection: bool,
) -> None:
    if not isinstance(filter_value, dict):
        return
    for key, clause in filter_value.items():
        if key in (_FILTER_COMPOSE_AND, _FILTER_COMPOSE_OR):
            if isinstance(clause, list):
                for sub in clause:
                    _check_correlated_operands(sub, base, where, source, errors, on_projection)
            continue
        if not isinstance(clause, dict):
            continue
        for op, value in clause.items():
            is_operand = isinstance(value, dict) and FILTER_OPERAND_FIELD in value
            null_safe = op in (FILTER_OP_IS_DISTINCT_FROM, FILTER_OP_IS_NOT_DISTINCT_FROM)
            if not is_operand:
                if null_safe:
                    errors.append(MetaError(
                        f'{where}: @filter on "{key}" uses "{op}", which compares with a base-row field: '
                        f'write {{ {op}: {{ {FILTER_OPERAND_FIELD}: "<base field>" }} }}.',
                        ErrorCode.ERR_BAD_ATTR_FILTER, envelope=source))
                continue
            name = value[FILTER_OPERAND_FIELD]
            if op not in CORRELATED_FILTER_OPS:
                errors.append(MetaError(
                    f'{where}: @filter on "{key}" compares with a base-row field using "{op}"; a '
                    f"correlated operand takes {', '.join(CORRELATED_FILTER_OPS)}.",
                    ErrorCode.ERR_BAD_ATTR_FILTER, envelope=source))
                continue
            # ADR-0039: resolving — a base field may be inherited.
            if not (isinstance(name, str) and any(
                c.type == TYPE_FIELD and c.name == name for c in base.children()
            )):
                # rc.21 part B (U4): on a projection, the operand may be a PATH of to-one hops from
                # the base row and a field of the entity reached ("orderId.customerId"), joined on
                # the outer row.
                path = (
                    resolve_filter_path(base, name)
                    if isinstance(name, str) and "." in name and on_projection else None
                )
                if path is not None and not isinstance(path, str):
                    continue
                if isinstance(path, str):
                    message = f'{where}: @filter on "{key}" compares with the base-row path "{name}": {path}.'
                elif isinstance(name, str) and "." in name and not on_projection:
                    message = (
                        f'{where}: @filter on "{key}" compares with the path "{name}"; a path operand '
                        f"is legal only on a projection, whose view joins it."
                    )
                else:
                    message = (
                        f'{where}: @filter on "{key}" names base-row field "{name}", which '
                        f'"{base.name}" does not declare.'
                    )
                errors.append(MetaError(message, ErrorCode.ERR_BAD_ATTR_FILTER, envelope=source))


def _entity_field_aggregates(f: MetaData) -> bool:
    # ADR-0039: own — origin.* never inherits (ADR-0029).
    return any(c.type == TYPE_ORIGIN and c.sub_type == ORIGIN_SUBTYPE_AGGREGATE for c in f.own_children())


def _filter_keys(filter_value: object, out: list[str] | None = None) -> list[str]:
    """Every field key of a (desugared) filter, through and/or."""
    out = [] if out is None else out
    if not isinstance(filter_value, dict):
        return out
    for key, val in filter_value.items():
        if key in (_FILTER_COMPOSE_AND, _FILTER_COMPOSE_OR):
            if isinstance(val, list):
                for sub in val:
                    _filter_keys(sub, out)
        else:
            out.append(key)
    return out


def _grain_value_object(obj: MetaData, root: MetaData) -> MetaData | None:
    """rc.21 part B (U14): the value object a ``@grain`` projection's rows are elements of, if it
    has one. Mirrors the TS ``_grainValueObject``."""
    if obj.sub_type != OBJECT_SUBTYPE_PROJECTION:
        return None
    grain = obj.attr(OBJECT_PROJECTION_ATTR_GRAIN)
    if not isinstance(grain, str):
        return None
    base = _derive_base_entity(obj, root, referrer_package_of(obj), "@grain", obj.source, [])
    field = None if base is None else next(
        (c for c in base.children() if c.type == TYPE_FIELD and c.name == grain), None)
    return None if field is None else bound_ref_target(field, FIELD_ATTR_OBJECT_REF)


def _validate_projection_union_and_grain(root: MetaData, errors: list[MetaError]) -> None:
    """rc.21 part B — the projection shapes beside a plain view. Mirrors the TS
    ``validateProjectionUnionAndGrain``:

    - ``@union`` names projections whose rows join this one's: each must be an
      object.projection other than this one, with the same effective fields in order (name,
      subtype, array-ness, ``@column`` and an enum's members and value maps), and must not
      declare its own ``@union``; ``@unionAll`` needs ``@union``;
    - ``@grain`` names a base-entity field.object array stored as jsonb with an
      ``@objectRef``; such a projection holds no origin.aggregate, and ``@grainOrdinal``
      names one of its own field.int / field.long fields with no origin and no extends.
    Every finding is ``ERR_BAD_ATTR_VALUE`` on the projection."""
    # ADR-0039 sanctioned own: root has no super, and every projection is declared at root level.
    for obj in root.own_children():
        if obj.type != TYPE_OBJECT or obj.sub_type != OBJECT_SUBTYPE_PROJECTION:
            continue

        def bad(message: str, obj: MetaData = obj) -> None:
            errors.append(MetaError(
                f"object.projection {obj.name}: {message}",
                ErrorCode.ERR_BAD_ATTR_VALUE, envelope=obj.source))

        # ADR-0039 sanctioned own: validating the own declaration — a projection's @union and
        # @grain name ITS view's shape; an extender declares its own.
        union = obj.attr(OBJECT_PROJECTION_ATTR_UNION)
        if obj.attr(OBJECT_PROJECTION_ATTR_UNION_ALL) is not None and union is None:
            bad(f"@{OBJECT_PROJECTION_ATTR_UNION_ALL} needs @{OBJECT_PROJECTION_ATTR_UNION}.")
        if union is not None:
            referrer_pkg = referrer_package_of(obj)
            mine = [_union_shape(f) for f in obj.children() if f.type == TYPE_FIELD]
            for name in union if isinstance(union, list) else [union]:
                member = resolve_object_ref(root, name, referrer_pkg) if isinstance(name, str) else None
                if member is None or member.type != TYPE_OBJECT or member.sub_type != OBJECT_SUBTYPE_PROJECTION:
                    bad(f'@{OBJECT_PROJECTION_ATTR_UNION} names "{name}", which is not an object.projection.')
                    continue
                if member is obj:
                    bad(f"@{OBJECT_PROJECTION_ATTR_UNION} names the projection itself.")
                    continue
                # ADR-0039 sanctioned own: a member's own @union would be flattened away, silently.
                if member.attr(OBJECT_PROJECTION_ATTR_UNION) is not None:
                    bad(f'@{OBJECT_PROJECTION_ATTR_UNION} member "{member.name}" declares its own '
                        f"@{OBJECT_PROJECTION_ATTR_UNION}; name its members here instead.")
                theirs = [_union_shape(f) for f in member.children() if f.type == TYPE_FIELD]
                if mine != theirs:
                    bad(f'@{OBJECT_PROJECTION_ATTR_UNION} member "{member.name}" has a different shape: '
                        f"({', '.join(theirs)}) where this view is ({', '.join(mine)}). "
                        "A union's members have the same fields, in order.")

        # ADR-0039 sanctioned own: validating the own declaration (see above).
        grain = obj.attr(OBJECT_PROJECTION_ATTR_GRAIN)
        ordinal = obj.attr(OBJECT_PROJECTION_ATTR_GRAIN_ORDINAL)
        if ordinal is not None and grain is None:
            bad(f"@{OBJECT_PROJECTION_ATTR_GRAIN_ORDINAL} needs @{OBJECT_PROJECTION_ATTR_GRAIN}.")
        if not isinstance(grain, str):
            continue
        base = _derive_base_entity(obj, root, referrer_package_of(obj), "@grain", obj.source, [])
        field = None if base is None else next(
            (c for c in base.children() if c.type == TYPE_FIELD and c.name == grain), None)
        storage = None if field is None else field.get_meta_attr(FIELD_ATTR_STORAGE)
        if (
            field is None
            or field.sub_type != FIELD_SUBTYPE_OBJECT
            or not field.resolved_is_array()
            or (storage is not None and storage != STORAGE_JSONB)
            or bound_ref_target(field, FIELD_ATTR_OBJECT_REF) is None
        ):
            of_base = "" if base is None else f' "{base.name}"'
            bad(f'@{OBJECT_PROJECTION_ATTR_GRAIN} "{grain}" must name a field.object array '
                f"(isArray, jsonb storage, with @objectRef) of the base entity{of_base}.")
        for f in (c for c in obj.children() if c.type == TYPE_FIELD):
            # ADR-0039 sanctioned own: origin.* never inherits (ADR-0029).
            if any(c.type == TYPE_ORIGIN and c.sub_type == ORIGIN_SUBTYPE_AGGREGATE for c in f.own_children()):
                bad(f'"{f.name}" is an origin.aggregate; a @grain view has one row per element and groups nothing.')
        if ordinal is not None:
            f = next((c for c in obj.children() if c.type == TYPE_FIELD and c.name == ordinal), None)
            # ADR-0039 sanctioned own: origin.* never inherits (ADR-0029).
            if (
                f is None
                or f.sub_type not in (FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG)
                or any(c.type == TYPE_ORIGIN for c in f.own_children())
                or f.super_data is not None
            ):
                bad(f'@{OBJECT_PROJECTION_ATTR_GRAIN_ORDINAL} "{ordinal}" must name a field.int or '
                    "field.long of the projection, with no origin and no extends.")


def _union_shape(f: MetaData) -> str:
    """One field as a ``@union`` compares it: name, subtype, array-ness, ``@column``, and for
    an enum its members and value maps (they are part of the column's meaning)."""
    arr = "[]" if f.resolved_is_array() else ""
    col = f.get_meta_attr(FIELD_ATTR_COLUMN)
    enum_shape = "" if f.sub_type != FIELD_SUBTYPE_ENUM else " " + json.dumps([
        f.get_meta_attr(FIELD_ATTR_VALUES),
        f.get_meta_attr(FIELD_ATTR_INT_VALUE_MAP),
        f.get_meta_attr(FIELD_ATTR_STRING_VALUE_MAP),
    ], sort_keys=True)
    return f"{f.name}: field.{f.sub_type}{arr}" + (f" @column {col}" if isinstance(col, str) else "") + enum_shape


def _validate_projection_filter(
    root: MetaData,
    errors: list[MetaError],
) -> None:
    # ADR-0039 sanctioned own: root has no super, and every projection is declared
    # at the root level (mirrors the TS reference's root.children() walk).
    for obj in root.own_children():
        if obj.type != TYPE_OBJECT or obj.sub_type != OBJECT_SUBTYPE_PROJECTION:
            continue
        # The EFFECTIVE @filter — every level of an extends chain, supers first, ANDed — is
        # what the view applies, so it is what is checked.
        filter_value = effective_projection_filter(obj)
        # Non-object shapes are rejected by the attr-schema pass (ERR_BAD_ATTR_VALUE).
        if not isinstance(filter_value, dict):
            continue

        # The projection's EFFECTIVE fields (the declared set IS the exposure — FR-024 /
        # ADR-0028), each marked aggregate-derived or not. ADR-0039: resolving — a field
        # inherited from a super projection is a column of this view; its origin is read own.
        fields: dict[str, bool] = {}
        for f in obj.children():
            if f.type != TYPE_FIELD:
                continue
            origin = next((c for c in f.own_children() if c.type == TYPE_ORIGIN), None)
            fields[f.name] = (
                origin is not None
                and origin.sub_type != ORIGIN_SUBTYPE_PASSTHROUGH
                and origin.sub_type != ORIGIN_SUBTYPE_COMPUTED
            )
        reported: set[str] = set()
        # A field of the BASE entity the view does not output is filterable too (a WHERE reads
        # the base row); a projection field of the same name wins. No base, no fallback: the
        # origin passes report why one cannot be derived.
        base = _derive_base_entity(obj, root, referrer_package_of(obj), "@filter", obj.source, [])
        if base is not None and base is not obj:
            for f in base.children():
                if f.type == TYPE_FIELD and f.name not in fields:
                    fields[f.name] = _entity_field_aggregates(f)
            # A key that is a PATH of to-one hops from the base, then a field of the entity
            # reached (``caseId.status``). Not output; the view joins what it walks.
            for key in _filter_keys(filter_value):
                if key in fields:
                    continue
                path = resolve_filter_path(base, key)
                if path is None:
                    continue
                if isinstance(path, str):
                    errors.append(MetaError(
                        f'projection "{obj.name}" @filter path "{key}" does not resolve: {path}.',
                        ErrorCode.ERR_BAD_ATTR_FILTER, envelope=obj.source))
                    fields[key] = False
                    reported.add(key)
                    continue
                fields[key] = _entity_field_aggregates(path.field)

        _check_projection_filter_refs(filter_value, fields, reported, obj, errors)


def _check_projection_filter_refs(
    filter_obj: dict,
    fields: dict[str, bool],
    reported: set[str],
    obj: MetaData,
    errors: list[MetaError],
) -> None:
    """Recursively check each field-ref key of a (possibly composed) @filter. *fields* maps each
    referable name to whether it is aggregate-derived; *reported* names keys already refused."""
    for key, clause in filter_obj.items():
        if key == _FILTER_COMPOSE_AND or key == _FILTER_COMPOSE_OR:
            # Recurse into each OBJECT sub-clause. A non-array clause / non-object
            # element is malformed-compose-shape — TS-reference-only hardening, NOT
            # gated cross-port — so skip (do not error) rather than mirror it here.
            if not isinstance(clause, list):
                continue
            for sub in clause:
                if isinstance(sub, dict):
                    _check_projection_filter_refs(sub, fields, reported, obj, errors)
            continue

        # A field-ref key.
        if key in reported:
            continue
        if key not in fields:
            errors.append(
                MetaError(
                    f"projection '{obj.name}' @filter references '{key}', which is not "
                    f"a declared field of the projection or of its base entity. A view-level "
                    f"@filter may only reference those fields.",
                    ErrorCode.ERR_BAD_ATTR_FILTER,
                    envelope=obj.source,
                )
            )
            continue
        if fields[key]:
            errors.append(
                MetaError(
                    f"projection '{obj.name}' @filter references '{key}', an "
                    f"aggregate-derived field. A view-level WHERE runs before "
                    f"aggregation, so it cannot filter on an aggregate.",
                    ErrorCode.ERR_BAD_ATTR_FILTER,
                    envelope=obj.source,
                )
            )


# ---------------------------------------------------------------------------
# Pass: origin @from / @of / @via path validation
# ---------------------------------------------------------------------------
# For each field node that has an origin.passthrough or origin.aggregate child,
# validate that the dotted references resolve against the known object index.
#
# @from (passthrough) / @of (aggregate): "Entity.fieldName"
#   - The entity must exist in the tree; the field must exist on that entity.
#
# @via (optional on passthrough, required on aggregate): "Entity.rel1[.rel2...]"
#   - Split on "."; first segment is the entity name (must exist in index).
#   - Each subsequent segment is a relationship name on the current entity;
#     the relationship's @objectRef names the next entity (must exist in index);
#     advance the current-entity pointer.
#   - Any missing entity/relationship → ERR_INVALID_ORIGIN.


def _relationships_by_name(obj: MetaObject) -> dict[str, MetaData]:
    """Return a name → node map of all relationship children on *obj* (effective)."""
    result: dict[str, MetaData] = {}
    for child in obj.children():
        if child.type == TYPE_RELATIONSHIP and child.name:
            result[child.name] = child
    return result


def _find_reference(obj: MetaObject, name: str) -> MetaData | None:
    """Find an ``identity.reference`` (a forward FK) by name — the "reference hop"
    FR-024 allows in a ``@via`` path. The reference IS the FK (single source of truth
    for direction + join column), so naming it navigates its many-to-one edge without
    a redundant ``relationship.*``. Effective (inherited via extends:/super:)."""
    for child in obj.children():
        if (
            child.type == TYPE_IDENTITY
            and child.sub_type == IDENTITY_SUBTYPE_REFERENCE
            and child.name == name
        ):
            return child
    return None


def _reverse_hop_name(holder: MetaData) -> str:
    """The name a ``@via`` hop takes when it walks an identity.reference BACKWARDS, from the
    referenced entity to the one that declares it: lowerFirst of the holder's collection name
    (``consents`` for ``Consent``, so ``Patient.consents`` walks Consent.patient backwards)."""
    plural = collection_name_of(holder)
    return plural[:1].lower() + plural[1:]


def _find_reverse_reference_hops(
    target: MetaData, hop_name: str, root: MetaData
) -> list[tuple[MetaData, MetaData]]:
    """Every (holder, identity.reference) where a concrete root object whose reverse hop name is
    *hop_name* declares a reference onto *target*. One is the hop; none means the hop is not a
    reverse; more than one is ambiguous. A declared relationship or reference of the same name on
    *target* always wins; callers look those up first. Mirrors TS ``findReverseReferenceHops``."""
    found: list[tuple[MetaData, MetaData]] = []
    for holder in root.children():
        if holder.type != TYPE_OBJECT or holder.is_abstract or _reverse_hop_name(holder) != hop_name:
            continue
        # ADR-0039: resolving — an inherited reference counts.
        for ref in holder.children():
            if (
                ref.type == TYPE_IDENTITY
                and ref.sub_type == IDENTITY_SUBTYPE_REFERENCE
                # Compare the bound target, never a short name.
                and bound_ref_target(ref, IDENTITY_REFERENCE_ATTR_REFERENCES) is target
            ):
                found.append((holder, ref))
    return found


def _is_reference_hop(hop: MetaData) -> bool:
    """True for an ``identity.reference`` node (a ``@via`` reference hop)."""
    return hop.type == TYPE_IDENTITY and hop.sub_type == IDENTITY_SUBTYPE_REFERENCE


def _hop_target_name(hop: MetaData) -> object:
    """The target entity a ``@via`` hop points at: @objectRef (relationship) or
    @references (reference hop)."""
    if _is_reference_hop(hop):
        return hop.get_meta_attr(IDENTITY_REFERENCE_ATTR_REFERENCES)
    return hop.get_meta_attr(RELATIONSHIP_ATTR_OBJECT_REF)


def _validate_entity_field_ref(
    ref: str,
    attr_name: str,
    context: str,
    root: MetaData,
    referrer_pkg: str,
    errors: list[MetaError],
    origin_node: MetaData,
    referrer: str,
) -> tuple[MetaObject, MetaData] | None:
    """Validate a dotted 'Entity.fieldName' reference.

    Returns the resolved (entity, field-node) on full success (FR-024 B5 needs
    the entity for @via inference; B6 agreement needs the field node), or None
    when any error was pushed (malformed shape / unknown entity / unknown field).

    *attr_name* is used only for the error message text; *context* identifies the
    origin node for diagnostic purposes; *origin_node* carries the parse-time
    envelope (files/json_path); *referrer* is the canonical referrer FQN
    (``<projection-FQN>::<fieldName>``) attached to the FR5d ResolvedSource
    envelope so consumers know which node declared the broken reference.
    """
    # ADR-0059 §2: the owner ends at the first '.' AFTER the last '::', so a
    # parent-relative '..::Entity.field' owner keeps its dots.
    _owner, _tail = split_child_tail(ref)
    parts = (_owner, _tail[1:])
    if not _owner or not _tail[1:]:
        # Malformed shape — not a reference-resolution failure per se, but TS
        # emits format=resolved here too (with target=the bad string) so every
        # FR5d site is shape-consistent across the four ports.
        errors.append(
            MetaError(
                f"{context} @{attr_name}='{ref}' must be in 'EntityName.fieldName' format",
                ErrorCode.ERR_INVALID_ORIGIN,
                envelope=resolved_source(origin_node.source, referrer, ref),
            )
        )
        return None
    entity_name, field_name = parts
    if _report_over_drop(entity_name, referrer_pkg, context, attr_name, ref, origin_node, referrer, errors):
        return None
    # ADR-0042 — a bare @from/@of entity head resolves in the host/projection's package.
    entity = resolve_object_ref(root, entity_name, referrer_pkg)
    if entity is None:
        # FR5d — entity half of the ref didn't resolve. target = full ref.
        errors.append(
            MetaError(
                f"{context} @{attr_name}='{ref}' references unknown entity '{entity_name}'",
                ErrorCode.ERR_INVALID_ORIGIN,
                envelope=resolved_source(origin_node.source, referrer, ref),
            )
        )
        return None
    field_node = next((f for f in entity.fields() if f.name == field_name), None)
    if field_node is None:
        # A member of a flattened value object, through the field that embeds it.
        flattened = resolve_flattened_member(entity, field_name)
        if flattened is not None:
            field_node = flattened.member
    if field_node is None:
        # FR5d — entity resolved, field on it did not. target = full ref.
        known = sorted(f.name for f in entity.fields())
        errors.append(
            MetaError(
                f"{context} @{attr_name}='{ref}' references field '{field_name}' which does "
                f"not exist on entity '{entity_name}' (known fields: {known})",
                ErrorCode.ERR_INVALID_ORIGIN,
                envelope=resolved_source(origin_node.source, referrer, ref),
            )
        )
        return None
    return (entity, field_node)


def origin_filter_entity(origin: MetaData, root: MetaData) -> MetaData | None:
    """The entity an origin.aggregate's or origin.first's ``@filter`` keys name: the ``@of``
    entity, else the ``@via`` terminal. None when neither resolves (the origin pass reports why)."""
    field = origin.parent
    projection = field.parent if field is not None else None
    if field is None or projection is None:
        return None
    pkg = referrer_package_of(projection)
    referrer = f"{projection.fqn()}::{field.name}"
    # ADR-0039 sanctioned own: origin.* never inherits (ADR-0029).
    of_ref = origin.attr(ORIGIN_ATTR_OF)
    if isinstance(of_ref, str) and of_ref:
        target = _validate_entity_field_ref(of_ref, ORIGIN_ATTR_OF, "", root, pkg, [], origin, referrer)
        return target[0] if target is not None else None
    via = origin.attr(ORIGIN_ATTR_VIA)
    walked = _validate_via_path(via, "", root, pkg, [], origin, referrer) if isinstance(via, str) and via else None
    return walked.terminal if walked is not None else None


class WalkedViaPath(NamedTuple):
    """A fully-walked ``@via`` path: the relationship hop nodes in path order,
    plus the entity they terminate at. Returned as a pair (rather than re-walking
    for the terminal) because a second walk means a second copy of the ADR-0042
    package-resolution rule — mirrors the TS ``WalkedViaPath``."""

    hops: list[MetaData]
    terminal: MetaData
    #: ids of the hops that walk an identity.reference backwards (to-many by construction),
    #: each mapped to the hop name the path wrote.
    reverse: Mapping[int, str] | None = None


def _report_over_drop(owner: str, referrer_pkg: str, where: str, attr_name: str, ref: str,
                      origin_node: MetaData, referrer: str, errors: list[MetaError]) -> bool:
    """ADR-0059 §2: a ``..::`` owner climbing above the root package is
    ERR_BAD_ATTR_VALUE. Appends the error and returns True on over-drop."""
    try:
        owner_candidate_keys(owner, referrer_pkg)
        return False
    except RefOverDropError:
        errors.append(
            MetaError(
                f"{where} @{attr_name}='{ref}': \"{owner}\" climbs above the root package — "
                f"each \"..::\" drops one segment of the package \"{referrer_pkg}\".",
                ErrorCode.ERR_BAD_ATTR_VALUE,
                envelope=resolved_source(origin_node.source, referrer, ref),
            )
        )
        return True


def _validate_via_path(
    via: str,
    context: str,
    root: MetaData,
    referrer_pkg: str,
    errors: list[MetaError],
    origin_node: MetaData,
    referrer: str,
) -> WalkedViaPath | None:
    """Validate a dotted relationship path 'Entity.rel1[.rel2...]'.

    Returns the walked relationship hop nodes (in path order) together with the
    TERMINAL entity node on full success (FR-024 B5 runs the cardinality checks
    over the hops; #335's whole-object @agg:collect has no @of entity, so its
    @orderBy keys and value-object members resolve against the terminal);
    appends ERR_INVALID_ORIGIN and returns None if not. ``terminal`` is defined
    exactly when ``hops`` is — every early exit returns None.

    *origin_node* carries the parse-time envelope (files/json_path); *referrer*
    is the canonical referrer FQN (``<projection-FQN>::<fieldName>``) attached
    to the FR5d ResolvedSource envelope.

    Multi-hop walks track the deepest-valid-prefix and name it in the error
    message on a hop failure (mirrors TS reference at validation-passes.ts
    L304-L325).
    """
    _owner, _tail = split_child_tail(via)
    segments = [_owner, *_tail[1:].split(".")] if _tail else [_owner]
    if not _owner or len(segments) < 2:
        errors.append(
            MetaError(
                f"{context} @via='{via}' must be in 'EntityName.relName[.relName...]' format",
                ErrorCode.ERR_INVALID_ORIGIN,
                envelope=resolved_source(origin_node.source, referrer, via),
            )
        )
        return None

    # First segment: starting entity. ADR-0042 — a bare @via HEAD resolves in the
    # host/projection's package.
    current_name = segments[0]
    if _report_over_drop(current_name, referrer_pkg, context, "via", via, origin_node, referrer, errors):
        return None
    current_entity = resolve_object_ref(root, current_name, referrer_pkg)
    if current_entity is None:
        errors.append(
            MetaError(
                f"{context} @via='{via}' references unknown entity '{current_name}'",
                ErrorCode.ERR_INVALID_ORIGIN,
                envelope=resolved_source(origin_node.source, referrer, via),
            )
        )
        return None

    # FR5d — track the deepest-valid-prefix as we walk. The prefix starts at
    # the entity name (resolved above) and grows by one segment per successful
    # relationship hop. On hop failure the message names the prefix that DID
    # resolve so authors can fix multi-hop typos quickly.
    valid_segments: list[str] = [current_name]
    hops: list[MetaData] = []
    reverse: dict[int, str] = {}
    for rel_name in segments[1:]:
        rels = _relationships_by_name(current_entity)
        # FR-024: a hop may name a relationship OR a reference-only FK
        # (identity.reference) — the reference IS a navigable many-to-one edge.
        rel_node = rels.get(rel_name) or _find_reference(current_entity, rel_name)
        if rel_node is None:
            # A hop may walk an identity.reference BACKWARDS, from the entity it targets to the
            # entity that declares it, named by that entity's collection name
            # (``Patient.consents`` for Consent.patient). A declared relationship or reference of
            # the same name wins (above).
            reversed_hops = _find_reverse_reference_hops(current_entity, rel_name, root)
            if len(reversed_hops) == 1:
                holder, ref = reversed_hops[0]
                valid_segments.append(rel_name)
                hops.append(ref)
                reverse[id(ref)] = rel_name
                current_entity = holder
                continue
            if len(reversed_hops) > 1:
                names = ", ".join(f'"{r.name}"' for _, r in reversed_hops)
                errors.append(
                    MetaError(
                        f'{context} @via=\'{via}\' — the reverse hop "{rel_name}" from {current_entity.name} '
                        f"matches {len(reversed_hops)} identity.reference nodes onto it ({names}) — ambiguous. "
                        f"Declare a relationship on {current_entity.name} for this hop, or keep one reference.",
                        ErrorCode.ERR_AMBIGUOUS_PATH,
                        envelope=resolved_source(origin_node.source, referrer, via),
                    )
                )
                return None
            prefix = ".".join(valid_segments)
            errors.append(
                MetaError(
                    f"{context} @via='{via}' — entity '{current_entity.name}' has no "
                    f"relationship or reference '{rel_name}' (known relationships: {sorted(rels)}). "
                    f'Deepest valid prefix was "{prefix}".',
                    ErrorCode.ERR_INVALID_ORIGIN,
                    envelope=resolved_source(origin_node.source, referrer, via),
                )
            )
            return None

        # Advance to the referenced entity.
        # ADR-0039: resolving — a relationship/reference may inherit its target via
        # extends (mirrors the TS _validateViaPath which resolves). Target entity:
        # @objectRef (relationship) or @references (reference hop).
        obj_ref = _hop_target_name(rel_node)
        if not isinstance(obj_ref, str):
            missing = "@references" if _is_reference_hop(rel_node) else "@objectRef"
            kind = "reference" if _is_reference_hop(rel_node) else "relationship"
            errors.append(
                MetaError(
                    f"{context} @via='{via}' — {kind} '{rel_name}' on entity "
                    f"'{current_entity.name}' has no {missing}",
                    ErrorCode.ERR_INVALID_ORIGIN,
                    envelope=resolved_source(origin_node.source, referrer, via),
                )
            )
            return None

        # ADR-0042 — the hop target (@objectRef/@references) resolves in the package
        # of the entity that DECLARES the relationship/reference, i.e. current_entity.
        next_entity = bound_ref_target(
            rel_node,
            IDENTITY_REFERENCE_ATTR_REFERENCES if _is_reference_hop(rel_node) else RELATIONSHIP_ATTR_OBJECT_REF,
        )
        if next_entity is None:
            # FR5d — the hop's target points at a missing entity.
            kind = "reference" if _is_reference_hop(rel_node) else "relationship"
            errors.append(
                MetaError(
                    f"{context} @via='{via}' — {kind} '{rel_name}' on entity "
                    f"'{current_entity.name}' references unknown entity '{obj_ref}'",
                    ErrorCode.ERR_INVALID_ORIGIN,
                    envelope=resolved_source(origin_node.source, referrer, obj_ref),
                )
            )
            return None

        valid_segments.append(rel_name)
        hops.append(rel_node)
        current_entity = next_entity

    # current_entity is the terminal: every earlier exit returned None.
    return WalkedViaPath(hops, current_entity, reverse)


# ---------------------------------------------------------------------------
# FR-024 B5/B6 helpers — base-entity derivation, single-hop-unique @via
# inference, origin cardinality, extends/origin agreement (spec §5–§6; ADR-0029).
# Mirror the TS reference (validation-passes.ts).
# ---------------------------------------------------------------------------


def _hop_cardinality(rel: MetaData, reverse: Mapping[int, str] | None = None) -> str | None:
    """A hop's effective @cardinality, or None when not declared. A reference hop
    (a forward FK) is inherently to-one — a child names the parent it points at; walked
    backwards (in *reverse*) it is to-many."""
    if reverse and id(rel) in reverse:
        return CARDINALITY_MANY
    if _is_reference_hop(rel):
        return CARDINALITY_ONE
    # ADR-0039: resolving (@cardinality may be inherited via extends) — mirrors the
    # TS _hopCardinality which reads `rel.attr()` (resolving), NOT ownAttr.
    v = rel.get_meta_attr(RELATIONSHIP_ATTR_CARDINALITY)
    return v if isinstance(v, str) else None


def _ref_named_owner(
    node: MetaData, root: MetaData, referrer_pkg: str
) -> MetaData | None:
    """The entity NAMED by a node's dotted extends ref — the OWNER part of
    ``<owner>.<child>...``. Differs from ``super_data.parent`` when the resolved
    child is INHERITED: ``Product.id`` selecting BaseEntity's identity through
    Product must anchor Product (what the author wrote), not BaseEntity.

    ADR-0042 — resolve the owner AS AUTHORED: an FQN owner (``acme::Customer``)
    resolves exactly, a bare owner (``Product``) resolves in the referrer's package.
    Do NOT strip the package to a bare tail."""
    ref = node.super_ref
    if not ref:
        return None
    # Owner = everything before the child dot in the FINAL ::-segment.
    last_sep = ref.rfind(PACKAGE_SEP)
    seg_start = 0 if last_sep == -1 else last_sep + len(PACKAGE_SEP)
    dot_in_seg = ref.find(".", seg_start)
    if dot_in_seg <= seg_start:
        return None  # no dotted child owner
    return resolve_object_ref(root, ref[:dot_in_seg], referrer_pkg)


def _is_base_relation_target(target: MetaData, base: MetaData, host: MetaData) -> bool:
    """True when the @from/@of target IS the host's base relation: the base
    entity itself, or an ancestor on the base's (or the host's) whole-object
    extends chain (the legacy ``Summary extends Program`` style)."""
    cur: MetaData | None = base
    while cur is not None:
        if cur is target:
            return True
        cur = cur.super_data
    cur = host
    while cur is not None:
        if cur is target:
            return True
        cur = cur.super_data
    return False


def _derive_base_entity(
    obj: MetaData,
    root: MetaData,
    referrer_pkg: str,
    field_name: str,
    origin_source: object,
    errors: list[MetaError],
) -> MetaData | None:
    """Derive the BASE entity a no-@via origin path anchors at (spec §5)."""
    if obj.sub_type != OBJECT_SUBTYPE_PROJECTION:
        return obj

    # 1) The extended identity anchors the base entity (declared, not inferred).
    # ADR-0039 sanctioned own: this inspects the OWN children that themselves carry
    # an `extends` (their super_data) to derive the base entity — a super-resolution
    # walk over authored declarations. Mirrors the TS _deriveBaseEntity `ownChildren`.
    for identity in (c for c in obj.own_children() if c.type == TYPE_IDENTITY):
        extended = identity.super_data
        if extended is not None and extended.type == TYPE_IDENTITY:
            named = _ref_named_owner(identity, root, referrer_pkg)
            if named is not None:
                return named
            owner = extended.parent
            if owner is not None and owner.type == TYPE_OBJECT:
                return owner

    # 2) Fallback: the single distinct entity targeted by plain field-extends.
    # ADR-0039 sanctioned own: same base-derivation walk — inspects OWN fields that
    # carry an `extends` (their super_data). Mirrors the TS _deriveBaseEntity.
    targets: list[MetaData] = []
    seen: set[int] = set()
    for f in (c for c in obj.own_children() if c.type == TYPE_FIELD):
        sup = f.super_data
        if sup is None:
            continue
        named = _ref_named_owner(f, root, referrer_pkg)
        owner = named if named is not None else sup.parent
        if (
            owner is not None
            and owner.type == TYPE_OBJECT
            and owner.sub_type != OBJECT_SUBTYPE_VALUE
            and owner is not obj
            and id(owner) not in seen
        ):
            seen.add(id(owner))
            targets.append(owner)
    if len(targets) == 1:
        return targets[0]
    # 3) A projection extending another projection, declaring no anchor of its own, has the
    # base entity its super has (its inherited identity and fields are anchored there).
    sup = obj.super_data
    if not targets and sup is not None and sup.type == TYPE_OBJECT and sup.sub_type == OBJECT_SUBTYPE_PROJECTION:
        return _derive_base_entity(sup, root, sup.package or referrer_pkg, field_name, origin_source, errors)
    if len(targets) > 1:
        names = ", ".join(f'"{t.name}"' for t in targets)
        errors.append(
            MetaError(
                f"origin on {obj.name}.{field_name}: cannot derive the base entity — the "
                f"projection's fields extend multiple entities ({names}) and no identity "
                f"extends an entity identity. Declare an extended identity to anchor the "
                f"base entity (FR-024).",
                ErrorCode.ERR_AMBIGUOUS_PATH,
                envelope=origin_source,
            )
        )
    else:
        errors.append(
            MetaError(
                f"origin on {obj.name}.{field_name}: cannot derive the base entity for @via "
                f"inference — the projection has no extended identity and no entity-targeted "
                f"field extends. Declare an extended identity or an explicit @via (FR-024).",
                ErrorCode.ERR_INVALID_ORIGIN,
                envelope=origin_source,
            )
        )
    return None


def _infer_via_single_hop(
    base: MetaData,
    target_entity: MetaData,
    obj: MetaData,
    field_name: str,
    from_attr: str,
    ctx: str,
    origin_source: object,
    referrer: str,
    errors: list[MetaError],
) -> list[MetaData] | None:
    """Single-hop-unique @via inference (ADR-0029 decision 5): scan the base
    entity's effective relationships for those whose @objectRef resolves to the
    @from/@of target entity. Exactly one → the inferred path. Zero →
    ERR_INVALID_ORIGIN. More than one → ERR_AMBIGUOUS_PATH."""
    # ADR-0039: rels iterated via the resolving base.children() (effective — inherited
    # relationships included); each rel's @objectRef is read resolving too, since a
    # relationship may inherit @objectRef via extends (mirrors the TS
    # _inferViaSingleHop `rel.attr`, which resolves — validation-passes.ts:709).
    candidates = [
        rel
        for rel in base.children()
        if rel.type == TYPE_RELATIONSHIP
        and isinstance(rel.get_meta_attr(RELATIONSHIP_ATTR_OBJECT_REF), str)
        and bound_ref_target(rel, RELATIONSHIP_ATTR_OBJECT_REF) is target_entity
    ]
    if len(candidates) == 1:
        return [candidates[0]]
    if len(candidates) == 0:
        errors.append(
            MetaError(
                f"{ctx} '{from_attr}': no @via and no single-hop relationship from base "
                f"entity '{base.name}' to '{target_entity.name}' — cannot infer the path. "
                f"Declare @via explicitly (multi-hop paths are always explicit; ADR-0029).",
                ErrorCode.ERR_INVALID_ORIGIN,
                envelope=resolved_source(origin_source, referrer, from_attr),
            )
        )
        return None
    names = ", ".join(f'"{r.name}"' for r in candidates)
    errors.append(
        MetaError(
            f"{ctx} '{from_attr}': no @via and {len(candidates)} relationships from base "
            f"entity '{base.name}' to '{target_entity.name}' ({names}) — ambiguous. Declare "
            f"@via naming one of them (ADR-0029).",
            ErrorCode.ERR_AMBIGUOUS_PATH,
            envelope=resolved_source(origin_source, referrer, from_attr),
        )
    )
    return None


def _check_passthrough_cardinality(
    hops: list[MetaData],
    obj: MetaData,
    field_name: str,
    origin_source: object,
    errors: list[MetaError],
    reverse: Mapping[int, str] | None = None,
) -> None:
    """ADR-0029 decision 6 — a passthrough via-path must be effectively to-one at
    EVERY hop. A hop is to-many only when it DECLARES @cardinality "many"."""
    for rel in hops:
        if _hop_cardinality(rel, reverse) == CARDINALITY_MANY:
            errors.append(
                MetaError(
                    f'origin.passthrough on {obj.name}.{field_name}: @via hop '
                    f'"{reverse[id(rel)] if reverse and id(rel) in reverse else rel.name}" is to-many '
                    + (
                        f'(reverse hop over identity.reference "{rel.name}")'
                        if reverse and id(rel) in reverse
                        else f'(@cardinality "{CARDINALITY_MANY}")'
                    )
                    + " — a row-multiplying passthrough — you meant aggregate (ADR-0029).",
                    ErrorCode.ERR_ORIGIN_CARDINALITY,
                    envelope=origin_source,
                )
            )
            return


def _check_aggregate_cardinality(
    hops: list[MetaData],
    field_name: str,
    origin_source: object,
    errors: list[MetaError],
    reverse: Mapping[int, str] | None = None,
) -> None:
    """ADR-0029 decision 6 — an aggregate via-path must contain at least one
    to-many hop. Conservative: fires only when PROVABLY to-one (every hop
    declares @cardinality "one")."""
    if not hops:
        return
    if all(_hop_cardinality(rel, reverse) == CARDINALITY_ONE for rel in hops):
        errors.append(
            MetaError(
                f"origin.aggregate on {field_name}: every @via hop is to-one "
                f'(@cardinality "{CARDINALITY_ONE}") — aggregating over a to-one path — '
                f"you meant passthrough (ADR-0029).",
                ErrorCode.ERR_ORIGIN_CARDINALITY,
                envelope=origin_source,
            )
        )


def _check_extends_origin_agreement(
    field: MetaData,
    from_field: MetaData,
    from_attr: str,
    obj: MetaData,
    origin_source: object,
    referrer: str,
    errors: list[MetaError],
) -> None:
    """FR-024 B6 (spec §4; ADR-0029 decision 7) — when a field declares BOTH an
    entity-nested extends (shape lineage) and an origin.passthrough @from (data
    lineage), the resolved @from target must be the same node as the field's
    resolved extends target, or appear on its extends chain."""
    sup = field.super_data
    if sup is None or sup.type != TYPE_FIELD:
        return
    sup_owner = sup.parent
    if sup_owner is None or sup_owner.type != TYPE_OBJECT:
        return
    cur: MetaData | None = sup
    while cur is not None:
        if cur is from_field:
            return  # shape lineage and data lineage agree
        cur = cur.super_data
    errors.append(
        MetaError(
            f"origin.passthrough on {obj.name}.{field.name}: @from '{from_attr}' disagrees "
            f"with the field's extends target '{sup_owner.name}.{sup.name}' — extends (shape "
            f"lineage) and origin.passthrough (data lineage) must point at the same entity "
            f"field (FR-024).",
            ErrorCode.ERR_EXTENDS_ORIGIN_MISMATCH,
            envelope=resolved_source(origin_source, referrer, from_attr),
        )
    )


def _check_passthrough_type(
    field: MetaData,
    from_field: MetaData,
    from_attr: str,
    convert: bool,
    obj: MetaData,
    origin_source: object,
    referrer: str,
    errors: list[MetaError],
) -> None:
    """#185 — a passthrough is type-preserving. A field forwarding another field's
    value via origin.passthrough must declare the SAME field.<subType> and the same
    array-ness as its resolved @from source — otherwise the projected type silently
    diverges from its source (e.g. a field.uuid surfaced as field.string, forcing
    hand-written String<->UUID bridging).

    Compares the RESOLVING/effective subType + isArray (ADR-0039), so a field
    inheriting its shape via ``extends`` is judged on its effective type. Nullability
    is deliberately NOT judged: a view over an outer join legitimately widens a NOT
    NULL source column to nullable.

    Escape hatch: ``@convert: true`` on the origin.passthrough acknowledges a
    deliberate type change and suppresses the error (it does NOT emit a cast — the
    consumer owns any coercion; real converting projections are #159's
    origin.expression). Host-agnostic (projections, entities, values, and the
    FR-015 stored-proc parameter refs the retired ERR_PARAMETER_REF_PASSTHROUGH_
    TYPE_MISMATCH used to cover). Mirrors the TS reference ``_checkPassthroughType``.
    """
    if convert:
        return  # deliberate type change acknowledged
    # Compare both axes at once via the type-label: subtype names never contain
    # "[]", so equal labels <=> same subType AND same array-ness.
    declared = f"field.{field.sub_type}{'[]' if field.resolved_is_array() else ''}"
    source = f"field.{from_field.sub_type}{'[]' if from_field.resolved_is_array() else ''}"
    if declared == source:
        return
    errors.append(
        MetaError(
            f"origin.passthrough on {obj.name}.{field.name}: field is {declared} but its "
            f"@from source '{from_attr}' is {source} — a passthrough forwards the value "
            f"unchanged, so the types must match. Declare {source}, or set @convert: true "
            f"to acknowledge a deliberate type change.",
            ErrorCode.ERR_PASSTHROUGH_TYPE_MISMATCH,
            envelope=resolved_source(origin_source, referrer, from_attr),
        )
    )


def _type_label(field: MetaData) -> str:
    """A field's declared type on BOTH axes — ``field.<subType>`` plus ``[]`` when it is
    an array. ADR-0039: resolved_is_array(), so array-ness inherited via extends counts.
    Mirrors the TS ``_typeLabel``."""
    return f"field.{field.sub_type}{'[]' if field.resolved_is_array() else ''}"


def _check_collect_members(
    ref_target: MetaData,
    terminal: MetaData,
    obj: MetaData,
    field: MetaData,
    src: object,
    errors: list[MetaError],
) -> None:
    """#335 — a whole-object @agg:collect projects EXACTLY the declared value object's
    members, matched BY NAME against the @via terminal entity's fields:

     - an unmatched member is an error, never a silent drop. Failing open here is how
       #270 turned a curated value object into the full entity, invisible in a diff
       because the metadata still read as curated.
     - a matched member must agree on BOTH type axes (#185 type-preserving doctrine),
       so a scalar member cannot bind an array field or vice versa.

    Both refusals carry a whole-object-specific code — ERR_COLLECT_MEMBER_UNRESOLVED for
    the unmatched member, ERR_COLLECT_WHOLE_OBJECT for the type disagreement. The latter
    is deliberately NOT the scalar arm's ERR_INVALID_ORIGIN: a loader that still requires
    @of rejects this metadata with ERR_INVALID_ORIGIN too, so sharing the code would make
    a corpus fixture pass on a port that implements nothing.

    Mirrors the TS ``_checkCollectMembers``."""
    # ADR-0039: resolving — a value object may inherit members via extends, and the
    # terminal entity may inherit fields; own-only would silently skip inherited
    # members, which is exactly the #270 bug class this guards.
    terminal_fields = [c for c in terminal.children() if c.type == TYPE_FIELD]
    for member in (c for c in ref_target.children() if c.type == TYPE_FIELD):
        match = next((f for f in terminal_fields if f.name == member.name), None)
        if match is None:
            errors.append(MetaError(
                f"origin.aggregate @agg:collect on {obj.name}.{field.name}: value-object "
                f"member '{member.name}' has no matching field on '{terminal.name}' — a "
                f"whole-object rollup projects exactly the declared members.",
                ErrorCode.ERR_COLLECT_MEMBER_UNRESOLVED, envelope=src))
            continue
        member_label = _type_label(member)
        match_label = _type_label(match)
        if member_label != match_label:
            errors.append(MetaError(
                f"origin.aggregate @agg:collect on {obj.name}.{field.name}: value-object "
                f"member '{member.name}' is {member_label} but "
                f"'{terminal.name}.{match.name}' is {match_label} — a whole-object rollup "
                f"preserves each member's type.",
                ErrorCode.ERR_COLLECT_WHOLE_OBJECT, envelope=src))


def _validate_order_by_keys(
    order_by: object,
    related_entity: MetaData | None,
    obj: MetaData,
    field_name: str,
    label: str,
    origin_source: object,
    errors: list[MetaError],
    code: ErrorCode = ErrorCode.ERR_INVALID_ORIGIN,
) -> None:
    """#195 — validate that ``@orderBy`` keys ('field[:asc|desc]') resolve against the
    RELATED entity's effective fields (the entity reached via @via/@of), and that any
    direction suffix is asc/desc. Shared by @agg:collect (element order) and origin.first
    (row selection). A missing related entity means a prior error already fired — skip.
    Mirrors the TS _validateOrderByKeys.

    *code* lets #335's whole-object @agg:collect arm report ERR_COLLECT_WHOLE_OBJECT
    instead; it defaults to ERR_INVALID_ORIGIN so the scalar @of and origin.first call
    sites keep their existing envelope byte-for-byte."""
    if not isinstance(order_by, (list, tuple)) or related_entity is None:
        return
    for raw in order_by:
        if not isinstance(raw, str):
            continue
        colon = raw.find(":")
        key = raw if colon == -1 else raw[:colon]
        direction = None if colon == -1 else raw[colon + 1:]
        # ADR-0039: resolving — an ordering key may target an inherited field.
        target = next(
            (f for f in related_entity.children() if f.type == TYPE_FIELD and f.name == key),
            None,
        )
        if target is None:
            errors.append(
                MetaError(
                    f'{label} on {obj.name}.{field_name}: @orderBy key "{raw}" — no such '
                    f'field "{key}" on {related_entity.name}.',
                    code,
                    envelope=origin_source,
                )
            )
        elif direction is not None and direction not in SORT_ORDER_VALUES:
            errors.append(
                MetaError(
                    f'{label} on {obj.name}.{field_name}: @orderBy key "{raw}" — direction '
                    f"must be one of {'|'.join(SORT_ORDER_VALUES)}.",
                    code,
                    envelope=origin_source,
                )
            )


def _validate_origin_paths(
    root: MetaData,
    errors: list[MetaError],
) -> None:
    """Validate @from/@of/@via on origin.passthrough/aggregate, plus FR-024 B5/B6
    (@via single-hop inference, cardinality, extends/origin agreement).

    Errors use ERR_INVALID_ORIGIN / ERR_AMBIGUOUS_PATH / ERR_ORIGIN_CARDINALITY /
    ERR_EXTENDS_ORIGIN_MISMATCH. Only validates; does NOT alter the tree.
    """
    for node in _walk(root):
        if node.type != TYPE_FIELD:
            continue
        # The object that owns this field (the field's parent in source-v2).
        obj = node.parent if hasattr(node, "parent") else None
        if obj is None or obj.type != TYPE_OBJECT:
            continue
        # ADR-0042 — a bare origin head (@from/@of/@via) resolves in the host/
        # projection's package.
        host_pkg = referrer_package_of(obj)
        # FR-024 B5: object.value hosts are EXEMPT from @via inference and
        # cardinality checks — a value's origin.passthrough is FR-015 parameter
        # lineage (constructed, not assembled). @from is still resolution-checked.
        is_value_host = obj.sub_type == OBJECT_SUBTYPE_VALUE
        # ADR-0039 sanctioned own throughout this loop: origin.* NEVER inherits via
        # extends (ADR-0029), so a field's origins are read from its OWN children and
        # every origin.attr(@from/@of/@via) below is a sanctioned own read. Mirrors
        # the TS validateOriginPaths (`field.ownChildren()` + `origin.ownAttr()`).
        for origin in node.own_children():
            if origin.type != TYPE_ORIGIN:
                continue
            ctx = f"field '{node.name}' origin.{origin.sub_type}"
            # FR5d — referrer is `<host-FQN>::<fieldName>`.
            referrer = (
                f"{obj.fqn()}::{node.name}"
                if hasattr(obj, "fqn")
                else (node.fqn() if hasattr(node, "fqn") else node.name)
            )

            # #210 — assembly origins live on projections. A value-hosted field
            # may not carry origin.aggregate / origin.computed / origin.first:
            # a value is constructed — by a caller or by embedding
            # — never assembled from a backing store. origin.passthrough STAYS
            # legal on a value (FR-015 parameter lineage; the B5 exemption).
            if is_value_host and origin.sub_type in ASSEMBLY_ORIGIN_SUBTYPES:
                errors.append(
                    MetaError(
                        f"value object '{obj.fqn()}' field '{node.name}' hosts "
                        f"origin.{origin.sub_type} — assembly origins "
                        f"({', '.join(ASSEMBLY_ORIGIN_SUBTYPES)}) live on "
                        f"object.projection; a value is constructed by a caller or by "
                        f"embedding, never assembled from a backing store. Re-host this "
                        f"field on a sourceless object.projection; origin.passthrough "
                        f"(FR-015 parameter lineage) remains legal on a value "
                        f"(#210, ADR-0028)",
                        ErrorCode.ERR_SUBTYPE_RULE_VIOLATION,
                        envelope=origin.source,
                    )
                )
                continue

            if origin.sub_type == ORIGIN_SUBTYPE_PASSTHROUGH:
                from_ref = origin.attr(ORIGIN_ATTR_FROM)
                if not isinstance(from_ref, str) or not from_ref:
                    errors.append(
                        MetaError(
                            f"{ctx} is missing required attribute '@{ORIGIN_ATTR_FROM}'",
                            ErrorCode.ERR_INVALID_ORIGIN,
                            envelope=origin.source,
                        )
                    )
                    continue
                from_target = _validate_entity_field_ref(
                    from_ref, ORIGIN_ATTR_FROM, ctx, root, host_pkg, errors, origin, referrer
                )
                # rc.21 part B (U14): on a @grain projection, a @from on the grain field's value
                # object reads a member of the array element; there is no path to walk.
                if from_target is not None and from_target[0] is _grain_value_object(obj, root):
                    convert = origin.attr(ORIGIN_ATTR_CONVERT) is True
                    _check_passthrough_type(
                        node, from_target[1], from_ref, convert, obj, origin.source, referrer, errors
                    )
                    member = from_target[1]
                    if (
                        member.resolved_is_array()
                        or member.sub_type == FIELD_SUBTYPE_OBJECT
                        or member.sub_type == FIELD_SUBTYPE_MAP
                    ):
                        errors.append(MetaError(
                            f'origin.passthrough on {obj.name}.{node.name}: @from "{from_ref}" is not a '
                            f"scalar member of the @grain element.",
                            ErrorCode.ERR_INVALID_ORIGIN, envelope=origin.source))
                    if origin.attr(ORIGIN_ATTR_VIA) is not None:
                        errors.append(MetaError(
                            f'origin.passthrough on {obj.name}.{node.name}: @from "{from_ref}" reads the '
                            f"@grain element, which takes no @via.",
                            ErrorCode.ERR_INVALID_ORIGIN, envelope=origin.source))
                    # A value object's enum member is held in the document as its symbol; a value
                    # map (@intValueMap / @stringValueMap) describes a column the element does not have.
                    if member.sub_type == FIELD_SUBTYPE_ENUM and (
                        member.attrs().get(FIELD_ATTR_INT_VALUE_MAP) is not None
                        or member.attrs().get(FIELD_ATTR_STRING_VALUE_MAP) is not None
                    ):
                        errors.append(MetaError(
                            f'origin.passthrough on {obj.name}.{node.name}: @from "{from_ref}" is an enum '
                            f"with a value map, but a @grain element holds the member's symbol; read it as "
                            f"a field.string, or drop the map on the value object's member.",
                            ErrorCode.ERR_INVALID_ORIGIN, envelope=origin.source))
                    continue
                # FR-024 B6 — extends/origin agreement (host-agnostic).
                if from_target is not None:
                    _check_extends_origin_agreement(
                        node, from_target[1], from_ref, obj, origin.source, referrer, errors
                    )
                    # #185 — passthrough is type-preserving unless @convert acknowledges
                    # a change. ADR-0039 sanctioned own: origin.* never inherits (ADR-0029).
                    convert = origin.attr(ORIGIN_ATTR_CONVERT) is True
                    _check_passthrough_type(
                        node, from_target[1], from_ref, convert, obj, origin.source, referrer, errors
                    )
                via = origin.attr(ORIGIN_ATTR_VIA)
                if isinstance(via, str) and via:
                    walked = _validate_via_path(via, ctx, root, host_pkg, errors, origin, referrer)
                    if walked is not None:
                        _check_passthrough_cardinality(
                            walked.hops, obj, node.name, origin.source, errors, walked.reverse
                        )
                elif from_target is not None and not is_value_host:
                    # FR-024 §6 — no @via: derive the base entity; a @from on the
                    # base relation itself is a plain base column (no checks);
                    # otherwise infer the single-hop-unique path and gate cardinality.
                    base = _derive_base_entity(
                        obj, root, host_pkg, node.name, origin.source, errors
                    )
                    if base is not None and not _is_base_relation_target(
                        from_target[0], base, obj
                    ):
                        hops = _infer_via_single_hop(
                            base, from_target[0], obj, node.name, from_ref, ctx,
                            origin.source, referrer, errors,
                        )
                        if hops is not None:
                            _check_passthrough_cardinality(
                                hops, obj, node.name, origin.source, errors
                            )

            elif origin.sub_type == ORIGIN_SUBTYPE_AGGREGATE:
                # ADR-0039 sanctioned own throughout — origin.* never inherits (ADR-0029).
                src = origin.source
                agg = origin.attr(ORIGIN_ATTR_AGG)
                of_ref = origin.attr(ORIGIN_ATTR_OF)
                of_present = isinstance(of_ref, str) and bool(of_ref)
                has_filter = origin.attr(ORIGIN_ATTR_FILTER) is not None
                has_distinct = origin.attr(ORIGIN_ATTR_DISTINCT) is not None
                order_by = origin.attr(ORIGIN_ATTR_ORDER_BY)
                has_order_by = order_by is not None
                is_predicate = agg in (AGG_ANY, AGG_ALL)
                is_collect = agg == AGG_COLLECT

                # --- #195 field-shape rules ---
                # collect ⇒ the carrying field is an array (it produces a list); every
                # other @agg reduces to a scalar (the inverse rule closes a latent hole).
                if is_collect and not node.resolved_is_array():
                    errors.append(MetaError(
                        f"origin.aggregate @agg:collect on {obj.name}.{node.name}: the "
                        f"carrying field must be isArray:true (collect produces a list).",
                        ErrorCode.ERR_INVALID_ORIGIN, envelope=src))
                elif not is_collect and node.resolved_is_array():
                    errors.append(MetaError(
                        f"origin.aggregate @agg:{agg} on {obj.name}.{node.name}: a non-collect "
                        f"aggregate reduces to a scalar — the field must be isArray:false.",
                        ErrorCode.ERR_INVALID_ORIGIN, envelope=src))
                # any/all yield a boolean.
                if is_predicate and node.sub_type != FIELD_SUBTYPE_BOOLEAN:
                    errors.append(MetaError(
                        f"origin.aggregate @agg:{agg} on {obj.name}.{node.name}: a predicate "
                        f"quantifier yields a boolean — the field must be field.boolean.",
                        ErrorCode.ERR_INVALID_ORIGIN, envelope=src))

                # --- #195 attr-presence rules ---
                if has_distinct and not is_collect:
                    errors.append(MetaError(
                        f"origin.aggregate on {obj.name}.{node.name}: @distinct is valid only "
                        f"on @agg:collect.",
                        ErrorCode.ERR_INVALID_ORIGIN, envelope=src))
                if has_order_by and not is_collect:
                    errors.append(MetaError(
                        f"origin.aggregate on {obj.name}.{node.name}: @orderBy is valid only "
                        f"on @agg:collect.",
                        ErrorCode.ERR_INVALID_ORIGIN, envelope=src))
                if is_collect and has_distinct and has_order_by:
                    errors.append(MetaError(
                        f"origin.aggregate @agg:collect on {obj.name}.{node.name}: @orderBy and "
                        f"@distinct are mutually exclusive — a distinct collect uses value-"
                        f"ascending order (explicit element order is meaningful only without "
                        f"dedupe).",
                        ErrorCode.ERR_INVALID_ORIGIN, envelope=src))

                if is_predicate:
                    # any/all: @filter REQUIRED, @of FORBIDDEN, @via REQUIRED (no @of to
                    # infer the path from) + must be to-many.
                    if not has_filter:
                        errors.append(MetaError(
                            f"origin.aggregate @agg:{agg} on {obj.name}.{node.name}: a predicate "
                            f"quantifier requires @filter (the quantified predicate); \"does any "
                            f"related row exist\" is @agg:count.",
                            ErrorCode.ERR_INVALID_ORIGIN, envelope=src))
                    if of_present:
                        errors.append(MetaError(
                            f"origin.aggregate @agg:{agg} on {obj.name}.{node.name}: @of is "
                            f"forbidden — a quantifier ranges over rows, not a column (the "
                            f"predicate is @filter).",
                            ErrorCode.ERR_INVALID_ORIGIN, envelope=src))
                    via = origin.attr(ORIGIN_ATTR_VIA)
                    if not isinstance(via, str) or not via:
                        errors.append(MetaError(
                            f"origin.aggregate @agg:{agg} on {obj.name}.{node.name}: requires an "
                            f"explicit @via (a quantifier has no @of to infer the path from).",
                            ErrorCode.ERR_INVALID_ORIGIN, envelope=src))
                    else:
                        walked = _validate_via_path(via, ctx, root, host_pkg, errors, origin, referrer)
                        if walked is not None:
                            _check_aggregate_cardinality(walked.hops, node.name, src, errors, walked.reverse)
                    continue

                # --- @of: REQUIRED for count/sum/avg/min/max; OPTIONAL for collect ---
                # #335 — an @of-absent collect is a WHOLE-OBJECT rollup: collect the
                # related rows as an array of the field's declared @objectRef value
                # object rather than an array of one scalar column.
                if not of_present:
                    if not is_collect:
                        errors.append(
                            MetaError(
                                f"{ctx} is missing required attribute '@{ORIGIN_ATTR_OF}'",
                                ErrorCode.ERR_INVALID_ORIGIN,
                                envelope=src,
                            )
                        )
                        continue
                    # Whole-object rollup. The carrying field must be a field.object
                    # naming a value object, and @via must be explicit (there is no @of
                    # entity to infer the single-hop relation from).
                    # ADR-0039: resolving — @objectRef may be inherited via extends.
                    object_ref = node.get_meta_attr(FIELD_ATTR_OBJECT_REF)
                    if node.sub_type != FIELD_SUBTYPE_OBJECT or not isinstance(object_ref, str) \
                            or not object_ref:
                        errors.append(MetaError(
                            f"origin.aggregate @agg:collect on {obj.name}.{node.name}: @of is "
                            f"omitted, so this is a whole-object rollup — the carrying field "
                            f"must be a field.object declaring @objectRef (add @of to collect a "
                            f"single column instead).",
                            ErrorCode.ERR_COLLECT_WHOLE_OBJECT, envelope=src))
                        continue
                    # #210's value-only rule is PAYLOAD-scoped and never reaches a
                    # projection-hosted field, so this branch enforces it itself.
                    # Without it an @objectRef to an entity silently rolls up the FULL
                    # entity — the #270 shape, this time baked into DDL.
                    # ADR-0042 — a bare @objectRef resolves in the DECLARING owner's
                    # package (an inherited field resolves in the package that declared it).
                    ref_owner = node.parent or obj
                    ref_pkg = referrer_package_of(ref_owner)
                    ref_target = resolve_object_ref(root, object_ref, ref_pkg)
                    if ref_target is not None and ref_target.sub_type != OBJECT_SUBTYPE_VALUE:
                        errors.append(MetaError(
                            f"origin.aggregate @agg:collect on {obj.name}.{node.name}: "
                            f"@objectRef '{object_ref}' resolves to "
                            f"{TYPE_OBJECT}.{ref_target.sub_type} — a whole-object rollup must "
                            f"target an object.value (#210, ADR-0028).",
                            ErrorCode.ERR_SUBTYPE_RULE_VIOLATION, envelope=src))
                        continue
                    # ADR-0039: own — origin.* never inherits (ADR-0029).
                    via_attr = origin.attr(ORIGIN_ATTR_VIA)
                    if not isinstance(via_attr, str) or not via_attr:
                        errors.append(MetaError(
                            f"origin.aggregate @agg:collect on {obj.name}.{node.name}: @via is "
                            f"required on a whole-object rollup — there is no @of entity to "
                            f"infer the relationship from.",
                            ErrorCode.ERR_COLLECT_WHOLE_OBJECT, envelope=src))
                        continue
                    # @distinct is refused on the object form. It is NOT an engine limit
                    # (both engines dedupe JSON objects); it is a guaranteed no-op
                    # whenever the value object carries the entity's primary key, which
                    # is the common case, and a silent no-op is worse than a refusal.
                    if has_distinct:
                        errors.append(MetaError(
                            f"origin.aggregate @agg:collect on {obj.name}.{node.name}: @distinct "
                            f"is not supported on a whole-object rollup (it is a no-op whenever "
                            f"the value object carries the primary key).",
                            ErrorCode.ERR_COLLECT_WHOLE_OBJECT, envelope=src))
                        continue
                    # One walk yields both the hops (cardinality) and the terminal entity
                    # (@orderBy keys, member resolution). An invalid @via (e.g. a single-
                    # segment "A") returns None having already pushed its own error, so
                    # everything downstream is skipped and no second, misleadingly-scoped
                    # error is emitted.
                    walked = _validate_via_path(
                        via_attr, ctx, root, host_pkg, errors, origin, referrer)
                    if walked is not None:
                        _check_aggregate_cardinality(walked.hops, node.name, src, errors, walked.reverse)
                        # @orderBy keys resolve against the @via TERMINAL entity, not @of.
                        _validate_order_by_keys(
                            order_by, walked.terminal, obj, node.name,
                            "origin.aggregate @agg:collect", src, errors,
                            ErrorCode.ERR_COLLECT_WHOLE_OBJECT)
                        if ref_target is not None:
                            _check_collect_members(
                                ref_target, walked.terminal, obj, node, src, errors)
                    continue
                # NOTE (FR-024 B6): NO extends/origin agreement on aggregates —
                # an aggregate computes something new (spec §4 is passthrough-only).
                of_target = _validate_entity_field_ref(
                    of_ref, ORIGIN_ATTR_OF, ctx, root, host_pkg, errors, origin, referrer
                )
                # A sum/avg/min/max reduces ONE column. A value-object field is several
                # columns (flattened) or a document (jsonb), so there is no column to reduce,
                # and summing a Money-shaped value would add amounts in different currencies.
                # Resolving read: @objectRef may be inherited via extends (ADR-0039).
                if (
                    of_target is not None
                    and agg in COLUMN_VALUE_AGGREGATES
                    and (of_target[1].sub_type == FIELD_SUBTYPE_OBJECT
                         or of_target[1].get_meta_attr(FIELD_ATTR_OBJECT_REF) is not None)
                ):
                    errors.append(MetaError(
                        f"origin.aggregate @agg:{agg} on {obj.name}.{node.name}: @of \"{of_ref}\" is a "
                        f"value-object field (field.{of_target[1].sub_type}), which has no single column "
                        f"to aggregate. Aggregate a scalar field instead: model the amount as its own "
                        f"field (and group by its currency).",
                        ErrorCode.ERR_INVALID_ORIGIN,
                        envelope=resolved_source(origin.source, referrer, of_ref)))
                # #195 — collect preserves the element type: the array field's own subType
                # must equal the @of column's subType (the #185 doctrine on the element).
                if is_collect and of_target is not None and node.sub_type != of_target[1].sub_type:
                    errors.append(MetaError(
                        f"origin.aggregate @agg:collect on {obj.name}.{node.name}: field element "
                        f"type field.{node.sub_type} does not match the @of column type "
                        f"field.{of_target[1].sub_type} — collect preserves the element type.",
                        ErrorCode.ERR_INVALID_ORIGIN, envelope=src))
                # @orderBy keys (collect only, non-distinct) resolve against the @of entity.
                if is_collect and has_order_by and not has_distinct:
                    _validate_order_by_keys(
                        order_by, of_target[0] if of_target is not None else None,
                        obj, node.name, "origin.aggregate @agg:collect", src, errors)
                via = origin.attr(ORIGIN_ATTR_VIA)
                if isinstance(via, str) and via:
                    walked = _validate_via_path(via, ctx, root, host_pkg, errors, origin, referrer)
                    if walked is not None:
                        _check_aggregate_cardinality(walked.hops, node.name, src, errors, walked.reverse)
                    continue
                # FR-024 §6 — no @via on an aggregate: inference applies only
                # when @of targets a non-base entity. (A value host never
                # reaches here — the #210 assembly-origin check above already
                # rejected it.)
                if of_target is None:
                    continue
                base = _derive_base_entity(
                    obj, root, host_pkg, node.name, src, errors
                )
                if base is None:
                    continue
                if _is_base_relation_target(of_target[0], base, obj):
                    errors.append(
                        MetaError(
                            f"{ctx} is missing required attribute '@{ORIGIN_ATTR_VIA}' "
                            f"(aggregates require a relationship path)",
                            ErrorCode.ERR_INVALID_ORIGIN,
                            envelope=src,
                        )
                    )
                    continue
                hops = _infer_via_single_hop(
                    base, of_target[0], obj, node.name, of_ref, ctx,
                    src, referrer, errors,
                )
                if hops is not None:
                    _check_aggregate_cardinality(hops, node.name, src, errors)

            elif origin.sub_type == ORIGIN_SUBTYPE_COMPUTED:
                # #195 — a row-level expression over the base entity's OWN fields. No
                # @via/@of (strict scoping rejects them). ADR-0039 sanctioned own.
                src = origin.source
                expr = origin.attr(ORIGIN_ATTR_EXPR)
                if not isinstance(expr, dict):
                    continue  # schema requires @expr (ERR_MISSING_REQUIRED_ATTR)
                # Structural closed-grammar check (fail-closed unknown node) runs HERE, not
                # in the attr class, so every port validates identically (the other ports
                # store @expr verbatim). Mirrors the TS origin.computed pass.
                structural = validate_expr_node(expr)
                if structural:
                    for m in structural:
                        errors.append(MetaError(
                            f"origin.computed on {obj.name}.{node.name}: {m}",
                            ErrorCode.ERR_UNKNOWN_EXPR_NODE, envelope=src))
                    continue
                # Type inference against the base entity's EFFECTIVE fields (ADR-0039).
                base = _derive_base_entity(obj, root, host_pkg, node.name, src, errors)
                if base is None:
                    continue

                # A ref names one of the projection's own fields first (a passthrough — joined
                # or not —, an origin.first, another origin.computed or, rc.21 U13, a scalar
                # origin.aggregate, read on the grouped row), else a base field, else (rc.21 U3, a
                # projection only) a PATH of to-one hops from the base and a field of the entity
                # reached, joined but not output. Never itself; never a collect (an array).
                def _field_node(
                    name: str, _base: MetaData = base, _obj: MetaData = obj, _self: str = node.name
                ) -> MetaData | None:
                    if _obj is not _base and name != _self:
                        own = next((o for o in _obj.children() if o.type == TYPE_FIELD and o.name == name), None)
                        if own is not None:
                            return own
                    base_field = next(
                        (f for f in _base.children() if f.type == TYPE_FIELD and f.name == name), None)
                    if base_field is not None or _obj is _base or "." not in name:
                        return base_field
                    path = resolve_filter_path(_base, name)
                    return path.field if path is not None and not isinstance(path, str) else None

                def _resolve_field(name: str, _self: MetaData = node) -> str | None:
                    found = _field_node(name)
                    if found is None:
                        return None
                    found_origin = _own_origin_of(found)
                    if (
                        found is not _self and found_origin is not None
                        and found_origin.sub_type == ORIGIN_SUBTYPE_AGGREGATE
                        and found_origin.attr(ORIGIN_ATTR_AGG) == AGG_COLLECT
                    ):
                        return None
                    return found.sub_type

                def _is_int_stored_enum(name: str) -> bool:
                    # A cast needs it: an enum stored as an integer (@intValueMap), resolved as the
                    # inference resolved the ref.
                    target = _field_node(name)
                    return (
                        target is not None and target.sub_type == FIELD_SUBTYPE_ENUM
                        and target.attrs().get(FIELD_ATTR_INT_VALUE_MAP) is not None
                    )

                inferred = infer_expr_type(expr, _resolve_field, _is_int_stored_enum)
                if inferred.errors:
                    for m in inferred.errors:
                        errors.append(MetaError(
                            f"origin.computed on {obj.name}.{node.name}: {m}",
                            ErrorCode.ERR_INVALID_ORIGIN, envelope=src))
                    continue
                # A literal compared with a field must be able to equal it: of its kind, and for
                # an enum one of its @values (the rule a validator's @condition follows). Resolved
                # as the inference resolved the ref.
                literal_problem = literal_comparison_problem(expr, _field_node)
                if literal_problem is not None:
                    errors.append(MetaError(
                        f"origin.computed on {obj.name}.{node.name}: @expr {literal_problem}",
                        ErrorCode.ERR_INVALID_ORIGIN, envelope=src))
                    continue
                if inferred.type is not None and inferred.type != node.sub_type:
                    errors.append(MetaError(
                        f"origin.computed on {obj.name}.{node.name}: @expr infers "
                        f"field.{inferred.type} but the field is declared field.{node.sub_type} "
                        f"— a computed column's type is derived from its expression and must "
                        f"match (no @convert escape).",
                        ErrorCode.ERR_COMPUTED_TYPE_MISMATCH, envelope=src))

            elif origin.sub_type == ORIGIN_SUBTYPE_FIRST:
                # #195 — pick one related row by @orderBy along @via, project @of.
                # ADR-0039 sanctioned own on origin.attr; resolving on the field's @required.
                src = origin.source
                of_ref = origin.attr(ORIGIN_ATTR_OF)
                of_present = isinstance(of_ref, str) and bool(of_ref)
                if not of_present:
                    errors.append(
                        MetaError(
                            f"{ctx} is missing required attribute '@{ORIGIN_ATTR_OF}'",
                            ErrorCode.ERR_INVALID_ORIGIN,
                            envelope=src,
                        )
                    )
                    continue
                # The carrying field must NOT be @required — an empty related set (after
                # @filter) selects no row, so the value is null. ADR-0039: resolving.
                if node.get_meta_attr(FIELD_ATTR_REQUIRED) is True:
                    errors.append(MetaError(
                        f"origin.first on {obj.name}.{node.name}: the field must not be "
                        f"@required — an empty related set (after @filter) yields null.",
                        ErrorCode.ERR_INVALID_ORIGIN, envelope=src))
                of_target = _validate_entity_field_ref(
                    of_ref, ORIGIN_ATTR_OF, ctx, root, host_pkg, errors, origin, referrer
                )
                # #185 type-preservation: first projects the @of column unchanged, so the
                # field's subType must equal the @of column's subType (first is scalar).
                if of_target is not None and node.sub_type != of_target[1].sub_type:
                    errors.append(MetaError(
                        f"origin.first on {obj.name}.{node.name}: field field.{node.sub_type} "
                        f"does not match the @of column field.{of_target[1].sub_type} — first "
                        f"projects the column unchanged, so the types must match.",
                        ErrorCode.ERR_INVALID_ORIGIN, envelope=src))
                # @via — explicit (validated + cardinality) or single-hop-unique inferred.
                via = origin.attr(ORIGIN_ATTR_VIA)
                if isinstance(via, str) and via:
                    walked = _validate_via_path(via, ctx, root, host_pkg, errors, origin, referrer)
                    if walked is not None:
                        _check_aggregate_cardinality(walked.hops, node.name, src, errors, walked.reverse)
                elif of_target is not None:
                    # (A value host never reaches here — the #210 assembly-origin
                    # check above already rejected origin.first on a value.)
                    base = _derive_base_entity(obj, root, host_pkg, node.name, src, errors)
                    if base is not None and not _is_base_relation_target(of_target[0], base, obj):
                        hops = _infer_via_single_hop(
                            base, of_target[0], obj, node.name, of_ref, ctx, src, referrer, errors,
                        )
                        if hops is not None:
                            _check_aggregate_cardinality(hops, node.name, src, errors)
                # @orderBy keys resolve against the related (@of) entity.
                _validate_order_by_keys(
                    origin.attr(ORIGIN_ATTR_ORDER_BY),
                    of_target[0] if of_target is not None else None,
                    obj, node.name, "origin.first", src, errors)

            elif origin.sub_type == ORIGIN_SUBTYPE_FUNCTION:
                _validate_function_origin(origin, obj, node, root, host_pkg, errors)


# ---------------------------------------------------------------------------
# Pass: M:N relationship validation (FR-017 slim vocabulary)
# ---------------------------------------------------------------------------
# Deferred-resolution validation (runs after all files load + super-resolution,
# like origin paths), enforcing the cross-port M:N contract:
#
#   (a) @symmetric:true is valid only on a self-join (@objectRef == declaring
#       entity). Otherwise ERR_BAD_ATTR_VALUE.
#   (b) @symmetric and @sourceRefField are mutually exclusive → ERR_BAD_ATTR_VALUE.
#   (c) When @through is present: the named entity must exist and declare exactly
#       two identity.reference children; @sourceRefField (if present) must match
#       one of those references' FK fields → ERR_INVALID_RELATIONSHIP.
#   (d) @through / @sourceRefField / @symmetric are invalid on a non-M:N
#       relationship (@cardinality != "many", or no @through) → ERR_INVALID_RELATIONSHIP.
#
# Own-relationships only: a relationship is validated on the entity that declares
# it (matching the own-attrs policy of the other passes). Mirrors the TS
# reference (validation-passes.ts validateRelationships).


def _junction_references(junction: MetaData) -> list[MetaData]:
    """Effective ``identity.reference`` children of a junction (ADR-0039 resolving)."""
    return [
        c
        for c in junction.children()
        if c.type == TYPE_IDENTITY and c.sub_type == IDENTITY_SUBTYPE_REFERENCE
    ]


def _count_junction_references(junction: MetaData) -> int:
    return len(_junction_references(junction))


def _validate_relationships(root: MetaData, errors: list[MetaError]) -> None:
    # #368 — the inner loop below iterates the EFFECTIVE relationship set
    # (obj.children(), resolving), so a relationship inherited unmodified by N
    # entities is reached N times. Its own attrs never change based on who
    # inherits it, so re-validating it more than once would report the
    # identical finding N times — pure noise. `checked` is keyed on the
    # relationship NODE's own object identity: MetaData.children()'s
    # effective-children computation reuses the super's child object in place
    # for an unmodified inherited child (see MetaData._effective_children_inner),
    # so the same physical declaration IS the same object everywhere it's
    # visible, while an override replaces it with a genuinely different object
    # (correctly NOT deduped — a distinct declaration is a distinct finding).
    checked: set[MetaData] = set()
    # ADR-0039: root has no super; children()==own_children(), but resolving
    # is still the correct default (mirrors the TS root.children()).
    for obj in (c for c in root.children() if c.type == TYPE_OBJECT):
        # ADR-0039: resolving — rule (d) (like rule (e)) must see a
        # relationship inherited via extends, not just this entity's own
        # declarations. `checked` absorbs the resulting revisits.
        for rel in (c for c in obj.children() if c.type == TYPE_RELATIONSHIP):
            if rel in checked:
                continue
            checked.add(rel)

            # Every rule below validates a property of the relationship's OWN
            # declaration (its attrs, plus for rule (c) the @through target), so
            # context — the entity name in messages, the package a bare
            # @through resolves in (ADR-0042), and rule (a)'s self-join
            # comparison — is always the entity that DECLARES `rel`
            # (rel.parent), never `obj` (the entity whose effective view
            # happened to reach it first). This keeps the check's result
            # independent of iteration order/inheritance depth, which is what
            # makes checking each node exactly once correct.
            declaring_entity = rel.parent if rel.parent is not None else obj
            referrer_pkg = (
                referrer_package_of(declaring_entity)
            )

            # ADR-0039: resolving — a relationship may inherit its M:N attrs via extends.
            through = rel.get_meta_attr(RELATIONSHIP_ATTR_THROUGH)
            source_ref_field = rel.get_meta_attr(RELATIONSHIP_ATTR_SOURCE_REF_FIELD)
            symmetric = rel.get_meta_attr(RELATIONSHIP_ATTR_SYMMETRIC) is True
            cardinality = rel.get_meta_attr(RELATIONSHIP_ATTR_CARDINALITY)
            object_ref = rel.get_meta_attr(RELATIONSHIP_ATTR_OBJECT_REF)

            has_through = isinstance(through, str) and through != ""
            has_source_ref_field = (
                isinstance(source_ref_field, str) and source_ref_field != ""
            )
            is_many = cardinality == CARDINALITY_MANY
            is_m2m = has_through and is_many
            is_cardinality_one = cardinality == CARDINALITY_ONE

            # NOTE: @objectRef existence resolution moved to the validation registry
            # (a declarative ReferenceDescriptor on relationship.* TypeDefinitions,
            # resolved by registered_validation). The M:N rules below stay here for now.

            # Rule (d): M:N-only attrs on a non-M:N relationship.
            if not is_m2m:
                if has_through:
                    errors.append(MetaError(
                        f'relationship "{declaring_entity.name}.{rel.name}" sets '
                        f'@{RELATIONSHIP_ATTR_THROUGH} but is not a M:N relationship '
                        f'(requires @{RELATIONSHIP_ATTR_CARDINALITY}: "{CARDINALITY_MANY}").',
                        ErrorCode.ERR_INVALID_RELATIONSHIP,
                        envelope=rel.source,
                    ))
                # #368: @sourceRefField also disambiguates a `@cardinality: one`
                # relationship when the entity holds more than one
                # identity.reference onto the same target. Only the M:N
                # *junction* reading is rejected here; rule (e) —
                # _validate_one_side_reference_resolution, below in this file —
                # checks that it names a real local reference.
                if has_source_ref_field and not is_cardinality_one:
                    errors.append(MetaError(
                        f'relationship "{declaring_entity.name}.{rel.name}" sets '
                        f'@{RELATIONSHIP_ATTR_SOURCE_REF_FIELD} but is neither a M:N '
                        f'relationship (requires @{RELATIONSHIP_ATTR_THROUGH} with '
                        f'@{RELATIONSHIP_ATTR_CARDINALITY}: "{CARDINALITY_MANY}") nor a '
                        f'@{RELATIONSHIP_ATTR_CARDINALITY}: "{CARDINALITY_ONE}" relationship.',
                        ErrorCode.ERR_INVALID_RELATIONSHIP,
                        envelope=rel.source,
                    ))
                if symmetric:
                    errors.append(MetaError(
                        f'relationship "{declaring_entity.name}.{rel.name}" sets '
                        f'@{RELATIONSHIP_ATTR_SYMMETRIC} but is not a M:N relationship.',
                        ErrorCode.ERR_INVALID_RELATIONSHIP,
                        envelope=rel.source,
                    ))
                continue

            # Rule (b): @symmetric and @sourceRefField are mutually exclusive.
            if symmetric and has_source_ref_field:
                errors.append(MetaError(
                    f'relationship "{declaring_entity.name}.{rel.name}" sets both '
                    f'@{RELATIONSHIP_ATTR_SYMMETRIC} and '
                    f'@{RELATIONSHIP_ATTR_SOURCE_REF_FIELD}; they are mutually exclusive.',
                    ErrorCode.ERR_BAD_ATTR_VALUE,
                    envelope=rel.source,
                ))

            # Rule (a): @symmetric valid only on a self-join (@objectRef == declaring entity).
            # ADR-0042: resolve @objectRef and compare NODE IDENTITY — a bare "Widget"
            # in this package is self, but an FQN "other::Widget" (a different same-short-
            # name entity) is NOT (comparing stripped short names would misclassify it).
            is_self_join = (
                isinstance(object_ref, str)
                and resolve_object_ref(root, object_ref, referrer_pkg) is declaring_entity
            )
            if symmetric and not is_self_join:
                errors.append(MetaError(
                    f'relationship "{declaring_entity.name}.{rel.name}" sets '
                    f'@{RELATIONSHIP_ATTR_SYMMETRIC} but @{RELATIONSHIP_ATTR_OBJECT_REF} '
                    f'"{object_ref}" is not the declaring entity "{declaring_entity.name}"; '
                    f'@{RELATIONSHIP_ATTR_SYMMETRIC} is self-join-only.',
                    ErrorCode.ERR_BAD_ATTR_VALUE,
                    envelope=rel.source,
                ))

            # Rule (c): @through must name an entity declaring exactly two
            # identity.reference children. ADR-0042: resolve package-local (this
            # entity's package, else root-level); an FQN resolves exactly — NO
            # bare-name-anywhere fallback that would bind a same-named junction in
            # another package.
            junction = resolve_object_ref(root, str(through), referrer_pkg)
            if junction is None:
                errors.append(MetaError(
                    f'relationship "{declaring_entity.name}.{rel.name}" '
                    f'@{RELATIONSHIP_ATTR_THROUGH} "{through}" does not resolve to an '
                    f"entity.{did_you_mean_hint(root, str(through))}",
                    ErrorCode.ERR_INVALID_RELATIONSHIP,
                    envelope=resolved_source(
                        rel.source, f"{declaring_entity.fqn()}::{rel.name}", str(through)
                    ),
                ))
                continue
            # A junction is a physical join table — it MUST be an object.entity.
            # ADR-0046 lets a value carry navigation-only references, so value-purity
            # no longer implicitly guarantees a two-reference junction is an entity;
            # assert it here. (A value/projection has no table to join through.)
            if junction.sub_type != OBJECT_SUBTYPE_ENTITY:
                errors.append(MetaError(
                    f'relationship "{declaring_entity.name}.{rel.name}" '
                    f'@{RELATIONSHIP_ATTR_THROUGH} "{through}" resolves to '
                    f"{junction.type}.{junction.sub_type}, not an entity — a junction is a "
                    f"persisted join table and must be object.entity.",
                    ErrorCode.ERR_INVALID_RELATIONSHIP,
                    envelope=rel.source,
                ))
                continue
            ref_count = _count_junction_references(junction)
            if ref_count != 2:
                errors.append(MetaError(
                    f'relationship "{declaring_entity.name}.{rel.name}" '
                    f'@{RELATIONSHIP_ATTR_THROUGH} "{through}" must declare exactly two '
                    f'identity.reference children (one per FK side); found {ref_count}.',
                    ErrorCode.ERR_INVALID_RELATIONSHIP,
                    envelope=rel.source,
                ))
                continue
            # @sourceRefField (if present) must identify exactly one of the
            # junction's references.
            if has_source_ref_field:
                refs = _junction_references(junction)
                kind, _, _ = match_reference_by_source_ref_field(refs, source_ref_field)
                if kind == "ambiguous":
                    errors.append(MetaError(
                        f'relationship "{declaring_entity.name}.{rel.name}" '
                        f'@{RELATIONSHIP_ATTR_SOURCE_REF_FIELD} "{source_ref_field}" '
                        f'matches multiple identity.reference nodes on junction '
                        f'"{through}" and cannot tell them apart. '
                        f'Candidates: {format_reference_candidates(refs)}. '
                        f'Name a column only one of them has.',
                        ErrorCode.ERR_INVALID_RELATIONSHIP,
                        envelope=rel.source,
                    ))
                elif kind == "none":
                    errors.append(MetaError(
                        f'relationship "{declaring_entity.name}.{rel.name}" '
                        f'@{RELATIONSHIP_ATTR_SOURCE_REF_FIELD} "{source_ref_field}" '
                        f'does not match any identity.reference FK field on junction '
                        f'"{through}". Candidates: {format_reference_candidates(refs)}. '
                        f'Name a column only one of them has.',
                        ErrorCode.ERR_INVALID_RELATIONSHIP,
                        envelope=rel.source,
                    ))


# ---------------------------------------------------------------------------
# Rule (e) — #368: a `@cardinality: one` relationship must resolve to exactly
# one identity.reference. Two references onto the same target are
# indistinguishable from the relationship's @objectRef alone, so the resolver
# would silently emit the first one's FK column. ADR-0029 Section 5: ambiguity
# is a load error naming the candidates.
#
# Registered alongside _validate_relationships (the M:N slim-vocabulary pass,
# above) — same deferred-resolution timing (after all files load + extends
# resolution).
#
# Scope differs deliberately from rule (d) — in SUBJECT, not in which
# relationships each pass walks (both walk the EFFECTIVE set; rule (d) is
# no longer own-scoped, or an M:N declaration reached only via extends
# would go unchecked). Rule (d) validates attrs that travel with the
# relationship's OWN declaration (@through/@symmetric/@sourceRefField), so
# it checks each declaration EXACTLY ONCE — deduped by node identity, and
# reported against the entity that declares it — because those attrs don't
# change meaning depending on who inherits the relationship. Rule (e)
# instead validates whether THIS entity's reference set resolves the
# relationship uniquely, which is a property of the EFFECTIVE entity, not of
# wherever the relationship happens to be declared. A child entity that
# extends a clean parent and adds a second identity.reference onto the same
# target makes an INHERITED relationship ambiguous on the child even though
# the parent (and the relationship's own declaration) are untouched — own-
# scoping this pass would leave that case unchecked, and codegen/runtime
# (which resolve against the effective entity) would silently drop the
# relation. If a parent and a child are both genuinely ambiguous, both are
# reported — two entities are broken, not one error duplicated. (No dedupe
# here, unlike rule (d): rule (e)'s candidate set genuinely differs per
# entity.)
# ---------------------------------------------------------------------------


def _validate_one_side_reference_resolution(
    root: MetaData, errors: list[MetaError]
) -> None:
    # ADR-0039: root has no super; children()==own_children().
    for obj in (c for c in root.children() if c.type == TYPE_OBJECT):
        # ADR-0039: resolving — see the scope note above: rule (e) checks THIS
        # entity's effective reference set against every relationship it can
        # see, including one only inherited via extends.
        for rel in (c for c in obj.children() if c.type == TYPE_RELATIONSHIP):
            # ADR-0039: resolving — @cardinality/@objectRef may be inherited via extends.
            if rel.get_meta_attr(RELATIONSHIP_ATTR_CARDINALITY) != CARDINALITY_ONE:
                continue
            object_ref = rel.get_meta_attr(RELATIONSHIP_ATTR_OBJECT_REF)
            if not isinstance(object_ref, str) or object_ref == "":
                continue

            bound_target = bound_ref_target(rel, RELATIONSHIP_ATTR_OBJECT_REF)
            if bound_target is None:
                continue
            candidates = reference_candidates_for(obj, bound_target)

            source_ref_field = rel.get_meta_attr(RELATIONSHIP_ATTR_SOURCE_REF_FIELD)
            declared = (
                source_ref_field
                if isinstance(source_ref_field, str) and source_ref_field != ""
                else None
            )

            if declared is not None:
                # A declared @sourceRefField short-circuits the ladder at ANY
                # candidate count — checked independently of
                # resolve_relationship_reference, whose step 1 ("exactly one
                # candidate -> that one") would otherwise silently return the
                # lone candidate even when it disagrees with the declared
                # field. The author named a specific FK; it must pick exactly
                # one candidate, never fall through to name pairing.
                kind, _, match_count = match_reference_by_source_ref_field(candidates, declared)
                if kind == "matched":
                    continue
                if kind == "ambiguous":
                    msg = (
                        f'relationship "{obj.name}.{rel.name}" sets '
                        f'@{RELATIONSHIP_ATTR_SOURCE_REF_FIELD} "{declared}", which '
                        f'matches {match_count} identity.reference nodes targeting '
                        f'"{object_ref}" and cannot tell them apart. '
                        f'Candidates: {format_reference_candidates(candidates)}. '
                        f'Name a column only one of them has.'
                    )
                else:
                    suffix = " Name a column only one of them has." if len(candidates) > 1 else ""
                    msg = (
                        f'relationship "{obj.name}.{rel.name}" sets '
                        f'@{RELATIONSHIP_ATTR_SOURCE_REF_FIELD} "{declared}", which names '
                        f'no identity.reference targeting "{object_ref}". '
                        f'Candidates: {format_reference_candidates(candidates)}.{suffix}'
                    )
                errors.append(MetaError(
                    msg,
                    ErrorCode.ERR_INVALID_RELATIONSHIP,
                    envelope=rel.source,
                ))
                continue

            # No @sourceRefField declared: ambiguity only exists with 2+
            # candidates — resolve_relationship_reference's name-pairing step
            # (ladder step 3) decides.
            if len(candidates) <= 1:
                continue
            resolved = resolve_relationship_reference(obj, rel.name, bound_target)
            if resolved is not None:
                continue

            errors.append(MetaError(
                f'relationship "{obj.name}.{rel.name}" is ambiguous: "{obj.name}" declares '
                f'{len(candidates)} identity.reference nodes targeting "{object_ref}" and '
                f'the relationship name does not pair with exactly one. '
                f'Candidates: {format_reference_candidates(candidates)}. '
                f'Set @{RELATIONSHIP_ATTR_SOURCE_REF_FIELD} to the FK field this '
                f'relationship navigates.',
                ErrorCode.ERR_INVALID_RELATIONSHIP,
                envelope=rel.source,
            ))


# ---------------------------------------------------------------------------
# Rule (f) — a M:N junction must PAIR: one identity.reference resolving to the
# navigating entity, one to the @objectRef target.
#
# Rule (d) already checks that the junction declares exactly TWO references. It
# never checked WHAT they point at, so a junction whose two references name some
# other pair of entities loaded perfectly clean and then failed — differently —
# in every port's codegen: TypeScript and C# warned and emitted no traversal
# route (the endpoint simply 404s, with nothing in the build output a CI gate
# would fail on), while Java, Kotlin and Python threw and failed the build. One
# input, five contracts, and the quiet arm is the dangerous one.
#
# The check belongs HERE because the model is what is wrong, and because a
# loader error is the only answer every port already agrees on. Both codegen
# branches become unreachable for a model that loaded.
#
# It runs the REAL derivation (derive_m2m_fields) rather than reimplementing the
# pairing, so the loader and the FK derivation cannot drift apart — the same
# reason _junction_reference_fk_fields above is shared with the derivation's own
# shape checks. A parallel check would be a second opinion, and the defect class
# being closed here is precisely "two parts of the pipeline disagree".
#
# SCOPE mirrors codegen's own iteration exactly (m2m_codegen.m2m_relationships):
# every CONCRETE, non-projection object crossed with its EFFECTIVE relationships.
# That is not incidental —
#   * per (entity, relationship), NOT deduped by declaration like rule (d):
#     pairing is a property of the NAVIGATING entity. derive_m2m_fields accepts a
#     junction reference naming either the declaring entity or the navigating
#     one, so an inherited M:N can pair from one subtype and not another, and
#     checking the declaration alone would both miss that and reject models
#     codegen accepts.
#   * abstract levels are skipped because their own declarations do not file —
#     an abstract base's FK reaches a table only through a concrete descendant,
#     whose own walk reaches this same relationship.
#   * projections are skipped because they never emit a relations() block.
# Widening past that set would fail builds codegen never had a problem with.
# ---------------------------------------------------------------------------


def _has_read_only_kind_source(obj: MetaData) -> bool:
    """ADR-0039: own — projection source-kind classification. Mirrors the TS
    ``hasReadOnlyKindSource`` / C# ``IsReadOnlyProjection()``: an entity's
    projection-ness is determined by its OWN declared source @kind, not one
    inherited via extends."""
    return any(
        isinstance(c, MetaSource) and c.is_read_only()
        for c in obj.own_children()
        if c.type == TYPE_SOURCE
    )


def _has_writable_kind_source(obj: MetaData) -> bool:
    """ADR-0039: own — see :func:`_has_read_only_kind_source`."""
    return any(
        isinstance(c, MetaSource) and c.is_writable()
        for c in obj.own_children()
        if c.type == TYPE_SOURCE
    )


def _is_projection_object(obj: MetaData) -> bool:
    """codegen's projection detector (``isProjection``), reproduced here: the
    loader has no dependency on codegen, and the two source-kind guards it is
    built from are already available on :class:`MetaSource` in this package. An
    entity whose own sources are read-only-kind-only never emits a relations()
    block, so rule (f) has nothing to check on it."""
    return _has_read_only_kind_source(obj) and not _has_writable_kind_source(obj)


def _validate_m2m_junction_pairing(root: MetaData, errors: list[MetaError]) -> None:
    # ADR-0039: root has no super; children()==own_children().
    for obj in (c for c in root.children() if c.type == TYPE_OBJECT):
        if obj.is_abstract:
            continue
        if _is_projection_object(obj):
            continue
        # ADR-0039: resolving — an M:N relationship may be reached only via extends.
        # isinstance (not the bare c.type == TYPE_RELATIONSHIP check the other
        # rules use) so the loop variable narrows to MetaRelationship, matching
        # derive_m2m_fields's own parameter type and the other two call sites
        # that feed it (m2m_codegen.m2m_relationships, n2m_resolver).
        for rel in (c for c in obj.children() if isinstance(c, MetaRelationship)):
            if rel.get_meta_attr(RELATIONSHIP_ATTR_CARDINALITY) != CARDINALITY_MANY:
                continue
            if rel.get_meta_attr(RELATIONSHIP_ATTR_THROUGH) is None:
                continue
            try:
                derive_m2m_fields(rel, obj)
            except M2MDerivationError as err:
                # Rule (d) reports the malformed-junction cases it owns (missing
                # @through, unresolvable @through, a reference count other than
                # two, an @sourceRefField matching no FK) against the DECLARING
                # entity, and the derivation re-checks them. Reporting them again
                # here — once per concrete subtype — would bury the pairing
                # finding under duplicates of a diagnosis the author already
                # has, so those are left to rule (d) and this rule speaks only
                # where it is the sole witness.
                if _is_junction_shape_error_owned_by_rule_d(rel, root):
                    continue
                errors.append(MetaError(
                    f'relationship "{obj.name}.{rel.name}" cannot be resolved '
                    f'through its @{RELATIONSHIP_ATTR_THROUGH} junction: {err}. '
                    f'Without a reference to "{obj.name}" the junction rows '
                    f'cannot be filtered to this entity, so no traversal is '
                    f'derivable.',
                    ErrorCode.ERR_INVALID_RELATIONSHIP,
                    envelope=rel.source,
                ))


def _is_junction_shape_error_owned_by_rule_d(rel: MetaData, root: MetaData) -> bool:
    """True when the derivation's failure is one rule (d) already reports — a
    junction that is missing, unresolvable, or does not declare exactly two
    identity.reference children. Keyed on the SHAPE rather than on the message
    text: matching strings would make this silently stop de-duplicating the
    first time a message is reworded, and a gate keyed to prose breaks on the
    rewrite.
    """
    through = rel.get_meta_attr(RELATIONSHIP_ATTR_THROUGH)
    if not isinstance(through, str) or through == "":
        return True
    # Resolve exactly as rule (d) and derive_m2m_fields do — ADR-0042 via the
    # single resolve_object_ref matcher, referred from the DECLARING entity's
    # package. A second resolution rule here is what made this helper disagree
    # with the derivation and emit rule (d)'s finding a second time.
    declaring = rel.parent
    referrer_pkg = (
        referrer_package_of(declaring)
        if declaring is not None
        else ""
    )
    junction = resolve_object_ref(root, through, referrer_pkg)
    if junction is None:
        return True
    if junction.sub_type != OBJECT_SUBTYPE_ENTITY:
        return True
    if _count_junction_references(junction) != 2:
        return True
    source_ref_field = rel.get_meta_attr(RELATIONSHIP_ATTR_SOURCE_REF_FIELD)
    if isinstance(source_ref_field, str) and source_ref_field != "":
        if match_reference_by_source_ref_field(_junction_references(junction), source_ref_field)[0] != "matched":
            return True
    return False


# NOTE: identity.reference @references resolution moved to the validation registry
# (a declarative ReferenceDescriptor with field_path on the identity.reference
# TypeDefinition, resolved by registered_validation).


# ---------------------------------------------------------------------------
# Pass: one-primary multi-source rule (ADR-0007 source v2)
# ---------------------------------------------------------------------------
# Walks every object.entity / object.value; counts source.rdb own-children with
# role == "primary" (using the default-aware MetaSource.role() getter). @role and the
# rule are rdb-only: a document or search source is never a relational primary.
#   - 0 sources total → skip (object is not persisted).
#   - exactly 1 primary → OK.
#   - 0 primaries → ERR_SOURCE_NO_PRIMARY, unless the object is an entity that inherits a
#     writable primary (it extends a stored entity and adds only a read-only source).
#   - >1 primaries → ERR_SOURCE_MULTIPLE_PRIMARY.


def _validate_one_primary_source(
    root: MetaData,
    errors: list[MetaError],
) -> None:
    for node in _walk(root):
        if node.type != TYPE_OBJECT:
            continue
        if not isinstance(node, MetaObject):
            continue

        # ADR-0039 sanctioned own: the one-primary rule validates the sources THIS
        # object DECLARES (own) — mirrors the TS validate-source-roles `ownChildren`.
        sources = [
            c for c in node.own_children() if c.type == TYPE_SOURCE and c.sub_type == SOURCE_SUBTYPE_RDB
        ]
        if not sources:
            continue

        primary_count = sum(
            1
            for s in sources
            if isinstance(s, MetaSource) and s.role() == SOURCE_ROLE_PRIMARY
        )

        # ADR-0039 resolving: an entity that adds only a read-only source to the stored
        # entity it extends is written through the inherited table.
        inherits_table = node.sub_type == OBJECT_SUBTYPE_ENTITY and any(
            isinstance(c, MetaSource) and c.is_writable() and c.role() == SOURCE_ROLE_PRIMARY
            for c in node.children()
        )

        if primary_count == 0 and not inherits_table:
            errors.append(
                MetaError(
                    f"{_node_label(node)} declares {len(sources)} source(s) but "
                    f"none has role '{SOURCE_ROLE_PRIMARY}'",
                    ErrorCode.ERR_SOURCE_NO_PRIMARY,
                    envelope=node.source,
                )
            )
        elif primary_count > 1:
            errors.append(
                MetaError(
                    f"{_node_label(node)} declares {primary_count} sources with "
                    f"role '{SOURCE_ROLE_PRIMARY}'; exactly one is required",
                    ErrorCode.ERR_SOURCE_MULTIPLE_PRIMARY,
                    envelope=node.source,
                )
            )

        # FR-024 B4b (ADR-0028) — THE HARD CUTOVER: an entity's PRIMARY source
        # must be a writable kind; read-only kinds (view/materializedView/
        # storedProc/tableFunction) are legal only in non-primary (read) roles.
        # A derived read model is an object.projection. Mirrors TS
        # persistence/source/validate-source-roles.ts.
        if node.sub_type == OBJECT_SUBTYPE_ENTITY:
            for s in sources:
                if (
                    isinstance(s, MetaSource)
                    and s.role() == SOURCE_ROLE_PRIMARY
                    and s.effective_kind() in SOURCE_READ_ONLY_KINDS
                ):
                    errors.append(
                        MetaError(
                            f'entity "{node.name}" has a primary source of read-only '
                            f'kind "{s.effective_kind()}" — read-only kinds are legal '
                            f"only in non-primary roles; a derived read model is an "
                            f"object.projection (FR-024, ADR-0028)",
                            ErrorCode.ERR_ENTITY_PRIMARY_SOURCE_READONLY,
                            envelope=s.source,
                        )
                    )


# ---------------------------------------------------------------------------
# Pass: FR-024 B3 — projection identity pass-through + key correspondence
# ---------------------------------------------------------------------------
# A projection's identity is a PASS-THROUGH of an entity identity:
#   - every identity child of an object.projection MUST extend an entity identity
#     (ERR_PROJECTION_IDENTITY_NOT_EXTENDED);
#   - key correspondence: every field named by the extended identity's @fields
#     must have a local projection field extending it (ERR_IDENTITY_KEY_MISMATCH);
#   - the local key is COMPUTED on read (never written back); an explicit @fields
#     that disagrees with the computed set → ERR_IDENTITY_KEY_MISMATCH.
# Mirrors TS core/identity/validate-identity-passthrough.ts.


def _normalize_identity_fields(raw: object) -> list[str] | None:
    if raw is None:
        return None
    if isinstance(raw, (list, tuple)):
        return [str(v).strip() for v in raw]
    if isinstance(raw, str):
        return [s.strip() for s in raw.split(",") if s.strip()]
    return None


def _extends_chain_reaches(node: MetaData, target: MetaData) -> bool:
    cur = node.super_data
    while cur is not None:
        if cur is target:
            return True
        cur = cur.super_data
    return False


def _validate_identity_passthrough(root: MetaData, errors: list[MetaError]) -> None:
    # ADR-0039 sanctioned own: root scan (never extended) + the projection's OWN
    # identity children (validates what the projection DECLARES). Mirrors the TS
    # validate-identity-passthrough `ownChildren`.
    for obj in (
        c
        for c in root.own_children()
        if c.type == TYPE_OBJECT and c.sub_type == OBJECT_SUBTYPE_PROJECTION
    ):
        for identity in (c for c in obj.own_children() if c.type == TYPE_IDENTITY):
            if not identity.super_ref:
                errors.append(
                    MetaError(
                        f"identity '{identity.name}' on projection '{obj.name}' must extend "
                        f'an entity identity (e.g. extends: "Customer.id") — a projection '
                        f"identity is a pass-through (FR-024)",
                        ErrorCode.ERR_PROJECTION_IDENTITY_NOT_EXTENDED,
                        envelope=identity.source,
                    )
                )
                continue

            extended = identity.super_data
            # Unresolved / non-identity target: ERR_UNRESOLVED_SUPER /
            # ERR_EXTENDS_TARGET_MISMATCH already reported by super-resolution.
            if extended is None or extended.type != TYPE_IDENTITY:
                continue
            entity = extended.parent
            if entity is None or entity.type != TYPE_OBJECT:
                continue
            owner = identity.parent
            if owner is None:
                continue

            # ADR-0039: resolving — the extended (source) identity's @fields may be
            # inherited via extends; mirrors the TS identityEffectiveFields(extended)
            # (`identity.attr()` resolving), NOT the own-fields helper.
            extended_fields = (
                _normalize_identity_fields(extended.get_meta_attr(IDENTITY_ATTR_FIELDS)) or []
            )
            computed: list[str] = []
            missing: list[str] = []
            for field_name in extended_fields:
                entity_field = next(
                    (
                        c
                        for c in entity.children()
                        if c.type == TYPE_FIELD and c.name == field_name
                    ),
                    None,
                )
                if entity_field is None:
                    missing.append(field_name)
                    continue
                # ADR-0039 sanctioned own: the projection's OWN fields are the
                # pass-through declarations (mirrors the TS `owner.ownChildren()`);
                # each is checked for an extends-chain reaching the entity field.
                local = next(
                    (
                        c
                        for c in owner.own_children()
                        if c.type == TYPE_FIELD
                        and _extends_chain_reaches(c, entity_field)
                    ),
                    None,
                )
                if local is None:
                    missing.append(field_name)
                    continue
                computed.append(local.name)

            if missing:
                refs = ", ".join(f"'{entity.name}.{f}'" for f in missing)
                errors.append(
                    MetaError(
                        f"identity '{identity.name}' on projection '{obj.name}' does not "
                        f"correspond to its extended identity: no local field extends {refs} "
                        f"(FR-024)",
                        ErrorCode.ERR_IDENTITY_KEY_MISMATCH,
                        envelope=identity.source,
                    )
                )
                continue

            # ADR-0039 sanctioned own: checks whether THIS projection identity
            # EXPLICITLY authored @fields (own) that disagree with the computed
            # pass-through key. Resolving would pull an inherited @fields and always
            # "disagree". Mirrors the TS identityOwnFields (`identity.ownAttr`).
            explicit = _normalize_identity_fields(
                identity.own_attrs().get(IDENTITY_ATTR_FIELDS)
            )
            if explicit is not None and explicit != computed:
                errors.append(
                    MetaError(
                        f"identity '{identity.name}' on projection '{obj.name}' declares "
                        f"@fields [{', '.join(explicit)}] but the computed pass-through key "
                        f"is [{', '.join(computed)}] — omit @fields (it is derived) or make "
                        f"them agree (FR-024)",
                        ErrorCode.ERR_IDENTITY_KEY_MISMATCH,
                        envelope=identity.source,
                    )
                )


# ---------------------------------------------------------------------------
# Pass: FR-024 B6 — derived-field providability
# ---------------------------------------------------------------------------
# An object.ENTITY field carrying any origin.* child is derived (read-only): it
# does not exist on the writable table — a read-capable (read-only-kind) source
# must provide it on read. An entity with an origin-bearing OWN field but no
# read-capable source → ERR_DERIVED_FIELD_NO_READ_SOURCE.
# Mirrors TS validateDerivedFieldProvidability.


def _projection_reached_entity_fields(root: MetaData) -> dict[int, MetaData]:
    """ids of the entity fields projections REACH without outputting them: a projection
    ``@filter`` key naming a base field or a to-one path, and a passthrough ``@from``. A derived
    field reached this way is lowered inline where it is reached. Mirrors the TS
    ``projectionReachedEntityFields``."""
    reached: dict[int, MetaData] = {}
    for obj in root.own_children():
        if obj.type != TYPE_OBJECT or obj.sub_type != OBJECT_SUBTYPE_PROJECTION:
            continue
        # ADR-0042: a bare @from / base head resolves in the projection's package, which a
        # file-level default package supplies when the node restates none.
        pkg = referrer_package_of(obj)
        base = _derive_base_entity(obj, root, pkg, "@filter", obj.source, [])
        # The effective filter: an extender reaches what its supers' filters name, too.
        filter_value = effective_projection_filter(obj)
        if base is not None and base is not obj:
            for key in _filter_keys(filter_value):
                path = resolve_filter_path(base, key)
                if path is not None:
                    if not isinstance(path, str):
                        reached[id(path.field)] = path.field
                    continue
                f = next((c for c in base.children() if c.type == TYPE_FIELD and c.name == key), None)
                if f is not None:
                    reached[id(f)] = f
        # ADR-0039: resolving — inherited fields carry their own origins (read own).
        for field in (c for c in obj.children() if c.type == TYPE_FIELD):
            for origin in field.own_children():
                if origin.type != TYPE_ORIGIN or origin.sub_type != ORIGIN_SUBTYPE_PASSTHROUGH:
                    continue
                from_ref = origin.attr(ORIGIN_ATTR_FROM)
                if not isinstance(from_ref, str):
                    continue
                # Silent: the origin pass reports an unresolved @from.
                target = _validate_entity_field_ref(
                    from_ref, ORIGIN_ATTR_FROM, "", root, pkg, [], origin, ""
                )
                if target is not None:
                    reached[id(target[1])] = target[1]
            # rc.21 part B (U3): a computed expression's path ref reaches the field at its end.
            for origin in field.own_children():
                if origin.type != TYPE_ORIGIN or origin.sub_type != ORIGIN_SUBTYPE_COMPUTED:
                    continue
                if base is None or base is obj:
                    continue
                for name in _expression_field_refs(origin.attr(ORIGIN_ATTR_EXPR)):
                    if "." not in name:
                        continue
                    path = resolve_filter_path(base, name)
                    if path is not None and not isinstance(path, str):
                        reached[id(path.field)] = path.field
    # A reached origin.function inlines its arguments on the same row, so a derived argument (an
    # origin.computed cast, say) is reached too.
    for f in list(reached.values()):
        _reach_function_args(f, reached)
    return reached


def _reach_function_args(f: MetaData, reached: dict[int, MetaData]) -> None:
    # ADR-0039: own — origin.* never inherits (ADR-0029).
    origin = next(
        (c for c in f.own_children() if c.type == TYPE_ORIGIN and c.sub_type == ORIGIN_SUBTYPE_FUNCTION), None)
    host = f.parent
    if origin is None or host is None:
        return
    for name in _as_list(origin.attr(ORIGIN_ATTR_ARGS)):
        arg = next((c for c in host.children() if c.type == TYPE_FIELD and c.name == name), None)
        if arg is not None and id(arg) not in reached:
            reached[id(arg)] = arg
            _reach_function_args(arg, reached)


def _validate_derived_field_providability(
    root: MetaData, errors: list[MetaError]
) -> None:
    reached = _projection_reached_entity_fields(root)
    # ADR-0039: root scan (sanctioned own — never extended); the read-capable-source
    # check uses the resolving obj.children() (inherited sources count); the derived-
    # field check inspects OWN fields with OWN origins (sanctioned own — origin.*
    # never inherits, so a derived field is judged where declared). Mirrors the TS
    # validateDerivedFieldProvidability (`ownChildren` + `children()` for sources).
    for obj in (
        c
        for c in root.own_children()
        if c.type == TYPE_OBJECT and c.sub_type == OBJECT_SUBTYPE_ENTITY
    ):
        has_read_capable = any(
            isinstance(s, MetaSource) and s.is_read_only()
            for s in obj.children()
            if s.type == TYPE_SOURCE
        )
        if has_read_capable:
            continue
        # ADR-0039 sanctioned own: derived-field providability inspects the object's
        # OWN fields carrying an OWN origin.* child (origin.* never inherits, ADR-0029).
        for field in (c for c in obj.own_children() if c.type == TYPE_FIELD):
            origin = next((c for c in field.own_children() if c.type == TYPE_ORIGIN), None)
            if origin is None:
                continue
            # A derived field a projection reaches (its @filter or a passthrough @from) is
            # lowered inline there, so it needs no read source. Only the inlinable origins.
            if origin.sub_type in (
                ORIGIN_SUBTYPE_FIRST, ORIGIN_SUBTYPE_COMPUTED, ORIGIN_SUBTYPE_FUNCTION
            ) and id(field) in reached:
                continue
            errors.append(
                MetaError(
                    f'derived field "{obj.name}.{field.name}" carries an origin.* but '
                    f'entity "{obj.name}" declares no read-capable source — derived fields '
                    f"do not exist on the writable table. Declare a read-only source "
                    f'(e.g. source.rdb @kind "view" @role "replica") to provide it, move '
                    f"the field to an object.projection (FR-024 §7), or reach it from a "
                    f"projection's @filter or @from (an origin.first or origin.computed is then "
                    f"inlined there).",
                    ErrorCode.ERR_DERIVED_FIELD_NO_READ_SOURCE,
                    envelope=field.source,
                )
            )


# ---------------------------------------------------------------------------
# Pass: subtype-rules
# ---------------------------------------------------------------------------
# object.entity with no effective primary identity and not abstract → warning.
# object.value with a primary identity → ERR_SUBTYPE_RULE_VIOLATION (error).


def _validate_max_occurs(
    root: MetaData,
    registry: TypeRegistry,
    errors: list[MetaError],
) -> None:
    """Enforce a type definition's ``max_occurs`` (e.g. identity.primary, 1 per
    entity). The safety complement to config-driven ``default_name`` — a
    singleton's static default name is collision-free only if the singleton
    constraint holds."""
    for node in _walk(root):
        counts: dict[tuple[str, str], list[MetaData]] = {}
        # ADR-0039 sanctioned own: max_occurs counts what THIS node DECLARES directly
        # — an inherited singleton was counted on its declaring parent, so counting
        # the effective set would double-count and falsely trip the constraint.
        for child in node.own_children():
            counts.setdefault((child.type, child.sub_type), []).append(child)
        for (type_, sub_type), group in counts.items():
            definition = registry.find(type_, sub_type)
            max_occurs = definition.max_occurs if definition is not None else None
            if max_occurs is not None and len(group) > max_occurs:
                offender = group[max_occurs]
                errors.append(
                    MetaError(
                        f"{type_}.{sub_type} appears {len(group)} times under "
                        f"'{node.name}' but at most {max_occurs} is allowed",
                        ErrorCode.ERR_TOO_MANY_OCCURRENCES,
                        envelope=offender.source,
                    )
                )
        _check_child_rule_max(node, registry, errors)


def _check_child_rule_max(
    node: MetaData,
    registry: TypeRegistry,
    errors: list[MetaError],
) -> None:
    """Enforce a child rule's ``max`` (an app has at most one ``build.*``, of any
    kind). The bound is on the parent's EFFECTIVE children, so a child inherited
    through ``extends`` counts: inherited children are taken first, and each
    declared child past the bound is reported."""
    definition = registry.find(node.type, node.sub_type)
    if definition is None:
        return
    for rule in definition.child_rules:
        if rule.max is None or rule.child_type == TYPE_ATTR:
            continue
        # ADR-0039: resolving, so a child inherited through extends counts against the bound.
        matching = [c for c in node.children() if _child_rule_admits(rule, c)]
        if len(matching) <= rule.max:
            continue
        # ADR-0039 sanctioned own: the declared children are the ones this node can be blamed for.
        own = {id(c) for c in node.own_children()}
        ordered = [c for c in matching if id(c) not in own] + [c for c in matching if id(c) in own]
        owner = f" '{node.name}'" if node.name else ""
        for extra in ordered[rule.max:]:
            if id(extra) not in own:
                continue
            errors.append(
                MetaError(
                    f"{extra.type}.{extra.sub_type} '{extra.name}' is one too many under "
                    f"{node.type}.{node.sub_type}{owner}: at most {rule.max} "
                    f"{rule.child_type}.{rule.child_sub_type} is allowed",
                    ErrorCode.ERR_TOO_MANY_OCCURRENCES,
                    envelope=extra.source,
                )
            )


# FR-024 value purity (ADR-0028): a value object owns NO identity and NO source.
# ADR-0046 admits ONE exception: a navigation-only identity.reference with explicit
# @enforce: false — an outbound pointer to an entity (a DTO/message referencing X by
# id) is not persistence. Its target still resolves (dangling → ERR_INVALID_REFERENCE
# via the registry-derived pass) and codegen emits no FK/DDL. The value's OWN identity
# (primary/secondary) and any enforced reference (a physical FK it has no table to
# hold) stay banned. Mirrors TS subtype-rules.ts validateValuePurity.
def _validate_value_purity(node: MetaObject, errors: list[MetaError]) -> None:
    for child in node.children():
        if child.type == TYPE_IDENTITY:
            if child.sub_type == IDENTITY_SUBTYPE_REFERENCE:
                # ADR-0046: navigation-only reference is the sanctioned exception.
                if child.get_meta_attr(IDENTITY_REFERENCE_ATTR_ENFORCE) is False:
                    continue
                errors.append(
                    MetaError(
                        f"value object '{node.fqn()}' has an enforced reference "
                        f"({TYPE_IDENTITY}.{child.sub_type} '{child.name}') — a value is not "
                        f"persisted and has no table to hold a physical FK; declare a "
                        f"navigation-only reference with @enforce: false (FR-024, ADR-0028, ADR-0046)",
                        ErrorCode.ERR_SUBTYPE_RULE_VIOLATION,
                        envelope=child.source,
                    )
                )
                continue
            errors.append(
                MetaError(
                    f"value object '{node.fqn()}' must not have an identity "
                    f"({TYPE_IDENTITY}.{child.sub_type} '{child.name}') — value objects are "
                    f'pure data shapes; use subType: "entity" for records with identity '
                    f"(FR-024, ADR-0028)",
                    ErrorCode.ERR_SUBTYPE_RULE_VIOLATION,
                    envelope=child.source,
                )
            )
        elif child.type == TYPE_SOURCE:
            errors.append(
                MetaError(
                    f"value object '{node.fqn()}' must not have a source "
                    f"({TYPE_SOURCE}.{child.sub_type}) — value objects are not persisted "
                    f'shapes; use subType: "entity" or "projection" for stored objects '
                    f"(FR-024, ADR-0028)",
                    ErrorCode.ERR_SUBTYPE_RULE_VIOLATION,
                    envelope=child.source,
                )
            )


# FR-024 projection licensing (ADR-0028): a projection's object-level extends may
# only target another object.projection (ERR_SUBTYPE_RULE_VIOLATION); every OWN
# source must have a read-only @kind (ERR_PROJECTION_SOURCE_WRITABLE); identity is
# optional. Mirrors TS subtype-rules.ts validateProjectionLicensing.
def _validate_projection_licensing(node: MetaObject, errors: list[MetaError]) -> None:
    sup = node.super_data
    if sup is not None and not (
        sup.type == TYPE_OBJECT and sup.sub_type == OBJECT_SUBTYPE_PROJECTION
    ):
        errors.append(
            MetaError(
                f"projection '{node.fqn()}' extends '{sup.fqn()}' which is "
                f"{sup.type}.{sup.sub_type} — a projection may only extend another "
                f"projection (FR-024, ADR-0028)",
                ErrorCode.ERR_SUBTYPE_RULE_VIOLATION,
                envelope=node.source,
            )
        )

    # A projection's extends is SHAPE lineage, not a shared-storage hierarchy, so a
    # CONCRETE projection must declare its own source rather than inherit one. extends
    # only ADDS members, so the child's extra fields have no provider in the parent's
    # view, and both objects would claim one physical view while declaring different
    # exposures (the declared field set IS the exposure, fail-closed). Prior art splits
    # the same way: shared-storage inheritance (JPA @Inheritance, EF Core TPH) inherits
    # binding AND writability together; shape-reuse inheritance (@MappedSuperclass,
    # Django abstract bases) does not inherit the binding at all.
    #
    # Enforced at the CONCRETE level (mirrors #236) — an abstract base carries shape
    # only, and a source on one is inert until a concrete child extends it. Skipped
    # when the super is not a legal projection: that trips the rule above and inherits
    # its source too, and one defect should yield one error.
    _super_is_legal_projection = sup is None or (
        sup.type == TYPE_OBJECT and sup.sub_type == OBJECT_SUBTYPE_PROJECTION
    )
    if not node.is_abstract and _super_is_legal_projection:
        _own = sum(1 for c in node.own_children() if c.type == TYPE_SOURCE)
        _resolved = sum(1 for c in node.children() if c.type == TYPE_SOURCE)
        if _resolved > _own:
            errors.append(
                MetaError(
                    f"projection '{node.fqn()}' inherits a source through extends "
                    f"instead of declaring its own — a projection's extends is shape "
                    f"lineage, not a shared-storage hierarchy. Declare the source on "
                    f"this projection; an abstract projection base carries shape only "
                    f"(FR-024, ADR-0028)",
                    ErrorCode.ERR_PROJECTION_INHERITED_SOURCE,
                    envelope=node.source,
                )
            )

    # ADR-0039 sanctioned own: OWN sources only — an inherited source is validated
    # on the projection that declares it; an inherited source from a non-projection
    # super is unreachable without first tripping the extends rule above. Mirrors the
    # TS validateProjectionLicensing (`model.ownChildren()` + `child.effectiveKind`).
    for child in node.own_children():
        if child.type != TYPE_SOURCE or child.sub_type != SOURCE_SUBTYPE_RDB:
            continue
        kind = child.effective_kind() if isinstance(child, MetaSource) else child.sub_type
        if kind not in SOURCE_READ_ONLY_KINDS:
            errors.append(
                MetaError(
                    f"projection '{node.fqn()}' has a writable source (@kind \"{kind}\") — "
                    f"a projection is a derived read-only representation; its sources must "
                    f"be read-only kinds (view, materializedView, storedProc, tableFunction) "
                    f"(FR-024, ADR-0028)",
                    ErrorCode.ERR_PROJECTION_SOURCE_WRITABLE,
                    envelope=child.source,
                )
            )


def _validate_subtype_rules(
    root: MetaData,
    errors: list[MetaError],
    warnings: list[str],
) -> None:
    for node in _walk(root):
        # FR-024 D2 — identity nodes require an author-chosen name (any nesting:
        # object children AND field-nested identities) so the dotted by-name
        # extends form can address them. A nameless node parses with name == ""
        # (only identity.primary carries a default_name in this port).
        if node.type == TYPE_IDENTITY and node.name == "":
            errors.append(
                MetaError(
                    f"identity.{node.sub_type} has no name — identity nodes require an "
                    f'author-chosen name (e.g. "id") so dotted extends refs can address '
                    f"them (FR-024)",
                    ErrorCode.ERR_IDENTITY_NAME_REQUIRED,
                    envelope=node.source,
                )
            )

        if node.type != TYPE_OBJECT:
            continue
        if not isinstance(node, MetaObject):
            continue

        if node.sub_type == OBJECT_SUBTYPE_ENTITY:
            # Concrete (non-abstract) entity with no primary identity → warning.
            if not node.is_abstract and node.primary_identity() is None:
                warnings.append(
                    f"entity object '{node.name}' has no primary identity "
                    f"(add an identity child or mark @isAbstract: true)"
                )

        elif node.sub_type == OBJECT_SUBTYPE_VALUE:
            _validate_value_purity(node, errors)

        elif node.sub_type == OBJECT_SUBTYPE_PROJECTION:
            _validate_projection_licensing(node, errors)


# ---------------------------------------------------------------------------
# Pass: filterable-without-index
# ---------------------------------------------------------------------------
# For each field with @filterable: true or @sortable: true that is NOT part of any
# identity (@fields) on its owning object, leads no index.lookup, AND has no
# @db.indexed: true → warning. @db.indexed creates no index, so the message does not
# suggest it.


def _indexed_field_names(obj: MetaObject) -> set[str]:
    """The fields of *obj* (effective) in any identity, and those an index.lookup starts with.

    A later field of an index does not help a query that names it alone.
    """
    covered: set[str] = set()
    # ADR-0039: identities iterated via the resolving obj.children() (inherited
    # identities included); each identity's @fields is read resolving too, since an
    # identity may inherit @fields via extends (mirrors the TS
    # validateFilterableHasIndex `identity.attr`, which resolves — validation-passes.ts:291).
    for child in obj.children():
        if child.type not in (TYPE_IDENTITY, TYPE_INDEX):
            continue
        fields_val = child.get_meta_attr(IDENTITY_ATTR_FIELDS)
        names = [str(f) for f in fields_val] if isinstance(fields_val, list) else []
        if isinstance(fields_val, str):
            names = [f.strip() for f in fields_val.split(",")]
        covered.update(names[:1] if child.type == TYPE_INDEX else names)
    return covered


def _validate_filterable_has_index(
    root: MetaData,
    warnings: list[str],
) -> None:
    for node in _walk(root):
        if node.type != TYPE_OBJECT:
            continue
        if not isinstance(node, MetaObject):
            continue

        covered = _indexed_field_names(node)

        for field in node.fields():
            filterable = field.attrs().get("filterable") is True
            if not filterable and field.attrs().get("sortable") is not True:
                continue
            mark, use = ("filterable", "Filtering") if filterable else ("sortable", "Sorting")
            if field.name in covered:
                continue
            if field.attrs().get("db.indexed") is True:
                continue
            warnings.append(
                f'[filterable-without-index] field "{node.name}.{field.name}" has @{mark}: true but is not '
                f"part of any identity and leads no index.lookup. {use} on this field will sequential-scan. "
                f"Add an index.lookup whose first field is this one, or remove @{mark}: true."
            )


# ---------------------------------------------------------------------------
# Pass: @filterable on a subtype with no operator band (SP-H Unit9)
# ---------------------------------------------------------------------------
# A field marked @filterable: true whose subtype has no op band (e.g.
# field.object) would silently generate a filter with an empty operator set —
# a route that rejects every request. Error early.
# → ERR_FILTERABLE_UNSUPPORTED_SUBTYPE.


def _validate_filterable_has_supported_ops(
    root: MetaData,
    errors: list[MetaError],
) -> None:
    for node in _walk(root):
        if node.type != TYPE_OBJECT or not isinstance(node, MetaObject):
            continue
        for field in node.fields():
            if field.attrs().get("filterable") is not True:
                continue

            # #335 Half B — an ARRAY field has no operator band either. Every
            # FR-009 operator (eq/ne/gt/gte/lt/lte/in/like/isNull) is a scalar
            # comparison; none applies to a collection column. Same reason as
            # the subtype check below, so same code.
            # ADR-0039: resolved_is_array(), never the own `is_array` flag.
            if field.resolved_is_array():
                errors.append(
                    MetaError(
                        f'Field "{node.name}.{field.name}" has @filterable: true but is an array '
                        f"(isArray: true). No filter operator applies to a collection column. "
                        f"Remove @filterable from this field.",
                        ErrorCode.ERR_FILTERABLE_UNSUPPORTED_SUBTYPE,
                        envelope=field.source,
                    )
                )
                continue

            if ops_for_subtype(field.sub_type):
                continue
            errors.append(
                MetaError(
                    f'Field "{node.name}.{field.name}" has @filterable: true but its subtype '
                    f'"{field.sub_type}" has no filter-operator band. Remove @filterable, or use a '
                    f"field subtype that supports filtering "
                    f"(string/enum/uuid/number/currency/date/boolean).",
                    ErrorCode.ERR_FILTERABLE_UNSUPPORTED_SUBTYPE,
                    envelope=field.source,
                )
            )


# ---------------------------------------------------------------------------
# Pass: @sortable on an array field or unsupported subtype (#335 Half B)
# ---------------------------------------------------------------------------
# @sortable defaults FROM @filterable, so it is checked independently only
# when explicit — nothing validated it before, while @filterable has had a
# hard error since SP-H Unit9. A @sortable JSON or array column emits a sort
# entry over a column no dialect can ORDER BY meaningfully.
# → ERR_SORTABLE_UNSUPPORTED_SUBTYPE.


def _validate_sortable_has_supported_subtype(
    root: MetaData,
    errors: list[MetaError],
) -> None:
    for node in _walk(root):
        if node.type != TYPE_OBJECT or not isinstance(node, MetaObject):
            continue
        for field in node.fields():
            if field.attrs().get(FIELD_ATTR_SORTABLE) is not True:
                continue
            # ADR-0039: resolved_is_array(), never the own `is_array` flag.
            is_array = field.resolved_is_array()
            if not is_array and ops_for_subtype(field.sub_type):
                continue

            reason = (
                "is an array (isArray: true) — a collection column has no ordering."
                if is_array
                else f'its subtype "{field.sub_type}" cannot be ordered.'
            )
            errors.append(
                MetaError(
                    f'Field "{node.name}.{field.name}" has @sortable: true but {reason} '
                    f"Remove @sortable from this field.",
                    ErrorCode.ERR_SORTABLE_UNSUPPORTED_SUBTYPE,
                    envelope=field.source,
                )
            )


# ---------------------------------------------------------------------------
# Pass: field.object @storage validation
# ---------------------------------------------------------------------------
# Cross-port rules (ADR-0013):
#   1. A field.object ALWAYS requires @objectRef → ERR_OBJECT_FIELD_WITHOUT_OBJECT_REF.
#      A field.object models a typed nested value; without @objectRef it is an
#      oxymoron at the logical layer. The MESSAGE states the whole ladder, not just
#      the last rung: a known key set is an object.value the field @objectRefs;
#      dynamic keys over a known value type are a field.map; only a bag no reader
#      pins a key in is @dbColumnType: jsonb on a field.string. Naming the escape
#      hatch alone — which this error did until now — is what taught adopters to
#      reach for the bag by default. This
#      rule subsumes the legacy @storage-without-@objectRef check (@storage is only
#      meaningful on a field.object), so missing-@objectRef now always reports this
#      single, clearer error — one error per node (the flattened/array check is
#      skipped when @objectRef is absent).
#   2. @storage="flattened" + isArray → ERR_STORAGE_FLATTENED_ARRAY (flattened
#      materialises one-column-per-field; arrays require @storage="jsonb").
#   3. @flattenedColumnPrefix without @storage="flattened" →
#      ERR_FLATTENED_COLUMN_PREFIX_WITHOUT_FLATTENED_STORAGE (no other storage gives the
#      members columns of their own to prefix).


# identity.primary @sequenceStart / @sequenceName describe the sequence an @generation
# "increment" key draws from; on any other generation there is none, so either one is refused
# (ERR_SEQUENCE_WITHOUT_INCREMENT). Read RESOLVING (ADR-0039), reported on the identity that
# declares one of them. Mirrors TS validateIdentitySequence.
#: The largest value a field.int key (a 32-bit integer column) can hold.
_SEQUENCE_INT_MAX = 2147483647


def _validate_identity_sequence(root: MetaData, errors: list[MetaError]) -> None:
    from ..meta.core.identity.identity_constants import (
        GENERATION_INCREMENT,
        IDENTITY_ATTR_GENERATION,
        IDENTITY_SUBTYPE_PRIMARY,
    )
    from ..meta.persistence.db.db_constants import (
        IDENTITY_PRIMARY_ATTR_SEQUENCE_NAME,
        IDENTITY_PRIMARY_ATTR_SEQUENCE_START,
    )

    for obj in root.children():
        if obj.type != TYPE_OBJECT:
            continue
        for ident in obj.own_children():
            if ident.type != TYPE_IDENTITY or ident.sub_type != IDENTITY_SUBTYPE_PRIMARY:
                continue
            declared = [
                f"@{a}"
                for a in (IDENTITY_PRIMARY_ATTR_SEQUENCE_START, IDENTITY_PRIMARY_ATTR_SEQUENCE_NAME)
                if ident.attr(a) is not None
            ]
            generation = ident.get_meta_attr(IDENTITY_ATTR_GENERATION)
            if not declared:
                continue
            if generation == GENERATION_INCREMENT:
                # The key field's own range bounds the start (Postgres refuses the sequence
                # otherwise, at apply time): 1 to the largest value of a field.int / field.long.
                start = ident.get_meta_attr(IDENTITY_PRIMARY_ATTR_SEQUENCE_START)
                if isinstance(start, int) and not isinstance(start, bool):
                    fields = ident.get_meta_attr(IDENTITY_ATTR_FIELDS)
                    key_name = fields[0] if isinstance(fields, list) and fields else fields
                    key = next((f for f in obj.fields() if f.name == key_name), None)
                    maximum = _SEQUENCE_INT_MAX if key is not None and key.sub_type == FIELD_SUBTYPE_INT else None
                    if start < 1 or (maximum is not None and start > maximum):
                        kind = f" (field.{key.sub_type})" if key is not None else ""
                        upper = f" and at most {maximum}" if maximum is not None else ""
                        errors.append(MetaError(
                            code=ErrorCode.ERR_SEQUENCE_START_OUT_OF_RANGE,
                            message=(
                                f'identity.primary "{obj.name}.{ident.name}" @sequenceStart {start} is out '
                                f'of range for its key "{key_name}"{kind}: it must be at least 1{upper}.'
                            ),
                            envelope=ident.source,
                        ))
                continue
            shown = f'"{generation}"' if isinstance(generation, str) else "not set"
            names = " and ".join(declared)
            errors.append(MetaError(
                code=ErrorCode.ERR_SEQUENCE_WITHOUT_INCREMENT,
                message=(
                    f'identity.primary "{obj.name}.{ident.name}" sets {names}, but its @generation '
                    f'is {shown}; only an @generation "increment" key draws from a sequence. Set '
                    f'@generation "increment", or remove {names}.'
                ),
                envelope=ident.source,
            ))


# @dbCheck: false (db provider) asks a CHECK-generating validator or a field.enum for no
# database CHECK; @constraintName names that CHECK. Together there is nothing to name, so the
# node is refused (ERR_CONSTRAINT_NAME_WITHOUT_CHECK). A cross-field validator is enforced only by
# its CHECK, so @dbCheck: false on one is refused (ERR_CROSS_FIELD_WITHOUT_CHECK), the one error
# such a node gets. Read RESOLVING (ADR-0039), reported on each node that declares either of the
# two itself. Mirrors TS validateDbCheck.
def _validate_db_check(root: MetaData, errors: list[MetaError]) -> None:
    from ..meta.core.field import field_constants as fc
    from ..meta.core.validator import validator_constants as vc

    checked_validators = (
        vc.VALIDATOR_SUBTYPE_NUMERIC,
        vc.VALIDATOR_SUBTYPE_LENGTH,
        vc.VALIDATOR_SUBTYPE_REGEX,
        *vc.CROSS_FIELD_VALIDATOR_SUBTYPES,
    )

    def visit(node: MetaData, owner: str | None) -> None:
        checked = (node.type == TYPE_VALIDATOR and node.sub_type in checked_validators) or (
            node.type == TYPE_FIELD and node.sub_type == fc.FIELD_SUBTYPE_ENUM
        )
        # ADR-0039 sanctioned own: reported where the node declares either attr itself.
        declares = node.attr(vc.VALIDATOR_ATTR_DB_CHECK) is not None or node.attr(vc.VALIDATOR_ATTR_CONSTRAINT_NAME) is not None
        if checked and declares:
            name = node.get_meta_attr(vc.VALIDATOR_ATTR_CONSTRAINT_NAME)
            off = node.get_meta_attr(vc.VALIDATOR_ATTR_DB_CHECK) is False
            prefix = f"{owner}." if owner is not None else ""
            if off and node.type == TYPE_VALIDATOR and node.sub_type in vc.CROSS_FIELD_VALIDATOR_SUBTYPES:
                # A cross-field validator has no app-level enforcement: its CHECK is the rule.
                errors.append(MetaError(
                    code=ErrorCode.ERR_CROSS_FIELD_WITHOUT_CHECK,
                    message=(
                        f'{node.type}.{node.sub_type} "{prefix}{node.name}" sets @dbCheck: false, but this validator '
                        "is enforced only by its CHECK, so the rule would be enforced nowhere. Remove the validator, "
                        "or remove @dbCheck: false."
                    ),
                    envelope=node.source,
                ))
            elif off and isinstance(name, str) and name:
                errors.append(MetaError(
                    code=ErrorCode.ERR_CONSTRAINT_NAME_WITHOUT_CHECK,
                    message=(
                        f'{node.type}.{node.sub_type} "{prefix}{node.name}" sets @dbCheck: false and '
                        f'@constraintName "{name}"; with no CHECK there is nothing for the name to name. '
                        "Remove @constraintName, or remove @dbCheck: false."
                    ),
                    envelope=node.source,
                ))
        nxt = node.name if node.type in (TYPE_OBJECT, TYPE_FIELD) else owner
        for child in node.own_children():
            visit(child, nxt)

    for child in root.own_children():
        visit(child, None)


# @dbDefault (db provider) is a SQL expression, so a blank one says nothing (ERR_BAD_ATTR_VALUE),
# and a field has one starting value, so it and @default together are refused
# (ERR_DEFAULT_AND_DB_DEFAULT). Read RESOLVING (ADR-0039), reported on each field that declares
# either of the two itself. Mirrors TS validateDbDefault.
def _validate_db_default(root: MetaData, errors: list[MetaError]) -> None:
    def visit(node: MetaData, owner: str | None) -> None:
        if node.type == TYPE_FIELD:
            label = f'{node.type}.{node.sub_type} "{f"{owner}." if owner is not None else ""}{node.name}"'
            # ADR-0039 sanctioned own: reported where the node declares either attr itself.
            own = node.attr(FIELD_ATTR_DB_DEFAULT)
            if isinstance(own, str) and not own.strip():
                errors.append(MetaError(
                    code=ErrorCode.ERR_BAD_ATTR_VALUE,
                    message=(
                        f"{label} sets a blank @dbDefault. Write the SQL expression the database works out, "
                        "or remove it."
                    ),
                    envelope=node.source,
                ))
            elif (
                (own is not None or node.attr(FIELD_ATTR_DEFAULT) is not None)
                and node.get_meta_attr(FIELD_ATTR_DB_DEFAULT) is not None
                and node.get_meta_attr(FIELD_ATTR_DEFAULT) is not None
            ):
                errors.append(MetaError(
                    code=ErrorCode.ERR_DEFAULT_AND_DB_DEFAULT,
                    message=(
                        f"{label} sets both @default and @dbDefault, itself or through extends; a field has one "
                        "starting value. Keep @default for a plain value, or @dbDefault for a SQL expression."
                    ),
                    envelope=node.source,
                ))
        nxt = node.name if node.type in (TYPE_OBJECT, TYPE_FIELD) else owner
        for child in node.own_children():
            visit(child, nxt)

    for child in root.own_children():
        visit(child, None)


# Cross-field validators (comparison / requiredWhen / presentIff / atLeastOne / exactlyOne), which
# the database enforces as CHECKs: exactlyOne @fields names two or more fields,
# every field a @condition names a field of the owning entity, a requiredWhen / presentIff
# @equals gating a field.duration an ISO-8601 duration, and a @condition that can
# become a CHECK guard (see _condition_problem) — all ERR_BAD_ATTR_VALUE. Read RESOLVING
# (ADR-0039). Mirrors TS validateCrossFieldValidators.
def _expr_field_refs(node: object, out: set[str]) -> None:
    for n in _expr_nodes(node):
        if isinstance(n.get("field"), str):
            out.add(n["field"])


def _expr_nodes(node: object, out: list[dict[str, Any]] | None = None) -> list[dict[str, Any]]:
    """Every node of an attr.expression tree, root first."""
    out = [] if out is None else out
    if not isinstance(node, dict):
        return out
    out.append(node)
    for key in ("left", "right", "arg", EXPR_CAST, EXPR_CASE_OPERAND, EXPR_CASE_ELSE):
        _expr_nodes(node.get(key), out)
    args = node.get("args")
    if isinstance(args, list):
        for a in args:
            _expr_nodes(a, out)
    arms = node.get(EXPR_CASE)
    if isinstance(arms, list):
        for arm in arms:
            if isinstance(arm, dict):
                _expr_nodes(arm.get(EXPR_CASE_WHEN), out)
                _expr_nodes(arm.get(EXPR_CASE_THEN), out)
    return out


def _own_origin_of(field: MetaData) -> MetaData | None:
    # ADR-0039: own — origin.* never inherits (ADR-0029), so a field's origin is declared on it.
    return next((c for c in field.own_children() if c.type == TYPE_ORIGIN), None)


def _expression_field_refs(node: object) -> list[str]:
    """Every field name an attr.expression tree reads, in tree order (repeats kept)."""
    return [n["field"] for n in _expr_nodes(node) if isinstance(n.get("field"), str)]


def _as_list(raw: object) -> list[object]:
    return [] if raw is None else list(raw) if isinstance(raw, (list, tuple)) else [raw]


def _js_str(value: object) -> str:
    """``String(value)`` as the TS port interpolates it into a message."""
    return value if isinstance(value, str) else _json_literal(value)


def _is_array_field(f: MetaData) -> bool:
    return f.resolved_is_array() if hasattr(f, "resolved_is_array") else False


def _validate_function_origin(
    origin: MetaData, obj: MetaData, field: MetaData, root: MetaData, host_pkg: str, errors: list[MetaError]
) -> None:
    """rc.21 part B (U10) — origin.function: a call of a database function the project owns. Its
    name and schema are plain identifiers (never free SQL); each argument names a scalar field of
    the host (an entity), or of the projection (not an aggregate, not the field itself) or its
    base. Mirrors the TS ``_validateFunctionOrigin``."""
    src = origin.source
    where = f"origin.function on {obj.name}.{field.name}"

    def bad(message: str) -> None:
        errors.append(MetaError(message, ErrorCode.ERR_INVALID_ORIGIN, envelope=src))

    # ADR-0039: own — origin.* never inherits (ADR-0029).
    for attr in (ORIGIN_ATTR_FUNCTION, ORIGIN_ATTR_SCHEMA):
        v = origin.attr(attr)
        if v is not None and (not isinstance(v, str) or not ORIGIN_FUNCTION_IDENTIFIER.match(v)):
            bad(f"{where}: @{attr} {_json_literal(v)} is not a plain identifier ([A-Za-z_][A-Za-z0-9_]*); "
                f"a function is named, never written as SQL.")
    args = _as_list(origin.attr(ORIGIN_ATTR_ARGS))
    # The declared signature. Each parameter and the result is a field subtype (the cast targets);
    # the result is the carrying field's, each argument its parameter's.
    params = _as_list(origin.attr(ORIGIN_ATTR_PARAMS))
    returns = origin.attr(ORIGIN_ATTR_RETURNS)
    for t in [*params, *([] if returns is None else [returns])]:
        if not isinstance(t, str) or t not in EXPR_CAST_TARGETS:
            bad(f"{where}: {_json_literal(t)} is not a parameter or return type; use one of "
                f"{', '.join(EXPR_CAST_TARGETS)}.")
    if isinstance(returns, str) and returns != field.sub_type:
        bad(f"{where}: @returns {returns}, but the field is field.{field.sub_type}; the declared return "
            f"type must be the field's type.")
    if len(params) != len(args):
        bad(f"{where}: @params declares {len(params)} parameter type(s) for {len(args)} argument(s); "
            f"declare one per @args entry.")
    is_projection = obj.sub_type == OBJECT_SUBTYPE_PROJECTION
    base = _derive_base_entity(obj, root, host_pkg, field.name, src, []) if is_projection else obj
    for index, name in enumerate(args):
        own = None
        if isinstance(name, str) and name != field.name:
            own = next((c for c in obj.children() if c.type == TYPE_FIELD and c.name == name), None)
        own_origin = _own_origin_of(own) if own is not None else None
        arg = own
        if arg is None and isinstance(name, str) and base is not None:
            arg = next((c for c in base.children() if c.type == TYPE_FIELD and c.name == name), None)
        if arg is None or name == field.name:
            where_from = "the projection or its base entity" if is_projection else f'"{obj.name}"'
            bad(f'{where}: @args names "{_js_str(name)}", which is not a field of {where_from}.')
        elif own_origin is not None and own_origin.sub_type == ORIGIN_SUBTYPE_AGGREGATE:
            bad(f'{where}: @args names "{_js_str(name)}", an origin.aggregate; a function takes values of '
                f"the row, not of the group.")
        elif arg.sub_type in (FIELD_SUBTYPE_OBJECT, FIELD_SUBTYPE_MAP) or _is_array_field(arg):
            array = " array" if _is_array_field(arg) else ""
            bad(f'{where}: @args names "{_js_str(name)}", a field.{arg.sub_type}{array}; a function '
                f"argument is a scalar.")
        elif index < len(params) and isinstance(params[index], str) and arg.sub_type != params[index]:
            bad(f'{where}: argument {index + 1} "{_js_str(name)}" is a field.{arg.sub_type}, but parameter '
                f"{index + 1} is declared {params[index]}; pass an origin.computed field that casts it "
                f"({{ cast: {{ field: {_js_str(name)} }}, as: {params[index]} }}).")


def _validate_derived_cycles(root: MetaData, errors: list[MetaError]) -> None:
    """rc.21 part B fix round 2 (N3): no derived field depends on itself. A view inlines a derived
    field's dependencies on the same row — an origin.function's @args, an origin.computed
    expression's field refs — so a cycle among them has no SQL and would recurse forever. Refused
    at load, once per cycle, naming the path (ERR_INVALID_ORIGIN). Mirrors the TS
    ``validateDerivedCycles``."""
    for obj in (c for c in root.own_children() if c.type == TYPE_OBJECT):
        # ADR-0039: effective — an inherited field's origin is inlined on the extender's row too.
        fields = [c for c in obj.children() if c.type == TYPE_FIELD]
        by_name = {f.name: f for f in fields}
        origin_of = _own_origin_of

        def deps(f: MetaData, _obj: MetaData = obj, _by_name: dict[str, MetaData] = by_name) -> list[MetaData]:
            origin = origin_of(f)
            names: list[str] = []
            # A function naming itself in @args is refused by _validate_function_origin already. On
            # an entity, a computed expression reading its own name reads itself: a one-node cycle,
            # reported here. On a projection that name is the base entity's field, so it is no cycle.
            self_allowed = False
            if origin is not None and origin.sub_type == ORIGIN_SUBTYPE_FUNCTION:
                names.extend(n for n in _as_list(origin.attr(ORIGIN_ATTR_ARGS)) if isinstance(n, str))
            elif origin is not None and origin.sub_type == ORIGIN_SUBTYPE_COMPUTED:
                self_allowed = _obj.sub_type != OBJECT_SUBTYPE_PROJECTION
                names.extend(n.split(".")[0] for n in _expression_field_refs(origin.attr(ORIGIN_ATTR_EXPR)))
            return [
                d for d in (_by_name.get(n) for n in names)
                if d is not None and (self_allowed or d is not f) and origin_of(d) is not None
            ]

        done: set[int] = set()
        reported: set[str] = set()

        def visit(f: MetaData, path: list[MetaData], _obj: MetaData = obj) -> None:
            at = next((i for i, x in enumerate(path) if x is f), -1)
            if at >= 0:
                cycle = [x.name for x in [*path[at:], f]]
                key = ",".join(sorted(cycle[:-1]))
                if key not in reported:
                    reported.add(key)
                    origin = origin_of(f)
                    errors.append(MetaError(
                        f"{_obj.name}.{f.name}: a derived field depends on itself through "
                        f"{' → '.join(cycle)}; a view inlines each dependency on the same row, so the "
                        f"cycle has no SQL. Break it.",
                        ErrorCode.ERR_INVALID_ORIGIN,
                        envelope=origin.source if origin is not None else f.source))
                return
            if id(f) in done:
                return
            for d in deps(f):
                visit(d, [*path, f])
            done.add(id(f))

        for f in fields:
            if origin_of(f) is not None:
                visit(f, [])


# What a literal compared with a field.duration must be.
_DURATION_LITERAL_FORM = "an ISO-8601 duration (such as PT1H30M; no years or months)"

# Field subtypes whose values a condition compares with a number literal.
_CONDITION_NUMBER_SUBTYPES = frozenset({
    FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT,
    FIELD_SUBTYPE_DECIMAL, FIELD_SUBTYPE_CURRENCY,
})


def _json_literal(value: object) -> str:
    """A literal as JSON.stringify writes it, so the message matches the TS port's."""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _literal_is_kind(value: object, kind: str) -> bool:
    # bool is a subclass of int in Python: a bool literal is not a number, nor a number a bool.
    if kind == "boolean":
        return isinstance(value, bool)
    if kind == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    return isinstance(value, str)


def _condition_problem(condition: object, obj: MetaData) -> str | None:
    """Why a cross-field validator's ``@condition`` cannot become a CHECK guard, or None when
    it can. Its names are already known to be fields. The rule, the same in every port:
      - it types cleanly (the origin.computed inference) and its root is boolean, since a
        CHECK negates it;
      - a literal compared with a field is of that field's kind (a boolean for field.boolean,
        a number for a numeric field, a string otherwise) and, for field.enum, one of its
        @values, for field.duration, an ISO-8601 duration;
      - no comparison has a null literal: ``x = NULL`` is never true, so use isNull / isNotNull.
    Mirrors TS conditionProblem."""
    for n in _expr_nodes(condition):
        if EXPR_CASE in n or EXPR_NOW in n:
            kind = EXPR_CASE if EXPR_CASE in n else EXPR_NOW
            return (
                f"is not a valid expression: a condition takes no '{kind}' node, "
                f"since a CHECK can hold neither a CASE nor the current time."
            )
    # A CHECK holds the condition's SQL, rendered by every port's CHECK emitter, which takes fields,
    # literals, comparisons, null tests, and / or / not and coalesce. The rest of the expression
    # grammar (case, now, cast, the other functions, paths) is for views only.
    view_only = expr_view_only_node(condition)
    if view_only is not None:
        return (
            f"uses {view_only}, which a CHECK condition cannot hold: it takes fields, literals, "
            "comparisons, null tests, and / or / not, and coalesce."
        )
    fields = {f.name: f for f in obj.fields()}
    inferred = infer_expr_type(
        condition, lambda name: fields[name].sub_type if name in fields else None
    )
    if inferred.errors:
        return f"is not a valid expression: {'; '.join(inferred.errors)}."
    if inferred.type != FIELD_SUBTYPE_BOOLEAN:
        return (
            "must be a boolean expression (a comparison, a null test, or and / or / not of "
            f"them), not a field.{inferred.type}."
        )

    for n in _expr_nodes(condition):
        if n.get("left") is None or n.get("right") is None:
            continue
        for side in (n["left"], n["right"]):
            if isinstance(side, dict) and "value" in side and side["value"] is None:
                return "compares with null, which is never true: use isNull or isNotNull."
    return literal_comparison_problem(condition, fields.get)


def literal_comparison_problem(expr: object, field_of: Any) -> str | None:
    """The first literal in *expr* that cannot equal the field it is compared with, or None. A
    literal is compared with a field by a comparison (either side) or as a simple case's ``when``
    against a ``{field}`` operand. The rule, the same in every port and shared by a validator's
    @condition and an origin.computed @expr: the literal is of the field's kind (a boolean for
    field.boolean, a number for a numeric field, a string otherwise), one of its @values for
    field.enum, and an ISO-8601 duration for field.duration. A null literal, and a literal facing
    anything but a field ref, are not checked here. *field_of* maps a name to its field, or None.
    Mirrors TS literalComparisonProblem."""

    def check(lit: object, ref: object) -> str | None:
        if not isinstance(lit, dict) or "value" not in lit or lit["value"] is None:
            return None
        name = ref.get("field") if isinstance(ref, dict) else None
        field = field_of(name) if isinstance(name, str) else None
        if field is None:
            return None
        value = lit["value"]
        sub = field.sub_type
        kind = (
            "boolean" if sub == FIELD_SUBTYPE_BOOLEAN
            else "number" if sub in _CONDITION_NUMBER_SUBTYPES
            else "string"
        )
        if not _literal_is_kind(value, kind):
            return (
                f'compares "{field.name}" (field.{sub}) with {_json_literal(value)}; '
                f"it needs a {kind}."
            )
        members = field.get_meta_attr(FIELD_ATTR_VALUES) if sub == FIELD_SUBTYPE_ENUM else None
        if isinstance(members, list) and str(value) not in [str(m) for m in members]:
            return (
                f'compares "{field.name}" with {_json_literal(value)}, which is not one '
                f"of its @values ({', '.join(str(m) for m in members)})."
            )
        if sub == FIELD_SUBTYPE_DURATION and DURATION_RE.fullmatch(value) is None:
            return (
                f'compares "{field.name}" with {_json_literal(value)}, which is not '
                f"{_DURATION_LITERAL_FORM}."
            )
        return None

    for n in _expr_nodes(expr):
        if n.get("left") is not None and n.get("right") is not None:
            found = check(n["left"], n["right"]) or check(n["right"], n["left"])
            if found is not None:
                return found
        arms = n.get(EXPR_CASE)
        if n.get(EXPR_CASE_OPERAND) is not None and isinstance(arms, list):
            for arm in arms:
                found = check(arm.get(EXPR_CASE_WHEN), n[EXPR_CASE_OPERAND]) if isinstance(arm, dict) else None
                if found is not None:
                    return found
    return None


def condition_message(condition: object, obj: MetaData, label: str) -> str | None:
    """Why a ``@condition`` (the attr.expression grammar) over *obj*'s own fields is refused, or
    None when it is legal. *label* opens the message. One rule for a cross-field validator's
    condition and a transition's guard (ADR-0066): every named field is a field of *obj*, and the
    expression passes :func:`_condition_problem`. Mirrors TS ``conditionMessage``."""
    field_names = {f.name for f in obj.fields()}
    refs: set[str] = set()
    _expr_field_refs(condition, refs)
    unknown = sorted(refs - field_names)
    if unknown:
        names = ", ".join(f'"{u}"' for u in unknown)
        verb = "is not a field" if len(unknown) == 1 else "are not fields"
        return f'{label} names {names}, which {verb} of "{obj.name}".'
    problem = _condition_problem(condition, obj)
    return None if problem is None else f"{label} {problem}"


def _validate_cross_field_validators(root: MetaData, errors: list[MetaError], strict: bool = False) -> None:
    """Cross-field validator rules. *strict*: a strict load already refuses an atLeastOne ``@max``
    as an unregistered attr, so that check runs only on the default load (one error per node)."""
    from ..meta.core.validator import validator_constants as vc

    for obj in root.children():
        if obj.type != TYPE_OBJECT:
            continue
        for v in obj.own_children():
            if v.type != TYPE_VALIDATOR or v.sub_type not in vc.CROSS_FIELD_VALIDATOR_SUBTYPES:
                continue
            # validator.atLeastOne takes no @max: "exactly one of these fields" is
            # validator.exactlyOne. A strict load already refuses the unregistered attr; this
            # refuses it under the default load too, where it would be kept and ignored.
            # ADR-0039: own — checked on the validator that declares it.
            if (
                not strict
                and v.sub_type == vc.VALIDATOR_SUBTYPE_AT_LEAST_ONE
                and vc.VALIDATOR_ATTR_MAX in v.own_attrs()
            ):
                errors.append(MetaError(
                    code=ErrorCode.ERR_UNKNOWN_ATTR,
                    message=(
                        f'validator.atLeastOne "{obj.name}.{v.name}" carries @max, which atLeastOne does '
                        'not take. For "exactly one of these fields", declare validator.exactlyOne instead; '
                        'for "at least one", remove @max.'
                    ),
                    envelope=v.source,
                ))
                continue
            if v.sub_type == vc.VALIDATOR_SUBTYPE_EXACTLY_ONE:
                fields = v.get_meta_attr(vc.VALIDATOR_ATTR_FIELDS)
                count = len(fields) if isinstance(fields, list) else (0 if fields is None else 1)
                if count < 2:
                    plural = "" if count == 1 else "s"
                    errors.append(MetaError(
                        code=ErrorCode.ERR_BAD_ATTR_VALUE,
                        message=(
                            f'validator.exactlyOne "{obj.name}.{v.name}" @fields names {count} '
                            f"field{plural}; it needs two or more. For one field, make that field required."
                        ),
                        envelope=v.source,
                    ))
                    continue
            if v.sub_type in (vc.VALIDATOR_SUBTYPE_REQUIRED_WHEN, vc.VALIDATOR_SUBTYPE_PRESENT_IFF):
                when_name = v.get_meta_attr(vc.VALIDATOR_ATTR_WHEN)
                when = next((f for f in obj.fields() if f.name == when_name), None)
                equals = v.get_meta_attr(vc.VALIDATOR_ATTR_EQUALS)
                if when is not None and when.sub_type == FIELD_SUBTYPE_DURATION and not (
                    isinstance(equals, str) and DURATION_RE.fullmatch(equals)
                ):
                    errors.append(MetaError(
                        code=ErrorCode.ERR_BAD_ATTR_VALUE,
                        message=(
                            f'validator.{v.sub_type} "{obj.name}.{v.name}" @equals {_json_literal(equals)} '
                            f'gates field.duration "{when.name}"; it needs {_DURATION_LITERAL_FORM}.'
                        ),
                        envelope=v.source,
                    ))
                    continue
            condition = v.get_meta_attr(vc.VALIDATOR_ATTR_CONDITION)
            if condition is None:
                continue
            message = condition_message(
                condition, obj, f'validator.{v.sub_type} "{obj.name}.{v.name}" @condition'
            )
            if message is not None:
                errors.append(MetaError(code=ErrorCode.ERR_BAD_ATTR_VALUE, message=message, envelope=v.source))


# field.enum @maxLength — the column length of a string-stored enum:
#   1. every member of @values fits in it (ERR_ENUM_VALUE_EXCEEDS_MAX_LENGTH), the longest
#      offender named;
#   2. it is refused beside @intValueMap (ERR_ENUM_MAX_LENGTH_WITH_INT_VALUE_MAP).
# Read RESOLVING (ADR-0039), reported on the node that DECLARES one of the three, so an enum
# that only inherits them is not reported twice. Mirrors TS validateEnumMaxLength.
def _validate_enum_max_length(root: MetaData, errors: list[MetaError]) -> None:
    for node in _walk(root):
        if node.type != TYPE_FIELD or node.sub_type != FIELD_SUBTYPE_ENUM:
            continue
        declares = any(
            node.attr(a) is not None
            for a in (FIELD_ATTR_MAX_LENGTH, FIELD_ATTR_VALUES, FIELD_ATTR_INT_VALUE_MAP)
        )
        max_length = node.get_meta_attr(FIELD_ATTR_MAX_LENGTH)  # ADR-0039 resolving
        if not declares or not isinstance(max_length, int) or isinstance(max_length, bool):
            continue
        owner = node.parent
        label = f"{owner.name}.{node.name}" if owner is not None and owner.type == TYPE_OBJECT else node.name
        if node.get_meta_attr(FIELD_ATTR_INT_VALUE_MAP) is not None:
            errors.append(MetaError(
                code=ErrorCode.ERR_ENUM_MAX_LENGTH_WITH_INT_VALUE_MAP,
                message=(
                    f'field.enum "{label}" sets @maxLength {max_length} and @intValueMap; an '
                    f"@intValueMap enum is stored as an integer, so a column length does not "
                    f"apply. Remove @maxLength."
                ),
                envelope=node.source,
            ))
            continue
        values = node.get_meta_attr(FIELD_ATTR_VALUES)
        too_long = sorted(
            (v for v in (values if isinstance(values, list) else []) if isinstance(v, str) and len(v) > max_length),
            key=len,
            reverse=True,
        )
        if too_long:
            errors.append(MetaError(
                code=ErrorCode.ERR_ENUM_VALUE_EXCEEDS_MAX_LENGTH,
                message=(
                    f'field.enum "{label}" @maxLength {max_length} is shorter than its member '
                    f'"{too_long[0]}" ({len(too_long[0])} characters). Raise @maxLength to at '
                    f"least {len(too_long[0])}, or shorten the member."
                ),
                envelope=node.source,
            ))


def _validate_field_object_storage(root: MetaData, errors: list[MetaError]) -> None:
    for node in _walk(root):
        if node.type != TYPE_FIELD or node.sub_type != FIELD_SUBTYPE_OBJECT:
            continue
        # ADR-0039 resolving: a concrete field.object may inherit @objectRef from an
        # abstract parent field via extends — read the effective value, not own-only,
        # or a valid inherited target falsely trips ERR_OBJECT_FIELD_WITHOUT_OBJECT_REF.
        object_ref = node.get_meta_attr(FIELD_ATTR_OBJECT_REF)
        if not (isinstance(object_ref, str) and object_ref):
            errors.append(MetaError(
                code=ErrorCode.ERR_OBJECT_FIELD_WITHOUT_OBJECT_REF,
                message=(
                    f"field.object '{node.name}' has no @objectRef — a field.object "
                    f"models a typed nested value and requires one. Take the first of "
                    f"these that fits: a known key set → declare an object.value and point "
                    f"@objectRef at it; dynamic keys over a known value type → field.map "
                    f"with @objectRef (a value object) or @valueType (a scalar); a "
                    f"genuinely open bag no reader pins a key in → @dbColumnType: jsonb "
                    f"on a field.string."
                ),
                envelope=node.source,
            ))
            continue
        storage = node.get_meta_attr(FIELD_ATTR_STORAGE)  # ADR-0039 resolving
        # @flattenedColumnPrefix names the columns a flattened value object adds to the
        # owning table; under any other storage it would change nothing, so it is refused
        # rather than silently ignored.
        # Only a field an object owns is checked (as TS and C# do): a root-level abstract
        # field.object is a template, and the concrete field that extends it — resolving
        # both the prefix and @storage — is the one checked.
        owner = node.parent
        if (
            owner is not None
            and owner.type == TYPE_OBJECT
            and node.get_meta_attr(FIELD_ATTR_FLATTENED_COLUMN_PREFIX) is not None
            and storage != STORAGE_FLATTENED
        ):
            storage_text = "not set (jsonb)" if storage is None else f'"{storage}"'
            errors.append(MetaError(
                code=ErrorCode.ERR_FLATTENED_COLUMN_PREFIX_WITHOUT_FLATTENED_STORAGE,
                message=(
                    f'field.object "{owner.name}.{node.name}" sets @flattenedColumnPrefix, but its @storage '
                    f"is {storage_text}; only a @storage \"flattened\" value object puts its "
                    f"members' columns in the owning table. Set @storage \"flattened\", or "
                    f"remove @flattenedColumnPrefix."
                ),
                envelope=node.source,
            ))
        if storage is None:
            continue
        if storage == STORAGE_FLATTENED and node.resolved_is_array():  # ADR-0039 resolving isArray
            errors.append(MetaError(
                code=ErrorCode.ERR_STORAGE_FLATTENED_ARRAY,
                message=(
                    f"field.object '{node.name}' @storage=\"flattened\" cannot be combined "
                    f"with isArray=true (use @storage=\"jsonb\" for owned-array storage)"
                ),
                envelope=node.source,
            ))


# ---------------------------------------------------------------------------
# Pass: field.map value-type validation
#
# A field.map is an open-keyed map (dict[str, V] / Record<string,V>) stored in a
# single jsonb column. Keys are always strings. The value type is set by EXACTLY
# ONE of @valueType (a scalar value subtype) or @objectRef (a value-object). This
# pass enforces that exactly-one-of rule and that @valueType (when set) names a
# known scalar subtype. Cross-port parity: TS validateFieldMap, Java
# validateFieldMap, C# ValidateFieldMap.
# ---------------------------------------------------------------------------

# Scalar value subtypes legal as a field.map @valueType (mirrors the TS
# _MAP_SCALAR_VALUE_SUBTYPES set).
_MAP_SCALAR_VALUE_SUBTYPES = frozenset({
    FIELD_SUBTYPE_STRING,
    FIELD_SUBTYPE_INT,
    FIELD_SUBTYPE_LONG,
    FIELD_SUBTYPE_DOUBLE,
    FIELD_SUBTYPE_FLOAT,
    FIELD_SUBTYPE_DECIMAL,
    FIELD_SUBTYPE_BOOLEAN,
    FIELD_SUBTYPE_DATE,
    FIELD_SUBTYPE_TIME,
    FIELD_SUBTYPE_TIMESTAMP,
    FIELD_SUBTYPE_UUID,
})


def _validate_field_map(root: MetaData, errors: list[MetaError]) -> None:
    # ADR-0039: iterate EFFECTIVE members (children()) so an object inheriting a
    # field.map through extends is still validated; and read @valueType/@objectRef
    # via the resolving get_meta_attr (they may be inherited from an abstract parent).
    for obj in (c for c in root.children() if c.type == TYPE_OBJECT):
        for field in (c for c in obj.children() if c.type == TYPE_FIELD):
            if field.sub_type != FIELD_SUBTYPE_MAP:
                continue

            value_type = field.get_meta_attr(FIELD_ATTR_VALUE_TYPE)
            has_value_type = isinstance(value_type, str) and bool(value_type)
            object_ref = field.get_meta_attr(FIELD_ATTR_OBJECT_REF)
            has_object_ref = isinstance(object_ref, str) and bool(object_ref)

            if has_value_type == has_object_ref:
                which = "both are set" if has_value_type else "neither is set"
                errors.append(MetaError(
                    code=ErrorCode.ERR_BAD_ATTR_VALUE,
                    message=(
                        f'field.map "{obj.name}.{field.name}" must set exactly one of '
                        f"@valueType (a scalar value subtype) or @objectRef (a "
                        f"value-object); {which}"
                    ),
                    envelope=field.source,
                ))
                continue

            if has_value_type and value_type not in _MAP_SCALAR_VALUE_SUBTYPES:
                errors.append(MetaError(
                    code=ErrorCode.ERR_BAD_ATTR_VALUE,
                    message=(
                        f'field.map "{obj.name}.{field.name}" has @valueType '
                        f'"{value_type}" which is not a scalar value subtype '
                        f"(string/int/long/double/float/decimal/boolean/date/time/"
                        f"timestamp/uuid). For a value-object-valued map use @objectRef "
                        f"instead."
                    ),
                    envelope=field.source,
                ))


# ---------------------------------------------------------------------------
# Pass: template.* validation (FR-004)
# ---------------------------------------------------------------------------
# Four cross-port rules:
#   R1 — template.prompt requires @payloadRef     → ERR_MISSING_REQUIRED_ATTR
#   R2 — @payloadRef resolves to a root-level object.value or sourceless
#        object.projection (#210) → ERR_INVALID_TEMPLATE
#   R3 — @requiredSlots entries are fields on the payload → ERR_INVALID_TEMPLATE
#   R4 — @format (if set) is in the closed enum set → ERR_BAD_ATTR_VALUE
#        (handled by AttrSchema.allowed_values already; included for parity).


def _is_legal_payload_target(obj: MetaData) -> bool:
    """#210 — a template-level payload target (@payloadRef / @responseRef) is an
    object.value OR a SOURCELESS object.projection. "Sourceless" is the #248
    persistability contract: no declared/inherited ``source.rdb`` child (a concrete
    projection cannot inherit one — ERR_PROJECTION_INHERITED_SOURCE — so for a
    concrete projection this is simply "no own source"). Mirrors the TS
    ``_isLegalPayloadTarget``."""
    if obj.sub_type == OBJECT_SUBTYPE_VALUE:
        return True
    if obj.sub_type != OBJECT_SUBTYPE_PROJECTION:
        return False
    # ADR-0039: resolving — a source.rdb anywhere in the extends chain binds the
    # projection to a backing store, which disqualifies it as a payload shape.
    return not any(isinstance(c, MetaSource) and c.is_rdb() for c in obj.children())


def _check_nested_payload_refs_value_only(
    payload: MetaData,
    root: MetaData,
    errors: list[MetaError],
    visited: set[int],
) -> None:
    """#210 (carried forward from the #219/ADR-0044 adjudication) — NESTED
    payload targets stay value-only: every ``field.object @objectRef`` reachable
    from a template-level payload target must resolve to an object.value. The
    template-level widen (sourceless projections) deliberately does NOT extend
    to nested targets. Dangling refs are NOT reported here — the registry-derived
    @objectRef resolution check already owns that failure. Mirrors the TS
    ``_checkNestedPayloadRefsValueOnly``. ``visited`` is shared across the WHOLE
    pass (all templates), so a bad nested target reachable from two templates
    reports ONCE — matching Java's throw-on-first single-error behavior."""
    if id(payload) in visited:
        return
    visited.add(id(payload))
    # ADR-0039: resolving — a payload shape may inherit fields via extends.
    for field in (c for c in payload.children() if c.type == TYPE_FIELD):
        if field.sub_type != FIELD_SUBTYPE_OBJECT:
            continue
        # ADR-0039: resolving — @objectRef may be inherited via extends.
        ref = field.get_meta_attr(FIELD_ATTR_OBJECT_REF)
        if not isinstance(ref, str) or not ref:
            continue
        # ADR-0042: a bare ref resolves in the DECLARING owner's package (an
        # inherited field resolves in the package that declared it).
        owner = getattr(field, "parent", None) or payload
        owner_pkg = referrer_package_of(owner)
        target = resolve_object_ref(root, ref, owner_pkg)
        if target is None:
            continue  # dangling — reported by the @objectRef resolution check
        if target.sub_type != OBJECT_SUBTYPE_VALUE:
            errors.append(MetaError(
                code=ErrorCode.ERR_SUBTYPE_RULE_VIOLATION,
                message=(
                    f"payload '{payload.fqn()}' field '{field.name}' @objectRef "
                    f"'{ref}' resolves to {TYPE_OBJECT}.{target.sub_type} — a nested "
                    f"payload target must be an object.value (template-level refs may "
                    f"also target a sourceless object.projection, nested refs may not) "
                    f"(#210, ADR-0028, ADR-0044)"
                ),
                envelope=field.source,
            ))
            continue
        _check_nested_payload_refs_value_only(target, root, errors, visited)


def _validate_templates(root: MetaData, errors: list[MetaError]) -> None:
    # ADR-0039: resolving is the default THROUGHOUT this pass. A template CAN
    # extends (unlike origin.*), so every `tpl.get_meta_attr(TEMPLATE_ATTR_*)` reads
    # the EFFECTIVE (own + inherited via extends) value — @payloadRef/@textRef/@kind/
    # @subjectRef/@htmlBodyRef/@requiredSlots/@responseRef and the subtype-only-attr
    # checks. Mirrors the TS validateTemplatePayloadRefs, which reads every ref
    # resolving via `tmpl.attr` (validation-passes.ts:169-253). Root has no super, so
    # the root scans below are children()==own_children() but resolving is the default.
    #
    # ADR-0042 (was FR-032): @payloadRef resolves package-local — the template's
    # own package first, else a root-level object.value; an FQN resolves exactly.
    # No bare-name-anywhere fallback that would bind a same-named VO in another
    # package. Shares the single resolve_object_ref matcher.
    #
    # #210 — one visited set for the whole pass: a payload shared by N templates
    # is walked (and any bad nested target reported) exactly once.
    nested_visited: set[int] = set()
    for tpl in root.children():
        if tpl.type != TYPE_TEMPLATE:
            continue
        referrer_pkg = referrer_package_of(tpl)
        is_prompt = tpl.sub_type == tc.TEMPLATE_SUBTYPE_PROMPT
        # ADR-0039: resolving — a template may inherit @payloadRef via extends.
        payload_ref = tpl.get_meta_attr(tc.TEMPLATE_ATTR_PAYLOAD_REF)
        has_payload_ref = isinstance(payload_ref, str) and payload_ref

        # --- subtype-specific attr on the wrong subtype ---
        # e.g. @maxTokens (prompt-only) on a template.output, or @kind
        # (output-only) on a template.prompt. Since ADR-0052 that also catches
        # @promptStyle / @responseFormat left behind on a template.output, which is
        # exactly the stale declaration the migration has to surface.
        # ADR-0039: resolving — a subtype-only attr may be inherited via extends, so
        # read the effective value.
        for attr_name, allowed_subs in _TEMPLATE_SUBTYPE_ONLY_ATTRS.items():
            if tpl.get_meta_attr(attr_name) is not None and tpl.sub_type not in allowed_subs:
                valid_on = " / ".join(f"template.{s}" for s in sorted(allowed_subs))
                errors.append(MetaError(
                    code=ErrorCode.ERR_INVALID_TEMPLATE,
                    message=(
                        f'template.{tpl.sub_type} "{tpl.name}" carries @{attr_name}, '
                        f"which is only valid on {valid_on}"
                    ),
                    envelope=tpl.source,
                ))

        # --- @kind / textRef / email part-ref cross-field rules ---
        # template.output is either a document (@kind absent/"document" -> @textRef
        # required) or an email (@kind="email" -> @subjectRef + @htmlBodyRef required,
        # @textRef unused). template.prompt always requires @textRef. Closed-enum
        # membership of @kind is enforced by allowed_values (ERR_BAD_ATTR_VALUE);
        # here we enforce only conditional ref presence. Mirrors TS/Java.
        if tpl.sub_type == tc.TEMPLATE_SUBTYPE_OUTPUT:
            # ADR-0039: resolving — a template may inherit @kind/@subjectRef/
            # @htmlBodyRef/@textRef via extends.
            if tpl.get_meta_attr(tc.TEMPLATE_ATTR_KIND) == tc.TEMPLATE_KIND_EMAIL:
                if not isinstance(tpl.get_meta_attr(tc.TEMPLATE_ATTR_SUBJECT_REF), str):
                    errors.append(MetaError(
                        code=ErrorCode.ERR_INVALID_TEMPLATE,
                        message=f'template "{tpl.name}" @kind "email" requires @subjectRef',
                        envelope=tpl.source,
                    ))
                if not isinstance(tpl.get_meta_attr(tc.TEMPLATE_ATTR_HTML_BODY_REF), str):
                    errors.append(MetaError(
                        code=ErrorCode.ERR_INVALID_TEMPLATE,
                        message=f'template "{tpl.name}" @kind "email" requires @htmlBodyRef',
                        envelope=tpl.source,
                    ))
            else:
                # @kind absent or "document" -> require @textRef so a document is
                # never bodyless. (An out-of-enum @kind is flagged separately by
                # the allowed_values schema check.)
                if not isinstance(tpl.get_meta_attr(tc.TEMPLATE_ATTR_TEXT_REF), str):
                    errors.append(MetaError(
                        code=ErrorCode.ERR_INVALID_TEMPLATE,
                        message=f'template "{tpl.name}" @kind "document" requires @textRef',
                        envelope=tpl.source,
                    ))
        elif is_prompt:
            # template.prompt always carries a renderable body via @textRef.
            # ADR-0039: resolving — @textRef may be inherited via extends.
            if not isinstance(tpl.get_meta_attr(tc.TEMPLATE_ATTR_TEXT_REF), str):
                errors.append(MetaError(
                    code=ErrorCode.ERR_INVALID_TEMPLATE,
                    message=f'template "{tpl.name}" requires @textRef',
                    envelope=tpl.source,
                ))

        # @payloadRef required-ness is enforced by the generic required-attr schema
        # check (Check 1) — payloadRef is declared required on the concrete template
        # subtypes. No separate manual emit here (matches TS). If absent, the
        # reference-resolution checks below simply skip.
        if not has_payload_ref:
            continue

        # R2 — @payloadRef must resolve to a root-level object.value or
        # sourceless object.projection (#210 — a SOURCED projection stays illegal).
        # FR5d — @payloadRef is a reference; emit format=resolved with
        # referrer=template FQN, target=the unresolved payloadRef string.
        payload = resolve_object_ref(root, payload_ref, referrer_pkg)
        if payload is None or not _is_legal_payload_target(payload):
            errors.append(MetaError(
                code=ErrorCode.ERR_INVALID_TEMPLATE,
                message=(
                    f"template '{tpl.name}' @payloadRef '{payload_ref}' "
                    f"does not resolve to an object.value or sourceless "
                    f"object.projection at root"
                ),
                envelope=resolved_source(tpl.source, tpl.fqn(), payload_ref),
            ))
            continue

        # #210 — nested payload targets stay value-only (see the helper's doctrine).
        _check_nested_payload_refs_value_only(payload, root, errors, nested_visited)

        # A prompt sends its payload to an LLM: no field of it may be, or be copied from, a credential.
        if is_prompt:
            for path, credential in credentials_reached_by(payload, root):
                errors.append(MetaError(
                    code=ErrorCode.ERR_PROMPT_PAYLOAD_CREDENTIAL,
                    message=(
                        f'template "{tpl.name}" @payloadRef "{payload_ref}" reaches the credential field '
                        f'"{credential}" at "{path}": a secret field cannot be sent to an LLM in a declared '
                        f'prompt. Take "{path}" out of the payload.'
                    ),
                    envelope=resolved_source(tpl.source, tpl.fqn(), f"{payload_ref}.{path}"),
                ))

        # ADR-0052 — @responseRef obeys the SAME target rule as @payloadRef. It had no check at
        # all in this port while TypeScript validated it, so a @responseRef naming an
        # object.entity loaded clean here and failed there — and, once ADR-0052 made the inbound
        # codegen tier key on it, that ref reached a generator whose parser binds a record the
        # payload tier would not emit. Codegen also fails closed now, but a mistake this cheap to
        # make belongs at the loader, where every port sees it.
        # ADR-0039: resolving — a template may inherit @responseRef via extends.
        response_ref = tpl.get_meta_attr(tc.TEMPLATE_ATTR_RESPONSE_REF)
        if isinstance(response_ref, str) and response_ref:
            response_vo = resolve_object_ref(root, response_ref, referrer_pkg)
            if response_vo is None or not _is_legal_payload_target(response_vo):
                errors.append(MetaError(
                    code=ErrorCode.ERR_INVALID_TEMPLATE,
                    message=(
                        f"template '{tpl.name}' @responseRef '{response_ref}' "
                        f"does not resolve to an object.value or sourceless "
                        f"object.projection at root"
                    ),
                    envelope=resolved_source(tpl.source, tpl.fqn(), response_ref),
                ))
            else:
                # #210 — the response closure's nested targets stay value-only too.
                _check_nested_payload_refs_value_only(response_vo, root, errors, nested_visited)

        # R3 — required-slots membership
        if is_prompt:
            # ADR-0039: resolving — a template may inherit @requiredSlots via extends.
            slots_raw = tpl.get_meta_attr(tc.TEMPLATE_ATTR_REQUIRED_SLOTS)
            slots = _parse_string_list(slots_raw)
            if slots:
                # ADR-0039: resolving — the payload VO's EFFECTIVE fields (own +
                # inherited via extends) are the valid slot targets; mirrors the TS
                # `payload.children()` (a payload VO may extends for shape).
                payload_fields = {f.name for f in payload.children() if f.type == TYPE_FIELD}
                for slot in slots:
                    if slot not in payload_fields:
                        # FR5d — @requiredSlots is a field-on-payload reference;
                        # emit format=resolved with target=`payloadRef.slot`
                        # (the dotted ref that did not resolve to a payload
                        # field). Mirrors TS validation-passes.ts L122-137.
                        errors.append(MetaError(
                            code=ErrorCode.ERR_INVALID_TEMPLATE,
                            message=(
                                f"template.prompt '{tpl.name}' @requiredSlots includes '{slot}' "
                                f"which is not a field on payload '{payload_ref}'"
                            ),
                            envelope=resolved_source(
                                tpl.source, tpl.fqn(), f"{payload_ref}.{slot}",
                            ),
                        ))


def _parse_string_list(raw: object) -> tuple[str, ...]:
    if raw is None:
        return ()
    if isinstance(raw, str):
        return tuple(s.strip() for s in raw.split(",") if s.strip())
    if isinstance(raw, (list, tuple)):
        return tuple(str(x) for x in raw)
    return ()


# ---------------------------------------------------------------------------
# Pass: index-key resolution for index.lookup AND identity.secondary (#342)
#
# The key is @fields XOR @expr. @expr has always been registered as "used
# INSTEAD of @fields" and migrate-ts has always keyed off it
# (`columns: expr ? [] : cols`), but the loader required @fields
# unconditionally — so an expression index could not be declared, and the one
# spelling that DID load (@fields AND @expr) had its @fields silently discarded
# downstream. Declaring both is now refused rather than half-honored, which is
# the silent-wrong-output the sealed strict registry exists to prevent.
#
# identity.secondary is included because per ADR-0040 uniqueness lives in the
# TYPE — identity.secondary IS a unique index and keys itself identically,
# carrying @expr from the same db provider.
#
# ADR-0039: children() / MetaIndex.fields() — never own* — so a field inherited
# via extends still resolves correctly.
# ---------------------------------------------------------------------------

def _validate_index_lookup_fields(root: MetaData, errors: list[MetaError]) -> None:
    from ..meta.core.index.meta_index import MetaIndex
    for obj in (c for c in root.children() if c.type == TYPE_OBJECT):
        # Effective (resolved) field names — includes inherited fields via extends.
        effective_field_names = {
            f.name for f in obj.children() if f.type == TYPE_FIELD
        }
        for node in obj.children():
            is_lookup = node.type == TYPE_INDEX and node.sub_type == INDEX_SUBTYPE_LOOKUP
            is_secondary = (
                node.type == TYPE_IDENTITY
                and node.sub_type == IDENTITY_SUBTYPE_SECONDARY
            )
            if not (is_lookup or is_secondary):
                continue
            label = f"{node.type}.{node.sub_type}"
            # PRESENCE vs CONTENT are two different questions, and conflating them is
            # a bug in both directions. The CONTRADICTION check needs PRESENCE — an
            # explicit `@fields: []` beside @expr is still a declaration of both, and
            # keying it on non-emptiness let that spelling load clean while
            # `@fields: ["x"]` + @expr was refused. The KEY-RESOLUTION check needs
            # normalized CONTENT, which folds absent/scalar/empty together — the
            # normalization is the fix for one and the obstacle for the other, so the
            # two questions are asked separately. attrs() is the RESOLVING accessor in
            # Python (attr() is own-only — ADR-0039).
            attrs = node.attrs()
            has_fields_attr = IDENTITY_ATTR_FIELDS in attrs
            if isinstance(node, MetaIndex):
                fields = node.fields()
            else:
                raw = attrs.get(IDENTITY_ATTR_FIELDS)
                fields = list(raw) if isinstance(raw, (list, tuple)) else []
            expr = attrs.get(IDENTITY_ATTR_EXPR)
            has_expr = isinstance(expr, str) and expr.strip() != ""

            # Rule 1a: exactly one of @fields / @expr may be DECLARED.
            if has_fields_attr and has_expr:
                errors.append(MetaError(
                    code=ErrorCode.ERR_INVALID_INDEX,
                    message=(
                        f'{label} "{node.name}" on "{obj.name}" declares BOTH '
                        f"@{INDEX_ATTR_FIELDS} and @{IDENTITY_ATTR_EXPR}; they are the "
                        f"two mutually exclusive ways to key an index. "
                        f"@{IDENTITY_ATTR_EXPR} is used INSTEAD of @{INDEX_ATTR_FIELDS} "
                        f"— drop one. (Declaring both previously loaded but silently "
                        f"discarded @{INDEX_ATTR_FIELDS}.)"
                    ),
                    envelope=node.source,
                ))
                continue

            # Rule 1b: whichever is declared must actually supply a key.
            # envelope=node.source — FR5a/ADR-0009 provenance. TS, Java and C# have
            # always attached it here; Python did not, so these errors arrived with an
            # empty envelope. The cross-port corpus asserts envelope SHAPE, which is
            # what surfaced it.
            if len(fields) == 0 and not has_expr:
                errors.append(MetaError(
                    code=ErrorCode.ERR_INVALID_INDEX,
                    message=(
                        f'{label} "{node.name}" on "{obj.name}" declares no key: '
                        f"it must have @{INDEX_ATTR_FIELDS} (one or more columns) "
                        f"or @{IDENTITY_ATTR_EXPR} (a key expression)"
                    ),
                    envelope=node.source,
                ))
                continue

            # Rule 2: every named field must resolve. An @expr index has no
            # @fields to resolve — @expr is raw SQL, deliberately not parsed here.
            for field_name in fields:
                if field_name not in effective_field_names:
                    errors.append(MetaError(
                        code=ErrorCode.ERR_INVALID_INDEX,
                        message=(
                            f'{label} "{node.name}" on "{obj.name}" references '
                            f'field "{field_name}" which does not exist on "{obj.name}". '
                            f"Available fields: "
                            f"{', '.join(sorted(effective_field_names)) or '(none)'}"
                        ),
                        envelope=node.source,
                    ))


# ---------------------------------------------------------------------------
# FR-039 -- a retired requirement's link vocabulary
#
# Two rules, and the first is the structural point of the FR.
#
#   1. `@status: retired` may NOT carry `@implementedBy`. Not exempt from the
#      dangling-reference check -- REFUSED. 0.24.0 removed the previous retired
#      vocabulary because `verify` was SILENT on dangling refs for it, hiding 29
#      unresolvable references across 14 entries in one estate while reporting
#      zero. Forbidding the attribute makes the bug class UNREACHABLE instead: a
#      retired capability has no implementation by definition.
#   2. `@supersededBy` is legal ONLY on `retired`. Resolution of the reference is
#      `verify`'s job; the loader owns the shape.
#
# The requirement gate runs in every port's `verify` since ADR-0057 (when this rule
# was written it ran only in the TS CLI), yet the rule stays in the loader: a shape
# the loader refuses is unreachable in every port and in every program that loads
# the model, whether or not anyone runs `verify`.
#
# ADR-0039: attrs() is the RESOLVING accessor in Python (attr() is own-only), so a
# requirement inheriting its status through `extends` is judged on its EFFECTIVE one.
# ---------------------------------------------------------------------------


def _has_explicit_column(field: MetaData) -> bool:
    from ..meta.core.field import field_constants as fc
    col = field.get_meta_attr(fc.FIELD_ATTR_COLUMN)
    return isinstance(col, str) and col != ""


class _PhysicalColumn(NamedTuple):
    """One physical column a field contributes to its object's table."""

    column: str
    #: ``street``, or ``shipTo.street`` for a member of a flattened value object.
    label: str
    #: The field that names it: the field itself, or the flattened value object's member.
    named: MetaData
    #: Set for a flattened member: the embedding field.object.
    embedding: MetaData | None = None


def _physical_columns_of(field: MetaData) -> list[_PhysicalColumn]:
    from ..naming import resolve_column_name, resolve_flattened_column_name
    # ADR-0039: resolving -- @storage and @objectRef may be inherited via extends.
    if field.sub_type == FIELD_SUBTYPE_OBJECT and field.get_meta_attr(FIELD_ATTR_STORAGE) == STORAGE_FLATTENED:
        target = bound_ref_target(field, FIELD_ATTR_OBJECT_REF)
        if not isinstance(target, MetaObject):
            return []
        # Every member, as migrate's flattenObjectField expands it.
        return [
            _PhysicalColumn(
                resolve_flattened_column_name(field, member),
                f"{field.name}.{member.name}",
                member,
                field,
            )
            for member in target.fields()
        ]
    return [_PhysicalColumn(resolve_column_name(field), field.name, field)]


def _collision_hint(a: _PhysicalColumn, b: _PhysicalColumn) -> str:
    if a.embedding is not None or b.embedding is not None:
        return "Give one flattened field a different @flattenedColumnPrefix, or rename one field."
    if _has_explicit_column(a.named) and _has_explicit_column(b.named):
        return "Rename one field, or point one @column at a different column."
    return "Rename one field, or give one an explicit @column so the two columns differ."


def _validate_column_name_collisions(root: MetaData, errors: list[MetaError]) -> None:
    """ERR_COLUMN_NAME_COLLISION: two fields of one stored object resolving to the SAME
    physical column (``userId`` + ``userID`` both snake_case to ``user_id``, or two
    fields sharing an explicit ``@column``).

    Only the RESOLVED name is compared, through :func:`resolve_column_name`, so an
    explicit ``@column``, an inherited field and the project's column strategy are
    honoured. Scope: a concrete object declaring at least one source (a source-less
    object generates nothing); derived fields are skipped. A ``field.object @storage
    "flattened"`` has no column of its own: each member of its value object is a column,
    named by :func:`resolve_flattened_column_name` exactly as migrate creates it. Any
    other ``field.object`` is one column under its own resolved name.
    ADR-0039: effective children (inherited fields count).

    Only relational (``source.rdb``) sources count: a document or search source has no
    columns, so an object with none is not checked.

    Exempt: an object whose every relational source is read-only and at least one is a
    ``source.rdb @kind: view`` with an ``@sql`` body. The author's SQL defines that view's
    columns and the fields only READ them, so two fields on one column create no duplicate
    column and nothing can be written. A derived view (no ``@sql``) emits a select list
    from its fields, and an object with a writable source has a real table whose columns
    MetaObjects creates; both stay checked.
    """
    from ..meta.core.field.meta_field import MetaField
    for obj in (c for c in root.children() if c.type == TYPE_OBJECT):
        if obj.is_abstract:
            continue
        sources = [c for c in obj.children() if isinstance(c, MetaSource) and c.sub_type == SOURCE_SUBTYPE_RDB]
        if not sources:
            continue
        if all(s.is_read_only() for s in sources) and any(
            s.effective_kind() == SOURCE_KIND_VIEW and s.sql_body() is not None
            for s in sources
        ):
            continue
        seen: dict[str, _PhysicalColumn] = {}
        for field in obj.children():
            if not isinstance(field, MetaField) or field.is_derived():
                continue
            for col in _physical_columns_of(field):
                first = seen.get(col.column)
                if first is None:
                    seen[col.column] = col
                    continue
                errors.append(MetaError(
                    code=ErrorCode.ERR_COLUMN_NAME_COLLISION,
                    message=(
                        f'fields "{first.label}" and "{col.label}" on "{obj.name}" both resolve '
                        f'to physical column "{col.column}". ' + _collision_hint(first, col)
                    ),
                    envelope=field.source,
                ))


def _validate_json_name_collisions(root: MetaData, errors: list[MetaError]) -> None:
    """ADR-0079: validate ``@jsonName`` is non-empty and detect per-object JSON name collisions
    (``ERR_JSON_NAME_COLLISION``)."""
    from ..meta.core.field.meta_field import MetaField

    def _check_blank(node: MetaData) -> None:
        if isinstance(node, MetaField):
            # ADR-0039 sanctioned own: report blank @jsonName at the field that declared it.
            own = node.own_json_name_raw()
            if isinstance(own, str) and not own.strip():
                errors.append(MetaError(
                    code=ErrorCode.ERR_BAD_ATTR_VALUE,
                    message=f'field "{node.name}": @jsonName must be a non-empty string.',
                    envelope=node.source,
                ))
        # ADR-0039 sanctioned own: walk declared tree once so inherited nodes are not checked twice.
        for child in node.own_children():
            _check_blank(child)

    _check_blank(root)

    for obj in root.own_children():
        if obj.type != TYPE_OBJECT:
            continue
        seen: dict[str, MetaField] = {}
        for field in obj.children():
            if not isinstance(field, MetaField):
                continue
            json_name = field.effective_json_name
            first = seen.get(json_name)
            if first is None:
                seen[json_name] = field
                continue
            if first.name == field.name:
                continue  # one field declared twice: reported as a duplicate, not a collision
            first_own = first.parent is obj
            field_own = field.parent is obj
            if not first_own and not field_own:
                continue
            blame = field if field_own else first
            first_name, second_name = (first.name, field.name) if field_own else (field.name, first.name)
            errors.append(MetaError(
                code=ErrorCode.ERR_JSON_NAME_COLLISION,
                message=(
                    f'fields "{first_name}" and "{second_name}" on "{obj.name}" both map to '
                    f'JSON name "{json_name}". Give one field a different @jsonName or rename it.'
                ),
                envelope=blame.source,
            ))


def _validate_retired_requirement_links(root: MetaData, errors: list[MetaError]) -> None:
    from ..meta.core.requirement.requirement_constants import (
        REQUIREMENT_ATTR_IMPLEMENTED_BY,
        REQUIREMENT_ATTR_STATUS,
        REQUIREMENT_ATTR_SUPERSEDED_BY,
        REQUIREMENT_STATUS_RETIRED,
    )

    def walk(node: MetaData) -> None:
        for child in node.children():
            if child.type == TYPE_REQUIREMENT:
                attrs = child.attrs()
                status = attrs.get(REQUIREMENT_ATTR_STATUS)
                is_retired = status == REQUIREMENT_STATUS_RETIRED

                if is_retired and REQUIREMENT_ATTR_IMPLEMENTED_BY in attrs:
                    errors.append(MetaError(
                        code=ErrorCode.ERR_REQUIREMENT_RETIRED_HAS_IMPLEMENTORS,
                        message=(
                            f'requirement.{child.sub_type} "{child.name}" is @status: '
                            f"{REQUIREMENT_STATUS_RETIRED} and declares "
                            f"@{REQUIREMENT_ATTR_IMPLEMENTED_BY}. A retired capability has no "
                            f"implementation -- that is what retiring it means. Delete the "
                            f"attribute; if the nodes are still there, the capability is not "
                            f"retired. What used to implement it belongs in `notes`, and what "
                            f"REPLACED it in @{REQUIREMENT_ATTR_SUPERSEDED_BY}."
                        ),
                        envelope=child.source,
                    ))

                if not is_retired and REQUIREMENT_ATTR_SUPERSEDED_BY in attrs:
                    shown = status if status is not None else "(absent)"
                    errors.append(MetaError(
                        code=ErrorCode.ERR_REQUIREMENT_SUPERSEDED_BY_NOT_RETIRED,
                        message=(
                            f'requirement.{child.sub_type} "{child.name}" declares '
                            f"@{REQUIREMENT_ATTR_SUPERSEDED_BY} but its "
                            f'@{REQUIREMENT_ATTR_STATUS} is "{shown}". That attribute names '
                            f"the requirement which REPLACED a withdrawn one, so it is legal "
                            f"only on @{REQUIREMENT_ATTR_STATUS}: {REQUIREMENT_STATUS_RETIRED}."
                        ),
                        envelope=child.source,
                    ))
            # Hierarchy IS nesting, so a retired requirement can sit at any depth.
            walk(child)

    walk(root)
