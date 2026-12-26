package acme.shop;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.generator.spring.runtime.ConstraintErrors;
import com.metaobjects.generator.spring.runtime.ListMarker;
import com.metaobjects.generator.spring.runtime.ListQuery;
import com.metaobjects.generator.spring.runtime.ListQueryParser;
import com.metaobjects.generator.spring.runtime.ListQueryRules;
import com.metaobjects.generator.spring.runtime.PatchValidationException;
import com.metaobjects.generator.spring.runtime.RecordComponentNames;
import com.metaobjects.generator.spring.runtime.UnknownBodyKeys;
import com.metaobjects.generator.spring.runtime.UnreadableBody;
import com.metaobjects.generator.spring.runtime.ValidationIssues;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Validator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * GENERATED — REST controller for Order entity. Implements the cross-port API contract.
 *
 * <p>Auth: these endpoints are unauthenticated. Require authentication for this path in
 * your Spring Security config, e.g. {@code http.authorizeHttpRequests(a ->
 * a.requestMatchers("/api/orders/**").authenticated())}.
 * A row-ownership rule ("only the owner may read this row") can't be expressed in path
 * config — declare an owner-scoped {@code operation.query} or {@code operation.command}
 * with {@code @permission} (served by {@code service} and {@code service-routes}) whose
 * body filters by {@code ctx.actor()}.
 * Component scan mounts this controller even if nothing wires it. Exclude the entity in
 * this generator's pom {@code <filters>} (e.g. {@code <filter>!pkg::Entity</filter>}),
 * regenerate, and delete this file if it is still on disk.
 */
@RestController
@RequestMapping("/api/orders")
public class OrderController {
    private static final ListQueryRules LIST_RULES = OrderFilterAllowlist.RULES.withSorts(
            List.of("id", "customerId", "total", "placedOn", "rush"),
            Map.ofEntries());

    private static final List<String> IDENTITY_FIELDS = List.of("id");
    private static final Set<String> NON_NULL_FIELDS = Set.of("id", "customerId", "total", "placedOn");

    @org.springframework.web.bind.annotation.ExceptionHandler(ListQuery.Unsupported.class)
    public ResponseEntity<?> onUnsupportedQuery(ListQuery.Unsupported e) {
        return ResponseEntity.badRequest().body(e.body());
    }

    /** Components the server owns on create (primary key, @autoSet): a
     *  @NotNull on one of these describes the RESPONSE shape and must not
     *  reject a create body that legitimately omits it. */
    private static final Set<String> SERVER_OWNED_ON_CREATE = Set.of("id");

    /** Every field the entity declares, as named on the wire: a body key outside it is refused. */
    private static final Set<String> KNOWN_FIELDS = Set.of("id", "customerId", "total", "placedOn", "rush");

    private final OrderRepository repository;
    private final ObjectMapper objectMapper;
    private final Validator validator;

    public OrderController(OrderRepository repository, ObjectMapper objectMapper, Validator validator) {
        this.repository = repository;
        this.objectMapper = objectMapper;
        this.validator = validator;
    }

    @org.springframework.web.bind.annotation.ExceptionHandler(org.springframework.web.method.annotation.MethodArgumentTypeMismatchException.class)
    public ResponseEntity<?> onArgumentType(org.springframework.web.method.annotation.MethodArgumentTypeMismatchException e) {
        if (!e.getParameter().hasParameterAnnotation(org.springframework.web.bind.annotation.PathVariable.class)) throw e;
        return ResponseEntity.badRequest().body(java.util.Map.of("error", "invalid_id"));
    }

    @org.springframework.web.bind.annotation.ExceptionHandler(org.springframework.http.converter.HttpMessageNotReadableException.class)
    public ResponseEntity<?> onUnreadableBody(org.springframework.http.converter.HttpMessageNotReadableException e) {
        return ResponseEntity.badRequest().body(UnreadableBody.envelope(e));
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
        List<OrderDto> fetched = repository.list(query.page(fetchLimit, actualOffset));
        boolean hasMore = needMore && fetched.size() > actualLimit;
        List<OrderDto> rows = hasMore ? fetched.subList(0, actualLimit) : fetched;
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
    public ResponseEntity<?> create(@RequestBody JsonNode body) {
        if (!(body instanceof com.fasterxml.jackson.databind.node.ObjectNode given)) {
            return ResponseEntity.badRequest().body(new ValidationIssues()
                    .add(ValidationIssues.INVALID_TYPE, java.util.List.of(), "request body must be a JSON object").body());
        }
        Map<String, Object> __unknown = UnknownBodyKeys.refusal(body, KNOWN_FIELDS);
        if (__unknown != null) {
            return ResponseEntity.badRequest().body(__unknown);
        }
        com.fasterxml.jackson.databind.node.ObjectNode filled = given.deepCopy();
        OrderDto dto;
        try {
            dto = objectMapper.treeToValue(filled, OrderDto.class);
        } catch (com.fasterxml.jackson.core.JsonProcessingException | IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(UnreadableBody.envelope(e));
        }
        dto = new OrderDto(null, dto.customerId(), dto.total(), dto.placedOn(), dto.rush());
        ValidationIssues __issues = new ValidationIssues()
                .addViolationsExcept(validator.validate(dto), SERVER_OWNED_ON_CREATE);
        if (!__issues.isEmpty()) {
            return ResponseEntity.badRequest().body(__issues.body());
        }
        try {
            OrderDto saved = repository.create(dto);
            return ResponseEntity.status(HttpStatus.CREATED).body(saved);
        } catch (RuntimeException e) {
            ConstraintErrors.Failure failure = ConstraintErrors.classify(e);
            if (failure == null) throw e;
            return ResponseEntity.status(failure.status())
                    .body(Map.of("error", failure.error(), "constraint", failure.constraint()));
        }
    }

    @RequestMapping(value = "/{id}", method = { RequestMethod.PATCH, RequestMethod.PUT })
    public ResponseEntity<?> update(@PathVariable Long id, @RequestBody JsonNode body) {
        Map<String, Object> __unknown = UnknownBodyKeys.refusal(body, KNOWN_FIELDS);
        if (__unknown != null) {
            return ResponseEntity.badRequest().body(__unknown);
        }
        ValidationIssues __issues = new ValidationIssues();
        OrderPatch __patch = null;
        Map<String, Object> __assigned;
        try {
            __patch = OrderPatch.fromJson(body, objectMapper);
            __assigned = __patch.assignedValues();
        } catch (PatchValidationException e) {
            __issues.addPatchFailure(e);
            __assigned = e.assignedValues();
        }
        for (Map.Entry<String, Object> __e : __assigned.entrySet()) {
            __issues.addAt(validator.validateValue(OrderDto.class, RecordComponentNames.escape(__e.getKey()), __e.getValue()), __e.getKey());
        }
        if (!__issues.isEmpty()) {
            return ResponseEntity.badRequest().body(__issues.body());
        }
        final var patch = __patch;
        try {
            return repository.patch(id, patch)
                    .<ResponseEntity<?>>map(ResponseEntity::ok)
                    .orElseGet(() -> ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("error", "not_found")));
        } catch (RuntimeException e) {
            ConstraintErrors.Failure failure = ConstraintErrors.classify(e);
            if (failure == null) throw e;
            return ResponseEntity.status(failure.status())
                    .body(Map.of("error", failure.error(), "constraint", failure.constraint()));
        }
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<?> delete(@PathVariable Long id) {
        try {
            if (repository.delete(id)) {
                return ResponseEntity.noContent().build();
            }
            return ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("error", "not_found"));
        } catch (RuntimeException e) {
            ConstraintErrors.Failure failure = ConstraintErrors.classify(e);
            if (failure == null) throw e;
            return ResponseEntity.status(failure.status())
                    .body(Map.of("error", failure.error(), "constraint", failure.constraint()));
        }
    }

    @GetMapping("/{id}/tags")
    public ResponseEntity<?> findTags(@PathVariable Long id, @RequestParam(required = false) String limit, @RequestParam(required = false) String offset) {
        Integer requestedLimit = null;
        if (limit != null) {
            Long parsed = parseBound(limit, 0);
            if (parsed == null) {
                return ResponseEntity.badRequest().body(Map.of("error", "pagination.invalid_value", "param", "limit", "value", limit, "expected", "a non-negative integer (0 or more)"));
            }
            if (parsed > 1000) {
                return ResponseEntity.badRequest().body(Map.of("error", "limit_too_large", "maxLimit", 1000, "message", "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit."));
            }
            requestedLimit = (int) Math.min(parsed, Integer.MAX_VALUE);
        }
        int actualOffset = 0;
        if (offset != null) {
            Long parsed = parseBound(offset, 0);
            if (parsed == null) {
                return ResponseEntity.badRequest().body(Map.of("error", "pagination.invalid_value", "param", "offset", "value", offset, "expected", "a non-negative integer (0 or more)"));
            }
            actualOffset = (int) Math.min(parsed, Integer.MAX_VALUE);
        }
        if (requestedLimit != null && requestedLimit == 0) {
            return ResponseEntity.ok(List.of());
        }
        int fetchLimit = requestedLimit != null ? requestedLimit : 1001;
        List<TagDto> rows = repository.findTags(id, fetchLimit, actualOffset);
        if (requestedLimit == null && rows.size() > 1000) {
            return ResponseEntity.badRequest().body(Map.of("error", "limit_too_large", "maxLimit", 1000, "message", "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit."));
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
}
