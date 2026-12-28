"""metaobjects — Python implementation of the MetaObjects standard.

Top-level exports cover the cross-language loader API (MetaDataLoader +
LoadResult, the four MetaDataSource impls, and Pythonic module-level
shortcuts ``load_directory`` / ``load_uris`` / ``load_string`` that
alias the class factories ala ``requests.get`` over ``Session().get``).
"""
from __future__ import annotations

from .errors import ErrorCode, MetaError
from .loader.meta_data_loader import LoadResult, MetaDataLoader
from .loader.sources import (
    DirectorySource,
    FileSource,
    InMemoryStringSource,
    MetaDataFormat,
    MetaDataSource,
    UriSource,
)
from .meta.core.field.field_input import InputMode, takes_input
from .meta.core.object.meta_object_aware import (
    MetaObjectAware,
    is_meta_object_aware,
)
from .meta.core.object.object_class_registry import (
    ObjectClassRegistry,
    ObjectFactory,
    default_object_class_registry,
)
from .meta.core.object.object_extract import (
    MAX_NEST_DEPTH,
    ExtractError,
    assemble,
    or_throw,
    extract_object,
    extract_schema_for,
)
from .meta.core.object.value_object import ValueObject
from .meta_endpoint import (
    META_DOCS_ROUTE_PATH,
    META_ROUTE_PATH,
    MetaDocs,
    meta_docs,
    meta_docs_etag,
    meta_docs_json,
    meta_json,
)
from .naming import resolve_column_name
from .meta.presentation.screens.group_entry_resolver import (
    GroupViewActionKind,
    GroupViewEntryKind,
)
from .meta.presentation.screens.group_views import (
    GroupViewEntry,
    group_settable_fields,
    group_views,
)
from .meta.core.renames.renamed_from import (
    OldName,
    RenamedFromEntry,
    format_old_name,
    former_name_hints,
    name_keys,
    old_names_of,
    parse_old_names,
    present_full_name,
    present_name_path,
    renamed_from_entries,
)
from .validation_types import NameFacet
from .meta.presentation.screens.meta_place import MetaPlace
from .meta.presentation.screens.places import (
    ScreenArrow,
    ScreenMap,
    ScreenPlace,
    screen_map,
)
from .serializer_json import canonical_serialize_effective
from .timers import (
    TimerRegistry, TimerSnapshotRow, default_timers, get_timer_snapshot, open_layer, timed,
)
from .timers_endpoint import (
    DEFAULT_TIMERS_TOP, TIMERS_READ_PERMISSION, TIMERS_ROUTE_PATH, KnownTimer, TimersGuard,
    TimersQueryOptions, create_timers_guard, mount_timers_route, timers_router,
)

# Module-level shortcuts: the 99% case for callers who don't need a
# long-lived loader. Signatures + docstrings come straight from the
# classmethods — no wrapping layer to drift.
load_directory = MetaDataLoader.from_directory
load_uris = MetaDataLoader.from_uris
load_string = MetaDataLoader.from_string


__all__ = [
    # ADR-0076 -- @renamedFrom readers, and the mark a provider puts on a name attr.
    "NameFacet",
    "OldName",
    "RenamedFromEntry",
    "format_old_name",
    "former_name_hints",
    "name_keys",
    "old_names_of",
    "parse_old_names",
    "present_full_name",
    "present_name_path",
    "renamed_from_entries",
    "MetaDataLoader",
    "LoadResult",
    "MetaDataSource",
    "MetaDataFormat",
    "FileSource",
    "DirectorySource",
    "UriSource",
    "InMemoryStringSource",
    "ErrorCode",
    "MetaError",
    "load_directory",
    "load_uris",
    "load_string",
    "resolve_column_name",
    "GroupViewEntry",
    "GroupViewEntryKind",
    "GroupViewActionKind",
    "group_views",
    "group_settable_fields",
    "MetaPlace",
    "ScreenPlace",
    "ScreenArrow",
    "ScreenMap",
    "screen_map",
    "InputMode",
    "takes_input",
    # UI-1 — the metadata API contract (GET /_meta)
    "META_ROUTE_PATH",
    "meta_json",
    # The docs view endpoint (GET /_meta/docs) and the docs view the model explorer reads
    "META_DOCS_ROUTE_PATH",
    "MetaDocs",
    "meta_docs",
    "meta_docs_etag",
    "meta_docs_json",
    "canonical_serialize_effective",
    # Runtime object model (Phase A)
    "ValueObject",
    "MetaObjectAware",
    "is_meta_object_aware",
    "ObjectClassRegistry",
    "ObjectFactory",
    "default_object_class_registry",
    # Phase B metadata-driven extract bridge
    "extract_object",
    "extract_schema_for",
    "assemble",
    "or_throw",
    "ExtractError",
    "MAX_NEST_DEPTH",
    # Call timers and GET /timers read surface (metaobjects::timers)
    "TimerRegistry", "TimerSnapshotRow", "default_timers", "timed", "open_layer", "get_timer_snapshot",
    "TIMERS_ROUTE_PATH", "TIMERS_READ_PERMISSION", "DEFAULT_TIMERS_TOP",
    "KnownTimer", "TimersGuard", "TimersQueryOptions",
    "create_timers_guard", "timers_router", "mount_timers_route",
]
