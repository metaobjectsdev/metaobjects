"""ADR-0072 section 6: a project that sets `tenancy` gets no unscoped data access from this port."""
from __future__ import annotations

from collections.abc import Sequence
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from metaobjects.meta.meta_root import MetaRoot

    from .generator import Generator

#: The generators whose output reads or writes rows. The others (models, names, prompts, docs)
#: keep running, because nothing they emit can cross a tenant.
_DATA_ACCESS_GENERATORS = frozenset({
    "router-generator",
    "service",
    "service-routes",
    "report-export",
    "trace-helper",
})


def refuse_data_access(root: MetaRoot, generators: Sequence[Generator]) -> None:
    """Refuse the run when the project sets `tenancy` and names a generator that touches rows."""
    if not root.tenancy_set:
        return
    named = [g.name for g in generators if g.name in _DATA_ACCESS_GENERATORS]
    if named:
        raise ValueError(
            f"`tenancy` is set in .metaobjects/config.json, and the Python port does not scope generated "
            f"data access to a tenant yet, so it refuses to run: {', '.join(named)}. "
            "Generate data access with the TypeScript port, or take these generators out of the run."
        )
