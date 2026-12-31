"""JSON document -> node tree. Owns inline-vs-child attr syntax (ADR-0002)."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import cast

from .errors import ErrorCode, MetaError
from .meta.core.attr.attr_constants import ATTR_SUBTYPE_PROPERTIES, ATTR_SUBTYPE_STRINGARRAY
from .meta.meta_data import MetaData
from .meta.meta_root import MetaRoot
from .registry import TypeRegistry
from .shared.base_types import (
    SUBTYPE_BASE,
    SUBTYPE_ROOT,
    TYPE_ATTR,
    TYPE_FIELD,
    TYPE_METADATA,
    TYPE_OBJECT,
    TYPE_SYSTEM,
)
from .shared.separators import ATTR_PREFIX, FUSED_KEY_SEP, PACKAGE_SEP
from .shared.structural import (
    KEY_ABSTRACT,
    KEY_CHILDREN,
    KEY_EXTENDS,
    KEY_IS_ARRAY,
    KEY_NAME,
    KEY_OVERLAY,
    KEY_PACKAGE,
    KEY_VALUE,
)
from .source import (
    CodeSource,
    ErrorSource,
    JsonPathBuilder,
    JsonSource,
    LoaderWarning,
    YamlPosition,
    YamlSource,
)
from .source.yaml_positions import get_yaml_position

# Reserved structural body keys — authoring any of these with the @-prefix is a
# hard ERR_RESERVED_ATTR (ADR-0007). Detected inline as each @-key is processed.
_RESERVED_STRUCTURAL_KEYS: frozenset[str] = frozenset({
    KEY_NAME,
    KEY_PACKAGE,
    KEY_EXTENDS,
    KEY_ABSTRACT,
    KEY_OVERLAY,
    KEY_IS_ARRAY,
    KEY_CHILDREN,
    KEY_VALUE,
})


@dataclass
class ParseResult:
    root: MetaData
    errors: list[MetaError] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    # FR5c — envelope-shaped warnings (e.g. WARN_DUPLICATE_DECLARATION)
    # produced during parse. Distinct from the legacy ``warnings: list[str]``
    # channel: those get wrapped in a ``WARN_LEGACY`` envelope at the loader
    # boundary, while envelope warnings already carry their own ``code`` +
    # ``source`` and surface unchanged. Empty by default.
    envelope_warnings: list[LoaderWarning] = field(default_factory=list)


# FR5b — module-level source-format discriminant. Set at the top of
# :func:`parse_document` and read by :func:`_current_envelope`. Safe because
# parse_document is fully synchronous — no reentrancy within a single parse
# call. Mirrors TS's ``_currentFormat`` module-level state in parser-core.ts.
_current_source_format: str = "json"


def _current_envelope(
    source: str | None,
    builder: JsonPathBuilder,
    yaml_position: YamlPosition | None = None,
) -> ErrorSource:
    """Build a source envelope for the current parser location.

    Returns :class:`CodeSource` when *source* is missing (parser invoked
    without a source id — emitting a JsonSource with an empty file list
    would violate the FR5a length-1 invariant). Mirrors the C# fallback in
    ``Parser.ParseState.CurrentSource``.

    FR5b finalized 2026-05-27 — when the module-level
    :data:`_current_source_format` is ``"yaml"`` (set by :func:`parse_document`'s
    ``source_format`` kwarg, supplied by :func:`parse_yaml`), emits a
    :class:`YamlSource` (format ``"yaml"``) carrying the optional
    *yaml_position*. Otherwise emits a :class:`JsonSource`.
    """
    if source is None or source == "":
        return CodeSource.DEFAULT
    if _current_source_format == "yaml":
        return YamlSource(
            files=(source,),
            json_path=builder.to_string(),
            yaml_position=yaml_position,
        )
    return JsonSource(
        files=(source,),
        json_path=builder.to_string(),
        yaml_position=yaml_position,
    )


def parse_document(
    doc: object,
    registry: TypeRegistry,
    source: str,
    *,
    source_format: str = "json",
) -> ParseResult:
    # FR5b — set the module-level source-format discriminant for the duration
    # of this parse call. parse_yaml passes source_format="yaml" so every
    # envelope emitted during this run is a YamlSource (format "yaml").
    global _current_source_format
    prior_format = _current_source_format
    _current_source_format = source_format
    try:
        return _parse_document_inner(doc, registry, source)
    finally:
        _current_source_format = prior_format


def _parse_document_inner(doc: object, registry: TypeRegistry, source: str) -> ParseResult:
    builder = JsonPathBuilder()
    result = ParseResult(root=MetaRoot(TYPE_METADATA, SUBTYPE_ROOT, ""))
    if not isinstance(doc, dict):
        result.errors.append(MetaError(
            "top-level is not an object",
            ErrorCode.ERR_TOP_LEVEL_NOT_OBJECT,
            source,
            envelope=_current_envelope(source, builder),
        ))
        return result
    if len(doc) != 1:
        result.errors.append(MetaError(
            "expected one wrapper key",
            ErrorCode.ERR_TOP_LEVEL_NOT_OBJECT,
            source,
            envelope=_current_envelope(source, builder),
        ))
        return result

    (wrapper, body), = cast(list[tuple[str, object]], list(doc.items()))
    builder.push_key(wrapper)
    # FR5b — look up the root wrapper's YAML position (when the input was
    # YAML-loaded). For JSON input, this returns None and the envelope
    # remains a plain JsonSource with no yaml_position.
    root_yaml_position = get_yaml_position(doc, wrapper)
    node = _build(
        wrapper, body, registry, source, result, builder,
        yaml_position=root_yaml_position, is_root=True,
    )
    builder.pop()
    if isinstance(node, MetaData):
        result.root = node
    return result


def _describe_json_kind(value: object) -> str:
    """The JSON kind of a value, for an error that has to say what the author wrote.

    Named for the JSON vocabulary the author is reading, not Python's: a metadata file
    holds ``null``/``true``, never ``None``/``True``, and an error that answers in the
    host language's type names makes the reader translate.
    """
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "a boolean"
    if isinstance(value, str):
        return "a string"
    if isinstance(value, (int, float)):
        return "a number"
    if isinstance(value, list):
        return "an array"
    return f"a {type(value).__name__}"


def _child_not_object_error(
    wrapper: str,
    body: object,
    source: str,
    builder: JsonPathBuilder,
    yaml_position: YamlPosition | None,
) -> MetaError:
    """The refusal for a child wrapper whose body is not an object.

    One function for both child doors — the structural one in ``_build`` and the attr one
    in ``_parse_attr_child``. They were separate bodies of near-identical code once, which
    is how the attr door kept coercing a non-dict body to ``{}`` after the structural door
    stopped: the attr child then answered ERR_MISSING_REQUIRED_ATTR (no ``name`` in an
    empty dict) where every other port said ERR_CHILD_NOT_OBJECT.
    """
    return MetaError(
        f"child wrapper '{wrapper}' must contain an object — a child is one "
        f'{{ "<type>.<subType>": {{ …node body… }} }} pair, and this one holds '
        f"{_describe_json_kind(body)}. Give it a node body, or remove the entry.",
        ErrorCode.ERR_CHILD_NOT_OBJECT,
        source,
        envelope=_current_envelope(source, builder, yaml_position),
    )


def _is_abstract_anchor_for(type_: str, registry: TypeRegistry) -> bool:
    """Is ``<type>.base`` an ABSTRACT ANCHOR for this type — i.e. does the type register at
    least one OTHER subtype for it to anchor?

    Registry-driven, not name-driven, and the distinction is load-bearing. All ten core
    anchors have concrete siblings (``object.base`` beside entity/value/projection,
    ``source.base`` beside rdb, …), so the rule catches every one. A third-party provider may
    register ``base`` as a type's ONLY member, and there it is not anchoring anything:
    refusing it would leave the type unauthorable, a capability removal the contract never
    asked for. The manifest describes the CORE registry; this is how that scope is expressed
    without hardcoding the core's type list.
    """
    return any(sub != SUBTYPE_BASE for sub in registry.all_sub_types_of(type_))


def _missing_subtype_message(type_: str) -> str:
    """The one message for a bare wrapper key whose type declares no default subType.

    Shared by every door, so the attr route and the structural route cannot drift.
    """
    return f"type '{type_}' has no default subType; write the full '{type_}.<subType>'"


def _abstract_subtype_message(type_: str) -> str:
    """The one message for an authored ``<type>.base``, shared by both doors.

    Every registered ``base`` subtype is an ABSTRACT REGISTRY ANCHOR: the shared root
    concrete subtypes inherit their attrs and child rules from. It has no runtime
    semantics and no concrete representation — ``spec/metamodel/object.json`` says so in
    as many words ("Has no runtime semantics of its own; not authored directly"), and
    every ``base`` entry's description opens with "Abstract".

    The JVM enforced this by accident (its impl classes are ``abstract``, so instantiation
    fails); TypeScript, C# and Python accepted it. The same document therefore loaded on
    three ports and failed to load on two — the cross-port conformance gap the corpora
    exist to catch, which survived because every ``*.base`` subtype sits in the registry
    corpus's own ``untestedSubTypes`` list.
    """
    return (
        f"'{type_}.{SUBTYPE_BASE}' may not be authored — every '{SUBTYPE_BASE}' subtype "
        f"is an abstract registry anchor that concrete subtypes inherit from, with no "
        f"runtime semantics of its own. Declare a concrete {type_} subtype instead."
    )


def _root_not_metadata_message(file: str, root_key: str, is_yaml: bool) -> str:
    if is_yaml:
        return (
            f'{file}: missing top-level "metadata:" wrapper — found "{root_key}" at the top level instead. '
            f'Start the file with "metadata:" and put declarations under "children:", for example:\n'
            f'metadata:\n  children:\n    - {root_key}:'
        )
    return (
        f'{file}: missing top-level "metadata.root" wrapper — found "{root_key}" at the top level instead. '
        f'Start the file with "metadata.root" (or "metadata") and put declarations under "children", for example:\n'
        f'{{ "metadata.root": {{ "children": [{{ "{root_key}": {{ ... }} }}] }} }}'
    )


def expand_package_for_path(base_pkg: str, pkg_path: str) -> str:
    """Expand a ``::``-relative package against *base_pkg*; anything else is as-is.

    ``("acme", "::parts")`` is ``"acme::parts"``. Mirrors TS ``expandPackageForPath``,
    and is shared with the raw-file walk in ``field_lint`` so the two cannot disagree
    on the address of a node that declares a relative package.
    """
    if base_pkg.strip() == "" or not pkg_path.startswith(PACKAGE_SEP):
        return pkg_path
    return base_pkg + pkg_path


def _build(
    wrapper: str,
    body: object,
    registry: TypeRegistry,
    source: str,
    result: ParseResult,
    builder: JsonPathBuilder,
    ctx_pkg: str = "",
    scope_pkg: str = "",
    parent_type: str = "",
    yaml_position: YamlPosition | None = None,
    is_root: bool = False,
) -> MetaData | None:
    """Build a node from a fused-key wrapper and its body dict.

    *ctx_pkg* is the effective package inherited from the nearest ancestor that
    declared one.  *parent_type* is the type of the immediate parent node (used
    for the field-package-inheritance rule: fields NOT inside objects inherit the
    context package, mirroring the TS/Java loader behaviour for abstract fields
    declared at the root level).

    *yaml_position* is the FR5b YAML line/col of the wrapper key (if the input
    was YAML-loaded); ``None`` for JSON input. Stamped onto the constructed
    node's source envelope.
    """
    type_, _, sub_type = wrapper.partition(FUSED_KEY_SEP)
    if not sub_type:
        # A BARE wrapper key resolves to the type's DECLARED default — the same accessor
        # the YAML desugar consults, whose contract the shared corpus already pins
        # (fixtures/yaml-conformance/yaml-bare-default-subtypes: bare ``object:`` becomes
        # ``object.entity``). This port refused every bare key outright, so raw JSON and
        # desugared YAML meant different things here; TypeScript and C# GUESSED instead
        # (registration order, falling back to ``base``), and the JVM guessed the same way
        # and then failed to instantiate the anchor. Four ports, three answers, one question.
        sub_type = registry.default_sub_type_of(type_) or ""
    if not sub_type and registry.has_type(type_):
        # has_type first: an UNREGISTERED type has no default either, so without this an
        # unknown bare type is diagnosed as a registered one that merely lacks a default.
        # The unknown-type check below owns that case and phrases it correctly.
        result.errors.append(MetaError(
            _missing_subtype_message(type_),
            ErrorCode.ERR_MISSING_SUBTYPE,
            source,
            envelope=_current_envelope(source, builder, yaml_position),
        ))
        return None
    if sub_type == SUBTYPE_BASE and _is_abstract_anchor_for(type_, registry):
        result.errors.append(MetaError(
            _abstract_subtype_message(type_),
            ErrorCode.ERR_ABSTRACT_SUBTYPE_AUTHORED,
            source,
            envelope=_current_envelope(source, builder, yaml_position),
        ))
        return None
    if not registry.has_type(type_):
        result.errors.append(MetaError(
            f"unknown type '{type_}'",
            ErrorCode.ERR_UNKNOWN_TYPE,
            source,
            envelope=_current_envelope(source, builder, yaml_position),
        ))
        return None
    definition = registry.find(type_, sub_type)
    if definition is None:
        result.errors.append(MetaError(
            f"unknown subType '{type_}.{sub_type}'",
            ErrorCode.ERR_UNKNOWN_SUBTYPE,
            source,
            envelope=_current_envelope(source, builder, yaml_position),
        ))
        return None

    if is_root and (type_ != TYPE_METADATA or sub_type != SUBTYPE_ROOT):
        file_name = source or "<unknown>"
        result.errors.append(MetaError(
            _root_not_metadata_message(file_name, wrapper, _current_source_format == "yaml"),
            ErrorCode.ERR_ROOT_NOT_METADATA,
            source,
            envelope=_current_envelope(source, builder, yaml_position),
        ))
        return None

    if not isinstance(body, dict):
        # The wrapper's BODY must be an object. AFTER the key resolves, deliberately: a
        # child is one ``{"<type>.<subType>": {…node body…}}`` pair, so checking the body
        # first answers ``{"$comment": "prose"}`` with "must contain an object" and sends
        # the author to wrap prose that was never a node. Key first, body second.
        #
        # Until 1.0.5 this port coerced a non-dict body to ``{}`` and built the node from
        # it — so a registered type with a string body (``{"field.string": "label"}``) was
        # dropped in total silence, and only an UNKNOWN type was caught, by the check above
        # rather than by any rule about bodies. The other three ports refused it in strict
        # mode and warned in lax, under ERR_TOP_LEVEL_NOT_OBJECT — a code about the document
        # root. See docs/compatibility-policy.md, "Correcting input we wrongly accepted".
        #
        # Both doors run the rule; only the CODE differs, because the root's body-shape
        # problem IS a top-level problem and ERR_TOP_LEVEL_NOT_OBJECT already names it.
        result.errors.append(MetaError(
            f"top-level wrapper '{wrapper}' must contain an object, and holds "
            f"{_describe_json_kind(body)}",
            ErrorCode.ERR_TOP_LEVEL_NOT_OBJECT,
            source,
            envelope=_current_envelope(source, builder, yaml_position),
        ) if is_root else _child_not_object_error(
            wrapper, body, source, builder, yaml_position,
        ))
        return None

    body_dict: dict[str, object] = body
    name = str(body_dict.get(KEY_NAME, "") or "")
    # Config-driven default name for a SINGLETON child type (max_occurs == 1 with
    # a default_name, e.g. identity.primary -> "primary"). Safe by construction —
    # the singleton constraint (enforced separately) guarantees no collision.
    if name == "" and definition.max_occurs == 1 and definition.default_name is not None:
        name = definition.default_name
    node = definition.factory(type_, sub_type, name)
    assert isinstance(node, MetaData)
    # FR5a / ADR-0009 — every parser-constructed node carries its origin.
    # FR5b — when YAML-sourced, the envelope also carries yaml_position.
    node.set_source(_current_envelope(source, builder, yaml_position))

    pkg = body_dict.get(KEY_PACKAGE)
    if isinstance(pkg, str):
        # A ``::``-relative package is expanded HERE, against the declaring file's
        # context package — never later against the merged root, whose package is
        # the first file's. Mirrors TS ``applyReservedKeys``.
        pkg = expand_package_for_path(ctx_pkg, pkg)
    # Capture the file-default package at PARSE time so cross-package
    # fully-qualified ``extends`` resolves over the MERGED tree (where per-file
    # root packages are no longer reachable via the parent chain). The node's
    # own ``package`` if declared, else the inherited context package (the
    # file's root package). Mirrors TS ``MetaData.fileDefaultPackage``.
    # Recorded even when empty: "" says the file declares no package (ADR-0059 R10),
    # which is not the same as a node built in code with no file at all.
    node.file_default_package = (str(pkg) if pkg else None) or ctx_pkg
    node.scope_package = (str(pkg) if pkg else None) or scope_pkg or None

    if pkg:
        node.package = str(pkg)
    elif type_ == TYPE_FIELD and parent_type != TYPE_OBJECT and ctx_pkg:
        # Fields NOT inside objects inherit the context package.
        # This covers abstract fields declared at root level (e.g. abstract field.enum).
        # Mirrors TS parser-core.ts and Java BaseMetaDataParser.shouldInheritPackageFromParent.
        node.package = ctx_pkg
    else:
        node.package = None

    if body_dict.get(KEY_EXTENDS):
        node.super_ref = str(body_dict[KEY_EXTENDS])
    node.is_abstract = bool(body_dict.get(KEY_ABSTRACT, False))
    node.is_overlay = bool(body_dict.get(KEY_OVERLAY, False))
    node.is_array = bool(body_dict.get(KEY_IS_ARRAY, False))

    for key, value in body_dict.items():
        if key.startswith(ATTR_PREFIX):
            attr_name = key[len(ATTR_PREFIX):]
            # ADR-0007: @-prefixing a reserved structural body key is invalid.
            # Detected inline as each @-attr key is processed (matches TS parser-core).
            # FR5a: emit the envelope at the PARENT body level (do NOT push the
            # offending @-key onto the path) — matches TS parser-core which calls
            # errSource() without descending into the @-key. Pushing would emit
            # a deeper jsonPath than the reference port.
            if attr_name in _RESERVED_STRUCTURAL_KEYS:
                result.errors.append(
                    MetaError(
                        f"node '{wrapper}' uses reserved structural key '{attr_name}' "
                        f"with @-prefix; bare '{attr_name}' is the canonical form",
                        ErrorCode.ERR_RESERVED_ATTR,
                        source,
                        envelope=_current_envelope(source, builder, yaml_position),
                    )
                )
                continue
            schema = registry.attr_schema(type_, sub_type, attr_name)
            # Array-valued attrs (the `string` + is_array model that replaced the
            # `stringarray` subtype) coerce through the array string-attr class
            # (bare-string → one-element list), keyed off the retired-as-a-subtype-
            # but-kept-as-a-coercion `stringarray` class-map entry.
            attr_sub_type = (
                ATTR_SUBTYPE_STRINGARRAY
                if schema is not None and schema.is_array
                else (schema.value_type if schema else None)
            )
            # An UNDECLARED attr whose value is a JSON object is the registered
            # `attr.properties` bag, exactly as the explicit
            # `{"attr.properties": {...}}` child form loads it — so strict-attr
            # exempts it. Mirrors TS parser-core inferUndeclaredAttrSubType.
            if schema is None and isinstance(value, dict):
                attr_sub_type = ATTR_SUBTYPE_PROPERTIES
            node.set_attr(attr_name, value, sub_type=attr_sub_type)
            # FR5a / ADR-0009 — stamp the just-constructed MetaAttribute node with
            # its origin envelope. Mirrors C# Parser.cs:1039 (attrModel.SetSource).
            # The attr's JsonPath points at the @-key on the parent body.
            # ADR-0039 sanctioned own: fetches the JUST-set OWN attr node (set_attr
            # above) to stamp its origin envelope — a declaration-layer operation, not
            # an effective read (resolving could return an inherited node).
            attr_node = node.own_meta_attr(attr_name)
            if attr_node is not None:
                # FR5b — the inline attr's YAML position is the body's
                # position-by-key map entry for this canonical key (the
                # desugar re-keys sigil-free attrs to @-prefixed form, so
                # the lookup key matches `key` directly).
                attr_yaml_pos = get_yaml_position(body_dict, key)
                builder.push_key(key)
                attr_node.set_source(
                    _current_envelope(source, builder, attr_yaml_pos),
                )
                builder.pop()

    # The context package for children: use this node's own package if set, else inherit.
    # An `overlay: true` node amends an existing node (possibly in another package), so
    # its children keep the FILE's context package, not the amended node's own: a nested
    # node resolves in its own file's default package (ADR-0059 R3/R10).
    child_ctx_pkg = ctx_pkg if (node.is_overlay and not is_root) else (node.package or ctx_pkg)

    # Descend into children: push `children` key, then `[i]` index for each entry,
    # then the child wrapper key, so JsonPath segments stack correctly.
    children_entries = _iter_children(body_dict)
    if children_entries:
        builder.push_key(KEY_CHILDREN)
        for idx, (entry_dict, cw, cbody) in enumerate(children_entries):
            builder.push_index(idx)
            builder.push_key(cw)
            child_type, _, child_sub = cw.partition(FUSED_KEY_SEP)
            # FR5b — the child wrapper's YAML position lives on the entry
            # dict (the one-key wrapper holding `{cw: cbody}`). For JSON
            # input, get_yaml_position returns None.
            child_yaml_pos = get_yaml_position(entry_dict, cw)
            if child_type == TYPE_ATTR:
                _parse_attr_child(
                    node, cw, child_sub, cbody, registry, source, result, builder,
                    yaml_position=child_yaml_pos,
                )
            else:
                child = _build(
                    cw, cbody, registry, source, result, builder,
                    ctx_pkg=child_ctx_pkg, scope_pkg=node.scope_package or "", parent_type=type_,
                    yaml_position=child_yaml_pos,
                )
                if child is not None:
                    clash = _same_name_other_subtype(node, child)
                    if clash is not None:
                        result.errors.append(MetaError(
                            _duplicate_name_message(child, clash),
                            ErrorCode.ERR_DUPLICATE_NAME,
                            source,
                            envelope=_current_envelope(source, builder, child_yaml_pos),
                        ))
                    else:
                        node.add_child(child)
            builder.pop()
            builder.pop()
        builder.pop()

    return node


def _same_name_other_subtype(parent: MetaData, child: MetaData) -> MetaData | None:
    """The sibling *child* clashes with: same type and name, another subtype.

    Inside a system a name is used once per type (ADR-0070,
    spec/metamodel-definitions.md). A same-subtype redeclaration merges; one of another
    subtype would be folded into the first silently. Unnamed nodes never clash, an
    overlay on either side takes the overlay path instead (as in every other port), and
    outside a system the field lint reports a duplicate instead. Mirrors the TS parser's
    createOrFindMetaData.
    """
    if not child.name or child.is_overlay or parent.type != TYPE_SYSTEM:
        return None
    # ADR-0039 sanctioned own: the siblings declared in this node, before any merge.
    for sibling in parent.own_children():
        if (
            not sibling.is_overlay
            and sibling.type == child.type
            and sibling.name == child.name
            and sibling.sub_type != child.sub_type
        ):
            return sibling
    return None


def _duplicate_name_message(child: MetaData, clash: MetaData) -> str:
    return (
        f'{child.type}.{child.sub_type} "{child.name}" shares its name with '
        f'{clash.type}.{clash.sub_type} "{child.name}" under the same parent: names are '
        "unique per type within one parent, so rename one of them."
    )


def _parse_attr_child(
    parent: MetaData,
    wrapper: str,
    sub_type: str,
    body: object,
    registry: TypeRegistry,
    source: str,
    result: ParseResult,
    builder: JsonPathBuilder,
    yaml_position: YamlPosition | None = None,
) -> None:
    """Handle a typed attr child: { "attr.<sub>": { "name": ..., "value": ... } }.

    Attaches via set_attr (not add_child) — attrs are not structural children.
    Uses the child's own sub_type to pick the correct attr class (coerce + desugar).

    FR5b — *yaml_position* is the YAML line/col of the attr child's wrapper key
    (when YAML-loaded); stamped on the resulting attribute node's source.
    """
    # A BARE `{"attr": …}` child resolves the declared default first, exactly as `_build`
    # does for every other child type. Without this the attr route was the ONE door that
    # skipped default resolution: ``sub_type`` arrived as "", ``registry.find(TYPE_ATTR, "")``
    # returned None, and the node LOADED with no subtype at all — while TypeScript, C# and
    # the JVM all refused the same document. One key, two verdicts, through the only branch
    # that did not go through the shared path.
    if not sub_type:
        sub_type = registry.default_sub_type_of(TYPE_ATTR) or ""
    if not sub_type:
        result.errors.append(MetaError(
            _missing_subtype_message(TYPE_ATTR),
            ErrorCode.ERR_MISSING_SUBTYPE,
            source,
            envelope=_current_envelope(source, builder, yaml_position),
        ))
        return
    # An authored `attr.base` is refused like every other authored base subtype. The
    # polymorphic attr subtype is real and reached by an INLINE `@default` (whose value
    # type follows the owning field), where the loader picks it — an author never names it.
    if sub_type == SUBTYPE_BASE and _is_abstract_anchor_for(TYPE_ATTR, registry):
        result.errors.append(MetaError(
            _abstract_subtype_message(TYPE_ATTR),
            ErrorCode.ERR_ABSTRACT_SUBTYPE_AUTHORED,
            source,
            envelope=_current_envelope(source, builder, yaml_position),
        ))
        return
    # The wrapper's BODY must be an object — the same rule the structural child door runs
    # in ``_build``, and in the same place relative to subtype resolution (key first, body
    # second). This door coerced a non-dict body to ``{}`` and then reported the missing
    # ``name`` that produced, which names a consequence instead of the cause.
    if not isinstance(body, dict):
        result.errors.append(
            _child_not_object_error(wrapper, body, source, builder, yaml_position))
        return
    body_dict: dict[str, object] = body
    attr_name = body_dict.get(KEY_NAME)
    if not isinstance(attr_name, str) or not attr_name:
        result.errors.append(
            MetaError(
                f"attr child requires a non-empty 'name'",
                ErrorCode.ERR_MISSING_REQUIRED_ATTR,
                source,
                envelope=_current_envelope(source, builder, yaml_position),
            )
        )
        return
    raw_value = body_dict.get(KEY_VALUE)
    # Resolve the attr sub_type; fall back to base if unregistered.
    resolved_sub = sub_type if registry.find(TYPE_ATTR, sub_type) is not None else None
    parent.set_attr(attr_name, raw_value, sub_type=resolved_sub)
    # FR5a / ADR-0009 — stamp the just-constructed MetaAttribute node with its
    # origin envelope. Mirrors C# Parser.cs:1039 (attrModel.SetSource). The
    # builder already points at the `attr.<sub>` wrapper (caller pushed it).
    # ADR-0039 sanctioned own: fetches the JUST-set OWN attr node (set_attr above)
    # to stamp its origin envelope — a declaration-layer operation, not an effective
    # read.
    attr_node = parent.own_meta_attr(attr_name)
    if attr_node is not None:
        attr_node.set_source(_current_envelope(source, builder, yaml_position))


def _iter_children(
    body: dict[str, object],
) -> list[tuple[dict[str, object], str, object]]:
    """Iterate over a body's `children` entries.

    Returns a list of ``(entry_dict, wrapper_key, body_value)`` triples. The
    ``entry_dict`` is the original one-key wrapper from the children array,
    retained so callers can read its FR5b YAML position-by-key map.
    """
    raw = body.get(KEY_CHILDREN, [])
    out: list[tuple[dict[str, object], str, object]] = []
    if isinstance(raw, list):
        for entry in raw:
            if isinstance(entry, dict) and len(entry) == 1:
                (cw, cbody), = cast(list[tuple[str, object]], list(entry.items()))
                out.append((entry, cw, cbody))
    return out
