package com.metaobjects.integration.api.generated;

/**
 * The Java SOURCE for an in-memory {@code <pkg>.<Entity>Repository} impl: ONE generic template,
 * instantiated once per key-types entity by substituting its name and the Java type of its key.
 * Emitted beside the GENERATED controller / DTO / interface so it compiles against them.
 *
 * <p>Test scaffolding, not a conformance subject. It trusts the key it is handed (every entity
 * of the sub-corpus assigns its own), reads columns through the DTO record's components, and
 * merges a patch through {@code patch.assignedValues()}. Typing {@code findById}/{@code update}/
 * {@code patch}/{@code delete} by the key is the point: the class stops compiling if the
 * generated interface trades a different key type.</p>
 */
final class InMemoryKeyedRepositorySource {

    private InMemoryKeyedRepositorySource() {}

    static String fqcn(String pkg, String entity) {
        return pkg + ".InMemory" + entity + "Repository";
    }

    static String simpleName(String entity) {
        return "InMemory" + entity + "Repository";
    }

    static String source(String pkg, String entity, String keyComponent, String keyType) {
        return TEMPLATE.replace("__PKG__", pkg).replace("__NAME__", entity)
            .replace("__KEY_TYPE__", keyType).replace("__KEY__", keyComponent);
    }

    private static final String TEMPLATE = """
        package __PKG__;

        import com.metaobjects.generator.spring.runtime.FilterPredicate;

        import java.lang.reflect.RecordComponent;
        import java.util.ArrayList;
        import java.util.Comparator;
        import java.util.List;
        import java.util.Map;
        import java.util.Optional;

        public final class InMemory__NAME__Repository implements __NAME__Repository {

            private final List<__NAME__Dto> rows = new ArrayList<>();

            public InMemory__NAME__Repository(List<__NAME__Dto> seed) {
                rows.addAll(seed);
            }

            @Override
            @SuppressWarnings({"unchecked", "rawtypes"})
            public List<__NAME__Dto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) {
                List<__NAME__Dto> out = new ArrayList<>(rows);
                Comparator<__NAME__Dto> c = Comparator.comparing(r -> (Comparable) r.__KEY__());
                if (sort != null && "desc".equalsIgnoreCase(sort.direction())) c = c.reversed();
                out.sort(c);
                int from = Math.min(offset, out.size());
                int to = Math.min(from + limit, out.size());
                return new ArrayList<>(out.subList(from, to));
            }

            @Override
            public long count(List<FilterPredicate> filters) {
                return rows.size();
            }

            @Override
            public Optional<__NAME__Dto> findById(__KEY_TYPE__ id) {
                for (__NAME__Dto r : rows) if (id.equals(r.__KEY__())) return Optional.of(r);
                return Optional.empty();
            }

            @Override
            public __NAME__Dto create(__NAME__Dto dto) {
                rows.add(dto);
                return dto;
            }

            @Override
            public Optional<__NAME__Dto> update(__KEY_TYPE__ id, __NAME__Dto dto) {
                for (int i = 0; i < rows.size(); i++) {
                    if (id.equals(rows.get(i).__KEY__())) {
                        rows.set(i, dto);
                        return Optional.of(dto);
                    }
                }
                return Optional.empty();
            }

            @Override
            public Optional<__NAME__Dto> patch(__KEY_TYPE__ id, __NAME__Patch patch) {
                Map<String, Object> assigned = patch.assignedValues();
                for (int i = 0; i < rows.size(); i++) {
                    __NAME__Dto cur = rows.get(i);
                    if (!id.equals(cur.__KEY__())) continue;
                    RecordComponent[] comps = __NAME__Dto.class.getRecordComponents();
                    Object[] args = new Object[comps.length];
                    Class<?>[] types = new Class<?>[comps.length];
                    try {
                        for (int k = 0; k < comps.length; k++) {
                            types[k] = comps[k].getType();
                            args[k] = assigned.containsKey(comps[k].getName())
                                ? assigned.get(comps[k].getName())
                                : comps[k].getAccessor().invoke(cur);
                        }
                        __NAME__Dto merged = __NAME__Dto.class.getDeclaredConstructor(types).newInstance(args);
                        rows.set(i, merged);
                        return Optional.of(merged);
                    } catch (ReflectiveOperationException e) {
                        throw new IllegalStateException("cannot merge patch", e);
                    }
                }
                return Optional.empty();
            }

            @Override
            public boolean delete(__KEY_TYPE__ id) {
                return rows.removeIf(r -> id.equals(r.__KEY__()));
            }
        }
        """;
}
