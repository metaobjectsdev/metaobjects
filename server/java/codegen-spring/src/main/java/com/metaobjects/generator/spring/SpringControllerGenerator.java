package com.metaobjects.generator.spring;

// Eject note (ADR-0034, JVM eject design): these siblings stay in
// com.metaobjects.generator.spring when this generator is copied out via
// `mvn metaobjects:eject` and its own package is renamed — an explicit import, not
// same-package bare-name resolution, is what keeps the ejected copy compiling.
import com.metaobjects.generator.spring.AutoSetSupport;
import com.metaobjects.generator.spring.SpringRedaction;
import com.metaobjects.generator.spring.SpringGeneratorSupport;
import com.metaobjects.generator.spring.SpringJavaWriter;
import com.metaobjects.generator.spring.SpringM2mSupport;
import com.metaobjects.generator.spring.SpringNaming;
import com.metaobjects.generator.spring.SpringTypeMapper;
import com.metaobjects.generator.spring.TphPlan;

import com.metaobjects.config.ApiSettings;
import com.metaobjects.config.TimersSettings;
import com.metaobjects.field.MetaField;
import com.metaobjects.field.ObjectField;
import com.metaobjects.query.FilterOps;
import com.metaobjects.generator.EmitsReportExport;
import com.metaobjects.generator.Generator;
import com.metaobjects.generator.GeneratorException;
import com.metaobjects.generator.RunAware;
import com.metaobjects.generator.GeneratorIOWriter;
import com.metaobjects.generator.direct.MultiFileDirectGeneratorBase;
import com.metaobjects.generator.writer.CodeWriter;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.generator.util.CrudPermissions;
import com.metaobjects.generator.util.OperationWalk;
import com.metaobjects.generator.util.RestSurfaceGate;
import com.metaobjects.object.AppendOnly;
import com.metaobjects.object.MetaObject;
import com.metaobjects.source.MetaSource;
import com.metaobjects.source.RdbSource;
import com.metaobjects.validator.MetaValidator;
import static com.metaobjects.generator.spring.SpringNaming.firstRdbSource;

import java.io.IOException;
import java.io.OutputStream;
import java.io.PrintWriter;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import com.metaobjects.generator.util.TenancyRefusal;
import com.metaobjects.generator.util.GeneratedFileWriter;

/**
 * Generator: one Spring Web MVC {@code @RestController} Java file per
 * {@code object.entity} that has a {@code source.rdb} child with
 * {@code @kind="table"} (writable; the default). View and materializedView
 * kinds are skipped (read-only — would need a separate read-only
 * controller); storedProc and tableFunction kinds are skipped (no
 * controller-codegen story today).
 *
 * <p>Targets <strong>Spring Boot 3.x / Java 21</strong>, Spring Web MVC
 * (not WebFlux). Generated controllers carry no compile-time MetaObjects
 * dependency: only Spring + the matching generated {@code <Entity>Dto} +
 * {@code <Entity>Repository} need to be on the classpath at run time.</p>
 *
 * <p>Conforms to the cross-port REST API contract
 * (see {@code docs/features/api-contract.md}):</p>
 * <ul>
 *   <li>Routes: {@code /api/<entity-plural-lowercase>}
 *       (e.g. {@code /api/authors}).</li>
 *   <li>5 CRUD verbs: GET list, GET by id, POST create, PATCH + PUT update,
 *       DELETE.</li>
 *   <li>{@code ?withCount=1} switches list response to
 *       {@code { rows, total }}.</li>
 *   <li>{@code ?sort=field:asc|desc} parsed via a static per-entity allowlist
 *       (HTTP 400 on unknown field).</li>
 *   <li>{@code ?limit=N&offset=N} pagination with defaults
 *       (limit=50, offset=0).</li>
 *   <li>HTTP 404 envelope: {@code { "error": "not_found" }}.</li>
 *   <li>HTTP 400 envelope: {@code { "error": "invalid_<thing>" }}.</li>
 * </ul>
 *
 * <p>FR-009 filter operators ({@code eq / ne / gt / gte / lt / lte / in /
 * like / isNull}) ship via the {@code <Entity>FilterAllowlist} constant
 * emitted by {@link SpringFilterAllowlistGenerator} plus the runtime
 * {@code FilterParser} helper — the list handler validates the
 * {@code filter[<field>][<op>]=<value>} grammar against the allowlist and
 * passes a {@code List<FilterPredicate>} down to the repository.</p>
 *
 * <p>The generated controller delegates to the {@code <Entity>Repository}
 * interface emitted by {@link SpringRepositoryGenerator}, which the
 * consumer implements with their persistence layer of choice (Spring Data
 * JPA / jOOQ / plain JDBC).</p>
 *
 * <p>Layout (ADR-0063): the controller is written through a {@link SpringJavaWriter}. The
 * imports are collected and sorted by the writer, fixed code is written as it reads with
 * {@code text()}, and every member of the generated class comes from its own protected
 * {@code write*} method, so an owned copy (or a subclass) changes one handler by overriding
 * one method.</p>
 *
 * <p>Args:</p>
 * <ul>
 *   <li>{@code outputDir} (required): output directory root.</li>
 *   <li>{@code runtimePackage} (optional): package the output imports its helper runtime
 *       from; defaults to {@link #RUNTIME_PACKAGE}.</li>
 * </ul>
 */
public class SpringControllerGenerator extends MultiFileDirectGeneratorBase<MetaObject> implements RunAware {

    /**
     * The package the emitted code imports its helper runtime from ({@code FilterParser},
     * {@code PatchValidationException}, …). {@code mvn metaobjects:eject} copies that runtime
     * into the adopter's module and rewrites THIS line of the ejected copy to name it, so an
     * owned generator's output imports the owned runtime. Keep it on one line.
     */
    public static final String RUNTIME_PACKAGE = "com.metaobjects.generator.spring.runtime";

    /** Generator arg overriding {@link #RUNTIME_PACKAGE} — for a packaged generator whose
     *  output must use the same owned runtime copy as an ejected neighbour. */
    public static final String ARG_RUNTIME_PACKAGE = "runtimePackage";

    /**
     * The most rows a report list answers when no {@link #ARG_REPORT_MAX_ROWS} is given; the same
     * default in every port. With no {@code limit} a report answers every row up to the cap and
     * is refused above it, never truncated.
     */
    public static final int DEFAULT_REPORT_MAX_ROWS = 10_000;

    /** Generator arg: the row cap of a served report's list route (default
     *  {@link #DEFAULT_REPORT_MAX_ROWS}). One row more than the cap, or a {@code limit} above
     *  it, answers {@code 400 {"error": "report_too_large", "maxRows": N}}. Reports only. */
    public static final String ARG_REPORT_MAX_ROWS = "reportMaxRows";

    /** Generator arg: which fields a list route sorts on. {@code all} (the default) is every field
     *  with an order; {@code declared} is the model's own choice, {@code @sortable} where declared,
     *  else {@code @filterable}. */
    public static final String ARG_LIST_SORT = "listSort";
    public static final String LIST_SORT_ALL = "all";
    public static final String LIST_SORT_DECLARED = "declared";

    private boolean declaredSort;

    /** The list handler parameters, one per continuation line of its signature. */
    /** A report reads its page bounds as text: it has its own refusals for them. */
    protected static final String PARAM_LIMIT = "@RequestParam(required = false) String limit";
    protected static final String PARAM_OFFSET = "@RequestParam(required = false) String offset";
    protected static final String PARAM_WITH_COUNT = "@RequestParam(required = false, name = \"withCount\") Integer withCount";
    protected static final String PARAM_REQUEST = "HttpServletRequest request";

    /** The line that closes a write handler's {@code try} and opens its constraint catch ({@link #writeConstraintCatch}). */
    protected static final String CATCH_RUNTIME = "} catch (RuntimeException e) {";

    /** The 404 body every by-id miss answers. */
    protected static final String NOT_FOUND_RESPONSE =
        "ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of(\"error\", \"not_found\"))";

    protected int reportMaxRows = DEFAULT_REPORT_MAX_ROWS;

    /**
     * Whether a {@code report-export} generator ({@link EmitsReportExport}) is in this run, as
     * {@link #setRun} reports it. A served report's list route then also answers
     * {@code ?format=csv|json|xml} (the "Report export" section of
     * {@code docs/features/api-contract.md}); the handler reads its cap from the generated
     * {@code <Report>Export.MAX_ROWS}, so the cap is set once, on {@code report-export}
     * ({@code maxRows}). Without one the generated routes are byte-identical to a project
     * without the feature. Only the objects a wired export generator covers
     * ({@link EmitsReportExport#exportsList}) call an export module. The two caps never both apply to one request: with {@code ?format}
     * the export cap governs and {@code report_too_large} never answers; without it
     * {@link #ARG_REPORT_MAX_ROWS} is untouched.
     */
    protected boolean reportExport = false;

    private Collection<? extends Generator> run = List.of();

    @Override
    public void setRun(Collection<? extends Generator> run) {
        this.run = run;
        reportExport = EmitsReportExport.includedIn(run);
    }

    /** Whether a wired {@code report-export} generator writes an export module for {@code object}. */
    protected boolean exportCovers(MetaObject object) {
        return EmitsReportExport.covers(run, object);
    }

    /** The runtime package this run's output imports ({@link #ARG_RUNTIME_PACKAGE}). */
    protected String runtimePackage = RUNTIME_PACKAGE;

    private static final Logger LOG = LoggerFactory.getLogger(SpringControllerGenerator.class);

    @Override
    protected Class<MetaObject> getFilterClass() {
        return MetaObject.class;
    }

    protected MetaDataLoader loader;

    /**
     * The entity whose controller is being written, when its table holds a credential; {@code null}
     * otherwise. Set with the controller's {@code hidden} list and read by {@link #writeConstraintCatch}.
     */
    protected String redactAs;

    /**
     * Whether the rows the controller being written reads are whole-table rows of a hierarchy that
     * renames a field. Such a row has model names only, so a body is bound to the DTO of its subtype
     * and a reply is written from that DTO ({@code toSubtypeDto} / {@code fromSubtypeDto}).
     */
    protected boolean subtypeRows;

    /** Whether the controller being written sends rows with a renamed field, its own or a relationship target's. */
    protected boolean renamedRows;
    protected String timerEntity;
    protected boolean timerHasRefusal;

    protected interface TimedClose extends AutoCloseable {
        @Override void close();
    }

    protected boolean timersEnabled(MetaObject entity) {
        return loader != null ? loader.getRoot().getTimersSettings().generate() : TimersSettings.of(entity).generate();
    }

    protected TimedClose timedBody(SpringJavaWriter w, String op) {
        if (timerEntity == null) return () -> {};
        w.line("CallTimers.Scope __t = CallTimers.openLayer(" + javaLiteral(timerEntity) + ", " + javaLiteral(op) + ");");
        CodeWriter.Block t = w.block("try {", "} catch (Throwable __e) {");
        return () -> {
            t.close();
            try (CodeWriter.Block c = w.block("", "} finally {")) {
                w.line("if (!(__e instanceof ListQuery.Unsupported"
                    + (timerHasRefusal ? " || __e instanceof ServiceRefusal __r && __r.status() < 500" : "")
                    + ")) __t.fail();");
                w.line("throw __e;");
            }
            try (CodeWriter.Block f = w.bodyBlock()) {
                w.line("__t.close();");
            }
        };
    }

    @Override
    public void execute(MetaDataLoader loader) {
        TenancyRefusal.refuseDataAccess(this, loader);
        parseArgs();
        runtimePackage = getArg(ARG_RUNTIME_PACKAGE, RUNTIME_PACKAGE);
        reportMaxRows = Integer.parseInt(getArg(ARG_REPORT_MAX_ROWS, String.valueOf(DEFAULT_REPORT_MAX_ROWS)));
        String listSort = getArg(ARG_LIST_SORT, LIST_SORT_ALL);
        if (!LIST_SORT_ALL.equals(listSort) && !LIST_SORT_DECLARED.equals(listSort)) {
            throw new GeneratorException(ARG_LIST_SORT + " must be " + LIST_SORT_ALL + " or " + LIST_SORT_DECLARED
                + ", not " + listSort);
        }
        declaredSort = LIST_SORT_DECLARED.equals(listSort);
        this.loader = loader;
        Path outRoot = Paths.get(outDir.getAbsolutePath());
        boolean guardRequired = loader.getRoot().getApiSettings().isGuardRequired();
        Set<String> guardedPackages = new LinkedHashSet<>();
        for (MetaObject declared : loader.getMetaObjects()) {
            redactAs = null;
            subtypeRows = false;
            timerEntity = null;
            timerHasRefusal = false;
            if (!isSelected(declared)) continue;
            // FR-044: a served report is emitted from its read model; any other report
            // has no shape and emits nothing.
            MetaObject entity = RestSurfaceGate.restShapeOf(declared);
            if (entity == null) continue;
            if (com.metaobjects.generator.util.GeneratorUtil.isAbstract(entity)) continue;
            renamedRows = RestSurfaceGate.sendsRenamedRows(entity, loader);
            // FR-017 TPH: a subtype is folded into its base's single table + base controller —
            // it emits no standalone controller (it carries no own source.rdb either, so the
            // table guard below also excludes it; this is the explicit, model-driven guard).
            if (TphPlan.isTphSubtype(entity)) continue;
            RdbSource sourceRdb = firstRdbSource(entity);
            if (sourceRdb == null) continue;
            if (!appliesTo(entity)) {
                // Same shape (persisted, non-abstract, has an rdb source) but a kind with no
                // controller story — log why no controller is emitted, then skip.
                logSkip(entity.getName(), sourceRdb.getEffectiveKind());
                continue;
            }
            if (guardRequired) guardedPackages.add(SpringNaming.splitFqn(entity.getName())[0]);
            // F22 — a view-only projection gets a READ-ONLY controller: reads served, every
            // write verb answering the cross-port 405 envelope. A served report (FR-044)
            // takes the same path and, having no identity, comes out keyless.
            if (RestSurfaceGate.isReadOnly(entity)) {
                emitReadOnly(entity, outRoot);
                continue;
            }
            // FR-017 TPH: a discriminator base emits ONE controller mounting the polymorphic
            // collection routes plus a full per-subtype CRUD set scoped by the discriminator.
            TphPlan.Plan tph = TphPlan.planFor(entity, loader);
            if (tph != null) emitTph(entity, tph, outRoot);
            else emit(entity, outRoot);
        }
        for (String pkg : guardedPackages) {
            writeActorsFile(outRoot, pkg);
        }
    }

    /** Read the project's {@code api} block from the loaded root (synthetic shapes like {@code ReportReadModel} have no parent). */
    protected ApiSettings apiSettingsOf(MetaObject entity) {
        return loader != null ? loader.getRoot().getApiSettings() : ApiSettings.of(entity);
    }

    /** Write the per-package {@code Actors.java} interface, byte-identical to {@code service-routes}. */
    protected void writeActorsFile(Path outRoot, String pkg) {
        try {
            Path outFile = outRoot.resolve(pkg.replace('.', '/')).resolve("Actors.java");
            GeneratedFileWriter.write(outFile, SpringNaming.renderActors(pkg));
        } catch (IOException e) {
            throw new GeneratorException("failed writing Actors.java for package " + pkg + ": " + e, e);
        }
    }

    /**
     * True iff this generator emits a {@code @RestController} for {@code entity} —
     * a WRITABLE object (a concrete table-kind {@code object.entity}, or a write-through
     * entity), a READ-ONLY view-kind {@code object.projection} (F22) or a served
     * {@code object.report} (FR-044, emitted from {@link RestSurfaceGate#restShapeOf}). Ask
     * {@link RestSurfaceGate#isReadOnly(MetaObject)} which of the two shapes is emitted.
     *
     * <p>The predicate itself lives in {@link RestSurfaceGate} and is SHARED with
     * {@link SpringGeneratorSupport#repositoryAppliesTo(MetaObject)} and
     * {@link SpringFilterAllowlistGenerator#appliesTo(MetaObject)} — not merely equal to
     * them. The controller NAMES the repository and the allowlist, so a gate widened in
     * one copy and not the others emits a controller importing types nothing generated,
     * and {@code generate} still exits 0. There is no {@code @emitRoutes}-style opt-out
     * attribute today — emission is driven purely by the shape.</p>
     */
    public static boolean appliesTo(MetaObject entity) {
        return RestSurfaceGate.emitsRestSurface(entity);
    }

    protected void logSkip(String entityName, String kind) {
        if (MetaSource.KIND_VIEW.equals(kind) || MetaSource.KIND_MATERIALIZED_VIEW.equals(kind)) {
            LOG.debug("skipping controller for {} — source.rdb @kind='{}' is read-only", entityName, kind);
        } else if (MetaSource.KIND_STORED_PROC.equals(kind)) {
            LOG.debug("skipping controller for {} — source.rdb @kind='storedProc' has no controller story today",
                entityName);
        } else {
            LOG.warn("skipping controller for {} — source.rdb @kind='{}' has no controller generator yet",
                entityName, kind);
        }
    }

    // -----------------------------------------------------------------------
    // The file: writer, imports, class head, write.
    // -----------------------------------------------------------------------

    /** The writer one controller file is written with, set to its package. */
    protected SpringJavaWriter newWriter(String pkg) {
        SpringJavaWriter w = new SpringJavaWriter();
        if (!pkg.isEmpty()) w.packageName(pkg);
        return w;
    }

    /** A class of the helper runtime, by its qualified name in {@link #runtimePackage}. */
    protected String runtimeType(String simpleName) {
        return runtimePackage + "." + simpleName;
    }

    /** The imports of a WRITABLE controller (vanilla and single-table hierarchy alike). */
    protected void useWritableImports(SpringJavaWriter w) {
        useWritableImports(w, true);
    }

    /** As {@link #useWritableImports(SpringJavaWriter)}, omitting item-route-only imports when {@code !hasItem}. */
    protected void useWritableImports(SpringJavaWriter w, boolean hasItem) {
        w.use("com.fasterxml.jackson.databind.JsonNode");
        w.use("com.fasterxml.jackson.databind.ObjectMapper");
        w.use(runtimeType("ConstraintErrors"));
        if (hasItem) w.use(runtimeType("PatchValidationException"));
        w.use(runtimeType("UnreadableBody"));
        w.use(runtimeType("UnknownBodyKeys"));
        w.use(runtimeType("ValidationIssues"));
        // The escape the PATCH loop applies to each assigned key before naming a Bean
        // Validation property — see RecordComponentNames for why it is needed at run time.
        if (hasItem) w.use(runtimeType("RecordComponentNames"));
        w.use("org.springframework.http.HttpStatus");
        w.use("org.springframework.http.ResponseEntity");
        if (hasItem) w.use("org.springframework.web.bind.annotation.DeleteMapping");
        w.use("org.springframework.web.bind.annotation.GetMapping");
        if (hasItem) w.use("org.springframework.web.bind.annotation.PathVariable");
        w.use("org.springframework.web.bind.annotation.PostMapping");
        w.use("org.springframework.web.bind.annotation.RequestBody");
        w.use("org.springframework.web.bind.annotation.RequestMapping");
        if (hasItem) w.use("org.springframework.web.bind.annotation.RequestMethod");
        w.use("org.springframework.web.bind.annotation.RequestParam");
        w.use("org.springframework.web.bind.annotation.RestController");
        useFilterImports(w);
        if (reportExport) {
            w.use(runtimeType("ReportExport"));
            w.use("org.springframework.http.MediaType");
        }
        w.use("jakarta.servlet.http.HttpServletRequest");
        w.use("jakarta.validation.Validator");
        useCollectionImports(w);
    }

    /** The imports of a READ-ONLY controller (projection or served report). */
    protected void useReadOnlyImports(SpringJavaWriter w, MetaObject entity, boolean hasItem) {
        w.use("org.springframework.http.HttpStatus");
        w.use("org.springframework.http.ResponseEntity");
        w.use("org.springframework.web.bind.annotation.GetMapping");
        if (hasItem) w.use("org.springframework.web.bind.annotation.PathVariable");
        w.use("org.springframework.web.bind.annotation.PostMapping");
        w.use("org.springframework.web.bind.annotation.RequestMapping");
        if (hasItem) w.use("org.springframework.web.bind.annotation.RequestMethod");
        w.use("org.springframework.web.bind.annotation.RequestParam");
        w.use("org.springframework.web.bind.annotation.RestController");
        useFilterImports(w);
        if (reportExport) {
            w.use(runtimeType("ReportExport"));
            w.use("org.springframework.http.MediaType");
        }
        w.use("jakarta.servlet.http.HttpServletRequest");
        useCollectionImports(w);
    }

    protected void useFilterImports(SpringJavaWriter w) {
        w.use(runtimeType("ListMarker"));
        w.use(runtimeType("ListQuery"));
        w.use(runtimeType("ListQueryParser"));
        w.use(runtimeType("ListQueryRules"));
    }

    protected void useCollectionImports(SpringJavaWriter w) {
        w.use("java.util.List");
        w.use("java.util.Map");
        w.use("java.util.Set");
    }

    /** Runtime imports added when {@code api.guard: required}. */
    protected void useGuardImports(SpringJavaWriter w) {
        w.use(runtimeType("PermissionRequest"));
        w.use(runtimeType("ServiceRefusal"));
    }

    /** The {@code <Stem>Policy<A>} type for {@code entity}'s metadata package. */
    protected static String policyTypeOf(MetaObject entity) {
        return OperationWalk.serviceStem(CrudPermissions.effectivePackage(entity)) + "Policy<A>";
    }

    /** The Javadoc paragraph telling an adopter where the routes' authentication belongs. */
    protected List<String> authDoc(String routeBase, boolean readOnly) {
        return authDoc(routeBase, readOnly, false, null);
    }

    /** The Javadoc paragraph for an open or guarded controller. */
    protected List<String> authDoc(String routeBase, boolean readOnly, boolean guarded, String policyStem) {
        List<String> out = new ArrayList<>();
        if (guarded) {
            out.add("<p>Auth: every route asks {@link " + policyStem + "Policy} for its derived permission");
            out.add("({@code <package>.<Entity>.<verb>}) using the actor resolved by {@link Actors},");
            out.add("answering 401 {@code unauthenticated} when no actor is present and 403 {@code forbidden}");
            out.add("when the policy refuses. Register both as Spring beans (the context fails to start");
            out.add("without them).");
            out.add("A row-ownership rule (\"only the owner may read this row\") is not enforced here —");
            if (readOnly) {
                out.add("declare an owner-scoped {@code operation.query} with {@code @permission} (served by");
                out.add("{@code service} and {@code service-routes}) whose body filters by {@code ctx.actor()}.");
            } else {
                out.add("declare an owner-scoped {@code operation.query} or {@code operation.command} with");
                out.add("{@code @permission} (served by {@code service} and {@code service-routes}) whose body");
                out.add("filters by {@code ctx.actor()}.");
            }
            out.add("Component scan mounts this controller even if nothing wires it. Exclude the entity in");
            out.add("this generator's pom {@code <filters>} (e.g. {@code <filter>!pkg::Entity</filter>}),");
            out.add("regenerate, and delete this file if it is still on disk.");
            return out;
        }
        if (readOnly) {
            out.add("<p>Auth: these read endpoints are unauthenticated. Require authentication for this path");
            out.add("in your Spring Security config, e.g. {@code http.authorizeHttpRequests(a ->");
        } else {
            out.add("<p>Auth: these endpoints are unauthenticated. Require authentication for this path in");
            out.add("your Spring Security config, e.g. {@code http.authorizeHttpRequests(a ->");
        }
        out.add("a.requestMatchers(\"" + routeBase + "/**\").authenticated())}.");
        out.add("A row-ownership rule (\"only the owner may read this row\") can't be expressed in path");
        if (readOnly) {
            out.add("config — declare an owner-scoped {@code operation.query} with {@code @permission}");
            out.add("(served by {@code service} and {@code service-routes}) whose body filters by");
            out.add("{@code ctx.actor()}.");
        } else {
            out.add("config — declare an owner-scoped {@code operation.query} or {@code operation.command}");
            out.add("with {@code @permission} (served by {@code service} and {@code service-routes}) whose");
            out.add("body filters by {@code ctx.actor()}.");
        }
        out.add("Component scan mounts this controller even if nothing wires it. Exclude the entity in");
        out.add("this generator's pom {@code <filters>} (e.g. {@code <filter>!pkg::Entity</filter>}),");
        out.add("regenerate, and delete this file if it is still on disk.");
        return out;
    }

    /** The class Javadoc, its two annotations and its opening line; the caller closes the block. */
    protected CodeWriter.Block openControllerClass(SpringJavaWriter w, List<String> doc, String routeBase,
                                                   String controllerName) {
        return openControllerClass(w, doc, routeBase, controllerName, false);
    }

    /** As {@link #openControllerClass(SpringJavaWriter, List, String, String)}, generic over {@code <A>} when guarded. */
    protected CodeWriter.Block openControllerClass(SpringJavaWriter w, List<String> doc, String routeBase,
                                                   String controllerName, boolean guarded) {
        w.doc(doc.toArray(new String[0]));
        w.line("@RestController");
        w.line("@RequestMapping(\"" + routeBase + "\")");
        return w.block("public class " + controllerName + (guarded ? "<A>" : "") + " {");
    }

    /** Emit {@code requirePermission(permission, request);} when {@code permission} is non-null. */
    protected void writePermissionCheck(SpringJavaWriter w, String permission) {
        if (permission != null) {
            w.line("requirePermission(" + javaLiteral(permission) + ", request);");
        }
    }

    /** The permission-check helper and {@link ServiceRefusal} exception handler of a guarded controller. */
    protected void writeGuardHelpers(SpringJavaWriter w) {
        w.text("""
            private void requirePermission(String permission, HttpServletRequest request) {
                A actor = actors.actorOf(request);
                if (!policy.allows(new PermissionRequest<>(permission, actor, null, null))) {
                    throw actor == null ? ServiceRefusal.unauthenticated() : ServiceRefusal.forbidden();
                }
            }

            @org.springframework.web.bind.annotation.ExceptionHandler(ServiceRefusal.class)
            public ResponseEntity<?> onRefusal(ServiceRefusal e) {
                return ResponseEntity.status(e.status()).body(e.body());
            }
            """);
        w.blank();
    }

    /** Write the finished controller through the shared write path. */
    protected void writeControllerFile(MetaObject entity, Path outRoot, String pkg, String controllerName,
                                       SpringJavaWriter w, String failureContext) {
        try {
            Path outFile = outRoot.resolve(pkg.replace('.', '/')).resolve(controllerName + ".java");
            GeneratedFileWriter.write(outFile, w.toString(), entity);
        } catch (IOException e) {
            throw new GeneratorException(
                "failed writing " + failureContext.replace("{file}", controllerName + ".java") + ": " + e, e);
        }
    }

    // -----------------------------------------------------------------------
    // The WRITABLE controller.
    // -----------------------------------------------------------------------

    protected void emit(MetaObject entity, Path outRoot) {
        String[] split = SpringNaming.splitFqn(entity.getName());
        String pkg = split[0];
        String shortName = split[1];
        String dtoName = SpringNaming.dtoName(shortName);
        String repoName = SpringNaming.repositoryName(shortName);
        String controllerName = SpringNaming.controllerName(shortName);
        String routeBase = SpringNaming.controllerPath(entity);
        // PK type derived from identity.primary (uuid → java.util.UUID, long → Long, …);
        // a hard-coded Long made Spring 400 every uuid-keyed by-id request.
        String pkType = SpringTypeMapper.primaryKeyJavaType(entity);

        // Sort allowlist: FilterOps.supportsFiltering is the CANONICAL, cross-port answer to
        // "can this subtype be ordered" — the same band `@sortable` borrows, and the same one
        // the loader checks in ValidationPhase.validateSortableHasSupportedSubtype. Asking it
        // here instead of hand-listing the exclusions means the generated allowlist cannot
        // drift from what the loader accepts, and a new band-less subtype needs no edit.
        // (object and map are the band-less subtypes today: a map is one jsonb column holding
        // a JSON object, so ORDER BY over it sorts by jsonb collation — meaningless as an
        // ordering, and a 400 on the ports that reject it.)
        List<String> sortFields = sortableFields(entity);

        ApiSettings api = apiSettingsOf(entity);
        boolean guarded = api.isGuardRequired();
        String policyStem = OperationWalk.serviceStem(CrudPermissions.effectivePackage(entity));

        boolean hasItem = !RestSurfaceGate.hasCompositeKey(entity);
        SpringJavaWriter w = newWriter(pkg);
        useWritableImports(w, hasItem);
        if (guarded) useGuardImports(w);
        timerEntity = timersEnabled(entity) ? entity.getName() : null;
        timerHasRefusal = guarded;
        if (timerEntity != null) w.use("com.metaobjects.timers.CallTimers");
        List<String> doc = new ArrayList<>();
        doc.add("GENERATED — REST controller for " + shortName + " entity. Implements the cross-port API contract.");
        if (!hasItem) {
            doc.add("");
            doc.add(compositeKeyDoc(entity, repoName, routeBase, hasDeclaredM2m(entity)));
        }
        doc.add("");
        doc.addAll(authDoc(routeBase, false, guarded, policyStem));
        try (CodeWriter.Block cls = openControllerClass(w, doc, routeBase, controllerName, guarded)) {
            // Sort allowlist — static per-entity Set. Field-prefixed inner constant keeps it
            // private to this controller (no cross-file collision risk).
            writeSortAllowlist(w, entity, sortFields);
            writeUnsupportedQueryHandler(w);
            writeServerOwnedOnCreate(w, entity);
            writeKnownFields(w, api, new ArrayList<>(entity.getMetaFields()));
            // #484: the credential fields this entity's rows carry, hidden from every response body.
            List<String> hidden = SpringGeneratorSupport.credentialNames(entity);
            redactAs = hidden.isEmpty() ? null : shortName;
            List<SpringM2mSupport.M2mNav> navs = SpringM2mSupport.resolve(entity, loader);
            boolean redacts = !hidden.isEmpty() || navs.stream().anyMatch(n -> !targetCredentials(entity, n).isEmpty());
            SpringGeneratorSupport.refuseSentSecrets("\"" + shortName + "\"", entity, hidden);

            // Repository wiring — constructor injection (Spring's recommended idiom; avoids
            // field-injection magic, plays well with final fields + final test seams). The
            // ObjectMapper (Spring's configured bean) binds the FR-035 patch body's per-field
            // values via <Entity>Patch.fromJson, so the same wire codecs apply as on create.
            // FR-036: the injected jakarta Validator runs the DTO's field constraints over HTTP
            // (POST validates the whole DTO; PATCH validates each present value) so a constraint
            // violation returns the cross-port {"error":"validation"} envelope, not Spring's default.
            writeWritableConstructor(w, controllerName, repoName, guarded ? policyTypeOf(entity) : null);
            writeUnreadableBodyHandler(w);
            if (guarded) writeGuardHelpers(w);
            if (redacts) writeRedactHelpers(w);

            // GET (list) — pagination + sort + withCount + withMore + withNext + FR-009 filter operators.
            writeListHandler(w, shortName, dtoName, repoName, hidden, api.pagination(),
                guarded ? CrudPermissions.permission(entity, CrudPermissions.VERB_LIST) : null,
                exportCovers(entity), routeBase);
            // GET /{id} — single by primary key (single-column keys only).
            if (hasItem) {
                writeGetByIdHandler(w, pkType, hidden,
                    guarded ? CrudPermissions.permission(entity, CrudPermissions.VERB_GET) : null);
            }
            boolean appendOnly = AppendOnly.isAppendOnly(entity, loader.getRoot());
            writeCreateHandler(w, entity, dtoName, repoName, api, hidden,
                guarded ? CrudPermissions.permission(entity, CrudPermissions.VERB_CREATE) : null);
            if (hasItem) {
                if (appendOnly) {
                    writeAppendOnlyRejects(w, "", "rejectItemWrite", pkType);
                } else {
                    writeUpdateHandler(w, entity, shortName, dtoName, pkType, api, hidden,
                        guarded ? CrudPermissions.permission(entity, CrudPermissions.VERB_UPDATE) : null);
                    writeDeleteHandler(w, pkType,
                        guarded ? CrudPermissions.permission(entity, CrudPermissions.VERB_DELETE) : null);
                }
                for (SpringM2mSupport.M2mNav nav : navs) {
                    writeM2mHandler(w, entity, nav, pkType, api.pagination(),
                        guarded ? CrudPermissions.m2mTargetListPermission(entity, nav.relationName()) : null);
                }
                if (appendOnly) writeAppendOnlyMethodNotAllowed(w);
                if (!navs.isEmpty()) writeParseBound(w);
            }
        }
        writeControllerFile(entity, outRoot, pkg, controllerName, w, "{file} for entity " + entity.getName());
    }

    /**
     * The three injected fields and the constructor of a writable controller: the repository,
     * the ObjectMapper (binds each present PATCH value) and the jakarta Validator.
     */
    protected void writeWritableConstructor(SpringJavaWriter w, String controllerName, String repoName) {
        writeWritableConstructor(w, controllerName, repoName, null);
    }

    /** As {@link #writeWritableConstructor(SpringJavaWriter, String, String)}, also injecting policy and actors when guarded. */
    protected void writeWritableConstructor(SpringJavaWriter w, String controllerName, String repoName,
                                            String policyType) {
        w.line("private final " + repoName + " repository;");
        w.line("private final ObjectMapper objectMapper;");
        w.line("private final Validator validator;");
        if (policyType != null) {
            w.line("private final " + policyType + " policy;");
            w.line("private final Actors<A> actors;");
        }
        w.blank();
        if (policyType == null) {
            try (CodeWriter.Block b = w.block(
                    "public " + controllerName + "(" + repoName + " repository, ObjectMapper objectMapper, Validator validator) {")) {
                w.text("""
                    this.repository = repository;
                    this.objectMapper = objectMapper;
                    this.validator = validator;
                    """);
            }
        } else {
            w.line("public " + controllerName + "(" + repoName + " repository, ObjectMapper objectMapper, Validator validator,");
            w.continuation(policyType + " policy, Actors<A> actors) {");
            try (CodeWriter.Block b = w.bodyBlock()) {
                w.text("""
                    this.repository = repository;
                    this.objectMapper = objectMapper;
                    this.validator = validator;
                    this.policy = java.util.Objects.requireNonNull(policy, "policy");
                    this.actors = java.util.Objects.requireNonNull(actors, "actors");
                    """);
            }
        }
        w.blank();
    }

    /**
     * POST — create. FR-036: bind the raw DTO (no @Valid, whose default 400 body is NOT the
     * cross-port envelope and does not even fire under the standaloneSetup test harness) and
     * validate it EXPLICITLY with the injected Validator, emitting {"error":"validation"} on
     * any field-constraint violation BEFORE persisting.
     */
    protected void writeCreateHandler(SpringJavaWriter w, MetaObject entity, String dtoName, String repoName,
                                      ApiSettings api, List<String> hidden) {
        writeCreateHandler(w, entity, dtoName, repoName, api, hidden, null);
    }

    protected void writeCreateHandler(SpringJavaWriter w, MetaObject entity, String dtoName, String repoName,
                                      ApiSettings api, List<String> hidden, String permission) {
        w.line("@PostMapping");
        // A create body that omits a field with a literal @default binds @default, as every
        // other port's create shape does. The DTO is a record, which cannot default a component,
        // so the handler binds the raw body, fills the absent defaulted fields, and then binds the
        // DTO (an explicit value, null included, is kept). An entity with no such field keeps the
        // direct DTO binding, byte-identical.
        List<MetaField> components = SpringGeneratorSupport.dtoComponentFields(entity);
        SpringGeneratorSupport.WriteGroupResolution createGroup =
            SpringGeneratorSupport.resolveWriteGroup(entity, com.metaobjects.screens.MetaGroup.NAME_CREATE);
        SpringGeneratorSupport.checkCreateGroupRequiredFields(entity, createGroup);
        List<String> defaultPuts = createDefaultPuts(entity, components);
        // api.unknownFields = reject (the default) binds the raw body too: the undeclared keys are
        // read off the JSON itself, so the answer does not depend on how the host's ObjectMapper
        // treats an unknown property.
        boolean bindsRaw = !defaultPuts.isEmpty() || api.rejectsUnknownFields() || createGroup.explicit();
        String reqParam = permission != null ? ", HttpServletRequest request" : "";
        String head = bindsRaw
            ? "public ResponseEntity<?> create(@RequestBody JsonNode body" + reqParam + ") {"
            : "public ResponseEntity<?> create(@RequestBody " + dtoName + " dto" + reqParam + ") {";
        try (CodeWriter.Block m = w.block(head); TimedClose __tb = timedBody(w, "create")) {
            writePermissionCheck(w, permission);
            if (bindsRaw) writeFillDefaults(w, dtoName, defaultPuts, api.rejectsUnknownFields(),
                allowedWireKeys(entity, createGroup.allowedFields()));
            // #484: a @formExclude / credential value is IGNORED (never rejected): the DTO is rebuilt
            // without it, so the column is left to the repository's default.
            // Also dropped (never rejected): a server-generated primary key, a readOnly field and a derived
            // field, none of which a client may set on create.
            writeStripWriteDenied(w, dtoName, components, createDeniedNames(entity, components));
            // A caller does not supply server-owned columns, so a @NotNull on one must not reject
            // the request. The DTO is BOTH the request and the response body, so `id` carries
            // @NotNull because it is @required in the RESPONSE — while being identity.primary
            // @generation:uuid, i.e. a column the database defaults and the caller must not invent.
            // Validating the whole DTO therefore made every POST a 400 for any entity whose PK is
            // @required, and the only "workaround" was a client-invented primary key.
            //
            // The TPH create path has always applied this rule, through
            // SpringGeneratorSupport.settableFields ("the PK is auto-generated and the discriminator is
            // injected from the URL, so neither is validated from the body") — which is why a TPH
            // entity POSTed fine while a vanilla one did not. This is the vanilla path adopting the
            // same rule, so the two write surfaces finally agree.
            //
            // validator.validate(dto) is KEPT rather than narrowed to per-property validateValue:
            // it is what cascades @Valid into nested value objects. The violations are FILTERED,
            // and only by TOP-LEVEL property name — a nested path like "labels[0].code" can never
            // match, so cascaded constraints still reject.
            // Every violation is listed (never just the first): the issues are collected, then answered once.
            if (serverOwnedOnCreate(entity).isEmpty() && databaseFilledOnCreate(entity).isEmpty()) {
                w.line("ValidationIssues __issues = new ValidationIssues().addViolations(validator.validate(dto));");
            } else {
                w.text("""
                    ValidationIssues __issues = new ValidationIssues()
                            .addViolationsExcept(validator.validate(dto), SERVER_OWNED_ON_CREATE);
                    """);
                // Only the absence is forgiven: a value the caller did send keeps every constraint.
                for (MetaField f : databaseFilledOnCreate(entity)) {
                    SpringNaming.FieldNames fn = SpringNaming.fieldNamesOf(f);
                    w.line("if (dto." + fn.member() + "() != null) __issues.addAt(validator.validateValue(" + dtoName + ".class, \""
                        + fn.member() + "\", dto." + fn.member() + "()), " + fn.jsonLit() + ");");
                }
            }
            writeCreateViewValidation(w, entity, components, createGroup);
            writeIssuesVerdict(w);
            // Issue #203: honor @autoSet — stamp EVERY onCreate AND onUpdate column with now() before
            // persisting (the caller's value is ignored; a fresh row's updated_at equals its created_at).
            // The stamp is a static helper on the DTO record; entities with no @autoSet field call
            // repository.create(dto) verbatim (byte-identical to the pre-#203 handler).
            String createArg = SpringGeneratorSupport.hasAutoSetFields(entity)
                ? dtoName + ".stampForInsert(dto)" : "dto";
            try (CodeWriter.Block t = w.block("try {", CATCH_RUNTIME)) {
                w.line(dtoName + " saved = repository.create(" + createArg + ");");
                w.line("return ResponseEntity.status(HttpStatus.CREATED).body(" + redactOne("saved", hidden) + ");");
            }
            writeConstraintCatch(w);
        }
        w.blank();
    }

    /**
     * PATCH + PUT — single handler (per API contract; same body shape both verbs).
     * Both verbs MUST be expressed on one @RequestMapping with method={PATCH, PUT}.
     * Stacking @PatchMapping + @PutMapping on the same method does NOT register both
     * in Spring MVC — only one composed @RequestMapping per method is honored, so the
     * other verb 405s. (Surfaced by the SP-F generated-controller HTTP lane.)
     * FR-035 present-key PATCH: bind the RAW JsonNode (not the @Valid full DTO, which
     * conflates absent with null and 400s an omitted @required field), build the
     * presence-tracked <Entity>Patch, and delegate to repository.patch. An explicit
     * null clears a nullable column; an explicit null on a @required field throws
     * PatchValidationException → 400 {"error":"validation"}. update(id, dto) stays on
     * the interface for programmatic full-DTO use.
     */
    protected void writeUpdateHandler(SpringJavaWriter w, MetaObject entity, String shortName, String dtoName,
                                      String pkType, ApiSettings api, List<String> hidden) {
        writeUpdateHandler(w, entity, shortName, dtoName, pkType, api, hidden, null);
    }

    protected void writeUpdateHandler(SpringJavaWriter w, MetaObject entity, String shortName, String dtoName,
                                      String pkType, ApiSettings api, List<String> hidden, String permission) {
        String patchName = SpringNaming.patchName(shortName);
        String reqParam = permission != null ? ", HttpServletRequest request" : "";
        w.line("@RequestMapping(value = \"/{id}\", method = { RequestMethod.PATCH, RequestMethod.PUT })");
        try (CodeWriter.Block m = w.block(
                "public ResponseEntity<?> update(@PathVariable " + pkType + " id, @RequestBody JsonNode body" + reqParam + ") {");
             TimedClose __tb = timedBody(w, "update")) {
            writePermissionCheck(w, permission);
            writeUnknownFieldsGuard(w, api);
            List<MetaField> settable = SpringGeneratorSupport.settableFields(entity);
            writePatchBinding(w, patchName, dtoName, settable);
            writeUpdateViewValidation(w, entity, settable,
                SpringGeneratorSupport.resolveWriteGroup(entity, com.metaobjects.screens.MetaGroup.NAME_UPDATE));
            // Program D (spec section 0): validateValue does NOT cascade @Valid into a nested value
            // object's own constraints, so validate each PRESENT VO element EXPLICITLY. The property's
            // OWN constraints (@NotNull on a @required column, present-null tristate) are already
            // covered above / in <Entity>Patch.fromJson; this closes the nested-constraint gap (e.g. a
            // Marker.label over @maxLength, or null on a @required nested member) with a 400.
            writeValueObjectValidation(w, entity);
            writePatchVerdict(w);
            // Issue #203: honor @autoSet onUpdate — bump every onUpdate column to now() on EVERY partial
            // update (the model value is ignored; the server owns the timestamp), injected AFTER the
            // caller's present values are validated and BEFORE delegating so a PATCH that omits the
            // timestamp still bumps it. onCreate columns are never touched here (created_at is immutable).
            if (SpringGeneratorSupport.hasOnUpdateFields(entity)) {
                w.line("patch.stampAutoSetOnUpdate();");
            }
            try (CodeWriter.Block t = w.block("try {", CATCH_RUNTIME)) {
                w.line("return repository.patch(id, patch)");
                w.continuation(".<ResponseEntity<?>>map(" + okMapper(hidden) + ")");
                w.continuation(".orElseGet(() -> " + NOT_FOUND_RESPONSE + ");");
            }
            writeConstraintCatch(w);
        }
        w.blank();
    }

    /** DELETE — 204 on success, 404 envelope on miss. */
    protected void writeDeleteHandler(SpringJavaWriter w, String pkType) {
        writeDeleteHandler(w, pkType, null);
    }

    protected void writeDeleteHandler(SpringJavaWriter w, String pkType, String permission) {
        String reqParam = permission != null ? ", HttpServletRequest request" : "";
        w.line("@DeleteMapping(\"/{id}\")");
        try (CodeWriter.Block m = w.block("public ResponseEntity<?> delete(@PathVariable " + pkType + " id" + reqParam + ") {");
             TimedClose __tb = timedBody(w, "delete")) {
            writePermissionCheck(w, permission);
            try (CodeWriter.Block t = w.block("try {", CATCH_RUNTIME)) {
                w.text("""
                    if (repository.delete(id)) {
                        return ResponseEntity.noContent().build();
                    }
                    """);
                w.line("return " + NOT_FOUND_RESPONSE + ";");
            }
            writeConstraintCatch(w);
        }
        w.blank();
    }

    /**
     * FR-018 M:N traversal — GET /{id}/<relationName> exposes each
     * @cardinality:"many" + @through relationship as a sub-resource of the source,
     * returning the related target rows. The source URL segment is the entity name
     * pluralized (handled by @RequestMapping above); the relation segment is the
     * relationship name. Related-row order is not contractual. The repository finder
     * traverses the junction (hetero / directed self-join / symmetric union-on-read).
     */
    protected void writeM2mHandler(SpringJavaWriter w, MetaObject source, SpringM2mSupport.M2mNav nav, String pkType) {
        writeM2mHandler(w, source, nav, pkType, null, null);
    }

    protected void writeM2mHandler(SpringJavaWriter w, MetaObject source, SpringM2mSupport.M2mNav nav, String pkType,
                                   String permission) {
        writeM2mHandler(w, source, nav, pkType, null, permission);
    }

    protected void writeM2mHandler(SpringJavaWriter w, MetaObject source, SpringM2mSupport.M2mNav nav, String pkType,
                                   ApiSettings.Pagination page, String permission) {
        long maxLimit = page != null ? page.maxLimit() : ApiSettings.DEFAULT_MAX_PAGE_LIMIT;
        String finder = SpringGeneratorSupport.m2mFinderName(nav.relationName());
        String navCall = "repository." + finder + "(id" + SpringGeneratorSupport.targetSubtypeCallArg(nav) + ", fetchLimit, actualOffset)";
        List<String> targetHidden = targetCredentials(source, nav);
        boolean namesPerSubtype = targetRenames(source, nav);
        refuseTargetSecrets(source, nav, targetHidden);
        String reqParam = permission != null ? ", HttpServletRequest request" : "";
        w.line("@GetMapping(\"/{id}/" + nav.relationName() + "\")");
        try (CodeWriter.Block m = w.block("public ResponseEntity<?> "
                + finder + "(@PathVariable " + pkType + " id, "
                + "@RequestParam(required = false) String limit, "
                + "@RequestParam(required = false) String offset" + reqParam + ") {");
             TimedClose __tb = timedBody(w, nav.relationName())) {
            writePermissionCheck(w, permission);
            writeM2mBounds(w, maxLimit);
            try (CodeWriter.Block b = w.block("if (requestedLimit != null && requestedLimit == 0) {")) {
                w.line("return ResponseEntity.ok(List.of());");
            }
            long capPlusOne = Math.min(maxLimit + 1L, Integer.MAX_VALUE);
            w.line("int fetchLimit = requestedLimit != null ? requestedLimit : " + capPlusOne + ";");
            w.line("List<" + nav.targetDtoType() + "> rows = " + navCall + ";");
            try (CodeWriter.Block b = w.block("if (requestedLimit == null && rows.size() > " + maxLimit + ") {")) {
                w.line("return ResponseEntity.badRequest().body(" + limitTooLargeBodyExpr(maxLimit) + ");");
            }
            w.line("return ResponseEntity.ok(" + redactAll(rowsReply(namesPerSubtype), targetHidden) + ");");
        }
        w.blank();
    }

    /**
     * The head of a PATCH handler: bind the body to the presence-tracked patch and validate each
     * PRESENT value against the DTO's field constraints, collecting EVERY issue into
     * {@code __issues} (a bind failure lists all its problems, and the values that did bind are
     * still validated). Per-field and NOT a whole-bean validate, which would fire {@code @NotNull}
     * on ABSENT fields; {@code validateValue} skips null for {@code @Size}/{@code @Pattern} and a
     * non-required field carries no {@code @NotNull}, so a present-null-clears composes cleanly.
     * Leaves {@code __assigned} (the bound values) and {@code __patch} (null after a bind failure)
     * for {@link #writePatchVerdict}.
     */
    protected void writePatchBinding(SpringJavaWriter w, String patchName, String dtoName) {
        writePatchBinding(w, patchName, dtoName, List.of());
    }

    protected void writePatchBinding(SpringJavaWriter w, String patchName, String dtoName, List<MetaField> settable) {
        w.line("ValidationIssues __issues = new ValidationIssues();");
        w.line(patchName + " __patch = null;");
        w.line("Map<String, Object> __assigned;");
        try (CodeWriter.Block t = w.block("try {", "} catch (PatchValidationException e) {")) {
            w.line("__patch = " + patchName + ".fromJson(body, objectMapper);");
            w.line("__assigned = __patch.assignedValues();");
        }
        try (CodeWriter.Block c = w.bodyBlock()) {
            w.text("""
                __issues.addPatchFailure(e);
                __assigned = e.assignedValues();
                """);
        }
        List<String> wireEntries = new ArrayList<>();
        for (MetaField sf : settable) {
            SpringNaming.FieldNames fn = SpringNaming.fieldNamesOf(sf);
            if (!fn.json().equals(fn.model())) {
                wireEntries.add("Map.entry(" + javaLiteral(fn.model()) + ", " + fn.jsonLit() + ")");
            }
        }
        if (wireEntries.isEmpty()) {
            try (CodeWriter.Block f = w.block("for (Map.Entry<String, Object> __e : __assigned.entrySet()) {")) {
                w.line("__issues.addAt(validator.validateValue(" + dtoName
                    + ".class, RecordComponentNames.escape(__e.getKey()), __e.getValue()), __e.getKey());");
            }
        } else {
            w.line("Map<String, String> __wireNames = Map.ofEntries(" + String.join(", ", wireEntries) + ");");
            try (CodeWriter.Block f = w.block("for (Map.Entry<String, Object> __e : __assigned.entrySet()) {")) {
                w.line("__issues.addAt(validator.validateValue(" + dtoName
                    + ".class, RecordComponentNames.escape(__e.getKey()), __e.getValue()), "
                    + "__wireNames.getOrDefault(__e.getKey(), __e.getKey()));");
            }
        }
    }

    /** The end of the PATCH validation: answer every collected issue at once, else expose {@code patch}. */
    protected void writePatchVerdict(SpringJavaWriter w) {
        writeIssuesVerdict(w);
        w.line("final var patch = __patch;");
    }

    /** Answer the collected {@code __issues} with a 400 when there are any. */
    protected void writeIssuesVerdict(SpringJavaWriter w) {
        w.text("""
            if (!__issues.isEmpty()) {
                return ResponseEntity.badRequest().body(__issues.body());
            }
            """);
    }

    /**
     * Program D — per-value-object nested-validation guards in a PATCH handler, one per
     * {@code field.object @storage:jsonb} column (spec section 0), reading the BOUND values from
     * {@code __assigned}. A present single VO value is validated whole; a present array is validated
     * element-by-element. Skips null (present-null clears / is caught upstream) so the tristate
     * composes. Every violation is collected into {@code __issues}, its path the field's wire name
     * then the element index or key then the member. Writes nothing for an entity with no
     * value-object columns, keeping non-VO controllers byte-identical.
     */
    protected void writeValueObjectValidation(SpringJavaWriter w, MetaObject entity) {
        for (ObjectField vf : SpringGeneratorSupport.valueObjectJsonbFields(entity)) {
            SpringNaming.FieldNames fn = SpringNaming.fieldNamesOf(vf);
            String modelLit = javaLiteral(fn.model());
            String wireLit = fn.jsonLit();
            if (vf.isArrayType()) {
                writeAssignedElementLoop(w, modelLit, wireLit);
            } else {
                try (CodeWriter.Block b = w.block("if (__assigned.get(" + modelLit + ") != null) {")) {
                    w.line("__issues.addViolations(validator.validate(__assigned.get(" + modelLit + ")), " + wireLit + ");");
                }
            }
        }
        // A field.map @objectRef carries the same nested value objects, and the POST path
        // cascades into them via @Valid on the DTO component. PATCH validates field-by-field
        // with validateValue, which does NOT cascade — so without this the two write paths
        // disagree for maps where they agree for field.object, and a PATCH could write a
        // nested value object POST rejects. The map's VALUES are the beans (keys are strings).
        writeValueObjectMapValidation(w, entity);
    }

    /** The map-of-value-object part of {@link #writeValueObjectValidation}, for a TPH subtype's PATCH. */
    protected void writeValueObjectMapValidation(SpringJavaWriter w, MetaObject entity) {
        for (MetaField vf : SpringGeneratorSupport.valueObjectMapFields(entity)) {
            SpringNaming.FieldNames fn = SpringNaming.fieldNamesOf(vf);
            writeAssignedMapLoop(w, javaLiteral(fn.model()), fn.jsonLit());
        }
    }

    /** The element-wise validation of a present array-of-value-object {@code __assigned} entry. */
    protected void writeAssignedElementLoop(SpringJavaWriter w, String name) {
        writeAssignedElementLoop(w, javaLiteral(name), javaLiteral(name));
    }

    protected void writeAssignedElementLoop(SpringJavaWriter w, String modelLit, String wireLit) {
        try (CodeWriter.Block b = w.block("if (__assigned.get(" + modelLit + ") instanceof java.util.Collection<?> __c) {")) {
            w.line("int __i = 0;");
            try (CodeWriter.Block f = w.block("for (Object __el : __c) {")) {
                w.line("if (__el != null) __issues.addViolations(validator.validate(__el), " + wireLit + ", __i);");
                w.line("__i++;");
            }
        }
    }

    /** The value-wise validation of a present map-of-value-object {@code __assigned} entry. */
    protected void writeAssignedMapLoop(SpringJavaWriter w, String name) {
        writeAssignedMapLoop(w, javaLiteral(name), javaLiteral(name));
    }

    protected void writeAssignedMapLoop(SpringJavaWriter w, String modelLit, String wireLit) {
        try (CodeWriter.Block b = w.block("if (__assigned.get(" + modelLit + ") instanceof Map<?, ?> __m) {")) {
            try (CodeWriter.Block f = w.block("for (Map.Entry<?, ?> __en : __m.entrySet()) {")) {
                w.line("if (__en.getValue() != null) __issues.addViolations(validator.validate(__en.getValue()), "
                    + wireLit + ", String.valueOf(__en.getKey()));");
            }
        }
    }

    /**
     * The map-of-value-object validation for a body bound as the union {@code <Base>Dto}, whose
     * accessors are plain (no {@code hasX()} tristate). Used by the TPH per-subtype CREATE path,
     * where absent and null are already indistinguishable on the bound DTO, so a null check is
     * the whole guard.
     *
     * <p>#362: without this the TPH create validated a {@code field.map @objectRef} with
     * {@code validateValue}, which applies the property's own constraints and does NOT cascade
     * {@code @Valid} into the map's values — so a posted
     * {@code {"labels": {"k": {...invalid...}}}} was accepted and written.
     */
    protected void writeMapValueValidationLoop(SpringJavaWriter w, String accessorExpr, String wireName) {
        try (CodeWriter.Block b = w.block("if (" + accessorExpr + " != null) {")) {
            try (CodeWriter.Block f = w.block("for (var __en : " + accessorExpr + ".entrySet()) {")) {
                w.line("if (__en.getValue() != null) __issues.addViolations(validator.validate(__en.getValue()), \""
                    + SpringGeneratorSupport.escapeJavaString(wireName) + "\", String.valueOf(__en.getKey()));");
            }
        }
    }

    // -----------------------------------------------------------------------
    // The READ-ONLY controller.
    // -----------------------------------------------------------------------

    /**
     * F22 — emit the READ-ONLY {@code @RestController} for a view-only
     * {@code object.projection}: GET list + GET by id, with {@code POST} on the collection
     * and {@code PATCH} / {@code PUT} / {@code DELETE} on the item each answering
     * {@code 405 {"error": "method_not_allowed"}}.
     *
     * <p>405 and not 404: the resource plainly exists — the same path answers GET — and a
     * 404 would tell a caller the collection is absent when it is merely not writable. The
     * verbs are mounted EXPLICITLY rather than left to Spring, which answers an unmatched
     * method on a matched path with its own error body and would put a fifth body shape on
     * a wire the other four ports spell one way. PUT is among them because the writable
     * controller serves it; the verb a projection forgets to refuse is the one that falls
     * through to a 404 — which is exactly what TypeScript did until this corpus caught it.
     * {@code message} is free prose and is deliberately not part of the asserted contract.</p>
     *
     * <p>A SEPARATE assembly rather than {@code if (writable)} branches through
     * {@link #emit(MetaObject, Path)}. That method carries create/update DTO validation, the
     * FR-035 present-key tristate, {@code @autoSet} stamping, the FR-037 frozen-field strip
     * and constraint-error classification — every one of which is meaningless here, and
     * threading a flag through all of them is how a read-only surface drifts into carrying
     * write machinery it can never run. What the two genuinely share (the list + get
     * handlers, the sort allowlist, parseSort) they share by calling the same writers.</p>
     *
     * <p>The item verbs follow the item GET. A projection's identity is OPTIONAL
     * (ADR-0028), and a keyless one mounts no {@code /{id}} read — so it refuses only the
     * collection verb, rather than advertising an address it never serves.</p>
     *
     * <p>FR-044: a served {@code object.report} is emitted here too, from its read model.
     * A report has no identity at all, so it is always the keyless shape: the list, the
     * collection 405, and no {@code /{id}} mapping of any verb.</p>
     */
    protected void emitReadOnly(MetaObject entity, Path outRoot) {
        // What the javadoc and the 405 message call this object. Free prose on the wire
        // (`message` is not part of the asserted contract), but it must not call a report
        // a projection.
        String noun = SpringNaming.readOnlyNoun(entity);
        String[] split = SpringNaming.splitFqn(entity.getName());
        String pkg = split[0];
        String shortName = split[1];
        String dtoName = SpringNaming.dtoName(shortName);
        String repoName = SpringNaming.repositoryName(shortName);
        String controllerName = SpringNaming.controllerName(shortName);
        String routeBase = SpringNaming.controllerPath(entity);
        boolean hasItem = RestSurfaceGate.hasItemRoute(entity);
        String pkType = SpringTypeMapper.primaryKeyJavaType(entity);
        boolean report = com.metaobjects.generator.util.GeneratorUtil.isReport(entity);

        List<String> sortFields = sortableFields(entity);

        ApiSettings api = apiSettingsOf(entity);
        boolean guarded = api.isGuardRequired();
        String policyStem = OperationWalk.serviceStem(CrudPermissions.effectivePackage(entity));

        SpringJavaWriter w = newWriter(pkg);
        useReadOnlyImports(w, entity, hasItem);
        if (guarded) useGuardImports(w);
        timerEntity = timersEnabled(entity) ? entity.getName() : null;
        timerHasRefusal = guarded;
        if (timerEntity != null) w.use("com.metaobjects.timers.CallTimers");
        List<String> doc = new ArrayList<>();
        doc.add("GENERATED — READ-ONLY REST controller for the " + shortName + " " + noun + ".");
        if (!report) {
            if (RestSurfaceGate.hasCompositeKey(entity)) {
                doc.add("Implements the cross-port API contract: GET list; POST answers");
                doc.add("405 {\"error\": \"method_not_allowed\"}.");
                doc.add("");
                doc.add(compositeKeyDoc(entity, repoName, routeBase, false));
            } else {
                doc.add("Implements the cross-port API contract: GET list + GET by id; every write");
                doc.add("verb answers 405 {\"error\": \"method_not_allowed\"}.");
            }
        } else {
            doc.add("Implements the cross-port API contract: GET list; POST answers");
            doc.add("405 {\"error\": \"method_not_allowed\"}. A report has no identity, so no item");
            doc.add("route is mounted.");
        }
        doc.add("");
        doc.addAll(authDoc(routeBase, true, guarded, policyStem));
        try (CodeWriter.Block cls = openControllerClass(w, doc, routeBase, controllerName, guarded)) {
            writeSortAllowlist(w, entity, sortFields);
            writeUnsupportedQueryHandler(w);

            // #484: a projection field that inherits a credential (view.password) is hidden from its
            // rows. A served report is covered too: a derived column over a credential is a credential.
            List<String> hidden = SpringGeneratorSupport.credentialNames(entity);
            if (!report) SpringGeneratorSupport.refuseSentSecrets("\"" + shortName + "\"", entity, hidden);
            writeReadOnlyConstructor(w, controllerName, repoName, !hidden.isEmpty(),
                guarded ? policyTypeOf(entity) : null);
            if (guarded) writeGuardHelpers(w);
            if (!hidden.isEmpty()) writeRedactHelpers(w);

            if (report) {
                writeReportListHandler(w, shortName, dtoName, repoName, reportMaxRows, exportCovers(entity), routeBase, hidden,
                    guarded ? CrudPermissions.permission(entity, CrudPermissions.VERB_LIST) : null);
            } else {
                writeListHandler(w, shortName, dtoName, repoName, hidden, api.pagination(),
                    guarded ? CrudPermissions.permission(entity, CrudPermissions.VERB_LIST) : null,
                    exportCovers(entity), routeBase);
            }
            if (hasItem) {
                writeGetByIdHandler(w, pkType, hidden,
                    guarded ? CrudPermissions.permission(entity, CrudPermissions.VERB_GET) : null);
            }
            writeRejectWrites(w, hasItem, pkType);
            writeMethodNotAllowed(w, noun);
                    }
        writeControllerFile(entity, outRoot, pkg, controllerName, w, "{file} for " + noun + " " + entity.getName());
    }

    /**
     * Repository wiring of a read-only controller — constructor injection, the read-only seam
     * only. No ObjectMapper and no Validator: nothing here binds a request body, so injecting
     * either would make a consumer wire beans this controller can never use. Redaction needs
     * the ObjectMapper, so it is injected ONLY when a row hides a credential (#484).
     */
    protected void writeReadOnlyConstructor(SpringJavaWriter w, String controllerName, String repoName,
                                            boolean redacts) {
        writeReadOnlyConstructor(w, controllerName, repoName, redacts, null);
    }

    /** As {@link #writeReadOnlyConstructor(SpringJavaWriter, String, String, boolean)}, also injecting policy and actors when guarded. */
    protected void writeReadOnlyConstructor(SpringJavaWriter w, String controllerName, String repoName,
                                            boolean redacts, String policyType) {
        w.line("private final " + repoName + " repository;");
        if (redacts) {
            w.line("private final com.fasterxml.jackson.databind.ObjectMapper objectMapper;");
        }
        if (policyType != null) {
            w.line("private final " + policyType + " policy;");
            w.line("private final Actors<A> actors;");
        }
        w.blank();
        List<String> params = new ArrayList<>();
        params.add(repoName + " repository");
        if (redacts) params.add("com.fasterxml.jackson.databind.ObjectMapper objectMapper");
        if (policyType != null) {
            params.add(policyType + " policy");
            params.add("Actors<A> actors");
        }
        try (CodeWriter.Block b = w.block("public " + controllerName + "(" + String.join(", ", params) + ") {")) {
            if (redacts) w.line("this.objectMapper = objectMapper;");
            w.line("this.repository = repository;");
            if (policyType != null) {
                w.line("this.policy = java.util.Objects.requireNonNull(policy, \"policy\");");
                w.line("this.actors = java.util.Objects.requireNonNull(actors, \"actors\");");
            }
        }
        w.blank();
    }

    /**
     * The 405 mappings of a read-only controller: POST on the collection and, when an item route
     * is mounted, PATCH / PUT / DELETE on the item. One mapping serves all three item verbs: the
     * bodies are identical and only the verb NAME differs, which the request carries. Stacking
     * {@code @PatchMapping} + {@code @PutMapping} on one method does NOT register both in Spring
     * MVC (see {@link #writeUpdateHandler}), so the method= list is the form that works.
     */
    protected void writeRejectWrites(SpringJavaWriter w, boolean hasItem, String pkType) {
        w.text("""
            @PostMapping
            public ResponseEntity<?> create() {
                return methodNotAllowed("POST");
            }
            """);
        w.blank();
        if (hasItem) {
            w.line("@RequestMapping(value = \"/{id}\", method = { RequestMethod.PATCH, RequestMethod.PUT, RequestMethod.DELETE })");
            try (CodeWriter.Block m = w.block(
                    "public ResponseEntity<?> rejectItemWrite(@PathVariable " + pkType + " id, HttpServletRequest request) {")) {
                w.line("return methodNotAllowed(request.getMethod());");
            }
            w.blank();
        }
    }

    /** The {@code methodNotAllowed} helper the 405 mappings answer through. */
    protected void writeMethodNotAllowed(SpringJavaWriter w, String noun) {
        try (CodeWriter.Block m = w.block("private static ResponseEntity<?> methodNotAllowed(String verb) {")) {
            w.line("return ResponseEntity.status(HttpStatus.METHOD_NOT_ALLOWED)");
            w.continuation(".body(Map.of(\"error\", \"method_not_allowed\",");
            w.deeper(4, () -> w.line("\"message\", verb + \" is not supported on a " + noun + " (read-only).\"));"));
        }
        w.blank();
    }

    /** ADR-0074: 405 mapping for PATCH / PUT / DELETE on an append-only entity's item route. */
    protected void writeAppendOnlyRejects(SpringJavaWriter w, String pathPrefix, String methodName, String pkType) {
        w.line("@RequestMapping(value = \"" + pathPrefix + "/{id}\", method = { RequestMethod.PATCH, RequestMethod.PUT, RequestMethod.DELETE })");
        try (CodeWriter.Block m = w.block(
                "public ResponseEntity<?> " + methodName + "(@PathVariable " + pkType + " id, HttpServletRequest request) {")) {
            w.line("return methodNotAllowed(request.getMethod());");
        }
        w.blank();
    }

    /** ADR-0074: 405 envelope helper for an append-only controller. */
    protected void writeAppendOnlyMethodNotAllowed(SpringJavaWriter w) {
        try (CodeWriter.Block m = w.block("private static ResponseEntity<?> methodNotAllowed(String verb) {")) {
            w.line("return ResponseEntity.status(HttpStatus.METHOD_NOT_ALLOWED)");
            w.continuation(".body(Map.of(\"error\", \"method_not_allowed\",");
            w.deeper(4, () -> w.line("\"message\", verb + \" is not supported on an append-only entity.\"));"));
        }
        w.blank();
    }

    // -----------------------------------------------------------------------
    // Writers shared by the WRITABLE controller (emit) and the READ-ONLY one
    // (emitReadOnly): a read-only projection serves the same list + get + sort
    // surface a table entity does, and the F22 change must not be able to reword
    // one of them and not the other.
    //
    // emitTph() keeps its own handlers. A TPH base's list and get are DISCRIMINATOR-
    // scoped and its parseSort names a different repository type, so they are not the
    // same writer wearing a flag.
    // -----------------------------------------------------------------------

    /**
     * The sortable fields' JSON names: those whose subtype can be ORDERED at all.
     * {@code FilterOps.supportsFiltering} is the canonical cross-port answer — the same
     * band {@code @sortable} borrows and the loader checks in
     * {@code ValidationPhase.validateSortableHasSupportedSubtype} — so the generated
     * allowlist cannot drift from what the loader accepts, and a new band-less subtype
     * needs no edit here. (object and map are the band-less subtypes today: a map is one
     * jsonb column holding a JSON object, so ORDER BY over it sorts by jsonb collation —
     * meaningless as an ordering, and a 400 on the ports that reject it.)
     */
    protected static List<String> sortableFields(MetaObject entity) {
        List<String> sortFields = new ArrayList<>();
        // #484: a served report's credential column is not sortable: ordering by it is an oracle.
        List<String> credentials = com.metaobjects.generator.util.GeneratorUtil.isReport(entity)
            ? SpringGeneratorSupport.credentialNames(entity) : List.of();
        for (MetaField field : entity.getMetaFields()) {
            if (!FilterOps.supportsFiltering(field.getSubType())) continue;
            if (credentials.contains(field.getName())) continue;
            // A credential (view.password) is never sortable: the order would leak the hidden value.
            if (SpringGeneratorSupport.isCredentialField(field)) continue;
            // A derived report field over an array is not sortable (a map has no band above).
            if (com.metaobjects.generator.util.GeneratorUtil.isReport(entity) && (field.isArrayType() || field instanceof com.metaobjects.field.MapField)) continue;
            sortFields.add(SpringNaming.fieldNamesOf(field).json());
        }
        return sortFields;
    }

    /** {@code names} as a comma-separated list of Java string literals. */
    protected static String quotedList(Collection<String> names) {
        List<String> out = new ArrayList<>(names.size());
        for (String n : names) out.add(javaLiteral(n));
        return String.join(", ", out);
    }

    /**
     * The controller's {@code LIST_RULES}: the generated filter allowlist's rules, with the
     * sort allowlist of the {@link #ARG_LIST_SORT} choice.
     */
    protected void writeSortAllowlist(SpringJavaWriter w, MetaObject owner, List<String> sortFields) {
        writeListRules(w, owner, owner, sortFields, "");
        writeIdentityConstants(w, owner);
    }

    /** One {@code LIST_RULES<suffix>} constant over the allowlist's {@code RULES<suffix>}, ordered by the fields of {@code sortOwner}. */
    private void writeListRules(SpringJavaWriter w, MetaObject owner, MetaObject sortOwner, List<String> sortFields,
                                String suffix) {
        String rules = SpringNaming.filterAllowlistName(SpringNaming.splitFqn(owner.getName())[1]) + ".RULES" + suffix;
        if (declaredSort) {
            w.line("private static final ListQueryRules LIST_RULES" + suffix + " = " + rules + ";");
            w.blank();
        } else {
            List<String> quoted = new ArrayList<>(sortFields.size());
            for (String f : sortFields) quoted.add(javaLiteral(f));
            w.line("private static final ListQueryRules LIST_RULES" + suffix + " = " + rules + ".withSorts(");
            w.continuation("List.of(" + String.join(", ", quoted) + "),");
            writeSortDefaultOrders(w, sortOwner, sortFields);
        }
    }

    /** Primary-identity and non-null field lists for multi-sort tie-breaking and keyset markers. */
    protected void writeIdentityConstants(SpringJavaWriter w, MetaObject owner) {
        boolean isReport = com.metaobjects.generator.util.GeneratorUtil.isReport(owner);
        List<String> identity = new ArrayList<>();
        if (!isReport) {
            com.metaobjects.identity.PrimaryIdentity pk = owner.getPrimaryIdentity();
            if (pk != null && pk.getFields() != null) {
                for (String pkField : pk.getFields()) {
                    if (owner.hasMetaField(pkField)) {
                        identity.add(pkField);
                    } else {
                        for (MetaField f : owner.getMetaFields()) {
                            boolean matches = false;
                            for (com.metaobjects.MetaData s = f.getSuperData(); s != null; s = s.getSuperData()) {
                                if (pkField.equals(s.getShortName())) { matches = true; break; }
                            }
                            if (matches) { identity.add(f.getName()); break; }
                        }
                    }
                }
            }
        }
        Set<String> idSet = new java.util.LinkedHashSet<>(identity);
        List<String> nonNull = new ArrayList<>();
        for (MetaField f : owner.getMetaFields()) {
            if (SpringGeneratorSupport.isRequired(f) || idSet.contains(f.getName())) {
                nonNull.add(f.getName());
            }
        }
        w.line("private static final List<String> IDENTITY_FIELDS = List.of("
            + quotedList(identity) + ");");
        w.line("private static final Set<String> NON_NULL_FIELDS = Set.of(" + quotedList(nonNull) + ");");
        w.blank();
    }

    /** A list request the repository refuses before reading answers {@code 400} with its envelope. */
    protected void writeUnsupportedQueryHandler(SpringJavaWriter w) {
        w.text("""
            @org.springframework.web.bind.annotation.ExceptionHandler(ListQuery.Unsupported.class)
            public ResponseEntity<?> onUnsupportedQuery(ListQuery.Unsupported e) {
                return ResponseEntity.badRequest().body(e.body());
            }
            """);
        w.blank();
    }

    /** A path id that cannot be the key's type answers {@code 400 {"error":"invalid_id"}}. */
    protected void writePathKeyHandler(SpringJavaWriter w) {
        w.text("""
            @org.springframework.web.bind.annotation.ExceptionHandler(org.springframework.web.method.annotation.MethodArgumentTypeMismatchException.class)
            public ResponseEntity<?> onArgumentType(org.springframework.web.method.annotation.MethodArgumentTypeMismatchException e) {
                if (!e.getParameter().hasParameterAnnotation(org.springframework.web.bind.annotation.PathVariable.class)) throw e;
                return ResponseEntity.badRequest().body(java.util.Map.of("error", "invalid_id"));
            }
            """);
        w.blank();
    }

    /**
     * ADR-0019 Amendment 1 (W2/W3): a body Jackson cannot bind (a malformed or out-of-range
     * decimal, a wrong JSON type) answers {@code 400 {"error":"validation","field":...}}, the
     * cross-port validation envelope, rather than Spring's default body.
     */
    protected void writeUnreadableBodyHandler(SpringJavaWriter w) {
        writePathKeyHandler(w);
        w.text("""
            @org.springframework.web.bind.annotation.ExceptionHandler(org.springframework.http.converter.HttpMessageNotReadableException.class)
            public ResponseEntity<?> onUnreadableBody(org.springframework.http.converter.HttpMessageNotReadableException e) {
                return ResponseEntity.badRequest().body(UnreadableBody.envelope(e));
            }
            """);
        w.blank();
    }

    /** The head of a GET handler whose parameters are one per continuation line; returns its body scope. */
    protected CodeWriter.Block openHandler(SpringJavaWriter w, String name, List<String> params) {
        w.line("public ResponseEntity<?> " + name + "(");
        for (int i = 0; i < params.size(); i++) {
            w.continuation(params.get(i) + (i < params.size() - 1 ? "," : ") {"));
        }
        return w.bodyBlock();
    }

    /** Parse the query string into {@code parsed}, answering a refusal through {@code badRequest}. */
    protected void writeQueryParse(SpringJavaWriter w, String parseCall, String badRequest) {
        w.line("ListQueryParser.Result parsed = ListQueryParser." + parseCall + ";");
        try (CodeWriter.Block b = w.block("if (parsed.error() != null) {")) {
            w.line("return " + badRequest + "parsed.error());");
        }
    }

    /** Parse, resolve effective sort + keyset marker, and leave {@code query} and {@code effectiveSort} in scope. */
    protected void writeListQueryCore(SpringJavaWriter w, String parseArgs, String badRequest) {
        writeQueryParse(w, "parse(" + parseArgs + ")", badRequest);
        w.line("ListQuery query = parsed.query();");
        try (CodeWriter.Block b = w.block("if (IDENTITY_FIELDS.isEmpty() && (query.withNext() || query.after() != null)) {")) {
            w.line("return " + badRequest + "ListQueryParser.noIdentity(query.after() != null ? \"after\" : \"withNext\"));");
        }
        w.line("List<ListQuery.Sort> effectiveSort = ListQueryParser.effectiveSort(query.sort(), IDENTITY_FIELDS);");
        w.line("List<Object> afterValues = null;");
        try (CodeWriter.Block b = w.block("if (query.after() != null) {")) {
            w.line("afterValues = ListMarker.decode(query.after(), effectiveSort, NON_NULL_FIELDS, LIST_RULES);");
            try (CodeWriter.Block c = w.block("if (afterValues == null) {")) {
                w.line("return " + badRequest + "ListQueryParser.brokenMarker(query.after()));");
            }
        }
        w.line("query = query.withSortAndAfter(effectiveSort, afterValues);");
    }

    /** The {@code format} parameter a list route declares when an export generator is wired. */
    protected static final String PARAM_FORMAT = "@RequestParam(required = false, name = \"format\") String format";

    /**
     * The {@code format} branch of a list handler: {@code json} is the list's own answer, any
     * other value goes to {@code exportCall}, or is refused when the list has no export.
     */
    protected void writeFormatBranch(SpringJavaWriter w, String exportCall) {
        try (CodeWriter.Block b = w.block("if (format != null && !\"json\".equals(format)) {")) {
            w.line("return " + (exportCall != null
                ? exportCall
                : "ResponseEntity.badRequest().body(ReportExport.invalidUnexportedFormat())") + ";");
        }
    }

    /**
     * Read one page through {@code fetch} (the call's text up to its {@code ListQuery} argument) and
     * answer the rows, or the paged envelope the request asked for. {@code wantCount} is the
     * expression that reads {@code withCount}, or null when the route answers no total.
     */
    protected void writePageAnswer(SpringJavaWriter w, String dtoName, String fetch, String wantCount, String ok,
                                   List<String> hidden) {
        w.line("int actualOffset = query.offset() != null ? (int) Math.min(query.offset(), Integer.MAX_VALUE) : 0;");
        w.line("boolean wantNext = query.withNext() || query.after() != null;");
        w.line("boolean needMore = query.withMore() || wantNext;");
        w.line("int fetchLimit = needMore ? actualLimit + 1 : actualLimit;");
        w.line("List<" + dtoName + "> fetched = " + fetch + "query.page(fetchLimit, actualOffset));");
        w.line("boolean hasMore = needMore && fetched.size() > actualLimit;");
        w.line("List<" + dtoName + "> rows = hasMore ? fetched.subList(0, actualLimit) : fetched;");
        if (wantCount != null) w.line("boolean wantCount = " + wantCount + ";");
        String plain = (wantCount != null ? "!wantCount && " : "") + "!query.withMore() && !wantNext";
        try (CodeWriter.Block b = w.block("if (" + plain + ") {")) {
            w.line("return " + ok + redactAll(rowsReply(subtypeRows), hidden) + ");");
        }
        w.line("Long total = " + (wantCount != null ? "wantCount ? repository.count(query.withoutAfter()) : null" : "null") + ";");
        w.line("String next = wantNext ? (hasMore && !rows.isEmpty() ? ListMarker.encode(rows.get(rows.size() - 1), effectiveSort) : null) : null;");
        w.line("return " + ok + "ListMarker.pageBody(" + redactAll(rowsReply(subtypeRows), hidden)
            + ", total, query.withMore() ? hasMore : null, wantNext, next));");
    }

    /** The {@code badRequest} / {@code ok} helpers of a controller whose list route also answers a download. */
    protected void writeJsonResponseHelpers(SpringJavaWriter w) {
        w.text("""
            private static ResponseEntity<Object> badRequest(Object body) {
                return ResponseEntity.badRequest().contentType(MediaType.APPLICATION_JSON).body(body);
            }

            private static ResponseEntity<Object> ok(Object body) {
                return ResponseEntity.ok().contentType(MediaType.APPLICATION_JSON).body(body);
            }
            """);
        w.blank();
    }

    /**
     * GET (list) — pagination + multi-sort + withCount + withMore + withNext/after + CSV export + FR-009 filters.
     */
    protected void writeListHandler(SpringJavaWriter w, String shortName, String dtoName, String repoName,
                                    List<String> hidden, ApiSettings.Pagination page, String permission,
                                    boolean export, String routeBase) {
        List<String> params = new ArrayList<>();
        if (export) {
            params.add("@RequestParam(required = false, name = \"withCount\") String withCount");
        } else {
            params.add(PARAM_WITH_COUNT);
        }
        if (reportExport) params.add(PARAM_FORMAT);
        params.add(PARAM_REQUEST);
        w.line("@GetMapping");
        try (CodeWriter.Block m = openHandler(w, "list", params); TimedClose __tb = timedBody(w, "list")) {
            writePermissionCheck(w, permission);
            if (reportExport) writeFormatBranch(w, export ? "exportCsv(format, withCount, request)" : null);
            String bad = export ? "badRequest(" : "ResponseEntity.badRequest().body(";
            String ok = export ? "ok(" : "ResponseEntity.ok(";
            writeListQueryCore(w, "request.getQueryString(), LIST_RULES" + (reportExport ? ", \"format\"" : ""), bad);
            writeLimit(w, page);
            writePageAnswer(w, dtoName, "repository.list(",
                export
                    ? "\"1\".equals(withCount) || \"true\".equalsIgnoreCase(withCount)"
                    : "withCount != null && withCount == 1",
                ok, hidden);
        }
        w.blank();
        if (export && routeBase != null) {
            writeEntityCsvExportHandler(w, "exportCsv", shortName + "Export", dtoName, routeBase, "repository.list(",
                "LIST_RULES");
            writeJsonResponseHelpers(w);
        }
    }

    /** Entity/projection {@code GET ?format=csv} export handler reusing the shared {@code report-export} writer and cap. */
    protected void writeEntityCsvExportHandler(SpringJavaWriter w, String method, String exportName, String dtoName,
                                               String route, String fetch, String listRules) {
        String segment = route.substring(route.lastIndexOf('/') + 1);
        try (CodeWriter.Block m = w.block("private ResponseEntity<?> " + method
                + "(String format, String withCount, HttpServletRequest request) {")) {
            w.text("""
                if (!ReportExport.isEntityFormat(format)) {
                    return badRequest(ReportExport.invalidEntityFormat());
                }
                if (ReportExport.isTruthy(withCount)) {
                    return badRequest(ReportExport.withCount());
                }
                Map<String, Object> pagingRefusal = ReportExport.refusePaging(
                        format, request.getParameter("withMore"), request.getParameter("withNext"), request.getParameter("after"));
                if (pagingRefusal != null) {
                    return badRequest(pagingRefusal);
                }
                """);
            writeQueryParse(w, "parse(request.getQueryString(), " + listRules + ", \"format\")", "badRequest(");
            w.line("ListQuery query = parsed.query();");
            w.line("final int maxRows = " + exportName + ".MAX_ROWS;");
            try (CodeWriter.Block b = w.block("if (query.limit() != null && query.limit() > maxRows) {")) {
                w.line("return badRequest(ReportExport.tooLarge(maxRows));");
            }
            w.line("int actualOffset = query.offset() != null ? (int) Math.min(query.offset(), Integer.MAX_VALUE) : 0;");
            w.line("long fetchLimit = query.limit() != null ? query.limit() : (long) maxRows + 1L;");
            w.line("List<ListQuery.Sort> effectiveSort = ListQueryParser.effectiveSort(query.sort(), IDENTITY_FIELDS);");
            w.line("List<" + dtoName + "> rows = " + fetch + "query.withSortAndAfter(effectiveSort, null).page(fetchLimit, actualOffset));");
            try (CodeWriter.Block b = w.block("if (query.limit() == null && rows.size() > maxRows) {")) {
                w.line("return badRequest(ReportExport.tooLarge(maxRows));");
            }
            w.line("return ResponseEntity.ok()");
            w.continuation(".header(\"Content-Disposition\", ReportExport.contentDisposition(\"" + segment + "\", format))");
            w.continuation(".header(\"Content-Type\", ReportExport.contentType(format))");
            w.continuation(".body(" + exportName + ".csv(rows));");
        }
        w.blank();
    }

    /**
     * GET (list) of a report: every row up to the cap, refused above it. There is no page
     * default and nothing is truncated; a request that would answer more than {@code maxRows}
     * rows is {@code 400 {"error": "report_too_large", "maxRows": N}} before any body is
     * written (the repository is asked for one row past the cap when no {@code limit} is sent).
     * A bound that is not usable (limit below 1, negative offset, not an integer) is refused with
     * {@code pagination.invalid_value}, the envelope the TypeScript mounts use, instead of being
     * ignored or answered by the framework's own conversion error. The bounds arrive as text so
     * this handler, not Spring, decides what a bad one answers.
     *
     * <p>With the export branch wired, no answer of the list route consults Accept (the
     * selector is ?format): every body goes through the {@code badRequest} / {@code ok} helpers,
     * which carry an explicit application/json that Spring then honours instead of negotiating
     * against the request's Accept header.</p>
     */
    protected void writeReportListHandler(SpringJavaWriter w, String shortName, String dtoName, String repoName,
                                          int maxRows, boolean export, String routeBase, List<String> hidden) {
        writeReportListHandler(w, shortName, dtoName, repoName, maxRows, export, routeBase, hidden, null);
    }

    protected void writeReportListHandler(SpringJavaWriter w, String shortName, String dtoName, String repoName,
                                          int maxRows, boolean export, String routeBase, List<String> hidden,
                                          String permission) {
        String bad = export ? "badRequest(" : "ResponseEntity.badRequest().body(";
        String ok = export ? "ok(" : "ResponseEntity.ok(";
        List<String> params = new ArrayList<>(List.of(
            PARAM_LIMIT,
            PARAM_OFFSET));
        if (export) {
            // Text, not Integer: an export request spells the flag "true" as well as "1", and
            // this handler, not Spring's conversion, decides what each answers.
            params.add("@RequestParam(required = false, name = \"withCount\") String withCount");
        } else {
            params.add(PARAM_WITH_COUNT);
        }
        if (reportExport) params.add(PARAM_FORMAT);
        params.add(PARAM_REQUEST);
        w.line("@GetMapping");
        try (CodeWriter.Block m = openHandler(w, "list", params); TimedClose __tb = timedBody(w, "list")) {
            writePermissionCheck(w, permission);
            if (export) {
                try (CodeWriter.Block b = w.block("if (format != null) {")) {
                    w.line("return export(format, limit, offset, withCount, request);");
                }
            } else if (reportExport) {
                writeFormatBranch(w, null);
            }
            w.line("final int maxRows = " + maxRows + ";");
            writeReportBounds(w, bad, "Map.of(\"error\", \"report_too_large\", \"maxRows\", maxRows)");
            writeQueryParse(w, "parseWithoutPage(request.getQueryString(), LIST_RULES"
                + (reportExport ? ", \"format\"" : "") + ")", bad);
            try (CodeWriter.Block b = w.block("if (parsed.query().withNext() || parsed.query().after() != null) {")) {
                w.line("return " + bad + "ListQueryParser.noIdentity(parsed.query().after() != null ? \"after\" : \"withNext\"));");
            }
            writeReportPageRead(w, dtoName, "parsed.query().withMore()");
            try (CodeWriter.Block b = w.block("if (requestedLimit == null && rows.size() > maxRows) {")) {
                w.line("return " + bad + "Map.of(\"error\", \"report_too_large\", \"maxRows\", maxRows));");
            }
            writeReportPageCut(w, dtoName);
            w.line("boolean wantCount = " + (export ? "\"1\".equals(withCount)" : "withCount != null && withCount == 1") + ";");
            try (CodeWriter.Block b = w.block("if (wantCount || withMore) {")) {
                w.line("Long total = wantCount ? repository.count(query) : null;");
                w.line("return " + ok + "ListMarker.pageBody(" + redactAll("rows", hidden)
                    + ", total, withMore ? hasMore : null, false, null));");
            }
            w.line("return " + ok + redactAll("rows", hidden) + ");");
        }
        w.blank();
        if (export) {
            writeReportExportHandler(w, shortName, dtoName, repoName, routeBase, hidden);
        }
        writeParseBound(w);
        if (export) writeJsonResponseHelpers(w);
    }

    /** Read a report's page into {@code rows}: one row past a requested limit when {@code more} is asked. */
    protected void writeReportPageRead(SpringJavaWriter w, String dtoName, String more) {
        w.line("boolean withMore = " + more + ";");
        w.line("ListQuery query = parsed.query().page(requestedLimit != null ? requestedLimit + (withMore ? 1 : 0) : maxRows + 1, actualOffset);");
        w.line("List<" + dtoName + "> rows = repository.list(query);");
    }

    /** Cut the extra row {@link #writeReportPageRead} asked for, leaving {@code rows} and {@code hasMore}. */
    protected void writeReportPageCut(SpringJavaWriter w, String dtoName) {
        w.line("boolean hasMore = withMore && requestedLimit != null && rows.size() > requestedLimit;");
        w.line("if (hasMore) rows = rows.subList(0, requestedLimit);");
    }

    /**
     * The {@code limit} and {@code offset} of a report request, read as text: {@code requestedLimit}
     * (null when absent) and {@code actualOffset}. A limit above {@code maxRows} answers
     * {@code tooLarge}.
     */
    protected void writeReportBounds(SpringJavaWriter w, String badRequest, String tooLarge) {
        w.line("Integer requestedLimit = null;");
        try (CodeWriter.Block b = w.block("if (limit != null) {")) {
            w.line("Long parsed = parseBound(limit, 1);");
            try (CodeWriter.Block c = w.block("if (parsed == null) {")) {
                w.line("return " + badRequest + "Map.of(\"error\", \"pagination.invalid_value\", \"param\", \"limit\", \"value\", limit, \"expected\", \"an integer from 1 to \" + maxRows));");
            }
            try (CodeWriter.Block c = w.block("if (parsed > maxRows) {")) {
                w.line("return " + badRequest + tooLarge + ");");
            }
            w.line("requestedLimit = parsed.intValue();");
        }
        w.line("int actualOffset = 0;");
        try (CodeWriter.Block b = w.block("if (offset != null) {")) {
            w.line("Long parsed = parseBound(offset, 0);");
            try (CodeWriter.Block c = w.block("if (parsed == null) {")) {
                w.line("return " + badRequest + "Map.of(\"error\", \"pagination.invalid_value\", \"param\", \"offset\", \"value\", offset, \"expected\", \"a non-negative integer (0 or more)\"));");
            }
            w.line("actualOffset = (int) Math.min(parsed, Integer.MAX_VALUE);");
        }
    }

    /** The {@code parseBound} helper a report handler reads its page bounds with. */
    protected void writeParseBound(SpringJavaWriter w) {
        w.text("""
            /** A page bound as an integer of at least {@code min}, or null when it is not one. */
            private static Long parseBound(String raw, long min) {
                try {
                    long n = Long.parseLong(raw);
                    return n >= min ? n : null;
                } catch (NumberFormatException e) {
                    return null;
                }
            }
            """);
        w.blank();
    }

    /**
     * {@code GET ?format=csv|json|xml} of a report, the {@code report-export} branch of the list
     * route. The same sort and filter parsing, allowlists and 400 envelopes as the list; the
     * differences are the cap and the body. An absent {@code limit} reads every row up to
     * {@code <Report>Export.MAX_ROWS} (one more row is read to tell the cap from more than the
     * cap, and the answer is {@code export_too_large} before a byte is written); an explicit
     * {@code limit} above the cap is the same refusal, and one within it pages. With a format the
     * export cap governs and {@code report_too_large} never answers. {@code withCount} is refused
     * with CSV and XML; a JSON export with {@code withCount=1} is the list route's
     * {@code { rows, total }} envelope. {@code Accept} is never read.
     */
    protected void writeReportExportHandler(SpringJavaWriter w, String shortName, String dtoName,
                                            String repoName, String routeBase, List<String> hidden) {
        String exportName = shortName + "Export";
        String bad = "badRequest(";
        w.line("private ResponseEntity<?> export(String format, String limit, String offset,");
        w.continuation("String withCount, HttpServletRequest request) {");
        try (CodeWriter.Block m = w.bodyBlock()) {
            w.line("final int maxRows = " + exportName + ".MAX_ROWS;");
            w.text("""
                if (!ReportExport.isFormat(format)) {
                    return badRequest(ReportExport.invalidFormat());
                }
                if (!ReportExport.JSON.equals(format) && ReportExport.isTruthy(withCount)) {
                    return badRequest(ReportExport.withCount());
                }
                Map<String, Object> pagingRefusal = ReportExport.refusePaging(
                        format, request.getParameter("withMore"), request.getParameter("withNext"), request.getParameter("after"));
                if (pagingRefusal != null) {
                    return badRequest(pagingRefusal);
                }
                """);
            writeReportBounds(w, bad, "ReportExport.tooLarge(maxRows)");
            writeQueryParse(w, "parseWithoutPage(request.getQueryString(), LIST_RULES, \"format\")", bad);
            try (CodeWriter.Block b = w.block("if (parsed.query().withNext() || parsed.query().after() != null) {")) {
                w.line("return " + bad + "ListQueryParser.noIdentity(parsed.query().after() != null ? \"after\" : \"withNext\"));");
            }
            writeReportPageRead(w, dtoName, "parsed.query().withMore()");
            w.text("""
                if (requestedLimit == null && rows.size() > maxRows) {
                    return badRequest(ReportExport.tooLarge(maxRows));
                }
                ResponseEntity.BodyBuilder ok = ResponseEntity.ok()
                """);
            w.continuation(".header(\"Content-Disposition\", ReportExport.contentDisposition(\""
                + routeBase.substring(routeBase.lastIndexOf('/') + 1) + "\", format))");
            w.continuation(".header(\"Content-Type\", ReportExport.contentType(format));");
            try (CodeWriter.Block s = w.block("switch (format) {")) {
                w.line("case ReportExport.CSV:");
                w.deeper(1, () -> w.line("return ok.body(" + exportName + ".csv(rows));"));
                w.line("case ReportExport.XML:");
                w.deeper(1, () -> w.line("return ok.body(" + exportName + ".xml(rows));"));
                w.line("default:");
                w.deeper(1, () -> {
                    writeReportPageCut(w, dtoName);
                    w.line("boolean wantCount = \"1\".equals(withCount);");
                    try (CodeWriter.Block b = w.block("if (wantCount || withMore) {")) {
                        w.line("Long total = wantCount ? repository.count(query) : null;");
                        w.line("return ok.body(ListMarker.pageBody(" + redactAll("rows", hidden)
                            + ", total, withMore ? hasMore : null, false, null));");
                    }
                    w.line("return ok.body(" + redactAll("rows", hidden) + ");");
                });
            }
        }
        w.blank();
    }

    /** GET /{id} — single by primary key, 404 envelope on a miss. */
    protected void writeGetByIdHandler(SpringJavaWriter w, String pkType, List<String> hidden) {
        writeGetByIdHandler(w, pkType, hidden, null);
    }

    protected void writeGetByIdHandler(SpringJavaWriter w, String pkType, List<String> hidden, String permission) {
        String reqParam = permission != null ? ", HttpServletRequest request" : "";
        w.line("@GetMapping(\"/{id}\")");
        try (CodeWriter.Block m = w.block("public ResponseEntity<?> get(@PathVariable " + pkType + " id" + reqParam + ") {");
             TimedClose __tb = timedBody(w, "get")) {
            writePermissionCheck(w, permission);
            w.line("return repository.findById(id)");
            w.continuation(".<ResponseEntity<?>>map(" + okMapper(hidden) + ")");
            w.continuation(".orElseGet(() -> " + NOT_FOUND_RESPONSE + ");");
        }
        w.blank();
    }

    // -----------------------------------------------------------------------
    // The single-table hierarchy (TPH) controller.
    // -----------------------------------------------------------------------

    /**
     * FR-017 TPH: emit the discriminator-base controller. ONE {@code @RestController} at
     * {@code /api/<base-plural>} mounting:
     * <ul>
     *   <li>the polymorphic collection — {@code GET /} (union list) + {@code GET /{id}} (any subtype);</li>
     *   <li>per subtype {@code <seg>} (the {@code @discriminatorValue} lowercased): {@code GET /<seg>}
     *       (subtype-scoped list), {@code GET /<seg>/{id}} (404 cross-subtype),
     *       {@code POST /<seg>} (discriminator injected from the URL, never the body; body values
     *       validated against the subtype {@code <Sub>Dto} constraints &rarr; 400 {@code {"error":"validation"}}),
     *       {@code PATCH|PUT /<seg>/{id}} (404 cross-subtype; discriminator immutable),
     *       {@code DELETE /<seg>/{id}} (404 cross-subtype).</li>
     * </ul>
     *
     * <p>Every endpoint uses the base {@code <Base>Dto} — for a TPH base that DTO carries the UNION
     * of all subtype columns (folded nullable by {@link SpringDtoGenerator}), so a polymorphic row
     * surfaces its subtype-specific values and a per-subtype POST body binds its own columns. The
     * controller delegates to the TPH-shaped {@code <Base>Repository}
     * ({@link SpringRepositoryGenerator}); the discriminator value per subtype route is baked in
     * from the {@link TphPlan}.</p>
     */
    protected void emitTph(MetaObject base, TphPlan.Plan plan, Path outRoot) {
        String[] split = SpringNaming.splitFqn(base.getName());
        String pkg = split[0];
        String shortName = split[1];
        String dtoName = SpringNaming.dtoName(shortName);
        String repoName = SpringNaming.repositoryName(shortName);
        String controllerName = SpringNaming.controllerName(shortName);
        String routeBase = SpringNaming.controllerPath(base);
        String allowlistName = SpringNaming.filterAllowlistName(shortName);
        // The single TPH table is keyed by the BASE's primary identity — every polymorphic
        // + per-subtype by-id route binds that derived PK type (uuid → java.util.UUID, …).
        String pkType = SpringTypeMapper.primaryKeyJavaType(base);

        // Sort allowlist: the base's own scalar columns (the polymorphic sort surface). Subtype
        // columns are not sortable across the polymorphic collection. Same canonical band as the
        // vanilla allowlist above — hand-listing the exclusions here had already drifted from it.
        List<String> sortFields = new ArrayList<>();
        List<String> hierarchyCredentials = SpringGeneratorSupport.hierarchyCredentialNames(base);
        Set<String> unclear = RestSurfaceGate.unclearWords(base, loader).keySet();
        for (MetaField field : base.getMetaFields()) {
            if (!FilterOps.supportsFiltering(field.getSubType())) continue;
            if (hierarchyCredentials.contains(field.getName())) continue; // never sortable: the order leaks it
            String word = SpringNaming.fieldNamesOf(field).json();
            if (!unclear.contains(word)) sortFields.add(word);
        }

        subtypeRows = RestSurfaceGate.hierarchyRenames(base, loader);
        ApiSettings api = apiSettingsOf(base);
        boolean guarded = api.isGuardRequired();
        String policyStem = OperationWalk.serviceStem(CrudPermissions.effectivePackage(base));

        boolean hasItem = !RestSurfaceGate.hasCompositeKey(base);
        SpringJavaWriter w = newWriter(pkg);
        // FR-036 Program B: the per-subtype update handler binds the RAW JsonNode + builds the
        // presence-tracked <Sub>Patch (present-key PATCH tristate), so it needs Jackson + the
        // PatchValidationException + the jakarta Validator (present-value constraint checks) —
        // exactly the vanilla update handler's dependency set.
        useWritableImports(w, hasItem);
        if (guarded) useGuardImports(w);
        timerEntity = timersEnabled(base) ? base.getName() : null;
        timerHasRefusal = guarded;
        if (timerEntity != null) w.use("com.metaobjects.timers.CallTimers");
        List<String> doc = new ArrayList<>();
        doc.add("GENERATED — TPH discriminator-base controller for " + shortName
            + " (polymorphic collection + per-subtype CRUD).");
        doc.add("Implements the cross-port API contract.");
        if (!hasItem) {
            boolean anyDeclaredM2m = hasDeclaredM2m(base)
                || plan.subtypes().stream().anyMatch(st -> hasDeclaredM2m(st.entity()));
            doc.add("");
            doc.add(compositeKeyDoc(base, repoName, routeBase, anyDeclaredM2m));
        }
        doc.add("");
        doc.addAll(authDoc(routeBase, false, guarded, policyStem));
        try (CodeWriter.Block cls = openControllerClass(w, doc, routeBase, controllerName, guarded)) {
            // The polymorphic sort surface is the BASE's own columns, so the declared orders
            // are read off the base too — same owner the allowlist above was built from.
            writeSortAllowlist(w, base, sortFields);
            for (TphPlan.Subtype st : plan.subtypes()) {
                String suffix = RestSurfaceGate.routeRulesSuffix(base, st.entity(), st.value(), loader);
                if (suffix.isEmpty()) continue;
                writeListRules(w, base, subtypeRows ? st.entity() : base,
                    subtypeRows ? sortableFields(st.entity()) : sortFields, suffix);
            }
            writeUnsupportedQueryHandler(w);
            // A key declared by the base or by ANY subtype is known on every subtype route: a sibling
            // subtype's column is dropped there (it is not this route's to write), never refused.
            List<MetaField> declared = new ArrayList<>(base.getMetaFields());
            declared.addAll(TphPlan.everySubtypeField(base, loader));
            writeKnownFields(w, api, declared);

            // FR-036 Program B: constructor-inject the ObjectMapper (binds each present PATCH value via
            // <Sub>Patch.fromJson, same wire codecs as create) + the jakarta Validator (per-field
            // present-value constraint checks on the per-subtype update) — same 3-arg shape the vanilla
            // controller uses. The polymorphic + read routes ignore them.
            writeWritableConstructor(w, controllerName, repoName, guarded ? policyTypeOf(base) : null);
            writeUnreadableBodyHandler(w);
            if (guarded) writeGuardHelpers(w);
            // #484: the TPH rows are union-DTO rows, so hide a credential declared on the base or on
            // ANY subtype from every response, and ignore a write-denied one on every subtype create.
            List<MetaField> unionFields = new ArrayList<>(SpringGeneratorSupport.scalarFields(base));
            for (MetaField f : TphPlan.collectSubtypeFields(base, loader)) {
                if (!(f instanceof com.metaobjects.field.ObjectField)) unionFields.add(f);
            }
            List<MetaField> markFields = new ArrayList<>(unionFields);
            markFields.addAll(TphPlan.everySubtypeField(base, loader));
            List<String> hidden = SpringGeneratorSupport.credentialNames(markFields);
            redactAs = hidden.isEmpty() ? null : shortName;
            SpringGeneratorSupport.refuseSentSecrets("\"" + shortName + "\"", base, hidden);
            Set<String> writeDenied = SpringGeneratorSupport.hierarchyWriteDeniedNames(base);
            List<SpringM2mSupport.M2mNav> baseNavs = SpringM2mSupport.resolve(base, loader);
            boolean redacts = !hidden.isEmpty() || baseNavs.stream().anyMatch(n -> !targetCredentials(base, n).isEmpty())
                || plan.subtypes().stream().anyMatch(st -> SpringM2mSupport.resolve(st.entity(), loader).stream()
                    .anyMatch(n -> !targetCredentials(st.entity(), n).isEmpty()));
            if (redacts) writeRedactHelpers(w);

            boolean baseExport = exportCovers(base);
            writeTphListHandler(w, dtoName, repoName, allowlistName, api, hidden,
                guarded ? CrudPermissions.permission(base, CrudPermissions.VERB_LIST) : null, baseExport);
            if (baseExport) {
                writeEntityCsvExportHandler(w, "exportCsv", shortName + "Export", dtoName, routeBase, "repository.list(",
                    "LIST_RULES");
            }
            if (hasItem) {
                writeTphGetHandler(w, pkType, hidden,
                    guarded ? CrudPermissions.permission(base, CrudPermissions.VERB_GET) : null);
                // FR-018 x FR-017 — M:N traversal declared on the BASE: every row of the shared
                // table is a legitimate source, so this is the SAME mount + finder shape a vanilla
                // entity gets — no discriminator gating needed. Per-subtype traversal (including this
                // same relationship, inherited) is written inside the per-subtype set — the overlap is
                // deliberate (FR-017 design): a subtype resource carries the same sub-resources as any
                // other resource.
                for (SpringM2mSupport.M2mNav nav : baseNavs) {
                    writeM2mHandler(w, base, nav, pkType, api.pagination(),
                        guarded ? CrudPermissions.m2mTargetListPermission(base, nav.relationName()) : null);
                }
            }

            boolean anyExport = baseExport;
            for (TphPlan.Subtype st : plan.subtypes()) {
                writeTphSubtypeHandlers(w, base, st, dtoName, repoName, allowlistName, pkType, api, hidden,
                    unionFields, writeDenied, hasItem);
                if (exportCovers(st.entity())) {
                    anyExport = true;
                    String suffix = SpringNaming.capitalize(st.value());
                    writeEntityCsvExportHandler(w, "exportCsv" + suffix, exportReference(st.entity(), pkg), dtoName,
                        routeBase + "/" + st.routeSegment(),
                        "repository.listByType(\"" + st.value() + "\", ",
                        "LIST_RULES" + RestSurfaceGate.routeRulesSuffix(base, st.entity(), st.value(), loader));
                }
            }
            if (anyExport) writeJsonResponseHelpers(w);

            if (hasItem) {
                if (AppendOnly.isAppendOnly(base, loader.getRoot())) writeAppendOnlyMethodNotAllowed(w);
                writeTphNotFound(w);
                boolean hasAnyM2m = !baseNavs.isEmpty()
                    || plan.subtypes().stream().anyMatch(st -> !SpringM2mSupport.resolve(st.entity(), loader).isEmpty());
                if (hasAnyM2m) writeParseBound(w);
            }
        }
        writeControllerFile(base, outRoot, pkg, controllerName, w, "TPH {file} for entity " + base.getName());
    }

    /** Polymorphic list — the union across all subtypes, each row tagged by its discriminator. */
    protected void writeTphListHandler(SpringJavaWriter w, String dtoName, String repoName, String allowlistName,
                                       ApiSettings api, List<String> hidden) {
        writeTphListHandler(w, dtoName, repoName, allowlistName, api, hidden, null, false);
    }

    /** The name a controller in {@code controllerPkg} calls {@code entity}'s export module by. */
    private static String exportReference(MetaObject entity, String controllerPkg) {
        String[] split = SpringNaming.splitFqn(entity.getName());
        String name = split[1] + "Export";
        return split[0].isEmpty() || split[0].equals(controllerPkg) ? name : split[0] + "." + name;
    }

    protected void writeTphListHandler(SpringJavaWriter w, String dtoName, String repoName, String allowlistName,
                                       ApiSettings api, List<String> hidden, String permission, boolean export) {
        w.line("// Polymorphic list — the union across all subtypes, each row tagged by its discriminator.");
        w.line("@GetMapping");
        List<String> params = new ArrayList<>(List.of(PARAM_WITH_COUNT));
        if (export) params.set(0, "@RequestParam(required = false, name = \"withCount\") String withCount");
        if (reportExport) params.add(PARAM_FORMAT);
        params.add(PARAM_REQUEST);
        try (CodeWriter.Block m = openHandler(w, "list", params); TimedClose __tb = timedBody(w, "list")) {
            writePermissionCheck(w, permission);
            if (reportExport) writeFormatBranch(w, export ? "exportCsv(format, withCount, request)" : null);
            writeListQueryCore(w, "request.getQueryString(), LIST_RULES" + (reportExport ? ", \"format\"" : ""),
                export ? "badRequest(" : "ResponseEntity.badRequest().body(");
            writeLimit(w, api.pagination());
            writePageAnswer(w, dtoName, "repository.list(",
                export
                    ? "\"1\".equals(withCount) || \"true\".equalsIgnoreCase(withCount)"
                    : "withCount != null && withCount == 1",
                export ? "ok(" : "ResponseEntity.ok(", hidden);
        }
        w.blank();
    }

    /** Polymorphic get — one row of whatever subtype it is. */
    protected void writeTphGetHandler(SpringJavaWriter w, String pkType, List<String> hidden) {
        writeTphGetHandler(w, pkType, hidden, null);
    }

    protected void writeTphGetHandler(SpringJavaWriter w, String pkType, List<String> hidden, String permission) {
        String reqParam = permission != null ? ", HttpServletRequest request" : "";
        w.line("// Polymorphic get — one row of whatever subtype it is.");
        w.line("@GetMapping(\"/{id}\")");
        try (CodeWriter.Block m = w.block("public ResponseEntity<?> get(@PathVariable " + pkType + " id" + reqParam + ") {");
             TimedClose __tb = timedBody(w, "get")) {
            writePermissionCheck(w, permission);
            w.line("return repository.findById(id)");
            w.continuation(".<ResponseEntity<?>>map(" + rowMapper(hidden) + ")");
            w.continuation(".orElseGet(this::notFound);");
        }
        w.blank();
    }

    /** The per-subtype CRUD set and M:N traversal of one TPH subtype. */
    protected void writeTphSubtypeHandlers(SpringJavaWriter w, MetaObject base, TphPlan.Subtype st, String dtoName,
                                           String repoName, String allowlistName, String pkType, ApiSettings api,
                                           List<String> hidden, List<MetaField> unionFields, Set<String> writeDenied) {
        writeTphSubtypeHandlers(w, base, st, dtoName, repoName, allowlistName, pkType, api, hidden, unionFields,
            writeDenied, true);
    }

    /** As {@link #writeTphSubtypeHandlers}, omitting single-id item and M:N handlers when {@code !hasItem}. */
    protected void writeTphSubtypeHandlers(SpringJavaWriter w, MetaObject base, TphPlan.Subtype st, String dtoName,
                                           String repoName, String allowlistName, String pkType, ApiSettings api,
                                           List<String> hidden, List<MetaField> unionFields, Set<String> writeDenied,
                                           boolean hasItem) {
        String seg = st.routeSegment();              // url segment (e.g. "bridge")
        String disc = st.value();                    // discriminator value (e.g. "Bridge")
        String suffix = SpringNaming.capitalize(disc); // method-name suffix (e.g. "Bridge")
        boolean guarded = api.isGuardRequired();
        String prevTimerEntity = timerEntity;
        if (timerEntity != null) timerEntity = st.entity().getName();
        try {
        w.line("// --- subtype " + disc + " (segment /" + seg + ") ---");
        writeTphSubtypeList(w, seg, disc, suffix, repoName, allowlistName, api, hidden,
            guarded ? CrudPermissions.permission(st.entity(), CrudPermissions.VERB_LIST) : null,
            dtoName, exportCovers(st.entity()),
            "LIST_RULES" + RestSurfaceGate.routeRulesSuffix(base, st.entity(), st.value(), loader));
        if (hasItem) {
            writeTphSubtypeGet(w, seg, disc, suffix, pkType, hidden,
                guarded ? CrudPermissions.permission(st.entity(), CrudPermissions.VERB_GET) : null);
        }
        writeTphSubtypeCreate(w, base, st, seg, disc, suffix, dtoName, api, hidden, unionFields, writeDenied,
            guarded ? CrudPermissions.permission(st.entity(), CrudPermissions.VERB_CREATE) : null);
        if (!hasItem) return;
        if (AppendOnly.isAppendOnly(base, loader.getRoot())) {
            writeAppendOnlyRejects(w, "/" + seg, "rejectItemWrite" + suffix, pkType);
        } else {
            writeTphSubtypeUpdate(w, base, st, seg, disc, suffix, pkType, api, hidden,
                guarded ? CrudPermissions.permission(st.entity(), CrudPermissions.VERB_UPDATE) : null);
            writeTphSubtypeDelete(w, seg, disc, suffix, pkType,
                guarded ? CrudPermissions.permission(st.entity(), CrudPermissions.VERB_DELETE) : null);
        }
        // FR-018 x FR-017 — M:N traversal scoped to THIS subtype: every relationship it
        // resolves, inherited ones (e.g. a base-declared relationship) included.
        for (SpringM2mSupport.M2mNav nav : SpringM2mSupport.resolve(st.entity(), loader)) {
            writeTphSubtypeM2mHandler(w, st, seg, disc, nav, pkType, api.pagination(),
                guarded ? CrudPermissions.m2mTargetListPermission(st.entity(), nav.relationName()) : null);
        }
        } finally { timerEntity = prevTimerEntity; }
    }

    /** Per-subtype list, scoped by the discriminator. */
    protected void writeTphSubtypeList(SpringJavaWriter w, String seg, String disc, String suffix, String repoName,
                                       String allowlistName, ApiSettings api, List<String> hidden, String permission,
                                       String dtoName, boolean export, String listRules) {
        w.line("@GetMapping(\"/" + seg + "\")");
        List<String> params = new ArrayList<>();
        if (export) params.add("@RequestParam(required = false, name = \"withCount\") String withCount");
        if (reportExport) params.add(PARAM_FORMAT);
        params.add(PARAM_REQUEST);
        try (CodeWriter.Block m = openHandler(w, "list" + suffix, params); TimedClose __tb = timedBody(w, "list")) {
            writePermissionCheck(w, permission);
            if (reportExport) {
                writeFormatBranch(w, export ? "exportCsv" + suffix + "(format, withCount, request)" : null);
            }
            writeListQueryCore(w, "request.getQueryString(), " + listRules + (reportExport ? ", \"format\"" : ""),
                export ? "badRequest(" : "ResponseEntity.badRequest().body(");
            writeLimit(w, api.pagination());
            writePageAnswer(w, dtoName, "repository.listByType(\"" + disc + "\", ", null,
                export ? "ok(" : "ResponseEntity.ok(", hidden);
        }
        w.blank();
    }

    /** Per-subtype get (404 cross-subtype). */
    protected void writeTphSubtypeGet(SpringJavaWriter w, String seg, String disc, String suffix, String pkType,
                                      List<String> hidden) {
        writeTphSubtypeGet(w, seg, disc, suffix, pkType, hidden, null);
    }

    protected void writeTphSubtypeGet(SpringJavaWriter w, String seg, String disc, String suffix, String pkType,
                                      List<String> hidden, String permission) {
        String reqParam = permission != null ? ", HttpServletRequest request" : "";
        w.line("@GetMapping(\"/" + seg + "/{id}\")");
        try (CodeWriter.Block m = w.block("public ResponseEntity<?> get" + suffix + "(@PathVariable " + pkType + " id" + reqParam + ") {");
             TimedClose __tb = timedBody(w, "get")) {
            writePermissionCheck(w, permission);
            w.line("return repository.findByIdAndType(id, \"" + disc + "\")");
            w.continuation(".<ResponseEntity<?>>map(" + rowMapper(hidden) + ")");
            w.continuation(".orElseGet(this::notFound);");
        }
        w.blank();
    }

    /**
     * Per-subtype create (discriminator injected from URL) — FR-036: validate each body
     * value against the subtype's ANNOTATED <Sub>Dto constraints BEFORE persisting, emitting
     * the cross-port {"error":"validation"} envelope on any violation (so an over-@maxLength
     * or missing-@required column is a 400, not a silent 201). The bound body stays the union
     * <Base>Dto (the shape repository.createWithType consumes), but the union is annotation-
     * free — so validation runs PER FIELD against the subtype DTO (the annotated shape), the
     * exact type the per-subtype PATCH validates against. The validated set is the sibling
     * <Sub>Patch's settable fields (effective scalars MINUS PK MINUS discriminator): the PK
     * is auto-generated and the discriminator is injected from the URL, so neither is checked.
     * validateValue applies @NotNull to a null value, so an absent @required column 400s too —
     * matching the vanilla create's whole-bean validate, scoped to this subtype.
     */
    protected void writeTphSubtypeCreate(SpringJavaWriter w, MetaObject base, TphPlan.Subtype st, String seg,
                                         String disc, String suffix, String dtoName, ApiSettings api,
                                         List<String> hidden, List<MetaField> unionFields, Set<String> writeDenied) {
        writeTphSubtypeCreate(w, base, st, seg, disc, suffix, dtoName, api, hidden, unionFields, writeDenied, null);
    }

    protected void writeTphSubtypeCreate(SpringJavaWriter w, MetaObject base, TphPlan.Subtype st, String seg,
                                         String disc, String suffix, String dtoName, ApiSettings api,
                                         List<String> hidden, List<MetaField> unionFields, Set<String> writeDenied,
                                         String permission) {
        // FR-036 Program B: referenced by FQN so a subtype in another package still resolves
        // without an import.
        String[] stSplit = SpringNaming.splitFqn(st.entity().getName());
        String stPrefix = stSplit[0].isEmpty() ? "" : stSplit[0] + ".";
        String subDto = stPrefix + SpringNaming.dtoName(stSplit[1]);
        // The body has the names of its own subtype, so it is bound to that DTO when a field is renamed.
        String bodyDto = subtypeRows ? subDto : dtoName;
        String row = subtypeRows ? "row" : "dto";
        String discField = TphPlan.discriminatorFieldOf(st.entity());
        SpringGeneratorSupport.WriteGroupResolution stCreateGroup =
            SpringGeneratorSupport.resolveWriteGroup(st.entity(), com.metaobjects.screens.MetaGroup.NAME_CREATE);
        SpringGeneratorSupport.checkCreateGroupRequiredFields(st.entity(), stCreateGroup);
        List<MetaField> createValidated = SpringGeneratorSupport.tphCreateValidatedFields(st.entity(), discField);
        // The subtype's cross-field rules are class-level @AssertTrue methods on <Sub>Dto, which
        // the per-property validateValue below never reaches. They are evaluated here against the
        // bound union body instead, the discriminator read as this route's pinned value.
        List<Map.Entry<MetaValidator, String>> crossFieldRules = SpringGeneratorSupport.crossFieldRules(
            st.entity(), SpringGeneratorSupport.dtoComponentFields(st.entity()),
            f -> f.getName().equals(discField)
                ? "\"" + SpringGeneratorSupport.escapeJavaString(disc) + "\""
                : "dto." + SpringNaming.recordComponentName(f.getName()) + "()");
        if (!crossFieldRules.isEmpty()) w.line("@SuppressWarnings(\"unchecked\")");
        w.line("@PostMapping(\"/" + seg + "\")");
        // As the vanilla create — fill the subtype's omitted literal @default fields into
        // the raw body, then bind the union DTO. No such field: the direct binding, byte-identical.
        List<String> subDefaultPuts = createDefaultPuts(st.entity(), SpringGeneratorSupport.dtoComponentFields(st.entity()));
        boolean bindsRaw = !subDefaultPuts.isEmpty() || api.rejectsUnknownFields() || stCreateGroup.explicit();
        String reqParam = permission != null ? ", HttpServletRequest request" : "";
        String head = bindsRaw
            ? "public ResponseEntity<?> create" + suffix + "(@RequestBody JsonNode body" + reqParam + ") {"
            : "public ResponseEntity<?> create" + suffix + "(@RequestBody " + bodyDto + " dto" + reqParam + ") {";
        try (CodeWriter.Block m = w.block(head); TimedClose __tb = timedBody(w, "create")) {
            writePermissionCheck(w, permission);
            if (bindsRaw) writeFillDefaults(w, bodyDto, subDefaultPuts, api.rejectsUnknownFields(),
                allowedWireKeys(st.entity(), stCreateGroup.allowedFields()));
            w.line("ValidationIssues __issues = new ValidationIssues();");
            for (MetaField vf : createValidated) {
                // Both the property STRING and the accessor take the escaped component name:
                // Bean Validation resolves a record's property by its COMPONENT, and
                // `dto.notify()` would bind to Object.notify().
                SpringNaming.FieldNames fn = SpringNaming.fieldNamesOf(vf);
                String vc = fn.member();
                // The database fills an absent one, so only a value the caller sent is checked.
                String present = com.metaobjects.database.DatabaseDefault.expression(vf) != null
                    ? "if (dto." + vc + "() != null) " : "";
                w.line(present + "__issues.addAt(validator.validateValue(" + subDto + ".class, \"" + vc + "\", dto." + vc
                    + "()), " + fn.jsonLit() + ");");
            }
            writeCreateViewValidation(w, st.entity(), createValidated, stCreateGroup);
            for (Map.Entry<MetaValidator, String> rule : crossFieldRules) {
                try (CodeWriter.Block b = w.block("if (!(" + rule.getValue() + ")) {")) {
                    w.line("__issues.add(ValidationIssues.CUSTOM, java.util.List.of(), \"a cross-field rule failed\");");
                }
            }
            // #362: validateValue above checks each property against the subtype DTO's own
            // constraints and stops there — it does NOT cascade @Valid into a nested bean. A
            // field.map @objectRef IS in createValidated (scalarFields skips only ObjectField),
            // so before this loop its VALUES — which are the beans — were written unvalidated.
            // The vanilla create cascades via @Valid on the DTO component; this is the TPH
            // path's equivalent, so the two write surfaces agree.
            for (MetaField vf : SpringGeneratorSupport.valueObjectMapFields(st.entity())) {
                SpringNaming.FieldNames fn = SpringNaming.fieldNamesOf(vf);
                writeMapValueValidationLoop(w, "dto." + fn.member() + "()", fn.json());
            }
            writeIssuesVerdict(w);
            // ADR-0045 (#203/#229): honor @autoSet on the TPH per-subtype create — stamp EVERY
            // onCreate AND onUpdate column with now() before persisting (the caller's value is
            // ignored), mirroring the vanilla create handler. The stamp helper is the BASE union
            // <Base>Dto's static method (NOT a standalone <Sub>Dto's): dto above is declared as
            // that same union type (createWithType binds/returns it), so a subtype-typed
            // stampForInsert(SubDto) would not type-check against it.
            //
            // Gate on `base`, NOT `st.entity()`. The helper this emits (<Base>Dto.stampForInsert)
            // is only ever generated by SpringDtoGenerator.emitTphUnion when
            // SpringGeneratorSupport.hasAutoSetFields(base) is true (@autoSet columns live on the
            // base, shared by every subtype row in the single table) — gating on the subtype's own
            // resolving field set instead let a subtype-declared @autoSet column fire `true` here
            // while the helper it calls was never emitted, producing a non-compiling controller. A
            // TPH subtype declaring its OWN @autoSet column is a documented non-goal (uniform with
            // the Kotlin and Python ports, both base-scoped): the column is simply never stamped.
            // #484: ignore (never reject) a @formExclude / credential value in the body.
            // Also dropped: the generated key, readOnly/derived columns, the discriminator (the
            // route's subtype is its only source) and every column only a SIBLING subtype declares.
            if (subtypeRows) w.line(dtoName + " row = " + dtoName + ".fromSubtypeDto(dto);");
            writeStripWriteDenied(w, dtoName, row, unionFields,
                tphCreateDeniedNames(st.entity(), unionFields, writeDenied, discField));
            String createArg = SpringGeneratorSupport.hasAutoSetFields(base)
                ? dtoName + ".stampForInsert(" + row + ")" : row;
            try (CodeWriter.Block t = w.block("try {", CATCH_RUNTIME)) {
                w.line(dtoName + " saved = repository.createWithType(\"" + disc + "\", " + createArg + ");");
                w.line("return ResponseEntity.status(HttpStatus.CREATED).body(" + redactOne(subtypeRows ? "saved.toSubtypeDto()" : "saved", hidden) + ");");
            }
            writeConstraintCatch(w);
        }
        w.blank();
    }

    /**
     * Per-subtype update — FR-036 Program B present-key PATCH tristate (mirrors the vanilla
     * update handler; 404 cross-subtype; id + discriminator immutable). Bind the RAW
     * JsonNode (NOT the union DTO, which conflates absent with null and would 400 an omitted
     * @required column), build the presence-tracked <Sub>Patch (an explicit null clears a
     * nullable column; an explicit null on a @required base column throws
     * PatchValidationException → 400), validate each PRESENT value against the subtype DTO's
     * constraints, then patch scoped to the discriminator.
     */
    protected void writeTphSubtypeUpdate(SpringJavaWriter w, MetaObject base, TphPlan.Subtype st, String seg,
                                         String disc, String suffix, String pkType, ApiSettings api,
                                         List<String> hidden) {
        writeTphSubtypeUpdate(w, base, st, seg, disc, suffix, pkType, api, hidden, null);
    }

    protected void writeTphSubtypeUpdate(SpringJavaWriter w, MetaObject base, TphPlan.Subtype st, String seg,
                                         String disc, String suffix, String pkType, ApiSettings api,
                                         List<String> hidden, String permission) {
        String[] stSplit = SpringNaming.splitFqn(st.entity().getName());
        String stPrefix = stSplit[0].isEmpty() ? "" : stSplit[0] + ".";
        String subPatch = stPrefix + SpringNaming.patchName(stSplit[1]);
        String subDto = stPrefix + SpringNaming.dtoName(stSplit[1]);
        String reqParam = permission != null ? ", HttpServletRequest request" : "";
        w.line("@RequestMapping(value = \"/" + seg + "/{id}\", method = { RequestMethod.PATCH, RequestMethod.PUT })");
        try (CodeWriter.Block m = w.block("public ResponseEntity<?> update" + suffix + "(@PathVariable " + pkType
                + " id, @RequestBody JsonNode body" + reqParam + ") {");
             TimedClose __tb = timedBody(w, "update")) {
            writePermissionCheck(w, permission);
            writeUnknownFieldsGuard(w, api);
            List<MetaField> subSettable = SpringGeneratorSupport.settableFields(
                st.entity(), TphPlan.discriminatorFieldOf(st.entity()));
            writePatchBinding(w, subPatch, subDto, subSettable);
            writeUpdateViewValidation(w, st.entity(), subSettable,
                SpringGeneratorSupport.resolveWriteGroup(st.entity(), com.metaobjects.screens.MetaGroup.NAME_UPDATE));
            writeValueObjectMapValidation(w, st.entity());
            writePatchVerdict(w);
            // ADR-0045 (#203/#229): bump every onUpdate @autoSet column on the per-subtype PATCH,
            // mirroring the vanilla update handler — injected after present-value validation,
            // before delegating, so the timestamp bumps even when the caller omits it. onCreate
            // columns are never touched here (immutable on update). Gated on `base`, matching the
            // create-arg gate, for the same reason.
            if (SpringGeneratorSupport.hasOnUpdateFields(base)) {
                w.line("patch.stampAutoSetOnUpdate();");
            }
            try (CodeWriter.Block t = w.block("try {", CATCH_RUNTIME)) {
                w.line("return repository.patchByIdAndType(id, \"" + disc + "\", patch.assignedValues())");
                w.continuation(".<ResponseEntity<?>>map(" + rowMapper(hidden) + ")");
                w.continuation(".orElseGet(this::notFound);");
            }
            writeConstraintCatch(w);
        }
        w.blank();
    }

    /** Per-subtype delete (404 cross-subtype). */
    protected void writeTphSubtypeDelete(SpringJavaWriter w, String seg, String disc, String suffix, String pkType) {
        writeTphSubtypeDelete(w, seg, disc, suffix, pkType, null);
    }

    protected void writeTphSubtypeDelete(SpringJavaWriter w, String seg, String disc, String suffix, String pkType,
                                         String permission) {
        String reqParam = permission != null ? ", HttpServletRequest request" : "";
        w.line("@DeleteMapping(\"/" + seg + "/{id}\")");
        try (CodeWriter.Block m = w.block("public ResponseEntity<?> delete" + suffix + "(@PathVariable " + pkType + " id" + reqParam + ") {");
             TimedClose __tb = timedBody(w, "delete")) {
            writePermissionCheck(w, permission);
            try (CodeWriter.Block t = w.block("try {", CATCH_RUNTIME)) {
                w.line("if (repository.deleteByIdAndType(id, \"" + disc + "\")) return ResponseEntity.noContent().build();");
                w.line("return notFound();");
            }
            writeConstraintCatch(w);
        }
        w.blank();
    }

    /**
     * FR-018 x FR-017 — M:N traversal scoped to ONE subtype. The GENERATED controller enforces
     * the gate itself (never left to the repository implementation): it composes the SAME
     * repository.findByIdAndType(id, disc) lookup the per-subtype GET already relies on — a
     * sibling subtype's id returns Optional.empty() there (the tph-cross-subtype-404 contract) —
     * and short-circuits to an EMPTY list, HTTP 200, before ever calling the traversal finder.
     * This costs one redundant primary-key lookup and adds no new persistence assumption: it
     * reuses a seam the consumer must already implement correctly for the per-subtype GET to
     * pass conformance. Without it, a copy-paste finder body (e.g. findTagsForBridge
     * implemented identically to findTags) compiles, type-checks, and silently 200s a
     * sibling's rows — nothing else in the pipeline catches that.
     */
    protected void writeTphSubtypeM2mHandler(SpringJavaWriter w, TphPlan.Subtype st, String seg, String disc,
                                             SpringM2mSupport.M2mNav nav, String pkType) {
        writeTphSubtypeM2mHandler(w, st, seg, disc, nav, pkType, null, null);
    }

    protected void writeTphSubtypeM2mHandler(SpringJavaWriter w, TphPlan.Subtype st, String seg, String disc,
                                             SpringM2mSupport.M2mNav nav, String pkType, String permission) {
        writeTphSubtypeM2mHandler(w, st, seg, disc, nav, pkType, null, permission);
    }

    protected void writeTphSubtypeM2mHandler(SpringJavaWriter w, TphPlan.Subtype st, String seg, String disc,
                                             SpringM2mSupport.M2mNav nav, String pkType, ApiSettings.Pagination page,
                                             String permission) {
        long maxLimit = page != null ? page.maxLimit() : ApiSettings.DEFAULT_MAX_PAGE_LIMIT;
        String subFinder = SpringGeneratorSupport.m2mFinderNameForSubtype(nav.relationName(), disc);
        List<String> targetHidden = targetCredentials(st.entity(), nav);
        boolean namesPerSubtype = targetRenames(st.entity(), nav);
        refuseTargetSecrets(st.entity(), nav, targetHidden);
        String reqParam = permission != null ? ", HttpServletRequest request" : "";
        w.line("@GetMapping(\"/" + seg + "/{id}/" + nav.relationName() + "\")");
        try (CodeWriter.Block m = w.block("public ResponseEntity<?> " + subFinder
                + "(@PathVariable " + pkType + " id, "
                + "@RequestParam(required = false) String limit, "
                + "@RequestParam(required = false) String offset" + reqParam + ") {");
             TimedClose __tb = timedBody(w, nav.relationName())) {
            writePermissionCheck(w, permission);
            writeM2mBounds(w, maxLimit);
            try (CodeWriter.Block b = w.block("if (repository.findByIdAndType(id, \"" + disc + "\").isEmpty()) {")) {
                w.line("return ResponseEntity.ok(List.of());");
            }
            try (CodeWriter.Block b = w.block("if (requestedLimit != null && requestedLimit == 0) {")) {
                w.line("return ResponseEntity.ok(List.of());");
            }
            long capPlusOne = Math.min(maxLimit + 1L, Integer.MAX_VALUE);
            w.line("int fetchLimit = requestedLimit != null ? requestedLimit : " + capPlusOne + ";");
            w.line("List<" + nav.targetDtoType() + "> rows = repository." + subFinder + "(id"
                + SpringGeneratorSupport.targetSubtypeCallArg(nav) + ", fetchLimit, actualOffset);");
            try (CodeWriter.Block b = w.block("if (requestedLimit == null && rows.size() > " + maxLimit + ") {")) {
                w.line("return ResponseEntity.badRequest().body(" + limitTooLargeBodyExpr(maxLimit) + ");");
            }
            w.line("return ResponseEntity.ok(" + redactAll(rowsReply(namesPerSubtype), targetHidden) + ");");
        }
        w.blank();
    }

    /** The {@code notFound()} helper the TPH handlers answer a miss through. */
    protected void writeTphNotFound(SpringJavaWriter w) {
        try (CodeWriter.Block m = w.block("private ResponseEntity<?> notFound() {")) {
            w.line("return " + NOT_FOUND_RESPONSE + ";");
        }
        w.blank();
    }

    // === MultiFileDirectGeneratorBase abstract-method stubs ====================
    @Override
    protected void writeSingleFile(MetaObject md, GeneratorIOWriter<?> writer) { /* unused */ }

    @Override
    @SuppressWarnings({ "unchecked", "rawtypes" })
    protected <T extends GeneratorIOWriter> T getSingleWriter(
            MetaDataLoader loader, MetaObject md, PrintWriter pw) {
        return null;
    }

    @Override
    @SuppressWarnings({ "unchecked", "rawtypes" })
    protected <T extends GeneratorIOWriter> T getFinalWriter(
            MetaDataLoader loader, OutputStream out) {
        return null;
    }

    @Override
    protected void writeFinalFile(Collection<MetaObject> metadata, GeneratorIOWriter<?> writer) { /* none */ }

    @Override
    protected String getSingleOutputFilePath(MetaObject md) {
        return SpringNaming.splitFqn(md.getName())[0].replace('.', '/');
    }

    @Override
    protected String getSingleOutputFilename(MetaObject md) {
        return SpringNaming.splitFqn(md.getName())[1] + "Controller.java";
    }

    /**
     * Write the per-entity {@code SORT_DEFAULT_ORDER} constant the generated {@code parseSort}
     * reads for a {@code ?sort=field} carrying no {@code :order}.
     *
     * <p>Carries DECLARED orders only — a field with no {@code @sortableDefaultOrder} is absent
     * and the generated read supplies {@code "asc"}. That split is deliberate and matches the
     * other four ports: one place per port spells the fallback, so a port cannot drift by
     * baking a different default into its allowlist.
     *
     * <p>ADR-0039: resolving accessor — {@code @sortableDefaultOrder} may be inherited via
     * {@code extends}.
     *
     * <p>Written as {@code Map.ofEntries(Map.entry(..), ..)}, deliberately NOT {@code Map.of(..)}.
     * {@code Map.of} is a set of fixed-arity overloads topping out at TEN pairs with no varargs
     * form — alternating key/value types make one impossible — so an entity whose eleventh field
     * declares {@code @sortableDefaultOrder} emits a controller that does not compile
     * ({@code no suitable method found for of(..)}). The sibling {@code SORT_ALLOWLIST} above is
     * safe at any size only because {@code Set.of} DOES have a {@code Set.of(E...)} varargs
     * overload, which is what makes {@code Map.of} look safe by analogy when it is not.
     * {@code Map.ofEntries} takes varargs and has no ceiling; it also infers K and V from the
     * assignment target at zero entries, so the empty case — the common one, since most models
     * declare no {@code @sortableDefaultOrder} at all — needs no special branch.
     */
    protected void writeSortDefaultOrders(SpringJavaWriter w, MetaObject owner, List<String> sortFields) {
        // Walk the owner's OWN field list and keep the sortable ones, rather than looking each
        // allowlist name back up. `MetaObject.getMetaField(name)` does not return null for an
        // absent name — it THROWS MetaDataNotFoundException — so a name-keyed lookup turns any
        // future divergence between the allowlist and this map into an aborted build instead of
        // a skipped entry. Today both are sourced from this same owner, so nothing diverges;
        // this keeps that from being load-bearing. Mirrors the Kotlin sibling's `firstOrNull`.
        java.util.Set<String> sortable = new java.util.LinkedHashSet<>(sortFields);
        List<String> entries = new ArrayList<>();
        for (MetaField f : owner.getMetaFields()) {
            SpringNaming.FieldNames fn = SpringNaming.fieldNamesOf(f);
            if (!sortable.contains(fn.json())) continue;
            if (!f.hasMetaAttr(MetaField.ATTR_SORTABLE_DEFAULT_ORDER)) continue;
            String v = f.getMetaAttr(MetaField.ATTR_SORTABLE_DEFAULT_ORDER).getValueAsString();
            if (!"asc".equals(v) && !"desc".equals(v)) continue;
            entries.add("Map.entry(" + fn.jsonLit() + ", \"" + v + "\")");
        }
        w.continuation("Map.ofEntries(" + String.join(", ", entries) + "));");
        w.blank();
    }

    /**
     * The DTO record components a CALLER never supplies on create, because the server owns them:
     * the primary-key field(s) and every {@code @autoSet} column.
     *
     * <p>This is the same concept {@link SpringGeneratorSupport#settableFields(MetaObject, String)}
     * already excludes for the TPH create path and the {@code <Entity>Patch} — stated here as the
     * COMPLEMENT (what to ignore) rather than the settable set, because the vanilla create
     * validates the whole DTO for its {@code @Valid} cascade and filters the result.</p>
     *
     * <p>Returned as record-component names, which is what a {@code ConstraintViolation}'s
     * property path spells for a record.</p>
     */
    protected static List<String> serverOwnedOnCreate(MetaObject entity) {
        List<String> pkFields = entity.getIdentities(true).stream()
            .filter(com.metaobjects.identity.MetaIdentity::isPrimary)
            .findFirst()
            .map(com.metaobjects.identity.MetaIdentity::getFields)
            .orElse(List.of());

        java.util.Set<String> denied = SpringGeneratorSupport.hierarchyWriteDeniedNames(entity);
        SpringGeneratorSupport.WriteGroupResolution createGroup =
            SpringGeneratorSupport.resolveWriteGroup(entity, com.metaobjects.screens.MetaGroup.NAME_CREATE);
        List<String> out = new ArrayList<>();
        // Every DTO component, not only scalars: the create strip (createDeniedNames) nulls a
        // readOnly / derived value-object jsonb component too, so its @NotNull must be ignored here.
        for (MetaField f : SpringGeneratorSupport.dtoComponentFields(entity)) {
            // #484: a write-denied field is IGNORED on create, so a @NotNull on it describes the
            // response shape and must not reject a body that (necessarily) omits it.
            boolean excludedByCreateGroup = createGroup.allowedFields() != null
                && !createGroup.allowedFields().contains(f.getName());
            if (pkFields.contains(f.getName()) || AutoSetSupport.isAutoSet(f)
                    || denied.contains(f.getName()) || isNonSettableOnCreate(f)
                    || excludedByCreateGroup) {
                String component = SpringNaming.recordComponentName(f.getName());
                if (!out.contains(component)) out.add(component);
            }
        }
        return out;
    }

    /**
     * Closes a write handler's {@code try} with the cross-port constraint-violation mapping.
     *
     * <p>A generated CRUD route had no try/catch around its write, so a driver failure reached
     * Spring's default handler and came back as a bare 500 — for a client-supplied foreign key
     * that does not exist, or a value duplicating a unique one, both of which are CLIENT errors
     * the model already describes ({@code identity.reference}, {@code identity.secondary}).
     * Unrecognised throwables are RETHROWN, so the operator keeps the full diagnostic and the
     * caller still gets a plain 500 carrying none of it. When the table holds a credential
     * ({@link #redactAs}), a database error is rethrown without the driver's text, because the
     * framework logs it and that text can carry the row.</p>
     *
     * <p>{@code RuntimeException} rather than {@code Exception}: every Spring data-access failure
     * is unchecked, and widening it here would force a checked-exception signature onto handlers
     * that cannot throw one.</p>
     *
     * <p>The caller opens its {@code try} with {@link #CATCH_RUNTIME} as the block's closing
     * line, so this writes the body of that {@code catch}.</p>
     */
    protected void writeConstraintCatch(SpringJavaWriter w) {
        String unrecognised = redactAs == null ? "e" : "ConstraintErrors.withoutValues(\"" + redactAs + "\", e)";
        try (CodeWriter.Block c = w.bodyBlock()) {
            w.line("ConstraintErrors.Failure failure = ConstraintErrors.classify(e);");
            w.line("if (failure == null) throw " + unrecognised + ";");
            w.text("""
                return ResponseEntity.status(failure.status())
                        .body(Map.of("error", failure.error(), "constraint", failure.constraint()));
                """);
        }
    }

    /** The credential wire names of the TARGET of {@code source}'s M:N relationship {@code nav} (#484). */
    protected static List<String> targetCredentials(MetaObject source, SpringM2mSupport.M2mNav nav) {
        MetaObject target = targetOf(source, nav);
        if (target == null) return List.of();
        // A TPH base target's rows are shared-table rows of every subtype, so a credential
        // declared on any subtype is hidden too.
        List<MetaField> fields = new ArrayList<>(SpringGeneratorSupport.dtoComponentFields(target));
        fields.addAll(TphPlan.everySubtypeField(target, source.getLoader()));
        return SpringGeneratorSupport.credentialNames(fields);
    }

    /** Refuse a traversal whose target rows would carry a {@code @secret} member inside an object. */
    protected static void refuseTargetSecrets(MetaObject source, SpringM2mSupport.M2mNav nav, List<String> hidden) {
        MetaObject target = targetOf(source, nav);
        if (target == null) return;
        SpringGeneratorSupport.refuseSentSecrets(
            "\"" + source.getShortName() + "." + nav.relationName() + "\"", target, hidden);
    }

    /** Whether {@code nav} reads whole-table rows of a hierarchy that renames a field. */
    private boolean targetRenames(MetaObject source, SpringM2mSupport.M2mNav nav) {
        MetaObject target = targetOf(source, nav);
        return target != null && RestSurfaceGate.hierarchyRenames(target, loader);
    }

    private static MetaObject targetOf(MetaObject source, SpringM2mSupport.M2mNav nav) {
        for (com.metaobjects.relationship.MetaRelationship rel : source.getRelationships()) {
            if (nav.relationName().equals(rel.getShortName())) {
                return com.metaobjects.loader.References.refTarget(
                    rel, com.metaobjects.relationship.MetaRelationship.ATTR_OBJECT_REF);
            }
        }
        return null;
    }

    /**
     * The {@code @required} fields a create may leave out because the database works out their
     * starting value ({@code @dbDefault}, or a listed {@code @default} spelling such as
     * {@code now()}), less the ones {@link #serverOwnedOnCreate} already covers. The
     * {@code @NotNull} stays on the DTO: a PATCH that sends an explicit null is still refused.
     */
    protected static List<MetaField> databaseFilledOnCreate(MetaObject entity) {
        List<String> serverOwned = serverOwnedOnCreate(entity);
        List<MetaField> out = new ArrayList<>();
        for (MetaField f : SpringGeneratorSupport.dtoComponentFields(entity)) {
            if (com.metaobjects.database.DatabaseDefault.expression(f) != null && SpringGeneratorSupport.isRequired(f)
                    && !serverOwned.contains(SpringNaming.recordComponentName(f.getName()))) {
                out.add(f);
            }
        }
        return out;
    }

    /**
     * One {@code filled.put(...)} statement per DTO component with a literal {@code @default}
     * this can spell (an enum member, a boolean, a number, a string), guarded by its absence from
     * the body. A SQL-expression default is the database's, an array or a temporal default has no
     * literal here, and a server-owned or {@code @autoSet} column is never the caller's to send.
     */
    protected static List<String> createDefaultPuts(MetaObject entity, List<MetaField> components) {
        List<String> out = new ArrayList<>();
        List<String> pkFields = entity.getIdentities(true).stream()
            .filter(com.metaobjects.identity.MetaIdentity::isPrimary)
            .findFirst()
            .map(com.metaobjects.identity.MetaIdentity::getFields)
            .orElse(List.of());
        java.util.Set<String> denied = SpringGeneratorSupport.hierarchyWriteDeniedNames(entity);
        for (MetaField f : components) {
            if (f.isArrayType() || pkFields.contains(f.getName()) || denied.contains(f.getName())
                    || isNonSettableOnCreate(f) || AutoSetSupport.isAutoSet(f)) continue;
            // ADR-0039: resolving — @default may be inherited via extends.
            // A default the database works out (@dbDefault, now()) is the database's to fill.
            Object raw = com.metaobjects.database.DatabaseDefault.plainDefault(f);
            if (raw == null) continue;
            String text = raw.toString();
            String value = switch (f.getSubType()) {
                case com.metaobjects.field.EnumField.SUBTYPE_ENUM -> {
                    Object values = f.hasMetaAttr(com.metaobjects.field.EnumField.ATTR_VALUES)
                        ? f.getMetaAttr(com.metaobjects.field.EnumField.ATTR_VALUES).getValue() : null;
                    yield values instanceof List<?> l && l.stream().anyMatch(v -> text.equals(String.valueOf(v))) ? javaLiteral(text) : null;
                }
                case com.metaobjects.field.BooleanField.SUBTYPE_BOOLEAN ->
                    "true".equalsIgnoreCase(text) || "false".equalsIgnoreCase(text) ? text.toLowerCase() : null;
                case com.metaobjects.field.IntegerField.SUBTYPE_INT, com.metaobjects.field.LongField.SUBTYPE_LONG ->
                    text.matches("-?\\d+") ? text + "L" : null;
                case com.metaobjects.field.DoubleField.SUBTYPE_DOUBLE, com.metaobjects.field.FloatField.SUBTYPE_FLOAT ->
                    text.matches("-?\\d+(\\.\\d+)?([eE][-+]?\\d+)?") ? text + "d" : null;
                case com.metaobjects.field.DecimalField.SUBTYPE_DECIMAL ->
                    text.matches("-?\\d+(\\.\\d+)?") ? "new java.math.BigDecimal(\"" + text + "\")" : null;
                case com.metaobjects.field.StringField.SUBTYPE_STRING -> javaLiteral(text);
                default -> null;
            };
            if (value == null) continue;
            String key = SpringNaming.fieldNamesOf(f).jsonLit();
            out.add("if (!filled.has(" + key + ")) filled.put(" + key + ", " + value + ");");
        }
        return out;
    }

    protected static String javaLiteral(String text) {
        return "\"" + SpringGeneratorSupport.escapeJavaString(text) + "\"";
    }

    /** The body of a create handler bound to the raw {@code JsonNode body}: refuse a
     *  non-object body, drop keys outside an explicit create group, fill the absent defaulted
     *  fields ({@link #createDefaultPuts}), bind {@code dto}. */
    protected void writeFillDefaults(SpringJavaWriter w, String dtoName, List<String> puts, boolean rejectUnknown) {
        writeFillDefaults(w, dtoName, puts, rejectUnknown, null);
    }

    protected void writeFillDefaults(SpringJavaWriter w, String dtoName, List<String> puts,
                                     boolean rejectUnknown, Set<String> allowedCreateFields) {
        w.text("""
            if (!(body instanceof com.fasterxml.jackson.databind.node.ObjectNode given)) {
                return ResponseEntity.badRequest().body(new ValidationIssues()
                        .add(ValidationIssues.INVALID_TYPE, java.util.List.of(), "request body must be a JSON object").body());
            }
            """);
        if (rejectUnknown) writeUnknownFieldsGuard(w, true);
        w.line("com.fasterxml.jackson.databind.node.ObjectNode filled = given.deepCopy();");
        if (allowedCreateFields != null) {
            w.line("filled.retain(java.util.List.of(" + quotedList(allowedCreateFields) + "));");
        }
        for (String put : puts) w.line(put);
        w.line(dtoName + " dto;");
        try (CodeWriter.Block t = w.block("try {",
                "} catch (com.fasterxml.jackson.core.JsonProcessingException | IllegalArgumentException e) {")) {
            w.line("dto = objectMapper.treeToValue(filled, " + dtoName + ".class);");
        }
        try (CodeWriter.Block c = w.bodyBlock()) {
            w.line("return ResponseEntity.badRequest().body(UnreadableBody.envelope(e));");
        }
    }

    /** Map a write group's allowed model field names to their wire JSON keys (ADR-0079). */
    protected static Set<String> allowedWireKeys(MetaObject entity, Set<String> allowedFields) {
        if (allowedFields == null) return null;
        Set<String> out = new java.util.LinkedHashSet<>(allowedFields.size());
        for (String modelName : allowedFields) {
            out.add(entity.hasMetaField(modelName)
                ? SpringNaming.fieldNamesOf(entity.getMetaField(modelName)).json()
                : modelName);
        }
        return out;
    }

    /** ADR-0075: enforce view-level validators attached to the active {@code create} group views. */
    protected void writeCreateViewValidation(
            SpringJavaWriter w, MetaObject entity, List<MetaField> fields,
            SpringGeneratorSupport.WriteGroupResolution createGroup) {
        if (createGroup.viewValidatorsByField().isEmpty()) return;
        for (MetaField f : fields) {
            List<MetaValidator> vals = createGroup.viewValidatorsByField().get(f.getName());
            if (vals == null || vals.isEmpty()) continue;
            if (createGroup.allowedFields() != null && !createGroup.allowedFields().contains(f.getName())) continue;
            if (f.isDerived() || isNonSettableOnCreate(f) || AutoSetSupport.isAutoSet(f)) continue;
            SpringNaming.FieldNames fn = SpringNaming.fieldNamesOf(f);
            String comp = fn.member();
            String expr = "dto." + comp + "()";
            String wire = fn.jsonLit();
            boolean isArray = f.isArrayType();
            boolean isString = !isArray && com.metaobjects.field.StringField.SUBTYPE_STRING.equals(f.getSubType());
            boolean hasAuthoredMinLen = hasAuthoredMinLength(f, vals);
            boolean serverFilled = com.metaobjects.database.DatabaseDefault.hasStartingValue(f);
            for (MetaValidator v : vals) {
                if (v instanceof com.metaobjects.validator.RequiredValidator) {
                    if (!serverFilled) {
                        w.line("if (" + expr + " == null) __issues.addField(ValidationIssues.INVALID_TYPE, " + wire + ", \"must not be null\");");
                    }
                    if (isString && !hasAuthoredMinLen) {
                        w.line("if (" + expr + " != null && " + expr + ".isEmpty()) __issues.addField(ValidationIssues.TOO_SMALL, " + wire + ", \"must not be empty\");");
                    }
                } else if (v instanceof com.metaobjects.validator.LengthValidator lv && isString) {
                    Integer min = validatorIntAttr(lv, com.metaobjects.validator.LengthValidator.ATTR_MIN);
                    Integer max = validatorIntAttr(lv, com.metaobjects.validator.LengthValidator.ATTR_MAX);
                    if (min != null && min > 0) {
                        w.line("if (" + expr + " != null && " + expr + ".length() < " + min + ") __issues.addField(ValidationIssues.TOO_SMALL, " + wire + ", \"size must be at least " + min + "\");");
                    }
                    if (max != null) {
                        w.line("if (" + expr + " != null && " + expr + ".length() > " + max + ") __issues.addField(ValidationIssues.TOO_BIG, " + wire + ", \"size must be at most " + max + "\");");
                    }
                } else if (v instanceof com.metaobjects.validator.RegexValidator rv && isString) {
                    String pat = validatorStringAttr(rv, com.metaobjects.validator.RegexValidator.ATTR_PATTERN);
                    if (pat != null) {
                        w.line("if (" + expr + " != null && !java.util.regex.Pattern.compile(" + javaLiteral(pat) + ").matcher(" + expr + ").matches()) __issues.addField(ValidationIssues.INVALID_FORMAT, " + wire + ", \"must match pattern\");");
                    }
                } else if (v instanceof com.metaobjects.validator.NumericValidator nv && !isArray) {
                    Double min = validatorDoubleAttr(nv, com.metaobjects.validator.NumericValidator.ATTR_MIN);
                    Double max = validatorDoubleAttr(nv, com.metaobjects.validator.NumericValidator.ATTR_MAX);
                    if (min != null) {
                        w.line("if (" + expr + " != null && ((Number) " + expr + ").doubleValue() < " + min + "d) __issues.addField(ValidationIssues.TOO_SMALL, " + wire + ", \"must be at least " + min + "\");");
                    }
                    if (max != null) {
                        w.line("if (" + expr + " != null && ((Number) " + expr + ").doubleValue() > " + max + "d) __issues.addField(ValidationIssues.TOO_BIG, " + wire + ", \"must be at most " + max + "\");");
                    }
                } else if (v instanceof com.metaobjects.validator.ArrayValidator av && isArray) {
                    Integer min = validatorIntAttr(av, com.metaobjects.validator.ArrayValidator.ATTR_MIN);
                    Integer max = validatorIntAttr(av, com.metaobjects.validator.ArrayValidator.ATTR_MAX);
                    if (min != null && min > 0) {
                        w.line("if (" + expr + " != null && " + expr + ".size() < " + min + ") __issues.addField(ValidationIssues.TOO_SMALL, " + wire + ", \"size must be at least " + min + "\");");
                    }
                    if (max != null) {
                        w.line("if (" + expr + " != null && " + expr + ".size() > " + max + ") __issues.addField(ValidationIssues.TOO_BIG, " + wire + ", \"size must be at most " + max + "\");");
                    }
                }
            }
        }
    }

    /** ADR-0075: enforce view-level validators attached to the active {@code update} group views on {@code __assigned}. */
    protected void writeUpdateViewValidation(
            SpringJavaWriter w, MetaObject entity, List<MetaField> settable,
            SpringGeneratorSupport.WriteGroupResolution updateGroup) {
        if (updateGroup.viewValidatorsByField().isEmpty()) return;
        for (MetaField f : settable) {
            List<MetaValidator> vals = updateGroup.viewValidatorsByField().get(f.getName());
            if (vals == null || vals.isEmpty()) continue;
            SpringNaming.FieldNames fn = SpringNaming.fieldNamesOf(f);
            String modelLit = javaLiteral(fn.model());
            String wire = fn.jsonLit();
            boolean isArray = f.isArrayType();
            boolean isString = !isArray && com.metaobjects.field.StringField.SUBTYPE_STRING.equals(f.getSubType());
            boolean hasAuthoredMinLen = hasAuthoredMinLength(f, vals);
            List<String> checks = new ArrayList<>();
            for (MetaValidator v : vals) {
                if (v instanceof com.metaobjects.validator.RequiredValidator && isString && !hasAuthoredMinLen) {
                    checks.add("if (__v instanceof String __s && __s.isEmpty()) __issues.addField(ValidationIssues.TOO_SMALL, " + wire + ", \"must not be empty\");");
                } else if (v instanceof com.metaobjects.validator.LengthValidator lv && isString) {
                    Integer min = validatorIntAttr(lv, com.metaobjects.validator.LengthValidator.ATTR_MIN);
                    Integer max = validatorIntAttr(lv, com.metaobjects.validator.LengthValidator.ATTR_MAX);
                    if (min != null && min > 0) {
                        checks.add("if (__v instanceof String __s && __s.length() < " + min + ") __issues.addField(ValidationIssues.TOO_SMALL, " + wire + ", \"size must be at least " + min + "\");");
                    }
                    if (max != null) {
                        checks.add("if (__v instanceof String __s && __s.length() > " + max + ") __issues.addField(ValidationIssues.TOO_BIG, " + wire + ", \"size must be at most " + max + "\");");
                    }
                } else if (v instanceof com.metaobjects.validator.RegexValidator rv && isString) {
                    String pat = validatorStringAttr(rv, com.metaobjects.validator.RegexValidator.ATTR_PATTERN);
                    if (pat != null) {
                        checks.add("if (__v instanceof String __s && !java.util.regex.Pattern.compile(" + javaLiteral(pat) + ").matcher(__s).matches()) __issues.addField(ValidationIssues.INVALID_FORMAT, " + wire + ", \"must match pattern\");");
                    }
                } else if (v instanceof com.metaobjects.validator.NumericValidator nv && !isArray) {
                    Double min = validatorDoubleAttr(nv, com.metaobjects.validator.NumericValidator.ATTR_MIN);
                    Double max = validatorDoubleAttr(nv, com.metaobjects.validator.NumericValidator.ATTR_MAX);
                    if (min != null) {
                        checks.add("if (__v instanceof Number __n && __n.doubleValue() < " + min + "d) __issues.addField(ValidationIssues.TOO_SMALL, " + wire + ", \"must be at least " + min + "\");");
                    }
                    if (max != null) {
                        checks.add("if (__v instanceof Number __n && __n.doubleValue() > " + max + "d) __issues.addField(ValidationIssues.TOO_BIG, " + wire + ", \"must be at most " + max + "\");");
                    }
                } else if (v instanceof com.metaobjects.validator.ArrayValidator av && isArray) {
                    Integer min = validatorIntAttr(av, com.metaobjects.validator.ArrayValidator.ATTR_MIN);
                    Integer max = validatorIntAttr(av, com.metaobjects.validator.ArrayValidator.ATTR_MAX);
                    if (min != null && min > 0) {
                        checks.add("if (__v instanceof java.util.Collection<?> __c && __c.size() < " + min + ") __issues.addField(ValidationIssues.TOO_SMALL, " + wire + ", \"size must be at least " + min + "\");");
                    }
                    if (max != null) {
                        checks.add("if (__v instanceof java.util.Collection<?> __c && __c.size() > " + max + ") __issues.addField(ValidationIssues.TOO_BIG, " + wire + ", \"size must be at most " + max + "\");");
                    }
                }
            }
            if (checks.isEmpty()) continue;
            try (CodeWriter.Block b = w.block("if (__assigned.get(" + modelLit + ") != null) {")) {
                w.line("Object __v = __assigned.get(" + modelLit + ");");
                for (String c : checks) w.line(c);
            }
        }
    }

    private static boolean hasAuthoredMinLength(MetaField<?> f, List<MetaValidator> extra) {
        for (MetaValidator v : f.getValidators()) {
            if (v instanceof com.metaobjects.validator.LengthValidator lv
                    && validatorIntAttr(lv, com.metaobjects.validator.LengthValidator.ATTR_MIN) != null) {
                return true;
            }
        }
        for (MetaValidator v : extra) {
            if (v instanceof com.metaobjects.validator.LengthValidator lv
                    && validatorIntAttr(lv, com.metaobjects.validator.LengthValidator.ATTR_MIN) != null) {
                return true;
            }
        }
        return false;
    }

    private static Integer validatorIntAttr(MetaValidator v, String attr) {
        if (!v.hasMetaAttr(attr, true)) return null;
        try {
            return Integer.parseInt(v.getMetaAttr(attr, true).getValueAsString().trim());
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static Double validatorDoubleAttr(MetaValidator v, String attr) {
        if (!v.hasMetaAttr(attr, true)) return null;
        try {
            return Double.parseDouble(v.getMetaAttr(attr, true).getValueAsString().trim());
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static String validatorStringAttr(MetaValidator v, String attr) {
        if (!v.hasMetaAttr(attr, true)) return null;
        return v.getMetaAttr(attr, true).getValueAsString();
    }

    /**
     * The {@code KNOWN_FIELDS} constant of a controller that refuses undeclared body keys
     * ({@code api.unknownFields: reject}, the default): every declared field name of
     * {@code declared} (the entity, or for a single-table hierarchy the base and every subtype).
     * A declared key the client may not set (generated key, readOnly, derived, {@code @autoSet},
     * a sibling subtype's column) is known: it is dropped, never refused. Writes nothing under
     * {@code drop}, which keeps the controller byte-identical to one without the setting.
     */
    protected void writeKnownFields(SpringJavaWriter w, ApiSettings api, List<MetaField> declared) {
        if (!api.rejectsUnknownFields()) return;
        Set<String> names = new java.util.LinkedHashSet<>();
        for (MetaField f : declared) names.add(SpringNaming.fieldNamesOf(f).json());
        w.doc("Every field the entity declares, as named on the wire: a body key outside it is refused.");
        w.line("private static final Set<String> KNOWN_FIELDS = Set.of(" + quotedList(names) + ");");
        w.blank();
    }

    /** The unknown-key check at the head of a PUT/PATCH handler (see {@link #writeUnknownFieldsGuard(SpringJavaWriter, boolean)}). */
    protected void writeUnknownFieldsGuard(SpringJavaWriter w, ApiSettings api) {
        if (api.rejectsUnknownFields()) writeUnknownFieldsGuard(w, true);
    }

    /** Answer {@code 400 unknown_fields} for an undeclared top-level key of {@code body}, checked on the raw JSON before any binding. */
    protected void writeUnknownFieldsGuard(SpringJavaWriter w, boolean enabled) {
        if (!enabled) return;
        w.text("""
            Map<String, Object> __unknown = UnknownBodyKeys.refusal(body, KNOWN_FIELDS);
            if (__unknown != null) {
                return ResponseEntity.badRequest().body(__unknown);
            }
            """);
    }

    /**
     * The {@code actualLimit} line of a list handler: no {@code limit} reads the page default
     * ({@code api.pagination.defaultLimit}, else {@link ApiSettings#DEFAULT_PAGE_LIMIT} = 50), and
     * a {@code limit} above the ceiling ({@code api.pagination.maxLimit}, else
     * {@link ApiSettings#DEFAULT_MAX_PAGE_LIMIT} = 1000) is
     * {@code 400 {"error": "limit_too_large", "maxLimit": N}}. A negative {@code limit} is refused
     * with the malformed-bound envelope, as the TypeScript routes refuse it, so it never reaches a
     * store that reads {@code LIMIT -1} as no limit (SQLite) and steps around the cap.
     */
    protected static String limitTooLargeMessage(long maxLimit) {
        return "At most " + maxLimit + " rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit.";
    }

    protected static String limitTooLargeBodyExpr(long maxLimit) {
        return "Map.of(\"error\", \"limit_too_large\", \"maxLimit\", " + maxLimit
            + ", \"message\", \"" + limitTooLargeMessage(maxLimit) + "\")";
    }

    /** Parse {@code limit} and {@code offset} for an M:N traversal using {@code parseBound}. */
    protected void writeM2mBounds(SpringJavaWriter w, long maxLimit) {
        w.line("Integer requestedLimit = null;");
        try (CodeWriter.Block b = w.block("if (limit != null) {")) {
            w.line("Long parsed = parseBound(limit, 0);");
            try (CodeWriter.Block c = w.block("if (parsed == null) {")) {
                w.line("return ResponseEntity.badRequest().body(Map.of(\"error\", \"pagination.invalid_value\", \"param\", \"limit\", \"value\", limit, \"expected\", \"a non-negative integer (0 or more)\"));");
            }
            try (CodeWriter.Block c = w.block("if (parsed > " + maxLimit + ") {")) {
                w.line("return ResponseEntity.badRequest().body(" + limitTooLargeBodyExpr(maxLimit) + ");");
            }
            w.line("requestedLimit = (int) Math.min(parsed, Integer.MAX_VALUE);");
        }
        w.line("int actualOffset = 0;");
        try (CodeWriter.Block b = w.block("if (offset != null) {")) {
            w.line("Long parsed = parseBound(offset, 0);");
            try (CodeWriter.Block c = w.block("if (parsed == null) {")) {
                w.line("return ResponseEntity.badRequest().body(Map.of(\"error\", \"pagination.invalid_value\", \"param\", \"offset\", \"value\", offset, \"expected\", \"a non-negative integer (0 or more)\"));");
            }
            w.line("actualOffset = (int) Math.min(parsed, Integer.MAX_VALUE);");
        }
    }

    protected void writeLimit(SpringJavaWriter w, ApiSettings.Pagination page) {
        long defaultLimit = page != null ? page.defaultLimit() : ApiSettings.DEFAULT_PAGE_LIMIT;
        long maxLimit = page != null ? page.maxLimit() : ApiSettings.DEFAULT_MAX_PAGE_LIMIT;
        try (CodeWriter.Block b = w.block("if (query.limit() != null && query.limit() > " + maxLimit + ") {")) {
            w.line("return ResponseEntity.badRequest().body(" + limitTooLargeBodyExpr(maxLimit) + ");");
        }
        w.line("int actualLimit = query.limit() != null ? query.limit().intValue() : " + defaultLimit + ";");
    }

    /** A field no client may set on create regardless of the entity's key: readOnly or derived. */
    protected static boolean isNonSettableOnCreate(MetaField f) {
        return MetaField.MUTABILITY_READ_ONLY.equals(f.getMutability()) || f.isDerived();
    }

    /** True iff {@code entity} declares or inherits any M:N ({@code @through}) relationship. */
    protected static boolean hasDeclaredM2m(MetaObject entity) {
        for (com.metaobjects.relationship.MetaRelationship rel : entity.getRelationships()) {
            if (com.metaobjects.relationship.MetaRelationship.CARDINALITY_MANY.equals(rel.getCardinality())
                    && rel.getThrough() != null && !rel.getThrough().isEmpty()) {
                return true;
            }
        }
        return false;
    }

    /** Javadoc note explaining which single-id routes are omitted for a composite-PK entity and what to use instead. */
    protected static String compositeKeyDoc(MetaObject entity, String repoName, String routeBase, boolean hasM2m) {
        String cols = String.join(", ", RestSurfaceGate.primaryKeyFields(entity));
        String omitted = hasM2m ? "/{id} item routes and /{id}/<relation> routes" : "/{id} item routes";
        return "<p>Entity \"" + entity.getShortName() + "\" has a composite primary key (" + cols + "); "
            + omitted + " are omitted — filter {@code GET " + routeBase + "?filter[...]} or query "
            + "{@code " + repoName + "} matching every key column instead.</p>";
    }

    /** The names of {@code fields} that are a server-generated primary key of {@code entity}. */
    protected static Set<String> generatedPkNames(MetaObject entity) {
        com.metaobjects.identity.PrimaryIdentity pk = entity.getPrimaryIdentity();
        if (pk == null || !pk.isAutoGenerated() || pk.getFields().size() > 1) return Set.of();
        return new java.util.LinkedHashSet<>(pk.getFields());
    }

    /**
     * The components a plain create handler drops from the bound body before it reaches the
     * repository: write-denied ({@code @formExclude} / credential), a generated primary key (an
     * assigned key is the caller's), {@code readOnly} and derived fields.
     */
    protected static Set<String> createDeniedNames(MetaObject entity, List<MetaField> components) {
        Set<String> out = new java.util.LinkedHashSet<>(SpringGeneratorSupport.writeDeniedNames(components));
        Set<String> pk = generatedPkNames(entity);
        for (MetaField f : components) {
            if (pk.contains(f.getName()) || isNonSettableOnCreate(f)) out.add(f.getName());
        }
        return out;
    }

    /**
     * The union-DTO components a TPH per-subtype create drops: everything in
     * {@link #createDeniedNames}, the discriminator, and every column the route's subtype does not
     * itself declare (a sibling subtype's, never this route's to write).
     */
    protected static Set<String> tphCreateDeniedNames(MetaObject subtype, List<MetaField> union,
                                                      Set<String> writeDenied, String discField) {
        Set<String> out = new java.util.LinkedHashSet<>(writeDenied);
        Set<String> pk = generatedPkNames(subtype);
        java.util.Map<String, MetaField> own = new java.util.HashMap<>();
        for (MetaField f : SpringGeneratorSupport.scalarFields(subtype)) own.put(f.getName(), f);
        for (MetaField u : union) {
            MetaField f = own.get(u.getName());
            if (f == null || pk.contains(u.getName()) || u.getName().equals(discField) || isNonSettableOnCreate(f)) {
                out.add(u.getName());
            }
        }
        return out;
    }

    /** Rebuild {@code dto} with every write-denied component nulled; nothing when none is denied. */
    protected void writeStripWriteDenied(SpringJavaWriter w, String dtoName, List<MetaField> components,
                                         Set<String> writeDenied) {
        writeStripWriteDenied(w, dtoName, "dto", components, writeDenied);
    }

    /** As above, for the variable {@code dto}. */
    private static void writeStripWriteDenied(SpringJavaWriter w, String dtoName, String dto, List<MetaField> components,
                                              Set<String> writeDenied) {
        if (components.stream().noneMatch(f -> writeDenied.contains(f.getName()))) return;
        List<String> args = new ArrayList<>(components.size());
        for (MetaField f : components) {
            args.add(writeDenied.contains(f.getName())
                ? "null" : dto + "." + SpringNaming.recordComponentName(f.getName()) + "()");
        }
        w.line(dto + " = new " + dtoName + "(" + String.join(", ", args) + ");");
    }

    /** Java source for a {@code String...} argument list naming {@code hidden}. */
    protected static String hiddenArgs(List<String> hidden) {
        return SpringRedaction.args(hidden);
    }

    /** Expression for one response row with {@code hidden} removed (the row itself when none). */
    protected static String redactOne(String expr, List<String> hidden) {
        return SpringRedaction.one(expr, hidden);
    }

    /** Expression for a list of response rows with {@code hidden} removed from each. */
    protected static String redactAll(String expr, List<String> hidden) {
        return SpringRedaction.all(expr, hidden);
    }

    /** The {@code Optional.map} argument that answers 200 with a row, minus {@code hidden}. */
    protected static String okMapper(List<String> hidden) {
        return hidden.isEmpty() ? "ResponseEntity::ok" : "r -> ResponseEntity.ok(" + redactOne("r", hidden) + ")";
    }

    /** {@link #okMapper} over this controller's rows. */
    protected String rowMapper(List<String> hidden) {
        return subtypeRows ? "r -> ResponseEntity.ok(" + redactOne("r.toSubtypeDto()", hidden) + ")" : okMapper(hidden);
    }

    /** The {@code rows} of a list reply, each as the DTO of its own subtype when {@code perSubtype}. */
    private static String rowsReply(boolean perSubtype) {
        return perSubtype ? "rows.stream().map(row -> row.toSubtypeDto()).toList()" : "rows";
    }

    /** #484 — the helpers a controller uses to leave credential fields out of response bodies. */
    protected void writeRedactHelpers(SpringJavaWriter w) {
        SpringRedaction.writeHelpers(w, renamedRows);
    }

    /** The {@code SERVER_OWNED_ON_CREATE} constant; nothing, and the create handler keeps its old shape, when none. */
    protected void writeServerOwnedOnCreate(SpringJavaWriter w, MetaObject entity) {
        List<String> serverOwned = new ArrayList<>(serverOwnedOnCreate(entity));
        List<MetaField> databaseFilled = databaseFilledOnCreate(entity);
        if (serverOwned.isEmpty() && databaseFilled.isEmpty()) return;
        if (databaseFilled.isEmpty()) {
            w.text("""
                /** Components the server owns on create (primary key, @autoSet): a
                 *  @NotNull on one of these describes the RESPONSE shape and must not
                 *  reject a create body that legitimately omits it. */
                """);
        } else {
            w.text("""
                /** Components the server or the database fills on create (primary key,
                 *  @autoSet, @dbDefault): a @NotNull on one of these describes the RESPONSE
                 *  shape and must not reject a create body that legitimately omits it. */
                """);
        }
        for (MetaField f : databaseFilled) serverOwned.add(SpringNaming.recordComponentName(f.getName()));
        List<String> quoted = new ArrayList<>(serverOwned.size());
        for (String s : serverOwned) quoted.add('"' + s + '"');
        w.line("private static final Set<String> SERVER_OWNED_ON_CREATE = Set.of(" + String.join(", ", quoted) + ");");
        w.blank();
    }
}
