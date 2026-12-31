"""Extract/output-parser tier — ADR-0044 collision-scoped naming (#228, Python port).

Python has TWO real bug classes here (worse than a naming cosmetic — see
``extract_delegate_emitter.py``):

  1. ``reachable_vos`` deduped by the bare ``name`` — a second cross-package
     same-short-name value-object was silently DROPPED (never queued, never
     emitted): its mirror dataclass and mapper never made it into the generated
     module, and the root mirror lost the field's shape entirely.
  2. ``ref_vo`` mis-resolved an FQN ``@objectRef`` via a bare-tail short-name
     fallback (the #219 / ADR-0042-banned "wrong node" pattern) — under a
     cross-package bare-name collision it bound whichever same-named
     value-object happened to load first, regardless of which package the FQN
     ref actually pointed at.

Both are exercised against the SAME shared corpus every port's #228 task uses
(``fixtures/template-output-render-conformance/xpkg-collision-json/``): a
``Digest`` payload with two ``field.object`` children, each FQN-``@objectRef``-ing
a DIFFERENT package's same-bare-named ``Note`` (``acme::alpha::Note`` /
``acme::beta::Note``). The proof is generate -> materialize -> import -> RUN: the
generated code must extract each nested value-object into its OWN shape (never
the other's, never dropped).

Design (ADR-0056): the STRICT extract-tier artifact is each value object's own model,
emitted once by the entity generator (``AcmeAlphaNote.py`` / ``AcmeBetaNote.py``,
Pydantic ``BaseModel``s). The collision-qualified names come from
``metaobjects.codegen.value_objects``, which the entity generator AND the extract tier
both ask, so an extractor's import can never diverge from the module that declares it.
"""
from __future__ import annotations

import importlib
import json
import os
import sys
from importlib import import_module
from pathlib import Path

import pytest

import metaobjects.core_types  # noqa: F401 — side-effect: registers attr classes
from metaobjects import InMemoryStringSource, MetaDataLoader
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generator import GenContext
from metaobjects.codegen.generators.extractor_generator import ExtractorGenerator
from metaobjects.codegen.generators.entity_model import EntityModelGenerator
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
from tests.proof import prove_together

# tests/codegen/<file> -> parents[0]=codegen, [1]=tests, [2]=python, [3]=server, [4]=repo-root
CORPUS = (
    Path(__file__).resolve().parents[4]
    / "fixtures"
    / "template-output-render-conformance"
    / "xpkg-collision-json"
)


def _load_corpus_root() -> MetaRoot:
    sources = [
        InMemoryStringSource((CORPUS / f).read_text())
        for f in ("meta.alpha.json", "meta.beta.json", "meta.app.json")
    ]
    res = MetaDataLoader().load(sources)
    assert res.errors == [], res.errors
    return res.root


def _ctx(root: MetaRoot, layout: str = "package") -> GenContext:
    return GenContext(
        entities=[c for c in root.own_children() if isinstance(c, MetaObject)],
        loaded_root=root,
        matches=lambda _e: True,
        config=GenConfig(out_dir="/tmp/out", output_layout=layout),
        warn=lambda _m: None,
    )


def _all_files(root: MetaRoot) -> list:
    return (
        ExtractorGenerator().generate(_ctx(root))
        + OutputParserGenerator().generate(_ctx(root))
        + EntityModelGenerator().generate(_ctx(root))
    )


def _materialize_and_import(files, tmp_path, pkg_name: str):
    pkg_dir = str(tmp_path / pkg_name)
    os.makedirs(pkg_dir, exist_ok=True)
    open(os.path.join(pkg_dir, "__init__.py"), "w").close()
    for f in files:
        target = os.path.join(pkg_dir, f.path)
        # The package layout nests modules in subpackage directories: each is a package.
        d = os.path.dirname(target)
        while d != pkg_dir:
            os.makedirs(d, exist_ok=True)
            open(os.path.join(d, "__init__.py"), "a").close()
            d = os.path.dirname(d)
        with open(target, "w") as fh:
            fh.write(f.content)
    sys.path.insert(0, str(tmp_path))
    for k in list(sys.modules):
        if k == pkg_name or k.startswith(f"{pkg_name}."):
            del sys.modules[k]
    return importlib.import_module(pkg_name)


# ---------------------------------------------------------------------------
# output-parser — both colliding mirrors + mappers emitted (bug class 1).
# ---------------------------------------------------------------------------


_passed = prove_together("template-output-render-conformance/xpkg-collision-json", 6)


def test_output_parser_emits_both_colliding_mirrors_and_mappers() -> None:
    files = [
        f
        for f in OutputParserGenerator().generate(_ctx(_load_corpus_root()))
        if f.path.rsplit("/", 1)[-1] == "digest_prompt_response_parser.py"
    ]
    assert len(files) == 1
    src = files[0].content

    # BOTH mirror dataclasses present, collision-scoped — never a shadowed bare
    # `NoteExtracted` (which would mean the 2nd VO was dropped, or both VOs
    # collapsed onto one).
    assert "class AcmeAlphaNoteExtracted:" in src
    assert "class AcmeBetaNoteExtracted:" in src
    assert "class NoteExtracted:" not in src

    # BOTH mappers present, each named after its own qualified base — never a
    # shadowed bare `_from_note_extracted`.
    assert "def _from_acme_alpha_note_extracted(" in src
    assert "def _from_acme_beta_note_extracted(" in src
    assert "def _from_note_extracted(" not in src

    # The root Digest mirror's fields reference the qualified nested mirror types.
    assert 'fromAlpha: "AcmeAlphaNoteExtracted" | None = None' in src
    assert 'fromBeta: "AcmeBetaNoteExtracted" | None = None' in src

    # Each mapper reads its OWN field — not the other's (would prove a wrong-node
    # cross-wire, not just a naming cosmetic).
    assert 'alphaText=_dlg_str(_read_prop(o, "alphaText"))' in src
    assert 'betaText=_dlg_str(_read_prop(o, "betaText"))' in src
    _passed()


# ---------------------------------------------------------------------------
# extractor — imports + mappers for both colliding value objects' own models.
# ---------------------------------------------------------------------------


def test_extractor_imports_and_maps_both_colliding_value_object_models() -> None:
    files = [
        f
        for f in ExtractorGenerator().generate(_ctx(_load_corpus_root()))
        if f.path.rsplit("/", 1)[-1] == "digest_prompt_extractor.py"
    ]
    assert len(files) == 1
    src = files[0].content

    # Imports BOTH qualified models from the entity generator's own modules — never a
    # bare `Note` (which would bind whichever `Note.py` was written last).
    assert "from ..alpha.Note import Note as AcmeAlphaNote\n" in src
    assert "from ..beta.Note import Note as AcmeBetaNote\n" in src
    assert "from .Note import" not in src

    # BOTH mirror->strict mappers present, named after the qualified model.
    assert "def _to_strict_acme_alpha_note(" in src
    assert "def _to_strict_acme_beta_note(" in src
    assert "def _to_strict_note(" not in src

    # Each mapper constructs its OWN model from its OWN mirror field.
    assert "return AcmeAlphaNote(" in src
    assert "return AcmeBetaNote(" in src
    _passed()


def test_entity_tier_emits_both_colliding_models_never_bare_note() -> None:
    """Sanity: the entity generator (whose modules the extractor above imports) emits
    the SAME two qualified models, one module each — the extract tier asks the same
    naming authority rather than deriving its own."""
    files = {f.path: f.content for f in EntityModelGenerator().generate(_ctx(_load_corpus_root()))}
    assert "Note.py" not in files
    # The type is its own name, in its own package directory — never renamed.
    assert "class Note(BaseModel):" in files["acme/alpha/Note.py"]
    assert "class Note(BaseModel):" in files["acme/beta/Note.py"]
    assert "AcmeAlphaNote(BaseModel)" not in "".join(files.values())
    digest = files["acme/app/Digest.py"]
    assert "from ..alpha.Note import Note as AcmeAlphaNote" in digest
    assert "from ..beta.Note import Note as AcmeBetaNote" in digest
    _passed()


# ---------------------------------------------------------------------------
# Compile + RUN — the strongest proof: each nested VO extracts into ITS OWN
# shape, never the other's (the #219/ADR-0042 "wrong node" bug, bug class 2).
# ---------------------------------------------------------------------------


def test_extract_and_extract_lenient_run_each_nested_vo_into_its_own_shape(
    tmp_path,
) -> None:
    root = _load_corpus_root()
    files = _all_files(root)
    _materialize_and_import(files, tmp_path, "_xpkg_collision_pkg")
    ex = import_module("_xpkg_collision_pkg.acme.app.digest_prompt_extractor")

    text = json.dumps(
        {"fromAlpha": {"alphaText": "AA"}, "fromBeta": {"betaText": "BB"}}
    )

    # Tolerant delegating extract (never raises) — each nested field keeps its
    # OWN shape.
    lenient = ex.extract_lenient_digest_prompt(root, text)
    assert lenient.report.has_lost_required() is False
    assert lenient.data.fromAlpha.alphaText == "AA"
    assert lenient.data.fromBeta.betaText == "BB"

    # Strict extract — full type fidelity end-to-end (entity models + output
    # parser + extractor all agree on the SAME qualified classes).
    strict = ex.extract_digest_prompt(root, text)
    assert strict.fromAlpha.alphaText == "AA"
    assert strict.fromBeta.betaText == "BB"
    assert type(strict).__name__ == "Digest"
    assert type(strict.fromAlpha).__name__ == "Note"
    assert type(strict.fromBeta).__name__ == "Note"
    assert type(strict.fromAlpha) is not type(strict.fromBeta)
    # Each nested model carries ONLY its own package's field — proves fromBeta
    # was never cross-wired onto alpha's shape (the pre-fix wrong-node bug).
    assert not hasattr(strict.fromAlpha, "betaText")
    assert not hasattr(strict.fromBeta, "alphaText")
    _passed()


# ---------------------------------------------------------------------------
# no-churn — a non-colliding nested VO keeps bare names (qualification never
# fires); global constraint: byte-identical when there is no collision.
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


def _responding_prompt(name: str, payload_ref: str, response_ref: str) -> MetaTemplate:
    """ADR-0052 — the inbound tier keys on a ``template.prompt`` declaring
    ``@responseRef``; a ``template.output`` emits no parser, extractor or fragment."""
    tmpl = MetaTemplate(TYPE_TEMPLATE, tc.TEMPLATE_SUBTYPE_PROMPT, name)
    tmpl.set_attr(tc.TEMPLATE_ATTR_PAYLOAD_REF, payload_ref)
    tmpl.set_attr(tc.TEMPLATE_ATTR_RESPONSE_REF, response_ref)
    tmpl.set_attr(tc.TEMPLATE_ATTR_TEXT_REF, "tpl/prompt")
    return tmpl


def test_no_churn_non_colliding_nested_vo_keeps_bare_names() -> None:
    detail = _value_object(
        "Detail",
        [_field("note", fc.FIELD_SUBTYPE_STRING, **{fc.FIELD_ATTR_REQUIRED: True})],
    )
    widget = _value_object(
        "Widget",
        [
            _field(
                "detail",
                fc.FIELD_SUBTYPE_OBJECT,
                **{fc.FIELD_ATTR_OBJECT_REF: "Detail", fc.FIELD_ATTR_REQUIRED: True},
            )
        ],
    )
    tmpl = _responding_prompt("WidgetPrompt", "Widget", "Widget")
    root = MetaRoot(TYPE_METADATA, SUBTYPE_ROOT, "test")
    root.package = "acme::demo"
    for c in (detail, widget, tmpl):
        root.add_child(c)

    parser_src = OutputParserGenerator().generate(_ctx(root, "flat"))[0].content
    extractor_src = ExtractorGenerator().generate(_ctx(root, "flat"))[0].content
    models = {f.path: f.content for f in EntityModelGenerator().generate(_ctx(root, "flat"))}

    assert "class DetailExtracted:" in parser_src
    assert "class WidgetExtracted:" in parser_src
    assert "def _from_detail_extracted(" in parser_src
    assert "AcmeDemo" not in parser_src

    assert "from .Detail import Detail" in extractor_src
    assert "from .Widget import Widget" in extractor_src
    assert "def _to_strict_detail(" in extractor_src
    assert "AcmeDemo" not in extractor_src

    assert "class Detail(BaseModel):" in models["Detail.py"]
    assert "AcmeDemo" not in models["Detail.py"]


# ---------------------------------------------------------------------------
# Fix round 1 (#228 MUST-FIX) — output_parser_generator.py's GENERATED-RUNTIME
# PAYLOAD_NAME lookup. The emitted `extract_lenient_*_with_loader` resolves its
# OWN payload at RUNTIME via `for child in root.own_children(): if child.name
# == PAYLOAD_NAME` — a bare, load-order-dependent first-match scan. When two
# `template.output`s in different packages declare an OWN `@payloadRef` payload
# that shares a bare name, that scan could bind whichever object the loader
# happened to iterate first. Mirrors the TS reference's
# ReportDocAlpha/ReportDocBeta proof (output-parser.ts's `payloadNameCollides`).
#
# Fix round 2 (#228 Important, fable-adjudicated in-scope) — this originally
# authored each `@payloadRef` as an FQN to sidestep a SEPARATE bug found while
# writing this test: `resolve_payload_vo` (then in `payload_vo_generator`, now in
# `metaobjects.codegen.value_objects`; the BUILD-TIME
# `@payloadRef` -> object.value resolver — the loader's own `_validate_templates`
# pass ALREADY resolves this exact ref package-local, so codegen silently
# emitting a DIFFERENT object than the loader validated was in-charter) was not
# referrer-package-aware for a BARE ref, resolving to whichever same-bare-named
# object.value loaded first, regardless of which package the referencing
# template belonged to. Round 2 fixed `resolve_payload_vo` (now routes through
# `naming_refs.resolve_object_ref`, package-local, ADR-0042) — so this now
# authors the REALISTIC common case (a bare, same-package self-reference,
# exactly like the TS reference's own test) and proves BOTH fixes together:
# build-time resolution binds each template to ITS OWN package's `Report`
# (round 2), and the runtime `PAYLOAD_NAME` lookup for that same-bare-name
# collision correctly bakes the FQN (round 1) — tested under BOTH load orders
# (`beta_first`), since the pre-round-2 bug was load-order-dependent.
# ---------------------------------------------------------------------------


def _load_two_package_report_collision_root(*, beta_first: bool = False) -> MetaRoot:
    """Two packages, each declaring its OWN bare-colliding ``Report`` value-object
    and a responding ``template.prompt`` that references it via a BARE (same-package)
    ``@responseRef`` — the realistic common case (mirrors the TS reference's
    ``ReportDocAlpha``/``ReportDocBeta`` test). *beta_first* controls load order
    (``MetaDataLoader().load()`` processes an in-memory source list in the given
    order — unlike the CLI's directory scan, there is no filename to sort by)."""
    alpha = {
        "metadata.root": {
            "package": "acme::alpha",
            "children": [
                {
                    "object.value": {
                        "name": "Report",
                        "children": [
                            {"field.string": {"name": "alphaVal", "@required": True}}
                        ],
                    }
                },
                {
                    "template.prompt": {
                        "name": "ReportDocAlpha",
                        "@payloadRef": "Report",
                        "@responseRef": "Report",
                        "@textRef": "unused/a",
                        "@responseFormat": "json",
                    }
                },
            ],
        }
    }
    beta = {
        "metadata.root": {
            "package": "acme::beta",
            "children": [
                {
                    "object.value": {
                        "name": "Report",
                        "children": [
                            {"field.string": {"name": "betaVal", "@required": True}}
                        ],
                    }
                },
                {
                    "template.prompt": {
                        "name": "ReportDocBeta",
                        "@payloadRef": "Report",
                        "@responseRef": "Report",
                        "@textRef": "unused/b",
                        "@responseFormat": "json",
                    }
                },
            ],
        }
    }
    alpha_src = InMemoryStringSource(json.dumps(alpha))
    beta_src = InMemoryStringSource(json.dumps(beta))
    sources = [beta_src, alpha_src] if beta_first else [alpha_src, beta_src]
    res = MetaDataLoader().load(sources)
    assert res.errors == [], res.errors
    return res.root


@pytest.mark.parametrize(
    "beta_first", [False, True], ids=["alpha-loads-first", "beta-loads-first"]
)
def test_colliding_own_payload_name_binds_own_package_bakes_fqn(
    beta_first: bool,
) -> None:
    """Bare, same-package ``@payloadRef`` — each template binds ITS OWN
    package's ``Report`` at BUILD time (round 2's `resolve_payload_vo` fix),
    regardless of load order, and each bakes ITS OWN FQN for the RUNTIME lookup
    (round 1's fix) — never the bare ``"Report"``, never the other's FQN."""
    root = _load_two_package_report_collision_root(beta_first=beta_first)
    files = OutputParserGenerator().generate(_ctx(root))
    alpha_src = next(
        f for f in files if f.path.rsplit("/", 1)[-1] == "report_doc_alpha_response_parser.py"
    ).content
    beta_src = next(
        f for f in files if f.path.rsplit("/", 1)[-1] == "report_doc_beta_response_parser.py"
    ).content

    # Each template's STRICT parser binds its OWN package's shape — proves
    # round 2's build-time resolve_payload_vo fix (never load-order-dependent). The
    # two `Report` value objects collide, so each model is package-qualified.
    assert "def parse_report_doc_alpha(text: str) -> AcmeAlphaReport:" in alpha_src
    assert "from .Report import Report as AcmeAlphaReport" in alpha_src
    assert "def parse_report_doc_beta(text: str) -> AcmeBetaReport:" in beta_src
    assert "from .Report import Report as AcmeBetaReport" in beta_src

    # Each bakes ITS OWN FQN — never the bare "Report", never the other's FQN.
    assert 'PAYLOAD_NAME = "acme::alpha::Report"' in alpha_src
    assert 'PAYLOAD_NAME = "acme::beta::Report"' in beta_src
    assert 'PAYLOAD_NAME = "Report"' not in alpha_src
    assert 'PAYLOAD_NAME = "Report"' not in beta_src

    # Both resolve via the canonical FQN-exact resolver — never the bare,
    # load-order-dependent `root.own_children()` scan.
    assert "from metaobjects.naming_refs import resolve_object_ref" in alpha_src
    assert "from metaobjects.naming_refs import resolve_object_ref" in beta_src
    assert 'mo = resolve_object_ref(root, PAYLOAD_NAME, "")' in alpha_src
    assert 'mo = resolve_object_ref(root, PAYLOAD_NAME, "")' in beta_src
    assert "root.own_children()" not in alpha_src
    assert "root.own_children()" not in beta_src
    # No leftover unused MetaObject import on the FQN-resolve path.
    assert "meta_object import MetaObject" not in alpha_src
    assert "meta_object import MetaObject" not in beta_src


@pytest.mark.parametrize(
    "beta_first", [False, True], ids=["alpha-loads-first", "beta-loads-first"]
)
def test_colliding_own_payload_names_run_verified_each_extracts_its_own_shape(
    tmp_path, beta_first: bool
) -> None:
    """The strongest proof: generate BOTH output parsers (+ the entity models)
    from a bare, same-package ``@payloadRef`` on each side, materialize + import
    + RUN both against ONE shared MetaRoot. Each must extract via ITS OWN
    payload shape — never the other's, and never dependent on load order (the
    pre-round-2 build-time bug — and the pre-round-1 runtime bug — would BOTH
    have made this load-order-dependent: whichever object iterated first would
    win for BOTH templates)."""
    root = _load_two_package_report_collision_root(beta_first=beta_first)
    files = (
        OutputParserGenerator().generate(_ctx(root))
        + EntityModelGenerator().generate(_ctx(root))
    )
    _materialize_and_import(files, tmp_path, "_payload_collision_pkg")
    alpha_mod = import_module(
        "_payload_collision_pkg.acme.alpha.report_doc_alpha_response_parser"
    )
    beta_mod = import_module("_payload_collision_pkg.acme.beta.report_doc_beta_response_parser")

    # Strict, throw-only parse (FR-006) — each binds its OWN package's shape.
    alpha_payload = alpha_mod.parse_report_doc_alpha(json.dumps({"alphaVal": "AV"}))
    assert alpha_payload.alphaVal == "AV"
    beta_payload = beta_mod.parse_report_doc_beta(json.dumps({"betaVal": "BV"}))
    assert beta_payload.betaVal == "BV"

    alpha_result = alpha_mod.extract_lenient_report_doc_alpha_with_loader(
        root, json.dumps({"alphaVal": "AV"})
    )
    assert alpha_result.report.has_lost_required() is False
    assert alpha_result.data.alphaVal == "AV"

    beta_result = beta_mod.extract_lenient_report_doc_beta_with_loader(
        root, json.dumps({"betaVal": "BV"})
    )
    assert beta_result.report.has_lost_required() is False
    assert beta_result.data.betaVal == "BV"

    # Neither result carries the OTHER template's field (a cross-wire would
    # show up as a spurious extra attribute or the wrong value).
    assert not hasattr(alpha_result.data, "betaVal")
    assert not hasattr(beta_result.data, "alphaVal")
    assert not hasattr(alpha_payload, "betaVal")
    assert not hasattr(beta_payload, "alphaVal")


def test_no_churn_unique_payload_name_keeps_bare_scan_no_fqn_resolver() -> None:
    """Global constraint: a UNIQUE (non-colliding) payload's OWN bare name keeps
    TODAY'S exact runtime lookup — bare ``PAYLOAD_NAME`` + the
    ``root.own_children()`` scan — with NO FQN bake and NO
    ``resolve_object_ref`` import/call. Reuses the xpkg-collision-json corpus's
    ``DigestPrompt`` template, whose OWN response shape (``Digest``) is unique (only the
    NESTED ``Note`` VOs collide — a different, already-fixed concern)."""
    root = _load_corpus_root()
    files = [
        f
        for f in OutputParserGenerator().generate(_ctx(root))
        if f.path.rsplit("/", 1)[-1] == "digest_prompt_response_parser.py"
    ]
    assert len(files) == 1
    src = files[0].content
    assert 'PAYLOAD_NAME = "Digest"' in src
    assert "root.own_children()" in src
    assert "resolve_object_ref" not in src
    assert "from metaobjects.naming_refs" not in src
    _passed()


def test_flat_layout_refuses_the_colliding_corpus_with_err_name_collision() -> None:
    """The type is never renamed to dodge a clash, so the flat layout (one directory)
    cannot hold two `Note` modules: it fails at gen time, naming both nodes and the remedy."""
    with pytest.raises(ValueError) as exc:
        EntityModelGenerator().generate(_ctx(_load_corpus_root(), "flat"))
    msg = str(exc.value)
    assert "ERR_NAME_COLLISION" in msg
    assert "acme::alpha::Note" in msg and "acme::beta::Note" in msg
    assert 'output_layout: "package"' in msg
    _passed()
