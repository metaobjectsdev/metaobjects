"""The systems vocabulary's model rules (ADR-0070 Amendment 5; round 2 design section 4.2):
whole-model checks over core vocabulary that ``metaobjects verify`` runs and the loader never
does. The systems provider registers them, so every project that loads the core providers runs
them; a model that declares no system finds nothing.

apis       An API declared in this repository's own sources has exactly one
           provider: no app's @provides names it, or two do. Runs only when the
           own sources declare a system, so a model that uses the declared-API
           vocabulary without systems (ADR-0066) is unchanged.              ERR_API_NO_PROVIDER
                                                                            ERR_API_TWO_PROVIDERS
           An eventing or batch API an own app provides is carried by
           exactly one resource of that app's system (@carries). A system
           that declares no resource is known only by its contract, and is
           not judged.                                                      ERR_API_NOT_CARRIED
extracts   The extract chain of a job with @extracts: its role (or a group it
           belongs to through @memberOf) holds a grant on the resource (and
           schema) the extracted object's source names; a materialized view it
           extracts is one its role may refresh (maintain: true, or access:
           owner); every field an export of an API the job provides promises is
           on the extracted object, with the same subtype and array-ness.  ERR_EXTRACT_NOT_GRANTED
                                                                            WARN_MATVIEW_NEVER_REFRESHED
                                                                            ERR_EXTRACT_SHAPE_MISMATCH
schedules  A scheduled job's cron line can keep the promise of each export and
           import of a batch API it provides: it runs in every calendar period
           of the @frequency (UTC; a week starts on Monday), and, for an export
           with @availableBy, at or before that time within the period.     ERR_SCHEDULE_BREAKS_PROMISE
security   A browser or device client (app.client) holds no direct resource
           grant (database, bucket, cache, queue, stream, document, search),
           directly or through a @memberOf group.                           ERR_CLIENT_STORE_GRANT
           A running service (app.service) does not run as a role holding
           grant.rdb @access: owner (advisory; keep owner on migrations).   WARN_SERVICE_RUNS_AS_OWNER
           A declared credential is not presented by two or more distinct
           roles of the system (advisory).                                  WARN_CREDENTIAL_SHARED
           A grant.api on an API with more than one operation lists the
           operations it needs in @operations rather than granting all of
           them (advisory).                                                 WARN_GRANT_ALL_OPERATIONS

"Own sources" is every top-level node whose package no dependency owns and that no reference
source alone declares (``MetaRoot.imported_packages`` and ``MetaRoot.reference_nodes``). A
dependency's nodes are its owner's to check.

TypeScript is the reference (``server/typescript/packages/metadata/src/core/systems/systems-rules.ts``);
this port reports the same codes, severities, nodes and message text, as C# and Java do. The
adopted-key advisory of the same design section reads deployments, so it is a delivery-pack rule
in TypeScript, not one of these.

ADR-0039 NAMING INVERSION: Python ``attr()`` is OWN-ONLY, so every read here is
``get_meta_attr()`` (resolving), and members are read with ``children()`` (resolving).
"""
from __future__ import annotations

import calendar
import weakref
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Callable, Iterable, Optional

from ....loader.symbol_table import SymbolTable
from ....model_rules import (
    MODEL_RULE_SEVERITY_ERROR,
    MODEL_RULE_SEVERITY_WARN,
    ModelRuleContext,
    ModelRuleFinding,
)
from ....naming import package_of_resolution_key
from ....naming_refs import _declaring_node_for, effective_package_of, top_level_node_of
from ....shared.base_types import (
    TYPE_API,
    TYPE_APP,
    TYPE_CREDENTIAL,
    TYPE_FIELD,
    TYPE_GRANT,
    TYPE_OBJECT,
    TYPE_OPERATION,
    TYPE_RESOURCE,
    TYPE_ROLE,
    TYPE_SOURCE,
    TYPE_SYSTEM,
)
from ....validation_types import ReferenceFacet
from ...meta_data import MetaData
from ...persistence.source.source_constants import (
    SOURCE_ATTR_KIND,
    SOURCE_ATTR_RESOURCE,
    SOURCE_ATTR_SCHEMA,
    SOURCE_KIND_MATERIALIZED_VIEW,
    SOURCE_SUBTYPE_RDB,
)
from ..api.api_constants import (
    API_SUBTYPE_BATCH,
    API_SUBTYPE_EVENTING,
    AVAILABLE_BY_PATTERNS,
    FREQUENCIES,
    FREQUENCY_DAILY,
    FREQUENCY_HOURLY,
    FREQUENCY_MONTHLY,
    FREQUENCY_WEEKLY,
    OPERATION_ATTR_AVAILABLE_BY,
    OPERATION_ATTR_FREQUENCY,
    OPERATION_ATTR_OUTPUT_REF,
    OPERATION_SUBTYPE_EXPORT,
    OPERATION_SUBTYPE_IMPORT,
)
from .cron import Cron, read_cron
from .systems_constants import (
    APP_ATTR_EXTRACTS,
    APP_ATTR_ON_EVENTS,
    APP_ATTR_ON_FILES,
    APP_ATTR_ON_MESSAGES,
    APP_ATTR_PROVIDES,
    APP_ATTR_RUNS_AS,
    APP_ATTR_SCHEDULE,
    APP_ATTR_TIME_ZONE,
    APP_SUBTYPE_CLIENT,
    APP_SUBTYPE_JOB,
    APP_SUBTYPE_SERVICE,
    GRANT_ACCESS_CONSUME,
    GRANT_ACCESS_MANAGE,
    GRANT_ACCESS_OWNER,
    GRANT_ACCESS_READ,
    GRANT_ACCESS_READ_WRITE,
    GRANT_ATTR_ACCESS,
    GRANT_ATTR_API,
    GRANT_ATTR_CREDENTIAL,
    GRANT_ATTR_MAINTAIN,
    GRANT_ATTR_OPERATIONS,
    GRANT_ATTR_RESOURCE,
    GRANT_ATTR_SCHEMA,
    GRANT_SUBTYPE_API,
    GRANT_SUBTYPE_OBJECT_STORE,
    GRANT_SUBTYPE_QUEUE,
    GRANT_SUBTYPE_RDB,
    GRANT_SUBTYPE_STREAM,
    RESOURCE_ATTR_CARRIES,
    ROLE_ATTR_CREDENTIAL,
    ROLE_ATTR_MEMBER_OF,
)

# ---------------------------------------------------------------------------
# Codes and rule ids
# ---------------------------------------------------------------------------

#: An API declared in the own sources that no app provides.
ERR_API_NO_PROVIDER = "ERR_API_NO_PROVIDER"
#: An API declared in the own sources that two or more apps provide.
ERR_API_TWO_PROVIDERS = "ERR_API_TWO_PROVIDERS"
#: An eventing or batch API an own app provides that no resource, or several, of its system carry.
ERR_API_NOT_CARRIED = "ERR_API_NOT_CARRIED"
#: A job extracts an object from a resource its role holds no grant on.
ERR_EXTRACT_NOT_GRANTED = "ERR_EXTRACT_NOT_GRANTED"
#: A job extracts a materialized view its role may not refresh.
WARN_MATVIEW_NEVER_REFRESHED = "WARN_MATVIEW_NEVER_REFRESHED"
#: An export of an API a job provides promises a field the extracted object lacks or types otherwise.
ERR_EXTRACT_SHAPE_MISMATCH = "ERR_EXTRACT_SHAPE_MISMATCH"
#: A job's schedule cannot keep the frequency or the time an export or import of its API promises.
ERR_SCHEDULE_BREAKS_PROMISE = "ERR_SCHEDULE_BREAKS_PROMISE"
#: An ``app.client`` runs as a role that holds a grant on a backing resource (database, bucket, cache, etc.).
ERR_CLIENT_STORE_GRANT = "ERR_CLIENT_STORE_GRANT"
#: An ``app.service`` runs as a role that holds ``grant.rdb @access: owner``.
WARN_SERVICE_RUNS_AS_OWNER = "WARN_SERVICE_RUNS_AS_OWNER"
#: A declared credential is presented by two or more distinct roles of its system.
WARN_CREDENTIAL_SHARED = "WARN_CREDENTIAL_SHARED"
#: A ``grant.api`` omits ``@operations`` on an API that declares more than one operation.
WARN_GRANT_ALL_OPERATIONS = "WARN_GRANT_ALL_OPERATIONS"
#: A job declares a trigger (@onMessages, @onEvents or @onFiles) without the grant that lets its role consume or read the target.
ERR_TRIGGER_NOT_GRANTED = "ERR_TRIGGER_NOT_GRANTED"

SYSTEMS_RULE_APIS = "apis"
SYSTEMS_RULE_EXTRACTS = "extracts"
SYSTEMS_RULE_SCHEDULES = "schedules"
SYSTEMS_RULE_SECURITY = "security"
SYSTEMS_RULE_TRIGGERS = "triggers"

# ---------------------------------------------------------------------------
# Reading the model
# ---------------------------------------------------------------------------


def _ref_list(node: MetaData, attr: str) -> list[str]:
    """The string entries of a string or string-array attribute (absent: none)."""
    # ADR-0039: resolving, so an inherited value counts.
    value = node.get_meta_attr(attr)
    if isinstance(value, str):
        return [value] if value else []
    if isinstance(value, (list, tuple)):
        return [v for v in value if isinstance(v, str)]
    return []


def _string_attr(node: MetaData, attr: str) -> Optional[str]:
    value = node.get_meta_attr(attr)
    return value if isinstance(value, str) and value else None


#: One symbol table per frozen model, built at its first lookup.
_TABLES: "weakref.WeakKeyDictionary[MetaData, SymbolTable]" = weakref.WeakKeyDictionary()


def _table_for(root: MetaData) -> SymbolTable:
    if not root.frozen:
        return SymbolTable.build(root)
    table = _TABLES.get(root)
    if table is None:
        table = SymbolTable.build(root)
        _TABLES[root] = table
    return table


def _resolve(from_: MetaData, attr: str, reference: str, type_: str) -> Optional[MetaData]:
    """The node *reference*, a value of *from_*'s *attr*, names among nodes of *type_*."""
    # ADR-0059 R3: an inherited reference is looked up from the node that declares it, in its package.
    declarer = _declaring_node_for(from_, attr)
    top = top_level_node_of(declarer)
    root = top.parent
    if root is None:
        return None
    found = _table_for(root).lookup(declarer, reference, ReferenceFacet(type_), effective_package_of(top))
    if found.ambiguous is not None:
        return None
    target = found.target
    return target if target is not None and target.type == type_ else None


def _resolve_first(from_: MetaData, attr: str, type_: str) -> Optional[MetaData]:
    refs = _ref_list(from_, attr)
    return _resolve(from_, attr, refs[0], type_) if refs else None


def _resolve_all(from_: MetaData, attr: str, type_: str) -> list[MetaData]:
    """Every value of *attr* on *from_* that resolves to a node of *type_*, in order, each once."""
    out: list[MetaData] = []
    for reference in _ref_list(from_, attr):
        node = _resolve(from_, attr, reference, type_)
        if node is not None and not any(n is node for n in out):
            out.append(node)
    return out


def is_own_top_level(root: MetaData, top: MetaData) -> bool:
    """Whether a top-level node is the repository's own: its package is owned by no
    dependency, and it is not declared only in reference sources."""
    key = top.resolution_key()
    imported: frozenset[str] = getattr(root, "imported_packages", frozenset())
    reference: frozenset[str] = getattr(root, "reference_nodes", frozenset())
    return package_of_resolution_key(key) not in imported and key not in reference


def _is_own(root: MetaData, node: MetaData) -> bool:
    return is_own_top_level(root, top_level_node_of(node))


def _top_level(root: MetaData) -> list[MetaData]:
    # ADR-0039 sanctioned own: the metadata root has no super chain, so its own children are its nodes.
    return list(root.own_children())


def _systems(root: MetaData) -> list[MetaData]:
    return [n for n in _top_level(root) if n.type == TYPE_SYSTEM]


def _members_of(system: MetaData, type_: str) -> list[MetaData]:
    # ADR-0039: resolving, the system's effective members.
    return [c for c in system.children() if c.type == type_]


def _address(node: MetaData) -> str:
    """How a node is named in a message: ``pkg::System.child`` under a system, else its resolution key."""
    top = top_level_node_of(node)
    return top.resolution_key() if node is top else f"{top.resolution_key()}.{node.name}"


def _kind(node: MetaData) -> str:
    return f"{node.type}.{node.sub_type}"


def _finding(severity: str, code: str, node: MetaData, message: str) -> ModelRuleFinding:
    return ModelRuleFinding(severity, code, message, node=node)


# ---------------------------------------------------------------------------
# apis
# ---------------------------------------------------------------------------


def _providers_by_api(root: MetaData) -> dict[int, list[MetaData]]:
    """The apps of the whole model that provide each API (keyed by the API's identity), in load order."""
    out: dict[int, list[MetaData]] = {}
    for system in _systems(root):
        for app in _members_of(system, TYPE_APP):
            for api in _resolve_all(app, APP_ATTR_PROVIDES, TYPE_API):
                out.setdefault(id(api), []).append(app)
    return out


def _carrier_words(sub_type: str) -> str:
    if sub_type == API_SUBTYPE_BATCH:
        return "the resource.objectStore its files sit in"
    return "the resource.stream or resource.queue its events travel on"


def apis_findings(root: MetaData) -> list[ModelRuleFinding]:
    out: list[ModelRuleFinding] = []
    if not any(_is_own(root, s) for s in _systems(root)):
        return out
    providers = _providers_by_api(root)
    for api in _top_level(root):
        if api.type != TYPE_API or not _is_own(root, api):
            continue
        apps = providers.get(id(api), [])
        if not apps:
            out.append(
                _finding(
                    MODEL_RULE_SEVERITY_ERROR,
                    ERR_API_NO_PROVIDER,
                    api,
                    f'{_kind(api)} "{api.resolution_key()}" has no provider: no app names it in '
                    f"@{APP_ATTR_PROVIDES}. Add it to the @{APP_ATTR_PROVIDES} of the app that serves it.",
                )
            )
        elif len(apps) > 1:
            out.append(
                _finding(
                    MODEL_RULE_SEVERITY_ERROR,
                    ERR_API_TWO_PROVIDERS,
                    api,
                    f'{_kind(api)} "{api.resolution_key()}" has {len(apps)} providers '
                    f"({', '.join(_address(a) for a in apps)}); an API has one. "
                    f"Remove it from the @{APP_ATTR_PROVIDES} of all but one.",
                )
            )
    for system in _systems(root):
        if not _is_own(root, system):
            continue
        resources = _members_of(system, TYPE_RESOURCE)
        # A system that declares no resource is known only by its contract (a stub written for a
        # party that publishes no metadata): where it keeps its files and events is not modelled.
        if not resources:
            continue
        for app in _members_of(system, TYPE_APP):
            for api in _resolve_all(app, APP_ATTR_PROVIDES, TYPE_API):
                if api.sub_type not in (API_SUBTYPE_EVENTING, API_SUBTYPE_BATCH):
                    continue
                carriers = [
                    r for r in resources
                    if any(a is api for a in _resolve_all(r, RESOURCE_ATTR_CARRIES, TYPE_API))
                ]
                if len(carriers) == 1:
                    continue
                if not carriers:
                    said = (
                        f'no resource of system "{system.resolution_key()}" carries it. '
                        f"Name it in the @{RESOURCE_ATTR_CARRIES} of {_carrier_words(api.sub_type)}."
                    )
                else:
                    said = (
                        f'{len(carriers)} resources of system "{system.resolution_key()}" carry it '
                        f"({', '.join(_address(c) for c in carriers)}); one carries it. "
                        f"Remove it from the @{RESOURCE_ATTR_CARRIES} of all but one."
                    )
                out.append(
                    _finding(
                        MODEL_RULE_SEVERITY_ERROR,
                        ERR_API_NOT_CARRIED,
                        app,
                        f'app "{_address(app)}" provides {_kind(api)} "{api.resolution_key()}", and {said}',
                    )
                )
    return out


# ---------------------------------------------------------------------------
# extracts
# ---------------------------------------------------------------------------


def _own_jobs(root: MetaData) -> list[MetaData]:
    """The jobs of the own systems, in load order."""
    return [
        app
        for s in _systems(root)
        if _is_own(root, s)
        for app in _members_of(s, TYPE_APP)
        if app.sub_type == APP_SUBTYPE_JOB
    ]


def _source_resource(obj: MetaData) -> Optional[tuple[MetaData, MetaData]]:
    """The first source of *obj* that names a resource, with that resource."""
    # ADR-0039: resolving, the object's effective sources.
    for source in obj.children():
        if source.type != TYPE_SOURCE:
            continue
        resource = _resolve_first(source, SOURCE_ATTR_RESOURCE, TYPE_RESOURCE)
        if resource is not None:
            return source, resource
    return None


def _roles_held_by(role: MetaData, seen: Optional[list[MetaData]] = None) -> list[MetaData]:
    """*role* and every group it belongs to, directly or through other groups, each once."""
    if seen is None:
        seen = []
    if any(r is role for r in seen):
        return seen
    seen.append(role)
    for group in _resolve_all(role, ROLE_ATTR_MEMBER_OF, TYPE_ROLE):
        _roles_held_by(group, seen)
    return seen


def _grants_covering(role: MetaData, resource: MetaData, source: MetaData) -> list[MetaData]:
    """The grants of *role* (and of its groups) on *resource* that cover *source*'s schema (a
    grant with no schema covers every one)."""
    schema = _string_attr(source, SOURCE_ATTR_SCHEMA)
    out: list[MetaData] = []
    for r in _roles_held_by(role):
        # ADR-0039: resolving, the grants each role effectively holds.
        for g in r.children():
            if g.type != TYPE_GRANT or g.sub_type == GRANT_SUBTYPE_API:
                continue
            on = _resolve_first(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE)
            if on is None or on is not resource:
                continue
            if g.sub_type == GRANT_SUBTYPE_RDB:
                granted = _string_attr(g, GRANT_ATTR_SCHEMA)
                if granted is not None and granted != schema:
                    continue
            out.append(g)
    return out


def _shape(f: MetaData) -> str:
    """A field's shape, for comparison and messages: its subtype, with ``[]`` when it is an array."""
    return f"{f.sub_type}{'[]' if f.resolved_is_array() else ''}"


def _fields_by_name(obj: MetaData) -> dict[str, MetaData]:
    # ADR-0039: resolving, so inherited fields count.
    out: dict[str, MetaData] = {}
    for f in obj.children():
        if f.type == TYPE_FIELD:
            out[f.name] = f
    return out


def _check_grant_and_refresh(job: MetaData, obj: MetaData, out: list[ModelRuleFinding]) -> None:
    role = _resolve_first(job, APP_ATTR_RUNS_AS, TYPE_ROLE)
    found = _source_resource(obj)
    if role is None or found is None:
        return
    source, resource = found
    grants = _grants_covering(role, resource, source)
    schema = _string_attr(source, SOURCE_ATTR_SCHEMA)
    where = f'resource "{_address(resource)}"' + ("" if schema is None else f" (schema {schema})")
    if not grants:
        out.append(
            _finding(
                MODEL_RULE_SEVERITY_ERROR,
                ERR_EXTRACT_NOT_GRANTED,
                job,
                f'job "{_address(job)}" extracts "{obj.resolution_key()}" from {where}, and its role '
                f'"{_address(role)}" holds no grant on it. Add a grant.{resource.sub_type} on it to role '
                f'"{_address(role)}".',
            )
        )
        return
    if source.sub_type != SOURCE_SUBTYPE_RDB or _string_attr(source, SOURCE_ATTR_KIND) != SOURCE_KIND_MATERIALIZED_VIEW:
        return
    refreshes = any(
        g.get_meta_attr(GRANT_ATTR_MAINTAIN) is True or g.get_meta_attr(GRANT_ATTR_ACCESS) == GRANT_ACCESS_OWNER
        for g in grants
    )
    if not refreshes:
        out.append(
            _finding(
                MODEL_RULE_SEVERITY_WARN,
                WARN_MATVIEW_NEVER_REFRESHED,
                job,
                f'job "{_address(job)}" extracts the materialized view "{obj.resolution_key()}", and its role '
                f'"{_address(role)}" may not refresh it (no grant on {where} with @{GRANT_ATTR_MAINTAIN}: true or '
                f"@{GRANT_ATTR_ACCESS}: {GRANT_ACCESS_OWNER}), so the job reads it as last refreshed. "
                f"Add @{GRANT_ATTR_MAINTAIN}: true to the grant if the job should refresh it first.",
            )
        )


def _check_shapes(job: MetaData, obj: MetaData, out: list[ModelRuleFinding]) -> None:
    have = _fields_by_name(obj)
    for api in _resolve_all(job, APP_ATTR_PROVIDES, TYPE_API):
        if api.sub_type != API_SUBTYPE_BATCH:
            continue
        # ADR-0039: resolving, the API's effective operations.
        for op in api.children():
            if op.type != TYPE_OPERATION or op.sub_type != OPERATION_SUBTYPE_EXPORT:
                continue
            promised = _resolve_first(op, OPERATION_ATTR_OUTPUT_REF, TYPE_OBJECT)
            if promised is None:
                continue
            for want in _fields_by_name(promised).values():
                got = have.get(want.name)
                if got is not None and _shape(got) == _shape(want):
                    continue
                has = "has no such field" if got is None else f"has it as {_shape(got)}"
                out.append(
                    _finding(
                        MODEL_RULE_SEVERITY_ERROR,
                        ERR_EXTRACT_SHAPE_MISMATCH,
                        job,
                        f'job "{_address(job)}" extracts "{obj.resolution_key()}" for export '
                        f'"{api.resolution_key()}.{op.name}", which promises field "{want.name}" '
                        f'({_shape(want)}); "{obj.resolution_key()}" {has}.',
                    )
                )


def extracts_findings(root: MetaData) -> list[ModelRuleFinding]:
    out: list[ModelRuleFinding] = []
    for job in _own_jobs(root):
        obj = _resolve_first(job, APP_ATTR_EXTRACTS, TYPE_OBJECT)
        if obj is None:
            continue
        _check_grant_and_refresh(job, obj, out)
        _check_shapes(job, obj, out)
    return out


# ---------------------------------------------------------------------------
# schedules
# ---------------------------------------------------------------------------

#: The span every period is judged over: two whole years, one of them a leap year, so every
#: weekday falls on every date and every month length occurs.
_SPAN_START = date(2027, 1, 1)
_SPAN_END = date(2029, 1, 1)
_WEEKDAY_NAMES = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")


@dataclass(frozen=True)
class _Stretch:
    """One stretch of one day, in minutes from midnight, both ends included."""

    day: date
    from_: int
    to: int


def _runs_on_day(c: Cron, day: date) -> bool:
    """Whether the cron runs on *day*: both day fields restricted means either may match (cron's rule)."""
    if c.month is not None and day.month not in c.month:
        return False
    by_date = c.day is None or day.day in c.day
    by_weekday = c.weekday is None or day.isoweekday() in c.weekday
    if c.day is not None and c.weekday is not None:
        return by_date or by_weekday
    return by_date and by_weekday


def _runs_within(c: Cron, s: _Stretch) -> bool:
    if not _runs_on_day(c, s.day):
        return False
    for h in range(s.from_ // 60, s.to // 60 + 1):
        if c.hour is not None and h not in c.hour:
            continue
        for m in range(60) if c.minute is None else c.minute:
            t = h * 60 + m
            if s.from_ <= t <= s.to:
                return True
    return False


def _minutes_of(hhmm: str) -> int:
    hours, minutes = hhmm.split(":")
    return int(hours) * 60 + int(minutes)


def _full_days(first: date, count: int) -> list[_Stretch]:
    return [_Stretch(first + timedelta(days=i), 0, 1439) for i in range(count)]


def _windows(frequency: str, by: Optional[str]) -> list[list[_Stretch]]:
    """Each period of *frequency* in the span, as the stretches a run must fall in: the whole
    period, or, with *by*, the period's start up to that time. Hourly and daily windows lie in
    one day; weekly and monthly ones may cover several."""
    out: list[list[_Stretch]] = []
    day = _SPAN_START
    while day < _SPAN_END:
        if frequency == FREQUENCY_HOURLY:
            minute = 59 if by is None else int(by[1:])
            for h in range(24):
                out.append([_Stretch(day, h * 60, h * 60 + minute)])
        elif frequency == FREQUENCY_DAILY:
            out.append([_Stretch(day, 0, 1439 if by is None else _minutes_of(by))])
        elif frequency == FREQUENCY_WEEKLY:
            if day.isoweekday() == 1 and day + timedelta(days=7) <= _SPAN_END:
                if by is None:
                    out.append(_full_days(day, 7))
                else:
                    name, hhmm = by.split(" ")
                    offset = _WEEKDAY_NAMES.index(name)
                    out.append([*_full_days(day, offset), _Stretch(day + timedelta(days=offset), 0, _minutes_of(hhmm))])
        elif frequency == FREQUENCY_MONTHLY:
            if day.day == 1:
                length = calendar.monthrange(day.year, day.month)[1]
                if by is None:
                    out.append(_full_days(day, length))
                else:
                    dom, hhmm = by.split(" ")
                    offset = int(dom) - 1
                    out.append([*_full_days(day, offset), _Stretch(day + timedelta(days=offset), 0, _minutes_of(hhmm))])
        day += timedelta(days=1)
    return out


def _period(frequency: str) -> str:
    if frequency == FREQUENCY_HOURLY:
        return "hour"
    if frequency == FREQUENCY_DAILY:
        return "day"
    if frequency == FREQUENCY_WEEKLY:
        return "week (Monday to Sunday, UTC)"
    return "month"


def _breach(cron: Cron, frequency: str, by: Optional[str]) -> Optional[str]:
    """Why *cron* cannot keep *frequency* (by *by*), or ``None`` when it can."""

    def keeps(windows: list[list[_Stretch]]) -> bool:
        return all(any(_runs_within(cron, s) for s in w) for w in windows)

    if not keeps(_windows(frequency, None)):
        return f"it does not run every {_period(frequency)}"
    if by is not None and not keeps(_windows(frequency, by)):
        return f"it does not run by {by} every {_period(frequency)}"
    return None


_UTC_TIME_ZONE = "UTC"


def schedules_findings(root: MetaData) -> list[ModelRuleFinding]:
    out: list[ModelRuleFinding] = []
    for job in _own_jobs(root):
        schedule = _string_attr(job, APP_ATTR_SCHEDULE)
        if schedule is None:
            continue
        # A schedule with no one meaning is not judged: the platform packs refuse it with the reason.
        cron = read_cron(schedule).cron
        if cron is None:
            continue
        zone = _string_attr(job, APP_ATTR_TIME_ZONE)
        # An export's @availableBy is a UTC time and is not judged against a schedule in another zone (ADR-0070).
        utc = zone is None or zone == _UTC_TIME_ZONE
        for api in _resolve_all(job, APP_ATTR_PROVIDES, TYPE_API):
            if api.sub_type != API_SUBTYPE_BATCH:
                continue
            # ADR-0039: resolving, the API's effective operations.
            for op in api.children():
                if op.type != TYPE_OPERATION or op.sub_type not in (OPERATION_SUBTYPE_EXPORT, OPERATION_SUBTYPE_IMPORT):
                    continue
                frequency = _string_attr(op, OPERATION_ATTR_FREQUENCY)
                if frequency is None or frequency not in FREQUENCIES:
                    continue
                raw = _string_attr(op, OPERATION_ATTR_AVAILABLE_BY) if op.sub_type == OPERATION_SUBTYPE_EXPORT else None
                # A malformed @availableBy is the loader's to refuse; here it is read only in its own form.
                by = raw if utc and raw is not None and AVAILABLE_BY_PATTERNS[frequency].fullmatch(raw) else None
                why = _breach(cron, frequency, by)
                if why is None:
                    continue
                if op.sub_type == OPERATION_SUBTYPE_EXPORT:
                    promise = (
                        f'export "{api.resolution_key()}.{op.name}" promises a file {frequency}'
                        + ("" if by is None else f", by {by} UTC")
                    )
                else:
                    promise = f'import "{api.resolution_key()}.{op.name}" expects a file {frequency}'
                out.append(
                    _finding(
                        MODEL_RULE_SEVERITY_ERROR,
                        ERR_SCHEDULE_BREAKS_PROMISE,
                        job,
                        f'job "{_address(job)}" runs on "{schedule}", and {promise}: {why}. '
                        "Change the schedule or the promise.",
                    )
                )
    return out


# ---------------------------------------------------------------------------
# security
# ---------------------------------------------------------------------------


def _held_grants(role: MetaData) -> list[MetaData]:
    """Every grant (resolving, ADR-0039) held by *role* or any group it belongs to via ``@memberOf``."""
    out: list[MetaData] = []
    for held in _roles_held_by(role):
        for c in held.children():
            if c.type == TYPE_GRANT:
                out.append(c)
    return out


def _presented_credentials(role: MetaData) -> list[MetaData]:
    """Distinct declared credentials *role* presents directly (``role @credential``) or on any ``grant.api``."""
    out: list[MetaData] = []

    def add(cred: Optional[MetaData]) -> None:
        if cred is not None and not any(c is cred for c in out):
            out.append(cred)

    add(_resolve_first(role, ROLE_ATTR_CREDENTIAL, TYPE_CREDENTIAL))
    # ADR-0039: resolving, the grants the role effectively holds.
    for g in role.children():
        if g.type == TYPE_GRANT and g.sub_type == GRANT_SUBTYPE_API:
            add(_resolve_first(g, GRANT_ATTR_CREDENTIAL, TYPE_CREDENTIAL))
    return out


def security_findings(root: MetaData) -> list[ModelRuleFinding]:
    out: list[ModelRuleFinding] = []
    for system in _systems(root):
        if not _is_own(root, system):
            continue
        apps = _members_of(system, TYPE_APP)
        roles = _members_of(system, TYPE_ROLE)

        # 1. A browser/device client must not hold a direct grant on a backing resource.
        for app in apps:
            if app.sub_type != APP_SUBTYPE_CLIENT:
                continue
            role = _resolve_first(app, APP_ATTR_RUNS_AS, TYPE_ROLE)
            if role is None:
                continue
            for g in _held_grants(role):
                if g.sub_type == GRANT_SUBTYPE_API:
                    continue
                resource = _resolve_first(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE)
                if resource is None:
                    continue
                out.append(
                    _finding(
                        MODEL_RULE_SEVERITY_ERROR,
                        ERR_CLIENT_STORE_GRANT,
                        app,
                        f'client app "{_address(app)}" runs as role "{_address(role)}", which holds a '
                        f'{_kind(g)} on resource "{_address(resource)}". A browser or device client '
                        f"cannot safely hold a store credential; remove the resource grant and call a "
                        f"service API with grant.api instead.",
                    )
                )

        # 2. A long-running service should not run as a schema owner.
        for app in apps:
            if app.sub_type != APP_SUBTYPE_SERVICE:
                continue
            role = _resolve_first(app, APP_ATTR_RUNS_AS, TYPE_ROLE)
            if role is None:
                continue
            for g in _held_grants(role):
                if g.sub_type != GRANT_SUBTYPE_RDB or g.get_meta_attr(GRANT_ATTR_ACCESS) != GRANT_ACCESS_OWNER:
                    continue
                resource = _resolve_first(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE)
                if resource is None:
                    continue
                schema = _string_attr(g, GRANT_ATTR_SCHEMA)
                where = f'resource "{_address(resource)}"' + ("" if schema is None else f" (schema {schema})")
                out.append(
                    _finding(
                        MODEL_RULE_SEVERITY_WARN,
                        WARN_SERVICE_RUNS_AS_OWNER,
                        app,
                        f'service "{_address(app)}" runs as role "{_address(role)}", which holds '
                        f"@{GRANT_ATTR_ACCESS}: {GRANT_ACCESS_OWNER} on {where}. A running service "
                        f"should hold readWrite or read; keep @{GRANT_ATTR_ACCESS}: {GRANT_ACCESS_OWNER} "
                        f"on a separate migration role.",
                    )
                )

        # 3. A declared credential shared by two or more distinct roles.
        holders_by_cred: dict[int, list[MetaData]] = {}
        for role in roles:
            for cred in _presented_credentials(role):
                holders_by_cred.setdefault(id(cred), []).append(role)
        for cred in _members_of(system, TYPE_CREDENTIAL):
            holders = holders_by_cred.get(id(cred), [])
            if len(holders) <= 1:
                continue
            out.append(
                _finding(
                    MODEL_RULE_SEVERITY_WARN,
                    WARN_CREDENTIAL_SHARED,
                    cred,
                    f'credential "{_address(cred)}" is shared by {len(holders)} roles '
                    f"({', '.join(_address(r) for r in holders)}). Give each identity its own "
                    f"credential so one can be rotated or revoked without affecting the others.",
                )
            )

        # 4. A grant.api omitting @operations on an API with more than one operation.
        for role in roles:
            # ADR-0039: resolving, the grants the role effectively holds.
            for g in role.children():
                if g.type != TYPE_GRANT or g.sub_type != GRANT_SUBTYPE_API:
                    continue
                if _ref_list(g, GRANT_ATTR_OPERATIONS):
                    continue
                api = _resolve_first(g, GRANT_ATTR_API, TYPE_API)
                if api is None:
                    continue
                # ADR-0039: resolving, the API's effective operations.
                ops = [c for c in api.children() if c.type == TYPE_OPERATION]
                if len(ops) <= 1:
                    continue
                out.append(
                    _finding(
                        MODEL_RULE_SEVERITY_WARN,
                        WARN_GRANT_ALL_OPERATIONS,
                        role,
                        f'role "{_address(role)}" holds a grant.api on "{api.resolution_key()}" with no '
                        f"@{GRANT_ATTR_OPERATIONS}, granting all {len(ops)} operations. List the "
                        f"operations this role needs in @{GRANT_ATTR_OPERATIONS}.",
                    )
                )
    return out


# ---------------------------------------------------------------------------
# triggers
# ---------------------------------------------------------------------------

_OBJECT_STORE_READ_ACCESSES = (GRANT_ACCESS_READ, GRANT_ACCESS_READ_WRITE, GRANT_ACCESS_MANAGE)


def _resolve_on_events(job: MetaData) -> list[tuple[MetaData, MetaData]]:
    out: list[tuple[MetaData, MetaData]] = []
    declarer = _declaring_node_for(job, APP_ATTR_ON_EVENTS)
    top = top_level_node_of(declarer)
    root = top.parent
    if root is None:
        return out
    table = _table_for(root)
    pkg = effective_package_of(top)
    facet = ReferenceFacet(TYPE_OPERATION)
    for reference in _ref_list(job, APP_ATTR_ON_EVENTS):
        found = table.lookup(declarer, reference, facet, pkg)
        if found.ambiguous is not None or not found.path or len(found.path) < 2:
            continue
        api = found.path[-2]
        ev = found.path[-1]
        if api.type != TYPE_API or ev.type != TYPE_OPERATION:
            continue
        if not any(a is api and e is ev for a, e in out):
            out.append((api, ev))
    return out


def triggers_findings(root: MetaData) -> list[ModelRuleFinding]:
    out: list[ModelRuleFinding] = []
    for job in _own_jobs(root):
        queues = _resolve_all(job, APP_ATTR_ON_MESSAGES, TYPE_RESOURCE)
        events = _resolve_on_events(job)
        stores = _resolve_all(job, APP_ATTR_ON_FILES, TYPE_RESOURCE)
        if not queues and not events and not stores:
            continue

        role = _resolve_first(job, APP_ATTR_RUNS_AS, TYPE_ROLE)
        grants = [] if role is None else _held_grants(role)

        for queue in queues:
            allowed = any(
                g.sub_type == GRANT_SUBTYPE_QUEUE
                and _resolve_first(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE) is queue
                and _string_attr(g, GRANT_ATTR_ACCESS) == GRANT_ACCESS_CONSUME
                for g in grants
            )
            if allowed:
                continue
            if role is None:
                msg = (
                    f'job "{_address(job)}" triggers on queue "{_address(queue)}" (@{APP_ATTR_ON_MESSAGES}), '
                    f"and declares no @{APP_ATTR_RUNS_AS} role to consume it. Give the job a @{APP_ATTR_RUNS_AS} "
                    f'role holding grant.queue @{GRANT_ATTR_ACCESS}: {GRANT_ACCESS_CONSUME} on "{_address(queue)}".'
                )
            else:
                msg = (
                    f'job "{_address(job)}" triggers on queue "{_address(queue)}" (@{APP_ATTR_ON_MESSAGES}), '
                    f'and its role "{_address(role)}" holds no grant.queue with @{GRANT_ATTR_ACCESS}: '
                    f"{GRANT_ACCESS_CONSUME} on it. Add grant.queue @{GRANT_ATTR_ACCESS}: {GRANT_ACCESS_CONSUME} "
                    f'on "{_address(queue)}" to role "{_address(role)}".'
                )
            out.append(_finding(MODEL_RULE_SEVERITY_ERROR, ERR_TRIGGER_NOT_GRANTED, job, msg))

        for api, ev in events:
            event_address = f"{api.resolution_key()}.{ev.name}"
            via_api = any(
                g.sub_type == GRANT_SUBTYPE_API
                and _resolve_first(g, GRANT_ATTR_API, TYPE_API) is api
                and (not (ops := _ref_list(g, GRANT_ATTR_OPERATIONS)) or ev.name in ops)
                for g in grants
            )
            via_carrier = any(
                g.sub_type in (GRANT_SUBTYPE_STREAM, GRANT_SUBTYPE_QUEUE)
                and _string_attr(g, GRANT_ATTR_ACCESS) == GRANT_ACCESS_CONSUME
                and (res := _resolve_first(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE)) is not None
                and any(a is api for a in _resolve_all(res, RESOURCE_ATTR_CARRIES, TYPE_API))
                for g in grants
            )
            if via_api or via_carrier:
                continue
            if role is None:
                msg = (
                    f'job "{_address(job)}" triggers on event "{event_address}" (@{APP_ATTR_ON_EVENTS}), '
                    f"and declares no @{APP_ATTR_RUNS_AS} role to consume it. Give the job a @{APP_ATTR_RUNS_AS} "
                    f'role holding a grant.api covering "{event_address}" or a consuming grant.stream / '
                    f'grant.queue on the resource carrying "{api.resolution_key()}".'
                )
            else:
                msg = (
                    f'job "{_address(job)}" triggers on event "{event_address}" (@{APP_ATTR_ON_EVENTS}), '
                    f'and its role "{_address(role)}" holds no grant that consumes it. Add a grant.api covering '
                    f'"{event_address}" (or a grant.stream / grant.queue with @{GRANT_ATTR_ACCESS}: '
                    f'{GRANT_ACCESS_CONSUME} on its carrying resource) to role "{_address(role)}".'
                )
            out.append(_finding(MODEL_RULE_SEVERITY_ERROR, ERR_TRIGGER_NOT_GRANTED, job, msg))

        for store in stores:
            allowed = any(
                g.sub_type == GRANT_SUBTYPE_OBJECT_STORE
                and _resolve_first(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE) is store
                and _string_attr(g, GRANT_ATTR_ACCESS) in _OBJECT_STORE_READ_ACCESSES
                for g in grants
            )
            if allowed:
                continue
            if role is None:
                msg = (
                    f'job "{_address(job)}" triggers on object store "{_address(store)}" (@{APP_ATTR_ON_FILES}), '
                    f"and declares no @{APP_ATTR_RUNS_AS} role to read it. Give the job a @{APP_ATTR_RUNS_AS} "
                    f'role holding grant.objectStore with read access on "{_address(store)}".'
                )
            else:
                msg = (
                    f'job "{_address(job)}" triggers on object store "{_address(store)}" (@{APP_ATTR_ON_FILES}), '
                    f'and its role "{_address(role)}" holds no grant.objectStore with read access '
                    f"({', '.join(_OBJECT_STORE_READ_ACCESSES)}) on it. Add a reading grant.objectStore "
                    f'on "{_address(store)}" to role "{_address(role)}".'
                )
            out.append(_finding(MODEL_RULE_SEVERITY_ERROR, ERR_TRIGGER_NOT_GRANTED, job, msg))
    return out


# ---------------------------------------------------------------------------
# The rules the systems provider registers, in order
# ---------------------------------------------------------------------------


class _Rule:
    def __init__(self, id_: str, description: str, check: Callable[[MetaData], list[ModelRuleFinding]]) -> None:
        self.id = id_
        self.description = description
        self._check = check

    def check(self, root: MetaData, context: ModelRuleContext) -> Iterable[ModelRuleFinding]:
        return self._check(root)


APIS_RULE = _Rule(
    SYSTEMS_RULE_APIS,
    "ADR-0070: an API declared in this repository's own sources has exactly one provider, and an "
    "eventing or batch API an own app provides is carried by exactly one resource of its system.",
    apis_findings,
)

EXTRACTS_RULE = _Rule(
    SYSTEMS_RULE_EXTRACTS,
    "ADR-0070: a job that extracts an object may read it, may refresh a materialized view it reads, "
    "and finds on it every field the exports of its API promise.",
    extracts_findings,
)

SCHEDULES_RULE = _Rule(
    SYSTEMS_RULE_SCHEDULES,
    "ADR-0070: a scheduled job runs often enough, and early enough, to keep each export and import "
    "of the batch APIs it provides.",
    schedules_findings,
)

SECURITY_RULE = _Rule(
    SYSTEMS_RULE_SECURITY,
    "ADR-0070: a client app holds no backing-store grant, a running service does not own a database "
    "schema, a declared credential is not shared by two roles, and a grant.api over a multi-operation "
    "API names its operations.",
    security_findings,
)

TRIGGERS_RULE = _Rule(
    SYSTEMS_RULE_TRIGGERS,
    "ADR-0070 Amendment 9: a job with @onMessages, @onEvents or @onFiles runs as a role holding the "
    "grant that lets it consume or read each trigger target.",
    triggers_findings,
)

#: The systems provider's rules, in registration order.
SYSTEMS_RULES = (APIS_RULE, EXTRACTS_RULE, SCHEDULES_RULE, SECURITY_RULE, TRIGGERS_RULE)
