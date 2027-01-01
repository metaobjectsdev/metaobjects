package com.metaobjects.generator.spring;

import com.metaobjects.generator.util.GeneratorUtil;
import com.metaobjects.field.MetaField;
import com.metaobjects.generator.FileEmittingGenerator;
import com.metaobjects.generator.spring.Fr019SharedEnum;
import com.metaobjects.generator.spring.SpringJavaWriter;
import com.metaobjects.generator.spring.SpringGeneratorSupport;
import com.metaobjects.generator.spring.SpringRedaction;
import com.metaobjects.generator.spring.SpringNaming;
import com.metaobjects.generator.spring.SpringTypeMapper;
import com.metaobjects.generator.util.OperationWalk;
import com.metaobjects.generator.util.OperationWalk.Operation;
import com.metaobjects.generator.util.RestSurfaceGate;
import com.metaobjects.generator.util.TenancyRefusal;
import com.metaobjects.generator.writer.CodeWriter;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.object.MetaObject;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * The REST routes of a model's declared operations (ADR-0066 §1, ADR-0067 layer 5): one Spring
 * {@code @RestController}, {@code <Stem>ServiceRoutes<A>}, per metadata package with a declared
 * operation, mounting each at its {@code binding.rest} method and path (else GET for a query and
 * POST for a command at the derived path) under {@code /api}. The JVM twin of the declared-operation
 * routes of TypeScript's {@code service-routes}.
 *
 * <p>Each route reads the input (the query string of a GET or DELETE, else the JSON body), puts a
 * keyed operation's key from its path into the input member that borrows it, refuses an undeclared
 * key ({@code 400 unknown_fields}), binds and validates the input ({@code 400 validation}),
 * resolves the actor with the project's {@code Actors<A>}, and calls the {@code <Stem>Service} the
 * {@code service} generator writes. A refusal answers its status: 403, 404, or 409 for one of the
 * operation's {@code @errors}. A command with no {@code @outputRef} answers 204.</p>
 *
 * <p>Args: {@code outputDir} (required) and {@code runtimePackage} (optional).</p>
 */
public class SpringServiceRoutesGenerator extends FileEmittingGenerator {

    /**
     * The package the emitted code imports its helper runtime from. {@code mvn metaobjects:eject}
     * rewrites THIS line of an ejected copy to name the owned runtime. Keep it on one line.
     */
    public static final String RUNTIME_PACKAGE = "com.metaobjects.generator.spring.runtime";

    /** Generator arg overriding {@link #RUNTIME_PACKAGE}. */
    public static final String ARG_RUNTIME_PACKAGE = "runtimePackage";

    /** The prefix every generated Spring route mounts under, as {@link SpringNaming#controllerPath}. */
    public static final String API_PREFIX = "/api";

    /** FR-019 / ADR-0026 config for resolving {@code @provided} value-object namespaces. */
    private Fr019SharedEnum.ProvidedEnumConfig fr019Config =
        new Fr019SharedEnum.ProvidedEnumConfig(null, java.util.Map.of());

    @Override
    protected List<EmittedFile> generate(MetaDataLoader loader) {
        clearWarnings();
        TenancyRefusal.refuseDataAccess(this, loader);
        String runtime = getArg(ARG_RUNTIME_PACKAGE, RUNTIME_PACKAGE);
        fr019Config = Fr019SharedEnum.ProvidedEnumConfig.of(
            getArg("providedEnumNamespace"), getArg("providedEnumPackages"));
        List<EmittedFile> files = new ArrayList<>();
        for (OperationWalk.Package pkg : OperationWalk.packagesOf(loader.getRoot(), this::warn)) {
            String javaPkg = SpringNaming.toJavaPackage(pkg.pkg());
            String stem = OperationWalk.serviceStem(pkg.pkg());
            String dir = javaPkg.isEmpty() ? "" : javaPkg.replace('.', '/') + "/";
            files.add(new EmittedFile(dir + "Actors.java", actors(javaPkg)));
            files.add(new EmittedFile(dir + stem + "ServiceRoutes.java", routes(pkg, javaPkg, stem, runtime)));
        }
        return files;
    }

    /** Per-package {@code Actors<A>}, byte-identical to the one {@code SpringControllerGenerator} writes. */
    protected String actors(String javaPkg) {
        return SpringNaming.renderActors(javaPkg);
    }

    /** The input members an operation's input may name. */
    protected static List<String> inputMembers(Operation op) {
        List<String> out = new ArrayList<>();
        for (MetaField<?> f : op.input().getMetaFields()) out.add(SpringNaming.fieldNamesOf(f).json());
        return out;
    }

    /** The constant holding an operation's input members: {@code SEARCH_NOTES_INPUT}. */
    protected static String knownConstant(Operation op) {
        return op.name().replaceAll("([a-z0-9])([A-Z])", "$1_$2").toUpperCase(Locale.ROOT) + "_INPUT";
    }

    protected String routes(OperationWalk.Package pkg, String javaPkg, String stem, String runtime) {
        SpringJavaWriter w = new SpringJavaWriter();
        if (!javaPkg.isEmpty()) w.packageName(javaPkg);
        w.use("com.fasterxml.jackson.databind.JsonNode");
        w.use("com.fasterxml.jackson.databind.ObjectMapper");
        w.use("com.fasterxml.jackson.databind.node.ObjectNode");
        w.use(runtime + ".ServiceRefusal");
        w.use(runtime + ".UnknownBodyKeys");
        w.use(runtime + ".UnreadableBody");
        w.use(runtime + ".ValidationIssues");
        w.use("jakarta.servlet.http.HttpServletRequest");
        w.use("jakarta.validation.Validator");
        w.use("org.springframework.http.ResponseEntity");
        w.use("org.springframework.web.bind.annotation.ExceptionHandler");
        w.use("org.springframework.web.bind.annotation.RequestMapping");
        w.use("org.springframework.web.bind.annotation.RestController");
        Set<String> mappings = new LinkedHashSet<>();
        boolean pathVars = false;
        boolean params = false;
        boolean bodies = false;
        for (Operation op : pkg.operations()) {
            mappings.add(mappingAnnotation(op));
            pathVars |= !OperationWalk.pathVariables(op.path()).isEmpty();
            params |= op.input() != null && op.inputFromQuery() || op.many();
            bodies |= op.input() != null && !op.inputFromQuery();
        }
        for (String m : mappings) w.use("org.springframework.web.bind.annotation." + m);
        if (pathVars) w.use("org.springframework.web.bind.annotation.PathVariable");
        if (params) w.use("org.springframework.web.bind.annotation.RequestParam");
        if (bodies) w.use("org.springframework.web.bind.annotation.RequestBody");

        boolean redacts = pkg.operations().stream().anyMatch(op -> !hiddenOf(op).isEmpty());
        if (redacts) w.use("java.util.List");

        String label = pkg.pkg().isEmpty() ? "the model's root package" : "package " + pkg.pkg();
        w.doc("GENERATED — the REST routes of " + label + "'s declared operations (ADR-0067 layer 5).",
            GeneratorUtil.EDIT_NOTE,
            "Each route reads and validates the input, resolves the actor",
            "and calls one operation of {@link " + stem + "Service}; it holds no rules. Register it with the",
            "service, the project's {@link Actors}, the ObjectMapper and the Validator.",
            "",
            "@param <A> the actor type the project resolves from a request");
        w.line("@RestController");
        w.line("@RequestMapping(" + SpringJavaWriter.str(API_PREFIX) + ")");
        try (CodeWriter.Block cls = w.block("public class " + stem + "ServiceRoutes<A> {")) {
            for (Operation op : pkg.operations()) {
                if (op.input() == null) continue;
                List<String> names = new ArrayList<>();
                for (String n : inputMembers(op)) names.add(SpringJavaWriter.str(n));
                w.line("private static final java.util.Set<String> " + knownConstant(op) + " = java.util.Set.of("
                    + String.join(", ", names) + ");");
            }
            if (pkg.operations().stream().anyMatch(o -> o.input() != null)) w.blank();
            w.line("private final " + stem + "Service<A> service;");
            w.line("private final Actors<A> actors;");
            w.line("private final ObjectMapper objectMapper;");
            w.line("private final Validator validator;");
            w.blank();
            w.line("public " + stem + "ServiceRoutes(" + stem + "Service<A> service, Actors<A> actors, ObjectMapper objectMapper,");
            w.continuation("Validator validator) {");
            try (CodeWriter.Block c = w.bodyBlock()) {
                w.text("""
                    this.service = service;
                    this.actors = actors;
                    this.objectMapper = objectMapper;
                    this.validator = validator;
                    """);
            }
            java.util.Map<String, MetaObject> providedInputs = new java.util.LinkedHashMap<>();
            for (Operation op : pkg.operations()) {
                if (op.input() != null && Fr019SharedEnum.isProvidedValueObject(op.input())) {
                    providedInputs.putIfAbsent(op.input().getName(), op.input());
                }
            }
            java.util.Map<String, String> providedInputStems = SpringGeneratorSupport.providedVoCheckStems(providedInputs);
            for (Operation op : pkg.operations()) {
                w.blank();
                writeRoute(w, op, providedInputStems);
            }
            w.blank();
            if (redacts) {
                SpringRedaction.writeHelpers(w, pkg.operations().stream().anyMatch(op ->
                    !hiddenOf(op).isEmpty() && RestSurfaceGate.sendsRenamedRows(op.output(), op.output().getLoader())));
            }
            writeHelpers(w);
            SpringGeneratorSupport.writeProvidedVoDirectValidators(w, providedInputs, providedInputStems);
        }
        return w.toString();
    }

    protected static String mappingAnnotation(Operation op) {
        String m = op.method();
        return m.charAt(0) + m.substring(1).toLowerCase(Locale.ROOT) + "Mapping";
    }

    protected void writeRoute(SpringJavaWriter w, Operation op) {
        writeRoute(w, op, java.util.Map.of());
    }

    protected void writeRoute(SpringJavaWriter w, Operation op, java.util.Map<String, String> providedInputStems) {
        List<String> params = new ArrayList<>();
        List<String> pathVars = OperationWalk.pathVariables(op.path());
        String key = op.keyed() ? op.keyField().getShortName() : null;
        for (String v : pathVars) {
            String type = v.equals(key) ? SpringTypeMapper.primaryKeyJavaType(op.target()) : "String";
            params.add("@PathVariable(" + SpringJavaWriter.str(v) + ") " + type + " " + pathParam(v));
        }
        boolean readsParams = op.input() != null && op.inputFromQuery() || op.many();
        if (readsParams) params.add("@RequestParam java.util.Map<String, String> params");
        if (op.input() != null && !op.inputFromQuery()) params.add("@RequestBody(required = false) JsonNode body");
        params.add("HttpServletRequest request");

        w.doc("{@code " + op.name() + "} (" + op.kind().spelling() + ").");
        w.line("@" + mappingAnnotation(op) + "(" + SpringJavaWriter.str(op.path()) + ")");
        boolean wrapped = params.size() > 1;
        if (wrapped) {
            w.line("public ResponseEntity<?> " + op.name() + "(");
            for (int i = 0; i < params.size(); i++) {
                w.continuation(params.get(i) + (i < params.size() - 1 ? "," : ") {"));
            }
        }
        try (CodeWriter.Block m = wrapped ? w.bodyBlock()
                : w.block("public ResponseEntity<?> " + op.name() + "(" + params.get(0) + ") {")) {
            List<String> args = new ArrayList<>();
            if (op.keyed()) args.add(pathParam(key));
            if (op.input() != null) {
                String type = Fr019SharedEnum.operationTypeOf(op.input(), fr019Config);
                String known = knownConstant(op);
                if (op.inputFromQuery()) {
                    w.line("ObjectNode given = objectMapper.createObjectNode();");
                    if (op.many()) {
                        w.line("params.forEach((name, value) -> { if (" + known + ".contains(name)) given.put(name, value); });");
                    } else {
                        w.line("params.forEach(given::put);");
                    }
                } else {
                    w.line("ObjectNode given = objectOf(body);");
                }
                if (op.inputKeyField() != null) {
                    w.line("// The key is the path's: it replaces any the input names.");
                    w.line("given.set(" + SpringJavaWriter.str(op.inputKeyJsonName()) + ", objectMapper.valueToTree("
                        + pathParam(key) + "));");
                }
                w.line(type + " input = readInput(given, " + known + ", " + type + ".class);");
                String providedStem = providedInputStems.get(op.input().getName());
                if (providedStem != null) {
                    w.line("ValidationIssues __providedIssues = new ValidationIssues();");
                    w.line("__validateProvided" + providedStem + "(input, __providedIssues, java.util.List.of());");
                    w.line("if (!__providedIssues.isEmpty()) throw new ServiceRefusal(400, __providedIssues.body());");
                }
                args.add("input");
            }
            if (op.many()) {
                if (op.input() != null && op.inputFromQuery()) {
                    w.line("java.util.Map<String, String> query = new java.util.LinkedHashMap<>(params);");
                    w.line("query.keySet().removeAll(" + knownConstant(op) + ");");
                    args.add("query");
                } else {
                    args.add("params");
                }
            }
            args.add("actors.actorOf(request)");
            String call = "service." + op.name() + "(" + String.join(", ", args) + ")";
            if (op.answersNothing()) {
                w.line(call + ";");
                w.line("return ResponseEntity.noContent().build();");
            } else {
                List<String> hidden = hiddenOf(op);
                refuseSentSecrets(op, hidden);
                // A renamed hierarchy's whole-table record has no JSON names: each row goes out as its subtype's.
                if (RestSurfaceGate.hierarchyRenames(op.output(), op.output().getLoader())) {
                    call = op.many()
                        ? call + ".stream().map(row -> row.toSubtypeDto()).toList()"
                        : "java.util.Optional.ofNullable(" + call + ").map(row -> row.toSubtypeDto()).orElse(null)";
                }
                w.line("return ResponseEntity.ok("
                    + (op.many() ? SpringRedaction.all(call, hidden) : SpringRedaction.one(call, hidden)) + ");");
            }
        }
    }

    /**
     * The credentials an operation's answer leaves out: the ones its output's own CRUD routes leave
     * out. None of a value object's, which is sent whole.
     */
    protected static List<String> hiddenOf(Operation op) {
        if (op.answersNothing() || MetaObject.SUBTYPE_VALUE.equals(op.output().getSubType())) return List.of();
        return SpringGeneratorSupport.hierarchyCredentialNames(op.output());
    }

    /** Refuse an operation whose answer would carry a {@code @secret} member it cannot leave out. */
    protected static void refuseSentSecrets(Operation op, List<String> hidden) {
        SpringGeneratorSupport.refuseSentSecrets("operation \"" + op.name() + "\"", op.output(), hidden);
    }

    /** The Java parameter a path variable binds to. */
    protected static String pathParam(String variable) {
        String cleaned = variable.replaceAll("[^A-Za-z0-9_]", "_");
        return "path" + Character.toUpperCase(cleaned.charAt(0)) + cleaned.substring(1);
    }

    protected void writeHelpers(SpringJavaWriter w) {
        w.text("""
            /** The JSON body as an object to fill; no body reads as {@code {}}. */
            protected ObjectNode objectOf(JsonNode body) {
                if (body == null || body.isNull() || body.isMissingNode()) return objectMapper.createObjectNode();
                if (body instanceof ObjectNode given) return given.deepCopy();
                throw new ServiceRefusal(400, new ValidationIssues()
                        .add(ValidationIssues.INVALID_TYPE, java.util.List.of(), "request body must be a JSON object").body());
            }

            /** Refuse an undeclared key, bind the input and validate it, every violation listed. */
            protected <T> T readInput(ObjectNode given, java.util.Set<String> known, Class<T> type) {
                java.util.Map<String, Object> unknown = UnknownBodyKeys.refusal(given, known);
                if (unknown != null) throw new ServiceRefusal(400, unknown);
                T input;
                try {
                    input = objectMapper.treeToValue(given, type);
                } catch (com.fasterxml.jackson.core.JsonProcessingException | IllegalArgumentException e) {
                    throw new ServiceRefusal(400, UnreadableBody.envelope(e));
                }
                ValidationIssues issues = new ValidationIssues().addViolations(validator.validate(input));
                if (!issues.isEmpty()) throw new ServiceRefusal(400, issues.body());
                return input;
            }

            @ExceptionHandler(ServiceRefusal.class)
            public ResponseEntity<?> onRefusal(ServiceRefusal e) {
                return ResponseEntity.status(e.status()).body(e.body());
            }

            @ExceptionHandler(org.springframework.http.converter.HttpMessageNotReadableException.class)
            public ResponseEntity<?> onUnreadableBody(org.springframework.http.converter.HttpMessageNotReadableException e) {
                return ResponseEntity.badRequest().body(UnreadableBody.envelope(e));
            }
            """);
    }
}
