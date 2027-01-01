package com.metaobjects.generator.util;

import com.metaobjects.MetaData;
import com.metaobjects.MetaRoot;
import com.metaobjects.api.ApiConstants;
import com.metaobjects.api.Lifecycles;
import com.metaobjects.api.RulesCheck;
import com.metaobjects.attr.MetaAttribute;
import com.metaobjects.config.RulesSettings;
import com.metaobjects.field.MetaField;
import com.metaobjects.generator.GeneratorException;
import com.metaobjects.library.LibrarySources;
import com.metaobjects.loader.References;
import com.metaobjects.object.AppendOnly;
import com.metaobjects.object.MetaObject;
import com.metaobjects.relationship.MetaRelationship;
import com.metaobjects.systems.SystemsConstants;
import com.metaobjects.systems.SystemsRules;
import com.metaobjects.validation.ReferenceFacet;
import com.metaobjects.validation.ReferenceMatch;
import com.metaobjects.validation.SymbolTable;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Deque;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.Consumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Which declared operations the JVM service generators cover, and how (ADR-0066 §1, ADR-0067
 * layers 4 and 5): the JVM twin of the operation half of TypeScript's {@code service-walk.ts}.
 *
 * <p>Engine, not emit: the Spring and Kotlin {@code service} and {@code service-routes}
 * generators render these records, and an owned copy of either keeps calling this walk, so which
 * operations are covered, what they are named and where they are mounted stays packaged.</p>
 *
 * <p>Covered: every {@code operation.command} and {@code operation.query} of the model's
 * {@code api.operational} nodes, once per package and name (one operation declared by two
 * versions of an API is one operation), whose target is absent or is an entity the REST routes
 * serve by a single key. The method and path are {@code binding.rest}'s, else GET for a query and
 * POST for a command at {@code /<collection>/{key}/<name>} (keyed), {@code /<collection>/<name>}
 * (targeted) or {@code /<name>}, as in TypeScript.</p>
 *
 * <p>Refused, because the JVM ports have no service layer yet (no row lock, state check or
 * guarded update; the TypeScript and Rust services do it): a command with {@code @transitions},
 * and a command that answers its target's row, which the shell would read back after the body.
 * The refusal names the operation and the follow-up, so the model is never generated into a shell
 * that silently skips a rule.</p>
 */
public final class OperationWalk {

    private OperationWalk() {
    }

    /** The kind of a declared operation. */
    public enum Kind {
        COMMAND, QUERY;

        /** The metamodel subtype spelling: {@code command} or {@code query}. */
        public String spelling() {
            return name().toLowerCase(Locale.ROOT);
        }
    }

    /**
     * One declared operation a shell serves.
     *
     * @param node          the {@code operation.*} node
     * @param name          its name, which is its body's and its service method's
     * @param kind          command or query
     * @param target        the entity it acts on, or {@code null}
     * @param keyed         whether it addresses one row of {@code target} by the key in its path
     * @param keyField      {@code target}'s single key field (keyed only), else {@code null}
     * @param input         the {@code @inputRef} value object, or {@code null}
     * @param inputKeyField the input member that borrows the target's key (keyed only), or {@code null}
     * @param output        the {@code @outputRef} object, or {@code null}
     * @param many          a {@code @many} query: it answers a list and takes the list query
     * @param errors        the business errors its body may refuse with ({@code @errors}, commands only)
     * @param permission    the permission it asks the policy about; {@code null} when {@code @public}
     * @param method        the HTTP method: GET, POST, PUT, PATCH or DELETE
     * @param path          the path before the API prefix, path variables as {@code {name}}
     */
    public record Operation(MetaData node, String name, Kind kind, MetaObject target, boolean keyed,
                            MetaField<?> keyField, MetaObject input, String inputKeyField, MetaObject output,
                            boolean many, List<String> errors, String permission, String method, String path) {

        /** True when the input is read from the query string: a GET or DELETE has no body. */
        public boolean inputFromQuery() {
            return "GET".equals(method) || "DELETE".equals(method);
        }

        /** A command with no {@code @outputRef} answers 204 with no body. */
        public boolean answersNothing() {
            return kind == Kind.COMMAND && output == null;
        }

        /** Effective JSON wire name of {@link #inputKeyField()}, or {@code null} when absent (ADR-0079). */
        public String inputKeyJsonName() {
            if (input == null || inputKeyField == null) return null;
            return input.getMetaField(inputKeyField).getJsonName();
        }
    }

    /** One metadata package's declared operations, in model order. */
    public record Package(String pkg, List<Operation> operations) {
    }

    private static final Pattern PATH_VARIABLE = Pattern.compile("\\{([^}]*)}");

    private static List<String> sysRefList(MetaData node, String attr) {
        if (!node.hasMetaAttr(attr)) return List.of();
        Object raw = node.getMetaAttr(attr).getValue();
        List<String> out = new ArrayList<>();
        if (raw instanceof String s) {
            if (!s.isEmpty()) out.add(s);
        } else if (raw instanceof List<?> many) {
            for (Object v : many) {
                if (v instanceof String s && !s.isEmpty()) out.add(s);
            }
        }
        return out;
    }

    private static MetaData resolveSysRef(SymbolTable table, MetaData from, String ref, String targetType) {
        MetaData top = References.topLevelNodeOf(from);
        ReferenceMatch found = table.lookup(
            from, ref, new ReferenceFacet(List.of(targetType), null, false, false, null, null),
            References.effectivePackageOf(top));
        if (found.ambiguous() != null || found.path() == null || found.path().isEmpty()) return null;
        MetaData target = found.path().get(found.path().size() - 1);
        return targetType.equals(target.getType()) ? target : null;
    }

    /**
     * Every {@code api.operational} in {@code root} that this project only calls, never serves:
     * (1) declared in an imported dependency or a shipped library package,
     * (2) no app in own sources names it in {@code @provides}, AND
     * (3) at least one app in own sources runs as a role holding {@code grant.api} on it
     * (directly or through {@code @memberOf} groups).
     */
    public static List<MetaData> callOnlyApisOf(MetaRoot root) {
        Set<String> libPackages = LibrarySources.libraryPackages();
        List<MetaData> topNodes = new ArrayList<>();
        // ADR-0039 sanctioned own: root has no super chain, so own children are all top-level nodes.
        for (MetaData c : root.getChildren(MetaData.class, false)) {
            if (!(c instanceof MetaAttribute)) topNodes.add(c);
        }
        List<MetaData> ownSystems = new ArrayList<>();
        for (MetaData n : topNodes) {
            if ("system".equals(n.getType()) && SystemsRules.isOwnTopLevel(root, n)) {
                ownSystems.add(n);
            }
        }
        if (ownSystems.isEmpty()) return List.of();

        SymbolTable table = SymbolTable.build(root);
        Set<MetaData> provided = Collections.newSetFromMap(new IdentityHashMap<>());
        Set<MetaData> called = Collections.newSetFromMap(new IdentityHashMap<>());

        for (MetaData system : ownSystems) {
            for (MetaData app : system.getChildren(MetaData.class, true)) {
                if (!SystemsConstants.TYPE_APP.equals(app.getType())) continue;
                for (String ref : sysRefList(app, SystemsConstants.APP_ATTR_PROVIDES)) {
                    MetaData api = resolveSysRef(table, app, ref, ApiConstants.TYPE_API);
                    if (api != null) provided.add(api);
                }
                for (String roleRef : sysRefList(app, SystemsConstants.APP_ATTR_RUNS_AS)) {
                    MetaData role = resolveSysRef(table, app, roleRef, SystemsConstants.TYPE_ROLE);
                    if (role == null) continue;
                    Deque<MetaData> queue = new ArrayDeque<>();
                    Set<MetaData> seenRoles = Collections.newSetFromMap(new IdentityHashMap<>());
                    queue.add(role);
                    while (!queue.isEmpty()) {
                        MetaData cur = queue.pop();
                        if (!seenRoles.add(cur)) continue;
                        for (MetaData child : cur.getChildren(MetaData.class, true)) {
                            if ("grant".equals(child.getType())
                                && SystemsConstants.GRANT_SUBTYPE_API.equals(child.getSubType())) {
                                for (String apiRef : sysRefList(child, SystemsConstants.GRANT_ATTR_API)) {
                                    MetaData api = resolveSysRef(table, child, apiRef, ApiConstants.TYPE_API);
                                    if (api != null) called.add(api);
                                }
                            }
                        }
                        for (String grpRef : sysRefList(cur, SystemsConstants.ROLE_ATTR_MEMBER_OF)) {
                            MetaData grp = resolveSysRef(table, cur, grpRef, SystemsConstants.TYPE_ROLE);
                            if (grp != null) queue.add(grp);
                        }
                    }
                }
            }
        }

        List<MetaData> out = new ArrayList<>();
        for (MetaData n : topNodes) {
            if (!ApiConstants.TYPE_API.equals(n.getType())
                || !ApiConstants.API_SUBTYPE_OPERATIONAL.equals(n.getSubType())) continue;
            boolean externalPkg = !SystemsRules.isOwnTopLevel(root, n)
                || libPackages.contains(References.effectivePackageOf(n));
            if (externalPkg && called.contains(n) && !provided.contains(n)) {
                out.add(n);
            }
        }
        return out;
    }

    /**
     * The packages with a covered operation, sorted by package. Throws {@link GeneratorException}
     * for an operation the JVM shells cannot serve faithfully (see the class comment), and for
     * two operations mounted on one method and path.
     */
    public static List<Package> packagesOf(MetaRoot root) {
        return packagesOf(root, null);
    }

    /**
     * {@link #packagesOf(MetaRoot)} with a warning sink for skipped call-only APIs.
     */
    public static List<Package> packagesOf(MetaRoot root, Consumer<String> warn) {
        Map<String, List<Operation>> byPackage = new TreeMap<>();
        Set<String> seen = new HashSet<>();
        boolean requireNames = root.getRulesSettings().permissionNames() == RulesSettings.PermissionNames.REQUIRE;
        Set<MetaData> callOnly = Collections.newSetFromMap(new IdentityHashMap<>());
        callOnly.addAll(callOnlyApisOf(root));
        Set<MetaData> warnedApis = Collections.newSetFromMap(new IdentityHashMap<>());
        for (MetaData op : RulesCheck.modelOperations(root)) {
            MetaData api = op.getParent();
            if (api != null && callOnly.contains(api)) {
                if (warn != null && warnedApis.add(api)) {
                    warn.accept("Skipping routes and service for call-only API \"" + api.getName()
                        + "\": declared in an imported or library package, called via grant.api, "
                        + "and not in any own app's @provides.");
                }
                continue;
            }
            MetaData targetNode = Lifecycles.operationTarget(op);
            MetaObject target = targetNode instanceof MetaObject o ? o : null;
            // As in TypeScript: an operation on an entity the routes do not serve by a single key
            // (a composite key, a read-only or sourceless object) has no shell either.
            if (targetNode != null && (target == null || !covered(target))) continue;
            String pkg = References.effectivePackageOf(op);
            if (!seen.add(pkg + "\u0000" + op.getShortName().toLowerCase(Locale.ROOT))) continue;
            byPackage.computeIfAbsent(pkg, k -> new ArrayList<>()).add(operationOf(op, target, requireNames));
        }
        List<Package> out = new ArrayList<>();
        List<Operation> all = new ArrayList<>();
        for (Map.Entry<String, List<Operation>> e : byPackage.entrySet()) {
            all.addAll(e.getValue());
            out.add(new Package(e.getKey(), List.copyOf(e.getValue())));
        }
        refuseRouteCollisions(root, all);
        return out;
    }

    /**
     * The stem the service files of metadata package {@code pkg} are named by: its last segment in
     * PascalCase, {@code Model} for the root package ({@code acme::notes} gives {@code Notes}, so
     * {@code NotesService}), as TypeScript's {@code serviceTypeName} names it.
     */
    public static String serviceStem(String pkg) {
        String[] segments = pkg.split("::");
        String last = segments.length == 0 ? "" : segments[segments.length - 1];
        StringBuilder out = new StringBuilder();
        boolean upper = true;
        for (char c : last.toCharArray()) {
            if (!Character.isLetterOrDigit(c)) {
                upper = true;
                continue;
            }
            out.append(upper ? Character.toUpperCase(c) : c);
            upper = false;
        }
        return out.length() == 0 ? "Model" : out.toString();
    }

    /** Whether {@code obj} is an entity the REST routes serve by a single key. */
    static boolean covered(MetaObject obj) {
        return Lifecycles.isEntity(obj) && RestSurfaceGate.isWritable(obj)
            && Lifecycles.primaryKeyFields(obj).size() == 1;
    }

    private static Operation operationOf(MetaData op, MetaObject target, boolean requireNames) {
        Kind kind = ApiConstants.OPERATION_SUBTYPE_COMMAND.equals(op.getSubType()) ? Kind.COMMAND : Kind.QUERY;
        String what = "operation." + kind.spelling() + " \"" + op.getShortName() + "\" (" + RulesCheck.rulesAddress(op) + ")";
        if (requireNames && RulesCheck.needsPermissionName(op)) {
            throw new GeneratorException(what + " declares no @permission and is not @public, and rules.permissions.names is \"require\"; "
                + "declare its permission (it would derive \"" + RulesCheck.operationPermission(op) + "\")");
        }
        MetaObject input = objectRef(op, ApiConstants.ATTR_INPUT_REF);
        MetaObject output = objectRef(op, ApiConstants.ATTR_OUTPUT_REF);
        boolean keyed = target != null && Lifecycles.operationIsKeyed(op);
        List<String> transitions = kind == Kind.COMMAND ? Lifecycles.stringList(op, ApiConstants.ATTR_TRANSITIONS) : List.of();
        if (!transitions.isEmpty() && target != null && AppendOnly.isAppendOnly(target)) {
            throw new GeneratorException(what + " lists @transitions " + transitions + " on @appendOnly entity \""
                + target.getShortName() + "\": a lifecycle transition updates rows, which an append-only entity refuses (ADR-0074).");
        }
        if (!transitions.isEmpty()) {
            throw new GeneratorException(what + " lists @transitions " + transitions + ": a move needs the JVM service layer "
                + "(load the row under a lock, check its state, the guarded update), which is not built yet. "
                + "Generate this operation with the TypeScript or Rust service, or leave @transitions off and make the "
                + "change in its body until the JVM service layer lands (FR-024, the ports' service work).");
        }
        if (kind == Kind.COMMAND && target != null && output == target) {
            if (!keyed) {
                throw new GeneratorException(what + " addresses no row by key and answers one " + target.getShortName()
                    + " (@outputRef); answer a value object instead");
            }
            throw new GeneratorException(what + " answers its target's row (@outputRef \"" + target.getShortName()
                + "\"): the shell reads that row back after the body, which needs the JVM service layer, not built yet. "
                + "Answer a value object instead, or generate it with the TypeScript or Rust service (FR-024, the ports' service work).");
        }
        MetaField<?> keyField = keyed ? target.getMetaField(Lifecycles.primaryKeyFields(target).get(0)) : null;
        MetaData binding = null;
        for (MetaData c : op.getChildren(MetaData.class, true)) {
            if (ApiConstants.TYPE_BINDING.equals(c.getType()) && ApiConstants.BINDING_SUBTYPE_REST.equals(c.getSubType())) {
                binding = c;
                break;
            }
        }
        String declaredMethod = binding == null ? null : Lifecycles.stringValue(binding, ApiConstants.ATTR_METHOD);
        String declaredPath = binding == null ? null : Lifecycles.stringValue(binding, ApiConstants.ATTR_PATH);
        String method = declaredMethod != null ? declaredMethod : kind == Kind.QUERY ? "GET" : "POST";
        String path;
        if (declaredPath != null) {
            path = declaredPath;
        } else if (target == null) {
            path = "/" + op.getShortName();
        } else {
            String base = collectionPath(target);
            path = keyed ? base + "/{" + keyField.getShortName() + "}/" + op.getShortName() : base + "/" + op.getShortName();
        }
        if (keyed && !pathVariables(path).contains(keyField.getShortName())) {
            throw new GeneratorException(what + " is keyed by " + target.getShortName() + "." + keyField.getShortName()
                + ", but its path \"" + path + "\" has no {" + keyField.getShortName() + "} to read the key from");
        }
        boolean many = Boolean.TRUE.equals(op.hasMetaAttr(ApiConstants.ATTR_MANY) ? op.getMetaAttr(ApiConstants.ATTR_MANY).getValue() : null);
        return new Operation(op, op.getShortName(), kind, target, keyed, keyField, input,
            keyed && input != null ? borrowedKeyField(input, target, keyField.getShortName()) : null, output,
            kind == Kind.QUERY && many,
            kind == Kind.COMMAND ? List.copyOf(Lifecycles.stringList(op, ApiConstants.ATTR_ERRORS)) : List.of(),
            RulesCheck.operationPermission(op), method, path);
    }

    /** The REST collection path of {@code entity}: a single-table subtype's is its base's plus its discriminator segment. */
    static String collectionPath(MetaObject entity) {
        MetaObject discRoot = null;
        for (MetaObject cursor = entity; cursor != null; cursor = cursor.getSuperObject()) {
            // ADR-0039: @discriminator / @discriminatorValue are declaration-layer TPH markers,
            // read own-only at each hop of this super walk.
            if (cursor.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false)) {
                discRoot = cursor;
                break;
            }
        }
        if (discRoot != null && discRoot != entity && entity.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR_VALUE, false)) {
            String value = entity.getMetaAttr(MetaObject.ATTR_DISCRIMINATOR_VALUE, false).getValueAsString();
            return "/" + RouteNaming.collectionSegment(discRoot) + "/" + value.toLowerCase(Locale.ROOT);
        }
        return "/" + RouteNaming.collectionSegment(entity);
    }

    /** The names of a path's {@code {variables}}, in order. */
    public static List<String> pathVariables(String path) {
        List<String> out = new ArrayList<>();
        Matcher m = PATH_VARIABLE.matcher(path);
        while (m.find()) out.add(m.group(1));
        return out;
    }

    private static MetaObject objectRef(MetaData op, String attr) {
        String ref = Lifecycles.stringValue(op, attr);
        if (ref == null) return null;
        MetaData node = Lifecycles.resolveObjectOn(op, ref);
        return node instanceof MetaObject o ? o : null;
    }

    /** The input member that extends one of {@code target}'s key fields (the borrowed key, ADR-0066 §3). */
    private static String borrowedKeyField(MetaObject input, MetaObject target, String keyField) {
        List<MetaData> lineage = Lifecycles.entityLineage(target);
        for (MetaData f : input.getChildren(MetaData.class, true)) {
            if (!MetaField.TYPE_FIELD.equals(f.getType()) || !f.hasSuperData()) continue;
            MetaData sup = f.getSuperData();
            if (keyField.equals(sup.getShortName()) && sup.getParent() != null
                && Lifecycles.containsIdentity(lineage, sup.getParent())) {
                return f.getShortName();
            }
        }
        return null;
    }

    /**
     * Two routes on one method and path never both answer, and Spring refuses the pair at startup:
     * a declared operation on another, or on a route the derived controllers mount for an entity
     * (the collection, the item, an M:N traversal). Refused at generation by name, across packages,
     * as TypeScript's transport does for the routes it mounts.
     */
    private static void refuseRouteCollisions(MetaRoot root, List<Operation> ops) {
        Map<String, String> mounted = new LinkedHashMap<>();
        for (MetaData c : root.getChildren(MetaData.class, true)) {
            if (!(c instanceof MetaObject o) || !RestSurfaceGate.emitsRestSurface(o)) continue;
            String base = collectionPath(o);
            String name = o.getShortName();
            mountDerived(mounted, "GET", base, name + " list");
            mountDerived(mounted, "POST", base, name + " create");
            if (!covered(o)) continue;
            String item = base + "/{id}";
            mountDerived(mounted, "GET", item, name + " get");
            mountDerived(mounted, "PATCH", item, name + " update");
            mountDerived(mounted, "PUT", item, name + " update");
            mountDerived(mounted, "DELETE", item, name + " delete");
            for (MetaRelationship rel : o.getRelationships()) {
                if (MetaRelationship.CARDINALITY_MANY.equals(rel.getCardinality()) && rel.getThrough() != null && !rel.getThrough().isEmpty()) {
                    mountDerived(mounted, "GET", item + "/" + rel.getShortName(), name + "." + rel.getShortName() + " traversal");
                }
            }
        }
        for (Operation o : ops) {
            String prior = mountDerived(mounted, o.method(), o.path(), "operation \"" + o.name() + "\"");
            if (prior != null) {
                throw new GeneratorException(prior + " and operation \"" + o.name() + "\" are both mounted on "
                    + o.method() + " " + o.path() + "; give the operation a binding.rest @path of its own");
            }
        }
    }

    /** Records one mounted route; answers what already holds that method and path, or {@code null}. */
    private static String mountDerived(Map<String, String> mounted, String method, String path, String what) {
        return mounted.putIfAbsent(method + " " + PATH_VARIABLE.matcher(path).replaceAll("{}"), what);
    }
}
