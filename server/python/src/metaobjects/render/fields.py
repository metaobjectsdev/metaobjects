"""A template name must be a field of the data. The Jinja path reads every member of the
payload through :func:`read_field`, so the rule is in this one place:

* a mapping offers its keys, a list its indexes and ``length``, and any other container what
  it answers for a subscript;
* a string has no fields;
* an application object also offers its own attributes and what its classes declare:
  properties, fields and methods;
* what the language gives every object, list, number or date is not a field, nor is a name
  that starts with ``_`` on a class, or what the base class of a generated payload model adds.

The Mustache path reads mappings and lists only (``renderer._property``), so it needs none of
this.
"""

from __future__ import annotations

import inspect
import sys
from collections.abc import Mapping
from functools import lru_cache
from typing import Any

#: The answer for a name the value does not have; ``None`` is a value.
ABSENT: Any = object()

#: Libraries whose classes are no application's own: the base of a generated payload model,
#: and the string class ``| safe`` returns.
_LIBRARIES = frozenset({"pydantic", "markupsafe"})


def _is_pydantic_class(cls: type) -> bool:
    return cls.__module__.partition(".")[0] == "pydantic"


def _own_slot(value: Any, name: str) -> Any:
    try:
        return object.__getattribute__(value, name)
    except AttributeError:
        return None


@lru_cache(maxsize=1024)
def _is_application_class(cls: type) -> bool:
    root = cls.__module__.partition(".")[0]
    return root not in sys.stdlib_module_names and root not in _LIBRARIES


def _declares(value: Any, name: str) -> bool:
    """Whether *name* is the object's own attribute or one its application classes declare."""
    if not isinstance(value, type) and name in (_own_slot(value, "__dict__") or ()):
        return True
    if name.startswith("_"):
        return False
    lineage = value.__mro__ if isinstance(value, type) else type(value).__mro__
    if any(name in vars(c) for c in lineage if _is_pydantic_class(c)):
        return False
    classes = [c for c in lineage if _is_application_class(c)]
    if any(name in vars(c) for c in classes):
        return True
    # A class that answers names itself: only a name nothing else defines comes from there.
    return any("__getattr__" in vars(c) for c in classes) and (
        inspect.getattr_static(value, name, ABSENT) is ABSENT
    )


def _attribute(value: Any, name: str) -> Any:
    if any(_is_pydantic_class(c) for c in type(value).__mro__):
        extra = _own_slot(value, "__pydantic_extra__")
        if isinstance(extra, dict) and name in extra:
            return extra[name]
    return getattr(value, name, ABSENT) if _declares(value, name) else ABSENT


def _item(value: Any, key: Any) -> Any:
    try:
        if isinstance(value, Mapping) and key not in value:
            return ABSENT
        return value[key]
    except (AttributeError, TypeError, LookupError):
        return ABSENT


def read_field(value: Any, key: Any, *, item_first: bool) -> Any:
    """The value of ``value.key`` (*item_first* false) or ``value[key]`` (true), or
    :data:`ABSENT` when *key* is no field of *value*."""
    if isinstance(value, str):
        return ABSENT
    if isinstance(value, list) and key == "length":
        return len(value)
    if not isinstance(key, str):
        return _item(value, key)
    first, second = (_item, _attribute) if item_first else (_attribute, _item)
    found = first(value, key)
    return second(value, key) if found is ABSENT else found


__all__ = ["ABSENT", "read_field"]
