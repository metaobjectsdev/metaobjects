package com.metaobjects.generator.spring.runtime;

import java.util.List;

/**
 * What a list query may ask of one filterable field, as the filter allowlist generator derives it
 * from metadata. {@code operand} is the Java type the older
 * {@link FilterPredicate} call takes for the field.
 */
public record FieldRule(Kind kind, List<String> ops, FilterValueFormat.Format format, List<String> enumValues,
                        boolean instant, boolean integer, boolean leadingWildcard, Operand operand) {

    /** How an operand is read. */
    public enum Kind { STRING, NUMBER, BOOLEAN, DATETIME }

    /** The value type of a {@link FilterPredicate}: the operand text, or a parsed decimal or duration. */
    public enum Operand { TEXT, DECIMAL, DURATION }

    public FieldRule {
        ops = List.copyOf(ops);
        enumValues = enumValues == null ? List.of() : List.copyOf(enumValues);
    }

    public static FieldRule of(Kind kind, String... ops) {
        return new FieldRule(kind, List.of(ops), null, null, false, false, false, Operand.TEXT);
    }

    public FieldRule withFormat(FilterValueFormat.Format value) {
        return new FieldRule(kind, ops, value, enumValues, instant, integer, leadingWildcard, operand);
    }

    public FieldRule withEnumValues(String... values) {
        return new FieldRule(kind, ops, format, List.of(values), instant, integer, leadingWildcard, operand);
    }

    /** A timestamp that names an instant, read as UTC. */
    public FieldRule asInstant() {
        return new FieldRule(kind, ops, format, enumValues, true, integer, leadingWildcard, operand);
    }

    public FieldRule asInteger() {
        return new FieldRule(kind, ops, format, enumValues, instant, true, leadingWildcard, operand);
    }

    public FieldRule allowingLeadingWildcard() {
        return new FieldRule(kind, ops, format, enumValues, instant, integer, true, operand);
    }

    public FieldRule withOperand(Operand value) {
        return new FieldRule(kind, ops, format, enumValues, instant, integer, leadingWildcard, value);
    }
}
