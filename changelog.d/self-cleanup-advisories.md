- **TypeScript: projects can clean up after themselves.** `generatorsOff` in
  `metaobjects.config.ts` turns a whole generator category off and back on: the entry stays in
  `generators` but writes nothing, a full `meta gen` removes the files it wrote before, and
  removing the name writes every file again (`meta gen --list` marks it `OFF (generatorsOff)`).
  `meta verify` names three clean-ups, each with the exact change: a category nothing outside
  generated code and tests imports (`unconsumed-generator`), an owned generator copy identical to
  the shipped one (`stock-generator-copy`), and a string literal that retypes a generated name in a
  file that does not import it (`retyped-generated-name`). `meta verify --write-advisory-baseline`
  records today's advisory findings in `.metaobjects/advisory-baseline.json`, and `--new-only`
  lists only findings beyond it; an `antiPatternIgnore` entry `{ rule?, construct?, path?, reason }`
  declines matching findings, and one with no reason declines nothing. The generated
  `.metaobjects/conformance-check.sh` now runs `npx meta verify --new-only`, and
  `conformance-review.md` gains review rules for the patterns agents skip (retyped names,
  unconsumed generators, stock copies, hash-file churn, empty gates, copied skills). The codegen,
  verify and audit skills say how to turn a category off and on and what each finding asks.
