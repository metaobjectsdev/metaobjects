package com.metaobjects.generator.spring;

// Eject note (ADR-0034 Amendment 8): `mvn metaobjects:eject` copies this file with the
// output-prompt generator. FindInbound stays in com.metaobjects.generator.spring as engine, so it
// is imported by name — a bare same-package reference would not resolve from the copy.
import com.metaobjects.generator.spring.FindInbound;
import com.metaobjects.field.BooleanField;
import com.metaobjects.field.DoubleField;
import com.metaobjects.field.EnumField;
import com.metaobjects.field.IntegerField;
import com.metaobjects.field.LongField;
import com.metaobjects.field.MetaField;
import com.metaobjects.field.ObjectField;
import com.metaobjects.field.StringField;
import com.metaobjects.object.MetaObject;
import com.metaobjects.template.MetaTemplate;
import com.metaobjects.template.PromptTemplate;
import com.metaobjects.template.TemplateConstants;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Pure helper that turns a value-object (VO) {@link MetaObject} + its responding
 * {@code template.prompt} node into a Java source literal for an
 * {@code OutputFormatSpec} — the artifact-1 prompt descriptor used by the
 * FR-010 prompt-fragment codegen.
 *
 * <p>The public entry point is
 * {@link #specLiteral(MetaObject, MetaTemplate, String)}, which emits a
 * {@code new OutputFormatSpec(Format.X, "<rootName>", PromptStyle.<S>,
 * java.util.List.of(<PromptField...>))} source snippet ready for embedding
 * in a generated Java class.
 *
 * <p>Field-kind mapping (mirrors {@link SpringTypeMapper}):
 * <ul>
 *   <li>{@link EnumField} → {@code FieldKind.ENUM}</li>
 *   <li>{@link StringField} → {@code FieldKind.STRING}</li>
 *   <li>{@link IntegerField} → {@code FieldKind.INT}</li>
 *   <li>{@link LongField} → {@code FieldKind.LONG}</li>
 *   <li>{@link DoubleField} → {@code FieldKind.DOUBLE}</li>
 *   <li>{@link BooleanField} → {@code FieldKind.BOOLEAN}</li>
 *   <li>Nested {@link ObjectField} → {@code FieldKind.OBJECT}, nested arg {@code null}
 *       (Plan 3.1 deferral — FR-010: nested prompt deferred).</li>
 * </ul>
 *
 * <p>This class is package-private; the Spring prompt-fragment generator will delegate here.
 * Isolating this logic makes it unit-testable without running the full generator pipeline.
 */
public final class OutputFormatSpecEmitter {

    private OutputFormatSpecEmitter() { /* no instances */ }

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    /**
     * Emit a {@code new OutputFormatSpec(Format.X, "<rootName>", PromptStyle.<S>,
     * java.util.List.of(...))} literal for all fields on {@code vo}.
     *
     * <p>{@code @responseFormat} from the template (ADR-0053): {@code "xml"} →
     * {@code Format.XML}; anything else → {@code Format.JSON}.</p>
     *
     * <p>{@code @promptStyle}: {@code "guide"} → {@code PromptStyle.GUIDE} (default),
     * {@code "inline"} → {@code PromptStyle.INLINE},
     * {@code "exampleOnly"} → {@code PromptStyle.EXAMPLE_ONLY}.</p>
     *
     * @param vo       the RESPONSE value-object whose fields drive the spec
     * @param template the responding {@code template.prompt} node carrying
     *                 {@code @responseFormat} and {@code @promptStyle}
     * @param rootName the logical root name embedded in the spec
     * @return Java source snippet, e.g.
     *         {@code new OutputFormatSpec(Format.JSON, "Foo", PromptStyle.GUIDE, java.util.List.of(...))}
     */
    public static String specLiteral(MetaObject vo, MetaTemplate template, String rootName) {
        boolean isJson = !FindInbound.isXml(FindInbound.responseFormatOf(template));
        String formatEnum = isJson ? "Format.JSON" : "Format.XML";
        String promptStyleEnum = resolvePromptStyleEnum(template);

        List<String> fieldLiterals = new ArrayList<>();
        for (MetaField<?> field : vo.getMetaFields()) {
            fieldLiterals.add(promptFieldLiteral(field, isJson));
        }

        return "new OutputFormatSpec(" + formatEnum + ", \""
            + rootName + "\", " + promptStyleEnum + ", java.util.List.of("
            + String.join(", ", fieldLiterals) + "))";
    }

    // -------------------------------------------------------------------------
    // Private helpers — template attr resolution
    // -------------------------------------------------------------------------

    /**
     * Resolve the REPLY's syntax to a {@code Format.*} enum literal.
     *
     * <p>ADR-0053: this reads {@code @responseFormat}, never {@code @format}. The fragment
     * this spec drives tells the model how to format its REPLY; {@code @format} is the
     * syntax of the rendered prompt BODY, and the two genuinely differ — a text-bodied
     * prompt asking for a JSON answer is the common case.
     */
    private static String resolveFormatEnum(MetaTemplate template) {
        return FindInbound.isXml(FindInbound.responseFormatOf(template))
            ? "Format.XML" : "Format.JSON";
    }

    /**
     * Resolve {@code @promptStyle} to a {@code PromptStyle.*} enum literal.
     * Default (absent or unrecognized) → {@code PromptStyle.GUIDE}.
     *
     * <p>ADR-0052: {@code @promptStyle} moved from {@code template.output} to
     * {@code template.prompt}. It governs how a fragment INSTRUCTING AN LLM is laid out,
     * so it belonged on the prompt all along; it had been registered on the subtype
     * defined as "every rendered artifact other than an LLM prompt".
     */
    private static String resolvePromptStyleEnum(MetaTemplate template) {
        String raw = (template instanceof PromptTemplate pt) ? pt.getPromptStyle() : null;
        return switch (raw != null ? raw : TemplateConstants.PROMPT_STYLE_DEFAULT) {
            case TemplateConstants.PROMPT_STYLE_INLINE       -> "PromptStyle.INLINE";
            case TemplateConstants.PROMPT_STYLE_EXAMPLE_ONLY -> "PromptStyle.EXAMPLE_ONLY";
            default                                          -> "PromptStyle.GUIDE";
        };
    }

    // -------------------------------------------------------------------------
    // Private helpers — field literal
    // -------------------------------------------------------------------------

    /**
     * Build a {@code new PromptField(...)} call for a single field.
     *
     * <p>Constructor shape:
     * {@code new PromptField(name, FieldKind, required, array,
     * enumValues-or-null, enumDoc-map-or-null, example-or-null,
     * instruction-or-null, nested-or-null)}
     */
    @SuppressWarnings("rawtypes")
    private static String promptFieldLiteral(MetaField<?> field, boolean isJson) {
        String name = javaStringLiteral(isJson ? field.getJsonName() : field.getName());
        boolean required = isRequired(field);
        // ADR-0039: resolving array-ness (isArray() is the own-only native flag).
        boolean array = field.isArrayType();

        // Nested object — bounded deferral (Plan 3.1).
        if (field instanceof ObjectField) {
            return "new PromptField(\"" + name + "\", FieldKind.OBJECT, "
                + required + ", " + array
                + ", null, null, null, null, null) /* FR-010: nested prompt deferred */";
        }

        // Enum field — include values + optional enumDoc.
        if (field instanceof EnumField ef) {
            return enumPromptFieldLiteral(name, required, array, ef);
        }

        // Scalar — resolve @example and @instruction.
        String kindName = scalarKind(field);
        if (kindName == null) {
            kindName = "STRING"; // Unknown type: fall back to STRING.
        }
        String exampleLit    = optStringAttr(field, MetaField.ATTR_EXAMPLE);
        String instructionLit = optStringAttr(field, MetaField.ATTR_INSTRUCTION);

        return "new PromptField(\"" + name + "\", FieldKind." + kindName + ", "
            + required + ", " + array
            + ", null, null, " + exampleLit + ", " + instructionLit + ", null)";
    }

    /**
     * Build a {@code new PromptField(...)} call for an enum field, including
     * the values list and optional enumDoc map.
     */
    private static String enumPromptFieldLiteral(
            String name, boolean required, boolean array, EnumField field) {

        // @values — guaranteed non-null by the loader's ValidationPhase.
        @SuppressWarnings("unchecked")
        List<String> values = (List<String>) field.getMetaAttr(EnumField.ATTR_VALUES).getValue();
        List<String> quoted = new ArrayList<>(values.size());
        for (String v : values) quoted.add("\"" + v + "\"");
        String valuesLit = "java.util.List.of(" + String.join(", ", quoted) + ")";

        // @enumDoc — optional; null when absent or empty.
        // ADR-0039: @enumDoc is an effective property — resolve (default
        // includeParentData=true), consistent with @values above which resolves.
        Map<?, ?> enumDoc = null;
        if (field.hasMetaAttr(EnumField.ATTR_ENUM_DOC)) {
            Object v = field.getMetaAttr(EnumField.ATTR_ENUM_DOC).getValue();
            if (v instanceof Map<?, ?> m && !m.isEmpty()) {
                enumDoc = m;
            }
        }
        String enumDocLit = enumDoc != null ? buildMapOfEntriesLiteral(enumDoc) : "null";

        String exampleLit    = optStringAttr(field, MetaField.ATTR_EXAMPLE);
        String instructionLit = optStringAttr(field, MetaField.ATTR_INSTRUCTION);

        return "new PromptField(\"" + name + "\", FieldKind.ENUM, "
            + required + ", " + array
            + ", " + valuesLit + ", " + enumDocLit
            + ", " + exampleLit + ", " + instructionLit + ", null)";
    }

    // -------------------------------------------------------------------------
    // Private helpers — attribute reads
    // -------------------------------------------------------------------------

    /**
     * Return a Java string literal for an optional String attribute, or {@code "null"}.
     * The value is escaped via {@link #javaStringLiteral(String)} so that
     * example/instruction free-text containing quotes or newlines embeds safely
     * in Java source.
     */
    private static String optStringAttr(MetaField<?> field, String attrName) {
        // ADR-0039: @example/@instruction are effective properties — resolve
        // (consistent with @values/@required which resolve).
        if (!field.hasMetaAttr(attrName)) return "null";
        String v = field.getMetaAttr(attrName).getValueAsString();
        return v == null ? "null" : "\"" + javaStringLiteral(v) + "\"";
    }

    /**
     * Returns {@code true} when the field carries {@code @required: true}.
     */
    private static boolean isRequired(MetaField<?> field) {
        return field.hasMetaAttr(MetaField.ATTR_REQUIRED)
            && "true".equalsIgnoreCase(
                field.getMetaAttr(MetaField.ATTR_REQUIRED).getValueAsString());
    }

    /**
     * Return the {@code FieldKind} enum member name for a scalar field, or
     * {@code null} when the field type is not a known scalar.
     * Mirrors the {@code instanceof} order in {@link SpringTypeMapper#javaTypeName}.
     */
    @SuppressWarnings("rawtypes")
    private static String scalarKind(MetaField<?> field) {
        if (field instanceof StringField)  return "STRING";
        if (field instanceof IntegerField) return "INT";
        if (field instanceof LongField)    return "LONG";
        if (field instanceof DoubleField)  return "DOUBLE";
        if (field instanceof BooleanField) return "BOOLEAN";
        return null;
    }

    // -------------------------------------------------------------------------
    // Private helpers — source literal builders
    // -------------------------------------------------------------------------

    /**
     * Emit a {@code java.util.Map.ofEntries(java.util.Map.entry(k, v), ...)} literal
     * from a {@link Map}. Entries are sorted by key for deterministic output.
     * Values are escaped via {@link #javaStringLiteral(String)}.
     *
     * <p>{@code java.util.Map.of} only has overloads up to 10 key-value pairs; using
     * {@code Map.ofEntries} removes that arity cap and allows any number of entries.</p>
     */
    private static String buildMapOfEntriesLiteral(Map<?, ?> props) {
        List<String> keys = new ArrayList<>();
        for (Object k : props.keySet()) {
            if (k != null) keys.add(k.toString());
        }
        keys.sort(String::compareTo);

        StringBuilder sb = new StringBuilder("java.util.Map.ofEntries(");
        for (int i = 0; i < keys.size(); i++) {
            if (i > 0) sb.append(", ");
            String k = keys.get(i);
            Object rawVal = props.get(k);
            String v = rawVal == null ? "" : String.valueOf(rawVal);
            sb.append("java.util.Map.entry(\"")
              .append(javaStringLiteral(k)).append("\", \"")
              .append(javaStringLiteral(v)).append("\")");
        }
        sb.append(')');
        return sb.toString();
    }

    /**
     * Escape a string value for safe embedding as a Java string literal body
     * (i.e. between double-quote delimiters). Escapes backslashes, double quotes,
     * and common control characters (tab, newline, carriage-return).
     *
     * <p>{@code @example} and {@code @instruction} are free-text authored by
     * developers and are significantly more likely to contain quotes or
     * newlines, so escaping is applied eagerly.</p>
     */
    static String javaStringLiteral(String value) {
        if (value == null) return "";
        StringBuilder sb = new StringBuilder(value.length() + 4);
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '\\' -> sb.append("\\\\");
                case '"'  -> sb.append("\\\"");
                case '\t' -> sb.append("\\t");
                case '\n' -> sb.append("\\n");
                case '\r' -> sb.append("\\r");
                default   -> sb.append(c);
            }
        }
        return sb.toString();
    }
}
