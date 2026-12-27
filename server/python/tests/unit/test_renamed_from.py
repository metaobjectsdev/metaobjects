"""``@renamedFrom`` (ADR-0076): the grammar of an old name, and a project's own marked attribute.
The load checks are the ``*renamed-from-*`` fixtures in ``fixtures/conformance``."""
from __future__ import annotations

import json
from collections.abc import Callable

import pytest

from metaobjects import NameFacet, format_old_name, parse_old_names, renamed_from_entries
from metaobjects.codegen.orphan_sweep import refused_orphan_message
from metaobjects.core_types import core_providers
from metaobjects.errors import ErrorCode
from metaobjects.loader.meta_data_loader import LoadResult, MetaDataLoader
from metaobjects.loader.sources import InMemoryStringSource
from metaobjects.meta.core.renames.renamed_from import former_name_hints
from metaobjects.meta.meta_data import MetaData
from metaobjects.meta.persistence.source.meta_source import MetaSource
from metaobjects.provider import Provider
from metaobjects.registry import AttrSchema, TypeDefinition


def test_splits_names_at_commas_and_parts_at_dots() -> None:
    assert parse_old_names("public.customers.email ,  crm.clients.mail") == [
        ("public", "customers", "email"),
        ("crm", "clients", "mail"),
    ]


def test_quoted_part_keeps_dots_commas_spaces_and_doubled_quotes() -> None:
    assert parse_old_names('public."a.b, c"."say ""hi"""') == [("public", "a.b, c", 'say "hi"')]


@pytest.mark.parametrize("bad", ["", " ", "a,", ",a", "a..b", ".a", 'a."b', 'a."b"c', 'a.b"c"', '""'])
def test_refuses_unreadable_text(bad: str) -> None:
    assert parse_old_names(bad) is None


@pytest.mark.parametrize("parts", [("public", "customers"), ("a.b", "c,d"), ('q"q', " x ")])
def test_format_writes_what_parse_reads_back(parts: tuple[str, ...]) -> None:
    assert parse_old_names(format_old_name(parts)) == [parts]


def _topic_provider(*, marked: bool) -> Provider:
    """A downstream project's own ``source.topic``."""
    provider = Provider("my-topics", dependencies=("metaobjects-core-types",))
    provider.add(
        TypeDefinition(
            type="source",
            sub_type="topic",
            factory=MetaSource,
            description="A message topic.",
            attrs=[
                AttrSchema(
                    "topic", "string", names=NameFacet("topic") if marked else None,
                    description="The topic's name.",
                )
            ],
        )
    )
    return provider


def _load(*, marked: bool) -> LoadResult:
    doc = {
        "metadata.root": {
            "package": "acme",
            "children": [
                {
                    "object.entity": {
                        "name": "Order",
                        "children": [
                            {"source.topic": {"@topic": "orders", "@renamedFrom": {"topic": "purchases"}}},
                            {"field.long": {"name": "id"}},
                        ],
                    }
                }
            ],
        }
    }
    return MetaDataLoader.from_string(
        json.dumps(doc), providers=[*core_providers, _topic_provider(marked=marked)]
    )


def test_a_projects_own_marked_attribute_is_a_legal_key() -> None:
    result = _load(marked=True)
    assert result.errors == []
    order = result.root.own_children()[0]
    source = next(c for c in order.own_children() if c.type == "source")
    assert [(e.key, e.old_names) for e in renamed_from_entries(source)] == [("topic", (("purchases",),))]


def test_an_unmarked_attribute_is_refused_with_the_legal_keys() -> None:
    [error] = _load(marked=False).errors
    assert error.code == ErrorCode.ERR_BAD_ATTR_VALUE
    assert error.message == (
        "source.topic of 'acme::Order' attribute '@renamedFrom' has the key 'topic', "
        "which is not a name of this item. Legal keys: none."
    )


# -- former names in errors (mirrors TS `describe("formerNameHints")`) ---------------------


def _field(name: str, was: str | None = None) -> dict[str, object]:
    return {"field.string": {"name": name, **({"@renamedFrom": {"name": was}} if was else {})}}


def _value(name: str, children: list[object], was: str | None = None) -> dict[str, object]:
    renamed = {"@renamedFrom": {"name": was}} if was else {}
    return {"object.value": {"name": name, **renamed, "children": children}}


def _root(package: str, children: list[object]) -> str:
    return json.dumps({"metadata.root": {"package": package, "children": children}})


_CRM = _root("acme::crm", [
    _value("Client", [_field("workEmail", "acme::crm::Client.email"), _field("phone")], "acme::crm::Customer"),
    {"object.value": {"name": "Lead", "extends": "Client", "children": [_field("score")]}},
    _value("Order", [_field("total")]),
])


def _hints_for(*documents: str) -> Callable[[str], str]:
    result = MetaDataLoader(strict=True).load(
        [InMemoryStringSource(d, id=f"meta.{i}.json") for i, d in enumerate(documents)]
    )
    assert result.errors == []
    return former_name_hints(result.root)


@pytest.mark.parametrize(
    ("message", "hint"),
    [
        ('"Customer" does not resolve.', " 'Customer' is an old name: it was renamed to 'acme::crm::Client'."),
        ("'..::crm::Customer' does not resolve.", " 'Customer' is an old name: it was renamed to 'acme::crm::Client'."),
        ('"Customer.phone" does not resolve.', " 'Customer.phone' is an old name: it was renamed to 'acme::crm::Client.phone'."),
        ('"Client.email.size" does not resolve.', " 'Client.email' is an old name: it was renamed to 'acme::crm::Client.workEmail'."),
        ('"Client" has no field "email"', ". 'email' is an old name: it was renamed to 'acme::crm::Client.workEmail'."),
        ('"Lead" has no field "email".', " 'email' is an old name: it was renamed to 'acme::crm::Lead.workEmail'."),
        ('"Order" has no field "email".', ""),
        ('"Client" has no field "fax".', ""),
        ("Client has no email.", ""),
        ("'@renamedFrom' key 'name' names 'acme::crm::Client.email'.", ""),
    ],
)
def test_former_name_hint(message: str, hint: str) -> None:
    assert _hints_for(_CRM)(message) == hint


def test_a_name_another_package_uses_now_is_not_called_old() -> None:
    hint = _hints_for(_CRM, _root("acme::shop", [_value("Customer", [_field("nick")])]))
    assert hint('"Customer" is an object.value.') == ""
    assert "'acme::crm::Client'" in hint('"acme::crm::Customer" does not resolve.')


def test_a_model_with_no_rename_says_nothing() -> None:
    assert _hints_for(_root("acme", [_value("A", [_field("b")])]))('"A" has no field "c".') == ""


def test_a_load_error_that_quotes_a_former_name_gives_the_new_one() -> None:
    document = _root("acme::crm", [
        _value("Client", [_field("phone")], "acme::crm::Customer"),
        {"object.value": {"name": "Lead", "extends": "Customer", "children": [_field("score")]}},
    ])
    result = MetaDataLoader(strict=True).load([InMemoryStringSource(document)])
    assert any(
        e.code == ErrorCode.ERR_UNRESOLVED_SUPER
        and e.message.endswith("'Customer' is an old name: it was renamed to 'acme::crm::Client'.")
        for e in result.errors
    ), result.errors


# -- the refused stale-file message --------------------------------------------------------

_CLIENT = " 'acme::crm::Customer' was renamed to 'acme::crm::Client': its files are now generated under that name."
_ORDER = (
    " 'acme::shop::CustomerOrder' was renamed to 'acme::crm::SalesOrder': "
    "its files are now generated under that name."
)


def _renamed_objects() -> MetaData:
    result = MetaDataLoader(strict=True).load([InMemoryStringSource(_root("acme::crm", [
        _value("Client", [_field("label")], "acme::crm::Customer"),
        _value("SalesOrder", [_field("label")], "acme::shop::CustomerOrder"),
        _value("Label", [_field("label")]),
    ]))])
    assert result.errors == []
    return result.root


@pytest.mark.parametrize(
    "file", ["crm/Customer.queries.ts", "crm/customer_queries.py", "useCustomers/CustomerApi.java"]
)
def test_stale_file_with_the_old_name_in_it(file: str) -> None:
    message = refused_orphan_message([file], "g", _renamed_objects())
    assert message.endswith(f"follow a rename).{_CLIENT}")


def test_the_more_exact_old_name_wins_and_each_object_is_named_once() -> None:
    root = _renamed_objects()
    both = ["CustomerOrder.ts", "CustomerOrder.routes.ts"]
    assert refused_orphan_message(both, "g", root).endswith(f"follow a rename).{_ORDER}")
    assert refused_orphan_message(["Customer.ts", "CustomerOrder.ts"], "g", root).endswith(_CLIENT + _ORDER)


def test_an_old_name_only_in_a_directory_or_inside_a_word_says_nothing() -> None:
    paths = ["Customer/Label.ts", "Customerless.ts"]
    assert refused_orphan_message(paths, "g", _renamed_objects()) == refused_orphan_message(paths, "g")
