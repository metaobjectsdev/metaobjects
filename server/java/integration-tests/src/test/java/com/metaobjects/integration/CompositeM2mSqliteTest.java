package com.metaobjects.integration;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.generator.spring.SpringM2mSupport;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.uri.URIHelper;
import com.metaobjects.manager.ObjectConnection;
import com.metaobjects.manager.db.M2MResolver;
import com.metaobjects.manager.db.ObjectManagerDB;
import com.metaobjects.manager.db.driver.SQLiteDriver;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.value.ValueObject;
import com.metaobjects.registry.ObjectClassRegistry;
import com.metaobjects.relationship.MetaRelationship;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import javax.sql.DataSource;
import java.io.PrintWriter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.logging.Logger;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Shared composite-key M:N fixture ({@code fixtures/persistence-conformance/composite-m2m/})
 * driven through Java OMDB {@link M2MResolver} against a real SQLite database.
 */
final class CompositeM2mSqliteTest {

    private static SqliteDatabase sqlite;
    private static MetaDataLoader loader;
    private static Path fixtureDir;

    @BeforeAll
    static void beforeAll() throws Exception {
        fixtureDir = locateFixture();
        loader = MetaDataLoader.fromUris("composite-m2m",
            List.of(fixtureDir.resolve("meta.json").toUri()));

        Map<String, Class<?>> classes = new HashMap<>();
        for (MetaObject mo : loader.getMetaObjects()) {
            classes.put(mo.getName(), ValueObject.class);
        }
        ObjectClassRegistry reg = new ObjectClassRegistry();
        reg.register(() -> classes);
        ObjectClassRegistry.setGlobal(reg);

        sqlite = new SqliteDatabase();
        try (Connection c = DriverManager.getConnection(sqlite.jdbcUrl()); Statement st = c.createStatement()) {
            for (String sql : Files.readString(fixtureDir.resolve("schema.sql")).split(";")) {
                if (!sql.trim().isEmpty()) st.execute(sql.trim());
            }
            for (String sql : Files.readString(fixtureDir.resolve("seed.sql")).split(";")) {
                if (!sql.trim().isEmpty()) st.execute(sql.trim());
            }
        }
    }

    @AfterAll
    static void afterAll() {
        if (sqlite != null) sqlite.close();
        ObjectClassRegistry.resetGlobal();
    }

    @Test
    void compositeM2mCasesReturnOnlyMatchingRows() throws Exception {
        ObjectManagerDB omdb = new ObjectManagerDB();
        omdb.setDriverClass(SQLiteDriver.class.getName());
        omdb.setDataSource(singleUrlDataSource());
        M2MResolver resolver = new M2MResolver(omdb);

        JsonNode expected = new ObjectMapper().readTree(fixtureDir.resolve("expected.json").toFile());
        try (ObjectConnection conn = omdb.getConnection()) {
            for (JsonNode c : expected.get("cases")) {
                String caseName = c.get("name").asText();
                MetaObject sourceMeta = findObject(c.get("entity").asText());
                MetaRelationship rel = sourceMeta.getRelationships().stream()
                    .filter(r -> r.getShortName().equals(c.get("relation").asText()))
                    .findFirst().orElseThrow();
                Object source = sourceMeta.newInstance();
                c.get("by").fields().forEachRemaining(e ->
                    sourceMeta.getMetaField(e.getKey()).setObject(source, e.getValue().asLong()));

                Collection<?> rows = resolver.resolve(conn, source, sourceMeta, rel, loader.getRoot());
                List<String> names = new ArrayList<>();
                for (Object row : rows) {
                    names.add(String.valueOf(((ValueObject) row).get("name")));
                }
                Collections.sort(names);

                List<String> want = new ArrayList<>();
                c.get("expectNames").forEach(n -> want.add(n.asText()));
                Collections.sort(want);

                assertEquals(want, names, "case " + caseName);
            }
        }
    }

    @Test
    void mismatchedCompositeArityGetsNoRelationInSpringM2mSupport() throws Exception {
        String model = """
            {"metadata.root":{"package":"acme","children":[
              {"object.entity":{"name":"Owner","children":[
                {"source.rdb":{"@table":"owners"}},
                {"field.long":{"name":"id"}},
                {"identity.primary":{"name":"pk","@fields":["id"]}},
                {"relationship.association":{"name":"items","@cardinality":"many","@objectRef":"Item","@through":"OwnerItem"}}
              ]}},
              {"object.entity":{"name":"Item","children":[
                {"source.rdb":{"@table":"items"}},
                {"field.long":{"name":"id"}},
                {"identity.primary":{"name":"pk","@fields":["id"]}}
              ]}},
              {"object.entity":{"name":"OwnerItem","children":[
                {"source.rdb":{"@table":"owner_items"}},
                {"field.long":{"name":"ownerId"}},
                {"field.long":{"name":"tenantId"}},
                {"field.long":{"name":"itemId"}},
                {"identity.primary":{"name":"pk","@fields":["ownerId","tenantId","itemId"]}},
                {"identity.reference":{"name":"owner","@fields":["ownerId"],"@references":"Owner"}},
                {"identity.reference":{"name":"item","@fields":["tenantId","itemId"],"@references":"Item"}}
              ]}}
            ]}}
            """;
        Path tmp = Files.createTempFile("mismatched-composite-", ".json");
        try {
            Files.writeString(tmp, model);
            MetaDataLoader l = MetaDataLoader.fromUris("mismatched", List.of(tmp.toUri()));
            MetaObject owner = l.getMetaObjects().stream()
                .filter(o -> "Owner".equals(o.getShortName())).findFirst().orElseThrow();
            assertTrue(SpringM2mSupport.resolve(owner, l).isEmpty());
        } finally {
            Files.deleteIfExists(tmp);
        }
    }

    private static MetaObject findObject(String shortName) {
        return loader.getMetaObjects().stream()
            .filter(o -> shortName.equals(o.getShortName()))
            .findFirst().orElseThrow();
    }

    private static Path locateFixture() {
        Path cur = Path.of("").toAbsolutePath();
        while (cur != null) {
            Path cand = cur.resolve("fixtures/persistence-conformance/composite-m2m");
            if (Files.isDirectory(cand)) return cand;
            cur = cur.getParent();
        }
        throw new IllegalStateException("Cannot locate fixtures/persistence-conformance/composite-m2m");
    }

    private static DataSource singleUrlDataSource() {
        return new DataSource() {
            @Override public Connection getConnection() throws SQLException { return DriverManager.getConnection(sqlite.jdbcUrl()); }
            @Override public Connection getConnection(String u, String p) throws SQLException { return DriverManager.getConnection(sqlite.jdbcUrl()); }
            @Override public PrintWriter getLogWriter() { return null; }
            @Override public void setLogWriter(PrintWriter out) {}
            @Override public void setLoginTimeout(int seconds) {}
            @Override public int getLoginTimeout() { return 0; }
            @Override public Logger getParentLogger() { return Logger.getGlobal(); }
            @Override public <T> T unwrap(Class<T> iface) throws SQLException { throw new SQLException(); }
            @Override public boolean isWrapperFor(Class<?> iface) { return false; }
        };
    }
}
