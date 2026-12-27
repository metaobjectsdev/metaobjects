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

    /** Database dialect for collation-independent text sorting and NULL ordering. */
    public enum Dialect { POSTGRES, SQLITE, MYSQL }

    /**
     * Render {@code query} for Postgres. {@code columns} maps each field to its column; {@code stored} converts
     * an operand of a field whose column holds another form, such as an int-backed enum.
     * {@code nonNullFields} simplifies ASC keyset arms so Postgres can use plain index range scans.
     */
    public static ListQuerySql of(ListQuery query, Map<String, String> columns,
                                  Map<String, Function<Object, Object>> stored,
                                  java.util.Set<String> nonNullFields) {
        return of(query, columns, stored, nonNullFields, Dialect.POSTGRES);
    }

    /** Render {@code query} for the given {@code dialect}. */
    public static ListQuerySql of(ListQuery query, Map<String, String> columns,
                                  Map<String, Function<Object, Object>> stored,
                                  java.util.Set<String> nonNullFields,
                                  Dialect dialect) {
        Dialect d = dialect != null ? dialect : Dialect.POSTGRES;
        List<Object> params = new ArrayList<>();
        List<String> conditions = new ArrayList<>();
        if (query.filter() != null) conditions.add(condition(query.filter(), columns, stored, d, params));
        if (query.search() != null) {
            List<String> matches = new ArrayList<>();
            for (String field : query.search().fields()) {
                String col = column(columns, field, d);
                if (d == Dialect.POSTGRES) {
                    matches.add(col + " ILIKE ?");
                } else {
                    matches.add("LOWER(" + col + ") LIKE LOWER(?)");
                }
                params.add("%" + query.search().term() + "%");
            }
            conditions.add("(" + String.join(" OR ", matches) + ")");
        }
        if (query.afterValues() != null && !query.sort().isEmpty()) {
            conditions.add(keysetCondition(query.sort(), query.afterValues(), columns, stored, nonNullFields, d, params));
        }
        List<String> order = new ArrayList<>();
        for (ListQuery.Sort key : query.sort()) {
            String col = column(columns, key.field(), d);
            String expr = sortExpr(col, key.textCase(), d);
            boolean desc = ListQuery.DESC.equals(key.order());
            // Nulls sort as larger than any value.
            if (d == Dialect.MYSQL) {
                String nullRank = desc
                    ? "CASE WHEN " + col + " IS NULL THEN 0 ELSE 1 END ASC"
                    : "CASE WHEN " + col + " IS NULL THEN 1 ELSE 0 END ASC";
                order.add(nullRank + ", " + expr + (desc ? " DESC" : " ASC"));
            } else {
                order.add(expr + (desc ? " DESC NULLS FIRST" : " ASC NULLS LAST"));
            }
        }
        return new ListQuerySql(String.join(" AND ", conditions), Collections.unmodifiableList(params),
            String.join(", ", order));
    }

    /** {@code operand} with A to Z in lower case and every other character unchanged. */
    private static String foldAscii(String operand, Dialect dialect) {
        return switch (dialect) {
            case POSTGRES -> "LOWER(" + operand + " COLLATE \"C\")";
            case SQLITE -> "LOWER(" + operand + ")";
            case MYSQL -> {
                String folded = operand;
                for (char c = 'A'; c <= 'Z'; c++) {
                    folded = "REPLACE(" + folded + ", '" + c + "', '" + Character.toLowerCase(c) + "')";
                }
                yield folded;
            }
        };
    }

    private static String sortExpr(String col, String textCase, Dialect dialect) {
        if (textCase == null) return col;
        boolean ci = ListQuery.TEXT_SORT_CASE_INSENSITIVE.equals(textCase);
        String base = ci ? foldAscii(col, dialect) : col;
        return switch (dialect) {
            case POSTGRES -> ci ? base : base + " COLLATE \"C\"";
            case SQLITE -> base + " COLLATE BINARY";
            case MYSQL -> base + " COLLATE utf8mb4_bin";
        };
    }

    private static String sortParamExpr(String textCase, Dialect dialect) {
        if (textCase == null) return "?";
        return sortExpr(dialect == Dialect.POSTGRES ? "CAST(? AS TEXT)" : "?", textCase, dialect);
    }

    private static String keysetCondition(List<ListQuery.Sort> sort, List<Object> values,
                                          Map<String, String> columns,
                                          Map<String, Function<Object, Object>> stored,
                                          java.util.Set<String> nonNullFields,
                                          Dialect dialect,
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
                ListQuery.Sort pKey = sort.get(j);
                String pField = pKey.field();
                String pCol = column(columns, pField, dialect);
                Object pVal = values.get(j);
                if (pVal == null) {
                    parts.add(pCol + " IS NULL");
                } else {
                    String pExpr = sortExpr(pCol, pKey.textCase(), dialect);
                    String pParam = sortParamExpr(pKey.textCase(), dialect);
                    parts.add(pExpr + " = " + pParam);
                    params.add(stored.getOrDefault(pField, Function.identity()).apply(pVal));
                }
            }

            String col = column(columns, key.field(), dialect);
            if (desc && val == null) {
                parts.add(col + " IS NOT NULL");
            } else {
                String expr = sortExpr(col, key.textCase(), dialect);
                String param = sortParamExpr(key.textCase(), dialect);
                Object bound = stored.getOrDefault(key.field(), Function.identity()).apply(val);
                if (!desc) {
                    params.add(bound);
                    if (nonNullFields != null && nonNullFields.contains(key.field())) {
                        parts.add(expr + " > " + param);
                    } else {
                        parts.add("(" + expr + " > " + param + " OR " + col + " IS NULL)");
                    }
                } else {
                    params.add(bound);
                    parts.add(expr + " < " + param);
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
            String firstCol = column(columns, first.field(), dialect);
            if (firstVal == null) {
                if (!firstDesc) {
                    return "(" + firstCol + " IS NULL AND " + body + ")";
                }
            } else if (firstDesc) {
                String firstExpr = sortExpr(firstCol, first.textCase(), dialect);
                String firstParam = sortParamExpr(first.textCase(), dialect);
                params.add(start, stored.getOrDefault(first.field(), Function.identity()).apply(firstVal));
                return "(" + firstExpr + " <= " + firstParam + " AND " + body + ")";
            } else if (nonNullFields != null && nonNullFields.contains(first.field())) {
                String firstExpr = sortExpr(firstCol, first.textCase(), dialect);
                String firstParam = sortParamExpr(first.textCase(), dialect);
                params.add(start, stored.getOrDefault(first.field(), Function.identity()).apply(firstVal));
                return "(" + firstExpr + " >= " + firstParam + " AND " + body + ")";
            }
        }
        return body;
    }

    /**
     * Bind the parameters from placeholder {@code first} on and answer the next free index. On Postgres,
     * text is bound untyped so Postgres reads it as the column's type.
     */
    public int bind(PreparedStatement statement, int first) throws SQLException {
        boolean postgres = isPostgres(statement);
        int index = first;
        for (Object value : parameters) {
            if (postgres && value instanceof String s) statement.setObject(index++, s, Types.OTHER);
            else statement.setObject(index++, value);
        }
        return index;
    }

    private static boolean isPostgres(PreparedStatement statement) {
        try {
            java.sql.Connection c = statement.getConnection();
            if (c == null || c.getMetaData() == null) return true;
            String url = c.getMetaData().getURL();
            return url == null || url.startsWith("jdbc:postgresql:");
        } catch (SQLException e) {
            return true;
        }
    }

    private static String condition(ListQuery.Node node, Map<String, String> columns,
                                    Map<String, Function<Object, Object>> stored, Dialect dialect, List<Object> params) {
        if (node instanceof ListQuery.And and) return group(and.nodes(), " AND ", columns, stored, dialect, params);
        if (node instanceof ListQuery.Or or) return group(or.nodes(), " OR ", columns, stored, dialect, params);
        ListQuery.Leaf leaf = (ListQuery.Leaf) node;
        String column = column(columns, leaf.field(), dialect);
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
            case ListQuery.LIKE: {
                String pattern = String.valueOf(leaf.value());
                if (dialect == Dialect.SQLITE) {
                    params.add(likePatternToGlob(pattern));
                    return column + " GLOB ?";
                }
                params.add(normalizeLikePattern(pattern));
                if (dialect == Dialect.MYSQL) {
                    return column + " LIKE ? COLLATE utf8mb4_bin ESCAPE '\\\\'";
                }
                return column + " LIKE ? ESCAPE '\\'";
            }
            default:
                Object value = leaf.operand() instanceof java.math.BigDecimal
                    ? leaf.operand() : bound(leaf.value(), leaf);
                params.add(convert.apply(value));
                return column + " " + operator(leaf.op()) + " ?";
        }
    }

    /**
     * Prepare a contract {@code like} pattern for SQL {@code LIKE ... ESCAPE '\'}.
     * A backslash escapes only {@code %}, {@code _}, or {@code \}; any other backslash (including
     * a trailing one) is a plain backslash and is doubled so SQL engines match it literally.
     */
    public static String normalizeLikePattern(String pattern) {
        StringBuilder out = new StringBuilder(pattern.length());
        for (int i = 0; i < pattern.length(); i++) {
            char ch = pattern.charAt(i);
            if (ch == '\\') {
                if (i + 1 < pattern.length()) {
                    char next = pattern.charAt(i + 1);
                    if (next == '%' || next == '_' || next == '\\') {
                        out.append('\\').append(next);
                        i++;
                        continue;
                    }
                }
                out.append("\\\\");
            } else {
                out.append(ch);
            }
        }
        return out.toString();
    }

    /** Translate a contract {@code like} pattern to a case-sensitive SQLite {@code GLOB} pattern. */
    public static String likePatternToGlob(String pattern) {
        StringBuilder out = new StringBuilder(pattern.length());
        for (int i = 0; i < pattern.length(); i++) {
            char ch = pattern.charAt(i);
            if (ch == '\\') {
                if (i + 1 < pattern.length()) {
                    char next = pattern.charAt(i + 1);
                    if (next == '%' || next == '_' || next == '\\') {
                        out.append(next);
                        i++;
                        continue;
                    }
                }
                out.append('\\');
            } else if (ch == '%') {
                out.append('*');
            } else if (ch == '_') {
                out.append('?');
            } else if (ch == '*' || ch == '?' || ch == '[') {
                out.append('[').append(ch).append(']');
            } else {
                out.append(ch);
            }
        }
        return out.toString();
    }

    /** A decimal travels as canonical text in {@code value}; bind it as a number. */
    private static Object bound(Object value, ListQuery.Leaf leaf) {
        boolean decimal = leaf.operand() instanceof java.math.BigDecimal
            || (leaf.operand() instanceof List<?> list && !list.isEmpty() && list.get(0) instanceof java.math.BigDecimal);
        return decimal ? new java.math.BigDecimal((String) value) : value;
    }

    private static String group(List<ListQuery.Node> nodes, String joiner, Map<String, String> columns,
                                Map<String, Function<Object, Object>> stored, Dialect dialect, List<Object> params) {
        List<String> parts = new ArrayList<>(nodes.size());
        for (ListQuery.Node child : nodes) parts.add(condition(child, columns, stored, dialect, params));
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

    private static String column(Map<String, String> columns, String field, Dialect dialect) {
        String column = columns.get(field);
        if (column == null) throw new IllegalArgumentException("no column is mapped for field " + field);
        if (dialect == Dialect.MYSQL) {
            return "`" + column.replace("`", "``") + "`";
        }
        return "\"" + column.replace("\"", "\"\"") + "\"";
    }
}
