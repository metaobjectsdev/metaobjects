"""Validation codegen for ``@provided`` value objects (ADR-0026).

A ``@provided`` value object is supplied by hand-written Python code (for example a plain
``@dataclass`` or a Pydantic ``BaseModel`` with no ``Field(...)`` constraints). Codegen writes
no class for it, yet every declared field rule on its metadata declaration (``@required``,
FR-036 Pin 1 required non-empty string on the wire tier, ``@maxLength``, ``validator.length``,
``validator.numeric``, ``validator.regex``, ``validator.array``, ``@stringFormat``
email/hostname, enum ``@values``, and nested value objects) must STILL run wherever generated
models, response parsers, extractors, or service routes accept a value of that type.

Emitted ONLY when a ``@provided`` value object with declared rules is actually referenced, so
projects that do not mark any value object ``@provided`` receive byte-identical output.
"""
from __future__ import annotations

import re
from collections.abc import Iterable

from metaobjects.apidocs.naming import snake_case
from metaobjects.codegen.type_map import effective_enum_values, field_is_array
from metaobjects.codegen.value_objects import (
    is_provided_value_object,
    local_name,
    object_ref_target,
)
from metaobjects.codegen.field_names import json_name_of, python_field_name
from metaobjects.codegen.writer import PyWriter, str_lit
from metaobjects.meta.core.field import field_constants as fc
from metaobjects.meta.core.field.meta_field import MetaField
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.core.validator import validator_constants as vc
from metaobjects.shared.base_types import TYPE_VALIDATOR

# Canonical hostname matcher matching entity_model._HOSTNAME_REGEX (ADR-0036/0037 Wave 3).
_HOSTNAME_REGEX = (
    r"^(?=.{1,253}$)([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)"
    r"(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$"
)


def _is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _validators(field: MetaField, sub_type: str) -> list[MetaField]:
    return [
        c
        for c in field.children()
        if c.type == TYPE_VALIDATOR and c.sub_type == sub_type
    ]


def _first_int_attr(field: MetaField, sub_type: str, attr_name: str) -> int | None:
    for v in _validators(field, sub_type):
        # ADR-0039 sanctioned own: a validator's @min/@max are its own declared bounds.
        val = v.attr(attr_name)
        if _is_int(val):
            return int(val)
    return None


def _full_match_pattern(raw: str, field: MetaField) -> str:
    anchored = f"^(?:{raw})\\Z"
    try:
        re.compile(anchored, re.ASCII)
    except re.error as exc:
        raise ValueError(
            f"field '{field.name}': validator pattern {raw!r} is not valid in Python's re "
            f"({exc}); Unicode property classes such as \\p{{L}} are not supported by the "
            "Python port, spell the character class out"
        ) from exc
    return anchored


def _field_rule_spec(field: MetaField, *, wire: bool) -> dict[str, object]:
    """Every declared validation constraint on *field* relevant to a ``@provided`` VO."""
    spec: dict[str, object] = {}
    required = field.attrs().get(fc.FIELD_ATTR_REQUIRED) is True
    if required:
        spec["required"] = True

    is_arr = field_is_array(field)
    if is_arr:
        arr_min = _first_int_attr(field, vc.VALIDATOR_SUBTYPE_ARRAY, vc.VALIDATOR_ATTR_MIN)
        arr_max = _first_int_attr(field, vc.VALIDATOR_SUBTYPE_ARRAY, vc.VALIDATOR_ATTR_MAX)
        if arr_min is not None:
            spec["arr_min"] = arr_min
        if arr_max is not None:
            spec["arr_max"] = arr_max
    else:
        if field.sub_type != fc.FIELD_SUBTYPE_ENUM:
            min_len = _first_int_attr(field, vc.VALIDATOR_SUBTYPE_LENGTH, vc.VALIDATOR_ATTR_MIN)
            max_len = _first_int_attr(field, vc.VALIDATOR_SUBTYPE_LENGTH, vc.VALIDATOR_ATTR_MAX)
            field_max = field.attrs().get(fc.FIELD_ATTR_MAX_LENGTH)
            if _is_int(field_max):
                max_len = int(field_max) if max_len is None else min(max_len, int(field_max))
            if wire and field.sub_type == fc.FIELD_SUBTYPE_STRING and required:
                if min_len is None:
                    min_len = 1
                elif min_len == 0:
                    min_len = None
            if min_len is not None:
                spec["min_length"] = min_len
            if max_len is not None:
                spec["max_length"] = max_len

        num_min = _first_int_attr(field, vc.VALIDATOR_SUBTYPE_NUMERIC, vc.VALIDATOR_ATTR_MIN)
        num_max = _first_int_attr(field, vc.VALIDATOR_SUBTYPE_NUMERIC, vc.VALIDATOR_ATTR_MAX)
        if num_min is not None:
            spec["ge"] = num_min
        if num_max is not None:
            spec["le"] = num_max

        for v in _validators(field, vc.VALIDATOR_SUBTYPE_REGEX):
            # ADR-0039 sanctioned own: validator @pattern is its own declared value.
            pattern = v.attr(vc.VALIDATOR_ATTR_PATTERN)
            if isinstance(pattern, str):
                spec["pattern"] = _full_match_pattern(pattern, field)
                break

        if (
            field.sub_type == fc.FIELD_SUBTYPE_STRING
            and field.attrs().get(fc.FIELD_ATTR_STRING_FORMAT) == fc.STRING_FORMAT_HOSTNAME
        ):
            spec["pattern"] = _full_match_pattern(_HOSTNAME_REGEX, field)

    if (
        field.sub_type == fc.FIELD_SUBTYPE_STRING
        and field.attrs().get(fc.FIELD_ATTR_STRING_FORMAT) == fc.STRING_FORMAT_EMAIL
    ):
        spec["email"] = True

    if field.sub_type == fc.FIELD_SUBTYPE_ENUM:
        enum_values = effective_enum_values(field)
        if enum_values:
            spec["enum_values"] = tuple(enum_values)

    if field.sub_type in (fc.FIELD_SUBTYPE_OBJECT, fc.FIELD_SUBTYPE_MAP):
        target = object_ref_target(field)
        if target is not None:
            spec["nested_target"] = target

    return spec


def validator_fn_name(vo: MetaObject, suffix: str = "") -> str:
    """Module-private validator helper name for *vo* (collision-safe via ``local_name``)."""
    return f"_validate_{snake_case(local_name(vo))}{suffix}"


def has_declared_rules(
    vo: MetaObject, *, wire: bool, _seen: frozenset[str] = frozenset()
) -> bool:
    """True iff *vo* (or any reachable nested VO) has at least one declared rule to enforce.
    A cross-field validator is a wire-tier rule, as it is on a generated model."""
    key = vo.resolution_key()
    if key in _seen:
        return False
    if wire and any(c.type == TYPE_VALIDATOR for c in vo.children()):
        return True
    next_seen = _seen | {key}
    for f in vo.fields():
        spec = _field_rule_spec(f, wire=wire)
        nested = spec.pop("nested_target", None)
        if spec:
            return True
        if isinstance(nested, MetaObject) and has_declared_rules(
            nested, wire=wire, _seen=next_seen
        ):
            return True
    return False


def reachable_validated_vos(
    roots: Iterable[MetaObject], *, wire: bool
) -> list[MetaObject]:
    """Every VO reachable from *roots* (including *roots*) that has declared rules, in
    deterministic order, deduped by ``resolution_key()``."""
    out: list[MetaObject] = []
    seen: set[str] = set()
    queue: list[MetaObject] = list(roots)
    while queue:
        cur = queue.pop(0)
        key = cur.resolution_key()
        if key in seen:
            continue
        seen.add(key)
        if not has_declared_rules(cur, wire=wire):
            continue
        out.append(cur)
        for f in cur.fields():
            if f.sub_type in (fc.FIELD_SUBTYPE_OBJECT, fc.FIELD_SUBTYPE_MAP):
                target = object_ref_target(f)
                if target is not None and target.resolution_key() not in seen:
                    queue.append(target)
    return out


def provided_fields_of(fields: Iterable[MetaField], *, wire: bool) -> list[tuple[MetaField, MetaObject]]:
    """Every ``(field, target_vo)`` among *fields* whose ``@objectRef`` targets a ``@provided``
    value object carrying declared rules."""
    out: list[tuple[MetaField, MetaObject]] = []
    for f in fields:
        if f.sub_type not in (fc.FIELD_SUBTYPE_OBJECT, fc.FIELD_SUBTYPE_MAP):
            continue
        target = object_ref_target(f)
        if target is None or not is_provided_value_object(target):
            continue
        if has_declared_rules(target, wire=wire):
            out.append((f, target))
    return out


def _write_one_validator(
    w: PyWriter,
    vo: MetaObject,
    *,
    wire: bool,
    validated_keys: set[str],
    suffix: str,
    rules_fn: str | None,
) -> None:
    w.use("Any", "typing")
    fn = validator_fn_name(vo, suffix)
    w.open(f"def {fn}(v: Any) -> Any:")
    w.doc(f"Validate declared metadata constraints on ``{local_name(vo)}``.")
    w.open("if v is None:")
    w.line(f"raise ValueError({str_lit(f'{vo.name}: value must not be None')})")
    w.dedent()
    for f in vo.fields():
        spec = _field_rule_spec(f, wire=wire)
        nested = spec.get("nested_target")
        nested_vo = (
            nested
            if isinstance(nested, MetaObject) and nested.resolution_key() in validated_keys
            else None
        )
        non_nested_keys = [k for k in spec if k != "nested_target"]
        if not non_nested_keys and nested_vo is None:
            continue
        # Read the SAFE generated attribute name first (python_field_name: `from` -> `from_`,
        # `_links` -> `links_`) so a hand-written class matches generated models; fall back to
        # the declared raw name for classes written before escaping existed. An error
        # carries the JSON name.
        py_name = python_field_name(f.name)
        wire_name = json_name_of(f)
        if py_name != f.name:
            w.line(
                f"_val = getattr(v, {str_lit(py_name)}) if hasattr(v, {str_lit(py_name)}) "
                f"else getattr(v, {str_lit(f.name)}, None)"
            )
        else:
            w.line(f"_val = getattr(v, {str_lit(f.name)}, None)")
        if spec.get("required"):
            w.open("if _val is None:")
            w.line(f"raise ValueError({str_lit(f'{wire_name}: required field must not be None')})")
            w.dedent()
        has_value_checks = any(k != "required" for k in non_nested_keys) or nested_vo is not None
        if not has_value_checks:
            continue
        w.open("if _val is not None:")
        is_arr = field_is_array(f)
        if "arr_min" in spec:
            m = spec["arr_min"]
            w.open(f"if len(_val) < {m}:")
            w.line(f"raise ValueError({str_lit(f'{wire_name}: must have at least {m} item(s)')})")
            w.dedent()
        if "arr_max" in spec:
            m = spec["arr_max"]
            w.open(f"if len(_val) > {m}:")
            w.line(f"raise ValueError({str_lit(f'{wire_name}: must have at most {m} item(s)')})")
            w.dedent()
        if "min_length" in spec:
            m = spec["min_length"]
            w.open(f"if len(_val) < {m}:")
            w.line(f"raise ValueError({str_lit(f'{wire_name}: length must be >= {m}')})")
            w.dedent()
        if "max_length" in spec:
            m = spec["max_length"]
            w.open(f"if len(_val) > {m}:")
            w.line(f"raise ValueError({str_lit(f'{wire_name}: length must be <= {m}')})")
            w.dedent()
        if "ge" in spec:
            m = spec["ge"]
            w.open(f"if _val < {m}:")
            w.line(f"raise ValueError({str_lit(f'{wire_name}: must be >= {m}')})")
            w.dedent()
        if "le" in spec:
            m = spec["le"]
            w.open(f"if _val > {m}:")
            w.line(f"raise ValueError({str_lit(f'{wire_name}: must be <= {m}')})")
            w.dedent()
        if "pattern" in spec:
            w.use_module("re")
            pat = str(spec["pattern"])
            w.open(f"if re.compile({str_lit(pat)}, re.ASCII).search(_val) is None:")
            w.line(f"raise ValueError({str_lit(f'{wire_name}: value does not match pattern')})")
            w.dedent()
        if spec.get("email"):
            w.use("EmailStr", "pydantic")
            w.use("TypeAdapter", "pydantic")
            if is_arr:
                w.open("for _elem in _val:")
                w.line("TypeAdapter(EmailStr).validate_python(_elem)")
                w.dedent()
            else:
                w.line("TypeAdapter(EmailStr).validate_python(_val)")
        if "enum_values" in spec:
            allowed = spec["enum_values"]
            assert isinstance(allowed, tuple)
            allowed_lit = "(" + ", ".join(str_lit(x) for x in allowed) + ("," if len(allowed) == 1 else "") + ")"
            if is_arr:
                w.open("for _elem in _val:")
                w.open(f"if getattr(_elem, 'value', _elem) not in {allowed_lit}:")
                w.line(f"raise ValueError({str_lit(f'{wire_name}: invalid enum value')})")
                w.dedent()
                w.dedent()
            else:
                w.open(f"if getattr(_val, 'value', _val) not in {allowed_lit}:")
                w.line(f"raise ValueError({str_lit(f'{wire_name}: invalid enum value')})")
                w.dedent()
        if nested_vo is not None:
            nested_fn = validator_fn_name(nested_vo, suffix)
            if f.sub_type == fc.FIELD_SUBTYPE_MAP:
                w.open("for _item in _val.values():")
                w.line(f"{nested_fn}(_item)")
                w.dedent()
            elif is_arr:
                w.open("for _item in _val:")
                w.line(f"{nested_fn}(_item)")
                w.dedent()
            else:
                w.line(f"{nested_fn}(_val)")
        w.dedent()
    if rules_fn is not None:
        w.line(f"{rules_fn}(v)")
    w.line("return v")
    w.dedent()


def write_provided_vo_validators(
    w: PyWriter,
    roots: Iterable[MetaObject],
    *,
    wire: bool,
    suffix: str = "",
    rules_fns: dict[str, str] | None = None,
) -> list[MetaObject]:
    """Emit module-level ``_validate_<vo>`` helpers for every VO reachable from *roots* that
    has declared rules. *rules_fns* names, by ``resolution_key()``, the cross-field rule
    function the caller wrote for a VO. Returns the list of emitted VOs (empty when none)."""
    vos = reachable_validated_vos(roots, wire=wire)
    if not vos:
        return []
    validated_keys = {v.resolution_key() for v in vos}
    for i, vo in enumerate(vos):
        if i > 0:
            w.gap()
        _write_one_validator(
            w,
            vo,
            wire=wire,
            validated_keys=validated_keys,
            suffix=suffix,
            rules_fn=(rules_fns or {}).get(vo.resolution_key()),
        )
    return vos


def write_field_validators(
    w: PyWriter, fields: Iterable[MetaField], *, wire: bool, suffix: str = ""
) -> bool:
    """Emit Pydantic ``@field_validator`` methods inside a ``BaseModel`` class for every field
    among *fields* whose target is a ``@provided`` value object carrying declared rules.
    Returns ``True`` iff at least one validator method was written."""
    pairs = provided_fields_of(fields, wire=wire)
    if not pairs:
        return False
    w.use("field_validator", "pydantic")
    w.use("Any", "typing")
    for f, target in pairs:
        fn = validator_fn_name(target, suffix)
        py_name = python_field_name(f.name)
        w.blank()
        w.line(f'@field_validator({str_lit(py_name)}, mode="after")')
        w.line("@classmethod")
        w.open(f"def _validate_provided_{py_name}(cls, v: Any) -> Any:")
        w.open("if v is not None:")
        if f.sub_type == fc.FIELD_SUBTYPE_MAP:
            w.open("for _item in v.values():")
            w.line(f"{fn}(_item)")
            w.dedent()
        elif field_is_array(f):
            w.open("for _item in v:")
            w.line(f"{fn}(_item)")
            w.dedent()
        else:
            w.line(f"{fn}(v)")
        w.dedent()
        w.line("return v")
        w.dedent()
    return True
