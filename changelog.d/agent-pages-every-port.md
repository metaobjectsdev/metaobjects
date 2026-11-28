- **The agent pages in every port, from the docs view.** `requirements.toon`,
  `agent/requirements.md` and the model-only `agent/schema.md` are now written by C#, Java,
  Kotlin, Python, Rust and TypeScript alike: each port's `requirements` and `agent-docs`
  generators build the page data from its own docs view and render the shared
  `templates/requirements/` and `templates/agent/` Mustache pages, byte for byte what
  `fixtures/docs-page-conformance/` pins. A TypeScript project with no dialect now gets the
  model-only `agent/schema.md` too (it used to get no schema page); with a dialect it keeps the
  physical page. `agent/schema.md` documents the project's own storage in every port: a
  dependency's object that `scope.include` does not name is left out of its tables, views,
  relationships and enums (Rust loads no dependency, and leaves out a reference node). The
  TypeScript physical page used to list an imported table too. `agent/ui.md` stays
  TypeScript's. Rust has no requirement ledger of its own yet, so its pages list every
  requirement the view carries, an uninherited import's included.

  The docs view gains a `storage` section (`docs/features/docs-view.md`): every table and view
  the model stores into, its columns (names from the port's naming helpers, each linked to its
  field), keys and foreign keys. The physical facts (SQL types, defaults, indexes, checks,
  constraint names and actions) are `null` outside a TypeScript run with a dialect, which fills
  them. `explorer.json` carries the new key in every port.

  **Retired: the human `requirements.md` page.** The `requirements` generator writes only
  `requirements.toon`; people read the ledger in the explorer (`docs-site`), and agents read it
  embedded in `agent/requirements.md`. Upgrading: the next `gen` no longer writes
  `requirements.md`; delete the committed copy (and its `.hashes/` entry goes with the run).

  **The always-on agent file points at the agent pages, only when they exist.** `meta init`
  (and `--refresh-docs`) and every port's `agent-docs` command (`meta`, `metaobjects`,
  `dotnet meta`, `mvn metaobjects:`, `cargo meta`) now add a "Pages
  generated for this project" section to `.metaobjects/AGENTS.md`, naming each agent page the
  project's last `gen` wrote (read from the committed `.metaobjects/.gen-state/.hashes/`) and
  when to read it. A project that wires none of them gets the file unchanged. Refresh the agent
  files after wiring `agent-docs`, `api-docs` or `requirements` for the first time.
