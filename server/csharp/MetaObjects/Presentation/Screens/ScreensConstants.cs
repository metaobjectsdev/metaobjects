// Screens vocabulary constants (ADR-0075): view groups and places.

namespace MetaObjects.Presentation.Screens;

public static class ScreensConstants
{
    public const string SCREENS_PROVIDER_ID = "metaobjects-screens";

    public const string GROUP_SUBTYPE_VIEWS = "views";
    public const string GROUP_ATTR_VIEWS = "views";
    public const string ACTION_ATTR_CONFIRM = "confirm";

    public const string PLACE_SUBTYPE_PAGE = "page";
    public const string PLACE_ATTR_OPENS = "opens";

    public const string GROUP_NAME_LIST = "list";
    public const string GROUP_NAME_VIEW = "view";
    public const string GROUP_NAME_CREATE = "create";
    public const string GROUP_NAME_UPDATE = "update";
    public const string GROUP_NAME_CHOICE = "choice";

    public static readonly string[] STANDARD_GROUP_NAMES =
    [
        GROUP_NAME_LIST,
        GROUP_NAME_VIEW,
        GROUP_NAME_CREATE,
        GROUP_NAME_UPDATE,
        GROUP_NAME_CHOICE,
    ];
    public static readonly string[] ENTITY_SCREEN_GROUP_NAMES =
    [
        GROUP_NAME_LIST,
        GROUP_NAME_VIEW,
        GROUP_NAME_CREATE,
        GROUP_NAME_UPDATE,
    ];

    public static readonly string[] PROJECTION_SCREEN_GROUP_NAMES =
    [
        GROUP_NAME_LIST,
        GROUP_NAME_VIEW,
    ];

    public static readonly string[] BUILT_IN_GROUP_ACTIONS =
    [
        GROUP_NAME_CREATE,
        GROUP_NAME_UPDATE,
        "delete",
    ];
}
