- **all ports: an opt-in end-of-turn check for Claude Code, and a new note on generated files.**
  `agent-docs --end-of-turn-check on` (Maven: `-Dmetaobjects.endOfTurnCheck=on`) adds a `Stop` hook
  to `.claude/settings.json`. Each time the agent finishes, the port's own `verify --codegen` runs if
  the model or a generated file changed since the last clean check, and a failure is handed back to
  the agent once. It is off by default, says nothing when clean, and steps aside with one line when
  it cannot check. `verify --codegen --detailed-exitcode` is new (not in Maven) and exits 3 when the model or the
  generated code is wrong (a model that a generator refuses included), against 1 or 2 when the check could not run; without it exit codes are
  unchanged. Every port runs `fixtures/agent-check-conformance/`.

  The note at the top of a generated file now says to change the model and run `gen`, and what
  happens to a hand edit in that language: TypeScript merges it and `meta verify --codegen`
  reports it, failing only when `verify.handEdits` is `fail`; the other ports do not merge it and their `verify`
  fails on it. Generated-output change — regenerate to pick it up; three-way merge preserves hand
  edits.

  Upgrading: `verify --codegen` fails on every generated file until you run `gen` once and commit
  the result, and says that only the note is out of date where that is all that changed. A file you
  edited by hand still merges in TypeScript, on a fresh clone too, and is still refused by name in
  the other ports.
