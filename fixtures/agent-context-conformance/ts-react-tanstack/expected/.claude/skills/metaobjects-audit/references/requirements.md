# Requirements — the audit dimension

This project declares `requirement.*` nodes, so the ledger is an auditable surface. Audit it
for **truthfulness**, not volume. A large ledger that lies is worse than a small one that
does not, because every later reader trusts it.

Run `verify` first — the project's own: `meta verify`, `metaobjects verify`,
`mvn metaobjects:verify` or `dotnet meta verify`. Every port runs the same requirement
gate. It settles referential integrity mechanically — do not spend audit effort re-deriving
what a green run already proves.

## Contents
- What verify has already proven (do not re-check by hand)
- Currency checks — run these before sampling
- What only a human or an agent reading the code can catch
- Scope — do NOT flag these as defects
- Reporting

## What verify has already proven (do not re-check by hand)

A run answers two different questions in two separate sections. Both are already-proven
ground; neither is worth an auditor's time.

**The gate** settles referential integrity: links sit at or below the L4 floor, nesting
agrees with levels, `@status` values are legal, and references resolve (with dangling allowed
on `planned`, whose nodes do not exist yet).

**The authoring lint** — printed under its own heading, advisory, and unable to change the
exit code — settles the naming and prose defects you would otherwise find by reading every
entry. **Only the Node `meta verify` prints it.** On a Python, Java, Kotlin or C# project
whose pipeline runs that port's `verify` alone, nothing below has been proven: run
the Node `meta verify` over the same metadata, or audit these by hand.

| code | what a clean run has already proven |
|---|---|
| `WARN_REQUIREMENT_NAME_NOT_ADDRESSABLE` | no `name` is blank, space-padded, or carries a `.` / `/` / `:` that breaks the dotted path or the generated stub's filename |
| `WARN_REQUIREMENT_NAME_READS_AS_PROSE` | no `name` is a sentence sitting in the address slot |
| `WARN_REQUIREMENT_NAME_RESTATES_STATEMENT` | no `name` and `@statement` are the same sentence written twice |
| `WARN_REQUIREMENT_PROSE_EMPTY` | no `@statement` / `@counterexample` is declared-but-blank (the loader enforces presence, never content) |
| `WARN_REQUIREMENT_PROSE_DUPLICATED` | no `description` repeats `@statement` whole or as its opening sentence, and no `@counterexample` repeats it |
| `WARN_REQUIREMENT_INERT_DOC_SLOT` | no `summary` is set — nothing reads it, and `@statement` is already the required one-liner |
| `WARN_REQUIREMENT_TITLE_IS_AN_ID` | no `title` leads with a catalogue or ticket id |

Three limits, and each puts something back on your list:

- **It is one port's.** See above: establish which `verify` the project's CI runs before
  crediting a green pipeline with the table.
- **The lint is mutable.** `--no-requirement-lint` / `META_NO_REQUIREMENT_LINT=1` silences the
  advisory half while the gate still runs. **Establish whether the project mutes it** (§F of
  the checklist asks this) — against a muted lint the whole table above proves nothing.
- **It reports only EXACT repeats.** A paraphrase — `description` restating `@statement` in
  different words, a `@counterexample` that merely negates it — is invisible to the tool and
  is a legitimate hand finding.

`title` is deliberately NOT flagged as an inert slot; it is chartered as the entry's label and
is rendered (see item 6). Do not report a populated `title` as a defect.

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
`dotnet meta verify --require-implementers` (all ports also read
`META_REQUIRE_IMPLEMENTERS=1`). Each `WARN_REQUIREMENT_NOTHING_IMPLEMENTS` on a `live` entry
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

**5. Levels used as decoration.** L1–L3 are organisational and must never reference the
model. If the tree is flat, or every entry is L3, the levels are carrying no information and
should be simplified rather than defended.

**6. Titles that are not labels.** `title` is now **rendered** — `meta gen`'s
`requirementsFile()` heads each entry `## checkout.payment — Payment capture`, the path
first and the label after it — so a slot
that used to be inert is read by every reader of the generated page. The lint catches only
the id-shaped case (`FR-448 …`); it cannot tell a *useless* label from a good one. Read the
titles: one that restates `@statement`, or repeats the path in prose, is now visible noise in
a heading rather than a private authoring habit. An absent `title` is NOT a finding — the
entry heads by its path alone, which is what every sibling surface addresses it by.

**7. Witnesses that do not test the claim.** Where the project generates requirement tests
(the `requirement-tests` generator, in any port), a passing generated test proves only that
its witness — or, in TypeScript, the hand-filled stub — ran. Sample the witnesses and read
them against the counterexample each generated test carries: one that asserts nothing, or asserts
something else, is the same defect `@verifiedBy` had. Check also for witnesses that have
gone stale silently: a Java witness that lacks the override annotation, a C# witness implemented
implicitly, and any Python witness keep existing after their requirement is retired or
deleted, and nothing reports them.

## Scope — do NOT flag these as defects

- **Unclaimed `object.value` / `object.projection`.** Exempt by design: a value is a shape, a
  projection derives from a claimable entity.
- **Fields, views, validators and identities without their own requirement.** Member-grain
  coverage is explicitly rejected — plumbing members are covered by architectural
  requirements with high fan-out. L5 exists so a member claim *can* be made where it means
  something, never so every member must carry one.
- **Dangling links on `planned`.** Correct — the plan precedes the nodes.
- **A project with no requirements at all.** The feature is opt-in by declaration; absence is
  not a finding of this audit. `verify` already says it once, as `WARN_REQUIREMENT_LEDGER_EMPTY`
  when the project has writable entities, and `"verify": { "requirements": { "missing": "off" } }`
  is how a project records that it chose not to keep a ledger.

## Reporting

Report findings as claims to verify, not as a score. "These 4 requirements are marked `live`
and I could not find their implementation" is actionable; "ledger maturity: 62%" is not, and
invites optimising the number.
