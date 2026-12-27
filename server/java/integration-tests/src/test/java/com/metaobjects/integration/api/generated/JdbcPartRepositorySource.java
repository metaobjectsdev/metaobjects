package com.metaobjects.integration.api.generated;

/**
 * The hand-written JDBC repository behind the generated {@code PartController}: the consumer seam
 * an adopter writes, answering from Postgres with the runtime's {@code ListQuerySql}. It is source
 * text because the interface it implements is generated.
 */
public final class JdbcPartRepositorySource {
    private JdbcPartRepositorySource() {}

    public static final String SIMPLE_NAME = "JdbcPartRepository";

    public static final String SOURCE = """
        package acme.stockroom;

        import com.fasterxml.jackson.core.type.TypeReference;
        import com.fasterxml.jackson.databind.ObjectMapper;
        import com.metaobjects.generator.spring.runtime.FilterPredicate;
        import com.metaobjects.generator.spring.runtime.ListQuery;
        import com.metaobjects.generator.spring.runtime.ListQuerySql;

        import java.sql.Connection;
        import java.sql.DriverManager;
        import java.sql.PreparedStatement;
        import java.sql.ResultSet;
        import java.sql.SQLException;
        import java.util.ArrayList;
        import java.util.LinkedHashMap;
        import java.util.List;
        import java.util.Map;
        import java.util.Optional;

        public final class JdbcPartRepository implements PartRepository {
            private static final List<String> FIELDS = List.of("id", "name", "sku", "category", "stock", "notes", "priority");
            private static final Map<String, Integer> PRIORITY = Map.of("low", 10, "medium", 20, "high", 30);
            private static final Map<String, java.util.function.Function<Object, Object>> STORED =
                Map.of("priority", value -> PRIORITY.get(value.toString()));
            private static final java.util.Set<String> NON_NULL = java.util.Set.of("id", "name", "sku", "category", "stock");
            private static final Map<String, String> COLUMNS = new LinkedHashMap<>();
            static {
                for (String f : FIELDS) COLUMNS.put(f, f);
            }

            private final ObjectMapper mapper = new ObjectMapper();
            private final String url;
            private final String user;
            private final String password;

            public JdbcPartRepository(String url, String user, String password) {
                this.url = url;
                this.user = user;
                this.password = password;
            }

            // No @Override on the two ListQuery methods: the interface's defaults are what they replace.
            public List<PartDto> list(ListQuery query) {
                ListQuerySql sql = ListQuerySql.of(query, COLUMNS, STORED, NON_NULL);
                String orderBy = sql.orderBy().isEmpty() ? "\\"id\\" ASC" : sql.orderBy();
                String text = "SELECT * FROM \\"parts\\"" + where(sql) + " ORDER BY " + orderBy + " LIMIT ? OFFSET ?";
                return run(text, sql, List.of(query.limit(), query.offset()), this::rows);
            }

            public long count(ListQuery query) {
                ListQuerySql sql = ListQuerySql.of(query.withoutAfter(), COLUMNS, STORED, NON_NULL);
                return run("SELECT COUNT(*) FROM \\"parts\\"" + where(sql), sql, List.of(), ps -> {
                    try (ResultSet rs = ps.executeQuery()) {
                        rs.next();
                        return rs.getLong(1);
                    }
                });
            }

            @Override
            public List<PartDto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) {
                List<ListQuery.Sort> keys = sort == null
                    ? List.of() : List.of(new ListQuery.Sort(sort.field(), sort.direction()));
                return list(new ListQuery(and(filters), null, keys, (long) limit, (long) offset,
                    false, false, null, null, null));
            }

            @Override
            public long count(List<FilterPredicate> filters) {
                return count(new ListQuery(and(filters), null, List.of(), null, null, false, false, null, null, null));
            }

            @Override
            public Optional<PartDto> findById(Long id) {
                return query("SELECT * FROM \\"parts\\" WHERE \\"id\\" = ?", List.of(id)).stream().findFirst();
            }

            @Override
            public PartDto create(PartDto dto) {
                Map<String, Object> values = mapper.convertValue(dto, new TypeReference<Map<String, Object>>() {});
                return query("INSERT INTO \\"parts\\" (\\"name\\", \\"sku\\", \\"category\\", \\"stock\\", \\"notes\\")"
                    + " VALUES (?, ?, ?, ?, ?) RETURNING *",
                    java.util.Arrays.asList(values.get("name"), values.get("sku"), values.get("category"),
                        values.get("stock"), values.get("notes"))).get(0);
            }

            @Override
            public Optional<PartDto> update(Long id, PartDto dto) {
                throw new UnsupportedOperationException("no scenario updates a part");
            }

            @Override
            public Optional<PartDto> patch(Long id, PartPatch patch) {
                Optional<PartDto> cur = findById(id);
                if (cur.isEmpty()) return Optional.empty();
                PartDto prev = cur.get();
                Object name = patch.hasName() ? patch.name() : prev.name();
                Object sku = patch.hasSku() ? patch.sku() : prev.sku();
                Object category = patch.hasCategory() ? patch.category() : prev.category();
                Object stock = patch.hasStock() ? patch.stock() : prev.stock();
                Object notes = patch.hasNotes() ? patch.notes() : prev.notes();
                List<PartDto> updated = query(
                    "UPDATE \\"parts\\" SET \\"name\\" = ?, \\"sku\\" = ?, \\"category\\" = ?, \\"stock\\" = ?, \\"notes\\" = ? WHERE \\"id\\" = ? RETURNING *",
                    java.util.Arrays.asList(name, sku, category == null ? null : category.toString(), stock, notes, id));
                return updated.stream().findFirst();
            }

            @Override
            public boolean delete(Long id) {
                try (Connection c = DriverManager.getConnection(url, user, password);
                     PreparedStatement ps = c.prepareStatement("DELETE FROM \\"parts\\" WHERE \\"id\\" = ?")) {
                    ps.setObject(1, id);
                    return ps.executeUpdate() > 0;
                } catch (SQLException e) {
                    throw new IllegalStateException(e.getMessage(), e);
                }
            }

            private static ListQuery.Node and(List<FilterPredicate> filters) {
                if (filters.isEmpty()) return null;
                List<ListQuery.Node> nodes = new ArrayList<>();
                for (FilterPredicate p : filters) nodes.add(new ListQuery.Leaf(p.field(), p.op(), p.value()));
                return new ListQuery.And(nodes);
            }

            private static String where(ListQuerySql sql) {
                return sql.where().isEmpty() ? "" : " WHERE " + sql.where();
            }

            private interface Work<T> {
                T apply(PreparedStatement ps) throws SQLException;
            }

            private <T> T run(String text, ListQuerySql sql, List<Object> more, Work<T> work) {
                try (Connection c = DriverManager.getConnection(url, user, password);
                     PreparedStatement ps = c.prepareStatement(text)) {
                    int next = sql.bind(ps, 1);
                    for (Object value : more) ps.setObject(next++, value);
                    return work.apply(ps);
                } catch (SQLException e) {
                    throw new IllegalStateException(e.getMessage(), e);
                }
            }

            private List<PartDto> query(String text, List<Object> parameters) {
                try (Connection c = DriverManager.getConnection(url, user, password);
                     PreparedStatement ps = c.prepareStatement(text)) {
                    int next = 1;
                    for (Object value : parameters) ps.setObject(next++, value);
                    return rows(ps);
                } catch (SQLException e) {
                    throw new IllegalStateException(e.getMessage(), e);
                }
            }

            private List<PartDto> rows(PreparedStatement ps) throws SQLException {
                List<PartDto> out = new ArrayList<>();
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        Map<String, Object> row = new LinkedHashMap<>();
                        for (String f : FIELDS) row.put(f, rs.getObject(f));
                        PRIORITY.forEach((member, stored) -> {
                            if (stored.equals(row.get("priority"))) row.put("priority", member);
                        });
                        out.add(mapper.convertValue(row, PartDto.class));
                    }
                }
                return out;
            }
        }
        """;
}
