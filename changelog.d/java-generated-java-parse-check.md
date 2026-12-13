- **Java codegen: checking that generated Java parses no longer searches the JVM's class path for
every file.** Each generated `.java` file is parsed before it is written, and each parse looked
through the JVM's own class path for compiler plugins it never used. The check now parses every
file with one file manager that has no plugin path. The gain depends on how the generators are
run. The figures are library CPU for the six Spring generators writing the 257 files of the
conformance model in one warm JVM. In a program with all 64 entries on its class path, median CPU
went from 1008 ms to 96 ms. Maven's JVM has only its launcher there, so little was searched: set up
that way, the same call took 123 to 165 ms before and 101 to 121 ms after, and whole
`mvn metaobjects:generate` runs showed no clear difference. The generated files are byte-identical,
and a file that does not parse is still refused with `ERR_GEN_SYNTAX` and the same line, column and
message.
