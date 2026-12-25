// Screens vocabulary constants (ADR-0075): field groups and members.

namespace MetaObjects.Presentation.Screens;

public static class ScreensConstants
{
    public const string SCREENS_PROVIDER_ID = "metaobjects-screens";

    public const string GROUP_SUBTYPE_MEMBERS = "members";
    public const string MEMBER_SUBTYPE_FIELD = "field";

    public const string GROUP_NAME_CREATE = "create";
    public const string GROUP_NAME_UPDATE = "update";
    public const string GROUP_NAME_VIEW = "view";
    public const string GROUP_NAME_LIST = "list";
    public const string GROUP_NAME_CHOICE = "choice";

    public static readonly string[] STANDARD_GROUP_NAMES =
    [
        GROUP_NAME_CREATE,
        GROUP_NAME_UPDATE,
        GROUP_NAME_VIEW,
        GROUP_NAME_LIST,
        GROUP_NAME_CHOICE,
    ];
}
