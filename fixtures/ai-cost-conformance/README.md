# AI LLM-call cost conformance corpus

Shared test cases proving that `LlmCallBase`'s `costMicros` (integer USD millionths) and
`costMinor` (integer USD cents) stay consistent across every language that ships an LLM call
recorder (TypeScript, Python, Java).

Rules:
- When only `costMicros` is supplied, `costMinor` is derived by integer half-away-from-zero
  rounding to the nearest cent: `sign(m) * ((|m| + 5000) / 10000)`.
- When only `costMinor` is supplied (legacy caller), `costMinor` is kept as given and `costMicros`
  is `null`.
- When neither is supplied, both are `null`.
- When both are supplied and agree with the rounding rule, both are stored.
- When both are supplied and disagree, the recorder refuses with an error so the two columns can
  never diverge.
