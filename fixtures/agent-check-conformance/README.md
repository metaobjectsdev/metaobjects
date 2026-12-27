# agent-check conformance

The end-of-turn check for Claude Code: a project switches it on with
`agent-docs --end-of-turn-check on`, and from then on the tool's own codegen verify runs as the
agent finishes, if the model or a generated file changed since the last clean check. A failure
is handed back to the agent once. Every port runs these cases against its own two functions.

## `settings.json`: the switch

`editSettings(before, to, command, marker)` edits the text of `.claude/settings.json`.

- `before` is the file's text, or `null` when there is no file. `to` is `on` or `off`.
  `agent-docs` without the flag never opens this file.
- An entry under `hooks.Stop` is ours when its `command` contains `marker`. Each port has a
  marker of its own, so a repository with two languages can hold two entries. `on` leaves an
  entry that is there as it is: a person may have changed the command to one that finds the tool
  on their machine.
- `expect` is `unchanged` (write nothing), `refused` (invalid JSON or an unknown shape: leave
  the file alone and print what to do by hand), or the exact text to write: two-space JSON, keys
  in the order they were in, no escaping of non-ASCII or HTML characters, one newline at the end.

## `decisions.json`: what to say

`needsCheck(state, now)` and `decide(state, now, verdict, commands)`.

- `state` is what the last check left in `.metaobjects/.gen-state/agent-check-<port>.json`.
- `now` is the session, a fingerprint of the model, the settings and the generated files, the
  tool's version, and `stopHookActive`, the Stop event's `stop_hook_active` (false when absent).
- `verdict` is `null` when the check must not run at all, and then `expect` is `null` too.
  `wrong` means the model or the generated code is wrong, a model that does not
  load, and one that a generator refuses, included.
  `could-not-check` means the check itself could not run.
- `expect.state` is the state to keep. `expect.output` is the one JSON object the hook prints,
  or `null` to print nothing.
- A failure is remembered as the lower-case hex SHA-256 of its UTF-8 text.

The texts are the same in every port; only the two commands in them differ.
