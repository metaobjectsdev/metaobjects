package com.metaobjects.generator.spring.runtime;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.lang.reflect.RecordComponent;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.TemporalAccessor;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Opaque keyset paging marker ({@code withNext=1}, {@code after=<marker>}) and additive list page
 * envelope ({@code { rows, total?, more?, next? }}) for generated Spring controllers.
 */
public final class ListMarker {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private ListMarker() { /* no instances */ }

    /** Encode the last row's effective sort-key values into a paddingless base64url marker. */
    public static String encode(Object row, List<ListQuery.Sort> effectiveSort) {
        List<List<String>> sig = new ArrayList<>(effectiveSort.size());
        List<Object> vals = new ArrayList<>(effectiveSort.size());
        for (ListQuery.Sort key : effectiveSort) {
            sig.add(key.textCase() != null
                ? List.of(key.field(), key.order(), key.textCase())
                : List.of(key.field(), key.order()));
            vals.add(normalize(readField(row, key.field())));
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("s", sig);
        payload.put("v", vals);
        try {
            byte[] json = MAPPER.writeValueAsBytes(payload);
            return Base64.getUrlEncoder().withoutPadding().encodeToString(json);
        } catch (Exception e) {
            throw new IllegalStateException("failed to encode list marker", e);
        }
    }

    /**
     * Decode {@code token}, verify its sort signature matches {@code effectiveSort} and no
     * non-nullable column carries {@code null}, and return the decoded values (or {@code null}
     * on any mismatch or corruption).
     */
    public static List<Object> decode(String token, List<ListQuery.Sort> effectiveSort,
                                      Set<String> nonNullFields, ListQueryRules rules) {
        if (token == null || token.isEmpty()) return null;
        for (int i = 0; i < token.length(); i++) {
            char c = token.charAt(i);
            boolean ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')
                || (c >= '0' && c <= '9') || c == '-' || c == '_';
            if (!ok) return null;
        }
        byte[] raw;
        try {
            raw = Base64.getUrlDecoder().decode(token);
        } catch (IllegalArgumentException bad) {
            return null;
        }
        JsonNode root;
        try {
            root = MAPPER.readTree(new String(raw, StandardCharsets.UTF_8));
        } catch (Exception bad) {
            return null;
        }
        if (!root.isObject()) return null;
        JsonNode sNode = root.get("s");
        JsonNode vNode = root.get("v");
        if (sNode == null || !sNode.isArray() || vNode == null || !vNode.isArray()) return null;
        if (sNode.size() != effectiveSort.size() || vNode.size() != effectiveSort.size()) return null;
        for (int i = 0; i < effectiveSort.size(); i++) {
            JsonNode pair = sNode.get(i);
            ListQuery.Sort expected = effectiveSort.get(i);
            int expectedSize = expected.textCase() != null ? 3 : 2;
            if (!pair.isArray() || pair.size() != expectedSize
                || !pair.get(0).isTextual() || !pair.get(1).isTextual()) {
                return null;
            }
            if (!expected.field().equals(pair.get(0).asText())
                || !expected.order().equals(pair.get(1).asText())) {
                return null;
            }
            if (expected.textCase() != null
                && (!pair.get(2).isTextual() || !expected.textCase().equals(pair.get(2).asText()))) {
                return null;
            }
        }
        List<Object> values = new ArrayList<>(effectiveSort.size());
        for (int i = 0; i < effectiveSort.size(); i++) {
            String field = effectiveSort.get(i).field();
            JsonNode item = vNode.get(i);
            if (item.isNull()) {
                if (nonNullFields.contains(field)) return null;
                values.add(null);
                continue;
            }
            if (item.isArray() || item.isObject()) return null;
            Object val;
            if (item.isTextual()) val = item.asText();
            else if (item.isIntegralNumber()) val = item.longValue();
            else if (item.isFloatingPointNumber()) val = item.doubleValue();
            else if (item.isBoolean()) val = item.booleanValue();
            else return null;
            FieldRule rule = rules != null ? rules.type(field) : null;
            if (rules != null && !(rule != null ? matchesKind(val, rule) : val instanceof String)) return null;
            values.add(val);
        }
        return values;
    }

    /** Build the additive list envelope: {@code { rows, total?, more?, next? }}. */
    public static Map<String, Object> pageBody(Object rows, Long total, Boolean more,
                                               boolean includeNext, String next) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("rows", rows);
        if (total != null) body.put("total", total);
        if (more != null) body.put("more", more);
        if (includeNext) body.put("next", next);
        return body;
    }

    private static boolean matchesKind(Object val, FieldRule rule) {
        FilterValueFormat.Format format = rule.format();
        // A duration under the native wire is the stored text, which has no form to check.
        if (format != null && format != FilterValueFormat.Format.DURATION) {
            return val instanceof String s && FilterValueFormat.matches(format, s);
        }
        return switch (rule.kind()) {
            case NUMBER -> val instanceof Number;
            case BOOLEAN -> val instanceof Boolean;
            case STRING, DATETIME -> val instanceof String;
        };
    }

    private static Object readField(Object row, String field) {
        if (row instanceof Map<?, ?> m) return m.get(field);
        Class<?> cls = row.getClass();
        if (cls.isRecord()) {
            for (RecordComponent rc : cls.getRecordComponents()) {
                com.fasterxml.jackson.annotation.JsonProperty jp =
                    rc.getAccessor().getAnnotation(com.fasterxml.jackson.annotation.JsonProperty.class);
                if (jp == null) {
                    jp = rc.getAnnotation(com.fasterxml.jackson.annotation.JsonProperty.class);
                }
                if (jp == null) {
                    try {
                        jp = cls.getDeclaredField(rc.getName())
                            .getAnnotation(com.fasterxml.jackson.annotation.JsonProperty.class);
                    } catch (NoSuchFieldException ignored) {
                        // Accessor/component annotations already checked above.
                    }
                }
                String wire = (jp != null && !jp.value().isEmpty()) ? jp.value() : null;
                boolean matches = wire != null
                    ? wire.equals(field)
                    : (rc.getName().equals(field) || rc.getName().equals("_" + field) || rc.getName().equals(field + "_"));
                if (matches) {
                    try {
                        return rc.getAccessor().invoke(row);
                    } catch (ReflectiveOperationException e) {
                        throw new IllegalStateException("cannot read field " + field + " on " + cls.getName(), e);
                    }
                }
            }
        }
        try {
            return cls.getMethod(field).invoke(row);
        } catch (ReflectiveOperationException e) {
            throw new IllegalStateException("cannot read field " + field + " on " + cls.getName(), e);
        }
    }

    private static Object normalize(Object value) {
        if (value == null) return null;
        if (value instanceof String || value instanceof Boolean) return value;
        if (value instanceof Byte || value instanceof Short || value instanceof Integer || value instanceof Long) {
            return ((Number) value).longValue();
        }
        if (value instanceof Float || value instanceof Double) {
            return ((Number) value).doubleValue();
        }
        if (value instanceof BigDecimal bd) return CanonicalDecimal.format(bd);
        if (value instanceof Duration d) return CanonicalDuration.format(d);
        if (value instanceof Instant inst) return inst.toString();
        if (value instanceof OffsetDateTime odt) return odt.withOffsetSameInstant(ZoneOffset.UTC).toInstant().toString();
        if (value instanceof TemporalAccessor || value instanceof UUID) return value.toString();
        if (value instanceof Enum<?> e) return e.name();
        return value.toString();
    }
}
