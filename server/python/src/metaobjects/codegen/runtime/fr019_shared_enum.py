"""FR-019 — shared + externally-provided enum resolution (Python port of the TS reference
``enum-shared.ts`` and the C#/Java/Kotlin ``Fr019SharedEnum``).

A reusable enum is a ROOT/package-level abstract ``field.enum`` (a sibling of ``object.entity``)
that concrete entity fields ``extends``. Per ADR-0026 such a declaration is materialized ONCE per
port as a module-level ``class <Name>(str, Enum)`` and referenced, instead of redeclaring the
members inline (a per-entity ``Literal[...]``) in every consumer.

Two cases on the abstract declaration:

* non-``@provided`` → metaobjects MATERIALIZES the type once (a shared ``enums.py`` module), and
  consuming fields reference it (``from .enums import <Name>``).
* ``@provided: true`` → metaobjects emits NOTHING for the type; consuming fields import an existing
  type from a per-port-configured module (``GenConfig.provided_enum_packages`` keyed by the enum's
  declaring metadata package, then the ``provided_enum_namespace`` fallback). The module never lives
  in metadata (ADR-0001); a missing config for a referenced provided enum is a codegen-time error
  naming the enum + its package.

The common inline case (a concrete ``field.enum`` with own ``@values``, no root-extends) is
typed as a per-entity ``Literal[...]``, with an ``<Entity><Field>Enum`` class beside it to import.
"""
from __future__ import annotations

import warnings
from dataclasses import dataclass

from metaobjects.meta.core.field.meta_field import (
    MetaField,
    resolve_shared_enum_declaration,
)
from metaobjects.meta.core.field import field_constants as fc
from metaobjects.meta.meta_data import MetaData
from metaobjects.shared.separators import PACKAGE_SEP
from metaobjects.codegen import type_map
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.import_path import ModuleScope, import_line
from metaobjects.codegen.name_claims import ERR_NAME_COLLISION


@dataclass(frozen=True)
class SharedEnum:
    """A shared (package-level abstract) enum declaration codegen reasons about."""

    name: str            #: materialized type name — the decl's PascalCase short name (cross-port id)
    values: list[str]    #: member symbols (the @values SSOT), verbatim
    provided: bool       #: True when the decl carries @provided: true (reference, don't materialize)
    meta_package: str    #: declaring metadata package in "::" form (the provided-config key)
    declaration: str = ""  #: the decl's resolution key (``<package>::<name>``), its identity


def _pascal(name: str) -> str:
    """``priority`` → ``Priority`` (leading char only; no snake-splitting — cross-port rule)."""
    return name[:1].upper() + name[1:] if name else name


def resolve_shared_enum_decl(field: MetaField) -> MetaData | None:
    """Deprecated name of
    :func:`metaobjects.meta.core.field.meta_field.resolve_shared_enum_declaration`,
    kept so a generator ejected before the resolver moved to the metadata layer
    still imports. Same answer, including through a multi-hop ``extends``."""
    warnings.warn(
        "resolve_shared_enum_decl is deprecated; call "
        "metaobjects.meta.core.field.meta_field.resolve_shared_enum_declaration",
        DeprecationWarning,
        stacklevel=2,
    )
    return resolve_shared_enum_declaration(field)


def is_provided(decl: MetaData) -> bool:
    """``@provided`` truth of an enum DECLARATION.

    ADR-0039 sanctioned own (Python naming inversion: ``attr()`` is the OWN read,
    ``get_meta_attr()`` resolves). ``@provided`` is a declaration-layer provenance
    marker — "THIS type is supplied by hand-written/third-party code", like
    ``is_abstract`` — and does not flow down an ``extends`` chain.

    This is only ever called on the resolved declaration (see
    ``shared_enum_for_field``), never on the consuming field, so own and resolving
    agree for a plain ``field extends @provided decl``. They diverge on a CHAINED
    declaration (root abstract ``B extends`` root abstract ``@provided A``): a
    resolving read reports B provided and emits a reference to a hand-written ``B``
    the adopter never declared, instead of materializing B. Matches the JVM ports.
    """
    return decl.attr(fc.FIELD_ATTR_PROVIDED) is True


def _meta_package_of(decl: MetaData) -> str:
    """The decl's metadata package in ``::`` form (its resolution key minus the trailing name)."""
    key = decl.resolution_key()
    idx = key.rfind(PACKAGE_SEP)
    return key[:idx] if idx >= 0 else ""


def shared_enum_for_field(field: MetaField) -> SharedEnum | None:
    """The shared-enum descriptor *field* resolves to, or ``None`` for inline enums.

    The member set is read off the DECLARATION *decl* (a resolving ``attrs()``
    read, never off *field*) so materialization cannot depend on which consuming
    field a generator happens to visit first — every field resolving to the same
    shared declaration must describe that declaration identically."""
    decl = resolve_shared_enum_declaration(field)
    if decl is None:
        return None
    values = type_map.effective_enum_values(decl)
    if not values:
        return None
    return SharedEnum(
        name=_pascal(decl.name),
        values=values,
        provided=is_provided(decl),
        meta_package=_meta_package_of(decl),
        declaration=decl.resolution_key(),
    )


def collect_shared_enums(entities: list) -> list[SharedEnum]:
    """All shared (package-level abstract) enum decls CONSUMED by at least one entity field,
    keyed by materialized type name, sorted by name (deterministic). A decl nobody extends is
    not materialized (no dangling type). Two decls with one materialized name are
    ``ERR_NAME_COLLISION`` (they share one module)."""
    out: dict[str, SharedEnum] = {}
    for entity in entities:
        # ADR-0039 — RESOLVING (fields()): mirrors the TS collectSharedEnums
        # (``entity.fields()``); an inherited field consuming a shared enum counts.
        for f in entity.fields():
            shared = shared_enum_for_field(f)
            if shared is None:
                continue
            existing = out.get(shared.name)
            if existing is None:
                out[shared.name] = shared
            elif existing.declaration != shared.declaration:
                # One shared module holds every shared enum under its own name, so two
                # declarations with one name would keep the first and silently type the
                # second's fields with it.
                raise ValueError(
                    f'{ERR_NAME_COLLISION}: "{existing.declaration}" and "{shared.declaration}" both '
                    f'generate the shared enum "{shared.name}" — rename one.'
                )
    return sorted(out.values(), key=lambda e: e.name)


def materialized_shared_enums(entities: list) -> list[SharedEnum]:
    """The shared enums metaobjects MATERIALIZES (non-``@provided``, consumed)."""
    return [e for e in collect_shared_enums(entities) if not e.provided]


def enum_type_and_import(
    shared: SharedEnum, config: GenConfig, scope: ModuleScope = ModuleScope()
) -> tuple[str, str]:
    """The ``(type_name, import_line)`` a consuming field emits for a shared/provided enum:

    * materialized → ``("<Name>", "from .enums import <Name>")`` (the shared module, imported
      relative to the file's *scope* — ``from ..enums import <Name>`` from a package directory).
    * ``@provided`` → ``("<Name>", "from <module> import <Name>")``, *module* resolved from
      ``config.provided_enum_packages`` (keyed by the enum's metadata package) then the single
      ``config.provided_enum_namespace`` fallback. A missing config is a codegen-time ``ValueError``
      naming the enum + its package (ADR-0026 / ADR-0001)."""
    name = shared.name
    if not shared.provided:
        return name, import_line(scope.root("enums"), name)
    module = config.provided_enum_packages.get(shared.meta_package) or config.provided_enum_namespace
    if not module:
        raise ValueError(
            f'provided enum "{name}" (declared in package "{shared.meta_package}") is marked '
            f"@provided but no Python import module is configured to reference it from. Map its "
            f'package in GenConfig.provided_enum_packages["{shared.meta_package}"] = '
            f'"your_app.enums", or set the single provided_enum_namespace fallback, so the '
            f'generated code can import "{name}".'
        )
    return name, f"from {module} import {name}"
