"""Reading ``@renamedFrom`` (ADR-0076). Mirrors TypeScript ``core/renames/renamed-from.ts``;
the load checks are in ``loader/validate_renamed_from.py``.

An old name is one string of dot-joined parts; several are separated by commas. A part
that holds a dot or a comma is written in double quotes, with ``""`` for a double quote.
"""
from __future__ import annotations

import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass

from ....naming import resolve_column_name
from ....registry import TypeRegistry
from ....shared.base_types import TYPE_FIELD, TYPE_METADATA, TYPE_SOURCE
from ....shared.separators import PACKAGE_SEP
from ....validation_types import NameFacet
from ...meta_data import MetaData
from ...persistence.source.meta_source import MetaSource
from ...persistence.source.source_constants import (
    PHYSICAL_NAME_ATTR_BY_KIND,
    SOURCE_ATTR_TABLE,
    SOURCE_ATTR_VIEW,
    SOURCE_ROLE_PRIMARY,
)
from ..field.field_constants import FIELD_ATTR_COLUMN
from ..field.meta_field import MetaField
from .renames_constants import (
    ATTR_RENAMED_FROM,
    RENAMED_FROM_DEFAULT_SCHEMA,
    RENAMED_FROM_KEY_NAME,
)

#: The parts of one old name, unquoted: ``public.customers.email`` is three.
OldName = tuple[str, ...]

_NEEDS_QUOTES = re.compile(r'[.,"]')


@dataclass(frozen=True)
class RenamedFromEntry:
    """One key of a ``@renamedFrom`` map with every old name its value lists."""

    key: str
    old_names: tuple[OldName, ...]


def parse_old_names(text: str) -> list[OldName] | None:
    """The old names one value lists, or ``None`` when the text is not a list of dotted names
    (an empty part, an unclosed quote, text beside a quoted part)."""
    names: list[OldName] = []
    parts: list[str] = []
    current = ""
    quoted = False
    in_quotes = False

    def end_part() -> bool:
        nonlocal current, quoted
        part = current if quoted else current.strip()
        current = ""
        quoted = False
        if part == "":
            return False
        parts.append(part)
        return True

    i = 0
    while i < len(text):
        ch = text[i]
        if in_quotes:
            if ch != '"':
                current += ch
            elif text[i + 1 : i + 2] == '"':
                current += ch
                i += 1
            else:
                in_quotes = False
        elif ch == '"':
            if quoted or current.strip() != "":
                return None
            current = ""
            quoted = True
            in_quotes = True
        elif ch in (".", ","):
            if not end_part():
                return None
            if ch == ",":
                names.append(tuple(parts))
                parts = []
        elif not quoted:
            current += ch
        elif ch.strip() != "":
            return None
        i += 1
    if in_quotes or not end_part():
        return None
    names.append(tuple(parts))
    return names


def format_old_name(parts: Sequence[str]) -> str:
    """An old name as it is written: a part holding a dot, a comma, a quote or outer space is quoted."""
    return ".".join(
        '"' + p.replace('"', '""') + '"' if _NEEDS_QUOTES.search(p) or p.strip() != p else p
        for p in parts
    )


def renamed_from_entries(node: MetaData) -> list[RenamedFromEntry]:
    """The entries written ON this node, in key order. Keys whose value does not parse are left out."""
    # ADR-0039: own — a rename is a fact about the node that declares it. Read through
    # `extends`, one renamed base would claim its old name once for every child.
    raw = node.own_attrs().get(ATTR_RENAMED_FROM)
    if not isinstance(raw, dict):
        return []
    entries: list[RenamedFromEntry] = []
    for key, value in sorted(raw.items()):
        old_names = parse_old_names(value) if isinstance(value, str) else None
        if old_names is not None:
            entries.append(RenamedFromEntry(key, tuple(old_names)))
    return entries


def old_names_of(node: MetaData, key: str) -> tuple[OldName, ...]:
    """The old names a node lists under one key."""
    return next((e.old_names for e in renamed_from_entries(node) if e.key == key), ())


def is_top_level(node: MetaData) -> bool:
    """True for a node written directly under the root: its name carries its package."""
    return node.parent is None or node.parent.type == TYPE_METADATA


def present_name_path(node: MetaData) -> list[str]:
    """A node's present name in full, as parts: ``["acme::crm::Customer", "email"]``."""
    parent = node.parent
    if parent is None or parent.type == TYPE_METADATA:
        return [node.resolution_key()]
    return [*present_name_path(parent), node.name]


def name_keys(node: MetaData, registry: TypeRegistry) -> dict[str, NameFacet]:
    """The marked attributes a node may use as a key, with the form each declares."""
    attrs = [*registry.get_common_attrs(), *registry.attrs_of(node.type, node.sub_type)]
    return {a.name: a.names for a in attrs if a.names is not None}


def present_full_name(node: MetaData, key: str) -> list[str] | None:
    """The present value of a marked attribute in its full form, or ``None`` when the model
    alone does not say (a column of a field on an abstract base: it depends on who extends it)."""
    if node.type == TYPE_FIELD and isinstance(node, MetaField) and key == FIELD_ATTR_COLUMN:
        owner = node.parent
        source = next(
            (
                c
                for c in (owner.children() if owner is not None else [])
                if isinstance(c, MetaSource) and c.is_rdb() and c.role() == SOURCE_ROLE_PRIMARY
            ),
            None,
        )
        if source is None or (owner is not None and owner.is_abstract):
            return None
        return [_schema_of(source), source.physical_name(), resolve_column_name(node)]
    # ADR-0039: resolving — the item's present value, wherever it is declared.
    value = node.get_meta_attr(key)
    if (
        node.type == TYPE_SOURCE
        and isinstance(node, MetaSource)
        and node.is_rdb()
        and key in (SOURCE_ATTR_TABLE, SOURCE_ATTR_VIEW)
    ):
        name = node.physical_name() if PHYSICAL_NAME_ATTR_BY_KIND.get(node.effective_kind()) == key else value
        return [_schema_of(node), name] if isinstance(name, str) and name else None
    if not isinstance(value, str) or not value:
        return None
    parsed = parse_old_names(value)
    return list(parsed[0]) if parsed else [value]


def _schema_of(source: MetaSource) -> str:
    # ADR-0039: resolving (inside `schema()`) — an inherited source's @schema lives on the super node.
    return source.schema() or RENAMED_FROM_DEFAULT_SCHEMA


# ---------------------------------------------------------------------------
# Former names in errors.
# ---------------------------------------------------------------------------

#: A quoted reference in a message: quote, relative prefix, dotted name, same quote.
_QUOTED_REFERENCE = re.compile(
    r"""(['"])((?:\.\.::|::)*)([A-Za-z0-9_$-]+(?:(?:::|\.)[A-Za-z0-9_$-]+)*)\1"""
)
_NOT_WORD = re.compile(r"[^A-Za-z0-9_$-]+")


@dataclass
class _FormerNames:
    """The names in use and the old ones, each old one with what it is called now."""

    #: Old full name, or old name without its package, to the present full name.
    paths: dict[str, str]
    #: A member's old name alone: (owner's present short name, old name, present full name).
    members: list[tuple[str, str, str]]
    in_use: set[str]


def _without_package(full_name: str) -> str:
    head, dot, rest = full_name.partition(".")
    return head.rsplit(PACKAGE_SEP, 1)[-1] + dot + rest


def _former_names(root: MetaData) -> _FormerNames:
    former = _FormerNames({}, [], set())

    # ``names`` holds every full name the node has or had, the present one first.
    def visit(node: MetaData, names: Sequence[str]) -> None:
        now = names[0]
        former.in_use.update((now, _without_package(now)))
        for old in names[1:]:
            for key in (old, _without_package(old)):
                former.paths.setdefault(key, now)
        # Resolving: a reference may name an inherited member under any object that has it.
        children = [c for c in node.children() if c.name != ""]
        present = {c.name for c in children}
        for child in children:
            own = [n[-1] for n in old_names_of(child, RENAMED_FROM_KEY_NAME)]
            former.members.extend(
                (node.name, old_name, f"{now}.{child.name}") for old_name in own if old_name not in present
            )
            visit(child, [f"{p}.{n}" for p in names for n in (child.name, *own)])

    for node in root.children():
        if node.name != "":
            old = [n[0] for n in old_names_of(node, RENAMED_FROM_KEY_NAME)]
            visit(node, [node.resolution_key(), *old])
    return former


def _renamed_to(reference: str, former: _FormerNames) -> tuple[str, str] | None:
    """The renamed item a quoted reference names: itself, or the nearest owner on its path."""
    path = reference
    while True:
        # A name that exists is not an old one, whatever an item elsewhere was called.
        if path in former.in_use:
            return None
        now = former.paths.get(path)
        if now is not None:
            return (path, now)
        if "." not in path:
            return None
        path = path.rpartition(".")[0]


def former_name_hints(root: MetaData) -> Callable[[str], str]:
    """A function giving the sentence to put after a message that quotes a former name, or ``""``
    when it quotes none. One rule for every check that reports a name it cannot find, so no
    check has to know about renames. A member's old name written alone counts only when the
    message also names its owner. A message about ``@renamedFrom`` itself gets nothing."""
    former = _former_names(root)
    if not former.paths:
        return lambda message: ""

    def hint(message: str) -> str:
        if f"@{ATTR_RENAMED_FROM}" in message:
            return ""
        words = set(_NOT_WORD.split(message))
        found: dict[str, str] = {}
        for match in _QUOTED_REFERENCE.finditer(message):
            climb, name = match.group(2), match.group(3)
            # A relative reference has no full name of its own: look it up without its package.
            reference = name if climb == "" else _without_package(name)
            hit = _renamed_to(reference, former)
            if hit is not None:
                found[hit[0]] = hit[1]
            elif "." not in reference and PACKAGE_SEP not in reference:
                member = next(
                    (m for m in former.members if m[1] == reference and m[0] in words), None
                )
                if member is not None:
                    found[reference] = member[2]
        if not found:
            return ""
        end = "" if message.endswith((".", "!", "?")) else "."
        return end + "".join(
            f" '{old}' is an old name: it was renamed to '{now}'." for old, now in found.items()
        )

    return hint


__all__ = [
    "RENAMED_FROM_KEY_NAME",
    "OldName",
    "RenamedFromEntry",
    "format_old_name",
    "former_name_hints",
    "is_top_level",
    "name_keys",
    "old_names_of",
    "parse_old_names",
    "present_full_name",
    "present_name_path",
    "renamed_from_entries",
]
