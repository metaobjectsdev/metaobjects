package com.metaobjects.generator.spring;

import com.metaobjects.generator.util.CrudPermissions;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.InMemoryStringSource;
import com.metaobjects.loader.MetaDataSource;
import com.metaobjects.modelrules.ModelRuleContext;
import com.metaobjects.modelrules.ModelRuleFinding;
import com.metaobjects.object.AppendOnly;
import com.metaobjects.object.AppendOnlyCascadeDeleteRule;
import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.stream.Stream;
import com.metaobjects.testsupport.Proof;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * ADR-0074: {@code @appendOnly} in Java codegen and model rules.
 * Drives {@code fixtures/codegen-noop/append-only/} ({@code without/} vs {@code with/}),
 * plus TPH shared-table, inherited {@code @appendOnly}, and {@link AppendOnlyCascadeDeleteRule}.
 */
public class SpringAppendOnlyTest extends SharedRegistryTestBase {

    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    private static Path fixtureDir() {
        Path p = Path.of("").toAbsolutePath();
        while (p != null && !Files.isDirectory(p.resolve("fixtures/codegen-noop/append-only"))) {
            p = p.getParent();
        }
        if (p == null) throw new IllegalStateException("could not locate fixtures/codegen-noop/append-only");
        return p.resolve("fixtures/codegen-noop/append-only");
    }

    private Map<String, String> generateAll(MetaDataLoader loader) throws Exception {
        Path out = tempFolder.newFolder().toPath();
        for (com.metaobjects.generator.Generator g : List.of(
                new SpringDtoGenerator(),
                new SpringRepositoryGenerator(),
                new SpringFilterAllowlistGenerator(),
                new SpringControllerGenerator())) {
            g.setArgs(Map.of("outputDir", out.toString()));
            g.execute(loader);
        }
        Map<String, String> files = new TreeMap<>();
        try (Stream<Path> s = Files.walk(out)) {
            for (Path p : s.filter(Files::isRegularFile).toList()) {
                files.put(out.relativize(p).toString().replace('\\', '/'),
                    Files.readString(p, StandardCharsets.UTF_8));
            }
        }
        return files;
    }

    @Test
    public void codegenNoopFixtureKeepsNoteByteIdenticalAndDropsEntryUpdateAndDelete() throws Exception {
        Path dir = fixtureDir();
        MetaDataLoader without = MetaDataLoader.fromDirectory("without", dir.resolve("without"));
        MetaDataLoader withWord = MetaDataLoader.fromDirectory("with", dir.resolve("with"));

        Map<String, String> off = generateAll(without);
        Map<String, String> on = generateAll(withWord);

        // Every file for Note (without @appendOnly) is byte-identical.
        for (Map.Entry<String, String> e : off.entrySet()) {
            if (e.getKey().contains("Note")) {
                assertEquals(e.getKey(), e.getValue(), on.get(e.getKey()));
            }
        }

        // Entry drops EntryPatch.java, repository update/patch/delete, and answers 405 in controller.
        assertFalse(on.keySet().stream().anyMatch(k -> k.endsWith("EntryPatch.java")));

        String repo = on.entrySet().stream()
            .filter(e -> e.getKey().endsWith("EntryRepository.java")).findFirst().orElseThrow().getValue();
        assertTrue(repo.contains("create("));
        assertFalse(repo.contains("update("));
        assertFalse(repo.contains("patch("));
        assertFalse(repo.contains("delete("));

        String controller = on.entrySet().stream()
            .filter(e -> e.getKey().endsWith("EntryController.java")).findFirst().orElseThrow().getValue();
        assertTrue(controller.contains("@PostMapping"));
        assertTrue(controller.contains("method_not_allowed"));
        assertTrue(controller.contains("METHOD_NOT_ALLOWED"));
        assertFalse(controller.contains("repository.patch("));
        assertFalse(controller.contains("repository.delete("));

        assertEquals(Set.of(
                "acme::ledger.Entry.list", "acme::ledger.Entry.get", "acme::ledger.Entry.create",
                "acme::ledger.Note.list", "acme::ledger.Note.get", "acme::ledger.Note.create",
                "acme::ledger.Note.update", "acme::ledger.Note.delete"),
            CrudPermissions.permissionsByPackage(withWord).get("acme::ledger"));
        Proof.proveCase("codegen-noop/append-only");
    }

    @Test
    public void sharedTableTphAndInheritedAppendOnlyDropUpdatesAndDeletes() throws Exception {
        String model = """
            { "metadata.root": { "package": "acme", "children": [
              { "object.entity": { "name": "BaseEvent", "@discriminator": "kind", "children": [
                { "source.rdb": { "@table": "events" } },
                { "field.long": { "name": "id" } },
                { "field.enum": { "name": "kind", "@required": true, "@values": ["LOGIN", "LOGOUT"] } },
                { "identity.primary": { "name": "pk", "@fields": "id", "@generation": "increment" } }
              ]}},
              { "object.entity": { "name": "Login", "extends": "BaseEvent", "@discriminatorValue": "LOGIN", "@appendOnly": true, "children": [
                { "field.string": { "name": "actor", "@required": true } }
              ]}},
              { "object.entity": { "name": "Logout", "extends": "BaseEvent", "@discriminatorValue": "LOGOUT", "children": [
                { "field.string": { "name": "reason" } }
              ]}}
            ]}}
            """;
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL, "tph-append-only");
        loader.init();
        loader.load(List.of(new InMemoryStringSource(model, "meta.events.json", MetaDataSource.MetaDataFormat.JSON)));
        assertTrue(AppendOnly.isAppendOnly(loader.getMetaObjectByName("acme::BaseEvent")));
        assertTrue(AppendOnly.isAppendOnly(loader.getMetaObjectByName("acme::Login")));
        assertTrue(AppendOnly.isAppendOnly(loader.getMetaObjectByName("acme::Logout")));

        assertEquals(Set.of(
                "acme.BaseEvent.list", "acme.BaseEvent.get",
                "acme.Login.list", "acme.Login.get", "acme.Login.create",
                "acme.Logout.list", "acme.Logout.get", "acme.Logout.create"),
            CrudPermissions.permissionsByPackage(loader).get("acme"));

        Map<String, String> files = generateAll(loader);
        assertFalse(files.keySet().stream().anyMatch(k -> k.endsWith("Patch.java")));
        String repo = files.get("acme/BaseEventRepository.java");
        assertTrue(repo.contains("createWithType("));
        assertFalse(repo.contains("updateByIdAndType("));
        assertFalse(repo.contains("patchByIdAndType("));
        assertFalse(repo.contains("deleteByIdAndType("));
        String ctrl = files.get("acme/BaseEventController.java");
        assertTrue(ctrl.contains("method_not_allowed"));
        assertFalse(ctrl.contains("patchByIdAndType("));
        assertFalse(ctrl.contains("deleteByIdAndType("));
    }

    @Test
    public void cascadeDeleteRuleAdvisesWithoutError() {
        String model = """
            { "metadata.root": { "package": "acme", "children": [
              { "object.entity": { "name": "Account", "children": [
                { "field.long": { "name": "id" } },
                { "identity.primary": { "name": "pk", "@fields": "id" } },
                { "relationship.composition": { "name": "entries", "@objectRef": "AuditEntry", "@cardinality": "many" } }
              ]}},
              { "object.entity": { "name": "AuditEntry", "@appendOnly": true, "children": [
                { "field.long": { "name": "id" } },
                { "field.long": { "name": "accountId", "@required": true } },
                { "identity.primary": { "name": "pk", "@fields": "id" } },
                { "identity.reference": { "name": "accountRef", "@fields": "accountId", "@references": "Account" } }
              ]}}
            ]}}
            """;
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL, "cascade-append-only");
        loader.init();
        loader.load(List.of(new InMemoryStringSource(model, "meta.audit.json", MetaDataSource.MetaDataFormat.JSON)));
        List<ModelRuleFinding> findings = AppendOnlyCascadeDeleteRule.INSTANCE.check(loader.getRoot(), ModelRuleContext.EMPTY);
        assertEquals(1, findings.size());
        assertEquals(ModelRuleFinding.WARN, findings.get(0).severity());
        assertEquals(AppendOnlyCascadeDeleteRule.WARN_APPEND_ONLY_CASCADE_DELETE, findings.get(0).code());
    }

    @Test
    public void anExtensionWithOnlyAReplicaViewSharesItsBasesTable() throws Exception {
        String word = "\"@appendOnly\": true, ";
        for (String table : List.of("\"@table\": \"orders\", ", "")) {
            for (boolean onBase : new boolean[] {true, false}) {
                String model = """
            { "metadata.root": { "package": "acme", "children": [
              { "object.entity": { "name": "Order", %s"children": [
                { "source.rdb": { %s"name": "store" } },
                { "field.long": { "name": "id" } },
                { "field.string": { "name": "code", "@required": true } },
                { "identity.primary": { "name": "pk", "@fields": "id", "@generation": "increment" } }
              ]}},
              { "object.entity": { "name": "OrderListing", "extends": "Order", %s"children": [
                { "source.rdb": { "name": "listing", "@role": "replica", "@kind": "view", "@view": "v_order_listing" } }
              ]}}
            ]}}
            """.formatted(onBase ? word : "", table, onBase ? "" : word);
                MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true),
                    MetaDataLoader.SUBTYPE_MANUAL, "replica-append-only-" + onBase + table.isEmpty());
                loader.init();
                loader.load(List.of(new InMemoryStringSource(model, "meta.orders.json", MetaDataSource.MetaDataFormat.JSON)));
                assertTrue(AppendOnly.isAppendOnly(loader.getMetaObjectByName("acme::Order")));
                assertTrue(AppendOnly.isAppendOnly(loader.getMetaObjectByName("acme::OrderListing")));
                String repo = generateAll(loader).get("acme/OrderRepository.java");
                assertTrue(repo.contains("create("));
                assertFalse(repo.contains("patch("));
                assertFalse(repo.contains("delete("));
            }
        }
    }
}
