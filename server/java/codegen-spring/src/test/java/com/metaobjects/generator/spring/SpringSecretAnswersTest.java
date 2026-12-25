package com.metaobjects.generator.spring;

import com.metaobjects.generator.Generator;
import com.metaobjects.generator.GeneratorException;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/**
 * An object inside an answer, and a value object an operation answers, is sent whole: a
 * {@code @secret} member there refuses the generator that would send it, and only that one. An
 * entity's own credential is left out of every answer and of the record's text.
 */
public class SpringSecretAnswersTest extends SharedRegistryTestBase {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    private static final String CONTACT = """
        { "object.value": { "name": "Contact", "children": [
            { "field.string": { "name": "city" } },
            { "field.string": { "name": "pin", "@secret": true } } ] } }""";

    private static String entity(String name, String... fields) {
        return """
            { "object.entity": { "name": "%s", "children": [
                { "source.rdb": { "@table": "t_%s" } },
                { "field.long": { "name": "id" } },
                %s
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } } ] } }"""
            .formatted(name, name.toLowerCase(), String.join(",\n", fields) + (fields.length == 0 ? "" : ","));
    }

    private static String operation(String name, String path, String output, boolean many) {
        return """
            { "api.operational": { "name": "Ops%s", "children": [
                { "operation.query": { "name": "%s", "@outputRef": "%s", "@many": %s, "@public": true, "children": [
                    { "binding.rest": { "@method": "GET", "@path": "%s" } } ] } } ] } }"""
            .formatted(name, name, output, many, path);
    }

    private MetaDataLoader load(String... objects) throws Exception {
        return SpringTestFixtures.loadFixture(tmp.newFolder().toPath(), "secret-answers",
            "{ \"metadata.root\": { \"package\": \"acme::secrets\", \"children\": [" + String.join(",\n", objects) + "] } }");
    }

    private Path run(MetaDataLoader loader, Generator... generators) throws Exception {
        Path out = tmp.newFolder().toPath();
        for (Generator g : generators) {
            g.setArgs(Map.of("outputDir", out.toString()));
            g.execute(loader);
        }
        return out;
    }

    private void refuses(Generator generator, String subject, String member, String object, String path, String... objects)
            throws Exception {
        MetaDataLoader loader = load(objects);
        GeneratorException e = assertThrows(GeneratorException.class, () -> run(loader, generator));
        assertEquals(subject + " would send the @secret member \"" + member + "\" of \"" + object + "\" (" + path
            + "): an object inside an answer, or a value object, is sent whole. Move the secret to the entity, as a field"
            + " of its own, where the generated routes leave it out.", e.getMessage());
    }

    @Test
    public void rowsHoldingASecretMemberAreRefusedAtAnyDepth() throws Exception {
        String single = "{ \"field.object\": { \"name\": \"contact\", \"@objectRef\": \"Contact\", \"@storage\": \"jsonb\" } }";
        String array = "{ \"field.object\": { \"name\": \"contacts\", \"isArray\": true, \"@objectRef\": \"Contact\", \"@storage\": \"jsonb\" } }";
        String map = "{ \"field.map\": { \"name\": \"contacts\", \"@objectRef\": \"Contact\" } }";
        SpringControllerGenerator g = new SpringControllerGenerator();
        refuses(g, "\"Account\"", "pin", "Contact", "Account.contact.pin", CONTACT, entity("Account", single));
        refuses(g, "\"Account\"", "pin", "Contact", "Account.contacts.pin", CONTACT, entity("Account", array));
        refuses(g, "\"Account\"", "pin", "Contact", "Account.contacts.pin", CONTACT, entity("Account", map));
        String box = "{ \"object.value\": { \"name\": \"Box\", \"children\": [ " + single + " ] } }";
        refuses(g, "\"Account\"", "pin", "Contact", "Account.box.contact.pin", CONTACT, box,
            entity("Account", single.replace("\"contact\"", "\"box\"").replace("Contact", "Box")));
        String node = "{ \"object.value\": { \"name\": \"Node\", \"children\": ["
            + " { \"field.object\": { \"name\": \"next\", \"@objectRef\": \"Node\" } },"
            + " { \"field.string\": { \"name\": \"pin\", \"@secret\": true } } ] } }";
        refuses(g, "\"Account\"", "pin", "Node", "Account.node.pin", node,
            entity("Account", single.replace("\"contact\"", "\"node\"").replace("Contact", "Node")));
    }

    @Test
    public void generatingWhatSendsNothingStaysAllowed_andAStrippedObjectIsNotRefused() throws Exception {
        String field = "{ \"field.object\": { \"name\": \"contact\", \"@objectRef\": \"Contact\", \"@storage\": \"jsonb\" } }";
        Path out = run(load(CONTACT, entity("Account", field)), new SpringDtoGenerator(), new SpringValueObjectGenerator());
        String contact = Files.readString(out.resolve("acme/secrets/Contact.java"));
        assertTrue(contact, contact.contains("return \"Contact[\"") && contact.contains("+ \"city=\" + city"));
        assertFalse("the text form leaves the secret out; saw:\n" + contact, contact.contains("pin=\""));

        String stripped = field.replace("\"@storage\"", "\"@secret\": true, \"@storage\"");
        String controller = Files.readString(run(load(CONTACT, entity("Account", stripped)), new SpringControllerGenerator())
            .resolve("acme/secrets/AccountController.java"));
        assertTrue(controller, controller.contains("redactAll(rows, \"contact\")"));
    }

    @Test
    public void aRelationIsRefusedForItsTargetsRows() throws Exception {
        String contact = "{ \"field.object\": { \"name\": \"contact\", \"@objectRef\": \"Contact\", \"@storage\": \"jsonb\" } }";
        String membership = """
            { "object.entity": { "name": "Membership", "children": [
                { "source.rdb": { "@table": "memberships" } },
                { "field.long": { "name": "teamId" } }, { "field.long": { "name": "accountId" } },
                { "identity.primary": { "name": "pk", "@fields": ["teamId", "accountId"] } },
                { "identity.reference": { "name": "team", "@fields": ["teamId"], "@references": "Team" } },
                { "identity.reference": { "name": "account", "@fields": ["accountId"], "@references": "Account" } } ] } }""";
        String accounts = "{ \"relationship.association\": { \"name\": \"accounts\", \"@cardinality\": \"many\","
            + " \"@objectRef\": \"Account\", \"@through\": \"Membership\" } }";
        refuses(new SpringControllerGenerator(), "\"Team.accounts\"", "pin", "Contact", "Account.contact.pin",
            CONTACT, entity("Team", accounts), membership, entity("Account", contact));
    }

    @Test
    public void anOperationRefusesAValueObjectsSecret_andLeavesAnEntitysOut() throws Exception {
        String grant = CONTACT.replace("Contact", "Grant");
        refuses(new SpringServiceRoutesGenerator(), "operation \"getGrant\"", "pin", "Grant", "Grant.pin",
            grant, operation("getGrant", "/grant", "Grant", false));

        MetaDataLoader loader = load(entity("Account", "{ \"field.string\": { \"name\": \"pinHash\", \"@secret\": true } }"),
            operation("current", "/current/{id}", "Account", false), operation("recent", "/recent", "Account", true));
        Path out = run(loader, new SpringDtoGenerator(), new SpringValueObjectGenerator(), new SpringServiceGenerator(),
            new SpringServiceRoutesGenerator());
        String routes = Files.readString(out.resolve("acme/secrets/SecretsServiceRoutes.java"));
        assertTrue(routes, routes.contains("return ResponseEntity.ok(redact(service.current("));
        assertTrue(routes, routes.contains("return ResponseEntity.ok(redactAll(service.recent("));
        String dto = Files.readString(out.resolve("acme/secrets/AccountDto.java"));
        assertFalse("the text form leaves the secret out; saw:\n" + dto, dto.contains("pinHash=\""));
        SpringTestFixtures.compileGenerated(out, tmp.newFolder().toPath());
    }
}
