- **java/kotlin: local `mvn install` writes to a checkout-private Maven repository.**
  `server/java/.mvn/maven.config` now points `maven.repo.local` at `server/java/.m2/repository`
  (git-ignored) and keeps `~/.m2/repository` as a read-only `maven.repo.local.tail`, so hand-run
  `mvn install` builds cannot overwrite published `com.metaobjects:*` artifacts in the shared
  Maven folder while explicit `-Dmaven.repo.local=` and `MAVEN_ARGS` overrides still take
  precedence.
