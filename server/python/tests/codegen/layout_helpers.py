"""Read generated Python with the writer's line breaks folded back onto one line.

The code writer breaks a bracketed list one item per line when the line does not fit its
width (ADR-0063). A test that asserts what a signature or call SAYS — its name, its
parameters — should not also pin where the writer broke it, so it reads the source
through :func:`one_line` and asserts on the folded text.
"""
from __future__ import annotations

import re

_OPEN = re.compile(r"([(\[{])\n[ \t]+")
_CLOSE = re.compile(r",?\n[ \t]*([)\]}])")
_ITEM = re.compile(r",\n[ \t]+")
_PAREN_IMPORT = re.compile(r"^(from \S+ import )\((.*)\)$", re.MULTILINE)


def one_line(src: str) -> str:
    """Fold every writer-broken bracketed list back onto its opening line, and a broken
    ``from m import (a, b)`` back to ``from m import a, b``."""
    folded = _ITEM.sub(", ", _CLOSE.sub(r"\1", _OPEN.sub(r"\1", src)))
    return _PAREN_IMPORT.sub(r"\1\2", folded)
