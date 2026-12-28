package com.metaobjects.config;

import com.metaobjects.MetaDataException;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.object.MetaObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Optional;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/** Config parsing and discovery for {@code "timers": { "generate": true|false }} in {@code .metaobjects/config.json}. */
public class TimersSettingsTest {

    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    private static final String MODEL = """
        { "metadata.root": { "package": "acme::shipping", "children": [
          { "object.entity": { "name": "Shipment", "children": [
            { "source.rdb": { "@table": "shipments" } },
            { "field.long": { "name": "id" } },
            { "identity.primary": { "name": "pk", "@fields": "id" } }
          ]}}
        ]}}
        """;

    @Test
    public void absentEmptyAndFalseAreOffAndTrueIsOn() {
        assertFalse(NeutralConfig.parse("{\"schema_version\":1}", "a").getTimersSettings().generate());
        assertFalse(NeutralConfig.parse("{\"schema_version\":1,\"timers\":{}}", "b").getTimersSettings().generate());
        assertFalse(NeutralConfig.parse("{\"schema_version\":1,\"timers\":{\"generate\":false}}", "c").getTimersSettings().generate());
        assertTrue(NeutralConfig.parse("{\"schema_version\":1,\"timers\":{\"generate\":true}}", "d").getTimersSettings().generate());
    }

    @Test
    public void refusesInvalidTimersBlockOrKeysOrValues() {
        assertThrows(MetaDataException.class, () -> NeutralConfig.parse("{\"schema_version\":1,\"timers\":true}", "a"));
        assertThrows(MetaDataException.class, () -> NeutralConfig.parse("{\"schema_version\":1,\"timers\":{\"enabled\":true}}", "b"));
        assertThrows(MetaDataException.class, () -> NeutralConfig.parse("{\"schema_version\":1,\"timers\":{\"generate\":\"yes\"}}", "c"));
    }

    @Test
    public void loaderDiscoveryAndProjectSettingsApplyToRootAndChildren() throws Exception {
        Path project = tempFolder.newFolder("proj").toPath();
        Files.createDirectories(project.resolve(".metaobjects"));
        Files.createDirectories(project.resolve("metaobjects"));
        Files.writeString(project.resolve(".metaobjects/config.json"),
            "{\"schema_version\":1,\"timers\":{\"generate\":true}}", StandardCharsets.UTF_8);
        Path model = project.resolve("metaobjects/meta.shipping.json");
        Files.writeString(model, MODEL, StandardCharsets.UTF_8);

        MetaDataLoader fromDir = MetaDataLoader.fromDirectory("dir-test", project.resolve("metaobjects"));
        MetaObject entity = fromDir.getMetaObjectByName("acme::shipping::Shipment");
        assertTrue(fromDir.getRoot().getTimersSettings().generate());
        assertTrue(TimersSettings.of(entity).generate());

        MetaDataLoader fromUri = MetaDataLoader.fromUris("uri-test", List.of(model.toUri()));
        assertTrue(fromUri.getRoot().getTimersSettings().generate());

        ProjectSettings.apply(fromDir.getRoot(), Optional.empty());
        assertFalse(TimersSettings.of(entity).generate());
    }
}
