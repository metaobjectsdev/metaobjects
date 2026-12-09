- **The skills' capability list is checked against MetaObjects' own requirements ledger.** Every
  row of `agent-context/shared/capabilities.yaml` now names the ledger nodes it covers
  (`requirements:`). The shared build's `--check` fails when a row names no node or an unknown one,
  when a row that reaches a port links a retired promise, or when a live L3/L4 promise is covered
  by no row and is not listed under `uncoveredRequirements` with a reason. A row covering a planned
  or partial promise has that status written into every skill block it appears in, and the claim
  lint flags hand-written skill text that states a port status for such a capability without
  saying so. The ledger now marks the reporting vocabulary (`object.report`, `dimension.*`,
  `measure.*`, `segment.filter`) live, as shipped since 1.1.0 and 1.3.0. A new report,
  `bun scripts/requirement-harness-coverage.ts`, shows per live promise and port whether its
  requirement-harness slot is filled or skipped; it is not a gate.
