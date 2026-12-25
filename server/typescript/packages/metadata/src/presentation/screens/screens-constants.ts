// Screens vocabulary constants (ADR-0075): view groups and places.

export const SCREENS_PROVIDER_ID = "metaobjects-screens";

export const GROUP_SUBTYPE_VIEWS = "views";
export const GROUP_ATTR_VIEWS = "views";
export const ACTION_ATTR_CONFIRM = "confirm";

export const PLACE_SUBTYPE_PAGE = "page";
export const PLACE_ATTR_OPENS = "opens";

/** Reserved group names with section 3.3 defaults. Any other name is a section or app-defined group. */
export const GROUP_NAME_LIST = "list";
export const GROUP_NAME_VIEW = "view";
export const GROUP_NAME_CREATE = "create";
export const GROUP_NAME_UPDATE = "update";
export const GROUP_NAME_CHOICE = "choice";

export const STANDARD_GROUP_NAMES = [
  GROUP_NAME_LIST,
  GROUP_NAME_VIEW,
  GROUP_NAME_CREATE,
  GROUP_NAME_UPDATE,
  GROUP_NAME_CHOICE,
] as const;
/** Screen group names that correspond to derived places on a drawn object (`choice` is a picker summary, not a screen). */
export const ENTITY_SCREEN_GROUP_NAMES = [
  GROUP_NAME_LIST,
  GROUP_NAME_VIEW,
  GROUP_NAME_CREATE,
  GROUP_NAME_UPDATE,
] as const;

/** Projections are read-only and derive `list` and `view` places only. */
export const PROJECTION_SCREEN_GROUP_NAMES = [
  GROUP_NAME_LIST,
  GROUP_NAME_VIEW,
] as const;

/** Built-in CRUD action names valid as entries in a group's `@views` on an `object.entity`. */
export const BUILT_IN_GROUP_ACTIONS = ["create", "update", "delete"] as const;
export type BuiltInGroupAction = (typeof BUILT_IN_GROUP_ACTIONS)[number];
