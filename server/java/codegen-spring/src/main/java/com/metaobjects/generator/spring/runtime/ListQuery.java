package com.metaobjects.generator.spring.runtime;

import java.util.ArrayList;
import java.util.List;

/**
 * A parsed list query: what a list route was asked for, free of any query library.
 *
 * @param filter the condition tree, or null when the request filtered on nothing
 * @param search the {@code ?search=} term and the fields it matches, or null
 * @param sort   the sort keys, most significant first; empty when the request named none
 * @param limit  the page size, or null when the request named none
 * @param offset the rows to skip, or null when the request named none
 */
public record ListQuery(Node filter, Search search, List<Sort> sort, Long limit, Long offset) {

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
    }

    /** A query with no conditions, sort or page. */
    public static ListQuery all() {
        return new ListQuery(null, null, List.of(), null, null);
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
        return new ListQuery(filter, search, sort, pageLimit, pageOffset);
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
     * The only sort key, or null when there is none.
     *
     * @throws UnsupportedOperationException when there are several
     */
    public Sort singleSort() {
        if (sort.size() > 1) throw unsupported("several sort keys");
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
