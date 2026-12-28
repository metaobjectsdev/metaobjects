# `metaobjects-codegen-spring` — known gaps

This document tracks deliberate Day-1 deferrals in the Spring codegen target.

## Single-field primary keys only (composite keys are not fully routed)

**Status:** composite keys deferred; the key type is derived.

The by-id surface (the controller's get, update and delete, the M:N traversal, the TPH
routes, and the repository's `findById`, `update`, `delete` and finders) takes the key's own
Java type from the single field of `identity.primary`: `field.uuid` is `java.util.UUID`,
`field.string` is `String`, `field.int` is `Integer`, `field.long` is `Long` (the `BaseEntity`
convention, output unchanged). An `@generation: assigned` key is a create-required field on
the DTO. The cross-port `api-contract-conformance/key-types/` corpus gates a uuid, a string
and an int key.

A composite primary key has no URL grammar in the cross-port contract
(`/api/<entity>/{idA}_{idB}` or similar), so entities and projections with a composite key
mount only collection routes (`GET` list and, for writable entities, `POST` create) and omit
`/{id}` item routes, single-id M:N traversal routes, and single-id repository methods
(`findById` / `update` / `patch` / `delete`). Generation emits no warning; the generated
controller and repository carry a Javadoc note pointing to multi-column lookup instead.

## DTO equals `<Entity>` (no separate `<Entity>Insert` / `<Entity>Update`)

**Status:** intentional Day-1 simplification.

The generated controller uses a single `<Entity>Dto` record for both
request and response bodies (and for `POST`, `PATCH`, and `PUT`). This
differs from the TS reference implementation, which emits separate
`<Entity>Insert` and `<Entity>Update` shapes (Update is partial). The
cross-port contract's wire shape is the same in either direction (no
envelope on single-row responses; the body is the row), so the
single-record approach interoperates correctly with the TS client.

**Why deferred:** Java records are not naturally partial — every field
is required at construction. A real `<Entity>Update` partial record
needs either `Optional<T>` arms (verbose) or a builder + nullable
representation, neither of which is a one-liner. A follow-up can add
these once the partial-update story is settled cross-port.

**Write-through interaction (FR-024 §7, #214).** A write-through entity
read-view carries DERIVED (`origin.*`) fields on its read shape. The
`<Entity>Patch` (update input) EXCLUDES all derived fields
(`SpringGeneratorSupport.minusPk` drops `field.isDerived()`), the read `<Entity>Dto`
carries them, and — because Java shares one `<Entity>Dto` for read AND create —
a derived field on a write-through entity carries NO client-validation constraints
(`validationAnnotations` early-returns for it, like an `@autoSet` field), so a `POST`-create
that omits the view-computed field is not wrongly `400`'d. The single residual facet:
that same shared-DTO decision means a guaranteed-non-null `origin.aggregate @agg:any|all|collect`
field loses its read-side `@NotNull` (its value is still returned, just annotated nullable) —
a projection keeps it (read-only, no create path). Restoring the read-side non-null annotation
without re-breaking create needs the derived-free `<Entity>Insert` split folded in above.

## Output parser is throw-only (no try-style variant)

**Status:** by design, per ADR-0010 §3.

`SpringOutputParserGenerator` emits a single `parse(String text)` method
that throws `JsonProcessingException` on bad input — matching Jackson's
convention. Consumers wrap with their own try/catch when they need
explicit error handling (Spring's `@ControllerAdvice` chain is the
idiomatic place).

This differs from the TS port (dual API matching Zod/AI SDK), C#
(`Parse`/`TryParse` matching BCL), and Kotlin (`parse`/`safeParse`
Result-style). Python and Java are the two throw-only ports because
their host-language convention is throw-only at the JSON-parse boundary.

**Why this is here**: documenting the divergence so it's not mistaken
for a missing feature.

## Generated parser requires Jackson on the runtime classpath

**Status:** consumer-wiring contract.

The generated `<TemplateShortName>Parser` imports
`com.fasterxml.jackson.databind.ObjectMapper` and
`com.fasterxml.jackson.core.JsonProcessingException`. Consumers must
have Jackson available at runtime. Spring Boot's
`spring-boot-starter-web` brings Jackson automatically as a transitive
dependency, so the typical Spring consumer needs no explicit setup.

Non-Spring-Boot consumers (or those who exclude Jackson from
`spring-boot-starter-web` via `<exclusions>`) must add
`com.fasterxml.jackson.core:jackson-databind` explicitly.

## FR-010 tolerant `extractLenient()` — one metadata-driven path

For every RESPONDING `template.prompt` (one that declares `@responseRef`, ADR-0052),
`SpringOutputParserGenerator` emits a never-throwing, typed
`extractLenient(MetaDataLoader, String[, ExtractOptions])` returning
`ExtractionResult<<Vo>>`, where `<Vo>` is the `@responseRef` value object's own record
(ADR-0056). It resolves the value object's `MetaObject` by its baked `PAYLOAD_FQN` from the
supplied loader and delegates to `com.metaobjects.object.extract.MetaObjectExtractor` (module
`metaobjects-om`), which assembles the full object graph — nested objects, arrays-of-objects,
enum coercion, generalized `@default` — reflection-free via the Phase A object model, reading
the live metadata directly. The assembled `ValueObject` graph (a `Map<String,Object>`) is then
mapped into the value objects' records by generated `from<Vo>(Map)` helpers.

The earlier self-contained `extractLenient(String)` overload, driven by a codegen-baked
`ExtractSchema` snapshot, is gone: it could not populate nested objects, and a baked snapshot
is a second copy of the metadata that drifts.

**Runtime classpath.** `com.metaobjects:metaobjects-om` (which transitively brings `render` +
`metadata`), plus Jackson for the strict `parse`. This is the codegen-wrapping-runtime precedent
(a generated DAO depending on OMDB).

**Not extracted:** a `field.map` component stays `null` in the lenient result (the extract
engine does not assemble keyed maps).

## FR-035 partial PATCH — present-value validation (RESOLVED by FR-036)

The generated `PATCH`/`PUT` handler binds a raw `JsonNode` and builds an
`<Entity>Patch` (presence-tracked) — this is what gives it the FR-035 tristate
(absent ≠ explicit null). **FR-036 wired present-value constraint validation on
top of it:** the handler injects a `jakarta.validation.Validator` and runs
`validateValue(<Entity>Dto.class, field, value)` on each PRESENT value (per-field,
never the whole bean — so an absent `@required` field is not a false 400) →
HTTP 400 `{"error":"validation", "issues": [...]}`, every violation listed through the
`ValidationIssues` runtime helper (since 1.3.0). This holds on both the vanilla and (FR-036
Program B) the TPH per-subtype update paths. (The prior note here — and the claim
that "TS/Python DO validate on PATCH" — was wrong: before FR-036 only TS's vanilla
path validated present values; the TPH path validated on no port. All ports now do.)

## Value-object jsonb columns are PATCHable (Program D — SHIPPED)

A `field.object` value-object column mapped to a jsonb column (single or
`@isArray`) is now bound → validated → written on `PATCH` and `POST`, cross-port
(TS / Python / Java / Kotlin / C#), gated by
`fixtures/api-contract-conformance/jsonb/scenarios/jsonb-value-object-patch.yaml`
in both lanes. `SpringGeneratorSupport.settableFields` includes `ObjectField`; a new
`SpringValueObjectGenerator` emits the VO records the DTO/Patch bind. Nested VO
constraints validate in full (spec §0: `validateValue` does NOT cascade `@Valid`,
so the controller adds an explicit `validator.validate(voElement)` per present
element). FR-035 tristate holds for VO columns (absent → untouched; present-null
clears a nullable column / 400s a `@required` one; present-`[]` writes an empty
array, distinct from present-null → SQL NULL).

**`field.map` (dict-of-VO) now ships** on the DTO / `<Entity>Patch` / controller / value-object
walk: the component types as `Map<String, V>`, `@Valid` cascades into the map's values on POST,
and PATCH validates each value explicitly — vanilla handler; the TPH carve-out is below.
That entry used to say a persistence-conformance roundtrip column was needed first; the
CODEGEN rung did not in fact depend on it, and the gate
it named is still open and still the right one — for the RUNTIME tier, not this one. OMDB reads and
writes a `field.map @objectRef` as a jsonb column of value objects (each value follows the
decimal rule); the TPH carve-out below still applies. See `docs/features/field-types.md`.

**Still staged out** (tracked follow-ups): the Kotlin `field.string @dbColumnType=jsonb`
open-bag PATCH (needs a kotlinx `parseToJsonElement` bridge).
TPH entities with VO columns also remain out of scope (the TPH union skips
`ObjectField`). A `field.map` is the one nested-value shape that DOES reach the TPH
artifacts — the TPH settable set is `scalarFields` MINUS pk/discriminator/auto-set, and
`scalarFields` skips only `ObjectField` — but the TPH write paths validate per field via
`validateValue`, which does not cascade, so a map's values are accepted UNVALIDATED on TPH
create/PATCH (the `@Valid` on the `<Sub>Dto` component is decorative there). Before the
`MapField` type-mapper arm, a map-bearing TPH entity failed generation outright, so this
shape is newly reachable and untested by any gate.

## FR-015 stored-procedure callables are NOT generated by this port

**Contract.** FR-015 gives a `source.rdb @kind: storedProc` / `tableFunction` a generated
typed wrapper whose call arguments come from the `@parameterRef` value object's fields, in
declaration order.

**Today.** This port has NO callable generator. `@parameterRef` is read only by the loader
and its validation passes; nothing in this package emits a wrapper, so a proc-kind
projection generates its read-model DTO and no way to invoke the procedure.

**Where it DOES ship.** TypeScript (`codegen-ts` `callable-file.ts`), C#
(`MetaObjects.Codegen` `CallableGenerator`) and Kotlin (`codegen-kotlin`
`KotlinStoredProcGenerator`).

**Why this is recorded rather than fixed.** `AGENTS.md` claimed FR-015 shipped
"cross-port", which was not true and has been corrected in the same change that added this
entry — the false claim was the actual defect, and a documentation claim is fixed by
correcting it, not by building two generators to make it retroactively true. Building this
one is feature work, and it is additionally blocked: the originating plan left
`@exposeAsRoute` explicitly UNDECIDED, and that decision shapes the generated surface.

**Workaround.** Call the procedure by hand. The physical name is available from the
generated names artifact, so the call site need not respell it.

