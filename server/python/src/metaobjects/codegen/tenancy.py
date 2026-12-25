"""What this port refuses rather than generate wrongly.

ADR-0072 section 6: unscoped data access in a project that sets `tenancy`. ADR-0074: updates and
deletes in one that lists `appendOnly` objects. ADR-0073: a policy never asked about the row in one
that sets `api.rowCheck: on`.
"""
from __future__ import annotations

from collections.abc import Sequence
from typing import TYPE_CHECKING

from metaobjects.api_settings import ROW_CHECK_ON

if TYPE_CHECKING:
    from metaobjects.meta.meta_root import MetaRoot

    from .generator import Generator

#: The generators whose output reads or writes rows. The others (models, names, prompts, docs)
#: keep running, because nothing they emit reads or writes a row.
_DATA_ACCESS_GENERATORS = frozenset({
    "router-generator",
    "service",
    "service-routes",
    "report-export",
    "trace-helper",
})


def refuse_data_access(root: MetaRoot, generators: Sequence[Generator]) -> None:
    """Refuse the run when the project sets one of them, and names a generator that touches rows."""
    row_check = root.api.row_check == ROW_CHECK_ON
    if not root.tenancy_set and not root.append_only_set and not row_check:
        return
    named = [g.name for g in generators if g.name in _DATA_ACCESS_GENERATORS]
    if named and not root.tenancy_set and not root.append_only_set:
        raise ValueError(
            f"`api.rowCheck` is on in .metaobjects/config.json, and the Python port does not ask the policy "
            f"about the loaded row yet, so it refuses to run: {', '.join(named)}. "
            "Generate data access with the TypeScript port, or take these generators out of the run."
        )
    if named and not root.tenancy_set:
        raise ValueError(
            f"`appendOnly` lists objects in .metaobjects/config.json, and the Python port does not leave the "
            f"update and delete of a listed object out yet, so it refuses to run: {', '.join(named)}. "
            "Generate data access with the TypeScript port, or take these generators out of the run."
        )
    if named:
        raise ValueError(
            f"`tenancy` is set in .metaobjects/config.json, and the Python port does not scope generated "
            f"data access to a tenant yet, so it refuses to run: {', '.join(named)}. "
            "Generate data access with the TypeScript port, or take these generators out of the run."
        )
