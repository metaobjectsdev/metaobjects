package com.metaobjects.generator.spring;

import com.metaobjects.generator.util.GeneratorUtil;
import com.metaobjects.config.ApiSettings;
import com.metaobjects.config.TimersSettings;
import com.metaobjects.generator.FileEmittingGenerator;
import com.metaobjects.generator.spring.Fr019SharedEnum;
import com.metaobjects.generator.spring.SpringJavaWriter;
import com.metaobjects.generator.spring.SpringNaming;
import com.metaobjects.generator.spring.SpringTypeMapper;
import com.metaobjects.generator.util.CrudPermissions;
import com.metaobjects.generator.util.OperationWalk;
import com.metaobjects.generator.util.OperationWalk.Operation;
import com.metaobjects.generator.util.TenancyRefusal;
import com.metaobjects.generator.writer.CodeWriter;
import com.metaobjects.loader.MetaDataLoader;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;

/**
 * The service shells of a model's declared operations (ADR-0066 §1, ADR-0067 layer 4) and, under
 * {@code api.guard: required} (ADR-0066 Amendment 1), the per-package {@code <Stem>Policy<A>} for
 * derived CRUD permission points: the JVM twin of the declared-operation half of TypeScript's
 * {@code service} generator.
 *
 * <ul>
 *   <li>{@code <Stem>Bodies<A>} — the interface the project implements: one method per operation,
 *       taking its validated input, the list query of a {@code @many} query, and a
 *       {@code BodyContext<A>} (the actor, the addressed key, {@code refuse(code)}).</li>
 *   <li>{@code <Stem>Policy<A>} — written when an operation asks a permission or, under
 *       {@code api.guard: required}, when the package has REST-served objects: the project's
 *       answer to whether the actor may pass a permission point.</li>
 *   <li>{@code <Stem>Service<A>} — generated, never hand-edited: each operation asks the policy
 *       (401 {@code unauthenticated} with no actor, 403 {@code forbidden} with an actor; a
 *       {@code @public} operation asks nothing), then calls its body with the errors it may refuse
 *       with (409). The {@code service-routes} generator mounts it.</li>
 * </ul>
 *
 * <p>Derived CRUD and lifecycle transitions are not served here: the JVM ports have no service
 * layer yet (no row lock, state check or guarded update), so an operation that needs one is
 * refused at generation ({@link OperationWalk}). When that layer lands it sits under
 * {@code <Stem>Service}: the bodies and the policy keep their signatures, and {@code BodyContext}
 * and {@code PermissionRequest} gain the loaded row.</p>
 *
 * <p>Args: {@code outputDir} (required) and {@code runtimePackage} (optional; the package the
 * output imports {@code BodyContext}, {@code PermissionRequest} and {@code ServiceRefusal} from).</p>
 */
public class SpringServiceGenerator extends FileEmittingGenerator {

    /**
     * The package the emitted code imports its helper runtime from. {@code mvn metaobjects:eject}
     * rewrites THIS line of an ejected copy to name the owned runtime. Keep it on one line.
     */
    public static final String RUNTIME_PACKAGE = "com.metaobjects.generator.spring.runtime";

    /** Generator arg overriding {@link #RUNTIME_PACKAGE}. */
    public static final String ARG_RUNTIME_PACKAGE = "runtimePackage";

    /** FR-019 / ADR-0026 config for resolving {@code @provided} value-object namespaces. */
    private Fr019SharedEnum.ProvidedEnumConfig fr019Config =
        new Fr019SharedEnum.ProvidedEnumConfig(null, java.util.Map.of());
    protected boolean timersOn;

    @Override
    protected List<EmittedFile> generate(MetaDataLoader loader) {
        clearWarnings();
        TenancyRefusal.refuseDataAccess(this, loader);
        String runtime = getArg(ARG_RUNTIME_PACKAGE, RUNTIME_PACKAGE);
        fr019Config = Fr019SharedEnum.ProvidedEnumConfig.of(
            getArg("providedEnumNamespace"), getArg("providedEnumPackages"));
        timersOn = TimersSettings.of(loader.getRoot()).generate();
        boolean guardRequired = ApiSettings.of(loader.getRoot()).isGuardRequired();
        Map<String, OperationWalk.Package> opPackages = new TreeMap<>();
        for (OperationWalk.Package pkg : OperationWalk.packagesOf(loader.getRoot(), this::warn)) {
            opPackages.put(pkg.pkg(), pkg);
        }
        Map<String, Set<String>> crudByPackage = guardRequired
            ? CrudPermissions.permissionsByPackage(loader) : Map.of();

        Set<String> allPackages = new TreeSet<>(opPackages.keySet());
        allPackages.addAll(crudByPackage.keySet());

        List<EmittedFile> files = new ArrayList<>();
        for (String pkgName : allPackages) {
            OperationWalk.Package pkg = opPackages.get(pkgName);
            String javaPkg = SpringNaming.toJavaPackage(pkgName);
            String stem = OperationWalk.serviceStem(pkgName);
            String dir = javaPkg.isEmpty() ? "" : javaPkg.replace('.', '/') + "/";
            Set<String> policyPerms = new LinkedHashSet<>();
            if (pkg != null) {
                for (Operation op : pkg.operations()) {
                    if (op.input() != null && !Fr019SharedEnum.isProvidedValueObject(op.input())) {
                        SpringNaming.requireReferenceable(javaPkg, op.input(), "operation " + op.name());
                    }
                    if (op.output() != null && !Fr019SharedEnum.isProvidedValueObject(op.output())) {
                        SpringNaming.requireReferenceable(javaPkg, op.output(), "operation " + op.name());
                    }
                }
                policyPerms.addAll(permissions(pkg));
                files.add(new EmittedFile(dir + stem + "Bodies.java", bodies(pkg, javaPkg, stem, runtime)));
            }
            policyPerms.addAll(crudByPackage.getOrDefault(pkgName, Set.of()));
            if (!policyPerms.isEmpty()) {
                files.add(new EmittedFile(dir + stem + "Policy.java", policy(pkgName, policyPerms, javaPkg, stem, runtime)));
            }
            if (pkg != null) {
                files.add(new EmittedFile(dir + stem + "Service.java", service(pkg, javaPkg, stem, runtime)));
            }
        }
        return files;
    }

    // ------------------------------------------------------------------
    // Types
    // ------------------------------------------------------------------

    /** What an operation's body returns: its output, a list of it for a {@code @many} query, or {@code void}. */
    public static String outputTypeOf(Operation op) {
        return outputTypeOf(op, new Fr019SharedEnum.ProvidedEnumConfig(null, java.util.Map.of()));
    }

    /** FR-019 / ADR-0026-aware {@link #outputTypeOf(Operation)}. */
    public static String outputTypeOf(Operation op, Fr019SharedEnum.ProvidedEnumConfig cfg) {
        if (op.output() == null) return "void";
        String type = Fr019SharedEnum.operationTypeOf(op.output(), cfg);
        return op.many() ? "java.util.List<" + type + ">" : type;
    }

    /** The permissions the package's operations ask, in declaration order. */
    public static Set<String> permissions(OperationWalk.Package pkg) {
        Set<String> out = new LinkedHashSet<>();
        for (Operation op : pkg.operations()) if (op.permission() != null) out.add(op.permission());
        return out;
    }

    // ------------------------------------------------------------------
    // Files
    // ------------------------------------------------------------------

    private static SpringJavaWriter newWriter(String javaPkg) {
        SpringJavaWriter w = new SpringJavaWriter();
        if (!javaPkg.isEmpty()) w.packageName(javaPkg);
        return w;
    }

    private static String label(String pkg) {
        return pkg.isEmpty() ? "the model's root package" : "package " + pkg;
    }

    private static String label(OperationWalk.Package pkg) {
        return label(pkg.pkg());
    }

    /** {@code <Stem>Bodies<A>}: the interface the project implements. */
    protected String bodies(OperationWalk.Package pkg, String javaPkg, String stem, String runtime) {
        SpringJavaWriter w = newWriter(javaPkg);
        String ctx = w.use(runtime + ".BodyContext");
        w.doc("GENERATED — the declared operations of " + label(pkg) + " (ADR-0066 §1).",
            GeneratorUtil.EDIT_NOTE,
            "Implement this interface: the generated " + stem + "Service calls each",
            "method after the input is validated and the permission point is passed. {@code ctx.refuse(code)}",
            "answers one of the operation's {@code @errors} (409); a keyed operation finds its key in",
            "{@code ctx.key()} and answers {@code ctx.notFound()} (404) when it names no row.",
            "",
            "@param <A> the actor type the project resolves from a request");
        try (CodeWriter.Block cls = w.block("public interface " + stem + "Bodies<A> {")) {
            boolean first = true;
            for (Operation op : pkg.operations()) {
                if (!first) w.blank();
                first = false;
                List<String> doc = new ArrayList<>();
                doc.add("{@code " + op.name() + "} (" + op.kind().spelling() + "): " + op.method() + " " + op.path()
                    + (op.keyed() ? "; keyed by " + op.target().getShortName() + "." + op.keyField().getShortName() : "")
                    + ".");
                if (!op.errors().isEmpty()) doc.add("May refuse with: " + String.join(", ", op.errors()) + ".");
                w.doc(doc.toArray(String[]::new));
                w.line(outputTypeOf(op, fr019Config) + " " + op.name() + "(" + String.join(", ", bodyParams(op, ctx, fr019Config)) + ");");
            }
        }
        return w.toString();
    }

    private static List<String> bodyParams(Operation op, String ctx, Fr019SharedEnum.ProvidedEnumConfig cfg) {
        List<String> params = new ArrayList<>();
        if (op.input() != null) params.add(Fr019SharedEnum.operationTypeOf(op.input(), cfg) + " input");
        if (op.many()) params.add("java.util.Map<String, String> query");
        params.add(ctx + "<A> ctx");
        return params;
    }

    /** {@code <Stem>Policy<A>}: whether the actor may pass a permission point. */
    protected String policy(OperationWalk.Package pkg, String javaPkg, String stem, String runtime) {
        return policy(pkg.pkg(), permissions(pkg), javaPkg, stem, runtime);
    }

    /** {@code <Stem>Policy<A>}: whether the actor may pass a permission point. */
    protected String policy(String pkgName, Set<String> policyPerms, String javaPkg, String stem, String runtime) {
        SpringJavaWriter w = newWriter(javaPkg);
        String request = w.use(runtime + ".PermissionRequest");
        w.doc("GENERATED — the policy of " + label(pkgName) + " (ADR-0066 §1, Amendment 1).",
            GeneratorUtil.EDIT_NOTE,
            "Implement it: who holds a permission is data, and what the policy decides",
            "is code. Refusing answers 401 {@code unauthenticated} when no actor is present and 403",
            "{@code forbidden} when an actor is present.",
            "",
            "@param <A> the actor type the project resolves from a request");
        w.line("@FunctionalInterface");
        try (CodeWriter.Block cls = w.block("public interface " + stem + "Policy<A> {")) {
            w.doc("Every permission point of the package.");
            List<String> names = new ArrayList<>();
            for (String p : policyPerms) names.add(SpringJavaWriter.str(p));
            w.line("java.util.Set<String> PERMISSIONS = java.util.Set.of(" + String.join(", ", names) + ");");
            w.blank();
            w.doc("Whether {@code request.actor()} may pass {@code request.permission()}.");
            w.line("boolean allows(" + request + "<A> request);");
        }
        return w.toString();
    }

    /** {@code <Stem>Service<A>}: the permission point, then the body. */
    protected String service(OperationWalk.Package pkg, String javaPkg, String stem, String runtime) {
        SpringJavaWriter w = newWriter(javaPkg);
        String ctx = w.use(runtime + ".BodyContext");
        boolean hasPolicy = !permissions(pkg).isEmpty();
        String request = hasPolicy ? w.use(runtime + ".PermissionRequest") : null;
        String refusal = (hasPolicy || timersOn) ? w.use(runtime + ".ServiceRefusal") : null;
        if (timersOn) w.use("com.metaobjects.timers.CallTimers");
        w.doc("GENERATED — the service of " + label(pkg) + "'s declared operations (ADR-0067 layer 4).",
            GeneratorUtil.EDIT_NOTE,
            "Each operation asks the policy, then calls its body. Build",
            "it with the project's bodies" + (hasPolicy ? " and policy" : "") + "; the generated " + stem
                + "ServiceRoutes serve it over HTTP.",
            "",
            "@param <A> the actor type the project resolves from a request");
        try (CodeWriter.Block cls = w.block("public class " + stem + "Service<A> {")) {
            w.line("private final " + stem + "Bodies<A> bodies;");
            if (hasPolicy) w.line("private final " + stem + "Policy<A> policy;");
            w.blank();
            String ctorParams = stem + "Bodies<A> bodies" + (hasPolicy ? ", " + stem + "Policy<A> policy" : "");
            try (CodeWriter.Block c = w.block("public " + stem + "Service(" + ctorParams + ") {")) {
                w.line("this.bodies = java.util.Objects.requireNonNull(bodies, \"bodies\");");
                if (hasPolicy) w.line("this.policy = java.util.Objects.requireNonNull(policy, \"policy\");");
            }
            for (Operation op : pkg.operations()) {
                w.blank();
                writeOperation(w, op, ctx);
            }
            if (hasPolicy) {
                w.blank();
                w.doc("Ask the policy; refused, the operation answers 401 {@code unauthenticated} with no actor or 403 {@code forbidden} with one.");
                try (CodeWriter.Block m = w.block(
                        "protected void check(String permission, A actor, Object key, Object input) {")) {
                    try (CodeWriter.Block i = w.block(
                            "if (!policy.allows(new " + request + "<>(permission, actor, key, input))) {")) {
                        w.line("throw actor == null ? " + refusal + ".unauthenticated() : " + refusal + ".forbidden();");
                    }
                }
            }
        }
        return w.toString();
    }

    protected void writeOperation(SpringJavaWriter w, Operation op, String ctx) {
        List<String> params = new ArrayList<>();
        if (op.keyed()) params.add(SpringTypeMapper.primaryKeyJavaType(op.target()) + " key");
        if (op.input() != null) params.add(Fr019SharedEnum.operationTypeOf(op.input(), fr019Config) + " input");
        if (op.many()) params.add("java.util.Map<String, String> query");
        params.add("A actor");
        String keyArg = op.keyed() ? "key" : "null";
        String inputArg = op.input() != null ? "input" : "null";
        w.doc("{@code " + op.name() + "} (" + op.kind().spelling() + "): "
            + (op.permission() == null ? "{@code @public}, no permission point" : "the permission point {@code " + op.permission() + "}")
            + ", then the body.");
        String out = outputTypeOf(op, fr019Config);
        try (CodeWriter.Block m = w.block("public " + out + " " + op.name() + "(" + String.join(", ", params) + ") {")) {
            if (timersOn) {
                String ownerName = op.target() != null ? op.target().getName()
                    : (op.node().getParent() != null ? op.node().getParent().getName() : op.node().getName());
                w.line("CallTimers.Scope __t = CallTimers.openLayer("
                    + SpringJavaWriter.str(ownerName) + ", " + SpringJavaWriter.str(op.name()) + ");");
                try (CodeWriter.Block t = w.block("try {", "} catch (Throwable __e) {")) {
                    writeOperationBody(w, op, ctx, out, keyArg, inputArg);
                }
                try (CodeWriter.Block c = w.block("", "} finally {")) {
                    w.line("if (!(__e instanceof ServiceRefusal __r && __r.status() < 500)) __t.fail();");
                    w.line("throw __e;");
                }
                try (CodeWriter.Block f = w.bodyBlock()) {
                    w.line("__t.close();");
                }
            } else {
                writeOperationBody(w, op, ctx, out, keyArg, inputArg);
            }
        }
    }

    protected void writeOperationBody(SpringJavaWriter w, Operation op, String ctx, String out, String keyArg, String inputArg) {
        if (op.permission() != null) {
            w.line("check(" + SpringJavaWriter.str(op.permission()) + ", actor, " + keyArg + ", " + inputArg + ");");
        }
        List<String> errs = new ArrayList<>();
        for (String e : op.errors()) errs.add(SpringJavaWriter.str(e));
        String context = "new " + ctx + "<>(actor, " + keyArg + ", java.util.Set.of(" + String.join(", ", errs) + "))";
        List<String> args = new ArrayList<>();
        if (op.input() != null) args.add("input");
        if (op.many()) args.add("query");
        args.add(context);
        String call = "bodies." + op.name() + "(" + String.join(", ", args) + ");";
        w.line(("void".equals(out) ? "" : "return ") + call);
    }
}
