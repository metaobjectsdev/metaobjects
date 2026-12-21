/** Provider id of the files pack (ADR-0069). */
export const FILES_PROVIDER_ID = "metaobjects-files";

/** Field attribute: serialized key name in a file (JSON, JSON Lines, key=value). */
export const FIELD_ATTR_FILE_KEY = "fileKey";

/** Field attribute: per-subtype file value encoding. */
export const FIELD_ATTR_FILE_FORMAT = "fileFormat";

/** Field attribute: list delimiter/encoding for `isArray: true` scalar fields in files. */
export const FIELD_ATTR_FILE_LIST_FORMAT = "fileListFormat";

export const TIMESTAMP_FILE_FORMATS = ["iso8601", "unixSeconds", "unixMillis"] as const;
export type TimestampFileFormat = (typeof TIMESTAMP_FILE_FORMATS)[number];

export const DATE_FILE_FORMATS = ["isoDate", "basicDate"] as const;
export type DateFileFormat = (typeof DATE_FILE_FORMATS)[number];

export const BOOLEAN_FILE_FORMATS = ["trueFalse", "onOff", "yesNo", "oneZero"] as const;
export type BooleanFileFormat = (typeof BOOLEAN_FILE_FORMATS)[number];

export const STRING_FILE_FORMATS = ["auto", "quoted", "singleQuoted", "raw"] as const;
export type StringFileFormat = (typeof STRING_FILE_FORMATS)[number];

export const FILE_LIST_FORMATS = ["comma", "space", "colon", "json"] as const;
export type FileListFormat = (typeof FILE_LIST_FORMATS)[number];

export const FILE_KEY_STYLES = ["literal", "snake_case", "kebab-case", "upper_snake", "pascal"] as const;
export type FileKeyStyle = (typeof FILE_KEY_STYLES)[number];
