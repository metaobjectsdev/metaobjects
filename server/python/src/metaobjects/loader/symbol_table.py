"""The symbol table every reference check resolves against -- built once per load (the
binder analogue). Two lookups:

``resolve(type, ref, pkg)``
    A top-level node of one type, by ADR-0059 R2 form.
``lookup(referrer, value, facet, pkg)``
    The reference facet's lookup (``spec/metamodel-definitions.md``, "How a reference is
    looked up"): the final segment is typed by the facet, a dotted value walks
    ``System.child`` (or ``pkg::System.child``) through children by name, and a bare value
    is looked for in the referrer's own containers, nearest first, before the top level.
    When the typed lookup finds nothing, an untyped one along the same order tells a value
    that names the wrong kind of node from one that names nothing.

Mirrors TS ``loader/symbol-table.ts``.
"""
from __future__ import annotations

from typing import Optional

from ..meta.meta_data import MetaData
from ..naming_refs import CHILD_REF_SEP, RefOverDropError, owner_candidate_keys, split_child_tail
from ..shared.base_types import TYPE_OBJECT
from ..shared.separators import PACKAGE_SEP
from ..validation_types import ReferenceFacet, ReferenceMatch, reference_target_types


class _Ambiguous:
    """Nodes of two or more of a facet's listed types sharing one name at one step."""

    def __init__(self, nodes: list[MetaData]) -> None:
        self.nodes = tuple(nodes)


class SymbolTable:
    """Top-level nodes indexed per type and per key, plus a lazily built child index."""

    def __init__(self, root: MetaData) -> None:
        self._root = root
        # Top-level nodes per type, keyed by resolution key. Indexed PER TYPE so a reference
        # can target a non-``object`` node kind and so a template and an object sharing
        # ``pkg::Name`` never collide.
        self._by_type: dict[str, dict[str, MetaData]] = {}
        # Every top-level node by resolution key, of any type: the owner of a dotted path
        # matches by name of any type, and two of different types under one key are ambiguous.
        self._by_key: dict[str, list[MetaData]] = {}
        # Per-node child index (by id), built the first time a lookup steps into the node.
        self._child_indexes: dict[int, dict[str, list[MetaData]]] = {}

    @classmethod
    def build(cls, root: MetaData) -> "SymbolTable":
        t = cls(root)
        # ADR-0039: the root has no super; children() == own_children(), resolving is the default.
        for child in root.children():
            # ADR-0042: key by the canonical resolution key ONLY (the FQN, or the bare name
            # for a root-level/empty-package node) -- NO bare-name fallback, so a bare ref
            # never binds a same-named node in another package.
            key = child.resolution_key()
            t._by_type.setdefault(child.type, {})[key] = child
            t._by_key.setdefault(key, []).append(child)
        return t

    def resolve(self, type_: str, reference: str, referrer_pkg: str) -> Optional[MetaData]:
        """ADR-0059 R2 resolution within the *type_* bucket: ``::Rest`` root-absolute,
        ``..::Rest`` parent-relative, ``pkg::Name`` exact, bare ``Name`` in the referrer's
        own package then root-level. Exact keys only. An over-dropping ``..::`` resolves to
        nothing here; the walk reports it as ERR_BAD_ATTR_VALUE."""
        bucket = self._by_type.get(type_)
        if bucket is None:
            return None
        try:
            keys = owner_candidate_keys(reference, referrer_pkg)
        except RefOverDropError:
            return None
        for key in keys:
            hit = bucket.get(key)
            if hit is not None:
                return hit
        return None

    def resolve_object(self, reference: str, referrer_pkg: str) -> Optional[MetaData]:
        """The common case -- an ``object``-target reference."""
        return self.resolve(TYPE_OBJECT, reference, referrer_pkg)

    def lookup(
        self, referrer: MetaData, value: str, facet: ReferenceFacet, referrer_pkg: str
    ) -> ReferenceMatch:
        """Look up one reference value under *facet*. *referrer* is the node that declares
        the attribute; *referrer_pkg* its R3 package."""
        # A `fieldPath` value is `Target.field`: only the top-level `Target` is resolved.
        reference = split_child_tail(value)[0] if facet.field_path else value
        try:
            owner_candidate_keys(split_child_tail(reference)[0], referrer_pkg)
        except RefOverDropError:
            return ReferenceMatch(over_drop=True)
        # A `fieldPath` target is top-level: the referrer's containers are not searched.
        from_ = None if facet.field_path else referrer
        found = self._find(from_, reference, reference_target_types(facet), referrer_pkg)
        if isinstance(found, _Ambiguous):
            return ReferenceMatch(ambiguous=found.nodes)
        if found is not None:
            return ReferenceMatch(path=found)
        # Rule 6: the untyped lookup, along the same order, only picks the error code.
        wrong_kind = self._find(from_, reference, None, referrer_pkg)
        if wrong_kind is None or isinstance(wrong_kind, _Ambiguous):
            return ReferenceMatch()
        return ReferenceMatch(wrong_kind=wrong_kind[-1])

    def _find(
        self,
        referrer: Optional[MetaData],
        reference: str,
        types: Optional[tuple[str, ...]],
        referrer_pkg: str,
    ) -> "Optional[tuple[MetaData, ...] | _Ambiguous]":
        """The path, top-level owner first, to the node *reference* names whose final
        segment is of one of *types* (any type when None), or the nodes of two or more of
        *types* sharing the name at the step that finds it. With no *referrer*, no
        container is searched."""
        owner, tail = split_child_tail(reference)
        if tail == "":
            # Rule 4: a bare value is looked for among the children of each container of the
            # referrer, nearest first, up to and including its top-level node.
            if referrer is not None and PACKAGE_SEP not in owner:
                c = referrer.parent
                while c is not None and c is not self._root:
                    hit = self._child_named(c, owner, types)
                    if isinstance(hit, _Ambiguous):
                        return hit
                    if hit is not None:
                        return (*self._containers_to(c), hit)
                    c = c.parent
            if types is None:
                named = self._top_level_named(owner, referrer_pkg)
                return (named[0],) if named else None
            return self._resolve_typed(types, owner, referrer_pkg)
        # Rule 3: `Owner.child[.grand]` -- the owner by its form, then each segment by name.
        segments = tail[len(CHILD_REF_SEP):].split(CHILD_REF_SEP)
        if any(p == "" for p in segments):
            return None
        owners = self._top_level_named(owner, referrer_pkg)
        if len(owners) != 1:
            return None
        walked: list[MetaData] = [owners[0]]
        # Rule 2: an intermediate segment matches a child by name, of any type; two children
        # sharing the name make the step ambiguous.
        for seg in segments[:-1]:
            named = self._child_index(walked[-1]).get(seg, [])
            if len(named) != 1:
                return None
            walked.append(named[0])
        # Rule 1: the final segment is typed.
        last = self._child_named(walked[-1], segments[-1], types)
        if last is None or isinstance(last, _Ambiguous):
            return last
        walked.append(last)
        return tuple(walked)

    def _resolve_typed(
        self, types: tuple[str, ...], reference: str, referrer_pkg: str
    ) -> "Optional[tuple[MetaData, ...] | _Ambiguous]":
        """A top-level node of one of *types* by ADR-0059 R2 form: the first candidate key
        that holds any, ambiguous when it holds nodes of two of them."""
        if len(types) == 1:
            hit = self.resolve(types[0], reference, referrer_pkg)
            return (hit,) if hit is not None else None
        try:
            keys = owner_candidate_keys(reference, referrer_pkg)
        except RefOverDropError:
            return None
        for key in keys:
            hits = [h for t in types if (h := self._by_type.get(t, {}).get(key)) is not None]
            if len(hits) == 1:
                return (hits[0],)
            if len(hits) > 1:
                return _Ambiguous(hits)
        return None

    def _containers_to(self, container: MetaData) -> list[MetaData]:
        """The physical containers from the top-level node down to *container*, inclusive."""
        out: list[MetaData] = []
        c: Optional[MetaData] = container
        while c is not None and c is not self._root:
            out.insert(0, c)
            c = c.parent
        return out

    def _top_level_named(self, owner: str, referrer_pkg: str) -> list[MetaData]:
        """The top-level nodes of any type under the first key, by ADR-0059 R2 form, that has any."""
        try:
            keys = owner_candidate_keys(owner, referrer_pkg)
        except RefOverDropError:
            return []
        for key in keys:
            hits = self._by_key.get(key)
            if hits is not None:
                return hits
        return []

    def _child_named(
        self, parent: MetaData, name: str, types: Optional[tuple[str, ...]]
    ) -> "Optional[MetaData | _Ambiguous]":
        """The first child of *parent* named *name*, of one of *types* when given, or the
        children of two or more of *types* sharing the name."""
        named = self._child_index(parent).get(name)
        if not named:
            return None
        if types is None:
            return named[0]
        # Names are unique per type within one parent, so each listed type has at most one.
        hits = [h for t in types if (h := next((c for c in named if c.type == t), None)) is not None]
        if not hits:
            return None
        return hits[0] if len(hits) == 1 else _Ambiguous(hits)

    def _child_index(self, parent: MetaData) -> dict[str, list[MetaData]]:
        index = self._child_indexes.get(id(parent))
        if index is None:
            index = {}
            # ADR-0039: resolving -- a child inherited through `extends` is addressable too.
            for child in parent.children():
                index.setdefault(child.name, []).append(child)
            self._child_indexes[id(parent)] = index
        return index
