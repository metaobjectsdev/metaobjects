package com.metaobjects.generator.spring;

import com.metaobjects.generator.spring.SpringJavaWriter;
import com.metaobjects.generator.spring.SpringNaming;
import java.util.Collection;
import java.util.List;

/**
 * How generated Java keeps a credential to itself: the {@code redact} helpers a controller and a
 * service-routes class send their rows through, and the record {@code toString} that leaves it out.
 */
public final class SpringRedaction {

    private SpringRedaction() {}

    /** Expression for one response row with {@code hidden} removed (the row itself when none). */
    public static String one(String expr, List<String> hidden) {
        return hidden.isEmpty() ? expr : "redact(" + expr + args(hidden) + ")";
    }

    /** Expression for a list of response rows with {@code hidden} removed from each. */
    public static String all(String expr, List<String> hidden) {
        return hidden.isEmpty() ? expr : "redactAll(" + expr + args(hidden) + ")";
    }

    /** Java source for a {@code String...} argument list naming {@code hidden}. */
    public static String args(List<String> hidden) {
        StringBuilder b = new StringBuilder();
        // The record component's name, which is the member Jackson's contract knows it by.
        for (String h : hidden) b.append(", \"").append(SpringNaming.recordComponentName(h)).append('"');
        return b.toString();
    }

    /**
     * Write a record {@code toString} without the components {@code hidden}, so a logged row or an
     * exception that quotes one never shows a credential. Nothing when no component is hidden.
     */
    public static void writeToString(SpringJavaWriter w, String recordName, List<String[]> components,
                                     Collection<String> hidden) {
        if (!hides(components, hidden)) return;
        w.blank();
        w.line("/** The record's text, without its credentials. */");
        w.line("@Override");
        try (com.metaobjects.generator.writer.CodeWriter.Block b = w.block("public String toString() {")) {
            w.line("return \"" + recordName + "[\"");
            String separator = "";
            for (String[] c : components) {
                if (hidden.contains(c[1])) continue;
                w.continuation("+ \"" + separator + c[1] + "=\" + " + c[1]);
                separator = ", ";
            }
            w.continuation("+ \"]\";");
        }
    }

    /** Whether {@link #writeToString} writes anything: some component's name is in {@code hidden}. */
    public static boolean hides(List<String[]> components, Collection<String> hidden) {
        return components.stream().anyMatch(c -> hidden.contains(c[1]));
    }

    /**
     * #484 — the helpers a generated class with an {@code objectMapper} field uses to leave
     * credential fields out of response bodies. The shared DTO keeps the member (the application's own code reads and writes it); only the
     * generated HTTP boundary drops the key, so a credential is ABSENT, not null.
     *
     * <p>The DTO carries no wire annotation for the credential, so its key is whatever the host's
     * {@code ObjectMapper} makes of the member: a property naming strategy ({@code SNAKE_CASE} writes
     * {@code pinHash} as {@code pin_hash}), a mixin, a {@code @JsonProperty}. The key is therefore
     * READ from that mapper's own serialization contract, never re-derived from the field name, and
     * cached per row class. When the contract cannot be read (a custom serializer, a credential the
     * class declares but the contract has no property for) the response is refused (500), never
     * sent unstripped. As a second line of defence any key that spells a credential ignoring case,
     * {@code _} and {@code -} is removed too.
     */
    public static void writeHelpers(SpringJavaWriter w) {
        writeHelpers(w, false);
    }

    /**
     * {@link #writeHelpers(SpringJavaWriter)} for a class that sends rows with a renamed field when
     * {@code renamed}: another member's JSON name can then spell a credential's model name, so the
     * second line of defence compares with the credential's own JSON names.
     */
    public static void writeHelpers(SpringJavaWriter w, boolean renamed) {
        w.text("""
            /** #484: the wire keys of each row class's credentials, read once from objectMapper's contract. */
            private final java.util.Map<List<Object>, java.util.Set<String>> credentialWireKeys = new java.util.concurrent.ConcurrentHashMap<>();

            """);
        try (com.metaobjects.generator.writer.CodeWriter.Block b = w.block("private Object redact(Object row, String... hidden) {")) {
            w.line("com.fasterxml.jackson.databind.node.ObjectNode node = objectMapper.valueToTree(row);");
            if (renamed) {
                w.text("""
                    java.util.Set<String> wireKeys = credentialWireKeys.computeIfAbsent(
                            List.of(row.getClass(), List.of(hidden)), k -> credentialKeysOf(row.getClass(), hidden));
                    node.remove(wireKeys);
                    java.util.Set<String> spelled = new java.util.HashSet<>();
                    for (String k : wireKeys) spelled.add(normalizedKey(k));
                    """);
            } else {
                w.text("""
                    node.remove(credentialWireKeys.computeIfAbsent(
                            List.of(row.getClass(), List.of(hidden)), k -> credentialKeysOf(row.getClass(), hidden)));
                    java.util.Set<String> spelled = new java.util.HashSet<>();
                    for (String h : hidden) spelled.add(normalizedKey(h));
                    """);
            }
            w.text("""
                List<String> stray = new java.util.ArrayList<>();
                node.fieldNames().forEachRemaining(k -> { if (spelled.contains(normalizedKey(k))) stray.add(k); });
                node.remove(stray);
                return node;
                """);
        }
        w.blank();
        w.text("""
            private List<Object> redactAll(List<?> rows, String... hidden) {
                List<Object> out = new java.util.ArrayList<>(rows.size());
                for (Object row : rows) out.add(redact(row, hidden));
                return out;
            }

            /**
             * The JSON keys objectMapper writes the credential members {@code hidden} of {@code type} under,
             * read from its serialization contract so a naming strategy, mixin or @JsonProperty is honoured.
             * Throws (the response is refused, never sent unstripped) when the contract cannot be read.
             */
            private java.util.Set<String> credentialKeysOf(Class<?> type, String... hidden) {
                com.fasterxml.jackson.databind.SerializationConfig config = objectMapper.getSerializationConfig();
                com.fasterxml.jackson.databind.BeanDescription desc = config.introspect(objectMapper.constructType(type));
                try {
                    if (!(objectMapper.getSerializerProviderInstance().findValueSerializer(type)
                            instanceof com.fasterxml.jackson.databind.ser.std.BeanSerializerBase)) {
                        throw unstrippable(type, hidden, "its serializer is not a bean serializer (a custom serializer?)");
                    }
                } catch (com.fasterxml.jackson.databind.JsonMappingException e) {
                    throw unstrippable(type, hidden, "the mapper has no serializer for it");
                }
                java.util.Set<String> keys = new java.util.HashSet<>();
                for (String name : hidden) {
                    boolean matched = false;
                    for (com.fasterxml.jackson.databind.introspect.BeanPropertyDefinition p : desc.findProperties()) {
                        if (p.getInternalName().equals(name)) { keys.add(p.getName()); matched = true; }
                    }
                    if (!matched && declaresMember(type, name) && !desc.getIgnoredPropertyNames().contains(name)) {
                        throw unstrippable(type, new String[] {name}, "the credential has no property in the mapper's contract");
                    }
                }
                return keys;
            }

            private static boolean declaresMember(Class<?> type, String name) {
                for (Class<?> c = type; c != null && c != Object.class; c = c.getSuperclass()) {
                    for (java.lang.reflect.Field f : c.getDeclaredFields()) if (f.getName().equals(name)) return true;
                }
                return false;
            }

            private static String normalizedKey(String key) {
                return key.replace("_", "").replace("-", "").toLowerCase(java.util.Locale.ROOT);
            }

            private static IllegalStateException unstrippable(Class<?> type, String[] credentials, String why) {
                return new IllegalStateException("cannot strip the credential " + type.getSimpleName() + "."
                        + String.join(", " + type.getSimpleName() + ".", credentials) + " from a response: " + why
                        + ". Credential stripping reads the ObjectMapper's serialization contract; the response is"
                        + " refused rather than sent unstripped.");
            }
            """);
        w.blank();
    }
}
