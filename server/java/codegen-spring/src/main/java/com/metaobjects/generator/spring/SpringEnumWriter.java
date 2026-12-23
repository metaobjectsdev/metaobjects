package com.metaobjects.generator.spring;

import com.metaobjects.generator.writer.CodeWriter;
import java.util.List;
import java.util.Map;

/**
 * The text of a generated Java {@code enum} declaration: the shared enum files
 * {@link Fr019SharedEnum} writes and the enums nested in a DTO or value-object record.
 *
 * <p>{@code mvn metaobjects:eject} copies this file with each generator that writes an enum, so a
 * project that wants its enums to carry something else (a label, an annotation, another lookup)
 * edits the copy. What an enum is called and which members it has is read from the model by
 * {@link SpringTypeMapper} and is not decided here.</p>
 */
public final class SpringEnumWriter {

    private SpringEnumWriter() {}

    /**
     * Write the Java {@code enum} declaration for an enum type at the writer's current indent:
     * {@code public enum <Name> { A, B, C }} for a string-backed enum. With {@code @intValueMap}
     * (FR-020) each member carries its stored integer ({@code dbValue()}) and the reverse lookup
     * {@code fromDbValue(int)}, which throws on an unmapped one; with only a
     * {@code @stringValueMap} (rc.21) the same, keyed by the stored string.
     */
    public static void write(CodeWriter w, String typeName, List<String> values,
                             Map<String, Integer> intValueMap, Map<String, String> stringValueMap) {
        if (intValueMap == null && stringValueMap == null) {
            w.line("public enum " + typeName + " { " + String.join(", ", values) + " }");
            return;
        }
        boolean ints = intValueMap != null;
        String stored = ints ? "int" : "String";
        try (CodeWriter.Block b = w.block("public enum " + typeName + " {")) {
            for (int i = 0; i < values.size(); i++) {
                String v = values.get(i);
                String arg = ints
                    ? String.valueOf(intValueMap.get(v))
                    : "\"" + stringValueMap.getOrDefault(v, v).replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
                w.line(v + "(" + arg + ")" + (i < values.size() - 1 ? "," : ";"));
            }
            w.blank();
            w.line("private final " + stored + " dbValue;");
            w.blank();
            w.line(typeName + "(" + stored + " dbValue) { this.dbValue = dbValue; }");
            w.blank();
            w.line(ints
                ? "/** The stored integer this member maps to, from the declared @intValueMap. */"
                : "/** The stored string this member maps to, from the declared @stringValueMap. */");
            w.line("public " + stored + " dbValue() { return dbValue; }");
            w.blank();
            w.line(ints
                ? "/** The member a stored integer maps to; throws on a value the map does not declare. */"
                : "/** The member a stored string maps to; throws on a value the map does not declare. */");
            try (CodeWriter.Block m = w.block("public static " + typeName + " fromDbValue(" + stored + " value) {")) {
                w.line("for (" + typeName + " e : values()) if ("
                    + (ints ? "e.dbValue == value" : "e.dbValue.equals(value)") + ") return e;");
                w.line("throw new IllegalArgumentException(\"unmapped stored value \" + value + \" for "
                    + typeName + "\");");
            }
        }
    }
}
