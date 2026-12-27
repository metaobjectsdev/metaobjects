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
 * Locates the {@code groups} sub-corpus ({@code fixtures/api-contract-conformance/groups/}):
 * ADR-0075 reserved {@code create}/{@code update} view groups and view validators across entities,
 * inherited groups, write-through extended objects, and entities without groups.
 */
final class GroupsCorpus {
    private GroupsCorpus() {}

    private static final ObjectMapper MAPPER = new ObjectMapper();

    static Path root() {
        return ApiContractScenarioLoader.findCorpusRoot().resolve("groups");
    }

    static Path scenariosDir() {
        return root().resolve("scenarios");
    }

    @SuppressWarnings("unchecked")
    static List<Map<String, Object>> seedRows(String table) {
        try {
            String text = Files.readString(root().resolve("seed.json"), StandardCharsets.UTF_8);
            Object rows = MAPPER.readValue(text, Map.class).get(table);
            if (!(rows instanceof List<?>))
                throw new IllegalStateException("groups/seed.json: missing '" + table + "' array");
            return (List<Map<String, Object>>) rows;
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
