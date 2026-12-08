### Kotlin: generate with `mvn metaobjects:generate`

1. **Config.** The `metaobjects-maven-plugin`'s `<generators>` in `pom.xml` is the generator
   list, one `<generator><classname>` each. Nothing is generated until it is listed. Which
   classes to list (the Exposed and Spring tier, requirement tests, API docs) is in the
   `metaobjects-codegen` skill's `references/kotlin.md`.
2. **Generate.** `mvn metaobjects:generate`. `mvn metaobjects:eject -Dnames=<name> -Dport=kotlin`
   copies a generator to change what it emits. A generated file you edit is refused on the next
   run, not merged, so never put your own code in a generated file.
