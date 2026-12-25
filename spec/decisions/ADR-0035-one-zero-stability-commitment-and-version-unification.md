# ADR-0035: MetaObjects 1.0 — stability commitment, compat policy, and version-line unification

## Status

**Accepted** (2026-06-29; all **[RATIFY]** items resolved 2026-07-02). Amended 1–5; the
release-level rule in force is **Amendment 5** (2026-11-18), which supersedes Amendment 1.
Companion checklist: [`docs/1.0-readiness.md`](../../docs/1.0-readiness.md).

This ADR frames the decisions a 1.0 release commits to. All bracketed **[RATIFY]**
items are now resolved:
- **§2 version-line strategy — decouple:** npm/PyPI/NuGet `→1.0.0`, Java/Kotlin
  `→8.0.0`, tied by a shared `Metamodel 1.0` spec version.
- **§3 A2 FR-024 — defer** (reserved-but-unregistered post-1.0).
- **§3 A3 deprecated export — remove at the 1.0/8.0 cut** (G2, not before).
- **§3 A4 own-your-codegen — ratified per-port-idiomatic + documented.**

It does not itself change code; the one-time moves it commits to (version
re-baselining, the export removal) execute at the cut per `docs/1.0-readiness.md` §G.

## Context

Two recent shifts make 1.0 both *achievable* and *meaningful*, and they are the
turning point:

1. **Scaffold-and-own (ADR-0034).** Generated code is now owned and disposable in
   the consumer's repo; the library ships the engine + reference templates that
   `meta init` copies. This **collapses the public surface** that 1.0 must keep
   stable — the generator internals stop being an API consumers couple to.
2. **The `metaobjects-audit` skill.** The project can now assess how well an app
   has adopted the standard. You can only audit an adoption surface that is stable
   enough to *define* "well-integrated" — the audit is the maturity signal that the
   surface has set.

Against that, the honest tension: the last two lines each shipped **breaking changes
in a minor** — `0.14.0`/`7.6.0` (verify strict-by-default; the jsonb open-bag
contract) and then `0.15.0`/`7.7.0` (the metamodel-1.0 vocabulary program:
instant-default timestamps + the `@dbColumnType` slim). That second round was the
*intended* pre-1.0 vocabulary finalization (ADR-0036/0037/0038) — a decision framework
now governs future additions, so the churn should stop here — but it does mean the
breaking-change rate has not yet demonstrably dropped. 1.0's entire value is the
*compat promise*, so 1.0 is gated less by "are the features there" than by "has the
breaking-change rate dropped enough to commit to no-breaking-until-2.0" — which now
wants at least one no-breaking release *after* `0.15.0`/`7.7.0`. Three things are still in motion: FR-024 (declared
`api.*`/`operation.*`/`binding.*` — net-new vocabulary), the deprecated
`@metaobjectsdev/codegen-ts/generators` export ("removal in a future major"), and
the fact that "own your codegen" is TS-led (`meta init`) while the JVM/Python/C#
ports own generators via build config.

The version lines also diverge: npm/PyPI/NuGet are on `0.x`; Maven Central is on
`7.x` (a line the Java project inherited, never a public semver commitment). This
divergence turns out to be **unbridgeable by unification** — Maven cannot go
backwards to `1.0` (§2) — which is what drove the decoupled, spec-versioned strategy.

Since this ADR was drafted, one more breaking round shipped: **`0.15.1`/`7.7.1` —
the `index.*` type + `identity.secondary` key-purity (ADR-0040, `@unique` removed)**.
That was the last breaking move when this was written; `0.21.0`, `0.24.0`, `0.24.1` and
`0.25.0` followed. The quiet-period clock it reset is **retired — see Amendment 3.**

## Decision

### 1. What 1.0 stabilizes — the compat surface (semver applies; breaking ⇒ 2.0)

The **covered set below is what `Metamodel 1.0` names** (§2): the shared spec version
*is* this compat surface. A breaking change to any covered item bumps the spec
version's major (Metamodel 2.0) and forces a major on every affected package;
per-port packages may move for their own reasons without touching the spec version.

**Covered** (a breaking change here requires a MAJOR bump after 1.0):
- **The metamodel vocabulary** — the registered type/subtype/attribute set, enforced
  by `registry-conformance` (`expected-registry.json`). This is *the* durable spine.
- **The canonical authoring + interchange format** — canonical JSON keywords/`@`-attr
  rules (ADR-0006), sigil-free YAML, `extends`/`@via` grammar, package `::` syntax.
- **The wire / normalization contract** — cross-port serialized form (currency minor
  units, pagination, native-return-type contract ADR-0019, jsonb parsed-value).
- **The CLI command surface** — `init` / `gen` / `verify` (per-port: `meta`,
  `dotnet meta`, `mvn metaobjects:*`, `metaobjects`) and their *documented* flags
  (incl. `--lax`/`-Dmeta.lax`, the verify subverbs).
- **The scaffold-and-own contract** — what `meta init` scaffolds and the `Generator`
  interface owned templates implement.

**Not covered** (may change in a minor):
- Generator internals and the reference templates themselves (owned/disposable).
- Runtime-library helper internals (best-effort; idiomatic per port).
- Anything explicitly marked experimental/reserved and not yet in the registry.

### 2. Version-line strategy — **[RATIFIED 2026-07-02: decouple]**

The prior draft recommended unifying all ports to `1.0.0`. **That is rejected: it
is not achievable for the JVM ports.** `1.0.0 < 7.7.1` under both semver precedence
(compared numerically, left to right) and Maven's `ComparableVersion`, and
npm/Maven Central/PyPI/NuGet all *forbid* republishing a lower coordinate over a
higher one. Rolling Maven `7.7 → 1.0` would make the stable release rank **older**
than what JVM adopters already have — every ranged dependency (`[7.0,8.0)`) and
"latest" resolution would silently refuse the upgrade. A package cannot go
backwards; the registries enforce it.

**Decision — decouple the shared *spec* version from the per-ecosystem *package*
versions.** This is the OpenTelemetry / Protobuf-editions model, and it is the
natural fit for a project whose thesis is already "the metamodel is the durable
spine, generated code is disposable":

- **A shared `Metamodel 1.0` spec version** is the coordinating artifact and the
  bearer of the stability promise (see §1). Every port advertises *"implements
  Metamodel 1.0"*, asserted by the conformance corpora that already run
  byte-for-byte across all five ports (our executable analog to OTel's
  spec-compliance matrix). The spec version bumps **only** when the shared
  vocabulary or wire/canonical contract changes — not for per-port work.
- **Package versions stay ecosystem-natural and only move forward:**
  - **npm / PyPI / NuGet:** `0.15.x → 1.0.0` — a legitimate forward move that fires
    the semver 1.0 promise.
  - **Java / Kotlin (Maven Central):** `7.7.x → 8.0.0` — a forward major. This is the
    **Angular 2→4 precedent**: jump a mature sibling *up* to a clean major rather
    than force a false, resolver-breaking alignment. `8.0` reads honestly as "the
    stable major after the 7.x line."
- **"The stable release" = Metamodel 1.0**, delivered simultaneously as
  npm/PyPI/NuGet `1.0.0` + Maven/Kotlin `8.0.0`.

The two lines never collide: npm climbs `1.x → 2.x…` and Maven climbs `8.x → 9.x…`
on separate registries with no shared coordinate. The only shared number is the
spec version, which is not a package coordinate.

*Alternatives rejected:* **unify-all-up-to-`8.0`** (forces the young ports to `8.0`,
implying seven prior stable majors that never existed, and still needs permanent
Arrow-style lockstep to deliver "same number = same features"); **unify-to-`1.0`**
(resolver-illegal for Java, above); **keep-independent-with-no-spec-version** (viable
— the AWS/Sentry default — but squanders the project's core asset: a single
conformance-gated metamodel that *is* the coordinating artifact).

**Implementation dependency:** decouple requires a machine-readable
`metamodelVersion` marker — a field in the spec/registry every port emits, asserted
by the conformance matrix. Pre-cut the vocabulary is "Metamodel 0.x / in
development"; the cut *freezes* it as `1.0` (mirroring OTel's own 0.x→1.0). Tracked
in `docs/1.0-readiness.md` (§C).

### 3. Gating items — the breaking-change consolidation window — **[RATIFIED 2026-07-02]**

Treat the next one or two releases as the window to land every breaking change we
still want, then freeze. Before cutting 1.0:
- **FR-024 declared-API — [RATIFIED: DEFER].** `api.*`/`operation.*`/`binding.*` stay
  **reserved but unregistered** post-1.0 (they are already absent from
  `expected-registry.json`; ADR-0030 defines the shape). Adding them later is
  *additive*, so deferral costs nothing and keeps the declared-API surface out of the
  1.0 breaking window. It removes the only remaining candidate for another breaking round
  (§C3), and is the ratified half of the 1.0 scope statement (readiness G3a). *(It was
  originally justified as "what makes the quiet period achievable"; that gate is retired —
  Amendment 3.)* Tracked in #10.
- **Deprecated `codegen-ts/generators` export — [RATIFIED: REMOVE at the cut].** The
  `@deprecated ADR-0034` re-exports (`entityFile`/`queriesFile`/`routesFile`/`barrel`
  from `@metaobjectsdev/codegen-ts/generators`) are removed **as part of the 1.0/8.0
  major bump (G2)** — *not before*. Removing an export is itself a breaking change;
  doing it at the major absorbs it. *(The original reason not to do it earlier was that it
  would restart the quiet-period clock; that gate is retired — Amendment 3. Removing the
  export at the major is still right, because it is a breaking change either way.)* Consumers migrate to the `meta init`-scaffolded owned
  copies under `codegen/generators/*`.
- **Cross-port "own your codegen" — [RATIFIED: idiomatic + document; SUPERSEDED 2026-09-22 by
  ADR-0034 Amendment 3 — every port gets an eject command, and until it does its generators
  are labelled preview. An adopter estate showed that subclassing and selection do not let an
  adopter own a generator's emit logic.]** The per-port
  split is intentional and *not* a parity gap to close: TS uses `meta init`
  scaffold-and-own; the JVM/Python/C# ports own their codegen via build config
  (Maven `metaobjects:gen`, `metaobjects gen`, `dotnet meta gen`). Documented in
  `docs/features/own-your-codegen.md` (readiness D4).
- **Metamodel freeze:** the metamodel-1.0 vocabulary program (`0.15.0`/`7.7.0`;
  ADR-0036/0037/0038) was the intended finalization, and ADR-0037 sets the framework
  for future additions; `registry-conformance` is the enforcer. **When this was written
  the last breaking move was `0.15.1`/`7.7.1` — the `index.*` type + `identity.secondary`
  key-purity (ADR-0040, `@unique` removed); it is now `0.25.0`/`7.25.0`, and the current
  chain is tracked in `docs/1.0-readiness.md` C3 rather than restated here.** The
  quiet-period clock this bullet went on to require is **retired — Amendment 3**
  (only A2/FR-024 could add another breaking round — hence it must
  land additively or defer).
- **Cadence discipline (going forward).** The fast Maven minor cadence (`7.3→7.7` in
  ~17 days) was breaking-change *velocity*, not mislabeling — but the decouple scheme
  (§2) fixes the underlying churn: most releases stop being metamodel events. Apply
  the semver rule strictly — the trigger is *new public surface, not code size*: a
  **package MINOR** adds surface a consumer can newly depend on (codegen output, a CLI
  flag, a newly-supported vocab member — **but see Amendment 1: "vocab member" is too
  coarse, and taking it literally re-created exactly the minor churn this bullet was
  written to stop; Amendment 5 replaces both with a feature test**); a **package PATCH** is a bugfix/refactor with
  no new surface (e.g. the `0.15.2` output-prompt fix — one-port, no surface); the
  **Metamodel spec version** bumps only when the shared vocabulary/wire contract
  itself changes. A run of minors for non-additive changes is the "minor churn"
  anti-pattern.
- **Cross-port conformance complete:** all corpora green; the cross-port
  api-contract jsonb gate fully wired (TS/Python/Java/Kotlin/C#).
- **Migration + policy docs:** a `0.x → 1.0` migration guide and a published
  compatibility policy (this ADR's §1, consumer-facing).

## Amendment 1 (2026-08-17) — "a newly-supported vocab member" splits three ways

> **Superseded by Amendment 5 (2026-11-18)** for choosing a release's level: the unit is now
> the feature, not the kind of vocabulary. Kept as the record of the reasoning at the time.

The cadence-discipline bullet above lists "a newly-supported vocab member" among the
triggers for a package MINOR. Applied literally it became a rule that **any** registry
addition is a MINOR — and that rule produced the churn this ADR exists to prevent:
`0.22.0` and `0.23.0` were both cut MINOR for additions a project declaring no
`requirement.*` nodes could not observe at all, each changelog saying so in its own
opening paragraph. Four registries move per cut here, so a wasted minor is not free.

The error is treating `expected-registry.json` as consumer surface. It is an **internal**
gate: five ports byte-matching one manifest is how we stop the ports drifting from each
other. Its churn is evidence about *us*, not about an adopter's project. "New public
surface, not code size" was the right instinct; "vocab member" was the wrong unit.
Vocabulary sorts by what it can do to a consumer:

- **A new ATTRIBUTE ⇒ PATCH.** Reachable only by authoring it; every existing document
  loads unchanged and emits byte-identical output. Nothing to adopt deliberately.
- **A new top-level TYPE ⇒ MINOR.** A new modeling concept with its own children,
  validation, and usually tooling surface (`requirement.*` brought a `verify` pass and
  summary output). Genuinely new surface to depend on.
- **A new SUBTYPE ⇒ either, and the test is whether it is INERT.** PATCH when only
  authoring it can reach it: no existing valid document changes meaning or output,
  nothing previously permitted is narrowed, nothing reserved is consumed. MINOR when
  any of those fails — closing a wildcard, promoting a reserved-not-registered member
  (ADR-0007 Amendment 2 / ADR-0040), or shifting what the recommended shape for an
  existing field is — or when it headlines a release and you want the range bump on
  purpose.

The caret rule is not to be inverted. "Pre-1.0 `^0.22.x` resolves `<0.23.0`, so a
consumer adopts a MINOR deliberately" is a reason to **choose** MINOR when that gate is
wanted; it is not a reason additive vocabulary must be MINOR. A minor spent on a change
nobody can observe is a gate you no longer have when something real needs it.

This amendment changes cadence policy only. It does not touch §1's post-1.0 compat
promise: after 1.0, a **breaking** change to the metamodel vocabulary still requires a
MAJOR, whether the break is an attribute, a subtype, or a type — **but see Amendment 2
for WHICH major: the metamodel's own, not the package's.** Operational form of the
rule (with worked rows): `docs/RELEASING.md` → "Versioning policy".

## Amendment 2 (2026-08-20) — two contracts, two numbers

**Severs §1's clause "and forces a major on every affected package."** A breaking change
to the METAMODEL moves `metamodelVersion` and does **not**, by itself, move a package
major. Design: [`docs/superpowers/specs/2026-08-20-two-contracts-versioning-design.md`](../../docs/superpowers/specs/2026-08-20-two-contracts-versioning-design.md).

§1 bound two unrelated promises to one number: the SOFTWARE surface (exports, CLI flags,
generated-code shape) and the METADATA contract (registered vocabulary, canonical format,
wire contract). Under that binding, one vocabulary retirement drags npm to `2.0.0` and
Maven to `9.0.0`, and the package majors become a running count of metamodel edits. The
measured cadence — **19 minor lines in 87 days** across 90 tags — is what makes the
consequence concrete rather than theoretical, and the ADR-0052 roadmap correction
(2026-08-19) is where it first bit: a post-1.0 `1.1` could not carry FR-037's or FR-038's
vocabulary retirements *because of this clause*.

After this amendment:

- **Package version** (npm/PyPI/NuGet `1.x`, Maven `8.x`) promises the software surface.
  Full SemVer; a break is `2.0.0` / `9.0.0`.
- **`metamodelVersion`** (`"1.0"` at the cut; the current value is the first key of the
  byte-gated `expected-registry.json`, shipped in all five ports since #145) promises the
  metadata contract. A break moves ITS major.
- §1's covered set is unchanged in *content*. What changes is which number carries it:
  the metamodel vocabulary, the canonical/interchange format and the wire contract are now
  borne by `metamodelVersion`; the CLI surface and the scaffold-and-own contract stay on
  the package version, where they belong.
- **A package MINOR is "never breaking ON THE SOFTWARE SURFACE."** A release that breaks
  the metadata contract also moves `metamodelVersion` and says so in the changelog.

**The cost, stated so it is not discovered later.** Post-1.0 the caret rule stops being a
gate — `^1.0.0` accepts `1.1.0` — so the package MAJOR is the only coordinate a resolver
refuses to cross. Severing this link removes the only *mechanical* protection against
auto-adopting a metadata break. What replaces it today is that the adopter set is
**enumerable and reachable** (six projects). That is a true statement about 2026 and a
coherent basis for the trade; it is written here because it is a premise that expires.

**Deferred, with triggers.** A declared metadata target plus a loader/`verify`
compatibility check — the mechanical replacement — is deferred until the adopter set stops
being reachable. It is more expensive than it looks: `metamodelVersion` is a property of
the LIBRARY, and there is nowhere an adopter declares *"my metadata targets Metamodel
1.0"*; adding that is new vocabulary in five ports plus a compatibility matrix.
Per-item `experimental`/`stable` markers (Kubernetes) and editions (Rust) are likewise
deferred with written triggers in the design doc.

**Cadence is a separate lever and is free.** Nothing forces one release per merged change;
batching removes most of the number pressure without any policy change at all.

**Enforced, because it was not before.** `metamodelVersion` read `"0.9"` from PR #145
through 57 releases — including `0.21.0`, which deliberately broke the metamodel. This
amendment hands it the compat promise, so it ships with
`scripts/check-metamodel-version.mjs` (the `gates` lane): a diff of
`expected-registry.json` against the last release tag, classified, requiring the declared
version to have moved by at least that much. Its one blind spot is stated rather than
hidden — a rule can change with no machine-readable footprint (#210's only manifest edit
was a `rules` prose string), so prose changes prompt a question instead of being
classified. Operational detail: `docs/RELEASING.md` → "The two-contracts rule".

## Amendment 3 (2026-09-06) — the quiet period is retired; the correction bar replaces it

**Every reference to a "quiet-period clock" above is superseded by this amendment.** Where
the text below says a breaking move "resets the quiet-period clock" (§Context, §Decision's
metamodel-freeze and deprecated-export bullets), read it as a record of the reasoning at the
time, not as a live constraint. `docs/1.0-readiness.md` §G3 carries the ruling in full.

**What was retired.** G3 required "at least one coordinated release after the last breaking
move with no metamodel-breaking changes, to prove the rate has actually dropped."

**Why — and it is NOT that the gate failed to converge.** It did converge:
`metamodelVersion` held at `0.13` across `v0.24.2`, `v0.24.3`, `v0.24.4` and `v0.24.5`, four
consecutive coordinated releases, and `0.24.2` was ruled the quiet release. `0.25.0` moved it
to `0.14` **by decision**, spending the pre-1.0 breaking slot deliberately.

That is the defect. **A quiet period samples a variable the maintainer sets** — whether we
chose to break something lately — and hands the answer back as though it were evidence about
the design's stability. Intent is better declared than sampled. Its incentive also runs
backwards: the cheapest way to earn 1.0 under it is to stop improving the metamodel, and at
this project's cadence what it reads is velocity, not instability.

**And it does not buy what it appears to buy.** Under Amendment 2 the metamodel and package
axes are separate contracts, so post-1.0 `^1.0.0` accepts `1.1.0` and a metamodel change
reaches an adopter on a routine update with no package major to refuse it. A quiet release
before the cut protects none of that.

**What carries the promise instead** is the correction bar now in
`docs/compatibility-policy.md` ("Correcting input we wrongly accepted") plus the
`meta upgrade --apply` path: a three-part test under which a form that never had a valid
meaning may stop loading in a PATCH, explicitly NOT covering the retirement of vocabulary
that worked. That distinction is what makes the bar admissible — `retired-vocabulary.ts`
refuses to let a *retirement* load again on the reasoning that "a 'helpful' shim is how a
retirement quietly stops being one", and input that never had a valid meaning is a different
population.

**Consequence for §2's readiness argument:** A2's deferral of FR-024 is still correct and
still load-bearing, but it is now the ratified half of a **scope statement** (readiness G3a),
not a way to "make the quiet period achievable."

## Amendment 4 (2026-09-22) — the generator tier is CONVENIENCE, and convenience is always PATCH

**The versioned surface is the metamodel, the core libraries and the codegen ENGINE. The
generators and what they emit are not on it.** Adding a generator, changing what one emits,
or replacing a reference template wholesale is a **PATCH**, in every case, with no appeal to
the tables below.

**Why this is a property of the design and not a concession.** Scaffold-and-own (ADR-0034)
means an adopter takes a COPY of a generator and owns it. Nothing in their build follows our
edit unless they re-run `meta gen` and accept the diff, and a hand-edited generated file is
refused by name rather than overwritten. So a generator change cannot reach an adopter who
has not opted into it — which is exactly the property a MINOR exists to signal, already
provided by the mechanism. Spending a MINOR on it buys nothing and costs the gate: a project
that renumbers for every template improvement has no version left to raise when the
metamodel actually moves. Owner ruling, 2026-09-22, in these words: *"codegen is something
each app makes a copy of and they can choose to take the new versions or not. it's pure
convenience not part of the framework."*

**Where the line falls.** The test is whether the change reaches code an adopter did not
choose to take:

| Change | Move |
|---|---|
| a new generator; a generator emitting different, added or removed output; a reference template rewritten | **PATCH** — always |
| the codegen **ENGINE**'s public surface: the `Generator` interface, `GenContext`/`EmittedFile`, the `render*` primitives, target/config resolution, the three-way-merge and gen-state contract | MINOR (breaking: MAJOR) |
| CLI command or flag **semantics**; the scaffold-and-own contract itself | MINOR (breaking: MAJOR) |
| a runtime library's public surface (`runtime-ts`, `render`, OMDB, ObjectManager, the web client) | MINOR (breaking: MAJOR) |
| registered metamodel vocabulary, the canonical/interchange format, the wire contract | **`metamodelVersion`** (Amendment 2) — package number unaffected *(narrowed by Amendment 5: vocabulary for a whole new feature takes a package MINOR; an augmentation or a correction keeps PATCH)* |

**This supersedes three rows of `docs/RELEASING.md`'s change-class table** — "Public API
additive" read as covering a generator factory, "Output change alters shape/default of
*correct* output", and "New opt-in codegen feature". Those rows were written when the
generators were library surface; under scaffold-and-own they are not. The **changelog
convention survives intact and matters more now**: an output-changing release still carries
"Generated-output change — regenerate to pick it up; three-way merge preserves hand edits,"
because the changelog, not the version number, is how an adopter learns a regen is worth
running.

**What does NOT change.** The metamodel axis is untouched — `metamodelVersion` still moves on
vocabulary, and `check-metamodel-version.mjs` still gates it. Convergent publishing is
untouched: a port with no changed product file still sits the release out.

## Amendment 5 (2026-11-18) — the unit of the version decision is the FEATURE, and `metamodelVersion` gains a patch

**Status: Accepted.** **Supersedes Amendment 1's three-way split** (attribute ⇒ PATCH, top-level
type ⇒ MINOR, subtype ⇒ either by the inert test) as the rule for choosing a release's level.
Amendment 2's two contracts, Amendment 3's correction bar and Amendment 4's generator tier stand
unchanged.

**Why.** Amendment 1 sorted vocabulary by its KIND. In practice the kind did not track what an
adopter experiences, and the rule pushed additions that belong to an existing feature into a
MINOR or into a long-lived release line. The rc.21 view vocabulary (`origin.function`,
`@union` / `@unionAll`, `@grain` / `@grainOrdinal`, the `cast` node) is the worked case: it
extends projections and views that already had their page, their tooling and their adopters,
yet a new subtype and a new expression node had to argue their way past the inert test. Owner ruling, 2026-11-18, in these words: *"Change the rules so we can
add or augment metadata in a patch release for an existing feature. This should be normal. A
whole new feature can be a minor increase."* And, on the metamodel number: *"Meta model version
probably needs a patch now too, yes."*

### The rule

- **(a) Adding to or augmenting an EXISTING feature is a PATCH**, whatever the kind: a type, a
  subtype, an attribute, an enum value, an expression node or other view vocabulary. It does not
  have to be inert. It does have to be additive: nothing existing is removed, narrowed or
  reinterpreted, and every document that loaded before still loads with the same meaning.
  A change to what an existing valid document means or produces by default is not an addition
  and is not covered here. It keeps the rules that already govern it (a MINOR or a documented
  opt-in; a break is a metamodel MAJOR under Amendment 2), and generator output stays under
  Amendment 4. A reserved-not-registered member promoted into a feature that already reserves it
  (ADR-0007 Amendment 2 / ADR-0040) is an addition: no document that loaded before used it.
- **(b) A whole NEW FEATURE is a MINOR.**
- **(c) A breaking change stays a MAJOR**: a break in the metadata contract moves the
  metamodel's major and ships in a package MINOR (Amendment 2, unchanged); a break in the software
  surface is a package MAJOR.

(a) and (b) set the **release's** level, which is the package number. `metamodelVersion` moves by
the same decision (below). This narrows Amendment 4's last table row, which read "package number
unaffected" for any vocabulary: that is true of an augmentation and of a correction, not of a
whole new feature, which has always taken a package MINOR (the `0.22.0` and `1.1.0` cuts).

**What a feature is.** A feature is a modeling concept an adopter opts into as a whole: it has
its own page under `docs/features/`, its own vocabulary family, and tooling of its own that a
project newly depends on (a `verify` pass, a generator family, a CLI command). The test is one
question: **could this be documented as a new section of an existing feature's page, using the
tooling that page already describes?** Yes ⇒ it augments that feature ⇒ PATCH. No, it needs a
page and tooling of its own ⇒ a new feature ⇒ MINOR. Worked examples from this repository:

| Change | Verdict | Why |
|---|---|---|
| `requirement.functional` / `requirement.architectural` (`0.22.0`) | **new feature ⇒ MINOR** | a new modeling concept with its own page (`docs/features/requirements.md`), its own `verify` pass and ledger output; nothing before it modeled requirements |
| `object.report` with `dimension.*`, `measure.*`, `segment.*` (FR-044, `1.1.0`) | **new feature ⇒ MINOR** | its own page (`docs/features/reporting.md`), a SQL view lowered by `meta migrate`, served routes in every port and the `cube-model` generator |
| the rc.21 view vocabulary: `origin.function`, `@union` / `@unionAll`, `@grain` / `@grainOrdinal`, `cast` | **augments projections and views ⇒ PATCH** | documented as sections of the existing projection material in `docs/features/relationships.md`, served by the view lowering and routes that already existed |
| `@dbCheck` on a validator or `field.enum` | **augments validation and schema ⇒ PATCH** | a switch on the CHECK constraints `meta migrate` already wrote, documented in `docs/features/migrations-and-drift.md` |
| `@dbDefault` on `field.*` | **augments defaults ⇒ PATCH** | the SQL half of `@default`, split out so that neither is guessed from its spelling, documented in `docs/features/field-types.md` |
| `measure.derived` and its `@expr` (shipped in `1.3.0`) | **augments reporting ⇒ PATCH** on its own | a new measure kind beside `measure.aggregate` / `measure.ratio`, documented in `docs/features/reporting.md` |

**The caret rule is still not to be inverted.** A maintainer may choose a MINOR on purpose for
an augmentation that headlines a release; that is a choice, never a requirement. A minor spent
by reflex is a gate you no longer have when something real needs it.

### `metamodelVersion` gains a PATCH component

`metamodelVersion` is today `<major>.<minor>` (`"1.3"`): Amendment 2 gave it no patch, on the
reasoning that "a metamodel has no bug-fix axis". Under this amendment it carries the same
three-level decision the package does, so it becomes **`<major>.<minor>.<patch>`**:

| Move | When |
|---|---|
| **major** | a breaking metadata change (unchanged from Amendment 2; pre-1.0 it moved the minor) |
| **minor** | a new feature's vocabulary, or a correction under the "What a metamodel MINOR may refuse" bar of `docs/compatibility-policy.md` |
| **patch** | vocabulary that augments an existing feature |
| none | no change to `expected-registry.json` beyond prose (prose still raises the gate's question) |

- **The string is always three components** (`"1.3.0"`, never `"1.3"` once realized), so one
  vocabulary set has exactly one spelling and the byte-match stays exact. A reader that meets a
  two-component value written before the change (a published `metaobjects.pkg.json`, a lock entry)
  reads `"1.3"` as `1.3.0`, forever.
- **Compare as a tuple**: `(major, minor, patch)`, never component by component. Compatibility
  stays major-scoped, as FR-023's dependency check is today: a different major is incompatible; a
  dependency published against a newer `(minor, patch)` than the toolchain's is refused, because
  it may use vocabulary the toolchain does not register.
- **The gate cannot tell a feature from an augmentation**, so it does not try.
  `check-metamodel-version.mjs` requires at least a **patch** move for an additive difference and
  at least a major for a breaking one. Choosing minor instead of patch for a new feature is the
  maintainer's call, made with `--set`, exactly as headlining a release is.
- **One value names one vocabulary set.** Two release lines that ship the same
  `metamodelVersion` must ship byte-identical `expected-registry.json`. A maintenance line that
  adds vocabulary takes a value no other line has shipped.

**The registries.** The carve-out "a change to `expected-registry.json` / `metamodelVersion`
forces all four registries" stands, for every component: a release that moves the major, the
minor **or the patch** publishes npm, PyPI, NuGet and Maven Central together, changed file or
not. The manifest is the cross-port contract and every port byte-matches it; a model that uses
the new vocabulary needs every port at that release. In practice no registry is exempt anyway:
`--set` writes the version constant into every port, so each port has a changed product file.
A vocabulary-adding release is therefore a coordinated cut at whatever package level the rule
above gives it, PATCH included.

### Realization status

The rule in "The rule" is **in force now**. The three-component `metamodelVersion` is
**Accepted, not yet implemented**: the value flows into published shared-model packages
(`metaobjects.pkg.json`), lock entries and FR-023's dependency check in all five ports, and every
reader validates it against `^\d+\.\d+$`. Changing it touches each port's manifest constant, its
dependency reader and comparison, the shared-model writer, `check-metamodel-version.mjs` and its
tests, `expected-registry.json`, and the `dependency-conformance` and `shared-model-conformance`
corpora. That lands as its own change, all ports together, with readers accepting both forms in
the same release that first writes three. **Until it lands**, the gate and the ports keep
`<major>.<minor>`, and a vocabulary-adding PATCH moves the metamodel MINOR, as `1.1.4` did
(`1.1` to `1.2`).

### Alternatives considered

- **Keep the kind-based split (Amendment 1).** Rejected by the owner: the kind does not track
  what an adopter sees, and it made augmentations of shipped features wait for a minor.
- **Keep `metamodelVersion` at two components and move its minor for every addition.** It needs
  no implementation and was the interim practice. Rejected because the package and metamodel
  numbers would then disagree on the same decision (a PATCH release moving a metamodel MINOR), and
  the metamodel number would no longer say whether a new feature arrived.
- **A feature-level two-component `metamodelVersion` that ignores augmentations.** Rejected: a
  model that uses an augmentation would need a newer port with no number saying so.

## Amendment 6 (2026-11-19) — one version per helper package, starting by readiness

**Rulings (maintainer, 2026-11-13).** Amendment 4 made the generator tier convenience and its
changes PATCH. ADR-0034 Amendment 11 now places store-specific code and generators in supported
helpers. This amendment says how a helper is numbered.

1. **Each helper package carries its own version.** A helper is not on the lockstep line the core
   packages share. The convergent-publishing rule and the lockstep set
   (`scripts/publish-set.mjs`) are unchanged for the core; a helper joins them only by a separate,
   explicit decision, because the intent check refuses a public package that is off the line unless
   it is declared source-only.
2. **A helper starts at the major its readiness earns.** A stable, proven helper starts at `1.x`.
   A new or unstable one starts at `0.x` and graduates to `1.x` by readiness, on evidence, the way
   a `preview` library is promoted. Existing code moves to this model after 1.3.0, not in it.
3. **A contract-level addition carries an `experimental` label until it is proven.** New vocabulary
   is the case: it registers, loads and validates, and its shape may change in a MINOR until it has
   run in an adopter estate with the drift gate enforced. Labels are listed as facts in
   `docs/features/stability-labels.md`.
4. **No support window is published.** The compatibility policy stands as written, and this
   amendment adds no support or fix-time commitment.

This amendment is documentation of a ruling. It moves no package and publishes nothing.

## Amendment 7 (2026-11-23) — the promised codegen surface is the authoring surface, not the whole engine

**Ruling (maintainer, 2026-11-20; ADR-0034 Amendment 12).** Two passages above promise too much
and say too little. §1 covers "the `Generator` interface owned templates implement" without saying
what else a generator is written against. Amendment 4 puts "the codegen ENGINE" on the versioned
surface whole, which in practice is dozens of modules per port, most of them the internals of the
generators that ship.

1. **The versioned codegen surface is each port's generator-authoring surface.** It is the four
   roles ADR-0034 Amendment 12 names (the generator interface, the model walk, the writer and the
   naming helpers), listed per port in the `surface` block of
   `fixtures/generator-registry-conformance/registry.json`. It is covered by the **package
   version** of the port's codegen package: removing or renaming an exported name is a MAJOR,
   adding one is a MINOR. §1's scaffold-and-own item and Amendment 4's "codegen ENGINE" both read
   as this surface from here on.
2. **The rest of the engine is not covered.** It is in §1's not-covered list with the generator
   internals, and may change in any release. An owned copy may still import it (the eject
   contract), and the copy is the adopter's to keep working, as it is for a template.
3. **Amendment 4 is otherwise unchanged.** Generators and what they emit remain convenience and
   PATCH. Amendment 6 numbers the helper packages. Neither the metamodel version nor the CLI
   surface moves.

`docs/compatibility-policy.md` states the result. This amendment moves no package and publishes
nothing.

## Consequences

- After 1.0, a breaking change to the CLI surface or the scaffold-and-own contract
  requires a package **2.0** / **9.0**; a breaking change to the metamodel vocabulary,
  the canonical/wire format or the interchange format moves **`metamodelVersion`'s**
  major instead (**Amendment 2**). The
  small stable surface (a consequence of scaffold-and-own) makes that a realistic
  commitment, not a straitjacket.
- Vocabulary that augments an existing feature ships in a PATCH; a whole new feature is a
  MINOR (**Amendment 5**). `metamodelVersion` carries the same three levels once Amendment 5's
  `<major>.<minor>.<patch>` form is realized, and any move of it still publishes all four
  registries.
- The deprecation removal and the version-line re-baselining (npm/PyPI/NuGet `→1.0.0`,
  Java/Kotlin `→8.0.0`) are **one-time 1.0 moves** — do them at the boundary, not after.
- A new durable artifact is introduced: the **`Metamodel N.M` spec version** and its
  `metamodelVersion` marker. Post-1.0 the spec version — not any single package
  number — is what communicates cross-language parity and carries the compat promise.
- The `metaobjects-audit` adoption tiers become a *de facto* readiness signal: a real
  adopter reaching "Deep/Exemplary" with the drift gate wired is evidence the surface
  is stable enough to promise.
- Until ratified, the open **[RATIFY]** items are the agenda for the 1.0 planning,
  tracked in `docs/1.0-readiness.md`.
