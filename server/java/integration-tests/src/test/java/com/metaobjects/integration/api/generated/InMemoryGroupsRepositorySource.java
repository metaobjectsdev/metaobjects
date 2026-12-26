package com.metaobjects.integration.api.generated;

import java.util.List;
import java.util.stream.Collectors;

/**
 * Java source template for in-memory {@code <pkg>.<Entity>Repository} implementations in the
 * {@code groups} sub-corpus. Mirrors {@link InMemorySharedOrderRepositorySource}.
 */
final class InMemoryGroupsRepositorySource {

    private InMemoryGroupsRepositorySource() {}

    static String simpleName(String entity) {
        return "InMemory" + entity + "Repository";
    }

    static String source(String pkg, String entity, List<String> storedFields) {
        String storedLiteral = storedFields.stream()
            .map(f -> "\"" + f + "\"")
            .collect(Collectors.joining(", "));
        return TEMPLATE
            .replace("__PKG__", pkg)
            .replace("__NAME__", entity)
            .replace("__STORED__", storedLiteral);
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

            private static final List<String> STORED = List.of(__STORED__);

            private final List<Map<String, Object>> table;
            private final List<Map<String, Object>> categories;
            private long lastId;

            public InMemory__NAME__Repository(List<Map<String, Object>> table, List<Map<String, Object>> categories) {
                this.table = table;
                this.categories = categories;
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
                    String name = comps[i].getName();
                    if ("categoryName".equals(name)) {
                        Object catId = row.get("categoryId");
                        args[i] = catId == null ? null : categories.stream()
                            .filter(c -> asLong(c.get("id")) == asLong(catId))
                            .map(c -> c.get("name")).findFirst().orElse(null);
                    } else if (types[i] == Long.class || types[i] == long.class) {
                        Object raw = row.get(name);
                        args[i] = raw == null ? null : asLong(raw);
                    } else {
                        args[i] = row.get(name);
                    }
                }
                try {
                    return __NAME__Dto.class.getDeclaredConstructor(types).newInstance(args);
                } catch (ReflectiveOperationException e) {
                    throw new IllegalStateException("cannot build the DTO", e);
                }
            }

            private static void write(Map<String, Object> row, __NAME__Dto dto) {
                for (RecordComponent comp : __NAME__Dto.class.getRecordComponents()) {
                    String name = comp.getName();
                    if (!STORED.contains(name)) continue;
                    try {
                        row.put(name, comp.getAccessor().invoke(dto));
                    } catch (ReflectiveOperationException e) {
                        throw new IllegalStateException("cannot read DTO component " + name, e);
                    }
                }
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

            public List<__NAME__Dto> findByCategory(Long id) {
                return findByCategoryIn(List.of(id));
            }

            public List<__NAME__Dto> findByCategoryIn(List<Long> ids) {
                return table.stream().filter(r -> r.get("categoryId") != null && ids.contains(asLong(r.get("categoryId")))).map(this::read).toList();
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
