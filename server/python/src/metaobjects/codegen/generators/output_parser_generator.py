"""Response parser codegen — one ``<template_name>_response_parser.py`` per
responding ``template.prompt`` (one declaring ``@responseRef``).

FR-006 (Python) per ADR-0010 and ``docs/superpowers/specs/2026-05-25-fr6-python-template-output-parser.md``.

ADR-0052 — a template subtype's axis is DIRECTION. ``template.output`` renders
OUTBOUND (a document, an email) and gets no parser at all; the shape a reply is
parsed INTO is ``@responseRef`` on a ``template.prompt``, never ``@payloadRef``,
which types the request the prompt renders outbound. The direction rule itself
lives in :mod:`~metaobjects.codegen.generators.find_inbound` and is never
re-derived here.

Single-API throw-only convention matches the Python ecosystem norm: Pydantic
raises ``pydantic.ValidationError`` on bad input; callers wrap in ``try/except``
as needed. No dual API — TS uses ``parseX``/``safeParseX`` because Zod's
``safeParse`` is idiomatic; C# uses ``Parse``/``TryParse`` per BCL convention;
Python's ecosystem (Pydantic, Instructor, FastAPI, LangChain structured-output)
is throw-only and a dual surface would feel un-Pythonic.

Import-style emit (ADR-0056): the parser module is a thin ``parse_<name>(text) -> <Vo>``
wrapper that imports the ``@responseRef`` value object's own Pydantic model from the
module the ``entity`` generator emits (``<Vo>.py``) and declares no model of its own. The
same model is what the extract tier builds — one type per value object, in every port.
A run that wires this generator therefore needs ``entity`` too.

The strict ``parse_*`` tier is JSON-ONLY, per ADR-0053: an XML reply gets the
tolerant extract and nothing strict (see
:func:`~metaobjects.codegen.generators.find_inbound.is_xml`)."""
from __future__ import annotations

from collections.abc import Callable

from metaobjects.apidocs.naming import snake_case as _snake_case
from metaobjects.codegen.constants import generated_header_lines
from metaobjects.codegen.generator import EmittedFile, GenContext, Generator
from metaobjects.codegen.generators.find_inbound import (
    inbound_templates,
    is_xml,
    response_shape,
)
from metaobjects.codegen.import_path import ModuleScope, use_import
from metaobjects.codegen.name_claims import claimed_module_path
from metaobjects.codegen.value_objects import is_provided_value_object, local_name, pkg_of
from metaobjects.codegen.writer import PyWriter, call, seq, str_lit
from metaobjects.wire_name_tables import renames
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.meta_data import MetaData

from ..runtime import extract_delegate_emitter as rde
from ..runtime import provided_vo_validator as pvv

_GENERATOR_NAME = "output-parser-generator"


def _payload_name_collides(root: MetaData, payload: MetaObject) -> bool:
    """ADR-0044 (#228) — True iff more than one root-level ``MetaObject`` (ANY
    subtype — matching the exact domain the GENERATED runtime lookup itself
    scans: ``isinstance(child, MetaObject)``, no subtype filter) shares
    *payload*'s bare ``name``.

    The emitted ``extract_lenient_*_with_loader`` resolves its payload at
    RUNTIME via a bare-name-only, load-order-dependent first-match scan over
    ``root.own_children()`` — the same ADR-0042 "wrong node" hazard class
    ``ref_vo`` had before #228, just one layer up (a generated-code runtime
    lookup, not a build-time codegen resolution). When two responding
    ``template.prompt``s in different packages declare an own ``@responseRef``
    shape that shares a bare name, that scan could silently bind whichever object
    the loader happened to iterate first.

    Mirrors the TS reference (``output-parser.ts``'s ``payloadNameCollides``).
    Computed directly against ``root.own_children()`` — the actual domain the
    generated scan searches — rather than read off the value-object name map,
    whose domain is value objects only."""
    return (
        sum(
            1
            for c in root.own_children()
            if isinstance(c, MetaObject) and c.name == payload.name
        )
        > 1
    )


def render_output_parser(
    template: MetaData, root: MetaData, scope: ModuleScope = ModuleScope()
) -> str | None:
    """Render one parser module for a responding ``template.prompt`` node.

    The emitted module imports the ``@responseRef`` value object's model from the
    entity generator's ``<Vo>.py`` and exposes a throw-only ``parse_<name>(text)``
    entry point.

    Returns ``None`` when the template declares no ``@responseRef`` or the ref
    does not resolve (defensive; the loader's template-validation pass would
    normally catch an unresolvable ref first)."""
    # ADR-0052: the shape parsed INTO is @responseRef — the reply. `response_shape`
    # resolves it through the SAME value-object target rule @payloadRef obeys, so a
    # parser can never bind a shape that has no generated model.
    shape = response_shape(template)
    if shape is None:
        return None
    payload = shape.vo

    # ADR-0044 (#228) — computed once, up front: does more than one root-level
    # object share this response VO's bare name? Drives BOTH the conditional
    # `resolve_object_ref` import below and the PAYLOAD_NAME/lookup emission
    # further down.
    payload_name_collides = _payload_name_collides(root, payload)

    template_name = template.name
    snake = _snake_case(template_name)
    # ADR-0056: the strict result IS the response value object's own model; the entity
    # generator writes it as `<Vo>.py`, so the module name is the class name.
    payload_class = local_name(payload)
    parse_fn = f"parse_{snake}"

    fqn = (
        f"{payload.package}::{template_name}"
        if payload.package
        else template_name
    )

    # ADR-0052/0053: the tolerant extract is now UNCONDITIONAL — declaring a response
    # shape IS the request for one, and @responseFormat is a closed json|xml set, so
    # there is no third case left to gate on. The reply's syntax comes from
    # @responseFormat, never @format (the syntax of the rendered prompt BODY); the old
    # @format gate is what let a text-bodied prompt asking for a JSON answer get a
    # strict parser and no extract at all.
    #
    # The strict Pydantic tier is JSON-ONLY: `model_validate_json` is an exact parser,
    # which is what makes strict all-or-nothing meaningful. Layering it over the
    # REPAIRING XML reader would raise or accept based on how much repair happened —
    # not a contract anyone can reason about. So an XML reply gets the tolerant
    # extract and nothing strict.
    emit_strict = not is_xml(shape.format)
    extracted_class = rde.mirror_name(payload)
    extract_lenient_fn = f"extract_lenient_{snake}"

    w = PyWriter()
    w.header(*generated_header_lines(template_name, fqn))
    w.use_future()
    w.use("dataclass", "dataclasses")
    for name in ("Format", "ExtractOptions", "ExtractionResult"):
        w.use(name, "metaobjects.render")
    # FR-010: the single metadata-driven extract path resolves the payload
    # MetaObject from a loaded MetaRoot and delegates to the runtime extract
    # (which assembles the FULL nested object graph reflection-free by reading
    # the live metadata directly). Codegen-wrapping-runtime — mirrors the
    # Java/Kotlin/TS pilots.
    #
    # ADR-0044 (#228) — the payload lookup below is EITHER a bare
    # `root.own_children()` scan (needs the `MetaObject` isinstance check) OR,
    # on a bare-name collision, a canonical FQN-exact `resolve_object_ref` (needs
    # no `MetaObject` import) — so exactly ONE of these two imports is emitted,
    # never both, keeping the generated module import-clean either way.
    if payload_name_collides:
        w.use("resolve_object_ref", "metaobjects.naming_refs")
    else:
        w.use("MetaObject", "metaobjects.meta.core.object.meta_object")
    w.use("extract_object", "metaobjects.meta.core.object.object_extract")
    w.use("MetaRoot", "metaobjects.meta.meta_root")
    # The model is imported ONLY by the strict tier — an XML reply's module would
    # otherwise carry an unused import (the tolerant tier's return type is the
    # all-nullable ``…Extracted`` mirror declared right here).
    payload_is_provided = is_provided_value_object(payload)
    payload_has_rules = payload_is_provided and pvv.has_declared_rules(payload, wire=False)
    if emit_strict:
        use_import(w, scope.import_object(payload))
        if payload_is_provided:
            w.use("TypeAdapter", "pydantic")
            if payload_has_rules:
                w.use("Annotated", "typing")
                w.use("AfterValidator", "pydantic")

    w.gap()
    if emit_strict:
        if payload_has_rules:
            pvv.write_provided_vo_validators(w, [payload], wire=False)
            w.gap()
        w.open(f"def {parse_fn}(text: str) -> {payload_class}:")
        w.text(f'''
            """Parse an LLM response into a typed ``{payload_class}``.

            Raises:
                pydantic.ValidationError: when the input does not match the schema.
            """
        ''')
        # A reply is JSON from outside, so a renamed field is read by its JSON name only.
        by_json_name = ", by_alias=True, by_name=False" if renames(payload) else ""
        if payload_is_provided:
            if payload_has_rules:
                fn = pvv.validator_fn_name(payload)
                w.line(
                    f"return TypeAdapter(Annotated[{payload_class}, AfterValidator({fn})]).validate_json(text{by_json_name})"
                )
            else:
                w.line(f"return TypeAdapter({payload_class}).validate_json(text{by_json_name})")
        else:
            w.line(f"return {payload_class}.model_validate_json(text{by_json_name})")
        w.dedent()
        w.gap()

    # FR-010 nested-AWARE extracted mirror: one ``<Vo>Extracted`` dataclass for the
    # response value object and every reachable nested one, each named after its value
    # object's model (ADR-0056 rule 3). The single (delegating) extract path returns it.
    rde.write_nested_mirror_dataclasses(w, payload, root)
    w.gap()

    # ---- Runtime-delegating extract (the single metadata-driven extract path) ----
    # The baked PAYLOAD_NAME is normally the resolved payload VO's SIMPLE name: the
    # delegating entry resolves the MetaObject from a loaded MetaRoot by it
    # (root child named ``payload.name``), then delegates to the runtime
    # ``extract_object`` (FULL nested graph, reflection-free) and maps the
    # assembled ValueObject graph into the typed nullable mirror graph.
    #
    # ADR-0044 (#228) — a bare ``root.own_children()`` first-match scan (below) is a
    # load-order-dependent "wrong node" hazard when this payload's OWN bare name
    # collides with another root-level object elsewhere in the run (see
    # ``_payload_name_collides``). When it does, PAYLOAD_NAME bakes the FQN
    # (``resolution_key()``) and the lookup resolves via the canonical ADR-0042
    # ``resolve_object_ref`` (FQN-exact, load-order-independent) instead of the
    # scan. A non-colliding payload keeps the bare name + the scan.
    format_enum = "Format.XML" if is_xml(shape.format) else "Format.JSON"
    root_mapper = rde.mapper_name(payload)
    extract_lenient_with_fn = f"{extract_lenient_fn}_with_loader"
    baked_payload_name = (
        payload.resolution_key() if payload_name_collides else payload.name
    )
    w.line("#: Payload value-object name this parser extracts — resolved")
    if payload_name_collides:
        w.line("#: against a loaded MetaRoot at runtime. ADR-0042 FQN (this")
        w.line("#: payload's bare name collides with a same-short-name")
        w.line("#: object elsewhere in the run).")
    else:
        w.line("#: against a loaded MetaRoot at runtime.")
    w.line(f"PAYLOAD_NAME = {str_lit(baked_payload_name)}")
    w.gap()
    rde.write_nested_mappers(w, payload, root)
    w.gap()
    rde.write_delegate_helpers(w, rde.used_helpers(payload, root))
    w.gap()
    w.open(
        call(
            f"def {extract_lenient_with_fn}",
            ["root: MetaRoot", "text: str", "opts: ExtractOptions | None = None"],
        ),
        f" -> ExtractionResult[{extracted_class}]:",
    )
    w.doc(
        "Runtime-delegating tolerant best-effort extraction; never raises.",
        "FULLY populates nested-object and array-of-object components by",
        "delegating to the metadata-driven runtime ``extract_object`` (which",
        "assembles the whole graph reflection-free via the Phase A object",
        "model, reading the live metadata directly), then maps the assembled",
        f"graph into the typed ``{extracted_class}`` mirror.",
        "",
        f":param root: a loaded ``MetaRoot`` that declares the ``{payload.name}`` value-object.",
    )
    if payload_name_collides:
        # ADR-0044 (#228) — PAYLOAD_NAME is a baked FQN; resolve it via the
        # canonical ADR-0042 package-local contract (FQN-exact here, so the
        # "" referrer package is inert) rather than a bare load-order-dependent
        # scan.
        w.line('mo = resolve_object_ref(root, PAYLOAD_NAME, "")')
    else:
        w.line("mo = None")
        # Emits a root-scan into generated code: root is the loader ROOT (never
        # extended, so own == effective) — ADR-0039 sanctioned own in emitted code.
        w.open("for child in root.own_children():")
        w.open("if isinstance(child, MetaObject) and child.name == PAYLOAD_NAME:")
        w.line("mo = child")
        w.line("break")
        w.dedent()
        w.dedent()
    w.open("if mo is None:")
    w.open("raise ValueError(")
    w.line(f'f"{extract_lenient_with_fn}: payload \'{{PAYLOAD_NAME}}\' not found "')
    w.line('"in the supplied MetaRoot"')
    w.close(")")
    w.dedent()
    w.line(f"outcome = extract_object(mo, text, {format_enum}, opts)")
    w.line(f"data = {root_mapper}(outcome.data)")
    w.line("return ExtractionResult(data=data, report=outcome.report)")
    w.dedent()
    w.gap()
    exported = [extract_lenient_with_fn, extracted_class, "PAYLOAD_NAME"]
    if emit_strict:
        exported.insert(0, parse_fn)
    w.line("__all__ = ", seq([str_lit(n) for n in exported]))
    return w.to_string()


class OutputParserGenerator:
    """Generator wrapping ``render_output_parser``. Emits one file per responding
    ``template.prompt`` declared at root level (ADR-0052)."""

    name = _GENERATOR_NAME

    def __init__(self, *, filter: Callable[[MetaObject], bool] | None = None) -> None:
        # The ``filter`` arg matches the cross-generator contract even though
        # this generator iterates templates (not entities) and doesn't apply
        # entity-level filters today.
        self.filter = filter

    def _render_module(
        self, template: MetaData, root: MetaData, scope: ModuleScope = ModuleScope()
    ) -> str | None:
        """EXTENSION SEAM — render the whole parser module for one responding
        ``template.prompt``. Defaults to :func:`render_output_parser` (the strict
        ``parse_*`` + the FR-010 tolerant ``extract_lenient_*`` twins). Override to
        pre/post-process the emitted source, or to replace the strict-parser /
        lenient-extractor emission entirely."""
        return render_output_parser(template, root, scope)

    def generate(self, ctx: GenContext) -> list[EmittedFile]:
        root = ctx.loaded_root
        if root is None:
            return []
        files: list[EmittedFile] = []
        # ADR-0052: the direction rule lives in FindInbound, never re-derived here.
        # Only a RESPONDING template.prompt gets a parser file; template.output
        # renders outbound and parses nothing.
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
                        f"{_snake_case(tmpl.name)}_response_parser", tmpl.resolution_key(),
                    ),
                    content=content,
                    source_node=tmpl.resolution_key(),
                )
            )
        return files


def output_parser_generator(
    *, filter: Callable[[MetaObject], bool] | None = None
) -> Generator:
    """Factory mirroring the TS ``outputParser()`` and C# ``OutputParserGenerator``."""
    return OutputParserGenerator(filter=filter)
