# A JSON column — the rest of the ladder

> Part of the `metaobjects-authoring` skill. The skill carries the ladder itself ("A JSON column"). Read this for a worked line per rung, the objections that are not reasons to take the bag, per-port coverage, `field.map` runtime support, and migrating a bag to a native array.

One line per rung, each with the writer's type it came from:

```json
{ "field.string": { "name": "relatedMemoryIds", "isArray": true } }                                // writer: list[str]
{ "field.double": { "name": "vectorScores", "isArray": true } }                                    // writer: list[float]
{ "field.object": { "name": "profile", "@objectRef": "InstructorProfile", "@storage": "jsonb" } }  // writer: a dataclass
{ "field.map":    { "name": "preferences", "@objectRef": "Preference" } }                          // writer: dict[str, Preference]
{ "field.map":    { "name": "sitePages", "@valueType": "string" } }                                // writer: Record<string, string>
{ "field.string": { "name": "rawResponse", "@dbColumnType": "jsonb" } }                            // writer: dict[str, Any], nothing pinned
```

Two things that read as reasons to take the bag, and are not:

- **"There is no value object for it."** Declaring one IS the work — an `object.value` carrying
  the members the writer's class has, a few lines beside the entity. `field.object` *requires*
  `@objectRef` precisely so a shape cannot be half-declared; the loader's pointer at
  `@dbColumnType: jsonb` on that error is for the genuinely open case, not the missing-VO case.
- **"A partial VO would strip unknown keys."** Only if the VO is partial — declare the keys the
  writer sends. A genuinely unbounded key set over a typed value is the `field.map` row, still
  not the bag.

**Port coverage, stated plainly.** The `isArray`, `object.value` and `field.map` rungs each emit a
typed handle: Java types a map `java.util.Map<String, V>`, C# a `Dictionary<string, V>` with its
EF jsonb storage mapping. The persistence and api-contract corpora round-trip the `isArray` and
`object.value` rungs, and the api-contract `jsonb` corpus round-trips a `field.map` of value
objects through the generated routes. Nested map values are validated on every write path. The
runtime `ObjectManager` reads and writes a map in TypeScript, Java and Python. A genuinely
dynamic key set with no known value type stays a bag.

**If a Java caller constructs the value object.** Kotlin's default arguments are a compiler
feature, not a bytecode one, so the generated Kotlin entities and value objects also emit a
nested `Builder` and a `@JvmStatic builder()` (`Money.builder().currency("USD").build()`), and the
Java port's own generated records (an entity's `<Name>Dto`, a value object, a prompt payload) get
a builder too. Its `build()` passes nulls through, because `@NotNull` on a record component is
enforced at validation. `object.projection` gets no builder by default: it is derived and
read-only. In Kotlin, `<emitProjectionBuilder>true</emitProjectionBuilder>` on the entity generator
adds one. In Java, `<emitToBuilder>true</emitToBuilder>` on the value-object generator adds
`toBuilder()`, which copies a record so some values can be changed.

Every rung but the first keeps the column jsonb, so moving a column up the ladder is a
codegen/contract change rather than a migration; read the emitted DDL before promising that.

**The first rung IS a migration.** jsonb → a native array is a lossy type change to
`meta migrate`, so it is refused until you pass `--allow type-change`. The emitted migration
converts the rows in place: a `USING` clause unpacks each jsonb array, keeps element order, maps a
JSON `null` to NULL, and FAILS on a row that is not an array rather than nulling it. The WRITER
changes in the same deploy: a writer that sent
`json.dumps(xs)` or a JSON-encoded string must now send the list itself.
