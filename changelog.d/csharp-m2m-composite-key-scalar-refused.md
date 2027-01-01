- **csharp: the runtime many-to-many resolver refuses one value for a key of several columns.**
  `M2MResolver.RelateAsync` addressed the source record by its first key column alone, so a caller
  that handed it a single value for a composite key was answered with every row sharing that column
  — other records' rows — rather than an error. It now throws `InvalidOperationException` naming the
  key columns and asking for the whole key as a dictionary of field to value. A key of one column is
  unchanged, and a dictionary of the whole key resolves exactly as before.