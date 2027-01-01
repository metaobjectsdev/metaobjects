package com.metaobjects.generator.spring.runtime;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.regex.Pattern;

/**
 * The one reading of a list route's query string. Faults are found in a fixed order, which is
 * part of the contract: bare field parameters, {@code limit}, {@code offset}, the filter
 * (depth-first, in the order its keys were sent), {@code sort}, then {@code search}.
 */
public final class ListQueryParser {

    public static final int MAX_NESTING = 5;
    public static final int MAX_IN_LIST = 100;
    public static final int MAX_SORT_KEYS = 3;

    private static final String FILTER = "filter";
    private static final String SORT = "sort";
    private static final String LIMIT = "limit";
    private static final String OFFSET = "offset";
    private static final String SEARCH = "search";
    private static final String WITH_MORE = "withMore";
    private static final String WITH_NEXT = "withNext";
    private static final String AFTER = "after";
    private static final Set<String> RESERVED = Set.of(
        FILTER, SORT, LIMIT, OFFSET, SEARCH, "withCount", WITH_MORE, WITH_NEXT, AFTER);

    private static final String SORT_EXPECTED = "sort=<field>:asc|desc";
    private static final String SORT_REPEATED_EXPECTED = "each field at most once";
    private static final String PAGE_EXPECTED = "a non-negative integer (0 or more)";
    public static final String AFTER_EXPECTED = "a marker from this list's `next`, sent with the same sort";
    private static final String MARKER_LIMIT_EXPECTED = "an integer of 1 or more when paging with withNext or after";
    private static final long MAX_PAGE_VALUE = (1L << 53) - 1;
    private static final Pattern DIGITS = Pattern.compile("\\d+");
    private static final Pattern NUMBER = Pattern.compile("\\s*[+-]?(\\d+(\\.\\d*)?|\\.\\d+)([eE][+-]?\\d+)?\\s*");
    private static final Pattern ARRAY_INDEX = Pattern.compile("0|[1-9]\\d{0,8}");

    private ListQueryParser() { /* no instances */ }

    /** The parsed query, or the body of the {@code 400} that refuses the request. */
    public record Result(ListQuery query, Map<String, Object> error) { }

    /** Parse {@code rawQuery}, the query string still percent-encoded. */
    public static Result parse(String rawQuery, ListQueryRules rules) {
        return parse(rawQuery, rules, Set.of(), true);
    }

    /** Parse {@code rawQuery} with additional route-owned reserved parameter names (e.g. {@code "format"}). */
    public static Result parse(String rawQuery, ListQueryRules rules, String... routeParams) {
        return parse(rawQuery, rules, Set.of(routeParams), true);
    }

    /**
     * Parse the filter, sort and search of a route that reads {@code limit} and {@code offset}
     * itself. {@code routeParams} are further parameter names the route owns.
     */
    public static Result parseWithoutPage(String rawQuery, ListQueryRules rules, String... routeParams) {
        return parse(rawQuery, rules, Set.of(routeParams), false);
    }

    /** The 400 body for a broken or mismatched {@code ?after=} marker. */
    public static Map<String, Object> brokenMarker(String raw) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("error", "pagination.invalid_value");
        body.put("param", AFTER);
        body.put("value", raw);
        body.put("expected", AFTER_EXPECTED);
        return body;
    }

    /** The 400 body for {@code withNext} or {@code after} on a keyless list (report or keyless projection). */
    public static Map<String, Object> noIdentity(String param) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("error", "pagination.no_identity");
        body.put("param", param);
        return body;
    }

    /**
     * The effective sort order: the requested sort keys followed by any missing primary-identity
     * fields, ascending.
     */
    public static List<ListQuery.Sort> effectiveSort(List<ListQuery.Sort> sorts, List<String> identity) {
        List<ListQuery.Sort> out = new ArrayList<>(sorts.size() + identity.size());
        Set<String> seen = new java.util.HashSet<>();
        for (ListQuery.Sort s : sorts) {
            if (seen.add(s.field())) out.add(s);
        }
        for (String id : identity) {
            if (seen.add(id)) out.add(new ListQuery.Sort(id, ListQuery.ASC));
        }
        return List.copyOf(out);
    }

    private static Result parse(String rawQuery, ListQueryRules rules, Set<String> routeParams, boolean page) {
        try {
            Set<String> repeated = new java.util.HashSet<>();
            Map<String, Object> query = readQueryString(rawQuery, repeated);
            rejectBareFields(query, repeated, rules, routeParams);
            Long limit = page ? pageBound(query, LIMIT) : null;
            Long offset = page ? pageBound(query, OFFSET) : null;

            ListQuery.Node filter = null;
            if (query.get(FILTER) instanceof Map<?, ?> tree) filter = node(tree, rules, 0);

            List<ListQuery.Sort> sort = List.of();
            String requestedSort = "";
            if (query.get(SORT) instanceof String raw) {
                sort = sorts(raw, rules);
                requestedSort = raw;
            }

            boolean withMore = boolFlag(query, WITH_MORE, repeated);
            boolean withNext = boolFlag(query, WITH_NEXT, repeated);
            String after = null;
            if (query.containsKey(AFTER)) {
                Object rawAfter = query.get(AFTER);
                if (!(rawAfter instanceof String s) || s.isEmpty() || repeated.contains(AFTER)) {
                    throw new Refusal("pagination.invalid_value",
                        "param", AFTER, "value", text(rawAfter), "expected", AFTER_EXPECTED);
                }
                after = s;
            }
            if (after != null && offset != null) {
                throw new Refusal("pagination.after_with_offset");
            }
            if ((withNext || after != null) && limit != null && limit == 0L) {
                throw new Refusal("pagination.invalid_value",
                    "param", LIMIT, "value", "0", "expected", MARKER_LIMIT_EXPECTED);
            }

            ListQuery.Search search = null;
            if (query.get(SEARCH) instanceof String term && !term.isEmpty()) {
                List<String> fields = rules.searchFields();
                if (!fields.isEmpty()) search = new ListQuery.Search(term, fields);
            }
            return new Result(new ListQuery(filter, search, sort, limit, offset, withMore, withNext, after, null, requestedSort), null);
        } catch (Refusal refusal) {
            return new Result(null, refusal.body);
        }
    }

    private static boolean boolFlag(Map<String, Object> query, String name, Set<String> repeated) {
        if (repeated.contains(name)) return false;
        Object raw = query.get(name);
        return raw instanceof String s && ("1".equals(s) || "true".equalsIgnoreCase(s));
    }

    // ---- refusals ----------------------------------------------------------

    private static final class Refusal extends RuntimeException {
        private final transient Map<String, Object> body = new LinkedHashMap<>();

        private Refusal(String code, Object... details) {
            super(code, null, false, false);
            body.put("error", code);
            for (int i = 0; i < details.length; i += 2) body.put((String) details[i], details[i + 1]);
        }

        /** Adds the {@code message} of a word that only the subtype routes take. */
        private Refusal elsewhere(String word, ListQueryRules rules) {
            String message = rules.elsewhere().get(word);
            if (message != null) body.put("message", message);
            return this;
        }
    }

    private static void rejectBareFields(Map<String, Object> query, Set<String> repeated, ListQueryRules rules,
                                         Set<String> routeParams) {
        for (Map.Entry<String, Object> e : query.entrySet()) {
            String key = e.getKey();
            if (RESERVED.contains(key) || routeParams.contains(key)) continue;
            if (rules.filters().containsKey(key)) {
                String shown = e.getValue() instanceof String s && !repeated.contains(key) ? s : "<value>";
                throw new Refusal("filter.bare_field", "field", key, "expected", "filter[" + key + "][eq]=" + shown);
            }
            if (rules.fieldNames().contains(key)) {
                throw new Refusal("filter.bare_field", "field", key, "filterable", false,
                    "expected", "a filterable field \u2014 \"" + key + "\" is not @filterable",
                    "allowed", List.copyOf(rules.filters().keySet()));
            }
        }
    }

    private static Long pageBound(Map<String, Object> query, String name) {
        Object value = query.get(name);
        if (value == null) return null;
        String text = text(value);
        if (DIGITS.matcher(text).matches()) {
            try {
                long n = Long.parseLong(text);
                if (n <= MAX_PAGE_VALUE) return n;
            } catch (NumberFormatException tooLong) {
                // falls through to the refusal
            }
        }
        throw new Refusal("pagination.invalid_value", "param", name, "value", text, "expected", PAGE_EXPECTED);
    }

    private static ListQuery.Node node(Map<?, ?> tree, ListQueryRules rules, int depth) {
        if (depth > MAX_NESTING) throw new Refusal("filter.nesting_too_deep", "limit", MAX_NESTING);
        List<ListQuery.Node> parts = new ArrayList<>();
        for (Map.Entry<?, ?> e : tree.entrySet()) {
            String key = (String) e.getKey();
            Object value = e.getValue();
            if (key.equals("or") || key.equals("and")) {
                if (!(value instanceof Map<?, ?> branches)) throw new Refusal("invalid_filter_value", "field", key);
                List<ListQuery.Node> subs = new ArrayList<>();
                for (Object branch : branches.values()) {
                    if (!(branch instanceof Map<?, ?> sub)) throw new Refusal("invalid_filter_value", "field", key);
                    ListQuery.Node child = node(sub, rules, depth + 1);
                    if (child != null) subs.add(child);
                }
                if (subs.size() == 1) parts.add(subs.get(0));
                else if (subs.size() > 1) parts.add(key.equals("or") ? new ListQuery.Or(subs) : new ListQuery.And(subs));
                continue;
            }
            FieldRule rule = rules.filters().get(key);
            if (rule == null) {
                throw new Refusal("invalid_filter_field", "field", key,
                    "allowed", List.copyOf(rules.filters().keySet())).elsewhere(key, rules);
            }
            if (value instanceof Map<?, ?> ops) {
                for (Map.Entry<?, ?> op : ops.entrySet()) {
                    parts.add(leaf(key, rules.modelName(key), rule, (String) op.getKey(), op.getValue()));
                }
            } else {
                parts.add(leaf(key, rules.modelName(key), rule, ListQuery.EQ, value));
            }
        }
        if (parts.isEmpty()) return null;
        return parts.size() == 1 ? parts.get(0) : new ListQuery.And(parts);
    }

    /** One condition: a refusal names {@code field}, the word that was sent; the leaf carries {@code model}. */
    private static ListQuery.Leaf leaf(String field, String model, FieldRule rule, String op, Object raw) {
        if (!rule.ops().contains(op)) {
            throw new Refusal("invalid_filter_op", "field", field, "op", op, "allowed", rule.ops());
        }
        String text = text(raw);
        if (op.equals(ListQuery.IN)) {
            List<Object> values = new ArrayList<>();
            List<Object> operands = new ArrayList<>();
            for (String part : text.split(",", -1)) {
                String element = part.trim();
                values.add(value(field, op, rule, element));
                operands.add(operand(rule, element));
            }
            if (values.size() > MAX_IN_LIST) {
                throw new Refusal("filter.in_too_large", "field", field, "limit", MAX_IN_LIST);
            }
            return new ListQuery.Leaf(model, op, List.copyOf(values), List.copyOf(operands));
        }
        if (op.equals(ListQuery.LIKE) && text.startsWith("%") && !rule.leadingWildcard()) {
            throw new Refusal("filter.leading_wildcard_disallowed", "field", field);
        }
        if (op.equals(ListQuery.IS_NULL)) {
            Boolean isNull = asBoolean(text);
            if (isNull == null) throw new Refusal("invalid_filter_value", "field", field, "op", op, "expected", "boolean");
            return new ListQuery.Leaf(model, op, isNull, isNull);
        }
        Object value = value(field, op, rule, text);
        return new ListQuery.Leaf(model, op, value, operand(rule, text));
    }

    private static Object value(String field, String op, FieldRule rule, String s) {
        if (!rule.enumValues().isEmpty() && !op.equals(ListQuery.LIKE) && !rule.enumValues().contains(s)) {
            throw new Refusal("invalid_filter_value", "field", field, "op", op,
                "expected", "one of: " + String.join(", ", rule.enumValues()), "allowed", rule.enumValues());
        }
        FilterValueFormat.Format format = rule.format();
        if (format != null && !op.equals(ListQuery.LIKE)) {
            if (!FilterValueFormat.matches(format, s)) {
                if (format == FilterValueFormat.Format.TIMESTAMP && FilterValueFormat.looksLikeUnencodedPlusOffset(s)) {
                    throw new Refusal("invalid_filter_value", "field", field, "op", op,
                        "expected", format.expected(), "hint", FilterValueFormat.PLUS_OFFSET_HINT);
                }
                throw new Refusal("invalid_filter_value", "field", field, "op", op, "expected", format.expected());
            }
            return switch (format) {
                case DECIMAL -> CanonicalDecimal.format(CanonicalDecimal.parseFilterOperand(s));
                case TIMESTAMP -> rule.instant() ? FilterValueFormat.utcInstant(s) : FilterValueFormat.utcIfZoned(s);
                default -> s;
            };
        }
        if (rule.kind() == FieldRule.Kind.BOOLEAN) {
            Boolean b = asBoolean(s);
            if (b == null) throw new Refusal("invalid_filter_value", "field", field, "op", op, "expected", "boolean");
            return b;
        }
        if (rule.kind() == FieldRule.Kind.NUMBER) return number(field, op, rule, s);
        return s;
    }

    private static Object number(String field, String op, FieldRule rule, String s) {
        if (rule.integer()) {
            try {
                return Long.parseLong(s);
            } catch (NumberFormatException notPlain) {
                // "1.0" and "1e3" are integers too
            }
        }
        double n = NUMBER.matcher(s).matches() ? Double.parseDouble(s) : Double.NaN;
        if (!Double.isFinite(n)) throw new Refusal("invalid_filter_value", "field", field, "op", op, "expected", "number");
        if (rule.integer()) {
            try {
                return new BigDecimal(s.trim()).longValueExact();
            } catch (ArithmeticException fraction) {
                throw new Refusal("invalid_filter_value", "field", field, "op", op,
                    "expected", "integer (a whole number)");
            }
        }
        return n;
    }

    /** The operand as a {@link FilterPredicate} carries it; {@code s} has already passed {@link #value}. */
    private static Object operand(FieldRule rule, String s) {
        return switch (rule.operand()) {
            case DECIMAL -> CanonicalDecimal.parseFilterOperand(s);
            case DURATION -> CanonicalDuration.parse(s);
            case TEXT -> s;
        };
    }

    private static Boolean asBoolean(String s) {
        if (s.equals("true") || s.equals("1")) return Boolean.TRUE;
        if (s.equals("false") || s.equals("0")) return Boolean.FALSE;
        return null;
    }

    private static List<ListQuery.Sort> sorts(String raw, ListQueryRules rules) {
        String[] parts = raw.split(",", -1);
        if (parts.length > MAX_SORT_KEYS) {
            throw new Refusal("sort.too_many_keys", "limit", MAX_SORT_KEYS);
        }
        List<ListQuery.Sort> out = new ArrayList<>(parts.length);
        Set<String> seen = new java.util.HashSet<>();
        List<String> allowed = List.copyOf(rules.sorts().keySet());
        for (String part : parts) {
            String[] segs = part.split(":", -1);
            String field = segs[0];
            String defaultOrder = rules.sorts().get(field);
            if (defaultOrder == null) {
                throw new Refusal("invalid_sort", "field", field, "expected", SORT_EXPECTED, "allowed", allowed)
                    .elsewhere(field, rules);
            }
            if (!seen.add(field)) {
                throw new Refusal("invalid_sort", "field", field, "expected", SORT_REPEATED_EXPECTED, "allowed", allowed);
            }
            if (segs.length > 3) {
                throw new Refusal("invalid_sort", "field", field, "expected", SORT_EXPECTED, "allowed", allowed);
            }
            String sent = segs.length >= 2 ? segs[1] : null;
            String order = sent != null ? sent.toLowerCase(java.util.Locale.ROOT) : defaultOrder;
            if (!ListQuery.ASC.equals(order) && !ListQuery.DESC.equals(order)) {
                throw new Refusal("invalid_sort", "field", field, "expected", SORT_EXPECTED, "allowed", allowed);
            }
            String textCase = null;
            if (segs.length == 3) {
                String mode = segs[2];
                if ((!ListQuery.TEXT_SORT_CASE_INSENSITIVE.equals(mode) && !ListQuery.TEXT_SORT_CASE_SENSITIVE.equals(mode))
                        || !rules.textSortCasesFor(field).contains(mode)) {
                    throw new Refusal("invalid_sort", "field", field, "expected", SORT_EXPECTED, "allowed", allowed);
                }
                textCase = mode;
            }
            out.add(new ListQuery.Sort(rules.modelName(field), order, textCase));
        }
        return List.copyOf(out);
    }

    // ---- the query string --------------------------------------------------

    private static String text(Object value) {
        return value instanceof String s ? s : "[object Object]";
    }

    /**
     * The bracketed query string as nested maps: {@code a[b][c]=v} nests, a repeated key joins
     * its values with commas, and integer keys come first in numeric order.
     */
    private static Map<String, Object> readQueryString(String rawQuery, Set<String> repeated) {
        Map<String, Object> root = new LinkedHashMap<>();
        if (rawQuery == null) return root;
        for (String pair : rawQuery.split("&")) {
            if (pair.isEmpty()) continue;
            int eq = pair.indexOf('=');
            String key = decode(eq < 0 ? pair : pair.substring(0, eq));
            String value = eq < 0 ? "" : decode(pair.substring(eq + 1));
            List<String> path = keyPath(key);
            if (path.get(0).isEmpty()) continue;
            if (path.size() == 1 && root.containsKey(path.get(0))) repeated.add(path.get(0));
            put(root, path, value);
        }
        return inIndexOrder(root);
    }

    private static List<String> keyPath(String key) {
        List<String> path = new ArrayList<>();
        int open = key.indexOf('[');
        if (open <= 0) {
            path.add(key);
            return path;
        }
        path.add(key.substring(0, open));
        int at = open;
        while (at < key.length() && key.charAt(at) == '[') {
            int close = key.indexOf(']', at);
            if (close < 0) break;
            path.add(key.substring(at + 1, close));
            at = close + 1;
        }
        if (at < key.length()) path.set(path.size() - 1, path.get(path.size() - 1) + key.substring(at));
        return path;
    }

    @SuppressWarnings("unchecked")
    private static void put(Map<String, Object> into, List<String> path, String value) {
        Map<String, Object> at = into;
        for (int i = 0; i < path.size() - 1; i++) {
            Object next = at.get(path.get(i));
            if (!(next instanceof Map)) {
                next = new LinkedHashMap<String, Object>();
                at.put(path.get(i), next);
            }
            at = (Map<String, Object>) next;
        }
        String last = path.get(path.size() - 1);
        Object existing = at.get(last);
        if (existing instanceof Map) return;
        at.put(last, existing == null ? value : existing + "," + value);
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> inIndexOrder(Map<String, Object> map) {
        TreeMap<Long, String> indexes = new TreeMap<>();
        for (String key : map.keySet()) {
            if (ARRAY_INDEX.matcher(key).matches()) indexes.put(Long.parseLong(key), key);
        }
        List<String> keys = new ArrayList<>(indexes.values());
        for (String key : map.keySet()) {
            if (!ARRAY_INDEX.matcher(key).matches()) keys.add(key);
        }
        Map<String, Object> out = new LinkedHashMap<>();
        for (String key : keys) {
            Object value = map.get(key);
            out.put(key, value instanceof Map ? inIndexOrder((Map<String, Object>) value) : value);
        }
        return out;
    }

    /** Percent and plus decoding; a malformed escape is kept as sent. */
    private static String decode(String s) {
        try {
            return java.net.URLDecoder.decode(s, StandardCharsets.UTF_8);
        } catch (IllegalArgumentException malformed) {
            return s;
        }
    }
}
