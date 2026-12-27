# End-of-turn check for Claude Code

A coding agent can change the model and forget to run `gen`, or edit a generated file by hand.
CI catches both, but only after the agent has finished. This check catches them while the agent
is still there to repair them: each time Claude Code finishes, it runs your project's own
`verify --codegen`.

It is **off** until you switch it on, and it works in every port. It covers Claude Code only.
Keep `verify` in CI as well: this check helps the agent, it does not guard what ships.

## Switch it on

Run your port's `agent-docs` command in the project folder:

| Port | Command |
|---|---|
| TypeScript | `npx meta agent-docs --end-of-turn-check on` |
| C# | `dotnet meta agent-docs --end-of-turn-check on` |
| Java, Kotlin | `mvn metaobjects:agent-docs -Dmetaobjects.endOfTurnCheck=on` |
| Python | `metaobjects agent-docs --end-of-turn-check on` |
| Rust | `cargo meta agent-docs --end-of-turn-check on` |

`off` in place of `on` switches it off again. Without the option, `agent-docs` leaves the choice
as it is.

`on` adds one `Stop` hook to `.claude/settings.json`. That file is normally committed, so the
check is then on for everyone who works on the project with Claude Code. `off` removes that hook
and nothing else. Other settings and hooks stay as they are, and running either one twice changes
nothing. If the file is not valid JSON, or its hooks have a shape the command does not know, the
command leaves it alone, prints the entry to add by hand and exits 1.

You may change the command in the hook, for example to put a path in front of it. `on` leaves a
hook that already runs the check as you wrote it.

Start Claude Code in the folder that holds this `.claude/settings.json`. Claude Code reads
project settings from the folder it was started in, so a session started higher up does not run
the check.

Java projects need the Maven plugin: an Ant, Gradle or plain-jar build has no `verify` to run, so
switching the check on without a `pom.xml` is refused. In a multi-module build, switch it on in the
root folder. The root `pom.xml` must name the plugin; under `<pluginManagement>` is enough. The
check then covers every module that configures it.

## What it does

Each time the agent finishes:

- **Nothing changed** since the last clean check: it says nothing and does not run `verify`. It
  compares the model files, the generated files and the settings.
- **Clean:** it says nothing.
- **The model or the generated code is wrong:** it hands the failure back to the agent, once. The
  agent sees which files are wrong and is told to undo a hand edit, change the model and run
  `gen`. A model that does not load, or that a generator refuses, is handed back too, with that message.
- **The same failure again:** it lets the agent finish and tells you in one line. It also stops
  after three different failures in a row in one session. When two sessions share a folder, a
  session that is already continuing after a Stop hook, and finds the other one was handed a
  failure since, is let finish with the same line. The agent is never held in a loop.
- **It could not check** (the tool is missing, the project does not build, or `verify` crashed
  or took too long): it tells you in one line and lets the agent finish.
- **The first failure after a MetaObjects upgrade** goes to you, not to the agent. A new version
  can change what every generated file should hold, and the agent did not cause that.

It never changes your files. It keeps what it last saw in `.metaobjects/.gen-state/`, which is
git-ignored.

### Hand edits

The check gives the answer `verify --codegen` gives. In TypeScript that depends on
`verify.handEdits` in `.metaobjects/config.json`: with `"fail"`, which `meta init` writes, a hand
edit is handed back; with `"notice"`, or no setting, it is not. A `*.names.ts` file fails on a hand
edit whatever the setting. In every other port any hand edit fails. The rule is in
[Hand edits and the hash manifest](own-your-codegen.md#hand-edits-and-the-hash-manifest-every-port).

The TypeScript `requirement-tests` stubs are meant to be filled in, and `verify` counts a filled
stub as a hand edit. A project that uses that generator needs `"notice"`.

## What it costs

Measured on a small project (one or two entities) on a busy developer machine:

| Port | Nothing changed | Model or generated code changed |
|---|---|---|
| TypeScript | 0.5 to 1 s | 1 to 2 s |
| C# | about 0.2 s | 3 to 6 s |
| Java, Kotlin | about 2 s | 2 to 4 s |
| Python | about 0.5 s | about 1 s |
| Rust | under 0.1 s | under 0.1 s |

C# takes longer because it builds your generator project, and Java and Kotlin because Maven starts
each time. The time grows with the model: about 11 s in TypeScript for a model of nearly 500
objects, when something changed. No port was slow on a small project, but on a large model you will
notice the wait after a change.

The hook stops a check that runs for more than five minutes.

## The exit code it uses

`verify --codegen` exits 1 both when the code is wrong and when it could not check. The
`--detailed-exitcode` option separates the two: 0 is clean, 3 means the model or the generated
code is wrong, and 1 or 2 means the check could not run. A model that loads and that a
generator refuses, such as two entities written to one file, is 3; a missing setting or a
generator that crashes is 1 or 2. You can use it in your own scripts.
Without the option nothing changes. Maven has no exit code to choose: any failed goal exits 1.

## Verified by

[`fixtures/agent-check-conformance/`](../../fixtures/agent-check-conformance/README.md) holds the
settings edits and the decisions, and every port runs all of them. Each port also has a test that
runs the check on a project with a hand edit, out-of-date code and a model that does not load.
