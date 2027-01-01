"""Model walk behind the ``security-tests`` generator (ADR-0066 Amendment 1).

Engine, not emit: :mod:`metaobjects.codegen.generators.security_tests_generator` renders
:class:`SecurityTestPlan` into a pytest suite over FastAPI ``TestClient`` and ``app.routes``.
An owned copy ejected with ``metaobjects eject security-tests`` keeps importing this walk.

Cross-port contract: ``fixtures/security-tests-conformance/``.
"""
from __future__ import annotations

import json
import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass

from metaobjects.api_settings import DEFAULT_MAX_PAGE_LIMIT, api_of
from metaobjects.apidocs.naming import (
    CRUD_VERBS,
    collection_segment,
    crud_permission,
)
from metaobjects.codegen.field_names import field_names_of
from metaobjects.codegen.generators.tph_plan import (
    is_tph_subtype,
    tph_plan_for,
)
from metaobjects.codegen.instance_artifacts import has_composite_key, has_item_route
from metaobjects.codegen.operation_walk import (
    collection_path,
    covered,
    call_only_apis_of,
    model_operations,
    operation_permission,
)
from metaobjects.meta.core.object.append_only import is_append_only
from metaobjects.codegen.runtime.shared_predicates import emits_router, is_read_only_routed
from metaobjects.meta.core.api.api_constants import (
    BINDING_ATTR_METHOD,
    BINDING_ATTR_PATH,
    BINDING_SUBTYPE_REST,
    OPERATION_ATTR_INPUT_REF,
    OPERATION_ATTR_PERMISSION,
    OPERATION_ATTR_PUBLIC,
    OPERATION_ATTR_TRANSITIONS,
    OPERATION_SUBTYPE_COMMAND,
    OPERATION_SUBTYPE_QUERY,
)
from metaobjects.meta.core.field.credential import is_credential_field
from metaobjects.meta.core.field import field_constants as fc
from metaobjects.meta.core.field.meta_field import MetaField
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.core.object.object_constants import (
    OBJECT_ATTR_DISCRIMINATOR,
    OBJECT_SUBTYPE_ENTITY,
    OBJECT_SUBTYPE_REPORT,
)
from metaobjects.meta.core.relationship.relationship_constants import (
    CARDINALITY_MANY,
    RELATIONSHIP_ATTR_CARDINALITY,
    RELATIONSHIP_ATTR_OBJECT_REF,
    RELATIONSHIP_ATTR_THROUGH,
)
from metaobjects.meta.core.transition.lifecycle import (
    entity_lineage,
    entity_transitions,
    lifecycle_is_live,
    operation_is_keyed,
    operation_target,
    primary_key_fields,
    resolve_object_on,
    string_list,
)
from metaobjects.meta.meta_data import MetaData
from metaobjects.naming_refs import effective_package_of, ref_target, top_level_node_of
from metaobjects.rules_settings import RulesSettings, rules_settings_of
from metaobjects.shared.base_types import (
    TYPE_BINDING,
    TYPE_FIELD,
    TYPE_OBJECT,
    TYPE_RELATIONSHIP,
)

#: Valid ``surface`` values: ``"routes"`` (default, matching Python routers + service-routes)
#: or ``"all"`` (canonical cross-port conformance surface).
SURFACES: tuple[str, ...] = ("routes", "all")

_METHOD_ORDER: dict[str, int] = {"GET": 0, "POST": 1, "PATCH": 2, "PUT": 3, "DELETE": 4}
_PATH_PARAM_RE = re.compile(r"\{([^}]+)\}")
_PATH_COLON_PARAM_RE = re.compile(r":([A-Za-z_][A-Za-z0-9_]*)")


@dataclass(frozen=True)
class SecurityTestRoute:
    method: str
    path: str
    permission: str | None
    paginated: bool
    entity_name: str | None
    sample_params: tuple[tuple[str, str], ...]
    sample_query: tuple[tuple[str, str], ...]
    sample_body_json: str | None
    read_only_refusal: bool = False

    def to_conformance_dict(self) -> dict[str, object]:
        out: dict[str, object] = {
            "method": self.method,
            "path": self.path,
            "permission": self.permission,
            "paginated": self.paginated,
        }
        if self.read_only_refusal:
            out["readOnlyRefusal"] = True
        return out


@dataclass(frozen=True)
class SecurityTestCase:
    kind: str
    method: str | None = None
    path: str | None = None
    permission: str | None = None
    max_limit: int | None = None

    def to_conformance_dict(self) -> dict[str, object]:
        out: dict[str, object] = {
            "method": self.method,
            "path": self.path,
            "case": self.kind,
            "permission": self.permission,
        }
        if self.max_limit is not None:
            out["limit"] = self.max_limit + 1
        return out


@dataclass(frozen=True)
class SecurityTestPlan:
    guarded: bool
    max_limit: int
    routes: tuple[SecurityTestRoute, ...]
    cases: tuple[SecurityTestCase, ...]

    def to_conformance_dict(self) -> dict[str, object]:
        return {
            "guarded": self.guarded,
            "maxLimit": self.max_limit,
            "routes": [r.to_conformance_dict() for r in self.routes],
            "cases": [c.to_conformance_dict() for c in self.cases],
        }


def _normalize_prefix(raw: str | None) -> str:
    if not raw:
        return ""
    trimmed = raw.strip()
    if not trimmed or trimmed == "/":
        return ""
    if not trimmed.startswith("/"):
        trimmed = "/" + trimmed
    return trimmed.rstrip("/")


def _join_path(prefix: str, suffix: str) -> str:
    s = suffix if suffix.startswith("/") else "/" + suffix
    return s if not prefix else prefix + s


def _sample_value_for_field(field: MetaField | None) -> object:
    if field is None:
        return 1
    st = field.sub_type
    if st in (fc.FIELD_SUBTYPE_INT, fc.FIELD_SUBTYPE_LONG, fc.FIELD_SUBTYPE_CURRENCY):
        return 1
    if st in (fc.FIELD_SUBTYPE_FLOAT, fc.FIELD_SUBTYPE_DOUBLE):
        return 1.0
    if st == fc.FIELD_SUBTYPE_DECIMAL:
        return "1.00"
    if st == fc.FIELD_SUBTYPE_BOOLEAN:
        return False
    if st == fc.FIELD_SUBTYPE_UUID:
        return "00000000-0000-4000-8000-000000000001"
    if st == fc.FIELD_SUBTYPE_DATE:
        return "2026-01-01"
    if st == fc.FIELD_SUBTYPE_TIME:
        return "00:00:00"
    if st == fc.FIELD_SUBTYPE_TIMESTAMP:
        return "2026-01-01T00:00:00Z"
    if st == fc.FIELD_SUBTYPE_DURATION:
        return "PT1S"
    if st == fc.FIELD_SUBTYPE_ENUM:
        vals = field.get_meta_attr("values")
        if isinstance(vals, list) and vals:
            return str(vals[0])
        return "sample"
    if st == fc.FIELD_SUBTYPE_URI:
        return "https://example.com"
    if st == fc.FIELD_SUBTYPE_STRING:
        fmt = field.get_meta_attr("stringFormat")
        if fmt == "email":
            return "test@example.com"
        if fmt == "uuid":
            return "00000000-0000-4000-8000-000000000001"
        if fmt == "uri":
            return "https://example.com"
        return "sample"
    return "sample"


def _sample_param_for_field(field: MetaField | None) -> str:
    if field is None:
        return "1"
    st = field.sub_type
    if st == fc.FIELD_SUBTYPE_UUID:
        return "00000000-0000-4000-8000-000000000001"
    if st in (fc.FIELD_SUBTYPE_INT, fc.FIELD_SUBTYPE_LONG):
        return "1"
    if st == fc.FIELD_SUBTYPE_STRING:
        return "sample"
    return "1"


def _find_field(obj: MetaObject | None, name: str | None) -> MetaField | None:
    if obj is None or not name:
        return None
    for c in obj.children():
        if c.type == TYPE_FIELD and isinstance(c, MetaField) and c.name == name:
            return c
    return None


def _pk_field(entity: MetaObject) -> MetaField | None:
    pks = primary_key_fields(entity)
    return _find_field(entity, pks[0]) if pks else None


def _sample_payload_for_entity(entity: MetaObject) -> str:
    pks = set(primary_key_fields(entity))
    disc = entity.get_meta_attr(OBJECT_ATTR_DISCRIMINATOR)
    payload: dict[str, object] = {}
    for c in entity.children():
        if c.type != TYPE_FIELD or not isinstance(c, MetaField):
            continue
        if c.name in pks:
            continue
        if isinstance(disc, str) and c.name == disc:
            continue
        if is_credential_field(c):  # a write ignores a credential, so a sample body names none
            continue
        if c.get_meta_attr("readOnly") is True or c.get_meta_attr("derived") is True:
            continue
        if c.get_meta_attr("autoSet") is not None:
            continue
        if c.get_meta_attr("required") is True:
            payload[field_names_of(c).json] = _sample_value_for_field(c)
    return json.dumps(payload, separators=(",", ":"))


def _sample_payload_for_object(obj: MetaObject | None, skip_field: str | None) -> str:
    if obj is None:
        return "{}"
    payload: dict[str, object] = {}
    for c in obj.children():
        if c.type != TYPE_FIELD or not isinstance(c, MetaField):
            continue
        if skip_field and c.name == skip_field:
            continue
        if c.get_meta_attr("required") is True:
            payload[field_names_of(c).json] = _sample_value_for_field(c)
    return json.dumps(payload, separators=(",", ":"))


def _sample_query_for_object(obj: MetaObject | None, skip_field: str | None) -> tuple[tuple[str, str], ...]:
    if obj is None:
        return ()
    out: list[tuple[str, str]] = []
    for c in obj.children():
        if c.type != TYPE_FIELD or not isinstance(c, MetaField):
            continue
        if skip_field and c.name == skip_field:
            continue
        if c.get_meta_attr("required") is True:
            val = _sample_value_for_field(c)
            out.append((field_names_of(c).json, str(val).lower() if isinstance(val, bool) else str(val)))
    return tuple(out)


def _command_transitions(root: MetaData, settings: RulesSettings, entity: MetaObject) -> list[MetaData]:
    if settings.lifecycle_commands == "none":
        return []
    if entity.is_abstract or not lifecycle_is_live(entity):
        return []
    claimed: dict[MetaData, list[MetaData]] = {}
    for op in model_operations(root):
        if op.sub_type != OPERATION_SUBTYPE_COMMAND:
            continue
        target = operation_target(op)
        if target is None:
            continue
        names = set(string_list(op, OPERATION_ATTR_TRANSITIONS))
        for t in entity_transitions(target):
            if t.name in names:
                claimed.setdefault(t, []).append(target)
    lineage = entity_lineage(entity)
    out: list[MetaData] = []
    for t in entity_transitions(entity):
        if settings.lifecycle_commands == "all":
            out.append(t)
        else:
            claim_targets = claimed.get(t, [])
            if not any(ct in lineage for ct in claim_targets):
                out.append(t)
    return out


def _transition_permission(entity: MetaObject, transition: MetaData) -> str | None:
    if transition.get_meta_attr(OPERATION_ATTR_PUBLIC) is True:
        return None
    declared = transition.get_meta_attr(OPERATION_ATTR_PERMISSION)
    if isinstance(declared, str) and declared:
        return declared
    pkg = effective_package_of(top_level_node_of(entity))
    path = f"{entity.name}.{transition.name}"
    return path if pkg == "" else f"{pkg}.{path}"


def _sample_params_for_path(
    path: str,
    target: MetaObject | None,
    key_field: str | None,
    inp: MetaObject | None,
) -> tuple[tuple[str, str], ...]:
    params: list[tuple[str, str]] = []
    for name in _PATH_PARAM_RE.findall(path):
        field = _find_field(target, key_field) if (target is not None and name == key_field) else None
        if field is None:
            field = _find_field(inp, name)
        params.append((name, _sample_param_for_field(field)))
    return tuple(params)


def _crud_routes_for(
    entity: MetaObject,
    base_path: str,
    expose_set: set[str],
    guarded: bool,
    entity_name: str,
) -> list[SecurityTestRoute]:
    out: list[SecurityTestRoute] = []
    id_sample = _sample_param_for_field(_pk_field(entity))
    body_json = _sample_payload_for_entity(entity)
    if "list" in expose_set:
        out.append(
            SecurityTestRoute(
                method="GET",
                path=base_path,
                permission=crud_permission(entity, "list") if guarded else None,
                paginated=True,
                entity_name=entity_name,
                sample_params=(),
                sample_query=(),
                sample_body_json=None,
            )
        )
    if "create" in expose_set:
        out.append(
            SecurityTestRoute(
                method="POST",
                path=base_path,
                permission=crud_permission(entity, "create") if guarded else None,
                paginated=False,
                entity_name=entity_name,
                sample_params=(),
                sample_query=(),
                sample_body_json=body_json,
            )
        )
    if "get" in expose_set:
        out.append(
            SecurityTestRoute(
                method="GET",
                path=f"{base_path}/{{id}}",
                permission=crud_permission(entity, "get") if guarded else None,
                paginated=False,
                entity_name=entity_name,
                sample_params=(("id", id_sample),),
                sample_query=(),
                sample_body_json=None,
            )
        )
    if "update" in expose_set:
        out.append(
            SecurityTestRoute(
                method="PATCH",
                path=f"{base_path}/{{id}}",
                permission=crud_permission(entity, "update") if guarded else None,
                paginated=False,
                entity_name=entity_name,
                sample_params=(("id", id_sample),),
                sample_query=(),
                sample_body_json="{}",
            )
        )
        out.append(
            SecurityTestRoute(
                method="PUT",
                path=f"{base_path}/{{id}}",
                permission=crud_permission(entity, "update") if guarded else None,
                paginated=False,
                entity_name=entity_name,
                sample_params=(("id", id_sample),),
                sample_query=(),
                sample_body_json=body_json,
            )
        )
    if "delete" in expose_set:
        out.append(
            SecurityTestRoute(
                method="DELETE",
                path=f"{base_path}/{{id}}",
                permission=crud_permission(entity, "delete") if guarded else None,
                paginated=False,
                entity_name=entity_name,
                sample_params=(("id", id_sample),),
                sample_query=(),
                sample_body_json=None,
            )
        )
    return out


def _m2m_routes_for(
    entity: MetaObject,
    base_path: str,
    guarded: bool,
    entity_name: str,
) -> list[SecurityTestRoute]:
    out: list[SecurityTestRoute] = []
    id_sample = _sample_param_for_field(_pk_field(entity))
    for rel in entity.children():
        if (
            rel.type == TYPE_RELATIONSHIP
            and rel.get_meta_attr(RELATIONSHIP_ATTR_CARDINALITY) == CARDINALITY_MANY
            and rel.get_meta_attr(RELATIONSHIP_ATTR_THROUGH)
        ):
            target = ref_target(rel, RELATIONSHIP_ATTR_OBJECT_REF)
            if not isinstance(target, MetaObject):
                continue
            out.append(
                SecurityTestRoute(
                    method="GET",
                    path=f"{base_path}/{{id}}/{rel.name}",
                    permission=crud_permission(target, "list") if guarded else None,
                    paginated=False,
                    entity_name=entity_name,
                    sample_params=(("id", id_sample),),
                    sample_query=(),
                    sample_body_json=None,
                )
            )
    return out


def security_tests_plan(
    root: MetaData,
    *,
    api_prefix: str = "/api",
    expose: Sequence[str] | None = None,
    surface: str = "routes",
    entity_filter: Iterable[str] | None = None,
) -> SecurityTestPlan:
    """Derive the deterministic security test plan for *root*."""
    if surface not in SURFACES:
        raise ValueError(f"security-tests: surface must be one of {SURFACES}, got {surface!r}")
    if expose is not None:
        bad = [v for v in expose if v not in CRUD_VERBS]
        if bad:
            raise ValueError(f"security-tests: unknown expose verb(s) {bad}; expected subset of {CRUD_VERBS}")
        expose_set = set(expose)
    else:
        expose_set = set(CRUD_VERBS)

    api = api_of(root)
    guarded = api.guarded
    max_limit = api.pagination.max_limit if api.pagination is not None else DEFAULT_MAX_PAGE_LIMIT
    prefix = _normalize_prefix(api_prefix)
    rules = rules_settings_of(root)
    allowed_names = set(entity_filter) if entity_filter is not None else None

    entities = [c for c in root.children() if c.type == TYPE_OBJECT and isinstance(c, MetaObject)]
    object_index = {e.resolution_key(): e for e in entities}

    raw_routes: list[SecurityTestRoute] = []
    entity_paths: dict[int, str] = {}

    for entity in entities:
        if entity.is_abstract or is_tph_subtype(entity) or not emits_router(entity):
            continue
        if allowed_names is not None and entity.name not in allowed_names:
            continue

        base = _join_path(prefix, f"/{collection_segment(entity)}")
        entity_paths[id(entity)] = base

        if is_read_only_routed(entity):
            is_report = entity.sub_type == OBJECT_SUBTYPE_REPORT
            raw_routes.append(
                SecurityTestRoute(
                    method="GET",
                    path=base,
                    permission=crud_permission(entity, "list") if guarded else None,
                    paginated=not is_report,
                    entity_name=entity.name,
                    sample_params=(),
                    sample_query=(),
                    sample_body_json=None,
                )
            )
            raw_routes.append(
                SecurityTestRoute(
                    method="POST",
                    path=base,
                    permission=None,
                    paginated=False,
                    entity_name=entity.name,
                    sample_params=(),
                    sample_query=(),
                    sample_body_json=None,
                    read_only_refusal=True,
                )
            )
            if not is_report and has_item_route(entity):
                id_sample = _sample_param_for_field(_pk_field(entity))
                raw_routes.append(
                    SecurityTestRoute(
                        method="GET",
                        path=f"{base}/{{id}}",
                        permission=crud_permission(entity, "get") if guarded else None,
                        paginated=False,
                        entity_name=entity.name,
                        sample_params=(("id", id_sample),),
                        sample_query=(),
                        sample_body_json=None,
                    )
                )
                for verb in ("PATCH", "PUT", "DELETE"):
                    raw_routes.append(
                        SecurityTestRoute(
                            method=verb,
                            path=f"{base}/{{id}}",
                            permission=None,
                            paginated=False,
                            entity_name=entity.name,
                            sample_params=(("id", id_sample),),
                            sample_query=(),
                            sample_body_json=None,
                            read_only_refusal=True,
                        )
                    )
            continue

        keyed = not has_composite_key(entity)
        plan = tph_plan_for(entity, object_index)
        if plan is not None:
            if "list" in expose_set:
                raw_routes.append(
                    SecurityTestRoute(
                        method="GET",
                        path=base,
                        permission=crud_permission(entity, "list") if guarded else None,
                        paginated=True,
                        entity_name=entity.name,
                        sample_params=(),
                        sample_query=(),
                        sample_body_json=None,
                    )
                )
            if keyed and "get" in expose_set:
                raw_routes.append(
                    SecurityTestRoute(
                        method="GET",
                        path=f"{base}/{{id}}",
                        permission=crud_permission(entity, "get") if guarded else None,
                        paginated=False,
                        entity_name=entity.name,
                        sample_params=(("id", _sample_param_for_field(_pk_field(entity))),),
                        sample_query=(),
                        sample_body_json=None,
                    )
                )
            if keyed:
                raw_routes.extend(_m2m_routes_for(entity, base, guarded, entity.name))
            for st in plan.subtypes:
                sub_base = f"{base}/{st.route_segment}"
                entity_paths[id(st.entity)] = sub_base
                sub_expose = (
                    (expose_set & {"list", "create"})
                    if not keyed
                    else ((expose_set & {"list", "get", "create"}) if is_append_only(st.entity, root) else expose_set)
                )
                raw_routes.extend(_crud_routes_for(st.entity, sub_base, sub_expose, guarded, st.entity.name))
                if keyed:
                    raw_routes.extend(_m2m_routes_for(st.entity, sub_base, guarded, st.entity.name))
            continue

        ent_expose = (
            (expose_set & {"list", "create"})
            if not keyed
            else ((expose_set & {"list", "get", "create"}) if is_append_only(entity, root) else expose_set)
        )
        raw_routes.extend(_crud_routes_for(entity, base, ent_expose, guarded, entity.name))
        if keyed:
            raw_routes.extend(_m2m_routes_for(entity, base, guarded, entity.name))

    # Declared operations
    seen_ops: set[tuple[str, str]] = set()
    call_only = {id(api) for api in call_only_apis_of(root)}
    for op in model_operations(root):
        if id(op.parent) in call_only:
            continue
        target_node = operation_target(op)
        target = target_node if isinstance(target_node, MetaObject) else None
        if target_node is not None and (target is None or not covered(target)):
            continue
        if allowed_names is not None and target is not None and target.name not in allowed_names:
            continue
        pkg = effective_package_of(top_level_node_of(op))
        if (pkg, op.name.lower()) in seen_ops:
            continue
        seen_ops.add((pkg, op.name.lower()))

        kind = OPERATION_SUBTYPE_COMMAND if op.sub_type == OPERATION_SUBTYPE_COMMAND else OPERATION_SUBTYPE_QUERY
        transitions = string_list(op, OPERATION_ATTR_TRANSITIONS) if kind == OPERATION_SUBTYPE_COMMAND else []
        out_ref_str = op.get_meta_attr("outputRef")
        out_obj = resolve_object_on(op, out_ref_str) if isinstance(out_ref_str, str) else None
        if surface == "routes":
            if transitions:
                continue
            if kind == OPERATION_SUBTYPE_COMMAND and target is not None and out_obj is target:
                continue

        keyed = target is not None and operation_is_keyed(op)
        key_field = primary_key_fields(target)[0] if (keyed and target is not None) else None
        binding = next(
            (c for c in op.children() if c.type == TYPE_BINDING and c.sub_type == BINDING_SUBTYPE_REST),
            None,
        )
        declared_method = binding.get_meta_attr(BINDING_ATTR_METHOD) if binding is not None else None
        declared_path = binding.get_meta_attr(BINDING_ATTR_PATH) if binding is not None else None
        method = str(declared_method) if isinstance(declared_method, str) and declared_method else (
            "GET" if kind == OPERATION_SUBTYPE_QUERY else "POST"
        )
        if isinstance(declared_path, str) and declared_path:
            rel_path = _PATH_COLON_PARAM_RE.sub(r"{\1}", declared_path)
        elif target is None:
            rel_path = f"/{op.name}"
        else:
            base_seg = collection_path(target)
            rel_path = f"{base_seg}/{{{key_field}}}/{op.name}" if keyed else f"{base_seg}/{op.name}"

        full_path = _join_path(prefix, rel_path)
        inp_ref_str = op.get_meta_attr(OPERATION_ATTR_INPUT_REF)
        inp_obj = resolve_object_on(op, inp_ref_str) if isinstance(inp_ref_str, str) else None
        inp = inp_obj if isinstance(inp_obj, MetaObject) else None
        paginated = False
        body_json = None if method in ("GET", "DELETE") else _sample_payload_for_object(inp, key_field)
        sample_query = _sample_query_for_object(inp, key_field) if method in ("GET", "DELETE") else ()
        raw_routes.append(
            SecurityTestRoute(
                method=method,
                path=full_path,
                permission=operation_permission(op),
                paginated=paginated,
                entity_name=target.name if target is not None else None,
                sample_params=_sample_params_for_path(full_path, target, key_field, inp),
                sample_query=sample_query,
                sample_body_json=body_json,
            )
        )

    # Derived transition commands (surface == "all" only — Python service-routes refuses @transitions).
    if surface == "all":
        for entity in entities:
            if entity.sub_type != OBJECT_SUBTYPE_ENTITY or is_append_only(entity, root):
                continue
            base = entity_paths.get(id(entity))
            if base is None:
                continue
            pks = primary_key_fields(entity)
            if len(pks) != 1:
                continue
            key_field = pks[0]
            id_sample = _sample_param_for_field(_find_field(entity, key_field))
            for t in _command_transitions(root, rules, entity):
                raw_routes.append(
                    SecurityTestRoute(
                        method="POST",
                        path=f"{base}/{{id}}/{t.name}",
                        permission=_transition_permission(entity, t),
                        paginated=False,
                        entity_name=entity.name,
                        sample_params=(("id", id_sample),),
                        sample_query=(),
                        sample_body_json="{}",
                    )
                )

    # Sort deterministically by (path, method order) and deduplicate.
    by_key: dict[tuple[str, str], SecurityTestRoute] = {}
    for r in raw_routes:
        key = (r.path, r.method)
        if key not in by_key:
            by_key[key] = r
    routes = tuple(
        by_key[k]
        for k in sorted(by_key, key=lambda pair: (pair[0], _METHOD_ORDER.get(pair[1], 99), pair[1]))
    )

    cases: list[SecurityTestCase] = []
    for r in routes:
        if r.permission is not None:
            cases.append(SecurityTestCase("unauthenticated", r.method, r.path))
            cases.append(SecurityTestCase("forbidden", r.method, r.path))
            cases.append(SecurityTestCase("granted", r.method, r.path, permission=r.permission))
        if r.paginated:
            cases.append(
                SecurityTestCase(
                    "limit_too_large",
                    r.method,
                    r.path,
                    permission=r.permission,
                    max_limit=max_limit,
                )
            )
    if routes:
        cases.append(SecurityTestCase("route_inventory"))

    return SecurityTestPlan(
        guarded=guarded,
        max_limit=max_limit,
        routes=routes,
        cases=tuple(cases),
    )
