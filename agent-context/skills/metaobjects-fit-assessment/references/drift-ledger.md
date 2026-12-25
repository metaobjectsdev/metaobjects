# Drift ledger — what to hunt, how to date it, and the gate that closes each row

One ledger row per exposure: **sources of truth** (each copy at `file:line`) → **divergence
today** (field by field; a live divergence is the money finding) → **historical evidence** →
**the gate that closes it** → signature class. Hunt:

1. Hand validators shadowing the persistence model.
2. Field-by-field DTO↔model/row mappers.
3. camelCase↔snake_case body↔column maps.
4. Drift-admitting comments (`keep in sync with`, `mirrors the`, `matching the`).
5. Runtime schema patching (`ALTER TABLE IF NOT EXISTS`, `_ensure_schema()`): N schema owners.
6. N declarations of one shape (the headline class), including P2-b's implicit copies and
   **the same shape declared on both sides of a seam** (producer type vs consumer type, API
   response vs client type, the line a script writes vs the parser that reads it).
7. Hand `CREATE VIEW` / read-only SQL mirroring a read model. **Necessity test**: expressible
   when every output column is a passthrough (`origin.passthrough @from/@via`), an aggregate
   (`origin.aggregate @agg: count|sum|avg|min|max`, row-scoped with `@filter`; `any|all`
   quantifiers; `collect` rollups, with `@of` naming a column or omitted to collect each related
   row as the field's value object), a derived scalar (`origin.computed @expr`), an argmax pick
   (`origin.first @via` — the usual `DISTINCT ON`/lateral case), a row-scope (object-level
   `@filter` on `object.projection`), or `extends`-borrowed; joins follow declared relationships.
   Not expressible → BESPOKE with a NAMED construct (recursive CTE, window function, set op, a
   multi-column tiebreak). An irreducible body you still own can be carried in `source.rdb
   @sql` (fingerprinted and drift-checked; adopt an existing view with `meta migrate --allow
   adopt-view`); an object another team owns is declared `@unmanaged: true`.
8. A closed variant-set hand-modeled per instance → VOCAB CANDIDATE (advisory only).
9. One prompt's or message's text, payload and parse scattered across the code.

**Archaeology** — "it will drift" lands harder as "it already did": fix commits that patched
ONE copy of a duplicated shape (a later commit patching the other copy is the smoking gun);
migrations titled like confessions (`to match entity`, `fix ... constraint`); messages with
`sync` / `mismatch` / `out of date` / `forgot to update`; prompt edits with no payload/parser
change; orphaned externalization attempts. When git history is unavailable, skip archaeology and
the exhibit below, write "history not available", and set `drift_incidents` to `null` (not `0`;
`0` means you looked and found none).

**Cost-of-change exhibit (when git history is available):** one representative field-addition
commit, `git show --stat`: N files, M modules, which duplicate layers it touched, and **which
of those layers MetaObjects could actually own on this stack** (a layer it cannot model yet
stays in the fan-out after adoption; say so, and write its work item).

**Gate mapping** — every row names its closing mechanism:

| Exposure | Closing gate |
|---|---|
| duplicates across a seam (6, cross-boundary) | one declared shape; each side generates its types/DTOs/validators; codegen drift gate in each side's CI (§ Capability sheet); the consumer's compiler fails where its code no longer matches |
| a file record written by one program and parsed by another | one declared record; the generated validator checks each line (and JSON Schema checks a writer in an unported language). Where a reader skips malformed lines on purpose, keep that policy (M5) — the gate checks the writer and test fixtures, not that the reader halts. For a log with several event types, declare one `object.value` per event and dispatch on its kind field to the matching validator, or record a work item for a union across sourceless shapes |
| model↔validator↔DTO duplicates in one app (1,2,3,6) | one `object.entity`; copies become `@generated`; codegen drift gate in CI |
| schema vs model (5 + the DDL copy in 6) | `meta migrate` owns DDL, or the tables are modeled read-only; **`meta verify --db`** (Node `meta`; Postgres/SQLite/D1 only) |
| opaque JSON columns (6-implicit) | `object.value` + `field.object @storage: jsonb` |
| read-model SQL (7) | `object.projection` + `origin.*` |
| scattered prompts and hand-built messages (9) | `template.prompt` or `template.output` + typed payload + external text; `verify --templates` fails when a `{{field}}` no longer matches the payload; a responding `template.prompt` (`@responseRef`) generates the reply parser. `template.output` is outbound only and emits no parser |
| the metadata itself | strict provenance: unknown attributes fail load |

State the honest limits in the same section: `verify` cannot catch semantic mismodeling (a uuid
modeled as a string passes); it cannot see what was never declared; a codegen drift gate proves
the generated files match the metadata, and **it is the consumer's own compiler or type checker
that catches code which no longer matches them** — so hand-written code that never references
the generated types (an ORM model beside them) is not checked against them unless the adopter
adds the assignment or test that makes it so. At METADATA ONLY nothing checks the model against
the code at all: the first generated type the code compiles against is what does. A gate, not
a proof system.
