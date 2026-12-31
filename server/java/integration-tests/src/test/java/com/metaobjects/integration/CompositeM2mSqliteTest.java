package com.metaobjects.integration;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.generator.Generator;
import com.metaobjects.generator.spring.SpringControllerGenerator;
import com.metaobjects.generator.spring.SpringDtoGenerator;
import com.metaobjects.generator.spring.SpringFilterAllowlistGenerator;
import com.metaobjects.generator.spring.SpringM2mSupport;
import com.metaobjects.generator.spring.SpringRepositoryGenerator;
import com.metaobjects.integration.api.TomcatHost;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.uri.URIHelper;
import com.metaobjects.manager.ObjectConnection;
import com.metaobjects.manager.db.M2MResolver;
import com.metaobjects.manager.db.ObjectManagerDB;
import com.metaobjects.manager.db.driver.SQLiteDriver;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.value.ValueObject;
import com.metaobjects.registry.ObjectClassRegistry;
import com.metaobjects.relationship.MetaRelationship;
import jakarta.validation.Validation;
import jakarta.validation.Validator;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import javax.sql.DataSource;
import javax.tools.DiagnosticCollector;
import javax.tools.JavaCompiler;
import javax.tools.JavaFileObject;
import javax.tools.ToolProvider;
import java.io.File;
import java.io.PrintWriter;
import java.lang.reflect.Method;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.logging.Logger;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import com.metaobjects.testsupport.Proof;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Shared composite-key M:N fixture ({@code fixtures/persistence-conformance/composite-m2m/})
 * driven through Java OMDB {@link M2MResolver} against a real SQLite database.
 */
final class CompositeM2mSqliteTest {

    private static final Runnable PROVEN = Proof.proveTogether("persistence-conformance/composite-m2m", 2);

    private static SqliteDatabase sqlite;
    private static MetaDataLoader loader;
    private static Path fixtureDir;

    @BeforeAll
    static void beforeAll() throws Exception {
        fixtureDir = locateFixture();
        loader = MetaDataLoader.fromUris("composite-m2m",
            List.of(fixtureDir.resolve("meta.json").toUri()));

        Map<String, Class<?>> classes = new HashMap<>();
        for (MetaObject mo : loader.getMetaObjects()) {
            classes.put(mo.getName(), ValueObject.class);
        }
        ObjectClassRegistry reg = new ObjectClassRegistry();
        reg.register(() -> classes);
        ObjectClassRegistry.setGlobal(reg);

        sqlite = new SqliteDatabase();
        try (Connection c = DriverManager.getConnection(sqlite.jdbcUrl()); Statement st = c.createStatement()) {
            for (String sql : Files.readString(fixtureDir.resolve("schema.sql")).split(";")) {
                if (!sql.trim().isEmpty()) st.execute(sql.trim());
            }
            for (String sql : Files.readString(fixtureDir.resolve("seed.sql")).split(";")) {
                if (!sql.trim().isEmpty()) st.execute(sql.trim());
            }
        }
    }

    @AfterAll
    static void afterAll() {
        if (sqlite != null) sqlite.close();
        ObjectClassRegistry.resetGlobal();
    }

    @Test
    void compositeM2mCasesReturnOnlyMatchingRows() throws Exception {
        ObjectManagerDB omdb = new ObjectManagerDB();
        omdb.setDriverClass(SQLiteDriver.class.getName());
        omdb.setDataSource(singleUrlDataSource());
        M2MResolver resolver = new M2MResolver(omdb);

        JsonNode expected = new ObjectMapper().readTree(fixtureDir.resolve("expected.json").toFile());
        try (ObjectConnection conn = omdb.getConnection()) {
            for (JsonNode c : expected.get("cases")) {
                String caseName = c.get("name").asText();
                MetaObject sourceMeta = findObject(c.get("entity").asText());
                MetaRelationship rel = sourceMeta.getRelationships().stream()
                    .filter(r -> r.getShortName().equals(c.get("relation").asText()))
                    .findFirst().orElseThrow();
                Object source = sourceMeta.newInstance();
                c.get("by").fields().forEachRemaining(e ->
                    sourceMeta.getMetaField(e.getKey()).setObject(source, e.getValue().asLong()));

                Collection<?> rows = resolver.resolve(conn, source, sourceMeta, rel, loader.getRoot());
                List<String> names = new ArrayList<>();
                for (Object row : rows) {
                    names.add(String.valueOf(((ValueObject) row).get("name")));
                }
                Collections.sort(names);

                List<String> want = new ArrayList<>();
                c.get("expectNames").forEach(n -> want.add(n.asText()));
                Collections.sort(want);

                assertEquals(want, names, "case " + caseName);
            }
        }
        PROVEN.run();
    }

    @Test
    void mismatchedCompositeArityGetsNoRelationInSpringM2mSupport() throws Exception {
        String model = """
            {"metadata.root":{"package":"acme","children":[
              {"object.entity":{"name":"Owner","children":[
                {"source.rdb":{"@table":"owners"}},
                {"field.long":{"name":"id"}},
                {"identity.primary":{"name":"pk","@fields":["id"]}},
                {"relationship.association":{"name":"items","@cardinality":"many","@objectRef":"Item","@through":"OwnerItem"}}
              ]}},
              {"object.entity":{"name":"Item","children":[
                {"source.rdb":{"@table":"items"}},
                {"field.long":{"name":"id"}},
                {"identity.primary":{"name":"pk","@fields":["id"]}}
              ]}},
              {"object.entity":{"name":"OwnerItem","children":[
                {"source.rdb":{"@table":"owner_items"}},
                {"field.long":{"name":"ownerId"}},
                {"field.long":{"name":"tenantId"}},
                {"field.long":{"name":"itemId"}},
                {"identity.primary":{"name":"pk","@fields":["ownerId","tenantId","itemId"]}},
                {"identity.reference":{"name":"owner","@fields":["ownerId"],"@references":"Owner"}},
                {"identity.reference":{"name":"item","@fields":["tenantId","itemId"],"@references":"Item"}}
              ]}}
            ]}}
            """;
        Path tmp = Files.createTempFile("mismatched-composite-", ".json");
        try {
            Files.writeString(tmp, model);
            MetaDataLoader l = MetaDataLoader.fromUris("mismatched", List.of(tmp.toUri()));
            MetaObject owner = l.getMetaObjects().stream()
                .filter(o -> "Owner".equals(o.getShortName())).findFirst().orElseThrow();
            assertTrue(SpringM2mSupport.resolve(owner, l).isEmpty());
        } finally {
            Files.deleteIfExists(tmp);
        }
    }

    @Test
    void generatedControllersOmitCompositeItemRoutesAndMatchFullKeysOnSqlite() throws Exception {
        Path genRoot = Files.createTempDirectory("mo-java-composite-http-");
        Path srcDir = genRoot.resolve("src");
        Path classesDir = genRoot.resolve("classes");
        Files.createDirectories(srcDir);
        Files.createDirectories(classesDir);

        try {
            Map<String, String> args = Map.of("outputDir", srcDir.toString());
            for (Generator g : List.of(
                    new SpringDtoGenerator(),
                    new SpringRepositoryGenerator(),
                    new SpringFilterAllowlistGenerator(),
                    new SpringControllerGenerator())) {
                g.setArgs(args);
                g.execute(loader);
            }

            Path pkgDir = srcDir.resolve("acme/composite");
            String studentCtrlSrc = Files.readString(pkgDir.resolve("StudentController.java"));
            String studentRepoSrc = Files.readString(pkgDir.resolve("StudentRepository.java"));
            String allocCtrlSrc = Files.readString(pkgDir.resolve("AllocationController.java"));
            String allocRepoSrc = Files.readString(pkgDir.resolve("AllocationRepository.java"));
            assertTrue(studentCtrlSrc.contains("composite primary key"),
                "expected omission comment in StudentController:\n" + studentCtrlSrc);
            assertFalse(studentCtrlSrc.contains("\"/{id}"),
                "StudentController must not mount /{id} routes:\n" + studentCtrlSrc);
            assertFalse(studentRepoSrc.contains("findById("),
                "StudentRepository must not declare single-id findById:\n" + studentRepoSrc);
            assertFalse(studentRepoSrc.contains("findCourses("),
                "StudentRepository must not declare single-id findCourses:\n" + studentRepoSrc);
            assertTrue(allocCtrlSrc.contains("composite primary key"),
                "expected omission comment in AllocationController:\n" + allocCtrlSrc);
            assertFalse(allocCtrlSrc.contains("\"/{id}"),
                "AllocationController must not mount /{id} routes:\n" + allocCtrlSrc);
            assertFalse(allocRepoSrc.contains("findById("),
                "AllocationRepository must not declare single-id findById:\n" + allocRepoSrc);
            assertFalse(allocRepoSrc.contains("findCourses("),
                "AllocationRepository must not declare single-id findCourses:\n" + allocRepoSrc);

            Files.writeString(pkgDir.resolve("SqliteCompositeControllers.java"), SQLITE_BRIDGE_SOURCE);
            compileJava(srcDir, classesDir);

            try (SqliteDatabase db = new SqliteDatabase()) {
                try (Connection c = DriverManager.getConnection(db.jdbcUrl()); Statement st = c.createStatement()) {
                    for (String sql : Files.readString(fixtureDir.resolve("schema.sql")).split(";")) {
                        if (!sql.trim().isEmpty()) st.execute(sql.trim());
                    }
                    for (String sql : Files.readString(fixtureDir.resolve("seed.sql")).split(";")) {
                        if (!sql.trim().isEmpty()) st.execute(sql.trim());
                    }
                }
                ObjectMapper mapper = new ObjectMapper();
                Validator validator = Validation.buildDefaultValidatorFactory().getValidator();
                try (URLClassLoader cl = new URLClassLoader(new URL[]{classesDir.toUri().toURL()}, getClass().getClassLoader())) {
                    Class<?> bridge = cl.loadClass("acme.composite.SqliteCompositeControllers");
                    Method factory = bridge.getMethod("controllers", String.class, MetaDataLoader.class, ObjectMapper.class, Validator.class);
                    Object[] controllers = (Object[]) factory.invoke(null, db.jdbcUrl(), loader, mapper, validator);

                    try (TomcatHost host = TomcatHost.start(mapper, controllers)) {
                        // Collection GET still serves all rows (including two tenants sharing id=10).
                        TomcatHost.Response list = host.exchange("GET", "/api/students", null);
                        assertEquals(200, list.status(), list.body());
                        JsonNode rows = mapper.readTree(list.body());
                        assertEquals(3, rows.size(), list.body());

                        // POST create still works for a composite-PK entity.
                        TomcatHost.Response created = host.exchange(
                            "POST", "/api/students", "{\"tenantId\":2,\"id\":11,\"name\":\"Dan\"}");
                        assertEquals(201, created.status(), created.body());
                        assertEquals("Dan", mapper.readTree(created.body()).get("name").asText());

                        // Every single-id address and single-id related read on composite-PK entities answers 404.
                        for (String[] req : new String[][]{
                            {"GET", "/api/students/10", null},
                            {"PATCH", "/api/students/10", "{\"name\":\"Nope\"}"},
                            {"PUT", "/api/students/10", "{\"name\":\"Nope\"}"},
                            {"DELETE", "/api/students/10", null},
                            {"GET", "/api/students/10/courses", null},
                            {"GET", "/api/students/10/mentors", null},
                            {"GET", "/api/persons/1/friends", null},
                            {"GET", "/api/allocations/1", null},
                            {"PATCH", "/api/allocations/1", "{\"name\":\"Nope\"}"},
                            {"PUT", "/api/allocations/1", "{\"name\":\"Nope\"}"},
                            {"DELETE", "/api/allocations/1", null},
                            {"GET", "/api/allocations/1/courses", null},
                        }) {
                            TomcatHost.Response r = host.exchange(req[0], req[1], req[2]);
                            assertEquals(404, r.status(), req[0] + " " + req[1] + " body=" + r.body());
                        }

                        // Rows sharing id=10 across tenants remain untouched in SQLite.
                        TomcatHost.Response after = host.exchange("GET", "/api/students", null);
                        assertEquals(200, after.status());
                        assertEquals(4, mapper.readTree(after.body()).size());

                        // Three-part key entity (Allocation): list + create stay, and rows differing only in part 3 stay distinct.
                        TomcatHost.Response allocList = host.exchange("GET", "/api/allocations", null);
                        assertEquals(200, allocList.status(), allocList.body());
                        assertEquals(List.of("East", "North", "South"), extractNames(mapper.readTree(allocList.body())));

                        TomcatHost.Response allocCreated = host.exchange(
                            "POST", "/api/allocations", "{\"tenantId\":1,\"regionId\":10,\"id\":300,\"name\":\"West\"}");
                        assertEquals(201, allocCreated.status(), allocCreated.body());
                        assertEquals("West", mapper.readTree(allocCreated.body()).get("name").asText());

                        // Single-key sources crossing two-part and three-part links match every column on real SQLite.
                        TomcatHost.Response catCourses = host.exchange("GET", "/api/catalogs/7/courses", null);
                        assertEquals(200, catCourses.status(), catCourses.body());
                        assertEquals(List.of("Biology"), extractNames(mapper.readTree(catCourses.body())));

                        TomcatHost.Response catAllocs = host.exchange("GET", "/api/catalogs/7/allocations", null);
                        assertEquals(200, catAllocs.status(), catAllocs.body());
                        assertEquals(List.of("South"), extractNames(mapper.readTree(catAllocs.body())));

                        TomcatHost.Response joAllies = host.exchange("GET", "/api/members/2/allies", null);
                        assertEquals(200, joAllies.status(), joAllies.body());
                        assertEquals(List.of("Ida"), extractNames(mapper.readTree(joAllies.body())));

                        TomcatHost.Response kimAllies = host.exchange("GET", "/api/members/3/allies", null);
                        assertEquals(200, kimAllies.status(), kimAllies.body());
                        assertEquals(List.of(), extractNames(mapper.readTree(kimAllies.body())));

                        // OMDB find/update/delete by all 3 key columns touches only (1, 10, 200), leaving (1, 10, 100) untouched.
                        ObjectManagerDB omdb = new ObjectManagerDB();
                        omdb.setDriverClass(SQLiteDriver.class.getName());
                        omdb.setDataSource(new DataSource() {
                            @Override public Connection getConnection() throws SQLException { return DriverManager.getConnection(db.jdbcUrl()); }
                            @Override public Connection getConnection(String u, String p) throws SQLException { return DriverManager.getConnection(db.jdbcUrl()); }
                            @Override public PrintWriter getLogWriter() { return null; }
                            @Override public void setLogWriter(PrintWriter out) {}
                            @Override public void setLoginTimeout(int seconds) {}
                            @Override public int getLoginTimeout() { return 0; }
                            @Override public Logger getParentLogger() { return Logger.getGlobal(); }
                            @Override public <T> T unwrap(Class<T> iface) throws SQLException { throw new SQLException(); }
                            @Override public boolean isWrapperFor(Class<?> iface) { return false; }
                        });
                        MetaObject allocMeta = findObject("Allocation");
                        try (ObjectConnection oconn = omdb.getConnection()) {
                            Object south = allocMeta.newInstance();
                            allocMeta.getMetaField("tenantId").setObject(south, 1L);
                            allocMeta.getMetaField("regionId").setObject(south, 10L);
                            allocMeta.getMetaField("id").setObject(south, 200L);
                            omdb.loadObject(oconn, south);
                            assertEquals("South", allocMeta.getMetaField("name").getString(south));
                            allocMeta.getMetaField("name").setObject(south, "South-Updated");
                            omdb.updateObject(oconn, south);

                            Object north = allocMeta.newInstance();
                            allocMeta.getMetaField("tenantId").setObject(north, 1L);
                            allocMeta.getMetaField("regionId").setObject(north, 10L);
                            allocMeta.getMetaField("id").setObject(north, 100L);
                            omdb.loadObject(oconn, north);
                            assertEquals("North", allocMeta.getMetaField("name").getString(north));

                            omdb.deleteObject(oconn, south);
                            Collection<?> remaining = omdb.getObjects(oconn, allocMeta);
                            List<String> remNames = new ArrayList<>();
                            for (Object row : remaining) remNames.add(allocMeta.getMetaField("name").getString(row));
                            Collections.sort(remNames);
                            assertEquals(List.of("East", "North", "West"), remNames);
                        }
                    }
                }
            }
        } finally {
            deleteTree(genRoot);
        }
        PROVEN.run();
    }

    private static List<String> extractNames(JsonNode arr) {
        List<String> out = new ArrayList<>();
        arr.forEach(n -> out.add(n.get("name").asText()));
        Collections.sort(out);
        return out;
    }

    private static void compileJava(Path srcDir, Path classesDir) throws Exception {
        List<File> sources;
        try (Stream<Path> s = Files.walk(srcDir)) {
            sources = s.filter(p -> p.toString().endsWith(".java")).map(Path::toFile).collect(Collectors.toList());
        }
        JavaCompiler javac = ToolProvider.getSystemJavaCompiler();
        DiagnosticCollector<JavaFileObject> diags = new DiagnosticCollector<>();
        var fm = javac.getStandardFileManager(diags, null, StandardCharsets.UTF_8);
        List<String> opts = List.of("-classpath", System.getProperty("java.class.path"), "-d", classesDir.toString(), "-parameters");
        if (!javac.getTask(null, fm, diags, opts, null, fm.getJavaFileObjectsFromFiles(sources)).call()) {
            StringBuilder sb = new StringBuilder("generated composite sources failed to compile:\n");
            for (var d : diags.getDiagnostics()) {
                sb.append("  ").append(d.getKind()).append(": ").append(d.getMessage(null));
                if (d.getSource() != null) sb.append(" at ").append(d.getSource().getName()).append(':').append(d.getLineNumber());
                sb.append('\n');
            }
            throw new IllegalStateException(sb.toString());
        }
    }

    private static void deleteTree(Path root) {
        try (Stream<Path> s = Files.walk(root)) {
            s.sorted(java.util.Comparator.reverseOrder()).forEach(p -> {
                try { Files.deleteIfExists(p); } catch (Exception ignored) {}
            });
        } catch (Exception ignored) {}
    }

    private static final String SQLITE_BRIDGE_SOURCE = """
        package acme.composite;

        import com.fasterxml.jackson.databind.ObjectMapper;
        import com.metaobjects.generator.spring.runtime.FilterPredicate;
        import com.metaobjects.loader.MetaDataLoader;
        import com.metaobjects.manager.ObjectConnection;
        import com.metaobjects.manager.db.M2MResolver;
        import com.metaobjects.manager.db.ObjectManagerDB;
        import com.metaobjects.manager.db.driver.SQLiteDriver;
        import com.metaobjects.object.MetaObject;
        import com.metaobjects.object.value.ValueObject;
        import com.metaobjects.relationship.MetaRelationship;
        import jakarta.validation.Validator;

        import javax.sql.DataSource;
        import java.io.PrintWriter;
        import java.sql.Connection;
        import java.sql.DriverManager;
        import java.sql.PreparedStatement;
        import java.sql.ResultSet;
        import java.sql.SQLException;
        import java.util.ArrayList;
        import java.util.Collection;
        import java.util.List;
        import java.util.Optional;
        import java.util.logging.Logger;

        public final class SqliteCompositeControllers {

            public static Object[] controllers(String jdbcUrl, MetaDataLoader loader, ObjectMapper mapper, Validator validator) throws Exception {
                ObjectManagerDB omdb = new ObjectManagerDB();
                omdb.setDriverClass(SQLiteDriver.class.getName());
                omdb.setDataSource(dataSource(jdbcUrl));
                M2MResolver resolver = new M2MResolver(omdb);

                StudentRepository studentRepo = new StudentRepository() {
                    @Override public List<StudentDto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) {
                        List<StudentDto> out = new ArrayList<>();
                        try (Connection c = DriverManager.getConnection(jdbcUrl);
                             PreparedStatement ps = c.prepareStatement("SELECT tenant_id, id, name FROM students ORDER BY tenant_id, id LIMIT ? OFFSET ?")) {
                            ps.setInt(1, limit);
                            ps.setInt(2, offset);
                            try (ResultSet rs = ps.executeQuery()) {
                                while (rs.next()) out.add(new StudentDto(rs.getLong(1), rs.getLong(2), rs.getString(3)));
                            }
                        } catch (SQLException e) { throw new RuntimeException(e); }
                        return out;
                    }
                    @Override public long count(List<FilterPredicate> filters) { return list(1000, 0, null, filters).size(); }
                    @Override public StudentDto create(StudentDto dto) {
                        try (Connection c = DriverManager.getConnection(jdbcUrl);
                             PreparedStatement ps = c.prepareStatement("INSERT INTO students (tenant_id, id, name) VALUES (?, ?, ?)")) {
                            ps.setLong(1, dto.tenantId());
                            ps.setLong(2, dto.id());
                            ps.setString(3, dto.name());
                            ps.executeUpdate();
                        } catch (SQLException e) { throw new RuntimeException(e); }
                        return dto;
                    }
                };

                PersonRepository personRepo = new PersonRepository() {
                    @Override public List<PersonDto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) { return List.of(); }
                    @Override public long count(List<FilterPredicate> filters) { return 0; }
                    @Override public PersonDto create(PersonDto dto) { return dto; }
                };

                CatalogRepository catalogRepo = new CatalogRepository() {
                    @Override public List<CatalogDto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) { return List.of(); }
                    @Override public long count(List<FilterPredicate> filters) { return 0; }
                    @Override public Optional<CatalogDto> findById(Long id) { return Optional.empty(); }
                    @Override public CatalogDto create(CatalogDto dto) { return dto; }
                    @Override public Optional<CatalogDto> update(Long id, CatalogDto dto) { return Optional.empty(); }
                    @Override public Optional<CatalogDto> patch(Long id, CatalogPatch patch) { return Optional.empty(); }
                    @Override public boolean delete(Long id) { return false; }
                    @Override public List<CourseDto> findCourses(Long sourceId, int limit, int offset) {
                        List<CourseDto> out = new ArrayList<>();
                        for (ValueObject row : resolveM2m(omdb, resolver, loader, "Catalog", "courses", java.util.Map.of("id", sourceId))) {
                            out.add(new CourseDto(((Number) row.get("tenantId")).longValue(), ((Number) row.get("id")).longValue(), String.valueOf(row.get("name"))));
                        }
                        return out;
                    }
                    @Override public List<AllocationDto> findAllocations(Long sourceId, int limit, int offset) {
                        List<AllocationDto> out = new ArrayList<>();
                        for (ValueObject row : resolveM2m(omdb, resolver, loader, "Catalog", "allocations", java.util.Map.of("id", sourceId))) {
                            out.add(new AllocationDto(
                                ((Number) row.get("tenantId")).longValue(),
                                ((Number) row.get("regionId")).longValue(),
                                ((Number) row.get("id")).longValue(),
                                String.valueOf(row.get("name"))));
                        }
                        return out;
                    }
                };

                AllocationRepository allocationRepo = new AllocationRepository() {
                    @Override public List<AllocationDto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) {
                        List<AllocationDto> out = new ArrayList<>();
                        try (Connection c = DriverManager.getConnection(jdbcUrl);
                             PreparedStatement ps = c.prepareStatement("SELECT tenant_id, region_id, id, name FROM allocations ORDER BY tenant_id, region_id, id LIMIT ? OFFSET ?")) {
                            ps.setInt(1, limit);
                            ps.setInt(2, offset);
                            try (ResultSet rs = ps.executeQuery()) {
                                while (rs.next()) out.add(new AllocationDto(rs.getLong(1), rs.getLong(2), rs.getLong(3), rs.getString(4)));
                            }
                        } catch (SQLException e) { throw new RuntimeException(e); }
                        return out;
                    }
                    @Override public long count(List<FilterPredicate> filters) { return list(1000, 0, null, filters).size(); }
                    @Override public AllocationDto create(AllocationDto dto) {
                        try (Connection c = DriverManager.getConnection(jdbcUrl);
                             PreparedStatement ps = c.prepareStatement("INSERT INTO allocations (tenant_id, region_id, id, name) VALUES (?, ?, ?, ?)")) {
                            ps.setLong(1, dto.tenantId());
                            ps.setLong(2, dto.regionId());
                            ps.setLong(3, dto.id());
                            ps.setString(4, dto.name());
                            ps.executeUpdate();
                        } catch (SQLException e) { throw new RuntimeException(e); }
                        return dto;
                    }
                };

                MemberRepository memberRepo = new MemberRepository() {
                    @Override public List<MemberDto> list(int limit, int offset, SortClause sort, List<FilterPredicate> filters) { return List.of(); }
                    @Override public long count(List<FilterPredicate> filters) { return 0; }
                    @Override public Optional<MemberDto> findById(Long id) {
                        try (Connection c = DriverManager.getConnection(jdbcUrl);
                             PreparedStatement ps = c.prepareStatement("SELECT id, tenant_id, name FROM members WHERE id = ?")) {
                            ps.setLong(1, id);
                            try (ResultSet rs = ps.executeQuery()) {
                                if (rs.next()) return Optional.of(new MemberDto(rs.getLong(1), rs.getLong(2), rs.getString(3)));
                            }
                        } catch (SQLException e) { throw new RuntimeException(e); }
                        return Optional.empty();
                    }
                    @Override public MemberDto create(MemberDto dto) { return dto; }
                    @Override public Optional<MemberDto> update(Long id, MemberDto dto) { return Optional.empty(); }
                    @Override public Optional<MemberDto> patch(Long id, MemberPatch patch) { return Optional.empty(); }
                    @Override public boolean delete(Long id) { return false; }
                    @Override public List<MemberDto> findAllies(Long sourceId, int limit, int offset) {
                        Optional<MemberDto> src = findById(sourceId);
                        if (src.isEmpty()) return List.of();
                        List<MemberDto> out = new ArrayList<>();
                        for (ValueObject row : resolveM2m(omdb, resolver, loader, "Member", "allies",
                                java.util.Map.of("id", src.get().id(), "tenantId", src.get().tenantId()))) {
                            out.add(new MemberDto(((Number) row.get("id")).longValue(), ((Number) row.get("tenantId")).longValue(), String.valueOf(row.get("name"))));
                        }
                        return out;
                    }
                };

                return new Object[] {
                    new StudentController(studentRepo, mapper, validator),
                    new PersonController(personRepo, mapper, validator),
                    new AllocationController(allocationRepo, mapper, validator),
                    new CatalogController(catalogRepo, mapper, validator),
                    new MemberController(memberRepo, mapper, validator),
                };
            }

            private static List<ValueObject> resolveM2m(
                    ObjectManagerDB omdb, M2MResolver resolver, MetaDataLoader loader,
                    String entityName, String relName, java.util.Map<String, Object> fields) {
                MetaObject meta = loader.getMetaObjects().stream()
                    .filter(o -> entityName.equals(o.getShortName())).findFirst().orElseThrow();
                MetaRelationship rel = meta.getRelationships().stream()
                    .filter(r -> relName.equals(r.getShortName())).findFirst().orElseThrow();
                Object source = meta.newInstance();
                fields.forEach((k, v) -> meta.getMetaField(k).setObject(source, v));
                try (ObjectConnection conn = omdb.getConnection()) {
                    Collection<?> rows = resolver.resolve(conn, source, meta, rel, loader.getRoot());
                    List<ValueObject> out = new ArrayList<>();
                    for (Object row : rows) out.add((ValueObject) row);
                    return out;
                } catch (Exception e) {
                    throw new RuntimeException(e);
                }
            }

            private static DataSource dataSource(String jdbcUrl) {
                return new DataSource() {
                    @Override public Connection getConnection() throws SQLException { return DriverManager.getConnection(jdbcUrl); }
                    @Override public Connection getConnection(String u, String p) throws SQLException { return DriverManager.getConnection(jdbcUrl); }
                    @Override public PrintWriter getLogWriter() { return null; }
                    @Override public void setLogWriter(PrintWriter out) {}
                    @Override public void setLoginTimeout(int seconds) {}
                    @Override public int getLoginTimeout() { return 0; }
                    @Override public Logger getParentLogger() { return Logger.getGlobal(); }
                    @Override public <T> T unwrap(Class<T> iface) throws SQLException { throw new SQLException(); }
                    @Override public boolean isWrapperFor(Class<?> iface) { return false; }
                };
            }
        }
        """;

    private static MetaObject findObject(String shortName) {
        return loader.getMetaObjects().stream()
            .filter(o -> shortName.equals(o.getShortName()))
            .findFirst().orElseThrow();
    }

    private static Path locateFixture() {
        Path cur = Path.of("").toAbsolutePath();
        while (cur != null) {
            Path cand = cur.resolve("fixtures/persistence-conformance/composite-m2m");
            if (Files.isDirectory(cand)) return cand;
            cur = cur.getParent();
        }
        throw new IllegalStateException("Cannot locate fixtures/persistence-conformance/composite-m2m");
    }

    private static DataSource singleUrlDataSource() {
        return new DataSource() {
            @Override public Connection getConnection() throws SQLException { return DriverManager.getConnection(sqlite.jdbcUrl()); }
            @Override public Connection getConnection(String u, String p) throws SQLException { return DriverManager.getConnection(sqlite.jdbcUrl()); }
            @Override public PrintWriter getLogWriter() { return null; }
            @Override public void setLogWriter(PrintWriter out) {}
            @Override public void setLoginTimeout(int seconds) {}
            @Override public int getLoginTimeout() { return 0; }
            @Override public Logger getParentLogger() { return Logger.getGlobal(); }
            @Override public <T> T unwrap(Class<T> iface) throws SQLException { throw new SQLException(); }
            @Override public boolean isWrapperFor(Class<?> iface) { return false; }
        };
    }
}
