"""What a ``@renamedFrom`` entry (ADR-0076) means for the things MetaObjects cannot rename.

``meta migrate`` renames the relational names: schemas, tables, views and columns. Everything
else an old name reaches outside the repo keeps it: a topic, a key inside stored JSON, a
permission somebody was granted. This check says so, once per entry, from the model alone.
It never fails a build. ``metaobjects verify`` prints it.

Mirrors the TS reference ``packages/cli/src/lib/renames-check.ts``: the codes, paths and
message text. ``fixtures/renamed-from-check-conformance/`` is the contract.

* ``WARN_RENAMED_FROM_NOT_APPLIED``: an entry for a marked attribute no tool here renames
* ``WARN_RENAMED_FROM_STORED_JSON``: a renamed field whose old name is a key in stored data
* ``WARN_RENAMED_FROM_PERMISSION``: a rename that changes a permission name the model derives

ADR-0039 NAMING INVERSION: Python ``attr()`` is OWN-ONLY, so every read here is
``get_meta_attr()`` (resolving).
"""
from __future__ import annotations

from collections.abc import Callable, Iterable, Sequence

from metaobjects.api_settings import GUARD_REQUIRED, api_of
from metaobjects.codegen.operation_walk import model_operations
from metaobjects.meta.core.field.field_constants import (
    FIELD_ATTR_COLUMN,
    FIELD_ATTR_OBJECT_REF,
    FIELD_ATTR_STORAGE,
    STORAGE_FLATTENED,
)
from metaobjects.meta.core.field.meta_field import MetaField
from metaobjects.meta.core.renames.renamed_from import (
    old_names_of,
    present_full_name,
    present_name_path,
    renamed_from_entries,
)
from metaobjects.meta.core.renames.renames_constants import RENAMED_FROM_KEY_NAME
from metaobjects.meta.core.transition.lifecycle import entity_transitions
from metaobjects.meta.meta_data import MetaData
from metaobjects.meta.persistence.source.meta_source import MetaSource
from metaobjects.meta.persistence.source.source_constants import (
    SOURCE_ATTR_TABLE,
    SOURCE_ATTR_VIEW,
    SOURCE_ROLE_PRIMARY,
    SOURCE_SUBTYPE_DOCUMENT,
    SOURCE_SUBTYPE_SEARCH,
)
from metaobjects.naming import (
    package_of_resolution_key,
    resolve_column_name,
    resolve_flattened_column_name,
    strip_package,
)
from metaobjects.naming_refs import ref_target
from metaobjects.requirement_check import SEVERITY_WARN, Diagnostic
from metaobjects.rules_check import (
    claimed_transitions,
    command_entities,
    derived_permission_name,
    derives_command,
    needs_permission_name,
)
from metaobjects.rules_settings import RulesSettings
from metaobjects.shared.base_types import TYPE_FIELD, TYPE_OBJECT, TYPE_ORIGIN, TYPE_SOURCE

WARN_RENAMED_FROM_NOT_APPLIED = "WARN_RENAMED_FROM_NOT_APPLIED"
WARN_RENAMED_FROM_STORED_JSON = "WARN_RENAMED_FROM_STORED_JSON"
WARN_RENAMED_FROM_PERMISSION = "WARN_RENAMED_FROM_PERMISSION"

#: The keys ``meta migrate`` renames, as ``(type, attribute)`` of a relational item.
_MIGRATED_KEYS = frozenset({
    (TYPE_FIELD, FIELD_ATTR_COLUMN),
    (TYPE_SOURCE, SOURCE_ATTR_TABLE),
    (TYPE_SOURCE, SOURCE_ATTR_VIEW),
})

#: Stands for each of list, get, create, update and delete: one message for the five names.
_EVERY_VERB = "<verb>"


def check_renames(root: MetaData, settings: RulesSettings) -> list[Diagnostic]:
    """Every advisory for the model's ``@renamedFrom`` entries, in model order within each code."""
    return [*_not_applied(root), *_stored_json(root), *_moved_permissions(root, settings)]


def _warn(code: str, path: str, message: str) -> Diagnostic:
    return Diagnostic(severity=SEVERITY_WARN, code=code, path=path, message=message)


def _either_of(names: Iterable[str]) -> str:
    """``"a"``, or ``"a" or "b"``: the old names of one entry, each written once."""
    return " or ".join(f'"{n}"' for n in dict.fromkeys(names))


def _address_of(node: MetaData) -> str:
    """A node's address: its own when it has a name, else its owner's (a source is often unnamed)."""
    named = node.parent if node.name == "" and node.parent is not None else node
    return ".".join(present_name_path(named))


def _former_simple_names(node: MetaData) -> list[str]:
    # An entry that differs only in its owner leaves the item's own name as it was.
    return [n[-1] for n in old_names_of(node, RENAMED_FROM_KEY_NAME) if n[-1] != node.name]


# ---------------------------------------------------------------------------
# A marked attribute whose store no tool here changes.
# ---------------------------------------------------------------------------


def _not_applied(root: MetaData) -> list[Diagnostic]:
    found: list[Diagnostic] = []

    def visit(node: MetaData) -> None:
        for entry in renamed_from_entries(node):
            key = entry.key
            if key == RENAMED_FROM_KEY_NAME or (node.type, key) in _MIGRATED_KEYS:
                continue
            present = present_full_name(node, key)
            now = "" if present is None else f' to "{".".join(present)}"'
            kind = f"{node.type}.{node.sub_type}"
            article = "an" if kind[0] in "aeiou" else "a"
            address = _address_of(node)
            found.append(_warn(
                WARN_RENAMED_FROM_NOT_APPLIED,
                address,
                f"{address} @{key} was renamed from {_either_of('.'.join(n) for n in entry.old_names)}{now}. "
                f"MetaObjects has no tool that renames {article} {kind} @{key}. Nothing was changed.",
            ))
        # ADR-0039: own — an entry belongs to the node that declares it, and each is visited once.
        for child in node.own_children():
            visit(child)

    visit(root)
    return found


# ---------------------------------------------------------------------------
# Stored JSON and documents, keyed by field name.
# ---------------------------------------------------------------------------


def _held_object(field: MetaData) -> MetaData | None:
    """The value object a field holds, or ``None`` for a field that holds a plain value."""
    target = ref_target(field, FIELD_ATTR_OBJECT_REF)
    return target if target is not None and target.type == TYPE_OBJECT else None


def _fields_of(obj: MetaData) -> list[MetaField]:
    # ADR-0039: resolving — an inherited field is stored under its name too.
    return [c for c in obj.children() if isinstance(c, MetaField)]


def _is_derived_field(field: MetaData) -> bool:
    """A field an ``origin`` fills is read, never stored."""
    return any(c.type == TYPE_ORIGIN for c in field.children())


def _table_of(sources: Sequence[MetaSource]) -> str | None:
    """``schema.table`` of the one table an object is written to, or ``None`` when it has none."""
    source = next((s for s in sources if s.is_writable() and s.role() == SOURCE_ROLE_PRIMARY), None)
    if source is None:
        return None
    present = present_full_name(source, SOURCE_ATTR_TABLE)
    return None if present is None else ".".join(present)


def _stored_json(root: MetaData) -> list[Diagnostic]:
    # The renamed fields in the order they are met, each with every place that stores its name.
    places: dict[MetaData, dict[str, None]] = {}

    def keys_in(obj: MetaData, place: str, seen: set[MetaData]) -> None:
        if obj in seen:
            return
        seen.add(obj)
        for field in _fields_of(obj):
            if _former_simple_names(field):
                places.setdefault(field, {})[place] = None
            held = _held_object(field)
            if held is not None:
                keys_in(held, place, seen)

    for obj in root.children():
        if obj.type != TYPE_OBJECT or obj.is_abstract:
            continue
        sources = [c for c in obj.children() if isinstance(c, MetaSource)]
        for s in sources:
            if s.sub_type in (SOURCE_SUBTYPE_DOCUMENT, SOURCE_SUBTYPE_SEARCH):
                keys_in(obj, f"{obj.resolution_key()} (source.{s.sub_type})", set())
        table = _table_of(sources)
        if table is None:
            continue
        for field in _fields_of(obj):
            held = _held_object(field)
            if held is None or _is_derived_field(field):
                continue
            # ADR-0039: resolving — @storage may be inherited through `extends`.
            if field.get_meta_attr(FIELD_ATTR_STORAGE) != STORAGE_FLATTENED:
                keys_in(held, f"{table}.{resolve_column_name(field)}", set())
                continue
            # Each member of a flattened object is a column of its own, which `meta migrate`
            # renames; only a member that itself holds an object is stored as JSON.
            for member in _fields_of(held):
                inner = _held_object(member)
                if inner is not None:
                    keys_in(inner, f"{table}.{resolve_flattened_column_name(field, member)}", set())

    found: list[Diagnostic] = []
    for renamed, at in places.items():
        address = _address_of(renamed)
        found.append(_warn(
            WARN_RENAMED_FROM_STORED_JSON,
            address,
            f'{address} was renamed from {_either_of(_former_simple_names(renamed))} to "{renamed.name}". '
            f"What is already stored keeps the old key, in: {', '.join(at)}. "
            "MetaObjects does not rewrite stored data; rewrite those keys yourself.",
        ))
    return found


# ---------------------------------------------------------------------------
# Permission names built from the names in the model.
# ---------------------------------------------------------------------------


def _before(former: list[str], present: str) -> list[str]:
    """The names an item was known by before its rename, or its present one when it was not."""
    return former or [present]


def _former_permissions(
    owner: MetaData, paths: Callable[[str], list[str]], now: str
) -> list[str]:
    """The permission names ``owner`` (a root-level item) gave before, for the paths under it."""
    owners = [n[0] for n in old_names_of(owner, RENAMED_FROM_KEY_NAME)]
    names: dict[str, None] = {}
    for fqn in _before(owners, present_name_path(owner)[0]):
        pkg = package_of_resolution_key(fqn)
        for path in paths(strip_package(fqn)):
            names[path if pkg == "" else f"{pkg}.{path}"] = None
    return [n for n in names if n != now]


def _moved_permissions(root: MetaData, settings: RulesSettings) -> list[Diagnostic]:
    found: list[Diagnostic] = []

    def report(path: str, now: str, former: list[str], keep: str) -> None:
        if not former:
            return
        found.append(_warn(
            WARN_RENAMED_FROM_PERMISSION,
            path,
            f'{path} now asks for permission "{now}", which was {_either_of(former)} before the rename. '
            f"Grant the new name to everybody who holds the old one{keep}.",
        ))

    or_declare = ", or keep the old one with @permission"

    for op in model_operations(root):
        if not needs_permission_name(op) or op.parent is None:
            continue
        now = derived_permission_name(op, op.name)
        op_paths = _before(_former_simple_names(op), op.name)
        report(_address_of(op), now, _former_permissions(op.parent, lambda _: op_paths, now), or_declare)

    claimed = claimed_transitions(root)
    for entity in command_entities(root):
        for t in entity_transitions(entity):
            if not derives_command(claimed, settings, entity, t) or not needs_permission_name(t):
                continue
            now = derived_permission_name(entity, f"{entity.name}.{t.name}")
            old_transitions = _before(_former_simple_names(t), t.name)
            # Named by the concrete entity: a transition on a shared base gives each of them its own.
            path = ".".join([entity.resolution_key(), *present_name_path(t)[1:]])
            former = _former_permissions(
                entity, lambda name: [f"{name}.{n}" for n in old_transitions], now
            )
            report(path, now, former, or_declare)

    if api_of(root).guard != GUARD_REQUIRED:
        return found

    def verbs(name: str) -> list[str]:
        return [f"{name}.{_EVERY_VERB}"]

    for obj in root.children():
        if obj.type != TYPE_OBJECT or obj.is_abstract:
            continue
        if not any(isinstance(c, MetaSource) and c.is_rdb() for c in obj.children()):
            continue
        now = derived_permission_name(obj, verbs(obj.name)[0])
        report(obj.resolution_key(), now, _former_permissions(obj, verbs, now), "")
    return found
