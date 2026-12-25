- **Agent context: the security guidance reads from the shared capability list.** The
  `handwritten-authorization-check` guidance that `metaobjects-audit` gained in 1.3.5 is now backed by
  security rows in `agent-context/shared/capabilities.yaml`, so `.metaobjects/conformance-review.md`
  picks them up from the same single source. The guidance-integrity check runs in the
  `skills share one source` gate (`build-agent-context-shared.ts --check`). No metadata vocabulary
  changes.
