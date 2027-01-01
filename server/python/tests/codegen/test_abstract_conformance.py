"""Cross-port abstract-entity conformance for Python codegen.

Loads the shared fixture (``fixtures/codegen-conformance/abstract/input``) and
asserts the feature invariant: an abstract entity emits NO instance/write
artifacts (FastAPI router, filter allowlist), while the Pydantic base *model*
is still emitted (Python concretes subclass it). The DDL half of the invariant
(no CREATE TABLE for an abstract) is now verified TS-side via the committed
canonical schema artifact, since schema migrations are TS-only (ADR-0015).
"""
from pathlib import Path

import metaobjects.core_types  # noqa: F401  — side-effect: registers attr classes

from metaobjects import MetaDataLoader
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.codegen.generators.router_generator import render_router
from metaobjects.codegen.generators.filter_allowlist_generator import render_filter_allowlist
from metaobjects.codegen.generators.entity_model import render_entity_model
from tests.proof import prove_together


_FIXTURE_DIR = Path(__file__).resolve().parents[4] / "fixtures/codegen-conformance/abstract/input"


def _root():
    return MetaDataLoader.from_directory(_FIXTURE_DIR).root


def _by_name() -> dict[str, MetaObject]:
    return {
        o.name.split("::")[-1]: o
        for o in _root().own_children()
        if isinstance(o, MetaObject)
    }


_passed = prove_together("codegen-conformance/abstract", 3)


def test_router_suppressed_for_abstract_emitted_for_concrete() -> None:
    objs = _by_name()
    assert render_router(objs["AbstractRecord"]) is None
    assert render_router(objs["Widget"]) is not None
    _passed()


def test_filter_allowlist_suppressed_for_abstract_emitted_for_concrete() -> None:
    objs = _by_name()
    assert render_filter_allowlist(objs["AbstractRecord"]) is None
    assert render_filter_allowlist(objs["Widget"]) is not None
    _passed()


def test_abstract_base_model_is_still_emitted() -> None:
    """Regression guard: the Pydantic base *model* must still be emitted, and
    concretes must subclass + import it. Suppression applies to instance/write
    artifacts only (router / allowlist / DDL), never the base model."""
    objs = _by_name()
    base_src = render_entity_model(objs["BaseShape"])
    assert "class BaseShape(BaseModel):" in base_src

    widget_src = render_entity_model(objs["Widget"])
    assert "from .BaseShape import BaseShape" in widget_src
    assert "class Widget(BaseShape):" in widget_src
    assert "sku" in widget_src
    _passed()
