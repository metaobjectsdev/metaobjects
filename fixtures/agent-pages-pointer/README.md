# agent-pages-pointer

The always-on agent file (`.metaobjects/AGENTS.md`) points at the pages the project's `gen`
writes for a coding agent (`agent/schema.md`, `agent/ui.md`, `agent/requirements.md`,
`AGENT-API.md`, `requirements.toon`) only when the project's last `gen` wrote one. Every port that scaffolds the
always-on file reads what was written from the committed `.metaobjects/.gen-state/.hashes/`
(one JSON file per package, keyed by project-relative path; a value is a hash or an object
carrying one), renders the section from the template the shipped manifest names
(`agentPagesTemplate`, from `agent-context/templates/agent-pages.md.mustache`), and inserts it
above the file's `## Rules` heading.

The pages are recognised by those default paths only (a path that is one, or ends in `/` plus
one). An `agent-docs` run with a custom `subDir` writes `llm/schema.md`, which the section does not
name: it gets no line, never a wrong one, and with no other agent page there is no section.
Knowing which generator wrote a path would need the hashes to record it, which they do not.

Each case is a project root. `expected-section.md` is the rendered section: empty when no page
is wired, which leaves the always-on file exactly as shipped.

- `no-hashes`: no `.hashes/` directory at all.
- `none`: hashes record generated code and per-object pages, but no agent page.
- `wired`: four agent pages over two hashes files in the two value shapes, plus a near miss
  (`schema.md.orig`) that is not one. Pages list in the fixed page order, then by path.

The reference is `server/typescript/packages/sdk/src/agent-context/agent-pages.ts`.
