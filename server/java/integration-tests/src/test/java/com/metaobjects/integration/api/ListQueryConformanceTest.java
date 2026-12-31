package com.metaobjects.integration.api;

import com.metaobjects.testsupport.Proof;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.generator.spring.SpringFilterAllowlistGenerator;
import com.metaobjects.generator.spring.runtime.ListQuery;
import com.metaobjects.generator.spring.runtime.ListQueryParser;
import com.metaobjects.generator.spring.runtime.ListQueryRules;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.fail;

/**
 * The {@code list-query-conformance} corpus: each query string, parsed against the rules the
 * GENERATED filter allowlist carries, gives the corpus's parsed form or its exact error body.
 */
final class ListQueryConformanceTest {

    @TempDir
    static Path tmp;

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static Path corpus;
    private static ListQueryRules rules;

    @BeforeAll
    static void generateRules() throws Exception {
        corpus = ApiContractScenarioLoader.findCorpusRoot().getParent().resolve("list-query-conformance");
        Path src = Files.createDirectory(tmp.resolve("src"));
        Path classes = Files.createDirectory(tmp.resolve("classes"));
        ListQuerySources.generate(new SpringFilterAllowlistGenerator(),
            ListQuerySources.load(corpus.resolve("meta.json"), "list-query-conformance"), src, Map.of());
        ListQuerySources.compile(src, classes);
        try (URLClassLoader loader = new URLClassLoader(new URL[]{ classes.toUri().toURL() },
                ListQueryConformanceTest.class.getClassLoader())) {
            rules = (ListQueryRules) loader.loadClass("acme.desk.TicketFilterAllowlist").getField("RULES").get(null);
        }
    }

    @Test
    void everyCaseParsesAsTheCorpusSays() throws Exception {
        JsonNode cases = MAPPER.readTree(corpus.resolve("cases.json").toFile()).get("cases");
        List<String> failures = new ArrayList<>();
        for (JsonNode c : cases) {
            ListQueryParser.Result result = ListQueryParser.parse(c.get("query").asText(), rules);
            Object got = result.error() != null ? Map.of("error", result.error()) : Map.of("list", shape(result.query()));
            // Both sides read back from text, so 2 and 2L are one number.
            JsonNode actual = MAPPER.readTree(MAPPER.writeValueAsString(got));
            if (!c.get("expect").equals(actual)) {
                failures.add(c.get("name").asText() + ": expected " + c.get("expect") + " but was " + actual);
            } else {
                Proof.proveCase("list-query-conformance/cases#" + c.get("name").asText());
            }
        }
        if (!failures.isEmpty()) {
            fail(failures.size() + " of " + cases.size() + " cases failed:\n" + String.join("\n", failures));
        }
        assertFalse(cases.isEmpty(), "the corpus was read");
    }

    private static Map<String, Object> shape(ListQuery query) {
        Map<String, Object> out = new LinkedHashMap<>();
        if (query.filter() != null) out.put("filter", node(query.filter()));
        if (query.search() != null) {
            out.put("search", Map.of("term", query.search().term(), "fields", query.search().fields()));
        }
        if (!query.sort().isEmpty()) {
            out.put("sort", sortShape(query.sort().get(0)));
            if (query.sort().size() > 1) {
                List<Map<String, String>> thenBy = new ArrayList<>();
                for (int i = 1; i < query.sort().size(); i++) {
                    thenBy.add(sortShape(query.sort().get(i)));
                }
                out.put("thenBy", thenBy);
            }
        }
        if (query.limit() != null) out.put("limit", query.limit());
        if (query.offset() != null) out.put("offset", query.offset());
        if (query.withMore()) out.put("withMore", true);
        if (query.withNext()) out.put("withNext", true);
        if (query.after() != null) out.put("after", query.after());
        return out;
    }

    private static Map<String, String> sortShape(ListQuery.Sort s) {
        Map<String, String> m = new LinkedHashMap<>();
        m.put("field", s.field());
        m.put("order", s.order());
        if (s.textCase() != null) m.put("textCase", s.textCase());
        return m;
    }

    private static Object node(ListQuery.Node node) {
        if (node instanceof ListQuery.And and) return Map.of("and", and.nodes().stream().map(ListQueryConformanceTest::node).toList());
        if (node instanceof ListQuery.Or or) return Map.of("or", or.nodes().stream().map(ListQueryConformanceTest::node).toList());
        ListQuery.Leaf leaf = (ListQuery.Leaf) node;
        return Map.of("field", leaf.field(), "op", leaf.op(), "value", leaf.value());
    }
}
