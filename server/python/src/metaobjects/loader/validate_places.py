"""Load-time validation for places (``place.page``) and ``@opens`` (``ERR_PLACE_UNRESOLVED``).

Mirrors TypeScript ``presentation/screens/places.ts`` (``validatePlaces``).
"""
from __future__ import annotations

from ..errors import ErrorCode, MetaError
from ..meta.core.api.api_constants import OPERATION_SUBTYPE_COMMAND
from ..meta.core.transition.transition_constants import TRANSITION_SUBTYPE_ACTION
from ..meta.meta_data import MetaData
from ..meta.presentation.screens.places import (
    build_place_index,
    format_unresolved_message,
    is_place_page,
    resolve_opens_target,
    string_array_attr,
)
from ..meta.presentation.screens.screens_constants import PLACE_ATTR_OPENS
from ..meta.presentation.view.view_constants import VIEW_SUBTYPE_HOTLINK
from ..shared.base_types import (
    TYPE_API,
    TYPE_FIELD,
    TYPE_OBJECT,
    TYPE_OPERATION,
    TYPE_TRANSITION,
    TYPE_VIEW,
)


def validate_places(root: MetaData, errors: list[MetaError]) -> None:
    """Validate all ``place.page``, ``view.hotlink``, ``operation.command`` and ``transition.action`` ``@opens``."""
    index = build_place_index(root)

    def _check_place(place: MetaData) -> None:
        carrier = f'place "{place.name}"'
        for target in string_array_attr(place, PLACE_ATTR_OPENS):
            res = resolve_opens_target(index, target, place, None)
            if res.status not in ("ok", "ok-abstract-template"):
                errors.append(
                    MetaError(
                        format_unresolved_message(carrier, target, res),
                        ErrorCode.ERR_PLACE_UNRESOLVED,
                        envelope=place.source,
                    )
                )
        for child in place.own_children():
            if is_place_page(child):
                _check_place(child)

    top_level = root.own_children()

    # 1. Written places (top-level and nested steps).
    for child in top_level:
        if is_place_page(child):
            _check_place(child)

    # 2. Objects' own fields -> view.hotlink @opens and transition.action @opens.
    for obj in top_level:
        if obj.type != TYPE_OBJECT:
            continue
        for field in obj.own_children():
            if field.type != TYPE_FIELD:
                continue
            for child in field.own_children():
                if child.type == TYPE_VIEW and child.sub_type == VIEW_SUBTYPE_HOTLINK:
                    target = child.get_meta_attr(PLACE_ATTR_OPENS)
                    if isinstance(target, str):
                        res = resolve_opens_target(index, target, child, obj)
                        if res.status not in ("ok", "ok-abstract-template"):
                            errors.append(
                                MetaError(
                                    format_unresolved_message(
                                        f'view "{field.name}.{child.name}" on "{obj.name}"',
                                        target,
                                        res,
                                    ),
                                    ErrorCode.ERR_PLACE_UNRESOLVED,
                                    envelope=child.source,
                                )
                            )
                elif child.type == TYPE_TRANSITION and child.sub_type == TRANSITION_SUBTYPE_ACTION:
                    target = child.get_meta_attr(PLACE_ATTR_OPENS)
                    if isinstance(target, str):
                        res = resolve_opens_target(index, target, child, None)
                        if res.status not in ("ok", "ok-abstract-template"):
                            errors.append(
                                MetaError(
                                    format_unresolved_message(
                                        f'transition "{child.name}" on "{obj.name}.{field.name}"',
                                        target,
                                        res,
                                    ),
                                    ErrorCode.ERR_PLACE_UNRESOLVED,
                                    envelope=child.source,
                                )
                            )

    # 3. Top-level fields -> view.hotlink @opens.
    for field in top_level:
        if field.type != TYPE_FIELD:
            continue
        for child in field.own_children():
            if child.type == TYPE_VIEW and child.sub_type == VIEW_SUBTYPE_HOTLINK:
                target = child.get_meta_attr(PLACE_ATTR_OPENS)
                if isinstance(target, str):
                    res = resolve_opens_target(index, target, child, None)
                    if res.status not in ("ok", "ok-abstract-template"):
                        errors.append(
                            MetaError(
                                format_unresolved_message(
                                    f'view "{field.name}.{child.name}"',
                                    target,
                                    res,
                                ),
                                ErrorCode.ERR_PLACE_UNRESOLVED,
                                envelope=child.source,
                            )
                        )

    # 4. APIs -> operation.command @opens.
    for api in top_level:
        if api.type != TYPE_API:
            continue
        for op in api.own_children():
            if op.type != TYPE_OPERATION or op.sub_type != OPERATION_SUBTYPE_COMMAND:
                continue
            target = op.get_meta_attr(PLACE_ATTR_OPENS)
            if isinstance(target, str):
                res = resolve_opens_target(index, target, op, None)
                if res.status not in ("ok", "ok-abstract-template"):
                    errors.append(
                        MetaError(
                            format_unresolved_message(
                                f'operation "{op.name}" on "{api.name}"',
                                target,
                                res,
                            ),
                            ErrorCode.ERR_PLACE_UNRESOLVED,
                            envelope=op.source,
                        )
                    )
