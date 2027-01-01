"""Which declared operations the Python service generators cover, and how (ADR-0066 §1,
ADR-0067 layers 4 and 5): the Python twin of the JVM ``OperationWalk`` and of the operation half
of TypeScript's ``service-walk.ts``.

Engine, not emit: the ``service`` and ``service-routes`` generators render these records, and an
owned copy of either keeps calling this walk, so which operations are covered, what they are
named and where they are mounted stays in the package.

Covered: every ``operation.command`` and ``operation.query`` of the model's ``api.operational``
nodes, once per package and name (one operation declared by two versions of an API is one
operation), whose target is absent or is an entity the REST routes serve by a single key. The
method and path are ``binding.rest``'s, else GET for a query and POST for a command at
``/<collection>/{key}/<name>`` (keyed), ``/<collection>/<name>`` (targeted) or ``/<name>``, as in
TypeScript.

Refused, because the Python port has no service layer yet (no row lock, state check or guarded
update; the TypeScript and Rust services do it): a command with ``@transitions``, and a command
that answers its target's row, which the shell would read back after the body. The refusal names
the operation and the follow-up, so the model is never generated into a shell that silently skips
a rule.

ADR-0039: every attribute read here resolves (``get_meta_attr``; Python ``attr()`` is own-only).
"""
from __future__ import annotations

from collections.abc import Callable
import keyword
import re
from dataclasses import dataclass

from metaobjects.apidocs.naming import (
    CRUD_VERBS,
    collection_segment,
    crud_permission,
    service_module_name,
    service_stem,
    snake_case,
)
from metaobjects.codegen.generators.tph_plan import is_tph_subtype, route_segment, tph_plan_for
from metaobjects.codegen.instance_artifacts import has_composite_key, has_item_route
from metaobjects.codegen.runtime.shared_predicates import emits_router, is_read_only_routed
from metaobjects.codegen.value_objects import pkg_of
from metaobjects.library.library_sources import LIBRARY_MANIFESTS
from metaobjects.loader.symbol_table import SymbolTable
from metaobjects.validation_types import ReferenceFacet
from metaobjects.meta.core.api.api_constants import (
    API_SUBTYPE_OPERATIONAL,
    BINDING_ATTR_METHOD,
    BINDING_ATTR_PATH,
    BINDING_SUBTYPE_REST,
    OPERATION_ATTR_ERRORS,
    OPERATION_ATTR_INPUT_REF,
    OPERATION_ATTR_MANY,
    OPERATION_ATTR_OUTPUT_REF,
    OPERATION_ATTR_PERMISSION,
    OPERATION_ATTR_PUBLIC,
    OPERATION_ATTR_TRANSITIONS,
    OPERATION_SUBTYPE_COMMAND,
    OPERATION_SUBTYPE_QUERY,
)
from metaobjects.meta.core.object.append_only import is_append_only
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.core.object.object_constants import (
    OBJECT_ATTR_DISCRIMINATOR,
    OBJECT_ATTR_DISCRIMINATOR_VALUE,
    OBJECT_SUBTYPE_ENTITY,
)
from metaobjects.meta.core.relationship.relationship_constants import (
    CARDINALITY_MANY,
    RELATIONSHIP_ATTR_CARDINALITY,
    RELATIONSHIP_ATTR_OBJECT_REF,
    RELATIONSHIP_ATTR_THROUGH,
)
from metaobjects.meta.core.systems.systems_constants import (
    APP_ATTR_PROVIDES,
    APP_ATTR_RUNS_AS,
    GRANT_ATTR_API,
    GRANT_SUBTYPE_API,
    ROLE_ATTR_MEMBER_OF,
)
from metaobjects.meta.core.systems.systems_rules import is_own_top_level
from metaobjects.meta.core.transition.lifecycle import (
    entity_lineage,
    operation_is_keyed,
    operation_target,
    primary_key_fields,
    resolve_object_on,
    string_list,
)
from metaobjects.meta.meta_data import MetaData
from metaobjects.naming_refs import effective_package_of, ref_target, top_level_node_of
from metaobjects.rules_check import rules_address
from metaobjects.rules_settings import rules_settings_of
from metaobjects.shared.base_types import (
    TYPE_API,
    TYPE_APP,
    TYPE_BINDING,
    TYPE_FIELD,
    TYPE_GRANT,
    TYPE_OBJECT,
    TYPE_OPERATION,
    TYPE_RELATIONSHIP,
    TYPE_ROLE,
    TYPE_SYSTEM,
)


class OperationWalkError(ValueError):
    """An operation the Python shells cannot serve faithfully, or two routes on one method and
    path. Raised at generation, naming the operation."""


@dataclass(frozen=True)
class Operation:
    """One declared operation a shell serves."""

    #: The ``operation.*`` node.
    node: MetaData
    #: Its name, which is its body's.
    name: str
    #: ``command`` or ``query``.
    kind: str
    #: The entity it acts on, or ``None``.
    target: MetaObject | None
    #: Whether it addresses one row of ``target`` by the key in its path.
    keyed: bool
    #: ``target``'s single key field (keyed only).
    key_field: str | None
    #: The ``@inputRef`` value object, or ``None``.
    input: MetaObject | None
    #: The input member that borrows the target's key (keyed only), or ``None``.
    input_key_field: str | None
    #: The ``@outputRef`` object, or ``None``.
    output: MetaObject | None
    #: A ``@many`` query: it answers a list and takes the list query.
    many: bool
    #: The business errors its body may refuse with (``@errors``, commands only).
    errors: tuple[str, ...]
    #: The permission it asks the policy about; ``None`` when ``@public``.
    permission: str | None
    #: GET, POST, PUT, PATCH or DELETE.
    method: str
    #: The path before the API prefix, path variables as ``{name}``.
    path: str

    @property
    def input_from_query(self) -> bool:
        """True when the input is read from the query string: a GET or DELETE has no body."""
        return self.method in ("GET", "DELETE")

    @property
    def answers_nothing(self) -> bool:
        """A command with no ``@outputRef`` answers 204 with no body."""
        return self.kind == OPERATION_SUBTYPE_COMMAND and self.output is None


@dataclass(frozen=True)
class OperationPackage:
    """One metadata package's declared operations, in model order."""

    pkg: str
    operations: tuple[Operation, ...]


_PATH_VARIABLE = re.compile(r"\{([^}]*)\}")


def model_operations(root: MetaData) -> list[MetaData]:
    """Every ``operation.command`` / ``operation.query`` of the model's ``api.operational``
    nodes, in model order."""
    return [
        op
        for api in root.children()
        if api.type == TYPE_API and api.sub_type == API_SUBTYPE_OPERATIONAL
        for op in api.children()
        if op.type == TYPE_OPERATION and op.sub_type in (OPERATION_SUBTYPE_COMMAND, OPERATION_SUBTYPE_QUERY)
    ]


def operation_permission(op: MetaData) -> str | None:
    """The permission an operation asks: ``None`` when ``@public``, else its ``@permission``,
    else the derived ``<package>.<operation>``."""
    if op.get_meta_attr(OPERATION_ATTR_PUBLIC) is True:
        return None
    declared = op.get_meta_attr(OPERATION_ATTR_PERMISSION)
    if isinstance(declared, str) and declared:
        return declared
    pkg = effective_package_of(top_level_node_of(op))
    return op.name if pkg == "" else f"{pkg}.{op.name}"


def _library_packages() -> frozenset[str]:
    pkgs: set[str] = set()
    for manifest in LIBRARY_MANIFESTS.values():
        for pkg in manifest.get("packages", ()):
            if isinstance(pkg, str) and pkg:
                pkgs.add(pkg)
    return frozenset(pkgs)


def _sys_ref_list(node: MetaData, attr: str) -> list[str]:
    val = node.get_meta_attr(attr)  # ADR-0039: resolving
    if isinstance(val, str):
        return [val] if val else []
    if isinstance(val, (list, tuple)):
        return [v for v in val if isinstance(v, str) and v]
    return []


def _resolve_sys_ref(
    table: SymbolTable, from_: MetaData, ref: str, target_type: str
) -> MetaData | None:
    top = top_level_node_of(from_)
    found = table.lookup(from_, ref, ReferenceFacet(target_type), effective_package_of(top))
    if found.ambiguous is not None or found.target is None:
        return None
    return found.target if found.target.type == target_type else None


def call_only_apis_of(root: MetaData) -> list[MetaData]:
    """Every ``api.operational`` in *root* that this project only calls, never serves:
    (1) comes from an imported dependency or a shipped library package,
    (2) no app in own sources names it in ``@provides``, AND
    (3) at least one app in own sources runs as a role holding ``grant.api`` on it
    (directly or via ``@memberOf`` groups)."""
    lib_pkgs = _library_packages()
    # ADR-0039 sanctioned own: root has no super chain, so own_children are all top-level nodes.
    top_nodes = list(root.own_children())
    own_systems = [
        n for n in top_nodes if n.type == TYPE_SYSTEM and is_own_top_level(root, n)
    ]
    if not own_systems:
        return []
    table = SymbolTable.build(root)
    provided_ids: set[int] = set()
    called_ids: set[int] = set()
    for system in own_systems:
        for app in (c for c in system.children() if c.type == TYPE_APP):
            for ref in _sys_ref_list(app, APP_ATTR_PROVIDES):
                api = _resolve_sys_ref(table, app, ref, TYPE_API)
                if api is not None:
                    provided_ids.add(id(api))
            for role_ref in _sys_ref_list(app, APP_ATTR_RUNS_AS):
                role = _resolve_sys_ref(table, app, role_ref, TYPE_ROLE)
                if role is None:
                    continue
                queue = [role]
                seen_roles: set[int] = set()
                while queue:
                    cur = queue.pop()
                    if id(cur) in seen_roles:
                        continue
                    seen_roles.add(id(cur))
                    for child in cur.children():
                        if child.type == TYPE_GRANT and child.sub_type == GRANT_SUBTYPE_API:
                            for api_ref in _sys_ref_list(child, GRANT_ATTR_API):
                                api = _resolve_sys_ref(table, child, api_ref, TYPE_API)
                                if api is not None:
                                    called_ids.add(id(api))
                    for grp_ref in _sys_ref_list(cur, ROLE_ATTR_MEMBER_OF):
                        grp = _resolve_sys_ref(table, cur, grp_ref, TYPE_ROLE)
                        if grp is not None:
                            queue.append(grp)
    out: list[MetaData] = []
    for node in top_nodes:
        if node.type != TYPE_API or node.sub_type != API_SUBTYPE_OPERATIONAL:
            continue
        is_external_pkg = not is_own_top_level(root, node) or effective_package_of(node) in lib_pkgs
        if is_external_pkg and id(node) in called_ids and id(node) not in provided_ids:
            out.append(node)
    return out


def packages_of(
    root: MetaData,
    *,
    warn: Callable[[str], None] | None = None,
) -> list[OperationPackage]:
    """The packages with a covered operation, sorted by package. Raises
    :class:`OperationWalkError` for an operation the Python shells cannot serve faithfully (see
    the module comment), and for two operations mounted on one method and path.

    Call-only APIs (imported or library ``api.operational`` called via ``grant.api`` and not in
    any own app's ``@provides``) are skipped with one warning line naming the API and why."""
    by_package: dict[str, list[Operation]] = {}
    seen: set[tuple[str, str]] = set()
    require_names = rules_settings_of(root).permission_names == "require"
    call_only = {id(api): api for api in call_only_apis_of(root)}
    warned_apis: set[int] = set()
    for op in model_operations(root):
        api = op.parent
        if api is not None and id(api) in call_only:
            if warn is not None and id(api) not in warned_apis:
                warned_apis.add(id(api))
                warn(
                    f'Skipping routes and service for call-only API "{api.resolution_key()}": '
                    "declared in an imported or library package, called via grant.api, "
                    "and not in any own app's @provides."
                )
            continue
        target_node = operation_target(op)
        target = target_node if isinstance(target_node, MetaObject) else None
        # As in TypeScript: an operation on an entity the routes do not serve by a single key
        # (a composite key, a read-only or sourceless object) has no shell either.
        if target_node is not None and (target is None or not covered(target)):
            continue
        pkg = effective_package_of(top_level_node_of(op))
        if (pkg, op.name.lower()) in seen:
            continue
        seen.add((pkg, op.name.lower()))
        by_package.setdefault(pkg, []).append(_operation_of(op, target, require_names))
    out = [OperationPackage(pkg, tuple(by_package[pkg])) for pkg in sorted(by_package)]
    for package in out:
        _refuse_unusable_names(package)
    _refuse_route_collisions(root, [o for p in out for o in p.operations])
    return out


def _m2m_list_permissions(entity: MetaObject) -> list[str]:
    """The ``<targetPackage>.<TargetEntity>.list`` permissions of *entity*'s M:N traversals."""
    out: list[str] = []
    for rel in entity.children():
        if (
            rel.type == TYPE_RELATIONSHIP
            and rel.get_meta_attr(RELATIONSHIP_ATTR_CARDINALITY) == CARDINALITY_MANY
            and rel.get_meta_attr(RELATIONSHIP_ATTR_THROUGH)
        ):
            target = ref_target(rel, RELATIONSHIP_ATTR_OBJECT_REF)
            if isinstance(target, MetaObject):
                out.append(crud_permission(target, "list"))
    return out


def crud_permissions_by_package(entities: list[MetaObject]) -> dict[str, list[str]]:
    """Per metadata package, every derived CRUD permission name its generated routers ask about
    under ``api.guard: required``, in model order, deduplicated (ADR-0066 Amendment 1 §2)."""
    object_index = {e.resolution_key(): e for e in entities}
    by_pkg: dict[str, list[str]] = {}
    for obj in entities:
        if not emits_router(obj) or is_tph_subtype(obj):
            continue
        perms = by_pkg.setdefault(pkg_of(obj), [])
        if is_read_only_routed(obj):
            perms.append(crud_permission(obj, "list"))
            if has_item_route(obj):
                perms.append(crud_permission(obj, "get"))
            continue
        keyed = not has_composite_key(obj)
        plan = tph_plan_for(obj, object_index)
        if plan is not None:
            perms.append(crud_permission(obj, "list"))
            if keyed:
                perms.append(crud_permission(obj, "get"))
                perms.extend(_m2m_list_permissions(obj))
            for st in plan.subtypes:
                st_verbs = (
                    ("list", "create")
                    if not keyed
                    else (("list", "get", "create") if is_append_only(st.entity) else CRUD_VERBS)
                )
                for verb in st_verbs:
                    perms.append(crud_permission(st.entity, verb))
                if keyed:
                    perms.extend(_m2m_list_permissions(st.entity))
            continue
        entity_verbs = (
            ("list", "create")
            if not keyed
            else (("list", "get", "create") if is_append_only(obj) else CRUD_VERBS)
        )
        for verb in entity_verbs:
            perms.append(crud_permission(obj, verb))
        if keyed:
            perms.extend(_m2m_list_permissions(obj))
    return {pkg: list(dict.fromkeys(ps)) for pkg, ps in by_pkg.items() if ps}


def covered(obj: MetaObject) -> bool:
    """Whether *obj* is an entity the REST routes serve by a single key."""
    return (
        obj.sub_type == OBJECT_SUBTYPE_ENTITY
        and emits_router(obj)
        and not is_read_only_routed(obj)
        and len(primary_key_fields(obj)) == 1
    )


def path_variables(path: str) -> list[str]:
    """The names of a path's ``{variables}``, in order."""
    return _PATH_VARIABLE.findall(path)


def collection_path(entity: MetaObject) -> str:
    """The REST collection path of *entity*: a single-table subtype's is its base's plus its
    discriminator segment."""
    disc_root: MetaObject | None = None
    cursor: MetaData | None = entity
    while isinstance(cursor, MetaObject):
        # ADR-0039 sanctioned own: @discriminator is a declaration-layer TPH marker, read own
        # at each hop of this super walk.
        if cursor.attr(OBJECT_ATTR_DISCRIMINATOR):
            disc_root = cursor
            break
        cursor = cursor.super_data
    # ADR-0039 sanctioned own: @discriminatorValue is this subtype's own value.
    value = entity.attr(OBJECT_ATTR_DISCRIMINATOR_VALUE)
    if disc_root is not None and disc_root is not entity and isinstance(value, str) and value:
        return f"/{collection_segment(disc_root)}/{route_segment(value)}"
    return f"/{collection_segment(entity)}"


def _string(node: MetaData, attr: str) -> str | None:
    v = node.get_meta_attr(attr)  # ADR-0039: resolving
    return v if isinstance(v, str) else None


def _object_ref(op: MetaData, attr: str) -> MetaObject | None:
    ref = _string(op, attr)
    if ref is None:
        return None
    node = resolve_object_on(op, ref)
    return node if isinstance(node, MetaObject) else None


def _operation_of(op: MetaData, target: MetaObject | None, require_names: bool) -> Operation:
    kind = OPERATION_SUBTYPE_COMMAND if op.sub_type == OPERATION_SUBTYPE_COMMAND else OPERATION_SUBTYPE_QUERY
    what = f'operation.{kind} "{op.name}" ({rules_address(op)})'
    permission = operation_permission(op)
    if require_names and op.get_meta_attr(OPERATION_ATTR_PERMISSION) is None and permission is not None:
        raise OperationWalkError(
            f'{what} declares no @permission and is not @public, and rules.permissions.names is "require"; '
            f'declare its permission (it would derive "{permission}")'
        )
    inp = _object_ref(op, OPERATION_ATTR_INPUT_REF)
    out = _object_ref(op, OPERATION_ATTR_OUTPUT_REF)
    keyed = target is not None and operation_is_keyed(op)
    transitions = string_list(op, OPERATION_ATTR_TRANSITIONS) if kind == OPERATION_SUBTYPE_COMMAND else []
    if transitions and target is not None and is_append_only(target):
        raise OperationWalkError(
            f'{what} lists @transitions {transitions} on @appendOnly entity "{target.name}": '
            "a lifecycle transition updates rows, which an append-only entity refuses (ADR-0074)."
        )
    if transitions:
        raise OperationWalkError(
            f"{what} lists @transitions {transitions}: a move needs the Python service layer "
            "(load the row under a lock, check its state, the guarded update), which is not built yet. "
            "Generate this operation with the TypeScript or Rust service, or leave @transitions off and make the "
            "change in its body until the Python service layer lands (FR-024, the ports' service work)."
        )
    if kind == OPERATION_SUBTYPE_COMMAND and target is not None and out is target:
        if not keyed:
            raise OperationWalkError(
                f"{what} addresses no row by key and answers one {target.name} (@outputRef); "
                "answer a value object instead"
            )
        raise OperationWalkError(
            f'{what} answers its target\'s row (@outputRef "{target.name}"): the shell reads that row back after '
            "the body, which needs the Python service layer, not built yet. Answer a value object instead, or "
            "generate it with the TypeScript or Rust service (FR-024, the ports' service work)."
        )
    key_field = primary_key_fields(target)[0] if keyed and target is not None else None
    binding = next(
        (c for c in op.children() if c.type == TYPE_BINDING and c.sub_type == BINDING_SUBTYPE_REST), None
    )
    declared_method = _string(binding, BINDING_ATTR_METHOD) if binding is not None else None
    declared_path = _string(binding, BINDING_ATTR_PATH) if binding is not None else None
    method = declared_method or ("GET" if kind == OPERATION_SUBTYPE_QUERY else "POST")
    if declared_path is not None:
        path = declared_path
    elif target is None:
        path = f"/{op.name}"
    else:
        base = collection_path(target)
        path = f"{base}/{{{key_field}}}/{op.name}" if keyed else f"{base}/{op.name}"
    if keyed and target is not None and key_field not in path_variables(path):
        raise OperationWalkError(
            f'{what} is keyed by {target.name}.{key_field}, but its path "{path}" has no '
            f"{{{key_field}}} to read the key from"
        )
    many = kind == OPERATION_SUBTYPE_QUERY and op.get_meta_attr(OPERATION_ATTR_MANY) is True
    return Operation(
        node=op,
        name=op.name,
        kind=kind,
        target=target,
        keyed=keyed,
        key_field=key_field,
        input=inp,
        input_key_field=(
            _borrowed_key_field(inp, target, key_field)
            if keyed and inp is not None and target is not None and key_field is not None
            else None
        ),
        output=out,
        many=many,
        errors=tuple(string_list(op, OPERATION_ATTR_ERRORS)) if kind == OPERATION_SUBTYPE_COMMAND else (),
        permission=permission,
        method=method,
        path=path,
    )


def _borrowed_key_field(inp: MetaObject, target: MetaObject, key_field: str) -> str | None:
    """The input member that extends *target*'s key field (the borrowed key, ADR-0066 §3)."""
    lineage = entity_lineage(target)
    for f in inp.children():
        if f.type != TYPE_FIELD:
            continue
        sup = f.super_data
        if sup is None or sup.name != key_field or sup.parent is None:
            continue
        if any(sup.parent is e for e in lineage):
            return f.name
    return None


#: Module-level names the generated routes module defines or imports; an operation's snake_case
#: route function of the same name would replace one.
_ROUTES_MODULE_NAMES = frozenset({
    "router", "get_service", "get_actor", "render_wire", "parse_json_object", "pydantic_issues",
    "unknown_body_keys", "unreadable_body_issues", "validation_envelope",
})


def _refuse_unusable_names(package: OperationPackage) -> None:
    """The generated bodies, service and route function of an operation are named
    ``snake_case(name)``, so that name must be a legal, unique Python identifier that replaces
    nothing the routes module defines. Refused at generation, naming the operation."""
    seen: dict[str, str] = {}
    for o in package.operations:
        method = snake_case(o.name)
        if keyword.iskeyword(method):
            raise OperationWalkError(
                f'operation "{o.name}" would be generated as the Python keyword "{method}"; rename it'
            )
        if method in _ROUTES_MODULE_NAMES:
            raise OperationWalkError(
                f'operation "{o.name}" would be generated as "{method}", a name the generated routes module '
                "already defines; rename it"
            )
        if method in seen:
            raise OperationWalkError(
                f'operations "{seen[method]}" and "{o.name}" are both generated as "{method}"; rename one'
            )
        seen[method] = o.name


def _refuse_route_collisions(root: MetaData, ops: list[Operation]) -> None:
    """Two routes on one method and path never both answer: a declared operation on another,
    or on a route the derived routers mount for an entity (the collection, the item, an M:N
    traversal). Refused at generation by name, across packages, as TypeScript's transport does
    for the routes it mounts."""
    mounted: dict[str, str] = {}
    for c in root.children():
        if c.type != TYPE_OBJECT or not isinstance(c, MetaObject) or not emits_router(c):
            continue
        base = collection_path(c)
        _mount(mounted, "GET", base, f"{c.name} list")
        _mount(mounted, "POST", base, f"{c.name} create")
        if not covered(c):
            continue
        item = f"{base}/{{id}}"
        _mount(mounted, "GET", item, f"{c.name} get")
        for verb in ("PATCH", "PUT"):
            _mount(mounted, verb, item, f"{c.name} update")
        _mount(mounted, "DELETE", item, f"{c.name} delete")
        for rel in c.children():
            if (
                rel.type == TYPE_RELATIONSHIP
                and rel.get_meta_attr(RELATIONSHIP_ATTR_CARDINALITY) == CARDINALITY_MANY
                and rel.get_meta_attr(RELATIONSHIP_ATTR_THROUGH)
            ):
                _mount(mounted, "GET", f"{item}/{rel.name}", f"{c.name}.{rel.name} traversal")
    for o in ops:
        prior = _mount(mounted, o.method, o.path, f'operation "{o.name}"')
        if prior is not None:
            raise OperationWalkError(
                f'{prior} and operation "{o.name}" are both mounted on {o.method} {o.path}; '
                "give the operation a binding.rest @path of its own"
            )


def _mount(mounted: dict[str, str], method: str, path: str, what: str) -> str | None:
    """Record one mounted route; answer what already holds that method and path, or ``None``."""
    key = f"{method} {_PATH_VARIABLE.sub('{}', path)}"
    if key in mounted:
        return mounted[key]
    mounted[key] = what
    return None
