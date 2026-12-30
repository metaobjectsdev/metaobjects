"""The names the ``rules-names`` and ``names`` generators write for the rules and systems of a
model (ADR-0066, ADR-0067 layer 0): the Python twin of the JVM ``RuleNamesWalk``.

Engine, not emit: the generators render these records, and an owned copy of either keeps calling
this walk. Everything here is read through the code ``verify``'s rules check runs, so a permission
name written into a constant is the one ``verify`` reports.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

from metaobjects.codegen.generator import GenContext
from metaobjects.codegen.name_claims import claimed_module_path, module_scope_label
from metaobjects.codegen.operation_walk import operation_permission
from metaobjects.codegen.value_objects import pkg_of
from metaobjects.meta.core.api.api_constants import (
    API_SUBTYPE_OPERATIONAL,
    OPERATION_ATTR_ERRORS,
    OPERATION_ATTR_PERMISSION,
    OPERATION_ATTR_PUBLIC,
)
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.core.systems.systems_constants import SYSTEM_SUBTYPE_SOFTWARE
from metaobjects.meta.core.transition.lifecycle import lifecycles_of, string_list, terminal_states
from metaobjects.meta.meta_data import MetaData
from metaobjects.naming import strip_package, to_snake_case
from metaobjects.rules_check import (
    claimed_transitions,
    command_entities,
    derived_permission_name,
    derives_command,
)
from metaobjects.rules_settings import rules_settings_of
from metaobjects.shared.base_types import TYPE_API, TYPE_OPERATION, TYPE_SYSTEM

#: Anything a Python identifier may not contain. An ``index.lookup`` name is
#: author-chosen and need not be an identifier (``uq_cust_email`` is, ``2fa-idx`` is
#: not); a dict key can be quoted, a module-level constant cannot, so the character
#: is folded to ``_``. Two names that fold together are caught by :class:`Members`,
#: which names both nodes — the same answer a quoted key would have avoided
#: needing, reached honestly instead of by silently keeping one.
_NON_MEMBER_CHAR = re.compile(r"[^0-9A-Za-z_]")


@dataclass(frozen=True)
class Transition:
    """A transition, and the permission its derived command asks: ``None`` when it derives no
    command or is ``@public``."""

    name: str
    permission: str | None


@dataclass(frozen=True)
class LifecycleNames:
    """One lifecycle field of an entity."""

    field: str
    states: tuple[str, ...]
    #: ``None`` when the enum has no ``@default``.
    initial: str | None
    terminal: tuple[str, ...]
    transitions: tuple[Transition, ...]


@dataclass(frozen=True)
class EntityRules:
    """An entity with at least one lifecycle."""

    entity: MetaObject
    lifecycles: tuple[LifecycleNames, ...]


@dataclass(frozen=True)
class OperationNames:
    """A declared operation; ``permission`` is ``None`` when it is ``@public``."""

    name: str
    kind: str
    permission: str | None
    errors: tuple[str, ...]


@dataclass(frozen=True)
class ApiNames:
    """An ``api.operational`` with at least one operation."""

    node: MetaData
    operations: tuple[OperationNames, ...]


@dataclass(frozen=True)
class PackageNames:
    """A metadata package's permissions and declared business errors, each once and sorted."""

    package: str
    permissions: tuple[str, ...]
    business_errors: tuple[str, ...]


@dataclass(frozen=True)
class RuleNames:
    """Everything the model has a name for, whatever this run selected."""

    entities: tuple[EntityRules, ...]
    apis: tuple[ApiNames, ...]
    packages: tuple[PackageNames, ...]


def rule_names_of(ctx: GenContext) -> RuleNames:
    """The model's own rule names: nothing an imported dependency declares."""
    root = ctx.loaded_root
    if root is None:
        return RuleNames((), (), ())
    settings = rules_settings_of(root)
    claimed = claimed_transitions(root)
    commanding = command_entities(root)
    permissions: dict[str, set[str]] = {}
    errors: dict[str, set[str]] = {}

    def permission_of(entity: MetaObject, t: MetaData) -> str | None:
        if entity not in commanding or not derives_command(claimed, settings, entity, t):
            return None
        if t.get_meta_attr(OPERATION_ATTR_PUBLIC) is True:
            return None
        declared = t.get_meta_attr(OPERATION_ATTR_PERMISSION)
        if isinstance(declared, str) and declared:
            return declared
        return derived_permission_name(entity, f"{entity.name}.{t.name}")

    entities: list[EntityRules] = []
    for entity in ctx.entities:
        lifecycles = tuple(
            LifecycleNames(
                field=cycle.field.name,
                states=cycle.states,
                initial=cycle.initial,
                terminal=tuple(terminal_states(cycle)),
                transitions=tuple(Transition(t.name, permission_of(entity, t)) for t in cycle.transitions),
            )
            for cycle in lifecycles_of(entity)
        )
        if not lifecycles:
            continue
        entities.append(EntityRules(entity, lifecycles))
        permissions.setdefault(pkg_of(entity), set()).update(
            t.permission for cycle in lifecycles for t in cycle.transitions if t.permission is not None
        )

    apis: list[ApiNames] = []
    for api in _own_nodes(ctx, TYPE_API, API_SUBTYPE_OPERATIONAL):
        operations = tuple(
            OperationNames(
                op.name, op.sub_type, operation_permission(op), tuple(string_list(op, OPERATION_ATTR_ERRORS))
            )
            for op in api.children()
            if op.type == TYPE_OPERATION
        )
        if not operations:
            continue
        apis.append(ApiNames(api, operations))
        asked = permissions.setdefault(pkg_of(api), set())
        codes = errors.setdefault(pkg_of(api), set())
        for op in operations:
            if op.permission is not None:
                asked.add(op.permission)
            codes.update(op.errors)

    return RuleNames(
        tuple(entities),
        tuple(apis),
        tuple(
            PackageNames(pkg, tuple(sorted(permissions[pkg])), tuple(sorted(errors.get(pkg, ()))))
            for pkg in sorted(permissions)
        ),
    )


def own_systems(ctx: GenContext) -> list[MetaData]:
    """The model's own ``system.software`` nodes, in model order."""
    return _own_nodes(ctx, TYPE_SYSTEM, SYSTEM_SUBTYPE_SOFTWARE)


def child_full_name(parent: MetaData, child: MetaData) -> str:
    """The model address of a root node's child: a member it inherits is named by the node that
    has it."""
    return f"{parent.resolution_key()}.{strip_package(child.name)}"


def _own_nodes(ctx: GenContext, type_: str, sub_type: str) -> list[MetaData]:
    if ctx.loaded_root is None:
        return []
    reference_nodes: set[str] = getattr(ctx.loaded_root, "reference_nodes", set())
    return [
        node
        for node in ctx.loaded_root.children()
        if node.type == type_
        and node.sub_type == sub_type
        and node.resolution_key() not in reference_nodes
        and (ctx.in_scope is None or ctx.in_scope(node.resolution_key()))
    ]


def member(name: str) -> str:
    """The SCREAMING_SNAKE member-name segment for a metadata name — the same
    camelCase-to-snake_case algorithm :func:`metaobjects.naming.to_snake_case`
    already applies for the ``snake_case`` column-naming strategy, upper-cased.
    ``createdAt`` -> ``CREATED_AT``.

    Package-stripped and identifier-folded, because this is applied to author-chosen
    index names as well as to field names.
    """
    return _NON_MEMBER_CHAR.sub("_", to_snake_case(strip_package(name))).upper()


def prefix(name: str) -> str:
    """:func:`member` as the first segment of a constant, which may not start with a digit."""
    segment = member(name)
    return f"_{segment}" if segment[:1].isdigit() else segment


class Members:
    """The names one module or class defines, so two model names that fold into one (``in_review``
    and ``inReview``) are refused naming both, instead of the later one silently winning."""

    def __init__(self, scope: str) -> None:
        self._scope = scope
        self._seen: dict[str, str] = {}

    def add(self, name: str, node: str) -> str:
        """Take *name* for *node* and return it."""
        first = self._seen.setdefault(name, node)
        if first != node:
            raise ValueError(f"{self._scope}: {first} and {node} both become the name {name!r}. Rename one.")
        return name


class NamesModules:
    """Places the modules of one generator in one run. A module gives way to an object whose own
    module already has its name, and to a node that took the name earlier in the model: it is left
    out with a warning naming the owner, and the run goes on."""

    def __init__(self, ctx: GenContext, generator: str) -> None:
        self._ctx = ctx
        self._generator = generator
        self._owners: dict[tuple[str, str], str] = {}
        for obj in ctx.entities:
            self._owners.setdefault((module_scope_label(ctx.config, pkg_of(obj)), obj.name), obj.resolution_key())

    def place(self, pkg: str, module: str, node: str, *, selected: bool = True) -> str | None:
        """The output path of *module* for *node*, or ``None`` when it is not to be written. Call it
        for an unselected node too: which node owns a name does not depend on the selection."""
        owner = self._owners.setdefault((module_scope_label(self._ctx.config, pkg), module), node)
        if not selected:
            return None
        if owner != node:
            self._ctx.warn(
                f'{self._generator}: {node}: no "{module}" module is written, because {owner} already '
                'takes that module name. Rename one, or set output_layout: "package".'
            )
            return None
        return claimed_module_path(self._ctx.claims, self._ctx.config, pkg, module, node)
