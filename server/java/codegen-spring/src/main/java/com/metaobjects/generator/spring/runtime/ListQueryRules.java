package com.metaobjects.generator.spring.runtime;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The allowlist {@link ListQueryParser} reads a query string against. Order is the fields'
 * declaration order, which is the order a refusal's {@code allowed} list is written in.
 *
 * @param filters   the filterable fields
 * @param sorts     the sortable fields, each with its default direction ("asc" or "desc")
 * @param fieldNames every field of the entity, filterable or not, except a credential
 * @param unfiltered the value type of each field that takes no filter and is not plain text, which a
 *                   marker value of that sort key is checked against
 */
public record ListQueryRules(Map<String, FieldRule> filters, Map<String, String> sorts, Set<String> fieldNames,
                             Map<String, FieldRule> unfiltered, Map<String, Set<String>> textSortCases) {

    public ListQueryRules(Map<String, FieldRule> filters, Map<String, String> sorts, Set<String> fieldNames,
                          Map<String, FieldRule> unfiltered) {
        this(filters, sorts, fieldNames, unfiltered, Map.of());
    }

    public ListQueryRules {
        filters = Collections.unmodifiableMap(new LinkedHashMap<>(filters));
        sorts = Collections.unmodifiableMap(new LinkedHashMap<>(sorts));
        fieldNames = Collections.unmodifiableSet(new LinkedHashSet<>(fieldNames));
        unfiltered = Collections.unmodifiableMap(new LinkedHashMap<>(unfiltered));
        Map<String, Set<String>> copy = new LinkedHashMap<>();
        if (textSortCases != null) {
            textSortCases.forEach((k, v) -> copy.put(k, Collections.unmodifiableSet(new LinkedHashSet<>(v))));
        }
        textSortCases = Collections.unmodifiableMap(copy);
    }

    /** The text-sort-case modes declared for {@code field}, or empty when none are permitted. */
    public Set<String> textSortCasesFor(String field) {
        return textSortCases.getOrDefault(field, Set.of());
    }

    /** The value type of {@code field}, or null for a field read as plain text. */
    public FieldRule type(String field) {
        return filters.getOrDefault(field, unfiltered.get(field));
    }

    /** These rules with another sort allowlist; a field absent from {@code defaultOrders} defaults to ascending. */
    public ListQueryRules withSorts(List<String> fields, Map<String, String> defaultOrders) {
        Map<String, String> next = new LinkedHashMap<>();
        for (String field : fields) next.put(field, defaultOrders.getOrDefault(field, ListQuery.ASC));
        return new ListQueryRules(filters, next, fieldNames, unfiltered, textSortCases);
    }

    /** The fields {@code ?search=} matches: the filterable plain-text fields that take {@code like}. */
    public List<String> searchFields() {
        List<String> out = new ArrayList<>();
        filters.forEach((field, rule) -> {
            if (rule.kind() == FieldRule.Kind.STRING && rule.format() == null
                && rule.ops().contains(ListQuery.LIKE)) out.add(field);
        });
        return out;
    }

    public static Builder builder() {
        return new Builder();
    }

    /** Collects rules in the order they are added. */
    public static final class Builder {
        private final Map<String, FieldRule> filters = new LinkedHashMap<>();
        private final Map<String, String> sorts = new LinkedHashMap<>();
        private final Set<String> fieldNames = new LinkedHashSet<>();
        private final Map<String, FieldRule> unfiltered = new LinkedHashMap<>();
        private final Map<String, Set<String>> textSortCases = new LinkedHashMap<>();

        private Builder() { }

        public Builder filter(String field, FieldRule rule) {
            filters.put(field, rule);
            return this;
        }

        public Builder sort(String field) {
            return sort(field, ListQuery.ASC);
        }

        public Builder sort(String field, String defaultOrder) {
            sorts.put(field, defaultOrder);
            return this;
        }

        public Builder textSortCases(String field, String... modes) {
            Set<String> set = textSortCases.computeIfAbsent(field, k -> new LinkedHashSet<>());
            for (String m : modes) set.add(m);
            return this;
        }

        public Builder field(String name) {
            fieldNames.add(name);
            return this;
        }

        public Builder field(String name, FieldRule type) {
            unfiltered.put(name, type);
            return field(name);
        }

        public ListQueryRules build() {
            return new ListQueryRules(filters, sorts, fieldNames, unfiltered, textSortCases);
        }
    }
}
