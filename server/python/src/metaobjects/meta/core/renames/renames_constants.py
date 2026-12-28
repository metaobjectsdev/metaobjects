"""The rename record vocabulary (ADR-0076): ``@renamedFrom``, the names an item had before."""

#: Registry provider id (metaobjects-renames).
RENAMES_PROVIDER_ID = "metaobjects-renames"

#: A map from a kind of name to its old value or values. Legal on every node.
ATTR_RENAMED_FROM = "renamedFrom"

#: The key for the item's own name. Every other key is an attribute whose definition declares ``names``.
RENAMED_FROM_KEY_NAME = "name"

#: The schema an old table or column name is written with when the model declares none.
RENAMED_FROM_DEFAULT_SCHEMA = "public"
