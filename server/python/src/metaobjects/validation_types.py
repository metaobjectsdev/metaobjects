"""The validation contract carried by a TypeDefinition — so a type validates itself.

Kept separate from the runner (loader/registered_validation.py) so registry.py can put
these on TypeDefinition without an import cycle. Mirrors the TS validation-types.ts /
Java + C# Validation contracts. See
docs/superpowers/specs/2026-06-19-metadata-validation-architecture-design.md.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Callable

if TYPE_CHECKING:
    from .loader.registered_validation import ValidationContext
    from .meta.meta_data import MetaData


#: The code a facet with no ``error_code`` raises when its value names no node.
REF_UNRESOLVED_CODE = "ERR_REF_UNRESOLVED"

#: The code a facet with no ``error_code`` raises when its value names a node of the wrong kind.
REF_WRONG_KIND_CODE = "ERR_REF_WRONG_KIND"


@dataclass(frozen=True)
class NameFacet:
    """The name facet (spec/metamodel-definitions.md): the attribute holds a name of the item
    it is written on, so ``@renamedFrom`` may carry an old value of it. ``form`` is the full form
    of an old name, labels joined by dots. Mirrors the TS ``NameFacet``."""

    form: str


@dataclass(frozen=True)
class ReferenceFacet:
    """The reference facet (``spec/metamodel-definitions.md``, "The reference facet"): what a
    reference attribute may point at. A provider definition carries it as ``ref`` on a
    ``type: "attr"`` child; the spec reader lowers it onto the attribute's ``AttrSchema``, and
    the loader enforces it with no code per provider. Mirrors the TS ``ReferenceFacet``.

    ``target_type`` is one type name, or a tuple of two or more distinct type names (the value
    may name a node of any of them; two of them sharing the name is ambiguous).

    ``target_sub_types`` is ``None`` for any subtype (never empty). ``error_code`` is raised when
    the value does not resolve or resolves to the wrong kind (``None``: the two default codes).
    ``wrong_system_code`` is raised when ``same_system`` fails, and is present exactly when
    ``same_system`` is true."""

    target_type: "str | tuple[str, ...]"
    target_sub_types: tuple[str, ...] | None = None
    field_path: bool = False
    same_system: bool = False
    #: The value names a child of the node another reference attribute of the same node
    #: resolves to: ``within`` names that attribute (``grant.api @operations`` within ``@api``).
    within: str | None = None
    error_code: str | None = None
    wrong_system_code: str | None = None


def reference_target_types(facet: ReferenceFacet) -> tuple[str, ...]:
    """The facet's target types as a tuple: one entry for a single type."""
    t = facet.target_type
    return (t,) if isinstance(t, str) else tuple(t)


@dataclass(frozen=True)
class ReferenceDescriptor:
    """Declares that one attr on a node is a cross-reference to another node: the attribute
    name plus its reference facet. A provider either attaches these to its TypeDefinition in
    code, or (the data form) sets ``ref`` on the attribute in its definition file; the
    registry-derived walk enforces both against the symbol table, so a downstream provider's
    reference validates for free."""

    attr: str
    facet: ReferenceFacet


@dataclass(frozen=True)
class ReferenceMatch:
    """What one reference value names: the path to the target, or the wrong-kind node the
    untyped lookup found instead, or neither. ``over_drop`` marks a ``..::`` that climbs
    above the root package.

    ``path`` is the nodes the lookup walked, from the top-level owner to the target (the last
    entry). A child inherited through ``extends`` is reached through the node it was looked up
    in, so the path is the address the value used, not the target's physical parents."""

    path: tuple["MetaData", ...] | None = None
    wrong_kind: "MetaData | None" = None
    ambiguous: tuple["MetaData", ...] | None = None
    over_drop: bool = False

    @property
    def target(self) -> "MetaData | None":
        """The node the value names, or ``None``."""
        return self.path[-1] if self.path else None


# An imperative validator for a node, carried by its TypeDefinition.
#
# INTENTIONALLY UNUSED BY CORE — do not remove as "dead code": it is an extension point
# (a downstream provider registers a new type with its own validator + error codes — the
# ADR-0023 thesis) and the escape hatch in the config-driven-validation design (#51) for
# novel cross-field rules that fit no declarative shape. Core's per-type validation lives
# in reference descriptors (live) + declarative rule-shapes (#51), not this hook.
NodeValidator = Callable[["MetaData", "ValidationContext"], None]
