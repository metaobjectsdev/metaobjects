package com.metaobjects.generator.spring;

import com.metaobjects.api.ApiConstants;
import com.metaobjects.generator.FileEmittingGenerator;
import com.metaobjects.generator.spring.SpringJavaWriter;
import com.metaobjects.generator.spring.SpringNaming;
import com.metaobjects.generator.util.RuleNamesWalk;
import com.metaobjects.generator.util.RuleNamesWalk.Api;
import com.metaobjects.generator.util.RuleNamesWalk.EntityRules;
import com.metaobjects.generator.util.RuleNamesWalk.LifecycleNames;
import com.metaobjects.generator.util.RuleNamesWalk.Members;
import com.metaobjects.generator.util.RuleNamesWalk.Operation;
import com.metaobjects.generator.util.RuleNamesWalk.PackageNames;
import com.metaobjects.generator.util.RuleNamesWalk.Transition;
import com.metaobjects.database.ColumnNaming;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.References;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.function.Function;

/**
 * The names a model's business rules give (ADR-0066, ADR-0067 layer 0), as constants: hand code
 * that names an operation, a permission, an error, a state or a transition stops compiling when the
 * model renames it.
 *
 * <ul>
 *   <li>{@code <Entity>Rules} — one per entity with a lifecycle: a nested class per lifecycle field
 *       with its states and transitions as enums, its initial and terminal states, and the
 *       permission each derived command asks.</li>
 *   <li>{@code <Api>Operations} — one per {@code api.operational}: the API's full name, and a nested
 *       class per operation with its name, its permission and its {@code @errors} codes.</li>
 *   <li>{@code RulePermissions} — one per package that asks a permission: all of them.</li>
 *   <li>{@code RuleErrorCodes} — one per package with any of the above: the codes the enforcing
 *       shell answers on its own, and every business error the package declares.</li>
 * </ul>
 *
 * <p>A {@code @public} operation or transition has no permission constant: there is nothing to ask.
 * The jobs and resources of a {@code system.software} are written by the {@code names} generator.</p>
 *
 * <p>An entity selection narrows the {@code <Entity>Rules} files only; the others are per API and
 * per package. A type the model itself already holds in the same package keeps its name: the names
 * file is left out, with a warning.</p>
 *
 * <p>Args: {@code outputDir} (required).</p>
 */
public class SpringRulesNamesGenerator extends FileEmittingGenerator {

    private static final Logger LOG = LoggerFactory.getLogger(SpringRulesNamesGenerator.class);

    @Override
    protected List<EmittedFile> generate(MetaDataLoader loader) {
        RuleNamesWalk.Model model = RuleNamesWalk.of(loader);
        List<EmittedFile> files = new ArrayList<>();
        Members types = new Members("rules-names");
        for (EntityRules e : model.entities()) {
            if (!isSelected(e.entity())) continue;
            String type = RuleNamesWalk.typeIdent(e.entity().getShortName()) + "Rules";
            place(files, loader, types, References.effectivePackageOf(e.entity()), type, e.entity().getName(), w -> writeEntity(w, type, e));
        }
        for (Api api : model.apis()) {
            String type = RuleNamesWalk.typeIdent(api.node().getShortName()) + "Operations";
            place(files, loader, types, References.effectivePackageOf(api.node()), type, api.fullName(), w -> writeApi(w, type, api));
        }
        for (PackageNames p : model.packages()) {
            String node = "package \"" + p.pkg() + "\"";
            if (!p.permissions().isEmpty()) {
                place(files, loader, types, p.pkg(), "RulePermissions", node, w -> writePermissions(w, p));
            }
            place(files, loader, types, p.pkg(), "RuleErrorCodes", node, w -> writeErrorCodes(w, p));
        }
        return files;
    }

    private interface Body {
        void write(SpringJavaWriter w);
    }

    private void place(List<EmittedFile> files, MetaDataLoader loader, Members types, String pkg, String type,
                       String node, Body body) {
        String owner = RuleNamesWalk.ownerOf(loader.getRoot(), pkg, type);
        if (owner != null) {
            LOG.warn("rules-names: {}: no {} file is written, because {} already gives that name in the same "
                + "package. Rename one.", node, type, owner);
            return;
        }
        String javaPkg = SpringNaming.toJavaPackage(pkg);
        String path = (javaPkg.isEmpty() ? "" : javaPkg.replace('.', '/') + "/") + type + ".java";
        types.add(path, node);
        SpringJavaWriter w = new SpringJavaWriter();
        if (!javaPkg.isEmpty()) w.packageName(javaPkg);
        body.write(w);
        files.add(new EmittedFile(path, w.toString()));
    }

    /** The {@code <Entity>Rules} class. */
    protected void writeEntity(SpringJavaWriter w, String type, EntityRules rules) {
        String entity = rules.entity().getShortName();
        w.doc("GENERATED — the lifecycle names of " + entity
            + ": states, transitions and the permissions its derived commands ask (ADR-0066).");
        try (var c = w.block("public final class " + type + " {")) {
            w.line("private " + type + "() {}");
            Members members = new Members(entity + " lifecycles", type, "String");
            for (LifecycleNames l : rules.lifecycles()) {
                w.blank();
                writeLifecycle(w, entity, l, type,
                    members.add(RuleNamesWalk.typeIdent(l.field()), "field \"" + l.field() + "\""));
            }
        }
    }

    /** One lifecycle field as a nested class. */
    protected void writeLifecycle(SpringJavaWriter w, String entity, LifecycleNames l, String outer, String type) {
        String where = entity + "." + l.field();
        List<Transition> asking = l.transitions().stream().filter(t -> t.permission() != null).toList();
        // A nested type may not take the name of a type around it.
        Members inner = new Members(where, outer);
        inner.add(type, "field \"" + l.field() + "\"");
        for (String nested : List.of("States", "Transitions", "Permissions")) inner.add(nested, "the generated code");

        w.doc("The lifecycle held in field \"" + l.field() + "\".");
        try (var c = w.block("public static final class " + type + " {")) {
            w.line("private " + type + "() {}");
            constant(w, "FIELD", l.field());
            if (l.initial() != null) {
                w.doc("The state a new row starts in: the enum's @default.");
                w.line("public static final States INITIAL = States." + member(l.initial()) + ";");
            }
            w.doc("The states no transition leaves.");
            w.line("public static final java.util.List<States> TERMINAL_STATES = ",
                SpringJavaWriter.call("java.util.List.of", l.terminal().stream().map(s -> "States." + member(s)).toArray()), ";");
            w.blank();
            writeEnum(w, "States", "The lifecycle's states: the enum's @values.", where + " states", "state", l.states());
            w.blank();
            writeEnum(w, "Transitions", "The lifecycle's transitions.", where + " transitions", "transition",
                l.transitions().stream().map(Transition::name).toList());
            if (!asking.isEmpty()) {
                w.blank();
                writeGroup(w, "Permissions", "The permission each derived command asks the policy about, by transition.",
                    where + " permissions", "transition", asking, Transition::name, Transition::permission);
            }
        }
    }

    /** The {@code <Api>Operations} class. */
    protected void writeApi(SpringJavaWriter w, String type, Api api) {
        String name = api.node().getShortName();
        w.doc("GENERATED — the operations of API \"" + name
            + "\": each one's name, permission and declared error codes (ADR-0066).");
        try (var c = w.block("public final class " + type + " {")) {
            w.line("private " + type + "() {}");
            w.doc("The API's full name.");
            constant(w, "API_FULL_NAME", api.fullName());
            Members members = new Members("api \"" + name + "\" operations", type, "String");
            for (Operation op : api.operations()) {
                w.blank();
                writeOperation(w, op, members.add(RuleNamesWalk.typeIdent(op.name()), "operation \"" + op.name() + "\""));
            }
        }
    }

    /** One operation as a nested class. */
    protected void writeOperation(SpringJavaWriter w, Operation op, String type) {
        w.doc("operation." + op.kind() + " \"" + op.name() + "\".");
        try (var c = w.block("public static final class " + type + " {")) {
            w.line("private " + type + "() {}");
            constant(w, "NAME", op.name());
            if (op.permission() != null) {
                w.doc("The permission the operation asks the policy about.");
                constant(w, "PERMISSION", op.permission());
            }
            if (!op.errors().isEmpty()) {
                new Members("operation \"" + op.name() + "\"", "Errors").add(type, "operation \"" + op.name() + "\"");
                w.blank();
                writeGroup(w, "Errors", "The business error codes a body may refuse with: the operation's @errors.",
                    "operation \"" + op.name() + "\" errors", "error", op.errors(), e -> e, e -> e);
            }
        }
    }

    /** The {@code RulePermissions} class of a package. */
    protected void writePermissions(SpringJavaWriter w, PackageNames p) {
        w.doc("GENERATED — every permission this package's operations and lifecycle commands ask (ADR-0066).");
        try (var c = w.block("public final class RulePermissions {")) {
            w.line("private RulePermissions() {}");
            list(w, "ALL", p.permissions());
        }
    }

    /** The {@code RuleErrorCodes} class of a package. */
    protected void writeErrorCodes(SpringJavaWriter w, PackageNames p) {
        w.doc("GENERATED — the error codes the enforcing shell answers on its own (ADR-0066 §6), which a declared",
            "@errors code may not be, and the business errors this package declares.");
        try (var c = w.block("public final class RuleErrorCodes {")) {
            w.line("private RuleErrorCodes() {}");
            for (String code : ApiConstants.SHELL_ERROR_CODES) constant(w, member(code), code);
            w.blank();
            w.doc("Every business error this package's operations declare (@errors).");
            list(w, "BUSINESS_ERRORS", p.businessErrors());
        }
    }

    private static void writeEnum(SpringJavaWriter w, String type, String doc, String scope, String kind, List<String> names) {
        Members members = new Members(scope);
        w.doc(doc);
        try (var c = w.block("public enum " + type + " {")) {
            for (int i = 0; i < names.size(); i++) {
                String name = names.get(i);
                w.line(members.add(member(name), kind + " \"" + name + "\"") + "(" + SpringJavaWriter.str(name) + ")"
                    + (i < names.size() - 1 ? "," : ";"));
            }
            w.blank();
            w.line("private final String value;");
            w.blank();
            w.line(type + "(String value) { this.value = value; }");
            w.blank();
            w.doc("The name as the model spells it.");
            w.line("public String value() { return value; }");
        }
    }

    private static <T> void writeGroup(SpringJavaWriter w, String type, String doc, String scope, String kind,
                                       List<T> items, Function<T, String> name, Function<T, String> value) {
        Members members = new Members(scope);
        w.doc(doc);
        try (var c = w.block("public static final class " + type + " {")) {
            w.line("private " + type + "() {}");
            for (T item : items) {
                constant(w, members.add(member(name.apply(item)), kind + " \"" + name.apply(item) + "\""), value.apply(item));
            }
        }
    }

    private static void constant(SpringJavaWriter w, String member, String value) {
        w.line("public static final String " + member + " = " + SpringJavaWriter.str(value) + ";");
    }

    private static void list(SpringJavaWriter w, String member, List<String> values) {
        w.line("public static final java.util.List<String> " + member + " = ",
            SpringJavaWriter.call("java.util.List.of", values.stream().map(SpringJavaWriter::str).toArray()), ";");
    }

    /** {@code noCarrierAvailable} and {@code no_carrier_available} become {@code NO_CARRIER_AVAILABLE}. */
    protected static String member(String name) {
        return ColumnNaming.toSnakeCase(name).toUpperCase(Locale.ROOT);
    }
}
