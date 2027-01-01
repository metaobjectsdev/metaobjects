"""The REST routes of a model's declared operations (ADR-0066 §1, ADR-0067 layer 5): one FastAPI
``APIRouter`` per metadata package with a declared operation, ``<stem>_service_routes.py``,
mounting each at its ``binding.rest`` method and path (else GET for a query and POST for a
command at the derived path) under ``apiPrefix``. The Python twin of the JVM ``service-routes``
and of the declared-operation routes of TypeScript's ``service-routes``.

Each route reads the input (the query string of a GET or DELETE, else the JSON body), puts a
keyed operation's key from its path into the input member that borrows it, refuses an undeclared
key (``400 unknown_fields``), validates the input against its generated model (``400
validation``, every issue listed), resolves the actor with the project's ``get_actor`` and calls
the ``<Stem>Service`` the ``service`` generator writes. A refusal answers its status: 401
(no actor), 403, 404, or 409 for one of the operation's ``@errors``. A command with no
``@outputRef`` answers 204.

The project wires two dependencies, as it wires a generated router's ``get_repository``:
``app.dependency_overrides[get_service]`` (the service over its bodies and policy) and
``app.dependency_overrides[get_actor]`` (who is calling; ``None`` is an anonymous caller).
"""
from __future__ import annotations

import re
from pathlib import Path

from metaobjects.apidocs.naming import snake_case
from metaobjects.codegen.constants import GENERATED_EDIT_NOTE, GENERATED_MARKER
from metaobjects.codegen.field_names import field_names_of
from metaobjects.codegen.generator import EmittedFile, GenContext, Generator
from metaobjects.codegen.generators.tph_plan import tph_plan_for
from metaobjects.codegen.import_path import ModuleScope, import_line, use_import
from ..runtime.wire_names_emit import write_names
from metaobjects.codegen.name_claims import claimed_module_path
from metaobjects.codegen.operation_walk import (
    Operation,
    OperationPackage,
    packages_of,
    path_variables,
    service_stem,
)
from metaobjects.codegen.sent_secrets import output_hidden_names, refuse_sent_secrets, sent_objects
from metaobjects.codegen.type_map import py_type_for
from metaobjects.codegen.value_objects import is_provided_value_object, local_name
from metaobjects.codegen.writer import CodeWriter, PyWriter, group, str_lit
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.wire import WireFormat, wire_of
from metaobjects.wire_name_tables import renames

from ..runtime import provided_vo_validator as pvv

#: Where the emitted routes import their helper runtime from. ``False``, the packaged
#: generator, imports the copy installed with ``metaobjects``. ``metaobjects eject
#: service-routes`` flips this line to ``True`` in the owned copy, which then emits that
#: runtime's source from ``codegen/runtime/`` into the generated package as ``_runtime/``.
OWNED_RUNTIME = False

#: The helper runtime modules the emitted routes import. Listed on the registry entry too,
#: which is what ``eject`` copies.
RUNTIME_MODULES: tuple[str, ...] = ("constraint_errors", "decimal_wire", "service_runtime", "wire_names")

#: The generated subpackage an owned generator emits the runtime into.
RUNTIME_SUBPACKAGE = "_runtime"

#: Where an owned copy reads the runtime source it emits.
RUNTIME_SOURCE_DIR = Path(__file__).resolve().parent.parent / "runtime"

#: The ``apiPrefix`` the routes mount under when the run sets none.
DEFAULT_API_PREFIX = "/api"

_PATH_VARIABLE = re.compile(r"\{([^}]*)\}")


def _runtime_module(module: str, scope: ModuleScope) -> str:
    if OWNED_RUNTIME:
        return scope.root(f"{RUNTIME_SUBPACKAGE}.{module}")
    return f"metaobjects.codegen.runtime.{module}"


def _owned_runtime_files() -> list[EmittedFile]:
    """The runtime source an owned generator emits beside its output, marked as generated.
    The ``__init__.py`` is the routes generator's, byte for byte, so owned generators share
    one ``_runtime/`` package."""
    head = CodeWriter()
    head.line(f"# {GENERATED_MARKER} — {GENERATED_EDIT_NOTE}")
    head.line("# Helper runtime for the generated routers. Its source is codegen/runtime/.")
    files = [EmittedFile(path=f"{RUNTIME_SUBPACKAGE}/__init__.py", content=head.to_string())]
    for module in RUNTIME_MODULES:
        src = RUNTIME_SOURCE_DIR / f"{module}.py"
        if not src.is_file():
            raise FileNotFoundError(
                f"the owned service-routes generator emits its runtime from {src}, which does not exist. "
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


def routes_module(pkg: str) -> str:
    """The module the routes of *pkg* are written to: ``notes_service_routes``."""
    return f"{snake_case(service_stem(pkg))}_service_routes"


def _literal_first(op: Operation) -> tuple[int, ...]:
    """Sort key: 0 for a literal path segment, 1 for a variable one, so a literal route sorts
    before the variable route that would capture it."""
    return tuple(1 if _PATH_VARIABLE.search(seg) else 0 for seg in op.path.split("/"))


def known_constant(op: Operation) -> str:
    """The constant holding an operation's input members: ``_SEARCH_NOTES_INPUT``."""
    return f"_{snake_case(op.name).upper()}_INPUT"


def wire_constant(op: Operation) -> str:
    """The constant an answer that leaves fields out is written through: ``_FIND_ACCOUNT_WIRE``."""
    return f"_{snake_case(op.name).upper()}_WIRE"


def names_constant(op: Operation) -> str:
    """The name table of an answer that renames a field: ``_FIND_ACCOUNT_NAMES``."""
    return f"_{snake_case(op.name).upper()}_NAMES"


def path_param(variable: str) -> str:
    """The Python parameter a path variable binds to: ``id`` -> ``path_id``."""
    return "path_" + re.sub(r"[^A-Za-z0-9_]", "_", variable)


def route_path(op: Operation) -> str:
    """The operation's path with each variable renamed to its Python parameter."""
    return _PATH_VARIABLE.sub(lambda m: "{" + path_param(m.group(1)) + "}", op.path)


class ServiceRoutesGenerator:
    """Generator: one ``<stem>_service_routes.py`` per metadata package with a declared
    operation. Subclass and override a ``write_*`` method to change one part of what it
    writes."""

    name = "service-routes"

    def generate(self, ctx: GenContext) -> list[EmittedFile]:
        if ctx.loaded_root is None:
            return []
        wire = wire_of(ctx.loaded_root)
        prefix = ctx.config.api_prefix if ctx.config.api_prefix is not None else DEFAULT_API_PREFIX
        files: list[EmittedFile] = []
        for pkg in packages_of(ctx.loaded_root, warn=ctx.warn):
            scope = ModuleScope(ctx.config.output_layout, pkg.pkg, config=ctx.config)
            module = routes_module(pkg.pkg)
            files.append(EmittedFile(
                path=claimed_module_path(ctx.claims, ctx.config, pkg.pkg, module, f"{pkg.pkg}::{module}"),
                content=self.render(pkg, scope, wire, prefix),
            ))
        if OWNED_RUNTIME and files:
            files.extend(_owned_runtime_files())
        return files

    def render(
        self,
        pkg: OperationPackage,
        scope: ModuleScope = ModuleScope(),
        wire: WireFormat = WireFormat(),
        api_prefix: str = DEFAULT_API_PREFIX,
    ) -> str:
        stem = service_stem(pkg.pkg)
        label = f"package {pkg.pkg}" if pkg.pkg else "the model's root package"
        service_mod = f"{snake_case(stem)}_service"
        w = PyWriter()
        w.header(
            f"# {GENERATED_MARKER} — {GENERATED_EDIT_NOTE}",
            f"# Source metadata: the declared operations of {label}",
            "# Wire get_service and get_actor with app.dependency_overrides; nothing here is yours to edit.",
        )
        w.module_doc(
            f"GENERATED — the REST routes of {label}'s declared operations (ADR-0067 layer 5).",
            "",
            "Each route reads and validates the input, resolves the actor and calls one operation of",
            f"`{stem}Service`; it holds no rules. Override `get_service` and `get_actor` through",
            "`app.dependency_overrides`, then `app.include_router(router)` BEFORE the derived `routes`",
            "routers: FastAPI matches the first route that fits, so `/notes/{id}` would answer `/notes/<name>`.",
        )
        w.use_future()
        for name in ("APIRouter", "Depends", "Request"):
            w.use(name, "fastapi")
        w.use("JSONResponse", "fastapi.responses")
        w.use("Annotated", "typing")
        w.use("Any", "typing")
        use_import(w, import_line(scope.sibling(scope.pkg, service_mod), f"{stem}Service"))
        tag = snake_case(stem)
        w.gap()
        w.line(f'router = APIRouter(prefix="{api_prefix}", tags=["{tag}"])')
        self.write_dependencies(w, stem)
        self.write_constants(w, scope, pkg, wire)
        self.write_helpers(w, scope, pkg)
        # FastAPI matches the first route that fits: a literal segment is declared before a path
        # variable at the same position, as Spring and Fastify prefer it (the sort is stable).
        for op in sorted(pkg.operations, key=_literal_first):
            self.write_route(w, scope, op, stem)
        return w.to_string()

    def write_dependencies(self, w: PyWriter, stem: str) -> None:
        w.gap()
        w.text(f'''
            def get_service() -> {stem}Service[Any]:
                """GENERATED — the service the routes call. Override via `app.dependency_overrides[get_service]`."""
                raise NotImplementedError(
                    "Override get_service via FastAPI dependency_overrides in the consumer app",
                )
        ''')
        w.gap()
        w.text('''
            def get_actor(request: Request) -> Any:
                """GENERATED — who is calling: the project's own reading of a request, `None` for an
                anonymous caller. Override via `app.dependency_overrides[get_actor]`."""
                raise NotImplementedError(
                    "Override get_actor via FastAPI dependency_overrides in the consumer app",
                )
        ''')

    def write_constants(self, w: PyWriter, scope: ModuleScope, pkg: OperationPackage, wire: WireFormat) -> None:
        w.use("WireOutput", _runtime_module("decimal_wire", scope))
        for op in pkg.operations:
            if op.input is None:
                continue
            # ADR-0039: fields() resolves, so an inherited member is a known one.
            names = ", ".join(field_names_of(f).json_lit for f in op.input.fields())
            w.gap()
            w.line(f"{known_constant(op)}: frozenset[str] = frozenset({{{names}}})")
        w.gap()
        settings = f'decimals="{wire.decimals}", null_members="{wire.null_members}"'
        w.line(f"_WIRE = WireOutput({settings})")
        for op in pkg.operations:
            if entities := self.renamed_output(op):
                # The table renames the answer and drops the hidden members, row by row.
                constant = names_constant(op)
                write_names(w, entities, constant, _runtime_module("wire_names", scope))
                w.gap()
                w.line(f"{wire_constant(op)} = WireOutput({settings}, names={constant})")
            elif hidden := self.hidden_fields(op):
                w.gap()
                names = "".join(f"{str_lit(n)}, " for n in hidden).rstrip()
                w.line(f"{wire_constant(op)} = WireOutput({settings}, hidden=({names}))")

    def renamed_output(self, op: Operation) -> list[MetaObject]:
        """*op*'s answer type (with its subtypes, after it) when a field of one of them has a
        ``@jsonName``, else nothing."""
        if op.output is None:
            return []
        index = {o.resolution_key(): o for o in op.output.root().children() if isinstance(o, MetaObject)}
        plan = tph_plan_for(op.output, index)
        entities = [op.output, *(s.entity for s in plan.subtypes if s.entity is not op.output)] if plan else [op.output]
        if not any(renames(e) for e in entities):
            return []
        self.hidden_fields(op)  # refuses an answer that would carry a secret it cannot leave out
        return entities

    def hidden_fields(self, op: Operation) -> list[str]:
        """The credential fields left out of *op*'s answer, as its entity's own routes leave them
        out. Refuses an answer that would carry a ``@secret`` it cannot leave out."""
        if op.output is None:
            return []
        index = {o.resolution_key(): o for o in op.output.root().children() if isinstance(o, MetaObject)}
        refuse_sent_secrets(f'operation "{op.name}"', sent_objects(op.output, index))
        return output_hidden_names(op.output, index)

    def write_helpers(self, w: PyWriter, scope: ModuleScope, pkg: OperationPackage) -> None:
        errors = _runtime_module("constraint_errors", scope)
        refusal = w.use("ServiceRefusal", _runtime_module("service_runtime", scope))
        if any(op.input is not None and not op.input_from_query for op in pkg.operations):
            w.use("parse_json_object", _runtime_module("decimal_wire", scope))
            w.gap()
            w.text('''
                async def _json_body(request: Request) -> dict[str, Any] | None:
                    """GENERATED — the request body as a JSON object (no body reads as `{}`), or None
                    when it is not one."""
                    raw = await request.body()
                    if not raw.strip():
                        return {}
                    try:
                        return parse_json_object(raw)
                    except ValueError:
                        return None
            ''')
        if not any(op.input is not None for op in pkg.operations):
            return
        for name in ("pydantic_issues", "unknown_body_keys", "unreadable_body_issues", "validation_envelope"):
            w.use(name, errors)
        by_json_name = (
            ", by_alias=True, by_name=False"
            if any(op.input is not None and renames(op.input) for op in pkg.operations)
            else ""
        )
        provided_inputs = [
            op.input
            for op in pkg.operations
            if op.input is not None and is_provided_value_object(op.input)
        ]
        if provided_inputs:
            w.use("AfterValidator", "pydantic")
            w.use("TypeAdapter", "pydantic")
            w.use("ValidationError", "pydantic")
            w.use("Callable", "collections.abc")
            w.use("TypeVar", "typing")
            w.gap()
            w.line('_M = TypeVar("_M")')
            if any(pvv.has_declared_rules(vo, wire=True) for vo in provided_inputs):
                w.gap()
                pvv.write_provided_vo_validators(w, provided_inputs, wire=True)
            w.gap()
            w.text(f'''
                def _read_input(
                    given: dict[str, Any] | None,
                    known: frozenset[str],
                    model: type[_M],
                    validator: Callable[[Any], Any] | None = None,
                ) -> _M:
                    """GENERATED — refuse an undeclared key, then validate the input, every issue listed."""
                    if given is None:
                        raise {refusal}(400, validation_envelope(unreadable_body_issues()))
                    unknown = unknown_body_keys(given, known)
                    if unknown:
                        raise {refusal}(400, {{"error": "unknown_fields", "fields": unknown}})
                    try:
                        target: Any = Annotated[model, AfterValidator(validator)] if validator is not None else model
                        return TypeAdapter(target).validate_python(given{by_json_name})
                    except ValidationError as exc:
                        raise {refusal}(400, validation_envelope(pydantic_issues(exc.errors()))) from None
            ''')
            return
        w.use("BaseModel", "pydantic")
        w.use("ValidationError", "pydantic")
        w.use("TypeVar", "typing")
        w.gap()
        w.line('_M = TypeVar("_M", bound=BaseModel)')
        w.gap()
        w.text(f'''
            def _read_input(given: dict[str, Any] | None, known: frozenset[str], model: type[_M]) -> _M:
                """GENERATED — refuse an undeclared key, then validate the input, every issue listed."""
                if given is None:
                    raise {refusal}(400, validation_envelope(unreadable_body_issues()))
                unknown = unknown_body_keys(given, known)
                if unknown:
                    raise {refusal}(400, {{"error": "unknown_fields", "fields": unknown}})
                try:
                    return model.model_validate(given{by_json_name})
                except ValidationError as exc:
                    raise {refusal}(400, validation_envelope(pydantic_issues(exc.errors()))) from None
        ''')

    def write_route(self, w: PyWriter, scope: ModuleScope, op: Operation, stem: str) -> None:
        refusal = w.use("ServiceRefusal", _runtime_module("service_runtime", scope))
        params: list[str] = []
        for v in path_variables(op.path):
            ptype = "str"
            if op.keyed and v == op.key_field and op.target is not None:
                field = next((f for f in op.target.fields() if f.name == v), None)
                if field is not None:
                    t = py_type_for(field)
                    for statement in t.imports:
                        use_import(w, statement)
                    ptype = t.expr
            params.append(f"{path_param(v)}: {ptype}")
        reads_query = (op.input is not None and op.input_from_query) or op.many
        if reads_query:
            params.append("request: Request")
        if op.input is not None and not op.input_from_query:
            params.append("body: Annotated[dict[str, Any] | None, Depends(_json_body)]")
        params.append(f"service: Annotated[{stem}Service[Any], Depends(get_service)]")
        params.append("actor: Annotated[Any, Depends(get_actor)]")

        decorator = f'@router.{op.method.lower()}("{route_path(op)}"'
        returns = "Any"
        if op.answers_nothing:
            # A 204 route is declared returning a Response, which carries no body.
            w.use("Response", "fastapi.responses")
            decorator += ", status_code=204"
            returns = "Response"
        w.gap()
        w.line(decorator + ")")
        w.open(group(f"def {snake_case(op.name)}(", list(params), ")"), f" -> {returns}:")
        w.doc(f"`{op.name}` ({op.kind}).")
        w.open("try:")
        args: list[str] = []
        if op.keyed:
            args.append(path_param(op.key_field or ""))
        if op.input is not None:
            known = known_constant(op)
            model = local_name(op.input)
            use_import(w, scope.import_object(op.input))
            if op.input_from_query:
                if op.many:
                    w.line(f"given: dict[str, Any] | None = {{k: v for k, v in request.query_params.items() if k in {known}}}")
                else:
                    w.line("given: dict[str, Any] | None = dict(request.query_params)")
            else:
                w.line("given = body")
            if op.input_key_field is not None:
                key_node = next((f for f in op.input.fields() if f.name == op.input_key_field), None)
                key_lit = (
                    field_names_of(key_node).json_lit
                    if key_node is not None
                    else str_lit(op.input_key_field)
                )
                w.line("# The key is the path's: it replaces any the input names.")
                w.open("if given is not None:")
                w.line(f"given = {{**given, {key_lit}: {path_param(op.key_field or '')}}}")
                w.dedent()
            if is_provided_value_object(op.input) and pvv.has_declared_rules(op.input, wire=True):
                w.line(f"data = _read_input(given, {known}, {model}, {pvv.validator_fn_name(op.input)})")
            else:
                w.line(f"data = _read_input(given, {known}, {model})")
            args.append("data")
        if op.many:
            if op.input is not None and op.input_from_query:
                w.line(f"query = {{k: v for k, v in request.query_params.items() if k not in {known_constant(op)}}}")
            else:
                w.line("query = dict(request.query_params)")
            args.append("query")
        args.append("actor")
        call = f"service.{snake_case(op.name)}({', '.join(args)})"
        if op.answers_nothing:
            w.line(call)
            w.line("return Response(status_code=204)")
        else:
            w.use("render_wire", _runtime_module("decimal_wire", scope))
            w.line(f"return render_wire({call}, {wire_constant(op) if self.renamed_output(op) or self.hidden_fields(op) else '_WIRE'})")
        w.dedent()
        w.open(f"except {refusal} as exc:")
        w.line("return JSONResponse(status_code=exc.status, content=exc.body)")
        w.dedent()
        w.dedent()


def service_routes_generator() -> Generator:
    """Generator factory: one ``<stem>_service_routes.py`` per metadata package with a declared
    operation, a FastAPI router over the generated ``<Stem>Service``. Returns a
    :class:`ServiceRoutesGenerator` (subclassable extension seam)."""
    return ServiceRoutesGenerator()
