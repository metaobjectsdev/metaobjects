# ADR-0057: Requirement checks and requirement tests run in every port

## Status

**Accepted** (2026-10-05). Reverses the "Checks — TypeScript only, by decision" boundary stated
in `docs/CONFORMANCE.md` ("Split coverage"), a decision that never had an ADR of its own.
Registers no vocabulary: `metamodelVersion` stays `1.1` and
`fixtures/registry-conformance/expected-registry.json` is untouched.
[ADR-0015](ADR-0015-single-shared-migrate-engine.md) is unchanged.

Contract tables, per-port work and the corpus case lists:
[`docs/superpowers/plans/2026-10-05-requirements-slice-1-checks-and-test-generators.md`](../../docs/superpowers/plans/2026-10-05-requirements-slice-1-checks-and-test-generators.md).

## Context

A requirement (`requirement.functional`, `requirement.architectural`) is metadata, and all five
ports load and validate it. Two things were built on top of that vocabulary, and both shipped in
TypeScript only:

- **The requirement gate.** `meta verify` checks that every claim resolves, that links sit at or
  below the link floor, that nesting agrees with levels, that a live policy is applied to
  something, and it reports the ledger on every run.
- **The test scaffold.** `requirementTests()` emits one test stub per claim, which the project
  fills in by hand and the three-way merge preserves.

The split was a decision, recorded as one in two places: `docs/CONFORMANCE.md`, "Split
coverage", quoted below, and `spec/capability-ledger.md`, in a section titled "The verify gate
is TypeScript-only, on purpose" (`docs/features/requirements.md` and the pillar summaries stated
the split without the reasoning):

> *Checks — TypeScript only, by decision.* The `meta verify` diagnostics over requirements ship
> in the TypeScript CLI; the other ports load and validate and stop there. Same call as ADR-0015:
> one implementation of a build-time gate rather than five, where the gate is not a per-port
> runtime concern.

The reasoning was the one ADR-0015 applied to schema migrations. The gate reads canonical
metadata, which is identical in every port, and prints diagnostics. A function with identical
input and identical output wants one implementation, not five kept in agreement by a test suite.

That reasoning does not carry over, for three reasons.

1. **A requirement test is code in the project's own language.** ADR-0015 holds because a
   migration's output is SQL, the same artifact whichever port the application is written in. A
   test is not: a pytest project needs a pytest file, a JUnit project a JUnit class, an xUnit
   project an xUnit class. One implementation of the scaffold serves one port by construction.
2. **The scaffold needs the gate's machinery anyway.** Generating a test from a requirement
   takes the same walk, the same address and the same claim resolver the gate uses. A port that
   scaffolds tests therefore already holds everything the gate is built from, and a port that
   generated tests from claims its own `verify` never checked would be scaffolding from a ledger
   it had not validated.
3. **Each port already runs a `verify` in the project's own build**, and already runs a shared
   check there: the field authoring lint, held across the ports by
   `fixtures/field-lint-conformance/`. The cost the original decision avoided, five
   implementations drifting, has a remedy this repository already uses.

## Decision

The owner has ruled that **every language runs the requirement checks and scaffolds tests from
requirements.** The clauses below are that ruling and the rulings that follow from it. None of
them is open.

### The gate

1. **Every port's `verify` runs the requirement gate**, on every run and with no subverb:
   `meta verify` (TypeScript), `metaobjects verify` (Python), `mvn metaobjects:verify` (Java and
   Kotlin, which share the Maven goal) and `dotnet meta verify` (C#). The gate is implemented
   per port, in the port's core library.
2. **The gate is held to the TypeScript reference by a shared corpus**,
   `fixtures/requirement-check-conformance/`. Its expectations are produced from the TypeScript
   implementation and committed. A port that disagrees with a committed expectation is wrong
   unless the reference is shown to be wrong first.
3. **Diagnostic message text is pinned by that corpus**, with the code, the severity, the path
   and the summary counts. The field-lint corpus already works this way.
4. **The strict switch keeps the code and raises the severity.** A live functional requirement
   that nothing implements is `WARN_REQUIREMENT_NOTHING_IMPLEMENTS` at severity `warn`. Under
   `--require-implementers` (or `META_REQUIRE_IMPLEMENTERS=1`;
   `-Dmeta.verify.requireImplementers=true` on the Maven goal) the same code is reported at
   severity `error`. There is no new `ERR_` code.
   The flag is not called `--strict`, because `verify` already has `--lax` on a different axis
   (ADR-0023 attribute strictness) and a `--strict` beside it would read as that flag's opposite.
5. **A model with no `requirement.*` node sees no change in any port**: no line printed, no
   exit-code change, no file generated. *(Narrowed by Amendment 1: a model that also declares a
   writable entity gets one advisory. The exit code and the generated files are still unchanged.)*

### The generator

6. **Every port ships a `requirement-tests` generator**: the existing TypeScript one, pytest for
   Python, JUnit Jupiter for Java and for Kotlin, xUnit for C#. It is implemented per port.
7. **The generator is held by a second shared corpus**,
   `fixtures/requirement-test-identity-conformance/`. It pins the *identity* of every generated
   test (its package, path, unit, id, witness key, status, skip state and digest), which is the
   same in five ports. It does not pin emitted bytes, which are each port's own language.
8. **Generated Java and Kotlin tests are JUnit Jupiter only.** A JUnit 4 project uses the
   renderer hook or ejects the generator.
9. **The digest covers six things**: subtype, level, status, statement, counterexample and the
   `implementedBy` list. It does not cover the title, description, notes, disposition,
   `trackedBy`, `supersededBy`, the name, the package or nested requirements. It answers "did the
   claim change", not "did the entry move". It is written into the generated file, which is what
   turns `verify --codegen` red when a claim changes.
10. **The filter that selects which requirements get a test is uniform.** Every port offers the
    same two options: a predicate over one shared *requirement view* (subtype, level, status,
    path, effective package and the distinct concerns of the resolved targets), and a switch for
    the warning that names what the filter excluded. With no predicate, the default is
    functional requirements at level 4 and 5.
11. **Generated tests import nothing from MetaObjects.** Python output imports `importlib` and
    `pytest`; JVM output imports JUnit; C# output imports xUnit.

### The witness model

12. **Outside TypeScript the generated test file is fully machine-owned** and rewritten whole on
    every run. No three-way merge is ported. Project code lives in a *witness*: a function the
    project owns, which the generated test calls. A requirement that is live or partial and has
    no witness is a failing test that names the function to write.
13. **A JVM or .NET generated test finds its witness through a generated interface**, with one
    member per test that is not skipped and a failing default for each. The project names one
    class that implements it. There is no run-time lookup by name (ADR-0001). A requirement that
    becomes live adds a failing default, which is a red test and not a compile break. A
    requirement that is retired or deleted removes its member. Whether a witness left behind
    then stops compiling depends on the language: always in Kotlin, where `override` is
    mandatory; in Java only when the witness method carries `@Override`; in C# only when the
    witness implements the member explicitly. A witness written in the other form goes stale
    silently, and each generated header names the form that does not.
14. **A Python generated test looks its witness up by name** in a configured module. Python has
    no static binding to offer, and this is test code, so it is the one by-name lookup in the
    design.
15. **TypeScript keeps its own model**: hand-filled stubs, preserved by the three-way merge. The
    witness model is not offered there.
16. **The Python interpreter floor is documented, not lowered.** The tool needs Python 3.11 or
    later to run. The tests it generates parse under the 3.9 grammar and need only pytest, so a
    project on an older interpreter runs the tool with a different one.

### What is a contract and what is a recommendation

17. **The generator, its renderer and the witness model are a recommended approach, not a
    contract.** The generator is a reference helper (ADR-0034 Amendment 3). It is ejectable in
    every port through that port's existing eject mechanism (`meta eject`, `metaobjects eject`,
    `mvn metaobjects:eject`, `dotnet meta eject`), and an application may change or replace its
    copy freely.
18. **The checks in `verify` stay stock.** They are not ejectable in any port, because they are
    the shared contract.
19. **`verify` still never reads test results.** The generator emits the tests, the codegen
    drift gate proves the set matches the ledger, an unfilled live test fails, and the project's
    own test run supplies "passing".

## Consequences

- **A change to a gate code, a message, the test identity or the digest is now a five-port
  change with a corpus edit.** Rewording one diagnostic touches five implementations and the
  committed expectations. That cost is the price of clause 3 and is accepted.
- **The analogy with ADR-0015 no longer applies to requirements.** ADR-0015 itself is
  unchanged: schema migrations stay owned by the TypeScript toolchain, for the reason that ADR
  gives. (Superseded in part by ADR-0015 Amendment 2: each language's native migration tool is
  first-class; the Node engine is the reference helper.)
- **The seven authoring-lint advisories stay TypeScript-only in this slice**, by the owner's
  ruling. They never fail a build. Porting them is a follow-up slice. Until then the split is
  narrower, not gone: the gate is in every port, its advisory lint is in one.
- **A project that declares requirements on a non-TypeScript port will see diagnostics it did
  not see before, and its `verify` may now fail.** That is the purpose of the change, and the
  `CHANGELOG.md` entry for the release says so.
- **JVM and .NET projects pay one setup cost.** The generated test module does not compile
  until the project creates its witness class.
- **A passing generated test proves that the witness ran**, not that the witness tests the
  claim. The boundary `docs/features/requirements.md` draws under "What a green run does not
  prove" still holds.
- **TypeScript and the other four ports differ in how a project supplies its test body.**
  TypeScript's emitted bytes do not change; its test names do not carry the package, and the
  other ports' identities do.

## Realization status

Realized by the change this ADR was accepted with. All five ports run the gate in their
`verify` and ship a `requirement-tests` generator, ejectable through each port's own mechanism.
Both corpora are asserted by every port; Kotlin has no CLI of its own and takes the gate and the
identity function from Java, with its emitted names asserted by its own generator test.
`docs/CONFORMANCE.md`, `docs/features/requirements.md`, `spec/capability-ledger.md` and the
pillar summaries were corrected in the same change and no longer state the TypeScript-only
split.

Two things remain TypeScript-only: the seven authoring-lint advisories (Consequences), and the
structured `--format` payload of `verify`.

## Amendment 1 (2026-12-05): a project that stores data and declares no requirement is advised

**Ruling.** The captain answered "Yes" on 2026-12-05 to the question "should `meta verify` advise
a project that has writable entities and no `requirement.*` nodes?", choosing the option that
puts the advisory in every port. Clause 5's promise, repeated in the pillar summaries as "a
project that declares no `requirement.*` nodes sees no change at all", is reversed for such a
project. The adopter review behind the question found a project whose ledger stayed empty
through two releases while its hand-written code grew, and nothing it ran ever mentioned the
absence: an opt-in that nobody is told about is not chosen, it is missed.

1. **The gate reports `WARN_REQUIREMENT_LEDGER_EMPTY`** when the project has authored no
   requirement of its own and at least one coverable entity is concrete, has a writable source
   (declared or inherited through `extends`) and is not in a shipped library's package. "Of its
   own" is the coverage-activation rule (FR-043 §5.4): an empty ledger file (what `meta init`
   scaffolds), a library's ledger and a dependency's all count as none. A model whose entities
   store nothing (no source, or only read-only sources) still sees no change.
2. **It never fails a build.** Its severity is always `warn`; no switch raises it, and
   `--require-implementers` does not touch it. It has no path and adds nothing to the summary,
   which stays `null` unless a library's or a dependency's ledger is loaded.
3. **One off switch, spelled the same in every port:** `"verify": { "requirements": { "missing":
   "off" } }` in `.metaobjects/config.json` (default `warn`). It is read by the config reader
   that reads `verify.lifecycle.unreachable`, and a value other than `warn` or `off` is refused.
4. **Every port that has `verify` reports it**, held to the TypeScript reference by the
   `ledger-empty-*` cases of `fixtures/requirement-check-conformance/` (whose `options.json`
   now takes the `verify` block). Rust has no requirement gate yet (RS-V2), so its `cargo meta
   verify` computes this one advisory on its own, gated by the same cases.

Registers no vocabulary: `metamodelVersion` and `expected-registry.json` are untouched.

## Amendment 2 (2026-12-26): reading JUnit test results, estate link counts, and Rust parity

**Ruling.** `verify` now reads JUnit XML test results in every port and flags every `live`
functional requirement at level 4 or 5 that has no passing test, as a warning by default and as
an error under `--require-verified`. Every match is a strict typed join on the generated test's
identity (`id` or `witnessKey`); free-text matching (the retired `@verifiedBy` pattern) remains
banned. Clause 19's statement that TypeScript's test names omit the package, and the earlier
note that Rust has no requirement gate or `requirement-tests` generator, are superseded.

1. **Uniform generated test identity.** Every port's `requirement-tests` generator names each
   test by the full `id` (`<package>::<path> [<unit>]`, or `<path> [<unit>]` when packageless)
   or emits a test method/function whose exact name is `witnessKey`, both pinned by
   `fixtures/requirement-test-identity-conformance/`. Specifically:
   - TypeScript's default stub uses the full `id` as the test name.
   - Python's generated test functions are named `<witnessKey>` directly (without a `test_`
     prefix) and a generated `requirements/conftest.py` registers `pytest_pycollect_makeitem`
     so `pytest --junitxml` discovers and emits `<testcase name="<witnessKey>">` with no extra
     packages or user config.
   - Java and Kotlin JUnit Jupiter methods, C# xUnit `[Fact]` methods, and Rust top-level
     `#[test] fn` integration tests all carry `witnessKey` as the method/function name.
2. **Strict JUnit XML ingestion (`--requirement-results <file>`, repeatable).** Every port's `verify`
   accepts one or more JUnit XML files (`--requirement-results` in TypeScript, Python, C# and
   Rust; `-Dmeta.verify.requirementResults` in Maven). A `<testcase>` matches a generated test
   identity **only** when its `name` attribute equals `identity.id` or `identity.witnessKey`
   exactly — no substring, suffix, regex or classname fallback. Missing, unreadable, malformed
   or non-JUnit files (root element other than `<testsuite>` or `<testsuites>`) fail the run
   with an error naming the file. DTD declarations are prohibited when parsing XML.
3. **`WARN_REQUIREMENT_LIVE_NOT_VERIFIED` and `--require-verified`.** When results files are
   given, every `live` functional requirement at level 4 or 5 whose test(s) failed, were
   skipped, or did not appear in the results raises `WARN_REQUIREMENT_LIVE_NOT_VERIFIED` stating
   which (`failed`, `was skipped`, or `is not in the results`) and naming the test id(s).
   A requirement is verified when one of its two identity sets passed completely: its
   concern-grain tests or its member-grain tests. Failing takes precedence over skipped over
   missing. A `witnessKey` that two or more requirements share proves none of them; only the
   full `id` counts, and the warning names the requirements that share the key. Passing `--require-verified`, setting `META_REQUIRE_VERIFIED=1`, or configuring
   `"verify": { "requirements": { "verified": "required" } }` in `.metaobjects/config.json`
   (values: `warn` default, or `required`) elevates `WARN_REQUIREMENT_LIVE_NOT_VERIFIED` to an
   error and fails with an error when no `--requirement-results` file is supplied. `planned`,
   `partial` and `retired` requirements raise nothing under this check.
4. **Estate links from the registry's `ref` facet and updated summary line.** A requirement is
   counted as linked when it resolves `@implementedBy` cleanly OR participates in any resolved
   typed reference declared via a registry `ref` facet between a `requirement.*` node and a
   non-requirement node (either direction, excluding requirement-to-requirement references).
   `WARN_REQUIREMENT_NOTHING_IMPLEMENTS` now checks these estate links as well and states
   `"has a typed link"`. The summary line replaces the bare `N live` count with:
   - when results were supplied:
     `N live: L linked, V verified, U not verified (F failed, K skipped, M not in results)`
     (with non-zero breakdown clauses only, plus `S untouched stub(s)` in TypeScript, and omitting `U not verified (...)` when `U == 0`);
   - when no results were supplied:
     `N live: L linked, verified: not measured` (adding `(S untouched stub(s))` in TypeScript
     when unmodified generated stubs exist in `.metaobjects/.gen-state/.hashes/`).
5. **Rust brought level.** Rust now runs the full requirement gate in `cargo meta verify`,
   ships an ejectable `requirement-tests` generator emitting a runnable `meta_requirement_tests`
   crate with top-level `#[test] fn <witnessKey>()` tests over a `RequirementWitnesses` trait,
   and passes every case in both `fixtures/requirement-check-conformance/` (66 cases) and
   `fixtures/requirement-test-identity-conformance/` (27 cases).
6. **Honesty boundary preserved.** Passing test results prove only that each requirement's test
   ran and exited green — never that the assertion tests the claim or that a status is true.

Registers no vocabulary: `metamodelVersion` and `expected-registry.json` are untouched.

## Amendment 3 (2027-01-01): a project can refuse a wrong shape, and levels 4 and 5 name any part of the model

**Ruling.** How the requirements are structured is part of approving an application, and it has to
be enforced before anything is built. The gate checked that a ledger is consistent; it did not
say that it is well built. Three settings let a project ask for that. Each is off when absent,
so no project changes until it asks.

1. **Three settings in `.metaobjects/config.json`, beside `missing` and `verified`** under
   `verify.requirements`, read by every port's config reader: `levels` (`optional`, `required`),
   `levelOne` (a whole number, 0 or more) and `answered` (a list of packages). Any other value is a
   configuration error naming the key.
2. **Five codes, all errors, all from the gate and none from the loader.**
   - `levels: required`, for the project's own requirements: `ERR_REQUIREMENT_NO_LEVEL` (an
     architectural one without a level; a functional one is already `ERR_REQUIREMENT_BAD_LEVEL`),
     `ERR_REQUIREMENT_NO_LEVEL_ONE` (level 2 to 5 nested under nothing) and
     `ERR_REQUIREMENT_L5_WITHOUT_L4` (a functional level 5 not directly under a level 4).
   - `levelOne`: `ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE`, once, when the project's own functional
     level 1 requirements that are not `retired` outnumber it.
   - `answered`: `ERR_REQUIREMENT_UNANSWERED`, for an architectural requirement with no level, or
     at level 3 or deeper, in a listed package with no answer, and for a listed package the ledger
     holds no requirement of. A requirement with no level needs an answer too; only levels 1 and 2
     are excused, because they are headings. In a listed package the answer decides, so
     `ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS` is not reported there.

   "The project's own" is the coverage-activation rule (Amendment 1, clause 1): a shipped
   library's and a dependency's requirements are never refused for their shape and never counted.
3. **`gen` stops too.** With any of the three on, every port's generate command runs the gate over
   the whole model before it writes, and writes nothing, records included, while the gate reports
   an error. It does not ask whether a live requirement's test passed: no test can have run on
   code that is not generated yet.
4. **The two rules that tied a level to a kind of node are removed**, for every project:
   `ERR_REQUIREMENT_L4_NOT_OBJECT` and `ERR_REQUIREMENT_L5_NOT_MEMBER`. Level 4 says what the
   software does and level 5 how it does it. What a claim is about and which part of the model makes
   it true are different questions, so both levels may name any part of the model.
   `ERR_REQUIREMENT_L5_WITHOUT_L4` holds the order between them instead. Links stay illegal at
   levels 1 to 3.
5. **`meta init` switches on `levels` only** in a new project, and nothing in an existing one.
   `levelOne` is not switched on, because a few level 1s are normal for an application.
6. **The gate reads that there is an answer, never that it is true.** Clause 6 of Amendment 2 holds
   here as well.

One thing the gate cannot see: a `notes` text the package shipped reads like a reason the
project gave. A published package of defaults therefore leaves `notes` empty.

Every case is pinned in `fixtures/requirement-check-conformance/`. Registers no vocabulary:
`metamodelVersion` does not move, and `expected-registry.json` changes in description text only.

## Alternatives considered

- **Keep the checks TypeScript-only and have other ports run the Node CLI for them.** Rejected:
  the scaffold cannot be single-port (Context, reason 1), and once a port has the scaffold's walk
  and resolver the gate is a thin layer over them.
- **A new `ERR_REQUIREMENT_NOTHING_IMPLEMENTS` code for the strict switch.** Rejected: one
  finding under two codes splits every suppression, report and corpus case keyed on the code.
  Object coverage already works the other way, with one code and a named severity constant.
- **A run-time lookup by name for JVM and .NET witnesses, as Python does.** Rejected: it is
  runtime reflection (ADR-0001), and a witness for a deleted requirement would go on existing
  unnoticed. The interface makes that a compile error in Kotlin always, in Java when the
  witness method carries `@Override`, and in C# when the witness implements the member
  explicitly (clause 13).
- **Port the three-way merge to four more languages.** Rejected: none of those ports has one,
  and the witness model keeps hand-written code out of the generated file altogether.
- **Emit JUnit 4 as well as Jupiter.** Rejected: the renderer hook and eject already cover a
  JUnit 4 project, and a second stock output is a second thing to test and document in two ports.
- **A digest over every attribute.** Rejected: an edit to a title, a note or a disposition would
  turn every generated file stale without the claim having changed.
- **Pin codes in the corpus and leave message text to each port.** Rejected: the message is what
  an adopter reads, and unpinned prose is where the ports would drift first.
- **Lower the Python floor to 3.9.** Rejected: the generated output already runs there, and the
  tool can be run with a different interpreter than the project's own.
- **Per-port filter options**, with the predicate offered in TypeScript and Python only.
  Rejected by the owner: the filter is uniform.
- **Make the generator's output a cross-port contract.** Rejected: it writes code into the
  adopter's repository, which makes it a helper the adopter owns. The identities are pinned so
  the ports agree on *what* is tested; how the test is written is the application's to change.
