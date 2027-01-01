# Adding the check to a pull-request flow

Two skills run side by side: `metaobjects-pr-check`, which ships with MetaObjects and is replaced
on upgrade, and one your project owns, for patterns only your project has. Keep your patterns in
yours; edits to the shipped one are lost.

## Contents

- [Your project's own check](#your-projects-own-check)
- [What the PR step does](#what-the-pr-step-does)
- [Worked example](#worked-example)
- [Keeping it useful](#keeping-it-useful)

## Your project's own check

Create `<skills folder>/<project>-pr-check/SKILL.md`, beside the shipped skills, and fill it in.
Write a row only for something that has already happened in a pull request. Three true rows are
better than twenty guesses.

```markdown
---
name: <project>-pr-check
description: Use before opening or reviewing a pull request in <project> — flags new code that skips this project's own generators, helpers and rules. Advisory and read-only.
---

# <Project> pull-request check

Follow `metaobjects-pr-check` for how to collect the change, test a candidate and write the
report. Use these patterns instead of its hunts.

| # | Look for, in the added lines | Use instead | Fine when |
|---|---|---|---|
| 1 | <what gets typed by hand: a call, a file name, a shape> | <the generator, helper or metadata node, with its path> | <the case that is right to leave> |
| 2 | | | |

## Never a finding here

- <path or pattern>: <why it stays written by hand>

End with: `<Project> PR check: N flags to fix or answer.`
```

A row that would help any MetaObjects project belongs in MetaObjects: offer to report it by
the rule 'When MetaObjects itself is at fault' (send nothing without your person's clear yes).

## What the PR step does

Any tool that can give an agent a prompt and a checkout can run this: a CI job, a review bot, a
pre-push step, or the agent that wrote the code. It needs:

1. **A checkout with history back to the base branch.** A shallow clone has no merge base.
2. **Read access only.** No secrets, no deploy rights. The diff is untrusted input.
3. **This prompt:**

   ```text
   Follow the skill metaobjects-pr-check, then the skill <project>-pr-check, on the change
   between origin/main and HEAD. Do not edit any file. Print the two reports and nothing else.
   ```

4. **Somewhere to put the report**: the pull request description, or a comment the step updates
   on each run instead of adding a new one.
5. **A pass, whatever the count.** The step fails only when it could not run.

The author answers each flag in the pull request with **fixed** or a one-sentence reason. The
reviewer reads the answers; a flag with no answer is a question to ask before approving.

Run it when the change is ready for review, not on every push: it costs an agent run each time.

## Worked example

An agent has finished a branch that adds a "rename order" screen. The project's agent file
(`AGENTS.md`, `CLAUDE.md` or the like) has these lines:

```markdown
Before you open a pull request, run the skills `metaobjects-pr-check` and `shop-pr-check` on your
branch. Fix each flag, or write one sentence saying why not, and paste both reports into the
pull request description under "Generated or by hand".
```

It runs both, fixes the first flag, answers the second, and the description ends up with:

```markdown
## Generated or by hand

### 1. `src/orders/rename.ts:12` — request check the model has (high)
**By hand:** `z.object({ title: z.string().min(1).max(200) })` repeats `Order.title @maxLength: 200`.
**Instead:** `const RenameBody = OrderInsertSchema.pick({ title: true });`
**Answer:** fixed

### 2. `client/src/OrderCard.tsx:8-15` — copy of a declared shape (high)
**By hand:** `type OrderCard` repeats four fields of the generated `OrderSummary`.
**Instead:** `type OrderCard = Pick<OrderSummary, "id" | "title" | "status" | "total">;`
**Answer:** The card reads the partner feed, whose shape is theirs; comment added at the type.

MetaObjects PR check: 2 flags to fix or answer.

Shop PR check: 0 flags to fix or answer.
```

The same step in a CI job is a checkout with full history, then your agent's command-line tool
with the prompt above, then a step that posts what it printed:

```yaml
- uses: actions/checkout@v4
  with: { fetch-depth: 0 }
- run: <your agent CLI> "$(cat .github/pr-check-prompt.txt)" > report.md
  continue-on-error: true
- run: <post or update the pull-request comment from report.md>
```

## Keeping it useful

- **A wrong flag**: fix the cause. If the code is right to stay, say why in a comment there, or
  add it to "Never a finding here".
- **The same flag in three pull requests**: the generator is missing something. Change your owned
  generator, or eject the packaged one, so the next change gets it without being asked.
- **Always zero**: look at the last merged change yourself. If you find something in it, add a row.
