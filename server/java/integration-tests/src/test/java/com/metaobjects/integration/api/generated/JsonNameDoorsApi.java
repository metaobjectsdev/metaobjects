package com.metaobjects.integration.api.generated;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.metaobjects.config.ApiSettings;
import com.metaobjects.config.SourceResolver;
import com.metaobjects.config.WireFormat;
import com.metaobjects.field.MetaField;
import com.metaobjects.generator.Generator;
import com.metaobjects.generator.GeneratorRegistry;
import com.metaobjects.generator.RunAware;
import com.metaobjects.generator.spring.runtime.ListQuery;
import com.metaobjects.generator.spring.runtime.ListQuerySql;
import com.metaobjects.generator.util.SecurityTestsWalk;
import com.metaobjects.integration.SqliteDatabase;
import com.metaobjects.integration.api.TomcatHost;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.uri.URIHelper;
import com.metaobjects.manager.ObjectConnection;
import com.metaobjects.manager.QueryOptions;
import com.metaobjects.manager.db.ObjectManagerDB;
import com.metaobjects.manager.db.driver.SQLiteDriver;
import com.metaobjects.manager.exp.Expression;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.value.ValueObject;
import com.metaobjects.registry.ObjectClassRegistry;
import com.metaobjects.util.MetaDataUtil;
import jakarta.validation.Validation;
import jakarta.validation.Validator;
import org.springframework.core.annotation.AnnotatedElementUtils;
import org.springframework.http.server.PathContainer;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.util.pattern.PathPattern;
import org.springframework.web.util.pattern.PathPatternParser;

import javax.tools.DiagnosticCollector;
import javax.tools.JavaCompiler;
import javax.tools.JavaFileObject;
import javax.tools.ToolProvider;
import java.io.File;
import java.lang.reflect.Constructor;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.ParameterizedType;
import java.lang.reflect.Proxy;
import java.lang.reflect.RecordComponent;
import java.lang.reflect.Type;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * The generated Java code of the doors model, hosted over HTTP and a SQLite file. The hand-written
 * part, the repositories and the operation bodies, knows the model's names and the columns only:
 * a JSON name that reaches it finds no column, and a value handed over under a wrong name is
 * missing from the stored row.
 */
final class JsonNameDoorsApi implements AutoCloseable {

    static final Path DOORS = Path.of(System.getProperty("user.dir"))
        .resolve("../../../fixtures/json-name-conformance/doors").normalize();

    /** Every generator whose output takes part in a door; the pages and the tests are run by their own case. */
    private static final List<String> GENERATORS = List.of(
        "value-object", "dto", "filter-allowlist", "repository", "routes", "names", "rules-names", "service",
        "service-routes", "report-export", "extractor", "output-parser", "output-prompt", "render-helper");

    private static final String PKG = "acme.doors";
    /** The concrete entities in the order of their tables; the members of one hierarchy share one. */
    private static final Map<String, String> TABLES = new LinkedHashMap<>();
    static {
        TABLES.put("Item", "items");
        TABLES.put("Stamp", "stamps");
        for (String member : List.of("Asset", "Bridge", "Tunnel", "Road")) TABLES.put(member, "assets");
        TABLES.put("Site", "sites");
        TABLES.put("SiteAsset", "site_assets");
    }
    private static final Map<String, String> VIEWS = Map.of("ItemView", "v_item_views", "ItemTotals", "v_item_totals");

    /** One mapped route, such as {@code GET /api/items/{id}}. */
    record Route(String method, String path) {
        @Override
        public String toString() {
            return method + " " + path;
        }
    }

    private final ObjectMapper mapper = new ObjectMapper();
    private final ObjectMapper webMapper = new ObjectMapper().findAndRegisterModules();
    private final Validator validator = Validation.buildDefaultValidatorFactory().getValidator();
    private final JsonNode corpus;
    private final MetaDataLoader loader;
    private final URLClassLoader classes;
    private final List<Class<?>> generated = new ArrayList<>();
    private final SqliteDatabase sqlite = new SqliteDatabase();
    private final ObjectManagerDB omdb = new ObjectManagerDB();
    private final TomcatHost host;
    private final Set<Route> routes = new LinkedHashSet<>();

    /** What each operation body was given, by model name. */
    final Map<String, JsonNode> received = new HashMap<>();
    /** The routes a request reached. */
    final Set<Route> called = new LinkedHashSet<>();

    JsonNameDoorsApi(Path dir, JsonNode corpus, String unknownFields) throws Exception {
        this.corpus = corpus;
        this.loader = load(unknownFields);

        Path src = Files.createDirectories(dir.resolve("src"));
        Path out = Files.createDirectories(dir.resolve("classes"));
        List<Generator> run = new ArrayList<>();
        for (String name : GENERATORS) run.add(generator(name, src));
        for (Generator generator : run) {
            if (generator instanceof RunAware aware) aware.setRun(run);
            generator.execute(loader);
        }
        compile(src, out);
        this.classes = new URLClassLoader(new URL[]{out.toUri().toURL()}, getClass().getClassLoader());
        try (Stream<Path> files = Files.walk(out)) {
            for (Path file : files.filter(p -> p.toString().endsWith(".class")).sorted().toList()) {
                String name = out.relativize(file).toString().replace(File.separatorChar, '.').replaceAll("\\.class$", "");
                generated.add(classes.loadClass(name));
            }
        }

        createTables();
        ObjectClassRegistry registry = new ObjectClassRegistry();
        registry.register(() -> TABLES.keySet().stream().collect(Collectors.toMap(n -> "acme::doors::" + n, n -> ValueObject.class)));
        ObjectClassRegistry.setGlobal(registry);
        omdb.setDatabaseDriver(new SQLiteDriver());
        var source = new org.sqlite.SQLiteDataSource();
        source.setUrl(sqlite.jdbcUrl());
        omdb.setDataSource(source);
        omdb.init();

        List<Object> controllers = new ArrayList<>();
        for (Class<?> type : generated) {
            if (!type.isAnnotationPresent(RestController.class)) continue;
            controllers.add(construct(type));
            String prefix = type.getAnnotation(RequestMapping.class).value()[0];
            for (Method method : type.getMethods()) {
                RequestMapping mapping = AnnotatedElementUtils.findMergedAnnotation(method, RequestMapping.class);
                if (mapping == null) continue;
                for (RequestMethod verb : mapping.method()) {
                    for (String path : mapping.path().length == 0 ? new String[]{""} : mapping.path()) {
                        routes.add(new Route(verb.name(), prefix + path));
                    }
                }
            }
        }
        this.host = TomcatHost.start(webMapper, controllers.toArray());
    }

    private static MetaDataLoader load(String unknownFields) {
        MetaDataLoader loader = MetaDataLoader.fromUris("doors",
            List.of(URIHelper.toURI("model:file:" + DOORS.resolve("meta.json"))));
        if (!loader.getErrors().isEmpty()) throw new IllegalStateException(loader.getErrors().toString());
        loader.getRoot().setWireFormat(new WireFormat(WireFormat.Decimals.STRING, WireFormat.NullMembers.OMIT,
            WireFormat.DEFAULT.durations()));
        loader.getRoot().setApiSettings(new ApiSettings(null,
            ApiSettings.UnknownFields.valueOf(unknownFields.toUpperCase(Locale.ROOT))));
        loader.getRoot().setPhysicalNaming(SourceResolver.resolvePhysicalNaming(DOORS));
        return loader;
    }

    private Generator generator(String name, Path outDir) throws Exception {
        Generator generator = (Generator) Class.forName(GeneratorRegistry.get(name).classname())
            .getDeclaredConstructor().newInstance();
        generator.setArgs(new HashMap<>(Map.of(
            "outputDir", outDir.toString(), "templateRoot", DOORS.resolve("templates").toString(), "apiPrefix", "/api")));
        // An extractor returns the class named like its object, which only a value object has here.
        if (name.equals("extractor")) generator.setFilters(List.of("acme::doors::Reply"));
        return generator;
    }

    private static void compile(Path src, Path out) throws Exception {
        List<File> sources;
        try (Stream<Path> files = Files.walk(src)) {
            sources = files.filter(p -> p.toString().endsWith(".java")).map(Path::toFile).toList();
        }
        JavaCompiler javac = ToolProvider.getSystemJavaCompiler();
        DiagnosticCollector<JavaFileObject> problems = new DiagnosticCollector<>();
        try (var files = javac.getStandardFileManager(problems, null, StandardCharsets.UTF_8)) {
            List<String> options = List.of("-classpath", System.getProperty("java.class.path"), "-d", out.toString(), "-parameters");
            if (!javac.getTask(null, files, problems, options, null, files.getJavaFileObjectsFromFiles(sources)).call()) {
                throw new IllegalStateException("the generated code does not compile:\n" + problems.getDiagnostics().stream()
                    .map(Object::toString).collect(Collectors.joining("\n")));
            }
        }
    }

    private Class<?> type(String simpleName) {
        return generated.stream().filter(t -> t.getSimpleName().equals(simpleName)).findFirst()
            .orElseThrow(() -> new IllegalStateException("not generated: " + simpleName));
    }

    /** Construct a generated class, its parts filled in by type. */
    private Object construct(Class<?> type) throws Exception {
        Constructor<?> constructor = type.getConstructors()[0];
        Object[] args = new Object[constructor.getParameterCount()];
        for (int i = 0; i < args.length; i++) args[i] = part(constructor.getParameterTypes()[i]);
        return constructor.newInstance(args);
    }

    private Object part(Class<?> type) throws Exception {
        if (type == ObjectMapper.class) return webMapper;
        if (type == Validator.class) return validator;
        if (!type.isInterface()) return construct(type);
        String name = type.getSimpleName();
        if (name.endsWith("Repository")) {
            Repository repository = new Repository(name.substring(0, name.length() - "Repository".length()));
            return proxy(type, repository::call);
        }
        if (name.endsWith("Bodies")) return proxy(type, this::operationBody);
        if (name.equals("Actors")) return proxy(type, (method, args) -> null);
        throw new IllegalStateException("no part for " + type);
    }

    private interface Call {
        Object of(Method method, Object[] args) throws Exception;
    }

    private static Object proxy(Class<?> type, Call call) {
        return Proxy.newProxyInstance(type.getClassLoader(), new Class<?>[]{type},
            (self, method, args) -> call.of(method, args == null ? new Object[0] : args));
    }

    /** Each operation answers the members of its input. */
    private Object operationBody(Method method, Object[] args) throws Exception {
        Map<String, Object> input = valuesOf(args[0]);
        received.put(method.getName(), withoutNulls(input));
        return record(method.getReturnType(), input);
    }

    // ---- what a case asks for ------------------------------------------------------------------

    TomcatHost.Response send(String method, String path, JsonNode body) throws Exception {
        PathContainer bare = PathContainer.parsePath(path.split("\\?")[0]);
        routes.stream().filter(r -> r.method().equals(method) && pattern(r).matches(bare))
            .min((a, b) -> pattern(a).compareTo(pattern(b))).ifPresent(called::add);
        return host.exchange(method, path, body == null ? null : mapper.writeValueAsString(body));
    }

    private static PathPattern pattern(Route route) {
        return PathPatternParser.defaultInstance.parse(route.path());
    }

    Set<Route> routes() {
        return routes;
    }

    /** What each generated reader of a reply makes of {@code text}: one for an XML reply, two for a JSON reply. */
    List<JsonNode> parse(String template, String text) throws Exception {
        Class<?> parser = type(template + "Parser");
        for (Method method : parser.getMethods()) {
            if (!method.getName().equals("parse")) continue;
            return List.of(withoutNulls(plain(method.invoke(null, text))), extracted(type("ReplyExtractor"), text));
        }
        return List.of(extracted(parser, text));
    }

    private JsonNode extracted(Class<?> reader, String text) throws Exception {
        var result = (com.metaobjects.render.extract.ExtractionResult<?>)
            reader.getMethod("extractLenient", MetaDataLoader.class, String.class).invoke(null, loader, text);
        return withoutNulls(plain(result.data()));
    }

    String promptFormat(String template) throws Exception {
        return (String) type(template + "ResponseFormat").getMethod("renderFormat").invoke(null);
    }

    String render(String template, JsonNode payload) throws Exception {
        for (Method method : type(template + "RenderHelper").getMethods()) {
            if (!method.getName().equals("render")) continue;
            Object value = record(method.getParameterTypes()[0], members(payload));
            return (String) method.invoke(null, value, new com.metaobjects.render.FilesystemProvider(DOORS.resolve("templates")));
        }
        throw new IllegalStateException("no render method for " + template);
    }

    List<String> apiPageLines(Path out, String object) throws Exception {
        generator("api-docs", Files.createDirectories(out)).execute(loader);
        List<String> lines = new ArrayList<>();
        try (Stream<Path> files = Files.walk(out)) {
            for (Path file : files.filter(Files::isRegularFile).toList()) {
                String stem = file.getFileName().toString().replaceAll("\\.[^.]+$", "");
                if (stem.equalsIgnoreCase(object)) lines.addAll(Files.readAllLines(file));
            }
        }
        return lines;
    }

    List<String> securityTestCreateBodyKeys(String object) throws Exception {
        for (var route : SecurityTestsWalk.planOf(loader, SecurityTestsWalk.PlanOptions.defaults()).routes()) {
            if (!route.method().equals("POST") || !object.equals(route.entityName())) continue;
            List<String> keys = new ArrayList<>();
            mapper.readTree(route.sampleBodyJson()).fieldNames().forEachRemaining(keys::add);
            return keys;
        }
        throw new IllegalStateException("no create route for " + object);
    }

    @Override
    public void close() throws Exception {
        host.close();
        ObjectClassRegistry.resetGlobal();
        classes.close();
        sqlite.close();
    }

    // ---- the database, written and read by the model's names -----------------------------------

    private Connection open() throws SQLException {
        return DriverManager.getConnection(sqlite.jdbcUrl());
    }

    private MetaObject object(String name) {
        return loader.getMetaObjectByName("acme::doors::" + name);
    }

    private static String column(String field) {
        return field.replaceAll("([A-Z])", "_$1").toLowerCase(Locale.ROOT);
    }

    /** The field names of {@code name}'s table or view, each with its column. */
    private Map<String, String> columns(String name) {
        Map<String, String> columns = new LinkedHashMap<>();
        if (name.equals("ItemTotals")) return new LinkedHashMap<>(Map.of("a", "a", "items", "items"));
        for (String member : TABLES.containsKey(name) ? TABLES.keySet() : Set.of(name)) {
            if (!Objects.equals(TABLES.get(member), TABLES.get(name))) continue;
            for (MetaField<?> field : object(member).getMetaFields()) columns.put(field.getName(), column(field.getName()));
        }
        return columns;
    }

    private void createTables() throws SQLException {
        try (Connection c = open(); var statement = c.createStatement()) {
            for (String table : new LinkedHashSet<>(TABLES.values())) {
                Map<String, String> types = new LinkedHashMap<>();
                TABLES.forEach((name, of) -> {
                    if (!of.equals(table)) return;
                    for (MetaField<?> field : object(name).getMetaFields()) {
                        boolean number = Set.of("long", "int").contains(field.getSubType());
                        types.put(column(field.getName()), number ? "INTEGER" : "TEXT");
                    }
                });
                types.put("id", "INTEGER PRIMARY KEY AUTOINCREMENT");
                statement.execute("CREATE TABLE " + table + " (" + types.entrySet().stream()
                    .map(e -> '"' + e.getKey() + "\" " + e.getValue()).collect(Collectors.joining(", ")) + ")");
            }
            for (var view : corpus.get("views").properties()) {
                statement.execute("CREATE VIEW " + view.getKey() + " AS " + view.getValue().asText());
            }
        }
    }

    /** The seed rows, and nothing else. */
    void reset() throws SQLException {
        received.clear();
        try (Connection c = open()) {
            c.setAutoCommit(false);
            for (String table : new LinkedHashSet<>(TABLES.values())) {
                try (var statement = c.createStatement()) {
                    statement.execute("DELETE FROM " + table);
                    statement.execute("DELETE FROM sqlite_sequence WHERE name = '" + table + "'");
                }
            }
            for (var entry : corpus.get("seed").properties()) {
                for (JsonNode row : entry.getValue()) {
                    MetaObject object = object(row.path("kind").asText(entry.getKey()));
                    List<String> columns = new ArrayList<>();
                    List<Object> cells = new ArrayList<>();
                    for (var member : row.properties()) {
                        MetaField<?> field = object.getMetaField(member.getKey());
                        JsonNode value = member.getValue();
                        columns.add('"' + column(field.getName()) + '"');
                        cells.add(value.isContainerNode() ? document(field, value, true).toString()
                            : value.isNumber() ? value.asLong() : value.asText());
                    }
                    String sql = "INSERT INTO " + TABLES.get(entry.getKey()) + " (" + String.join(", ", columns) + ") VALUES ("
                        + String.join(", ", java.util.Collections.nCopies(cells.size(), "?")) + ")";
                    try (PreparedStatement insert = c.prepareStatement(sql)) {
                        for (int i = 0; i < cells.size(); i++) insert.setObject(i + 1, cells.get(i));
                        insert.executeUpdate();
                    }
                }
            }
            c.commit();
        }
    }

    /** One row of {@code name}'s table by the names of its fields, or null. */
    JsonNode storedRow(String name, long id) throws Exception {
        try (Connection c = open(); var select = c.createStatement();
             ResultSet row = select.executeQuery("SELECT * FROM " + TABLES.get(name) + " WHERE id = " + id)) {
            if (!row.next()) return null;
            ObjectNode out = mapper.createObjectNode();
            for (MetaField<?> field : object(name).getMetaFields()) {
                Object cell = row.getObject(column(field.getName()));
                if (cell == null) continue;
                if (MetaDataUtil.hasObjectRef(field)) out.set(field.getName(), document(field, mapper.readTree((String) cell), false));
                else out.set(field.getName(), cell instanceof Number n ? mapper.getNodeFactory().numberNode(n.intValue()) : mapper.valueToTree(cell));
            }
            return out;
        }
    }

    /** A stored document keeps its JSON names: {@code stored} writes them, else they are read back. */
    private JsonNode document(MetaField<?> field, JsonNode value, boolean stored) {
        if (!MetaDataUtil.hasObjectRef(field)) return value;
        if (value.isArray()) {
            var out = mapper.createArrayNode();
            value.forEach(v -> out.add(document(field, v, stored)));
            return out;
        }
        MetaObject ref = MetaDataUtil.getObjectRef(field);
        ObjectNode out = mapper.createObjectNode();
        if (field.getSubType().equals("map")) {
            value.properties().forEach(e -> out.set(e.getKey(), document(ref, e.getValue(), stored)));
            return out;
        }
        return document(ref, value, stored);
    }

    private ObjectNode document(MetaObject object, JsonNode value, boolean stored) {
        ObjectNode out = mapper.createObjectNode();
        for (MetaField<?> field : object.getMetaFields()) {
            JsonNode member = value.get(stored ? field.getName() : field.getJsonName());
            if (member != null) out.set(stored ? field.getJsonName() : field.getName(), document(field, member, stored));
        }
        return out;
    }

    // ---- the repositories ----------------------------------------------------------------------

    /** The repository of one generated controller. A hierarchy's methods name the subtype. */
    private final class Repository {
        private final String name;

        Repository(String name) {
            this.name = name;
        }

        Object call(Method method, Object[] args) throws Exception {
            return switch (method.getName()) {
                case "list" -> select(null, (ListQuery) args[0]);
                case "listByType" -> select((String) args[0], (ListQuery) args[1]);
                case "count" -> (long) ids(null, (ListQuery) args[0], false).size();
                case "countByType" -> (long) ids((String) args[0], (ListQuery) args[1], false).size();
                case "findById" -> java.util.Optional.ofNullable(read(null, args[0]));
                case "findByIdAndType" -> java.util.Optional.ofNullable(read((String) args[1], args[0]));
                case "create" -> create(name, args[0]);
                case "createWithType" -> create((String) args[0], args[1]);
                case "patch" -> patch(null, args[0], assigned(args[1]));
                case "patchByIdAndType" -> patch((String) args[1], args[0], assigned(args[2]));
                case "delete" -> delete(null, args[0]);
                case "deleteByIdAndType" -> delete((String) args[1], args[0]);
                case "findAssets" -> assetsOf((Long) args[0], (Integer) args[1], (Integer) args[2]);
                default -> throw new IllegalStateException("the cases do not reach " + method);
            };
        }

        private String from() {
            return TABLES.containsKey(name) ? TABLES.get(name) : VIEWS.get(name);
        }

        private Object select(String subtype, ListQuery query) throws Exception {
            if (name.equals("ItemTotals")) return rows("SELECT * FROM " + from(), query, null);
            List<Object> out = new ArrayList<>();
            for (Object id : ids(subtype, query, true)) out.add(read(subtype, id));
            return out;
        }

        private List<Object> ids(String subtype, ListQuery query, boolean page) throws Exception {
            List<Object> out = new ArrayList<>();
            run("SELECT id FROM " + from(), page ? query : query.withoutAfter(), subtype, page, row -> out.add(row.getObject(1)));
            return out;
        }

        private List<Object> rows(String sql, ListQuery query, String subtype) throws Exception {
            List<Object> out = new ArrayList<>();
            run(sql, query, subtype, true, row -> out.add(recordOf(row)));
            return out;
        }

        private Object recordOf(ResultSet row) throws Exception {
            Map<String, Object> values = new LinkedHashMap<>();
            for (var column : columns(name).entrySet()) values.put(column.getKey(), row.getObject(column.getValue()));
            return record(type(name + "Dto"), values);
        }

        private interface Row {
            void read(ResultSet row) throws Exception;
        }

        private void run(String sql, ListQuery query, String subtype, boolean page, Row each) throws Exception {
            ListQuerySql rendered = ListQuerySql.of(query, columns(name), Map.of(), Set.of(), ListQuerySql.Dialect.SQLITE);
            List<String> conditions = new ArrayList<>();
            if (!rendered.where().isEmpty()) conditions.add(rendered.where());
            if (subtype != null) conditions.add("kind = '" + subtype + "'");
            sql += conditions.isEmpty() ? "" : " WHERE " + String.join(" AND ", conditions);
            if (page && !rendered.orderBy().isEmpty()) sql += " ORDER BY " + rendered.orderBy();
            if (page) sql += " LIMIT " + query.limit() + " OFFSET " + query.offset();
            try (Connection c = open(); PreparedStatement statement = c.prepareStatement(sql)) {
                rendered.bind(statement, 1);
                try (ResultSet row = statement.executeQuery()) {
                    while (row.next()) each.read(row);
                }
            }
        }

        private Object read(String subtype, Object id) throws Exception {
            if (VIEWS.containsKey(name)) {
                try (Connection c = open(); var statement = c.createStatement();
                     ResultSet row = statement.executeQuery("SELECT * FROM " + from() + " WHERE id = " + id)) {
                    return row.next() ? recordOf(row) : null;
                }
            }
            ValueObject found = load(subtype, id);
            return found == null ? null : record(type(name + "Dto"), new LinkedHashMap<>(found));
        }

        /** One row through OMDB, as the object its discriminator names. */
        private ValueObject load(String subtype, Object id) throws Exception {
            String kind = name;
            if (name.equals("Asset")) {
                JsonNode row = storedRow(name, ((Number) id).longValue());
                if (row == null || (subtype != null && !subtype.equals(row.get("kind").asText()))) return null;
                kind = row.get("kind").asText();
            }
            MetaObject object = object(kind);
            return omdb(c -> {
                Collection<?> rows = omdb.getObjects(c, object,
                    new QueryOptions(new Expression("id", ((Number) id).longValue(), Expression.EQUAL)));
                return rows.isEmpty() ? null : (ValueObject) rows.iterator().next();
            });
        }

        private Object create(String object, Object dto) throws Exception {
            MetaObject type = object(object);
            ValueObject row = (ValueObject) type.newInstance();
            assign(row, type, valuesOf(dto));
            omdb(c -> {
                omdb.createObject(c, row);
                return null;
            });
            return read(null, row.getLong("id"));
        }

        private Object patch(String subtype, Object id, Map<String, Object> values) throws Exception {
            ValueObject row = load(subtype, id);
            if (row == null) return java.util.Optional.empty();
            values.forEach((field, value) -> assign(row, row.getMetaData(), java.util.Collections.singletonMap(field, value)));
            omdb(c -> {
                omdb.updateObject(c, row);
                return null;
            });
            return java.util.Optional.of(read(null, id));
        }

        private boolean delete(String subtype, Object id) throws Exception {
            ValueObject row = load(subtype, id);
            if (row == null) return false;
            omdb(c -> {
                omdb.deleteObject(c, row);
                return null;
            });
            return true;
        }

        private List<Object> assetsOf(long site, int limit, int offset) throws Exception {
            List<Object> out = new ArrayList<>();
            Repository assets = new Repository("Asset");
            try (Connection c = open(); var statement = c.createStatement(); ResultSet row = statement.executeQuery(
                "SELECT asset_id FROM site_assets WHERE site_id = " + site + " ORDER BY asset_id LIMIT " + limit + " OFFSET " + offset)) {
                while (row.next()) out.add(assets.read(null, row.getObject(1)));
            }
            return out;
        }
    }

    private interface Work<T> {
        T with(ObjectConnection c) throws Exception;
    }

    private <T> T omdb(Work<T> work) throws Exception {
        ObjectConnection c = omdb.getConnection();
        try {
            return work.with(c);
        } finally {
            omdb.releaseConnection(c);
        }
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> assigned(Object patch) throws Exception {
        if (patch instanceof Map<?, ?> values) return (Map<String, Object>) values;
        return (Map<String, Object>) patch.getClass().getMethod("assignedValues").invoke(patch);
    }

    /** Hand {@code values} to the row by field name; a name the object does not have is a fault of the caller. */
    private void assign(ValueObject row, MetaObject object, Map<String, Object> values) {
        values.forEach((name, value) -> {
            if (value == null && !object.hasMetaField(name)) return;
            MetaField<?> field = object.getMetaField(name);
            row.put(name, stored(field, value));
        });
    }

    private Object stored(MetaField<?> field, Object value) {
        if (value instanceof Enum<?> member) return member.name();
        if (value instanceof java.time.Instant instant) return java.util.Date.from(instant);
        if (value == null || !MetaDataUtil.hasObjectRef(field)) return value;
        MetaObject ref = MetaDataUtil.getObjectRef(field);
        if (value instanceof List<?> list) return list.stream().map(v -> value(ref, v)).collect(Collectors.toList());
        if (field.getSubType().equals("map")) {
            Map<String, Object> out = new LinkedHashMap<>();
            ((Map<?, ?>) value).forEach((k, v) -> out.put((String) k, value(ref, v)));
            return out;
        }
        return value(ref, value);
    }

    @SuppressWarnings("unchecked")
    private Object value(MetaObject ref, Object value) {
        ValueObject out = (ValueObject) ref.newInstance();
        try {
            assign(out, ref, value instanceof Map<?, ?> map ? (Map<String, Object>) map : valuesOf(value));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
        return out;
    }

    // ---- records by the names of their components ----------------------------------------------

    /** The members of a generated record by name, nested ones too. */
    private static Map<String, Object> valuesOf(Object record) throws Exception {
        Map<String, Object> out = new LinkedHashMap<>();
        for (RecordComponent component : record.getClass().getRecordComponents()) {
            out.put(component.getName(), plain(component.getAccessor().invoke(record)));
        }
        return out;
    }

    private static Object plain(Object value) throws Exception {
        if (value instanceof Record record) return valuesOf(record);
        if (value instanceof List<?> list) {
            List<Object> out = new ArrayList<>();
            for (Object v : list) out.add(plain(v));
            return out;
        }
        if (value instanceof Map<?, ?> map) {
            Map<String, Object> out = new LinkedHashMap<>();
            for (var e : map.entrySet()) out.put((String) e.getKey(), plain(e.getValue()));
            return out;
        }
        return value;
    }

    private static Object record(Class<?> type, Map<String, ?> values) throws Exception {
        RecordComponent[] components = type.getRecordComponents();
        Object[] args = new Object[components.length];
        for (int i = 0; i < args.length; i++) {
            args[i] = typed(components[i].getGenericType(), values.get(components[i].getName()));
        }
        Class<?>[] types = Arrays.stream(components).map(RecordComponent::getType).toArray(Class<?>[]::new);
        try {
            return type.getDeclaredConstructor(types).newInstance(args);
        } catch (InvocationTargetException e) {
            throw new IllegalStateException(type + " of " + values, e);
        }
    }

    @SuppressWarnings({"unchecked", "rawtypes"})
    private static Object typed(Type type, Object value) throws Exception {
        if (value == null) return null;
        Class<?> raw = (Class<?>) (type instanceof ParameterizedType p ? p.getRawType() : type);
        if (raw.isInstance(value) && !(value instanceof Collection<?>) && !(value instanceof Map<?, ?>)) return value;
        if (raw.isEnum()) return Enum.valueOf((Class<Enum>) raw, value.toString());
        if (raw.isRecord()) return record(raw, new LinkedHashMap<>((Map<String, ?>) value));
        if (raw == Long.class) return ((Number) value).longValue();
        if (raw == Integer.class) return ((Number) value).intValue();
        if (raw == String.class) return value.toString();
        if (raw == java.time.Instant.class) return ((java.util.Date) value).toInstant();
        Type element = ((ParameterizedType) type).getActualTypeArguments()[raw == Map.class ? 1 : 0];
        if (raw == List.class) {
            List<Object> out = new ArrayList<>();
            for (Object v : (Collection<?>) value) out.add(typed(element, v));
            return out;
        }
        Map<String, Object> out = new LinkedHashMap<>();
        for (var e : ((Map<?, ?>) value).entrySet()) out.put((String) e.getKey(), typed(element, e.getValue()));
        return out;
    }

    private JsonNode withoutNulls(Object values) throws Exception {
        // Read back from text, so a number compares with one from the case file.
        JsonNode tree = mapper.readTree(mapper.writeValueAsString(values));
        if (tree instanceof ObjectNode object) object.properties().removeIf(e -> e.getValue().isNull());
        return tree;
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> members(JsonNode value) {
        return mapper.convertValue(value, Map.class);
    }
}
