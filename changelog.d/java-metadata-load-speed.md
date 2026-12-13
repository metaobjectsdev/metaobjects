- **Java: metadata loads in less than half the CPU time.** Adding a node compiled the name pattern
  and parsed every placement rule again, looked its constructor up by trial, and copied the parent's
  child list for each search. Each of those is now done once or not at all. Median CPU to load the
  conformance model went from 25 ms to 10 ms, and for 16 copies of it from 644 ms to 263 ms, with 71%
  less memory allocated. The loaded model, its order, what inherits and every refusal are unchanged.
  Kotlin loads through the same code.
