/*
 * Copyright 2026 Doug Mealing LLC dba Meta Objects
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
package com.metaobjects.systems;

import com.metaobjects.MetaData;
import com.metaobjects.MetaRoot;
import com.metaobjects.api.ApiConstants;
import com.metaobjects.attr.MetaAttribute;
import com.metaobjects.field.MetaField;
import com.metaobjects.loader.References;
import com.metaobjects.modelrules.ModelRule;
import com.metaobjects.modelrules.ModelRuleContext;
import com.metaobjects.modelrules.ModelRuleFinding;
import com.metaobjects.object.MetaObject;
import com.metaobjects.source.MetaSource;
import com.metaobjects.source.RdbSource;
import com.metaobjects.validation.ReferenceFacet;
import com.metaobjects.validation.ReferenceMatch;
import com.metaobjects.validation.SymbolTable;

import java.time.DayOfWeek;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;

import static com.metaobjects.systems.SystemsConstants.*;

/**
 * The systems vocabulary's model rules (ADR-0070 Amendment 5; round 2 design section 4.2):
 * whole-model checks over core vocabulary that {@code metaobjects:verify} runs and the loader never
 * does. The systems provider registers them, so every project that loads the core providers runs
 * them; a model that declares no system finds nothing.
 *
 * <pre>
 * apis       An API declared in this repository's own sources has exactly one
 *            provider: no app's @provides names it, or two do. Runs only when the
 *            own sources declare a system, so a model that uses the declared-API
 *            vocabulary without systems (ADR-0066) is unchanged.              ERR_API_NO_PROVIDER
 *                                                                             ERR_API_TWO_PROVIDERS
 *            An eventing or batch API an own app provides is carried by
 *            exactly one resource of that app's system (@carries). A system
 *            that declares no resource is known only by its contract, and is
 *            not judged.                                                      ERR_API_NOT_CARRIED
 * extracts   The extract chain of a job with @extracts: its role (or a group it
 *            belongs to through @memberOf) holds a grant on the resource (and
 *            schema) the extracted object's source names; a materialized view it
 *            extracts is one its role may refresh (maintain: true, or access:
 *            owner); every field an export of an API the job provides promises is
 *            on the extracted object, with the same subtype and array-ness.  ERR_EXTRACT_NOT_GRANTED
 *                                                                             WARN_MATVIEW_NEVER_REFRESHED
 *                                                                             ERR_EXTRACT_SHAPE_MISMATCH
 * schedules  A scheduled job's cron line can keep the promise of each export and
 *            import of a batch API it provides: it runs in every calendar period
 *            of the @frequency (UTC; a week starts on Monday), and, for an export
 *            with @availableBy, at or before that time within the period.     ERR_SCHEDULE_BREAKS_PROMISE
 * security   A browser or device client (app.client) holds no direct resource
 *            grant (database, bucket, cache, queue, stream, document, search),
 *            directly or through a @memberOf group.                           ERR_CLIENT_STORE_GRANT
 *            A running service (app.service) does not run as a role holding
 *            grant.rdb @access: owner (advisory; keep owner on migrations).   WARN_SERVICE_RUNS_AS_OWNER
 *            A declared credential is not presented by two or more distinct
 *            roles of the system (advisory).                                  WARN_CREDENTIAL_SHARED
 *            A grant.api on an API with more than one operation lists the
 *            operations it needs in @operations rather than granting all of
 *            them (advisory).                                                 WARN_GRANT_ALL_OPERATIONS
 * </pre>
 *
 * <p>"Own sources" is every top-level node whose package no dependency owns and that no reference
 * source alone declares ({@link MetaRoot#getDependencySet()}, {@link MetaRoot#getReferenceNodes()}).
 * A dependency's nodes are its owner's to check.</p>
 *
 * <p>TypeScript is the reference ({@code server/typescript/packages/metadata/src/core/systems/systems-rules.ts});
 * this port reports the same codes, severities, nodes and message text. The adopted-key advisory of
 * the same design section reads deployments, so it is a delivery-pack rule in TypeScript, not one of
 * these.</p>
 */
public final class SystemsRules {

    private SystemsRules() {}

    // -----------------------------------------------------------------------
    // Codes and rule ids
    // -----------------------------------------------------------------------

    /** An API declared in the own sources that no app provides. */
    public static final String ERR_API_NO_PROVIDER = "ERR_API_NO_PROVIDER";
    /** An API declared in the own sources that two or more apps provide. */
    public static final String ERR_API_TWO_PROVIDERS = "ERR_API_TWO_PROVIDERS";
    /** An eventing or batch API an own app provides that no resource, or several, of its system carry. */
    public static final String ERR_API_NOT_CARRIED = "ERR_API_NOT_CARRIED";
    /** A job extracts an object from a resource its role holds no grant on. */
    public static final String ERR_EXTRACT_NOT_GRANTED = "ERR_EXTRACT_NOT_GRANTED";
    /** A job extracts a materialized view its role may not refresh. */
    public static final String WARN_MATVIEW_NEVER_REFRESHED = "WARN_MATVIEW_NEVER_REFRESHED";
    /** An export of an API a job provides promises a field the extracted object lacks or types otherwise. */
    public static final String ERR_EXTRACT_SHAPE_MISMATCH = "ERR_EXTRACT_SHAPE_MISMATCH";
    /** A job's schedule cannot keep the frequency or the time an export or import of its API promises. */
    public static final String ERR_SCHEDULE_BREAKS_PROMISE = "ERR_SCHEDULE_BREAKS_PROMISE";
    /** An {@code app.client} runs as a role that holds a grant on a backing resource (database, bucket, cache, etc.). */
    public static final String ERR_CLIENT_STORE_GRANT = "ERR_CLIENT_STORE_GRANT";
    /** An {@code app.service} runs as a role that holds {@code grant.rdb @access: owner}. */
    public static final String WARN_SERVICE_RUNS_AS_OWNER = "WARN_SERVICE_RUNS_AS_OWNER";
    /** A declared credential is presented by two or more distinct roles of its system. */
    public static final String WARN_CREDENTIAL_SHARED = "WARN_CREDENTIAL_SHARED";
    /** A {@code grant.api} omits {@code @operations} on an API that declares more than one operation. */
    public static final String WARN_GRANT_ALL_OPERATIONS = "WARN_GRANT_ALL_OPERATIONS";
    /** A job declares a trigger (@onMessages, @onEvents or @onFiles) without the grant that lets its role consume or read the target. */
    public static final String ERR_TRIGGER_NOT_GRANTED = "ERR_TRIGGER_NOT_GRANTED";

    public static final String SYSTEMS_RULE_APIS = "apis";
    public static final String SYSTEMS_RULE_EXTRACTS = "extracts";
    public static final String SYSTEMS_RULE_SCHEDULES = "schedules";
    public static final String SYSTEMS_RULE_SECURITY = "security";
    public static final String SYSTEMS_RULE_TRIGGERS = "triggers";

    private static final String FREQUENCY_HOURLY = "hourly";
    private static final String FREQUENCY_DAILY = "daily";
    private static final String FREQUENCY_WEEKLY = "weekly";
    private static final String FREQUENCY_MONTHLY = "monthly";

    // -----------------------------------------------------------------------
    // Reading the model
    // -----------------------------------------------------------------------

    /** One rule run's view of the model: the root and its symbol table, built at the first lookup. */
    private static final class Model {
        final MetaRoot root;
        private SymbolTable table;

        Model(MetaRoot root) {
            this.root = root;
        }

        SymbolTable table() {
            if (table == null) table = SymbolTable.build(root);
            return table;
        }
    }

    private static Object attrValue(MetaData node, String attr) {
        // ADR-0039: resolving, so an inherited value counts.
        if (!node.hasMetaAttr(attr)) return null;
        MetaAttribute<?> a = node.getMetaAttr(attr);
        return a.getValue();
    }

    /** The string entries of a string or string-array attribute (absent: none). */
    private static List<String> refList(MetaData node, String attr) {
        Object raw = attrValue(node, attr);
        List<String> out = new ArrayList<>();
        if (raw instanceof String s) {
            if (!s.isEmpty()) out.add(s);
        } else if (raw instanceof List<?> many) {
            for (Object v : many) if (v instanceof String s) out.add(s);
        }
        return out;
    }

    private static String stringAttr(MetaData node, String attr) {
        return attrValue(node, attr) instanceof String s && !s.isEmpty() ? s : null;
    }

    /** The node in {@code node}'s super chain that declares {@code attr} itself (ADR-0059 R3). */
    private static MetaData declaringNodeFor(MetaData node, String attr) {
        Set<MetaData> seen = Collections.newSetFromMap(new IdentityHashMap<>());
        for (MetaData n = node; n != null && seen.add(n); n = n.hasSuperData() ? n.getSuperData() : null) {
            // ADR-0039: own — locating the layer that physically declares the attr.
            if (n.hasMetaAttr(attr, false)) return n;
        }
        return node;
    }

    /** The node {@code reference}, a value of {@code from}'s {@code attr}, names among nodes of {@code type}; null otherwise. */
    private static MetaData resolve(Model model, MetaData from, String attr, String reference, String type) {
        // ADR-0059 R3: an inherited reference is looked up from the node that declares it, in its package.
        MetaData declarer = declaringNodeFor(from, attr);
        MetaData top = References.topLevelNodeOf(declarer);
        if (top.getParent() != model.root) return null;
        ReferenceMatch found = model.table().lookup(declarer, reference,
            new ReferenceFacet(List.of(type), null, false, false, null, null), References.effectivePackageOf(top));
        if (found.ambiguous() != null || found.path() == null || found.path().isEmpty()) return null;
        MetaData node = found.path().get(found.path().size() - 1);
        return type.equals(node.getType()) ? node : null;
    }

    /** The first value of {@code attr} on {@code from}, resolved to a node of {@code type}. */
    private static MetaData resolveFirst(Model model, MetaData from, String attr, String type) {
        List<String> refs = refList(from, attr);
        return refs.isEmpty() ? null : resolve(model, from, attr, refs.get(0), type);
    }

    /** Every value of {@code attr} on {@code from} that resolves to a node of {@code type}, in order, each once. */
    private static List<MetaData> resolveAll(Model model, MetaData from, String attr, String type) {
        List<MetaData> out = new ArrayList<>();
        for (String reference : refList(from, attr)) {
            MetaData node = resolve(model, from, attr, reference, type);
            if (node != null && !containsSame(out, node)) out.add(node);
        }
        return out;
    }

    private static boolean containsSame(List<MetaData> list, MetaData node) {
        for (MetaData m : list) if (m == node) return true;
        return false;
    }

    /** The package of a resolution key: everything before its last {@code ::} ({@code ""} for none). */
    private static String packageOf(String key) {
        int at = key.lastIndexOf(MetaData.PKG_SEPARATOR);
        return at < 0 ? "" : key.substring(0, at);
    }

    /**
     * Whether a top-level node is the repository's own: its package is owned by no dependency, and
     * it is not declared only in reference sources.
     */
    public static boolean isOwnTopLevel(MetaRoot root, MetaData top) {
        String key = top.getName();
        return !root.getDependencySet().importedPackages().contains(packageOf(key))
            && !root.getReferenceNodes().contains(key);
    }

    private static boolean isOwn(MetaRoot root, MetaData node) {
        return isOwnTopLevel(root, References.topLevelNodeOf(node));
    }

    /** Every top-level node of the model, in load order. */
    private static List<MetaData> topLevel(MetaRoot root) {
        List<MetaData> out = new ArrayList<>();
        // ADR-0039: own — the metadata root has no super chain, so its own children are its nodes.
        for (MetaData c : root.getChildren(MetaData.class, false)) {
            if (!(c instanceof MetaAttribute)) out.add(c);
        }
        return out;
    }

    private static List<MetaData> ofType(List<MetaData> nodes, String type) {
        List<MetaData> out = new ArrayList<>();
        for (MetaData n : nodes) if (type.equals(n.getType())) out.add(n);
        return out;
    }

    /** Every system of the model, in load order. */
    private static List<MetaData> systems(MetaRoot root) {
        return ofType(topLevel(root), SystemsNode.TYPE_SYSTEM);
    }

    /** A node's children of {@code type}. ADR-0039: resolving, the node's effective members. */
    private static List<MetaData> membersOf(MetaData node, String type) {
        return ofType(node.getChildren(MetaData.class, true), type);
    }

    /** How a node is named in a message: {@code pkg::System.child} under a system, else its resolution key. */
    private static String address(MetaData node) {
        MetaData top = References.topLevelNodeOf(node);
        return node == top ? top.getName() : top.getName() + "." + node.getShortName();
    }

    private static String kind(MetaData node) {
        return node.getType() + "." + node.getSubType();
    }

    private static ModelRuleFinding finding(String severity, String code, MetaData node, String message) {
        return ModelRuleFinding.at(severity, code, node, message);
    }

    // -----------------------------------------------------------------------
    // apis
    // -----------------------------------------------------------------------

    /** The apps of the whole model that provide each API, in load order. */
    private static Map<MetaData, List<MetaData>> providersByApi(Model model) {
        Map<MetaData, List<MetaData>> out = new IdentityHashMap<>();
        for (MetaData system : systems(model.root)) {
            for (MetaData app : membersOf(system, TYPE_APP)) {
                for (MetaData api : resolveAll(model, app, APP_ATTR_PROVIDES, ApiConstants.TYPE_API)) {
                    out.computeIfAbsent(api, k -> new ArrayList<>()).add(app);
                }
            }
        }
        return out;
    }

    /** What carries an API of {@code subType}, for a message. */
    private static String carrierWords(String subType) {
        return ApiConstants.API_SUBTYPE_BATCH.equals(subType)
            ? "the resource.objectStore its files sit in"
            : "the resource.stream or resource.queue its events travel on";
    }

    private static String joinAddresses(List<MetaData> nodes) {
        List<String> parts = new ArrayList<>();
        for (MetaData n : nodes) parts.add(address(n));
        return String.join(", ", parts);
    }

    public static List<ModelRuleFinding> apisFindings(MetaRoot root) {
        Model model = new Model(root);
        List<ModelRuleFinding> out = new ArrayList<>();
        boolean anyOwnSystem = false;
        for (MetaData s : systems(root)) anyOwnSystem |= isOwn(root, s);
        if (!anyOwnSystem) return out;
        Map<MetaData, List<MetaData>> providers = providersByApi(model);
        for (MetaData api : topLevel(root)) {
            if (!ApiConstants.TYPE_API.equals(api.getType()) || !isOwn(root, api)) continue;
            List<MetaData> apps = providers.getOrDefault(api, List.of());
            if (apps.isEmpty()) {
                out.add(finding(ModelRuleFinding.ERROR, ERR_API_NO_PROVIDER, api,
                    kind(api) + " \"" + api.getName() + "\" has no provider: no app names it in @" + APP_ATTR_PROVIDES
                        + ". Add it to the @" + APP_ATTR_PROVIDES + " of the app that serves it."));
            } else if (apps.size() > 1) {
                out.add(finding(ModelRuleFinding.ERROR, ERR_API_TWO_PROVIDERS, api,
                    kind(api) + " \"" + api.getName() + "\" has " + apps.size() + " providers (" + joinAddresses(apps)
                        + "); an API has one. Remove it from the @" + APP_ATTR_PROVIDES + " of all but one."));
            }
        }
        for (MetaData system : systems(root)) {
            if (!isOwn(root, system)) continue;
            List<MetaData> resources = membersOf(system, SystemsNode.TYPE_RESOURCE);
            // A system that declares no resource is known only by its contract (a stub written for a
            // party that publishes no metadata): where it keeps its files and events is not modelled.
            if (resources.isEmpty()) continue;
            for (MetaData app : membersOf(system, TYPE_APP)) {
                for (MetaData api : resolveAll(model, app, APP_ATTR_PROVIDES, ApiConstants.TYPE_API)) {
                    String sub = api.getSubType();
                    if (!ApiConstants.API_SUBTYPE_EVENTING.equals(sub) && !ApiConstants.API_SUBTYPE_BATCH.equals(sub)) continue;
                    List<MetaData> carriers = new ArrayList<>();
                    for (MetaData r : resources) {
                        if (containsSame(resolveAll(model, r, RESOURCE_ATTR_CARRIES, ApiConstants.TYPE_API), api)) carriers.add(r);
                    }
                    if (carriers.size() == 1) continue;
                    String said = carriers.isEmpty()
                        ? "no resource of system \"" + system.getName() + "\" carries it. Name it in the @"
                            + RESOURCE_ATTR_CARRIES + " of " + carrierWords(sub) + "."
                        : carriers.size() + " resources of system \"" + system.getName() + "\" carry it ("
                            + joinAddresses(carriers) + "); one carries it. Remove it from the @"
                            + RESOURCE_ATTR_CARRIES + " of all but one.";
                    out.add(finding(ModelRuleFinding.ERROR, ERR_API_NOT_CARRIED, app,
                        "app \"" + address(app) + "\" provides " + kind(api) + " \"" + api.getName() + "\", and " + said));
                }
            }
        }
        return out;
    }

    // -----------------------------------------------------------------------
    // extracts
    // -----------------------------------------------------------------------

    /** The jobs of the own systems, in load order. */
    private static List<MetaData> ownJobs(MetaRoot root) {
        List<MetaData> out = new ArrayList<>();
        for (MetaData s : systems(root)) {
            if (!isOwn(root, s)) continue;
            for (MetaData app : membersOf(s, TYPE_APP)) {
                if (APP_SUBTYPE_JOB.equals(app.getSubType())) out.add(app);
            }
        }
        return out;
    }

    /** A source of an object, with the resource it names. */
    private record SourceResource(MetaData source, MetaData resource) {}

    /** The first source of {@code obj} that names a resource, with that resource. */
    private static SourceResource sourceResource(Model model, MetaData obj) {
        // ADR-0039: resolving, the object's effective sources.
        for (MetaData source : membersOf(obj, MetaSource.TYPE_SOURCE)) {
            MetaData resource = resolveFirst(model, source, SOURCE_ATTR_RESOURCE, SystemsNode.TYPE_RESOURCE);
            if (resource != null) return new SourceResource(source, resource);
        }
        return null;
    }

    /** {@code role} and every group it belongs to, directly or through other groups, each once. */
    private static List<MetaData> rolesHeldBy(Model model, MetaData role, List<MetaData> seen) {
        if (containsSame(seen, role)) return seen;
        seen.add(role);
        for (MetaData group : resolveAll(model, role, ROLE_ATTR_MEMBER_OF, TYPE_ROLE)) rolesHeldBy(model, group, seen);
        return seen;
    }

    /** The grants of {@code role} (and of its groups) on {@code resource} that cover {@code source}'s schema (a grant with no schema covers every one). */
    private static List<MetaData> grantsCovering(Model model, MetaData role, MetaData resource, MetaData source) {
        String schema = stringAttr(source, MetaSource.ATTR_SCHEMA);
        List<MetaData> out = new ArrayList<>();
        for (MetaData r : rolesHeldBy(model, role, new ArrayList<>())) {
            // ADR-0039: resolving, the grants each role effectively holds.
            for (MetaData g : membersOf(r, SystemsNode.TYPE_GRANT)) {
                if (GRANT_SUBTYPE_API.equals(g.getSubType())) continue;
                MetaData on = resolveFirst(model, g, GRANT_ATTR_RESOURCE, SystemsNode.TYPE_RESOURCE);
                if (on == null || on != resource) continue;
                if (GRANT_SUBTYPE_RDB.equals(g.getSubType())) {
                    String granted = stringAttr(g, GRANT_ATTR_SCHEMA);
                    if (granted != null && !granted.equals(schema)) continue;
                }
                out.add(g);
            }
        }
        return out;
    }

    /** A field's shape, for comparison and messages: its subtype, with {@code []} when it is an array. */
    private static String shape(MetaData field) {
        boolean array = field instanceof MetaField f && f.isArrayType();
        return field.getSubType() + (array ? "[]" : "");
    }

    /** The fields of {@code obj}, by name. ADR-0039: resolving, so inherited fields count. */
    private static Map<String, MetaData> fieldsByName(MetaData obj) {
        Map<String, MetaData> out = new LinkedHashMap<>();
        for (MetaData f : membersOf(obj, MetaField.TYPE_FIELD)) out.put(f.getShortName(), f);
        return out;
    }

    private static void checkGrantAndRefresh(Model model, MetaData job, MetaData obj, List<ModelRuleFinding> out) {
        MetaData role = resolveFirst(model, job, APP_ATTR_RUNS_AS, TYPE_ROLE);
        SourceResource found = sourceResource(model, obj);
        if (role == null || found == null) return;
        MetaData source = found.source();
        MetaData resource = found.resource();
        List<MetaData> grants = grantsCovering(model, role, resource, source);
        String schema = stringAttr(source, MetaSource.ATTR_SCHEMA);
        String where = "resource \"" + address(resource) + "\"" + (schema == null ? "" : " (schema " + schema + ")");
        if (grants.isEmpty()) {
            out.add(finding(ModelRuleFinding.ERROR, ERR_EXTRACT_NOT_GRANTED, job,
                "job \"" + address(job) + "\" extracts \"" + obj.getName() + "\" from " + where + ", and its role \""
                    + address(role) + "\" holds no grant on it. Add a grant." + resource.getSubType() + " on it to role \""
                    + address(role) + "\"."));
            return;
        }
        if (!RdbSource.SUBTYPE_RDB.equals(source.getSubType())
            || !MetaSource.KIND_MATERIALIZED_VIEW.equals(stringAttr(source, MetaSource.ATTR_KIND))) return;
        boolean refreshes = false;
        for (MetaData g : grants) {
            refreshes |= Boolean.TRUE.equals(attrValue(g, GRANT_ATTR_MAINTAIN))
                || GRANT_ACCESS_OWNER.equals(attrValue(g, GRANT_ATTR_ACCESS));
        }
        if (!refreshes) {
            out.add(finding(ModelRuleFinding.WARN, WARN_MATVIEW_NEVER_REFRESHED, job,
                "job \"" + address(job) + "\" extracts the materialized view \"" + obj.getName() + "\", and its role \""
                    + address(role) + "\" may not refresh it (no grant on " + where + " with @" + GRANT_ATTR_MAINTAIN
                    + ": true or @" + GRANT_ATTR_ACCESS + ": " + GRANT_ACCESS_OWNER
                    + "), so the job reads it as last refreshed. Add @" + GRANT_ATTR_MAINTAIN
                    + ": true to the grant if the job should refresh it first."));
        }
    }

    private static void checkShapes(Model model, MetaData job, MetaData obj, List<ModelRuleFinding> out) {
        Map<String, MetaData> have = fieldsByName(obj);
        for (MetaData api : resolveAll(model, job, APP_ATTR_PROVIDES, ApiConstants.TYPE_API)) {
            if (!ApiConstants.API_SUBTYPE_BATCH.equals(api.getSubType())) continue;
            // ADR-0039: resolving, the API's effective operations.
            for (MetaData op : membersOf(api, ApiConstants.TYPE_OPERATION)) {
                if (!ApiConstants.OPERATION_SUBTYPE_EXPORT.equals(op.getSubType())) continue;
                MetaData promised = resolveFirst(model, op, ApiConstants.ATTR_OUTPUT_REF, MetaObject.TYPE_OBJECT);
                if (promised == null) continue;
                for (MetaData want : fieldsByName(promised).values()) {
                    MetaData got = have.get(want.getShortName());
                    if (got != null && shape(got).equals(shape(want))) continue;
                    out.add(finding(ModelRuleFinding.ERROR, ERR_EXTRACT_SHAPE_MISMATCH, job,
                        "job \"" + address(job) + "\" extracts \"" + obj.getName() + "\" for export \"" + api.getName()
                            + "." + op.getShortName() + "\", which promises field \"" + want.getShortName() + "\" ("
                            + shape(want) + "); \"" + obj.getName() + "\" "
                            + (got == null ? "has no such field" : "has it as " + shape(got)) + "."));
                }
            }
        }
    }

    public static List<ModelRuleFinding> extractsFindings(MetaRoot root) {
        Model model = new Model(root);
        List<ModelRuleFinding> out = new ArrayList<>();
        for (MetaData job : ownJobs(root)) {
            MetaData obj = resolveFirst(model, job, APP_ATTR_EXTRACTS, MetaObject.TYPE_OBJECT);
            if (obj == null) continue;
            checkGrantAndRefresh(model, job, obj, out);
            checkShapes(model, job, obj, out);
        }
        return out;
    }

    // -----------------------------------------------------------------------
    // schedules
    // -----------------------------------------------------------------------

    /** The span every period is judged over: two whole years, one of them a leap year, so every
     *  weekday falls on every date and every month length occurs. */
    private static final LocalDate SPAN_START = LocalDate.of(2027, 1, 1);
    private static final LocalDate SPAN_END = LocalDate.of(2029, 1, 1);
    private static final List<String> WEEKDAY_NAMES = List.of("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun");

    /** One stretch of one day, in minutes from midnight, both ends included. */
    private record Stretch(LocalDate day, int from, int to) {}

    /** ISO weekday: 1 (Monday) to 7 (Sunday). */
    private static int isoWeekday(LocalDate day) {
        return day.getDayOfWeek().getValue();
    }

    /** Whether the cron runs on {@code day}: both day fields restricted means either may match (cron's rule). */
    private static boolean runsOnDay(Cron.Schedule c, LocalDate day) {
        if (c.month() != null && !c.month().contains(day.getMonthValue())) return false;
        boolean byDate = c.day() == null || c.day().contains(day.getDayOfMonth());
        boolean byWeekday = c.weekday() == null || c.weekday().contains(isoWeekday(day));
        return c.day() != null && c.weekday() != null ? byDate || byWeekday : byDate && byWeekday;
    }

    private static boolean runsWithin(Cron.Schedule c, Stretch s) {
        if (!runsOnDay(c, s.day())) return false;
        for (int h = s.from() / 60; h <= s.to() / 60; h++) {
            if (c.hour() != null && !c.hour().contains(h)) continue;
            for (int m = 0; m < 60; m++) {
                if (c.minute() != null && !c.minute().contains(m)) continue;
                int t = h * 60 + m;
                if (t >= s.from() && t <= s.to()) return true;
            }
        }
        return false;
    }

    /** Hours and minutes of {@code HH:MM}, as minutes from midnight. */
    private static int minutesOf(String hhmm) {
        String[] parts = hhmm.split(":", -1);
        return Integer.parseInt(parts[0]) * 60 + Integer.parseInt(parts[1]);
    }

    private static List<Stretch> fullDays(LocalDate first, int count) {
        List<Stretch> out = new ArrayList<>();
        for (int i = 0; i < count; i++) out.add(new Stretch(first.plusDays(i), 0, 1439));
        return out;
    }

    /**
     * Each period of {@code frequency} in the span, as the stretches a run must fall in: the
     * whole period, or, with {@code by}, the period's start up to that time. Hourly and daily
     * windows lie in one day; weekly and monthly ones may cover several.
     */
    private static List<List<Stretch>> windows(String frequency, String by) {
        List<List<Stretch>> out = new ArrayList<>();
        for (LocalDate day = SPAN_START; day.isBefore(SPAN_END); day = day.plusDays(1)) {
            switch (frequency) {
                case FREQUENCY_HOURLY -> {
                    int minute = by == null ? 59 : Integer.parseInt(by.substring(1));
                    for (int h = 0; h < 24; h++) out.add(List.of(new Stretch(day, h * 60, h * 60 + minute)));
                }
                case FREQUENCY_DAILY -> out.add(List.of(new Stretch(day, 0, by == null ? 1439 : minutesOf(by))));
                case FREQUENCY_WEEKLY -> {
                    if (day.getDayOfWeek() != DayOfWeek.MONDAY || day.plusDays(7).isAfter(SPAN_END)) continue;
                    if (by == null) {
                        out.add(fullDays(day, 7));
                    } else {
                        String[] parts = by.split(" ", -1);
                        int offset = WEEKDAY_NAMES.indexOf(parts[0]);
                        List<Stretch> w = fullDays(day, offset);
                        w.add(new Stretch(day.plusDays(offset), 0, minutesOf(parts[1])));
                        out.add(w);
                    }
                }
                case FREQUENCY_MONTHLY -> {
                    if (day.getDayOfMonth() != 1) continue;
                    if (by == null) {
                        out.add(fullDays(day, day.lengthOfMonth()));
                    } else {
                        String[] parts = by.split(" ", -1);
                        int offset = Integer.parseInt(parts[0]) - 1;
                        List<Stretch> w = fullDays(day, offset);
                        w.add(new Stretch(day.plusDays(offset), 0, minutesOf(parts[1])));
                        out.add(w);
                    }
                }
                default -> { }
            }
        }
        return out;
    }

    /** A period's name in a message. */
    private static String period(String frequency) {
        return switch (frequency) {
            case FREQUENCY_HOURLY -> "hour";
            case FREQUENCY_DAILY -> "day";
            case FREQUENCY_WEEKLY -> "week (Monday to Sunday, UTC)";
            default -> "month";
        };
    }

    private static boolean keeps(Cron.Schedule cron, List<List<Stretch>> ws) {
        for (List<Stretch> w : ws) {
            boolean any = false;
            for (Stretch s : w) {
                if (runsWithin(cron, s)) {
                    any = true;
                    break;
                }
            }
            if (!any) return false;
        }
        return true;
    }

    /** Why {@code cron} cannot keep {@code frequency} (by {@code by}), or null when it can. */
    private static String breach(Cron.Schedule cron, String frequency, String by) {
        if (!keeps(cron, windows(frequency, null))) return "it does not run every " + period(frequency);
        if (by != null && !keeps(cron, windows(frequency, by))) return "it does not run by " + by + " every " + period(frequency);
        return null;
    }

    private static final String UTC_TIME_ZONE = "UTC";

    public static List<ModelRuleFinding> schedulesFindings(MetaRoot root) {
        Model model = new Model(root);
        List<ModelRuleFinding> out = new ArrayList<>();
        for (MetaData job : ownJobs(root)) {
            String schedule = stringAttr(job, APP_ATTR_SCHEDULE);
            if (schedule == null) continue;
            // A schedule with no one meaning is not judged: the platform packs refuse it with the reason.
            Cron.Schedule cron = Cron.read(schedule).schedule();
            if (cron == null) continue;
            String zone = stringAttr(job, APP_ATTR_TIME_ZONE);
            // An export's @availableBy is a UTC time and is not judged against a schedule in another zone (ADR-0070).
            boolean utc = zone == null || UTC_TIME_ZONE.equals(zone);
            for (MetaData api : resolveAll(model, job, APP_ATTR_PROVIDES, ApiConstants.TYPE_API)) {
                if (!ApiConstants.API_SUBTYPE_BATCH.equals(api.getSubType())) continue;
                // ADR-0039: resolving, the API's effective operations.
                for (MetaData op : membersOf(api, ApiConstants.TYPE_OPERATION)) {
                    boolean export = ApiConstants.OPERATION_SUBTYPE_EXPORT.equals(op.getSubType());
                    if (!export && !ApiConstants.OPERATION_SUBTYPE_IMPORT.equals(op.getSubType())) continue;
                    String frequency = stringAttr(op, ApiConstants.ATTR_FREQUENCY);
                    if (frequency == null || !ApiConstants.FREQUENCIES.contains(frequency)) continue;
                    String raw = export ? stringAttr(op, ApiConstants.ATTR_AVAILABLE_BY) : null;
                    // A malformed @availableBy is the loader's to refuse; here it is read only in its own form.
                    String by = utc && raw != null && ApiConstants.AVAILABLE_BY_PATTERNS.get(frequency).matcher(raw).matches() ? raw : null;
                    String why = breach(cron, frequency, by);
                    if (why == null) continue;
                    String promise = export
                        ? "export \"" + api.getName() + "." + op.getShortName() + "\" promises a file " + frequency
                            + (by == null ? "" : ", by " + by + " UTC")
                        : "import \"" + api.getName() + "." + op.getShortName() + "\" expects a file " + frequency;
                    out.add(finding(ModelRuleFinding.ERROR, ERR_SCHEDULE_BREAKS_PROMISE, job,
                        "job \"" + address(job) + "\" runs on \"" + schedule + "\", and " + promise + ": " + why
                            + ". Change the schedule or the promise."));
                }
            }
        }
        return out;
    }

    // -----------------------------------------------------------------------
    // security
    // -----------------------------------------------------------------------

    /** Every grant (resolving, ADR-0039) held by {@code role} or any group it belongs to via {@code @memberOf}. */
    private static List<MetaData> heldGrants(Model model, MetaData role) {
        List<MetaData> out = new ArrayList<>();
        for (MetaData held : rolesHeldBy(model, role, new ArrayList<>())) {
            out.addAll(membersOf(held, SystemsNode.TYPE_GRANT));
        }
        return out;
    }

    /** Distinct declared credentials {@code role} presents directly ({@code role @credential}) or on any {@code grant.api}. */
    private static List<MetaData> presentedCredentials(Model model, MetaData role) {
        List<MetaData> out = new ArrayList<>();
        MetaData direct = resolveFirst(model, role, ROLE_ATTR_CREDENTIAL, SystemsNode.TYPE_CREDENTIAL);
        if (direct != null && !containsSame(out, direct)) out.add(direct);
        // ADR-0039: resolving, the grants the role effectively holds.
        for (MetaData g : membersOf(role, SystemsNode.TYPE_GRANT)) {
            if (!GRANT_SUBTYPE_API.equals(g.getSubType())) continue;
            MetaData via = resolveFirst(model, g, GRANT_ATTR_CREDENTIAL, SystemsNode.TYPE_CREDENTIAL);
            if (via != null && !containsSame(out, via)) out.add(via);
        }
        return out;
    }

    public static List<ModelRuleFinding> securityFindings(MetaRoot root) {
        Model model = new Model(root);
        List<ModelRuleFinding> out = new ArrayList<>();
        for (MetaData system : systems(root)) {
            if (!isOwn(root, system)) continue;
            List<MetaData> apps = membersOf(system, TYPE_APP);
            List<MetaData> roles = membersOf(system, TYPE_ROLE);

            // 1. A browser/device client must not hold a direct grant on a backing resource.
            for (MetaData app : apps) {
                if (!APP_SUBTYPE_CLIENT.equals(app.getSubType())) continue;
                MetaData role = resolveFirst(model, app, APP_ATTR_RUNS_AS, TYPE_ROLE);
                if (role == null) continue;
                for (MetaData g : heldGrants(model, role)) {
                    if (GRANT_SUBTYPE_API.equals(g.getSubType())) continue;
                    MetaData resource = resolveFirst(model, g, GRANT_ATTR_RESOURCE, SystemsNode.TYPE_RESOURCE);
                    if (resource == null) continue;
                    out.add(finding(ModelRuleFinding.ERROR, ERR_CLIENT_STORE_GRANT, app,
                        "client app \"" + address(app) + "\" runs as role \"" + address(role)
                            + "\", which holds a " + kind(g) + " on resource \"" + address(resource)
                            + "\". A browser or device client cannot safely hold a store credential; remove the resource grant and call a service API with grant.api instead."));
                }
            }

            // 2. A long-running service should not run as a schema owner.
            for (MetaData app : apps) {
                if (!APP_SUBTYPE_SERVICE.equals(app.getSubType())) continue;
                MetaData role = resolveFirst(model, app, APP_ATTR_RUNS_AS, TYPE_ROLE);
                if (role == null) continue;
                for (MetaData g : heldGrants(model, role)) {
                    if (!GRANT_SUBTYPE_RDB.equals(g.getSubType()) || !GRANT_ACCESS_OWNER.equals(attrValue(g, GRANT_ATTR_ACCESS))) continue;
                    MetaData resource = resolveFirst(model, g, GRANT_ATTR_RESOURCE, SystemsNode.TYPE_RESOURCE);
                    if (resource == null) continue;
                    String schema = stringAttr(g, GRANT_ATTR_SCHEMA);
                    String where = "resource \"" + address(resource) + "\"" + (schema == null ? "" : " (schema " + schema + ")");
                    out.add(finding(ModelRuleFinding.WARN, WARN_SERVICE_RUNS_AS_OWNER, app,
                        "service \"" + address(app) + "\" runs as role \"" + address(role)
                            + "\", which holds @" + GRANT_ATTR_ACCESS + ": " + GRANT_ACCESS_OWNER + " on " + where
                            + ". A running service should hold readWrite or read; keep @" + GRANT_ATTR_ACCESS + ": "
                            + GRANT_ACCESS_OWNER + " on a separate migration role."));
                }
            }

            // 3. A declared credential shared by two or more distinct roles.
            Map<MetaData, List<MetaData>> holdersByCredential = new IdentityHashMap<>();
            for (MetaData role : roles) {
                for (MetaData cred : presentedCredentials(model, role)) {
                    holdersByCredential.computeIfAbsent(cred, k -> new ArrayList<>()).add(role);
                }
            }
            for (MetaData cred : membersOf(system, SystemsNode.TYPE_CREDENTIAL)) {
                List<MetaData> holders = holdersByCredential.getOrDefault(cred, List.of());
                if (holders.size() <= 1) continue;
                out.add(finding(ModelRuleFinding.WARN, WARN_CREDENTIAL_SHARED, cred,
                    "credential \"" + address(cred) + "\" is shared by " + holders.size() + " roles ("
                        + joinAddresses(holders)
                        + "). Give each identity its own credential so one can be rotated or revoked without affecting the others."));
            }

            // 4. A grant.api omitting @operations on an API with more than one operation.
            for (MetaData role : roles) {
                // ADR-0039: resolving, the grants the role effectively holds.
                for (MetaData g : membersOf(role, SystemsNode.TYPE_GRANT)) {
                    if (!GRANT_SUBTYPE_API.equals(g.getSubType())) continue;
                    if (!refList(g, GRANT_ATTR_OPERATIONS).isEmpty()) continue;
                    MetaData api = resolveFirst(model, g, GRANT_ATTR_API, ApiConstants.TYPE_API);
                    if (api == null) continue;
                    // ADR-0039: resolving, the API's effective operations.
                    List<MetaData> ops = membersOf(api, ApiConstants.TYPE_OPERATION);
                    if (ops.size() <= 1) continue;
                    out.add(finding(ModelRuleFinding.WARN, WARN_GRANT_ALL_OPERATIONS, role,
                        "role \"" + address(role) + "\" holds a grant.api on \"" + api.getName() + "\" with no @"
                            + GRANT_ATTR_OPERATIONS + ", granting all " + ops.size()
                            + " operations. List the operations this role needs in @" + GRANT_ATTR_OPERATIONS + "."));
                }
            }
        }
        return out;
    }

    // -----------------------------------------------------------------------
    // triggers
    // -----------------------------------------------------------------------

    private static final List<String> OBJECT_STORE_READ_ACCESSES =
        List.of(GRANT_ACCESS_READ, GRANT_ACCESS_READ_WRITE, GRANT_ACCESS_MANAGE);

    private record EventRef(MetaData api, MetaData event) {}

    private static List<EventRef> resolveOnEvents(Model model, MetaData job) {
        List<EventRef> out = new ArrayList<>();
        MetaData declarer = declaringNodeFor(job, APP_ATTR_ON_EVENTS);
        MetaData top = References.topLevelNodeOf(declarer);
        if (top.getParent() != model.root) return out;
        ReferenceFacet facet = new ReferenceFacet(List.of(ApiConstants.TYPE_OPERATION), null, false, false, null, null);
        String pkg = References.effectivePackageOf(top);
        for (String ref : refList(job, APP_ATTR_ON_EVENTS)) {
            ReferenceMatch found = model.table().lookup(declarer, ref, facet, pkg);
            if (found.ambiguous() != null || found.path() == null || found.path().size() < 2) continue;
            MetaData api = found.path().get(found.path().size() - 2);
            MetaData ev = found.path().get(found.path().size() - 1);
            if (!ApiConstants.TYPE_API.equals(api.getType()) || !ApiConstants.TYPE_OPERATION.equals(ev.getType())) continue;
            boolean dup = false;
            for (EventRef existing : out) {
                if (existing.api == api && existing.event == ev) {
                    dup = true;
                    break;
                }
            }
            if (!dup) out.add(new EventRef(api, ev));
        }
        return out;
    }

    public static List<ModelRuleFinding> triggersFindings(MetaRoot root) {
        Model model = new Model(root);
        List<ModelRuleFinding> out = new ArrayList<>();
        for (MetaData job : ownJobs(root)) {
            List<MetaData> queues = resolveAll(model, job, APP_ATTR_ON_MESSAGES, SystemsNode.TYPE_RESOURCE);
            List<EventRef> events = resolveOnEvents(model, job);
            List<MetaData> stores = resolveAll(model, job, APP_ATTR_ON_FILES, SystemsNode.TYPE_RESOURCE);
            if (queues.isEmpty() && events.isEmpty() && stores.isEmpty()) continue;

            MetaData role = resolveFirst(model, job, APP_ATTR_RUNS_AS, TYPE_ROLE);
            List<MetaData> grants = role == null ? List.of() : heldGrants(model, role);

            for (MetaData queue : queues) {
                boolean allowed = false;
                for (MetaData g : grants) {
                    if (GRANT_SUBTYPE_QUEUE.equals(g.getSubType())
                            && resolveFirst(model, g, GRANT_ATTR_RESOURCE, SystemsNode.TYPE_RESOURCE) == queue
                            && GRANT_ACCESS_CONSUME.equals(stringAttr(g, GRANT_ATTR_ACCESS))) {
                        allowed = true;
                        break;
                    }
                }
                if (allowed) continue;
                out.add(finding(ModelRuleFinding.ERROR, ERR_TRIGGER_NOT_GRANTED, job,
                    role == null
                        ? "job \"" + address(job) + "\" triggers on queue \"" + address(queue) + "\" (@"
                            + APP_ATTR_ON_MESSAGES + "), and declares no @" + APP_ATTR_RUNS_AS
                            + " role to consume it. Give the job a @" + APP_ATTR_RUNS_AS
                            + " role holding grant.queue @" + GRANT_ATTR_ACCESS + ": " + GRANT_ACCESS_CONSUME
                            + " on \"" + address(queue) + "\"."
                        : "job \"" + address(job) + "\" triggers on queue \"" + address(queue) + "\" (@"
                            + APP_ATTR_ON_MESSAGES + "), and its role \"" + address(role)
                            + "\" holds no grant.queue with @" + GRANT_ATTR_ACCESS + ": " + GRANT_ACCESS_CONSUME
                            + " on it. Add grant.queue @" + GRANT_ATTR_ACCESS + ": " + GRANT_ACCESS_CONSUME
                            + " on \"" + address(queue) + "\" to role \"" + address(role) + "\"."));
            }

            for (EventRef evRef : events) {
                MetaData api = evRef.api;
                MetaData ev = evRef.event;
                String eventAddress = api.getName() + "." + ev.getShortName();
                boolean allowed = false;
                for (MetaData g : grants) {
                    if (GRANT_SUBTYPE_API.equals(g.getSubType())) {
                        if (resolveFirst(model, g, GRANT_ATTR_API, ApiConstants.TYPE_API) != api) continue;
                        List<String> ops = refList(g, GRANT_ATTR_OPERATIONS);
                        if (ops.isEmpty() || ops.contains(ev.getShortName())) {
                            allowed = true;
                            break;
                        }
                    } else if ((GRANT_SUBTYPE_STREAM.equals(g.getSubType()) || GRANT_SUBTYPE_QUEUE.equals(g.getSubType()))
                            && GRANT_ACCESS_CONSUME.equals(stringAttr(g, GRANT_ATTR_ACCESS))) {
                        MetaData res = resolveFirst(model, g, GRANT_ATTR_RESOURCE, SystemsNode.TYPE_RESOURCE);
                        if (res != null && containsSame(resolveAll(model, res, RESOURCE_ATTR_CARRIES, ApiConstants.TYPE_API), api)) {
                            allowed = true;
                            break;
                        }
                    }
                }
                if (allowed) continue;
                out.add(finding(ModelRuleFinding.ERROR, ERR_TRIGGER_NOT_GRANTED, job,
                    role == null
                        ? "job \"" + address(job) + "\" triggers on event \"" + eventAddress + "\" (@"
                            + APP_ATTR_ON_EVENTS + "), and declares no @" + APP_ATTR_RUNS_AS
                            + " role to consume it. Give the job a @" + APP_ATTR_RUNS_AS
                            + " role holding a grant.api covering \"" + eventAddress
                            + "\" or a consuming grant.stream / grant.queue on the resource carrying \""
                            + api.getName() + "\"."
                        : "job \"" + address(job) + "\" triggers on event \"" + eventAddress + "\" (@"
                            + APP_ATTR_ON_EVENTS + "), and its role \"" + address(role)
                            + "\" holds no grant that consumes it. Add a grant.api covering \"" + eventAddress
                            + "\" (or a grant.stream / grant.queue with @" + GRANT_ATTR_ACCESS + ": "
                            + GRANT_ACCESS_CONSUME + " on its carrying resource) to role \"" + address(role) + "\"."));
            }

            for (MetaData store : stores) {
                boolean allowed = false;
                for (MetaData g : grants) {
                    if (GRANT_SUBTYPE_OBJECT_STORE.equals(g.getSubType())
                            && resolveFirst(model, g, GRANT_ATTR_RESOURCE, SystemsNode.TYPE_RESOURCE) == store) {
                        String access = stringAttr(g, GRANT_ATTR_ACCESS);
                        if (access != null && OBJECT_STORE_READ_ACCESSES.contains(access)) {
                            allowed = true;
                            break;
                        }
                    }
                }
                if (allowed) continue;
                out.add(finding(ModelRuleFinding.ERROR, ERR_TRIGGER_NOT_GRANTED, job,
                    role == null
                        ? "job \"" + address(job) + "\" triggers on object store \"" + address(store) + "\" (@"
                            + APP_ATTR_ON_FILES + "), and declares no @" + APP_ATTR_RUNS_AS
                            + " role to read it. Give the job a @" + APP_ATTR_RUNS_AS
                            + " role holding grant.objectStore with read access on \"" + address(store) + "\"."
                        : "job \"" + address(job) + "\" triggers on object store \"" + address(store) + "\" (@"
                            + APP_ATTR_ON_FILES + "), and its role \"" + address(role)
                            + "\" holds no grant.objectStore with read access ("
                            + String.join(", ", OBJECT_STORE_READ_ACCESSES)
                            + ") on it. Add a reading grant.objectStore on \"" + address(store)
                            + "\" to role \"" + address(role) + "\"."));
            }
        }
        return out;
    }

    // -----------------------------------------------------------------------
    // The rules the systems provider registers, in order
    // -----------------------------------------------------------------------

    private record Rule(String id, String description, Function<MetaRoot, List<ModelRuleFinding>> run) implements ModelRule {
        @Override
        public List<ModelRuleFinding> check(MetaRoot root, ModelRuleContext context) {
            return run.apply(root);
        }
    }

    public static final ModelRule APIS = new Rule(SYSTEMS_RULE_APIS,
        "ADR-0070: an API declared in this repository's own sources has exactly one provider, and an eventing or batch API an own app provides is carried by exactly one resource of its system.",
        SystemsRules::apisFindings);

    public static final ModelRule EXTRACTS = new Rule(SYSTEMS_RULE_EXTRACTS,
        "ADR-0070: a job that extracts an object may read it, may refresh a materialized view it reads, and finds on it every field the exports of its API promise.",
        SystemsRules::extractsFindings);

    public static final ModelRule SCHEDULES = new Rule(SYSTEMS_RULE_SCHEDULES,
        "ADR-0070: a scheduled job runs often enough, and early enough, to keep each export and import of the batch APIs it provides.",
        SystemsRules::schedulesFindings);

    public static final ModelRule SECURITY = new Rule(SYSTEMS_RULE_SECURITY,
        "ADR-0070: a client app holds no backing-store grant, a running service does not own a database schema, a declared credential is not shared by two roles, and a grant.api over a multi-operation API names its operations.",
        SystemsRules::securityFindings);

    public static final ModelRule TRIGGERS = new Rule(SYSTEMS_RULE_TRIGGERS,
        "ADR-0070 Amendment 9: a job with @onMessages, @onEvents or @onFiles runs as a role holding the grant that lets it consume or read each trigger target.",
        SystemsRules::triggersFindings);
}
