"""Abstract node base — Python port of the typed-tree MetaData (ADR-0002)."""
from __future__ import annotations

from typing import Any, Callable, Optional, TypeVar, cast

from ..attr_class_map import attr_class_for
from ..shared.base_types import SUBTYPE_BASE, TYPE_ATTR
from ..shared.separators import PACKAGE_SEP
from ..shared.structural import KEY_IS_ARRAY
from ..source import CodeSource, ErrorSource

T = TypeVar("T")


class _ChildList(list["MetaData"]):
    """A node's child list. Every mutation other than an append tells the owner, so the
    top-level index (``top_level_index.py``) knows its keys may be stale; an append is
    detected by the length instead, which keeps an add-then-lookup loop linear."""

    __slots__ = ("_owner",)

    def __init__(self, owner: "MetaData") -> None:
        super().__init__()
        self._owner = owner

    def _changed(self) -> None:
        self._owner._structure_epoch += 1

    def remove(self, value: "MetaData") -> None:
        super().remove(value)
        self._changed()

    def pop(self, index: int = -1) -> "MetaData":
        value = super().pop(index)
        self._changed()
        return value

    def insert(self, index: int, value: "MetaData") -> None:
        super().insert(index, value)
        self._changed()

    def clear(self) -> None:
        super().clear()
        self._changed()

    def sort(self, *args: Any, **kwargs: Any) -> None:
        super().sort(*args, **kwargs)
        self._changed()

    def reverse(self) -> None:
        super().reverse()
        self._changed()

    def __setitem__(self, key: Any, value: Any) -> None:
        super().__setitem__(key, value)
        self._changed()

    def __delitem__(self, key: Any) -> None:
        super().__delitem__(key)
        self._changed()

    def __iadd__(self, other: Any) -> "_ChildList":
        # An append: the length tells the index; no epoch bump needed.
        return cast("_ChildList", super().__iadd__(other))

    def __imul__(self, n: Any) -> "_ChildList":
        result = cast("_ChildList", super().__imul__(n))
        self._changed()
        return result


class MetaData:
    def __init__(self, type_: str, sub_type: str, name: str) -> None:
        # Bumped by every change to this node's child list other than an append, and by any
        # change to a package that feeds a child's resolution key. The top-level index
        # (``top_level_index.py``) is valid only for the epoch it was built at; any NEW way to
        # change the child list or a child's key MUST bump it.
        self._structure_epoch = 0
        self._parent: Optional[MetaData] = None
        self._package: Optional[str] = None
        self._file_default_package: Optional[str] = None
        # The top-level indexes built over this node's children, by view id.
        self._top_level_indexes: Optional[dict[str, Any]] = None
        self._child_list: _ChildList = _ChildList(self)
        self.type = type_
        self.sub_type = sub_type
        self.name = name
        # The package declared by this node or its nearest enclosing node in the SAME
        # document, captured at parse time (None for a node built in code). Unlike the
        # parse context, an ``overlay: true`` node's explicit package counts, so the
        # children it contributes keep it after the merge (requirement package, MINOR 4).
        self.scope_package: Optional[str] = None
        # ADR-0059 R5 -- ``super_ref`` is canonical after the loader's
        # ``resolve_references`` pass; the ``extends`` value as authored is kept here
        # (set only when the pass rewrote it) for ``meta fmt``.
        self.super_ref: Optional[str] = None
        self.authored_super_ref: Optional[str] = None
        self.super_data: Optional[MetaData] = None
        self.is_abstract = False
        self.is_overlay = False
        # Set on a node an `overlay: true` declaration MERGED INTO (never on the
        # overlay, which is discarded once applied). The loader's own record that the
        # flag was honoured — read by the FR-043 library guard to tell an intentional
        # amendment from a copy that landed in the same package, a distinction no
        # comparison of the merged trees could make. Mirrors TS `MetaData.isMerge`.
        self.is_merge = False
        self.is_array = False
        self._attr_nodes: dict[str, MetaData] = {}  # name -> MetaAttr instance
        self._cache: dict[str, object] = {}
        self._frozen = False
        # FR5a / ADR-0009 — provenance envelope. Always populated; defaults
        # to CodeSource for programmatic / test construction. Loader phases
        # (parser, merge) overwrite via set_source during the tree walk.
        self._source: ErrorSource = CodeSource.DEFAULT

    # ``package``, ``file_default_package`` and ``parent`` feed a node's resolution key (and its
    # parent's index of it), so a write to any of them bumps the structure epoch.

    @property
    def package(self) -> Optional[str]:
        return self._package

    @package.setter
    def package(self, value: Optional[str]) -> None:
        self._package = value
        self._note_key_change()

    @property
    def file_default_package(self) -> Optional[str]:
        """The file-default package captured at PARSE time (the package declared on the
        owning file's root). Distinct from ``package`` (which an object node leaves unset
        — the parser does not fold the file-default package onto an object's own
        package). Used by super-resolution to match a cross-package fully-qualified
        ``extends`` over the MERGED tree, where per-file root packages are no longer
        reachable via the parent chain. Mirrors TS ``MetaData.fileDefaultPackage``."""
        return self._file_default_package

    @file_default_package.setter
    def file_default_package(self, value: Optional[str]) -> None:
        self._file_default_package = value
        self._note_key_change()

    @property
    def parent(self) -> Optional["MetaData"]:
        return self._parent

    @parent.setter
    def parent(self, value: Optional["MetaData"]) -> None:
        # Leaving a node's child list is a non-append change there. Joining one is an append
        # (``add_child``), which the index detects by length.
        old = self._parent
        self._parent = value
        if old is not None and old is not value:
            old._structure_epoch += 1

    @property
    def _children(self) -> list["MetaData"]:
        return self._child_list

    @_children.setter
    def _children(self, value: list["MetaData"]) -> None:
        # Replacing the list wholesale is a structure change; keep it tracked.
        self._child_list = _ChildList(self)
        self._child_list.extend(value)
        self._structure_epoch += 1

    def _note_key_change(self) -> None:
        """A package that feeds a resolution key changed: this node's children (whose keys
        may fall through to its package) and its parent's index of it are stale."""
        self._structure_epoch += 1
        parent = self._parent
        if parent is not None:
            parent._structure_epoch += 1

    @property
    def frozen(self) -> bool:
        return self._frozen

    @property
    def source(self) -> ErrorSource:
        """FR5a / ADR-0009 — provenance envelope for this node. Always populated."""
        return self._source

    def set_source(self, src: ErrorSource) -> None:
        """Loader-internal: assign provenance. Honors the frozen-guard.

        Called by parser / merge phases as they build the tree. Programmatic
        callers (tests, plugins) may pass any envelope explicitly.
        """
        self._require_mutable()
        self._source = src

    def fqn(self) -> str:
        """Own FQN: ``package::name`` if own package is set, else just ``name``."""
        return self.name if not self.package else f"{self.package}{PACKAGE_SEP}{self.name}"

    def resolution_key(self) -> str:
        """Package-folded FQN: ``<pkg>::<name>`` where *pkg* is, in order:

          1. this node's own ``package`` (when declared), else
          2. its ``file_default_package`` (the file's root package captured at
             PARSE time), else
          3. the nearest ancestor's ``package`` (a programmatic fallback for
             hand-built trees / plugins).

        Returns the bare name when none is available.

        This is the Python equivalent of the C#/TS ``ResolutionKey`` and is
        consistent with the #37 super-resolution fix (``node.package or
        node.file_default_package or ctx_pkg``). It is the package-folded form a
        nested field's ``@objectRef`` uses AND the key the runtime object model
        binds on (``ObjectClassRegistry`` / ``MetaObject.new_instance``). Distinct
        from ``fqn()``, which stays bare for objects (the parser does not fold the
        file-default package onto an object's own ``package``).

        The ``file_default_package`` step is load-bearing: after a multi-file
        MERGE an object node carries no own ``package`` and its parent is the
        single merged root (also package-less), so the ancestor walk alone would
        fall through to the bare name and bind the WRONG (package-less) registry
        key. Folding the file-default package keeps the binding correct
        regardless of merge order.
        """
        pkg = self.effective_package()
        if pkg:
            return f"{pkg}{PACKAGE_SEP}{self.name}"
        return self.name

    def effective_package(self) -> str:
        """The package this node resolves under: :meth:`resolution_key` minus ``::<name>``.

        ``""`` when there is none. Use this, not ``package``, to ask "which package is
        this node in": ``package`` is ``None`` on an object that inherits its file's
        root package. Mirrors C# ``NamingRefs.EffectivePackage``.
        """
        if self.package:
            return self.package
        # ADR-0059 R10 -- the default package is per FILE: a parsed node records its
        # file's package, "" when the file declares none, and never inherits the merge
        # target's. Only a node built in code (no file) falls back to an ancestor.
        if self.file_default_package is not None:
            return self.file_default_package
        node = self.parent
        while node is not None:
            if node.package:
                return node.package
            node = node.parent
        return ""

    def root(self) -> "MetaData":
        """The topmost ancestor of this node (itself when it has no parent)."""
        node = self
        while node.parent is not None:
            node = node.parent
        return node

    def _require_mutable(self) -> None:
        if self._frozen:
            raise RuntimeError(f"Cannot mutate frozen MetaData {self.fqn()}")

    def set_attr(self, name: str, value: object, sub_type: str | None = None) -> None:
        self._require_mutable()
        resolved_sub = sub_type if sub_type is not None else SUBTYPE_BASE
        ctor = attr_class_for(resolved_sub)
        # attr_class_for always returns a MetaData subclass at runtime; cast for type safety.
        attr = cast("MetaData", ctor(TYPE_ATTR, resolved_sub, name))
        attr.parent = self
        attr.set_value(value)  # type: ignore[attr-defined]
        self._attr_nodes[name] = attr

    def own_meta_attr(self, name: str) -> Optional[MetaData]:
        return self._attr_nodes.get(name)

    def own_meta_attrs(self) -> list[MetaData]:
        return list(self._attr_nodes.values())

    def attr(self, name: str) -> object:
        """OWN-ONLY attr value for *name*, or ``None``.

        ADR-0039 — NAMING INVERSION (Python vs TS/Java): in Python ``attr()`` is
        OWN-ONLY (reads only this node's locally-declared attr, never the super
        chain), whereas TS/Java ``attr()`` RESOLVES. **Do not use ``attr()`` to
        read an effective/semantic property** (``@objectRef``/``@column``/
        ``@default``/``@maxLength``/``@precision``/``@storage``/``@required``/…) —
        a value inherited through this node's ``extends`` chain would be silently
        dropped. Use the resolving ``get_meta_attr(name)`` (or ``attrs().get(name)``)
        instead. ``attr()`` is legitimate ONLY for: own-mode canonical
        serialization, overlay/merge + super-resolution walks, validating the
        *own* declaration, and the deliberately-never-inherited ``@dbColumnType``.
        Every such call MUST carry a one-line comment naming the sanctioned case.
        """
        node = self._attr_nodes.get(name)
        return getattr(node, "value", None) if node is not None else None

    def get_meta_attr(self, name: str) -> object:
        """RESOLVING attr value for *name* — own + inherited via the ``extends``
        super chain (own wins on conflict), or ``None``.

        ADR-0039 — this is the default/effective read. Prefer it over ``attr()``
        (which is own-only in Python; see the inversion note there) for any
        semantic property that may be inherited from an abstract parent.
        """
        if self._frozen:
            cached = self._cache.get("attrs")
            if cached is not None:
                return cached.get(name)
        return self.attrs().get(name)

    def authored_attr(self, name: str) -> object:
        """ADR-0059 -- effective attr value for *name* as the author WROTE it: for a
        reference the loader rewrote to its canonical spelling, the authored string; for
        every other attr, the value. For human-facing text (descriptions) only -- code
        that binds a reference reads :meth:`get_meta_attr`."""
        node: Optional[MetaData] = self
        seen: set[int] = set()
        while node is not None and id(node) not in seen:
            seen.add(id(node))
            if node is not self and not self._inherits_attr(name):
                break
            # ADR-0039 sanctioned own: locating the layer that declares the attr.
            attr = node._attr_nodes.get(name)
            if attr is not None:
                authored = getattr(attr, "authored_value", None)
                return authored if authored is not None else getattr(attr, "value", None)
            node = node.super_data
        return None

    def resolved_is_array(self) -> bool:
        """RESOLVING array-ness — the effective ``isArray`` for this node.

        ADR-0039 — mirrors the TS ``MetaData.resolvedIsArray()``. ``is_array`` is a
        native boolean property (not an attr), so it is resolved two ways: the
        native flag on this node OR any super in the chain has it set, OR the
        loaded-from-JSON ``@isArray`` attr resolves true along the super chain.
        Reading the own ``is_array`` flag alone silently drops an array-ness
        inherited from an abstract parent field.
        """
        if self.is_array:
            return True
        node: Optional[MetaData] = self
        seen: set[int] = set()
        attr_val: object = None
        while node is not None and id(node) not in seen:
            if node.is_array:
                return True
            if attr_val is None:
                # ADR-0039 sanctioned own: walk super chain directly without
                # calling attrs(), which consults resolved_is_array().
                attr_node = node._attr_nodes.get(KEY_IS_ARRAY)
                if attr_node is not None and getattr(attr_node, "value", None) is not None:
                    attr_val = getattr(attr_node, "value", None)
            seen.add(id(node))
            node = node.super_data
        return attr_val is True

    def own_attrs(self) -> dict[str, object]:
        """Own attr value map — excludes inherited attrs."""
        return {
            name: getattr(node, "value", None)
            for name, node in self._attr_nodes.items()
            if getattr(node, "value", None) is not None
        }

    def attrs(self) -> dict[str, object]:
        """Effective attr value map: own + inherited via super chain (own wins on key conflict).

        Cycle-guarded and cached.
        """
        if self._frozen:
            cached = self._cache.get("attrs")
            if cached is not None:
                return cached
            value = self._effective_attrs_inner({self})
            self._cache["attrs"] = value
            return value
        return self._effective_attrs_inner({self})

    def _inherits_attr(self, name: str) -> bool:
        """Whether an attribute declared on an ``extends`` ancestor takes effect on this node.

        True by default; ``MetaField`` returns False for ``@filterable`` and
        ``@sortable`` when the field is a list (``resolved_is_array()``).
        """
        return True

    def _effective_attrs_inner(self, visited: "set[MetaData]") -> dict[str, object]:
        """Compute effective attrs with cycle detection via *visited* set."""
        if self.super_data is None or self.super_data in visited:
            return self.own_attrs()
        visited.add(self.super_data)
        inherited = self.super_data._effective_attrs_inner(visited)
        result = {k: v for k, v in inherited.items() if self._inherits_attr(k)}
        # own attrs override super
        result.update(self.own_attrs())
        return result

    def add_child(self, child: "MetaData") -> None:
        self._require_mutable()
        child.parent = self
        self._children.append(child)

    def own_children(self) -> list["MetaData"]:
        """Own (locally declared) children — excludes children inherited via extends."""
        return list(self._children)

    def children(self) -> list["MetaData"]:
        """Effective children: own + inherited via the super chain, own shadowing super on (type, name).

        Cycle-guarded and cached (after freeze).
        """
        return self._cached("children", lambda: self._effective_children_inner({self}))

    def _shadow_role(self) -> str:
        """What an own child must match, beyond (type, name), to replace an inherited one.
        ``""`` for every node but a source: a replica view does not replace the primary table."""
        return ""

    def _effective_children_inner(
        self, visited: "set[MetaData]"
    ) -> list["MetaData"]:
        """Compute effective children with cycle detection via *visited* set."""
        if self.super_data is None or self.super_data in visited:
            # No super, or super already on the current path — skip to avoid cycle.
            result: list[MetaData] = list(self._children)
        else:
            visited.add(self.super_data)
            result = self.super_data._effective_children_inner(visited)
            # Own children that shadow NOTHING are appended only after the whole own
            # set has been matched — never inside the loop. Appending as we go made an
            # own child eligible to be shadowed by a LATER OWN SIBLING, which is not
            # what shadowing means: `extends` decides what a child overrides, and a
            # sibling is not a super. It cost a real shape, because the practical way
            # two children share a (type, name) is that BOTH ARE UNNAMED: a
            # write-through entity declares `source.rdb @role: primary` and `source.rdb
            # @role: replica`, both with name "", so on any such entity that also has a
            # super the primary was dropped from `children()` outright — no table for
            # `primary_rdb_source`, no names module, no router, and the runtime falling
            # through to the replica view. This is the TypeScript reference's
            # `appendQueue` (`meta-data.ts::_effectiveChildren`), which has always been
            # written this way; the divergence was this port's alone.
            # `claimed` holds the indices already taken by an own child in THIS pass.
            # Without it, an own child written into result[idx] stays visible to the next
            # own sibling's scan, so a second own child sharing the same (type, name)
            # matches its own SIBLING and overwrites it. The append queue closed the
            # other branch — a non-shadowing own child is deferred — and this closes the
            # branch it left open: the same write-through shape, but with the BASE also
            # declaring a source, so the first own source takes the replace branch.
            append_queue: list[MetaData] = []
            # A flag array, not a set: `result` does not grow until after this loop, so
            # the length is known, and this is the memoized effective-children path walked
            # for every node. Also drops the per-own-child generator frame `next()` built.
            claimed = bytearray(len(result))
            for own in self._children:
                idx = None
                for i, c in enumerate(result):
                    if (
                        not claimed[i]
                        and c.type == own.type
                        and c.name == own.name
                        and c._shadow_role() == own._shadow_role()
                    ):
                        idx = i
                        break
                if idx is None:
                    append_queue.append(own)
                else:
                    result[idx] = own
                    claimed[idx] = 1
            result.extend(append_queue)
        return result

    def freeze(self) -> None:
        if self._frozen:
            return
        self._frozen = True
        for attr in self._attr_nodes.values():
            attr.freeze()
        for child in self._children:
            child.freeze()

    def _cached(self, key: str, compute: Callable[[], T]) -> T:
        if self._frozen and key in self._cache:
            return cast(T, self._cache[key])
        value = compute()
        if self._frozen:
            self._cache[key] = value
        return value
