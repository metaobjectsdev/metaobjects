"""Extractor codegen — one ``<template_name>_extractor.py`` per responding
``template.prompt`` (ADR-0052: the extract tier reads a REPLY, so it binds
``@responseRef``; ``template.output`` renders outbound and parses nothing).

The ``extract`` tier (cross-port parity with the Java ``ExtractorCodeGenerator``, the
TS ``renderExtractor``, and the Kotlin / C# ports) sits OVER the existing tolerant
extract. It turns dirty LLM text into the STRICT typed response graph (nested objects +
arrays-of-objects populated) in ONE call:

    extract_<snake>(root, text, opts=None) -> <Vo>
        r = extract_lenient_<snake>_with_loader(root, text, opts)  # nested-capable extract
        if r.report.has_lost_required() or r.report.has_malformed_required(): raise ValueError(...)
        return _to_strict_<vo>(r.data)                             # mirror -> strict mapper

Why the loaded ``root``: the SELF-CONTAINED ``extract_<snake>(text)`` leaves nested
objects ``None`` (the historical FR-010 gap — it only maps a flat dict). The
nested-capable path is ``extract_<snake>_with_loader(root, text, opts)`` (emitted by
``output_parser_generator``), which delegates to the metadata-driven runtime extract and
assembles the FULL nested graph reflection-free. So ``extract`` / the re-exposed
``extract`` are loader (``MetaRoot``)-driven, mirroring the Java ``extract(loader, text)``
and the TS ``extract<Name>(root, text)``.

The extract engine returns an all-nullable ``<Vo>Extracted`` mirror (nested VOs as
``<Nested>Extracted``, arrays as ``list[...]``). ``extract`` maps that onto the value
objects' own Pydantic models (ADR-0056 — imported from the entity generator's ``<Vo>.py``
modules; this generator declares none) via a generated recursive ``_to_strict_<vo>``
mapper — one per value-object reachable through nested ``@objectRef`` fields (deduped,
cycle-safe). The mapper one-shot-constructs each model (harmless for Pydantic's mutable
models, required-by-contract for the C#/Kotlin record ports).

NO registry / binding-provider / factory and NO new flavored object-class generation —
codegen walks the whole type graph statically (the same MetaObject walk the
extract-schema / payload emitters use). ``extract`` is re-exposed unchanged under its
public name.
"""
from __future__ import annotations

from collections.abc import Callable

from metaobjects.apidocs.naming import snake_case as _snake_case
from metaobjects.codegen.constants import generated_header_lines
from metaobjects.codegen.field_names import (
    json_name_of,
    python_field_name,
    shadowed_attribute_names,
)
from metaobjects.codegen.import_path import ModuleScope, use_import
from metaobjects.codegen.name_claims import claimed_module_path
from metaobjects.codegen.generator import EmittedFile, GenContext, Generator
from metaobjects.codegen.generators.find_inbound import (
    inbound_templates,
    response_shape,
)
from metaobjects.codegen.value_objects import (
    is_field_required,
    is_provided_value_object,
    local_name,
    pkg_of,
)
from metaobjects.codegen.writer import PyWriter, call, seq, str_lit
from metaobjects.meta.core.field import field_constants as fc
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.meta_data import MetaData

from ..runtime import extract_delegate_emitter as rde
from ..runtime import fr010_field_mapping as fm
from ..runtime import provided_vo_validator as pvv
from ..runtime.shared_predicates import has_literal_default

_GENERATOR_NAME = "extractor-generator"


def _mapper_name(vo: MetaData) -> str:
    """``_to_strict_<model_snake>`` — the recursive mirror→strict mapper for a VO, named
    after the value object's emitted model (ADR-0056 rule 3)."""
    return f"_to_strict_{_snake_case(local_name(vo))}"


def _value_expr(field: MetaData, root: MetaData, source: str) -> str:
    """The strict value built from the mirror value *source* (an expression known not to
    be ``None``): a nested object goes through its ``_to_strict_*`` mapper, an array drops
    the mirror's null elements, and a scalar/enum passes straight through."""
    if field.sub_type == fc.FIELD_SUBTYPE_OBJECT:
        target = rde.ref_vo(field, root)
        if target is None:
            return source  # unresolved @objectRef — pass the mirror value through
        fn = _mapper_name(target)
        return f"[{fn}(e) for e in {source}]" if fm.is_array(field) else f"{fn}({source})"
    if fm.is_array(field):
        return f"[x for x in {source} if x is not None]"
    return source


def _strict_kwarg(field: MetaData, root: MetaData, shadowed: frozenset[str]) -> str:
    """The keyword argument that builds one field of the value object's model from the
    mirror ``m``, matched to the model's own optionality:

    * ``@required``          → ``f=<value>`` (extract guarantees presence when not lost;
                               a lost array reads as empty through ``or []``)
    * literal ``@default``   → ``**({"f": <value>} if m.f is not None else {})`` — the
                               model types the field ``T`` with that default, so a missing
                               value must be OMITTED; passing ``None`` fails validation
    * otherwise optional     → ``f=m.f``, or ``f=(<value> if m.f is not None else None)``

    A field whose attribute name is *shadowed* by another's JSON name is passed under its
    own JSON name, as ``**{"j": <value>}``.
    """
    name = python_field_name(field.name)
    mirror = f"m.{name}"
    wire = json_name_of(field) if name in shadowed else None

    def keyword(value: str) -> str:
        return f"{name}={value}" if wire is None else f"**{{{str_lit(wire)}: {value}}}"

    if is_field_required(field):
        source = f"({mirror} or [])" if fm.is_array(field) else mirror
        return keyword(_value_expr(field, root, source))
    value = _value_expr(field, root, mirror)
    if has_literal_default(field):
        return f"**({{{str_lit(wire or name)}: {value}}} if {mirror} is not None else {{}})"
    if value == mirror:
        return keyword(mirror)
    return keyword(f"({value} if {mirror} is not None else None)")


def _emit_mapper(w: PyWriter, vo: MetaData, root: MetaData) -> None:
    """One ``_to_strict_<vo>(m) -> <Vo>`` mapper, one-shot-constructing the value object's
    model from the mirror ``m``."""
    strict = local_name(vo)
    validate = (
        isinstance(vo, MetaObject)
        and is_provided_value_object(vo)
        and pvv.has_declared_rules(vo, wire=False)
    )
    w.open(f"def {_mapper_name(vo)}(m) -> {strict}:")
    w.doc(
        f"Map the all-nullable extracted mirror onto the strict ``{strict}``.",
        "One-shot constructed; generated.",
    )
    shadowed = shadowed_attribute_names(fm.fields(vo))
    if validate:
        assert isinstance(vo, MetaObject)
        w.open(f"return {pvv.validator_fn_name(vo)}({strict}(")
        for f in fm.fields(vo):
            w.line(_strict_kwarg(f, root, shadowed), ",")
        w.close("))")
    else:
        w.open(f"return {strict}(")
        for f in fm.fields(vo):
            w.line(_strict_kwarg(f, root, shadowed), ",")
        w.close(")")
    w.dedent()


def _emit_extract(
    w: PyWriter, extract_fn: str, lenient_with_fn: str, root_strict: str, payload: MetaData,
    root_mapper: str,
) -> None:
    """``extract_<snake>``: run the tolerant extract, then map onto the strict payload,
    raising on a lost or malformed required field."""
    w.open(f"def {extract_fn}(root, text, opts=None) -> {root_strict}:")
    w.doc(
        f"Extract a fully-typed ``{root_strict}`` from dirty ``text`` using the",
        f"loaded ``root`` (which must declare the ``{payload.name}`` payload",
        "value-object). Runs the tolerant nested-capable extract, then maps the",
        "extracted mirror graph onto the strict Pydantic payload graph.",
        "",
        ":raises ValueError: iff a ``@required`` field was lost, or present but",
        "unusable (MALFORMED: an undeclared enum member, text for a number).",
    )
    w.line(f"r = {lenient_with_fn}(root, text, opts)")
    w.open("if r.report.has_lost_required() or r.report.has_malformed_required():")
    w.line("unusable = []")
    w.open("if r.report.has_lost_required():")
    w.line(call("unusable.append", ['"lost required field(s): " + ", ".join(r.report.lost_required())']))
    w.dedent()
    w.open("if r.report.has_malformed_required():")
    w.line(
        call(
            "unusable.append",
            ['"malformed required field(s): " + ", ".join(r.report.malformed_required())'],
        )
    )
    w.dedent()
    w.line(f'raise ValueError("{extract_fn}: " + "; ".join(unusable))')
    w.dedent()
    w.line(f"return {root_mapper}(r.data)")
    w.dedent()


def render_extractor(
    template: MetaData,
    root: MetaData,
    *,
    generator: "ExtractorGenerator | None" = None,
    scope: ModuleScope = ModuleScope(),
) -> str | None:
    """Render one ``<snake>_extractor.py`` for a responding ``template.prompt`` node.

    When *generator* is supplied, its ``_emit_mapper`` override is used for each
    mirror→strict mapper (the extension seam); when ``None`` the module-level
    :func:`_emit_mapper` is used.

    Returns ``None`` when the template declares no ``@responseRef`` or the ref can't
    be resolved to a payload target. ADR-0052: no format gate remains —
    ``@responseFormat`` is a closed json|xml set, so every responding prompt has a
    tolerant ``extract_lenient_*_with_loader`` to sit over."""
    # ADR-0052: the extract tier reads a REPLY, so it binds @responseRef.
    shape = response_shape(template)
    if shape is None:
        return None
    payload = shape.vo

    template_name = template.name
    snake = _snake_case(template_name)
    parser_module = f"{snake}_response_parser"
    extract_lenient_with_fn = f"extract_lenient_{snake}_with_loader"
    extract_lenient_fn = f"extract_lenient_{snake}"
    extract_fn = f"extract_{snake}"
    root_strict = local_name(payload)

    fqn = f"{payload.package}::{template_name}" if payload.package else template_name

    # The strict graph (ADR-0056): the response value object's model and every nested
    # value object's model, each imported from the entity generator's `<Vo>.py` (the
    # module name IS the class name). Reachable through @objectRef, deduped, cycle-safe.
    vos = rde.reachable_vos(payload, root)

    w = PyWriter()
    w.header(*generated_header_lines(template_name, fqn))
    w.use_future()
    w.use(extract_lenient_with_fn, scope.sibling(pkg_of(template), parser_module))
    for statement in sorted({scope.import_object(vo) for vo in vos}):
        use_import(w, statement)

    w.gap()
    _emit_extract(
        w, extract_fn, extract_lenient_with_fn, root_strict, payload, _mapper_name(payload)
    )
    w.gap()
    # extract — re-exposed under the public name, delegating to the nested-capable path.
    w.open(f"def {extract_lenient_fn}(root, text, opts=None):")
    w.doc(
        f"Extract a best-effort ``{rde.mirror_name(payload)}`` mirror from dirty",
        "``text`` using the loaded ``root``; never raises. Re-exposes the",
        "nested-capable extract; inspect ``report`` for lost / defaulted fields.",
    )
    w.line(f"return {extract_lenient_with_fn}(root, text, opts)")
    w.dedent()

    # One mirror→strict mapper per reachable VO (root + nested), in BFS order.
    provided_vos = [
        vo for vo in vos if isinstance(vo, MetaObject) and is_provided_value_object(vo)
    ]
    if provided_vos and any(pvv.has_declared_rules(vo, wire=False) for vo in provided_vos):
        w.gap()
        pvv.write_provided_vo_validators(w, provided_vos, wire=False)

    emit_mapper = generator._emit_mapper if generator is not None else _emit_mapper
    for vo in vos:
        w.gap()
        emit_mapper(w, vo, root)

    w.gap()
    w.line("__all__ = ", seq([str_lit(extract_fn), str_lit(extract_lenient_fn)]))
    return w.to_string()


class ExtractorGenerator:
    """Generator wrapping ``render_extractor``. Emits one file per responding
    ``template.prompt`` declared at root level (mirrors ``OutputParserGenerator``)."""

    name = _GENERATOR_NAME

    def __init__(self, *, filter: Callable[[MetaObject], bool] | None = None) -> None:
        self.filter = filter

    def _emit_mapper(self, w: PyWriter, vo: MetaData, root: MetaData) -> None:
        """EXTENSION SEAM — one ``_to_strict_<vo>(m) -> <Vo>`` mirror→strict mapper
        block. Defaults to the module-level :func:`_emit_mapper`; override to customize
        how the extracted mirror graph is mapped onto the value objects' models (e.g.
        coercion, post-validation, default-filling)."""
        _emit_mapper(w, vo, root)

    def _render_module(
        self, template: MetaData, root: MetaData, scope: ModuleScope = ModuleScope()
    ) -> str | None:
        """EXTENSION SEAM — render the whole extractor module for one responding
        ``template.prompt``. Defaults to :func:`render_extractor` (passing this
        instance so the ``_emit_mapper`` override is honored). Override to
        pre/post-process the emitted source or replace the render path."""
        return render_extractor(template, root, generator=self, scope=scope)

    def generate(self, ctx: GenContext) -> list[EmittedFile]:
        root = ctx.loaded_root
        if root is None:
            return []
        files: list[EmittedFile] = []
        # ADR-0052: the direction rule lives in FindInbound, never re-derived here.
        for tmpl in inbound_templates(root):
            scope = ModuleScope(ctx.config.output_layout, pkg_of(tmpl), config=ctx.config)
            content = self._render_module(tmpl, root, scope)
            if content is None:
                ctx.warn(
                    f"{_GENERATOR_NAME}: skipping template.prompt "
                    f"'{tmpl.name}' (@responseRef does not resolve to a payload target)."
                )
                continue
            files.append(
                EmittedFile(
                    path=claimed_module_path(
                        ctx.claims, ctx.config, pkg_of(tmpl),
                        f"{_snake_case(tmpl.name)}_extractor", tmpl.resolution_key(),
                    ),
                    content=content,
                    source_node=tmpl.resolution_key(),
                )
            )
        return files


def extractor_generator(
    *, filter: Callable[[MetaObject], bool] | None = None
) -> Generator:
    """Factory mirroring the TS ``extractor()`` and the Java ``ExtractorCodeGenerator``."""
    return ExtractorGenerator(filter=filter)
