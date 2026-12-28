"""The project ``timers`` setting in ``.metaobjects/config.json``; absent or false is off."""
from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from metaobjects.meta.meta_data import MetaData

TIMERS_KEY = "timers"
TIMERS_KEY_GENERATE = "generate"


@dataclass(frozen=True)
class TimersSettings:
    generate: bool = False


DEFAULT_TIMERS_SETTINGS = TimersSettings()


def timers_of(node: "MetaData") -> TimersSettings:
    """The :class:`TimersSettings` in force for *node*: the loaded root's, or off."""
    cur = node
    while cur.parent is not None:
        cur = cur.parent
    timers = getattr(cur, "timers", None)
    return timers if isinstance(timers, TimersSettings) else DEFAULT_TIMERS_SETTINGS
