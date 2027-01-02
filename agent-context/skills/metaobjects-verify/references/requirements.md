# Requirements — what `meta verify` checks

This project declares `requirement.*` nodes, so `verify` checks them. **There is no
subverb**: requirements are metadata, so they are checked on *every* `verify` run.

## Contents
- Requirement rules (shared)
- Which command runs the gate
- A load failure on RETIRED vocabulary — run `meta upgrade`, do not hand-sweep
- Planned entries: do not "fix" a dangling reference
- Exit codes
- The strict switch — `--require-implementers`
- The error codes, and the fix for each
- The authoring lint — a second section, never an error
- Test results (`--requirement-results`) and why `@verifiedBy` stays retired
- What a green run does NOT prove

<!-- shared:start requirements-rules — generated from agent-context/shared/requirements-rules.md; edit that, not this block -->
## Requirement rules (shared)

Facts about `requirement.functional` / `requirement.architectural`, stated once. Match
diagnostics on the stable `code`, never the message text.

### Levels and what `@implementedBy` may name

| Level | Meaning | `@implementedBy` |
|---|---|---|
| L1 solution, L2 segment, L3 service | problem-domain altitude, never code structure | forbidden (`ERR_REQUIREMENT_LINK_ABOVE_FLOOR`) |
| L4 minor feature | what the software does | any part of the model |
| L5 solution detail | how it does it: when it happens, who may use it, what holds after a step | any part of the model |

- A functional requirement MUST carry `@level` (an integer 1-5). On an architectural one `@level`
  is optional: absent means a flat policy that may name the model directly; present means it joins
  a levelled tree and the level, nesting and link-floor rules apply to it too.
- Hierarchy is nesting: there is no `id` or `parent` attribute. A child must sit strictly below its
  parent (`level > parent level`). Levels MAY be skipped (L1 to L2 to L4 is legal); equal or
  re-ascending is `ERR_REQUIREMENT_LEVEL_NESTING`.

### Behaviour targets

L4 and L5 may each name a root-level node that is not a requirement, such as an `object.*` or a
`template.*` (a declared prompt), or walk child names from one with a dotted path: a field, view,
validator, identity, a template's child, an operation of an `api.operational`
(`<Api>.<operation>`) or a transition (`<Entity>.<field>.<transition>`). A claim that names only the entity a rule touches is satisfied
by a table that exists whether or not the rule is built; name the transition or operation.

### Settings that refuse a wrong shape

Set under `verify.requirements` in `.metaobjects/config.json`. Each is off when absent; TypeScript's
`meta init` writes `"levels": "required"` and `"levelOne": 1` in a new project.

| Setting | What it asks for |
|---|---|
| `"levels": "required"` | every requirement of the project's own has a level, every tree starts at level 1, and every functional L5 sits directly under an L4 |
| `"levelOne": <n>` | no more than `<n>` functional level 1 requirements of the project's own (`retired` ones are not counted) |
| `"answered": ["<package>"]` | an answer to every architectural requirement at L3 or deeper in a listed package |

With any of the three on, the port's generate command writes no file while the requirement gate
reports an error.

### `@status`

| Status | `@implementedBy` | Dangling ref | Implementer checks | Counts for object coverage |
|---|---|---|---|---|
| `planned` | allowed, may name nodes that do not exist yet | allowed | skipped | no |
| `live` | checked | `ERR_REQUIREMENT_DANGLING_REF` | run | yes |
| `partial` | checked | `ERR_REQUIREMENT_DANGLING_REF` | run | yes |
| `retired` | refused at load | cannot exist | skipped | no |

- "Implementer checks" are `WARN_REQUIREMENT_NOTHING_IMPLEMENTS` (functional) and
  `ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS` (architectural). Both fire on `live` AND `partial`.
- A functional check is subtree-scoped: it is satisfied when the requirement or anything nested
  under it names a node. The architectural check skips an organisational L1-L3 node of a levelled tree.
- `@disposition` (`accepted` | `deferred`) is meaningful on `planned` and `partial` only.
  `deferred` wants a `@trackedBy` ticket. Absent means undecided, and `verify` counts those.
- `@supersededBy` names the requirement that replaced a `retired` one. It is legal on `retired`
  only and is resolved against the ledger.

### The ledger moves with the code

A commit that adds, changes or removes behaviour updates the ledger in the same commit: the new
or changed claim, its `@status` (`planned` to `live` when it lands, `retired` when it is removed)
and its `@implementedBy`. A commit that should not touch the ledger says why in its message.
`verify` checks that the links resolve, never that the ledger is current, so this one is a
reviewer's check: behaviour that lands with no status change beside it is a finding.

### Who checks what

- **Loader** (every load, before `verify`): the `@status` and `@disposition` enums, required attrs,
  child rules, `ERR_REQUIREMENT_RETIRED_HAS_IMPLEMENTORS`, `ERR_REQUIREMENT_SUPERSEDED_BY_NOT_RETIRED`.
  A load failure makes every other diagnostic in the run untrustworthy; fix it first.
- **`verify` gate**: everything else, including the level range, nesting, the link floor, the three
  shape settings, reference resolution, both implementer checks, disposition checks and object coverage.
  Severity depends on `@status` (above).
- **Authoring lint**: the seven advisory codes below. It judges prose and names, never truth.

### Codes

| Code | Raised by | When it fires | Severity |
|---|---|---|---|
| `ERR_REQUIREMENT_BAD_LEVEL` | verify | `@level` is not an integer 1-5, or a functional requirement has none | error |
| `ERR_REQUIREMENT_LEVEL_NESTING` | verify | a levelled child's level is at or above its parent's | error |
| `ERR_REQUIREMENT_LINK_ABOVE_FLOOR` | verify | `@implementedBy` on a levelled node at L1-L3 (checks after it are skipped for that node) | error |
| `ERR_REQUIREMENT_NO_LEVEL` | verify | `levels` is `required` and an architectural requirement of the project's own has no level | error |
| `ERR_REQUIREMENT_NO_LEVEL_ONE` | verify | `levels` is `required` and a requirement of the project's own at L2-L5 is nested under no other | error |
| `ERR_REQUIREMENT_L5_WITHOUT_L4` | verify | `levels` is `required` and a functional L5 of the project's own is not directly under an L4 | error |
| `ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE` | verify | more functional level 1 requirements of the project's own than `levelOne` | error |
| `ERR_REQUIREMENT_UNANSWERED` | verify | an architectural requirement at L3-L5 in an `answered` package has no answer, or the ledger holds no requirement of a listed package | error |
| `ERR_REQUIREMENT_DANGLING_REF` | verify | an `@implementedBy` ref does not resolve, on `live`/`partial`; or `@supersededBy` names no requirement in the ledger | error |
| `ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS` | verify | a `live`/`partial` architectural requirement that may name the model names nothing | error |
| `ERR_REQUIREMENT_RETIRED_HAS_IMPLEMENTORS` | loader | `@status: retired` with `@implementedBy` | error (load fails) |
| `ERR_REQUIREMENT_SUPERSEDED_BY_NOT_RETIRED` | loader | `@supersededBy` on a status other than `retired` | error (load fails) |
| `WARN_REQUIREMENT_NOTHING_IMPLEMENTS` | verify | a `live`/`partial` functional requirement whose subtree has no typed link (`@implementedBy` or registry `ref`-facet link) | warn; error under `--require-implementers` (the code keeps its `WARN_` name) |
| `WARN_REQUIREMENT_LIVE_NOT_VERIFIED` | verify | a `live` L4/L5 functional requirement whose requirement test failed, was skipped, or was absent from `--requirement-results` JUnit XML | warn; error under `--require-verified` or `verify.requirements.verified: "required"` (the code keeps its `WARN_` name) |
| `WARN_REQUIREMENT_DISPOSITION_NOT_APPLICABLE` | verify | `@disposition` on a status other than `planned`/`partial` | warn |
| `WARN_REQUIREMENT_DEFERRED_UNTRACKED` | verify | `@disposition: deferred` with no `@trackedBy` | warn |
| `WARN_REQUIREMENT_OBJECT_UNCLAIMED` | verify | coverage is measured and no requirement claims a concrete `object.entity` | warn |
| `WARN_REQUIREMENT_LEDGER_EMPTY` | verify | writable entities and no requirement of the project's own | warn, never an error |
| `WARN_REQUIREMENT_NAME_NOT_ADDRESSABLE` | lint | the name has a hazard character, is blank, or has leading or trailing whitespace | warn (advisory) |
| `WARN_REQUIREMENT_NAME_READS_AS_PROSE` | lint | the name is 6 or more words | warn (advisory) |
| `WARN_REQUIREMENT_NAME_RESTATES_STATEMENT` | lint | the name, snake-cased, equals `@statement` | warn (advisory) |
| `WARN_REQUIREMENT_PROSE_EMPTY` | lint | `@statement` or `@counterexample` is declared but blank | warn (advisory) |
| `WARN_REQUIREMENT_PROSE_DUPLICATED` | lint | `description` repeats `@statement` whole or as its opening sentence, or `@counterexample` repeats it | warn (advisory) |
| `WARN_REQUIREMENT_INERT_DOC_SLOT` | lint | `summary` is set; nothing reads it (`title` is a label and is not flagged) | warn (advisory) |
| `WARN_REQUIREMENT_TITLE_IS_AN_ID` | lint | `title` holds only a catalogue or ticket id | warn (advisory) |

The lint codes are the authoring lint (see Which ports): they print under their own heading, never
change the exit code, and fire on exact repeats only, never paraphrase. `--no-requirement-lint` or
`META_NO_REQUIREMENT_LINT=1` mutes them; the gate still runs.

### Name hazards

A requirement's `name` is an address: a segment of its dotted path and the basis of the generated
test stub's filename. `WARN_REQUIREMENT_NAME_NOT_ADDRESSABLE` fires on any of these characters:
`.` (indistinguishable from nesting), `/` and `\` (stub path escape), `:` (also half of `::`),
`*` `?` `"` `<` `>` `|` (illegal in a Windows filename) and control characters; also on a blank
name and on leading or trailing whitespace. All of them load. Findings are addressed by dotted
path, never the bare name.

### Object coverage

`WARN_REQUIREMENT_OBJECT_UNCLAIMED` is measured only when the project authored at least one
requirement of its own; a library's or a dependency's requirements never volunteer a project for it.
It is checked at entity grain: concrete `object.entity` only. Abstract entities, `object.value`,
`object.projection` and members are exempt. A resolving ref from a `live`/`partial` requirement
claims the object it names (a member ref claims the member's owner). An ARCHITECTURAL claim on a
base also covers every object whose `extends` chain reaches it; a functional claim does not spread.

### The empty ledger

A project with writable entities and no `requirement.*` node of its own gets one never-failing
`WARN_REQUIREMENT_LEDGER_EMPTY` advisory in every port. Turn it off with
`"verify": { "requirements": { "missing": "off" } }` in `.metaobjects/config.json`.

### Which ports

The requirement gate runs in every port; the `requirement-tests` generator ships in every port; the authoring lint runs in TypeScript. The vocabulary loads in every port.

### End of the shared rules

The rest of this page is specific to this skill.
<!-- shared:end requirements-rules -->

## Which command runs the gate

Run the one for the project's server language:

| port | command |
|---|---|
| TypeScript | `meta verify` |
| Python | `metaobjects verify` |
| Java, Kotlin | `mvn metaobjects:verify` (one goal for both) |
| C# | `dotnet meta verify` |
| Rust | `cargo meta verify` |

The gate is core: it is not a generator and cannot be ejected or replaced. This page writes
`meta verify` throughout; read it as the port's own command. A typo'd `@status` fails the
**load** ("failed to load metadata") before the gate runs; see Requirement rules above.

## A load failure on RETIRED vocabulary — run `meta upgrade`, do not hand-sweep

`@status` is not the only way the load fails before any of this runs. **0.24.0** retired
`@violation` (→ `@counterexample`) and `@verifiedBy`; **0.24.1** made an index key `@fields`
**XOR** `@expr`, so a node declaring both is now `ERR_INVALID_INDEX`. **0.24.2 reversed half
of the 0.24.0 cut**: `abandoned` and `superseded` become **`@status: retired`**, and
`@supersededBy` is registered again — this time as a reference the loader resolves. There is no deprecation shim for any of them —
the registry is sealed (ADR-0023), so a legacy document does not load at all and every check on
this page is unreachable until it does.

```
meta upgrade            # previews every rewrite; writes nothing
meta upgrade --apply    # makes them
```

It rewrites from the same table the loader's error text is generated from, so the fix you are
told about and the edit the tool makes cannot drift apart. It fixes only what has one correct
answer and **refuses the rest, exiting non-zero** — a partial migration can never be recorded
as finished by CI. Two refusals are expected on a real ledger and both are yours to decide:

- **`@status: abandoned` / `superseded` are no longer refused** — they rewrite to `retired`,
  and the same run drops the `@implementedBy` that a retired entry may not carry. The rewrite is
  determinate, so no judgement is needed.
- **`origin.collection`.** Retired to `origin.aggregate @agg: collect`; the attribute sets
  differ, so the tool will not guess.

`@fields` beside `@expr` **is** rewritten, and the survivor is not a coin toss: that pair loaded
before 0.24.1 with `@fields` silently discarded, so the index already in your database is the
expression one. `upgrade` drops `@fields` — which reproduces the object that exists and emits no
DDL change. Do not hand-pick the other survivor; that invents a new index and migrates live data.

## Planned entries: do not "fix" a dangling reference

On a `planned` entry a dangling `@implementedBy` is the entry doing its job, not drift. Do
not delete the reference to quiet it, or you delete the plan.

## Exit codes

| situation | exit |
|---|---|
| clean tree, or no `requirement.*` nodes at all | 0 |
| any warning (including `WARN_REQUIREMENT_LEDGER_EMPTY` and `WARN_REQUIREMENT_OBJECT_UNCLAIMED`) | 0 |
| any `ERR_REQUIREMENT_*` from the table below, or a failed load | 1 |
| `WARN_REQUIREMENT_NOTHING_IMPLEMENTS` under the strict switch | 1 |

## The strict switch — `--require-implementers`

`WARN_REQUIREMENT_NOTHING_IMPLEMENTS` is a warning by default. A project whose ledger has
caught up with its links can make it fail the build:

| port | flag | environment |
|---|---|---|
| TypeScript | `meta verify --require-implementers` | `META_REQUIRE_IMPLEMENTERS=1` |
| Python | `metaobjects verify --require-implementers` | `META_REQUIRE_IMPLEMENTERS=1` |
| Java, Kotlin | `mvn metaobjects:verify -Dmeta.verify.requireImplementers=true` | `META_REQUIRE_IMPLEMENTERS=1` |
| C# | `dotnet meta verify … --require-implementers` | `META_REQUIRE_IMPLEMENTERS=1` |

It raises that one finding to an error and **keeps its code**. Every other warning stays a
warning. If CI went red on this code, check whether the switch is set before treating it
as a new defect: the fix is to add the `@implementedBy` link (or drop the entry to
`planned`), not to unset the switch.

Once the ledger is clean, set the switch where the project already runs `verify`: its verify
script, CI job or pre-push hook. Until then a stale `live` claim is only a warning that
nobody reads.

## The error codes, and the fix for each

Match on the stable `code`, never the message text (ADR-0009). The runtime messages already
name the remedy; this table exists so you can act on one without re-deriving the rule.

| code | fix |
|---|---|
| `ERR_REQUIREMENT_DANGLING_REF` | the model moved and the claim is stale: repoint the ref, or change the status if the capability really went away. **Check the ref is not merely unloaded**: a source missing from `sources` makes a live node look deleted. For a dangling `@supersededBy`, name a requirement that exists, or drop the attribute. |
| `ERR_REQUIREMENT_NO_LEVEL` | nest the policy under the quality it belongs to and give it a level below its parent's. |
| `ERR_REQUIREMENT_NO_LEVEL_ONE` | nest the top entry under the level 1 it belongs to. |
| `ERR_REQUIREMENT_L5_WITHOUT_L4` | nest it under the level 4 it explains, or make it level 4 if it is a feature of its own. |
| `ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE` | keep the level 1 that says what the application is for and move the others under it as level 2; raise `levelOne` only if there really are more. |
| `ERR_REQUIREMENT_UNANSWERED` | answer the default in an overlay of it: `live` with what makes it true (a claim nested under it with its `@implementedBy`, or the tool or person that checks it, in `notes`); `@disposition: deferred` with `@trackedBy`; `@disposition: accepted` with the reason in `notes`; or `retired`. For a listed package the ledger does not hold, check the name and that it is loaded and named in `requirements.inherit`. |
| `ERR_REQUIREMENT_LINK_ABOVE_FLOOR` | push the claim down to the L4/L5 child that actually carries it; L1-L3 never reference the model. |
| `ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS` | a policy declared and applied to nothing. Claim the nodes it governs, or drop it to `planned`, which is exempt because it is not applied yet by definition. |
| `ERR_REQUIREMENT_LEVEL_NESTING` | nesting IS the hierarchy. Move the node to the right parent rather than editing the level to match where it happens to sit. |
| `ERR_REQUIREMENT_BAD_LEVEL` | set `@level` to an integer 1-5 (required on a functional requirement). |
| `ERR_REQUIREMENT_RETIRED_HAS_IMPLEMENTORS` | delete the attribute and put what used to implement it in `notes`; if the nodes are still there, the capability is `live` or `partial`, not retired. |
| `ERR_REQUIREMENT_SUPERSEDED_BY_NOT_RETIRED` | drop `@supersededBy`, or set the status to `retired` if the capability was replaced. |
| `ERR_MISSING_REQUIRED_ATTR` | add the attr: `@statement`, `@status` and `@counterexample` are required on both subtypes; `@level` is required on `functional` and optional on `architectural`. |
| `ERR_BAD_ATTR_VALUE` | `@status` and `@disposition` are closed enums, so correct the value. |

## The authoring lint — a second section, never an error

The authoring lint prints under its own heading, after the gate's own warnings (see Which
ports above); on a port without it a clean run says nothing about these codes.

```
meta verify — requirements: 6 authoring warning(s) (advisory — does not fail the build):
```

Read it as a different claim from everything above. The gate says the ledger **disagrees with
the model**; the lint says it agrees but **records less than its author thinks**. A lint-only
run is a passing run.

| code | fix |
|---|---|
| `WARN_REQUIREMENT_NAME_NOT_ADDRESSABLE` | rename it. A `.` is the common one and the worst: `Orders.Recorded` and `Orders` containing `Recorded` produce the **same** path. |
| `WARN_REQUIREMENT_NAME_READS_AS_PROSE` | make the name an identifier and put the prose in `@statement`. |
| `WARN_REQUIREMENT_NAME_RESTATES_STATEMENT` | keep `@statement` (every surface reads it) and shorten the name. |
| `WARN_REQUIREMENT_PROSE_EMPTY` | write the sentence, or delete the entry. |
| `WARN_REQUIREMENT_PROSE_DUPLICATED` | `description` holds the SCOPE; drop it entirely if the scope is obvious. For `@counterexample`, say what breaking the claim looks like. |
| `WARN_REQUIREMENT_INERT_DOC_SLOT` | delete the `summary`. |
| `WARN_REQUIREMENT_TITLE_IS_AN_ID` | **split** it: the id to `@trackedBy`, the phrase stays the title. Do not move the whole string; that throws the label away. |

Findings from both sections are addressed by the requirement's **dotted path**, never its
bare name — two branches of a ledger may reuse a name, so a bare one can be ambiguous.

The lint never judges whether a statement is true or a counterexample sufficient; those are
the judgements the ledger exists to record.

## Test results (`--requirement-results`) and why `@verifiedBy` stays retired

`@verifiedBy` used to ask you to name a test, and `verify` checked that the **name**
occurred somewhere in your test sources. That is existence evidence, never proof — an audit of
one real 19-name ledger opened every named test and found **4 that did not verify their
claim**: one matched a comment, one a dependency-injection key, one a real test of a
*different* claim, and one a test of the entry's output where the claim was about its source
text. `verify` reported zero errors throughout. The author picks the string, so the cheapest
way to satisfy the check is to find any name that already exists.

`@verifiedBy` stays retired. Tying a requirement to a test is structural: wire the
`requirement-tests` generator (or name your own tests verbatim by the generated identity) and
pass JUnit XML output to `verify --requirement-results <file>`. `verify` matches each
`<testcase name>` strictly against the requirement's exact `id` or `witnessKey` and reports
`WARN_REQUIREMENT_LIVE_NOT_VERIFIED` for any `live` L4/L5 functional requirement whose test
failed, was skipped, or was missing (an error under `--require-verified` or
`verify.requirements.verified: "required"`). A passing test still proves only that the test
ran, not that it tests the claim.

## What a green run does NOT prove

It proves **referential integrity**: statuses parse, levels are in range, links sit at or
below the floor, references resolve.

It cannot prove a status is **true**, or that a node genuinely implements the requirement
claiming it. No test can. That judgement is yours.

Full reference: the repo's `spec/capability-ledger.md`.
