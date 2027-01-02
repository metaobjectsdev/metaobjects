- **render (Python and TypeScript): Jinja engine globals cannot be printed when absent from the
  payload.** Printing `{{ range }}`, `{{ dict }}`, `{{ lipsum }}`, `{{ cycler }}`, `{{ joiner }}`,
  or `{{ namespace }}` (or passing them through `safe`/`escape`/`e`/`forceescape` or aliasing them
  with `set`) when the payload has no field of that name now raises
  `render verify failed: ERR_VAR_NOT_ON_PAYLOAD` in both `metaobjects.render` (jinja2) and
  `@metaobjectsdev/render` (nunjucks), instead of printing Python class/function reprs or
  JavaScript function source. Payload fields sharing those names still print their data, and
  calling those names as functions (`range(...)`, `cycler(...)`, `joiner(...)`, and Python's
  `dict(...)`, `namespace(...)`, `lipsum(...)`) continues to work. Gated by the new shared
  `jinja-render-error-engine-global-*`, `jinja-render-engine-global-is-a-field`, and
  `jinja-render-engine-global-calls` fixtures in `fixtures/jinja-render-conformance/` (alongside
  `render-falsy-shadows-parent` in `fixtures/render-conformance/` and
  `jinja-render-error-missing-subscript` in `fixtures/jinja-render-conformance/`).
