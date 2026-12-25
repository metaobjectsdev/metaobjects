---
name: metaobjects-pr-check
description: Use before opening or reviewing a pull request in a project that uses MetaObjects — reads only the changed lines and the project's metadata, and flags new code typed by hand that the model could have generated (copied shapes, CRUD, request checks, status writes, enum values and names, deploy files, unused code). Also use to add this check, or a project's own one, to a PR flow. Advisory and read-only.
---

# MetaObjects pull-request check

Code typed by hand that the model could have generated is a second source of truth, and the
cheapest time to remove it is before it merges. Agents take the short way and type it. This
check reads one change, names each place, and asks for a fix or a reason.

## Essentials

- **Only the change.** Judge lines this branch adds. Old code beside them is not a finding, and
  neither is code the branch only moved or re-indented. One exception: a hand copy this change
  had to edit, or should have edited and did not, is a finding (hunt 1). A whole-project review
  is `metaobjects-audit`.
- **Read-only and advisory.** Report; never edit, and never fail a build.
- **A flag names its replacement.** Say which generator, or which metadata node, and show it. If
  you cannot write the few lines that replace the code, with vocabulary the installed version
  has, it is not a flag.
- **A wrong flag costs more than a missed one.** Open the code and the metadata behind every
  candidate. When the hand code is justified, say nothing about it.
- **Do not stop at the first flag, or at zero.** Work every hunt below over every changed file
  before you write the report.

## 1. Collect the change

```bash
base=origin/main     # the branch this one merges into
git diff --stat "$base...HEAD"
git diff "$base...HEAD" -- <path>
```

Leave out files a generator wrote (listed in `.metaobjects/.gen-state/.hashes/*.json`),
lockfiles, vendored code, prose and migrations a tool wrote. Read test files only for the
unused-code hunt: a test may spell a value on purpose. Metadata changes are not findings, but
read them first: they say what the author already modelled in this change.

## 2. Learn what this project can generate

- The metadata for every object the change touches, and `git grep` for its field names: a shape
  may be declared under another name.
- The project's generator list, and any generator it owns. The comments there often record why an
  object is left out of one; that is a decision, not a gap.
- **What is already generated.** Search the generated folders for the entity, field and enum
  names in the diff before you judge a hand type: row types, insert schemas, enum types, and the
  input and output contracts of declared operations. The replacement is often one import away.
- `meta gen --list` (or the port's own listing) and `meta types <term>` for what the installed
  version has. Vocabulary from a newer release is not a flag.
- `.metaobjects/conformance-review.md`, when present: section 4 lists what this project's ports
  generate, section 5 what is never a finding.
- In the `metaobjects-audit` skill: `references/calibration.md` (port gaps and non-defects),
  `references/drift-signatures.md` (how to tell a real second copy from a look-alike) and the
  file for the project's language.

## 3. The hunts

| # | Look for, in the added lines | Replace with |
|---|---|---|
| 1 | **A copy of a declared shape**: an interface, class, DTO or validation schema whose fields restate an entity, value or projection, whole or in part | the generated type, or one derived from it (a pick, an omit); an `object.value` for a shape that crosses a boundary and is declared nowhere |
| 2 | **Plain create, read, update, delete**: a route or query with nothing in it but the model's own filter, sort, page or key | the generated queries and routes |
| 3 | **A request check the model has**: length, range, presence, pattern, membership, cross-field | the generated schema; or the missing constraint added to the field |
| 4 | **A status write** where the field declares a `transition.action`, or an `operation.command` covers the change | the generated transition or operation |
| 5 | **A typed name or value**: an enum member, table, column, route path or permission as a literal where nothing checks it | the generated constant |
| 6 | **A deployment file a pack writes**: Compose, systemd, platform config, grants, a list of environment variables | the pack, from the `system.software` model |
| 7 | **Nothing uses it**: an added export, helper, metadata node or generator whose name occurs only where it is defined (search the whole tree) | delete it |

Where agents type it most, so look here first:

- **Twins.** The same shape on the server and in the client, often under a comment such as
  "mirrors X in ..." or "redeclared rather than imported". When the change edits both, or adds a
  field to one and forgets the other, flag it even though the copies are old: this change paid
  for them. A local type in a CLI, a job or a test client for a declared payload is the same.
- **Limits.** A schema or constant repeating a number the field declares (`max(200)`,
  `TITLE_MAX = 200`), and importers or tool inputs that check it again. Derive the schema from
  the generated insert schema or operation input, and take from it only the fields accepted.
- **Enum lists.** An array or union of members beside a generated enum type. A cast at the
  boundary (`as Repeat`, `as never`) is the sign: it switches off the check that would have
  caught the drift. "This file imports nothing" does not rule out a type-only import.
- **Refusal and reason codes** typed as strings where sibling files use the generated type.
- **Hand fetch hooks** for an operation or entity the client generator already covers.

## 4. Test each candidate

Keep a candidate only when every answer is yes:

1. **Is it new?** This change added it.
2. **Does the model own it?** The fact is declared, or belongs in a declaration, and the code
   goes wrong in silence when the declaration changes. A value the compiler checks against a
   generated type is already safe (signatures 11 and 13 in `drift-signatures.md`); so is a
   deliberate subset of an enum, or a rule stricter than the declared one.
3. **Can the installed version say it?** Prove it: name the construct as `meta types` prints it,
   and check the port is not listed as a gap in `calibration.md`.
4. **Does it pay?** The generator cost test in `metaobjects-audit`: the metadata and generator
   are smaller than the code, or more like it are coming, or silent drift is the risk. An
   existing generator with one more node nearly always passes; a new generator for one file
   does not.
5. **Is it unjustified?** Look for the reason before you flag: a comment at the site, the
   object's description, the generator list, the pull request text. An audited write, a
   security boundary, a hot path or a shape a third party owns are good reasons.

Rate what is left: **high** (you read both sides and the replacement is wired or one line from
wired), **medium** (the replacement needs new metadata you sketched). Drop anything lower.

## 5. The report

One block per flag, most certain first. Several sites with one cause are one flag.

````markdown
### 1. `src/orders/route.ts:41-58` — copy of a declared shape (high)
**By hand:** `interface OrderSummary` restates six fields of `acme::shop::Order`.
**Instead:** derive it from the generated type:
```ts
import type { Order } from "@/generated/Order.js";
export type OrderSummary = Pick<Order, "id" | "status" | "total">;
```
**Answer:** <!-- "fixed", or one sentence why not -->
````

End with exactly one line, also when it is zero:

`MetaObjects PR check: N flags to fix or answer.`

Each flag needs **fixed** or a one-sentence reason in the pull request. "Out of scope", "for
speed" and "later" are not reasons: the code is new in this change. A reason that will hold next
time belongs in a comment at the site, so the check stays silent there.

## Your project's own check, and the PR flow

`references/pr-flow.md` has a template for a second skill with the patterns only your project
has, and shows how to run both in any CI or review tool. Open it when you set the check up.
