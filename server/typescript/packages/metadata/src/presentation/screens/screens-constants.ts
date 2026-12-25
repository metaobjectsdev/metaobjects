// Screens vocabulary constants (ADR-0075): field groups and members.

export const SCREENS_PROVIDER_ID = "metaobjects-screens";

export const GROUP_SUBTYPE_MEMBERS = "members";
export const MEMBER_SUBTYPE_FIELD = "field";

/** Standard group names with generator defaults. Any other name is the application's own. */
export const GROUP_NAME_CREATE = "create";
export const GROUP_NAME_UPDATE = "update";
export const GROUP_NAME_VIEW = "view";
export const GROUP_NAME_LIST = "list";
export const GROUP_NAME_CHOICE = "choice";

export const STANDARD_GROUP_NAMES = [
  GROUP_NAME_CREATE,
  GROUP_NAME_UPDATE,
  GROUP_NAME_VIEW,
  GROUP_NAME_LIST,
  GROUP_NAME_CHOICE,
] as const;
