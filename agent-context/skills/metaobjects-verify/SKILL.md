---
name: metaobjects-verify
description: Use when checking a MetaObjects project for drift or changing its database schema — running and reading `meta verify` (--db, --codegen, --templates, --deps), emitting and applying migrations with `meta migrate`, fixing a model that will not load after an upgrade (`meta upgrade`), and interpreting conformance or test failures; and when wiring verify into CI, git hooks, or a check, release or deploy script.
---

# MetaObjects verify + migrations

Metadata is the source of truth; generated code, the database schema and prompt text are
derived from it. `verify` finds where a derived artifact has stopped matching, and
`meta migrate` brings the database back in line.

## Essentials

- **Run a bare `meta verify` before you call MetaObjects work done, and `meta verify --db
  <url>` after anything that touched the schema.** A bare run covers the code gates only; the
  database gate is opt-in, and a skipped gate did not guard the build.
- **Each language's own migration tool is first-class; `meta migrate` is the reference
  helper, one option.** Hand your tool the schema `npx meta schema` prints, or let `meta migrate`
  emit the SQL. `meta verify --db` checks the live database whichever tool migrated it, in every
  port. Codegen and template drift run through each port's own build tool (table below).
- **Never change a live database by hand**, not even to preview a column or unblock a boot.
  The schema is derived like generated code: change the metadata, then migrate (`meta migrate`
  or your own tool). A column added in `psql` is in no migration, so the next migration fails
  on it or quietly diverges.
- **A failure almost always means the metadata changed and a derived artifact did not
  follow.** Fix the artifact (regenerate, migrate) or the metadata, not the gate.
- **A model that does not load is not drift.** A retired name is a load error with no
  compatibility shim; `meta upgrade` rewrites it.
- **`verify` proves the artifacts match the model, never that the model is right.** A
  consistently wrong model passes clean; guard those rules with a ratchet lint.

## Reference files

| File | Open it when |
|---|---|
| `references/migration.md` | emitting or applying a migration, loading reference data (`rows/`), baselining, a first migration on a new database, view ownership (`@sql` / `@unmanaged`) |
| `references/requirements.md` | the project declares `requirement.*` nodes, or a requirement diagnostic appears in a run |
| `references/upgrading.md` | before upgrading MetaObjects, or when the project runs more than one port |

## What drifts

- **Database against metadata**: a column the metadata no longer declares, a missing index, a
  type mismatch. A modeled projection's view body is compared too.
- **Generated code against metadata**: committed generated code is not what the current
  metadata would emit (someone skipped a regen, or edited a generated file).
- **Prompt text against payload**: a template references a `{{field}}` that is not on its
  `@payloadRef` value object, so a renamed field quietly degrades a prompt.
- **A dependency's artifact against the lock file** (`--deps`).

Migrations cannot drift from metadata: they are emitted from a metadata diff.

One view case `verify --db` reports and never fails: a hand-written view declared with neither
`@sql` nor `@unmanaged` (`references/migration.md`, "DDL-ownership escape valves"). One that
stands in for an expressible `object.projection` passes this gate; the `metaobjects-audit`
skill is what finds it.

## The model has to load first: `meta upgrade`

`verify` cannot report drift in a model it could not read. The registry is sealed, so a
retired name has no deprecation shim: it is a load error (`ERR_UNKNOWN_ATTR` and the like) and
the run stops before the first drift check. Loosening strictness does not bring the name back.
Retirements an existing project meets: `@readOnly` became `@mutability`; `origin.collection`
became `origin.aggregate @agg: collect`; on `requirement.*`, `@violation` became
`@counterexample` and `@verifiedBy`, `@supersededBy` and `@status: abandoned | superseded`
were retired; an index key declaring both `@fields` and `@expr` is refused.

```
meta upgrade            # previews every rewrite; writes nothing
meta upgrade --apply    # makes them
```

It is Node-only because it edits the metadata documents every port shares: a Java, Python or
C# project runs `npx meta upgrade` against its own sources, canonical JSON and YAML alike. It
fixes only what has one correct answer and refuses the rest with a non-zero exit, so a
pipeline cannot record a partial migration as done. `references/requirements.md` says what it
refuses on a requirement ledger.

A stale dependency snapshot is also a load failure, in every command:
`ERR_DEPENDENCY_SNAPSHOT_STALE` names the fix, `meta deps sync`.

## A bare `meta verify`

In every port a bare run covers codegen drift, prompt-template drift, the requirement ledger
and the business-rules gate. `--db <url>`, `--deps` and `--replay` are opt-in. A run skips a
gate it has no configuration for and says so (Node `meta` with no `metaobjects.config.ts`,
Python with no `metaobjects.config.yaml`, `dotnet meta` with no `--out <dir>` or
`codegen/Generators.cs`, Maven with no `templateRoot`). Node `meta verify` ends every run with
a `not run:` line naming each gate it skipped and the flag that selects it. Read that line.

Three advisory passes ride along. None fails the build, and each finding names its fix:

- **Anti-pattern pass** (also on every `meta gen`): flags hand-written code the metadata could
  model and names the construct that replaces it. A hand-written aggregate (`AVG`, a
  `reduce` sum) → `origin.aggregate` on an `object.projection`; money as a float → `field.currency`;
  a `CHECK (... IN ...)` value set → `field.enum`. It is how a build that declares a
  projection but still aggregates by hand in a route gets noticed: model it and call the
  generated query.
- **Requirements**: requirements are metadata, so they are checked on every run with no
  subverb. The severity of a broken link depends on the requirement's `@status`
  (`references/requirements.md`).
- **Overlay lint**: a top-level node declared in two or more files where more than one
  declaration lacks `overlay: true`. One unflagged declaration is the base; each further one
  is a finding, because that is the state that forks into a second, disconnected object when
  the target is renamed, where a flagged overlay would fail loudly with
  `ERR_OVERLAY_NO_TARGET`. Mute with `--no-overlay-lint`.

`meta verify` also gives advice. These findings never fail the build, and each names the exact change.
On TypeScript the advice covers:

- `unconsumed-generator`: a whole generator category that nothing outside generated code and
  tests imports. Add its name to `generatorsOff` in `metaobjects.config.ts`; remove it again
  when code needs it, and the next `meta gen` writes every file back. It judges categories,
  never single files.
- `stock-generator-copy`: an owned copy identical to the shipped generator. Import it from
  the package (the line is in the finding) and `meta eject --undo` the copy.
- `retyped-generated-name`: a string literal equal to a name a generated names module
  exports, in a file that does not import it. Import the constant.
- `enum-literal`: a declared enum member typed as a string. Use the generated enum constant.
- `table-name`: a declared table name typed inside SQL text. Use the names constant.
- `ship-without-verify`: a deploy, release or publish script in `package.json` that never runs
  `meta verify`.
- `gen-before-verify`: a script that runs `meta gen` before `meta verify`, so it can only pass.
- `WARN_PLACE_UNREACHABLE`: a place on the screen map that no arrow leads to from any `app.client @shell` frame (advisory because a page may be reached only from an outside link such as an email).
- `WARN_PLACE_NO_COMPONENT`: a written `place.page` (not a frame, nested step, or pure menu section) with no component bound in `defineScreens({ pages })`.

**Only new findings, and declining costs one line.** `meta verify --write-advisory-baseline`
records today's advisory findings in `.metaobjects/advisory-baseline.json` (commit it);
`meta verify --new-only` then lists only findings beyond it, which is what a pull-request
review reads. To decline a finding, add one entry with a reason to `verify.antiPatternIgnore`
in `metaobjects.config.ts`, which drops it from every run:

```ts
verify: { antiPatternIgnore: [
  { rule: "unconsumed-generator", construct: "form", reason: "forms land with the admin UI next sprint" },
] },
```

An entry without a `reason` declines nothing and is reported. Refresh the baseline only in a
change that fixes or declines findings, never to hide new ones.

**Read the whole report.** Text output caps each advisory section at 20 lines and says how
many it held back (`--limit <n>`, `--limit all`). On a pipe the default format is TOON: one
machine-readable document on stdout with every gate's verdict and every finding, uncapped,
and narration on stderr (`--format json` for JSON). A pass that did not run reports
`status: "skipped"` and why, so an empty list means "found nothing", never "did not look".

## A gate that runs is not a gate that blocks

List every way code reaches production in this project, then check that each one stops on a
verify failure. A pull-request check covers pull requests only.

- **Deploy and release commands.** One that can be run from a laptop (`npm run deploy`, `fly
  deploy`, a `Makefile` target, a publish script) runs verify first and aborts on failure: on npm
  a `predeploy` script, or `meta verify && <deploy>`.
- **Verify before regenerating.** A `check` script that runs `meta gen` and then `meta verify
  --codegen` rewrites the drift and reports green. Regenerate only as a separate, deliberate step.
- **Direct pushes.** If anyone can push past branch protection, add a pre-push hook or enforce
  the rule for admins.
- **Checks that need a database.** `verify --db` and `verify --replay` belong on the path that
  applies migrations, against the database that path deploys to.

Say which paths are covered when you report the work done. "Verify runs in CI" is not that
statement.

## The drift checks

- **`--db`**: introspects the live database and fails if it has diverged from the metadata.
  Node `meta` only, for every port and whatever tool migrated the database; the other ports'
  `verify` rejects `--db` with exit 2.
- **`--codegen`**: regenerates in memory and compares with the committed generated files, so a
  skipped regen fails the build.

  **A hand edit inside a generated file is reported apart from drift.** The Node gate judges
  the generated contribution against the committed `.metaobjects/.gen-state/.hashes/`, then
  lists each generated file carrying a hand edit. Whether that list fails the build is
  `verify.handEdits` in `.metaobjects/config.json`: `"fail"` exits 1 (what `meta init` writes
  for a new project); `"notice"`, and a project without the key, exits 0, so a weakened
  validator passes there. Check the key. `--forbid-hand-edits` forces `fail` for one run and
  `--allow-hand-edits` relaxes it for one run. To see one edit: delete the file, run
  `meta gen` (it re-emits the pristine generation), then `git diff -R -- <file>`;
  `git checkout -- <file>` restores it. If the edit changed a rule the model declares (a
  length, a range, a required field), make the change in the metadata so the database and
  every port follow it. An `<Entity>.names.ts` artifact always fails on a hand edit, and the
  C#, Java, Kotlin, Python and Rust gates compare bytes, so any edit fails there.

  **In Claude Code this gate can run each time the agent finishes.** It is off until someone
  runs the port's `agent-docs` command with `--end-of-turn-check on` (Maven:
  `-Dmetaobjects.endOfTurnCheck=on`), which adds a `Stop` hook to `.claude/settings.json`;
  `off` removes it. It runs only when the model or a generated file changed since the last
  clean check, and hands a failure back once. When it does, undo the edit, change the model
  and run `gen`; do not change `verify.handEdits` or remove the hook to get past it.
- **`--templates`**: for every `template.prompt` and `template.output`, resolves the text,
  parses each `{{...}}` reference, and fails if one is not on the payload value object.
- **`--deps`**: re-resolves each declared dependency and compares its artifact's hash with
  `.metaobjects/deps.lock.json` (the same check as `meta deps check`). Node `meta` resolves
  every transport; the other ports resolve `path` only and report anything else `unresolved`.
  `drifted` or `unresolved` fails with `ERR_DEPENDENCY_UPSTREAM_DRIFT`: review the artifact
  diff, then `meta deps sync`. It is not in the bare default because it needs the publisher's
  path reachable, which a CI checkout of only your repo may not have.

<!-- shared:start verify-commands — generated from agent-context/servers/<port>.meta.json; edit that, not this block -->
| Port | Every gate | Codegen drift | Template drift | Dependency drift | Schema drift |
|---|---|---|---|---|---|
| TypeScript | `npx meta verify` | `npx meta verify --codegen` | `npx meta verify --templates` | `npx meta verify --deps` | `npx meta verify --db <url>` (Node) |
| C# | `dotnet meta verify` | `dotnet meta verify --codegen` | `dotnet meta verify --templates` | `dotnet meta verify --deps` | `npx meta verify --db <url>` (Node) |
| Java / Kotlin | `mvn metaobjects:verify` | `mvn metaobjects:verify -Dmeta.verify.mode=codegen` | `mvn metaobjects:verify -Dmeta.verify.mode=templates` | `mvn metaobjects:verify -Dmeta.verify.mode=deps` | `npx meta verify --db <url>` (Node) |
| Python | `metaobjects verify` | `metaobjects verify --codegen` | `metaobjects verify --templates` | `metaobjects verify --deps` | `npx meta verify --db <url>` (Node) |
| Rust | `cargo meta verify` | `cargo meta verify --codegen` | `cargo meta verify --templates` | `cargo meta verify --deps` | `npx meta verify --db <url>` (Node) |
<!-- shared:end verify-commands -->

To check data instead of drift, Node `meta validate <Object> [file]` (preview) holds a JSON document
(or stdin; `--jsonl` for one per line) to the rules the model declares for that object, in the
TypeScript wire form (for JSON another port writes, use JSON Schema). It exits 0
valid, 1 invalid with `<file>:<line>: <path>: <reason>` on stderr, 2 when nothing was checked. An empty
`--jsonl` input is valid and exits 0. Use it in a script rather than writing the rules again in `jq`.

A clean run is silent. A failure names the entity or template, the drifted artifact and, for
templates, the missing reference.

## Schema migrations: `meta migrate` is the reference helper, one option for every port

Each language's native migration tool is first-class (EF Core Migrations, Flyway or Liquibase,
Exposed, Alembic, sqlx), handed the schema `npx meta schema` prints. The Node `meta migrate` is
the reference migration helper, one option for TypeScript, Java, Kotlin, C#, Python and Rust
alike. When the project uses it, it diffs metadata against the schema, emits the migration SQL
and applies it. Point it at the same database your server connects to:

```
meta migrate --from-db --db postgresql://... --dialect postgres --slug init --apply
                                                    # first migration on a brand-new database
meta migrate --dialect postgres --slug add-user-shipping          # everyday: emit migration SQL
meta migrate --dialect postgres --slug add-user-shipping --apply --db postgresql://...
                                                    # ...and apply it
meta migrate --dialect postgres --slug add-user-shipping --dry-run   # preview without writing
```

- Always pass `--dialect`: it selects the diff pipeline, not only the SQL flavor. It is
  required offline and on `baseline`; with `--db` it can be detected from the URL.
- Do not run `meta migrate baseline` on a database that does not exist yet
  (`references/migration.md`).
- Dialects: `postgres` (default), `sqlite` and `d1` (Cloudflare D1, TypeScript only).
- MySQL is a codegen and runtime dialect only: `meta migrate --dialect mysql` is refused and you
  own the DDL.
- The JVM, C# and Python ports have no migration command of their own and no runtime schema
  auto-create. Their dev, test and production databases are provisioned by the project's
  migration tool, which may be `meta migrate`. Each port's `gen` tooling stays native to its
  language.

## What `verify` cannot catch: a model that is wrong but consistent

The drift checks compare derived artifacts with the metadata. They do not ask whether the
metadata models the right thing. The usual case is a UUID column modeled as `field.string`
with `@dbColumnType: uuid`: the generated property is a string, the column really is `uuid`,
so `verify --db` passes while every consumer converts between string and UUID (the
`metaobjects-authoring` skill covers the smell). Nothing drifted; the model is wrong.

For a rule like that, or for "no physical name as a literal" in the code you wrote (where
`verify` only advises, and only on TypeScript), add a project-local grep to CI as a ratchet. Both scripts are in
`references/migration.md`, "Ratchet lints for what `verify` cannot see".

## Reading conformance and test failures

MetaObjects' behavior is pinned by cross-port conformance corpora (metamodel, render,
persistence, API contract, verify). The corpus is the contract, so when output disagrees with
a fixture the output is what is wrong:

- A **loader** failure cites an `ERR_*` code (`ERR_RESERVED_ATTR`, `ERR_UNRESOLVED_SUPER`,
  `ERR_MISSING_REQUIRED_ATTR`, `ERR_BAD_ATTR_VALUE`, `ERR_YAML_COERCION`): fix the metadata,
  not the loader.
- A **render or verify** failure means rendered bytes or a template-drift result diverged
  from the pinned expectation, usually a payload and text mismatch.
- A **persistence or API-contract** failure means a query row or an HTTP response shape
  diverged: a bug in the code under test, not in the corpus.
