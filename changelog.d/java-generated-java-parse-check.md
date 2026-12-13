- **Java codegen: checking that generated Java parses no longer searches the classpath for every
  file.** Each generated `.java` file is parsed before it is written, and each parse looked through
  the build's whole classpath for compiler plugins it never used. The check now parses every file
  with one file manager that has no plugin path. Generating the 257 Spring files of the conformance
  model with a 64-entry classpath, median CPU went from 1008 ms to 96 ms. The generated files are
  byte-identical, and a file that does not parse is still refused with `ERR_GEN_SYNTAX` and the same
  line, column and message.
