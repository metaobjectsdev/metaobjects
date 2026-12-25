# Fit assessment — maintainer notes

Notes for maintainers of `agent-context/skills/metaobjects-fit-assessment/`. They are not part of the
assessment prompt, which is why they live here and not in `SKILL.md`. The design and retro-test
validation are in [2026-07-12-metaobjects-fit-assessment-design.md](2026-07-12-metaobjects-fit-assessment-design.md).

## Not scaffolded, and how the hosted form is built

`scaffold: false` sits under `metadata:` in the skill's front-matter and is a human marker only: no
code reads it. The skill is excluded from `meta init` because it is absent from the SDK's
`SKILL_NAMES`.

The skill splits its capability sheet, its JSON contract, the drift-ledger detail and the
vocabulary hunt into `references/`, under the 500-line
limit for a skill body. The hosted prompt (`https://metaobjects.dev/assess.md`) must still be one
file, so `node scripts/build-assess-prompt.mjs` writes it: it drops the front-matter, the
skill-form-only reference table and any text above the first top-level heading, and replaces each
`<!-- inline: references/<file>.md -->` line with that file's body. The site deploy uses that output;
`scripts/test-build-assess-prompt.mjs` gates it.

## No decline verdict (ruling, 2026-12-20; assessment prompt v3)

**The assessment never answers "do not adopt".** Its answer is a tier, and the lowest tier is
METADATA ONLY: the model declared beside an existing app, with no application code changed,
for the generated documentation and the view of the system. The ruling, in the owner's words:
"I don't think it should reject as even if it just did metadata around an existing app, it gives
documentation and a systems view", and "there is no reason for anyone not to use this". Do not
put a decline verdict back, under any name (`NOT WORTH IT`, `NOT A FIT`, a "marginal" pillar
reading, a disqualifier row). The first self-check item and the eval rubrics hold this.

What prompted it: on 2026-12-19 the v2 prompt returned NOT WORTH IT for a small TypeScript tool
that plainly had seams. Bash scripts wrote JSON Lines and status files that TypeScript parsed
into objects; the server sent those objects to a browser page as JSON; a command printed the
same JSON for scripts. The prompt made five mistakes there, and v3 reverses each:

| What v2 did | What v3 does |
|---|---|
| Looked for past drift and for a "second compiled consumer", and found neither | Counts seams. A shape that leaves one program and enters another is fit by itself, with both sides in one repository, one side a shell script, and no incident yet. The drift ledger is evidence that orders the first wave; an empty one changes nothing |
| Treated "no database" as disqualifying | A file store or an event log is a store. Its records are sourceless entities and value objects |
| Treated MetaObjects' own gaps as reasons not to adopt | Rule M9: each gap is a sized MetaObjects work item in the output, with what the app does until it lands. No gap lowers the tier |
| Measured leverage in generated lines only | Reports four counts: seams declared once, validation points, documentation and the systems view, and the line ratio. The ratio alone never ranks a project |
| Wrote in a tone that discourages adoption | The stance is adoption. A new app starts its object model in MetaObjects |

**What did not change, and must not.** The stance moved; the honesty rules did not. Every fact
about the target is still cited or cut. Every capability claim is still capped by the capability
sheet (M3, M4), "What you will NOT get today" is still mandatory, and the drift ledger still
carries the 15% false-positive limit. An assessment that recommends a tier by promising
something unshipped is the failure this skill has always existed to avoid: the answer to a
missing capability is a work item, never a promise. P5-c (below) is unchanged.

**The second pass.** v3 describes what ships on `main` at the time of writing. Generated file
readers and writers, and the route-security work, are in progress and are deliberately absent
from the capability sheet. When they ship, add them to the sheet's "Seams inside one app"
section and to `agent-context/shared/capabilities.yaml`, and remove the matching work-item
wording from the seam table in `SKILL.md`. The working example the prompt cites is
`examples/small-app/`, run by `small-app-example.test.ts`.

The tiers were renamed with the ruling: `PARTIAL` is now `GENERATORS` (it names what is added),
and the JSON key is `recommended_tier` with no value for declining.

## Notes carried over from the skill file

NOT SCAFFOLDED. This is a PRE-adoption tool, so it is deliberately absent from the
SDK's `SKILL_NAMES` (`server/typescript/packages/sdk/src/agent-context/types.js`) and
is never emitted by `meta init` — a target that has not adopted MetaObjects has no
`.claude/skills/metaobjects-*` to drop it into. This directory is its single source of
truth. Its sibling is `metaobjects-audit` (POST-adoption; scaffolded). Design +
retro-test validation: `docs/superpowers/specs/2026-07-12-metaobjects-fit-assessment-design.md`.
How to run it: point a high-end LLM at a target repo + this file (e.g. paste it, or
fetch it from GitHub / metaobjects.dev) and let it produce the report below.

LIFTED 2026-12-05 — read this before the deferral below, which is kept as the record of what
was decided and why. The captain answered "Yes" to "should the fit assessment start covering
requirements?", choosing the option "as a plan line only (never part of the verdict)". ARM B
fired: an adopter estate that adopted through this assessment kept an empty ledger through two
releases while its hand-written code grew, and nothing the assessment produced had mentioned
requirements. What the skill now carries is P5-c: for every surface the plan leaves hand-written
(the P6 stays-hand-written table), one plan line naming the `requirement.functional` that records
what it must do and the test that holds it (the `requirement-tests` stub plus a witness), with a
`requirement-plan` claim as its JSON twin. Reason (3) below is answered by that shape: the plan
line names the EXECUTABLE form (a generated test per claim), not a ledger to hand-maintain. What
did NOT change, and must not: no verdict may turn on requirements. P5-c is not a P4 rubric row,
not a pillar verdict, not an R0 line and not a disqualifier, and the self-check says so. This is
a different shape from the P7 hunt line pre-committed below, chosen by the captain; the P7 line
was not added.

DEFERRED, ON PURPOSE (superseded by the lift above) — capability requirements
(`requirement.functional` / `requirement.architectural`). This skill deliberately said NOTHING
about them, and that was a decision, not an omission.

Why not now: (1) SPENT -- this read "not in a release yet", and it is now. `requirement.*`
shipped in 0.22.0 and has evolved twice since (0.23.0 added `planned` / `@disposition` /
`@trackedBy`; 0.24.0 made the vocabulary prescriptive-only). Do not repeat this reason.
(2) The signal->feature mapping is unvalidated against this skill's own kill criterion: the
controlled evidence (0/24 model-only revivals) measures POST-adoption model-reading, and the
feature's premise -- that the disproof lives nowhere in the model -- cuts against pre-adoption
detectability. If the reasoning was never written down, there is nothing for an evidence-cited
assessment to cite. (3) Whether anyone fills the ledger in is itself untested; advertising it pre-adoption
is the brochure failure this skill exists to avoid.

TRIGGER to revisit — the release carrying `requirement.*` has shipped, AND either:
  Arm A  a dogfooded project's retired capabilities are shown, retrospectively,
         to have been discoverable PRE-adoption from repo evidence at file:line standard
         (removal commit, dead flag, do-not-reintroduce comment);
  Arm B  a team that adopted via this assessment hits a resurrection the ledger would have
         caught, or asks why the assessment never mentioned it.

ARM A HAS FIRED (dogfooded adopter estate, 2026-08-13). Three retired or reversed capability
decisions were each citable PRE-adoption at file:line -- a removal commit, two explicit
do-not-reintroduce comments on the very constant an agent would revive, an .env.example line
saying the knob does not exist. The ANTI-TRIGGER did NOT fire: every one traced to committed
prose. Bound it honestly -- n=1, and that estate is unusually disciplined about recording
reversals in co-located prose, which is precisely the manual work `requirement.*` systematizes,
so it is a confound rather than a clean sample. It also partly falsifies the feature's own
premise that the disproof lives nowhere in the model.

SO THE DEFERRAL NOW RESTS ON (3) ALONE, which makes it a judgement about VALUE rather than a
fact about the release. Unprompted uptake is still unmeasured, and a later cross-estate reading
sharpened the question: ledger value tracks whether the ledger is EXECUTABLE -- whether some
mechanism can falsify a claim -- not when it was written. The largest ledger measured carried
no harness and produced no defect found by any mechanism. Advertising that to a team that will
hand-maintain it is the brochure failure this skill exists to avoid. Revisiting means deciding
the SHAPE below is worth spending, not re-checking whether the capability exists.

ANTI-TRIGGER (defer -> never): if dogfooded entries trace only to tribal knowledge with no
repo artifact, this assessment structurally cannot speak to the feature as a finding.

SHAPE, pre-committed so it is not re-litigated as new machinery: ONE P7 hunt line in the
existing grammar (observable signal -> vocabulary + metadata_sketch), gated like every other
P7 line by "if a hunt line has hits, it must appear" -- so a repo with no retirement scar
tissue produces zero requirements content. NOT a fifth pillar, NOT a P4 rubric row, NOT an
R0 verdict line: no verdict may turn on it.
