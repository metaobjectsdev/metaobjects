# Requirements — the audit dimension

This project declares `requirement.*` nodes, so the ledger is an auditable surface. Audit it
for **truthfulness**, not volume. A large ledger that lies is worse than a small one that
does not, because every later reader trusts it.

Run `verify` first: the project's own `meta verify`, `metaobjects verify`,
`mvn metaobjects:verify` or `dotnet meta verify`. It settles referential integrity
mechanically; do not spend audit effort re-deriving what a green run already proves.

## Contents
- Requirement rules (shared)
- What verify has already proven (do not re-check by hand)
- Currency checks — run these before sampling
- What only a human or an agent reading the code can catch
- Scope — do NOT flag these as defects
- Reporting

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

## What verify has already proven (do not re-check by hand)

A run answers two different questions in two separate sections. Both are already-proven
ground (see Requirement rules above for the codes): the **gate** settles referential
integrity, and the **authoring lint** settles the naming and prose defects you would
otherwise find by reading every entry.

Three limits, and each puts something back on your list:

- **The lint is one port's.** Establish which `verify` the project's CI runs before
  crediting a green pipeline with the lint's findings; if it is not the port that runs the
  lint, run that one over the same metadata or audit names and prose by hand.
- **The lint is mutable.** Establish whether the project mutes it (§F of the checklist
  asks this); against a muted lint a clean run proves nothing about names and prose.
- **It reports only EXACT repeats.** A paraphrase (`description` restating `@statement` in
  different words, a `@counterexample` that merely negates it) is invisible to the tool and
  is a legitimate hand finding.

A populated `title` is a label and is rendered (see item 6); do not report it as a defect.

## Currency checks — run these before sampling

A green gate proves the ledger's links resolve, not that the ledger keeps up with the code.
These three checks measure that, and the first one chooses the sample for item 1 below.

**(a) Ledger stale.** From git history, take the commits that add a feature (a `feat:` /
`feat(...)` subject under Conventional Commits; otherwise merged feature branches or PRs
labelled as features) over the last six months or the last 50 such commits, whichever is
fewer. Report two numbers: the share of those commits that also change requirement metadata
(any file holding `requirement.*` nodes), and the count of feature commits since the most
recent change to that metadata. A share **under half**, or **more than ten** feature commits
since the last ledger change, is the finding `ledger-stale`, stating both numbers. The
feature commits that did not touch the ledger are the sample for item 1: read what each one
built and check that a requirement says so with a true status.

**(b) Nothing implements a live claim.** Run the project's verify with the strict switch:
`meta verify --require-implementers`, `metaobjects verify --require-implementers`,
`mvn metaobjects:verify -Dmeta.verify.requireImplementers=true` or
`dotnet meta verify --require-implementers` (each also reads
`META_REQUIRE_IMPLEMENTERS=1`). Each `WARN_REQUIREMENT_NOTHING_IMPLEMENTS` on a `live` or `partial` entry
is a finding (`live-claim-unimplemented`) naming the entry. State whether the project's own
gate passes the switch; if it does not and the ledger has no such entries, recommend adding
it so the ledger cannot fall behind again.

**(c) Live claim, unwired implementer.** For each `@implementedBy` target of a `live` entry,
find the generated code that target produces and confirm hand-written code imports or calls
it. A live claim whose implementer is generated code nothing uses is the finding
`live-claim-unwired-implementer`: the claim resolves, so verify is satisfied, but the
capability is not reachable. Before raising it, rule out a runtime use: code that reaches the
entity through the runtime `ObjectManager` (or a metadata-driven admin or tool registry)
uses it without importing anything generated, so search for the entity's name in those calls
too.

## What only a human or an agent reading the code can catch

**1. Statuses that are false.** The highest-value finding in the whole dimension. A
requirement marked `live` whose implementation was gutted; one marked `partial` that is now
complete; one marked `planned` that was quietly built months ago. Sample the claims
and read the nodes, starting with the feature commits currency check (a) found outside the
ledger. `status` is the only payload with controlled evidence behind it — the
resurrection protection rides entirely on it being true.

**2. Non-violable statements.** Every requirement must state what breaking it looks like.
*"Every entity has a uuid primary key"* is violable — point at one with a composite key.
*"Things are persisted"* is not; it is a description wearing a requirement's shape. Flag
these: they inflate the ledger while proving nothing.

**3. Claim-padding.** An entity appended to an existing unrelated requirement's
`implementedBy` purely to silence the coverage warning. The claim resolves, so verify is
happy, but it carries no information about what the entity is *for*. Look for entities whose
only claim is a high-fan-out architectural rule when they plainly have product meaning.

**4. Misfiled kind.** `functional` is checked by EXISTENCE, `architectural` by UNIVERSALITY —
opposite polarity, and nothing mechanical catches a misfile. The discriminator: did this
exist because someone asked for something (functional), or because every entity here looks
like this (architectural)? An architectural entry with one claimant is usually a misfiled
functional one.

**5. Levels used as decoration.** If the tree is flat, or every entry is L3, the levels are
carrying no information and should be simplified rather than defended.

**6. Titles that are not labels.** `title` is now **rendered** — `meta gen`'s
`requirementsFile()` heads each entry `## checkout.payment — Payment capture`, the path
first and the label after it — so a slot
that used to be inert is read by every reader of the generated page. The lint catches only
the id-shaped case (`FR-448 …`); it cannot tell a *useless* label from a good one. Read the
titles: one that restates `@statement`, or repeats the path in prose, is now visible noise in
a heading rather than a private authoring habit. An absent `title` is NOT a finding — the
entry heads by its path alone, which is what every sibling surface addresses it by.

**7. Witnesses that do not test the claim.** Where the project generates requirement tests
(the `requirement-tests` generator), a passing generated test proves only that
its witness — or, in TypeScript, the hand-filled stub — ran. Sample the witnesses and read
them against the counterexample each generated test carries: one that asserts nothing, or asserts
something else, is the same defect `@verifiedBy` had. Check also for witnesses that have
gone stale silently: a Java witness that lacks the override annotation, a C# witness implemented
implicitly, and any Python witness keep existing after their requirement is retired or
deleted, and nothing reports them.

## Scope — do NOT flag these as defects

- **Anything the shared rules exempt** (see Requirement rules above): unclaimed values,
  projections and members, dangling links on `planned`, and a project with no requirements
  at all (the feature is opt-in; absence is not a finding of this audit).

## Reporting

Report findings as claims to verify, not as a score. "These 4 requirements are marked `live`
and I could not find their implementation" is actionable; "ledger maturity: 62%" is not, and
invites optimising the number.
