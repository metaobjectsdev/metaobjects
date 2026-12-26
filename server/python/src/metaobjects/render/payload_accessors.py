"""Derived boolean accessors — ``{{#hasFoo}}`` over a payload field ``foo``.

A prompt needs conditional sections ("include the abilities block only when there ARE
abilities"), and the payload contract answers that with a DERIVED accessor rather than an
authored boolean field: the author declares ``abilities`` and ``hasAbilities`` follows
from it. Declaring both would let them disagree.

THE RULE IS SHARED ACROSS PORTS ON PURPOSE. The JVM has carried it since 7.7.7
(``com.metaobjects.render.PayloadAccessors``, emitted onto every generated payload record
and accepted by its ``Verify``), and its comment says the emitter and the verifier share
one rule so they "can never drift apart". Python had neither half, so the same template
verified clean on the JVM and reported drift here — and rendered WRONG rather than
failing, silently dropping the section. Gated cross-port by the
``render-derived-has-accessor`` conformance case.
"""

from __future__ import annotations

import dataclasses
import numbers
from collections.abc import Mapping, Sequence
from typing import Any

__all__ = [
    "HAS_PREFIX",
    "has_accessor_name",
    "capitalize",
    "accessor_value",
    "with_derived_accessors",
    "is_boolean_accessor",
    "LAST_ACCESSOR",
    "is_positional_accessor",
]

#: The ``has`` prefix every derived boolean accessor carries.
HAS_PREFIX = "has"

#: Positional accessor injected into every mapping ELEMENT of a collection, so a list
#: separator needs no hand-computed ``last`` flag: ``{{#items}}{{name}}{{^-last}}, {{/-last}}{{/items}}``.
#: The leading ``-`` cannot collide with a field name and is still an ordinary Mustache tag
#: name, so the template stays valid Mustache. Scalar elements carry none (nowhere to hold a
#: key). An authored key of the same name wins, as for ``has<Field>``.
LAST_ACCESSOR = "-last"

_MAX_DEPTH = 32


def capitalize(s: str) -> str:
    """Capitalize the first character, leaving an already-uppercase one untouched.

    Deliberately NOT ``str.capitalize()``, which also lowercases the remainder.
    """
    if not s:
        return s
    if s[0].isupper():
        return s
    return s[0].upper() + s[1:]


def has_accessor_name(field_name: str) -> str:
    """``"has" + capitalize(name)`` (``abilities`` → ``hasAbilities``).

    Byte-identical to the JVM's ``PayloadAccessors.hasAccessorName``.
    """
    return HAS_PREFIX + capitalize(field_name)


def accessor_value(value: Any) -> bool | None:
    """Is ``value`` "present" for the purposes of ``has<Field>``?

    Mirrors the JVM emitter's per-type bodies exactly: string → non-null and non-blank;
    collection → non-null and non-empty; reference → non-null.

    Returns ``None`` for numbers and booleans, which the JVM deliberately emits NO
    accessor for — they are always-present scalars, and ``{{#hasCount}}`` over an int is
    drift rather than a conditional. Returning ``None`` (rather than ``False``) keeps that
    distinction: nothing is injected, so the name stays unresolved exactly as it is on a
    generated record with no such method.
    """
    if value is None:
        return False
    if isinstance(value, str):
        return bool(value.strip())
    # bool before int — bool IS an int in Python, and a boolean field gets no accessor.
    if isinstance(value, numbers.Number):
        return None
    if isinstance(value, Mapping):
        return True
    if isinstance(value, (Sequence, set, frozenset)):
        return len(value) > 0
    return True


def with_derived_accessors(payload: Any, depth: int = 0) -> Any:
    """A view over ``payload`` carrying its derived ``has<Field>`` accessors, recursively.

    NON-MUTATING — the caller's payload is never touched, because a render must not be
    able to change the object it was handed. An AUTHORED key always wins: if a payload
    genuinely carries ``hasFoo``, that value is kept rather than shadowed.

    Recursion follows Mustache's own scoping: every nested mapping and every sequence
    ELEMENT becomes a context in its own right, so a section over ``abilities`` sees the
    accessors of the ability it is currently iterating.

    A Pydantic model (the generated value-object models a render helper is typed with,
    ADR-0056) is viewed as its JSON-mode dump: a mapping keyed by field name, with enums
    as their wire values and nested models as mappings. Without this the renderer, which
    looks names up in mappings only, resolved every slot of a model payload to nothing and
    rendered an empty body without complaint. Duck-typed on ``model_dump`` so the render
    runtime takes no dependency on pydantic.
    """
    if depth > _MAX_DEPTH:
        return payload  # pathological graph; render is not a validator
    dump = getattr(payload, "model_dump", None)
    if callable(dump) and not isinstance(payload, type):
        payload = dump(mode="json")
    elif dataclasses.is_dataclass(payload) and not isinstance(payload, type):
        payload = {f.name: getattr(payload, f.name) for f in dataclasses.fields(payload)}
    if isinstance(payload, Mapping):
        out: dict[str, Any] = {
            k: with_derived_accessors(v, depth + 1) for k, v in payload.items()
        }
        for k, v in payload.items():
            if not isinstance(k, str):
                continue
            name = has_accessor_name(k)
            if name in payload:  # authored wins
                continue
            derived = accessor_value(v)
            if derived is not None:
                out[name] = derived
        return out
    if isinstance(payload, (str, bytes)):
        return payload
    if isinstance(payload, Sequence):
        last = len(payload) - 1
        items = []
        for i, v in enumerate(payload):
            el = with_derived_accessors(v, depth + 1)
            if isinstance(el, dict):
                el.setdefault(LAST_ACCESSOR, i == last)
            items.append(el)
        return items
    return payload


def is_boolean_accessor(stack: list[list[Any]], name: str) -> bool:
    """True when ``name`` is a derived accessor over a field reachable on ``stack``.

    Mirrors the JVM's ``Verify.isBooleanAccessor``, including its deliberate
    permissiveness: acceptance keys off the FIELD EXISTING, not off its type. Accessors
    are simple (undotted) names; a dotted path is never an accessor.
    """
    if "." in name:
        return False
    if not name.startswith(HAS_PREFIX):
        return False
    # Mustache outward walk (innermost → outermost).
    for frame in reversed(stack):
        for f in frame:
            if name == has_accessor_name(f.name):
                return True
    return False


def is_positional_accessor(in_element: bool, name: str) -> bool:
    """True when ``name`` is ``-last`` and *in_element* says it is available here.

    ``in_element`` is the caller's own precomputed flag (see ``render/verify.py``'s
    walk): true only when the nearest enclosing ARRAY section iterates object
    elements — an array of scalars carries no element to hold the key on, so it
    is unavailable there even nested inside an outer object array."""
    return in_element and name == LAST_ACCESSOR
