package acme.shop;

import com.metaobjects.generator.spring.runtime.FilterPredicate;
import com.metaobjects.generator.spring.runtime.ListQuery;
import java.util.List;
import java.util.Optional;

/**
 * GENERATED interface — consumer implements with their preferred persistence layer
 * (Spring Data JPA / jOOQ / plain JDBC). The matching OrderSummaryController delegates to this interface.
 *
 * <p>READ-ONLY: OrderSummary is a projection over a database view, so there is no write method to
 * implement. Its controller answers every write verb with 405.</p>
 */
public interface OrderSummaryRepository {
    /** Sort directive parsed from the cross-port ?sort=<field>:asc|desc grammar. */
    record SortClause(String field, String direction) {}

    List<OrderSummaryDto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters);
    long count(List<FilterPredicate> filters);
    /**
     * The whole parsed list query. Override it to answer several sort keys, {@code search} and
     * {@code or}; this default calls the method above and throws for what that call cannot say.
     */
    default List<OrderSummaryDto> list(ListQuery query) {
        ListQuery.Sort sort = query.singleSort();
        SortClause clause = sort == null ? null : new SortClause(sort.field(), sort.order());
        int limit = query.limit() == null ? Integer.MAX_VALUE : Math.toIntExact(query.limit());
        int offset = query.offset() == null ? 0 : Math.toIntExact(query.offset());
        return list(limit, offset, clause, query.predicates());
    }
    default long count(ListQuery query) {
        return count(query.predicates());
    }
    Optional<OrderSummaryDto> findById(Long id);
}
