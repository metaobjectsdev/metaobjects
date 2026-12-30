package com.metaobjects.generator.spring;

import com.metaobjects.generator.GeneratorException;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import javax.tools.DiagnosticCollector;
import javax.tools.JavaCompiler;
import javax.tools.JavaFileObject;
import javax.tools.ToolProvider;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * Tests for {@link SpringNamesGenerator} (spec A1/A2/A3/A6, program-A task 7). Mirrors
 * the shipped Kotlin {@code KotlinNamesGeneratorTest} and C# {@code NamesGeneratorTests}:
 *
 * <ul>
 *   <li>{@code public static final} members mirroring the metadata tree — the object's
 *       own {@code TYPE}/{@code SUB_TYPE}/{@code NAME}, a {@code SOURCE_<ROLE>_*} block per
 *       {@code source.rdb} child (its physical name under the alias for its {@code @kind}),
 *       an {@code IDENTITY_<N>_*} / {@code INDEX_<N>_*} block per key, and per-field
 *       {@code _FIELD}/{@code _COLUMN} pairs, always both, so a field/column collision
 *       can never collapse to one constant.</li>
 *   <li>An explicit {@code @column} always wins over the naming strategy — never a
 *       hand-rolled re-derivation.</li>
 *   <li>{@code SOURCE_<ROLE>_SCHEMA} omitted (never emitted as a null/literal placeholder)
 *       when undeclared, present when declared.</li>
 *   <li>#248: an object with no primary source emits its names and nothing physical —
 *       participation is never gated on the object subtype.</li>
 *   <li>Two fields colliding on their SCREAMING_SNAKE member name is refused, naming
 *       the model.</li>
 *   <li>{@code codegen-spring} has no per-package namespace-override mechanism — a
 *       per-package layout puts {@code <Entity>Names} beside the entity it describes.</li>
 *   <li>Java's generated code carries no physical name anywhere else (unlike the other
 *       four ports), so nothing downstream would catch a wrong constant here for free —
 *       {@code everyEmittedColumnConstantExistsInTheCanonicalSchema} buys that coverage
 *       by checking against the schema the TypeScript migration toolchain actually
 *       produces (ADR-0015).</li>
 * </ul>
 *
 * <p>There are no golden/snapshot files in {@code codegen-spring}; every assertion here
 * is a substring check on the emitted source, matching
 * {@code SpringFilterAllowlistGeneratorTest}'s idiom.</p>
 */
public class SpringNamesGeneratorTest extends SharedRegistryTestBase {

    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    // Author carries the two distinguishing fields (mirrors the shipped Kotlin/C#
    // fixtures):
    //  - createdAt: no @column -- the DEFAULT (literal) strategy alone produces
    //    "createdAt", proving the FIELD/COLUMN pair is emitted even when nothing is
    //    declared explicitly.
    //  - callPurpose: an EXPLICIT @column "purpose_code" that NEITHER strategy would
    //    have produced on its own (literal -> "callPurpose", snake_case ->
    //    "call_purpose") -- the discriminator between "reads @column" and
    //    "re-derives from the field name".
    // The source.rdb declares NO @table at all -- proving getPhysicalName() (Step 4:
    // pluralize+snake_case of the OWNING ENTITY) is used, never getTableName() (which
    // is null here and would have emitted the literal string "null").
    private static final String AUTHOR_FIXTURE = """
        {
          "metadata.root": { "package": "acme::blog", "children": [
            { "object.entity": { "name": "Author", "children": [
                { "source.rdb": {} },
                { "field.long":      { "name": "id" } },
                { "field.timestamp": { "name": "createdAt" } },
                { "field.string":    { "name": "callPurpose", "@maxLength": 40, "@column": "purpose_code" } },
                { "identity.primary": { "@fields": ["id"], "@generation": "increment" } }
            ] } }
          ] }
        }
        """;

    // -------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------

    private String emit(String fixtureJson, String relativeFilePath, Map<String, String> extraArgs) throws IOException {
        return emit(fixtureJson, relativeFilePath, extraArgs, null);
    }

    /**
     * @param columnsRule ADR-0058 — when non-null, set on the loaded root as the project's
     *     {@code naming.columns} rule before the generator runs (replaces the removed
     *     {@code columnNaming} generator arg).
     */
    private String emit(String fixtureJson, String relativeFilePath, Map<String, String> extraArgs,
                         String columnsRule) throws IOException {
        Path outDir = tempFolder.newFolder().toPath();
        Path workspace = tempFolder.newFolder().toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "names-fixture", fixtureJson);
        if (columnsRule != null) {
            loader.getRoot().setPhysicalNaming(
                com.metaobjects.database.PhysicalNaming.of(columnsRule, "snake_case"));
        }

        SpringNamesGenerator gen = new SpringNamesGenerator();
        Map<String, String> args = new HashMap<>(extraArgs);
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        gen.execute(loader);

        Path file = outDir.resolve(relativeFilePath);
        assertTrue("expected " + file + " to exist", Files.exists(file));
        return Files.readString(file);
    }

    private String emitFor(String entityShortName) throws IOException {
        return emit(AUTHOR_FIXTURE, "acme/blog/" + entityShortName + "Names.java", Map.of());
    }

    private String emitFor(String entityShortName, Map<String, String> args) throws IOException {
        return emit(AUTHOR_FIXTURE, "acme/blog/" + entityShortName + "Names.java", args);
    }

    private String emitFor(String entityShortName, String columnsRule) throws IOException {
        return emit(AUTHOR_FIXTURE, "acme/blog/" + entityShortName + "Names.java", Map.of(), columnsRule);
    }

    // -------------------------------------------------------------------------
    // Step 1 tests (task-7-brief), plus the corrections/extensions its own text calls for
    // -------------------------------------------------------------------------

    @Test
    public void emitsStaticFinalConstantsForTableAndColumns() throws IOException {
        String src = emitFor("Author");
        // `abstract`, not `final`: a names class is now a base others EXTEND rather than
        // restate. Abstract keeps the "no instances" guarantee final + a private
        // constructor gave; the constructor is protected so a subclass's implicit super()
        // call compiles.
        assertTrue(src, src.contains("public abstract class AuthorNames {"));
        // The object's OWN identity — `NAME` is the metamodel name now, not the table. The
        // physical name sits under the alias for the source's @kind, which is what stopped
        // one member meaning a table, a view and a procedure depending on the object.
        assertTrue(src, src.contains("public static final String TYPE = \"object\";"));
        assertTrue(src, src.contains("public static final String SUB_TYPE = \"entity\";"));
        assertTrue(src, src.contains("public static final String NAME = \"Author\";"));
        assertTrue(src, src.contains("public static final String SOURCE_PRIMARY_TYPE = \"source\";"));
        assertTrue(src, src.contains("public static final String SOURCE_PRIMARY_SUB_TYPE = \"rdb\";"));
        assertTrue(src, src.contains("public static final String SOURCE_PRIMARY_KIND = \"table\";"));
        assertTrue(src, src.contains("public static final String SOURCE_PRIMARY_TABLE = \"authors\";"));
        // READ_ONLY is GONE — a derivation over @kind, never metadata, and read by nothing
        // in any port. A reader who wants it asks SOURCE_PRIMARY_KIND.
        assertFalse(src, src.contains("READ_ONLY"));
        // The identity block: `pk` is auto-named here (the fixture declares no name), and it
        // carries NO index member — a primary key's database name is migrate's dialect-
        // conditional formula, not something this artifact may restate.
        assertTrue(src, src.contains("public static final String IDENTITY_PRIMARY_TYPE = \"identity\";"));
        assertTrue(src, src.contains("public static final String IDENTITY_PRIMARY_SUB_TYPE = \"primary\";"));
        assertFalse(src, src.contains("IDENTITY_PRIMARY_INDEX"));
        assertTrue(src, src.contains("public static final String CREATED_AT_FIELD = \"createdAt\";"));
        // ADR-0058: the project default is now `snake_case` in every port (what
        // `meta migrate` has always created), not Java's former `literal` default.
        assertTrue(src, src.contains("public static final String CREATED_AT_COLUMN = \"created_at\";"));
        assertTrue(src, src.contains("protected AuthorNames() {}"));
    }

    // rc.21 (U7): a derived field of an entity read from its table is no column of that table.
    private static final String DERIVED_FIXTURE = """
        {
          "metadata.root": { "package": "acme::ledger", "children": [
            { "object.entity": { "name": "Account", "children": [
                { "source.rdb": { "@table": "accounts" } },
                { "field.long": { "name": "id" } },
                { "field.int":  { "name": "score" } },
                { "field.boolean": { "name": "isHigh", "children": [
                    { "origin.computed": { "@expr": {
                        "op": "gte", "left": { "field": "score" }, "right": { "value": 4 } } } } ] } },
                { "identity.primary": { "name": "pk", "@fields": ["id"] } }
            ] } },
            { "object.projection": { "name": "AccountView", "@filter": { "isHigh": true }, "children": [
                { "source.rdb": { "@kind": "view", "@view": "v_accounts" } },
                { "field.long": { "name": "id", "extends": "acme::ledger::Account.id" } },
                { "field.int":  { "name": "doubled", "children": [
                    { "origin.computed": { "@expr": {
                        "fn": "coalesce", "args": [ { "field": "score" }, { "value": 0 } ] } } } ] } },
                { "identity.primary": { "name": "pk", "extends": "acme::ledger::Account.pk" } }
            ] } }
          ] }
        }
        """;

    @Test
    public void aTableEntitysDerivedFieldHasNoNamesEntryButAProjectionsKeepsItsColumn() throws IOException {
        String account = emit(DERIVED_FIXTURE, "acme/ledger/AccountNames.java", Map.of());
        assertTrue(account, account.contains("SCORE_COLUMN"));
        assertFalse(account, account.contains("IS_HIGH"));
        String view = emit(DERIVED_FIXTURE, "acme/ledger/AccountViewNames.java", Map.of());
        assertTrue(view, view.contains("DOUBLED_COLUMN = \"doubled\";"));
    }

    // rc.21 fix round (M8): an abstract-entity fragment drops its derived field (no column of
    // the tables extending it), so a write-through extender — whose read view HAS that column —
    // declares the constant itself. Mirrors the TypeScript names-derived-field and C#
    // NamesGeneratorTests M8 tests.
    private static final String M8_FIXTURE = """
        {
          "metadata.root": { "package": "acme::tracked", "children": [
            { "object.entity": { "name": "Tracked", "abstract": true, "children": [
                { "field.int":     { "name": "score" } },
                { "field.boolean": { "name": "isHigh", "children": [
                    { "origin.computed": { "@expr": {
                        "op": "gte", "left": { "field": "score" }, "right": { "value": 4 } } } } ] } }
            ] } },
            { "object.entity": { "name": "Account", "extends": "Tracked", "children": [
                { "source.rdb": { "@table": "accounts" } },
                { "source.rdb": { "name": "read", "@kind": "view", "@view": "v_accounts", "@role": "replica" } },
                { "field.long":      { "name": "id" } },
                { "identity.primary": { "name": "pk", "@fields": ["id"] } }
            ] } },
            { "object.projection": { "name": "HighAccounts", "@filter": { "isHigh": true }, "children": [
                { "source.rdb": { "@kind": "view", "@view": "v_high_accounts" } },
                { "field.long":      { "name": "id", "extends": "acme::tracked::Account.id" } },
                { "identity.primary": { "name": "pk", "extends": "acme::tracked::Account.pk" } }
            ] } }
          ] }
        }
        """;

    @Test
    public void aWriteThroughExtenderDeclaresTheDerivedColumnItsFragmentDrops() throws Exception {
        Path outDir = tempFolder.newFolder().toPath();
        Path workspace = tempFolder.newFolder().toPath();
        SpringNamesGenerator gen = new SpringNamesGenerator();
        gen.setArgs(Map.of("outputDir", outDir.toString()));
        gen.execute(SpringTestFixtures.loadFixture(workspace, "names-m8", M8_FIXTURE));

        // The fragment drops the derived field: no table extending Tracked has an is_high column
        // OF ITS OWN — Account's read view does, which is the other half of the assertion.
        String tracked = Files.readString(outDir.resolve("acme/tracked/TrackedNames.java"));
        assertFalse(tracked, tracked.contains("IS_HIGH"));

        // COLUMNS_BY_FIELD references IS_HIGH_COLUMN; without the re-declaration no emitted
        // class declares it and the generated .java does not compile — which is what
        // compileAll proves, not just the substring.
        String account = Files.readString(outDir.resolve("acme/tracked/AccountNames.java"));
        assertTrue(account, account.contains("public static final String IS_HIGH_COLUMN = \"is_high\";"));
        compileAll(outDir);
    }

    @Test
    public void anImplicitlyNamedSourceStillResolvesItsPhysicalName() throws IOException {
        // The regression that matters: getTableName() returns null when @table is
        // unset (as it is here), and the design spec's Java citation told us to call
        // it. getPhysicalName() derives pluralize(snake_case) of the owning entity
        // instead. A null here would have emitted NAME = "null".
        assertTrue(emitFor("Author").contains("public static final String SOURCE_PRIMARY_TABLE = \"authors\";"));
    }

    @Test
    public void theProjectsNamingColumnsRuleIsHonoured() throws IOException {
        // ADR-0058: the rule is read from the loaded root (naming.columns in
        // .metaobjects/config.json), never a generator arg.
        assertTrue(emitFor("Author", "literal")
            .contains("public static final String CREATED_AT_COLUMN = \"createdAt\";"));
        assertTrue(emitFor("Author", "snake_case")
            .contains("public static final String CREATED_AT_COLUMN = \"created_at\";"));
    }

    @Test
    public void theColumnNamingGeneratorArgIsRefused() throws IOException {
        try {
            emitFor("Author", Map.of("columnNaming", "snake_case"));
            fail("expected the removed columnNaming generator arg to fail the build");
        } catch (GeneratorException e) {
            assertEquals(
                com.metaobjects.database.ColumnNaming.removedConfigurationMessage(
                    "the columnNaming generator arg in pom.xml", "snake_case"),
                e.getMessage());
        }
    }

    @Test
    public void anExplicitColumnBeatsTheStrategyUnderBothArms() throws IOException {
        // Neither strategy would independently produce "purpose_code"
        // (literal -> "callPurpose", snake_case -> "call_purpose") -- the explicit
        // @column must win under BOTH.
        String literal = emitFor("Author", "literal");
        assertTrue(literal, literal.contains("public static final String CALL_PURPOSE_COLUMN = \"purpose_code\";"));
        assertFalse(literal, literal.contains("\"call_purpose\""));

        String snake = emitFor("Author", "snake_case");
        assertTrue(snake, snake.contains("public static final String CALL_PURPOSE_COLUMN = \"purpose_code\";"));
        assertFalse(snake, snake.contains("\"call_purpose\""));
    }

    @Test
    public void columnsByFieldReferencesConstantsNotRepeatedLiterals() throws IOException {
        String src = emitFor("Author");
        assertTrue(src, src.contains("\"callPurpose\", CALL_PURPOSE_COLUMN"));
        assertTrue(src, src.contains("\"createdAt\", CREATED_AT_COLUMN"));
        assertTrue(src, src.contains("\"id\", ID_COLUMN"));
        // The map must not respell the physical column string a second time.
        assertFalse(src, src.contains("\"callPurpose\", \"purpose_code\""));
    }

    @Test
    public void anAbsentSchemaOmitsTheLineEntirely() throws IOException {
        // A `SOURCE_PRIMARY_SCHEMA = null;` literal does not read as "undeclared" -- it must
        // be omitted from the file entirely, not emitted as a null/blank placeholder.
        assertFalse(emitFor("Author").contains("SCHEMA"));
    }

    @Test
    public void aDeclaredSchemaEmitsTheLine() throws IOException {
        String model = """
            {
              "metadata.root": { "package": "acme", "children": [
                { "object.entity": { "name": "Widget", "children": [
                    { "source.rdb": { "@table": "widgets", "@schema": "inventory" } },
                    { "field.long": { "name": "id" } },
                    { "identity.primary": { "@fields": ["id"], "@generation": "increment" } }
                ] } }
              ] }
            }
            """;
        String src = emit(model, "acme/WidgetNames.java", Map.of());
        assertTrue(src, src.contains("public static final String SOURCE_PRIMARY_SCHEMA = \"inventory\";"));
    }

    @Test
    public void anInheritedFieldAndItsInheritedColumnBothResolve() throws IOException {
        // ADR-0039: getMetaFields() (defaults includeParentData=true) must see a field
        // AND @column declared on an abstract parent -- an own-only read would
        // silently drop it, so the constant would disagree with the column a
        // hand-written consumer actually binds to.
        String model = """
            {
              "metadata.root": { "package": "acme", "children": [
                { "object.entity": { "name": "BaseThing", "abstract": true, "children": [
                    { "field.string": { "name": "externalRef", "@column": "ext_ref" } }
                ] } },
                { "object.entity": { "name": "ConcreteThing", "extends": "BaseThing", "children": [
                    { "source.rdb": { "@table": "concrete_things" } },
                    { "field.long": { "name": "id" } },
                    { "identity.primary": { "@fields": ["id"], "@generation": "increment" } }
                ] } }
              ] }
            }
            """;
        String src = emit(model, "acme/ConcreteThingNames.java", Map.of());
        // The constants now live on the BASE's class, which the child extends rather than
        // restates — so the child must NOT respell them, and the inherited column must
        // still be reachable. Both halves are asserted: a positive-only check would pass
        // for a generator emitting the extends AND the restated literal.
        assertTrue(src, src.contains("public abstract class ConcreteThingNames extends BaseThingNames {"));
        assertFalse(src, src.contains("EXTERNAL_REF_COLUMN = \"ext_ref\""));
        // COLUMNS_BY_FIELD stays COMPLETE — it is the lookup surface — and reaches the
        // inherited column through the base's own constant rather than repeating "ext_ref".
        assertTrue(src, src.contains("Map.entry(\"externalRef\", EXTERNAL_REF_COLUMN)"));

        // The base gets a class of its own now — reached by walking `extends` UPWARD from
        // ConcreteThing, which is what keeps #248 intact (see anObjectWithNoPrimarySourceEmitsNothing).
        String base = emit(model, "acme/BaseThingNames.java", Map.of());
        assertTrue(base, base.contains("public static final String EXTERNAL_REF_FIELD = \"externalRef\";"));
        assertTrue(base, base.contains("public static final String EXTERNAL_REF_COLUMN = \"ext_ref\";"));
        // The base declares no source, so it carries NO source block at all — a physical
        // name here would be one invented for an object that declares none, the
        // phantom-table failure #248 exists to prevent. It does carry its own
        // TYPE/SUB_TYPE/NAME, and that is not the same claim: `NAME` is the object's
        // metamodel name ("BaseThing"), which a fragment has like any other node.
        assertFalse(base, base.contains("SOURCE_"));
        assertTrue(base, base.contains("public static final String NAME = \"BaseThing\";"));
    }

    @Test
    public void aChildFieldCollidingWithAnInheritedOneIsRefusedNamingTheModel() throws IOException {
        // The guard has to see the WHOLE field set, not just what this class declares. Once a
        // child stopped restating its inherited constants, an own-only check could no longer
        // see a collision that spans the `extends` boundary — and javac would not catch it
        // either: a subclass field HIDES the inherited one rather than clashing with it, so
        // the file compiles while COLUMNS_BY_FIELD maps the INHERITED field name to the
        // CHILD's column.
        String model = """
            {
              "metadata.root": { "package": "acme", "children": [
                { "object.entity": { "name": "BaseRow", "abstract": true, "children": [
                    { "field.timestamp": { "name": "createdAt" } }
                ] } },
                { "object.entity": { "name": "Row", "extends": "BaseRow", "children": [
                    { "source.rdb": { "@table": "rows" } },
                    { "field.long":      { "name": "id" } },
                    { "field.timestamp": { "name": "created_at", "@column": "created_at_alt" } },
                    { "identity.primary": { "@fields": ["id"], "@generation": "increment" } }
                ] } }
              ] }
            }
            """;
        try {
            emit(model, "acme/RowNames.java", Map.of());
            fail("expected a GeneratorException: createdAt and created_at both yield CREATED_AT");
        } catch (GeneratorException e) {
            assertTrue(e.getMessage(), e.getMessage().contains("createdAt"));
            assertTrue(e.getMessage(), e.getMessage().contains("created_at"));
            assertTrue(e.getMessage(), e.getMessage().contains("CREATED_AT"));
        }
    }

    @Test
    public void anObjectWithNoPrimarySourceEmitsItsNamesAndNothingPhysical() throws IOException {
        // #248 -- participation derives from a declared/inherited primary source,
        // never from the object subtype. AddressValue (object.value) carries no
        // source at all (FR-024 value purity forbids one), so its file names no table or column.
        String model = """
            {
              "metadata.root": { "package": "acme", "children": [
                { "object.value": { "name": "AddressValue", "children": [
                    { "field.string": { "name": "street" } }
                ] } }
              ] }
            }
            """;
        Path outDir = tempFolder.newFolder().toPath();
        Path workspace = tempFolder.newFolder().toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "names-novalue", model);

        SpringNamesGenerator gen = new SpringNamesGenerator();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        gen.execute(loader);

        String names = Files.readString(outDir.resolve("acme/AddressValueNames.java"));
        assertTrue(names, names.contains("String FULL_NAME = \"acme::AddressValue\";"));
        assertTrue(names, names.contains("String STREET_FIELD = \"street\";"));
        assertFalse(names, names.contains("SOURCE_") || names.contains("COLUMN"));
    }

    @Test
    public void aKeyOnlyAbstractIsALinkInTheChainNotANodeToWalkPast() throws IOException {
        // `Audited` declares NO field and NO source -- only a key. That is the whole reason
        // such a node exists: hoist one `identity.secondary` onto a chain. The "has anything
        // to contribute" test used to ask about fields and sources alone, so this node
        // answered "no": the walk stepped over it, no AuditedNames was emitted, and its key
        // landed in neither WidgetNames nor the grandparent's. The generated code still
        // referenced it.
        String model = """
            {
              "metadata.root": { "package": "acme", "children": [
                { "object.entity": { "name": "Base", "abstract": true, "children": [
                    { "field.long":   { "name": "id" } },
                    { "field.string": { "name": "email", "@column": "zz_email_addr" } }
                ] } },
                { "object.entity": { "name": "Audited", "abstract": true, "extends": "Base", "children": [
                    { "identity.secondary": { "name": "by_email", "@fields": ["email"] } }
                ] } },
                { "object.entity": { "name": "Widget", "extends": "Audited", "children": [
                    { "source.rdb": { "@table": "zz_widgets" } },
                    { "identity.primary": { "@fields": ["id"], "@generation": "increment" } }
                ] } }
              ] }
            }
            """;
        Path outDir = tempFolder.newFolder().toPath();
        Path workspace = tempFolder.newFolder().toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "names-keyonly", model);

        SpringNamesGenerator gen = new SpringNamesGenerator();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        gen.execute(loader);

        // The intermediate has something to contribute, so it gets a class of its own...
        Path audited = outDir.resolve("acme/AuditedNames.java");
        assertTrue("expected AuditedNames.java for a key-only abstract", Files.exists(audited));
        String auditedSrc = Files.readString(audited, StandardCharsets.UTF_8);
        assertTrue("expected the key on the node that declares it",
            auditedSrc.contains("IDENTITY_BY_EMAIL_NAME"));

        // ...and the concrete entity reaches it by EXTENDING that class rather than
        // restating the key, which is this generator's contract. Stated in the negative
        // too: emitting both the extends and the literal would satisfy a positive-only
        // assertion while re-introducing the duplication the class exists to remove.
        String widgetSrc = Files.readString(outDir.resolve("acme/WidgetNames.java"), StandardCharsets.UTF_8);
        assertTrue("expected WidgetNames to extend the intermediate, not skip it",
            widgetSrc.contains("extends AuditedNames"));
        assertFalse("expected the inherited key NOT restated on the child",
            widgetSrc.contains("IDENTITY_BY_EMAIL_NAME ="));
    }

    @Test
    public void collidingScreamingSnakeMembersAreRefusedNamingTheModel() throws IOException {
        // userId and UserId both toSnakeCase()+uppercase() to USER_ID -- two duplicate
        // constant members. javac would refuse to compile the emitted .java, but the
        // error would name a generated file and read as a codegen bug. Fail here
        // instead, naming the entity and both offending field names.
        String model = """
            {
              "metadata.root": { "package": "acme", "children": [
                { "object.entity": { "name": "Weird", "children": [
                    { "source.rdb":   { "@table": "weirds" } },
                    { "field.long":   { "name": "id" } },
                    { "field.string": { "name": "userId" } },
                    { "field.string": { "name": "UserId", "@column": "user_id_alt" } },
                    { "identity.primary": { "@fields": ["id"], "@generation": "increment" } }
                ] } }
              ] }
            }
            """;
        Path outDir = tempFolder.newFolder().toPath();
        Path workspace = tempFolder.newFolder().toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "names-collide", model);

        SpringNamesGenerator gen = new SpringNamesGenerator();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        try {
            gen.execute(loader);
            fail("expected GeneratorException");
        } catch (GeneratorException e) {
            String msg = e.getMessage();
            assertTrue(msg, msg.contains("Weird"));
            assertTrue(msg, msg.contains("userId"));
            assertTrue(msg, msg.contains("UserId"));
        }
    }

    @Test
    public void collidingIdentityMembersAreRefusedNamingBothNodePaths() throws IOException {
        // The collision guard runs over the WHOLE emitted member set, not per collection —
        // the emitted class has one flat namespace. Two IDENTITIES are the case fields alone
        // could not reach: `by_name` and `byName` both fold to IDENTITY_BY_NAME_*, and javac
        // would refuse the file while blaming generated code for a model problem.
        //
        // The failure names both NODE PATHS, not just two bare names, because a bare name
        // does not say which collection it came from — and with four collections sharing one
        // namespace that is the first thing a reader needs.
        String model = """
            {
              "metadata.root": { "package": "acme", "children": [
                { "object.entity": { "name": "Widget", "children": [
                    { "source.rdb":   { "@table": "widgets" } },
                    { "field.long":   { "name": "id" } },
                    { "field.string": { "name": "alt" } },
                    { "identity.primary":   { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
                    { "identity.secondary": { "name": "by_name", "@fields": ["alt"] } },
                    { "identity.secondary": { "name": "byName",  "@fields": ["alt"] } }
                ] } }
              ] }
            }
            """;
        try {
            emit(model, "acme/WidgetNames.java", Map.of());
            fail("expected a GeneratorException: by_name and byName both yield IDENTITY_BY_NAME_*");
        } catch (GeneratorException e) {
            assertTrue(e.getMessage(), e.getMessage().contains("identities.by_name"));
            assertTrue(e.getMessage(), e.getMessage().contains("identities.byName"));
            assertTrue(e.getMessage(), e.getMessage().contains("IDENTITY_BY_NAME"));
        }
    }

    @Test
    public void perPackageLayoutPutsTheArtifactBesideTheEntityItDescribes() throws IOException {
        // codegen-spring has NO per-package namespace-override arg -- every
        // per-entity generator in this package (including this one) derives its
        // output package mechanically from SpringNaming.splitFqn(entity.getName()).
        // Two packages, two entities both named "Thing": each ThingNames.java must
        // land in the SAME Java package as the entity it describes.
        String alphaModel = """
            {
              "metadata.root": { "package": "acme::alpha", "children": [
                { "object.entity": { "name": "Thing", "children": [
                    { "source.rdb": { "@table": "alpha_things" } },
                    { "field.long": { "name": "id" } },
                    { "identity.primary": { "@fields": ["id"], "@generation": "increment" } }
                ] } }
              ] }
            }
            """;
        String betaModel = """
            {
              "metadata.root": { "package": "acme::beta", "children": [
                { "object.entity": { "name": "Thing", "children": [
                    { "source.rdb": { "@table": "beta_things" } },
                    { "field.long": { "name": "id" } },
                    { "identity.primary": { "@fields": ["id"], "@generation": "increment" } }
                ] } }
              ] }
            }
            """;

        Path outDir = tempFolder.newFolder().toPath();

        MetaDataLoader alphaLoader = SpringTestFixtures.loadFixture(tempFolder.newFolder().toPath(), "alpha", alphaModel);
        SpringNamesGenerator alphaGen = new SpringNamesGenerator();
        Map<String, String> alphaArgs = new HashMap<>();
        alphaArgs.put("outputDir", outDir.toString());
        alphaGen.setArgs(alphaArgs);
        alphaGen.execute(alphaLoader);

        MetaDataLoader betaLoader = SpringTestFixtures.loadFixture(tempFolder.newFolder().toPath(), "beta", betaModel);
        SpringNamesGenerator betaGen = new SpringNamesGenerator();
        Map<String, String> betaArgs = new HashMap<>();
        betaArgs.put("outputDir", outDir.toString());
        betaGen.setArgs(betaArgs);
        betaGen.execute(betaLoader);

        String alphaSrc = Files.readString(outDir.resolve("acme/alpha/ThingNames.java"));
        assertTrue(alphaSrc, alphaSrc.contains("package acme.alpha;"));
        assertTrue(alphaSrc, alphaSrc.contains("public static final String SOURCE_PRIMARY_TABLE = \"alpha_things\";"));

        String betaSrc = Files.readString(outDir.resolve("acme/beta/ThingNames.java"));
        assertTrue(betaSrc, betaSrc.contains("package acme.beta;"));
        assertTrue(betaSrc, betaSrc.contains("public static final String SOURCE_PRIMARY_TABLE = \"beta_things\";"));
    }

    // -------------------------------------------------------------------------
    // Step 6 -- the coverage the other ports get "for free" from a generated
    // consumer, which Java has none of. Compare the artifact against the schema the
    // TypeScript migration toolchain actually produces (ADR-0015: the DDL is the
    // authority) — the only thing that can catch a Java-side resolver drifting from
    // it, since codegen-spring emits no physical name into its own output anywhere.
    //
    // Correction to the brief: its Step 6 snippet names a table "authors", which does
    // not exist in fixtures/persistence-conformance/canonical/schema.postgres.sql.
    // "posts" does exist there (Post lives in fixtures/persistence-conformance's
    // meta.fitness.json; the Author fixture above is inline test-only metadata, never
    // part of that corpus).
    // -------------------------------------------------------------------------

    @Test
    public void everyEmittedColumnConstantExistsInTheCanonicalSchema() throws IOException {
        Path corpusRoot = SpringTestFixtures.findCorpusRoot();
        String canonicalMeta = Files.readString(
            corpusRoot.resolve("canonical/meta.fitness.json"), StandardCharsets.UTF_8);
        String canonicalSchema = Files.readString(
            corpusRoot.resolve("canonical/schema.postgres.sql"), StandardCharsets.UTF_8);

        Path outDir = tempFolder.newFolder().toPath();
        Path workspace = tempFolder.newFolder().toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "fitness", canonicalMeta);

        // The canonical schema is pinned to the `literal` strategy -- see
        // server/typescript/packages/integration-tests/src/canonical-schema.ts's
        // CANONICAL_COLUMN_NAMING and fixtures/persistence-conformance/README.md's
        // "Result format" section, which both say so outright, and (ADR-0058) the
        // corpus's own committed fixtures/persistence-conformance/.metaobjects/
        // config.json declares it: {"naming": {"columns": "literal"}}. Read through the
        // SAME NeutralConfig reader every port uses, and set on the loaded root — never
        // a generator arg (removed).
        loader.getRoot().setPhysicalNaming(
            com.metaobjects.config.SourceResolver.resolvePhysicalNaming(corpusRoot));

        SpringNamesGenerator gen = new SpringNamesGenerator();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        gen.execute(loader);

        // Program, not Post: every one of Post's fields is single-word, so `literal`
        // and `snake_case` resolve every column identically and this assertion would
        // pass no matter which strategy the generator actually used -- proving
        // nothing. Program's `priceCents` field resolves to "priceCents" under
        // `literal` (matching the DDL below) and to "price_cents" under
        // `snake_case` (which the DDL does not have), so this fixture can actually
        // tell the two strategies apart.
        String src = Files.readString(outDir.resolve("fitness/ProgramNames.java"));
        Set<String> ddlColumns = parseColumns(canonicalSchema, "programs");

        Matcher colConst = Pattern.compile("_COLUMN = \"([^\"]+)\";").matcher(src);
        boolean any = false;
        while (colConst.find()) {
            any = true;
            String column = colConst.group(1);
            assertTrue("constant names a column the DDL does not create: " + column,
                ddlColumns.contains(column));
        }
        assertTrue("expected at least one _COLUMN constant in:\n" + src, any);
    }

    /** Extract the quoted column names of one {@code CREATE TABLE "<name>" (...)} block. */
    private static Set<String> parseColumns(String ddl, String tableName) {
        Matcher table = Pattern.compile(
            "CREATE TABLE \"" + Pattern.quote(tableName) + "\" \\(\n(.*?)\n\\);", Pattern.DOTALL)
            .matcher(ddl);
        if (!table.find()) {
            throw new IllegalStateException("table \"" + tableName + "\" not found in canonical schema");
        }
        Set<String> columns = new LinkedHashSet<>();
        Matcher col = Pattern.compile("(?m)^\\s*\"([A-Za-z0-9_]+)\"").matcher(table.group(1));
        while (col.find()) columns.add(col.group(1));
        return columns;
    }

    // -------------------------------------------------------------------------
    // Program-A task 7 -- java.util.Map.of(...) has overloads for 0-10 pairs only.
    // COLUMNS_BY_FIELD emitted one pair per field with NO ceiling, so an object with
    // 11+ fields emitted more than 10 pairs and javac refused the file outright.
    // Every other assertion in this class (and the sibling
    // everyEmittedColumnConstantExistsInTheCanonicalSchema test) reads emitted source
    // as TEXT and would pass on a file that cannot compile. This is the compile
    // assertion that closes that gap -- mirrors SpringProjectionDtoCompileRunTest's
    // in-process javac harness.
    // -------------------------------------------------------------------------

    @Test
    public void anObjectWithMoreThanTenFieldsCompiles() throws Exception {
        Path corpusRoot = SpringTestFixtures.findCorpusRoot();
        String canonicalMeta = Files.readString(
            corpusRoot.resolve("canonical/meta.fitness.json"), StandardCharsets.UTF_8);

        Path outDir = tempFolder.newFolder().toPath();
        Path workspace = tempFolder.newFolder().toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "fitness-compile", canonicalMeta);
        // ADR-0058: the corpus's committed naming.columns: literal (see
        // everyEmittedColumnConstantExistsInTheCanonicalSchema above) — read from the
        // root, never a generator arg.
        loader.getRoot().setPhysicalNaming(
            com.metaobjects.config.SourceResolver.resolvePhysicalNaming(corpusRoot));

        SpringNamesGenerator gen = new SpringNamesGenerator();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        gen.execute(loader);

        // AllTypes (fixtures/persistence-conformance's canonical corpus) is the one
        // object in this fixture carrying more than ten fields -- the natural
        // fixture named in the task brief, not a fixture invented for this test.
        Path allTypes = outDir.resolve("fitness/AllTypesNames.java");
        assertTrue("expected " + allTypes + " to exist", Files.exists(allTypes));
        String src = Files.readString(allTypes);

        int fieldConstants = 0;
        Matcher m = Pattern.compile("_FIELD = \"").matcher(src);
        while (m.find()) fieldConstants++;
        assertTrue("expected AllTypes to declare more than 10 fields (saw " + fieldConstants
                + ") -- otherwise this test exercises nothing", fieldConstants > 10);

        // The strongest available proof: compile EVERY emitted .java under outDir
        // (not just AllTypesNames.java) with the real system compiler.
        compileAll(outDir);
    }

    /**
     * Compile every generated {@code .java} under {@code root} with the in-process
     * JDK compiler. Fails with the diagnostics + source dump if compilation does
     * not succeed. Mirrors {@code SpringProjectionDtoCompileRunTest#compile}.
     */
    private void compileAll(Path root) throws Exception {
        String failure = compile(root, List.of());
        if (failure != null) fail(failure);
    }

    /** Compile every {@code .java} under {@code root}; the diagnostics when it fails, else null. */
    private String compile(Path root, List<String> extraOpts) throws Exception {
        List<File> sources;
        try (Stream<Path> s = Files.walk(root)) {
            sources = s.filter(p -> p.toString().endsWith(".java"))
                       .map(Path::toFile)
                       .collect(Collectors.toList());
        }
        assertFalse("expected generated .java files under " + root, sources.isEmpty());

        JavaCompiler javac = ToolProvider.getSystemJavaCompiler();
        assertNotNull("JDK (not JRE) required -- getSystemJavaCompiler() returned null", javac);

        Path classes = tempFolder.newFolder().toPath();
        String cp = System.getProperty("java.class.path");
        DiagnosticCollector<JavaFileObject> diags = new DiagnosticCollector<>();
        var fm = javac.getStandardFileManager(diags, null, null);
        List<String> opts = new java.util.ArrayList<>(List.of("-classpath", cp, "-d", classes.toString()));
        opts.addAll(extraOpts);

        boolean ok = javac.getTask(null, fm, diags, opts, null,
                fm.getJavaFileObjectsFromFiles(sources)).call();
        if (!ok) {
            StringBuilder sb = new StringBuilder("generated names artifact(s) failed to compile:\n");
            for (var d : diags.getDiagnostics()) {
                sb.append("  ").append(d.getKind()).append(": ").append(d.getMessage(null)).append('\n');
                if (d.getSource() != null) {
                    sb.append("    at ").append(d.getSource().getName())
                      .append(':').append(d.getLineNumber()).append('\n');
                }
            }
            return sb.toString();
        }
        return null;
    }

    // -------------------------------------------------------------------------
    // Flattened value objects: one constant per member's column, none for the field
    // -------------------------------------------------------------------------

    private static final String FLATTENED_FIXTURE = """
        {
          "metadata.root": { "package": "acme::ship", "children": [
            { "object.value": { "name": "Address", "children": [
                { "field.string": { "name": "street" } },
                { "field.string": { "name": "postalCode", "@column": "ZIP" } }
            ] } },
            { "object.entity": { "name": "Shipment", "children": [
                { "source.rdb":   { "@table": "shipments" } },
                { "field.long":   { "name": "id" } },
                { "field.object": { "name": "shipTo", "@objectRef": "Address", "@storage": "flattened" } },
                { "field.object": { "name": "payload", "@objectRef": "Address" } },
                { "identity.primary": { "@fields": ["id"], "@generation": "increment" } }
            ] } }
          ] }
        }""";

    @Test
    public void aFlattenedMemberGetsAColumnConstantBesideItsFieldConstants() throws IOException {
        String src = emit(FLATTENED_FIXTURE, "acme/ship/ShipmentNames.java", Map.of());

        assertTrue(src, src.contains("public static final String SHIP_TO_STREET_COLUMN = \"ship_to_street\";"));
        assertTrue(src, src.contains("public static final String SHIP_TO_POSTAL_CODE_COLUMN = \"ship_to_ZIP\";"));
        assertTrue(src, src.contains("public static final String SHIP_TO_FIELD = \"shipTo\";"));
        assertTrue(src, src.contains("public static final String PAYLOAD_COLUMN = \"payload\";"));
        // A flattened field has no column of its own, so no _COLUMN constant and no map key.
        assertFalse(src, src.contains("SHIP_TO_COLUMN"));
        assertFalse(src, src.contains("Deprecated"));
        assertFalse(src, src.contains("Map.entry(\"shipTo\","));
        assertTrue(src, src.contains("Map.entry(\"shipTo.street\", SHIP_TO_STREET_COLUMN)"));
        assertTrue(src, src.contains("Map.entry(\"shipTo.postalCode\", SHIP_TO_POSTAL_CODE_COLUMN)"));
    }

    /**
     * A flattened field has no column constant: the generated names classes, a base and its
     * subclass, compile under {@code -Xlint:all -Werror}, and reading the field's own column
     * constant is a compile error.
     */
    @Test
    public void aFlattenedFieldHasNoColumnConstantToRead() throws Exception {
        String model = """
            {
              "metadata.root": { "package": "acme::ship", "children": [
                { "object.value": { "name": "Address", "children": [
                    { "field.string": { "name": "street" } }
                ] } },
                { "object.entity": { "name": "Base", "abstract": true, "children": [
                    { "field.long":   { "name": "id" } },
                    { "field.object": { "name": "shipTo", "@objectRef": "Address", "@storage": "flattened" } }
                ] } },
                { "object.entity": { "name": "Order", "extends": "acme::ship::Base", "children": [
                    { "source.rdb":   { "@table": "orders" } },
                    { "field.string": { "name": "note" } },
                    { "identity.primary": { "@fields": ["id"], "@generation": "increment" } }
                ] } }
              ] }
            }""";
        Path outDir = tempFolder.newFolder().toPath();
        Path workspace = tempFolder.newFolder().toPath();
        SpringNamesGenerator gen = new SpringNamesGenerator();
        gen.setArgs(Map.of("outputDir", outDir.toString()));
        gen.execute(SpringTestFixtures.loadFixture(workspace, "names-deprecation", model));
        String order = Files.readString(outDir.resolve("acme/ship/OrderNames.java"));
        assertTrue(order, order.contains("public abstract class OrderNames extends BaseNames {"));
        assertFalse(order, order.contains("SHIP_TO_COLUMN"));

        List<String> strict = List.of("-Xlint:all", "-Werror");
        String failure = compile(outDir, strict);
        assertTrue("the generated names compile with -Xlint:all -Werror:\n" + failure, failure == null);

        Files.writeString(outDir.resolve("acme/ship/UsesIt.java"),
            "package acme.ship;\nclass UsesIt { String c = OrderNames.SHIP_TO_COLUMN; }\n");
        failure = compile(outDir, strict);
        assertTrue("a use of the absent constant does not compile:\n" + failure,
            failure != null && failure.contains("SHIP_TO_COLUMN"));
    }

    @Test
    public void aFlattenedMemberConstantCollidingWithAFieldConstantIsLeftOut() throws IOException {
        String model = FLATTENED_FIXTURE.replace(
            "\"@storage\": \"flattened\" }",
            "\"@storage\": \"flattened\", \"@flattenedColumnPrefix\": \"st_\" } },\n"
                + "                { \"field.string\": { \"name\": \"shipToStreet\" }");
        String src = emit(model, "acme/ship/ShipmentNames.java", Map.of());

        // The field's constant wins; the model generates, as it did before member constants.
        assertTrue(src, src.contains("public static final String SHIP_TO_STREET_COLUMN = \"ship_to_street\";"));
        assertFalse(src, src.contains("\"st_street\""));
        assertTrue(src, src.contains("public static final String SHIP_TO_POSTAL_CODE_COLUMN = \"st_ZIP\";"));
    }

    @Test
    public void aChildThatRedeclaresAFlattenedFieldAsJsonbDoesNotInheritItsMemberConstants() throws IOException {
        String model = """
            {
              "metadata.root": { "package": "acme::ship", "children": [
                { "object.value": { "name": "Address", "children": [
                    { "field.string": { "name": "street" } }
                ] } },
                { "object.entity": { "name": "Base", "abstract": true, "children": [
                    { "field.object": { "name": "shipTo", "@objectRef": "Address", "@storage": "flattened" } }
                ] } },
                { "object.entity": { "name": "Order", "extends": "acme::ship::Base", "children": [
                    { "source.rdb":   { "@table": "orders" } },
                    { "field.long":   { "name": "id" } },
                    { "field.object": { "name": "shipTo", "@objectRef": "Address", "@storage": "jsonb" } },
                    { "identity.primary": { "@fields": ["id"], "@generation": "increment" } }
                ] } }
              ] }
            }""";
        String src = emit(model, "acme/ship/OrderNames.java", Map.of());

        // Extending BaseNames would make BaseNames.SHIP_TO_STREET_COLUMN reachable as
        // OrderNames.SHIP_TO_STREET_COLUMN, naming a column `orders` does not have.
        assertTrue(src, src.contains("public abstract class OrderNames {"));
        assertFalse(src, src.contains("SHIP_TO_STREET_COLUMN"));
        assertTrue(src, src.contains("public static final String SHIP_TO_COLUMN = \"ship_to\";"));
    }

    /**
     * The cross-port naming corpus: every {@code <Object>.<field>.<member>} key is a flattened
     * column, and the names artifact must carry each one as {@code <FIELD>_<MEMBER>_COLUMN}
     * holding exactly the column {@code meta migrate} creates, under every naming rule.
     */
    /**
     * The corpus's application-registered strategies (ADR-0058 Amendment 1), registered through
     * {@link com.metaobjects.database.NamingStrategies} the way an application does, each
     * delegating to the built-in it names. Idempotent.
     */
    static void registerCorpusStrategies(com.fasterxml.jackson.databind.JsonNode corpus) {
        for (com.fasterxml.jackson.databind.JsonNode s : corpus.get("strategies")) {
            String name = s.get("name").asText();
            String prefix = s.has("prefix") ? s.get("prefix").asText() : "";
            java.util.Set<String> upper = new java.util.HashSet<>();
            if (s.has("upperCase")) for (com.fasterxml.jackson.databind.JsonNode u : s.get("upperCase")) upper.add(u.asText());
            if ("columns".equals(s.get("for").asText())) {
                com.metaobjects.database.NamingStrategies.NamingFunction inner =
                    com.metaobjects.database.NamingStrategies.column(s.get("delegate").asText());
                com.metaobjects.database.NamingStrategies.registerColumns(name,
                    n -> upper.contains(n) ? n.toUpperCase(java.util.Locale.ROOT) : prefix + inner.apply(n));
            } else {
                com.metaobjects.database.NamingStrategies.NamingFunction inner =
                    com.metaobjects.database.NamingStrategies.table(s.get("delegate").asText());
                com.metaobjects.database.NamingStrategies.registerTables(name,
                    n -> upper.contains(n) ? n.toUpperCase(java.util.Locale.ROOT) : prefix + inner.apply(n));
            }
        }
    }

    @Test
    public void everyFlattenedColumnInTheNamingCorpusIsAConstant() throws IOException {
        Path dir = Path.of("").toAbsolutePath();
        while (dir != null && !Files.isDirectory(dir.resolve("fixtures"))) dir = dir.getParent();
        assertNotNull("could not locate the repository fixtures/ directory", dir);
        Path corpus = dir.resolve("fixtures/naming-conformance/physical-names");
        String model = Files.readString(corpus.resolve("meta.naming.json"));
        com.fasterxml.jackson.databind.JsonNode corpusDoc = new com.fasterxml.jackson.databind.ObjectMapper()
            .readTree(corpus.resolve("cases.json").toFile());
        registerCorpusStrategies(corpusDoc);
        com.fasterxml.jackson.databind.JsonNode cases = corpusDoc.get("cases");
        for (com.fasterxml.jackson.databind.JsonNode c : cases) {
            com.fasterxml.jackson.databind.JsonNode naming = c.get("naming");
            String columnsRule = naming != null && naming.has("columns") ? naming.get("columns").asText() : "snake_case";
            String src = emit(model, "acme/naming/ShipmentNames.java", Map.of(), columnsRule);
            var it = c.get("columns").fields();
            while (it.hasNext()) {
                var e = it.next();
                String[] parts = e.getKey().split("\\.");
                if (parts.length != 3 || !parts[0].equals("Shipment")) continue;
                String member = SpringNamesGenerator.namesMember(parts[1]) + "_"
                    + SpringNamesGenerator.namesMember(parts[2]) + "_COLUMN";
                String decl = "public static final String " + member + " = \"" + e.getValue().asText() + "\";";
                assertTrue(c.get("name").asText() + ": " + decl + "\n" + src, src.contains(decl));
            }
        }
    }

    @Test
    public void scheduledJobsEmitSystemJobsConstantsAndCompile() throws IOException {
        String model = """
            {
              "metadata.root": { "package": "acme::parcels", "children": [
                { "system.software": { "name": "Parcels", "children": [
                  { "app.job": { "name": "manifestExport", "@schedule": "30 17 * * *", "@timeZone": "America/New_York" } },
                  { "app.job": { "name": "nightlyCleanup", "@schedule": "0 3 * * *" } },
                  { "app.job": { "name": "manualBackfill" } }
                ] } }
              ] }
            }""";
        Path outDir = tempFolder.newFolder().toPath();
        Path workspace = tempFolder.newFolder().toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "parcels-jobs", model);
        SpringNamesGenerator gen = new SpringNamesGenerator();
        gen.setArgs(Map.of("outputDir", outDir.toString()));
        gen.execute(loader);

        Path jobsFile = outDir.resolve("acme/parcels/ParcelsJobs.java");
        assertTrue("expected ParcelsJobs.java", Files.exists(jobsFile));
        String src = Files.readString(jobsFile, StandardCharsets.UTF_8);
        assertTrue(src, src.contains("public final class ParcelsJobs {"));
        assertTrue(src, src.contains("public static final class ManifestExport {"));
        assertTrue(src, src.contains("public static final String NAME = \"manifestExport\";"));
        assertTrue(src, src.contains("public static final String SCHEDULE = \"30 17 * * *\";"));
        assertTrue(src, src.contains("public static final String TIME_ZONE = \"America/New_York\";"));
        assertTrue(src, src.contains("public static final class NightlyCleanup {"));
        assertTrue(src, src.contains("public static final String TIME_ZONE = \"UTC\";"));
        assertFalse(src, src.contains("ManualBackfill"));

        JavaCompiler compiler = ToolProvider.getSystemJavaCompiler();
        assertNotNull(compiler);
        DiagnosticCollector<JavaFileObject> diags = new DiagnosticCollector<>();
        try (var fm = compiler.getStandardFileManager(diags, null, StandardCharsets.UTF_8)) {
            Iterable<? extends JavaFileObject> units = fm.getJavaFileObjectsFromFiles(List.of(jobsFile.toFile()));
            Boolean ok = compiler.getTask(null, fm, diags, List.of("-d", tempFolder.newFolder().toString()), null, units).call();
            assertTrue("ParcelsJobs.java failed to compile: " + diags.getDiagnostics(), Boolean.TRUE.equals(ok));
        }
    }
}
