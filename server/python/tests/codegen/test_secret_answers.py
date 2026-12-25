"""A ``@secret`` never leaves through a generated answer. A route strips the credential fields of
the row it sends, a declared operation's entity answer included; a ``@secret`` inside a value
object is sent whole, so the generators that would send it refuse, and nothing else does."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from metaobjects import MetaDataLoader
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generators.entity_model import entity_model
from metaobjects.codegen.generators.router_generator import router_generator
from metaobjects.codegen.generators.service_generator import service_generator
from metaobjects.codegen.generators.service_routes_generator import service_routes_generator
from metaobjects.codegen.runner import run_gen
from metaobjects.codegen.sent_secrets import SecretSentError


def _text(name: str, **extra: Any) -> dict[str, Any]:
    return {"field.string": {"name": name, "@maxLength": 80, **extra}}


def _secret(name: str) -> dict[str, Any]:
    return _text(name, **{"@secret": True})


def _value(name: str, *fields: Any) -> dict[str, Any]:
    return {"object.value": {"name": name, "children": list(fields)}}


def _held(name: str, ref: str, kind: str = "field.object", **extra: Any) -> dict[str, Any]:
    return {kind: {"name": name, "@objectRef": ref, **extra}}


def _entity(name: str, *fields: Any) -> dict[str, Any]:
    return {"object.entity": {"name": name, "children": [
        {"source.rdb": {"@table": f"{name.lower()}s"}},
        {"field.long": {"name": "id"}},
        {"identity.primary": {"name": "pk", "@fields": ["id"]}},
        *fields,
    ]}}


def _query(name: str, output: str, **extra: Any) -> dict[str, Any]:
    return {"api.operational": {"name": "Accounts", "children": [
        {"operation.query": {"name": name, "@outputRef": output, "@permission": "accounts.read", **extra}},
    ]}}


def _gen(tmp_path: Path, model: list[Any], *generators: Any, only: list[str] | None = None) -> dict[str, str]:
    meta = tmp_path / "meta"
    meta.mkdir()
    (meta / "meta.json").write_text(json.dumps({"metadata.root": {"package": "acme::vault", "children": model}}))
    result = MetaDataLoader.from_directory(str(meta))
    assert not result.errors, [e.message for e in result.errors]
    out = tmp_path / "gen"
    run_gen(GenConfig(out_dir=str(out)), result.root, generators=list(generators), entity_filter=only)
    return {str(p.relative_to(out)): p.read_text() for p in out.rglob("*.py")}


_CONTACT = _value("Contact", _text("email"), _secret("pin"))
_NESTED = [_CONTACT, _entity("Account", _held("contact", "Contact"))]


@pytest.mark.parametrize(("path", "model"), [
    ("Account.contact.pin", _NESTED),
    ("Account.contacts.pin", [_CONTACT, _entity("Account", _held("contacts", "Contact", isArray=True))]),
    ("Account.contacts.pin", [_CONTACT, _entity("Account", _held("contacts", "Contact", "field.map"))]),
    ("Account.box.contact.pin",
     [_CONTACT, _value("Box", _held("contact", "Contact")), _entity("Account", _held("box", "Box"))]),
    ("Account.node.pin",
     [_value("Node", _held("next", "Node"), _secret("pin")), _entity("Account", _held("node", "Node"))]),
])
def test_a_route_that_would_send_a_nested_secret_is_refused(tmp_path: Path, path: str, model: list[Any]) -> None:
    with pytest.raises(SecretSentError) as exc:
        _gen(tmp_path, model, entity_model(), router_generator())
    owner = "Node" if "node" in path else "Contact"
    assert str(exc.value) == (
        f'"Account" would send the @secret member "pin" of "{owner}" ({path}): an object inside an answer, or a '
        "value object, is sent whole. Move the secret to the entity, as a field of its own, where the generated "
        "routes leave it out."
    )


def test_an_entity_held_inside_its_own_row_is_sent_whole_and_refused(tmp_path: Path) -> None:
    model = [_entity("Account", _secret("pin"), _held("parent", "Account"))]
    with pytest.raises(SecretSentError, match=r'"pin" of "Account" \(Account\.parent\.pin\)'):
        _gen(tmp_path, model, router_generator())


def test_generating_what_sends_nothing_stays_allowed(tmp_path: Path) -> None:
    assert "Contact.py" in _gen(tmp_path, _NESTED, entity_model())


def test_a_related_row_that_would_carry_a_nested_secret_is_refused(tmp_path: Path) -> None:
    def ref(name: str, field: str, target: str) -> dict[str, Any]:
        return {"identity.reference": {"name": name, "@fields": [field], "@references": target}}

    model = [
        *_NESTED,
        _entity("Team", {"relationship.association": {
            "name": "accounts", "@cardinality": "many", "@objectRef": "Account", "@through": "Seat"}}),
        _entity("Seat", {"field.long": {"name": "teamId"}}, {"field.long": {"name": "accountId"}},
                ref("team", "teamId", "Team"), ref("account", "accountId", "Account")),
    ]
    # Team's own rows hold no secret: only the traversal would send one.
    with pytest.raises(SecretSentError, match=r'^"Team\.accounts" would send the @secret member "pin"'):
        _gen(tmp_path, model, router_generator(), only=["Team"])


def test_a_value_object_field_that_is_itself_secret_is_left_out_whole(tmp_path: Path) -> None:
    model = [_CONTACT, _entity("Account", _held("contact", "Contact", **{"@secret": True}))]
    files = _gen(tmp_path, model, entity_model(), router_generator())
    assert any('hidden=("contact",)' in text for text in files.values())


_SERVICE = (entity_model, service_generator, service_routes_generator)


def test_an_operation_answering_a_secret_member_is_refused(tmp_path: Path) -> None:
    model = [_value("Grant", _text("name"), _secret("token")), _query("getGrant", "Grant")]
    with pytest.raises(SecretSentError, match=r'^operation "getGrant" would send .* "token" of "Grant" \(Grant\.token\)'):
        _gen(tmp_path, model, *(g() for g in _SERVICE))


@pytest.mark.parametrize("many", [False, True])
def test_an_operation_answering_an_entity_leaves_the_credential_out(tmp_path: Path, many: bool) -> None:
    from metaobjects.codegen.runtime.decimal_wire import WireOutput, render_wire

    model = [_entity("Account", _text("name"), _secret("apiKey")),
             _query("findAccount", "Account", **({"@many": True} if many else {}))]
    routes = _gen(tmp_path, model, *(g() for g in _SERVICE))["vault_service_routes.py"]
    constant = next(line for line in routes.splitlines() if line.startswith("_FIND_ACCOUNT_WIRE = "))
    assert ", _FIND_ACCOUNT_WIRE)" in routes
    wire = eval(constant.split(" = ", 1)[1], {"WireOutput": WireOutput})  # noqa: S307 - generated by this test
    row = {"id": 1, "name": "a", "apiKey": "k"}
    assert render_wire([row] if many else row, wire) == ([{"id": 1, "name": "a"}] if many else {"id": 1, "name": "a"})


def test_a_model_printed_whole_shows_no_credential(tmp_path: Path) -> None:
    model = [_entity("Account", _text("name"), _secret("apiKey"), _secret("pin")), _CONTACT]
    files = _gen(tmp_path, model, entity_model())
    for name, cls in (("Account.py", "Account"), ("Account.py", "AccountCreate"), ("Account.py", "AccountPatch"),
                      ("Contact.py", "Contact"), ("Contact.py", "ContactCreate")):
        scope: dict[str, Any] = {"__name__": f"generated_{cls}"}
        exec(compile(files[name], name, "exec"), scope)  # noqa: S102 - generated by this test
        scope[cls].model_rebuild(_types_namespace=scope)
        shown = repr(scope[cls](id=1, name="shown", email="shown", apiKey="hunter2", pin="hunter2"))
        assert "shown" in shown and "hunter2" not in shown
