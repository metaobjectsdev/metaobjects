// Declared API surface constants (ADR-0030, ADR-0066) — subtypes and attribute keys for
// `api.*`, `operation.*` and `binding.*`.
//
// Colocated per ADR-0003. Mirrors
// server/typescript/packages/metadata/src/core/api/api-constants.ts. The type-name
// constants live in Shared/BaseTypes.cs beside every other base type.

using System.Text.RegularExpressions;

namespace MetaObjects.Core.Api;

/// <summary>Constants of the declared API surface: subtypes, attr keys, reserved names.</summary>
public static partial class ApiConstants
{
    /// <summary>A request/response surface whose children are operations. The axis is the
    /// interaction model, never the protocol (ADR-0030).</summary>
    public const string API_SUBTYPE_OPERATIONAL = "operational";
    /// <summary>Events the provider publishes; children are <c>operation.event</c>.</summary>
    public const string API_SUBTYPE_EVENTING = "eventing";
    /// <summary>Datasets delivered as files on a schedule; children are <c>operation.export</c> / <c>.import</c>.</summary>
    public const string API_SUBTYPE_BATCH = "batch";
    public static readonly string[] API_SUBTYPES = [API_SUBTYPE_OPERATIONAL, API_SUBTYPE_EVENTING, API_SUBTYPE_BATCH];

    /// <summary>Changes state; takes an <c>object.value</c>.</summary>
    public const string OPERATION_SUBTYPE_COMMAND = "command";
    /// <summary>Reads; returns a projection, entity or value.</summary>
    public const string OPERATION_SUBTYPE_QUERY = "query";
    /// <summary>Something that happened; the payload is its <c>@outputRef</c>.</summary>
    public const string OPERATION_SUBTYPE_EVENT = "event";
    /// <summary>A file the provider publishes on a schedule; rows are its <c>@outputRef</c>.</summary>
    public const string OPERATION_SUBTYPE_EXPORT = "export";
    /// <summary>A file the provider accepts on a schedule; rows are its <c>@inputRef</c>.</summary>
    public const string OPERATION_SUBTYPE_IMPORT = "import";
    public static readonly string[] OPERATION_SUBTYPES =
    [
        OPERATION_SUBTYPE_COMMAND, OPERATION_SUBTYPE_QUERY,
        OPERATION_SUBTYPE_EVENT, OPERATION_SUBTYPE_EXPORT, OPERATION_SUBTYPE_IMPORT,
    ];

    /// <summary>The HTTP binding of an operation (overrides the derived method and path).</summary>
    public const string BINDING_SUBTYPE_REST = "rest";
    /// <summary>How an event travels (optionally pinning the wire protocol).</summary>
    public const string BINDING_SUBTYPE_MESSAGING = "messaging";
    /// <summary>How an export's or import's file is delivered.</summary>
    public const string BINDING_SUBTYPE_FILE = "file";
    public static readonly string[] BINDING_SUBTYPES = [BINDING_SUBTYPE_REST, BINDING_SUBTYPE_MESSAGING, BINDING_SUBTYPE_FILE];

    // Attrs on operation.* (and @permission / @public on transition.* too)
    public const string OPERATION_ATTR_INPUT_REF = "inputRef";
    public const string OPERATION_ATTR_OUTPUT_REF = "outputRef";
    public const string OPERATION_ATTR_OBJECT_REF = "objectRef";
    public const string OPERATION_ATTR_TRANSITIONS = "transitions";
    public const string OPERATION_ATTR_PERMISSION = "permission";
    public const string OPERATION_ATTR_PUBLIC = "public";
    public const string OPERATION_ATTR_ERRORS = "errors";
    public const string OPERATION_ATTR_MANY = "many";

    // Attrs on binding.rest
    public const string BINDING_ATTR_METHOD = "method";
    public const string BINDING_ATTR_PATH = "path";
    public static readonly string[] HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

    // Attrs on operation.event / .export / .import
    public const string OPERATION_ATTR_KEY = "key";
    public const string OPERATION_ATTR_FREQUENCY = "frequency";
    public const string OPERATION_ATTR_AVAILABLE_BY = "availableBy";
    public const string FREQUENCY_HOURLY = "hourly";
    public const string FREQUENCY_DAILY = "daily";
    public const string FREQUENCY_WEEKLY = "weekly";
    public const string FREQUENCY_MONTHLY = "monthly";
    public static readonly string[] FREQUENCIES = [FREQUENCY_HOURLY, FREQUENCY_DAILY, FREQUENCY_WEEKLY, FREQUENCY_MONTHLY];

    /// <summary>The form of <c>@availableBy</c> for each <c>@frequency</c>: hourly <c>:MM</c>, daily <c>HH:MM</c>,
    /// weekly <c>Ddd HH:MM</c>, monthly <c>D HH:MM</c> with the day 1 to 28. Anchored with \z.</summary>
    public static readonly IReadOnlyDictionary<string, Regex> AVAILABLE_BY_PATTERNS = new Dictionary<string, Regex>
    {
        [FREQUENCY_HOURLY] = new(@"^:[0-5][0-9]\z", RegexOptions.CultureInvariant),
        [FREQUENCY_DAILY] = new(@"^(?:[01][0-9]|2[0-3]):[0-5][0-9]\z", RegexOptions.CultureInvariant),
        [FREQUENCY_WEEKLY] = new(@"^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:[01][0-9]|2[0-3]):[0-5][0-9]\z", RegexOptions.CultureInvariant),
        [FREQUENCY_MONTHLY] = new(@"^(?:[1-9]|1[0-9]|2[0-8]) (?:[01][0-9]|2[0-3]):[0-5][0-9]\z", RegexOptions.CultureInvariant),
    };

    /// <summary>An example of each <c>@availableBy</c> form, for messages.</summary>
    public static readonly IReadOnlyDictionary<string, string> AVAILABLE_BY_EXAMPLES = new Dictionary<string, string>
    {
        [FREQUENCY_HOURLY] = ":15",
        [FREQUENCY_DAILY] = "03:00",
        [FREQUENCY_WEEKLY] = "Mon 06:00",
        [FREQUENCY_MONTHLY] = "1 06:00",
    };

    // Attrs on binding.messaging / binding.file
    public const string BINDING_ATTR_PROTOCOL = "protocol";
    public const string BINDING_ATTR_TRANSPORT = "transport";
    public const string BINDING_ATTR_FILE_NAME = "fileName";
    public const string BINDING_ATTR_FORMAT = "format";
    public const string BINDING_ATTR_COMPRESSION = "compression";
    public const string BINDING_ATTR_COMPLETION = "completion";
    public const string BINDING_ATTR_ENCRYPTION = "encryption";
    /// <summary>The placeholders a <c>binding.file @fileName</c> may hold.</summary>
    public static readonly string[] FILE_NAME_PLACEHOLDERS = ["date", "timestamp"];
    /// <summary>The suffix of the marker object <c>completion: marker</c> puts beside a finished file.</summary>
    public const string COMPLETION_MARKER_SUFFIX = ".done";

    /// <summary>Names a declared operation or a transition may not take: they are the derived
    /// CRUD verbs of the same service (ERR_TRANSITION_NAME_COLLISION).</summary>
    public static readonly string[] RESERVED_OPERATION_NAMES = ["create", "get", "list", "update", "delete"];

    /// <summary>A declared @permission: a dotted identifier path; a package prefix may use "::". Anchored
    /// with \z so a trailing newline does not match.</summary>
    public static readonly Regex PERMISSION_NAME_PATTERN =
        new(@"^[A-Za-z_][A-Za-z0-9_]*(?:(?:\.|::)[A-Za-z_][A-Za-z0-9_]*)*\z", RegexOptions.CultureInvariant);

    /// <summary>A declared business error code: lower snake case.</summary>
    public static readonly Regex BUSINESS_ERROR_CODE_PATTERN =
        new(@"^[a-z][a-z0-9]*(_[a-z0-9]+)*\z", RegexOptions.CultureInvariant);

    /// <summary>The codes the enforcing shell answers on its own (ADR-0066 §6), in the order it checks them.
    /// The rules-names generator writes them as constants.</summary>
    public static readonly string[] SHELL_ERROR_CODES =
        ["not_found", "forbidden", "invalid_transition", "transition_condition_failed", "state_managed"];

    // Declared after SHELL_ERROR_CODES: static initializers run in textual order.
    /// <summary>Wire error codes an operation's route answers on its own, so a body may not declare them
    /// in @errors (O5): the enforcing shell's codes (ADR-0066) and the API contract's generic ones.</summary>
    public static readonly string[] RESERVED_ERROR_CODES =
    [
        .. SHELL_ERROR_CODES,
        "validation", "invalid_json", "invalid_id", "method_not_allowed", "constraint_violation", "internal",
    ];
}
