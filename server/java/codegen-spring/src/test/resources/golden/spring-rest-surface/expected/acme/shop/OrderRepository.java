package acme.shop;

import com.metaobjects.generator.spring.runtime.FilterPredicate;
import com.metaobjects.generator.spring.runtime.ListQuery;
import java.util.List;
import java.util.Optional;

/**
 * GENERATED interface — consumer implements with their preferred persistence layer
 * (Spring Data JPA / jOOQ / plain JDBC). The matching OrderController delegates to this interface.
 */
public interface OrderRepository {
    /** Sort directive parsed from the cross-port ?sort=<field>:asc|desc grammar. */
    record SortClause(String field, String direction) {}

    List<OrderDto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters);
    long count(List<FilterPredicate> filters);
    /**
     * The whole parsed list query. Override it to answer several sort keys, {@code search} and
     * {@code or}; this default calls the method above and throws for what that call cannot say.
     */
    default List<OrderDto> list(ListQuery query) {
        ListQuery.Sort sort = query.singleSort();
        SortClause clause = sort == null ? null : new SortClause(sort.field(), sort.order());
        int limit = query.limit() == null ? Integer.MAX_VALUE : Math.toIntExact(query.limit());
        int offset = query.offset() == null ? 0 : Math.toIntExact(query.offset());
        return list(limit, offset, clause, query.predicates());
    }
    default long count(ListQuery query) {
        return count(query.predicates());
    }
    Optional<OrderDto> findById(Long id);
    OrderDto create(OrderDto dto);
    Optional<OrderDto> update(Long id, OrderDto dto);
    Optional<OrderDto> patch(Long id, OrderPatch patch);
    boolean delete(Long id);

    /** M:N traversal: the Tag rows related to this Order through OrderTag, ordered stably by target primary key ascending, returning at most {@code limit} rows from {@code offset}. */
    List<TagDto> findTags(Long sourceId, int limit, int offset);

    /** Reverse nav: the Order rows whose customerId FK points at the given Customer id (single indexed query). */
    List<OrderDto> findByCustomer(Long customerId);
    /** Reverse nav (batched, anti-N+1): the Order rows whose customerId FK is IN the given Customer ids. */
    List<OrderDto> findByCustomerIn(List<Long> customerIds);
}
