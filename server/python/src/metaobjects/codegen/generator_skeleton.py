"""The skeleton ``metaobjects generator new`` writes — a generator of the adopter's OWN.

Deliberately NOT eject: ``eject`` copies a REFERENCE generator into ``codegen/generators/``;
this writes a NEW one (ADR-0034 Amendment 4, mirroring TypeScript's
``cli/src/commands/generator.ts``). The two share only the owned-directory convention and
the ``__init__.py`` scaffolding.

The skeleton is a WORKING generator: it loads through ``build_owned`` and runs under
``meta gen`` before the author has changed a line, emitting one JSON description per
object. It is commented so the author can see how to read the model (through the
RESOLVING accessors — ADR-0039) and where their own output goes.

The scope (``--scope entity|package|model``) picks the generator helper the skeleton uses:
:func:`per_entity` (one file per object), :func:`per_package` (one file per metadata
package) or :func:`per_model` (one file for the whole model). Exactly the names the scope
uses are imported — an unused import is noise the author has to delete.
"""

from __future__ import annotations

import re

#: A generator name is kebab-case: lowercase, digits, single hyphens between segments
#: (``json-schema``, ``openapi``, ``data-dictionary``). Mirrors TypeScript's NAME_PATTERN.
NAME_PATTERN = re.compile(r"^[a-z][a-z0-9]*(-[a-z0-9]+)*$")

#: The scopes ``generator new --scope`` accepts, and the generator helper each uses.
SCOPES: tuple[str, ...] = ("entity", "package", "model")
_HELPER_BY_SCOPE: dict[str, str] = {
    "entity": "per_entity",
    "package": "per_package",
    "model": "per_model",
}


def is_kebab(name: str) -> bool:
    return bool(NAME_PATTERN.match(name))


def module_stem(name: str) -> str:
    """The module file stem: the kebab-case name with ``-`` as ``_`` (``json-schema`` ->
    ``json_schema``), matching :func:`metaobjects.codegen.eject.owned_stem`."""
    return name.replace("-", "_")


def factory_name_for(name: str) -> str:
    """The exported factory's name: snake_case + ``_generator`` (``json-schema`` ->
    ``json_schema_generator``), the convention every reference generator factory uses."""
    return f"{module_stem(name)}_generator"


def class_name_for(name: str) -> str:
    """The generator class's name: PascalCase + ``Generator`` (``json-schema`` ->
    ``JsonSchemaGenerator``)."""
    return "".join(part.capitalize() for part in name.split("-")) + "Generator"


_HEADER = '''"""{name} — a generator of your own. It is yours: edit it freely; no MetaObjects
release changes it. Scaffolded by `metaobjects generator new {name} --scope {scope}`.

HOW IT RUNS. `metaobjects.config.yaml` lists it in a target's `generators:` as
`{token}`. `meta gen` calls generate() with the loaded model and writes each returned
EmittedFile under the target's outDir (paths are relative to it). `metaobjects verify
--codegen` re-runs it and fails when committed output is stale — there is nothing to
register for that.

READING THE MODEL (it is read-only — never mutate it):
  ctx.entities               EVERY object: entities, value objects, projections AND
                             abstract bases. The `filter` below decides which you get.
  entity.name                the object's name
  pkg_of(entity)             the object's effective package ("" when it has none)
  entity.fields()            all fields, INCLUDING those inherited through `extends`
  field.sub_type             "string" | "long" | "enum" | "object" | ... (`metaobjects types field`)
  is_required(field)         whether the field is required (resolved; inherited too)
  enum_values(field)         a field.enum's members
  object_ref_target(field)   the object a field.object points at (package-aware)
  primary_key_fields(entity) the primary-key field names

THE ONE RULE (ADR-0039): always read through the resolving accessors above. The own*()
forms (own_fields, own_attr) and a raw isArray flag skip everything an object or field
inherits through `extends` — the output compiles and is silently wrong.

ROUTE-SHAPED OUTPUT: `metaobjects.codegen.route_surface.route_surface(entity, prefix)`
gives the REST collection path, item path, id field and verbs an entity is served at —
use it instead of reaching into the router generator for a custom route-shaped output.
"""
'''

_IMPORTS = '''from __future__ import annotations

import json

import metaobjects.core_types  # noqa: F401  — side-effect: registers attr classes

from metaobjects.codegen.generator import (
    EmittedFile,
    GenContext,
    Generator,
    {helper},
)
from metaobjects.codegen.model_walk import enum_values, is_required
from metaobjects.codegen.value_objects import object_ref_target, pkg_of
from metaobjects.meta.core.object.meta_object import MetaObject
'''

_DESCRIBE = '''

def describe_field(field: object) -> dict[str, object]:
    """One field, described. Replace this with whatever your output needs per field."""
    out: dict[str, object] = {
        "name": field.name,
        "type": field.sub_type,
        "required": is_required(field),
    }
    values = enum_values(field)
    if values:
        out["values"] = values
    target = object_ref_target(field)
    if target is not None:
        out["ref"] = target.resolution_key()
    return out


def describe_object(entity: MetaObject) -> dict[str, object]:
    """One object, described. Replace this with whatever your output needs per object."""
    return {
        "name": entity.name,
        "package": pkg_of(entity) or None,
        "fields": [describe_field(f) for f in entity.fields()],
    }
'''

# The scope-specific emit function + the generate() body that wraps it.
_EMIT_BY_SCOPE: dict[str, str] = {
    "entity": '''

def _emit(entity: MetaObject, ctx: GenContext) -> EmittedFile:
    # per_entity: generate() runs once per matched object; return one file (or an array).
    return EmittedFile(
        path=f"{entity.name}.json",
        content=json.dumps(describe_object(entity), indent=2) + "\\n",
    )
''',
    "package": '''

def _emit(pkg: str, entities: list[MetaObject], ctx: GenContext) -> EmittedFile:
    # per_package: generate() runs once per metadata package; one file for that package's
    # objects. `pkg` is "" for the root package (objects that declare none).
    return EmittedFile(
        path=f"{pkg.replace('::', '_') or '_root'}.json",
        content=json.dumps(
            {"package": pkg, "objects": [describe_object(e) for e in entities]}, indent=2
        )
        + "\\n",
    )
''',
    "model": '''

def _emit(entities: list[MetaObject], ctx: GenContext) -> EmittedFile:
    # per_model: generate() runs once with every matched object; one file for the whole model.
    return EmittedFile(
        path="__NAME__.json",
        content=json.dumps(
            {"objects": [describe_object(e) for e in entities]}, indent=2
        )
        + "\\n",
    )
''',
}

_GENERATE_BY_SCOPE: dict[str, str] = {
    "entity": '''    def generate(self, ctx: GenContext) -> list[EmittedFile]:
        return per_entity(_emit)(ctx)
''',
    "package": '''    def generate(self, ctx: GenContext) -> list[EmittedFile]:
        return per_package(_emit)(ctx)
''',
    "model": '''    def generate(self, ctx: GenContext) -> list[EmittedFile]:
        return per_model(_emit)(ctx)
''',
}

_TAIL = '''

def {factory}() -> Generator:
    """Factory `meta gen` calls for the `{token}` config entry. Returns the generator;
    `name` and `generate` are the two attributes the runner reads."""
    return {cls}()
'''


def render_generator_skeleton(name: str, scope: str) -> str:
    """The generator source ``metaobjects generator new`` writes for *name* at *scope*.

    *scope* is one of :data:`SCOPES`; it picks the generator helper (``per_entity`` /
    ``per_package`` / ``per_model``) the skeleton uses, and imports exactly that one.
    """
    if scope not in _HELPER_BY_SCOPE:
        raise ValueError(f"unknown generator scope {scope!r}; expected one of {', '.join(SCOPES)}")
    stem = module_stem(name)
    factory = factory_name_for(name)
    cls = class_name_for(name)
    token = f"codegen.generators.{stem}:{factory}"
    helper = _HELPER_BY_SCOPE[scope]
    # Only the model scope interpolates the generator name; the entity/package templates
    # carry f-string braces ({entity.name}, {pkg...}) that must reach the file verbatim, so
    # they are never passed through .format() (which would read those braces as fields).
    emit = _EMIT_BY_SCOPE[scope]
    if scope == "model":
        emit = emit.replace("__NAME__", name)
    return (
        _HEADER.format(name=name, scope=scope, token=token)
        + _IMPORTS.format(helper=helper)
        + _DESCRIBE
        + emit
        + f'''

class {cls}:
    name = "{name}"

    def filter(self, entity: MetaObject) -> bool:
        # Which objects this generator sees: every concrete one. An abstract base only
        # contributes fields to whatever `extends` it, so it is not emitted for itself.
        # Drop or replace this to change what the generator sees.
        return not entity.is_abstract

'''
        + _GENERATE_BY_SCOPE[scope]
        + _TAIL.format(factory=factory, cls=cls, token=token)
    )