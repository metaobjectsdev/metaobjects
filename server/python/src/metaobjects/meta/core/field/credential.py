"""Credential fields (#484): a field carrying ``@secret: true`` or declaring/inheriting a ``view.password`` child."""
from __future__ import annotations

from typing import TYPE_CHECKING

from .field_constants import FIELD_ATTR_SECRET
from ..object.object_constants import OBJECT_SUBTYPE_VALUE
from ...presentation.view.view_constants import VIEW_SUBTYPE_PASSWORD
from ....model_rules import MODEL_RULE_SEVERITY_WARN, ModelRuleContext, ModelRuleFinding
from ....shared.base_types import TYPE_FIELD, TYPE_OBJECT, TYPE_VIEW

if TYPE_CHECKING:
    from ...meta_data import MetaData
    from .meta_field import MetaField

#: A field declares ``view.password`` without ``@secret: true``.
WARN_CREDENTIAL_BY_VIEW = "WARN_CREDENTIAL_BY_VIEW"

#: The rule id registered under ``metaobjects-core-types``.
CREDENTIAL_BY_VIEW_RULE_ID = "credential-by-view"


def is_secret_field(field: "MetaData") -> bool:
    """True iff *field* carries an effective ``@secret: true`` (ADR-0039: resolving)."""
    return field.get_meta_attr(FIELD_ATTR_SECRET) is True


def is_credential_field(field: "MetaField") -> bool:
    """True iff *field* carries ``@secret: true`` or declares/inherits a ``view.password`` child.
    RESOLVING reads (ADR-0039), so an inherited ``@secret`` or ``view.password`` counts."""
    return is_secret_field(field) or any(
        c.type == TYPE_VIEW and c.sub_type == VIEW_SUBTYPE_PASSWORD for c in field.children()
    )


def _owns_password_view(field: "MetaData") -> bool:
    # ADR-0039 sanctioned own: report the declaration once, on the field that declares
    # view.password, rather than repeating it on every extending field or subtype.
    return any(
        c.type == TYPE_VIEW and c.sub_type == VIEW_SUBTYPE_PASSWORD for c in field.own_children()
    )


def _check_field(field: "MetaData", out: list[ModelRuleFinding]) -> None:
    if not _owns_password_view(field):
        return
    # ADR-0039: resolving — @secret: true inherited via extends satisfies the check.
    if field.get_meta_attr(FIELD_ATTR_SECRET) is True:
        return
    out.append(
        ModelRuleFinding(
            severity=MODEL_RULE_SEVERITY_WARN,
            code=WARN_CREDENTIAL_BY_VIEW,
            node=field,
            message=(
                f'field "{field.name}" uses view.password without @secret: true. '
                "Marking a credential through a UI view is deprecated and will stop hiding "
                "the field at the next major; add @secret: true (or run `meta upgrade --apply`)."
            ),
        )
    )


def _check_value_object_member(field: "MetaData", owner: "MetaData", out: list[ModelRuleFinding]) -> None:
    """A value object goes into an answer whole, so ``view.password`` hides nothing there."""
    # ADR-0039: is_credential_field resolves, and so does this @secret read.
    if field.get_meta_attr(FIELD_ATTR_SECRET) is True or not is_credential_field(field):  # type: ignore[arg-type]
        return
    out.append(
        ModelRuleFinding(
            severity=MODEL_RULE_SEVERITY_WARN,
            code=WARN_CREDENTIAL_BY_VIEW,
            node=field,
            message=(
                f'field "{field.name}" of value object "{owner.name}" uses view.password, but its value IS sent: '
                "a value object goes into an answer whole, and view.password only masks the form input. "
                "Move the secret to the entity, as a field of its own, and mark it @secret: true."
            ),
        )
    )


class _CredentialByViewRule:
    """Core model rule: advises when a field declares ``view.password`` without ``@secret: true``."""

    id = CREDENTIAL_BY_VIEW_RULE_ID

    def check(self, root: "MetaData", context: ModelRuleContext) -> list[ModelRuleFinding]:  # noqa: ARG002
        from ..systems.systems_rules import is_own_top_level

        out: list[ModelRuleFinding] = []
        # ADR-0039 sanctioned own: the root has no super chain, and an object's own children are
        # its declared fields (so an inherited field is reported once on its declaring base).
        for top in root.own_children():
            if not is_own_top_level(root, top):
                continue
            if top.type == TYPE_FIELD:
                _check_field(top, out)
            elif top.type == TYPE_OBJECT:
                for child in top.own_children():
                    if child.type != TYPE_FIELD:
                        continue
                    if top.sub_type == OBJECT_SUBTYPE_VALUE:
                        _check_value_object_member(child, top, out)
                    else:
                        _check_field(child, out)
        return out


CREDENTIAL_BY_VIEW_RULE = _CredentialByViewRule()
