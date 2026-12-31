from metaobjects.core_types import core_provider
from metaobjects.parser import parse_document
from metaobjects.provider import compose_registry

REG = compose_registry([core_provider])


def test_parses_empty_root() -> None:
    result = parse_document({"metadata.root": {}}, REG, source="x")
    assert not result.errors
    assert result.root.type == "metadata" and result.root.sub_type == "root"
    assert result.root.children() == []


def test_parses_entity_with_fields_and_desugars_identity_fields() -> None:
    doc = {
        "metadata.root": {
            "package": "acme::commerce",
            "children": [
                {"object.entity": {"name": "Product", "children": [
                    {"field.long": {"name": "id"}},
                    {"field.string": {"name": "name"}},
                    {"identity.primary": {"@fields": "id"}},
                ]}}
            ],
        }
    }
    result = parse_document(doc, REG, source="x")
    assert not result.errors
    root = result.root
    assert root.package == "acme::commerce"
    obj = root.children()[0]
    assert obj.name == "Product"
    ident = obj.children()[2]
    assert ident.attr("fields") == ["id"]  # desugared scalar -> array


def test_unknown_type_records_error() -> None:
    result = parse_document({"bogus.thing": {}}, REG, source="x")
    codes = [e.code.name for e in result.errors]
    assert "ERR_UNKNOWN_TYPE" in codes


def test_root_not_metadata_refused_in_json_and_yaml_while_valid_forms_load() -> None:
    from metaobjects.loader.meta_data_loader import MetaDataLoader
    from metaobjects.loader.sources.meta_data_source import InMemoryStringSource, MetaDataFormat

    # Valid bare metadata and explicit metadata.root both stay valid.
    for fmt, text in [
        (MetaDataFormat.JSON, '{"metadata": {"package": "acme", "children": []}}'),
        (MetaDataFormat.JSON, '{"metadata.root": {"package": "acme", "children": []}}'),
        (MetaDataFormat.YAML, "metadata:\n  package: acme\n  children: []\n"),
        (MetaDataFormat.YAML, "metadata.root:\n  package: acme\n  children: []\n"),
    ]:
        ok = MetaDataLoader().load([InMemoryStringSource(text, id="meta.ok", format=fmt)])
        assert ok.errors == []

    # Unknown subtype on metadata stays ERR_UNKNOWN_SUBTYPE.
    bad_sub = MetaDataLoader().load([
        InMemoryStringSource('{"metadata.bogus": {}}', id="meta.bad.json", format=MetaDataFormat.JSON)
    ])
    assert [e.code.name for e in bad_sub.errors] == ["ERR_UNKNOWN_SUBTYPE"]

    # Multi-file: file 1 valid, file 2 missing metadata: wrapper.
    multi = MetaDataLoader().load([
        InMemoryStringSource(
            '{"metadata.root": {"package": "acme", "children": [{"object.entity": {"name": "Order", "children": [{"field.long": {"name": "id"}}, {"identity.primary": {"name": "id", "@fields": ["id"]}}]}}]}}',
            id="meta.order.json",
            format=MetaDataFormat.JSON,
        ),
        InMemoryStringSource(
            "object.entity:\n  name: Customer\n  children:\n    - field.long:\n        name: id\n",
            id="meta.customer.yaml",
            format=MetaDataFormat.YAML,
        ),
    ])
    assert [e.code.name for e in multi.errors] == ["ERR_ROOT_NOT_METADATA"]
    assert "meta.customer.yaml" in multi.errors[0].message
    assert "object.entity" in multi.errors[0].message
    assert "metadata:" in multi.errors[0].message
    assert [c.name for c in multi.root.children()] == ["Order"]
