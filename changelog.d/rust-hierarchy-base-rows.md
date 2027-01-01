- **Rust: a single-table hierarchy's base answers each row with its own kind's fields.** The base's
  generated list and get routes, and a linked list whose target is such a base, answered only the
  fields every kind shares. Each row now carries its subtype's fields too, without any field that is
  a credential on one of the kinds. In the generated code `list_<base>`, `list_<base>_page` and
  `get_<base>` of the service return the new enum `Any<Base>` instead of the base's row type; the
  store keeps `list` and `get` and gains `list_any` and `get_any`. A body that names a sibling
  kind's field is accepted and the field dropped, where it was refused as unknown.
  Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.
