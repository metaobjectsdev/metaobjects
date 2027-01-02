# Requirements — `requirement.functional` / `requirement.architectural`

Capabilities are **metadata**, declared in the metadata directory beside the entities they
describe. Read the existing requirement nodes before designing anything.

## Contents
- Requirement rules (shared)
- Writing requirements
- A requirement is PRESCRIPTIVE — it states what should be true, never what happened
- Do not delete a retired capability's entry
- When you add an entity, claim it
- A feature commit updates the ledger in the same commit
- Every requirement states its counterexample
- The statement carries the whole rule; the counterexample only tests it
- Four prose slots, and `statement` is the one that means "description"
- `title` is a LABEL and is chartered here; `summary` is not
- Never put a catalogue or ticket id in `title`
- The `name` is an address, so write it as an identifier
- A behaviour claim points at behaviour
- L4 says what the software does, L5 says how
- L1–L3 are levels of abstraction and ownership in the problem domain
- Architectural requirements are the other kind
- Record gaps rather than rounding them off
- `status: planned` locks in work you have not started
- A requirement's name and package end up in generated test names
- Link requirements to your own concepts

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

## Writing requirements

**1. A requirement is PRESCRIPTIVE — it states what should be true, never what happened.**
`status` is `planned | live | partial | retired`, and every one of them states something
meant to be true. `retired` is not the exception: it means **"this was built, then
deliberately removed, and must not be rebuilt"** — a prohibition in force, falsifiable by
exactly one observable, the capability reappearing.

So write a retired entry as a rule, not a diary. `statement: "An unpaid order is never
expired by a wall-clock timer"` is a prohibition; `"We used to expire orders on a timer"` is
history wearing a requirement's shape, and no gate will catch it. On a retired entry
`counterexample` describes **the revival** — the thing a future reader is about to propose.

**Do not delete a retired capability's entry.** Keeping it is the single most load-bearing
thing this vocabulary does: given a brief for a capability that had been retired, agents
working from the model alone proposed rebuilding it 24 times out of 24. The entry is what
stops that, so a retirement is a status change plus a rewritten statement, never a deletion.

On a retired entry, what used to implement it goes in `notes`, and `supersededBy` names what
replaced it. If deleting the references feels wrong, the capability is probably not retired:
an entry whose nodes are still there is `live` or `partial`.

**2. When you add an entity, claim it.** Every `object.entity` should appear in some
requirement's `implementedBy`, or `verify` says so. Claim your prompts too: a `template.prompt`
realises a capability exactly as an entity does, and a removed prompt leaves no table behind.

**A commit that adds, changes or removes behaviour updates the ledger in the same commit.**
The rule is "The ledger moves with the code" above; nothing in `verify` enforces it.

**Every requirement states its counterexample.** One sentence: what breaking it looks like.
*"Every entity has a uuid primary key"* is violable — point at one with a composite string
key. *"Things are persisted"* is not, and is a description rather than a requirement. Same
rule kills *"the system is reliable"*. If you cannot say what breaking it looks like,
delete it.

**The statement carries the whole rule; the counterexample only tests it.** After writing the
counterexample, read the pair as someone who has only the statement: the counterexample must
break the statement exactly as written. If it only breaks a rule you had in mind, the statement
is incomplete. Put the missing rule into the statement and keep the counterexample as its test.
Choose a case that is plainly in violation, never one sitting on a limit. Where a limit
matters, the statement says which side the limit itself falls on ("expires once more than 7
days have passed; at exactly 7 days it is still open") and the counterexample stands clear of
it ("approved 8 days after submission", not "on day 8"). Agents read a counterexample as part
of the rule, so one that says more than its statement, or disagrees with it at the edge, is a
second definition.

**Four prose slots, and `statement` is the one that means "description".** A requirement can
also carry the common `description` and `notes`, and they overlap badly unless you decide the
split before writing any of them:

- `statement` — **the claim**. This IS the description of what the requirement is
- `counterexample` — **what would falsify the claim**, which is what makes it checkable
- `description` — **the scope**: what the claim covers, what it deliberately does not, and
  which sibling entry owns the rest
- `notes` — **the evidence**: how you know the `status` is true — citations, vocabularies, the
  control you ran to prove an absence was real

**`title` is a LABEL and is chartered here; `summary` is not.** A requirement's `name` is an
identifier and its address renders as a dotted camelCase path, so a short noun-phrase `title` is
what an index shows — the requirement attribute table in `spec/capability-ledger.md` says so by
name, and the generated requirements page renders it in the heading after the path
(`## checkout.payment — Payment capture`). `summary` is different: `statement` is already the
required one-line sentence, so a `summary` can only repeat it and nothing reads it (the lint warns). `notes` is unrendered on purpose — chartered internal-only.

**Never put a catalogue or ticket id in `title`.** A title is a noun phrase; an id is not a name.
`title: "FR-467 — Order recording"` is two things in one slot — put the id in `trackedBy` and
keep the phrase as the title.

**The `name` is an address, so write it as an identifier.** It is the segment of the dotted
path (`Ordering.Placement.Recorded`) and the filename of the generated test stub, so keep it a
short plain identifier: no sentence, no punctuation (see the name hazards above), and put the
claim in `statement`.

Two failure modes, both of which look like diligence. A `description` that **paraphrases the
statement** is padding, and it makes every later reader trust the ledger less — leave it off
instead, it is optional. A `description` that **narrates the evidence** belongs in `notes`;
the tell is a fact you had to read the implementation to learn. Mechanical test for the last
line: *would this sentence have to change if the code changed but the model did not?* Then it
is `notes`. The lint warns on exact repeats and on a blank `statement` or `counterexample`: the loader
requires those attrs to exist, never to say anything.

**A behaviour claim points at behaviour.** "A request is cancelled only while open" names the
transition (e.g. `acme::orders::Order.status.cancel`); "a reviewer decides a request" names
the operation (e.g. `acme::purchasing::Purchasing.decide`). When the transition or operation
is not declared yet, declare it (`references/business-rules.md`) or leave the claim `planned`
with the ref it will have.

**L4 says what the software does, L5 says how.** An L5 belongs directly under the L4 it
explains, and a claim that stands on its own is an L4. Either may name any part of the model, so
name what makes the claim true:

```yaml
# L4: what it does
level: 4
implementedBy: ["acme::orders::Order"]

# L5, nested under that L4: how it does it
level: 5
implementedBy: ["acme::orders::Order.placedAt"]
```

Reach for L5 when the statement is a rule the L4 above it could not express: "this lifecycle is
`resolvedAt IS NULL` and never `status`", "this id is nullable, which is why the parent is
`partial`". Do NOT use L5 for a blanket rule that happens to touch many fields; that is an
architectural requirement.

**L1–L3 are levels of abstraction and ownership in the problem domain** — whose need is
this, and at what altitude — and are NEVER a directory, package, deployable or module.
Technical constructs appear only at L4/L5, which is the allocation step. Test every node:
*if a refactor that changes no behaviour would force it to move, its level is wrong.*

**Architectural requirements are the other kind.** `requirement.architectural` is flat by
default: a uuid-PK rule, change attribution, tenant scoping. Use it when the requirement
exists because every entity here looks like this, not because someone asked for something.
Put `@level` on it only to organise non-functional requirements under a quality taxonomy, or
because the project sets `levels` to `required`, which asks it of every requirement.

**Record gaps rather than rounding them off.** `partial` says *this works and here is what
is wrong with it*, and it is the most useful status in the enum — a ledger with none is
usually one nobody read carefully. Then say what was DECIDED, which is a separate question:

- `@disposition: accepted` — understood, deliberately not being closed
- `@disposition: deferred` — will be closed, not now (name a ticket in `@trackedBy`, or
  `verify` warns; deferring without one is how a known problem becomes an unknown one)
- **absent** — undecided, and that is a real state. `verify` counts these, because
  *"which gaps has nobody ruled on?"* is the question a review exists to answer.

A `partial` nobody intends to finish is `partial` + `@disposition: accepted`. If the
capability itself is gone, mark it `retired` rather than deleting the entry.

**`status: planned` locks in work you have not started.** Write the requirement before the
entity; the dangling ref is allowed, and a planned entry never silences the coverage warning.

```yaml
- requirement.functional:
    name: SoloPlay
    level: 1
    status: live
    statement: "A player can run a story without a human game master"
    counterexample: "A session that cannot go on until a person narrates the next scene"
    children:
      - requirement.functional:
          name: Pacing
          level: 3
          status: live
          statement: "Scene pacing follows story beats"
          counterexample: "A scene that advances on a clock rather than on the story"
          children:
            - requirement.functional:
                name: BeatProgression
                level: 4
                status: planned            # not built yet -- refs may dangle
                statement: "A scene advances when its beat completes"
                counterexample: "A scene that advances with its beat unresolved"
                trackedBy: ["acme/game#412"]
                implementedBy: ["game::turn::BeatProgression"]   # does not exist YET

- requirement.architectural:
    name: Maintainability
    level: 1
    status: live
    statement: "Every entity is built to the same conventions"
    counterexample: "An entity that departs from a convention with no recorded reason"
    children:
      - requirement.architectural:
          name: UuidPrimaryKeys
          level: 4
          status: live
          statement: "Every entity has a uuid primary key"
          counterexample: "An entity keyed by a composite string"
          implementedBy: ["game::turn::Turn", "game::world::Location"]
```

**A requirement's name and package end up in generated test names.** The `requirement-tests`
generator names a test from the requirement's package and dotted path (`acme::shop::Orders.Recorded`
becomes `req_acme_shop_Orders_Recorded…`), so two requirements whose names differ only in
punctuation (`Orders.Recorded` beside `Orders_Recorded`) can collide. Another reason to keep
names plain identifiers.

## Link requirements to your own concepts

`@implementedBy` names an entity or member; when a requirement is about a rule number, tool,
job or policy, declare a custom `constant` (or structured type) in your provider and generate
the code constant from it, add a `ref`-facet link attribute on `requirement.*` so the loader
checks both ends, bind a test by the generated identity and pass its JUnit XML to
`verify --requirement-results`, and add attributes only when a generator reads them. Never add
a search-hint attribute or resolve a link inside a generator. Worked recipe and per-language
settings: `docs/recipes/link-requirements-to-your-own-concepts.md`.

There is **no `satisfies:` on a field or entity** — links live on the requirement node, not
on the nodes it claims. Full reference: the repo's `spec/capability-ledger.md`.
