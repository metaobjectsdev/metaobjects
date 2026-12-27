package com.metaobjects.integration.api;

import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

/**
 * Locates the {@code extended} sub-corpus ({@code fixtures/api-contract-conformance/extended/}): an
 * entity, and an object that extends it, is stored in its table and adds a view. Seeded by table name.
 */
final class ExtendedCorpus {
    private ExtendedCorpus() {}

    private static final ObjectMapper MAPPER = new ObjectMapper();

    static Path root() {
        return ApiContractScenarioLoader.findCorpusRoot().resolve("extended");
    }

    static Path scenariosDir() {
        return root().resolve("scenarios");
    }

    /** The rows of one table from {@code extended/seed.json}. */
    @SuppressWarnings("unchecked")
    static List<Map<String, Object>> seedRows(String table) {
        try {
            String text = Files.readString(root().resolve("seed.json"), StandardCharsets.UTF_8);
            Object rows = MAPPER.readValue(text, Map.class).get(table);
            if (!(rows instanceof List<?>))
                throw new IllegalStateException("extended/seed.json: missing '" + table + "' array");
            return (List<Map<String, Object>>) rows;
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
