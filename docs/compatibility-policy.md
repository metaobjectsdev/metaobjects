# Compatibility policy

This is the stability promise MetaObjects makes at **1.0** (Metamodel 1.0). It defines
what SemVer covers, what it does not, and how versions work across the language ports.
The governing decision is [ADR-0035](../spec/decisions/ADR-0035-one-zero-stability-commitment-and-version-unification.md).

## The core idea: a spec version, not one package number

The durable, promised contract is the **Metamodel spec version** — e.g. *Metamodel
1.0*. Every language port advertises which spec version it implements, and the
cross-port conformance corpora verify that claim byte-for-byte. Package versions are
**ecosystem-natural and independent**:

| | Package version at the 1.0 cut | Promise it carries |
|---|---|---|
| npm / PyPI / NuGet | `1.0.0` | implements **Metamodel 1.0** |
| Maven Central (Java / Kotlin) | `8.0.0` | implements **Metamodel 1.0** |

The two package lines then move forward independently in their own registries; the
**Metamodel spec version** is the number that communicates cross-language parity and
carries the compatibility promise. (This is the OpenTelemetry / Protobuf-editions
model. The Java `7.x → 8.0` step is a forward major — package versions never move
backward, a hard rule on every registry.)

## Two contracts, two numbers

**Package 1.0 does not freeze the metamodel.** Those are two different promises to two
different parts of your project, and each has its own number
([ADR-0035 Amendment 2](../spec/decisions/ADR-0035-one-zero-stability-commitment-and-version-unification.md)):

| Number | Promises | A break moves |
|---|---|---|
| **Package version** (npm/PyPI/NuGet `1.x`, Maven `8.x`) | the SOFTWARE surface — your **build** depends on it | the package major (`2.0.0` / `9.0.0`) |
| **`metamodelVersion`** (`"1.0"` at the cut, `"1.1"` from 1.1.0) | the METADATA contract — your **model** depends on it | the metamodel major (Metamodel 2.0) |

Reading it the other way round: a package major means *your imports, CLI invocations or
generated-code shape may need work*. A metamodel major means *your metadata may need
work*. A release can move one without the other, and most releases move neither.

### Covered by the METAMODEL version (breaking ⇒ Metamodel 2.0)

- **The metamodel vocabulary** — the registered type / subtype / attribute set,
  enforced by `registry-conformance`. This is the durable spine.
- **The canonical authoring + interchange format** — canonical JSON keyword/`@`-attr
  rules, sigil-free YAML, the `extends` / `@via` grammar, package `::` syntax.
- **The wire / normalization contract** — the cross-port serialized form (currency
  minor units, pagination, the native-return-type contract, jsonb parsed-value).

### Covered by the PACKAGE version (breaking ⇒ package MAJOR)

- **The CLI command surface** — `init` / `gen` / `verify` and their *documented*
  flags, per port (`meta`, `dotnet meta`, `mvn metaobjects:*`, `metaobjects`).
- **The scaffold-and-own contract** — the *layout and the interfaces*:
  `codegen/generators/`, the local-import config shape, `.metaobjects/`, and the
  `Generator` interface owned templates implement. **Not** *which* generators a fresh
  scaffold wires: codegen is opt-in and the scaffolded selection is empty by design
  (ADR-0034 Amendment 2), so changing what `meta init` starts you with changes nothing
  for a project that already exists.
- **The provider contract** — what a provider of your own, or an independent pack, is written
  against: a provider's `id`, `dependencies` and `registerTypes`; the registry's `register`,
  `extend` and `registerCommonAttrs`; and the provider definition file format
  ([ADR-0069](../spec/decisions/ADR-0069-independent-packs.md)). A pack's core range
  (`>=1.3.0 <2.0.0`) means something because of this line.
- **The generator-authoring surface** — what you write your own generator against, in
  four roles per port: the generator interface (including the one declaration of what a
  generator provides), the model walk, the code writer and the naming helpers. Each
  port's modules are listed in the `surface` block of
  `fixtures/generator-registry-conformance/registry.json`, and each port pins their
  exported names with a snapshot test. Removing or renaming a name there is a major of
  that port's codegen package; adding one is a minor (ADR-0034 Amendment 12, ADR-0035
  Amendment 7).

> **What this costs you, stated plainly.** Post-1.0 the caret rule stops being a gate —
> `^1.0.0` accepts `1.1.0` — so a metamodel change can reach you on a routine update
> without a package major to refuse it. Today the project's answer is that every adopter
> is reachable and gets told; a mechanical gate (declaring which Metamodel version your
> metadata targets, and having the loader check it) is deferred until that stops being
> true. **Every release that moves `metamodelVersion` says so in the changelog** — that
> is the signal to read.

## What is NOT covered (may change in a MINOR)

- **The rest of the codegen engine.** An owned generator may still import any engine
  module the eject contract allows, but only the authoring surface above is promised; the
  other modules may change in any release.
- **Generator internals and the reference templates themselves.** Generated code is
  yours and regenerated — its internals are not a public API. See
  [own-your-codegen](features/own-your-codegen.md).
- **Runtime-library helper internals.** Idiomatic per port; best-effort, not promised.
- **Anything explicitly marked experimental or reserved** and not yet in the registry
  (e.g. the reserved lifecycle subtype `transition.timed`, reserved index subtypes
  `index.fulltext`/`vector`/`spatial` and reserved credential subtypes
  `credential.keyPair`/`certificate`).
- **The business-rules vocabulary, which is experimental.** `api.*`, `operation.*`,
  `binding.*`, lifecycles (`transition.action` and what it derives) and the permission points
  (`@permission`, `@public`) are registered since 1.3.0 (ADR-0066), together with their loader
  rules, `verify` checks and `rules`/`verify.lifecycle` settings. The shape may change in a
  MINOR, including removals and renames, as for a `preview` library below. It is promoted to
  the promise above on evidence: generated services running on it in an adopter estate with the
  drift gate enforced. Until then a model that declares none of it is unaffected by any change
  to it.

- **The systems vocabulary, which is experimental.** `organization.*`, `system.*`, `app.*`,
  `build.*`, `resource.*`, `role.*`, `grant.*`, `credential.*`, `source.document`,
  `source.search`, `source.rdb @resource`, `api.eventing` and `api.batch` are registered since
  1.4.0 (ADR-0070), with their loader rules and the `credentials` setting. Each concrete type's
  description says so. The shape may change in a MINOR, including removals and renames. It is
  promoted on the same evidence as the business-rules vocabulary: generated deployments running
  on it in an adopter estate with the drift gate enforced.

## Independent packs (`packs/`)

An independent pack ([ADR-0069](../spec/decisions/ADR-0069-independent-packs.md)) is **outside
both of core's numbers**. `metamodelVersion` names the default bundle only, and a pack is never
in it, so a pack's vocabulary change never moves it. A pack's npm, Maven, PyPI or NuGet package
is never in core's lockstep set, so a pack release never moves a core package. Each pack carries
one version of its own in `packs/<name>/pack.json`, the same in every port that carries it. A
break in its vocabulary, or in what a project writes to use it, is a major (a minor while `0.x`).
Added vocabulary is a minor, and a generator output change is a patch. A pack states the core it
needs as a bounded range in each port's native manifest (npm as a peer dependency), and core's
side of that range is the provider contract above. A pack starts at `0.1.0` `preview`, which
allows any change in any release, and its stability label is a fact about the pack, not about
core.

## Shipped libraries (`libraries: [...]`)

_Which pieces carry which label today is listed in [Stability labels](features/stability-labels.md); that page is a list of facts and adds no promise._

A [library](features/libraries.md) is declared design MetaObjects ships as metadata —
nodes an adopter opts into and then generates from. What its SHAPE promises depends on
the `stability` its manifest declares, and `meta gen --list` prints it:

- **`stable`** — additive only within a MINOR. A field, an index, a requirement may be
  added; a node or field is not removed or renamed, and a physical name does not change,
  without a MAJOR.
- **`preview`** — exempt from that promise. The shape may change in a MINOR, including
  removals and renames. A library ships `preview` while its shape is still being learned
  from use, and is promoted on evidence: one external estate running it with the drift
  gate enforced (the same bar G3d set for the 1.0 cut).

Two things bound what that costs you. **Copy is the expected mode** — `meta eject <lib>`
hands you the metadata to own, and a later change to the library then reaches only the
adopters who chose to track it. And the layering means the core layer generates nothing
until you opt into `db`, so a shape change in a library you took for its design alone
cannot move your schema.

The library's own REQUIREMENTS carry the same reading rule as its model: `live` means
"the model as shipped realises this", never "your application does".

## MINOR vs. PATCH (what a version bump means)

The trigger is **new public surface, not code size**, and for metadata the unit is the
**feature**, not the kind of vocabulary
([ADR-0035 Amendment 5](../spec/decisions/ADR-0035-one-zero-stability-commitment-and-version-unification.md)):

- **MINOR** — adds surface a consumer can newly depend on: a new CLI flag, a new codegen-engine
  or runtime-library API, or a **whole new metadata feature** (a modeling concept with its own
  documentation page and tooling, as `requirement.*` and reporting were). Additive; never
  breaking **on the software surface**. A release that breaks the *metadata* contract also
  moves `metamodelVersion` — the package coordinate is not where that fact lives.
- **PATCH** — a bug fix, an internal refactor, a generator change, or **vocabulary that adds to
  or augments an existing feature**: a new type, subtype, attribute, enum value or view
  vocabulary within a feature that already exists. It must be additive — nothing existing is
  removed, narrowed or reinterpreted, and every document that loaded before still loads with
  the same meaning. You get the new vocabulary only by writing it. A change to what an existing
  document means or produces by default is not covered by this and keeps its own rules.
- **Metamodel spec-version bump** — only when the shared vocabulary or wire/canonical
  contract itself changes, by the same three levels: a patch for an augmentation, a minor for
  a new feature, a major for a break. (`metamodelVersion` is `<major>.<minor>` today; the
  `<major>.<minor>.<patch>` form is accepted and not yet implemented, and until it is an
  augmentation moves the minor.) Any move of it means every port ships together. Most releases
  are per-port package moves that do *not* touch the spec version.

## Correcting input we wrongly accepted (the one narrow exception)

Everything above answers "what happens when we *change* the contract." This section
answers a different question: **what happens when we find that the toolchain accepted
something the contract never allowed, and the fix makes it stop loading?**

That case is real and it recurs. The doctrine behind it — *a correction of previously-wrong
acceptance is a bug fix, not a contract change* — has been applied four times before 1.0.
**Two of those changed only OUTPUT** and are ordinary bug fixes needing no exception: the
`0.19.1` `@min` clamp (an authored `@min: 0` was silently discarded) and the `0.21.6` `like`
case-sensitivity fix. **Two made previously-LOADING metadata stop loading**, and those are
what this section governs: an index declaring both `@fields` and `@expr`, where one half was
silently thrown away ([#342](https://github.com/metaobjectsdev/metaobjects/issues/342)), and
`@filterable` on an array field, which emitted SQL that cannot execute
([#335](https://github.com/metaobjectsdev/metaobjects/issues/335)). Refusing those two is not
a new rule. It is the documented rule finally being enforced.

Post-1.0 it has been applied twice more, both in `1.0.5`: an M:N junction whose two
`identity.reference` children cannot be paired to the entities it joins, and a `children`
entry whose body is not an object (`ERR_CHILD_NOT_OBJECT`). The second is the cleanest
example the doctrine has: the form built no node on any port, so nobody's declaration ever
took effect — the four ports differed only in whether they *told* you, from a warning down
to complete silence.

Under ADR-0023 the registry is strict and sealed, so there is no deprecation shim: a
refusal takes effect on the release that ships it. That makes it important to say
exactly when this is allowed, because a category this shape can be abused to smuggle a
real break past the promise.

**A correction ships as a PATCH — not a Metamodel major — only when ALL THREE hold:**

1. **It was never validly expressible.** The form contradicted the documented contract
   or the vocabulary's own stated rules. Deciding we prefer a different design is not
   this; that is a break.
2. **It produced no correct outcome for anyone.** The form silently discarded part of
   its own declaration, emitted output that cannot run, or behaved differently in
   different ports. If it did what its author reasonably expected in even one port,
   this exception does not apply.
3. **The repair is mechanical or exactly named.** `meta upgrade --apply` carries the
   estate forward, or the load error names the precise edit. If fixing it requires
   guessing what the author *meant*, it is a break.

**Retiring vocabulary is never in this category, however good the reason.** A retired
element worked; removing it is a Metamodel major after 1.0. The distinction is the
whole basis for this exception: `retired-vocabulary.ts` deliberately refuses to let a
retirement load again — "a 'helpful' shim is how a retirement quietly stops being one"
— and that reasoning is about undoing an *adjudicated decision*. Input that never had
a valid meaning is a different population, and admitting it here does not weaken that
doctrine.

**Every such correction owes you three things:** a `meta upgrade --apply` path where the
edit is mechanical, a load error naming the exact fix where it is not, and a CHANGELOG
entry that says previously-loading metadata stops loading. A correction that cannot
offer the first two is not eligible for this exception.

> **What the tooling does NOT check, stated plainly.** `scripts/check-metamodel-version.mjs`
> compares the *registry manifest* between releases. This class of correction usually
> lives in loader validation and leaves no manifest footprint — `0.24.1` is the worked
> example: its manifest diff was a `required: true → false` relaxation plus prose, which
> classifies as **additive**, in the very release where two previously-loading forms
> stopped loading. So the gate cannot see this class and does not pretend to. The check
> is a question asked at release time — *does this release refuse anything it used to
> accept?* — and it is answered by a person, in the CHANGELOG. Do not read a green
> version gate as a finding that nothing broke.


## What a metamodel MINOR may refuse

The section above is about a PATCH. A metamodel MINOR (`1.0` → `1.1`) adds vocabulary, and
it may also do one thing a PATCH may not: **refuse input that the written grammar never
allowed, even where some port accepted it**, provided three things hold:

1. **The grammar is written down and the input contradicts it.** For references that is
   [ADR-0042](../spec/decisions/ADR-0042-bare-references-are-package-local.md): the rule a port
   departed from, not a rule written to justify the refusal.
2. **The error names the fix.** The message gives the exact edit: the candidates found and
   the qualified spelling to write. A conformance fixture asserts those strings in every port
   (`messageIncludes`, `spec/conformance-tests.md`).
3. **The changelog lists it under Breaking**, with the ports that used to accept it.

The difference from the PATCH exception is its second test. A MINOR may refuse a form that
did what its author meant in some port, because the release is where adopters are told to
read the Breaking list and regenerate. A refusal that fails the first test is a break and
waits for Metamodel 2.0, however small.

**Worked example: a bare cross-package `extends` (1.1.0).** ADR-0042 says a bare name binds
the declaring file's own package, then the root. Java followed it; TypeScript, Python and C#
also searched every other package, so `extends: Base` with `Base` in another package loaded
in three ports and failed in one. 1.1.0 (ADR-0059) makes all five follow the ADR. The PATCH
bar does not admit it (it worked in three ports), and the MINOR bar does: the grammar was
written, `ERR_UNRESOLVED_SUPER` now names the object found in the other package and the
qualified spelling to write (`write extends: "other::Base"`) in all five ports, and the 1.1.0
changelog lists it under Breaking. `meta upgrade` does not make the edit: it works on one file's
text at a time, and choosing the package needs the whole project's model, where a wrong guess
would load and mean something else.

## Spec-version support across ports

All ports that ship a given release implement the **same** Metamodel spec version,
verified by the shared conformance corpora (metamodel, render, persistence,
api-contract, registry). A port's package version tells you its own fix/feature level;
its declared `metamodelVersion` tells you the contract it honors. When they differ,
the spec version is authoritative for cross-language interop.

## Before 1.0

Before the 1.0 cut the project was in `0.x` (npm/PyPI/NuGet) / `7.x` (Maven) and the public
API was not frozen: breaking changes shipped in a minor, as they did through the
`0.14`–`0.15` vocabulary-finalization window. The
[0.x → 1.0 migration guide](features/migrations/0.x-to-1.0.md) consolidates the breaking
changes adopters absorbed at the cut.
