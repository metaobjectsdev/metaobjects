"""List the public surface of the installed ``metaobjects`` Python package.

Every module under ``metaobjects`` whose dotted path has no ``_``-prefixed segment is imported, and
its public names listed: ``__all__`` when the module declares it, otherwise the names ``dir()``
returns that do not start with ``_`` and are not borrowed from outside the package (a class or
function defined in another distribution, a module object, a ``typing`` construct). A package's
``__init__`` lists what it re-exports from elsewhere in ``metaobjects``; a plain module lists only
what its own source defines at top level, so a helper it happens to import is not counted twice.

    python -I scripts/export-surface/list_python.py

Prints JSON ``{"entries": {"<module>": [names]}, "unimportable": {"<module>": "<error>"}}``.
Used by scripts/check-export-surface.mjs.
"""

from __future__ import annotations

import ast
import importlib
import json
import pkgutil
import sys
import types
import warnings

ROOT = "metaobjects"
_BORROWED_MODULES = ("typing", "typing_extensions", "__future__", "abc", "collections.abc")


def _defined_here(module: types.ModuleType) -> set[str] | None:
    """The names a module's own source binds at top level (``def``, ``class``, assignment), or
    ``None`` when its source cannot be read."""
    path = getattr(module, "__file__", None)
    if not path or not path.endswith(".py"):
        return None
    try:
        with open(path, encoding="utf-8") as fh:
            tree = ast.parse(fh.read())
    except (OSError, SyntaxError):
        return None
    bound: set[str] = set()
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            bound.add(node.name)
        elif isinstance(node, ast.Assign):
            for target in node.targets:
                bound.update(n.id for n in ast.walk(target) if isinstance(n, ast.Name))
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            bound.add(node.target.id)
    return bound


def _public(module: types.ModuleType) -> list[str]:
    """``__all__`` when declared. Otherwise a package (``__init__``) lists every public name it
    holds that belongs to ``metaobjects`` (its re-exports are deliberate), and a plain module lists
    only what its own source defines: a name it merely imports from a sibling is not its surface."""
    declared = getattr(module, "__all__", None)
    if declared is not None:
        return sorted(str(n) for n in declared)
    is_package = hasattr(module, "__path__")
    own = None if is_package else _defined_here(module)
    names = []
    for name in dir(module):
        if name.startswith("_"):
            continue
        if own is not None and name not in own:
            continue
        value = getattr(module, name)
        if isinstance(value, types.ModuleType):
            continue
        owner = getattr(value, "__module__", None) if (callable(value) or isinstance(value, type)) else None
        if owner is not None and not str(owner).startswith(ROOT):
            continue
        if type(value).__module__ in _BORROWED_MODULES:
            continue
        names.append(name)
    return sorted(names)


def main() -> int:
    warnings.simplefilter("ignore")
    root = importlib.import_module(ROOT)
    entries: dict[str, list[str]] = {ROOT: _public(root)}
    unimportable: dict[str, str] = {}
    modules = [m.name for m in pkgutil.walk_packages(root.__path__, ROOT + ".", onerror=lambda _n: None)]
    for name in sorted(modules):
        if any(part.startswith("_") for part in name.split(".")[1:]):
            continue
        try:
            entries[name] = _public(importlib.import_module(name))
        except BaseException as err:  # an optional dependency is absent, or the module runs a CLI
            unimportable[name] = f"{type(err).__name__}: {str(err).splitlines()[0] if str(err) else ''}"
    json.dump({"entries": entries, "unimportable": unimportable}, sys.stdout, indent=2, sort_keys=True)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
