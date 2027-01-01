package com.metaobjects.integration.api;

import com.metaobjects.testsupport.Proof;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.generator.spring.SpringControllerGenerator;
import com.metaobjects.generator.spring.SpringDtoGenerator;
import com.metaobjects.generator.spring.SpringFilterAllowlistGenerator;
import com.metaobjects.generator.spring.SpringRepositoryGenerator;
import com.metaobjects.integration.api.ApiContractScenarios.ApiRequest;
import com.metaobjects.integration.api.ApiContractScenarios.ApiScenario;
import com.metaobjects.loader.MetaDataLoader;
import jakarta.validation.Validation;
import jakarta.validation.Validator;
import jakarta.validation.ValidatorFactory;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

import java.lang.reflect.Constructor;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.Statement;
import java.sql.Types;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;

/**
 * Generated-controller API contract lane for {@code request-key-filters/}: unmarked single-field
 * primary keys and to-many back-references accept {@code eq} and {@code in} only, while other
 * operators, ordinary unmarked references and credentials are refused.
 */
@DisplayName("API contract (request-key-filters) — GENERATED Java Spring controllers over embedded Tomcat")
final class RequestKeyFiltersGeneratedApiContractConformanceTest {

    @TempDir
    static Path tmp;

    private static final String PKG = "acme.keys";
    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static String dbUrl;

    private static final String REPOS_SOURCE = """
        package acme.keys;

        import com.metaobjects.generator.spring.runtime.FilterPredicate;
        import com.metaobjects.generator.spring.runtime.ListQuery;
        import com.metaobjects.generator.spring.runtime.ListQuerySql;

        import java.sql.Connection;
        import java.sql.DriverManager;
        import java.sql.PreparedStatement;
        import java.sql.ResultSet;
        import java.sql.SQLException;
        import java.util.ArrayList;
        import java.util.LinkedHashMap;
        import java.util.List;
        import java.util.Map;
        import java.util.Optional;
        import java.util.Set;

        public final class JdbcKeyRepos {
            private JdbcKeyRepos() {}

            private static String where(ListQuerySql sql) {
                return sql.where().isEmpty() ? "" : " WHERE " + sql.where();
            }

            private static <T> List<T> runList(String url, String table, Map<String, String> cols, Set<String> nonNull,
                                               ListQuery query, RowMapper<T> mapper) {
                ListQuerySql sql = ListQuerySql.of(query, cols, Map.of(), nonNull);
                String orderBy = sql.orderBy().isEmpty() ? "\\"id\\" ASC" : sql.orderBy();
                String text = "SELECT * FROM \\"" + table + "\\"" + where(sql) + " ORDER BY " + orderBy + " LIMIT ? OFFSET ?";
                try (Connection c = DriverManager.getConnection(url); PreparedStatement ps = c.prepareStatement(text)) {
                    int idx = 1;
                    for (Object p : sql.parameters()) ps.setObject(idx++, p);
                    ps.setLong(idx++, query.limit() == null ? 50L : query.limit());
                    ps.setLong(idx, query.offset() == null ? 0L : query.offset());
                    try (ResultSet rs = ps.executeQuery()) {
                        List<T> out = new ArrayList<>();
                        while (rs.next()) out.add(mapper.map(rs));
                        return out;
                    }
                } catch (SQLException e) {
                    throw new RuntimeException(e);
                }
            }

            private static long runCount(String url, String table, Map<String, String> cols, Set<String> nonNull, ListQuery query) {
                ListQuerySql sql = ListQuerySql.of(query.withoutAfter(), cols, Map.of(), nonNull);
                try (Connection c = DriverManager.getConnection(url);
                     PreparedStatement ps = c.prepareStatement("SELECT COUNT(*) FROM \\"" + table + "\\"" + where(sql))) {
                    int idx = 1;
                    for (Object p : sql.parameters()) ps.setObject(idx++, p);
                    try (ResultSet rs = ps.executeQuery()) { rs.next(); return rs.getLong(1); }
                } catch (SQLException e) {
                    throw new RuntimeException(e);
                }
            }

            private static Long nullableLong(ResultSet rs, String col) throws SQLException {
                long v = rs.getLong(col);
                return rs.wasNull() ? null : v;
            }

            @FunctionalInterface interface RowMapper<T> { T map(ResultSet rs) throws SQLException; }

            public static final class ProgramRepo implements ProgramRepository {
                private static final Map<String, String> COLS = new LinkedHashMap<>(Map.of("id", "id", "name", "name"));
                private static final Set<String> NON_NULL = Set.of("id", "name");
                private final String url;
                public ProgramRepo(String url) { this.url = url; }
                public List<ProgramDto> list(ListQuery q) { return runList(url, "programs", COLS, NON_NULL, q, rs -> new ProgramDto(rs.getLong("id"), rs.getString("name"))); }
                public long count(ListQuery q) { return runCount(url, "programs", COLS, NON_NULL, q); }
                @Override public List<ProgramDto> list(int l, int o, SortClause s, List<FilterPredicate> f) { throw new UnsupportedOperationException(); }
                @Override public long count(List<FilterPredicate> f) { throw new UnsupportedOperationException(); }
                @Override public Optional<ProgramDto> findById(Long id) { return Optional.empty(); }
                @Override public ProgramDto create(ProgramDto dto) { throw new UnsupportedOperationException(); }
                @Override public Optional<ProgramDto> update(Long id, ProgramDto dto) { throw new UnsupportedOperationException(); }
                @Override public Optional<ProgramDto> patch(Long id, ProgramPatch p) { throw new UnsupportedOperationException(); }
                @Override public boolean delete(Long id) { throw new UnsupportedOperationException(); }
            }

            public static final class InstructorRepo implements InstructorRepository {
                private static final Map<String, String> COLS = new LinkedHashMap<>(Map.of("id", "id", "name", "name"));
                private static final Set<String> NON_NULL = Set.of("id", "name");
                private final String url;
                public InstructorRepo(String url) { this.url = url; }
                public List<InstructorDto> list(ListQuery q) { return runList(url, "instructors", COLS, NON_NULL, q, rs -> new InstructorDto(rs.getLong("id"), rs.getString("name"))); }
                public long count(ListQuery q) { return runCount(url, "instructors", COLS, NON_NULL, q); }
                @Override public List<InstructorDto> list(int l, int o, SortClause s, List<FilterPredicate> f) { throw new UnsupportedOperationException(); }
                @Override public long count(List<FilterPredicate> f) { throw new UnsupportedOperationException(); }
                @Override public Optional<InstructorDto> findById(Long id) { return Optional.empty(); }
                @Override public InstructorDto create(InstructorDto dto) { throw new UnsupportedOperationException(); }
                @Override public Optional<InstructorDto> update(Long id, InstructorDto dto) { throw new UnsupportedOperationException(); }
                @Override public Optional<InstructorDto> patch(Long id, InstructorPatch p) { throw new UnsupportedOperationException(); }
                @Override public boolean delete(Long id) { throw new UnsupportedOperationException(); }
            }

            public static final class VaultRepo implements VaultRepository {
                private static final Map<String, String> COLS = new LinkedHashMap<>(Map.of("id", "id", "name", "name"));
                private static final Set<String> NON_NULL = Set.of("id", "name");
                private final String url;
                public VaultRepo(String url) { this.url = url; }
                public List<VaultDto> list(ListQuery q) { return runList(url, "vaults", COLS, NON_NULL, q, rs -> new VaultDto(rs.getLong("id"), rs.getString("name"))); }
                public long count(ListQuery q) { return runCount(url, "vaults", COLS, NON_NULL, q); }
                @Override public List<VaultDto> list(int l, int o, SortClause s, List<FilterPredicate> f) { throw new UnsupportedOperationException(); }
                @Override public long count(List<FilterPredicate> f) { throw new UnsupportedOperationException(); }
                @Override public Optional<VaultDto> findById(Long id) { return Optional.empty(); }
                @Override public VaultDto create(VaultDto dto) { throw new UnsupportedOperationException(); }
                @Override public Optional<VaultDto> update(Long id, VaultDto dto) { throw new UnsupportedOperationException(); }
                @Override public Optional<VaultDto> patch(Long id, VaultPatch p) { throw new UnsupportedOperationException(); }
                @Override public boolean delete(Long id) { throw new UnsupportedOperationException(); }
            }

            public static final class CustomerRepo implements CustomerRepository {
                private static final Map<String, String> COLS = new LinkedHashMap<>(Map.of("id", "id", "name", "name"));
                private static final Set<String> NON_NULL = Set.of("id", "name");
                private final String url;
                public CustomerRepo(String url) { this.url = url; }
                public List<CustomerDto> list(ListQuery q) { return runList(url, "customers", COLS, NON_NULL, q, rs -> new CustomerDto(rs.getLong("id"), rs.getString("name"))); }
                public long count(ListQuery q) { return runCount(url, "customers", COLS, NON_NULL, q); }
                @Override public List<CustomerDto> list(int l, int o, SortClause s, List<FilterPredicate> f) { throw new UnsupportedOperationException(); }
                @Override public long count(List<FilterPredicate> f) { throw new UnsupportedOperationException(); }
                @Override public Optional<CustomerDto> findById(Long id) { return Optional.empty(); }
                @Override public CustomerDto create(CustomerDto dto) { throw new UnsupportedOperationException(); }
                @Override public Optional<CustomerDto> update(Long id, CustomerDto dto) { throw new UnsupportedOperationException(); }
                @Override public Optional<CustomerDto> patch(Long id, CustomerPatch p) { throw new UnsupportedOperationException(); }
                @Override public boolean delete(Long id) { throw new UnsupportedOperationException(); }
            }

            public static final class AuthRepo implements AuthRepository {
                private static final Map<String, String> COLS = new LinkedHashMap<>();
                static {
                    for (String f : List.of("id", "type", "customerId", "name")) COLS.put(f, f);
                }
                private static final Set<String> NON_NULL = Set.of("id", "type", "customerId", "name");
                private final String url;
                public AuthRepo(String url) { this.url = url; }
                private List<AuthDto> rows(String table, ListQuery q) {
                    return runList(url, table, COLS, NON_NULL, q, rs -> new AuthDto(
                        rs.getLong("id"), AuthDto.AuthType.valueOf(rs.getString("type")),
                        rs.getLong("customerId"), rs.getString("name")));
                }
                public List<AuthDto> list(ListQuery q) { return rows("auths", q); }
                public long count(ListQuery q) { return runCount(url, "auths", COLS, NON_NULL, q); }
                public List<AuthDto> listByType(String d, ListQuery q) { return rows("auths_" + d, q); }
                @Override public List<AuthDto> list(int l, int o, SortClause s, List<FilterPredicate> f) { throw new UnsupportedOperationException(); }
                @Override public long count(List<FilterPredicate> f) { throw new UnsupportedOperationException(); }
                @Override public List<AuthDto> listByType(String d, int l, int o, SortClause s, List<FilterPredicate> f) { throw new UnsupportedOperationException(); }
                @Override public Optional<AuthDto> findById(Long id) { return Optional.empty(); }
                @Override public Optional<AuthDto> findByIdAndType(Long id, String d) { return Optional.empty(); }
                @Override public AuthDto createWithType(String d, AuthDto dto) { throw new UnsupportedOperationException(); }
                @Override public Optional<AuthDto> updateByIdAndType(Long id, String d, AuthDto dto) { throw new UnsupportedOperationException(); }
                @Override public Optional<AuthDto> patchByIdAndType(Long id, String d, Map<String, Object> a) { throw new UnsupportedOperationException(); }
                @Override public boolean deleteByIdAndType(Long id, String d) { throw new UnsupportedOperationException(); }
            }

            public static final class LessonRepo implements LessonRepository {
                private static final Map<String, String> COLS = new LinkedHashMap<>();
                static {
                    for (String f : List.of("id", "programId", "instructorId", "secretVaultId", "name", "status")) COLS.put(f, f);
                }
                private static final Set<String> NON_NULL = Set.of("id", "programId", "name", "status");
                private final String url;
                public LessonRepo(String url) { this.url = url; }
                public List<LessonDto> list(ListQuery q) {
                    return runList(url, "lessons", COLS, NON_NULL, q, rs -> new LessonDto(
                        rs.getLong("id"), rs.getLong("programId"), nullableLong(rs, "instructorId"),
                        nullableLong(rs, "secretVaultId"), rs.getString("name"), rs.getString("status")));
                }
                public long count(ListQuery q) { return runCount(url, "lessons", COLS, NON_NULL, q); }
                @Override public List<LessonDto> list(int l, int o, SortClause s, List<FilterPredicate> f) { throw new UnsupportedOperationException(); }
                @Override public long count(List<FilterPredicate> f) { throw new UnsupportedOperationException(); }
                @Override public Optional<LessonDto> findById(Long id) { return Optional.empty(); }
                @Override public LessonDto create(LessonDto dto) { throw new UnsupportedOperationException(); }
                @Override public Optional<LessonDto> update(Long id, LessonDto dto) { throw new UnsupportedOperationException(); }
                @Override public Optional<LessonDto> patch(Long id, LessonPatch p) { throw new UnsupportedOperationException(); }
                @Override public boolean delete(Long id) { throw new UnsupportedOperationException(); }
                @Override public List<LessonDto> findByProgram(Long v) { throw new UnsupportedOperationException(); }
                @Override public List<LessonDto> findByProgramIn(List<Long> v) { throw new UnsupportedOperationException(); }
                @Override public List<LessonDto> findByInstructor(Long v) { throw new UnsupportedOperationException(); }
                @Override public List<LessonDto> findByInstructorIn(List<Long> v) { throw new UnsupportedOperationException(); }
                @Override public List<LessonDto> findBySecretVault(Long v) { throw new UnsupportedOperationException(); }
                @Override public List<LessonDto> findBySecretVaultIn(List<Long> v) { throw new UnsupportedOperationException(); }
            }
        }
        """;

    private static URLClassLoader classLoader;
    private static ValidatorFactory validators;
    private static TomcatHost host;

    @BeforeAll
    @SuppressWarnings("unchecked")
    static void setUp() throws Exception {
        Path corpus = ApiContractScenarioLoader.findCorpusRoot().resolve("request-key-filters");
        Path src = Files.createDirectory(tmp.resolve("src"));
        Path classes = Files.createDirectory(tmp.resolve("classes"));
        MetaDataLoader loader = ListQuerySources.load(corpus.resolve("meta.json"), "request-key-filters-api-contract");
        loader.getRoot().setPhysicalNaming(com.metaobjects.config.SourceResolver.resolvePhysicalNaming(corpus));
        loader.getRoot().setWireFormat(com.metaobjects.config.SourceResolver
            .discoverWireFormat(List.of(corpus.toUri())).orElse(com.metaobjects.config.WireFormat.DEFAULT));
        ListQuerySources.generate(new SpringControllerGenerator(), loader, src, Map.of());
        ListQuerySources.generate(new SpringDtoGenerator(), loader, src, Map.of());
        ListQuerySources.generate(new SpringRepositoryGenerator(), loader, src, Map.of());
        ListQuerySources.generate(new SpringFilterAllowlistGenerator(), loader, src, Map.of());
        Files.writeString(src.resolve(PKG.replace('.', '/')).resolve("JdbcKeyRepos.java"), REPOS_SOURCE);
        ListQuerySources.compile(src, classes);

        dbUrl = "jdbc:sqlite:" + tmp.resolve("rkf.db");
        seedDatabase(corpus.resolve("seed.json"));

        classLoader = new URLClassLoader(new URL[]{ classes.toUri().toURL() },
            RequestKeyFiltersGeneratedApiContractConformanceTest.class.getClassLoader());
        validators = Validation.buildDefaultValidatorFactory();
        Validator validator = validators.getValidator();
        List<Object> controllers = new ArrayList<>();
        for (String entity : List.of("Program", "Instructor", "Vault", "Lesson", "Customer", "Auth")) {
            Object repo = classLoader.loadClass(PKG + ".JdbcKeyRepos$" + entity + "Repo")
                .getConstructor(String.class).newInstance(dbUrl);
            Constructor<?> ctor = classLoader.loadClass(PKG + "." + entity + "Controller").getDeclaredConstructors()[0];
            Object[] args = new Object[ctor.getParameterCount()];
            for (int i = 0; i < args.length; i++) {
                Class<?> t = ctor.getParameterTypes()[i];
                args[i] = t.isInstance(repo) ? repo
                    : t == ObjectMapper.class ? MAPPER
                    : t == Validator.class ? validator
                    : null;
            }
            controllers.add(ctor.newInstance(args));
        }
        host = TomcatHost.start(MAPPER, controllers.toArray());
    }

    @SuppressWarnings("unchecked")
    private static void seedDatabase(Path seedFile) throws Exception {
        Map<String, Object> seed = MAPPER.readValue(Files.readString(seedFile, StandardCharsets.UTF_8), Map.class);
        try (Connection c = DriverManager.getConnection(dbUrl); Statement st = c.createStatement()) {
            st.execute("DROP VIEW IF EXISTS \"auths_Coupon\"");
            st.execute("DROP VIEW IF EXISTS \"auths_Permit\"");
            st.execute("DROP TABLE IF EXISTS \"auths\"");
            st.execute("DROP TABLE IF EXISTS \"customers\"");
            st.execute("DROP TABLE IF EXISTS \"lessons\"");
            st.execute("DROP TABLE IF EXISTS \"vaults\"");
            st.execute("DROP TABLE IF EXISTS \"instructors\"");
            st.execute("DROP TABLE IF EXISTS \"programs\"");
            st.execute("CREATE TABLE \"programs\" (\"id\" BIGINT PRIMARY KEY, \"name\" VARCHAR(100) NOT NULL)");
            st.execute("CREATE TABLE \"instructors\" (\"id\" BIGINT PRIMARY KEY, \"name\" VARCHAR(100) NOT NULL)");
            st.execute("CREATE TABLE \"vaults\" (\"id\" BIGINT PRIMARY KEY, \"name\" VARCHAR(100) NOT NULL)");
            st.execute("CREATE TABLE \"lessons\" (\"id\" BIGINT PRIMARY KEY, \"programId\" BIGINT NOT NULL, \"instructorId\" BIGINT NULL, \"secretVaultId\" BIGINT NULL, \"name\" VARCHAR(100) NOT NULL, \"status\" VARCHAR(30) NOT NULL)");
            st.execute("CREATE TABLE \"customers\" (\"id\" BIGINT PRIMARY KEY, \"name\" VARCHAR(100) NOT NULL)");
            st.execute("CREATE TABLE \"auths\" (\"id\" BIGINT PRIMARY KEY, \"type\" VARCHAR(30) NOT NULL, \"customerId\" BIGINT NOT NULL, \"name\" VARCHAR(100) NOT NULL)");
            st.execute("CREATE VIEW \"auths_Coupon\" AS SELECT * FROM \"auths\" WHERE \"type\" = 'Coupon'");
            st.execute("CREATE VIEW \"auths_Permit\" AS SELECT * FROM \"auths\" WHERE \"type\" = 'Permit'");
            for (Map<String, Object> r : (List<Map<String, Object>>) seed.get("customers")) {
                try (PreparedStatement ps = c.prepareStatement("INSERT INTO \"customers\" (\"id\", \"name\") VALUES (?, ?)")) {
                    ps.setLong(1, ((Number) r.get("id")).longValue());
                    ps.setString(2, (String) r.get("name"));
                    ps.executeUpdate();
                }
            }
            for (Map<String, Object> r : (List<Map<String, Object>>) seed.get("auths")) {
                try (PreparedStatement ps = c.prepareStatement("INSERT INTO \"auths\" (\"id\", \"type\", \"customerId\", \"name\") VALUES (?, ?, ?, ?)")) {
                    ps.setLong(1, ((Number) r.get("id")).longValue());
                    ps.setString(2, (String) r.get("type"));
                    ps.setLong(3, ((Number) r.get("customerId")).longValue());
                    ps.setString(4, (String) r.get("name"));
                    ps.executeUpdate();
                }
            }
            for (Map<String, Object> r : (List<Map<String, Object>>) seed.get("programs")) {
                try (PreparedStatement ps = c.prepareStatement("INSERT INTO \"programs\" (\"id\", \"name\") VALUES (?, ?)")) {
                    ps.setLong(1, ((Number) r.get("id")).longValue());
                    ps.setString(2, (String) r.get("name"));
                    ps.executeUpdate();
                }
            }
            for (Map<String, Object> r : (List<Map<String, Object>>) seed.get("instructors")) {
                try (PreparedStatement ps = c.prepareStatement("INSERT INTO \"instructors\" (\"id\", \"name\") VALUES (?, ?)")) {
                    ps.setLong(1, ((Number) r.get("id")).longValue());
                    ps.setString(2, (String) r.get("name"));
                    ps.executeUpdate();
                }
            }
            for (Map<String, Object> r : (List<Map<String, Object>>) seed.get("vaults")) {
                try (PreparedStatement ps = c.prepareStatement("INSERT INTO \"vaults\" (\"id\", \"name\") VALUES (?, ?)")) {
                    ps.setLong(1, ((Number) r.get("id")).longValue());
                    ps.setString(2, (String) r.get("name"));
                    ps.executeUpdate();
                }
            }
            for (Map<String, Object> r : (List<Map<String, Object>>) seed.get("lessons")) {
                try (PreparedStatement ps = c.prepareStatement(
                        "INSERT INTO \"lessons\" (\"id\", \"programId\", \"instructorId\", \"secretVaultId\", \"name\", \"status\") VALUES (?, ?, ?, ?, ?, ?)")) {
                    ps.setLong(1, ((Number) r.get("id")).longValue());
                    ps.setLong(2, ((Number) r.get("programId")).longValue());
                    if (r.get("instructorId") == null) ps.setNull(3, Types.BIGINT); else ps.setLong(3, ((Number) r.get("instructorId")).longValue());
                    if (r.get("secretVaultId") == null) ps.setNull(4, Types.BIGINT); else ps.setLong(4, ((Number) r.get("secretVaultId")).longValue());
                    ps.setString(5, (String) r.get("name"));
                    ps.setString(6, (String) r.get("status"));
                    ps.executeUpdate();
                }
            }
        }
    }

    @AfterAll
    static void tearDown() throws Exception {
        if (host != null) host.close();
        if (validators != null) validators.close();
        if (classLoader != null) classLoader.close();
    }

    static Stream<Arguments> scenarios() {
        Path dir = ApiContractScenarioLoader.findCorpusRoot().resolve("request-key-filters").resolve("scenarios");
        return ApiContractScenarioLoader.loadScenarios(dir).stream().map(s -> Arguments.of(s.name(), s));
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("scenarios")
    void scenario(String name, ApiScenario scenario) {
        assertDoesNotThrow(() -> {
            for (ApiRequest req : scenario.requests()) {
                TomcatHost.Response res = host.exchange(
                    req.method(), req.path(), req.body() == null ? null : MAPPER.writeValueAsString(req.body()));
                Object parsed = TomcatHost.parseBody(MAPPER, res.body());
                ApiContractAssertions.assertResponse(scenario.name(), req, res.status(), parsed);
            }
            Proof.proveFile(Path.of(scenario.sourcePath()));
        });
    }
}
