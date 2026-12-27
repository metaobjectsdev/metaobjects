package com.metaobjects.integration;

import com.metaobjects.integration.Scenarios.QueryScenario;
import com.metaobjects.integration.Scenarios.QuerySpec;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.manager.ObjectConnection;
import com.metaobjects.manager.db.ObjectManagerDB;
import com.metaobjects.object.MetaObject;
import com.metaobjects.reporting.ReportReadModel;

import javax.sql.DataSource;
import java.io.PrintWriter;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.logging.Logger;

/**
 * Mirrors C# QueryScenarioRunner / TS query-scenario.ts. End-to-end:
 *
 *   1. Provision the schema by executing the committed canonical DDL
 *      ({@code fixtures/persistence-conformance/canonical/schema.postgres.sql})
 *      verbatim on a direct JDBC connection. Schema authority is the
 *      TS-produced artifact (ADR-0015); the Java port no longer derives the
 *      conformance schema from metadata at test time. The committed DDL is the
 *      sole schema source — OMDB's runtime auto-create is NOT engaged here, so
 *      this exercises OMDB's native uuid/jsonb/timestamptz runtime read against
 *      a TS-authored schema.
 *   2. Execute the scenario's seed-data SQL.
 *   3. For each {@link QuerySpec}: translate via {@link ObjectManagerDbAdapter}
 *      → {@link ObjectManagerDB#getObjects} / {@code getObjectsCount},
 *      normalize the result, compare against the expect block.
 */
public final class QueryScenarioRunner {
    private QueryScenarioRunner() {}

    public static void run(QueryScenario scenario, PostgresContainer pg, Path canonicalDir) throws Exception {
        run(scenario, pg, canonicalDir, ScenarioEngine.POSTGRES);
    }

    public static void run(QueryScenario scenario, JdbcTarget pg, Path canonicalDir, ScenarioEngine engine) throws Exception {
        // Pick a canonical-loader name unique per scenario so registry state
        // from a previous scenario doesn't leak across containers.
        String tag = "canonical-" + UUID.randomUUID().toString().substring(0, 8);
        MetaDataLoader loader = MetaDataLoader.fromDirectory(tag, canonicalDir);
        // ADR-0058 — this corpus's committed .metaobjects/config.json (at the corpus ROOT,
        // canonicalDir's parent, not under canonical/, so a directory loader pointed at
        // canonical/ never walks into it) declares naming.columns: literal, which the
        // committed DDL above was created under. Read with the SAME NeutralConfig reader
        // every port uses, so ObjectManagerDB resolves the same columns that DDL has.
        loader.getRoot().setPhysicalNaming(
                com.metaobjects.config.SourceResolver.resolvePhysicalNaming(canonicalDir.getParent()));

        ObjectManagerDB omdb = newOmdb(pg, engine);

        // 1. Provision the schema by executing the committed canonical DDL
        //    verbatim — the TS-produced artifact is the sole schema source
        //    (ADR-0015). OMDB's runtime auto-create is intentionally NOT engaged.
        String schemaDdl = ScenarioLoader.readCanonicalSchema(canonicalDir.getParent(), engine.schemaArtifact());
        try (Connection c = openConnection(pg)) {
            // A shared MySQL server serves several scenarios: start each from an empty schema.
            // Split once — the same statement list drives the drop and the create (Postgres
            // takes the whole script in one call and is never split at all).
            if (engine == ScenarioEngine.MYSQL) {
                List<String> statements = ScenarioEngine.splitStatements(schemaDdl);
                dropSchema(c, statements);
                try (Statement s = c.createStatement()) {
                    for (String stmt : statements) s.execute(stmt);
                }
            } else {
                executeSql(c, schemaDdl, engine);
            }
        }

        // 2. Seed data.
        String seed = engine.seed(scenario);
        if (seed != null && !seed.isBlank()) {
            try (Connection c = openConnection(pg)) { executeSql(c, seed, engine); }
        }

        // 3. Run queries.
        ObjectConnection oc = omdb.getConnection();
        // Per-entity actual SQL column types, probed once from the catalog. OMDB
        // collapses a column to its field-subtype Java type (losing INTEGER vs
        // BIGINT), but the canonical wire shape is driven by the real column type
        // — see ObjectManagerDbAdapter.coerceWireType.
        Map<MetaObject, Map<String, Integer>> columnTypeCache = new HashMap<>();
        try {
            for (QuerySpec spec : scenario.queries()) {
                MetaObject mc = findEntityByShortName(loader, spec.entity());
                if (mc == null) throw new AssertionError(
                    scenario.sourcePath() + " / " + spec.name() +
                    ": no MetaObject named '" + spec.entity() + "' in canonical loader");
                Map<String, Integer> columnSqlTypes = columnTypeCache.computeIfAbsent(
                    mc, m -> probeColumnSqlTypes(pg, m, engine));
                // op:relate normalizes the TARGET entity's rows, so the adapter needs
                // to probe column types for an entity other than `mc`; hand it a probe
                // that hits the same per-scenario cache.
                ObjectManagerDbAdapter.ColumnTypeProbe probe =
                    m -> columnTypeCache.computeIfAbsent(m, x -> probeColumnSqlTypes(pg, x, engine));

                // FR-017 TPH: an `expect-error: true` op (a cross-subtype write rejection) MUST
                // throw — any exception/assertion from the dispatch counts as the expected error.
                if (spec.expectError()) {
                    boolean threw = false;
                    try { dispatch(omdb, oc, mc, spec, columnSqlTypes, loader, probe); }
                    catch (Exception | AssertionError e) { threw = true; }
                    if (!threw) throw new AssertionError(scenario.sourcePath() + " / " + spec.name()
                        + ": expected the op to be rejected (expect-error) but it succeeded");
                    continue;
                }

                Object actual = dispatch(omdb, oc, mc, spec, columnSqlTypes, loader, probe);
                assertResult(scenario.sourcePath(), spec, toWire(engine, mc, actual));
            }
        } finally {
            omdb.releaseConnection(oc);
        }
    }

    /**
     * Dispatch one {@link QuerySpec} to the runtime write/read path and return its normalized
     * result. {@code op:roundtrip} INSERTs via {@link RoundtripWriter} (read back by PK, PK
     * dropped); every other op goes through {@link ObjectManagerDbAdapter}. Shared by the normal
     * and {@code expect-error} arms of the scenario loop.
     */
    private static Object dispatch(ObjectManagerDB omdb, ObjectConnection oc, MetaObject mc,
                                   QuerySpec spec, Map<String, Integer> columnSqlTypes,
                                   MetaDataLoader loader, ObjectManagerDbAdapter.ColumnTypeProbe probe)
            throws Exception {
        // op:roundtrip — INSERT via the OMDB write path, read back by PK, drop the PK,
        // assert the normalized read-back == `expect` (the WRITE codec + read gate).
        if ("roundtrip".equals(spec.op())) {
            return RoundtripWriter.execute(omdb, oc, mc, spec, columnSqlTypes);
        }
        return ObjectManagerDbAdapter.execute(omdb, oc, mc, spec, columnSqlTypes, loader.getRoot(), probe);
    }

    /**
     * Probe the actual JDBC column type ({@link java.sql.Types}) of each column on
     * the entity's primary physical relation (table or view), keyed by column name.
     * The corpus declares no {@code @column} renames, so a column name equals its
     * {@code field.*} name; {@link ObjectManagerDbAdapter} keys the result by field
     * name. A {@code SELECT * ... WHERE 1=0} returns no rows but a fully-typed
     * {@link ResultSetMetaData}. Returns an empty map for a non-persistent object.
     */
    private static Map<String, Integer> probeColumnSqlTypes(JdbcTarget pg, MetaObject mc, ScenarioEngine engine) {
        // FR-044: a report's relation is its read model's view (named by the source's
        // kind-matching @view alias); the declared node carries no fields to key the probe by.
        String relation = ReportReadModel.isReport(mc)
            ? ReportReadModel.of(mc).viewName()
            : mc.getPrimaryRdbViewName();
        if (relation == null) relation = mc.getPrimaryRdbTableName();
        if (relation == null) return Map.of();
        // SQLite has one integer storage class: its catalog calls every integer column INTEGER,
        // so the probe cannot tell an INT from a BIGINT and would narrow every key to a number.
        // The declared field subtype (int reads as Integer, long as Long) is the only width
        // information there, so on SQLite the probe contributes none.
        if (engine == ScenarioEngine.SQLITE) return Map.of();
        Map<String, Integer> types = new LinkedHashMap<>();
        String q = engine.quote();
        String sql = "SELECT * FROM " + q + relation + q + " WHERE 1=0";
        try (Connection c = openConnection(pg);
             Statement s = c.createStatement();
             ResultSet rs = s.executeQuery(sql)) {
            ResultSetMetaData md = rs.getMetaData();
            for (int i = 1; i <= md.getColumnCount(); i++) {
                types.put(md.getColumnName(i), md.getColumnType(i));
            }
        } catch (SQLException e) {
            throw new RuntimeException("Failed to probe column types for relation '" + relation + "'", e);
        }
        return types;
    }

    /**
     * Walk the loader's MetaObjects looking for a match by bare name. The
     * cross-port corpus references entities by short name ("Program",
     * "Week"); the loader stores them by FQN ("fitness::Program") so a
     * direct {@code getMetaObjectByName} lookup misses.
     */
    private static MetaObject findEntityByShortName(MetaDataLoader loader, String shortName) {
        for (MetaObject mc : loader.getMetaObjects()) {
            if (mc.getShortName().equals(shortName)) return mc;
        }
        return null;
    }

    // -----------------------------------------------------------------------
    // Assertions
    // -----------------------------------------------------------------------

    private static final String RECENT_TIMESTAMP_SENTINEL = "$recentTimestamp";
    private static final java.util.regex.Pattern RECENT_TIMESTAMP_RE =
        java.util.regex.Pattern.compile("^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,3})?Z$");
    private static final long RECENT_WINDOW_MS = 60_000L;

    private static void assertResult(String scenarioPath, QuerySpec spec, Object actual) {
        String expectedJson = canonicalizeExpected(spec.expect(), spec.op());
        String actualJson = canonicalizeActual(actual, spec.op(), spec.expect(), scenarioPath, spec.name());
        if (!expectedJson.equals(actualJson)) {
            throw new AssertionError(
                scenarioPath + " / " + spec.name() + ": result mismatch\n"
                + "  expected: " + expectedJson + "\n"
                + "  actual:   " + actualJson);
        }
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> matchTimestampSentinels(Map<String, Object> row, Object expectedRow,
                                                               String scenarioPath, String queryName) {
        if (!(expectedRow instanceof Map<?, ?> exp)) return row;
        Map<String, Object> out = null;
        for (Map.Entry<?, ?> e : exp.entrySet()) {
            if (!RECENT_TIMESTAMP_SENTINEL.equals(e.getValue())) continue;
            String key = String.valueOf(e.getKey());
            Object norm = Normalization.normalizeValue(row.get(key));
            if (!(norm instanceof String s) || !RECENT_TIMESTAMP_RE.matcher(s).matches()) {
                throw new AssertionError(scenarioPath + " / " + queryName
                    + ": expected " + key + " to be a recent UTC ISO timestamp, got " + norm);
            }
            long ms = java.time.Instant.parse(s).toEpochMilli();
            if (Math.abs(System.currentTimeMillis() - ms) > RECENT_WINDOW_MS) {
                throw new AssertionError(scenarioPath + " / " + queryName
                    + ": expected " + key + " to be within " + RECENT_WINDOW_MS + "ms of now, got " + s);
            }
            if (out == null) out = new LinkedHashMap<>(row);
            out.put(key, RECENT_TIMESTAMP_SENTINEL);
        }
        return out == null ? row : out;
    }

    /** Ops that assert an integer: rows counted, or rows a filtered update or delete reached. */
    private static boolean isRowCountOp(String op) {
        return "count".equals(op) || "updateMany".equals(op) || "deleteMany".equals(op);
    }

    @SuppressWarnings("unchecked")
    private static String canonicalizeExpected(Object expect, String op) {
        if (isRowCountOp(op)) {
            long n = expect instanceof Number num ? num.longValue()
                : Long.parseLong(String.valueOf(expect));
            return Long.toString(n);
        }
        // op:delete asserts a boolean (true = a row was deleted).
        if ("delete".equals(op)) return Boolean.toString(asBoolean(expect));
        // op:relate is an ORDER-INDEPENDENT set (M:N navigation) — sort both sides.
        if ("relate".equals(op)) {
            if (expect == null) return "[]";
            return Normalization.canonicalRowSet((List<Map<String, Object>>) expect);
        }
        // op:get / op:roundtrip / op:create / op:update each assert a single bare object (roundtrip
        // drops the PK; get + create + update retain it).
        if (isSingleObjectOp(op)) {
            if (expect == null) return "null";
            return Normalization.canonicalRowsJson(List.of((Map<String, Object>) expect))
                // canonicalRowsJson always wraps in [...]; the single-object path expects the bare object.
                .replaceAll("^\\[", "").replaceAll("\\]$", "");
        }
        // op:list / op:createMany
        if (expect == null) return "[]";
        return Normalization.canonicalRowsJson((List<Map<String, Object>>) expect);
    }

    @SuppressWarnings("unchecked")
    private static String canonicalizeActual(Object actual, String op, Object expected,
                                             String scenarioPath, String queryName) {
        if (isRowCountOp(op)) return Long.toString(actual instanceof Number n ? n.longValue() : 0L);
        if ("delete".equals(op)) return Boolean.toString(asBoolean(actual));
        if ("relate".equals(op)) {
            if (actual == null) return "[]";
            return Normalization.canonicalRowSet((List<Map<String, Object>>) actual);
        }
        if (actual == null) return "null";
        if (isSingleObjectOp(op)) {
            Map<String, Object> row = matchTimestampSentinels(
                (Map<String, Object>) actual, expected, scenarioPath, queryName);
            return Normalization.canonicalRowsJson(List.of(row))
                .replaceAll("^\\[", "").replaceAll("\\]$", "");
        }
        List<Map<String, Object>> rows = (List<Map<String, Object>>) actual;
        List<?> expectedRows = expected instanceof List<?> list ? list : List.of();
        List<Map<String, Object>> matched = new java.util.ArrayList<>(rows.size());
        for (int i = 0; i < rows.size(); i++) {
            Object expRow = i < expectedRows.size() ? expectedRows.get(i) : null;
            matched.add(matchTimestampSentinels(rows.get(i), expRow, scenarioPath, queryName));
        }
        return Normalization.canonicalRowsJson(matched);
    }

    /** Single-bare-object ops: a read-by-PK ({@code get}), a write-then-read ({@code roundtrip} / {@code create} / {@code update}). */
    private static boolean isSingleObjectOp(String op) {
        return "get".equals(op) || "roundtrip".equals(op) || "create".equals(op) || "update".equals(op);
    }

    private static boolean asBoolean(Object v) {
        if (v instanceof Boolean b) return b;
        return Boolean.parseBoolean(String.valueOf(v));
    }

    // -----------------------------------------------------------------------
    // Postgres + ObjectManagerDB plumbing
    // -----------------------------------------------------------------------

    private static ObjectManagerDB newOmdb(JdbcTarget pg, ScenarioEngine engine) throws Exception {
        ObjectManagerDB omdb = new ObjectManagerDB();
        omdb.setDatabaseDriver(engine.newDriver());
        omdb.setDataSource(simpleDataSource(pg));
        omdb.init();
        return omdb;
    }

    private static DataSource simpleDataSource(JdbcTarget pg) {
        return new DataSource() {
            @Override public Connection getConnection() throws SQLException { return openConnection(pg); }
            @Override public Connection getConnection(String u, String p) throws SQLException { return openConnection(pg); }
            @Override public PrintWriter getLogWriter() { return null; }
            @Override public void setLogWriter(PrintWriter out) {}
            @Override public void setLoginTimeout(int seconds) {}
            @Override public int getLoginTimeout() { return 0; }
            @Override public Logger getParentLogger() { return Logger.getLogger("integration-tests"); }
            @Override public <T> T unwrap(Class<T> iface) { return null; }
            @Override public boolean isWrapperFor(Class<?> iface) { return false; }
        };
    }

    private static Connection openConnection(JdbcTarget pg) throws SQLException {
        return DriverManager.getConnection(pg.jdbcUrl(), pg.username(), pg.password());
    }

    /** Postgres runs a whole script in one statement; MySQL's driver takes one statement at a time. */
    private static void executeSql(Connection c, String sql, ScenarioEngine engine) throws SQLException {
        try (Statement s = c.createStatement()) {
            if (engine == ScenarioEngine.POSTGRES) { s.execute(sql); return; }
            for (String stmt : ScenarioEngine.splitStatements(sql)) s.execute(stmt);
        }
    }

    /** Drop every view and table the split schema artifact creates (views first, tables in reverse order). */
    public static void dropSchema(Connection c, List<String> statements) throws SQLException {
        List<String> views = new java.util.ArrayList<>();
        List<String> tables = new java.util.ArrayList<>();
        java.util.regex.Pattern create = java.util.regex.Pattern.compile("^CREATE (VIEW|TABLE) `([^`]+)`");
        for (String stmt : statements) {
            java.util.regex.Matcher m = create.matcher(stmt);
            if (m.find()) ("VIEW".equals(m.group(1)) ? views : tables).add(m.group(2));
        }
        try (Statement s = c.createStatement()) {
            for (String v : views) s.execute("DROP VIEW IF EXISTS `" + v + "`");
            java.util.Collections.reverse(tables);
            for (String t : tables) s.execute("DROP TABLE IF EXISTS `" + t + "`");
        }
    }

    private static final java.util.regex.Pattern WALL_CLOCK =
        java.util.regex.Pattern.compile("\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?");

    /**
     * Map a non-Postgres engine's value spelling onto the corpus' wire form. A MySQL DATETIME
     * holds the UTC wall clock with no zone, where the report's TIMESTAMPTZ column is a {@code ...Z}
     * instant; every other normalized spelling (BIGINT as text, DECIMAL canonical) already agrees.
     * Applies to report rows only, and changes spelling, never a value.
     */
    @SuppressWarnings("unchecked")
    private static Object toWire(ScenarioEngine engine, MetaObject mc, Object actual) {
        if (engine != ScenarioEngine.MYSQL || actual == null || !ReportReadModel.isReport(mc)) return actual;
        if (actual instanceof List<?> rows) {
            List<Object> out = new java.util.ArrayList<>(rows.size());
            for (Object r : rows) out.add(toWire(engine, mc, r));
            return out;
        }
        if (actual instanceof Map<?, ?> row) {
            Map<String, Object> out = new LinkedHashMap<>();
            for (Map.Entry<String, Object> e : ((Map<String, Object>) row).entrySet()) {
                Object v = e.getValue();
                out.put(e.getKey(), v instanceof String str && WALL_CLOCK.matcher(str).matches() ? str + "Z" : v);
            }
            return out;
        }
        return actual;
    }
}
