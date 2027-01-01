"""FR-010 nested-codegen-gap — the runtime-DELEGATING extract emitter (Python).

The self-contained ``extract_<name>(text)`` path (``extract_schema_emitter`` + the
baked ``ExtractSchema``) covers scalars / enums / scalar-arrays but leaves
nested-object and array-of-object components ``None`` — the historical FR-010 codegen
gap. This module emits the additive *delegating* entry that CLOSES that gap by
wrapping the runtime extract:

    extract_<name>_with_loader(root, text, opts=None) -> ExtractionResult[<Name>Extracted]

It resolves this payload's ``MetaObject`` from the supplied loaded ``MetaRoot`` by its
baked simple name (``PAYLOAD_NAME``), delegates to ``extract_object`` in
:mod:`metaobjects.meta.core.object.object_extract` (which assembles the FULL nested
object graph reflection-free via the Phase A object model — ``MetaObject.new_instance()``
+ the ``MetaField`` set-by-name SPI), then maps the assembled ``ValueObject`` graph into
the typed nullable mirror graph via generated ``_from_<vo>_extracted(o)`` mapper
functions (payload + every reachable nested VO, deduped).

This is the codegen-wrapping-runtime pattern (a generated DAO calling the
dynamic-metadata runtime), mirroring the Java / Kotlin / TS pilots. The generated
mappers read the assembled graph through a tiny ``_read_prop`` helper that mirrors the
``MetaField`` get SPI (``ValueObject.get(name)`` else plain-attribute access), so the
emitted code stays self-sufficient and reflection-free.

Bounded by the cross-port ``MAX_NEST_DEPTH`` via the runtime — codegen here only mirrors
the runtime's resolved object graph, so depth/cycle guarding lives in ``object_extract``.
The emitter dedupes mirrors/mappers by ``resolution_key()`` (the package-qualified FQN,
cycle-safe) — NOT the bare VO ``name``, which would silently collapse two same-short-name
value-objects from different packages into one (ADR-0044, #228).

ADR-0056 rule 3: a mirror is keyed by the VALUE OBJECT, never the template. Every mirror
and mapper — the root's included — is named after the value object's emitted model name
(:func:`~metaobjects.codegen.value_objects.local_name`: ``<Vo>Extracted`` /
``_from_<vo>_extracted``), the same name the entity generator declares the model under, so
a cross-package short-name collision qualifies the mirror exactly as it qualifies the
model. Mirrors stay module-local (declared in each parser module that needs them), like
TypeScript's: a Python module scopes them, so two parsers over one response each carry
their own copy without clashing.
"""
from __future__ import annotations

from collections.abc import Callable

from . import fr010_field_mapping as fm
from metaobjects.codegen.field_names import check_field_collisions, python_field_name
from metaobjects.codegen.value_objects import local_name
from metaobjects.codegen.writer import PyWriter
from metaobjects.meta.core.field import field_constants as fc
from metaobjects.meta.meta_data import MetaData
from metaobjects.naming_refs import ref_target


def ref_vo(field: MetaData, root: MetaData) -> MetaData | None:
    """The ``@objectRef`` target VO for a nested-object field, or ``None`` when
    unresolvable.

    ADR-0059 R7 — the target the loader bound once, read through ``ref_target``: never
    re-resolved in some package, never a short-name match."""
    return ref_target(field, fc.FIELD_ATTR_OBJECT_REF)


def _is_object_field(field: MetaData) -> bool:
    """True iff the field is a nested object reference (``field.object`` — distinct
    from the string-backed ``field.enum``, treated as a scalar)."""
    return field.sub_type == fc.FIELD_SUBTYPE_OBJECT


def mirror_name(vo: MetaData) -> str:
    """The extracted-mirror dataclass name for a value-object: ``<Model>Extracted``, where
    ``<Model>`` is the value object's emitted model name (collision-qualified when another
    object shares its short name)."""
    return f"{local_name(vo)}Extracted"


def mapper_name(vo: MetaData) -> str:
    """The mapper function name for a value-object (``_from_<model_snake>_extracted``)."""
    return f"_from_{_snake(local_name(vo))}_extracted"


def _snake(name: str) -> str:
    """``NpcResponseOutput`` → ``npc_response_output`` (matches the cross-generator
    ``_snake_case`` convention; no acronym handling)."""
    out: list[str] = []
    for i, ch in enumerate(name):
        if ch.isupper() and i > 0:
            out.append("_")
        out.append(ch.lower())
    return "".join(out)


# =============================================================================
# Nested-aware mirror type (recurses into nested mirror names)
# =============================================================================


def _nested_mirror_type(field: MetaData, root: MetaData) -> str:
    """The nullable mirror annotation for one field — nested-aware (nested objects
    become ``<Nested>Extracted``; array-of-objects become ``list[...]``)."""
    if _is_object_field(field):
        target = ref_vo(field, root)
        base = f'"{mirror_name(target)}"' if target is not None else "object"
        elem = f"{base} | None"
        return f"list[{elem}] | None" if fm.is_array(field) else elem
    if fm.is_array(field):
        return "list[str | None] | None"
    if field.sub_type == fc.FIELD_SUBTYPE_ENUM:
        return "str | None"
    kind = fm.scalar_kind(field.sub_type)
    if kind in ("INT", "LONG"):
        return "int | None"
    if kind == "DOUBLE":
        return "float | None"
    if kind == "BOOLEAN":
        return "bool | None"
    return "str | None"


# =============================================================================
# Reachability
# =============================================================================


def reachable_vos(vo: MetaData, root: MetaData) -> list[MetaData]:
    """``vo`` + every value-object reachable through nested ``@objectRef`` fields, in
    stable BFS order, deduped by ``resolution_key()`` (cycle-safe).

    ADR-0044 (#228) — deduping by the bare ``name`` (pre-fix) silently DROPPED a
    second cross-package value-object sharing the first one's bare short name (e.g.
    ``acme::alpha::Note`` + ``acme::beta::Note``): once the first ``Note`` was seen,
    the second's bare name matched ``seen`` and it was never queued/emitted — a
    silent shape loss, not merely a naming cosmetic. ``resolution_key()`` is the
    package-qualified FQN, so two same-short-name VOs from different packages are
    two distinct keys and both survive the walk."""
    out: list[MetaData] = []
    seen: set[str] = set()
    queue: list[MetaData] = [vo]
    while queue:
        cur = queue.pop(0)
        key = cur.resolution_key()
        if key in seen:
            continue
        seen.add(key)
        out.append(cur)
        for f in fm.fields(cur):
            if _is_object_field(f):
                target = ref_vo(f, root)
                if target is not None and target.resolution_key() not in seen:
                    queue.append(target)
    return out


def has_nested(vo: MetaData, root: MetaData) -> bool:
    """True iff ``vo`` (or any reachable nested VO) has a nested-object field."""
    for cur in reachable_vos(vo, root):
        if any(_is_object_field(f) for f in fm.fields(cur)):
            return True
    return False


# =============================================================================
# Nested-aware mirror dataclasses
# =============================================================================


def write_nested_mirror_dataclasses(w: PyWriter, vo: MetaData, root: MetaData) -> None:
    """Write the nested-aware mirror dataclass for ``vo`` and every reachable nested VO
    (deduped), each named :func:`mirror_name`, two blank lines apart."""
    for i, cur in enumerate(reachable_vos(vo, root)):
        if i > 0:
            w.gap()
        _write_one_mirror(w, cur, root)


def _write_one_mirror(w: PyWriter, vo: MetaData, root: MetaData) -> None:
    w.line("@dataclass(frozen=True, slots=True)")
    w.open(f"class {mirror_name(vo)}:")
    w.doc(
        f"Best-effort extracted twin of ``{local_name(vo)}`` — every field nullable",
        "(``None`` where the value was lost or malformed).",
    )
    fields = fm.fields(vo)
    check_field_collisions(vo.name, [f.name for f in fields])
    for f in fields:
        w.line(f"{python_field_name(f.name)}: {_nested_mirror_type(f, root)} = None")
    if not fields:
        w.line("pass")
    w.dedent()


# =============================================================================
# Mapper functions (assembled ValueObject graph -> typed nullable mirror graph)
# =============================================================================


def write_nested_mappers(w: PyWriter, vo: MetaData, root: MetaData) -> None:
    """Write one ``_from_<model>_extracted(o)`` mapper per reachable VO (payload +
    nested, deduped), each named :func:`mapper_name`, two blank lines apart."""
    for i, cur in enumerate(reachable_vos(vo, root)):
        if i > 0:
            w.gap()
        _write_one_mapper(w, cur, root)


def _write_one_mapper(w: PyWriter, vo: MetaData, root: MetaData) -> None:
    mirror = mirror_name(vo)
    w.open(f'def {mapper_name(vo)}(o: object | None) -> "{mirror} | None":')
    w.doc(f"Map an assembled ValueObject graph into a typed ``{mirror}`` mirror; null-tolerant.")
    w.open("if o is None:")
    w.line("return None")
    w.dedent()
    w.open(f"return {mirror}(")
    for f in fm.fields(vo):
        py_name = python_field_name(f.name)
        arg = _mapper_arg(f, root)
        if arg is None:
            # An unresolved @objectRef: the slot stays None, and says why.
            w.line(f"{py_name}=None,  # unresolved @objectRef")
        else:
            w.line(f"{py_name}={arg},")
    w.close(")")
    w.dedent()


def _mapper_arg(field: MetaData, root: MetaData) -> str | None:
    """The mirror-field initializer that reads ``field`` from the assembled object ``o``;
    ``None`` for a nested object whose ``@objectRef`` does not resolve."""
    key = f'"{field.name}"'
    if _is_object_field(field):
        target = ref_vo(field, root)
        if target is None:
            return None
        fn = mapper_name(target)
        if fm.is_array(field):
            return f"_map_object_list(_read_prop(o, {key}), {fn})"
        return f"{fn}(_read_prop(o, {key}))"

    # Enum / scalar / scalar-array: the runtime already coerced; read + light-coerce to
    # the mirror's nullable shape via the locally-defined _dlg_* readers.
    # ARRAY is checked BEFORE the scalar-enum branch: an enum ARRAY must route through
    # the string-LIST reader, not the scalar enum reader — otherwise the list collapses
    # to a single stringified scalar (the cross-port "enum-before-isArray" ordering bug).
    if fm.is_array(field):
        return f"_dlg_str_list(_read_prop(o, {key}))"
    if field.sub_type == fc.FIELD_SUBTYPE_ENUM:
        return f"_dlg_str(_read_prop(o, {key}))"
    kind = fm.scalar_kind(field.sub_type)
    if kind in ("INT", "LONG"):
        return f"_dlg_int(_read_prop(o, {key}))"
    if kind == "DOUBLE":
        return f"_dlg_float(_read_prop(o, {key}))"
    if kind == "BOOLEAN":
        return f"_dlg_bool(_read_prop(o, {key}))"
    return f"_dlg_str(_read_prop(o, {key}))"


# =============================================================================
# Used-helper scoping + the shared helper block
# =============================================================================


def used_helpers(vo: MetaData, root: MetaData) -> set[str]:
    """The generated-helper names the mappers for ``vo`` (+ reachable nested VOs)
    actually reference. ``_read_prop`` is always present once any mapper is emitted."""
    used: set[str] = {"_read_prop"}
    for cur in reachable_vos(vo, root):
        for f in fm.fields(cur):
            if _is_object_field(f):
                if fm.is_array(f):
                    used.add("_map_object_list")
                continue
            if fm.is_array(f):
                # ARRAY before scalar-enum — an enum array uses the string-LIST reader
                # (mirrors the _mapper_arg ordering; avoids the collapse-to-scalar bug).
                used.add("_dlg_str_list")
            elif f.sub_type == fc.FIELD_SUBTYPE_ENUM:
                used.add("_dlg_str")
            else:
                kind = fm.scalar_kind(f.sub_type)
                if kind in ("INT", "LONG"):
                    used.add("_dlg_int")
                elif kind == "DOUBLE":
                    used.add("_dlg_float")
                elif kind == "BOOLEAN":
                    used.add("_dlg_bool")
                else:
                    used.add("_dlg_str")
    return used


# Each helper: name -> its source, as it reads.
_HELPER_BLOCKS: dict[str, Callable[[PyWriter], object]] = {
    "_read_prop": lambda w: w.text("""
        def _read_prop(o: object | None, name: str) -> object | None:
            \"\"\"Read a property from an assembled backing object, mirroring the
            MetaField get SPI (``ValueObject.get(name)`` else plain-attribute access).
            Keeps the mappers reflection-free + backing-agnostic.\"\"\"
            if o is None:
                return None
            getter = getattr(o, "get", None)
            if callable(getter):
                return getter(name)
            return getattr(o, name, None)
    """),
    "_map_object_list": lambda w: w.text("""
        def _map_object_list(v: object | None, fn) -> list | None:
            \"\"\"Map each element of an assembled array via ``fn``; non-list -> None.\"\"\"
            if not isinstance(v, list):
                return None
            return [fn(e) for e in v]
    """),
    "_dlg_str": lambda w: w.text("""
        def _dlg_str(v: object | None) -> str | None:
            return None if v is None else str(v)
    """),
    "_dlg_int": lambda w: w.text("""
        def _dlg_int(v: object | None) -> int | None:
            if v is None:
                return None
            try:
                return int(v)  # type: ignore[arg-type, call-overload]
            except (TypeError, ValueError):
                return None
    """),
    "_dlg_float": lambda w: w.text("""
        def _dlg_float(v: object | None) -> float | None:
            if v is None:
                return None
            try:
                return float(v)  # type: ignore[arg-type]
            except (TypeError, ValueError):
                return None
    """),
    "_dlg_bool": lambda w: w.text("""
        def _dlg_bool(v: object | None) -> bool | None:
            if v is None:
                return None
            if isinstance(v, bool):
                return v
            return str(v).lower() == "true"
    """),
    "_dlg_str_list": lambda w: w.text("""
        def _dlg_str_list(v: object | None) -> list | None:
            if not isinstance(v, list):
                return None
            return [None if e is None else str(e) for e in v]
    """),
}

# Stable emission order (deterministic output).
_HELPER_ORDER: tuple[str, ...] = (
    "_read_prop",
    "_map_object_list",
    "_dlg_str",
    "_dlg_int",
    "_dlg_float",
    "_dlg_bool",
    "_dlg_str_list",
)


def write_delegate_helpers(w: PyWriter, used: set[str]) -> None:
    """Write the shared helper block the generated mappers rely on, scoped to ``used``
    and in stable order, two blank lines apart."""
    w.line("# ---- runtime-delegating extract helpers (generated) ----")
    for name in _HELPER_ORDER:
        if name in used:
            w.gap()
            _HELPER_BLOCKS[name](w)
