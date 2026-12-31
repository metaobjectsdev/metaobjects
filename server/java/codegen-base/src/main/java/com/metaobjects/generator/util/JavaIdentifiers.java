package com.metaobjects.generator.util;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

/**
 * The names Java will not accept where a generator wants to put a metadata field name, and
 * the escape for them. <b>One definition, for every Java emitter in every module</b> — the
 * POJO/interface writer in this module and the record-based Spring emitters in
 * {@code codegen-spring} (through {@code SpringNaming}). Generated code needs the member rule
 * again at RUN time and reads it from {@code com.metaobjects.generator.spring.runtime.
 * RecordComponentNames}, which spells the sets out itself so it depends on the JDK alone and
 * can be handed to an adopter by {@code mvn metaobjects:eject};
 * {@code RecordComponentNamesParityTest} (codegen-spring) fails the build if the two differ.
 *
 * <p>The sets are separate because the two restrictions are, and an emitter needs different
 * ones depending on where the name lands:
 *
 * <ul>
 *   <li>{@link #isKeyword} — JLS 3.9. Illegal as ANY identifier, so it is a PARSE error:
 *       {@code setClass(String class)}, or a record component declared {@code String class}.
 *       A get/is/set prefix shields the accessor NAME from this but not the parameter, and a
 *       record component has no prefix at all, so the field name IS the identifier.</li>
 *   <li>{@link #isObjectNoArgMethod} — JLS 8.10.3, the no-argument methods of
 *       {@code Object}. Legal as an identifier, illegal as a no-arg MEMBER: the accessor
 *       would have to override a final method. {@code equals} is absent deliberately — it
 *       takes a parameter, so {@code equals()} does not override it.</li>
 * </ul>
 *
 * <p>Keeping both here is what stops the halves drifting apart: the escape was first written
 * for record components ({@code notify}) and separately for POJO parameters ({@code class}),
 * and each fix left the other emitter still generating code that would not compile.
 *
 * <p>This is a JAVA restriction, not a metamodel one. {@code notify} and {@code class} are
 * legal field names in every port, and the escape never reaches the wire — callers pair it
 * with a {@code @JsonProperty} pinned to the declared name.
 */
public final class JavaIdentifiers {

    private JavaIdentifiers() { /* no instances */ }

    /**
     * JLS 3.9 keywords plus the three literals. Contextual keywords ({@code var},
     * {@code record}, {@code yield}, {@code sealed}, {@code permits}) are deliberately absent:
     * they are legal identifiers, and escaping them would rename a field that compiles today.
     */
    private static final Set<String> KEYWORDS = Set.of(
        "abstract", "assert", "boolean", "break", "byte", "case", "catch", "char", "class",
        "const", "continue", "default", "do", "double", "else", "enum", "extends", "final",
        "finally", "float", "for", "goto", "if", "implements", "import", "instanceof", "int",
        "interface", "long", "native", "new", "package", "private", "protected", "public",
        "return", "short", "static", "strictfp", "super", "switch", "synchronized", "this",
        "throw", "throws", "transient", "try", "void", "volatile", "while",
        "_", "true", "false", "null");

    /** The no-argument methods of {@code Object} (JLS 8.10.3). */
    private static final Set<String> OBJECT_NO_ARG_METHODS = Set.of(
        "clone", "finalize", "getClass", "hashCode", "notify", "notifyAll", "toString", "wait");

    /** Whether {@code name} is a Java keyword or literal, and so illegal as any identifier. */
    private static boolean isKeyword(String name) {
        return KEYWORDS.contains(name);
    }

    /** Whether {@code name} is a no-argument method of {@code Object}. */
    private static boolean isObjectNoArgMethod(String name) {
        return OBJECT_NO_ARG_METHODS.contains(name);
    }

    /**
     * Whether {@code name} can be a no-argument MEMBER — a record component, a bare accessor,
     * an interface method. Either restriction disqualifies it.
     */
    public static boolean isIllegalMemberName(String name) {
        return isKeyword(name) || isObjectNoArgMethod(name);
    }

    /**
     * {@code name} escaped for use as a no-argument member, else unchanged.
     *
     * <p>A trailing underscore: the one transformation that cannot turn one legal metadata
     * name into another port's identifier convention, and that reads at the call site as
     * deliberate rather than as a typo.
     */
    public static String escapeMember(String name) {
        return isIllegalMemberName(name) ? name + "_" : name;
    }

    /**
     * {@code name} escaped for use as a plain identifier (a parameter, a local), else
     * unchanged. Narrower than {@link #escapeMember} on purpose: a parameter named
     * {@code getClass} or {@code notify} is perfectly legal, and escaping it would rename
     * something that compiles.
     */
    public static String escapeIdentifier(String name) {
        return isKeyword(name) ? name + "_" : name;
    }

    /**
     * Refuse an object whose fields map to the same escaped Java member name (for example,
     * declaring both {@code class} and {@code class_}, which both escape to {@code class_}).
     * Names the object, both declared fields, and the colliding Java member name.
     */
    public static void checkMemberCollisions(String ownerName, Iterable<String> fieldNames) {
        Map<String, String> seen = new LinkedHashMap<>();
        for (String field : fieldNames) {
            String member = escapeMember(field);
            String prior = seen.putIfAbsent(member, field);
            if (prior != null && !prior.equals(field)) {
                throw new IllegalArgumentException(
                    ownerName + ": fields \"" + prior + "\" and \"" + field
                        + "\" both map to generated Java member \"" + member
                        + "\". Rename one if the names are yours. If they come from an outside API, rename one field in the model and set @jsonName on it to keep its JSON name.");
            }
        }
    }

    /**
     * {@code s} escaped for the inside of a Java double-quoted string literal. Beyond the
     * backslash and quote, a raw newline, carriage return or other control character would end
     * the literal (or the file) and generate source that does not compile.
     */
    public static String escapeStringLiteral(String s) {
        StringBuilder out = new StringBuilder(s.length() + 8);
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '\\': out.append("\\\\"); break;
                case '"':  out.append("\\\""); break;
                case '\n': out.append("\\n"); break;
                case '\r': out.append("\\r"); break;
                case '\t': out.append("\\t"); break;
                case '\b': out.append("\\b"); break;
                case '\f': out.append("\\f"); break;
                default:
                    if (c < 0x20 || c == 0x7f) out.append(String.format("\\u%04x", (int) c));
                    else out.append(c);
            }
        }
        return out.toString();
    }
}
