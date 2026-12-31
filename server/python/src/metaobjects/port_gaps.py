"""What ``metaobjects`` says to a user who asks for a feature that Python does not have (ADR-0078).

Every text is in ``port_gaps.json``, which is written from the capability list.
"""
from __future__ import annotations

import json
from collections.abc import Callable, Iterable
from functools import cache
from importlib.resources import files
from pathlib import Path
from typing import Any

from metaobjects.meta.meta_data import MetaData


@cache
def _texts() -> dict[str, Any]:
    text = files("metaobjects").joinpath("port_gaps.json").read_text(encoding="utf-8")
    loaded: dict[str, Any] = json.loads(text)
    return loaded


def generator(name: str) -> str | None:
    """The message about a generator only another language ships, else ``None``."""
    return _texts()["generators"].get(name)


def command(name: str) -> str | None:
    """The message about a command only another language's tool has, else ``None``."""
    return _texts()["commands"].get(name)


def generator_or(names: Iterable[str], otherwise: str) -> str:
    """The first message about one of *names*, else *otherwise*."""
    return next((m for m in map(generator, names) if m is not None), otherwise)


def stop(setting: str, generators: Iterable[str]) -> str:
    """The error for a setting under which *generators* must not run."""
    return f"{_texts()['stops'][setting]} Stopped: {', '.join(generators)}."


def setting_warnings(project_root: Path) -> list[str]:
    """One warning for each setting of the project that asks for something Python does not do."""
    path = project_root / ".metaobjects" / "config.json"
    if not path.is_file():
        return []
    config = json.loads(path.read_text(encoding="utf-8-sig"))
    return [text for key, text in _texts()["settings"].items() if _is_set(config, key.split("."))]


def _is_set(at: object, keys: list[str]) -> bool:
    for key in keys:
        if not isinstance(at, dict) or key not in at:
            return False
        at = at[key]
    return at not in (None, False, "", "off", [], {})


def word_warnings(root: MetaData, select: Callable[[str], bool]) -> list[str]:
    """One warning for each feature the model asks for and Python does not have."""
    objects = [c for c in root.children() if c.type == "object" and select(c.resolution_key())]
    warnings = []
    for word in _texts()["words"]:
        users = [
            o.name for o in objects
            if any(_matches(child, match) for child in o.children() for match in word["match"])
        ]
        if users:
            more = f" and {len(users) - 1} more" if len(users) > 1 else ""
            warnings.append(word["message"].replace("{object}", f"{users[0]}{more}"))
    return warnings


def _matches(node: MetaData, match: dict[str, str]) -> bool:
    return (
        node.type == match["type"]
        and match.get("subType", node.sub_type) == node.sub_type
        and ("attr" not in match or (
            node.get_meta_attr(match["attr"]) == match["value"] if "value" in match
            else node.get_meta_attr(match["attr"]) is not None
        ))
        and ("without" not in match or node.get_meta_attr(match["without"]) is None)
    )
