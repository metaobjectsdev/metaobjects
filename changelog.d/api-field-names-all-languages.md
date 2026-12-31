- **All six languages: outside API field names load, generate, compile, and keep their original wire names.**
  Real outside APIs (such as GitHub, OpenAI, Resend, Stripe, Slack, Gmail, and Google Calendar) use
  field names with leading underscores (`_links`), fields named like their enclosing class
  (`Item.item`, `Record.record`), and words reserved by one language or another (`from`, `async`,
  `in`, `is`, `class`, `type`, `match`, `fn`, `object`, `val`, `default`, `package`):
  - **Java and Kotlin loaders** now accept field, object, and attribute names with a leading
    underscore (`_links`), matching the other loaders (`fixtures/conformance/field-leading-underscore/`).
  - **Python codegen** escapes Python keywords (`from` → `from_`), leading-underscore names
    (`_links` → `links_`, avoiding Pydantic v2 `PrivateAttr` loss), and Pydantic-reserved or
    annotation-builtin names (`object` → `object_`, `model_config` → `model_config_`) using
    `Field(alias=...)` and `ConfigDict(populate_by_name=True, serialize_by_alias=True)`.
  - **C# codegen** escapes fields whose PascalCase name matches their enclosing class (`Item.item` →
    `Item_`, preventing CS0542) with `[JsonPropertyName("...")]`, and `@`-escapes reserved words in
    lowercase parameter and mirror-record positions.
  - **Kotlin codegen** escapes `class` (`class_` with `@get:JsonProperty` / `@param:JsonProperty`,
    avoiding the JVM `Object.getClass()` clash) and `_`, and backtick-escapes Kotlin hard keywords
    across entities, Exposed tables, repositories, controllers, extractors, and report exports.
  - **TypeScript and Rust codegen** escape reserved-word query/finder parameter names in TypeScript
    (and avoid shadowing built-in `Record<K, V>` when an entity is named `Record`) and handle bare
    `_` and sort-enum escaping in Rust.
  - In every port, the metadata name, JSON wire name, and database column stay as written, two
    fields that would collide on the same generated member or parameter name stop generation with a
    clear error naming both fields, and existing models produce byte-identical output. Verified by
    the shared six-language corpus `fixtures/api-field-names-conformance/`.
