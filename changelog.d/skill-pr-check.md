- **agent context: a `metaobjects-pr-check` skill for the pull-request step.** `meta init` now
  installs a seventh skill, for every server language. It reads only the lines a branch adds and the
  project's metadata, and flags new code typed by hand that MetaObjects could have generated: a copy
  of a declared shape, plain CRUD, a request check the model has, a status write, typed names and
  enum values, a deployment file a pack writes, and code nothing uses. Each flag shows the generator
  or metadata to use instead and must be fixed or answered in the pull request. It is advisory and
  never fails a build. `references/pr-flow.md` shows how to run it in any CI or review tool and has a
  template for a project's own second check. The authoring and codegen skills now point to it. An
  existing project gets it when it runs its port's `agent-docs` command again.
