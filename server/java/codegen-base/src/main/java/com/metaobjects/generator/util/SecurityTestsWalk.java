package com.metaobjects.generator.util;

import com.metaobjects.MetaData;
import com.metaobjects.MetaRoot;
import com.metaobjects.api.ApiConstants;
import com.metaobjects.api.Lifecycles;
import com.metaobjects.api.RulesCheck;
import com.metaobjects.config.ApiSettings;
import com.metaobjects.field.CredentialFields;
import com.metaobjects.field.MetaField;
import com.metaobjects.identity.MetaIdentity;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.References;
import com.metaobjects.object.AppendOnly;
import com.metaobjects.object.MetaObject;
import com.metaobjects.relationship.MetaRelationship;
import com.metaobjects.reporting.ReportReadModel;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Cross-port HTTP security-test plan (ADR-0066 Amendment 1), shared by the Java and Kotlin
 * {@code security-tests} generators.
 *
 * <p>Engine, not emit: {@code JUnitSecurityTestsGenerator} and {@code KotlinSecurityTestsGenerator}
 * render these records, and {@code fixtures/security-tests-conformance/} gates this walk against
 * the TypeScript reference across every port.</p>
 *
 * <p>Every nested type lives inside {@code SecurityTestsWalk}, so ejected copies reference a
 * single engine-surface type ({@code com.metaobjects.generator.util.SecurityTestsWalk}).</p>
 */
public final class SecurityTestsWalk {

    public static final List<String> CRUD_VERBS = List.of("list", "get", "create", "update", "delete");
    private static final List<String> APPEND_ONLY_VERBS = List.of("list", "get", "create");
    private static final List<String> TPH_POLYMORPHIC_VERBS = List.of("list", "get");

    private static final Map<String, Integer> METHOD_RANK = Map.of(
            "GET", 0,
            "POST", 1,
            "PATCH", 2,
            "PUT", 3,
            "DELETE", 4);

    private static final Pattern COLON_PARAM = Pattern.compile(":([A-Za-z_][A-Za-z0-9_]*)");
    private static final Pattern BRACE_PARAM = Pattern.compile("\\{([^}]+)}");

    private SecurityTestsWalk() {
    }

    /** Which route surface to enumerate. */
    public enum Surface {
        /** Canonical cross-port model surface (verified by {@code fixtures/security-tests-conformance/}). */
        ALL,
        /** Exact routes mounted by Java/Kotlin {@code routes} + {@code service-routes} controllers. */
        ROUTES
    }

    /** Options controlling {@link #planOf(MetaDataLoader, PlanOptions)}. */
    public record PlanOptions(
            String apiPrefix,
            List<String> expose,
            Surface surface,
            Predicate<MetaObject> filter) {

        public PlanOptions() {
            this("", null, Surface.ALL, null);
        }

        public static PlanOptions defaults() {
            return new PlanOptions();
        }
    }

    /** One generated HTTP route in the security test plan. */
    public record Route(
            String method,
            String path,
            String permission,
            boolean paginated,
            boolean readOnlyRefusal,
            String entityName,
            Map<String, String> sampleParams,
            String sampleBodyJson,
            Map<String, String> sampleQuery) {
    }

    /** One test case derived from the model. */
    public record Case(
            String method,
            String path,
            String caseKind,
            String permission,
            Integer limit) {
    }

    /** Full deterministic security test plan for one model. */
    public record Plan(
            boolean guarded,
            int maxLimit,
            List<Route> routes,
            List<Case> cases) {
    }

    /** Derive the complete security test plan for {@code loader}. */
    public static Plan planOf(MetaDataLoader loader, PlanOptions options) {
        PlanOptions opts = options != null ? options : PlanOptions.defaults();
        MetaRoot root = loader.getRoot();
        ApiSettings api = root.getApiSettings();
        String prefix = normalizePrefix(opts.apiPrefix());
        boolean guarded = api.isGuardRequired();
        int maxLimit = api.hasPagination()
                ? (int) api.pagination().maxLimit()
                : (int) ApiSettings.DEFAULT_MAX_PAGE_LIMIT;
        List<String> expose = opts.expose();
        Predicate<MetaObject> matches = opts.filter() != null ? opts.filter() : o -> true;

        List<Route> rawRoutes = new ArrayList<>();
        Map<MetaObject, String> entityPaths = new IdentityHashMap<>();

        for (MetaObject declared : loader.getMetaObjects()) {
            MetaObject entity = RestSurfaceGate.restShapeOf(declared);
            if (entity == null) continue;
            if (GeneratorUtil.isAbstract(entity)) continue;
            if (isTphSubtype(entity)) continue;
            if (!RestSurfaceGate.emitsRestSurface(entity)) continue;
            if (!matches.test(declared)) continue;

            String basePath = withPrefix(prefix, "/" + RouteNaming.collectionSegment(entity));
            entityPaths.put(declared, basePath);
            if (entity != declared) entityPaths.put(entity, basePath);

            if (RestSurfaceGate.isServedReport(entity)) {
                addCrudRoutes(rawRoutes, entity, basePath, verbsOf(List.of("list"), null),
                        guarded, true, true, false);
                continue;
            }
            if (RestSurfaceGate.isReadOnly(entity)) {
                boolean keyed = RestSurfaceGate.hasItemRoute(entity);
                addCrudRoutes(rawRoutes, entity, basePath, verbsOf(keyed ? List.of("list", "get") : List.of("list"), null),
                        guarded, true, false, keyed);
                continue;
            }

            boolean keyed = !RestSurfaceGate.hasCompositeKey(entity);
            List<MetaObject> subtypes = tphSubtypes(entity, loader);
            List<String> entityVerbs = AppendOnly.isAppendOnly(entity, root) ? APPEND_ONLY_VERBS : CRUD_VERBS;
            Set<String> baseVerbs = verbsOf(subtypes.isEmpty() ? entityVerbs : TPH_POLYMORPHIC_VERBS, expose);
            addCrudRoutes(rawRoutes, entity, basePath, baseVerbs, guarded, false, false, keyed);
            if (keyed) addM2mRoutes(rawRoutes, entity, basePath, guarded);

            for (MetaObject st : subtypes) {
                String seg = st.getMetaAttr(MetaObject.ATTR_DISCRIMINATOR_VALUE, false)
                        .getValueAsString().toLowerCase(Locale.ROOT);
                String subPath = basePath + "/" + seg;
                entityPaths.put(st, subPath);
                List<String> subVerbs = AppendOnly.isAppendOnly(st, root) ? APPEND_ONLY_VERBS : CRUD_VERBS;
                addCrudRoutes(rawRoutes, st, subPath, verbsOf(subVerbs, expose), guarded, false, false, keyed);
                if (keyed) addM2mRoutes(rawRoutes, st, subPath, guarded);
            }
        }

        // Derived lifecycle transition commands (ALL surface only; JVM service-routes has no @transitions yet)
        if (opts.surface() == Surface.ALL) {
            Set<MetaObject> visited = java.util.Collections.newSetFromMap(new IdentityHashMap<>());
            for (Map.Entry<MetaObject, String> entry : entityPaths.entrySet()) {
                MetaObject entity = unwrap(entry.getKey());
                if (!visited.add(entity)) continue;
                if (!Lifecycles.isEntity(entity) || GeneratorUtil.isAbstract(entity)) continue;
                if (RestSurfaceGate.isReadOnly(entity) || AppendOnly.isAppendOnly(entity, root)) continue;
                if (RestSurfaceGate.hasCompositeKey(entity)) continue;
                List<MetaData> transitions = RulesCheck.commandTransitions(root, root.getRulesSettings(), entity);
                if (transitions.isEmpty()) continue;
                String sampleId = sampleIdForSubtype(keySubtypeOf(entity, null), false);
                for (MetaData t : transitions) {
                    rawRoutes.add(new Route(
                            "POST",
                            entry.getValue() + "/{id}/" + t.getShortName(),
                            RulesCheck.transitionCommandPermission(entity, t),
                            false,
                            false,
                            entity.getShortName(),
                            Map.of("id", sampleId),
                            "{}",
                            Map.of()));
                }
            }
        }

        // Declared operations (`api.operational` -> `operation.command` / `operation.query`)
        Set<String> seenOps = new HashSet<>();
        Set<MetaData> callOnly = java.util.Collections.newSetFromMap(new IdentityHashMap<>());
        callOnly.addAll(OperationWalk.callOnlyApisOf(root));
        for (MetaData op : RulesCheck.modelOperations(root)) {
            if (callOnly.contains(op.getParent())) continue;
            MetaData targetNode = Lifecycles.operationTarget(op);
            MetaObject target = targetNode instanceof MetaObject o ? o : null;
            if (targetNode != null && (target == null || !entityPaths.containsKey(target))) continue;

            if (opts.surface() == Surface.ROUTES) {
                boolean isCommand = ApiConstants.OPERATION_SUBTYPE_COMMAND.equals(op.getSubType());
                List<String> transitions = isCommand ? Lifecycles.stringList(op, ApiConstants.ATTR_TRANSITIONS) : List.of();
                String outRef = Lifecycles.stringValue(op, ApiConstants.ATTR_OUTPUT_REF);
                MetaData output = outRef != null ? Lifecycles.resolveObjectOn(op, outRef) : null;
                if (!transitions.isEmpty()) continue;
                if (isCommand && target != null && output == target) continue;
            }

            String pkg = References.effectivePackageOf(op);
            if (!seenOps.add(pkg + "\u0000" + op.getShortName().toLowerCase(Locale.ROOT))) continue;

            addDeclaredOperationRoute(rawRoutes, op, target, target != null ? entityPaths.get(target) : null, prefix);
        }

        // Deduplicate by (method, path) and sort by (path UTF-16 code-unit order, method rank)
        Map<String, Route> dedup = new LinkedHashMap<>();
        for (Route r : rawRoutes) {
            dedup.putIfAbsent(r.method() + " " + r.path(), r);
        }
        List<Route> routes = new ArrayList<>(dedup.values());
        routes.sort(Comparator.comparing(Route::path)
                .thenComparingInt(r -> METHOD_RANK.getOrDefault(r.method(), 99)));

        List<Case> cases = new ArrayList<>();
        for (Route r : routes) {
            if (r.permission() != null) {
                cases.add(new Case(r.method(), r.path(), "unauthenticated", null, null));
                cases.add(new Case(r.method(), r.path(), "forbidden", null, null));
                cases.add(new Case(r.method(), r.path(), "granted", r.permission(), null));
            }
            if (r.paginated()) {
                cases.add(new Case(r.method(), r.path(), "limit_too_large", r.permission(), maxLimit + 1));
            }
        }
        if (!routes.isEmpty()) {
            cases.add(new Case(null, null, "route_inventory", null, null));
        }

        return new Plan(guarded, maxLimit, List.copyOf(routes), List.copyOf(cases));
    }

    /** Convert {@code plan} to the cross-port conformance map matching {@code expected.json}. */
    public static Map<String, Object> toConformanceMap(Plan plan) {
        Map<String, Object> root = new LinkedHashMap<>();
        root.put("guarded", plan.guarded());
        root.put("maxLimit", plan.maxLimit());

        List<Map<String, Object>> routeList = new ArrayList<>();
        for (Route r : plan.routes()) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("method", r.method());
            m.put("path", r.path());
            m.put("permission", r.permission());
            m.put("paginated", r.paginated());
            if (r.readOnlyRefusal()) m.put("readOnlyRefusal", true);
            routeList.add(m);
        }
        root.put("routes", routeList);

        List<Map<String, Object>> caseList = new ArrayList<>();
        for (Case c : plan.cases()) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("method", c.method());
            m.put("path", c.path());
            m.put("case", c.caseKind());
            m.put("permission", c.permission());
            if (c.limit() != null) m.put("limit", c.limit());
            caseList.add(m);
        }
        root.put("cases", caseList);
        return root;
    }

    private static String normalizePrefix(String prefix) {
        if (prefix == null || prefix.isEmpty()) return "";
        String trimmed = prefix.replaceAll("/+$", "");
        if (trimmed.isEmpty()) return "";
        return trimmed.startsWith("/") ? trimmed : "/" + trimmed;
    }

    private static String withPrefix(String prefix, String path) {
        String clean = path.startsWith("/") ? path : "/" + path;
        return prefix + clean;
    }

    private static String canonicalPath(String path) {
        return COLON_PARAM.matcher(path).replaceAll("{$1}");
    }

    private static Set<String> verbsOf(List<String> fixed, List<String> expose) {
        if (expose == null) return new LinkedHashSet<>(fixed);
        Set<String> allowed = new HashSet<>(expose);
        Set<String> out = new LinkedHashSet<>();
        for (String v : fixed) {
            if (allowed.contains(v)) out.add(v);
        }
        return out;
    }

    private static MetaObject unwrap(MetaObject entity) {
        if (entity instanceof ReportReadModel r && r.report() != null) return r.report();
        return entity;
    }

    private static MetaObject discriminatorRoot(MetaObject obj) {
        for (MetaObject cursor = obj; cursor != null; cursor = cursor.getSuperObject()) {
            if (cursor.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false)) return cursor;
        }
        return null;
    }

    private static boolean isTphSubtype(MetaObject obj) {
        if (!obj.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR_VALUE, false)) return false;
        MetaObject root = discriminatorRoot(obj);
        return root != null && root != obj;
    }

    private static List<MetaObject> tphSubtypes(MetaObject base, MetaDataLoader loader) {
        if (!base.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false)) return List.of();
        String discField = base.getMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false).getValueAsString();
        if (discField == null || discField.isEmpty()) return List.of();
        List<MetaObject> subtypes = new ArrayList<>();
        for (MetaObject obj : loader.getMetaObjects()) {
            if (obj == base) continue;
            if (!MetaObject.SUBTYPE_ENTITY.equals(obj.getSubType())) continue;
            if (GeneratorUtil.isAbstract(obj)) continue;
            if (!obj.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR_VALUE, false)) continue;
            String value = obj.getMetaAttr(MetaObject.ATTR_DISCRIMINATOR_VALUE, false).getValueAsString();
            if (value == null || value.isEmpty()) continue;
            for (MetaObject cursor = obj.getSuperObject(); cursor != null; cursor = cursor.getSuperObject()) {
                if (cursor == base) {
                    subtypes.add(obj);
                    break;
                }
            }
        }
        subtypes.sort(Comparator.comparing(MetaObject::getShortName));
        return subtypes;
    }

    private static String keySubtypeOf(MetaObject obj, String fieldName) {
        if (obj == null) return null;
        String target = fieldName;
        if (target == null) {
            List<String> pkFields = Lifecycles.primaryKeyFields(obj);
            if (pkFields.size() == 1) target = pkFields.get(0);
        }
        if (target == null) return null;
        for (MetaField<?> f : obj.getMetaFields()) {
            if (target.equals(f.getShortName())) return f.getSubType();
        }
        return null;
    }

    private static String sampleIdForSubtype(String subType, boolean nonDestructive) {
        if ("uuid".equals(subType)) return "00000000-0000-0000-0000-000000000000";
        if ("string".equals(subType)) return nonDestructive ? "nonexistent" : "sample";
        return nonDestructive ? "999999" : "1";
    }

    private static Object sampleScalarForField(MetaField<?> field) {
        String sub = field.getSubType();
        if ("string".equals(sub)) {
            String fmt = field.hasMetaAttr("stringFormat")
                    ? field.getMetaAttr("stringFormat").getValueAsString()
                    : null;
            if ("email".equals(fmt)) return "a@example.com";
            if ("hostname".equals(fmt)) return "example.com";
            return "a";
        }
        if ("uri".equals(sub)) return "https://example.com";
        if ("inet".equals(sub)) return "127.0.0.1";
        if ("int".equals(sub) || "long".equals(sub) || "double".equals(sub)
                || "float".equals(sub) || "currency".equals(sub)) return 1;
        if ("decimal".equals(sub)) return "1.00";
        if ("boolean".equals(sub)) return Boolean.TRUE;
        if ("enum".equals(sub)) {
            List<String> vals = Lifecycles.stringList(field, "values");
            return vals.isEmpty() ? "a" : vals.get(0);
        }
        if ("date".equals(sub)) return "2025-01-01";
        if ("time".equals(sub)) return "12:00:00";
        if ("timestamp".equals(sub)) return "2025-01-01T00:00:00Z";
        if ("uuid".equals(sub)) return "00000000-0000-0000-0000-000000000000";
        if ("duration".equals(sub)) return "PT1S";
        if ("object".equals(sub) || "map".equals(sub)) return Map.of();
        return "a";
    }

    private static boolean isFieldRequired(MetaField<?> f) {
        return f.hasMetaAttr("required") && Boolean.TRUE.equals(f.getMetaAttr("required").getValue());
    }

    private static boolean isFieldArray(MetaField<?> f) {
        return f.hasMetaAttr("isArray") && Boolean.TRUE.equals(f.getMetaAttr("isArray").getValue());
    }

    private static Map<String, Object> samplePayloadForEntity(MetaObject obj, boolean isUpdate) {
        Set<String> generatedPkFields = new HashSet<>();
        for (MetaIdentity id : obj.getIdentities(true)) {
            if (!id.isPrimary()) continue;
            String gen = id.hasMetaAttr("generation") ? id.getMetaAttr("generation").getValueAsString() : null;
            if ("increment".equals(gen) || "uuid".equals(gen)) {
                generatedPkFields.addAll(id.getFields());
            }
        }
        Map<String, Object> out = new LinkedHashMap<>();
        for (MetaField<?> f : obj.getMetaFields()) {
            if (!isFieldRequired(f)) continue;
            if (generatedPkFields.contains(f.getShortName())) continue;
            if (CredentialFields.isCredential(f)) continue;
            boolean derived = false;
            for (MetaData c : f.getChildren()) {
                if ("origin".equals(c.getType())) {
                    derived = true;
                    break;
                }
            }
            if (derived) continue;
            if (f.hasMetaAttr("formExclude") && Boolean.TRUE.equals(f.getMetaAttr("formExclude").getValue())) continue;
            if (f.hasMetaAttr("autoSet")) continue;
            String mut = f.hasMetaAttr("mutability") ? f.getMetaAttr("mutability").getValueAsString() : null;
            if ("readOnly".equals(mut) || (isUpdate && "writeOnce".equals(mut))) continue;
            Object scalar = sampleScalarForField(f);
            out.put(f.getShortName(), isFieldArray(f) && !"map".equals(f.getSubType()) ? List.of(scalar) : scalar);
        }
        return out;
    }

    private static Map<String, Object> samplePayloadForInput(MetaObject input, String excludeKeyField) {
        Map<String, Object> out = new LinkedHashMap<>();
        for (MetaField<?> f : input.getMetaFields()) {
            if (f.getShortName().equals(excludeKeyField)) continue;
            if (!isFieldRequired(f)) continue;
            Object scalar = sampleScalarForField(f);
            out.put(f.getShortName(), isFieldArray(f) && !"map".equals(f.getSubType()) ? List.of(scalar) : scalar);
        }
        return out;
    }

    private static String toJson(Object value) {
        if (value == null) return "null";
        if (value instanceof Boolean b) return b ? "true" : "false";
        if (value instanceof Number n) return n.toString();
        if (value instanceof String s) return quoteJson(s);
        if (value instanceof List<?> list) {
            StringBuilder sb = new StringBuilder("[");
            for (int i = 0; i < list.size(); i++) {
                if (i > 0) sb.append(',');
                sb.append(toJson(list.get(i)));
            }
            return sb.append(']').toString();
        }
        if (value instanceof Map<?, ?> map) {
            StringBuilder sb = new StringBuilder("{");
            boolean first = true;
            for (Map.Entry<?, ?> e : map.entrySet()) {
                if (!first) sb.append(',');
                first = false;
                sb.append(quoteJson(String.valueOf(e.getKey()))).append(':').append(toJson(e.getValue()));
            }
            return sb.append('}').toString();
        }
        return quoteJson(String.valueOf(value));
    }

    private static String quoteJson(String s) {
        StringBuilder sb = new StringBuilder(s.length() + 2);
        sb.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '\\' -> sb.append("\\\\");
                case '"' -> sb.append("\\\"");
                default -> {
                    if (c < 0x20) sb.append(String.format("\\u%04x", (int) c));
                    else sb.append(c);
                }
            }
        }
        sb.append('"');
        return sb.toString();
    }

    private static void addCrudRoutes(
            List<Route> out, MetaObject obj, String basePath, Set<String> verbs,
            boolean guarded, boolean readOnly, boolean isReport, boolean keyed) {
        String entityName = unwrap(obj).getShortName();
        String sampleId = sampleIdForSubtype(keySubtypeOf(obj, null), false);
        String itemPath = basePath + "/{id}";
        Map<String, String> idParams = Map.of("id", sampleId);

        if (readOnly) {
            out.add(new Route("GET", basePath, guarded ? CrudPermissions.permission(obj, "list") : null,
                    !isReport, false, entityName, Map.of(), null, Map.of()));
            out.add(new Route("POST", basePath, null, false, true, entityName, Map.of(), null, Map.of()));
            if (keyed) {
                out.add(new Route("GET", itemPath, guarded ? CrudPermissions.permission(obj, "get") : null,
                        false, false, entityName, idParams, null, Map.of()));
                for (String m : List.of("PATCH", "PUT", "DELETE")) {
                    out.add(new Route(m, itemPath, null, false, true, entityName, idParams, null, Map.of()));
                }
            }
            return;
        }

        if (verbs.contains("list")) {
            out.add(new Route("GET", basePath, guarded ? CrudPermissions.permission(obj, "list") : null,
                    true, false, entityName, Map.of(), null, Map.of()));
        }
        if (verbs.contains("create")) {
            out.add(new Route("POST", basePath, guarded ? CrudPermissions.permission(obj, "create") : null,
                    false, false, entityName, Map.of(), toJson(samplePayloadForEntity(obj, false)), Map.of()));
        }
        if (keyed && verbs.contains("get")) {
            out.add(new Route("GET", itemPath, guarded ? CrudPermissions.permission(obj, "get") : null,
                    false, false, entityName, idParams, null, Map.of()));
        }
        if (keyed && verbs.contains("update")) {
            for (String m : List.of("PATCH", "PUT")) {
                String body = "PUT".equals(m) ? toJson(samplePayloadForEntity(obj, true)) : "{}";
                out.add(new Route(m, itemPath, guarded ? CrudPermissions.permission(obj, "update") : null,
                        false, false, entityName, idParams, body, Map.of()));
            }
        }
        if (keyed && verbs.contains("delete")) {
            String delId = sampleIdForSubtype(keySubtypeOf(obj, null), true);
            out.add(new Route("DELETE", itemPath, guarded ? CrudPermissions.permission(obj, "delete") : null,
                    false, false, entityName, Map.of("id", delId), null, Map.of()));
        }
    }

    private static void addM2mRoutes(List<Route> out, MetaObject source, String basePath, boolean guarded) {
        String sampleId = sampleIdForSubtype(keySubtypeOf(source, null), false);
        for (MetaRelationship rel : source.getRelationships()) {
            if (!MetaRelationship.CARDINALITY_MANY.equals(rel.getCardinality())) continue;
            String through = rel.getThrough();
            if (through == null || through.isEmpty()) continue;
            MetaObject target = References.refTarget(rel, MetaRelationship.ATTR_OBJECT_REF);
            if (target == null) continue;
            out.add(new Route(
                    "GET",
                    basePath + "/{id}/" + rel.getShortName(),
                    guarded ? CrudPermissions.permission(target, "list") : null,
                    false,
                    false,
                    source.getShortName(),
                    Map.of("id", sampleId),
                    null,
                    Map.of()));
        }
    }

    private static void addDeclaredOperationRoute(
            List<Route> out, MetaData op, MetaObject target, String targetPath, String prefix) {
        boolean isCommand = ApiConstants.OPERATION_SUBTYPE_COMMAND.equals(op.getSubType());
        MetaData binding = null;
        for (MetaData c : op.getChildren()) {
            if (ApiConstants.TYPE_BINDING.equals(c.getType())
                    && ApiConstants.BINDING_SUBTYPE_REST.equals(c.getSubType())) {
                binding = c;
                break;
            }
        }
        String declaredMethod = binding != null ? Lifecycles.stringValue(binding, ApiConstants.ATTR_METHOD) : null;
        String method = declaredMethod != null
                ? declaredMethod.toUpperCase(Locale.ROOT)
                : (isCommand ? "POST" : "GET");

        boolean keyed = target != null && Lifecycles.operationIsKeyed(op);
        String keyName = null;
        if (keyed) {
            List<String> pk = Lifecycles.primaryKeyFields(target);
            keyName = pk.isEmpty() ? "id" : pk.get(0);
        }

        String declaredPath = binding != null ? Lifecycles.stringValue(binding, ApiConstants.ATTR_PATH) : null;
        String rawPath;
        if (declaredPath != null) {
            rawPath = withPrefix(prefix, declaredPath);
        } else if (targetPath == null) {
            rawPath = withPrefix(prefix, "/" + op.getShortName());
        } else {
            rawPath = keyed
                    ? targetPath + "/{" + keyName + "}/" + op.getShortName()
                    : targetPath + "/" + op.getShortName();
        }
        String path = canonicalPath(rawPath);
        boolean fromQuery = "GET".equals(method) || "DELETE".equals(method);

        Map<String, String> sampleParams = new LinkedHashMap<>();
        Matcher matcher = BRACE_PARAM.matcher(path);
        while (matcher.find()) {
            String paramName = matcher.group(1);
            sampleParams.put(paramName, sampleIdForSubtype(keySubtypeOf(target, paramName), false));
        }

        String inRef = Lifecycles.stringValue(op, ApiConstants.ATTR_INPUT_REF);
        MetaData inNode = inRef != null ? Lifecycles.resolveObjectOn(op, inRef) : null;
        MetaObject input = inNode instanceof MetaObject o ? o : null;

        String inputKeyField = null;
        if (keyed && input != null && target != null && keyName != null) {
            List<MetaData> lineage = Lifecycles.entityLineage(target);
            for (MetaField<?> f : input.getMetaFields()) {
                MetaData sup = f.getSuperData();
                if (sup != null && keyName.equals(sup.getShortName()) && sup.getParent() != null
                        && Lifecycles.containsIdentity(lineage, sup.getParent())) {
                    inputKeyField = f.getShortName();
                    break;
                }
            }
        }

        String sampleBodyJson = null;
        Map<String, String> sampleQuery = new LinkedHashMap<>();
        if (!fromQuery) {
            sampleBodyJson = input != null ? toJson(samplePayloadForInput(input, inputKeyField)) : "{}";
        } else if (input != null) {
            for (Map.Entry<String, Object> e : samplePayloadForInput(input, inputKeyField).entrySet()) {
                Object v = e.getValue();
                sampleQuery.put(e.getKey(),
                        (v instanceof Map || v instanceof List) ? toJson(v) : String.valueOf(v));
            }
        }

        out.add(new Route(
                method,
                path,
                RulesCheck.operationPermission(op),
                false,
                false,
                target != null ? target.getShortName() : null,
                Map.copyOf(sampleParams),
                sampleBodyJson,
                Map.copyOf(sampleQuery)));
    }
}
