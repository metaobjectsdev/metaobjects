"""Per-object name constants — one ``<entity_snake>_names.py`` per object: its short
name, its full name and its field names, and, for an object with a declared (or
inherited) primary ``source.rdb``, its physical database names (#248).

The module MIRRORS THE METADATA TREE. Every node it describes — the object itself,
each ``source.rdb`` child, each ``identity.*`` and ``index.*`` child — carries its
own ``type``, ``sub_type`` and ``name``, and a source's physical name sits under the
member named for its ``@kind``. One member called ``<ENTITY>_NAME`` used to hold a
table, a view and a stored procedure in the same run, told apart only by a sibling
``<ENTITY>_KIND``, and in none of the three did it hold the object's own name::

    LEDGER_NAME          = "TBL_LDG_ENTRY"    KIND: "table"
    CUSTOMERSUMMARY_NAME = "V_CUST_ROLLUP"    KIND: "view"
    PROCOUT_NAME         = "SP_CUST_ROLLUP"   KIND: "storedProc"

``<ENTITY>_NAME`` is now the OBJECT's metamodel name, and the physical name is
``<ENTITY>_SOURCE_<ROLE>_TABLE`` / ``_VIEW`` / ``_PROC`` — the member says what the
thing IS, so a reader does not have to consult a second constant to find out.

Mirrors the shipped TypeScript ``ObjectNames``/``SourceNames``/``KeyNames`` shape
(``codegen-ts/src/names.ts``) member for member, in Python's idiom: module-level
``Final`` SCALARS rather than a dict of dicts — mypy narrows a ``Final[str]`` to a
literal type, while a dict lookup is merely ``str`` — plus the
``<ENTITY>_COLUMNS_BY_FIELD`` map whose values REFERENCE those constants rather
than repeating the literals.

Three rules the shape carries, each of which has a reason and none of which is a
Python-local invention:

* **The type prefix is load-bearing, and fields are the ONE exception.** A source
  is ``<ENTITY>_SOURCE_<ROLE>_*``, an identity ``<ENTITY>_IDENTITY_<NAME>_*``, an
  index ``<ENTITY>_INDEX_<NAME>_*``; a field stays ``<ENTITY>_<FIELD>_FIELD`` /
  ``_COLUMN``. A field's sub_type does not change what ``COLUMN`` denotes, while an
  object's decides table-vs-view and an identity's decides unique-vs-not (ADR-0040
  put uniqueness in the TYPE rather than in an attribute). The prefix is also what
  keeps the members apart at all: ``identity.primary`` carries ``defaultName:
  "primary"``, so an unnamed primary key and a ``@role: primary`` source both want
  ``<ENTITY>_PRIMARY_*`` — one silently overwriting the other, the later assignment
  winning.

* **Sources are keyed by effective ``@role``**, and the physical name sits under the
  alias for the source's ``@kind``, taken from ``PHYSICAL_NAME_ATTR_BY_KIND`` — the
  metamodel's own FR-016/ADR-0018 map, never a local dict, so a sixth ``@kind`` does
  not need an edit here to be spelled correctly. Keying by role is what finally gives
  a WRITE-THROUGH entity's replica view a slot: it declares two physical names and
  the artifact carried one.

* **``READ_ONLY`` is removed rather than relocated.** It is not metadata — it is a
  derivation over ``@kind`` (:meth:`MetaSource.is_read_only`) — and a sweep of all
  five ports found zero consumers, generated or hand-written. A module that mirrors
  the tree carries what was declared; a reader who wants read-only-ness asks
  ``<ENTITY>_SOURCE_<ROLE>_KIND``, which is the thing the author actually wrote.

An ``<ENTITY>_..._INDEX`` member — the database index name — exists only where a
shared resolver produces it: ``identity.secondary`` and ``index.lookup``, via
:func:`metaobjects.naming.resolve_index_name`. Deliberately ABSENT on
``identity.primary``, because no such name exists to carry (migrate hardcodes
``<table>_pkey`` on Postgres, emits an unnamed PK on SQLite, and no port's codegen
names a primary key at all), and absent on ``identity.reference`` unless a
constraint name is explicitly declared. Carrying one would restate a migrate-only,
dialect-conditional formula in an artifact whose whole promise is that a name is
spelled once.

Participation derives from a declared/inherited primary source, never from the
object subtype (#248): an ``object.value`` (no source, ever), a sourceless
``object.projection`` and a report no view serves get a module of names alone
(:func:`render_names_only`), with no source, column or key member, so nothing here can
make one a table nobody declared. An abstract object has a module only when a stored
object extends it or it declares a primary source itself. Whether an object is stored
is the answer of :mod:`metaobjects.source_resolution` — THE resolver for "which
``source.rdb`` is this object's primary", so this generator does not hand-roll a
sixth copy of that predicate.

The Python surface this artifact backs is a bare Pydantic class with no ORM
binding, so before this generator existed there was no route at all from a model to
the column a row actually lands in — the one place that answer lives was
:func:`metaobjects.naming.resolve_column_name`, called directly. This is that same
resolver's answer, materialized as importable constants.
"""
from __future__ import annotations

from collections.abc import Callable, Iterable

import re
from dataclasses import dataclass

from metaobjects.apidocs.naming import snake_case as _snake_case
from metaobjects.codegen.constants import generated_header_lines
from metaobjects.codegen.import_path import ModuleScope
from metaobjects.codegen.instance_artifacts import is_abstract
from metaobjects.codegen.name_claims import claimed_module_path, module_scope_label
from metaobjects.codegen.value_objects import pkg_of
from metaobjects.codegen.writer import PyWriter
from metaobjects.codegen.generator import EmittedFile, GenContext, Generator, per_entity
from metaobjects.meta.core.identity.identity_constants import IDENTITY_SUBTYPE_SECONDARY
from metaobjects.meta.core.index.index_constants import INDEX_SUBTYPE_LOOKUP
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.core.reporting.report_shape import report_shape
from metaobjects.meta.meta_data import MetaData
from metaobjects.meta.meta_root import MetaRoot
from metaobjects.meta.persistence.source.meta_source import MetaSource
from metaobjects.meta.persistence.source.source_constants import (
    PHYSICAL_NAME_ATTR_BY_KIND,
    SOURCE_ROLE_PRIMARY,
)
from metaobjects.meta.core.field.field_constants import (
    FIELD_ATTR_OBJECT_REF,
    FIELD_ATTR_STORAGE,
    FIELD_SUBTYPE_OBJECT,
    STORAGE_FLATTENED,
)
from metaobjects.naming import (
    resolve_column_name,
    resolve_flattened_column_name,
    resolve_index_name,
    strip_package,
    to_snake_case,
)
from metaobjects.shared.base_types import TYPE_APP, TYPE_FIELD, TYPE_IDENTITY, TYPE_INDEX, TYPE_SYSTEM
from metaobjects.meta.core.systems.systems_constants import (
    APP_ATTR_SCHEDULE,
    APP_ATTR_TIME_ZONE,
    APP_SUBTYPE_JOB,
    SYSTEM_SUBTYPE_SOFTWARE,
)
from metaobjects.naming_refs import ref_target
from metaobjects.meta.core.object.object_constants import OBJECT_SUBTYPE_ENTITY
from metaobjects.source_resolution import primary_rdb_source

#: The nodes whose DATABASE index name this module carries.
#:
#: A closed set rather than "anything with a name", because the rule is narrow and
#: worth stating: the artifact carries a physical name only where ONE resolver,
#: shared across the toolchain, produces it. ``identity.primary`` and
#: ``identity.reference`` have names that are addressing handles, not database names.
INDEX_NAMED_SUBTYPES: frozenset[str] = frozenset({
    f"{TYPE_IDENTITY}.{IDENTITY_SUBTYPE_SECONDARY}",
    f"{TYPE_INDEX}.{INDEX_SUBTYPE_LOOKUP}",
})

#: Anything a Python identifier may not contain. An ``index.lookup`` name is
#: author-chosen and need not be an identifier (``uq_cust_email`` is, ``2fa-idx`` is
#: not); a dict key can be quoted, a module-level constant cannot, so the character
#: is folded to ``_``. Two names that fold together are caught by the collision guard
#: below, which names both nodes — the same answer a quoted key would have avoided
#: needing, reached honestly instead of by silently keeping one.
_NON_MEMBER_CHAR = re.compile(r"[^0-9A-Za-z_]")


def _effective_fqn(entity: MetaObject) -> str:
    """``package::name`` via the canonical :meth:`MetaData.resolution_key`.
    Mirror of the filter-allowlist / router generators' helper of the same
    name."""
    return entity.resolution_key()


def _member(name: str) -> str:
    """The SCREAMING_SNAKE member-name segment for a metadata name — the same
    camelCase-to-snake_case algorithm :func:`metaobjects.naming.to_snake_case`
    already applies for the ``snake_case`` column-naming strategy, upper-cased.
    ``createdAt`` -> ``CREATED_AT``.

    Package-stripped and identifier-folded, because this is applied to author-chosen
    index names as well as to field names.
    """
    return _NON_MEMBER_CHAR.sub("_", to_snake_case(strip_package(name))).upper()


@dataclass(frozen=True)
class _Const:
    """One emitted constant, before it is decided whether it is a literal or a
    reference to the super module's own.

    ``member`` is the name WITHOUT the ``<ENTITY>_`` prefix, which is what makes the
    inherited form fall out for free: a node's member segment is identical in every
    module along the ``extends`` chain, so an inherited constant's value is exactly
    ``<SUPER>_<member>``.
    """

    member: str
    #: The Python source for the value when this module declares the node itself.
    literal: str
    #: The node this constant describes, for a collision diagnostic that can be acted on.
    path: str
    #: The one-line comment written above the constant, if any.
    doc: str | None = None


_SHORT_NAME_DOC = "Short name: unique inside its package; what the object manager takes."
_FULL_NAME_DOC = (
    "Full name: package and name, unique in the whole model; "
    "what timers, logs and loader lookups take."
)


def _q(value: str) -> str:
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _object_consts(entity: MetaObject) -> list[_Const]:
    """The object's OWN identity — never inherited, even by a TPH subtype sharing its
    base's single table. A single-table hierarchy legitimately has two of these."""
    path = f"{entity.type}.{entity.sub_type} {entity.name!r}"
    return [
        _Const("TYPE", _q(entity.type), path),
        _Const("SUB_TYPE", _q(entity.sub_type), path),
        _Const("NAME", _q(entity.name), path, _SHORT_NAME_DOC),
        _Const("FULL_NAME", _q(entity.resolution_key()), path, _FULL_NAME_DOC),
    ]


def _source_consts(src: MetaSource) -> list[_Const]:
    """One ``source.rdb`` child, under the role it plays."""
    role = src.role()
    kind = src.effective_kind()
    prefix = f"{src.type.upper()}_{_member(role)}"
    path = f'{src.type}.{src.sub_type} @role "{role}"'
    out = [
        _Const(f"{prefix}_TYPE", _q(src.type), path),
        _Const(f"{prefix}_SUB_TYPE", _q(src.sub_type), path),
        _Const(f"{prefix}_KIND", _q(kind), path),
    ]
    schema = src.schema()
    # Omitted entirely when undeclared — never emitted as `None` / a blank literal,
    # which would read as "declared blank" rather than "undeclared". An absent
    # @schema means "the dialect's default", which a caller expresses by omitting
    # the qualifier, not by being handed "public".
    if schema:
        out.append(_Const(f"{prefix}_SCHEMA", _q(schema), path))
    # The metamodel's map, never a local switch: a sixth @kind must not need an edit
    # here to be spelled correctly, and a local copy is a second answer to a question
    # that already has one.
    alias = PHYSICAL_NAME_ATTR_BY_KIND.get(kind)
    if alias is not None:
        out.append(_Const(f"{prefix}_{_member(alias)}", _q(src.physical_name()), path))
    return out


def _key_consts(node: MetaData) -> list[_Const]:
    """One ``identity.*`` or ``index.*`` child.

    ``SUB_TYPE`` is load-bearing rather than decorative: it is the ONLY thing
    distinguishing a unique alternate key from a non-unique lookup index, which is
    the whole reason ADR-0040 put uniqueness in the type rather than in an attribute.
    """
    prefix = f"{node.type.upper()}_{_member(node.name)}"
    path = f"{node.type}.{node.sub_type} {node.name!r}"
    out = [
        _Const(f"{prefix}_TYPE", _q(node.type), path),
        _Const(f"{prefix}_SUB_TYPE", _q(node.sub_type), path),
        _Const(f"{prefix}_NAME", _q(strip_package(node.name)), path),
    ]
    if f"{node.type}.{node.sub_type}" in INDEX_NAMED_SUBTYPES:
        # resolve_index_name owns BOTH the package strip and the empty-name refusal,
        # so this module and any DDL cannot disagree about what an index is called —
        # and an `index.lookup` with an empty name (which the loader accepts, unlike
        # an identity) fails here instead of reaching an emitter.
        out.append(_Const(f"{prefix}_INDEX", _q(resolve_index_name(node)), path))
    return out


def _field_consts(field: MetaData, column: str | None) -> list[_Const]:
    """One field. The ONE node kind with no type prefix: a field's sub_type does not
    change what ``COLUMN`` denotes.

    Both names, always. They are two different names for one field, they differ the
    moment a case boundary or a ``@column`` appears, and a consumer holding one cannot
    recover the other — ``@column`` is free-form, so ``callPurpose`` may map to
    ``purpose_code``, which is neither the logical name nor any transformation of it.

    ``column`` is ``None`` for a flattened field, which has no column of its own: only
    ``FIELD`` is emitted and its members carry the columns.
    """
    member = _member(field.name)
    path = f"field {field.name!r}"
    consts = [_Const(f"{member}_FIELD", _q(field.name), path)]
    if column is not None:
        consts.append(_Const(f"{member}_COLUMN", _q(column), path))
    return consts


def _flattened_members(field: MetaData, strategy: str) -> list[tuple[str, str]] | None:
    """The ``(member name, column)`` pairs of a ``@storage: "flattened"`` value object, or
    ``None`` for any other field.

    The flattened test is migrate's own: a ``field.object`` whose RESOLVED ``@storage`` is
    ``flattened`` (ADR-0039 — it may be inherited). Each member's column is core naming's
    :func:`metaobjects.naming.resolve_flattened_column_name`, the rule ``meta migrate`` names
    it by. A flattened field whose ``@objectRef`` does not resolve has no members; the loader
    refuses that model before codegen runs.
    """
    if field.sub_type != FIELD_SUBTYPE_OBJECT or field.get_meta_attr(FIELD_ATTR_STORAGE) != STORAGE_FLATTENED:
        return None
    target = ref_target(field, FIELD_ATTR_OBJECT_REF)
    if not isinstance(target, MetaObject):
        return []
    return [(m.name, resolve_flattened_column_name(field, m, strategy)) for m in target.fields()]


def _flattened_member_consts(
    field: MetaData, members: list[tuple[str, str]]
) -> list[tuple[str, _Const]]:
    """A flattened value object's ``<FIELD>_<MEMBER>_COLUMN`` constants, one per member,
    emitted beside the field's own ``_FIELD``/``_COLUMN`` pair (kept as it always was, so
    nothing that imports it changes; on a flattened field ``_COLUMN`` names no column of the
    table)."""
    member = _member(field.name)
    return [
        (
            f"{field.name}.{name}",
            _Const(f"{member}_{_member(name)}_COLUMN", _q(column), f"field {field.name + '.' + name!r}"),
        )
        for name, column in sorted(members)
    ]


#: The node types a names module carries. A frozenset of module-level constants rather
#: than an inline tuple: an inline one is rebuilt on every element compared, because
#: CPython cannot fold a tuple of globals.
_NAMES_CONTENT_TYPES = frozenset({TYPE_FIELD, TYPE_IDENTITY, TYPE_INDEX})


def declares_names_content(entity: MetaObject) -> bool:
    """Whether ``entity`` DECLARES anything a names module carries.

    One predicate, because the module has four collections and the two places that ask
    this question must agree about all four. They used to ask about fields alone, and
    the cost was precise: an intermediate abstract declaring only an
    ``identity.secondary`` — a key hoisted onto a chain, which is the whole reason such
    a node exists — answered "no". :func:`names_artifact_super_of` then walked past it
    and no module was rendered for it, so the child re-stated the key's literal instead
    of referencing it. No import broke, which is why nothing caught it; the guarantee
    did — the physical name is supposed to be spelled ONCE.

    ADR-0039: the own-only accessors are correct HERE — the question is what this node
    declares, not what it can see. An inherited key belongs to the ancestor that
    declared it and is reached through that ancestor's module.
    """
    return any(c.type in _NAMES_CONTENT_TYPES for c in entity.own_children())


def _has_primary_source(obj: MetaObject) -> bool:
    """Whether a table or view holds *obj*. Asked without the refusal
    :func:`primary_rdb_source` makes, so an object this run did not select cannot fail it."""
    return any(
        isinstance(c, MetaSource) and c.is_rdb() and c.role() == SOURCE_ROLE_PRIMARY
        for c in obj.children()
    )


def names_artifact_super_of(entity: MetaObject) -> MetaObject | None:
    """The nearest ancestor of ``entity`` carrying a names module of its own, or None.

    Walks PAST an ancestor with nothing to contribute — an abstract marker with no
    fields, no keys and no source emits no module, so there is nothing to import and the
    search continues upward rather than stopping at a name that does not exist.
    """
    cur = entity.super_data
    while cur is not None:
        if isinstance(cur, MetaObject) and (
            declares_names_content(cur) or _has_primary_source(cur)
        ):
            return cur
        cur = cur.super_data
    return None


def _sources_by_role(entity: MetaObject) -> dict[str, MetaSource]:
    """Every ``source.rdb`` child of *entity*, keyed by effective ``@role``.

    ADR-0039: ``children()`` RESOLVES — a source inherited via ``extends`` (the TPH
    pattern) is seen; ``own_children()`` would miss it.

    The refusal is about DISAGREEMENT, not about the count — the SAME rule
    :func:`primary_rdb_source` enforces, which now compares the whole ADDRESS
    (:func:`source_address_key`: kind, schema, physical name) rather than the bare
    name. An abstract base and the child that extends it may each declare a
    ``@role: primary`` source naming the same relation; that is legal, and refusing it
    would make this module stricter than the invariant it exists to serve.

    Two sources in one role that resolve DIFFERENTLY is the real problem, and silently
    keeping one is the failure mode this artifact makes impossible: the second name is
    carried nowhere, read by nobody, and the binding quietly takes the first's.

    This docstring used to claim the two were "deliberately the SAME rule" while
    describing, two paragraphs later, exactly how they differed — that function
    compared physical NAMES, so two primaries agreeing on the name and differing on
    ``@schema`` got past it and landed on one role key here. They are the same rule
    now. What remains for this loop is every NON-primary role: the authority knows only
    about ``@role: primary``, so two disagreeing REPLICAs still land here.

    (Two sources reach one role key only when both are OWN children or both carry an
    explicit structural ``name``: effective-children shadowing matches on
    ``(type, name)``, so two UNNAMED sources across an ``extends`` boundary collapse
    into one before this ever runs.)
    """
    out: dict[str, MetaSource] = {}
    for child in entity.children():
        if not isinstance(child, MetaSource) or not child.is_rdb():
            continue
        role = child.role()
        existing = out.get(role)
        if existing is None:
            out[role] = child
            continue
        was = {c.member: c.literal for c in _source_consts(existing)}
        now = {c.member: c.literal for c in _source_consts(child)}
        if was != now:
            # Name the disagreeing MEMBERS, not just the physical names: the arm this
            # check owns is the one where the physical names AGREE and something else
            # (@kind, @schema) does not, and a message quoting only the names would
            # read as though nothing were wrong.
            differing = sorted(set(was) | set(now))
            detail = ", ".join(
                f"{m}: {was.get(m, '<absent>')} vs {now.get(m, '<absent>')}"
                for m in differing
                if was.get(m) != now.get(m)
            )
            raise ValueError(
                f'{entity.name} declares more than one source.rdb with @role: "{role}", '
                f"and they disagree on the object's physical address — "
                f'"{existing.physical_name()}" vs "{child.physical_name()}" ({detail}). '
                f"The names module keys sources by role, so the second has nowhere to go."
            )
    return out


def render_names(
    entity: MetaObject,
    strategy: str,
    *,
    fragment: bool = False,
    warn: Callable[[str], None] | None = None,
    scope: ModuleScope = ModuleScope(),
) -> str | None:
    """Render the names module for ``entity``, or ``None`` when it declares (and
    inherits) no primary ``source.rdb`` at all (#248).

    ``strategy`` is ``GenConfig``'s column-naming-strategy field — the same value
    :func:`metaobjects.naming.resolve_column_name` applies to any field with no
    explicit ``@column``.

    ``fragment=True`` renders the FRAGMENT form: an abstract base that a sourced object
    extends, carrying the columns and keys it declares and NO source — it has no
    physical name and must never acquire one. That form is separate on purpose, and the
    separation is the #248 rule intact rather than weakened: "has a primary source"
    still decides database participation, so an ``object.value`` carrying fields renders
    nothing as it always has. A fragment is rendered only for an object REACHED from a
    participant by walking ``extends`` upward — the only context in which its fields are
    columns at all.
    """
    src = primary_rdb_source(entity)
    if fragment:
        if not declares_names_content(entity):
            # An abstract marker has nothing to import; an empty module would put a name
            # in the package that says nothing. "Nothing" is the same question
            # `names_artifact_super_of` asks, so the walk and the render cannot disagree
            # about which ancestors exist.
            return None
    elif src is None:
        return None

    upper = entity.name.upper()

    # Python has no static inheritance to lean on, so a module with a super re-exports
    # the inherited constants BY REFERENCE rather than restating their literals — one
    # spelling of each physical name, which is the whole guarantee. (C# and Java use
    # real class inheritance; the emitted shape differs per language, the guarantee
    # does not.)
    super_obj = names_artifact_super_of(entity)
    super_upper = None if super_obj is None else super_obj.name.upper()
    # Membership by NODE IDENTITY in the super's own resolving set, not "absent from
    # own_children()". Those differ exactly where it matters: a node declared by an
    # ancestor that `names_artifact_super_of` SKIPPED (no fields and no source, so no
    # module) is inherited but is NOT in the super module — referencing it would emit
    # an import of a name that does not exist. Identity also gets shadowing right for
    # free: a child re-declaring a field returns its OWN node from `children()`.
    super_nodes: set[int] = set() if super_obj is None else {id(c) for c in super_obj.children()}

    def carried_by_super(node: MetaData) -> bool:
        return super_upper is not None and id(node) in super_nodes

    # (section, consts, inherited) in emission order: object identity, sources,
    # fields, identities, indexes. Each collection is sorted by its own key so the
    # output depends on the model, not on child declaration order.
    groups: list[tuple[str, list[_Const], bool]] = [("object", _object_consts(entity), False)]

    if not fragment:
        # A fragment declares no source and must never acquire one. An object that
        # INHERITS its source (a TPH subtype sharing its base's single table) takes
        # its constants from the base module by reference rather than restating them.
        by_role = _sources_by_role(entity)
        for role in sorted(by_role):
            source = by_role[role]
            groups.append(("sources", _source_consts(source), carried_by_super(source)))

    # ADR-0039: fields() RESOLVES — an inherited field and an inherited @column both
    # must appear here, or the constant disagrees with what the runtime actually binds.
    # (COLUMNS_BY_FIELD key, constant member) — a flattened member is keyed
    # `<field>.<member>`, the path the naming corpus uses.
    columns: list[tuple[str, str]] = []
    flattened: list[tuple[MetaData, list[tuple[str, _Const]]]] = []
    # rc.21 (U7): a derived field of an object read from its table (or of an abstract entity
    # its tables extend) is no column, so it has no names entry. A projection's or
    # write-through entity's derived field is a column of its view and keeps its entry.
    columnless = (
        entity.sub_type == OBJECT_SUBTYPE_ENTITY
        if fragment
        else src is not None and src.is_writable() and not entity.is_write_through()
    )

    # rc.21 fix round (M8): an abstract-entity fragment leaves its derived fields out (they are
    # no column of the tables extending it), so an object whose derived fields ARE columns (a
    # write-through entity's read view) declares the ones it inherits itself, rather than
    # re-exporting them from a super module that does not define them.
    def dropped_by_super_fragment(field: MetaData) -> bool:
        return (
            not fragment
            and not columnless
            and field.is_derived()
            and super_obj is not None
            and super_obj.sub_type == OBJECT_SUBTYPE_ENTITY
            and super_obj.is_abstract
        )

    for field in sorted(entity.fields(), key=lambda f: f.name):
        if columnless and field.is_derived():
            continue
        inherited = carried_by_super(field) and not dropped_by_super_fragment(field)
        members = _flattened_members(field, strategy)
        if members is None:
            column = resolve_column_name(field, strategy)
            columns.append((field.name, f"{_member(field.name)}_COLUMN"))
            groups.append(("fields", _field_consts(field, column), inherited))
        else:
            # A flattened field has no column of its own: it keeps its `_FIELD` constant and
            # its members carry the columns.
            groups.append(("fields", _field_consts(field, None), inherited))
        if members:
            flattened.append((field, _flattened_member_consts(field, members)))

    # A flattened member's constant that would share a name with another constant — a field
    # `shipToStreet` beside the member `street` of a flattened `shipTo` — is left out, with a
    # warning, rather than refused: such a model generated before member constants existed,
    # and every other constant it had is still emitted.
    taken = {c.member for _s, consts, _i in groups for c in consts}
    for field, consts in flattened:
        kept = []
        for key, const in consts:
            if const.member in taken:
                if warn is not None:
                    warn(
                        f"names: {entity.name}: the flattened column constant {upper}_{const.member} "
                        "would share its name with another constant of the module, so it is not "
                        "emitted. Rename the field or the value-object member to get it."
                    )
                continue
            taken.add(const.member)
            kept.append(const)
            columns.append((key, const.member))
        if kept:
            groups.append(("fields", kept, carried_by_super(field) and not dropped_by_super_fragment(field)))

    for type_name in (TYPE_IDENTITY, TYPE_INDEX):
        keys = sorted(
            (c for c in entity.children() if c.type == type_name),
            key=lambda c: c.name,
        )
        for node in keys:
            groups.append((type_name, _key_consts(node), carried_by_super(node)))

    # Two nodes whose constant members collide would silently lose one constant to the
    # other (the later assignment wins) rather than fail loud.
    #
    # Checked over the WHOLE emitted member set — every collection, inherited entries
    # included — never per collection and never own-only. Once a child stopped restating
    # its inherited constants, an own-only check could no longer see a collision that
    # spans the `extends` boundary, and here BOTH constants land in the SAME module (the
    # child re-exports the inherited one under its own name), so the later assignment
    # would silently win. Across collections it is what makes the type prefix provable
    # rather than merely intended.
    seen: dict[str, str] = {}
    for _section, consts, _inherited in groups:
        for const in consts:
            name = f"{upper}_{const.member}"
            first = seen.get(const.member)
            if first is not None and first != const.path:
                raise ValueError(
                    f"{entity.name}: {first} and {const.path} both yield the constant "
                    f"{name}. Rename one, or give it an explicit @column."
                )
            seen[const.member] = const.path

    w = PyWriter()
    w.header(*generated_header_lines(entity.name, _effective_fqn(entity)))
    w.module_doc(f"GENERATED — per-object physical database names for {entity.name} (#248).")
    w.use_future()
    w.use("Final", "typing")

    # EVERY name this module references must be imported. Collected while the lines are
    # written rather than reconstructed alongside them: an inherited member referenced
    # but not imported is a NameError at IMPORT time, and a hand-assembled list is how
    # the source-level constants came to be left out of one.
    section = ""
    for group_section, consts, inherited in groups:
        if section and group_section != section:
            w.blank()
        section = group_section
        for const in consts:
            name = f"{upper}_{const.member}"
            if inherited:
                assert super_upper is not None  # carried_by_super implies a super module
                assert super_obj is not None  # an import can only name the super module
                referenced = w.use(
                    f"{super_upper}_{const.member}",
                    scope.sibling(pkg_of(super_obj), _snake_case(super_obj.name) + "_names"),
                )
                w.line(f"{name}: Final[str] = {referenced}")
            else:
                if const.doc is not None:
                    w.line(f"# {const.doc}")
                w.line(f"{name}: Final[str] = {const.literal}")
    w.blank()

    # Stays COMPLETE — every field, inherited included — because it is the lookup
    # surface, and a miss on an inherited field is exactly the fallback-to-literal this
    # artifact removes. It repeats no LITERAL: an inherited entry's value is this
    # module's re-exported reference to the base's own constant. Always emitted, even
    # when empty, so a consumer can read it unconditionally.
    w.open(f"{upper}_COLUMNS_BY_FIELD: Final[dict[str, str]] = {{")
    for key, member in sorted(columns):
        # _q, not a bare f-string: the KEY is an author-supplied field name, and every
        # other literal in this module goes through the escaper. Spliced raw, a name
        # holding a quote emitted a module that does not parse.
        w.line(f"{_q(key)}: {upper}_{member},")
    w.close("}")
    return w.to_string()


def render_names_only(entity: MetaObject, field_names: Iterable[str]) -> str:
    """The module of an object nothing stores: its names and *field_names* (inherited ones
    included, so it imports no other module). Two field names that fold into one constant
    are refused, as they are for a stored object."""
    upper = entity.name.upper()
    consts = _object_consts(entity)
    fields: dict[str, str] = {}
    for name in sorted(field_names):
        member = f"{_member(name)}_FIELD"
        if member in fields:
            raise ValueError(
                f"{entity.name}: field {fields[member]!r} and field {name!r} both yield the "
                f"constant {upper}_{member}. Rename one."
            )
        fields[member] = name
    w = PyWriter()
    w.header(*generated_header_lines(entity.name, _effective_fqn(entity)))
    w.module_doc(f"GENERATED — the names of {entity.name} and its fields. No table holds it.")
    w.use_future()
    w.use("Final", "typing")
    for const in consts:
        if const.doc is not None:
            w.line(f"# {const.doc}")
        w.line(f"{upper}_{const.member}: Final[str] = {const.literal}")
    if fields:
        w.blank()
    for member, name in fields.items():
        w.line(f"{upper}_{member}: Final[str] = {_q(name)}")
    return w.to_string()


_UTC_TIME_ZONE = "UTC"


def _non_empty_str_attr(node: MetaData, attr_name: str) -> str | None:
    val = node.get_meta_attr(attr_name)
    return val if isinstance(val, str) and val != "" else None


def _render_system_jobs(system: MetaData, jobs: list[MetaData]) -> str:
    """Render ``<system_snake>_jobs.py`` for one ``system.software`` with scheduled jobs."""
    sys_short = strip_package(system.name)
    w = PyWriter()
    w.header(*generated_header_lines(sys_short, system.resolution_key()))
    w.module_doc(
        f"GENERATED — scheduled jobs of system {sys_short}: name, cron schedule and time zone."
    )
    w.use_future()
    w.use("Final", "typing")
    w.use("NamedTuple", "typing")
    w.blank()
    w.open("class JobSchedule(NamedTuple):")
    w.line("name: str")
    w.line("schedule: str")
    w.line("time_zone: str")
    w.close()
    w.blank()

    seen: dict[str, str] = {}
    members: list[str] = []
    for job in jobs:
        job_name = strip_package(job.name)
        member = _member(job_name)
        if member and member[0].isdigit():
            member = "_" + member
        if member in seen:
            raise ValueError(
                f"names: system {system.name!r}: job {seen[member]!r} and job {job_name!r} "
                f"both yield constant member {member!r}. Rename one."
            )
        seen[member] = job_name
        members.append(member)
        schedule = _non_empty_str_attr(job, APP_ATTR_SCHEDULE)
        assert schedule is not None
        time_zone = _non_empty_str_attr(job, APP_ATTR_TIME_ZONE) or _UTC_TIME_ZONE
        w.open(f"{member}: Final[JobSchedule] = JobSchedule(")
        w.line(f"name={_q(job_name)},")
        w.line(f"schedule={_q(schedule)},")
        w.line(f"time_zone={_q(time_zone)},")
        w.close(")")
    w.blank()
    sys_upper = _member(strip_package(system.name))
    if sys_upper and sys_upper[0].isdigit():
        sys_upper = "_" + sys_upper
    summary = f"{sys_upper}_JOBS"
    if summary in seen:
        raise ValueError(
            f"names: system {system.name!r}: job {seen[summary]!r} and the system's job list "
            f"both yield constant {summary!r}. Rename one."
        )
    w.open(f"{summary}: Final[tuple[JobSchedule, ...]] = (")
    for member in members:
        w.line(f"{member},")
    w.close(")")
    return w.to_string()


class NamesGenerator:
    """One ``<entity_snake>_names.py`` per object: its names, and the physical names of one
    with a declared/inherited primary ``source.rdb`` (#248)."""

    name = "names"

    def generate(self, ctx: GenContext) -> list[EmittedFile]:
        emitted: set[str] = set()

        def one(entity: MetaObject, *, fragment: bool) -> list[EmittedFile]:
            scope = ModuleScope(ctx.config.output_layout, pkg_of(entity))
            source = render_names(
                entity, ctx.config.column_naming, fragment=fragment, warn=ctx.warn, scope=scope
            )
            if source is None:
                return []
            emitted.add(entity.resolution_key())
            return [
                EmittedFile(
                    path=claimed_module_path(
                        ctx.claims, ctx.config, pkg_of(entity),
                        f"{_snake_case(entity.name)}_names", entity.resolution_key(),
                    ),
                    content=source,
                    source_node=entity.resolution_key(),
                )
            ]

        def ancestors_of(entity: MetaObject) -> list[EmittedFile]:
            found: list[EmittedFile] = []
            sup = names_artifact_super_of(entity)
            while sup is not None:
                if sup.resolution_key() in emitted:
                    break  # already emitted, and so is everything above it
                # "Fragment" means "declares no source", so it is DERIVED rather than
                # asserted. Hardcoding True was right for the shape this pass was written
                # for -- an abstract base with columns and no table -- and wrong for the one
                # it also reaches: a scoped run (`--entities <Subtype>`) walks up to a TPH
                # BASE, which owns the shared table. Rendered as a fragment it emitted no
                # SOURCE_* constants at all, while the subtype's module still referenced
                # them by name -- an ImportError on a module the tool had just written.
                found += one(sup, fragment=primary_rdb_source(sup) is None)
                sup = names_artifact_super_of(sup)
            return found

        # Pass 1 — every matched object that participates in the database (#248).
        files = per_entity(lambda e, _c: one(e, fragment=False))(ctx)

        # Pass 2 — the abstract bases those participants EXTEND, each carrying the
        # columns it declares so a child states them once rather than restating its
        # parent's. Reached by walking UP from a participant, never by scanning for
        # abstracts: that is what keeps #248 intact.
        for entity in ctx.entities:
            if entity.resolution_key() not in emitted:
                continue
            files += ancestors_of(entity)

        # Pass 3 — every other object: its names and its field names, nothing physical.
        files += self._unstored(ctx, emitted, one, ancestors_of)

        # Pass 4 — one `<system_snake>_jobs.py` per in-scope `system.software` with at
        # least one scheduled `app.job`.
        if ctx.loaded_root is not None:
            ref_nodes: set[str] = getattr(ctx.loaded_root, "reference_nodes", set())
            for node in ctx.loaded_root.children():
                if node.type != TYPE_SYSTEM or node.sub_type != SYSTEM_SUBTYPE_SOFTWARE:
                    continue
                key = node.resolution_key()
                if key in ref_nodes:
                    continue
                if ctx.in_scope is not None and not ctx.in_scope(key):
                    continue
                jobs = [
                    c
                    for c in node.children()
                    if c.type == TYPE_APP
                    and c.sub_type == APP_SUBTYPE_JOB
                    and _non_empty_str_attr(c, APP_ATTR_SCHEDULE) is not None
                ]
                if not jobs:
                    continue
                sys_short = strip_package(node.name)
                files.append(
                    EmittedFile(
                        path=claimed_module_path(
                            ctx.claims,
                            ctx.config,
                            pkg_of(node),
                            f"{_snake_case(sys_short)}_jobs",
                            key,
                        ),
                        content=_render_system_jobs(node, jobs),
                        source_node=key,
                    )
                )
        return files


    @staticmethod
    def _unstored(
        ctx: GenContext,
        emitted: set[str],
        one: Callable[..., list[EmittedFile]],
        ancestors_of: Callable[[MetaObject], list[EmittedFile]],
    ) -> list[EmittedFile]:
        """The files of the objects nothing stores. What a file holds, and which object owns a
        contested module name, is read from the whole model and never from ``ctx.selected``,
        so a run that names one entity writes the bytes a whole run writes."""
        ancestors: set[str] = set()
        for entity in ctx.entities:
            if not _has_primary_source(entity):
                continue
            sup = names_artifact_super_of(entity)
            while sup is not None and sup.resolution_key() not in ancestors:
                ancestors.add(sup.resolution_key())
                sup = names_artifact_super_of(sup)

        def module_of(obj: MetaObject) -> tuple[str, str]:
            return module_scope_label(ctx.config, pkg_of(obj)), f"{_snake_case(obj.name)}_names"

        objects = [
            o for o in [*ctx.entities, *ctx.unserved_reports]
            if ctx.matches(o) or o.resolution_key() in ancestors
        ]
        # The names that were there first: a stored object's module, a base's, and the entity
        # module of an object that is itself called `address_names`.
        owners: dict[tuple[str, str], str] = {}
        first = [o for o in objects if _has_primary_source(o) or o.resolution_key() in ancestors]
        for obj in first:
            owners.setdefault(module_of(obj), obj.resolution_key())
        for obj in ctx.entities:
            owners.setdefault(
                (module_scope_label(ctx.config, pkg_of(obj)), obj.name), obj.resolution_key()
            )

        files: list[EmittedFile] = []
        for obj in objects:
            key = obj.resolution_key()
            # Code names an abstract object only through the objects that extend it.
            if key in emitted or is_abstract(obj):
                continue
            if key in ancestors:
                # A stored object's constants reference this one's: it is their column fragment.
                if ctx.matches(obj) and ctx.is_selected(obj):
                    files += one(obj, fragment=True)
                    files += ancestors_of(obj)
                continue
            if _has_primary_source(obj) and obj not in ctx.unserved_reports:
                continue
            owner = owners.setdefault(module_of(obj), key)
            if not ctx.is_selected(obj):
                continue
            if owner != key:
                ctx.warn(
                    f"names: {key}: no names file is written, because {owner} already takes the "
                    f'module name "{module_of(obj)[1]}". Rename one, set output_layout: '
                    '"package", or leave one of the two out.'
                )
                continue
            try:
                if obj in ctx.unserved_reports:
                    assert isinstance(ctx.loaded_root, MetaRoot)
                    names = [f.name for f in report_shape(obj, ctx.loaded_root).fields]
                else:
                    names = [f.name for f in obj.fields()]
                content = render_names_only(obj, names)
            except ValueError as exc:
                ctx.warn(f"names: {key}: no names file is written: {exc}")
                continue
            emitted.add(key)
            files.append(EmittedFile(
                path=claimed_module_path(
                    ctx.claims, ctx.config, pkg_of(obj), module_of(obj)[1], key
                ),
                content=content,
                source_node=key,
            ))
        return files


def names_generator() -> Generator:
    """Generator factory: one ``<entity_snake>_names.py`` per object. Returns a :class:`NamesGenerator`."""
    return NamesGenerator()
