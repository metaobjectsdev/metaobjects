package acme.shop;

import com.metaobjects.generator.spring.runtime.ListMarker;
import com.metaobjects.generator.spring.runtime.ListQuery;
import com.metaobjects.generator.spring.runtime.ListQueryParser;
import com.metaobjects.generator.spring.runtime.ListQueryRules;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * GENERATED — READ-ONLY REST controller for the OrderSummary projection.
 * Implements the cross-port API contract: GET list + GET by id; every write
 * verb answers 405 {"error": "method_not_allowed"}.
 *
 * <p>Auth: these read endpoints are unauthenticated. Require authentication for this path
 * in your Spring Security config, e.g. {@code http.authorizeHttpRequests(a ->
 * a.requestMatchers("/api/order_summaries/**").authenticated())}.
 * A row-ownership rule ("only the owner may read this row") can't be expressed in path
 * config — declare an owner-scoped {@code operation.query} with {@code @permission}
 * (served by {@code service} and {@code service-routes}) whose body filters by
 * {@code ctx.actor()}.
 * Component scan mounts this controller even if nothing wires it. Exclude the entity in
 * this generator's pom {@code <filters>} (e.g. {@code <filter>!pkg::Entity</filter>}),
 * regenerate, and delete this file if it is still on disk.
 */
@RestController
@RequestMapping("/api/order_summaries")
public class OrderSummaryController {
    private static final ListQueryRules LIST_RULES = OrderSummaryFilterAllowlist.RULES.withSorts(
            List.of("id", "total", "placedOn"),
            Map.ofEntries());

    private static final List<String> IDENTITY_FIELDS = List.of("id");
    private static final Set<String> NON_NULL_FIELDS = Set.of("id", "total", "placedOn");

    @org.springframework.web.bind.annotation.ExceptionHandler(ListQuery.Unsupported.class)
    public ResponseEntity<?> onUnsupportedQuery(ListQuery.Unsupported e) {
        return ResponseEntity.badRequest().body(e.body());
    }

    private final OrderSummaryRepository repository;

    public OrderSummaryController(OrderSummaryRepository repository) {
        this.repository = repository;
    }

    @GetMapping
    public ResponseEntity<?> list(
            @RequestParam(required = false, name = "withCount") Integer withCount,
            HttpServletRequest request) {
        ListQueryParser.Result parsed = ListQueryParser.parse(request.getQueryString(), LIST_RULES);
        if (parsed.error() != null) {
            return ResponseEntity.badRequest().body(parsed.error());
        }
        ListQuery query = parsed.query();
        if (IDENTITY_FIELDS.isEmpty() && (query.withNext() || query.after() != null)) {
            return ResponseEntity.badRequest().body(ListQueryParser.noIdentity(query.after() != null ? "after" : "withNext"));
        }
        List<ListQuery.Sort> effectiveSort = ListQueryParser.effectiveSort(query.sort(), IDENTITY_FIELDS);
        List<Object> afterValues = null;
        if (query.after() != null) {
            afterValues = ListMarker.decode(query.after(), effectiveSort, NON_NULL_FIELDS, LIST_RULES);
            if (afterValues == null) {
                return ResponseEntity.badRequest().body(ListQueryParser.brokenMarker(query.after()));
            }
        }
        query = query.withSortAndAfter(effectiveSort, afterValues);
        if (query.limit() != null && query.limit() > 1000) {
            return ResponseEntity.badRequest().body(Map.of("error", "limit_too_large", "maxLimit", 1000, "message", "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit."));
        }
        int actualLimit = query.limit() != null ? query.limit().intValue() : 50;
        int actualOffset = query.offset() != null ? (int) Math.min(query.offset(), Integer.MAX_VALUE) : 0;
        boolean wantNext = query.withNext() || query.after() != null;
        boolean needMore = query.withMore() || wantNext;
        int fetchLimit = needMore ? actualLimit + 1 : actualLimit;
        List<OrderSummaryDto> fetched = repository.list(query.page(fetchLimit, actualOffset));
        boolean hasMore = needMore && fetched.size() > actualLimit;
        List<OrderSummaryDto> rows = hasMore ? fetched.subList(0, actualLimit) : fetched;
        boolean wantCount = withCount != null && withCount == 1;
        if (!wantCount && !query.withMore() && !wantNext) {
            return ResponseEntity.ok(rows);
        }
        Long total = wantCount ? repository.count(query.withoutAfter()) : null;
        String next = wantNext ? (hasMore && !rows.isEmpty() ? ListMarker.encode(rows.get(rows.size() - 1), effectiveSort) : null) : null;
        return ResponseEntity.ok(ListMarker.pageBody(rows, total, query.withMore() ? hasMore : null, wantNext, next));
    }

    @GetMapping("/{id}")
    public ResponseEntity<?> get(@PathVariable Long id) {
        return repository.findById(id)
                .<ResponseEntity<?>>map(ResponseEntity::ok)
                .orElseGet(() -> ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("error", "not_found")));
    }

    @PostMapping
    public ResponseEntity<?> create() {
        return methodNotAllowed("POST");
    }

    @RequestMapping(value = "/{id}", method = { RequestMethod.PATCH, RequestMethod.PUT, RequestMethod.DELETE })
    public ResponseEntity<?> rejectItemWrite(@PathVariable Long id, HttpServletRequest request) {
        return methodNotAllowed(request.getMethod());
    }

    private static ResponseEntity<?> methodNotAllowed(String verb) {
        return ResponseEntity.status(HttpStatus.METHOD_NOT_ALLOWED)
                .body(Map.of("error", "method_not_allowed",
                        "message", verb + " is not supported on a projection (read-only)."));
    }
}
