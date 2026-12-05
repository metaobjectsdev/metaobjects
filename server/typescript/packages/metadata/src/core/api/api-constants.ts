// Declared API surface constants (ADR-0030, ADR-0066) — type names, subtypes and
// attribute keys for `api.*`, `operation.*` and `binding.*`.
//
// The type-name constants live in shared/base-types.ts beside every other base type
// and are re-exported here so a consumer has one import site.

import { TYPE_API, TYPE_BINDING, TYPE_OPERATION } from "../../shared/base-types.js";

export { TYPE_API, TYPE_BINDING, TYPE_OPERATION };

// ---------------------------------------------------------------------------
// Subtypes
// ---------------------------------------------------------------------------

/** A request/response surface whose children are operations. The axis is the
 *  interaction model, never the protocol (ADR-0030). */
export const API_SUBTYPE_OPERATIONAL = "operational";
/** Events the provider publishes; children are `operation.event`. */
export const API_SUBTYPE_EVENTING = "eventing";
/** Datasets delivered as files on a schedule; children are `operation.export` / `.import`. */
export const API_SUBTYPE_BATCH = "batch";
export const API_SUBTYPES = [API_SUBTYPE_OPERATIONAL, API_SUBTYPE_EVENTING, API_SUBTYPE_BATCH] as const;
export type ApiSubType = (typeof API_SUBTYPES)[number];

/** Changes state; takes an `object.value`. */
export const OPERATION_SUBTYPE_COMMAND = "command";
/** Reads; returns a projection, entity or value. */
export const OPERATION_SUBTYPE_QUERY = "query";
/** Something that happened; the payload is its `@outputRef`. */
export const OPERATION_SUBTYPE_EVENT = "event";
/** A file the provider publishes on a schedule; rows are its `@outputRef`. */
export const OPERATION_SUBTYPE_EXPORT = "export";
/** A file the provider accepts on a schedule; rows are its `@inputRef`. */
export const OPERATION_SUBTYPE_IMPORT = "import";
export const OPERATION_SUBTYPES = [
  OPERATION_SUBTYPE_COMMAND,
  OPERATION_SUBTYPE_QUERY,
  OPERATION_SUBTYPE_EVENT,
  OPERATION_SUBTYPE_EXPORT,
  OPERATION_SUBTYPE_IMPORT,
] as const;
export type OperationSubType = (typeof OPERATION_SUBTYPES)[number];

/** The HTTP binding of an operation (overrides the derived method and path). */
export const BINDING_SUBTYPE_REST = "rest";
/** How an event travels (optionally pinning the wire protocol). */
export const BINDING_SUBTYPE_MESSAGING = "messaging";
/** How an export's or import's file is delivered. */
export const BINDING_SUBTYPE_FILE = "file";
export const BINDING_SUBTYPES = [BINDING_SUBTYPE_REST, BINDING_SUBTYPE_MESSAGING, BINDING_SUBTYPE_FILE] as const;
export type BindingSubType = (typeof BINDING_SUBTYPES)[number];

// ---------------------------------------------------------------------------
// Attrs on operation.* (and @permission / @public on transition.* too)
// ---------------------------------------------------------------------------

/** FQN of the `object.value` an operation takes. */
export const OPERATION_ATTR_INPUT_REF = "inputRef";
/** FQN of the projection, entity or value an operation returns. */
export const OPERATION_ATTR_OUTPUT_REF = "outputRef";
/** The target entity, declared only when it cannot be derived. */
export const OPERATION_ATTR_OBJECT_REF = "objectRef";
/** The lifecycle moves a command may make (names of the target's transitions). */
export const OPERATION_ATTR_TRANSITIONS = "transitions";
/** The permission name the shell asks the policy about. */
export const OPERATION_ATTR_PERMISSION = "permission";
/** The shell calls no permission check. */
export const OPERATION_ATTR_PUBLIC = "public";
/** The business error codes a command body may return. */
export const OPERATION_ATTR_ERRORS = "errors";
/** A query returns a list. */
export const OPERATION_ATTR_MANY = "many";

// ---------------------------------------------------------------------------
// Attrs on binding.rest
// ---------------------------------------------------------------------------

export const BINDING_ATTR_METHOD = "method";
export const BINDING_ATTR_PATH = "path";
export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

// ---------------------------------------------------------------------------
// Attrs on operation.event / .export / .import
// ---------------------------------------------------------------------------

/** `operation.event @key` — the payload field whose events stay in order. */
export const OPERATION_ATTR_KEY = "key";
/** `operation.export|import @frequency`. */
export const OPERATION_ATTR_FREQUENCY = "frequency";
/** `operation.export @availableBy` — the UTC time each file is in place by. */
export const OPERATION_ATTR_AVAILABLE_BY = "availableBy";
export const FREQUENCY_HOURLY = "hourly";
export const FREQUENCY_DAILY = "daily";
export const FREQUENCY_WEEKLY = "weekly";
export const FREQUENCY_MONTHLY = "monthly";
export const FREQUENCIES = [FREQUENCY_HOURLY, FREQUENCY_DAILY, FREQUENCY_WEEKLY, FREQUENCY_MONTHLY] as const;
export type Frequency = (typeof FREQUENCIES)[number];
/** The form of `@availableBy` for each `@frequency`: hourly `:MM`, daily `HH:MM`, weekly
 *  `Ddd HH:MM`, monthly `D HH:MM` with the day 1 to 28 (every month has it). */
export const AVAILABLE_BY_PATTERNS: Readonly<Record<Frequency, RegExp>> = {
  [FREQUENCY_HOURLY]: /^:[0-5][0-9]$/,
  [FREQUENCY_DAILY]: /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/,
  [FREQUENCY_WEEKLY]: /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:[01][0-9]|2[0-3]):[0-5][0-9]$/,
  [FREQUENCY_MONTHLY]: /^(?:[1-9]|1[0-9]|2[0-8]) (?:[01][0-9]|2[0-3]):[0-5][0-9]$/,
};
/** An example of each form, for messages. */
export const AVAILABLE_BY_EXAMPLES: Readonly<Record<Frequency, string>> = {
  [FREQUENCY_HOURLY]: ":15",
  [FREQUENCY_DAILY]: "03:00",
  [FREQUENCY_WEEKLY]: "Mon 06:00",
  [FREQUENCY_MONTHLY]: "1 06:00",
};

// ---------------------------------------------------------------------------
// Attrs on binding.messaging / binding.file
// ---------------------------------------------------------------------------

export const BINDING_ATTR_PROTOCOL = "protocol";
export const BINDING_ATTR_TRANSPORT = "transport";
export const BINDING_ATTR_FILE_NAME = "fileName";
export const BINDING_ATTR_FORMAT = "format";
export const BINDING_ATTR_COMPRESSION = "compression";
export const BINDING_ATTR_COMPLETION = "completion";
export const BINDING_ATTR_ENCRYPTION = "encryption";
/** The placeholders a `binding.file @fileName` may hold: the UTC start of the run, as
 *  `YYYY-MM-DD` and `YYYYMMDDTHHMMSSZ`. */
export const FILE_NAME_PLACEHOLDERS = ["date", "timestamp"] as const;
/** The suffix of the marker object `completion: marker` puts beside a finished file. */
export const COMPLETION_MARKER_SUFFIX = ".done";

/** Names a declared operation or a transition may not take: they are the derived CRUD
 *  verbs of the same service (ERR_TRANSITION_NAME_COLLISION). */
export const RESERVED_OPERATION_NAMES = ["create", "get", "list", "update", "delete"] as const;

/** A declared @permission: a dotted identifier path (`purchasing.approve`). A package prefix may
 *  use `::`, so a derived name (`acme::purchasing.PurchaseRequest.submit`) can be declared as
 *  it is. The name becomes a constant and a key into grant data, so it carries no spaces,
 *  punctuation or path segments. */
export const PERMISSION_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*(?:(?:\.|::)[A-Za-z_][A-Za-z0-9_]*)*$/;

/** A declared business error code: lower snake case. */
export const BUSINESS_ERROR_CODE_PATTERN = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

/** Wire error codes an operation's route answers on its own, so a body may not declare them
 *  in @errors (O5): the enforcing shell's codes (ADR-0066 §6) and the API contract's generic
 *  ones (docs/features/api-contract.md). A body returning one would be indistinguishable on the
 *  wire from the shell or the transport answering. */
export const RESERVED_ERROR_CODES = [
  "not_found",
  "forbidden",
  "invalid_transition",
  "transition_condition_failed",
  "state_managed",
  "validation",
  "invalid_json",
  "invalid_id",
  "method_not_allowed",
  "constraint_violation",
  "internal",
] as const;
