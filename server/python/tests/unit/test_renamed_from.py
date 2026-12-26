"""``@renamedFrom`` (ADR-0076): the grammar of an old name, and a project's own marked attribute.
The load checks are the ``*renamed-from-*`` fixtures in ``fixtures/conformance``."""
from __future__ import annotations

import json

import pytest

from metaobjects import NameFacet, format_old_name, parse_old_names, renamed_from_entries
from metaobjects.core_types import core_providers
from metaobjects.errors import ErrorCode
from metaobjects.loader.meta_data_loader import LoadResult, MetaDataLoader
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
