"""Declared API surface constants (ADR-0030, ADR-0066): type names, subtypes and attribute
keys for ``api.*``, ``operation.*`` and ``binding.*``. Mirrors TS ``core/api/api-constants.ts``.
"""
import re

# A request/response surface whose children are operations. The axis is the interaction
# model, never the protocol (ADR-0030).
API_SUBTYPE_OPERATIONAL = "operational"
# Events the provider publishes; children are operation.event.
API_SUBTYPE_EVENTING = "eventing"
# Datasets delivered as files on a schedule; children are operation.export / .import.
API_SUBTYPE_BATCH = "batch"
API_SUBTYPES = (API_SUBTYPE_OPERATIONAL, API_SUBTYPE_EVENTING, API_SUBTYPE_BATCH)

OPERATION_SUBTYPE_COMMAND = "command"
OPERATION_SUBTYPE_QUERY = "query"
# Something that happened; the payload is its @outputRef.
OPERATION_SUBTYPE_EVENT = "event"
# A file the provider publishes on a schedule; rows are its @outputRef.
OPERATION_SUBTYPE_EXPORT = "export"
# A file the provider accepts on a schedule; rows are its @inputRef.
OPERATION_SUBTYPE_IMPORT = "import"
OPERATION_SUBTYPES = (
    OPERATION_SUBTYPE_COMMAND,
    OPERATION_SUBTYPE_QUERY,
    OPERATION_SUBTYPE_EVENT,
    OPERATION_SUBTYPE_EXPORT,
    OPERATION_SUBTYPE_IMPORT,
)

# The HTTP binding of an operation (overrides the derived method and path).
BINDING_SUBTYPE_REST = "rest"
# How an event travels (optionally pinning the wire protocol).
BINDING_SUBTYPE_MESSAGING = "messaging"
# How an export's or import's file is delivered.
BINDING_SUBTYPE_FILE = "file"
BINDING_SUBTYPES = (BINDING_SUBTYPE_REST, BINDING_SUBTYPE_MESSAGING, BINDING_SUBTYPE_FILE)

# Attrs on operation.* (@permission / @public are on transition.* too).
OPERATION_ATTR_INPUT_REF = "inputRef"
OPERATION_ATTR_OUTPUT_REF = "outputRef"
OPERATION_ATTR_OBJECT_REF = "objectRef"
OPERATION_ATTR_TRANSITIONS = "transitions"
OPERATION_ATTR_PERMISSION = "permission"
OPERATION_ATTR_PUBLIC = "public"
OPERATION_ATTR_ERRORS = "errors"
OPERATION_ATTR_MANY = "many"

# Attrs on binding.rest.
BINDING_ATTR_METHOD = "method"
BINDING_ATTR_PATH = "path"
HTTP_METHODS = ("GET", "POST", "PUT", "PATCH", "DELETE")

# Attrs on operation.event / .export / .import.
OPERATION_ATTR_KEY = "key"
OPERATION_ATTR_FREQUENCY = "frequency"
OPERATION_ATTR_AVAILABLE_BY = "availableBy"
FREQUENCY_HOURLY = "hourly"
FREQUENCY_DAILY = "daily"
FREQUENCY_WEEKLY = "weekly"
FREQUENCY_MONTHLY = "monthly"
FREQUENCIES = (FREQUENCY_HOURLY, FREQUENCY_DAILY, FREQUENCY_WEEKLY, FREQUENCY_MONTHLY)
# The form of @availableBy for each @frequency: hourly :MM, daily HH:MM, weekly Ddd HH:MM,
# monthly D HH:MM with the day 1 to 28 (every month has it). Matched with ``fullmatch``.
AVAILABLE_BY_PATTERNS = {
    FREQUENCY_HOURLY: re.compile(r":[0-5][0-9]"),
    FREQUENCY_DAILY: re.compile(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]"),
    FREQUENCY_WEEKLY: re.compile(r"(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:[01][0-9]|2[0-3]):[0-5][0-9]"),
    FREQUENCY_MONTHLY: re.compile(r"(?:[1-9]|1[0-9]|2[0-8]) (?:[01][0-9]|2[0-3]):[0-5][0-9]"),
}
# An example of each form, for messages.
AVAILABLE_BY_EXAMPLES = {
    FREQUENCY_HOURLY: ":15",
    FREQUENCY_DAILY: "03:00",
    FREQUENCY_WEEKLY: "Mon 06:00",
    FREQUENCY_MONTHLY: "1 06:00",
}

# Attrs on binding.messaging / binding.file.
BINDING_ATTR_PROTOCOL = "protocol"
BINDING_ATTR_TRANSPORT = "transport"
BINDING_ATTR_FILE_NAME = "fileName"
BINDING_ATTR_FORMAT = "format"
BINDING_ATTR_COMPRESSION = "compression"
BINDING_ATTR_COMPLETION = "completion"
BINDING_ATTR_ENCRYPTION = "encryption"
MESSAGING_PROTOCOLS = ("kafka", "amqp", "mqtt", "sqs")
FILE_TRANSPORTS = ("sftp", "objectStore")
FILE_FORMATS = ("csv", "jsonLines", "parquet")
FILE_COMPRESSIONS = ("none", "gzip")
FILE_COMPLETIONS = ("rename", "marker", "none")
FILE_ENCRYPTIONS = ("none", "pgp")
# The placeholders a binding.file @fileName may hold: the UTC start of the run, as
# YYYY-MM-DD and YYYYMMDDTHHMMSSZ.
FILE_NAME_PLACEHOLDERS = ("date", "timestamp")
# The suffix of the marker object ``completion: marker`` puts beside a finished file.
COMPLETION_MARKER_SUFFIX = ".done"

# Names a declared operation or a transition may not take: they are the derived CRUD verbs
# of the same service (ERR_TRANSITION_NAME_COLLISION).
RESERVED_OPERATION_NAMES = ("create", "get", "list", "update", "delete")

# A declared @permission: a dotted identifier path (``purchasing.approve``). A package prefix may
# use ``::``, so a derived name can be declared as it is. Matched with ``fullmatch`` so a
# trailing newline does not match.
PERMISSION_NAME_PATTERN = re.compile(
    r"[A-Za-z_][A-Za-z0-9_]*(?:(?:\.|::)[A-Za-z_][A-Za-z0-9_]*)*"
)

# A declared business error code: lower snake case.
BUSINESS_ERROR_CODE_PATTERN = re.compile(r"^[a-z][a-z0-9]*(_[a-z0-9]+)*$")

# The rule codes the enforcing shell answers on its own (ADR-0066 section 6).
SHELL_ERROR_CODES = (
    "not_found",
    "forbidden",
    "invalid_transition",
    "transition_condition_failed",
    "state_managed",
)

# Wire error codes an operation's route answers on its own, so a body may not declare them in
# @errors (O5). Order matters: it appears in a message.
RESERVED_ERROR_CODES = (
    *SHELL_ERROR_CODES,
    "validation",
    "invalid_json",
    "invalid_id",
    "method_not_allowed",
    "constraint_violation",
    "internal",
)
