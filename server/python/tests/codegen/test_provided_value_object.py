"""Cross-port conformance and runtime tests for ``@provided`` value objects (ADR-0026).

Exercises the shared fixture (``fixtures/codegen-conformance/provided-value-object/``):

* ``acme::common::Money`` (``@provided: true``) and ``acme::geo::Address`` (``@provided: true``)
  are NOT materialized by any generator — no ``Money.py`` / ``Address.py`` file or class is
  emitted; every generated consumer imports them from the module configured in
  ``GenConfig.provided_enum_packages`` / ``GenConfig.provided_enum_namespace`` (also wired via
  ``providedEnumPackages`` / ``providedEnumNamespace`` in ``metaobjects.config.yaml``).
* ``acme::shop::LineItem`` and ``acme::shop::DiscountedMoney`` (which ``extends Money``, proving
  ADR-0039 own-only detection) ARE materialized.
* Every declared metadata rule on a ``@provided`` value object (``@required``, FR-036 Pin 1
  required non-empty string, ``@maxLength``, ``validator.length``, ``validator.numeric``,
  ``validator.regex``, ``validator.array``, ``@stringFormat`` email/hostname, nested VOs) is
  still enforced by generated Pydantic ``@field_validator``s and parsers even when the
  hand-written Python class is a plain ``@dataclass`` or plain ``BaseModel`` with no
  ``Field(...)`` constraints.
"""
from __future__ import annotations

import importlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest
from pydantic import ValidationError

import metaobjects.core_types  # noqa: F401 — side-effect: registers attr classes
from metaobjects import InMemoryStringSource, MetaDataFormat, MetaDataLoader
from metaobjects.cli import main as cli_main
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generator import GenContext
from metaobjects.codegen.generators.api_docs_generator import ApiDocsGenerator
from metaobjects.codegen.generators.entity_model import EntityModelGenerator, entity_model
from metaobjects.codegen.generators.extractor_generator import extractor_generator
from metaobjects.codegen.generators.filter_allowlist_generator import filter_allowlist_generator
from metaobjects.codegen.generators.names_generator import names_generator
from metaobjects.codegen.generators.output_parser_generator import output_parser_generator
from metaobjects.codegen.generators.output_prompt_generator import output_prompt_generator
from metaobjects.codegen.generators.render_helper_generator import render_helper_generator
from metaobjects.codegen.generators.router_generator import router_generator
from metaobjects.codegen.runner import run_gen
from metaobjects.codegen.value_objects import (
    is_provided_value_object,
    pkg_of,
)
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.core.object.object_constants import OBJECT_SUBTYPE_VALUE
from metaobjects.render.filesystem_provider import FilesystemProvider
from tests.proof import prove_case, prove_together

_FIXTURE_ROOT = (
    Path(__file__).resolve().parents[4]
    / "fixtures/codegen-conformance/provided-value-object"
)
_INPUT_DIR = _FIXTURE_ROOT / "input"
_PROMPTS_DIR = _FIXTURE_ROOT / "prompts"
_EXPECTED_VOS = _FIXTURE_ROOT / "expected-value-objects.json"

_PKG_MAP = {
    "acme::common": "acme_ext.common",
    "acme::geo": "acme_ext.geo",
}


def _load_fixture():
    result = MetaDataLoader.from_directory(_INPUT_DIR, discover_naming=False)
    assert not result.errors, [str(e) for e in result.errors]
    return result.root


def _full_generators() -> list:
    return [
        entity_model(),
        router_generator(),
        filter_allowlist_generator(),
        names_generator(),
        render_helper_generator(template_root=str(_PROMPTS_DIR)),
        output_parser_generator(),
        output_prompt_generator(),
        extractor_generator(),
        ApiDocsGenerator(),
    ]


_rules_passed = prove_together("codegen-conformance/provided-value-object-rules", 2)


def test_decision_table_matches_expected_value_objects_json() -> None:
    """``is_provided_value_object`` (ADR-0039 own-only) agrees with
    ``expected-value-objects.json`` for every ``object.value`` in the shared fixture,
    including ``DiscountedMoney extends Money`` (NOT provided)."""
    root = _load_fixture()
    expected = json.loads(_EXPECTED_VOS.read_text(encoding="utf-8"))["valueObjects"]

    actual: dict[str, dict[str, object]] = {}
    for obj in root.own_children():
        if isinstance(obj, MetaObject) and obj.sub_type == OBJECT_SUBTYPE_VALUE:
            provided = is_provided_value_object(obj)
            actual[obj.resolution_key()] = {
                "package": pkg_of(obj),
                "name": obj.name,
                "provided": provided,
                "materialized": not provided,
            }

    assert actual == expected
    assert actual["acme::common::Money"]["provided"] is True
    assert actual["acme::geo::Address"]["provided"] is True
    assert actual["acme::shop::LineItem"]["provided"] is False
    assert actual["acme::shop::DiscountedMoney"]["provided"] is False
    prove_case("codegen-conformance/provided-value-object")


@pytest.mark.parametrize("layout", ["flat", "package"])
def test_generators_skip_provided_vos_and_import_external_modules(
    tmp_path: Path, layout: str
) -> None:
    """No ``Money.py`` or ``Address.py`` is emitted; ``LineItem.py`` and ``DiscountedMoney.py``
    ARE emitted; every reference across entity, projection, render-helper, output-parser,
    extractor, and api-docs points at the configured modules."""
    root = _load_fixture()
    out_dir = tmp_path / f"gen_{layout}"
    config = GenConfig(
        out_dir=str(out_dir),
        output_layout=layout,
        provided_enum_packages=dict(_PKG_MAP),
    )
    run_gen(config, root, generators=_full_generators())

    rel_files = {
        p.relative_to(out_dir).as_posix(): p.read_text(encoding="utf-8")
        for p in sorted(out_dir.rglob("*"))
        if p.is_file()
    }

    # No Money.py or Address.py anywhere in the generated tree.
    assert not any(Path(p).name in ("Money.py", "Address.py") for p in rel_files), sorted(rel_files)

    prefix = "acme/shop/" if layout == "package" else ""
    assert f"{prefix}LineItem.py" in rel_files
    assert f"{prefix}DiscountedMoney.py" in rel_files
    assert f"{prefix}Order.py" in rel_files
    assert f"{prefix}Shipment.py" in rel_files
    assert f"{prefix}OrderSummary.py" in rel_files
    assert f"{prefix}summarize_order_render_helper.py" in rel_files
    assert f"{prefix}summarize_order_response_parser.py" in rel_files
    assert f"{prefix}summarize_order_extractor.py" in rel_files

    # Entity / VO / projection models import from configured modules and never reference MoneyCreate/AddressCreate.
    order_src = rel_files[f"{prefix}Order.py"]
    assert "from acme_ext.common import Money" in order_src
    assert "MoneyCreate" not in order_src
    assert "from .Money import" not in order_src
    assert "from ..common.Money import" not in order_src

    shipment_src = rel_files[f"{prefix}Shipment.py"]
    assert "from acme_ext.geo import Address" in shipment_src
    assert "AddressCreate" not in shipment_src

    line_item_src = rel_files[f"{prefix}LineItem.py"]
    assert "from acme_ext.common import Money" in line_item_src
    assert "MoneyCreate" not in line_item_src

    discounted_src = rel_files[f"{prefix}DiscountedMoney.py"]
    assert "class DiscountedMoney(BaseModel):" in discounted_src
    assert "amount: int" in discounted_src
    assert "currency: str" in discounted_src
    assert "discountBps: int" in discounted_src
    assert "class DiscountedMoneyCreate(BaseModel):" in discounted_src

    summary_src = rel_files[f"{prefix}OrderSummary.py"]
    assert "from acme_ext.common import Money" in summary_src
    assert "total: Money" in summary_src

    # Template tier imports from configured module too.
    for mod in (
        f"{prefix}summarize_order_render_helper.py",
        f"{prefix}summarize_order_response_parser.py",
        f"{prefix}summarize_order_extractor.py",
    ):
        assert "from acme_ext.common import Money" in rel_files[mod], mod

    # api-docs does not document Money or Address as generated units, and points SummarizeOrder at acme_ext.common.
    assert not any(Path(p).name in ("Money.md", "Address.md") for p in rel_files)
    prompt_doc = next(v for k, v in rel_files.items() if k.endswith("SummarizeOrder.md"))
    assert "from acme_ext.common import Money" in prompt_doc


def test_missing_provided_config_raises_naming_vo_and_package() -> None:
    """A referenced ``@provided`` value object with no configured module fails codegen with a
    ``ValueError`` naming BOTH the value object and its declaring metadata package."""
    root = _load_fixture()
    entities = [o for o in root.own_children() if isinstance(o, MetaObject)]

    # Neither Money nor Address configured.
    with pytest.raises(ValueError) as excinfo:
        ctx = GenContext(
            entities=entities,
            loaded_root=root,
            matches=lambda _e: True,
            config=GenConfig(out_dir=""),
            warn=lambda _m: None,
        )
        EntityModelGenerator().generate(ctx)
    msg = str(excinfo.value)
    assert "Money" in msg and "acme::common" in msg

    # Money configured, Address missing -> error names Address and acme::geo.
    with pytest.raises(ValueError) as excinfo2:
        ctx = GenContext(
            entities=entities,
            loaded_root=root,
            matches=lambda _e: True,
            config=GenConfig(out_dir="", provided_enum_packages={"acme::common": "acme_ext.common"}),
            warn=lambda _m: None,
        )
        EntityModelGenerator().generate(ctx)
    msg2 = str(excinfo2.value)
    assert "Address" in msg2 and "acme::geo" in msg2


def test_provided_enum_namespace_fallback_resolves_both_packages() -> None:
    """``provided_enum_namespace`` acts as the single-module fallback when
    ``provided_enum_packages`` has no per-package mapping."""
    root = _load_fixture()
    entities = [o for o in root.own_children() if isinstance(o, MetaObject)]
    ctx = GenContext(
        entities=entities,
        loaded_root=root,
        matches=lambda _e: True,
        config=GenConfig(out_dir="", provided_enum_namespace="acme_ext.domain"),
        warn=lambda _m: None,
    )
    files = {f.path: f.content for f in EntityModelGenerator().generate(ctx)}
    assert "Money.py" not in files
    assert "Address.py" not in files
    assert "from acme_ext.domain import Money" in files["Order.py"]
    assert "from acme_ext.domain import Address" in files["Shipment.py"]


def test_cli_wires_yaml_provided_config_into_gen_config(tmp_path: Path) -> None:
    """``providedEnumPackages`` and ``providedEnumNamespace`` in ``metaobjects.config.yaml``
    flow through the CLI into ``GenConfig`` for ``metaobjects gen``."""
    project = tmp_path / "proj"
    meta_dir = project / "metaobjects"
    prompts_dir = project / "prompts"
    shutil.copytree(_INPUT_DIR, meta_dir)
    shutil.copytree(_PROMPTS_DIR, prompts_dir)
    (project / "metaobjects.config.yaml").write_text(
        "metadata: metaobjects\n"
        "templates: prompts\n"
        "providedEnumNamespace: acme_ext.fallback\n"
        "providedEnumPackages:\n"
        "  acme::common: acme_ext.common\n"
        "targets:\n"
        "  models:\n"
        "    outDir: generated\n"
        "    generators: [entity, render-helper, output-parser, extractor]\n",
        encoding="utf-8",
    )

    code = cli_main(["gen", "--config", str(project / "metaobjects.config.yaml")])
    assert code == 0

    gen_dir = project / "generated"
    assert not (gen_dir / "Money.py").exists()
    assert not (gen_dir / "Address.py").exists()
    assert "from acme_ext.common import Money" in (gen_dir / "Order.py").read_text(encoding="utf-8")
    assert "from acme_ext.fallback import Address" in (gen_dir / "Shipment.py").read_text(encoding="utf-8")
    assert "from acme_ext.common import Money" in (
        gen_dir / "summarize_order_render_helper.py"
    ).read_text(encoding="utf-8")
    assert "from acme_ext.common import Money" in (
        gen_dir / "summarize_order_response_parser.py"
    ).read_text(encoding="utf-8")


_HANDWRITTEN_DATACLASS_COMMON = """\
from dataclasses import dataclass


@dataclass
class Money:
    amount: int
    currency: str
"""

_HANDWRITTEN_DATACLASS_GEO = """\
from dataclasses import dataclass


@dataclass
class Address:
    street: str
    city: str
"""

_HANDWRITTEN_BASEMODEL_COMMON = """\
from pydantic import BaseModel


class Money(BaseModel):
    amount: int
    currency: str
"""

_HANDWRITTEN_BASEMODEL_GEO = """\
from pydantic import BaseModel


class Address(BaseModel):
    street: str
    city: str
"""


@pytest.mark.parametrize(
    ("style", "common_src", "geo_src"),
    [
        ("dataclass", _HANDWRITTEN_DATACLASS_COMMON, _HANDWRITTEN_DATACLASS_GEO),
        ("basemodel", _HANDWRITTEN_BASEMODEL_COMMON, _HANDWRITTEN_BASEMODEL_GEO),
    ],
)
def test_real_python_import_and_runtime_validation(
    style: str, common_src: str, geo_src: str
) -> None:
    """Real end-to-end Python import + runtime validation against hand-written ``Money`` and
    ``Address`` classes carrying NO ``Field(...)`` constraints (both plain ``@dataclass`` and
    plain Pydantic ``BaseModel``)."""
    scratch_base = Path(os.environ.get("DEV_SCRATCH", tempfile.gettempdir())) / "mo-provided-objects" / "python"
    scratch_base.mkdir(parents=True, exist_ok=True)
    work_dir = Path(tempfile.mkdtemp(prefix=f"runtime_{style}_", dir=scratch_base))
    gen_pkg = f"gen_provided_{style}"
    ext_pkg = f"ext_provided_{style}"
    try:
        # Write hand-written external classes with ZERO validation constraints.
        ext_dir = work_dir / ext_pkg
        ext_dir.mkdir()
        (ext_dir / "__init__.py").write_text("", encoding="utf-8")
        (ext_dir / "common.py").write_text(common_src, encoding="utf-8")
        (ext_dir / "geo.py").write_text(geo_src, encoding="utf-8")

        root = _load_fixture()
        out_dir = work_dir / gen_pkg
        config = GenConfig(
            out_dir=str(out_dir),
            provided_enum_packages={
                "acme::common": f"{ext_pkg}.common",
                "acme::geo": f"{ext_pkg}.geo",
            },
        )
        run_gen(config, root, generators=_full_generators())

        # Optional ruff undefined-name check on the generated tree.
        ruff = shutil.which("ruff")
        if ruff is not None:
            proc = subprocess.run(
                [ruff, "check", "--select", "F821", str(out_dir)],
                capture_output=True,
                text=True,
            )
            assert proc.returncode == 0, f"ruff F821 failed:\n{proc.stdout}\n{proc.stderr}"

        sys.path.insert(0, str(work_dir))
        try:
            common_mod = importlib.import_module(f"{ext_pkg}.common")
            geo_mod = importlib.import_module(f"{ext_pkg}.geo")
            Money = common_mod.Money
            Address = geo_mod.Address

            order_mod = importlib.import_module(f"{gen_pkg}.Order")
            shipment_mod = importlib.import_module(f"{gen_pkg}.Shipment")
            line_item_mod = importlib.import_module(f"{gen_pkg}.LineItem")
            discounted_mod = importlib.import_module(f"{gen_pkg}.DiscountedMoney")
            summary_mod = importlib.import_module(f"{gen_pkg}.OrderSummary")
            render_mod = importlib.import_module(f"{gen_pkg}.summarize_order_render_helper")
            parser_mod = importlib.import_module(f"{gen_pkg}.summarize_order_response_parser")
            extractor_mod = importlib.import_module(f"{gen_pkg}.summarize_order_extractor")

            Order = order_mod.Order
            OrderCreate = order_mod.OrderCreate
            OrderPatch = order_mod.OrderPatch
            ShipmentCreate = shipment_mod.ShipmentCreate
            ShipmentPatch = shipment_mod.ShipmentPatch
            LineItemCreate = line_item_mod.LineItemCreate
            DiscountedMoney = discounted_mod.DiscountedMoney
            DiscountedMoneyCreate = discounted_mod.DiscountedMoneyCreate
            OrderSummary = summary_mod.OrderSummary

            # 1. Valid OrderCreate + serialization / deserialization round-trip.
            valid = OrderCreate(
                total=Money(amount=500, currency="USD"),
                adjustments=[Money(amount=25, currency="USD")],
                breakdown={"tax": Money(amount=50, currency="USD")},
                items=[LineItemCreate(sku="SKU-1", price=Money(amount=450, currency="USD"))],
            )
            dumped_json = valid.model_dump_json()
            reloaded = OrderCreate.model_validate_json(dumped_json)
            assert reloaded.total == Money(amount=500, currency="USD")
            assert reloaded.adjustments == [Money(amount=25, currency="USD")]
            assert reloaded.breakdown == {"tax": Money(amount=50, currency="USD")}
            assert reloaded.items is not None and reloaded.items[0].price == Money(amount=450, currency="USD")

            # Read models (Order, OrderSummary) accept Money instances directly.
            order_row = Order(id=1, total=Money(amount=500, currency="USD"))
            assert order_row.total == Money(amount=500, currency="USD")
            summary_row = OrderSummary(id=1, total=Money(amount=500, currency="USD"))
            assert summary_row.total == Money(amount=500, currency="USD")

            # 2. Invalid Money rejected on OrderCreate (direct field, list, map) with ValidationError.
            with pytest.raises(ValidationError):
                OrderCreate(total=Money(amount=-1, currency="USD"))
            with pytest.raises(ValidationError):
                OrderCreate(total=Money(amount=100, currency="US"))
            with pytest.raises(ValidationError):
                OrderCreate(total=Money(amount=100, currency="USDD"))
            with pytest.raises(ValidationError):
                OrderCreate.model_validate({"total": {"amount": -5, "currency": "USD"}})
            with pytest.raises(ValidationError):
                OrderCreate(
                    total=Money(amount=500, currency="USD"),
                    adjustments=[Money(amount=-1, currency="USD")],
                )
            with pytest.raises(ValidationError):
                OrderCreate(
                    total=Money(amount=500, currency="USD"),
                    breakdown={"fee": Money(amount=10, currency="U")},
                )

            # 3. Invalid Money rejected inside nested LineItemCreate (both directly and via OrderCreate).
            with pytest.raises(ValidationError):
                LineItemCreate(sku="SKU-1", price=Money(amount=-1, currency="USD"))
            with pytest.raises(ValidationError):
                LineItemCreate(sku="SKU-1", price=Money(amount=10, currency="US"))
            with pytest.raises(ValidationError):
                OrderCreate.model_validate(
                    {
                        "total": {"amount": 500, "currency": "USD"},
                        "items": [{"sku": "SKU-1", "price": {"amount": 10, "currency": "US"}}],
                    }
                )

            # 4. OrderPatch skips None fields and rejects invalid Money when present.
            assert OrderPatch().total is None
            assert OrderPatch(total=Money(amount=0, currency="EUR")).total == Money(amount=0, currency="EUR")
            with pytest.raises(ValidationError):
                OrderPatch(total=Money(amount=-1, currency="USD"))

            # 5. ShipmentCreate / ShipmentPatch enforce Address rules (incl. Pin 1 non-empty required string).
            ship = ShipmentCreate(destination=Address(street="123 Main St", city="NYC"))
            assert ship.destination == Address(street="123 Main St", city="NYC")
            with pytest.raises(ValidationError):
                ShipmentCreate(destination=Address(street="", city="NYC"))
            with pytest.raises(ValidationError):
                ShipmentCreate(destination=Address(street="x" * 121, city="NYC"))
            with pytest.raises(ValidationError):
                ShipmentPatch(destination=Address(street="123 Main", city=""))

            # 6. DiscountedMoney extends @provided Money -> materialized BaseModel with all effective fields.
            dm = DiscountedMoney(amount=1000, currency="USD", discountBps=500)
            assert dm.amount == 1000 and dm.currency == "USD" and dm.discountBps == 500
            dmc = DiscountedMoneyCreate(amount=1000, currency="USD", discountBps=500)
            assert dmc.discountBps == 500
            with pytest.raises(ValidationError):
                DiscountedMoneyCreate(amount=-1, currency="USD", discountBps=500)
            with pytest.raises(ValidationError):
                DiscountedMoneyCreate(amount=100, currency="USD", discountBps=10001)

            # 7. Prompt render helper renders hand-written Money cleanly.
            provider = FilesystemProvider(str(_PROMPTS_DIR))
            rendered = render_mod.render_summarize_order(Money(amount=500, currency="USD"), provider)
            assert rendered.strip() == "Amount: 500 USD"

            # 8. Strict response parser parses into Money AND enforces declared rules.
            parsed = parser_mod.parse_summarize_order('{"amount": 500, "currency": "USD"}')
            assert parsed == Money(amount=500, currency="USD")
            with pytest.raises(ValidationError):
                parser_mod.parse_summarize_order('{"amount": -1, "currency": "USD"}')
            with pytest.raises(ValidationError):
                parser_mod.parse_summarize_order('{"amount": 100, "currency": "US"}')

            # 9. Extractor extracts dirty text into hand-written Money, clamps numeric bounds
            #    in tolerant mode, and enforces unclampable / lost-required rules.
            extracted = extractor_mod.extract_summarize_order(
                root, '```json\n{"amount": 500, "currency": "USD"}\n```'
            )
            assert extracted == Money(amount=500, currency="USD")
            clamped = extractor_mod.extract_summarize_order(
                root, '{"amount": -10, "currency": "USD"}'
            )
            assert clamped == Money(amount=0, currency="USD")
            with pytest.raises(ValueError):
                extractor_mod.extract_summarize_order(
                    root, '{"amount": 100, "currency": "US"}'
                )
            with pytest.raises(ValueError):
                extractor_mod.extract_summarize_order(root, '{"amount": 100}')
        finally:
            if str(work_dir) in sys.path:
                sys.path.remove(str(work_dir))
            for mod_name in [
                m for m in list(sys.modules) if m.split(".")[0] in (gen_pkg, ext_pkg)
            ]:
                del sys.modules[mod_name]
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


def test_provided_vo_validator_covers_regex_array_hostname_and_nested_vo() -> None:
    """Validates additional metadata rules on a ``@provided`` VO: ``validator.regex``,
    ``validator.array``, ``@stringFormat: hostname``, ``validator.length @min: 0`` opt-out,
    and a nested ``@provided`` VO inside another ``@provided`` VO."""
    doc = {
        "metadata.root": {
            "package": "acme::ext",
            "children": [
                {
                    "object.value": {
                        "name": "Endpoint",
                        "@provided": True,
                        "children": [
                            {
                                "field.string": {
                                    "name": "host",
                                    "@required": True,
                                    "@stringFormat": "hostname",
                                }
                            },
                            {
                                "field.string": {
                                    "name": "code",
                                    "@required": True,
                                    "children": [
                                        {"validator.regex": {"name": "fmt", "@pattern": "[A-Z]{2}-[0-9]{2}"}}
                                    ],
                                }
                            },
                            {
                                "field.string": {
                                    "name": "tags",
                                    "isArray": True,
                                    "children": [
                                        {"validator.array": {"name": "bounds", "@min": 1, "@max": 2}}
                                    ],
                                }
                            },
                            {
                                "field.string": {
                                    "name": "note",
                                    "@required": True,
                                    "children": [
                                        {"validator.length": {"name": "allowEmpty", "@min": 0}}
                                    ],
                                }
                            },
                        ],
                    }
                },
                {
                    "object.value": {
                        "name": "Envelope",
                        "@provided": True,
                        "children": [
                            {
                                "field.object": {
                                    "name": "target",
                                    "@objectRef": "acme::ext::Endpoint",
                                    "@required": True,
                                }
                            }
                        ],
                    }
                },
                {
                    "object.entity": {
                        "name": "Job",
                        "children": [
                            {"field.long": {"name": "id", "@required": True}},
                            {
                                "field.object": {
                                    "name": "envelope",
                                    "@objectRef": "acme::ext::Envelope",
                                    "@storage": "jsonb",
                                    "@required": True,
                                }
                            },
                            {"source.rdb": {"@table": "jobs"}},
                            {"identity.primary": {"name": "pk", "@fields": ["id"], "@generation": "increment"}},
                        ],
                    }
                },
            ],
        }
    }
    root = MetaDataLoader().load(
        [InMemoryStringSource(json.dumps(doc), id="ext.json", format=MetaDataFormat.JSON)]
    ).root

    scratch_base = Path(os.environ.get("DEV_SCRATCH", tempfile.gettempdir())) / "mo-provided-objects" / "python"
    scratch_base.mkdir(parents=True, exist_ok=True)
    work_dir = Path(tempfile.mkdtemp(prefix="rules_", dir=scratch_base))
    gen_pkg = "gen_provided_rules"
    ext_pkg = "ext_provided_rules"
    try:
        ext_dir = work_dir / ext_pkg
        ext_dir.mkdir()
        (ext_dir / "__init__.py").write_text("", encoding="utf-8")
        (ext_dir / "models.py").write_text(
            "from dataclasses import dataclass\n\n\n"
            "@dataclass\nclass Endpoint:\n"
            "    host: str\n    code: str\n    note: str\n    tags: list[str] | None = None\n\n\n"
            "@dataclass\nclass Envelope:\n"
            "    target: Endpoint\n",
            encoding="utf-8",
        )
        out_dir = work_dir / gen_pkg
        run_gen(
            GenConfig(out_dir=str(out_dir), provided_enum_namespace=f"{ext_pkg}.models"),
            root,
            generators=[entity_model()],
        )

        sys.path.insert(0, str(work_dir))
        try:
            models_mod = importlib.import_module(f"{ext_pkg}.models")
            job_mod = importlib.import_module(f"{gen_pkg}.Job")
            Endpoint = models_mod.Endpoint
            Envelope = models_mod.Envelope
            JobCreate = job_mod.JobCreate

            # Valid (including empty note allowed via @min: 0 opt-out).
            ok = JobCreate(envelope=Envelope(target=Endpoint(host="api.example.com", code="AB-12", note="", tags=["a"])))
            assert ok.envelope.target.host == "api.example.com"

            # Invalid hostname.
            with pytest.raises(ValidationError):
                JobCreate(envelope=Envelope(target=Endpoint(host="-bad..host", code="AB-12", note="")))

            # Invalid regex (must be full match).
            with pytest.raises(ValidationError):
                JobCreate(envelope=Envelope(target=Endpoint(host="api.example.com", code="AB-123", note="")))

            # Invalid array bounds (0 items or 3 items).
            with pytest.raises(ValidationError):
                JobCreate(envelope=Envelope(target=Endpoint(host="api.example.com", code="AB-12", note="", tags=[])))
            with pytest.raises(ValidationError):
                JobCreate(
                    envelope=Envelope(target=Endpoint(host="api.example.com", code="AB-12", note="", tags=["a", "b", "c"]))
                )
        finally:
            if str(work_dir) in sys.path:
                sys.path.remove(str(work_dir))
            for mod_name in [
                m for m in list(sys.modules) if m.split(".")[0] in (gen_pkg, ext_pkg)
            ]:
                del sys.modules[mod_name]
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


def test_provided_vo_validator_reads_escaped_and_declared_field_names() -> None:
    """A ``@provided`` VO with fields Python cannot carry as declared attributes (``from``,
    ``_links``): the generated check reads the SAFE generated name first (``from_``, ``links_``
    — the attribute name generated models use) and still falls back to the declared raw name,
    so a hand-written class validates under either naming."""
    doc = {
        "metadata.root": {
            "package": "acme::ext",
            "children": [
                {
                    "object.value": {
                        "name": "Portal",
                        "@provided": True,
                        "children": [
                            {"field.string": {"name": "from", "@required": True}},
                            {
                                "field.string": {
                                    "name": "_links",
                                    "children": [
                                        {"validator.length": {"name": "short", "@max": 5}}
                                    ],
                                }
                            },
                        ],
                    }
                },
                {
                    "object.entity": {
                        "name": "Site",
                        "children": [
                            {"field.long": {"name": "id", "@required": True}},
                            {
                                "field.object": {
                                    "name": "portal",
                                    "@objectRef": "acme::ext::Portal",
                                    "@storage": "jsonb",
                                    "@required": True,
                                }
                            },
                            {"source.rdb": {"@table": "sites"}},
                            {"identity.primary": {"name": "pk", "@fields": ["id"], "@generation": "increment"}},
                        ],
                    }
                },
            ],
        }
    }
    root = MetaDataLoader().load(
        [InMemoryStringSource(json.dumps(doc), id="ext.json", format=MetaDataFormat.JSON)]
    ).root

    scratch_base = Path(os.environ.get("DEV_SCRATCH", tempfile.gettempdir())) / "mo-provided-objects" / "python"
    scratch_base.mkdir(parents=True, exist_ok=True)
    work_dir = Path(tempfile.mkdtemp(prefix="escaped_", dir=scratch_base))
    gen_pkg = "gen_provided_escaped"
    ext_pkg = "ext_provided_escaped"
    try:
        ext_dir = work_dir / ext_pkg
        ext_dir.mkdir()
        (ext_dir / "__init__.py").write_text("", encoding="utf-8")
        (ext_dir / "models.py").write_text(
            "from dataclasses import dataclass\n\n\n"
            "@dataclass\nclass Portal:\n"
            "    from_: str\n"
            "    links_: str | None = None\n\n\n"
            "class RawPortal:\n"
            "    \"\"\"An older hand-written class carrying the DECLARED names as attributes.\"\"\"\n"
            "    def __init__(self, **attrs: object) -> None:\n"
            "        for key, value in attrs.items():\n"
            "            setattr(self, key, value)\n",
            encoding="utf-8",
        )
        out_dir = work_dir / gen_pkg
        run_gen(
            GenConfig(out_dir=str(out_dir), provided_enum_namespace=f"{ext_pkg}.models"),
            root,
            generators=[entity_model()],
        )

        sys.path.insert(0, str(work_dir))
        try:
            models_mod = importlib.import_module(f"{ext_pkg}.models")
            site_mod = importlib.import_module(f"{gen_pkg}.Site")
            Portal = models_mod.Portal
            RawPortal = models_mod.RawPortal
            SiteCreate = site_mod.SiteCreate

            # The safe generated names (from_, links_) satisfy the check.
            ok = SiteCreate(id=1, portal=Portal(from_="acme", links_="home"))
            assert ok.portal.from_ == "acme"
            with pytest.raises(ValidationError):
                SiteCreate(id=1, portal=Portal(from_="", links_="home"))
            with pytest.raises(ValidationError):
                SiteCreate(id=1, portal=Portal(from_="acme", links_="waytoo long"))

            # A class carrying the DECLARED raw names still validates (fallback). The
            # generated @field_validator only accepts the Portal type, so exercise the
            # emitted check function directly — the same code path the field validator runs.
            validate_portal = site_mod._validate_portal
            ok_raw = validate_portal(RawPortal(**{"from": "acme", "_links": "home"}))
            assert ok_raw is not None
            with pytest.raises(ValueError):
                validate_portal(RawPortal(**{"from": "", "_links": "home"}))
            with pytest.raises(ValueError):
                validate_portal(RawPortal(**{"from": "acme", "_links": "waytoo long"}))
        finally:
            if str(work_dir) in sys.path:
                sys.path.remove(str(work_dir))
            for mod_name in [
                m for m in list(sys.modules) if m.split(".")[0] in (gen_pkg, ext_pkg)
            ]:
                del sys.modules[mod_name]
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


@pytest.mark.parametrize("subject", ["shared_bad_values", "cross_field"])
def test_shared_bad_values_and_cross_field_rules_are_refused(subject: str) -> None:
    """A ``@provided`` value is refused for every value in the shared
    ``provided-value-object-rules/cases.json``, and for a broken cross-field rule."""
    fixture = _FIXTURE_ROOT.parent / "provided-value-object-rules"
    scratch_base = Path(os.environ.get("DEV_SCRATCH", tempfile.gettempdir())) / "mo-provided-objects" / "python"
    scratch_base.mkdir(parents=True, exist_ok=True)
    work_dir = Path(tempfile.mkdtemp(prefix=f"{subject}_", dir=scratch_base))
    gen_pkg = f"gen_{subject}"
    ext_pkg = f"ext_{subject}"
    try:
        ext_dir = work_dir / ext_pkg
        ext_dir.mkdir()
        (ext_dir / "__init__.py").write_text("", encoding="utf-8")
        (ext_dir / "rules.py").write_text(
            "from __future__ import annotations\n\n"
            "from dataclasses import dataclass\n\n\n"
            "@dataclass\nclass Ticket:\n"
            "    code: str\n    status: str\n    weight: int\n    replies: list[Ticket] | None = None\n",
            encoding="utf-8",
        )
        cases = json.loads((fixture / "cases.json").read_text(encoding="utf-8"))
        if subject == "shared_bad_values":
            result = MetaDataLoader.from_directory(fixture / "input", discover_naming=False)
        else:
            doc = json.loads((fixture / "input" / "meta.rules.json").read_text(encoding="utf-8"))
            ticket = doc["metadata.root"]["children"][0]["object.value"]
            ticket["children"].append(
                {
                    "validator.comparison": {
                        "name": "weightWithinLimit",
                        "@left": "weight",
                        "@op": "lte",
                        "@right": "limit",
                    }
                }
            )
            ticket["children"].append({"field.int": {"name": "limit"}})
            result = MetaDataLoader().load(
                [InMemoryStringSource(json.dumps(doc), id="rules.json", format=MetaDataFormat.JSON)]
            )
        assert not result.errors, [str(e) for e in result.errors]
        if subject == "cross_field":
            (ext_dir / "rules.py").write_text(
                (ext_dir / "rules.py").read_text(encoding="utf-8") + "    limit: int | None = None\n",
                encoding="utf-8",
            )
            cases = {
                "valid": {**cases["valid"], "limit": 1},
                "invalid": {"weight above the limit": {**cases["valid"], "limit": 0}},
            }
        run_gen(
            GenConfig(out_dir=str(work_dir / gen_pkg), provided_enum_namespace=f"{ext_pkg}.rules"),
            result.root,
            generators=[entity_model()],
        )

        sys.path.insert(0, str(work_dir))
        try:
            ticket_cls = importlib.import_module(f"{ext_pkg}.rules").Ticket
            desk_create = importlib.import_module(f"{gen_pkg}.Desk").DeskCreate

            def build(value: dict):
                replies = value.get("replies")
                return ticket_cls(
                    **{**value, "replies": None if replies is None else [build(r) for r in replies]}
                )

            desk_create(ticket=build(cases["valid"]))
            for name, bad in cases["invalid"].items():
                with pytest.raises(ValidationError):
                    desk_create(ticket=build(bad))
                    pytest.fail(f"accepted: {name}")
        finally:
            sys.path.remove(str(work_dir))
            for mod_name in [m for m in sys.modules if m.split(".")[0] in (gen_pkg, ext_pkg)]:
                del sys.modules[mod_name]
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)
    _rules_passed()
