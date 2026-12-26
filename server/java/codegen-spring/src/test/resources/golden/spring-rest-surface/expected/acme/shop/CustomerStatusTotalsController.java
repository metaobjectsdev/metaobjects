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
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * GENERATED — READ-ONLY REST controller for the CustomerStatusTotals report.
 * Implements the cross-port API contract: GET list; POST answers
 * 405 {"error": "method_not_allowed"}. A report has no identity, so no item
 * route is mounted.
 *
 * <p>Auth: these read endpoints are unauthenticated. Require authentication for this path
 * in your Spring Security config, e.g. {@code http.authorizeHttpRequests(a ->
 * a.requestMatchers("/api/customer_status_totals/**").authenticated())}.
 * A row-ownership rule ("only the owner may read this row") can't be expressed in path
 * config — declare an owner-scoped {@code operation.query} with {@code @permission}
 * (served by {@code service} and {@code service-routes}) whose body filters by
 * {@code ctx.actor()}.
 * Component scan mounts this controller even if nothing wires it. Exclude the entity in
 * this generator's pom {@code <filters>} (e.g. {@code <filter>!pkg::Entity</filter>}),
 * regenerate, and delete this file if it is still on disk.
 */
@RestController
@RequestMapping("/api/customer_status_totals")
public class CustomerStatusTotalsController {
    private static final ListQueryRules LIST_RULES = CustomerStatusTotalsFilterAllowlist.RULES.withSorts(
            List.of("status", "customers", "activeCustomers"),
            Map.ofEntries());

    private static final List<String> IDENTITY_FIELDS = List.of();
    private static final Set<String> NON_NULL_FIELDS = Set.of("status", "customers", "activeCustomers");

    @org.springframework.web.bind.annotation.ExceptionHandler(ListQuery.Unsupported.class)
    public ResponseEntity<?> onUnsupportedQuery(ListQuery.Unsupported e) {
        return ResponseEntity.badRequest().body(e.body());
    }

    private final CustomerStatusTotalsRepository repository;

    public CustomerStatusTotalsController(CustomerStatusTotalsRepository repository) {
        this.repository = repository;
    }

    @GetMapping
    public ResponseEntity<?> list(
            @RequestParam(required = false) String limit,
            @RequestParam(required = false) String offset,
            @RequestParam(required = false, name = "withCount") Integer withCount,
            HttpServletRequest request) {
        final int maxRows = 10000;
        Integer requestedLimit = null;
        if (limit != null) {
            Long parsed = parseBound(limit, 1);
            if (parsed == null) {
                return ResponseEntity.badRequest().body(Map.of("error", "pagination.invalid_value", "param", "limit", "value", limit, "expected", "an integer from 1 to " + maxRows));
            }
            if (parsed > maxRows) {
                return ResponseEntity.badRequest().body(Map.of("error", "report_too_large", "maxRows", maxRows));
            }
            requestedLimit = parsed.intValue();
        }
        int actualOffset = 0;
        if (offset != null) {
            Long parsed = parseBound(offset, 0);
            if (parsed == null) {
                return ResponseEntity.badRequest().body(Map.of("error", "pagination.invalid_value", "param", "offset", "value", offset, "expected", "a non-negative integer (0 or more)"));
            }
            actualOffset = (int) Math.min(parsed, Integer.MAX_VALUE);
        }
        ListQueryParser.Result parsed = ListQueryParser.parseWithoutPage(request.getQueryString(), LIST_RULES);
        if (parsed.error() != null) {
            return ResponseEntity.badRequest().body(parsed.error());
        }
        if (parsed.query().withNext() || parsed.query().after() != null) {
            return ResponseEntity.badRequest().body(ListQueryParser.noIdentity(parsed.query().after() != null ? "after" : "withNext"));
        }
        boolean withMore = parsed.query().withMore();
        ListQuery query = parsed.query().page(requestedLimit != null ? requestedLimit + (withMore ? 1 : 0) : maxRows + 1, actualOffset);
        List<CustomerStatusTotalsDto> rows = repository.list(query);
        if (requestedLimit == null && rows.size() > maxRows) {
            return ResponseEntity.badRequest().body(Map.of("error", "report_too_large", "maxRows", maxRows));
        }
        boolean hasMore = withMore && requestedLimit != null && rows.size() > requestedLimit;
        if (hasMore) rows = rows.subList(0, requestedLimit);
        boolean wantCount = withCount != null && withCount == 1;
        if (wantCount || withMore) {
            Long total = wantCount ? repository.count(query) : null;
            return ResponseEntity.ok(ListMarker.pageBody(rows, total, withMore ? hasMore : null, false, null));
        }
        return ResponseEntity.ok(rows);
    }

    /** A page bound as an integer of at least {@code min}, or null when it is not one. */
    private static Long parseBound(String raw, long min) {
        try {
            long n = Long.parseLong(raw);
            return n >= min ? n : null;
        } catch (NumberFormatException e) {
            return null;
        }
    }

    @PostMapping
    public ResponseEntity<?> create() {
        return methodNotAllowed("POST");
    }

    private static ResponseEntity<?> methodNotAllowed(String verb) {
        return ResponseEntity.status(HttpStatus.METHOD_NOT_ALLOWED)
                .body(Map.of("error", "method_not_allowed",
                        "message", verb + " is not supported on a report (read-only)."));
    }
}
