- **Java: metadata loads in less than half the library CPU time.** The figures are whole loader calls
  in one warm JVM. Adding a node compiled the name
  pattern and parsed every placement rule again, looked its constructor up by trial, and copied the
  parent's child list for each search. Each of those is now done once or not at all. Median CPU of a
  whole loader call went from 25 ms to 10 ms for the conformance model, and from 644
  ms to 263 ms for 16 copies of it, with 71% less memory allocated. Process, Maven and JVM start are
  not included, so a whole command gains less. The loaded model, its order, what inherits and every
  refusal are unchanged. Kotlin loads through the same code.
