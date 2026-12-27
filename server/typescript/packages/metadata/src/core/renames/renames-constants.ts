// The rename record (ADR-0076): `@renamedFrom`, the names an item had before.

/** Registry provider id (metaobjects-renames). */
export const RENAMES_PROVIDER_ID = "metaobjects-renames";

/** A map from a kind of name to its old value or values. Legal on every node. */
export const ATTR_RENAMED_FROM = "renamedFrom";

/** The key for the item's own name. Every other key is an attribute whose definition declares `names`. */
export const RENAMED_FROM_KEY_NAME = "name";

/** The schema an old table or column name is written with when the model declares none. */
export const RENAMED_FROM_DEFAULT_SCHEMA = "public";
