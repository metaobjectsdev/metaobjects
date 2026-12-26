package com.metaobjects.generator.spring;

import com.metaobjects.generator.GeneratorException;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.uri.URIHelper;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

@DisplayName("ADR-0075 write groups — Spring codegen rules")
final class WriteGroupsTest {

    @TempDir
    Path tempDir;

    private MetaDataLoader loadJson(String fileName, String json) throws Exception {
        Path file = tempDir.resolve(fileName);
        Files.writeString(file, json);
        URI uri = URIHelper.toURI("model:file:" + file.toAbsolutePath().toString().replace('\\', '/'));
        MetaDataLoader loader = new MetaDataLoader(
            LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL,
            "write-groups-test");
        loader.setSourceURIs(List.of(uri));
        loader.init();
        return loader;
    }

    @Test
    void refusesWhenCreateGroupOmitsRequiredCallerSuppliedField() throws Exception {
        MetaDataLoader loader = loadJson("missing-req.json", """
            {
              "metadata.root": {
                "package": "acme::wg",
                "children": [
                  { "object.entity": {
                    "name": "Account",
                    "children": [
                      { "source.rdb":       { "@table": "accounts" } },
                      { "field.long":       { "name": "id" } },
                      { "field.string":     { "name": "name", "@required": true, "@maxLength": 80 } },
                      { "field.string":     { "name": "email", "@required": true, "@maxLength": 120 } },
                      { "identity.primary": { "name": "id", "@fields": "id", "@generation": "increment" } },
                      { "group.views":      { "name": "create", "@views": ["name"] } }
                    ]
                  }}
                ]
              }
            }
            """);

        Path outDir = tempDir.resolve("out-missing");
        SpringControllerGenerator gen = new SpringControllerGenerator();
        gen.setArgs(Map.of("outputDir", outDir.toString()));

        GeneratorException ex = assertThrows(GeneratorException.class, () -> gen.execute(loader));
        String msg = ex.getMessage();
        assertTrue(msg.contains("Account"), "message should name entity: " + msg);
        assertTrue(msg.contains("email"), "message should name field: " + msg);
        assertTrue(msg.contains("create"), "message should name create group: " + msg);
    }

    @Test
    void acceptsWhenOmittedRequiredFieldsHaveDefaultOrDbDefaultOrAutoSet() throws Exception {
        MetaDataLoader loader = loadJson("covered-req.json", """
            {
              "metadata.root": {
                "package": "acme::wg",
                "children": [
                  { "object.entity": {
                    "name": "Ticket",
                    "children": [
                      { "source.rdb":       { "@table": "tickets" } },
                      { "field.long":       { "name": "id" } },
                      { "field.string":     { "name": "title", "@required": true, "@maxLength": 80 } },
                      { "field.string":     { "name": "status", "@required": true, "@default": "open", "@maxLength": 20 } },
                      { "field.string":     { "name": "source", "@required": true, "@dbDefault": "'api'", "@maxLength": 20 } },
                      { "field.timestamp":  { "name": "createdAt", "@required": true, "@autoSet": "onCreate" } },
                      { "identity.primary": { "name": "id", "@fields": "id", "@generation": "increment" } },
                      { "group.views":      { "name": "create", "@views": ["title"] } }
                    ]
                  }}
                ]
              }
            }
            """);

        Path outDir = tempDir.resolve("out-covered");
        SpringControllerGenerator gen = new SpringControllerGenerator();
        gen.setArgs(Map.of("outputDir", outDir.toString()));
        assertDoesNotThrow(() -> gen.execute(loader));
    }
}
