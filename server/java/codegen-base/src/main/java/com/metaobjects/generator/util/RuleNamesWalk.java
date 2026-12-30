package com.metaobjects.generator.util;

import com.metaobjects.MetaData;
import com.metaobjects.MetaRoot;
import com.metaobjects.api.ApiConstants;
import com.metaobjects.api.Lifecycles;
import com.metaobjects.api.RulesCheck;
import com.metaobjects.field.MetaField;
import com.metaobjects.generator.GeneratorException;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.References;
import com.metaobjects.object.MetaObject;
import com.metaobjects.systems.SystemsConstants;
import com.metaobjects.systems.SystemsNode;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;

/**
 * The names the JVM {@code rules-names} generators write (ADR-0066, ADR-0067 layer 0): the states,
 * transitions, permissions and errors a model declares or derives, and the operations of its APIs.
 *
 * <p>Engine, not emit: the Spring and Kotlin generators render these records, and an owned copy of
 * either keeps calling this walk. Everything here is read through the code {@code verify}'s rules
 * check runs, so a permission name written into a constant is the one {@code verify} reports.</p>
 */
public final class RuleNamesWalk {

    private RuleNamesWalk() {
    }

    /** A transition, and the permission its derived command asks; {@code null} when it derives none or is {@code @public}. */
    public record Transition(String name, String permission) {
    }

    /** One lifecycle field of an entity. {@code initial} is {@code null} when the enum has no {@code @default}. */
    public record LifecycleNames(String field, List<String> states, String initial, List<String> terminal,
                                 List<Transition> transitions) {
    }

    /** An entity with at least one lifecycle. */
    public record EntityRules(MetaObject entity, List<LifecycleNames> lifecycles) {
    }

    /** A declared operation; {@code permission} is {@code null} when it is {@code @public}. */
    public record Operation(String name, String kind, String permission, List<String> errors) {
    }

    /** An {@code api.operational} with at least one operation. */
    public record Api(MetaData node, List<Operation> operations) {
        /** The API's full name: package and name. */
        public String fullName() {
            return node.getName();
        }
    }

    /** A metadata package's permissions and declared business errors, each once and sorted. */
    public record PackageNames(String pkg, List<String> permissions, List<String> businessErrors) {
    }

    /** Everything the model has a name for, whatever this run selected. */
    public record Model(List<EntityRules> entities, List<Api> apis, List<PackageNames> packages) {
    }

    /** The model's own names: nothing an imported dependency declares. */
    public static Model of(MetaDataLoader loader) {
        MetaRoot root = loader.getRoot();
        Map<String, TreeSet<String>> permissions = new TreeMap<>();
        Map<String, TreeSet<String>> errors = new TreeMap<>();

        List<EntityRules> entities = new ArrayList<>();
        for (MetaObject entity : GeneratorUtil.ownMetaObjects(loader)) {
            List<Lifecycles.Lifecycle> lifecycles = Lifecycles.lifecyclesOf(entity);
            if (lifecycles.isEmpty()) continue;
            String pkg = References.effectivePackageOf(entity);
            TreeSet<String> asked = permissions.computeIfAbsent(pkg, k -> new TreeSet<>());
            List<MetaData> commands = RulesCheck.commandTransitions(root, root.getRulesSettings(), entity);
            List<LifecycleNames> names = new ArrayList<>();
            for (Lifecycles.Lifecycle l : lifecycles) {
                List<Transition> transitions = new ArrayList<>();
                for (MetaData t : l.transitions()) {
                    String permission = Lifecycles.containsIdentity(commands, t)
                        ? RulesCheck.transitionCommandPermission(entity, t) : null;
                    if (permission != null) asked.add(permission);
                    transitions.add(new Transition(t.getShortName(), permission));
                }
                names.add(new LifecycleNames(l.field().getShortName(), l.states(), l.initial(),
                    Lifecycles.terminalStates(l), transitions));
            }
            entities.add(new EntityRules(entity, names));
        }

        List<Api> apis = new ArrayList<>();
        for (MetaData api : root.getChildren(MetaData.class, true)) {
            if (!ApiConstants.TYPE_API.equals(api.getType())
                || !ApiConstants.API_SUBTYPE_OPERATIONAL.equals(api.getSubType()) || !isOwn(root, api)) continue;
            List<Operation> operations = new ArrayList<>();
            for (MetaData op : api.getChildren(MetaData.class, true)) {
                if (!ApiConstants.TYPE_OPERATION.equals(op.getType())) continue;
                operations.add(new Operation(op.getShortName(), op.getSubType(), RulesCheck.operationPermission(op),
                    Lifecycles.stringList(op, ApiConstants.ATTR_ERRORS)));
            }
            if (operations.isEmpty()) continue;
            String pkg = References.effectivePackageOf(api);
            TreeSet<String> asked = permissions.computeIfAbsent(pkg, k -> new TreeSet<>());
            TreeSet<String> codes = errors.computeIfAbsent(pkg, k -> new TreeSet<>());
            for (Operation op : operations) {
                if (op.permission() != null) asked.add(op.permission());
                codes.addAll(op.errors());
            }
            apis.add(new Api(api, operations));
        }

        List<PackageNames> packages = new ArrayList<>();
        permissions.forEach((pkg, asked) -> packages.add(new PackageNames(pkg, List.copyOf(asked),
            List.copyOf(errors.getOrDefault(pkg, new TreeSet<>())))));
        return new Model(entities, apis, packages);
    }

    /** The model's own {@code system.software} nodes, in model order. */
    public static List<MetaData> systems(MetaDataLoader loader) {
        List<MetaData> out = new ArrayList<>();
        for (MetaData node : loader.getRoot().getChildren()) {
            if (SystemsNode.TYPE_SYSTEM.equals(node.getType())
                && SystemsConstants.SYSTEM_SUBTYPE_SOFTWARE.equals(node.getSubType())
                && isOwn(loader.getRoot(), node)) out.add(node);
        }
        return out;
    }

    private static boolean isOwn(MetaRoot root, MetaData node) {
        var deps = root.getDependencySet();
        return !root.getReferenceNodes().contains(node.getName()) && (deps.isEmpty() || deps.inScope(node.getName()));
    }

    /**
     * The full name of an object or shared field of the model that already gives {@code type} its
     * name in metadata package {@code pkg}, or {@code null}. A generated names file gives way to it.
     */
    public static String ownerOf(MetaRoot root, String pkg, String type) {
        String fullName = pkg.isEmpty() ? type : pkg + "::" + type;
        for (MetaData child : root.getChildren()) {
            if ((child instanceof MetaObject || child instanceof MetaField<?>) && fullName.equals(child.getName())) return fullName;
        }
        return null;
    }

    /** {@code no_carrier_available} and {@code noCarrierAvailable} become {@code NoCarrierAvailable}. */
    public static String typeIdent(String name) {
        StringBuilder out = new StringBuilder();
        boolean upper = true;
        for (char c : name.toCharArray()) {
            if (!Character.isLetterOrDigit(c)) {
                upper = true;
                continue;
            }
            out.append(upper ? Character.toUpperCase(c) : c);
            upper = false;
        }
        return out.length() == 0 || Character.isDigit(out.charAt(0)) ? "_" + out : out.toString();
    }

    /**
     * The members of one generated type, so two model names that fold into one member
     * ({@code in_review} and {@code inReview}) are refused naming both, instead of a file that does
     * not compile.
     */
    public static final class Members {
        private final String scope;
        private final Map<String, String> seen = new HashMap<>();

        public Members(String scope, String... reserved) {
            this.scope = scope;
            for (String member : reserved) seen.put(member, "the generated code");
        }

        /** Takes {@code member} for {@code node} and returns it. */
        public String add(String member, String node) {
            String first = seen.putIfAbsent(member, node);
            if (first != null) {
                throw new GeneratorException(
                    scope + ": " + first + " and " + node + " both become the name \"" + member + "\". Rename one.");
            }
            return member;
        }
    }
}
