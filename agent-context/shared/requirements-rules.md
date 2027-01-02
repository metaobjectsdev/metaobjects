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

The requirement gate runs in {{ports:requirement-gate}}; the `requirement-tests` generator ships in {{ports:requirement-tests}}; the authoring lint runs in {{ports:requirement-authoring-lint}}. The vocabulary loads in every port.

### End of the shared rules

The rest of this page is specific to this skill.
