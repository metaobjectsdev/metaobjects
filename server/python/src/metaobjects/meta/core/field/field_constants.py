"""Field subtype vocabulary (colocated)."""
from ....shared.base_types import SUBTYPE_BASE

FIELD_SUBTYPE_STRING = "string"
FIELD_SUBTYPE_INT = "int"
FIELD_SUBTYPE_LONG = "long"
FIELD_SUBTYPE_DOUBLE = "double"
FIELD_SUBTYPE_FLOAT = "float"
FIELD_SUBTYPE_BOOLEAN = "boolean"
FIELD_SUBTYPE_DATE = "date"
FIELD_SUBTYPE_TIMESTAMP = "timestamp"
FIELD_SUBTYPE_TIME = "time"
FIELD_SUBTYPE_DECIMAL = "decimal"
FIELD_SUBTYPE_OBJECT = "object"
# An open-keyed map (dict[str, V] / Record<string,V>) stored in a single jsonb
# column. Keys are always strings; the value type is set by @valueType (a scalar
# field subtype) or @objectRef (a value-object). Mirrors TS FIELD_SUBTYPE_MAP.
FIELD_SUBTYPE_MAP = "map"
FIELD_SUBTYPE_CURRENCY = "currency"
FIELD_SUBTYPE_ENUM = "enum"
# R6 Plan 2a — field.uuid is a logical identity scalar (ADR-0013). String-backed
# on the wire (lowercase-canonical UUID string); the idiomatic native binding
# (Python uuid.UUID) is a build-time codegen concern. A bare scalar like
# field.long: no required attrs, no loader value-validation.
FIELD_SUBTYPE_UUID = "uuid"
# ADR-0036/0037 Wave 3 — field.uri: a URI/URL string. A concept WITH a native
# type + behavior → a subtype (NOT a @stringFormat). String-backed on the wire;
# the idiomatic native binding (Python urllib.parse / a URL-validated str) is a
# build-time codegen concern. DB column is text (Postgres has no uri type). Ships
# WITHOUT @kind in v1 (the native type subsumes url/urn). Mirrors TS FIELD_SUBTYPE_URI.
FIELD_SUBTYPE_URI = "uri"
# ADR-0036/0037 Wave 3 — field.inet: an IP-address string (IPv4 or IPv6). A
# concept WITH a native type + behavior → a subtype. String-backed on the wire;
# the idiomatic native binding (Python ipaddress / an IP-validated str) is a
# build-time codegen concern. DB column is the Postgres-native inet type. Ships
# WITHOUT @kind in v1 (the native type subsumes ipv4/ipv6). Mirrors TS FIELD_SUBTYPE_INET.
FIELD_SUBTYPE_INET = "inet"
# field.duration: a fixed-length span of time (days, hours, minutes, seconds). A
# concept WITH a native type + behavior → a subtype (the field.inet precedent).
# String-backed on the wire: an ISO-8601 duration, written in the canonical form
# ``[-]PT[nH][nM][n[.f]S]`` (fixtures/duration-wire). The native binding is
# ``datetime.timedelta``; DB column is the Postgres-native interval; SQLite and MySQL
# store a 64-bit integer count of microseconds.
# Calendar spans (years, months) are refused; a week is exactly 7 days. Mirrors TS FIELD_SUBTYPE_DURATION.
FIELD_SUBTYPE_DURATION = "duration"

FIELD_SUBTYPES = (
    SUBTYPE_BASE,
    FIELD_SUBTYPE_STRING,
    FIELD_SUBTYPE_INT,
    FIELD_SUBTYPE_LONG,
    FIELD_SUBTYPE_DOUBLE,
    FIELD_SUBTYPE_FLOAT,
    FIELD_SUBTYPE_BOOLEAN,
    FIELD_SUBTYPE_DATE,
    FIELD_SUBTYPE_TIMESTAMP,
    FIELD_SUBTYPE_TIME,
    FIELD_SUBTYPE_DECIMAL,
    FIELD_SUBTYPE_OBJECT,
    FIELD_SUBTYPE_MAP,
    FIELD_SUBTYPE_CURRENCY,
    FIELD_SUBTYPE_UUID,
    FIELD_SUBTYPE_URI,
    FIELD_SUBTYPE_INET,
    FIELD_SUBTYPE_DURATION,
    # Note: FIELD_SUBTYPE_ENUM is intentionally excluded here; it is registered
    # separately in core_types.py with its dedicated @values AttrSchema.
)

# Reserved field attribute names (read by codegen; open attrs at load time).
# Mirrors server/typescript/packages/metadata/src/core/field/field-constants.ts.
FIELD_ATTR_REQUIRED = "required"
# @mutability — FR-037 R1; who may write this field, and when. One axis, three
# mutually exclusive modes, so the illegal pair is unrepresentable and inheritance
# has a total order. Absent => readWrite. On every field subtype.
# Mirrors TS FIELD_ATTR_MUTABILITY.
FIELD_ATTR_MUTABILITY = "mutability"

# readWrite — settable on create, changeable on update (the default when absent).
MUTABILITY_READ_WRITE = "readWrite"
# writeOnce — settable on create, then excluded from the update shape; a value
# presented on PATCH is IGNORED, not rejected.
MUTABILITY_WRITE_ONCE = "writeOnce"
# readOnly — nobody writes it; populated by the DB, replication, or another owner.
MUTABILITY_READ_ONLY = "readOnly"

# Declaration order IS the tightening order — index is the mode's rank, so
# "may only tighten" is an index comparison rather than a lookup table.
MUTABILITY_MODES = (MUTABILITY_READ_WRITE, MUTABILITY_WRITE_ONCE, MUTABILITY_READ_ONLY)
FIELD_ATTR_UNIQUE = "unique"
# @secret — boolean credential / secret marker on every field subtype. Mirrors TS FIELD_ATTR_SECRET.
FIELD_ATTR_SECRET = "secret"
# @jsonName — JSON property name override on every field subtype (ADR-0079). Mirrors TS FIELD_ATTR_JSON_NAME.
FIELD_ATTR_JSON_NAME = "jsonName"
# @currency — ISO 4217 code on a field.currency. Storage is integer minor units;
# defaults to "USD" when omitted. Only on field.currency. Mirrors TS FIELD_ATTR_CURRENCY.
FIELD_ATTR_CURRENCY = "currency"
FIELD_ATTR_DEFAULT = "default"
FIELD_ATTR_MAX_LENGTH = "maxLength"
FIELD_ATTR_PRECISION = "precision"
FIELD_ATTR_SCALE = "scale"
FIELD_ATTR_FILTERABLE = "filterable"
FIELD_ATTR_SORTABLE = "sortable"
FIELD_ATTR_SORTABLE_DEFAULT_ORDER = "sortableDefaultOrder"
FIELD_ATTR_AUTO_SET = "autoSet"
FIELD_ATTR_OBJECT_REF = "objectRef"
# @valueType — scalar value subtype of a field.map (open-keyed map). Mutually
# exclusive with @objectRef (which sets a value-object value type); exactly one of
# the two must be set. Keys are always strings. Mirrors TS FIELD_ATTR_VALUE_TYPE.
FIELD_ATTR_VALUE_TYPE = "valueType"
FIELD_ATTR_VALUES = "values"
# FR-010 field-teaching attrs (any field; drive the output-format prompt fragment).
# Never carried in comments.
FIELD_ATTR_EXAMPLE = "example"
FIELD_ATTR_INSTRUCTION = "instruction"
# FR-010 enum attrs (field.enum only). `properties`-shaped maps:
#   @enumAlias: off-vocabulary token -> canonical member (feeds the extract alias-fold).
#   @enumDoc:   member -> human-readable description (shown per-member in the 'guide' prompt).
FIELD_ATTR_ENUM_ALIAS = "enumAlias"
FIELD_ATTR_ENUM_DOC = "enumDoc"
# FR-019 (ADR-0026): @provided boolean, own-only on an ABSTRACT package-level field.enum
# declaration. When true, codegen does NOT materialize the enum type; consuming fields
# reference an existing hand-written/third-party type resolved via per-port codegen config
# (never an FQN in metadata — ADR-0001). Default false. Inert on a concrete consuming field.
# Non-boolean → ERR_BAD_ATTR_VALUE (the boolean AttrSchema).
FIELD_ATTR_PROVIDED = "provided"
# FR-011 enum extract-hardening attrs (field.enum only).
#   @coerceDefault: present-but-uncoercible extract fallback member → DEFAULTED.
#       Member-validated against the effective @values (own or inherited).
#   @normalize:     ASCII normalization mode applied during tolerant enum extract.
#       Closed enum (none|collapse|strip, default strip). On field.enum (per-field)
#       and object.value (object-level default for its enum fields). NOT on entity/base.
# @default (FIELD_ATTR_DEFAULT, declared above) doubles as the enum absent-fill member.
FIELD_ATTR_COERCE_DEFAULT = "coerceDefault"
FIELD_ATTR_NORMALIZE = "normalize"
# @normalize closed-enum modes (cross-port; ASCII-only normalization rule).
NORMALIZE_NONE = "none"
NORMALIZE_COLLAPSE = "collapse"
NORMALIZE_STRIP = "strip"
# Default @normalize mode when absent on both field and owning object.
NORMALIZE_DEFAULT = NORMALIZE_STRIP
NORMALIZE_MODES = (NORMALIZE_NONE, NORMALIZE_COLLAPSE, NORMALIZE_STRIP)
# Persistence-side storage shape for owned field.object data. Cross-port values.
FIELD_ATTR_STORAGE = "storage"
#: @storage "flattened": the nested object's columns expand into the parent table.
STORAGE_FLATTENED = "flattened"
#: @storage "jsonb": the nested object (or array of them) is one JSON column.
STORAGE_JSONB = "jsonb"
STORAGE_VALUES = (STORAGE_FLATTENED, STORAGE_JSONB, "subdocument")
# Physical column name override (cross-port; renamed from @dbColumn).
FIELD_ATTR_COLUMN = "column"
# @flattenedColumnPrefix on a field.object @storage "flattened": the text before each member's column,
# verbatim ("" allowed). Absent: the field's resolved column and "_"
# (metaobjects.naming.resolve_flattened_column_prefix).
FIELD_ATTR_FLATTENED_COLUMN_PREFIX = "flattenedColumnPrefix"

# ADR-0036/0037 Wave 3 — @stringFormat: a closed validation format for a plain
# field.string that has NO native type or behavior of its own (email | hostname).
# The field stays a plain string (native binding + DB column unchanged); codegen
# emits the matching validator (the canonical matcher per format lives in each
# port's codegen, NOT author validator.regex — cross-language regex engines
# diverge). Named @stringFormat (not @format) to avoid colliding with template.*
# @format. Concepts WITH a native type/behavior are subtypes instead (uuid →
# field.uuid, url/uri → field.uri, ip → field.inet). Mirrors TS FIELD_ATTR_STRING_FORMAT.
FIELD_ATTR_STRING_FORMAT = "stringFormat"
# #484: a field excluded from forms; a generated HTTP write route ignores it (a credential is
# a field declaring a ``view.password`` child, see ``codegen.generators.router_generator``).
FIELD_ATTR_FORM_EXCLUDE = "formExclude"
STRING_FORMAT_EMAIL = "email"
STRING_FORMAT_HOSTNAME = "hostname"
STRING_FORMAT_VALUES = (STRING_FORMAT_EMAIL, STRING_FORMAT_HOSTNAME)

# #234: opt a field.uri / field.inet OUT of strict well-formedness enforcement (optional boolean;
# default strict). When true, codegen binds a plain string (no URL/IP validator, no native type;
# field.inet uses a text column). Only on field.uri / field.inet. Mirrors TS FIELD_ATTR_LENIENT.
FIELD_ATTR_LENIENT = "lenient"

# @autoSet allowed values (cross-port).
AUTO_SET_ON_CREATE = "onCreate"
AUTO_SET_ON_UPDATE = "onUpdate"
AUTO_SET_VALUES = (AUTO_SET_ON_CREATE, AUTO_SET_ON_UPDATE)

# @sortableDefaultOrder allowed values (cross-port).
SORT_ORDER_ASC = "asc"
SORT_ORDER_DESC = "desc"
SORT_ORDER_VALUES = (SORT_ORDER_ASC, SORT_ORDER_DESC)

# Regex pattern for enum member symbols — must be identifier-safe.
# Cross-language contract: every port enforces this pattern.
ENUM_MEMBER_PATTERN = r"^[A-Za-z_][A-Za-z0-9_]*$"

# int-backed-enum-values plan — @intValueMap (field.enum only): optional
# per-member int values ({member: int}) switching this enum field's DB
# persistence from string+CHECK to integer+CHECK. Keys must exactly match
# @values; values must be unique integers. The generated native type and wire
# format are unchanged in every language. Mirrors TS FIELD_ATTR_INT_VALUE_MAP.
FIELD_ATTR_INT_VALUE_MAP = "intValueMap"
# rc.21 — per-member stored strings ({member: str}) of a string-stored enum; the string twin of
# @intValueMap. Keys must match @values; values unique non-empty strings; refused with @intValueMap
# and on an array enum.
FIELD_ATTR_STRING_VALUE_MAP = "stringValueMap"
