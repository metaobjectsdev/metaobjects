- **View groups and save-acceptance rules in generated API docs, agent pages and `/_meta` across all six ports.**
  Objects that declare or inherit `group.views` now list one short line per group — its name, its
  ordered entries (`field` or `field.view`), the distinct fields accepted on `create` and `update`
  saves (honouring `takesInput`, `@formExclude` and credentials), and any validators attached to
  views named in the group — while omitting unwritten defaults:
  - **Generated API docs (`api/<Node>.md` and `api/AGENT-API.md`):** TypeScript, C#, Java, Kotlin
    and Python (Rust has no `api-docs` generator).
  - **Agent pages (`agent/schema.md` in all six ports, plus `agent/ui.md` in TypeScript):**
    `templates/agent/schema.md.mustache` gains an optional `## View groups` section synced to all
    ports and pinned by the new `fixtures/docs-page-conformance/cases/schema-view-groups/` case;
    TypeScript's `agent/ui.md` lists the same lines per object.
  - **Served model (`/_meta` and `/_meta/docs`):** pinned across all six ports with the new
    `fixtures/explorer-conformance/groups/` case, verifying written, inherited, replaced and
    extended `group.views` and view validators with no synthesized defaults.
  - Models without groups stay byte-for-byte identical in every output.
