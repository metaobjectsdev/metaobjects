package com.metaobjects.integration.api.generated;

/**
 * The Java SOURCE for an in-memory {@code <pkg>.<Entity>Repository} of the {@code extended}
 * sub-corpus: ONE template, instantiated for {@code Order} and for {@code OrderListing}. Emitted
 * beside the GENERATED controller / DTO / interface so it compiles against them.
 *
 * <p>Test scaffolding, not a conformance subject. It does what the consumer's own repository must:
 * both instances write the same rows, only the stored columns are kept, and a DTO with a
 * {@code customerName} is filled by a join, as the view does it. Each write answers the re-read row.</p>
 */
final class InMemorySharedOrderRepositorySource {

    private InMemorySharedOrderRepositorySource() {}

    static String simpleName(String entity) {
        return "InMemory" + entity + "Repository";
    }

    static String source(String pkg, String entity) {
        return TEMPLATE.replace("__PKG__", pkg).replace("__NAME__", entity);
    }

    private static final String TEMPLATE = """
        package __PKG__;

        import com.metaobjects.generator.spring.runtime.FilterPredicate;

        import java.lang.reflect.RecordComponent;
        import java.util.ArrayList;
        import java.util.Comparator;
        import java.util.HashMap;
        import java.util.List;
        import java.util.Map;
        import java.util.Optional;

        public final class InMemory__NAME__Repository implements __NAME__Repository {

            private static final List<String> STORED = List.of("customerId", "note");

            private final List<Map<String, Object>> table;
            private final List<Map<String, Object>> customers;
            private long lastId;

            public InMemory__NAME__Repository(List<Map<String, Object>> table, List<Map<String, Object>> customers) {
                this.table = table;
                this.customers = customers;
                for (Map<String, Object> row : table) lastId = Math.max(lastId, asLong(row.get("id")));
            }

            private static long asLong(Object v) {
                return ((Number) v).longValue();
            }

            private __NAME__Dto read(Map<String, Object> row) {
                RecordComponent[] comps = __NAME__Dto.class.getRecordComponents();
                Object[] args = new Object[comps.length];
                Class<?>[] types = new Class<?>[comps.length];
                for (int i = 0; i < comps.length; i++) {
                    types[i] = comps[i].getType();
                    args[i] = switch (comps[i].getName()) {
                        case "id", "customerId" -> asLong(row.get(comps[i].getName()));
                        case "note" -> row.get("note");
                        case "customerName" -> customers.stream()
                            .filter(c -> asLong(c.get("id")) == asLong(row.get("customerId")))
                            .map(c -> c.get("name")).findFirst().orElse(null);
                        default -> throw new IllegalStateException("unexpected component " + comps[i].getName());
                    };
                }
                try {
                    return __NAME__Dto.class.getDeclaredConstructor(types).newInstance(args);
                } catch (ReflectiveOperationException e) {
                    throw new IllegalStateException("cannot build the DTO", e);
                }
            }

            private static void write(Map<String, Object> row, __NAME__Dto dto) {
                row.put("customerId", dto.customerId());
                row.put("note", dto.note());
            }

            private Optional<Map<String, Object>> row(Long id) {
                return table.stream().filter(r -> asLong(r.get("id")) == id).findFirst();
            }

            @Override
            public List<__NAME__Dto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) {
                Comparator<Map<String, Object>> byId = Comparator.comparing(r -> asLong(r.get("id")));
                if (sort != null && "desc".equalsIgnoreCase(sort.direction())) byId = byId.reversed();
                return table.stream().sorted(byId).skip(offset).limit(limit).map(this::read).toList();
            }

            @Override
            public long count(List<FilterPredicate> filters) {
                return table.size();
            }

            @Override
            public Optional<__NAME__Dto> findById(Long id) {
                return row(id).map(this::read);
            }

            // No @Override on the two finders: the generator declares them only on the entity whose
            // OWN child the identity.reference is, so OrderListingRepository has neither.
            public List<__NAME__Dto> findByCustomer(Long id) {
                return findByCustomerIn(List.of(id));
            }

            public List<__NAME__Dto> findByCustomerIn(List<Long> ids) {
                return table.stream().filter(r -> ids.contains(asLong(r.get("customerId")))).map(this::read).toList();
            }

            @Override
            public __NAME__Dto create(__NAME__Dto dto) {
                for (Map<String, Object> r : table) lastId = Math.max(lastId, asLong(r.get("id")));
                Map<String, Object> row = new HashMap<>();
                row.put("id", ++lastId);
                write(row, dto);
                table.add(row);
                return read(row);
            }

            @Override
            public Optional<__NAME__Dto> update(Long id, __NAME__Dto dto) {
                Optional<Map<String, Object>> row = row(id);
                row.ifPresent(r -> write(r, dto));
                return row.map(this::read);
            }

            @Override
            public Optional<__NAME__Dto> patch(Long id, __NAME__Patch patch) {
                Optional<Map<String, Object>> row = row(id);
                row.ifPresent(r -> patch.assignedValues().forEach((k, v) -> {
                    if (!STORED.contains(k)) throw new IllegalStateException("the patch writes " + k);
                    r.put(k, v);
                }));
                return row.map(this::read);
            }

            @Override
            public boolean delete(Long id) {
                return table.removeIf(r -> asLong(r.get("id")) == id);
            }
        }
        """;
}
