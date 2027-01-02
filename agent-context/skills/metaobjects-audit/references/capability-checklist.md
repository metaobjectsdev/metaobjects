# MetaObjects capability checklist (registry-grounded)

The **exhaustive** list of every modelable MetaObjects capability, each with its one-line
audit hunt: *"find a hand-written shape the metadata already describes."* Every
`type.subtype` and every `@`-prefixed attribute named here is verbatim from the cross-port
vocabulary every port registers, and every registered subtype and generator is in a row. Work this checklist on
every axis so coverage is exhaustive; respect the **inline calibration flags**, which are derived
from each port's real generator list, so a per-port gap is never scored as the adopter's fault.
Version lines differ across ecosystems by design (`calibration.md`).

How to use a line: the capability is what the metamodel can express; the hunt is the
hand-written second-source-of-truth that should have been derived from it. Found one →
classify it (using the classification scheme in `SKILL.md`) and route the cutover to the right sibling skill.

---

<!-- shared:start capability-checklist — generated from agent-context/shared/capabilities.yaml; edit that, not this block -->
## Contents
- Object — `object.*`
- Field — `field.*`
- Source — `source.*`
- Relationship — `relationship.*`
- Identity — `identity.*`
- Index — `index.*` (non-unique retrieval)
- Origin — `origin.*` (derived fields — on projections AND entity read-views)
- Validator — `validator.*`
- View / Layout — `view.*`, `layout.*`
- Template — `template.*` (prompt pillar)
- Attr — `attr.*`
- Business rules — `transition.*`, `api.*`, `operation.*`, `binding.*`
- Reporting — `object.report`, `dimension.*`, `measure.*`, `segment.filter`
- Requirement — `requirement.*` (capability ledger)
- Systems and estate — `system.*`, `app.*`, `resource.*`, `role.*`, `grant.*`, `credential.*`, `organization.*`, `build.*`
- Common documentation attrs (any node)
- Client tier — forms, grids, hooks
- Security — guards, operation permissions and credentials
- Cross-cutting

## Object — `object.*`

- **`object.entity`** (`@discriminator` / `@discriminatorValue` for STI/TPH) — hunt
  hand-written entity classes, DTOs, and repositories whose field list duplicates a modeled
  entity; hand-rolled single-table-inheritance / type-discriminator switches that
  `@discriminator`+`@discriminatorValue` already model.
- **`object.value`** — hunt hand-authored request / command / payload value objects (no
  identity, no source) that restate a modeled `value` shape.
- **`object.projection`** — hunt hand-written read-model DTOs and the SQL views behind them
  that a derived read-only projection (extends + origin-derived fields) already describes.
- **`object.base`** — abstract base; hunt copy-pasted shared field blocks that should be an
  abstract base + `extends` (see cross-cutting).

## Field — `field.*`

- **`field.string`** (`@maxLength`) — hunt hand-validated string-length checks the field
  models.
- **`field.int` / `field.long` / `field.double` / `field.float`** — hunt ad-hoc numeric
  columns / parsing the subtype already types.
- **`field.decimal`** (`@precision` / `@scale`) — hunt money or quantity stored as `float`/
  `double` (lossy); the decimal subtype carries exact precision/scale.
- **`field.boolean`** — hunt int-or-string flags standing in for a boolean.
- **`field.currency`** (`@currency`, + `view.currency` `@locale`) — hunt money as float,
  hand `*100` / `/100` minor-unit math, or server-side `Intl.NumberFormat`; storage is
  integer minor units, formatting is client-side.
- **`field.date` / `field.time` / `field.timestamp`** (`@autoSet`) — hunt hand-stamped
  `createdAt` / `updatedAt` assignments and ad-hoc temporal parsing; `@autoSet` stamps them.
- **`field.duration`** — hunt a span of time stored as a bare count of seconds or
  milliseconds, or as a hand-parsed string, with the unit living only in the column name.
- **`field.enum`** (`@values`) — hunt hand-written TS unions, language `enum`s, or DB
  `CHECK ... IN (...)` lists that restate a modeled enum's members. Two more hunts on the same
  capability: a member or event name typed as a hand string beside the generated constant
  (`drift-signatures.md`, signature 13), and a status-like enum column written without a
  condition on its current value (`surface-review-axes.md`, G3: every write conditional, through
  the port's ORM with generated constants, never raw SQL).
- **`field.uuid`** — hunt UUIDs typed as bare strings / hand-validated.
- **`field.uri` / `field.inet`** — hunt URLs and IP addresses kept as bare strings and
  validated by a hand regex; each subtype binds to the port's native type.
- **`field.object`** (`@objectRef`, `@storage`) — hunt hand-flattened owned columns or
  hand-rolled jsonb (de)serialization the `@storage` mode (`flattened`/`jsonb`/`subdocument`)
  already drives.
- **`field.map`** (`@valueType`) — hunt ad-hoc open-keyed key/value bags stuffed into a jsonb
  column by hand.
- **`@jsonName`** — hunt a hand-written mapping whose only work is to give a member another name
  in the JSON: a serializer attribute, a rename in a DTO, or a key table.
- **Common field attrs** — `@column` (hand column-name mapping), `@default` (hand default
  assignment), `@required` (hand presence checks), `@unique` (hand uniqueness),
  `@mutability` (hand write-guards: `readOnly` for a column the DB/replication owns,
  `writeOnce` for one set at create and never changed — hunt hand-written
  "cannot be modified after creation" checks), `@filterable` / `@sortable`
  (hand filter/sort allowlists),
  `@dbColumnType` (hand native-type override), `@example` / `@instruction` (hand prompt
  hints), `@xmlText` (hand XML-text mapping). The `@db.indexed` attr suppresses the
  *`@filterable`-without-index* Loader warning (you assert the column is indexed by other
  means; it creates no index, which `index.lookup` does); it is a dotted
  attr name but canonical JSON still authors it WITH the sigil:
  `"@db.indexed": true`.

- **CALIBRATION — cut subtypes:** `field.byte`, `field.short`, `field.class` are
  non-functional removed stubs. **Do NOT audit for them and never recommend them.**

## Source — `source.*`

- **`source.rdb`** (`@table`, `@schema`) — hunt hard-coded physical table/schema names that
  diverge from the default naming the source models, AND any physical table/column/schema
  name spelled as a literal outside its declaration — raw SQL, a hand-written repository, a
  migration script, a body-to-column map (drift signature 11). The `names` generator emits a
  per-object names artifact from the declaration (its ports: the physical-names row), so a
  literal is a second source of truth even when it agrees with the naming strategy today. A
  typed ORM handle in its place is correct. **Check the artifact is emitted at all before
  scoring the literals: on every port the selection IS the complete list, documentation
  included — `generators: [...]` in `metaobjects.config.ts` (TypeScript),
  `codegen/Generators.cs` (C#), a target's `generators` in `metaobjects.config.yaml`
  (Python), `<generators>` in the pom (Java, Kotlin) — so an existing project emits none and
  the un-wired generator is the finding FIRST** (no port ships a default suite; ADR-0034
  Amendments 2 and 9). **This entry is the physical-name INSTANCE of signature 11.** The rule
  that generates the rest — and the reason an enum member compared as a bare string is NOT
  one — is the Cross-cutting entry below. `source.base` is the abstract source base (no audit
  target of its own).
- **`@kind` = `view` / `materializedView`** — hunt hand-written SQL views where an authored
  read-only source belongs. Apply the **view-necessity test** (`drift-signatures.md`, signature 8): a
  hand-written `CREATE VIEW` (or read-only SQL mirroring a read model) is a CODEGEN CANDIDATE when
  its shape is expressible via `origin.passthrough` / `origin.aggregate` /
  `origin.computed` / `origin.first` + `extends`. Route by shape: an entity's OWN columns plus an
  extra (`SELECT o.*, …`) → an **entity read-view** (a `@role: replica` view beside the
  writable `table`); a subset / renamed / row-filtered exposure → an `object.projection` (row-scope
  with an object-level `@filter`) — so `meta migrate` emits the view DDL. A genuinely
  irreducible body (recursive CTE, window function, set op) belongs in the `source.rdb` `@sql`
  escape, not a hand migration. Only an *undeclared* view is invisible to `meta verify --db`,
  so this is audit-only.
- **`@kind` = `storedProc` / `tableFunction`** (`@parameterRef`) — hunt hand-called procs /
  table functions that a modeled callable source with `@parameterRef` already describes.
  - **CALIBRATION — generated in TypeScript, C# and Kotlin; not in Java, Python and Rust.** A hand-written call wrapper in a port with no callable generator is expected; the declaration still drives the names artifact and `verify`.
- **`@sql`** (read-only `@kind` only; mutually exclusive with `@unmanaged`) — a hand-written SQL
  body the tool REGISTERS, fingerprints, and drift-checks but never authors or parses
  (ADR-0043). The **escape valve for a genuinely irreducible view** origins can't express (recursive
  CTE, window function, set op): carry the body here rather than in a hand-edited migration where it
  goes accidentally unmanaged. Forbids `origin.*` children (two sources of truth); adopt a
  pre-existing view with `meta migrate --allow adopt-view`. Hunt a hand-written irreducible
  `CREATE VIEW` in a migration / `.sql` that should be carried in `@sql`.
  **`@unmanaged`** (any `@kind` incl. `table`; mutually exclusive with `@sql`) marks a DB object
  whose DDL is owned entirely elsewhere (Flyway / a hand-migration). `meta migrate` never creates,
  drops, or drift-checks it; `verify --db` reports it as external (declared). Hunt an
  externally-owned table/view the metadata silently omits instead of declaring `@unmanaged: true`.
- **`@role` = `primary`** (multi-source write-through) — hunt manual CQRS / write-through
  wiring; exactly one `primary` source per object models it.
- **`source.document` / `source.search`** — the object's records live in a document store or
  a search index the system declares. Score a hand-written store adapter only against the
  object's fields; the adapter itself is the project's to write (a generator the project owns,
  `metaobjects-codegen`; on TypeScript, `typescript-document-store.md` has a worked example).
  - **CALIBRATION — no port generates it.** No generator writes from these sources yet; a hand-written adapter is expected.

## Relationship — `relationship.*`

- **1:N / N:1** (`@cardinality`, `@objectRef`) — hunt hand-written FK joins and type-unsafe
  finders the cardinality + target reference already model.
  - **CALIBRATION — read in TypeScript, C#, Java, Kotlin and Python; not in Rust.** Declare the relationship all the same: projections and the generated foreign keys read it. The hand-written read of the related records is expected.
- **M:N** (`@through`) — hunt hand junction-table queries where `@through` + the junction's
  two `identity.reference` children generate the traversal.
- **Self-join** (`@symmetric`, `@sourceRefField`) — hunt hand-coded self-join / graph queries
  that an undirected (`@symmetric`) or directed (`@sourceRefField`) self-relationship models.
- **Referential actions** (`@onDelete`, `@onUpdate`) — hunt app-code cascade/null-out logic
  the relationship's referential actions express.
- **`relationship.association` / `relationship.aggregation` / `relationship.composition`** —
  hunt ownership/lifecycle semantics (delete-with-parent, shared vs owned) coded by hand
  instead of by the relationship subtype. `relationship.base` is the abstract base.

## Identity — `identity.*`

- **`identity.primary`** (`@generation`) — hunt hand-assigned primary keys / ID generation
  the primary identity's `@generation` strategy models.
- **`identity.secondary`** (keys off `@fields` XOR `@expr` — exactly one, never both; physical
  escapes `@using`/`@where`/`@orders`) — a UNIQUE alternate key (uniqueness is the type — the
  legacy `@unique` attr was removed from it, and the same XOR rule as `index.lookup` applies here
  because ADR-0040 puts uniqueness in the TYPE: a secondary identity IS a unique index);
  hunt hand-rolled unique constraints or raw-SQL partial/functional unique indexes it models.
- **`identity.reference`** (`@references`, `@enforce`) — hunt hand-written FK constraints /
  reference enforcement the reference identity already declares.

## Index — `index.*` (non-unique retrieval)

- **`index.lookup`** (keys off `@fields` XOR `@expr` — exactly one, never both; physical escapes `@using`/`@where`/`@orders`) —
  a NON-unique retrieval index (uniqueness is what distinguishes it from `identity.secondary`);
  hunt hand-created lookup / recency indexes (`CREATE INDEX …`) it models.

## Origin — `origin.*` (derived fields — on projections AND entity read-views)

- **`origin.aggregate`** (`@agg`, `@of`, `@via`, `@filter`) — `@agg`: `count`/`sum`/`avg`/`min`/`max`
  (numeric reduces over `@of`), `any`/`all` (predicate quantifiers over `@filter`; `@of` forbidden),
  `collect` (array rollup of `@of` into an `isArray` field; `@distinct`/`@orderBy` collect-only).
  Any aggregate may be row-scoped with `@filter`. Hunt hand `COUNT`/`SUM`/`AVG`/`EXISTS`/`array_agg`
  subqueries or in-app rollups a derived aggregate field models.
- **`origin.passthrough`** (`@from`, `@via`, `@convert`) — hunt denormalized-by-hand copied fields
  that a passthrough origin pulls across a relationship.
- **`origin.computed`** (`@expr` — a closed `attr.expression` grammar) — hunt a hand-computed derived
  scalar (a formula over other fields) a computed origin models.
- **`origin.first`** (`@of`, `@via`, `@orderBy`, `@filter`; `@orderBy` REQUIRED) — hunt a hand
  argmax-style "one related row's column" projection — a `DISTINCT ON … ORDER BY` or correlated
  `ORDER BY … LIMIT 1` — a first origin models (nullable). `origin.base` is the abstract base.
- **`origin.function`** — hunt a derived column computed by a hand-called SQL function that a
  function origin declares.

Distinct from the per-aggregate `@filter` above, an **object-level `@filter` on
`object.projection`** row-scopes the WHOLE view (outer `WHERE`) — hunt a hand-written
soft-delete / status / type view it models.

## Validator — `validator.*`

- **`validator.required` / `validator.length` / `validator.numeric` / `validator.array` /
  `validator.regex`** — hunt hand field-level validation (presence, length, numeric range,
  array bounds, `@pattern` regex) the validator subtypes model. `validator.base` is the
  abstract base.
- **Cross-field validators** — `validator.comparison` (`@left`/`@op`/`@right`, e.g.
  "end ≥ start"), `validator.atLeastOne` (one-of-N present), `validator.exactlyOne` (exactly one of N
  present), `validator.requiredWhen`
  (conditional-required), `validator.presentIff` (mutual presence). Hunt these as hand-coded
  multi-field rules — they ARE modelable (see "Ratifying constraints before they enter the
  model" in `SKILL.md` to decide what belongs in shared metadata vs port-local).

## View / Layout — `view.*`, `layout.*`

- **`view.currency`** (`@locale`) — hunt hand-passed currency locale / `Intl.NumberFormat`
  options the currency view models. `view.base` is the abstract base.
- **`view.*` widgets** (`view.text`, `view.textarea`, `view.date`, `view.month`,
  `view.hotlink`, `view.image`, `view.dropdown`, `view.radio`, `view.checkbox`, `view.number`,
  `view.password`, `view.hidden`, `view.web`) — hunt hand-picked input components the widget
  subtype names. Every port LOADS them, so shared metadata that carries them is valid in a
  backend port. The one exception to "consumed only by the web client" is `view.password`:
  it is the masked input, but a credential is marked `@secret` on the field. Every port's
  generated routes exclude a `@secret` field, and a `view.password` field without `@secret`
  is still treated as one, except on a value object's member, whose value is sent (`meta verify`
  reports both; see "Credentials and excluded fields" in `docs/features/api-contract.md`).
  - **CALIBRATION — read in TypeScript; not in C#, Java, Kotlin, Python and Rust.** Audit the other widgets only where the web client consumes them.
- **`layout.dataGrid`** (`@columns`, `@defaultSortField`, `@defaultSortOrder`, `@pageSize`) —
  hunt hand-written grid column definitions + data hooks a data-grid layout generates.
  `layout.base` is the abstract base.
  - **CALIBRATION — generated in TypeScript; not in C#, Java, Kotlin, Python and Rust.** The declaration is valid metadata everywhere; nothing generates a server-rendered grid from it, so a hand-built grid outside the web client is expected.

## Template — `template.*` (prompt pillar)

**A template subtype's axis is DIRECTION** (ADR-0052): `template.prompt` owns everything about
talking to a model — both the request and the reply — while `template.output` renders an
artifact for a person or a file and generates **no parser**.

- **`template.prompt`** (`@payloadRef`, `@textRef`, `@responseRef`, `@responseFormat`,
  `@promptStyle`, `@requiredSlots`, `@requiredTags`, `@maxTokens`, `@maxChars`, `@format`,
  `@model`) — hunt prompt strings assembled inline in services, payloads built ad-hoc,
  token/char budgets enforced by hand, and **hand-written parse-on-receipt**: a prompt
  declaring `@responseRef` owns the inbound half, so the strict parser, the tolerant
  `extract` mapper and the output-format fragment are all generated from it. A parse
  call inside a GENERATED parser file (Jackson `readValue`, kotlinx `decodeFromString`) is that
  generator's output, not a finding; a hand-rolled parser in a non-generated file is.
  (`@promptStyle` — the output-format presentation, `guide` / `inline` /
  `exampleOnly` — is on `template.prompt` ONLY; authoring it on `template.output` fails load
  with `ERR_UNKNOWN_ATTR`.)
- **`template.output`** (`@kind` = `document` | `email`; `@textRef`, `@subjectRef`,
  `@htmlBodyRef`, `@textBodyRef`, `@payloadRef`, `@format`, `@maxChars`, `@requiredTags`) —
  **outbound only.** Hunt hand-built document/email rendering the output template + generated
  render helper cover. It parses nothing: a parser here would be reading back text the system
  just rendered and sent.
- **`template.toolcall`** (`@toolName`, `@payloadRef`, `@maxTokens`) — hunt hand-declared LLM
  tool schemas a modeled tool call describes. `template.base` is the abstract base.

## Attr — `attr.*`

- **`attr.properties`** — the sanctioned author key/value escape hatch; hunt ad-hoc metadata
  stuffed into code comments / side-maps that could instead ride the properties bag.
  - **LEDGER — partial.** MetaObjects' requirements ledger says Free-form properties (`attrProperties`) is partial: do not present it as shipped.
- **`attr.filter`** — hunt hand-maintained preset filter definitions a modeled filter attr
  holds.
- **`attr.class`** — binding facet; hunt hand-wired type-binding facets. (`attr.base`,
  `attr.string`, `attr.int`, `attr.long`, `attr.double`, `attr.boolean`, `attr.intMap` are the
  value-type primitives behind typed attrs — not direct audit targets.)
- **Custom-provider extension point** (`attr.properties` is the one-off escape hatch;
  `template.toolcall` is the historical register→extend precedent) — hunt a *recurring,
  closed* variant set hand-coded as parallel modules (channels / providers / export targets)
  that a project-registered subtype with a closed variant discriminator + a small owned
  generator would own. Apply the ADR-0037 ordered test before proposing; advisory (VOCAB
  CANDIDATE); see `vocabulary-hygiene.md` "New-vocabulary OPPORTUNITY".

## Business rules — `transition.*`, `api.*`, `operation.*`, `binding.*`

Declared lifecycles and named operations (ADR-0066, experimental vocabulary). The vocabulary
loads and `verify` checks it wherever the requirement and rules gates run; the generated rows
below say which ports generate from it.

- **Lifecycles and named operations** (`transition.action` under a `field.enum`,
  `operation.command` / `operation.query` under an `api.operational`, `binding.rest`) — hunt
  hand-written status checks before a write (`if (order.status !== "paid")`), a status column
  updated without a condition on its current value, a permission check typed into a route
  handler, and a hand-written command or query endpoint whose input, output, permission and
  business errors the model could declare. The generated service checks the permission and the
  state, runs the hand-written body, and makes the guarded update; a declared command or query
  is a shell whose body you write. On Cloudflare D1 (`interactiveTransactions: false`) a
  declared command is refused (`ERR_STORE_NO_INTERACTIVE_TX`) and generation fails.
  - **CALIBRATION — generated in TypeScript and Rust; not in C#, Java, Kotlin and Python.** The vocabulary still loads and `verify` still checks it; a hand-written service is expected in a port with no service generator, and is not an adopter defect. Do NOT audit for the generated shape there.
- **Declared commands and queries** (`operation.command` / `operation.query` under an
  `api.operational`, `binding.rest`) — hunt a hand-written endpoint whose path, input, output,
  permission and business errors the model could declare: the routes, the input checks, the
  permission point and the declared-error answers are generated, and the body is the one piece
  written by hand. Java, Kotlin, Python and C# refuse an operation with `@transitions` at
  generation until their service layer lands.
- **API clients** (`api.operational` with its operations) — hunt a hand-written `fetch` wrapper
  for a declared API: per-operation URL building, input in the query string or body, a status
  switch onto the operation's error codes, and the base URL and bearer token read from
  hand-named variables. The generated client takes them from the operation model the routes are
  mounted from, and its variables from the names contract (`<API>_ADDRESS`, `<API>_CREDENTIAL`).
  - **CALIBRATION — generated in TypeScript; not in C#, Java, Kotlin, Python and Rust.** Only TypeScript generates it today. A hand-written client in another port is expected, and is not an adopter defect.
- **Rule names** — hunt state, transition, permission and error-code names typed as string
  literals beside the generated constants.
- **Contract types** — hunt hand-written input/output types for a declared operation.
  - **CALIBRATION — generated in TypeScript, C# and Rust; not in Java, Kotlin and Python.** A port without this generator has no contract types to point at: hand-written operation input and output types there are expected. The declarations still drive `verify`.
- **`api.eventing` / `api.batch`** (`operation.event`, `operation.export`, `operation.import`,
  `binding.messaging`, `binding.file`) — hunt a topic name, payload type, file path or schedule
  written in code and in a runbook that the model could declare once. Score only the second
  spelling: the publishing and file-handling code stays hand-written.
  - **CALIBRATION — no port generates it.** They load and verify; nothing is generated from them yet.

## Reporting — `object.report`, `dimension.*`, `measure.*`, `segment.filter`

- **`object.report`** (`dimension.attribute`, `dimension.time`, `measure.aggregate`,
  `measure.ratio`, `measure.derived`, `segment.filter`) — hunt a hand-written `GROUP BY` query
  or view with its own endpoint, a totals table assembled in application code, and a filter
  restated in several dashboards. A report with a read-only `source.rdb @kind: view` is
  lowered to a SQL view by `meta migrate` and served as one read-only list route (rows past a
  10,000 cap answer `report_too_large`); the web client gets a list hook, never a grid or form.
  Rust serves it from `service-routes`, paged like an entity list; the shared API tests do not
  cover that route yet.
- **Report export** — hunt a hand-written CSV or spreadsheet writer over a report's rows that
  `?format=csv|json|xml` on the generated route replaces.
  - **CALIBRATION — generated in TypeScript, C#, Java, Kotlin and Python; not in Rust.** Rust has no `report-export`: its report list route answers `?format=csv`, and a hand-written XML export there is expected.
- **Cube export** — hunt hand-maintained Cube (or other semantic-layer) cube files that restate
  the declared dimensions and measures.
  - **CALIBRATION — generated in TypeScript; not in C#, Java, Kotlin, Python and Rust.** A project on another port can still run the Node `meta` CLI's generator over the same model.

## Requirement — `requirement.*` (capability ledger)

The only axis here whose hunt is not "hand-written code the metadata describes" but
**hand-written PROSE that claims something about the code and nothing checks.** The rules
the gate applies (levels, statuses, codes) are in `requirements.md`, "Requirement rules".

- `requirement.functional` — `@statement`, `@status`, `@level`, `@counterexample` — hunt a
  `CAPABILITIES.md`, a features table in a README, a `docs/status/` tree, or a spreadsheet
  that lists what the system does and how done each item is. Prose goes stale silently; a
  declared requirement is a node the loader resolves and `meta verify` reports on.
- `requirement.architectural` — `@statement`, `@status`, `@counterexample`, optional `@level` —
  hunt a conventions doc, a lint rule with no enforcement, or an ADR whose ruling is
  restated in review comments ("we always do X"). `@level` is optional here on purpose:
  absent keeps the flat object-independent form, present opts into a taxonomy.
- `@implementedBy` — hunt the mapping from "capability" to "the code that provides it"
  living only in someone's head, a wiki table, or a comment. This is the load-bearing
  attribute: it is a REFERENCE the loader resolves, so a rename or deletion that
  invalidates the claim is caught, where prose would not be. **L4 says WHAT the software does and
  L5 HOW; either may name any part of the model, a node or a dotted `pkg::Owner.member` path** —
  reach for L5 for a rule about how it is done, the kind currently recorded only as a comment
  above a field. `@disposition`
  (`accepted` / `deferred`) + `@trackedBy` — hunt a known-and-tolerated gap recorded as a TODO,
  or a ticket number in a comment. **ABSENT disposition means UNDECIDED**, which is the point: a
  gap nobody has ruled on reads differently from one deliberately accepted.
- **The doc slots behave differently on this node type** — do not audit them by the generic
  rule below. `title` is CHARTERED here (a requirement's `name` is an identifier, so the label
  lives in `title`) and is **rendered** by the `requirements` generator, heading each entry
  after its dotted path; `summary` is INERT (nothing reads it, and `@statement` is already the
  required one-liner) and `meta verify` warns on one. So an absent `summary` is correct, a
  populated one is the finding, and a populated `title` is correct.

- **CALIBRATION — an absent ledger is not a defect.** A project that declares no
  `requirement.*` node gets one never-failing `verify` advisory and nothing else, and object
  coverage ("entities claimed by nothing") ships as a WARNING deliberately — a real estate
  carrying one requirement will report most of itself unclaimed on day one. Score the
  hand-written prose a ledger would replace, never the ledger's absence.

## Systems and estate — `system.*`, `app.*`, `resource.*`, `role.*`, `grant.*`, `credential.*`, `organization.*`, `build.*`

- **The estate** (`system.software` with its `app.*`, `resource.*` and `role.*` children,
  `grant.*` under a role, `credential.secret`, `organization.*`, `build.image`) — hunt an architecture diagram, a
  service inventory or a permissions spreadsheet that says which app reads which database or
  calls which API, kept apart from the code. Score the second copy of the description; the
  infrastructure code itself stays the project's.
  - **CALIBRATION — no port generates it.** The vocabulary loads and verifies; the core generates no code from it.
- **Which app serves each API, what carries it, and when its files arrive** (the systems
  provider's `meta verify` rules over `@provides`, `@carries`, `@extracts` and `@schedule`) —
  hunt a runbook or integration sheet that says which job publishes which feed, which topic or
  bucket it lands in, what role the export reads the reporting schema as, and the time the
  partner expects the file, kept apart from the cron lines and grants that must agree with it.
  Score the second copy; the scheduler and the grants stay the project's.
- **Residency and the calls an estate leaves** (the delivery pack's `residency` rule:
  `location.jurisdiction`, a resource's `@residency: confined`, `provision.resource`) — hunt a
  data-residency matrix or compliance sheet that says which country each copy of personal data
  may sit in, a per-environment list of the external API addresses a deployment needs, and
  which copy of a provider the estate deploys itself each of its own calls reaches, kept
  beside the infrastructure code. Score the second copy of the rule; the infrastructure stays
  the project's.
  - **CALIBRATION — available in TypeScript; not in C#, Java, Kotlin, Python and Rust.** The rule ships in the delivery pack, which runs in TypeScript's `meta verify` only (ADR-0069); in another port, a residency check written by hand is expected.

## Common documentation attrs (any node)

- `@description`, `@title`, `@summary`, `@notes`, `@deprecated`, `@replacedBy`, `@seeAlso`,
  `@aliases` — hunt weak/absent generated docs and deprecation tracked only in code comments;
  these doc attrs flow into JSDoc / XML-doc / Postgres `COMMENT` / Mermaid doc-gen, and
  `@deprecated` / `@replacedBy` model lifecycle the codebase tracks by hand. (`@notes` is the
  internal-only rationale slot — never emitted to user-facing doc-gen.) `@renamedFrom` on any
  item records its old name, so `meta migrate` keeps the data: hunt rename steps written by
  hand in migrations.

## Client tier — forms, grids, hooks

- **Forms, grids and hooks** — hunt hand-written form components, TanStack Query hooks and
  table column definitions over a modeled entity, whatever the backend: the client tiers are
  generated from the same model and call any port's generated routes.
  - **CALIBRATION — generated in TypeScript; not in C#, Java, Kotlin, Python and Rust.** The web client generators run from the Node `meta` CLI for a project on any backend.
- **Screens places, menus and routes** (`place.page` with `@opens`, `app.client @shell`) —
  hunt manually assembled client route tables, navigation menus, and raw path strings linking
  between screens when the model declares its places and frame; `screens-routes` emits typed
  places, menus, `canOpen`, model-typed `useOpen`, and routes from the screen map.
  - **CALIBRATION — generated in TypeScript; not in C#, Java, Kotlin, Python and Rust.** It belongs to the web client, which the Node `meta` CLI generates for a project on any backend; flag hand-built menus and routes only where that client is in use.
- **List pages, record pages and their addresses** — hunt hand-written pages around a generated
  list or record: page headers, side drawers, related-list tabs, "1–50 of 65" pagers, hash or
  path routers, and code that turns a list's query string into an API's own parameters.
  `screens-pages` (`webScreens()`) emits the pages and their route table; `routeFetcher()` hands
  an API with its own routes the request in parts.
  - **CALIBRATION — generated in TypeScript; not in C#, Java, Kotlin, Python and Rust.** The pages are React and belong to the web client, which the Node `meta` CLI generates for a project on any backend; flag hand-written pages only where that client is in use.

## Security — guards, operation permissions and credentials

- **Authorization typed into a handler (`handwritten-authorization-check`)** — hunt
  permission or role checks (`if (user.role !== …)`, `requirePermission(…)`) written inside a
  route or controller, and hand-coded API handlers added for owner-scoped or permissioned
  actions instead of declaring an `operation.command` or `operation.query` with `@permission`
  (served by `service` and `service-routes`). Authentication mechanisms (token or session
  verification, resolving the actor) stay bespoke; authorization points belong on declared
  operations so the generated shell asks the policy and only the body (reading the actor)
  stays project code.
- **Unguarded stock CRUD mounts** — hunt generated stock CRUD routes mounted without a
  framework authentication guard when the model does not intend them to be public, and hunt
  stock CRUD mounted open over user-owned rows (narrowing to `list` and `get` still
  leaks them) instead of excluding the entity from the stock routes and service generators
  (and regenerating) and declaring an owner-scoped `operation.query` or
  `operation.command` with `@permission` whose body filters by the actor.
- **Credentials on the wire and secrets in code** — hunt password or credential fields
  returned by an API, accepted on create/update, or filtered/sorted in project code (generated
  routes exclude `@secret` fields automatically), and hunt secret values stored in code,
  settings or client builds instead of read from a secret store at runtime for a declared `credential.secret`.
- **Generated HTTP security tests** (`security-tests`) — hunt missing 401/403 HTTP checks or
  route-inventory coverage on guarded generated routes: the `security-tests` generator derives
  one test per guarded route (401 with no actor, 403 without the permission, non-401/403 with
  the exact permission), a `400 limit_too_large` check on every paginated list, and a
  route-inventory check against an adopter-owned harness file (omitted on Rust/axum because axum
  exposes no route table).
- **Audit history** (`audit-events`) — hunt a hand-written audit or change-log table, a trigger that
  copies rows into a history table, and service code that inserts an audit row after each write: with
  `libraries: ["audit/db"]` the `audit-events` generator writes one row per write, in the write's
  own transaction, with the actor, the organisation and the values before and after.
  - **CALIBRATION — generated in TypeScript; not in C#, Java, Kotlin, Python and Rust.** Only TypeScript generates the rows. On another port the library's table is available and the application writes to it; check that it does so in the transaction of the change.
- **Generated permission policy** (`iam-policy`) — hunt an application's own `policy` that joins
  users, roles and permissions to answer the generated service, and a hand-kept list of
  permission names: with `libraries: ["iam/db"]` the `iam-policy` generator writes both, reading
  the roles the actor holds in the current organisation.
  - **CALIBRATION — generated in TypeScript; not in C#, Java, Kotlin, Python and Rust.** Only TypeScript generates it. On another port the application's own policy behind the generated guard is expected; a hand-kept permission list is still worth checking against the generated code.

## Cross-cutting

- **Open JSON bag vs a shape the readers already know (drift signature 12).** `field.string`
  + `@dbColumnType: jsonb` is the SANCTIONED untyped-column escape hatch (emits `unknown`,
  gated by every port's API-contract conformance tests) — never a finding on sight. It is a
  finding only when the code knows the shape. **Check the WRITER first** — the function writing
  the column declares the type (`related_memory_ids: list[str]`, `vector_scores: list[float]`, a
  serialized DTO); a reader-only hunt under-counts badly, because raw-SQL JSON paths are the
  rarest way to consume jsonb. Reader tells second: fixed-key `->>'key'` reads, casts, typed
  parsing (`model_validate` / `readValue` / `decodeFromString`), a hand validator. **Commonest
  sub-case, and mechanical: a writer typed `list[str]` / `string[]` / `List<X>` means the base
  subtype + `isArray: true`, never an object and never an open bag** — a plural name plus a typed
  collection is the whole test. A `*Json` suffix is a second free tell. Remedy ladder by the writer's
  type: `list[X]` → base subtype + `isArray`; `dict[str, X]` with a known X → **`field.map` +
  `@objectRef`** (emits `.$type<Record<string, X>>()` / `z.record`); a serialized DTO → `object.value`
  + `field.object @objectRef @storage: jsonb`; only `dict[str, Any]` with no key-pinning readers stays
  open. Every typed rung yields a TYPED HANDLE — Drizzle `.$type<VO>()` + Zod, a Pydantic model, a
  typed Exposed jsonb codec — never a JSON string the consumer casts. Remedy: an `object.value` +
  `field.object` `@objectRef` `@storage: jsonb` — the column stays jsonb. Not a finding for a
  pass-through bag, a third-party/LLM raw response, or an array of scalars (`isArray`).
- **A metadata-derived value spelled a second time (drift signature 11 — one rule, not two halves).**
  A literal in non-generated code or config that must EQUAL a value the metadata declares or a
  generator derives is a second spelling. The constants to reference: `<Entity>Names` (an
  object's short and full name, and its physical table / schema / column / index names, from the
  `names` generator); on TypeScript also the entity module's
  `$entity` / `$table` / `$path` and per-field `name` / `label` / `view` / `htmlType` / `rules` /
  `options`, with the browser-safe `<Entity>.meta.ts` twin, whose docblock says to use them INSTEAD
  of magic strings. A port with a generated ORM answers the physical-name surface with a typed
  handle (an EF property, an Exposed `Column`), already the gold standard; Python generates no
  ORM, so there its `<entity_snake>_names.py` constants are the only reference. **Hunt VALUE-first**
  — grep the non-generated tree, config included, for the values those artifacts carry, and trace each
  hit to its consumer — and **score only a site regeneration would not break.** Resolved references
  (typed handles, property access, typed filter keys, enum members narrowed by the generated union)
  and values the metadata does not own (a page route or link; the `/api` deployment prefix, which is `baseUrl` and deliberately not a
  constant) are exempt as consequences of that rule, not as a list. Raw SQL, the API resource path and
  the hand-built form are the three commonest shapes, never the set; a GraphQL field, a queue topic, a
  cache key or a `COPY` header scores by the same rule. Procedure, the emitted-vs-adopted ratio and the
  deferral rule: `drift-signatures.md` signature 11.
- **`extends`** (any depth, cross-package `::`) — hunt copy-pasted base-entity field blocks
  that should be an abstract base inherited via `extends` (the inheritance mechanism;
  `origin.*` never inherits).
- **Single-source config** — `apiPrefix` (where the generated routes mount; the web client
  takes its prefix from `baseUrl` on the fetcher provider, so check the two agree), the
  `naming` block of `.metaobjects/config.json` (column and table rules, read by every port)
  and per-target output dirs: hunt these values hard-coded in multiple places instead of
  resolved from config.
- **Filter + sort + pagination REST layer** — hunt hand-written query parsing, `LIMIT`/
  `OFFSET` pagination, total-count queries, and filter/sort handling the generated CRUD layer
  (9 filter operators `eq/ne/gt/gte/lt/lte/in/like/isNull` + sort + `?limit=N&offset=N` + count)
  already provides: the `?filter[field][op]` grammar, the generated allowlist and the
  `invalid-field` / `invalid-op` / `in`-over-cap 400s (api-contract corpus, both lanes).
  **Flag hand-rolled filter parsing** in a port that generates routes.
- **The richer list surface** (ADR-0068: free-text `?search=`, explicit `filter[or][N]` /
  `filter[and][N]` combinators and their nesting-depth cap, leading-wildcard gating) — hunt
  hand-written search and OR-filter handling beside a generated list route. Java binds
  `ListQuery` for a consumer-implemented repository; Python's router parses the parameters
  and its default repository raises `UnsupportedListQuery` until implemented.
<!-- shared:end capability-checklist -->
