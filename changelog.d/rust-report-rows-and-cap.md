- **Rust: a report's list answers every row up to a cap, and a row's null field is always written.**
  The generated report route answered 50 rows when the request named no `limit`. It now answers all
  of them up to 10,000, as the other languages do, and refuses more with
  `400 {"error": "report_too_large", "maxRows": N}`; `limit=0` is refused too. Set the cap with the
  new `router_with_max_rows(service, actor, export_max_rows, report_max_rows)`, written for a package
  that has a report. With `wire.nullMembers: omit`, an entity, projection or report row no longer
  drops its own null fields: the setting covers the members of a value object only.
  Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.
