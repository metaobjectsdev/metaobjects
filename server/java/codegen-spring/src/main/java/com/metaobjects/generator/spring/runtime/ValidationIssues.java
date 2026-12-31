package com.metaobjects.generator.spring.runtime;

import jakarta.validation.ConstraintViolation;
import jakarta.validation.Path;

import java.lang.annotation.Annotation;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The cross-port validation answer: {@code 400 {"error": "validation", "issues": [...]}}, where each
 * issue is {@code {"code", "path", "message"}}. {@code code} uses Zod's names ({@code invalid_type},
 * {@code too_small}, {@code too_big}, {@code invalid_format}, {@code invalid_value}, {@code custom}),
 * {@code path} is the field's wire name (nested members and array indexes as further elements, empty
 * when the body as a whole cannot be read) and {@code message} is this port's own wording.
 *
 * <p>A generated controller collects EVERY issue into one of these before answering, so a caller
 * sees all the problems with a body at once. Depends on the JDK and the jakarta validation API only
 * ({@code mvn metaobjects:eject} hands it over as plain source).</p>
 */
public final class ValidationIssues {

    /** Zod's {@code invalid_type}: missing, null on a required field, wrong JSON type, unparseable. */
    public static final String INVALID_TYPE = "invalid_type";
    /** Zod's {@code too_small}: below a minimum length or value. */
    public static final String TOO_SMALL = "too_small";
    /** Zod's {@code too_big}: over a maximum length or value, or a decimal over its precision/scale. */
    public static final String TOO_BIG = "too_big";
    /** Zod's {@code invalid_format}: a pattern or format (a malformed date, uuid, e-mail...). */
    public static final String INVALID_FORMAT = "invalid_format";
    /** Zod's {@code invalid_value}: an enum value that is not a member. */
    public static final String INVALID_VALUE = "invalid_value";
    /** Zod's {@code custom}: anything else. */
    public static final String CUSTOM = "custom";

    private final List<Map<String, Object>> issues = new ArrayList<>();

    /** Whether no issue has been collected. */
    public boolean isEmpty() {
        return issues.isEmpty();
    }

    /** Add one issue. */
    public ValidationIssues add(String code, List<?> path, String message) {
        Map<String, Object> issue = new LinkedHashMap<>();
        issue.put("code", code);
        issue.put("path", new ArrayList<Object>(path));
        issue.put("message", message == null ? code : message);
        issues.add(issue);
        return this;
    }

    /** Add one issue about the field {@code field}. */
    public ValidationIssues addField(String code, String field, String message) {
        return add(code, List.of(field), message);
    }

    /**
     * Add every violation of a whole-bean {@code validate}, its path read from the violation
     * (nested value-object members and array indexes included) after {@code prefix}.
     */
    public ValidationIssues addViolations(Collection<? extends ConstraintViolation<?>> violations, Object... prefix) {
        return addViolationsExcept(violations, Set.of(), prefix);
    }

    /** As {@link #addViolations}, skipping a violation whose top-level property is in {@code ignored}. */
    public ValidationIssues addViolationsExcept(
            Collection<? extends ConstraintViolation<?>> violations, Set<String> ignored, Object... prefix) {
        for (ConstraintViolation<?> v : violations) {
            if (ignored.contains(v.getPropertyPath().toString())) continue;
            List<Object> path = new ArrayList<>(Arrays.asList(prefix));
            path.addAll(pathOf(v));
            add(codeOf(v), path, v.getMessage());
        }
        return this;
    }

    /**
     * Add every violation of a single-property {@code validateValue} at {@code path} (the
     * caller knows the wire name; the violation's own path names the escaped record component).
     * When a property-level constraint (such as a {@code @provided} value-object check) reports a
     * nested sub-path (e.g. {@code total.amount} or {@code adjustments[0].currency}), the nested
     * suffix after the top-level property is preserved after {@code path}.
     */
    public ValidationIssues addAt(Collection<? extends ConstraintViolation<?>> violations, Object... path) {
        for (ConstraintViolation<?> v : violations) {
            List<Object> full = pathOf(v);
            List<Object> out = new ArrayList<>(Arrays.asList(path));
            if (full.size() > 1) out.addAll(full.subList(1, full.size()));
            add(codeOf(v), out, v.getMessage());
        }
        return this;
    }

    /** Add everything a patch body failed on. */
    public ValidationIssues addPatchFailure(PatchValidationException failure) {
        for (PatchValidationException.Problem p : failure.problems()) {
            add(p.code(), p.field() == null ? List.of() : List.of(p.field()), p.message());
        }
        return this;
    }

    /** The response body: {@code {"error": "validation", "issues": [...]}}. */
    public Map<String, Object> body() {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("error", "validation");
        out.put("issues", issues);
        return out;
    }

    /** The response body with one extra key (the JVM {@code field} key). */
    public Map<String, Object> body(String key, Object value) {
        Map<String, Object> out = body();
        out.put(key, value);
        return out;
    }

    /** A path as wire elements: {@code @JsonProperty} wire name when declared, else property name (record-component escape undone), plus indexes/keys. */
    static List<Object> pathOf(ConstraintViolation<?> violation) {
        return pathOf(violation.getPropertyPath(), violation.getRootBeanClass());
    }

    /** A path as wire elements: property names (record-component escape undone) and indexes/keys. */
    static List<Object> pathOf(Path path) {
        return pathOf(path, null);
    }

    private static List<Object> pathOf(Path path, Class<?> rootClass) {
        List<Object> out = new ArrayList<>();
        Class<?> current = rootClass;
        for (Path.Node node : path) {
            if (node.isInIterable()) {
                if (node.getIndex() != null) out.add(node.getIndex());
                else if (node.getKey() != null) out.add(String.valueOf(node.getKey()));
            }
            String name = node.getName();
            if (name != null) {
                String wire = resolveJsonPropertyName(current, name);
                out.add(wire != null ? wire : RecordComponentNames.unescape(name));
                current = nextPropertyType(current, name);
            }
        }
        return out;
    }

    private static String resolveJsonPropertyName(Class<?> owner, String memberName) {
        if (owner == null) return null;
        try {
            if (owner.isRecord()) {
                for (java.lang.reflect.RecordComponent rc : owner.getRecordComponents()) {
                    if (rc.getName().equals(memberName)) {
                        com.fasterxml.jackson.annotation.JsonProperty jp =
                            rc.getAnnotation(com.fasterxml.jackson.annotation.JsonProperty.class);
                        if (jp != null && !jp.value().isEmpty()) return jp.value();
                        break;
                    }
                }
            }
            java.lang.reflect.Field f = owner.getDeclaredField(memberName);
            com.fasterxml.jackson.annotation.JsonProperty jp =
                f.getAnnotation(com.fasterxml.jackson.annotation.JsonProperty.class);
            if (jp != null && !jp.value().isEmpty()) return jp.value();
        } catch (NoSuchFieldException | SecurityException ignored) {
            // Fall through to RecordComponentNames.unescape.
        }
        return null;
    }

    private static Class<?> nextPropertyType(Class<?> owner, String memberName) {
        if (owner == null) return null;
        try {
            if (owner.isRecord()) {
                for (java.lang.reflect.RecordComponent rc : owner.getRecordComponents()) {
                    if (rc.getName().equals(memberName)) return rc.getType();
                }
            }
            return owner.getDeclaredField(memberName).getType();
        } catch (NoSuchFieldException | SecurityException ignored) {
            return null;
        }
    }

    /** The Zod-style code for a Bean Validation violation, from the constraint's annotation. */
    public static String codeOf(ConstraintViolation<?> v) {
        Annotation a = v.getConstraintDescriptor().getAnnotation();
        String name = a.annotationType().getSimpleName();
        Object value = v.getInvalidValue();
        Map<String, Object> attrs = v.getConstraintDescriptor().getAttributes();
        switch (name) {
            case "NotNull":
                return INVALID_TYPE;
            case "NotBlank":
            case "NotEmpty":
                return value == null ? INVALID_TYPE : TOO_SMALL;
            case "Size":
            case "Length": {
                Object max = attrs.get("max");
                Long length = sizeOf(value);
                if (max instanceof Number m && length != null && length > m.longValue()) return TOO_BIG;
                return TOO_SMALL;
            }
            case "Max":
            case "DecimalMax":
            case "Digits":
            case "Negative":
            case "NegativeOrZero":
                return TOO_BIG;
            case "Min":
            case "DecimalMin":
            case "Positive":
            case "PositiveOrZero":
                return TOO_SMALL;
            case "Range": {
                Object max = attrs.get("max");
                if (value instanceof Number n && max instanceof Number m
                        && new BigDecimal(n.toString()).compareTo(new BigDecimal(m.toString())) > 0) return TOO_BIG;
                return TOO_SMALL;
            }
            case "Pattern":
            case "Email":
            case "URL":
                return INVALID_FORMAT;
            default:
                if (name.startsWith("Provided")) {
                    String msg = v.getMessage();
                    if (msg != null) {
                        if (msg.startsWith("must not be null")) return INVALID_TYPE;
                        if (msg.startsWith("length must be at least")
                                || msg.startsWith("size must be at least")
                                || msg.startsWith("must be >=")) return TOO_SMALL;
                        if (msg.startsWith("length must be at most")
                                || msg.startsWith("size must be at most")
                                || msg.startsWith("must be <=")) return TOO_BIG;
                        if (msg.startsWith("must match")
                                || msg.startsWith("must be a valid")) return INVALID_FORMAT;
                        if (msg.startsWith("must be one of")) return INVALID_VALUE;
                    }
                }
                return CUSTOM;
        }
    }

    private static Long sizeOf(Object value) {
        if (value instanceof CharSequence s) return (long) s.length();
        if (value instanceof Collection<?> c) return (long) c.size();
        if (value instanceof Map<?, ?> m) return (long) m.size();
        if (value != null && value.getClass().isArray()) return (long) java.lang.reflect.Array.getLength(value);
        return null;
    }
}
