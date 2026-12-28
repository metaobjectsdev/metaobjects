"""The reference facet (spec/metamodel-definitions.md): the spec reader carries ``ref`` on an
attr entry, the loader's generic resolver enforces it, the symbol table resolves
``System.child`` and ``pkg::System.child``, the lookup is kind-typed, and the registry
manifest writes the facet only when an attr has one.

No shipped definition file uses the facet yet, so these tests compose a test provider with a
small system vocabulary of their own: the types are registered in code, and the reference
attributes come from a provider definition read by the spec reader. Mirrors the TS
``test/reference-facet.test.ts`` and the C# ``ReferenceFacetTests`` case for case.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from metaobjects.core_types import core_providers
from metaobjects.errors import ErrorCode, MetaError
from metaobjects.fmt import run as fmt_run
from metaobjects.loader.meta_data_loader import LoadResult, MetaDataLoader
from metaobjects.loader.sources.meta_data_source import InMemoryStringSource, MetaDataFormat
from metaobjects.meta.meta_data import MetaData
from metaobjects.meta.provider_extends import _register_targets
from metaobjects.naming_refs import ref_target
from metaobjects.provider import Provider, compose_registry
from metaobjects.registry import ChildRule, TypeDefinition, TypeRegistry
from metaobjects.registry_manifest import emit_registry_manifest
from metaobjects.serializer_json import canonical_serialize
from metaobjects.shared.base_types import SUBTYPE_ROOT, TYPE_ATTR, TYPE_METADATA
from metaobjects.shared_model import build_shared_model
from metaobjects.spec_metamodel import SpecMetamodelReader, _extends_targets

PROVIDER_ID = "test-reference-facet"

#: Core without the systems provider, whose type names the test vocabulary reuses. The
#: shipped systems vocabulary is held by the conformance corpus and the test at the end.
_BASE_PROVIDERS = [p for p in core_providers if p.id != "metaobjects-systems-core"]

#: The reference attributes, as a provider definition: an ``extends`` entry per type.
DEFINITION = """
{
  "provider": "test-reference-facet",
  "extends": [
    { "type": "app", "subType": "service", "children": [
      { "type": "attr", "subType": "string", "name": "runsAs", "min": 0, "max": 1, "description": "Test.",
        "ref": { "targetType": "role", "sameSystem": true, "wrongSystemCode": "ERR_RUNSAS_OTHER_SYSTEM" } },
      { "type": "attr", "subType": "string", "name": "calls", "isArray": true, "min": 0, "max": 1, "description": "Test.",
        "ref": { "targetType": "app" } },
      { "type": "attr", "subType": "string", "name": "reads", "min": 0, "max": 1, "description": "Test.",
        "ref": { "targetType": "resource", "fieldPath": true } },
      { "type": "attr", "subType": "string", "name": "uses", "min": 0, "max": 1, "description": "Test.",
        "ref": { "targetType": ["role", "resource"] } }
    ] },
    { "type": "grant", "subType": "rdb", "children": [
      { "type": "attr", "subType": "string", "name": "resource", "min": 0, "max": 1, "description": "Test.",
        "ref": { "targetType": "resource", "targetSubTypes": ["rdb"], "sameSystem": true,
                 "wrongSystemCode": "ERR_GRANT_CROSSES_SYSTEM" } }
    ] },
    { "type": "deployment", "subType": "test", "children": [
      { "type": "attr", "subType": "string", "name": "app", "min": 0, "max": 1, "description": "Test.",
        "ref": { "targetType": "app" } },
      { "type": "attr", "subType": "string", "name": "anyRole", "min": 0, "max": 1, "description": "Test.",
        "ref": { "targetType": "role", "errorCode": "ERR_TEST_ROLE" } },
      { "type": "attr", "subType": "string", "name": "pinnedRole", "min": 0, "max": 1, "description": "Test.",
        "ref": { "targetType": "role", "sameSystem": true, "wrongSystemCode": "ERR_TEST_OUTSIDE" } },
      { "type": "attr", "subType": "string", "name": "via", "min": 0, "max": 1, "description": "Test.",
        "ref": { "targetType": "role" } },
      { "type": "attr", "subType": "string", "name": "holder", "min": 0, "max": 1, "description": "Test.",
        "ref": { "targetType": ["system", "app"], "targetSubTypes": ["software", "service"] } }
    ] }
  ]
}
"""


def _any(type_: str) -> ChildRule:
    return ChildRule(type_, "*")


def _test_provider() -> Provider:
    provider = Provider(PROVIDER_ID, ("metaobjects-core-types",))

    def type_(t: str, sub: str, *children: str) -> None:
        provider.add(
            TypeDefinition(
                type=t,
                sub_type=sub,
                factory=lambda tt, ss, nn: MetaData(tt, ss, nn),
                child_rules=[ChildRule(TYPE_ATTR, "*"), *(_any(c) for c in children)],
                description=f"A test {t}.",
            )
        )

    type_("system", "software", "app", "role", "resource")
    type_("app", "service")
    type_("app", "job")  # an app subtype no facet lists
    type_("role", "service", "grant", "resource")
    type_("grant", "rdb")
    type_("resource", "rdb")
    type_("resource", "queue")
    type_("deployment", "test")

    def hook(registry: TypeRegistry) -> None:
        # The shared spec declares these two types, so its strict graph replaces the child
        # rules they were registered with; a rule added with ``extend`` survives it.
        registry.extend("system", "software", child_rules=[_any(c) for c in ("app", "role", "resource")])
        registry.extend("role", "service", child_rules=[_any(c) for c in ("grant", "resource")])
        registry.extend(
            TYPE_METADATA, SUBTYPE_ROOT,
            child_rules=[_any(t) for t in ("system", "deployment", "app", "resource")],
        )
        _register_targets(registry, _extends_targets(json.loads(DEFINITION)), {})

    provider.on_register(hook)
    return provider


def _registry() -> TypeRegistry:
    return compose_registry([*_BASE_PROVIDERS, _test_provider()])


def _load(text: str, fmt: MetaDataFormat = MetaDataFormat.YAML) -> LoadResult:
    source_id = "systems.yaml" if fmt == MetaDataFormat.YAML else "systems.json"
    loader = MetaDataLoader(providers=[*_BASE_PROVIDERS, _test_provider()], strict=True)
    return loader.load([InMemoryStringSource(text, id=source_id, format=fmt)])


def _codes(r: LoadResult) -> list[str]:
    return [e.code_name for e in r.errors]


def _clean(r: LoadResult) -> None:
    assert [f"{e.code_name}: {e.message}" for e in r.errors] == []


def _model(parcels_extra: str = "", outside: str = "") -> str:
    """Two systems in package ``acme``: Parcels (an app and a role both named ``api``) and Ledger."""
    return f"""
metadata.root:
  package: acme
  children:
    - system.software:
        name: Parcels
        children:
          - resource.rdb: {{ name: db }}
          - resource.queue: {{ name: jobs }}
          - role.service:
              name: api
              children:
                - grant.rdb: {{ name: g1, resource: db }}
          - app.service:
              name: api
              runsAs: api
{parcels_extra}
    - system.software:
        name: Ledger
        children:
          - resource.rdb: {{ name: books }}
          - role.service: {{ name: clerk }}
          - app.service: {{ name: web, runsAs: clerk }}
{outside}
"""


def _at(root: MetaData, *steps: str) -> MetaData:
    """A node by its path from the root; a step is ``name`` or ``type:name``."""
    n = root
    for step in steps:
        type_, _, name = step.rpartition(":")
        # ADR-0039 sanctioned own: a test walks the physical declaration tree.
        n = next(c for c in n.own_children() if c.name == name and (type_ == "" or c.type == type_))
    return n


def _bound_to(node: MetaData, attr: str) -> MetaData | None:
    """The node the loader bound *attr* on *node* to (the first, for a list)."""
    # ADR-0039 sanctioned own: the binding is recorded on the declaring layer.
    a = node.own_meta_attr(attr)
    target = getattr(a, "resolved_target", None)
    return target[0] if isinstance(target, list) else target


def _bound_all(node: MetaData, attr: str) -> list[MetaData | None]:
    # ADR-0039 sanctioned own: the binding is recorded on the declaring layer.
    target = getattr(node.own_meta_attr(attr), "resolved_target", None)
    assert isinstance(target, list)
    return target


# ---------------------------------------------------------------------------
# The spec reader
# ---------------------------------------------------------------------------


def test_the_reader_lowers_ref_onto_the_attribute_schema() -> None:
    schema = _registry().attr_schema("grant", "rdb", "resource")
    assert schema is not None and schema.ref is not None
    assert schema.ref.target_type == "resource"
    assert schema.ref.target_sub_types == ("rdb",)
    assert schema.ref.same_system is True
    assert schema.ref.field_path is False
    assert schema.ref.error_code is None
    assert schema.ref.wrong_system_code == "ERR_GRANT_CROSSES_SYSTEM"


def _with_ref(reference: str, sub_type: str = "string") -> str:
    return (
        '{ "provider": "bad", "types": [ { "type": "widget", "subType": "x", "description": "x", "children": ['
        f' {{ "type": "attr", "subType": "{sub_type}", "name": "to", "min": 0, "max": 1, "description": "x",'
        f' "ref": {reference} }} ] }} ] }}'
    )


@pytest.mark.parametrize(
    ("reference", "sub_type", "why"),
    [
        ('{ "targetType": "role" }', "int", "only a string attr"),
        ('{ "targetType": "*" }', "string", "targetType"),
        ('{ "targetType": [] }', "string", "targetType"),
        ('{ "targetType": ["role"] }', "string", "targetType"),
        ('{ "targetType": ["role", "role"] }', "string", "targetType"),
        ('{ "targetType": ["role", "*"] }', "string", "targetType"),
        ('{ "targetType": ["role", 7] }', "string", "targetType"),
        ('{ "targetType": "role", "targetSubTypes": [] }', "string", "targetSubTypes"),
        ('{ "targetType": "role", "targetSubTypes": ["*"] }', "string", "targetSubTypes"),
        ('{ "targetType": "role", "targetSubTypes": ["a", "a"] }', "string", "targetSubTypes"),
        ('{ "targetType": "role", "sameSystem": true }', "string", "wrongSystemCode"),
        ('{ "targetType": "role", "wrongSystemCode": "ERR_X" }', "string", "wrongSystemCode"),
        (
            '{ "targetType": "role", "fieldPath": true, "sameSystem": true, "wrongSystemCode": "ERR_X" }',
            "string", "fieldPath and sameSystem",
        ),
        ('{ "targetType": "role", "errorCode": "bad" }', "string", "loader code"),
        ('{ "targetType": "role", "errorCode": "ERR_X\\n" }', "string", "loader code"),
        ('{ "targetType": "role", "targetSubType": "rdb" }', "string", 'unknown key "targetSubType"'),
        ('{ "targetType": "role", "fieldPath": "yes" }', "string", "fieldPath must be a boolean"),
        ('[ "role" ]', "string", "ref must be an object"),
    ],
)
def test_the_reader_refuses_a_facet_the_format_does_not_allow(reference: str, sub_type: str, why: str) -> None:
    with pytest.raises(ValueError) as exc:
        SpecMetamodelReader._from_definitions(_with_ref(reference, sub_type))
    assert why in str(exc.value)
    assert 'attr "to" on "widget.x"' in str(exc.value)


def test_the_reader_lowers_a_target_type_list_as_written() -> None:
    schema = _registry().attr_schema("app", "service", "uses")
    assert schema is not None and schema.ref is not None
    assert schema.ref.target_type == ("role", "resource")


def test_the_reader_refuses_a_facet_on_a_structural_child() -> None:
    text = """
        { "provider": "bad", "types": [ { "type": "widget", "subType": "x", "description": "x", "children": [
          { "type": "role", "subType": "*", "name": "*", "min": 0, "max": null, "ref": { "targetType": "role" } }
        ] } ] }
    """
    with pytest.raises(ValueError, match="only an attr may be a reference"):
        SpecMetamodelReader._from_definitions(text)


def test_the_reader_refuses_a_facet_on_a_structural_child_of_an_extends_entry() -> None:
    text = """
        { "provider": "bad", "extends": [ { "type": "widget", "subType": "x", "children": [
          { "type": "role", "subType": "*", "name": "*", "min": 0, "max": null, "ref": { "targetType": "role" } }
        ] } ] }
    """
    with pytest.raises(ValueError, match="only an attr may be a reference"):
        SpecMetamodelReader._from_definitions(text)
    with pytest.raises(ValueError, match="only an attr may be a reference"):
        _extends_targets(json.loads(text))


def test_the_reader_carries_a_facet_on_a_types_entry_attr() -> None:
    reader = SpecMetamodelReader._from_definitions(
        _with_ref('{ "targetType": "role", "targetSubTypes": ["b", "a"] }')
    )
    entry = reader.attr_doc("widget", "x", "to")
    assert entry is not None and entry.ref is not None
    assert entry.ref.target_sub_types == ("b", "a")


# The seven attributes that carry a facet in the core definitions. Only core's four older
# references carry one (spec/metamodel-definitions.md, "Existing references keep their codes"),
# each naming its existing code.
_CORE_FACETS = sorted(
    [
        ("field", "map", "objectRef", False, "ERR_UNRESOLVED_OBJECT_REF"),
        ("field", "object", "objectRef", False, "ERR_UNRESOLVED_OBJECT_REF"),
        ("identity", "reference", "references", True, "ERR_INVALID_REFERENCE"),
        ("relationship", "aggregation", "objectRef", False, "ERR_INVALID_RELATIONSHIP"),
        ("relationship", "association", "objectRef", False, "ERR_INVALID_RELATIONSHIP"),
        ("relationship", "base", "objectRef", False, "ERR_INVALID_RELATIONSHIP"),
        ("relationship", "composition", "objectRef", False, "ERR_INVALID_RELATIONSHIP"),
    ]
)


def test_the_core_definitions_declare_exactly_the_four_core_references() -> None:
    registry = compose_registry(list(_BASE_PROVIDERS))
    found = []
    for definition in registry._defs.values():  # noqa: SLF001 (no public iterator)
        for a in definition.attrs:
            if a.ref is not None:
                assert a.ref.target_type == "object"
                assert a.ref.target_sub_types is None and not a.ref.same_system
                found.append((definition.type, definition.sub_type, a.name, a.ref.field_path, a.ref.error_code))
    assert sorted(found) == _CORE_FACETS
    assert all(a.ref is None for a in registry.get_common_attrs())


# ---------------------------------------------------------------------------
# The loader
# ---------------------------------------------------------------------------


def test_a_valid_model_loads_clean() -> None:
    _clean(_load(_model()))


def test_a_role_and_an_app_both_named_api_the_lookup_is_kind_typed() -> None:
    r = _load(_model("          - app.service: { name: worker, runsAs: api, calls: [api, Parcels.api] }"))
    _clean(r)
    worker = _at(r.root, "Parcels", "worker")
    # runsAs targets a role: the role `api`, not the app `api`.
    target = ref_target(worker, "runsAs")
    assert target is not None and target.type == "role"
    assert worker.get_meta_attr("runsAs") == "acme::Parcels.api"
    # calls targets an app: both spellings bind the app `api`.
    assert worker.get_meta_attr("calls") == ["acme::Parcels.api", "acme::Parcels.api"]
    app_api = _at(r.root, "Parcels", "app:api")
    assert all(t is app_api for t in _bound_all(worker, "calls"))


def test_unresolved_a_value_naming_no_node() -> None:
    r = _load(_model("          - app.service: { name: worker, calls: [nobody] }"))
    assert _codes(r) == ["ERR_REF_UNRESOLVED"]
    assert r.errors[0].code is ErrorCode.ERR_REF_UNRESOLVED
    assert '@calls "nobody"' in r.errors[0].message


def test_wrong_kind_normative_case_a() -> None:
    r = _load(_model("          - app.service: { name: worker, runsAs: db }"))
    assert _codes(r) == ["ERR_REF_WRONG_KIND"]
    assert r.errors[0].code is ErrorCode.ERR_REF_WRONG_KIND
    assert "resource.rdb" in r.errors[0].message


def test_unresolved_normative_case_b() -> None:
    assert _codes(_load(_model("          - app.service: { name: worker, runsAs: nobody }"))) == [
        "ERR_REF_UNRESOLVED"
    ]


def test_wrong_kind_when_two_top_level_nodes_of_other_types_share_the_name() -> None:
    outside = "    - system.software: { name: Shared }\n    - deployment.test: { name: Shared }"
    r = _load(_model("          - app.service: { name: worker, runsAs: Shared }", outside))
    assert _codes(r) == ["ERR_REF_WRONG_KIND"]


def test_wrong_subtype_a_grant_rdb_naming_a_resource_queue() -> None:
    r = _load(_model(
        "          - role.service:\n"
        "              name: mover\n"
        "              children:\n"
        "                - grant.rdb: { name: g2, resource: jobs }"
    ))
    assert _codes(r) == ["ERR_REF_WRONG_KIND"]
    assert "resource.queue" in r.errors[0].message
    assert 'system "acme::Parcels"' in r.errors[0].message


_CROSSES = (
    "          - role.service:\n"
    "              name: auditor\n"
    "              children:\n"
    "                - grant.rdb: { name: g3, resource: Ledger.books }"
)


def test_crosses_system_raises_the_facet_wrong_system_code() -> None:
    r = _load(_model(_CROSSES))
    assert _codes(r) == ["ERR_GRANT_CROSSES_SYSTEM"]
    # The systems vocabulary's wrong-system code is a built-in member (ADR-0070).
    assert r.errors[0].code is ErrorCode.ERR_GRANT_CROSSES_SYSTEM
    assert 'system "acme::Ledger"' in r.errors[0].message


def test_a_provider_code_is_named_in_the_error_repr() -> None:
    err = MetaError("x", ErrorCode.ERR_UNKNOWN, provider_code="ERR_TEST_ROLE")
    assert err.code_name == "ERR_TEST_ROLE"
    assert "ERR_TEST_ROLE" in repr(err)
    assert MetaError("y", ErrorCode.ERR_REF_UNRESOLVED).code_name == "ERR_REF_UNRESOLVED"


def test_a_shared_model_refusal_keeps_the_provider_code(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # build_shared_model composes the default bundle under the test provider; take the
    # systems pack out, since the test vocabulary reuses its type names.
    monkeypatch.setattr("metaobjects.shared_model.core_providers", _BASE_PROVIDERS)
    file = tmp_path / "systems.yaml"
    file.write_text(_model(_CROSSES), encoding="utf-8")
    with pytest.raises(ValueError) as exc:
        build_shared_model("acme", [file], ["acme::*"], providers=[_test_provider()])
    assert "): ERR_GRANT_CROSSES_SYSTEM: " in str(exc.value)


def test_fmt_refuses_an_unloadable_project_naming_the_provider_code(tmp_path: Path) -> None:
    file = tmp_path / "systems.yaml"
    file.write_text(_model(_CROSSES), encoding="utf-8")
    providers = [*_BASE_PROVIDERS, _test_provider()]
    result = fmt_run(
        [file], [file], {}, compose_registry(providers), [], check=True, providers=list(providers)
    )
    assert result.fatal is not None
    assert "  ERR_GRANT_CROSSES_SYSTEM: " in result.fatal


def test_a_facet_error_code_replaces_both_default_codes() -> None:
    outside = (
        "    - deployment.test: { name: d1, anyRole: Parcels.nobody }\n"
        "    - deployment.test: { name: d2, anyRole: Parcels.db }"
    )
    assert _codes(_load(_model("", outside))) == ["ERR_TEST_ROLE", "ERR_TEST_ROLE"]


def test_system_child_and_pkg_system_child_resolve_from_outside_any_system() -> None:
    r = _load(_model("", "    - deployment.test: { name: d1, app: Parcels.api, anyRole: acme::Ledger.clerk }"))
    _clean(r)
    d1 = _at(r.root, "d1")
    target = ref_target(d1, "app")
    assert target is not None and target.type == "app"
    assert d1.get_meta_attr("app") == "acme::Parcels.api"
    assert d1.get_meta_attr("anyRole") == "acme::Ledger.clerk"
    assert _bound_to(d1, "anyRole") is _at(r.root, "Ledger", "clerk")


def test_a_bare_value_from_outside_a_system_does_not_see_inside_one() -> None:
    assert _codes(_load(_model("", "    - deployment.test: { name: d1, app: web }"))) == ["ERR_REF_UNRESOLVED"]


def test_same_system_from_a_node_outside_any_system_fails_with_wrong_system_code() -> None:
    r = _load(_model("", "    - deployment.test: { name: d1, pinnedRole: Parcels.api }"))
    assert _codes(r) == ["ERR_TEST_OUTSIDE"]
    assert "a node outside any system" in r.errors[0].message


def test_an_intermediate_segment_shared_by_two_children_is_ambiguous() -> None:
    # `Parcels.api.g1`: `api` names both a role and an app under Parcels.
    r = _load(_model("", "    - deployment.test: { name: d1, app: Parcels.api.g1 }"))
    assert _codes(r) == ["ERR_REF_UNRESOLVED"]


def test_an_over_dropping_parent_relative_value_is_a_bad_attr_value() -> None:
    r = _load(_model("", '    - deployment.test: { name: d1, app: "..::..::Parcels.api" }'))
    assert _codes(r) == ["ERR_BAD_ATTR_VALUE"]
    assert "climbs above the root package" in r.errors[0].message


# ---------------------------------------------------------------------------
# Inheritance and canonical spelling
# ---------------------------------------------------------------------------


def _round_trip(yaml: str, referrer: list[str], attr: str, target: list[str]) -> object:
    """Load, serialize canonically, reload: the reloaded model loads clean and *attr* on the
    node at *referrer* names the node at *target* in both trees. Returns the value written."""
    first = _load(yaml)
    _clean(first)
    assert _bound_to(_at(first.root, *referrer), attr) is _at(first.root, *target)
    second = _load(canonical_serialize(first.root), MetaDataFormat.JSON)
    _clean(second)
    assert _bound_to(_at(second.root, *referrer), attr) is _at(second.root, *target)
    return _at(second.root, *referrer).get_meta_attr(attr)


def test_an_inherited_reference_is_looked_up_where_it_was_written() -> None:
    # Ledger has no role `api`: `web` inherits `runsAs: api` from Parcels' `base`.
    r = _load("""
metadata.root:
  package: acme
  children:
    - system.software:
        name: Parcels
        children:
          - role.service: { name: api }
          - app.service: { name: base, runsAs: api }
    - system.software:
        name: Ledger
        children:
          - app.service: { name: web, extends: acme::Parcels.base }
""")
    _clean(r)
    assert ref_target(_at(r.root, "Ledger", "web"), "runsAs") is _at(r.root, "Parcels", "api")


def test_an_inherited_same_system_reference_is_judged_where_it_was_written() -> None:
    # Ledger has its own role `api`, but `web`'s `runsAs: api` was written in Parcels.
    r = _load("""
metadata.root:
  package: acme
  children:
    - system.software:
        name: Parcels
        children:
          - role.service: { name: api }
          - app.service: { name: base, runsAs: api }
    - system.software:
        name: Ledger
        children:
          - role.service: { name: api }
          - app.service: { name: web, extends: acme::Parcels.base }
""")
    _clean(r)
    assert ref_target(_at(r.root, "Ledger", "web"), "runsAs") is _at(r.root, "Parcels", "role:api")


def _inheriting(extra: str) -> str:
    return f"""
metadata.root:
  package: acme
  children:
    - system.software:
        name: Parcels
        children:
          - role.service: {{ name: clerk }}
    - system.software:
        name: Ledger
        extends: Parcels
        children:
          - app.service: {{ name: web, runsAs: clerk }}
{extra}
"""


def test_an_inherited_child_keeps_the_path_it_was_addressed_by_and_is_in_that_system() -> None:
    written = _round_trip(
        _inheriting("    - deployment.test: { name: d1, anyRole: Ledger.clerk }"),
        ["d1"], "anyRole", ["Parcels", "clerk"],
    )
    assert written == "acme::Ledger.clerk"
    # `web` reaches the inherited `clerk` through its own system, so sameSystem holds.
    r = _load(_inheriting(""))
    _clean(r)
    assert _at(r.root, "Ledger", "web").get_meta_attr("runsAs") == "acme::Ledger.clerk"


def test_a_path_through_a_shared_intermediate_name_keeps_the_value_as_written() -> None:
    written = _round_trip(
        """
metadata.root:
  package: acme
  children:
    - system.software:
        name: Parcels
        children:
          - app.service: { name: api }
          - role.service:
              name: api
              children:
                - resource.rdb: { name: local }
                - grant.rdb: { name: g1, resource: local }
""",
        ["Parcels", "role:api", "g1"], "resource", ["Parcels", "role:api", "local"],
    )
    assert written == "local"


def test_a_top_level_key_shared_by_two_types_keeps_the_value_as_written() -> None:
    written = _round_trip(
        """
metadata.root:
  package: acme
  children:
    - deployment.test: { name: Shared }
    - system.software:
        name: Shared
        children:
          - role.service: { name: r }
          - app.service: { name: a, runsAs: r }
""",
        ["system:Shared", "a"], "runsAs", ["system:Shared", "r"],
    )
    assert written == "r"


def test_a_root_absolute_value_a_container_child_would_shadow_keeps_its_root_prefix() -> None:
    written = _round_trip(
        """
metadata.root:
  children:
    - app.service: { name: api }
    - system.software:
        name: S
        children:
          - app.service: { name: api }
          - app.service: { name: worker, calls: ["::api"] }
""",
        ["S", "worker"], "calls", ["app:api"],
    )
    assert written == ["::api"]


def test_a_field_path_value_names_a_top_level_target_never_a_container_child() -> None:
    r = _load(_model("          - app.service: { name: worker, reads: db.name }", "    - resource.rdb: { name: db }"))
    _clean(r)
    worker = _at(r.root, "Parcels", "worker")
    assert ref_target(worker, "reads") is _at(r.root, "db")
    assert worker.get_meta_attr("reads") == "acme::db.name"


def test_a_facet_attribute_named_like_a_core_reference_is_bound_by_its_facet() -> None:
    r = _load(_model("", "    - deployment.test: { name: d1, via: Parcels.api }"))
    _clean(r)
    d1 = _at(r.root, "d1")
    target = ref_target(d1, "via")
    assert target is not None and target.type == "role"
    assert d1.get_meta_attr("via") == "acme::Parcels.api"


# ---------------------------------------------------------------------------
# The core object references keep their codes and hints
# ---------------------------------------------------------------------------


def test_a_wrong_kind_object_reference_still_suggests_the_object_in_another_package() -> None:
    # `@objectRef: Address` names the field itself only by its container's own name; the
    # object `Address` exists only in package `common`.
    r = _load("""
metadata.root:
  children:
    - object.value: { name: Address, package: common, children: [ { field.string: { name: street } } ] }
    - object.value:
        name: Order
        package: shop
        children:
          - field.object: { name: Address, objectRef: Address }
""")
    assert _codes(r) == ["ERR_UNRESOLVED_OBJECT_REF"]
    assert 'An object named "Address" exists in: common::Address.' in r.errors[0].message


def test_a_parent_relative_references_value_still_suggests_the_object_in_another_package() -> None:
    # ADR-0059 section 2: `..::Address.id` from `acme::shop` names `acme::Address`; only
    # `common::Address` exists.
    r = _load("""
metadata.root:
  children:
    - object.value: { name: Address, package: common, children: [ { field.string: { name: id } } ] }
    - object.entity:
        name: Order
        package: acme::shop
        children:
          - field.long: { name: id }
          - field.string: { name: addressId }
          - identity.primary: { name: pk, fields: [id] }
          - identity.reference: { name: address, fields: [addressId], references: "..::Address.id" }
""")
    assert _codes(r) == ["ERR_INVALID_REFERENCE"]
    assert 'An object named "Address" exists in: common::Address.' in r.errors[0].message


def test_a_parent_relative_references_value_resolves_its_owner() -> None:
    r = _load("""
metadata.root:
  children:
    - object.entity:
        name: Address
        package: acme
        children:
          - field.long: { name: id }
          - identity.primary: { name: pk, fields: [id] }
    - object.entity:
        name: Order
        package: acme::shop
        children:
          - field.long: { name: id }
          - field.long: { name: addressId }
          - identity.primary: { name: pk, fields: [id] }
          - identity.reference: { name: address, fields: [addressId], references: "..::Address.id" }
""")
    _clean(r)
    reference = _at(r.root, "Order", "address")
    assert ref_target(reference, "references") is _at(r.root, "Address")
    assert reference.get_meta_attr("references") == "acme::Address.id"


# ---------------------------------------------------------------------------
# The registry manifest
# ---------------------------------------------------------------------------


def _manifest_attr(manifest: dict, type_: str, sub_type: str, name: str) -> dict:
    t = next(t for t in manifest["types"] if t["type"] == type_ and t["subType"] == sub_type)
    return next(a for a in t["attrs"] if a["name"] == name)


def test_the_manifest_writes_ref_only_on_an_attribute_that_has_one_in_the_fixed_key_order() -> None:
    manifest = json.loads(emit_registry_manifest(_registry()))
    resource = _manifest_attr(manifest, "grant", "rdb", "resource")
    assert list(resource) == ["name", "valueType", "isArray", "required", "ref", "description"]
    assert json.dumps(resource["ref"], separators=(",", ":")) == (
        '{"targetType":"resource","targetSubTypes":["rdb"],"sameSystem":true,'
        '"wrongSystemCode":"ERR_GRANT_CROSSES_SYSTEM"}'
    )
    assert json.dumps(_manifest_attr(manifest, "deployment", "test", "anyRole")["ref"], separators=(",", ":")) == (
        '{"targetType":"role","errorCode":"ERR_TEST_ROLE"}'
    )
    assert json.dumps(_manifest_attr(manifest, "app", "service", "reads")["ref"], separators=(",", ":")) == (
        '{"targetType":"resource","fieldPath":true}'
    )


def test_an_attribute_with_no_facet_writes_no_ref_key() -> None:
    # One "ref" per facet in the core definitions, and none anywhere else.
    manifest = emit_registry_manifest(compose_registry(list(_BASE_PROVIDERS)))
    assert manifest.count('"ref"') == len(_CORE_FACETS)


def test_the_shipped_systems_definition_declares_the_systems_references() -> None:
    registry = compose_registry(list(core_providers))
    found = sorted(
        {
            (d.type, a.name, a.ref.target_type)
            for d in registry._defs.values()  # noqa: SLF001 (no public iterator)
            if d.type in {"organization", "system", "app", "build", "resource", "role", "grant", "credential"}
            for a in d.attrs
            if a.ref is not None
        }
    )
    assert found == [
        ("app", "extracts", "object"),
        ("app", "onEvents", "operation"),
        ("app", "onFiles", "resource"),
        ("app", "onMessages", "resource"),
        ("app", "provides", "api"),
        ("app", "runsAs", "role"),
        ("credential", "issuerOrganization", "organization"),
        ("credential", "issuerSystem", "system"),
        ("grant", "api", "api"),
        ("grant", "credential", "credential"),
        ("grant", "operations", "operation"),
        ("grant", "resource", "resource"),
        ("resource", "carries", "api"),
        ("role", "credential", "credential"),
        ("role", "heldBy", ("organization", "system")),
        ("role", "holds", "role"),
        ("role", "memberOf", "role"),
        ("system", "owner", "organization"),
    ]


# ---------------------------------------------------------------------------
# A list of target types
# ---------------------------------------------------------------------------


def _deploy(holder: str, extra_top: str = "") -> str:
    return f"""
metadata.root:
  package: acme
  children:
    - system.software:
        name: Ledger
        children:
          - app.service: {{ name: web }}
    - app.service: {{ name: Feeds }}
{extra_top}
    - deployment.test: {{ name: d1, holder: {holder} }}
"""


@pytest.mark.parametrize(("holder", "type_"), [("Ledger", "system"), ("Feeds", "app"), ("Ledger.web", "app")])
def test_a_value_resolves_to_a_node_of_any_listed_type(holder: str, type_: str) -> None:
    r = _load(_deploy(holder))
    _clean(r)
    target = ref_target(_at(r.root, "d1"), "holder")
    assert target is not None and target.type == type_


def test_a_node_of_an_unlisted_type_is_the_wrong_kind_and_the_message_lists_every_type() -> None:
    r = _load(
        """
metadata.root:
  package: acme
  children:
    - resource.rdb: { name: Store }
    - deployment.test: { name: d1, holder: Store }
"""
    )
    assert _codes(r) == ["ERR_REF_WRONG_KIND"]
    assert "not a system or an app of subtype software or service" in r.errors[0].message


def test_target_sub_types_narrows_whichever_listed_type_the_value_resolves_to() -> None:
    # ``holder`` lists app and system, narrowed to service and software. An app.service
    # passes; an app.job is a listed type with an unlisted subtype, so it is the wrong kind.
    jobs = "    - app.job: { name: Jobs }"
    _clean(_load(_deploy("Feeds", jobs)))
    r = _load(_deploy("Jobs", jobs))
    assert _codes(r) == ["ERR_REF_WRONG_KIND"]
    assert "not a system or an app of subtype software or service" in r.errors[0].message


def test_two_listed_types_sharing_the_name_at_the_top_level_are_ambiguous() -> None:
    r = _load(_deploy("Shared", "    - system.software: { name: Shared }\n    - app.service: { name: Shared }"))
    assert _codes(r) == ["ERR_REF_UNRESOLVED"]
    assert 'ambiguous: it names both system.software "Shared" and app.service "Shared"' in r.errors[0].message


def test_two_listed_types_sharing_the_name_in_a_container_are_ambiguous_but_a_nearer_container_shadows() -> None:
    def model(uses: str) -> str:
        return f"""
metadata.root:
  package: acme
  children:
    - system.software:
        name: Ledger
        children:
          - role.service: {{ name: shared }}
          - resource.rdb: {{ name: shared }}
          - app.service: {{ name: web, uses: {uses} }}
    - resource.rdb: {{ name: top }}
"""

    assert _codes(_load(model("shared"))) == ["ERR_REF_UNRESOLVED"]
    assert _codes(_load(model("top"))) == []


def test_the_manifest_writes_a_target_type_list_sorted() -> None:
    manifest = json.loads(emit_registry_manifest(_registry()))
    holder = _manifest_attr(manifest, "deployment", "test", "holder")
    assert json.dumps(holder["ref"]) == json.dumps(
        {"targetType": ["app", "system"], "targetSubTypes": ["service", "software"]}
    )


def test_single_type_with_subtype_keeps_indefinite_article() -> None:
    missing = _load(_model().replace("grant.rdb: { name: g1, resource: db }", "grant.rdb: { name: g1, resource: Missing }"))
    assert _codes(missing) == ["ERR_REF_UNRESOLVED"]
    assert "does not resolve to a resource.rdb." in missing.errors[0].message

    wrong = _load(_model().replace("grant.rdb: { name: g1, resource: db }", "grant.rdb: { name: g1, resource: jobs }"))
    assert _codes(wrong) == ["ERR_REF_WRONG_KIND"]
    assert "not a resource.rdb." in wrong.errors[0].message

    loader = MetaDataLoader(strict=True)
    vowel = loader.load([InMemoryStringSource("""
metadata.root:
  package: acme
  children:
    - system.software:
        name: S
        children:
          - app.job: { name: j, extracts: NoSuchObj }
""", id="vowel.yaml", format=MetaDataFormat.YAML)])
    assert _codes(vowel) == ["ERR_REF_UNRESOLVED"]
    assert "does not resolve to an object.entity or an object.projection." in vowel.errors[0].message
