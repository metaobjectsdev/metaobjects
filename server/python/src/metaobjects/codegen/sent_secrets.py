"""What a generated answer leaves out, and the answers no generator may write: the Python twin
of the ``@secret`` half of TypeScript's ``api-surface.ts``.

A route strips the credential fields of the ROW it sends. An object inside that row, and an
operation's ``object.value`` answer, is sent whole, so a ``@secret`` member there, at any depth,
in a list or a map, would be sent. Only a generator that sends the object asks: the model loads,
and every generator that sends nothing still runs.

ADR-0039: every read here resolves (``fields()``, ``get_meta_attr``).
"""
from __future__ import annotations

from collections.abc import Iterable

from metaobjects.codegen.field_names import json_name_of
from metaobjects.codegen.generators.tph_plan import tph_credential_names, tph_plan_for
from metaobjects.meta.core.field import field_constants as fc
from metaobjects.meta.core.field.credential import is_credential_field
from metaobjects.meta.core.field.meta_field import MetaField
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.core.object.object_constants import OBJECT_SUBTYPE_VALUE
from metaobjects.naming_refs import ref_target


class SecretSentError(ValueError):
    """An answer that would carry a ``@secret`` member the routes cannot leave out. Raised at
    generation, naming the object, the member and the way out."""


def sent_objects(obj: MetaObject, object_index: dict[str, MetaObject]) -> list[MetaObject]:
    """The objects whose rows an answer of *obj* carries: a TPH base answers its subtypes' too."""
    plan = tph_plan_for(obj, object_index)
    return [obj] if plan is None else [obj, *(st.entity for st in plan.subtypes)]


def hidden_names(objects: Iterable[MetaObject]) -> list[str]:
    """The credential fields of *objects*, which no generated response carries (wire JSON names).
    ``@formExclude`` alone does not hide a field."""
    return list(dict.fromkeys(json_name_of(f) for o in objects for f in o.fields() if is_credential_field(f)))


def output_hidden_names(output: MetaObject, object_index: dict[str, MetaObject]) -> list[str]:
    """The fields left out of an operation's *output*: none of a value object's (it is sent
    whole), else the ones its own CRUD routes leave out, whichever subtype declares them."""
    if output.sub_type == OBJECT_SUBTYPE_VALUE:
        return []
    names = hidden_names(sent_objects(output, object_index))
    cred_logical = tph_credential_names(output, object_index)
    extra = sorted({json_name_of(f) for f in output.fields() if f.name in cred_logical} - set(names))
    return names + extra


def refuse_sent_secrets(subject: str, objects: Iterable[MetaObject]) -> None:
    """Refuse an answer of *objects* that would carry a ``@secret`` member the route sends."""
    objects = list(objects)
    stripped = {f.name for o in objects for f in o.fields() if is_credential_field(f)}
    for obj in objects:
        whole = obj.sub_type == OBJECT_SUBTYPE_VALUE
        fields = [f for f in obj.fields() if whole or f.name not in stripped]
        # A row is not marked seen: the same entity held inside it is sent whole, so it is still judged.
        seen = {obj.resolution_key()} if whole else set()
        _refuse_members(subject, obj, fields, obj.name, whole, seen)


def _refuse_members(
    subject: str, owner: MetaObject, fields: list[MetaField], path: str, whole: bool, seen: set[str]
) -> None:
    for f in fields:
        if whole and f.get_meta_attr(fc.FIELD_ATTR_SECRET) is True:
            raise SecretSentError(
                f'{subject} would send the @secret member "{f.name}" of "{owner.name}" ({path}.{f.name}): '
                "an object inside an answer, or a value object, is sent whole. Move the secret to the entity, "
                "as a field of its own, where the generated routes leave it out."
            )
        if f.sub_type not in (fc.FIELD_SUBTYPE_OBJECT, fc.FIELD_SUBTYPE_MAP):
            continue
        target = ref_target(f, fc.FIELD_ATTR_OBJECT_REF)
        if not isinstance(target, MetaObject) or target.resolution_key() in seen:
            continue
        seen.add(target.resolution_key())
        _refuse_members(subject, target, list(target.fields()), f"{path}.{f.name}", True, seen)
