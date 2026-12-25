- **Named field groups vocabulary and load checks across all six ports (ADR-0075).** A new
  bundled provider, `metaobjects-screens` (`spec/metamodel/screens.json`), registers
  `group.members` (default subtype `group`, admitted on every `object.*`) and `member.field`
  (default subtype `member`, child of `group.members`) in TypeScript, C#, Java, Kotlin, Python and
  Rust under metamodel `1.4`. Group inheritance uses the loader's standard `extends` with no
  separate group-only rule. Every port runs one post-`extends` validation pass over effective
  members with four shared error codes: `ERR_GROUP_MEMBER_UNRESOLVED`,
  `ERR_GROUP_EXTENDS_NOT_GROUP`, `ERR_GROUP_EXTENDS_CYCLE` and `ERR_GROUP_MEMBER_FORM_EXCLUDED`.
  TypeScript's `meta verify` adds two non-failing advisories (`WARN_GROUP_REPLACES_BASE` and
  `WARN_GROUP_EMPTY`), `MetaObject` gains `groups()` and `group(name)`, and every port exposes
  `groupMembers(object, name)` (with `create`, `update`, `view`, `list` and custom defaults).
  `member.related`, `member.group` and `member.action` are reserved for follow-up work, while
  `group.fields`, `action.*`, `page.*` and `widget.*` remain permanently free for applications.
  Models without groups load and serialize byte-identically to 1.3.6.
