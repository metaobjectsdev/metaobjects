- **Requirements and business rules are on the default path: agent guidance, `meta init`,
  `meta verify`, `requirementTests()` and `formFile()`.** An adopter's review found an agent
  hand-writing what the model could declare and never touching the requirements ledger. Six fixes:
  - The fit assessment's capability sheet (the hosted `assess.md`) now says what ships:
    `transition.action` lifecycles, `operation.command`/`operation.query` and their permission
    points generate in the TypeScript `service` layer (and in Rust's `service`), and on D1 a
    package that declares a command is refused. FULL's "stays hand-written" is now the bodies of
    business rules.
  - The always-on agent guidance gains a step 0 (when a project keeps a ledger: one
    `requirement.functional` per feature before building it, nested under the level-1 starter;
    its claims on level-4/5 children, the only levels that carry `@implementedBy` and get a test
    stub, with a behaviour claim at level 5 pointing at the transition or operation;
    `requirement-tests` wired, a planned claim's stub skipped until it is `live`; `@status`
    updated in the same commit)
    and a business-rules rule. The `metaobjects-authoring` skill gains
    `references/business-rules.md`. Requirements stay opt-in. Regenerate agent context with
    `meta init --refresh-docs`.
  - `meta init` writes `metaobjects/meta.requirements.json`, a starter ledger with one level-1
    `planned` requirement, into a new metadata directory. It still wires no generator
    (ADR-0034 Amendment 2): the config's comment names `requirementTests()` and its import.
    The untouched starter does not turn on per-entity coverage, so no entity is reported
    unclaimed because of it. Changing its status, giving it an `@implementedBy`, nesting a
    requirement under it or adding any other requirement does, in every port's `verify`
    (rewording it does not).
  - `requirementTests()` writes stubs for the project's test runner: vitest, jest or `bun:test`,
    read from `package.json`, or set with the new `framework` option. With neither vitest nor
    jest declared, output is unchanged. The runner's include pattern must cover the stubs'
    folder (`<outDir>/requirements/`).
  - `meta verify` repeats `meta gen`'s warning that a project declares requirements and wires no
    `requirementTests()`, in text and in `--json` (`help`), and no longer reports "nothing
    advisory to answer" while it stands.
  - `formFile()`: the create resolver omits a required `@formExclude` field (a scope column the
    server stamps) or credential (a `view.password` field the application writes), so a create
    form whose only missing value is one it never renders can submit. An entity with cross-field validators keeps the old schema, because a refined Zod
    schema cannot be `.omit()`ed. Generated-output change — regenerate to pick it up; three-way
    merge preserves hand edits.
