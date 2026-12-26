package com.metaobjects.generator.spring.runtime;

import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Types;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.function.Function;

/**
 * A {@link ListQuery} as Postgres SQL, for a hand-written JDBC repository. Every operand is a
 * bound parameter; a column name comes only from the caller's map.
 *
 * @param where      the condition without the {@code WHERE} keyword, or "" when there is none
 * @param parameters the values of the condition's placeholders, in order
 * @param orderBy    the sort without the {@code ORDER BY} keywords, or "" when there is none
 */
public record ListQuerySql(String where, List<Object> parameters, String orderBy) {

    /** Render with every operand bound as parsed. */
    public static ListQuerySql of(ListQuery query, Map<String, String> columns) {
        return of(query, columns, Map.of(), java.util.Set.of());
    }

    /**
     * Render {@code query}. {@code columns} maps each field to its column; {@code stored} converts
     * an operand of a field whose column holds another form, such as an int-backed enum.
     */
    public static ListQuerySql of(ListQuery query, Map<String, String> columns,
                                  Map<String, Function<Object, Object>> stored) {
        return of(query, columns, stored, java.util.Set.of());
    }

    /**
     * Render {@code query} with optional {@code nonNullFields} (used to simplify ASC keyset arms
     * on non-nullable columns so Postgres can use plain index range scans).
     */
    public static ListQuerySql of(ListQuery query, Map<String, String> columns,
                                  Map<String, Function<Object, Object>> stored,
                                  java.util.Set<String> nonNullFields) {
        List<Object> params = new ArrayList<>();
        List<String> conditions = new ArrayList<>();
        if (query.filter() != null) conditions.add(condition(query.filter(), columns, stored, params));
        if (query.search() != null) {
            List<String> matches = new ArrayList<>();
            for (String field : query.search().fields()) {
                matches.add(column(columns, field) + " ILIKE ?");
                params.add("%" + query.search().term() + "%");
            }
            conditions.add("(" + String.join(" OR ", matches) + ")");
        }
        if (query.afterValues() != null && !query.sort().isEmpty()) {
            conditions.add(keysetCondition(query.sort(), query.afterValues(), columns, stored, nonNullFields, params));
        }
        List<String> order = new ArrayList<>();
        for (ListQuery.Sort key : query.sort()) {
            // Nulls sort as larger than any value.
            order.add(column(columns, key.field())
                + (ListQuery.DESC.equals(key.order()) ? " DESC NULLS FIRST" : " ASC NULLS LAST"));
        }
        return new ListQuerySql(String.join(" AND ", conditions), Collections.unmodifiableList(params),
            String.join(", ", order));
    }

    private static String keysetCondition(List<ListQuery.Sort> sort, List<Object> values,
                                          Map<String, String> columns,
                                          Map<String, Function<Object, Object>> stored,
                                          java.util.Set<String> nonNullFields,
                                          List<Object> params) {
        int start = params.size();
        List<String> disjuncts = new ArrayList<>();
        for (int i = 0; i < sort.size(); i++) {
            ListQuery.Sort key = sort.get(i);
            boolean desc = ListQuery.DESC.equals(key.order());
            Object val = values.get(i);
            if (!desc && val == null) continue; // ASC NULLS LAST: nothing strictly greater than NULL

            List<String> parts = new ArrayList<>(i + 1);
            for (int j = 0; j < i; j++) {
                String pField = sort.get(j).field();
                String pCol = column(columns, pField);
                Object pVal = values.get(j);
                if (pVal == null) {
                    parts.add(pCol + " IS NULL");
                } else {
                    parts.add(pCol + " = ?");
                    params.add(stored.getOrDefault(pField, Function.identity()).apply(pVal));
                }
            }

            String col = column(columns, key.field());
            if (desc && val == null) {
                parts.add(col + " IS NOT NULL");
            } else {
                Object bound = stored.getOrDefault(key.field(), Function.identity()).apply(val);
                if (!desc) {
                    params.add(bound);
                    if (nonNullFields != null && nonNullFields.contains(key.field())) {
                        parts.add(col + " > ?");
                    } else {
                        parts.add("(" + col + " > ? OR " + col + " IS NULL)");
                    }
                } else {
                    params.add(bound);
                    parts.add(col + " < ?");
                }
            }
            disjuncts.add("(" + String.join(" AND ", parts) + ")");
        }
        if (disjuncts.isEmpty()) return "FALSE";
        String body = "(" + String.join(" OR ", disjuncts) + ")";
        if (sort.size() > 1) {
            ListQuery.Sort first = sort.get(0);
            boolean firstDesc = ListQuery.DESC.equals(first.order());
            Object firstVal = values.get(0);
            String firstCol = column(columns, first.field());
            if (firstVal == null) {
                if (!firstDesc) {
                    return "(" + firstCol + " IS NULL AND " + body + ")";
                }
            } else if (firstDesc) {
                params.add(start, stored.getOrDefault(first.field(), Function.identity()).apply(firstVal));
                return "(" + firstCol + " <= ? AND " + body + ")";
            } else if (nonNullFields != null && nonNullFields.contains(first.field())) {
                params.add(start, stored.getOrDefault(first.field(), Function.identity()).apply(firstVal));
                return "(" + firstCol + " >= ? AND " + body + ")";
            }
        }
        return body;
    }

    /**
     * Bind the parameters from placeholder {@code first} on and answer the next free index. Text is
     * bound untyped, so Postgres reads it as the column's type.
     */
    public int bind(PreparedStatement statement, int first) throws SQLException {
        int index = first;
        for (Object value : parameters) {
            if (value instanceof String s) statement.setObject(index++, s, Types.OTHER);
            else statement.setObject(index++, value);
        }
        return index;
    }

    private static String condition(ListQuery.Node node, Map<String, String> columns,
                                    Map<String, Function<Object, Object>> stored, List<Object> params) {
        if (node instanceof ListQuery.And and) return group(and.nodes(), " AND ", columns, stored, params);
        if (node instanceof ListQuery.Or or) return group(or.nodes(), " OR ", columns, stored, params);
        ListQuery.Leaf leaf = (ListQuery.Leaf) node;
        String column = column(columns, leaf.field());
        Function<Object, Object> convert = stored.getOrDefault(leaf.field(), Function.identity());
        switch (leaf.op()) {
            case ListQuery.IS_NULL:
                return column + (Boolean.TRUE.equals(leaf.value()) ? " IS NULL" : " IS NOT NULL");
            case ListQuery.IN: {
                List<?> values = (List<?>) leaf.value();
                if (values.isEmpty()) return "FALSE";
                for (Object value : values) params.add(convert.apply(bound(value, leaf)));
                return column + " IN (" + String.join(", ", Collections.nCopies(values.size(), "?")) + ")";
            }
            case ListQuery.LIKE:
                params.add(leaf.value());
                return column + " LIKE ?";
            default:
                Object value = leaf.operand() instanceof java.math.BigDecimal
                    ? leaf.operand() : bound(leaf.value(), leaf);
                params.add(convert.apply(value));
                return column + " " + operator(leaf.op()) + " ?";
        }
    }

    /** A decimal travels as canonical text in {@code value}; bind it as a number. */
    private static Object bound(Object value, ListQuery.Leaf leaf) {
        boolean decimal = leaf.operand() instanceof java.math.BigDecimal
            || (leaf.operand() instanceof List<?> list && !list.isEmpty() && list.get(0) instanceof java.math.BigDecimal);
        return decimal ? new java.math.BigDecimal((String) value) : value;
    }

    private static String group(List<ListQuery.Node> nodes, String joiner, Map<String, String> columns,
                                Map<String, Function<Object, Object>> stored, List<Object> params) {
        List<String> parts = new ArrayList<>(nodes.size());
        for (ListQuery.Node child : nodes) parts.add(condition(child, columns, stored, params));
        return "(" + String.join(joiner, parts) + ")";
    }

    private static String operator(String op) {
        return switch (op) {
            case ListQuery.EQ -> "=";
            case ListQuery.NE -> "<>";
            case ListQuery.GT -> ">";
            case ListQuery.GTE -> ">=";
            case ListQuery.LT -> "<";
            case ListQuery.LTE -> "<=";
            default -> throw new IllegalArgumentException("unknown filter operator: " + op);
        };
    }

    private static String column(Map<String, String> columns, String field) {
        String column = columns.get(field);
        if (column == null) throw new IllegalArgumentException("no column is mapped for field " + field);
        return "\"" + column.replace("\"", "\"\"") + "\"";
    }
}
