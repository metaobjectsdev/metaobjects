- **Java: XML replies and SQLite timestamps are read with less work.** Reading an XML reply compiled
  the pattern for each tag again at each lookup; replies now share the compiled patterns, at most
  256 of each kind. The XML figure is library CPU: summed over the 20 XML reply conformance cases,
  median CPU of whole reply-extract calls in one warm JVM went from 0.092 ms to 0.044 ms, with the same
  values and the same report. `SQLiteDriver` likewise compiles its two timestamp patterns once. The
  SQLite figure is the timestamp parse alone, not a query: CPU to parse one timestamp went from 640 ns
  to 491 ns. Kotlin reads replies
  through the same code.
