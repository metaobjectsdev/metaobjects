"""Direct unit tests for the #368 resolution ladder
(``metaobjects.meta.core.relationship.relationship_references``).

Python port of the TS reference suite
(``metadata/test/resolve-relationship-reference.test.ts``) -- exercises
``reference_candidates_for`` / ``resolve_relationship_reference`` directly
against a loaded model, rather than only through the loader's error output
(see ``test_relationship_m2m_validation.py`` for the loader-integration
tests covering rule (d) / rule (e)).
"""
from __future__ import annotations

import json

from metaobjects import InMemoryStringSource, MetaDataLoader
from metaobjects.meta.core.relationship.relationship_references import (
    reference_candidates_for,
    resolve_relationship_reference,
)
from metaobjects.meta.meta_data import MetaData
from metaobjects.shared.base_types import TYPE_OBJECT

_MATCH_MODEL = {"metadata.root": {"package": "repro", "children": [
    {"object.entity": {"name": "Team", "children": [
        {"field.long": {"name": "id"}},
        {"identity.primary": {"name": "id", "@fields": ["id"]}},
    ]}},
    {"object.entity": {"name": "Match", "children": [
        {"field.long": {"name": "id"}},
        {"field.long": {"name": "homeTeamId"}},
        {"field.long": {"name": "awayTeamId"}},
        {"identity.primary": {"name": "id", "@fields": ["id"]}},
        {"identity.reference": {"name": "homeTeamRef", "@fields": ["homeTeamId"], "@references": "Team"}},
        {"relationship.association": {"name": "homeTeam", "@objectRef": "Team", "@cardinality": "one"}},
        {"identity.reference": {"name": "awayTeamRef", "@fields": ["awayTeamId"], "@references": "Team"}},
        {"relationship.association": {"name": "awayTeam", "@objectRef": "Team", "@cardinality": "one"}},
    ]}},
]}}


def _find_object(root: MetaData, name: str) -> MetaData:
    return next(c for c in root.children() if c.type == TYPE_OBJECT and c.name == name)


def _team(holder: MetaData) -> MetaData:
    return _find_object(holder.root(), "Team")


def _load_object(doc: dict, name: str) -> MetaData:
    result = MetaDataLoader().load([InMemoryStringSource(json.dumps(doc))])
    assert result.errors == [], [e.message for e in result.errors]
    return _find_object(result.root, name)


def _load_match() -> MetaData:
    return _load_object(_MATCH_MODEL, "Match")


def test_enumerates_every_candidate_reference_for_the_target() -> None:
    match = _load_match()
    candidates = reference_candidates_for(match, _team(match))
    assert [c.name for c in candidates] == ["homeTeamRef", "awayTeamRef"]


def test_an_unbound_target_matches_no_candidate() -> None:
    assert reference_candidates_for(_load_match(), None) == []


def test_name_pairing_resolves_each_association_to_its_own_reference() -> None:
    match = _load_match()
    home = resolve_relationship_reference(match, "homeTeam", _team(match))
    away = resolve_relationship_reference(match, "awayTeam", _team(match))
    assert home is not None and home.name == "homeTeamRef"
    assert away is not None and away.name == "awayTeamRef"


def test_source_ref_field_wins_over_name_pairing() -> None:
    match = _load_match()
    resolved = resolve_relationship_reference(match, "homeTeam", _team(match), "awayTeamId")
    assert resolved is not None and resolved.name == "awayTeamRef"


def test_a_single_candidate_resolves_regardless_of_name() -> None:
    doc = {"metadata.root": {"package": "repro", "children": [
        {"object.entity": {"name": "Team", "children": [
            {"field.long": {"name": "id"}},
            {"identity.primary": {"name": "id", "@fields": ["id"]}},
        ]}},
        {"object.entity": {"name": "Match", "children": [
            {"field.long": {"name": "id"}},
            {"field.long": {"name": "winnerFk"}},
            {"identity.primary": {"name": "id", "@fields": ["id"]}},
            {"identity.reference": {"name": "anythingAtAll", "@fields": ["winnerFk"], "@references": "Team"}},
            {"relationship.association": {"name": "champion", "@objectRef": "Team", "@cardinality": "one"}},
        ]}},
    ]}}
    match = _load_object(doc, "Match")
    resolved = resolve_relationship_reference(match, "champion", _team(match))
    assert resolved is not None and resolved.name == "anythingAtAll"


def test_unpairable_names_return_none_rather_than_guessing() -> None:
    # #368 rule (e) flags this fixture as a load error -- it's the exact
    # ambiguity the ladder returning None exists to surface. Load with the
    # merge/validation pipeline still run (errors non-empty is expected
    # here), then assert the ladder's return value directly.
    doc = {"metadata.root": {"package": "repro", "children": [
        {"object.entity": {"name": "Team", "children": [
            {"field.long": {"name": "id"}},
            {"identity.primary": {"name": "id", "@fields": ["id"]}},
        ]}},
        {"object.entity": {"name": "Match", "children": [
            {"field.long": {"name": "id"}},
            {"field.long": {"name": "alphaFk"}},
            {"field.long": {"name": "betaFk"}},
            {"identity.primary": {"name": "id", "@fields": ["id"]}},
            {"identity.reference": {"name": "alphaRef", "@fields": ["alphaFk"], "@references": "Team"}},
            {"identity.reference": {"name": "betaRef", "@fields": ["betaFk"], "@references": "Team"}},
            {"relationship.association": {"name": "winner", "@objectRef": "Team", "@cardinality": "one"}},
        ]}},
    ]}}
    result = MetaDataLoader().load([InMemoryStringSource(json.dumps(doc))])
    assert [e.code.value for e in result.errors] == ["ERR_INVALID_RELATIONSHIP"]
    match = _find_object(result.root, "Match")
    assert resolve_relationship_reference(match, "winner", _team(match)) is None


def test_suffix_stripping_never_applies_to_the_relationship_name() -> None:
    # "valid" must NOT be stripped to "val" and pair with valRef.
    doc = {"metadata.root": {"package": "repro", "children": [
        {"object.entity": {"name": "Team", "children": [
            {"field.long": {"name": "id"}},
            {"identity.primary": {"name": "id", "@fields": ["id"]}},
        ]}},
        {"object.entity": {"name": "Match", "children": [
            {"field.long": {"name": "id"}},
            {"field.long": {"name": "valFk"}},
            {"field.long": {"name": "otherFk"}},
            {"identity.primary": {"name": "id", "@fields": ["id"]}},
            {"identity.reference": {"name": "valRef", "@fields": ["valFk"], "@references": "Team"}},
            {"identity.reference": {"name": "otherRef", "@fields": ["otherFk"], "@references": "Team"}},
            {"relationship.association": {"name": "valid", "@objectRef": "Team", "@cardinality": "one"}},
        ]}},
    ]}}
    result = MetaDataLoader().load([InMemoryStringSource(json.dumps(doc))])
    assert [e.code.value for e in result.errors] == ["ERR_INVALID_RELATIONSHIP"]
    match = _find_object(result.root, "Match")
    assert resolve_relationship_reference(match, "valid", _team(match)) is None


# ---------------------------------------------------------------------------
# The dotted `@references` form — "Team.id" names the same target entity as a
# bare "Team" (spec/metamodel/identity.json documents it). This port used to
# compare the WHOLE attr value, so a dotted reference matched no target: a valid
# dotted model was refused (zero candidates made a declared @sourceRefField look
# unsatisfiable) and a genuinely ambiguous dotted model loaded clean. The other
# three ports head-parse at the first "." and always agreed; only Python did not.
# ---------------------------------------------------------------------------

def _dotted_model(relationship: dict) -> dict:
    return {"metadata.root": {"package": "repro", "children": [
        {"object.entity": {"name": "Team", "children": [
            {"field.long": {"name": "id"}},
            {"identity.primary": {"name": "id", "@fields": ["id"]}},
        ]}},
        {"object.entity": {"name": "Match", "children": [
            {"field.long": {"name": "id"}},
            {"field.long": {"name": "alphaFk"}},
            {"field.long": {"name": "betaFk"}},
            {"identity.primary": {"name": "id", "@fields": ["id"]}},
            {"identity.reference": {"name": "alphaRef", "@fields": ["alphaFk"],
                                    "@references": "Team.id"}},
            {"identity.reference": {"name": "betaRef", "@fields": ["betaFk"],
                                    "@references": "repro::Team.id"}},
            {"relationship.association": relationship},
        ]}},
    ]}}


def test_dotted_references_are_enumerated_as_candidates() -> None:
    doc = _dotted_model({"name": "winner", "@objectRef": "Team",
                         "@cardinality": "one", "@sourceRefField": "alphaFk"})
    match = _load_object(doc, "Match")
    # Both the bare-dotted "Team.id" and the FQN-dotted "repro::Team.id" forms
    # resolve to the entity "Team" — the package separator is never mistaken
    # for the field separator.
    assert [c.name for c in reference_candidates_for(match, _team(match))] == ["alphaRef", "betaRef"]


def test_dotted_references_resolve_through_source_ref_field() -> None:
    doc = _dotted_model({"name": "winner", "@objectRef": "Team",
                         "@cardinality": "one", "@sourceRefField": "betaFk"})
    # Loads clean: the declared FK names a real candidate. Before the head-parse
    # this raised ERR_INVALID_RELATIONSHIP ("names no identity.reference
    # targeting Team. Candidates: .") on a model TypeScript accepted.
    match = _load_object(doc, "Match")
    resolved = resolve_relationship_reference(match, "winner", _team(match), "betaFk")
    assert resolved is not None and resolved.name == "betaRef"


def test_dotted_references_are_still_ambiguous_without_disambiguation() -> None:
    # The other direction: "winner" pairs with neither candidate, so the load
    # must FAIL. Before the head-parse there were zero candidates, rule (e)'s
    # `len(candidates) <= 1` skipped, and the model loaded clean while
    # TypeScript refused it.
    doc = _dotted_model({"name": "winner", "@objectRef": "Team", "@cardinality": "one"})
    result = MetaDataLoader().load([InMemoryStringSource(json.dumps(doc))])
    assert [e.code.value for e in result.errors] == ["ERR_INVALID_RELATIONSHIP"]
    assert "alphaRef(alphaFk), betaRef(betaFk)" in result.errors[0].message
    match = _find_object(result.root, "Match")
    assert resolve_relationship_reference(match, "winner", _team(match)) is None


def test_composite_source_ref_field_picks_later_column_and_refuses_shared() -> None:
    doc = {"metadata.root": {"package": "repro", "children": [
        {"object.entity": {"name": "Hub", "children": [
            {"field.long": {"name": "tenantId"}},
            {"field.long": {"name": "regionId"}},
            {"field.string": {"name": "hubCode"}},
            {"identity.primary": {"name": "pk", "@fields": ["tenantId", "regionId", "hubCode"]}},
        ]}},
        {"object.entity": {"name": "Shipment", "children": [
            {"field.long": {"name": "id"}},
            {"field.long": {"name": "tenantId"}},
            {"field.long": {"name": "regionId"}},
            {"field.string": {"name": "originCode"}},
            {"field.string": {"name": "destCode"}},
            {"identity.primary": {"name": "pk", "@fields": ["id"]}},
            {"identity.reference": {"name": "originRef", "@fields": ["tenantId", "regionId", "originCode"], "@references": "Hub"}},
            {"identity.reference": {"name": "destRef", "@fields": ["tenantId", "regionId", "destCode"], "@references": "Hub"}},
            {"relationship.association": {"name": "departure", "@objectRef": "Hub", "@cardinality": "one", "@sourceRefField": "originCode"}},
            {"relationship.association": {"name": "arrival", "@objectRef": "Hub", "@cardinality": "one", "@sourceRefField": "destCode"}},
            {"relationship.association": {"name": "origin", "@objectRef": "Hub", "@cardinality": "one", "@sourceRefField": "regionId"}},
        ]}},
    ]}}
    result = MetaDataLoader().load([InMemoryStringSource(json.dumps(doc))])
    assert [e.code.value for e in result.errors] == ["ERR_INVALID_RELATIONSHIP"]
    msg = result.errors[0].message
    assert "originRef(tenantId, regionId, originCode)" in msg
    assert "destRef(tenantId, regionId, destCode)" in msg
    assert "only one of them" in msg
    shipment = _find_object(result.root, "Shipment")
    hub = _find_object(result.root, "Hub")
    resolved_origin = resolve_relationship_reference(shipment, "departure", hub, "originCode")
    resolved_dest = resolve_relationship_reference(shipment, "arrival", hub, "destCode")
    assert resolved_origin is not None and resolved_origin.name == "originRef"
    assert resolved_dest is not None and resolved_dest.name == "destRef"
    assert resolve_relationship_reference(shipment, "origin", hub, "regionId") is None
    assert resolve_relationship_reference(shipment, "origin", hub, "tenantId") is None


def test_composite_m2m_directed_self_join_later_column_and_ambiguous() -> None:
    from metaobjects.meta.core.relationship.derive_m2m_fields import derive_m2m_references
    from metaobjects.meta.core.relationship.meta_relationship import MetaRelationship

    def _model(srf: str) -> dict:
        return {"metadata.root": {"package": "repro", "children": [
            {"object.entity": {"name": "Vertex", "children": [
                {"field.long": {"name": "tenantId"}},
                {"field.long": {"name": "vertexId"}},
                {"identity.primary": {"name": "pk", "@fields": ["tenantId", "vertexId"]}},
                {"relationship.association": {"name": "outgoing", "@cardinality": "many", "@objectRef": "Vertex", "@through": "Edge", "@sourceRefField": srf}},
            ]}},
            {"object.entity": {"name": "Edge", "children": [
                {"field.long": {"name": "tenantId"}},
                {"field.long": {"name": "fromVertexId"}},
                {"field.long": {"name": "toVertexId"}},
                {"identity.primary": {"name": "pk", "@fields": ["tenantId", "fromVertexId", "toVertexId"]}},
                {"identity.reference": {"name": "fromRef", "@fields": ["tenantId", "fromVertexId"], "@references": "Vertex"}},
                {"identity.reference": {"name": "toRef", "@fields": ["tenantId", "toVertexId"], "@references": "Vertex"}},
            ]}},
        ]}}

    ok = MetaDataLoader().load([InMemoryStringSource(json.dumps(_model("fromVertexId")))])
    assert ok.errors == []
    vertex = _find_object(ok.root, "Vertex")
    rel = next(c for c in vertex.children() if isinstance(c, MetaRelationship))
    refs = derive_m2m_references(rel, vertex)
    assert refs.source.name == "fromRef" and refs.target.name == "toRef"

    bad = MetaDataLoader().load([InMemoryStringSource(json.dumps(_model("tenantId")))])
    assert [e.code.value for e in bad.errors] == ["ERR_INVALID_RELATIONSHIP"]
    assert "fromRef(tenantId, fromVertexId)" in bad.errors[0].message
    assert "toRef(tenantId, toVertexId)" in bad.errors[0].message
    assert "only one of them" in bad.errors[0].message
