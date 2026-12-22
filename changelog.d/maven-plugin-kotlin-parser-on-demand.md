- **Maven plugin: the Kotlin parser is downloaded only when there is Kotlin to check.** Since the
  `ERR_GEN_SYNTAX` check arrived, `metaobjects-maven-plugin` pulled in the Kotlin compiler (61 MB)
  for every project, Java-only ones included. The check still runs by default, but the parser,
  `org.jetbrains.kotlin:kotlin-compiler-embeddable:1.9.24`, is now fetched through Maven the first
  time `generate` or `verify` has a `.kt` file to check, using your `settings.xml`, mirrors and local
  repository. A first install of the plugin goes from about 73 MB to about 10 MB.
  `metaobjects-metadata` also no longer depends on `xercesImpl`, `xml-apis` or
  `commons-collections4`, and the plugin no longer depends on `metaobjects-omdb`: none was used.

  Upgrading: a Kotlin project whose build runs offline must have the parser in its local repository
  first (`mvn dependency:get -Dartifact=org.jetbrains.kotlin:kotlin-compiler-embeddable:1.9.24`);
  without it the goal fails and names the artifact. An application that used Xerces, `xml-apis` or
  Commons Collections 4 only because `metaobjects-metadata` brought it in must declare it itself.
