- **Java codegen: checking that generated Java parses no longer searches the classpath for every
  file.** Each generated `.java` file is parsed before it is written, and each parse looked through
  the build's whole classpath for compiler plugins it never used. The check now parses every file
  with one file manager that has no plugin path. The figure is library CPU: the six Spring generators
  writing the 257 files of the conformance model in one warm JVM with a 64-entry classpath, median CPU
  went from 1008 ms to 96 ms. It is not a whole `mvn metaobjects:generate`: Maven start, process start
  and model loading are not included. Six whole runs on each side, in a small project, showed no clear
  difference. The generated files are byte-identical, and a file that does not parse is still
  refused with `ERR_GEN_SYNTAX` and the same line, column and message.
