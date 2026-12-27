package com.metaobjects.integration.api;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.integration.PostgresContainer;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.io.OutputStream;
import java.io.UncheckedIOException;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Minimal reference Java/JDBC HTTP server implementing the cross-port REST
 * API contract for the {@code Author} entity from the api-contract-conformance
 * corpus.
 *
 * <p>Why hand-rolled (vs the {@code SpringControllerGenerator} output): the
 * generator's output is a Spring {@code @RestController} requiring a Spring
 * Boot context — pulling all of Spring Boot in here for a 10-route contract
 * test is disproportionate. The handler logic and wire shape mirror the
 * generator output byte-for-byte; the corpus is the contract both must
 * satisfy. Mirrors the sibling Kotlin {@code AuthorApiServer.kt}.</p>
 *
 * <p>Schema is created via raw JDBC; seed/truncate also go through direct
 * JDBC because they include {@code RESTART IDENTITY}.</p>
 */
final class AuthorApiServer implements AutoCloseable {
    // ADR-0036 Wave 2: createdAt is a bare field.timestamp → instant/tz-aware. The wire
    // form is an absolute instant (yyyy-MM-ddTHH:mm:ss[.fff]Z). Corpus seed/body strings
    // are offset-less wall-clock; an offset-less value is interpreted as UTC.
    private static final DateTimeFormatter INSTANT_FMT =
        DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss");
    // Mirrors the TS server's SORT_ALLOWLIST; cross-port contract.
    private static final Set<String> SORT_ALLOWLIST = Set.of("id", "name", "createdAt");

    // Every field Author declares (meta.json), as named on the wire. The corpus sets no
    // `api.unknownFields`, so the default applies: a write body key outside this set is refused
    // with 400 {"error": "unknown_fields", "fields": [...]} before anything is read or written. A
    // declared key the client may not set (id, @autoSet, writeOnce on update) is known and dropped.
    private static final Set<String> DECLARED_KEYS = Set.of(
        "id", "name", "bio", "createdAt", "issuedCurrency", "autoCreatedAt", "autoUpdatedAt");

    // Cross-port contract: each field's DECLARED @sortableDefaultOrder — the direction a
    // {@code ?sort=<field>} carrying no {@code :dir} takes. Hardcoded from meta.json for
    // the same reason the allowlist above is: this is the hand-rolled fixed point the
    // generated controllers are measured against, so it must not reach the generator's
    // code to agree with it. A field absent here declares nothing and takes the "asc"
    // fallback at the read — one place per port spells the default.
    private static final Map<String, String> SORT_DEFAULT_ORDER = Map.of("createdAt", "desc");

    // Cross-port FILTER_ALLOWLIST — mirrors the TS api-contract-server. Per
    // FR-009 §5 the operator set per field is gated by its subtype:
    //   string                     → eq, ne, in, like, isNull
    //   number / date / timestamp  → eq, ne, gt, gte, lt, lte, in, isNull
    //   boolean                    → eq, isNull
    private record FilterRule(String subType, Set<String> ops) {}
    private static final Map<String, FilterRule> FILTER_ALLOWLIST = Map.of(
        "id",        new FilterRule("number",   Set.of("eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull")),
        "name",      new FilterRule("string",   Set.of("eq", "ne", "in", "like", "isNull")),
        "bio",       new FilterRule("string",   Set.of("eq", "ne", "in", "like", "isNull")),
        "createdAt", new FilterRule("datetime", Set.of("eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"))
    );

    /** A single parsed predicate: field, op, coerced value object. */
    private record FilterPredicate(String field, String op, Object value) {}

    /** Result of parsing filter params: either predicates or an error envelope key. */
    private record FilterResult(List<FilterPredicate> predicates, String error, String field) {
        static FilterResult ok(List<FilterPredicate> ps) { return new FilterResult(ps, null, null); }
        static FilterResult err(String e, String field) { return new FilterResult(List.of(), e, field); }
    }

    private final PostgresContainer pg;
    private final ObjectMapper mapper = new ObjectMapper();
    private final HttpServer httpServer;
    private final String baseUrl;

    AuthorApiServer(PostgresContainer pg) {
        this.pg = pg;
        try {
            try (Connection c = connect(); Statement st = c.createStatement()) {
                st.execute("""
                    CREATE TABLE IF NOT EXISTS "authors" (
                        id BIGSERIAL PRIMARY KEY,
                        name VARCHAR(100) NOT NULL,
                        bio VARCHAR(1000),
                        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL,
                        -- FR-037 R1: the @mutability "writeOnce" column — settable on create,
                        -- frozen after (simply absent from the UPDATE allowlist below).
                        "issuedCurrency" VARCHAR(3),
                        "autoCreatedAt" TIMESTAMP WITH TIME ZONE,
                        "autoUpdatedAt" TIMESTAMP WITH TIME ZONE
                    )""");
            }
            this.httpServer = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            httpServer.createContext("/api/authors", this::handle);
            httpServer.setExecutor(null);
            httpServer.start();
            this.baseUrl = "http://127.0.0.1:" + httpServer.getAddress().getPort();
        } catch (IOException | SQLException e) {
            throw new RuntimeException("could not start AuthorApiServer", e);
        }
    }

    String baseUrl() { return baseUrl; }

    @Override public void close() { httpServer.stop(0); }

    /** TRUNCATE + RESTART IDENTITY — used by the {@code list-empty} scenario. */
    void truncate() {
        try (Connection c = connect(); Statement st = c.createStatement()) {
            st.execute("TRUNCATE TABLE \"authors\" RESTART IDENTITY");
        } catch (SQLException e) { throw new RuntimeException(e); }
    }

    /**
     * Apply the seed file's {@code rows[]}. Inserts each row with an explicit
     * id, then bumps the bigserial sequence so the next implicit-id insert
     * lands at {@code max(id) + 1} — matters for {@code create-201} to land
     * at a deterministic id.
     */
    void applySeed(List<Map<String, Object>> rows) {
        truncate();
        try (Connection c = connect()) {
            try (PreparedStatement ps = c.prepareStatement(
                "INSERT INTO \"authors\" (id, name, bio, \"createdAt\", \"issuedCurrency\", "
                    + "\"autoCreatedAt\", \"autoUpdatedAt\") "
                    + "VALUES (?, ?, ?, ?, ?, ?, ?)")) {
                for (Map<String, Object> r : rows) {
                    ps.setLong(1, ((Number) r.get("id")).longValue());
                    ps.setString(2, (String) r.get("name"));
                    ps.setString(3, (String) r.get("bio"));
                    ps.setObject(4, parseInstant((String) r.get("createdAt")));
                    // FR-037 R1: seed the writeOnce column so a later PATCH is observed to
                    // leave it alone.
                    ps.setString(5, (String) r.get("issuedCurrency"));
                    // Issue #203 / ADR-0045: the SEED writes the @autoSet columns VERBATIM (a direct
                    // insert, NOT a stamping create) so a seeded row keeps its OLD sentinel — that is
                    // what lets a later PATCH's bumped autoUpdatedAt diverge from the preserved
                    // autoCreatedAt (the fieldsNotEqual gate).
                    ps.setObject(6, seedInstantOrNull(r.get("autoCreatedAt")));
                    ps.setObject(7, seedInstantOrNull(r.get("autoUpdatedAt")));
                    ps.executeUpdate();
                }
            }
            try (Statement st = c.createStatement()) {
                st.execute("SELECT setval(pg_get_serial_sequence('authors', 'id'), "
                    + "COALESCE((SELECT MAX(id) FROM authors), 1))");
            }
        } catch (SQLException e) { throw new RuntimeException(e); }
    }

    // -----------------------------------------------------------------------
    // HTTP handler
    // -----------------------------------------------------------------------

    private void handle(HttpExchange exchange) {
        try {
            doHandle(exchange);
        } catch (Exception e) {
            try {
                sendJson(exchange, 500, Map.of("error", "internal", "message", String.valueOf(e.getMessage())));
            } catch (IOException ignored) { /* nothing we can do */ }
        } finally {
            exchange.close();
        }
    }

    private void doHandle(HttpExchange exchange) throws IOException, SQLException {
        String method = exchange.getRequestMethod().toUpperCase(Locale.ROOT);
        String rawPath = exchange.getRequestURI().getRawPath();
        if (rawPath == null) rawPath = "";
        String rawQuery = exchange.getRequestURI().getRawQuery();
        if (rawQuery == null) rawQuery = "";
        Map<String, String> qs = parseQs(rawQuery);
        String trimmed = rawPath.startsWith("/api/authors")
            ? rawPath.substring("/api/authors".length())
            : rawPath;
        while (trimmed.startsWith("/")) trimmed = trimmed.substring(1);
        while (trimmed.endsWith("/")) trimmed = trimmed.substring(0, trimmed.length() - 1);
        String idSegment = trimmed.isEmpty() ? null : trimmed;

        if (method.equals("GET") && idSegment == null) { listAuthors(exchange, qs); return; }
        if (method.equals("GET") && idSegment != null) { getAuthor(exchange, idSegment); return; }
        if (method.equals("POST") && idSegment == null) { createAuthor(exchange); return; }
        if ((method.equals("PATCH") || method.equals("PUT")) && idSegment != null) {
            updateAuthor(exchange, idSegment); return;
        }
        if (method.equals("DELETE") && idSegment != null) { deleteAuthor(exchange, idSegment); return; }

        sendJson(exchange, 404, Map.of("error", "not_found"));
    }

    private void listAuthors(HttpExchange exchange, Map<String, String> qs) throws IOException, SQLException {
        // Parse + validate sort.
        String sortRaw = qs.get("sort");
        String sortField = "id";
        String sortDir = "ASC";
        if (sortRaw != null && !sortRaw.isEmpty()) {
            String[] parts = sortRaw.split(":", 2);
            String field = parts[0];
            if (!SORT_ALLOWLIST.contains(field)) {
                sendJson(exchange, 400, Map.of("error", "invalid_sort", "field", field));
                return;
            }
            // No `:dir` supplied -> the named field's declared @sortableDefaultOrder, and
            // "asc" when it declares none. The explicit branch is untouched, so a
            // caller-supplied order always beats the declaration.
            String dir = parts.length > 1
                ? parts[1].toLowerCase(Locale.ROOT)
                : SORT_DEFAULT_ORDER.getOrDefault(field, "asc");
            if (!dir.equals("asc") && !dir.equals("desc")) {
                sendJson(exchange, 400, Map.of("error", "invalid_sort", "field", field));
                return;
            }
            sortField = field;
            sortDir = dir.toUpperCase(Locale.ROOT);
        }
        Integer limit = parseIntOrNull(qs.get("limit"));
        if (limit != null && limit > 1000) {
            sendJson(exchange, 400, Map.of("error", "limit_too_large", "maxLimit", 1000,
                "message", "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit."));
            return;
        }
        Long offset = parseLongOrNull(qs.get("offset"));
        if (offset == null) offset = 0L;
        boolean withCount = "1".equals(qs.get("withCount")) || "true".equals(qs.get("withCount"));

        // Parse filter[<field>][<op>]=<value> from the raw query string. Returns
        // an error envelope key (invalid_filter_field / invalid_filter_op /
        // invalid_filter_value) → 400, or a list of validated + coerced predicates.
        String rawQuery = exchange.getRequestURI().getRawQuery();
        FilterResult filter = parseFilter(rawQuery == null ? "" : rawQuery);
        if (filter.error() != null) {
            sendJson(exchange, 400, Map.of("error", filter.error(), "field", filter.field()));
            return;
        }

        // Build WHERE clause from predicates. Parameters are bound positionally
        // via a PreparedStatement so SQL injection isn't a concern even though
        // the field/op tokens come from the URL — both are validated against
        // FILTER_ALLOWLIST before reaching here.
        List<Object> bindParams = new ArrayList<>();
        String whereClause = buildWhere(filter.predicates(), bindParams);

        StringBuilder sql = new StringBuilder("SELECT id, name, bio, \"createdAt\", \"issuedCurrency\", \"autoCreatedAt\", \"autoUpdatedAt\" FROM \"authors\"");
        sql.append(whereClause);
        sql.append(" ORDER BY \"").append(sortField).append("\" ").append(sortDir);
        if (limit != null) sql.append(" LIMIT ").append(limit);
        sql.append(" OFFSET ").append(offset);

        List<Map<String, Object>> rows = new ArrayList<>();
        try (Connection c = connect(); PreparedStatement ps = c.prepareStatement(sql.toString())) {
            bindAll(ps, bindParams);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) rows.add(rowToMap(rs));
            }
        }

        if (withCount) {
            long total;
            String countSql = "SELECT COUNT(*) FROM \"authors\"" + whereClause;
            try (Connection c = connect(); PreparedStatement ps = c.prepareStatement(countSql)) {
                bindAll(ps, bindParams);
                try (ResultSet rs = ps.executeQuery()) {
                    rs.next();
                    total = rs.getLong(1);
                }
            }
            Map<String, Object> envelope = new LinkedHashMap<>();
            envelope.put("rows", rows);
            envelope.put("total", total);
            sendJson(exchange, 200, envelope);
        } else {
            sendJson(exchange, 200, rows);
        }
    }

    /**
     * Parse the bracketed-qs filter grammar {@code filter[<field>][<op>]=<value>}
     * (and the {@code filter[<field>]=<value>} sugar form for {@code eq}) from a
     * raw URL query string. Validates each entry against {@link #FILTER_ALLOWLIST}
     * and coerces the value to the field's substrate type.
     *
     * <p>Returns {@code FilterResult.err(envelope, field)} on the first failure (unknown
     * field / disallowed op / invalid value coercion) so the controller can emit
     * the cross-port 400 envelope without partial-progress side-effects.</p>
     */
    private static FilterResult parseFilter(String rawQuery) {
        if (rawQuery.isEmpty()) return FilterResult.ok(List.of());
        List<FilterPredicate> out = new ArrayList<>();
        for (String pair : rawQuery.split("&")) {
            if (pair.isEmpty()) continue;
            int eq = pair.indexOf('=');
            String rawKey = eq < 0 ? pair : pair.substring(0, eq);
            String rawValue = eq < 0 ? "" : pair.substring(eq + 1);
            String key = URLDecoder.decode(rawKey, StandardCharsets.UTF_8);
            String value = URLDecoder.decode(rawValue, StandardCharsets.UTF_8);
            if (!key.startsWith("filter[")) continue;
            // Match filter[field] or filter[field][op]; bracket payload is opaque (no
            // nested brackets in the spec).
            int firstClose = key.indexOf(']', 7);
            if (firstClose < 0) continue;
            String field = key.substring(7, firstClose);
            String op;
            int rest = firstClose + 1;
            if (rest >= key.length()) {
                op = "eq";
            } else if (key.charAt(rest) == '[') {
                int secondClose = key.indexOf(']', rest + 1);
                if (secondClose < 0) continue;
                op = key.substring(rest + 1, secondClose);
            } else {
                continue;
            }
            FilterRule rule = FILTER_ALLOWLIST.get(field);
            if (rule == null) return FilterResult.err("invalid_filter_field", field);
            if (!rule.ops().contains(op)) return FilterResult.err("invalid_filter_op", field);
            Object coerced = coerceValue(value, rule.subType(), op);
            if (coerced == INVALID_VALUE) return FilterResult.err("invalid_filter_value", field);
            if (op.equals("in") && coerced instanceof List<?> inList && inList.size() > MAX_IN_LIST) {
                return FilterResult.err("filter.in_too_large", field);
            }
            out.add(new FilterPredicate(field, op, coerced));
        }
        return FilterResult.ok(out);
    }

    private static final Object INVALID_VALUE = new Object();

    /** Cross-port cap on `in`-list size (matches TS DEFAULT_MAX_IN_LIST). */
    private static final int MAX_IN_LIST = 100;

    /** Coerce a raw URL-decoded string into a JDBC-bindable value for {@code op}. */
    private static Object coerceValue(String raw, String subType, String op) {
        if (op.equals("isNull")) {
            if (raw.equals("true")) return Boolean.TRUE;
            if (raw.equals("false")) return Boolean.FALSE;
            return INVALID_VALUE;
        }
        if (op.equals("in")) {
            String[] parts = raw.split(",");
            List<Object> list = new ArrayList<>(parts.length);
            for (String p : parts) {
                Object v = coerceScalar(p.trim(), subType);
                if (v == INVALID_VALUE) return INVALID_VALUE;
                list.add(v);
            }
            return list;
        }
        return coerceScalar(raw, subType);
    }

    /** Coerce a single value (non-list, non-isNull) into a JDBC-bindable. */
    private static Object coerceScalar(String raw, String subType) {
        switch (subType) {
            case "string": return raw;
            case "datetime":
                try { return parseInstant(raw); }
                catch (Exception e) { return INVALID_VALUE; }
            case "boolean":
                if (raw.equals("true")) return Boolean.TRUE;
                if (raw.equals("false")) return Boolean.FALSE;
                return INVALID_VALUE;
            case "number":
                try { return Long.parseLong(raw); }
                catch (NumberFormatException e) { return INVALID_VALUE; }
            default: return INVALID_VALUE;
        }
    }

    /**
     * Append a {@code " WHERE ..."} clause built from {@code predicates} (or
     * an empty string when the list is empty), pushing each bind value onto
     * {@code bindParams} in positional order. Multiple predicates AND together.
     */
    private static String buildWhere(List<FilterPredicate> predicates, List<Object> bindParams) {
        if (predicates.isEmpty()) return "";
        StringBuilder sb = new StringBuilder(" WHERE ");
        boolean first = true;
        for (FilterPredicate p : predicates) {
            if (!first) sb.append(" AND ");
            first = false;
            String col = "\"" + p.field() + "\"";
            switch (p.op()) {
                case "eq"  -> { sb.append(col).append(" = ?");  bindParams.add(p.value()); }
                case "ne"  -> { sb.append(col).append(" <> ?"); bindParams.add(p.value()); }
                case "gt"  -> { sb.append(col).append(" > ?");  bindParams.add(p.value()); }
                case "gte" -> { sb.append(col).append(" >= ?"); bindParams.add(p.value()); }
                case "lt"  -> { sb.append(col).append(" < ?");  bindParams.add(p.value()); }
                case "lte" -> { sb.append(col).append(" <= ?"); bindParams.add(p.value()); }
                case "like" -> {
                    sb.append(col).append(" LIKE ? ESCAPE '\\'");
                    bindParams.add(com.metaobjects.generator.spring.runtime.ListQuerySql.normalizeLikePattern(String.valueOf(p.value())));
                }
                case "isNull" -> {
                    if (Boolean.TRUE.equals(p.value())) sb.append(col).append(" IS NULL");
                    else sb.append(col).append(" IS NOT NULL");
                }
                case "in" -> {
                    @SuppressWarnings("unchecked")
                    List<Object> items = (List<Object>) p.value();
                    sb.append(col).append(" IN (");
                    for (int i = 0; i < items.size(); i++) {
                        if (i > 0) sb.append(", ");
                        sb.append('?');
                        bindParams.add(items.get(i));
                    }
                    sb.append(')');
                }
                default -> throw new IllegalStateException("unknown filter op: " + p.op());
            }
        }
        return sb.toString();
    }

    /** Bind each value positionally; lets the JDBC driver pick the right type. */
    private static void bindAll(PreparedStatement ps, List<Object> values) throws SQLException {
        for (int i = 0; i < values.size(); i++) ps.setObject(i + 1, values.get(i));
    }

    private void getAuthor(HttpExchange exchange, String idStr) throws IOException, SQLException {
        Long id = parseLongOrNull(idStr);
        if (id == null) { sendJson(exchange, 400, Map.of("error", "invalid_id")); return; }
        try (Connection c = connect();
             PreparedStatement ps = c.prepareStatement(
                 "SELECT id, name, bio, \"createdAt\", \"issuedCurrency\", \"autoCreatedAt\", \"autoUpdatedAt\" FROM \"authors\" WHERE id = ?")) {
            ps.setLong(1, id);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) { sendJson(exchange, 404, Map.of("error", "not_found")); return; }
                sendJson(exchange, 200, rowToMap(rs));
            }
        }
    }

    @SuppressWarnings("unchecked")
    private void createAuthor(HttpExchange exchange) throws IOException, SQLException {
        Object parsed = readJsonBody(exchange);
        if (!(parsed instanceof Map<?, ?>)) {
            sendJson(exchange, 400, validationBody(List.of(issue("invalid_type", "request body must be a JSON object"))));
            return;
        }
        Map<String, Object> body = (Map<String, Object>) parsed;
        if (refuseUnknownKeys(exchange, body)) return;
        // FR-036 wire-tier constraint enforcement: reject an over-length name/bio with the
        // cross-port {"error":"validation"} envelope BEFORE persisting (mirrors the generated
        // controller's @Size(max=…) rules).
        // A @required field (name, createdAt) that is missing or null is an invalid_type issue, and every
        // issue is listed, not just the first.
        List<Map<String, Object>> createIssues = lengthIssues(body);
        for (String reqField : List.of("name", "createdAt")) {
            if (body.get(reqField) == null) createIssues.add(issue("invalid_type", "required", reqField));
        }
        if (!createIssues.isEmpty()) { sendJson(exchange, 400, validationBody(createIssues)); return; }
        // Issue #203 / ADR-0045: honor @autoSet on create — stamp BOTH the onCreate and onUpdate
        // columns from ONE now() (the caller's values are ignored; a fresh row's autoUpdatedAt
        // equals its autoCreatedAt).
        OffsetDateTime nowStamp = OffsetDateTime.now(ZoneOffset.UTC);
        long newId;
        try (Connection c = connect();
             PreparedStatement ps = c.prepareStatement(
                 "INSERT INTO \"authors\" (name, bio, \"createdAt\", \"issuedCurrency\", "
                     + "\"autoCreatedAt\", \"autoUpdatedAt\") "
                     + "VALUES (?, ?, ?, ?, ?, ?) RETURNING id")) {
            ps.setString(1, (String) body.get("name"));
            ps.setString(2, (String) body.get("bio"));
            ps.setObject(3, parseInstant((String) body.get("createdAt")));
            // FR-037 R1: writeOnce IS bound on create — settable exactly once.
            ps.setString(4, (String) body.get("issuedCurrency"));
            ps.setObject(5, nowStamp);
            ps.setObject(6, nowStamp);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                newId = rs.getLong(1);
            }
        }
        Map<String, Object> row;
        try (Connection c = connect();
             PreparedStatement ps = c.prepareStatement(
                 "SELECT id, name, bio, \"createdAt\", \"issuedCurrency\", \"autoCreatedAt\", \"autoUpdatedAt\" FROM \"authors\" WHERE id = ?")) {
            ps.setLong(1, newId);
            try (ResultSet rs = ps.executeQuery()) { rs.next(); row = rowToMap(rs); }
        }
        sendJson(exchange, 201, row);
    }

    @SuppressWarnings("unchecked")
    private void updateAuthor(HttpExchange exchange, String idStr) throws IOException, SQLException {
        Long id = parseLongOrNull(idStr);
        if (id == null) { sendJson(exchange, 400, Map.of("error", "invalid_id")); return; }
        Object parsed = readJsonBody(exchange);
        if (!(parsed instanceof Map<?, ?>)) {
            sendJson(exchange, 400, validationBody(List.of(issue("invalid_type", "request body must be a JSON object"))));
            return;
        }
        Map<String, Object> body = (Map<String, Object>) parsed;
        if (refuseUnknownKeys(exchange, body)) return;

        // FR-035 PATCH-2: an explicit null on a @required field (name / createdAt, per
        // meta.json) is a 400 — a present null on the nullable bio clears it, and an
        // omitted required field is untouched (never a 400).
        List<Map<String, Object>> patchIssues = lengthIssues(body);
        for (String reqField : List.of("name", "createdAt")) {
            if (body.containsKey(reqField) && body.get(reqField) == null) {
                patchIssues.add(issue("invalid_type", "cannot be null", reqField));
            }
        }
        // FR-036 wire-tier constraint enforcement: a PRESENT, non-null over-length name/bio is a
        // 400 (matches the generated controller's per-present-value PATCH validation). Every issue
        // is listed in the envelope.
        if (!patchIssues.isEmpty()) { sendJson(exchange, 400, validationBody(patchIssues)); return; }

        // Dynamic SET clause — only update fields present in the body.
        List<String> setClauses = new ArrayList<>();
        List<Object> values = new ArrayList<>();
        if (body.get("name") instanceof String n) { setClauses.add("name = ?"); values.add(n); }
        if (body.containsKey("bio")) { setClauses.add("bio = ?"); values.add(body.get("bio")); }
        if (body.get("createdAt") instanceof String cAt) {
            setClauses.add("\"createdAt\" = ?");
            values.add(parseInstant(cAt));
        }
        // FR-037 R1: issuedCurrency is @mutability "writeOnce" — DELIBERATELY absent from
        // this allowlist. A presented value is STRIPPED (never reaches the SET), not
        // rejected, matching every other excluded key on this path. Do NOT add a branch:
        // that would leave the mode unenforced. The omission covers the FR-035
        // present-null arm too, since clearing a column is itself a write.
        // FR-037 PATCH-5 (patch-empty-noop): NO empty-SET guard here. A patch that strips to
        // zero CALLER assignments is a no-op answering 200 with the current row — never a 400.
        // This used to 400 "per FR-035", citing a rule that says the opposite, and it disagreed
        // with TphReferenceServer/JsonbReferenceServer in this very package.

        // Issue #203 / ADR-0045: honor @autoSet onUpdate — bump autoUpdatedAt to now() on EVERY
        // update, and NEVER write autoCreatedAt (created-at is immutable; rewriting it is the
        // lost-update bug the gate catches). Appended UNCONDITIONALLY, which is also what keeps
        // the SET non-empty when the caller assigned nothing — so the empty-SET SQL error
        // PATCH-5 warns about cannot arise on an entity carrying an onUpdate column.
        setClauses.add("\"autoUpdatedAt\" = ?");
        values.add(OffsetDateTime.now(ZoneOffset.UTC));

        int updated;
        try (Connection c = connect();
             PreparedStatement ps = c.prepareStatement(
                 "UPDATE \"authors\" SET " + String.join(", ", setClauses) + " WHERE id = ?")) {
            for (int i = 0; i < values.size(); i++) {
                Object v = values.get(i);
                if (v == null) ps.setObject(i + 1, null);
                else ps.setObject(i + 1, v);
            }
            ps.setLong(values.size() + 1, id);
            updated = ps.executeUpdate();
        }
        if (updated == 0) { sendJson(exchange, 404, Map.of("error", "not_found")); return; }

        Map<String, Object> row;
        try (Connection c = connect();
             PreparedStatement ps = c.prepareStatement(
                 "SELECT id, name, bio, \"createdAt\", \"issuedCurrency\", \"autoCreatedAt\", \"autoUpdatedAt\" FROM \"authors\" WHERE id = ?")) {
            ps.setLong(1, id);
            try (ResultSet rs = ps.executeQuery()) { rs.next(); row = rowToMap(rs); }
        }
        sendJson(exchange, 200, row);
    }

    /**
     * FR-036 wire-tier length enforcement mirroring the generated controller's
     * {@code @Size(max=…)} rules (name {@code @maxLength} 100, bio {@code @maxLength} 1000).
     * Only a PRESENT, non-null value is checked: an absent field is untouched (PATCH), a
     * present null on the nullable bio clears it, and a present null on a {@code @required}
     * field is already rejected upstream. Returns {@code true} when a bound is exceeded so
     * the caller emits the {@code {"error":"validation"}} envelope.
     */
    private static List<Map<String, Object>> lengthIssues(Map<String, Object> body) {
        List<Map<String, Object>> out = new ArrayList<>();
        if (body.get("name") instanceof String n && n.length() > 100) out.add(issue("too_big", "too long", "name"));
        if (body.get("bio") instanceof String b && b.length() > 1000) out.add(issue("too_big", "too long", "bio"));
        return out;
    }

    /** One validation issue: {@code {code, path, message}}; {@code path} is the field, empty when none is given. */
    private static Map<String, Object> issue(String code, String message, String... path) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("code", code);
        out.put("path", List.of(path));
        out.put("message", message);
        return out;
    }

    private static Map<String, Object> validationBody(List<Map<String, Object>> issues) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("error", "validation");
        out.put("issues", issues);
        return out;
    }

    private void deleteAuthor(HttpExchange exchange, String idStr) throws IOException, SQLException {
        Long id = parseLongOrNull(idStr);
        if (id == null) { sendJson(exchange, 400, Map.of("error", "invalid_id")); return; }
        int deleted;
        try (Connection c = connect();
             PreparedStatement ps = c.prepareStatement("DELETE FROM \"authors\" WHERE id = ?")) {
            ps.setLong(1, id);
            deleted = ps.executeUpdate();
        }
        if (deleted == 0) sendJson(exchange, 404, Map.of("error", "not_found"));
        else sendNoContent(exchange);
    }

    // -----------------------------------------------------------------------
    // Helpers
    // -----------------------------------------------------------------------

    private Connection connect() throws SQLException {
        return DriverManager.getConnection(pg.jdbcUrl(), pg.username(), pg.password());
    }

    private Map<String, Object> rowToMap(ResultSet rs) throws SQLException {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", rs.getLong("id"));
        row.put("name", rs.getString("name"));
        row.put("bio", rs.getString("bio"));
        OffsetDateTime ts = rs.getObject("createdAt", OffsetDateTime.class);
        // Normalize to a UTC instant on the wire: yyyy-MM-ddTHH:mm:ssZ (instant contract).
        row.put("createdAt", ts == null ? null : formatInstant(ts.toInstant()));
        // Issue #203 / ADR-0045 @autoSet timestamp columns — same instant wire form as createdAt.
        // FR-037 R1 — the writeOnce column surfaces on the wire so the
        // writeonce-patch-stripped scenario can assert it survives a PATCH.
        row.put("issuedCurrency", rs.getString("issuedCurrency"));
        OffsetDateTime autoCreated = rs.getObject("autoCreatedAt", OffsetDateTime.class);
        row.put("autoCreatedAt", autoCreated == null ? null : formatInstant(autoCreated.toInstant()));
        OffsetDateTime autoUpdated = rs.getObject("autoUpdatedAt", OffsetDateTime.class);
        row.put("autoUpdatedAt", autoUpdated == null ? null : formatInstant(autoUpdated.toInstant()));
        return row;
    }

    /** Answers {@code 400 unknown_fields} (keys in code-point order) when {@code body} carries an undeclared key. */
    private boolean refuseUnknownKeys(HttpExchange exchange, Map<String, Object> body) throws IOException {
        java.util.TreeSet<String> unknown = new java.util.TreeSet<>(body.keySet());
        unknown.removeAll(DECLARED_KEYS);
        if (unknown.isEmpty()) return false;
        sendJson(exchange, 400, Map.of("error", "unknown_fields", "fields", new ArrayList<>(unknown)));
        return true;
    }

    private Object readJsonBody(HttpExchange exchange) throws IOException {
        byte[] bytes = exchange.getRequestBody().readAllBytes();
        if (bytes.length == 0) return null;
        return mapper.readValue(bytes, Object.class);
    }

    private void sendJson(HttpExchange exchange, int status, Object body) throws IOException {
        byte[] bytes = mapper.writeValueAsBytes(body);
        exchange.getResponseHeaders().set("Content-Type", "application/json");
        exchange.sendResponseHeaders(status, bytes.length);
        try (OutputStream os = exchange.getResponseBody()) { os.write(bytes); }
    }

    private void sendNoContent(HttpExchange exchange) throws IOException {
        exchange.sendResponseHeaders(204, -1);
        exchange.getResponseBody().close();
    }

    /** Crude application/x-www-form-urlencoded query-string parser (single value per key). */
    private static Map<String, String> parseQs(String raw) {
        if (raw.isEmpty()) return Map.of();
        Map<String, String> out = new LinkedHashMap<>();
        for (String pair : raw.split("&")) {
            if (pair.isEmpty()) continue;
            int eq = pair.indexOf('=');
            if (eq < 0) { out.put(pair, ""); continue; }
            String k = URLDecoder.decode(pair.substring(0, eq), StandardCharsets.UTF_8);
            String v = URLDecoder.decode(pair.substring(eq + 1), StandardCharsets.UTF_8);
            out.put(k, v);
        }
        return out;
    }

    /**
     * Parse a corpus createdAt string into a UTC {@link OffsetDateTime} (JDBC-bindable
     * to {@code timestamp with time zone}). Corpus values are offset-less wall-clock
     * (yyyy-MM-ddTHH:mm:ss); per the instant wire contract an offset-less value is
     * interpreted as UTC, so we append {@code Z} when no zone is present.
     */
    private static OffsetDateTime parseInstant(String s) {
        if (s.endsWith("Z") || s.contains("+")) {
            return OffsetDateTime.parse(s).withOffsetSameInstant(ZoneOffset.UTC);
        }
        return OffsetDateTime.parse(s + "Z");
    }

    /** Parse a nullable seed @autoSet value (written verbatim), or {@code null} when absent. */
    private static OffsetDateTime seedInstantOrNull(Object raw) {
        return raw == null ? null : parseInstant(String.valueOf(raw));
    }

    /** Format an instant as the UTC wire form yyyy-MM-ddTHH:mm:ssZ. */
    private static String formatInstant(Instant instant) {
        return INSTANT_FMT.format(instant.atOffset(ZoneOffset.UTC)) + "Z";
    }

    private static Integer parseIntOrNull(String s) {
        if (s == null) return null;
        try { return Integer.parseInt(s); } catch (NumberFormatException e) { return null; }
    }

    private static Long parseLongOrNull(String s) {
        if (s == null) return null;
        try { return Long.parseLong(s); } catch (NumberFormatException e) { return null; }
    }
}
