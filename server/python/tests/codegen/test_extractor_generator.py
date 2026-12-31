"""Tests for the ``<Name>Extractor`` generator (cross-port extract tier).

The ``extract`` tier sits OVER the existing tolerant extract: it runs the
nested-capable ``extract_<snake>_with_loader``, raises when a ``@required`` field
was lost, and otherwise maps the all-nullable ``<Vo>Extracted`` mirror graph onto the
response value object's own Pydantic model (ADR-0056 — emitted by the entity generator)
via a generated recursive mirror→strict mapper (recursing nested objects +
arrays-of-objects).

ADR-0052 — the tier binds ``@responseRef`` on a ``template.prompt``. The fixture
declares a request shape (``OrderBrief``) and a reply shape (``Order``) that share
no field, so binding the wrong one fails these tests rather than passing by luck.

Mirrors ``test_output_parser_generator.py``'s materialize→import→invoke harness.
The cross-port reference is the TS ``extractor-codegen.test.ts`` (Task 1) and the
Java ``ExtractorCodeGenerator``.
"""
from __future__ import annotations

import json
import re

import metaobjects.core_types  # noqa: F401 — side-effect: registers attr classes
import pytest
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generator import GenContext
from metaobjects.codegen.generators.extractor_generator import (
    ExtractorGenerator,
    extractor_generator,
    render_extractor,
)
from metaobjects.codegen.generators.entity_model import (
    EntityModelGenerator,
    render_entity_model,
)
from metaobjects.codegen.generators.output_parser_generator import OutputParserGenerator
from metaobjects.meta.core.field import field_constants as fc
from metaobjects.meta.core.field.meta_field import MetaField
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.meta_root import MetaRoot
from metaobjects.meta.template import template_constants as tc
from metaobjects.meta.template.meta_template import MetaTemplate
from metaobjects.shared.base_types import (
    SUBTYPE_ROOT,
    TYPE_FIELD,
    TYPE_METADATA,
    TYPE_OBJECT,
    TYPE_TEMPLATE,
)
from metaobjects.shared.structural import KEY_IS_ARRAY
from tests.proof import prove_case


# ---------------------------------------------------------------------------
# Builders — a responding template.prompt "OrderPrompt" whose @responseRef is an
# "Order" reply shape with a REQUIRED single nested object, a REQUIRED
# array-of-objects, a REQUIRED scalar-array, an OPTIONAL scalar, an OPTIONAL
# scalar-array, and an OPTIONAL single nested object. Its @payloadRef is a
# DIFFERENT shape ("OrderBrief"), so every assertion discriminates.
# ---------------------------------------------------------------------------


def _field(name: str, sub: str, **attrs: object) -> MetaField:
    f = MetaField(TYPE_FIELD, sub, name)
    for k, v in attrs.items():
        f.set_attr(k, v)
    return f


def _value_object(name: str, fields: list[MetaField]) -> MetaObject:
    obj = MetaObject(TYPE_OBJECT, "value", name)
    for f in fields:
        obj.add_child(f)
    return obj


def _output_template(name: str, payload_ref: str, *, fmt: str = "json") -> MetaTemplate:
    tmpl = MetaTemplate(TYPE_TEMPLATE, tc.TEMPLATE_SUBTYPE_OUTPUT, name)
    tmpl.set_attr(tc.TEMPLATE_ATTR_PAYLOAD_REF, payload_ref)
    tmpl.set_attr(tc.TEMPLATE_ATTR_TEXT_REF, "tpl/output")
    tmpl.set_attr(tc.TEMPLATE_ATTR_FORMAT, fmt)
    return tmpl


def _responding_prompt(
    name: str,
    payload_ref: str,
    response_ref: str | None,
    *,
    fmt: str = "text",
) -> MetaTemplate:
    """A ``template.prompt``. ``@format`` defaults to ``text`` deliberately — it is the
    syntax of the rendered BODY, and ADR-0053 says the inbound tier must not read it."""
    tmpl = MetaTemplate(TYPE_TEMPLATE, tc.TEMPLATE_SUBTYPE_PROMPT, name)
    tmpl.set_attr(tc.TEMPLATE_ATTR_PAYLOAD_REF, payload_ref)
    if response_ref is not None:
        tmpl.set_attr(tc.TEMPLATE_ATTR_RESPONSE_REF, response_ref)
    tmpl.set_attr(tc.TEMPLATE_ATTR_TEXT_REF, "tpl/prompt")
    tmpl.set_attr(tc.TEMPLATE_ATTR_FORMAT, fmt)
    return tmpl


def _template(root: MetaRoot, name: str) -> MetaTemplate:
    return next(c for c in root.own_children() if c.name == name)


def _order_root() -> MetaRoot:
    customer = _value_object(
        "Customer",
        [_field("name", fc.FIELD_SUBTYPE_STRING, **{fc.FIELD_ATTR_REQUIRED: True})],
    )
    line = _value_object(
        "Line",
        [
            _field("sku", fc.FIELD_SUBTYPE_STRING, **{fc.FIELD_ATTR_REQUIRED: True}),
            _field("qty", fc.FIELD_SUBTYPE_INT, **{fc.FIELD_ATTR_REQUIRED: True}),
        ],
    )
    order = _value_object(
        "Order",
        [
            _field(
                "customer",
                fc.FIELD_SUBTYPE_OBJECT,
                **{fc.FIELD_ATTR_OBJECT_REF: "Customer", fc.FIELD_ATTR_REQUIRED: True},
            ),
            _field(
                "lines",
                fc.FIELD_SUBTYPE_OBJECT,
                **{
                    fc.FIELD_ATTR_OBJECT_REF: "Line",
                    fc.FIELD_ATTR_REQUIRED: True,
                    KEY_IS_ARRAY: True,
                },
            ),
            _field(
                "tags",
                fc.FIELD_SUBTYPE_STRING,
                **{fc.FIELD_ATTR_REQUIRED: True, KEY_IS_ARRAY: True},
            ),
            _field(
                "scores",
                fc.FIELD_SUBTYPE_INT,
                **{fc.FIELD_ATTR_REQUIRED: True, KEY_IS_ARRAY: True},
            ),
            _field(
                "priority",
                fc.FIELD_SUBTYPE_ENUM,
                **{
                    fc.FIELD_ATTR_REQUIRED: True,
                    fc.FIELD_ATTR_VALUES: ["LOW", "HIGH"],
                },
            ),
            _field(
                "labels",
                fc.FIELD_SUBTYPE_ENUM,
                **{
                    fc.FIELD_ATTR_REQUIRED: True,
                    fc.FIELD_ATTR_VALUES: ["A", "B"],
                    KEY_IS_ARRAY: True,
                },
            ),
            _field("note", fc.FIELD_SUBTYPE_STRING),  # optional scalar
            _field(
                "aliases",
                fc.FIELD_SUBTYPE_STRING,
                **{KEY_IS_ARRAY: True},  # optional scalar-array (non-@required)
            ),
            _field(
                "ship_to",
                fc.FIELD_SUBTYPE_OBJECT,
                **{fc.FIELD_ATTR_OBJECT_REF: "Customer"},  # optional single nested
            ),
        ],
    )
    # The REQUEST shape — deliberately disjoint from `Order`, so a generator that
    # bound @payloadRef would emit a wholly different (and failing) graph.
    brief = _value_object(
        "OrderBrief",
        [_field("query", fc.FIELD_SUBTYPE_STRING, **{fc.FIELD_ATTR_REQUIRED: True})],
    )
    tmpl = _responding_prompt("OrderPrompt", "OrderBrief", "Order")
    root = MetaRoot(TYPE_METADATA, SUBTYPE_ROOT, "test")
    root.package = "acme::ai"
    for c in (customer, line, order, brief, tmpl):
        root.add_child(c)
    return root


def _ctx(root: MetaRoot, *, out_dir: str = "/tmp/out") -> GenContext:
    return GenContext(
        entities=[c for c in root.own_children() if isinstance(c, MetaObject)],
        loaded_root=root,
        matches=lambda _e: True,
        config=GenConfig(out_dir=out_dir),
        warn=lambda _m: None,
    )


# ---------------------------------------------------------------------------
# render_extractor — text-level shape assertions.
# ---------------------------------------------------------------------------


def test_render_emits_extract_and_extract_and_mappers() -> None:
    root = _order_root()
    out = render_extractor(_template(root, "OrderPrompt"), root)
    assert out is not None
    # extract returns the response value object's model, routes through the with-loader
    # extract.
    assert "def extract_order_prompt(root, text, opts=None) -> Order:" in out
    assert "extract_lenient_order_prompt_with_loader(root, text, opts)" in out
    assert "if r.report.has_lost_required() or r.report.has_malformed_required():" in out
    # re-exposed extract under the public name, delegating to the nested-capable path.
    assert "def extract_lenient_order_prompt(root, text, opts=None):" in out
    # imports the strict response graph + the with-loader extract.
    assert (
        "from .order_prompt_response_parser import extract_lenient_order_prompt_with_loader"
        in out
    )
    # ADR-0056 — each model comes from the entity generator's own module.
    assert "from .Order import Order" in out
    assert "from .Customer import Customer" in out
    assert "from .Line import Line" in out
    # ADR-0052 — the REQUEST shape is never referenced by the extract tier.
    assert "OrderBrief" not in out
    # one mapper per type in the graph (root + nested).
    assert "def _to_strict_order(" in out
    assert "def _to_strict_customer(" in out
    assert "def _to_strict_line(" in out


def test_render_returns_none_when_response_ref_unresolved() -> None:
    tmpl = _responding_prompt("StrayPrompt", "DoesNotExist", "AlsoMissing")
    root = MetaRoot(TYPE_METADATA, SUBTYPE_ROOT, "test")
    root.add_child(tmpl)
    assert render_extractor(tmpl, root) is None


def test_render_returns_none_when_prompt_declares_no_response_ref() -> None:
    """A prompt that renders outbound and never reads a reply gets no extract tier."""
    payload = _value_object("P", [_field("x", fc.FIELD_SUBTYPE_STRING)])
    tmpl = _responding_prompt("Greet", "P", None)
    root = MetaRoot(TYPE_METADATA, SUBTYPE_ROOT, "test")
    for c in (payload, tmpl):
        root.add_child(c)
    assert render_extractor(tmpl, root) is None


def test_render_returns_none_for_template_output() -> None:
    """The OUTBOUND control: a ``template.output`` parses nothing, whatever its
    ``@format`` says. ADR-0052 — `template.output` renders a document."""
    payload = _value_object("P", [_field("x", fc.FIELD_SUBTYPE_STRING)])
    tmpl = _output_template("ReceiptOut", "P", fmt="json")
    root = MetaRoot(TYPE_METADATA, SUBTYPE_ROOT, "test")
    for c in (payload, tmpl):
        root.add_child(c)
    assert render_extractor(tmpl, root) is None


def test_a_text_bodied_prompt_still_gets_an_extract_tier() -> None:
    """ADR-0053 — the old ``@format ∈ {json,xml}`` gate read the syntax of the
    OUTBOUND body. ``_order_root``'s prompt declares ``@format: text``, and it gets the
    full extract tier because it declares a reply shape."""
    root = _order_root()
    assert _template(root, "OrderPrompt").get_meta_attr(tc.TEMPLATE_ATTR_FORMAT) == "text"
    assert render_extractor(_template(root, "OrderPrompt"), root) is not None


def test_factory_returns_generator_with_expected_name() -> None:
    gen = extractor_generator()
    assert gen.name == "extractor-generator"


def test_generator_emits_one_file_per_responding_prompt() -> None:
    files = ExtractorGenerator().generate(_ctx(_order_root()))
    assert [f.path for f in files] == ["order_prompt_extractor.py"]


# ---------------------------------------------------------------------------
# Compile-and-run — materialize the emitted package, import, invoke.
# ---------------------------------------------------------------------------


def _materialize_package(files: list, tmp_path) -> str:
    import os

    pkg_dir = str(tmp_path / "_gen_pkg")
    os.makedirs(pkg_dir, exist_ok=True)
    open(os.path.join(pkg_dir, "__init__.py"), "w").close()
    for f in files:
        with open(os.path.join(pkg_dir, f.path), "w") as fh:
            fh.write(f.content)
    return pkg_dir


def _import_package(pkg_dir: str, monkeypatch) -> None:
    import importlib
    import sys

    parent = pkg_dir.rsplit("/", 1)[0]
    monkeypatch.syspath_prepend(parent)
    for k in list(sys.modules):
        if k == "_gen_pkg" or k.startswith("_gen_pkg."):
            del sys.modules[k]
    importlib.import_module("_gen_pkg")


def _all_files(root: MetaRoot) -> list:
    return (
        ExtractorGenerator().generate(_ctx(root))
        + OutputParserGenerator().generate(_ctx(root))
        + EntityModelGenerator().generate(_ctx(root))
    )


def test_extract_extracts_dirty_into_strict_payload(tmp_path, monkeypatch) -> None:
    from importlib import import_module

    root = _order_root()
    pkg_dir = _materialize_package(_all_files(root), tmp_path)
    _import_package(pkg_dir, monkeypatch)
    ex = import_module("_gen_pkg.order_prompt_extractor")

    dirty = (
        "Sure, here you go!\n```json\n"
        '{ "customer": {"name": "Ada"}, '
        '"lines": [{"sku":"A","qty":2},{"sku":"B","qty":1}], '
        '"tags": ["x","y"], '
        '"scores": [3, 7], '
        '"priority": "HIGH", '
        '"labels": ["A", "B"] }\n```'
    )
    order = ex.extract_order_prompt(root, dirty)
    # nested single populated + typed.
    assert order.customer.name == "Ada"
    # array-of-objects populated + typed.
    assert len(order.lines) == 2
    assert order.lines[0].sku == "A"
    assert order.lines[1].qty == 1
    # scalar array → list[str], no None elements.
    assert order.tags == ["x", "y"]
    # NON-string scalar array → list[int], coerced per-kind (cross-port parity).
    assert order.scores == [3, 7]
    assert all(isinstance(s, int) for s in order.scores)
    # enum scalar → Literal-typed member (identity through the mapper).
    assert order.priority == "HIGH"
    # enum array → list[Literal[...]] (string-list path, NOT collapsed to a scalar).
    assert order.labels == ["A", "B"]
    # optional nested absent → None.
    assert order.ship_to is None
    # optional scalar-array absent → None (the `if m.f is not None else None` branch).
    assert order.aliases is None
    prove_case("own/extractor")


def test_extract_populates_optional_nested_when_present(tmp_path, monkeypatch) -> None:
    """Exercise the OPTIONAL single-nested PRESENT branch:
    ``(_to_strict_customer(m.ship_to) if m.ship_to is not None else None)``."""
    from importlib import import_module

    root = _order_root()
    pkg_dir = _materialize_package(_all_files(root), tmp_path)
    _import_package(pkg_dir, monkeypatch)
    ex = import_module("_gen_pkg.order_prompt_extractor")

    dirty = (
        "Sure, here you go!\n```json\n"
        '{ "customer": {"name": "Ada"}, '
        '"lines": [{"sku":"A","qty":2}], '
        '"tags": ["x"], '
        '"scores": [3], '
        '"priority": "LOW", '
        '"labels": ["A"], '
        '"ship_to": {"name": "Grace"} }\n```'
    )
    order = ex.extract_order_prompt(root, dirty)
    # optional nested PRESENT → mapped through _to_strict_customer + strictly typed.
    assert order.ship_to is not None
    assert order.ship_to.name == "Grace"
    assert isinstance(order.ship_to, type(order.customer))


def test_extract_populates_optional_scalar_array_when_present(
    tmp_path, monkeypatch
) -> None:
    """Exercise the OPTIONAL scalar-array PRESENT branch:
    ``[x for x in m.aliases if x is not None] if m.aliases is not None else None``."""
    from importlib import import_module

    root = _order_root()
    pkg_dir = _materialize_package(_all_files(root), tmp_path)
    _import_package(pkg_dir, monkeypatch)
    ex = import_module("_gen_pkg.order_prompt_extractor")

    dirty = (
        "Sure, here you go!\n```json\n"
        '{ "customer": {"name": "Ada"}, '
        '"lines": [{"sku":"A","qty":2}], '
        '"tags": ["x"], '
        '"scores": [3], '
        '"priority": "LOW", '
        '"labels": ["A"], '
        '"aliases": ["ada", "lovelace"] }\n```'
    )
    order = ex.extract_order_prompt(root, dirty)
    # optional scalar-array PRESENT → populated list[str].
    assert order.aliases == ["ada", "lovelace"]
    assert all(isinstance(a, str) for a in order.aliases)


def test_extract_raises_on_lost_required(tmp_path, monkeypatch) -> None:
    from importlib import import_module

    root = _order_root()
    pkg_dir = _materialize_package(_all_files(root), tmp_path)
    _import_package(pkg_dir, monkeypatch)
    ex = import_module("_gen_pkg.order_prompt_extractor")

    # missing the required `customer` (and tags) → lost-required → raises.
    with pytest.raises(ValueError, match="lost required"):
        ex.extract_order_prompt(root, '{ "lines": [] }')


def test_extract_raises_on_malformed_required(tmp_path, monkeypatch) -> None:
    """A required field PRESENT but unusable (an undeclared enum member) is MALFORMED, not
    lost — the strict extractor must raise rather than build the payload with it missing."""
    from importlib import import_module

    root = _order_root()
    pkg_dir = _materialize_package(_all_files(root), tmp_path)
    _import_package(pkg_dir, monkeypatch)
    ex = import_module("_gen_pkg.order_prompt_extractor")

    reply = json.dumps(
        {
            "customer": {"name": "Ada"},
            "lines": [{"sku": "A", "qty": 2}],
            "tags": ["x"],
            "scores": [3],
            "priority": "MAYBE",
            "labels": ["A"],
        }
    )
    with pytest.raises(ValueError, match=r"malformed required field\(s\): priority"):
        ex.extract_order_prompt(root, reply)
    # the lenient tier never raises; its report names the unusable required field
    r = ex.extract_lenient_order_prompt(root, reply)
    assert r.data.priority is None
    assert r.report.malformed_required() == ["priority"]


def test_extract_lenient_threads_opts_on_locate_to_the_engine(tmp_path, monkeypatch) -> None:
    """#364: the generated extract_lenient_<name>(root, text, opts) parameter is
    ExtractOptions untouched — this proves the document-level on_locate hook reaches the
    engine THROUGH the generated parser, not just the hand-called render-package
    ``extract()`` tested in tests/render/extract/test_extract.py."""
    from importlib import import_module

    from metaobjects.render.extract import ExtractOptions

    root = _order_root()
    pkg_dir = _materialize_package(_all_files(root), tmp_path)
    _import_package(pkg_dir, monkeypatch)
    ex = import_module("_gen_pkg.order_prompt_extractor")

    # The default locator would pick the FIRST fenced block (it carries declared fields,
    # #363). on_locate picks the SECOND one instead, proving the option flowed all the way
    # through generated code into the render-package engine.
    draft = json.dumps({"lines": []})
    real = json.dumps(
        {
            "customer": {"name": "Ada"},
            "lines": [{"sku": "A", "qty": 2}],
            "tags": ["x"],
            "scores": [3],
            "priority": "HIGH",
            "labels": ["A"],
        }
    )
    dirty = f"```json\n{draft}\n```\nOn second thought:\n```json\n{real}\n```"

    def on_locate(text: str, fmt) -> str | None:
        blocks = re.findall(r"```json\s*\n([\s\S]*?)\n```", text)
        return blocks[1] if len(blocks) > 1 else None

    opts = ExtractOptions(on_locate=on_locate)
    r = ex.extract_lenient_order_prompt(root, dirty, opts)
    assert r.data.customer.name == "Ada"
    assert any(c.kind == "onLocate" for c in r.report.coercions())


def test_extract_reexposed_never_raises_and_no_lost_required(tmp_path, monkeypatch) -> None:
    from importlib import import_module

    root = _order_root()
    pkg_dir = _materialize_package(_all_files(root), tmp_path)
    _import_package(pkg_dir, monkeypatch)
    ex = import_module("_gen_pkg.order_prompt_extractor")

    clean = json.dumps(
        {
            "customer": {"name": "Ada"},
            "lines": [{"sku": "A", "qty": 2}],
            "tags": ["x"],
            "scores": [3, 7],
            "priority": "HIGH",
            "labels": ["A", "B"],
        }
    )
    r = ex.extract_lenient_order_prompt(root, clean)
    assert r.report.has_lost_required() is False
    # nested populated in the mirror too (with-loader path).
    assert r.data.customer.name == "Ada"


# ---------------------------------------------------------------------------
# Typed-enum payload fields (Task 2) — Literal scalar + list[Literal[...]] array,
# Pydantic runtime-enforced; lenient mirror leaf stays bare ``str``.
# ---------------------------------------------------------------------------


def test_payload_types_enum_field_as_literal_scalar_and_array() -> None:
    """The response value object's model annotates an enum field as ``Literal[...]``
    (scalar) and an enum array as ``list[Literal[...]]`` — NOT bare ``str`` /
    ``list[str]``."""
    root = _order_root()
    order = next(c for c in root.own_children() if c.name == "Order")
    payload_src = render_entity_model(order)
    # Inline enum (no shared super) → inline Literal, NOT a bare str.
    assert 'priority: Literal["LOW", "HIGH"]' in payload_src
    assert "priority: str" not in payload_src
    # Enum array → list[Literal[...]], NOT list[str] and NOT a collapsed scalar.
    assert 'labels: list[Literal["A", "B"]]' in payload_src
    assert "labels: list[str]" not in payload_src
    assert "from typing import Literal" in payload_src


def test_payload_literal_is_pydantic_runtime_enforced(tmp_path, monkeypatch) -> None:
    """Constructing the generated payload with an OFF-set enum member raises
    ``pydantic.ValidationError`` — proving the ``Literal`` is runtime-validated."""
    from importlib import import_module

    import pydantic

    root = _order_root()
    pkg_dir = _materialize_package(_all_files(root), tmp_path)
    _import_package(pkg_dir, monkeypatch)
    payload_mod = import_module("_gen_pkg.Order")
    Order = payload_mod.Order

    # A valid member constructs fine.
    ok = Order(
        customer={"name": "Ada"},
        lines=[{"sku": "A", "qty": 2}],
        tags=["x"],
        scores=[3],
        priority="HIGH",
        labels=["A", "B"],
    )
    assert ok.priority == "HIGH"
    # An OFF-set member raises — the Literal is enforced by Pydantic at construction.
    with pytest.raises(pydantic.ValidationError):
        Order(
            customer={"name": "Ada"},
            lines=[{"sku": "A", "qty": 2}],
            tags=["x"],
            scores=[3],
            priority="BOGUS",
            labels=["A"],
        )


def test_lenient_mirror_enum_leaf_stays_str(tmp_path, monkeypatch) -> None:
    """The lenient ``<Name>Extracted`` mirror keeps the enum leaf as bare ``str`` —
    the strict Literal typing is the extract tier's concern, not the mirror's."""
    from importlib import import_module

    root = _order_root()
    pkg_dir = _materialize_package(_all_files(root), tmp_path)
    _import_package(pkg_dir, monkeypatch)
    parser = import_module("_gen_pkg.order_prompt_response_parser")
    import dataclasses

    mirror = parser.OrderExtracted
    ann = {f.name: f.type for f in dataclasses.fields(mirror)}
    # enum scalar mirror stays str (no Literal).
    assert ann["priority"] == "str | None"
    # enum array mirror stays the string-list shape (no Literal).
    assert ann["labels"] == "list[str | None] | None"


# ---------------------------------------------------------------------------
# Shared abstract enum — TWO value-object fields that ``extends`` ONE package-level
# abstract ``field.enum`` are both typed as the ONE materialized ``Priority`` enum
# (FR-019, the shared ``enums.py``) — the entity tier's own shared-enum rule, which
# the response model now follows because it IS the entity tier's model (ADR-0056).
# ---------------------------------------------------------------------------


def _shared_enum_root() -> MetaRoot:
    """An abstract ``field.enum`` ``Priority`` (``@values ["LOW","HIGH"]``) + two concrete
    payload fields (``priority`` + ``escalation``) that BOTH ``extends`` it (own ``@values``
    absent — inherited via ``super_data``)."""
    abstract_priority = _field(
        "Priority",
        fc.FIELD_SUBTYPE_ENUM,
        **{fc.FIELD_ATTR_VALUES: ["LOW", "HIGH"]},
    )
    abstract_priority.is_abstract = True

    # Concrete fields extend the abstract enum (no own @values; resolved via super_data).
    priority = _field("priority", fc.FIELD_SUBTYPE_ENUM, **{fc.FIELD_ATTR_REQUIRED: True})
    priority.super_data = abstract_priority
    escalation = _field("escalation", fc.FIELD_SUBTYPE_ENUM)  # optional
    escalation.super_data = abstract_priority

    ticket = _value_object("Ticket", [priority, escalation])
    tmpl = _output_template("TicketOut", "Ticket")
    root = MetaRoot(TYPE_METADATA, SUBTYPE_ROOT, "test")
    root.package = "acme::ai"
    # Register the abstract enum as a root field child so it is part of the model.
    for c in (abstract_priority, ticket, tmpl):
        root.add_child(c)
    return root


def test_effective_values_resolve_through_extends() -> None:
    """Sanity: the concrete fields have NO own ``@values`` but resolve the abstract
    super's effective ``@values`` (the precondition the alias dedup relies on)."""
    from metaobjects.codegen import type_map

    root = _shared_enum_root()
    ticket = root.own_children()[1]
    fields = {f.name: f for f in ticket.fields()}
    # own @values absent on the concrete fields...
    assert fields["priority"].attr(fc.FIELD_ATTR_VALUES) is None
    assert fields["escalation"].attr(fc.FIELD_ATTR_VALUES) is None
    # ...but effective (via extends) resolves to the abstract super's members.
    assert type_map.effective_enum_values(fields["priority"]) == ["LOW", "HIGH"]
    assert type_map.effective_enum_values(fields["escalation"]) == ["LOW", "HIGH"]


def test_shared_abstract_enum_types_both_fields_as_one_enum() -> None:
    """Both extending fields are typed as ONE shared ``Priority`` enum, named for the
    SUPER — NOT per-field (``TicketPriority``/``TicketEscalation``) and NOT an inline
    ``Literal`` per field."""
    files = {f.path: f.content for f in EntityModelGenerator().generate(_ctx(_shared_enum_root()))}
    src = files["Ticket.py"]
    assert "from .enums import Priority" in src
    # required → bare; optional → ``| None``.
    assert "priority: Priority" in src
    assert "escalation: Priority | None = None" in src
    assert "Literal[" not in src
    assert "TicketPriority" not in src
    # ONE materialized enum, in the shared module.
    assert files["enums.py"].count("class Priority(str, Enum):") == 1


def test_shared_abstract_enum_round_trips(tmp_path, monkeypatch) -> None:
    """Materialize + import the enum-typed model and confirm a member round-trips into
    the enum-typed field (the shared ``Priority`` is a usable, Pydantic-validated type)."""
    from importlib import import_module

    import pydantic

    root = _shared_enum_root()
    pkg_dir = _materialize_package(EntityModelGenerator().generate(_ctx(root)), tmp_path)
    _import_package(pkg_dir, monkeypatch)
    Ticket = import_module("_gen_pkg.Ticket").Ticket

    # A valid member round-trips into the enum-typed field.
    ok = Ticket(priority="HIGH", escalation="LOW")
    assert ok.priority == "HIGH"
    assert ok.escalation == "LOW"
    # The enum is Pydantic-validated (an off-set member raises).
    with pytest.raises(pydantic.ValidationError):
        Ticket(priority="BOGUS")


# ---------------------------------------------------------------------------
# A literal @default — the model types the field ``T`` (not ``T | None``) with that
# default, so the mapper must OMIT a missing value rather than pass ``None``.
# ---------------------------------------------------------------------------


def _defaulted_root() -> MetaRoot:
    reply = _value_object(
        "Verdict",
        [
            _field("text", fc.FIELD_SUBTYPE_STRING, **{fc.FIELD_ATTR_REQUIRED: True}),
            _field(
                "tone",
                fc.FIELD_SUBTYPE_ENUM,
                **{fc.FIELD_ATTR_VALUES: ["CALM", "LOUD"], fc.FIELD_ATTR_DEFAULT: "CALM"},
            ),
        ],
    )
    brief = _value_object("Ask", [_field("q", fc.FIELD_SUBTYPE_STRING)])
    root = MetaRoot(TYPE_METADATA, SUBTYPE_ROOT, "test")
    root.package = "acme::ai"
    for c in (reply, brief, _responding_prompt("JudgePrompt", "Ask", "Verdict")):
        root.add_child(c)
    return root


def test_mapper_omits_a_missing_defaulted_field() -> None:
    root = _defaulted_root()
    out = render_extractor(_template(root, "JudgePrompt"), root)
    assert out is not None
    assert '**({"tone": m.tone} if m.tone is not None else {}),' in out


def test_extract_fills_a_missing_defaulted_field_from_the_model(tmp_path, monkeypatch) -> None:
    from importlib import import_module

    root = _defaulted_root()
    pkg_dir = _materialize_package(_all_files(root), tmp_path)
    _import_package(pkg_dir, monkeypatch)
    ex = import_module("_gen_pkg.judge_prompt_extractor")

    # Absent: the model's own default applies (passing None would fail validation).
    assert ex.extract_judge_prompt(root, '{"text": "ok"}').tone == "CALM"
    # Present: the extracted value wins.
    assert ex.extract_judge_prompt(root, '{"text": "ok", "tone": "LOUD"}').tone == "LOUD"
