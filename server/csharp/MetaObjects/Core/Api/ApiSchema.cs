// Attribute schemas for the declared API surface (operation.*, binding.rest).
//
// Colocated per ADR-0003. Mirrors the canonical spec/metamodel/api.json: DESCRIPTIONS are
// not hand-copied — they come from the shared JSON via Registry.ApplySpecDescriptions.

using MetaObjects.Core.Attr;

namespace MetaObjects.Core.Api;

/// <summary>Attribute schemas for operation.* and binding.*.</summary>
public static class ApiSchema
{
    private static AttrSchema Str(string name, bool isArray = false, IReadOnlyList<object>? allowed = null) =>
        new(Name: name, ValueType: AttrConstants.ATTR_SUBTYPE_STRING, Required: false,
            AllowedValues: allowed, IsArray: isArray);

    private static AttrSchema Bool(string name) =>
        new(Name: name, ValueType: AttrConstants.ATTR_SUBTYPE_BOOLEAN, Required: false);

    private static AttrSchema Req(string name, IReadOnlyList<object>? allowed = null) =>
        new(Name: name, ValueType: AttrConstants.ATTR_SUBTYPE_STRING, Required: true, AllowedValues: allowed);

    private static AttrSchema Choice(string name, string dflt, params object[] allowed) =>
        new(Name: name, ValueType: AttrConstants.ATTR_SUBTYPE_STRING, Required: false, Default: dflt, AllowedValues: allowed);

    /// <summary>The attrs operation.command and operation.query share. operation.base itself declares none.</summary>
    public static readonly IReadOnlyList<AttrSchema> OperationBaseAttrs =
    [
        Str(ApiConstants.OPERATION_ATTR_INPUT_REF),
        Str(ApiConstants.OPERATION_ATTR_OUTPUT_REF),
        Str(ApiConstants.OPERATION_ATTR_OBJECT_REF),
        Str(ApiConstants.OPERATION_ATTR_PERMISSION),
        Bool(ApiConstants.OPERATION_ATTR_PUBLIC),
    ];

    public static readonly IReadOnlyList<AttrSchema> CommandAttrs =
    [
        .. OperationBaseAttrs,
        Str(ApiConstants.OPERATION_ATTR_TRANSITIONS, isArray: true),
        Str(ApiConstants.OPERATION_ATTR_ERRORS, isArray: true),
    ];

    public static readonly IReadOnlyList<AttrSchema> QueryAttrs =
    [
        .. OperationBaseAttrs,
        Bool(ApiConstants.OPERATION_ATTR_MANY),
    ];

    private static readonly IReadOnlyList<object> FrequencyValues = [.. ApiConstants.FREQUENCIES];

    public static readonly IReadOnlyList<AttrSchema> EventAttrs =
    [
        Req(ApiConstants.OPERATION_ATTR_OUTPUT_REF),
        Str(ApiConstants.OPERATION_ATTR_KEY),
    ];

    public static readonly IReadOnlyList<AttrSchema> ExportAttrs =
    [
        Req(ApiConstants.OPERATION_ATTR_OUTPUT_REF),
        Req(ApiConstants.OPERATION_ATTR_FREQUENCY, FrequencyValues),
        Str(ApiConstants.OPERATION_ATTR_AVAILABLE_BY),
    ];

    public static readonly IReadOnlyList<AttrSchema> ImportAttrs =
    [
        Req(ApiConstants.OPERATION_ATTR_INPUT_REF),
        Req(ApiConstants.OPERATION_ATTR_FREQUENCY, FrequencyValues),
    ];

    public static readonly IReadOnlyList<AttrSchema> RestBindingAttrs =
    [
        Str(ApiConstants.BINDING_ATTR_METHOD, allowed: [.. ApiConstants.HTTP_METHODS]),
        Str(ApiConstants.BINDING_ATTR_PATH),
    ];

    public static readonly IReadOnlyList<AttrSchema> MessagingBindingAttrs =
    [
        Str(ApiConstants.BINDING_ATTR_PROTOCOL, allowed: ["kafka", "amqp", "mqtt", "sqs"]),
    ];

    public static readonly IReadOnlyList<AttrSchema> FileBindingAttrs =
    [
        Req(ApiConstants.BINDING_ATTR_TRANSPORT, ["sftp", "objectStore"]),
        Str(ApiConstants.BINDING_ATTR_PATH),
        Req(ApiConstants.BINDING_ATTR_FILE_NAME),
        Req(ApiConstants.BINDING_ATTR_FORMAT, ["csv", "jsonLines", "parquet"]),
        Choice(ApiConstants.BINDING_ATTR_COMPRESSION, "none", "none", "gzip"),
        Choice(ApiConstants.BINDING_ATTR_COMPLETION, "none", "rename", "marker", "none"),
        Choice(ApiConstants.BINDING_ATTR_ENCRYPTION, "none", "none", "pgp"),
    ];
}
