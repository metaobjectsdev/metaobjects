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
 * Locates the {@code key-types} sub-corpus
 * ({@code fixtures/api-contract-conformance/key-types/}): entities keyed by a uuid, a string and an
 * int, each with a client-assigned key. The seed is keyed by table name.
 */
final class KeyTypesCorpus {
    private KeyTypesCorpus() {}

    private static final ObjectMapper MAPPER = new ObjectMapper();

    static Path root() {
        return ApiContractScenarioLoader.findCorpusRoot().resolve("key-types");
    }

    static Path scenariosDir() {
        return root().resolve("scenarios");
    }

    /** The rows of one table from {@code key-types/seed.json}. */
    @SuppressWarnings("unchecked")
    static List<Map<String, Object>> seedRows(String table) {
        try {
            String text = Files.readString(root().resolve("seed.json"), StandardCharsets.UTF_8);
            Object rows = MAPPER.readValue(text, Map.class).get(table);
            if (!(rows instanceof List<?>))
                throw new IllegalStateException("key-types/seed.json: missing '" + table + "' array");
            return (List<Map<String, Object>>) rows;
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
