"""The names a model's business rules declare or derive, as constants (ADR-0066, ADR-0067
layer 0). It writes nothing for a model with no lifecycle and no operation. Otherwise:

* ``<entity>_rules.py`` per entity with a lifecycle: for each lifecycle field its states and
  transitions as a ``StrEnum`` each, the initial and terminal states, and the permission each
  derived command asks the policy about.
* ``<api>_operations.py`` per ``api.operational``: its full name, and each operation's name,
  permission (absent when ``@public``) and declared error codes.
* ``<stem>_rule_permissions.py`` and ``<stem>_rule_error_codes.py`` per metadata package, the stem
  the service files use: every permission the package asks about, the codes the enforcing shell
  answers on its own, and every business error the package declares.

A run that selects entities writes the ``<entity>_rules.py`` of those only; an API and a package
list always hold the whole model's names. Subclass and override a ``render_*`` method to change one
module.
"""
from __future__ import annotations

from collections.abc import Callable, Sequence

from metaobjects.apidocs.naming import service_stem, snake_case
from metaobjects.codegen.constants import generated_header_lines
from metaobjects.codegen.generator import EmittedFile, GenContext, Generator
from metaobjects.codegen.rule_names_walk import (
    ApiNames,
    EntityRules,
    LifecycleNames,
    Members,
    NamesModules,
    PackageNames,
    member,
    prefix,
    rule_names_of,
)
from metaobjects.codegen.value_objects import pkg_of
from metaobjects.codegen.writer import PyWriter, str_lit
from metaobjects.meta.core.api.api_constants import SHELL_ERROR_CODES


class RulesNamesGenerator:
    """Generator: the ``rules-names`` modules described above."""

    name = "rules-names"

    def generate(self, ctx: GenContext) -> list[EmittedFile]:
        model = rule_names_of(ctx)
        modules = NamesModules(ctx, self.name)
        files: list[EmittedFile] = []

        def write(
            pkg: str, module: str, node: str, render: Callable[[], str],
            *, source_node: str | None = None, selected: bool = True,
        ) -> None:
            path = modules.place(pkg, module, node, selected=selected)
            if path is not None:
                files.append(EmittedFile(path=path, content=render(), source_node=source_node))

        for e in model.entities:
            key = e.entity.resolution_key()
            write(
                pkg_of(e.entity), f"{snake_case(e.entity.name)}_rules", key, lambda: self.render_entity(e),
                source_node=key, selected=ctx.matches(e.entity) and ctx.is_selected(e.entity),
            )
        for api in model.apis:
            key = api.node.resolution_key()
            write(
                pkg_of(api.node), f"{snake_case(api.node.name)}_operations", key, lambda: self.render_api(api),
                source_node=key,
            )
        for p in model.packages:
            stem = snake_case(service_stem(p.package))
            node = f'package "{p.package}"'
            if p.permissions:
                write(p.package, f"{stem}_rule_permissions", node, lambda: self.render_permissions(p))
            write(p.package, f"{stem}_rule_error_codes", node, lambda: self.render_error_codes(p))
        return files

    def render_entity(self, rules: EntityRules) -> str:
        """The ``<entity>_rules.py`` module."""
        entity = rules.entity.name
        w = _module(
            entity, rules.entity.resolution_key(),
            f"GENERATED — the lifecycle names of {entity}: states, transitions and permissions.",
        )
        w.use("StrEnum", "enum")
        names = Members(f"rules-names: {entity}")
        for cycle in rules.lifecycles:
            self.write_lifecycle(w, entity, cycle, names)
        return w.to_string()

    def write_lifecycle(self, w: PyWriter, entity: str, cycle: LifecycleNames, names: Members) -> None:
        """One lifecycle field."""
        node = f'field "{cycle.field}"'
        base = f"{prefix(entity)}_{member(cycle.field)}"
        # `in_review` and `inReview` make one class name, as they make one constant prefix.
        cls = _pascal(entity) + _pascal(cycle.field)
        state = names.add(f"{cls}State", node)
        transition = names.add(f"{cls}Transition", node)
        _enum(w, state, f'The states of "{cycle.field}": the enum\'s @values.', "state", cycle.states)
        _enum(w, transition, f'The transitions of "{cycle.field}".', "transition", [t.name for t in cycle.transitions])
        w.gap()
        _constant(w, names.add(f"{base}_FIELD", node), cycle.field)
        if cycle.initial is not None:
            w.line("#: The state a new row starts in: the enum's @default.")
            w.line(f"{names.add(f'{base}_INITIAL', node)}: Final[{state}] = {state}.{member(cycle.initial)}")
        w.line("#: The states no transition leaves.")
        _tuple(w, names.add(f"{base}_TERMINAL_STATES", node), state, [f"{state}.{member(s)}" for s in cycle.terminal])
        asking = [(t.name, t.permission) for t in cycle.transitions if t.permission is not None]
        if asking:
            w.blank()
            w.line("# The permission each derived command asks the policy about.")
        for name, permission in asking:
            _constant(w, names.add(f"{base}_{member(name)}_PERMISSION", f'transition "{name}"'), permission)

    def render_api(self, api: ApiNames) -> str:
        """The ``<api>_operations.py`` module."""
        name = api.node.name
        w = _module(
            name, api.node.resolution_key(),
            f"GENERATED — the operations of API {name}: name, permission and declared error codes.",
        )
        base = prefix(name)
        names = Members(f"rules-names: api {name!r}")
        w.line("#: The API's full name.")
        _constant(w, names.add(f"{base}_API_FULL_NAME", "the API"), api.node.resolution_key())
        for op in api.operations:
            node = f'operation "{op.name}"'
            of_op = f"{base}_{member(op.name)}"
            w.blank()
            w.line(f"# operation.{op.kind} {op.name}")
            _constant(w, names.add(f"{of_op}_NAME", node), op.name)
            if op.permission is not None:
                _constant(w, names.add(f"{of_op}_PERMISSION", node), op.permission)
            for code in op.errors:
                _constant(w, names.add(f"{of_op}_ERROR_{member(code)}", f'error "{code}" of {node}'), code)
        return w.to_string()

    def render_permissions(self, p: PackageNames) -> str:
        """The ``<stem>_rule_permissions.py`` module."""
        stem = service_stem(p.package)
        w = _module(
            stem, p.package,
            "GENERATED — every permission this package's operations and lifecycle commands ask.",
        )
        _tuple(w, f"{prefix(stem)}_RULE_PERMISSIONS", "str", [str_lit(x) for x in p.permissions])
        return w.to_string()

    def render_error_codes(self, p: PackageNames) -> str:
        """The ``<stem>_rule_error_codes.py`` module."""
        stem = service_stem(p.package)
        w = _module(stem, p.package, "GENERATED — the error codes this package's operations answer with.")
        w.line("# The codes the enforcing shell answers on its own, which @errors may not declare.")
        for code in SHELL_ERROR_CODES:
            _constant(w, f"RULE_ERROR_{member(code)}", code)
        w.blank()
        w.line("#: Every business error this package's operations declare (@errors).")
        _tuple(w, f"{prefix(stem)}_BUSINESS_ERRORS", "str", [str_lit(x) for x in p.business_errors])
        return w.to_string()


def rules_names_generator() -> Generator:
    """Generator factory: the business-rules names. Returns a :class:`RulesNamesGenerator`."""
    return RulesNamesGenerator()


def _module(name: str, full_name: str, doc: str) -> PyWriter:
    w = PyWriter()
    w.header(*generated_header_lines(name, full_name))
    w.module_doc(doc)
    w.use_future()
    w.use("Final", "typing")
    return w


def _constant(w: PyWriter, name: str, value: str) -> None:
    w.line(f"{name}: Final[str] = {str_lit(value)}")


def _tuple(w: PyWriter, name: str, of: str, values: Sequence[str]) -> None:
    head = f"{name}: Final[tuple[{of}, ...]] = ("
    if not values:
        w.line(f"{head})")
        return
    w.open(head)
    for value in values:
        w.line(f"{value},")
    w.close(")")


def _enum(w: PyWriter, name: str, doc: str, kind: str, values: Sequence[str]) -> None:
    members = Members(f"rules-names: {name}")
    w.gap()

    def body() -> None:
        w.doc(doc)
        w.blank()
        for value in values:
            w.line(f"{members.add(member(value), f'{kind} {value!r}')} = {str_lit(value)}")

    w.suite(f"class {name}(StrEnum):", body)


def _pascal(name: str) -> str:
    """``in_review`` and ``inReview`` become ``InReview``."""
    return "".join(part[:1].upper() + part[1:] for part in name.split("_"))
