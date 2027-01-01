- **python: `metaobjects init` writes the agent-context files too, the way `meta init` does.**
  A new Python project got no root `AGENTS.md`/`CLAUDE.md` and no skills, so an AI assistant
  starting the project knew nothing of MetaObjects until its user found and ran
  `metaobjects agent-docs`. Init now calls that same command's `run_agent_docs` for the Python
  stack, or the stack an earlier run recorded: the always-on `.metaobjects/AGENTS.md`, the `metaobjects-*` skills, and the root
  `AGENTS.md` / `CLAUDE.md` carrying the `@.metaobjects/AGENTS.md` import — a root file that
  already exists keeps its words and gains the import once, never doubled. `--no-wire-root`,
  the switch `meta init` and `metaobjects agent-docs` carry, skips the root wiring.