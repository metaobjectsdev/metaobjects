package com.metaobjects.generator.spring.runtime;

import java.util.ArrayList;
import java.util.List;

/**
 * A parsed list query: what a list route was asked for, free of any query library.
 *
 * @param filter      the condition tree, or null when the request filtered on nothing
 * @param search      the {@code ?search=} term and the fields it matches, or null
 * @param sort        the sort keys, most significant first; empty when the request named none
 * @param limit       the page size, or null when the request named none
 * @param offset      the rows to skip, or null when the request named none
 * @param withMore    whether {@code withMore=1} was asked
 * @param withNext    whether {@code withNext=1} was asked
 * @param after       the raw {@code ?after=} marker, or null
 * @param afterValues the decoded marker values matching {@code sort}, or null when no marker is active
 */
public record ListQuery(
        Node filter,
        Search search,
        List<Sort> sort,
        Long limit,
        Long offset,
        boolean withMore,
        boolean withNext,
        String after,
        List<Object> afterValues) {

    public static final String ASC = "asc";
    public static final String DESC = "desc";

    public static final String EQ = "eq";
    public static final String NE = "ne";
    public static final String GT = "gt";
    public static final String GTE = "gte";
    public static final String LT = "lt";
    public static final String LTE = "lte";
    public static final String IN = "in";
    public static final String LIKE = "like";
    public static final String IS_NULL = "isNull";

    public ListQuery {
        sort = sort == null ? List.of() : List.copyOf(sort);
        // afterValues may hold null elements (for nullable sort columns), so keep an unmodifiable list rather than List.copyOf.
        afterValues = afterValues == null ? null : java.util.Collections.unmodifiableList(new ArrayList<>(afterValues));
    }

    /** Back-compatible constructor for callers constructing a 1.3 query without marker or withMore flags. */
    public ListQuery(Node filter, Search search, List<Sort> sort, Long limit, Long offset) {
        this(filter, search, sort, limit, offset, false, false, null, null);
    }

    /** A query with no conditions, sort or page. */
    public static ListQuery all() {
        return new ListQuery(null, null, List.of(), null, null, false, false, null, null);
    }

    /** A condition: one leaf, or a group of conditions. */
    public sealed interface Node permits Leaf, And, Or { }

    /**
     * One {@code field op value}. {@code value} is neutral: a Long or Double for a number, a
     * Boolean, a String (a decimal as its canonical text), or a List of those for {@code in}.
     * {@code operand} is the same operand in the type a {@link FilterPredicate} carries.
     */
    public record Leaf(String field, String op, Object value, Object operand) implements Node {
        public Leaf(String field, String op, Object value) {
            this(field, op, value, value);
        }
    }

    /** Every condition holds. */
    public record And(List<Node> nodes) implements Node {
        public And {
            nodes = List.copyOf(nodes);
        }
    }

    /** At least one condition holds. */
    public record Or(List<Node> nodes) implements Node {
        public Or {
            nodes = List.copyOf(nodes);
        }
    }

    /** A term matched case-insensitively anywhere in any of {@code fields}. */
    public record Search(String term, List<String> fields) {
        public Search {
            fields = List.copyOf(fields);
        }
    }

    /** One sort key; {@code order} is {@link #ASC} or {@link #DESC}. */
    public record Sort(String field, String order) { }

    /** This query for one page. */
    public ListQuery page(long pageLimit, long pageOffset) {
        return new ListQuery(filter, search, sort, pageLimit, pageOffset, withMore, withNext, after, afterValues);
    }

    /** This query with its effective sort (including primary-identity tie-break) and decoded keyset marker values. */
    public ListQuery withSortAndAfter(List<Sort> effectiveSort, List<Object> decodedAfterValues) {
        return new ListQuery(filter, search, effectiveSort, limit, offset, withMore, withNext, after, decodedAfterValues);
    }

    /** This query without any keyset marker (used by {@code count} so {@code total} ignores {@code after}). */
    public ListQuery withoutAfter() {
        return new ListQuery(filter, search, sort, limit, offset, withMore, withNext, null, null);
    }

    /**
     * The conditions as the flat AND list the {@code FilterPredicate} call takes.
     *
     * @throws UnsupportedOperationException when the query has an {@code or} or a search, which
     *     that call cannot express: implement the {@code ListQuery} method of the repository
     */
    public List<FilterPredicate> predicates() {
        if (search != null) throw unsupported("?search=");
        List<FilterPredicate> out = new ArrayList<>();
        flatten(filter, out);
        return out;
    }

    /**
     * The primary sort key for legacy 4-arg repositories, or null when there is none.
     *
     * @throws UnsupportedOperationException when a keyset {@code ?after=} marker is active
     */
    public Sort singleSort() {
        if (after != null) throw unsupported("?after=");
        return sort.isEmpty() ? null : sort.get(0);
    }

    private static void flatten(Node node, List<FilterPredicate> out) {
        if (node instanceof Leaf leaf) {
            out.add(new FilterPredicate(leaf.field(), leaf.op(), leaf.operand()));
        } else if (node instanceof And and) {
            for (Node child : and.nodes()) flatten(child, out);
        } else if (node instanceof Or) {
            throw unsupported("filter[or]");
        }
    }

    private static UnsupportedOperationException unsupported(String what) {
        return new UnsupportedOperationException("This repository does not implement " + what
            + ": override its list(ListQuery) and count(ListQuery) methods (ListQuerySql renders the SQL).");
    }
}
