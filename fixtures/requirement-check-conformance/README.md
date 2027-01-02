# `verify` requirement-gate conformance corpus

Every port's `verify` runs the **requirement gate**: it reads the `requirement.*` nodes of a
loaded model and reports what the loader cannot (ADR-0057). This corpus is the shared source
of truth for the gate's codes, severities, node addresses, message text and summary counts.

TypeScript is the reference. The codes, their conditions and their order come from
`server/typescript/packages/cli/src/lib/requirement-check.ts`; a port reads that file before
it writes its own checks, and its test suite runs this corpus so the ports cannot drift.

## Fixture format

Each case is a directory:

- `input/` holds one or more metadata documents (`.yaml` or `.json`).
- `options.json` is optional. Its keys are `libraries` (a string array: the shipped
  libraries to load beside `input/`), `providers` (a string array: canonical test providers
  registered by name in each port's runner — see below), `results` (a string array:
  case-relative paths to JUnit XML files read by the gate), `requireImplementers` (a boolean:
  the strict switch, `verify --require-implementers`), `requireVerified` (a boolean:
  `verify --require-verified`) and `verify` (the `verify` block of `.metaobjects/config.json`
  exactly as a project writes it, run through the port's own config reader, so a key that
  reader does not know fails the case; the gate reads every key of `verify.requirements`) and
  `imported` (a string array of package names: see below). No other key is legal.
- `expected.json` holds `{ "diagnostics": [...], "summary": {...} | null }`.

### `imported`: a package that is somebody else's

A case cannot load a dependency, so `"imported": ["acme::parts"]` stands in for one: the runner
tells the gate that a requirement whose package is exactly one of these is a dependency's. That
is the same answer, and all the gate gets, when a project reads a real dependency: the package
decides, not the file. It exists for tests only; a project has no such key.

### Canonical named test provider: `estate-links`

When `options.json` lists `"providers": ["estate-links"]`, the runner composes one
additional test provider with the core providers:

- Registers `constant.int` (allowed under `metadata.root`) with required int attribute `literal`.
- Registers `tool.command` (allowed under `metadata.root`) with optional string-array attribute
  `claims` carrying `ref: { targetType: "requirement" }`.
- Extends `requirement.functional` with optional string-array attribute `dependsOnValue`
  carrying `ref: { targetType: "constant" }`, and optional string attribute `relatesTo`
  carrying `ref: { targetType: "requirement" }`.
- Extends `requirement.architectural` with optional string-array attribute `dependsOnValue`
  carrying `ref: { targetType: "constant" }`.

A runner does three things, in this order:

1. Load `input/` with the port's loader, **strict**, with the libraries `options.json`
   names, and assert **no load errors**. Load the files in ascending file-name order.
2. Run the gate over the loaded model, with the strict switch `options.json` sets
   (default off) and the `verify.requirements` settings (each at its default when absent) and, for `imported`, the
   package predicate above, and compute the summary from the same run. Pass **no scope predicate**:
   every non-abstract entity in the loaded model is coverable. Do **not force the coverage
   answer**: whether coverage is measured is derived from the requirements' packages, which
   is what the `coverage-library-*` cases test. (In the reference these are the
   `coverable` and `measureCoverage` options of `scanRequirements`; a runner sets neither.)
3. Compare both with `expected.json`.

### What is compared

`diagnostics` is an unordered multiset of `(severity, code, path, message)`. The files list
them in the order the reference reports them, which is not part of the contract.

- `severity` is `error` or `warn`.
- `path` is the dotted chain of requirement names from the root, with no package:
  `Shop.Orders.Recorded`. It is **absent** on `WARN_REQUIREMENT_OBJECT_UNCLAIMED`, whose
  subject is an entity, and on a finding about the ledger as a whole
  (`WARN_REQUIREMENT_LEDGER_EMPTY`, `ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE`, and
  `ERR_REQUIREMENT_UNANSWERED` for a package that is not loaded); compare an absent `path` as
  the empty string.
- `message` is compared exactly.

`summary` is `null` when the model declares no requirement. Otherwise it holds `total`,
`functional`, `architectural`, `byStatus` (a count per status that occurs; a status with no
requirement has no key), `undecided`, `deferredUntracked`, `liveLinked` (live requirements
with at least one typed link and no dangling `@implementedBy`), `verificationMeasured`
(`true` when `results` files were given), `untouchedStubs` (count of untouched generated
stubs, `0` in this corpus), and when `verificationMeasured` is `true`, `liveVerified`,
`liveNotVerified`, `liveFailed`, `liveSkipped`, `liveMissing`. `entitiesClaimed` and
`entitiesTotal` are present **only when coverage is measured**: their absence is the
statement that the project authored no requirement of its own.

### Where the expectations come from

`bun scripts/write-requirement-corpus-expected.ts check` writes every `expected.json` from
the TypeScript reference. Each written file is then reviewed by hand against the reference's
rules, and a case that reports more than its row below says gets its **input** fixed.

A committed `expected.json` is never edited to make a port pass. A port that disagrees with
it is wrong, unless the reference is shown to be wrong first.

## Things the cases pin that are easy to miss

- **An absent ledger is reported once, and only for a project that stores data.**
  `WARN_REQUIREMENT_LEDGER_EMPTY` (always `warn`; `verify.requirements.missing: off` skips it)
  is reported when coverage is not measured (no requirement of the project's own, the same
  rule as object coverage) and at least one coverable entity is concrete, has a writable
  source (declared or inherited through `extends`) and is not in a shipped library's package.
  It has no `path`. The count in its message is that number of entities. An empty ledger file
  and a library's ledger both count as no requirement (`ledger-empty-file`,
  `ledger-empty-library-only`). Entities with no source report nothing (`no-requirements`).

- **Either grain's complete set verifies.** A `live` L4/L5 functional requirement is verified
  when every `concern`-grain identity passed, or every `member`-grain identity passed. A partly
  passing set does not verify. The warning lists the `member`-grain ids when the results name at
  least one of them and no `concern`-grain id, and the `concern`-grain ids otherwise; `failed`
  wins over `skipped`, which wins over missing, and ids are sorted.
- **A shared `witnessKey` proves nothing.** A key that two or more requirements have, under
  either grain, is ignored: only the full `id` counts. The warning then adds one sentence for
  each such key, naming the other requirements (`results-shared-witness-key`).
- **An estate link is not an implementer.** It satisfies
  `WARN_REQUIREMENT_NOTHING_IMPLEMENTS` only. `ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS` reads
  `@implementedBy`.
- **A rejected claim still counts toward coverage.** The claim set is built from every
  requirement that is not `planned`, whatever its level. `link-above-floor` and
  `arch-levelled-tree` each report an error on a claim and no unclaimed entity.
- **`ERR_REQUIREMENT_LINK_ABOVE_FLOOR` ends that requirement's checks.** Nothing further is
  reported for the node (`link-above-floor`): the level and nesting checks run before it, so
  a node can carry those as well.
- **Levels 4 and 5 may point at any part of the model**, functional or not. Level 4 says what
  the application does and level 5 how; neither says how big the thing is that does it.
- **The level settings look at the project's own requirements only.** A requirement is the
  project's when its package is neither a shipped library's nor a dependency's, the rule object
  coverage uses. Hanging a requirement under a dependency's does not make that one the project's.
  `verify.requirements.answered` is the opposite: it names a package, whoever owns it.
- **One requirement may break two rules, and each is reported** (`levels-l5-without-l4`). With no
  level there is nothing to place, so only that is reported.
- **Only the top entry is asked for a level 1.** What hangs under it is placed when it is, and
  `ERR_REQUIREMENT_LEVEL_NESTING` holds the order below it.
- **`answered` runs over an empty ledger.** A listed package with no requirement is an error even
  when the model declares no requirement at all (`answered-package-not-loaded`), and a package
  listed twice is reported once.
- **Existence is about naming, not resolving.** A requirement whose subtree holds any
  non-empty `implementedBy` is not reported by `WARN_REQUIREMENT_NOTHING_IMPLEMENTS`, even
  when the only one is on a `planned` child and names a node that does not exist yet
  (`nothing-implements-delegating-parent-clean`).
- **`supersededBy` resolves against the ledger, not the model, and a bare path that is
  ambiguous across packages still binds.** The name of an object does not resolve
  (`superseded-by-dangling`). A bare path is looked up across every package, and when two
  packages both have it the reference takes the first in walk order instead of refusing
  (`superseded-by-package-local`). This deliberately differs from `implementedBy`, where a
  bare name that exists in two other packages binds nothing
  (`dangling-bare-name-in-two-packages`). The case pins that the reference resolves; which
  of the two requirements it binds is not observable in a diagnostic.
- **One message names two objects, in a fixed order.** The hint in
  `dangling-bare-name-in-two-packages` reads `acme::billing::Order, acme::shop::Order`.
  The fixture loads the billing file first and the two names also sort that way, so it
  pins the order of this one message and not the rule behind it. The reference lists the
  objects in load order, which is why step 1 fixes the file order.
- **The library cases count the library's own ledger.** The three `coverage-library-*`
  summaries include the requirements the `iam` library ships, so a change to that ledger
  changes those three files. Every port embeds the same library, so the ports still agree.

## Cases

| Case | What it pins |
|---|---|
| `no-requirements` | Entities with no source and no requirement: no diagnostics, and `summary` is `null`. |
| `ledger-empty-writable-entities` | Writable entities and no requirement: one `WARN_REQUIREMENT_LEDGER_EMPTY` counting the two concrete entities with a writable source (one inherits it through `extends`), not the abstract base or the sourceless entity; `summary` is `null`. |
| `ledger-empty-off` | The same input with `verify.requirements.missing: off`: nothing. |
| `ledger-empty-file` | An empty ledger file (what `meta init` scaffolds) beside a writable entity: the advisory, as if the file were absent. |
| `ledger-empty-library-only` | The `iam` library's ledger and a writable project entity: the advisory, and the library's summary. A library's ledger is not the project's. |
| `clean-fully-claimed` | An L1 to L5 tree that claims every entity: no diagnostics, and the full summary with both coverage counts. |
| `dangling-object-live` | `ERR_REQUIREMENT_DANGLING_REF` on a `live` requirement naming an object that does not exist. No object has that short name, so there is no hint. |
| `dangling-object-partial` | The same on `partial`. The message carries the status. |
| `dangling-object-planned-clean` | The same reference on `planned` reports nothing: a planned requirement may name nodes that do not exist yet. |
| `dangling-object-did-you-mean` | The hint when the short name exists in one other package, for a bare object reference and for a member reference whose owner does not resolve. The second message quotes the whole reference (`Invoice.total`) while its hint names the object (`Invoice`), not the member. |
| `dangling-bare-name-in-two-packages` | A bare name that exists in two other packages binds neither. The hint lists both, `acme::billing::Order` first. |
| `dangling-member-of-resolved-object` | The object resolves and its member does not: the hint names the object's resolution key and the missing member. |
| `dangling-former-name` | Two references to old names, an object and a member (`@renamedFrom`, ADR-0076): each still errors, and the message gives the new name in place of the did-you-mean guesses. |
| `dangling-member-first-missing-segment` | Two-segment member paths. The hint names the first segment that did not resolve and the node it was looked for under: once when the first segment resolves, once when it does not. |
| `claim-on-root-template` | A root-level `template.prompt` is a claim target, by bare name and by qualified name. Coverage is measured over zero entities, so both counts are `0`. |
| `claim-package-local` | A bare reference binds in the requirement's own package across two files, while an object of the same name exists in another package and is claimed there the same way. |
| `link-above-floor` | `ERR_REQUIREMENT_LINK_ABOVE_FLOOR` at L1 and at L3. The `disposition` on the live L1 produces no `WARN_REQUIREMENT_DISPOSITION_NOT_APPLICABLE`. |
| `l4-names-member` | A functional L4 naming one field, and one naming two objects: no diagnostics. |
| `l5-names-object` | A functional L5 naming an object: no diagnostics. |
| `l5-member-resolves-clean` | A functional L5 naming a field, an identity, and a view under a field: no diagnostics. |
| `claim-operation-and-transition` | ADR-0066: a functional L5 naming an operation of a declared API (`Purchasing.decide`) and one naming a lifecycle transition (`PurchaseRequest.status.submit`) both resolve, with no diagnostics. Operations and transitions are member-grain claim targets. |
| `claim-operation-api-in-two-files` | ADR-0066: one `api.operational` declared in two files merges under the loader's general rule, so a claim on an operation from either file (`Purchasing.decide`, `Purchasing.pending`) resolves on the merged API, with no diagnostics. |
| `dangling-operation-and-transition` | The same two claims, renamed out from under the requirement: `ERR_REQUIREMENT_DANGLING_REF` for each, the hint naming the API and the enum field the missing member was looked for under. A renamed operation or transition fails the build. |
| `bad-level-out-of-range` | `ERR_REQUIREMENT_BAD_LEVEL` for levels 0 and 6 on functional requirements. The message has no architectural suffix. |
| `package-packageless-file-beside-packaged` | A package-less requirements document beside packaged ones: the requirement's package is "", so a bare reference to an entity that lives only in `acme::shop` is `ERR_REQUIREMENT_DANGLING_REF`. A regression pin; every port agrees. |
| `package-overlay-child-from-packageless-file` | A child contributed through an `overlay: true` requirement that declares its own package, from a package-less file: the child resolves in the nearest declaring ancestor's package (`acme::shop`), so the reference is clean. |
| `package-overlay-child-from-other-package-file` | The same overlay shape from a file of a different package: the child still resolves in the declaring ancestor's package, so the reference is clean. |
| `level-nesting` | `ERR_REQUIREMENT_LEVEL_NESTING` for a child at its parent's level and for a child above it. |
| `arch-live-no-implementers` | `ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS` on a flat policy that is `live`, on one that is `partial`, and on a levelled L4 that is `live`: the rule is "may name the model and names nothing", not "has no level". |
| `arch-planned-clean` | A `planned` flat policy with no implementer reports nothing. |
| `arch-retired-clean` | A `retired` flat policy with no implementer reports nothing. |
| `arch-levelled-tree` | Levelled architectural requirements: an L1 with links gets `ERR_REQUIREMENT_LINK_ABOVE_FLOOR`; an L1 and an L2 without links get no `ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS`; a child that re-ascends gets `ERR_REQUIREMENT_LEVEL_NESTING`; a level of 7 gets `ERR_REQUIREMENT_BAD_LEVEL` with the architectural suffix. |
| `arch-unlevelled-exempt` | A flat policy at the root, and one nested under a levelled parent, get neither the level error nor the nesting error. |
| `arch-mixed-grain-clean` | An architectural L4 may name a member and an architectural L5 may name an object: no diagnostics. |
| `disposition-not-applicable` | `WARN_REQUIREMENT_DISPOSITION_NOT_APPLICABLE` on `live` and on `retired`. The message carries the disposition and the status. |
| `deferred-untracked` | `WARN_REQUIREMENT_DEFERRED_UNTRACKED` on a deferral with no `trackedBy`, and nothing on the tracked deferral beside it. `deferredUntracked` is `1`. |
| `nothing-implements-subtree` | `WARN_REQUIREMENT_NOTHING_IMPLEMENTS`, severity `warn`, on every node of a subtree in which nothing names a node: a `live` L1, a `partial` L3 and a `live` L4. |
| `nothing-implements-delegating-parent-clean` | A parent whose child claims is not reported. Neither is one whose only claiming child is `planned`. |
| `require-implementers` | The input of `nothing-implements-subtree`, byte for byte (the reference runner asserts it), with `requireImplementers: true`: the same code, path and message, at severity `error`. |
| `require-implementers-raises-only-that-code` | `requireImplementers: true` over a model that also has an untracked deferral and an unclaimed entity: `WARN_REQUIREMENT_NOTHING_IMPLEMENTS` is an `error`, while `WARN_REQUIREMENT_DEFERRED_UNTRACKED` and `WARN_REQUIREMENT_OBJECT_UNCLAIMED` stay `warn`. |
| `superseded-by-resolves-clean` | A `supersededBy` given as the requirement's path, and as the path qualified by its package: no diagnostics. |
| `superseded-by-dangling` | `ERR_REQUIREMENT_DANGLING_REF` for a `supersededBy` that is a misspelt path, a requirement's name without its path, and the name of an object. |
| `superseded-by-package-local` | The ledger lookup over four packages, all resolving: a bare path that two packages both have, referenced from each of them and from a third package that has no such path (ambiguous across packages, and it still binds); and a reference completed with the referrer's package. |
| `retired-clean` | A retired requirement, and a retired tree with nothing claimed beneath it, report nothing. |
| `same-name-in-two-branches` | Two requirements named `Recorded` report the same error with the same message. Only `path` tells them apart. |
| `coverage-unclaimed-entity` | `WARN_REQUIREMENT_OBJECT_UNCLAIMED` for the one entity no requirement claims. It has no `path`. |
| `coverage-planned-claim-does-not-count` | An entity claimed only by a `planned` requirement is still unclaimed. |
| `coverage-arch-claim-propagates` | An architectural claim on an abstract base covers a subtype and a subtype of that subtype: no diagnostics, two of two entities claimed. The first `extends` is a bare name; the second is in another package and is a qualified name, so matching either string form alone does not reach both. |
| `coverage-functional-claim-does-not-propagate` | The same model with a functional claim leaves both subtypes unclaimed. |
| `coverage-exemptions` | An abstract entity, an `object.value` and an `object.projection` are not counted: one of one entities claimed. |
| `coverage-library-only-not-measured` | `libraries: ["iam"]` and no project requirement: no unclaimed-entity warning, and no `entities*` keys in the summary. |
| `coverage-library-plus-project` | One project requirement switches coverage on, over the library's entities too. The library's ledger claims its own, so only the project's unclaimed entity is reported. |
| `coverage-library-overlay-does-not-activate` | An overlay on a library requirement changes that requirement's status and does not switch coverage on. |
| `summary-undecided-rollup` | `undecided` is `4` over four trees and one root node: a partial parent over a partial child counts once, at the child; a partial grandchild excludes both ancestors; a child with a `disposition` is not counted and still excludes its parent; a partial parent over a `live` child counts at the parent; and `DeliveryNote` beside `Delivery` counts without excluding it, because ancestry is by path segment and not by string prefix. |
| `results-verified-by-id` | A `live` L4 functional requirement whose JUnit XML testcase `name` equals its full identity `id` passes: no diagnostic, `verificationMeasured: true`, `liveVerified: 1`. |
| `results-verified-by-witness-key` | A `live` L4 functional requirement whose JUnit XML testcase `name` equals its `witnessKey` passes: no diagnostic, `verificationMeasured: true`, `liveVerified: 1`. |
| `results-failed-skipped-missing` | Four `live` L4/L5 functional requirements (passed, failed, skipped, missing from results) plus `planned`, `partial`, `retired` and an L3 parent: three `WARN_REQUIREMENT_LIVE_NOT_VERIFIED` warnings naming which of the three occurred; `planned`, `partial`, `retired` and L3 raise nothing. |
| `results-require-verified` | The input and results of `results-failed-skipped-missing` with `requireVerified: true`: the same three `WARN_REQUIREMENT_LIVE_NOT_VERIFIED` diagnostics at severity `error`. |
| `results-verified-config-required` | The input and results of `results-failed-skipped-missing` with `verify.requirements.verified: required`: the same three `WARN_REQUIREMENT_LIVE_NOT_VERIFIED` diagnostics at severity `error`. |
| `results-no-file-require-verified` | A `live` L4 functional requirement with no results file and `requireVerified: true`: `WARN_REQUIREMENT_LIVE_NOT_VERIFIED` at severity `error`. |
| `results-exact-match-only` | Passing JUnit testcases named by bare path, package-less `<path> [<unit>]`, `test_<witnessKey>`, or substring match nothing: `WARN_REQUIREMENT_LIVE_NOT_VERIFIED` ("not in the results"). |
| `results-multiple-files-and-failure-wins` | Two JUnit XML files merged: `failed` beats `passed` on one requirement, and `passed` beats `skipped` on the other. |
| `estate-ref-links-outgoing-and-incoming` | Custom `estate-links` provider: outgoing `ref` (`@dependsOnValue` -> `constant`) and incoming `ref` (`tool.command @claims` -> `requirement`) each count as typed links; requirement-to-requirement `ref` (`@relatesTo`) does not. |
| `results-verified-by-member-grain` | A requirement naming two entities passes on its complete member-grain identity set (one by `id`, one by `witnessKey`) with no concern-grain testcase: no diagnostic. |
| `results-partial-member-grain` | Three requirements whose member-grain sets are only partly passing (one failed, one skipped, one missing): each warns and names the member-grain `id` that did not pass. |
| `results-shared-witness-key` | `Orders.Recorded` and `Orders_Recorded` have one `witnessKey`: the key proves neither. The one with a passing `id` is verified, and the other warns and names the requirement that shares the key. |
| `arch-estate-link-is-not-an-implementer` | A `live` architectural requirement with an estate `ref` link and no `@implementedBy`: `ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS`. |
| `levels-no-level` | `levels: required`: `ERR_REQUIREMENT_NO_LEVEL` on a non-functional requirement with no level, at the root and nested under a levelled one. |
| `levels-no-level-one` | `levels: required`: `ERR_REQUIREMENT_NO_LEVEL_ONE` on a functional L3, a non-functional L2 and a `retired` L2 with no parent, and nothing on the L4 under the first. |
| `levels-l5-without-l4` | `levels: required`: `ERR_REQUIREMENT_L5_WITHOUT_L4` on a functional L5 directly under an L3, and nothing on a non-functional L5 under an L1. A functional L5 at the root gets that code and `ERR_REQUIREMENT_NO_LEVEL_ONE`. |
| `levels-optional` | `levels: optional` over what the three cases above refuse: no diagnostics. |
| `levels-library-not-refused` | `levels: required` and `levelOne: 1` with the `iam` library, whose top entry is an L2 and which holds a flat policy: no diagnostics. |
| `level-one-too-many` | `levelOne: 1` over two functional L1s: one `ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE` with no `path`, naming both in order of path. A non-functional L1 and a `retired` one do not count. |
| `level-one-exact` | The same input with `levelOne: 2`: no diagnostics. |
| `level-one-none` | `levels: required` and `levelOne: 1` with no requirement at all: no diagnostics. Fewer than the number is fine. |
| `level-one-imported` | `imported`: an L1 and a flat policy of a dependency's package are neither counted nor refused. |
| `level-one-imported-overlay` | `imported`: the project's own L4 hung under the dependency's L1, L2 and L3 with an overlay. It is placed, and the dependency's L1 is still not counted. |
| `answered-unanswered` | `answered`: `ERR_REQUIREMENT_UNANSWERED` on non-functional requirements of the listed package at L3 and L4, `planned` and `partial`, with no `disposition`. L1 and L2 are not asked, and neither is a package whose name only starts with the listed one. |
| `answered-no-level` | `answered`: `ERR_REQUIREMENT_UNANSWERED` on a non-functional requirement with no level and no answer; L1 and L2 are not asked. In the listed package a `live` one with `notes` and no `implementedBy`, with no level and at L4, is clean, and a dangling `implementedBy` is still `ERR_REQUIREMENT_DANGLING_REF`. The same shape in a package that is not listed is `ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS`. |
| `answered-accepted-no-reason` | `answered`: the same code on `disposition: accepted` with no `notes`, and with `notes` that hold only spaces. |
| `answered-clean` | `answered`: accepted with a reason, deferred with a ticket, `live` with a linked requirement below, and `retired`: no diagnostics. |
| `answered-live-nothing-behind` | `answered`: the same code on a `live` requirement with no link in its subtree and no `notes`. |
| `answered-live-notes` | The same requirement with `notes` that name the check: no diagnostics. |
| `answered-package-not-loaded` | `answered` naming two packages, one of them twice, in a model with no requirement: one error for each package, with no `path`. |

## Who asserts it

| Port | Runner |
|---|---|
| TypeScript (reference) | `server/typescript/packages/cli/test/requirement-check-conformance.test.ts` |
| Python | `server/python/tests/conformance/test_requirement_check_conformance.py` |
| Java | `server/java/metadata/src/test/java/com/metaobjects/conformance/RequirementCheckConformanceTest.java` |
| Kotlin | inherits via Java: Kotlin has no CLI of its own and runs `verify` through the same Maven `metaobjects:verify` goal |
| C# | `server/csharp/MetaObjects.Conformance.Tests/RequirementCheckConformanceTests.cs` |
| Rust | `server/rust/metaobjects/tests/requirement_ledger_conformance.rs` |
