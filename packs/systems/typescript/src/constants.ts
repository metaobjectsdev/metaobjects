// The systems pack's vocabulary names, one constant each (metamodel/systems.json is the
// definition; these are the spellings code compares against).
//
// What is left of this pack is only what the Cloudflare emitter still reads. Plan row CF
// (Cloudflare on the new model) removes it: the
// product resource kinds move onto core's (database -> rdb, keyvalue -> keyValue,
// bucket -> objectStore), @needs is derived from the grants of an app's @runsAs role, and
// @engine and @settings move to settings.

export const SYSTEMS_PROVIDER_ID = "metaobjects-systems";

export const APP_ATTR_NEEDS = "needs";
export const APP_ATTR_SETTINGS = "settings";

export const RESOURCE_ATTR_ENGINE = "engine";
export const RESOURCE_ATTR_MANAGED_BY = "managedBy";
export const MANAGED_BY_PLATFORM = "platform";
export const MANAGED_BY_EXTERNAL = "external";

/** Raised when an app's @needs names nothing, or a node that is not a resource. */
export const ERR_SYSTEMS_UNRESOLVED_REF = "ERR_SYSTEMS_UNRESOLVED_REF";
