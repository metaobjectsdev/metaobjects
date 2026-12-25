"""Which of a field's two defaults applies, and is it a value or a SQL expression?

``@default`` is a plain value. ``@dbDefault`` is a SQL expression the database works out. The
one overlap is the list below: before ``@dbDefault`` existed, ``@default`` carried these
spellings, and models written that way keep working. The list is matched whole and is the same
in every port (``fixtures/default-expression-conformance/expected.json``). Nothing else is read
as SQL, so ``Untitled()`` is text. Mirrors TypeScript's ``default-expression.ts``.
"""
from __future__ import annotations

from typing import Iterable

from ....model_rules import MODEL_RULE_SEVERITY_WARN, ModelRuleContext, ModelRuleFinding
from ....shared.base_types import TYPE_FIELD
from ...core.field.field_constants import FIELD_ATTR_DEFAULT, FIELD_SUBTYPE_ENUM
from ...meta_data import MetaData
from .db_constants import FIELD_ATTR_DB_DEFAULT

#: The ``@default`` spellings still read as a database expression, lower-cased. Closed: a new
#: expression is written as ``@dbDefault``.
DATABASE_DEFAULT_SPELLINGS = (
    "now",
    "now()",
    "current_timestamp",
    "current_date",
    "current_time",
    "gen_random_uuid()",
)

#: A ``@default`` holds one of the old database-expression spellings.
WARN_DEFAULT_IS_EXPRESSION = "WARN_DEFAULT_IS_EXPRESSION"

#: The rule id registered under ``metaobjects-db``.
DEFAULT_IS_EXPRESSION_RULE_ID = "default-is-expression"


def database_default_spelling(value: object) -> str | None:
    """The SQL a listed ``@default`` spelling stands for, or None when the value is plain. Bare
    ``now`` is not SQL, so it reads as ``now()``; every other spelling is kept as written."""
    if not isinstance(value, str) or value.lower() not in DATABASE_DEFAULT_SPELLINGS:
        return None
    return "now()" if value.lower() == "now" else value


def database_default_expression(field: MetaData) -> str | None:
    """The SQL expression the database fills this field with, or None when it has none."""
    # ADR-0039: resolving — both attributes are inherited through extends.
    declared = field.get_meta_attr(FIELD_ATTR_DB_DEFAULT)
    if isinstance(declared, str):
        return declared
    # An enum's @default names a member, so a member called `now` is a value.
    if field.sub_type == FIELD_SUBTYPE_ENUM:
        return None
    return database_default_spelling(field.get_meta_attr(FIELD_ATTR_DEFAULT))


def plain_default(field: MetaData) -> object:
    """The field's ``@default`` when it is a plain value; None when the database fills it."""
    return field.get_meta_attr(FIELD_ATTR_DEFAULT) if database_default_expression(field) is None else None


def has_starting_value(field: MetaData) -> bool:
    """True when either attribute gives the field a starting value, so a create may omit it."""
    return (
        field.get_meta_attr(FIELD_ATTR_DEFAULT) is not None
        or field.get_meta_attr(FIELD_ATTR_DB_DEFAULT) is not None
    )


class DefaultIsExpressionRule:
    """Advises when @default holds a database expression that belongs in @dbDefault."""

    id = DEFAULT_IS_EXPRESSION_RULE_ID

    def check(self, root: MetaData, context: ModelRuleContext) -> Iterable[ModelRuleFinding]:
        from ...core.systems.systems_rules import is_own_top_level

        # ADR-0039 sanctioned own: the root has no super chain, and an inherited field is
        # reported once, on the base that declares it.
        for top in root.own_children():
            if not is_own_top_level(root, top):
                continue
            if top.type == TYPE_FIELD:
                yield from _check_field(None, top)
            else:
                for child in top.own_children():
                    if child.type == TYPE_FIELD:
                        yield from _check_field(top.name, child)


def _check_field(owner: str | None, field: MetaData) -> Iterable[ModelRuleFinding]:
    if field.sub_type == FIELD_SUBTYPE_ENUM:
        return
    # ADR-0039 sanctioned own: reported once, on the field that declares the value.
    value = field.attr(FIELD_ATTR_DEFAULT)
    expression = database_default_spelling(value)
    if expression is None:
        return
    prefix = "" if owner is None else f"{owner}."
    yield ModelRuleFinding(
        severity=MODEL_RULE_SEVERITY_WARN,
        code=WARN_DEFAULT_IS_EXPRESSION,
        node=field,
        message=(
            f'field "{prefix}{field.name}" sets @default: "{value}", which is read as a database expression. '
            f'@default is for a plain value; write @dbDefault: "{expression}" (or run `meta upgrade --apply`).'
        ),
    )


default_is_expression_rule = DefaultIsExpressionRule()
