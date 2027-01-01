"""The service shells of a model's declared operations (ADR-0066 §1, ADR-0067 layer 4): one
``<stem>_service.py`` per metadata package with an ``operation.command`` or ``operation.query``,
the Python twin of the JVM ``service`` generator and of the declared-operation half of
TypeScript's ``service``.

The module holds:

* ``<Stem>Bodies[A]``: the ``Protocol`` the project implements, one method per operation
  (snake_case), taking its validated input, the list query of a ``@many`` query and a
  ``BodyContext[A]`` (the actor, the addressed key, ``refuse(code)``, ``not_found()``).
* ``<Stem>Policy[A]``: written when an operation asks a permission, with the
  ``<STEM>_PERMISSIONS`` it may be asked about: the project's answer to whether the actor may
  pass a permission point.
* ``<Stem>Service[A]``: generated, never hand-edited. Each operation asks the policy (401
  ``unauthenticated`` with no actor, 403 ``forbidden`` with one; a ``@public`` operation asks
  nothing), then calls its body with the errors it may refuse with (409). The ``service-routes``
  generator mounts it.

Under ``api.guard: required`` (ADR-0066 Amendment 1), this generator also emits ``<Stem>Policy``
and ``<STEM>_PERMISSIONS`` for every package with routed objects — even when the package declares
no operations — so the guarded ``routes`` modules share the same package policy protocol.

Derived CRUD and lifecycle transitions are not served here: the Python port has no service layer
yet (no row lock, state check or guarded update), so an operation that needs one is refused at
generation (:mod:`metaobjects.codegen.operation_walk`). When that layer lands it sits under
``<Stem>Service``: the bodies and the policy keep their signatures, and ``BodyContext`` and
``PermissionRequest`` gain the loaded row.
"""
from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

from metaobjects.api_settings import api_of
from metaobjects.timers_settings import timers_of
from metaobjects.apidocs.naming import snake_case
from metaobjects.codegen.constants import GENERATED_EDIT_NOTE, GENERATED_MARKER
from metaobjects.codegen.generator import EmittedFile, GenContext, Generator
from metaobjects.codegen.import_path import ModuleScope, use_import
from metaobjects.codegen.name_claims import claimed_module_path
from metaobjects.codegen.operation_walk import (
    Operation,
    OperationPackage,
    crud_permissions_by_package,
    packages_of,
    service_module_name,
    service_stem,
)
from metaobjects.codegen.type_map import py_type_for
from metaobjects.codegen.value_objects import local_name
from metaobjects.codegen.writer import CodeWriter, PyWriter, group, str_lit
from metaobjects.meta.core.object.meta_object import MetaObject

#: Where the emitted module imports its helper runtime from. ``False``, the packaged
#: generator, imports the copy installed with ``metaobjects``. ``metaobjects eject service``
#: flips this line to ``True`` in the owned copy, which then emits that runtime's source from
#: ``codegen/runtime/`` into the generated package as ``_runtime/`` and imports it there.
OWNED_RUNTIME = False

#: The helper runtime module the emitted service imports. Listed on the registry entry too,
#: which is what ``eject`` copies.
RUNTIME_MODULES: tuple[str, ...] = ("service_runtime",)

#: The generated subpackage an owned generator emits the runtime into.
RUNTIME_SUBPACKAGE = "_runtime"

#: Where an owned copy reads the runtime source it emits: the packaged generator and an
#: ejected copy sit at the same depth relative to their ``runtime/`` sibling.
RUNTIME_SOURCE_DIR = Path(__file__).resolve().parent.parent / "runtime"


def _runtime_module(module: str, scope: ModuleScope) -> str:
    if OWNED_RUNTIME:
        return scope.root(f"{RUNTIME_SUBPACKAGE}.{module}")
    return f"metaobjects.codegen.runtime.{module}"


def _owned_runtime_files() -> list[EmittedFile]:
    """The runtime source an owned generator emits beside its output, marked as generated.
    The ``__init__.py`` is the routes generator's, byte for byte, so the two owned
    generators can share one ``_runtime/`` package."""
    head = CodeWriter()
    head.line(f"# {GENERATED_MARKER} — {GENERATED_EDIT_NOTE}")
    head.line("# Helper runtime for the generated routers. Its source is codegen/runtime/.")
    files = [EmittedFile(path=f"{RUNTIME_SUBPACKAGE}/__init__.py", content=head.to_string())]
    for module in RUNTIME_MODULES:
        src = RUNTIME_SOURCE_DIR / f"{module}.py"
        if not src.is_file():
            raise FileNotFoundError(
                f"the owned service generator emits its runtime from {src}, which does not exist. "
                f"Copy {module}.py back from the installed package's metaobjects/codegen/runtime/ "
                "directory."
            )
        note = CodeWriter()
        note.line(
            f"# {GENERATED_MARKER} — {GENERATED_EDIT_NOTE} Copied from codegen/runtime/{module}.py: "
            "edit that file and regenerate."
        )
        files.append(EmittedFile(
            path=f"{RUNTIME_SUBPACKAGE}/{module}.py",
            content=note.to_string() + src.read_text(encoding="utf-8"),
        ))
    return files


def method_name(op: Operation) -> str:
    """The Python method an operation's body and service are called by: ``postMessage`` ->
    ``post_message``."""
    return snake_case(op.name)


def service_module(pkg: str) -> str:
    """The module the service of *pkg* is written to: ``notes_service``."""
    return service_module_name(pkg)


def permissions_of(pkg: OperationPackage) -> list[str]:
    """The permissions the package's operations ask, in declaration order."""
    return list(dict.fromkeys(op.permission for op in pkg.operations if op.permission is not None))


def use_object(w: PyWriter, scope: ModuleScope, obj: MetaObject) -> str:
    """Import *obj*'s model from the ``entity`` generator's module; the name it is bound by."""
    use_import(w, scope.import_object(obj))
    return local_name(obj)


def output_type(w: PyWriter, scope: ModuleScope, op: Operation) -> str:
    """What an operation's body answers: its output, a list of it for a ``@many`` query, or
    ``None``."""
    if op.output is None:
        return "None"
    name = use_object(w, scope, op.output)
    return f"list[{name}]" if op.many else name


def key_type(w: PyWriter, op: Operation) -> str:
    """The Python type of a keyed operation's key: its target's key field's."""
    assert op.target is not None and op.key_field is not None
    field = next((f for f in op.target.fields() if f.name == op.key_field), None)
    if field is None:
        return "int"
    t = py_type_for(field)
    for statement in t.imports:
        use_import(w, statement)
    return t.expr


class ServiceGenerator:
    """Generator: one ``<stem>_service.py`` per metadata package with a declared operation.
    Subclass and override a ``write_*`` method to change one part of what it writes."""

    name = "service"

    def generate(self, ctx: GenContext) -> list[EmittedFile]:
        if ctx.loaded_root is None:
            return []
        op_pkgs = {p.pkg: p for p in packages_of(ctx.loaded_root, warn=ctx.warn)}
        timers_on = timers_of(ctx.loaded_root).generate
        crud_by_pkg = (
            crud_permissions_by_package([o for o in ctx.entities if ctx.matches(o)])
            if api_of(ctx.loaded_root).guarded
            else {}
        )
        files: list[EmittedFile] = []
        for pkg_name in sorted(set(op_pkgs) | set(crud_by_pkg)):
            pkg = op_pkgs.get(pkg_name) or OperationPackage(pkg_name, ())
            scope = ModuleScope(ctx.config.output_layout, pkg_name, config=ctx.config)
            module = service_module(pkg_name)
            files.append(EmittedFile(
                path=claimed_module_path(ctx.claims, ctx.config, pkg_name, module, f"{pkg_name}::{module}"),
                content=self.render(
                    pkg,
                    scope,
                    extra_permissions=crud_by_pkg.get(pkg_name, ()),
                    **({"timers_on": True} if timers_on else {}),
                ),
            ))
        if OWNED_RUNTIME and files:
            files.extend(_owned_runtime_files())
        return files

    def render(
        self,
        pkg: OperationPackage,
        scope: ModuleScope = ModuleScope(),
        *,
        extra_permissions: Sequence[str] = (),
        timers_on: bool = False,
    ) -> str:
        stem = service_stem(pkg.pkg)
        label = f"package {pkg.pkg}" if pkg.pkg else "the model's root package"
        has_ops = bool(pkg.operations)
        all_perms = list(dict.fromkeys([*permissions_of(pkg), *extra_permissions]))
        w = PyWriter()
        if has_ops:
            w.header(
                f"# {GENERATED_MARKER} — {GENERATED_EDIT_NOTE}",
                f"# Source metadata: the declared operations of {label}",
                "# Implement the bodies and the policy in your own module; nothing here is yours to edit.",
            )
            w.module_doc(
                f"GENERATED — the service of {label}'s declared operations (ADR-0066 §1, ADR-0067 layer 4).",
                "",
                f"Implement `{stem}Bodies` (and `{stem}Policy`, when an operation or guarded route asks a permission), then build",
                f"`{stem}Service` over them; the generated `service-routes` serve it over HTTP.",
            )
        else:
            w.header(
                f"# {GENERATED_MARKER} — {GENERATED_EDIT_NOTE}",
                f"# Source metadata: the guarded CRUD routes of {label}",
                "# Implement the policy in your own module; nothing here is yours to edit.",
            )
            w.module_doc(
                f"GENERATED — the package policy of {label}'s guarded CRUD routes (ADR-0066 Amendment 1).",
                "",
                f"Implement `{stem}Policy` and pass it to each generated router's `include(app, policy=..., get_actor=...)`.",
            )
        w.use_future()
        w.use("TypeVar", "typing")
        w.gap()
        w.line('A = TypeVar("A")')
        if has_ops:
            self.write_bodies(w, scope, pkg, stem)
        if all_perms:
            self.write_policy(w, scope, pkg, stem, permissions=all_perms)
        if has_ops:
            prev_timers = getattr(self, "_timers_on", False)
            self._timers_on = timers_on
            try:
                self.write_service(w, scope, pkg, stem)
            finally:
                self._timers_on = prev_timers
        return w.to_string()

    def write_bodies(self, w: PyWriter, scope: ModuleScope, pkg: OperationPackage, stem: str) -> None:
        ctx_type = w.use("BodyContext", _runtime_module("service_runtime", scope))
        w.use("Protocol", "typing")
        w.gap()
        w.open(f"class {stem}Bodies(Protocol[A]):")
        w.doc(
            "GENERATED — implement this: the generated service calls each method after the input is",
            "validated and the permission point is passed. `ctx.refuse(code)` answers one of the",
            "operation's `@errors` (409); a keyed operation finds its key in `ctx.key` and calls",
            "`ctx.not_found()` (404) when it names no row.",
        )
        for op in pkg.operations:
            w.blank()
            params = ["self"]
            if op.input is not None:
                params.append(f"input: {use_object(w, scope, op.input)}")
            if op.many:
                params.append("query: dict[str, str]")
            params.append(f"ctx: {ctx_type}[A]")
            w.open(f"def {method_name(op)}({', '.join(params)}) -> {output_type(w, scope, op)}:")
            doc = f"`{op.name}` ({op.kind}): {op.method} {op.path}"
            if op.keyed and op.target is not None:
                doc += f"; keyed by {op.target.name}.{op.key_field}"
            lines = [doc + "."]
            if op.errors:
                lines.append(f"May refuse with: {', '.join(op.errors)}.")
            w.doc(*lines)
            w.line("...")
            w.dedent()
        w.dedent()

    def write_policy(
        self,
        w: PyWriter,
        scope: ModuleScope,
        pkg: OperationPackage,
        stem: str,
        *,
        permissions: Sequence[str] | None = None,
    ) -> None:
        request = w.use("PermissionRequest", _runtime_module("service_runtime", scope))
        w.use("Protocol", "typing")
        perms = list(permissions) if permissions is not None else permissions_of(pkg)
        w.gap()
        w.line(f"#: Every permission an operation or guarded route of {stem} asks about.")
        w.line(
            f"{snake_case(stem).upper()}_PERMISSIONS: frozenset[str] = frozenset(",
            group("{", [str_lit(p) for p in perms], "}"),
            ")",
        )
        w.gap()
        w.open(f"class {stem}Policy(Protocol[A]):")
        w.doc(
            "GENERATED — implement this: who holds a permission is data, and what the policy decides is",
            "code. Asked before an operation or guarded route runs; refusing answers 401 `unauthenticated`",
            "with no actor, else 403 `forbidden`.",
        )
        w.blank()
        w.open(f"def allows(self, request: {request}[A]) -> bool:")
        w.doc("Whether `request.actor` may pass `request.permission`.")
        w.line("...")
        w.dedent()
        w.dedent()

    def write_service(self, w: PyWriter, scope: ModuleScope, pkg: OperationPackage, stem: str) -> None:
        has_policy = bool(permissions_of(pkg))
        timers_on = getattr(self, "_timers_on", False)
        if timers_on:
            w.use("open_layer", "metaobjects.timers")
            refusal = w.use("ServiceRefusal", _runtime_module("service_runtime", scope))
            w.gap()
            w.open("def _is_server_failure(exc: BaseException) -> bool:")
            w.line(f"return not (isinstance(exc, {refusal}) and exc.status < 500)")
            w.dedent()
        w.use("Generic", "typing")
        w.gap()
        w.open(f"class {stem}Service(Generic[A]):")
        w.doc(
            "GENERATED — each operation asks the policy, then calls its body. Build it with the",
            f"project's bodies{' and policy' if has_policy else ''}; the generated routes serve it.",
        )
        w.blank()
        ctor = f"def __init__(self, bodies: {stem}Bodies[A]"
        ctor += f", policy: {stem}Policy[A]) -> None:" if has_policy else ") -> None:"
        w.open(ctor)
        w.line("self._bodies = bodies")
        if has_policy:
            w.line("self._policy = policy")
        w.dedent()
        for op in pkg.operations:
            w.blank()
            self.write_operation(w, scope, op)
        if has_policy:
            request = w.use("PermissionRequest", _runtime_module("service_runtime", scope))
            refusal = w.use("ServiceRefusal", _runtime_module("service_runtime", scope))
            w.use("Any", "typing")
            w.blank()
            w.open("def _check(self, permission: str, actor: A | None, key: Any, input: Any) -> None:")
            w.doc("Ask the policy; refused, answers 401 `unauthenticated` with no actor, else 403 `forbidden`.")
            w.open(f"if not self._policy.allows({request}(permission, actor, key, input)):")
            w.line(f"raise {refusal}.permission_denied(actor)")
            w.dedent()
            w.dedent()
        w.dedent()

    def write_operation(self, w: PyWriter, scope: ModuleScope, op: Operation) -> None:
        ctx_type = w.use("BodyContext", _runtime_module("service_runtime", scope))
        params = ["self"]
        if op.keyed:
            params.append(f"key: {key_type(w, op)}")
        if op.input is not None:
            params.append(f"input: {use_object(w, scope, op.input)}")
        if op.many:
            params.append("query: dict[str, str]")
        params.append("actor: A | None")
        out = output_type(w, scope, op)
        w.open(f"def {method_name(op)}({', '.join(params)}) -> {out}:")
        point = "`@public`, no permission point" if op.permission is None else f"the permission point `{op.permission}`"
        w.doc(f"`{op.name}` ({op.kind}): {point}, then the body.")
        key_arg = "key" if op.keyed else "None"
        input_arg = "input" if op.input is not None else "None"
        errors = ", ".join(f'"{e}"' for e in op.errors)
        args = []
        if op.input is not None:
            args.append("input")
        if op.many:
            args.append("query")
        args.append(f"{ctx_type}(actor, {key_arg}, ({errors}{',' if len(op.errors) == 1 else ''}))")
        call = f"self._bodies.{method_name(op)}({', '.join(args)})"
        if getattr(self, "_timers_on", False):
            owner = (
                op.target.resolution_key()
                if op.target is not None
                else (op.node.parent.resolution_key() if op.node.parent is not None else op.node.resolution_key())
            )
            w.open(f"with open_layer({str_lit(owner)}, {str_lit(op.name)}, is_failure=_is_server_failure):")
            if op.permission is not None:
                w.line(f'self._check("{op.permission}", actor, {key_arg}, {input_arg})')
            w.line(call if out == "None" else f"return {call}")
            w.dedent()
        else:
            if op.permission is not None:
                w.line(f'self._check("{op.permission}", actor, {key_arg}, {input_arg})')
            w.line(call if out == "None" else f"return {call}")
        w.dedent()


def service_generator() -> Generator:
    """Generator factory: one ``<stem>_service.py`` per metadata package with a declared
    operation (the bodies protocol, the policy protocol and the service that asks it).
    Returns a :class:`ServiceGenerator` (subclassable extension seam)."""
    return ServiceGenerator()
