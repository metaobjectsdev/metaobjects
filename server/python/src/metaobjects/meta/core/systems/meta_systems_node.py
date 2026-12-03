"""MetaSystemsNode -- the node class behind the systems vocabulary (ADR-0070):
``organization.*``, ``system.*``, ``app.*``, ``build.*``, ``resource.*`` and ``role.*``.
No subtype carries behaviour of its own; attributes are read with the resolving
accessors (ADR-0039)."""
from __future__ import annotations

from ...meta_data import MetaData


class MetaSystemsNode(MetaData):
    """A node of the systems vocabulary."""
