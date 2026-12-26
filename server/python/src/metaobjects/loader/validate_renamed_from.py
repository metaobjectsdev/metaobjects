"""The five load checks on ``@renamedFrom`` (ADR-0076).

Mirrors TypeScript ``validateRenamedFrom`` in ``core/renames/renamed-from.ts``.
Whether an old column or table is still in a database is NOT a loader question:
``meta migrate`` decides it. The loader checks only what the model alone can answer.
"""
from __future__ import annotations

from collections.abc import Callable, Sequence

from ..errors import ErrorCode, MetaError
from ..meta.core.renames.renamed_from import (
    OldName,
    format_old_name,
    is_top_level,
    name_keys,
    old_names_of,
    parse_old_names,
    present_full_name,
    present_name_path,
)
from ..meta.core.renames.renames_constants import ATTR_RENAMED_FROM, RENAMED_FROM_KEY_NAME
from ..meta.meta_data import MetaData
from ..registry import TypeRegistry
from ..shared.base_types import TYPE_METADATA
from ..shared.separators import PACKAGE_SEP

_Fail = Callable[..., None]
#: An old name may be claimed once: address of the claim -> the first item that claims it.
_Claims = dict[str, MetaData]


def validate_renamed_from(root: MetaData, registry: TypeRegistry, errors: list[MetaError]) -> None:
    """The five checks, run over every node on the map as written there."""
    claims: _Claims = {}

    def visit(node: MetaData) -> None:
        _check_node(node, root, registry, claims, errors)
        # ADR-0039: own — each node is visited once, where it is declared.
        for child in node.own_children():
            visit(child)

    visit(root)


def _label(node: MetaData) -> str:
    head = f"{node.type}.{node.sub_type}"
    if node.name:
        return f"{head} '{'.'.join(present_name_path(node))}'"
    # A source is often written without a name: say whose it is.
    owner = node.parent
    if owner is not None and owner.type != TYPE_METADATA:
        return f"{head} of '{'.'.join(present_name_path(owner))}'"
    return head


def _name_form(node: MetaData) -> str:
    """What a caller must write for the ``name`` key on this node: ``pkg::Object.member``."""
    depth = len(present_name_path(node))
    return ".".join(["pkg::Object", *(["member"] * (depth - 1))])


def _check_node(
    node: MetaData,
    root: MetaData,
    registry: TypeRegistry,
    claims: _Claims,
    errors: list[MetaError],
) -> None:
    # ADR-0039: own — see renamed_from_entries.
    raw = node.own_attrs().get(ATTR_RENAMED_FROM)
    # A value that is not a map is the attribute-schema pass's error already.
    if not isinstance(raw, dict):
        return

    def fail(message: str, code: ErrorCode = ErrorCode.ERR_BAD_ATTR_VALUE) -> None:
        errors.append(
            MetaError(
                f"{_label(node)} attribute '@{ATTR_RENAMED_FROM}' {message}",
                code,
                envelope=node.source,
            )
        )

    marked = name_keys(node, registry)
    own_name = [RENAMED_FROM_KEY_NAME] if node.name and node.type != TYPE_METADATA else []
    legal = [*own_name, *sorted(marked)]

    for key, value in sorted(raw.items()):
        if key not in legal:
            listed = ", ".join(legal) if legal else "none"
            fail(f"has the key '{key}', which is not a name of this item. Legal keys: {listed}.")
            continue
        if not isinstance(value, str) or value.strip() == "":
            fail(f"key '{key}' must be one non-empty string. Write several old names in that string, separated by commas.")
            continue
        is_name = key == RENAMED_FROM_KEY_NAME
        present = present_name_path(node) if is_name else present_full_name(node, key)
        form = _name_form(node) if is_name else marked[key].form
        size = len(form.split("."))
        old_names = parse_old_names(value)
        if old_names is None:
            fail(
                f"key '{key}' cannot be read: '{value}'. Write each old name as {form}, separated by commas, "
                "with a part that holds a dot or a comma in double quotes."
            )
            continue
        for old in old_names:
            written = format_old_name(old)
            needs_package = (
                is_name
                and present is not None
                and PACKAGE_SEP in present[0]
                and PACKAGE_SEP not in old[0]
            )
            if len(old) != size or needs_package:
                full = _full_spelling(old, present, size)
                suffix = f" Write '{full}'." if full is not None else ""
                fail(f"key '{key}' must be a full old name, {form}, but is '{written}'.{suffix}")
                continue
            if is_name:
                _check_old_name(node, root, old, written, claims, fail)
            else:
                _check_old_value(node, key, written, present, claims, fail)


def _full_spelling(old: OldName, present: Sequence[str] | None, size: int) -> str | None:
    """The full name a partial one most likely means: the missing leading parts are the present ones."""
    if present is None or len(present) != size or len(old) > size:
        return None
    parts = [*present[: size - len(old)], *old]
    if len(old) == size:
        # Every part is there, so what is missing is the first one's package.
        first = present[0]
        parts[0] = first[: first.rfind(PACKAGE_SEP) + len(PACKAGE_SEP)] + old[0]
    return format_old_name(parts)


def _check_old_name(
    node: MetaData, root: MetaData, old: OldName, written: str, claims: _Claims, fail: _Fail
) -> None:
    old_name = old[-1]
    owner = ""
    parent = node.parent
    if is_top_level(node) or parent is None:
        # ADR-0039: own — the root extends nothing; these are the declared top-level items.
        siblings = [c for c in root.own_children() if c.resolution_key() == old_name]
    else:
        if format_old_name(old[:-1]) not in _all_name_paths(parent):
            fail(
                f"key '{RENAMED_FROM_KEY_NAME}' names '{written}', a member of another item. A renamed member "
                f"stays in its own object: write '{format_old_name([*present_name_path(parent), old_name])}'. "
                "Moving a member to another object is not a rename.",
                ErrorCode.ERR_RENAMED_FROM_OTHER_OWNER,
            )
            return
        owner = format_old_name(present_name_path(parent))
        # Resolving: an inherited member of that name is in use too.
        siblings = [c for c in parent.children() if c.name == old_name]
    if any(c.type == node.type for c in siblings):
        fail(
            f"key '{RENAMED_FROM_KEY_NAME}' names '{written}', which is in use now. Remove it from the entry.",
            ErrorCode.ERR_RENAMED_FROM_IN_USE,
        )
        return
    address = f"{RENAMED_FROM_KEY_NAME}\n{node.type}\n{owner}\n{old_name}"
    _claim(node, address, RENAMED_FROM_KEY_NAME, written, claims, fail)


def _check_old_value(
    node: MetaData,
    key: str,
    written: str,
    present: Sequence[str] | None,
    claims: _Claims,
    fail: _Fail,
) -> None:
    if present is not None and format_old_name(present) == written:
        fail(
            f"key '{key}' names '{written}', which is this item's present value. Remove it from the entry.",
            ErrorCode.ERR_RENAMED_FROM_IN_USE,
        )
        return
    _claim(node, f"{key}\n{node.type}\n{written}", key, written, claims, fail)


def _claim(node: MetaData, address: str, key: str, written: str, claims: _Claims, fail: _Fail) -> None:
    first = claims.get(address)
    if first is not None and first is not node:
        fail(
            f"key '{key}' names '{written}', which {_label(first)} claims too. One item had that name: keep one entry.",
            ErrorCode.ERR_RENAMED_FROM_IN_USE,
        )
        return
    claims[address] = node


def _all_name_paths(node: MetaData) -> list[str]:
    """Every full name an item has or had, as written text: its own names under each of its owner's."""
    own = [n[-1] for n in old_names_of(node, RENAMED_FROM_KEY_NAME)]
    parent = node.parent
    if parent is None or parent.type == TYPE_METADATA:
        return [format_old_name([n]) for n in (node.resolution_key(), *own)]
    return [f"{p}.{format_old_name([n])}" for p in _all_name_paths(parent) for n in (node.name, *own)]
