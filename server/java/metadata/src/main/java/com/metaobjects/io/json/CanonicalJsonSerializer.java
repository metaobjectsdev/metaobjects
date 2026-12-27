package com.metaobjects.io.json;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import com.metaobjects.DataTypes;
import com.metaobjects.MetaData;
import com.metaobjects.MetaRoot;
import com.metaobjects.attr.MetaAttribute;
import com.metaobjects.field.MetaField;
import com.metaobjects.loader.parser.BaseMetaDataParser;
import com.metaobjects.source.MetaSource;
import com.metaobjects.source.RdbSource;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.regex.Pattern;

/**
 * Canonical JSON serializer for MetaData trees.
 *
 * <p>Produces the canonical format used across all language implementations
 * (TypeScript, Java, Python, C#). Every node serializes to a single-key JSON
 * object {@code { "<type>.<subType>": <body> }}. Body keys are emitted in the
 * canonical order: {@code name}, {@code package}, {@code extends},
 * {@code abstract}, {@code isArray}, then {@code @}-prefixed attributes in
 * alphabetical order, then {@code children}.</p>
 *
 * <p>Design principles:</p>
 * <ul>
 *   <li><strong>100% registry-driven</strong> — no hardcoded type or subtype names.
 *       New types contributed by providers serialize with zero edits here.</li>
 *   <li>Only the fixed framework reserved keys ({@code name}, {@code package},
 *       {@code extends}, {@code abstract}, {@code isArray}, {@code children},
 *       {@code value}, {@code overlay}) and the special attribute names
 *       ({@code isAbstract}, {@code isArray}) are named in this class.</li>
 *   <li>Mirrors the TypeScript {@code canonicalSerialize} / {@code canonicalSerializeEffective}
 *       in {@code serializer-json.ts}.</li>
 * </ul>
 *
 * @see <a href="https://github.com/metaobjectsdev/metaobjects">MetaObjects</a>
 */
public final class CanonicalJsonSerializer {

    // ---------------------------------------------------------------------------
    // Framework reserved body keys — the ONLY metamodel strings this class names.
    // ---------------------------------------------------------------------------

    /** Body key: short name of the node. */
    private static final String KEY_NAME = "name";

    /** Body key: package in which the node is introduced. */
    private static final String KEY_PACKAGE = "package";

    /** Body key: name of the super (extends) node. */
    private static final String KEY_EXTENDS = "extends";

    /**
     * Body key for the abstract flag.
     * Note: the attribute itself is named "isAbstract" (MetaData.ATTR_IS_ABSTRACT),
     * but the canonical body key is "abstract".
     */
    private static final String KEY_ABSTRACT = "abstract";

    /**
     * Body key for the isArray flag.
     * Also the name of the native property on MetaField / MetaAttribute —
     * so both the key and the attr-name constants resolve to the same string.
     */
    private static final String KEY_IS_ARRAY = "isArray";

    /** Body key for the children list. */
    private static final String KEY_CHILDREN = "children";

    /** Separator between type and subType in the fused node key. */
    private static final String TYPE_SUBTYPE_SEPARATOR = ".";

    /**
     * Shared Gson instance for OBJECT-datatype attribute serialization.
     * Used only in {@link #attrValueToJson} to convert Map values to JsonElement.
     * Plain Gson (no pretty-printing) — pretty-printing is applied by
     * {@link #toCanonicalString} over the full tree, not per-attribute.
     */
    private static final Gson GSON = new GsonBuilder().serializeNulls().create();

    /** Prefix for inline @-attributes. */
    private static final String ATTR_PREFIX = "@";

    // ---------------------------------------------------------------------------
    // Special attribute names that map to reserved body keys (not @-attrs).
    // ---------------------------------------------------------------------------

    /**
     * MetaAttribute name for the abstract marker.
     * Equals {@link MetaData#ATTR_IS_ABSTRACT}; declared here for clarity.
     */
    private static final String ATTR_NAME_IS_ABSTRACT = MetaData.ATTR_IS_ABSTRACT; // "isAbstract"

    /**
     * MetaAttribute/MetaField native property name for the array marker.
     * Equals {@link MetaField#ATTR_IS_ARRAY}.
     */
    private static final String ATTR_NAME_IS_ARRAY = MetaField.ATTR_IS_ARRAY; // "isArray"

    // Private constructor — utility class.
    private CanonicalJsonSerializer() {}

    // ---------------------------------------------------------------------------
    // Public API
    // ---------------------------------------------------------------------------

    /**
     * Serializes the OWN declared structure of {@code node} (own children and
     * own attributes, not the super-chain-merged view) to canonical JSON.
     *
     * <p>Output: 2-space indent, exactly one trailing newline.</p>
     *
     * @param node the root of the tree to serialize
     * @return canonical JSON string
     */
    public static String canonicalSerialize(MetaData node) {
        return canonicalSerialize(node, RefSpelling.CANONICAL);
    }

    /**
     * How references are written (ADR-0059 R8).
     * <ul>
     *   <li>{@link #CANONICAL} (default): each reference as the loader resolved it
     *       ({@code pkg::Name}, {@code ::Name} for a root-level target from a packaged referrer)
     *       and the document package rule. The output loads back to the same model from any
     *       source.</li>
     *   <li>{@link #AUTHORED}: each reference, {@code extends} included, exactly as written, and
     *       every {@code package} where it was written. Only {@code fmt} uses it, so formatting
     *       never rewrites what an author wrote.</li>
     * </ul>
     */
    public enum RefSpelling { CANONICAL, AUTHORED }

    /** As {@link #canonicalSerialize(MetaData)}, choosing how references are spelled. */
    public static String canonicalSerialize(MetaData node, RefSpelling refs) {
        JsonElement tree = serializeNode(node, /*effective=*/false, refs, /*pkgSlot=*/null, /*parentPackage=*/null);
        // FR-016 / ADR-0018: rewrite legacy @table → kind-matching alias on
        // source.rdb wrappers so canonical output pins per-kind naming
        // regardless of which spelling was on input.
        rewriteSourceRdbPhysicalNames(tree);
        return toCanonicalString(tree);
    }

    /**
     * The FR-023 shared-model artifact form: one canonical-JSON {@code metadata.root} document with
     * NO root {@code package}, whose top-level nodes each carry their own explicit {@code package}
     * (so the document re-loads to the same resolution keys in every port).
     *
     * <p>Each node is its {@link #canonicalSerialize(MetaData)} form: raw own layer, {@code extends}
     * preserved, attribute keys alphabetized, the FR-016 physical-name rewrite applied. Top-level
     * nodes are sorted by resolution key; each node's children keep their authored order. Body key
     * order: {@code name}, {@code package}, then the canonical rest. Byte-identical to the
     * TypeScript {@code serializeSharedDocument} and Python {@code serialize_shared_document}.</p>
     *
     * @param nodes top-level nodes; each one's resolution key is its {@code getName()}
     * @throws IllegalArgumentException when a node has no package
     */
    public static String serializeSharedDocument(List<? extends MetaData> nodes) {
        List<MetaData> sorted = new ArrayList<>(nodes);
        sorted.sort((a, b) -> a.getName().compareTo(b.getName()));
        JsonArray children = new JsonArray();
        for (MetaData node : sorted) {
            String key = node.getName();
            int sep = key.lastIndexOf(MetaData.PKG_SEPARATOR);
            String pkg = sep == -1 ? "" : key.substring(0, sep);
            if (pkg.isEmpty()) {
                throw new IllegalArgumentException("serializeSharedDocument: " + key
                    + " has no package; a shared document carries only packaged nodes");
            }
            JsonObject parsed = com.google.gson.JsonParser.parseString(canonicalSerialize(node)).getAsJsonObject();
            Map.Entry<String, JsonElement> only = parsed.entrySet().iterator().next();
            JsonObject body = only.getValue().getAsJsonObject();
            // The node's own `package` (if it declared one) is replaced by the RESOLVED one: a
            // node inheriting its file's root package declares none of its own.
            JsonObject ordered = new JsonObject();
            if (body.has(KEY_NAME)) ordered.add(KEY_NAME, body.get(KEY_NAME));
            ordered.addProperty(KEY_PACKAGE, pkg);
            for (Map.Entry<String, JsonElement> e : body.entrySet()) {
                if (!e.getKey().equals(KEY_NAME) && !e.getKey().equals(KEY_PACKAGE)) ordered.add(e.getKey(), e.getValue());
            }
            JsonObject wrapper = new JsonObject();
            wrapper.add(only.getKey(), ordered);
            children.add(wrapper);
        }
        JsonObject rootBody = new JsonObject();
        rootBody.add(KEY_CHILDREN, children);
        JsonObject doc = new JsonObject();
        doc.add(MetaData.TYPE_METADATA + TYPE_SUBTYPE_SEPARATOR + MetaData.SUBTYPE_ROOT, rootBody);
        return toCanonicalString(doc);
    }

    /**
     * Serializes the EFFECTIVE (super-chain-merged) structure of {@code node}
     * to canonical JSON. Each node exposes the merged view of its own children
     * and attrs plus those inherited from its super chain.
     *
     * <p>Output: 2-space indent, exactly one trailing newline.</p>
     *
     * @param node the root of the tree to serialize
     * @return canonical JSON string
     */
    public static String canonicalSerializeEffective(MetaData node) {
        JsonElement tree = serializeNode(node, /*effective=*/true, RefSpelling.CANONICAL, /*pkgSlot=*/null, /*parentPackage=*/null);
        rewriteSourceRdbPhysicalNames(tree);
        return toCanonicalString(tree);
    }

    // ---------------------------------------------------------------------------
    // FR-016 / ADR-0018 — canonical per-kind physical-name rewrite
    // ---------------------------------------------------------------------------

    /** Fused-key for source.rdb wrappers, e.g. {@code "source.rdb"}. */
    private static final String SOURCE_RDB_FUSED_KEY =
        MetaSource.TYPE_SOURCE + TYPE_SUBTYPE_SEPARATOR + RdbSource.SUBTYPE_RDB;

    /**
     * FR-016 / ADR-0018 — when a source.rdb wrapper carries {@code @table} with
     * a non-table {@code @kind} (the pre-1.0 legacy spelling), rewrite the attr
     * key in place to the kind-matching alias ({@code @view} / {@code @materializedView}
     * / {@code @proc} / {@code @function}). Mutates the JsonElement tree in
     * place; idempotent and a no-op for canonical inputs.
     *
     * <p>Must run before the body's @-attrs are emitted sorted; we run it here
     * on the fully-built JsonElement tree because Gson's pretty-printer
     * preserves the insertion order of {@link JsonObject} keys — the body
     * builder already emits attrs in alphabetical order via {@link TreeMap},
     * and the in-place key swap below keeps that ordering invariant when the
     * rewritten key sorts at the same position.</p>
     */
    private static void rewriteSourceRdbPhysicalNames(JsonElement value) {
        if (value == null) return;
        if (value.isJsonArray()) {
            for (JsonElement item : value.getAsJsonArray()) {
                rewriteSourceRdbPhysicalNames(item);
            }
            return;
        }
        if (!value.isJsonObject()) return;

        JsonObject obj = value.getAsJsonObject();
        JsonElement rdbBodyEl = obj.get(SOURCE_RDB_FUSED_KEY);
        if (rdbBodyEl != null && rdbBodyEl.isJsonObject()) {
            JsonObject body = rdbBodyEl.getAsJsonObject();
            String kind = MetaSource.DEFAULT_KIND;
            JsonElement kindEl = body.get(ATTR_PREFIX + MetaSource.ATTR_KIND);
            if (kindEl != null && kindEl.isJsonPrimitive() && kindEl.getAsJsonPrimitive().isString()) {
                String k = kindEl.getAsString();
                if (!k.isEmpty()) kind = k;
            }
            String canonical = MetaSource.PHYSICAL_NAME_ATTR_BY_KIND.get(kind);
            if (canonical != null && !MetaSource.ATTR_TABLE.equals(canonical)) {
                String legacyKey = ATTR_PREFIX + MetaSource.ATTR_TABLE;
                String canonicalKey = ATTR_PREFIX + canonical;
                JsonElement legacyValue = body.get(legacyKey);
                if (legacyValue != null && !body.has(canonicalKey)) {
                    // Rebuild the body preserving key order so the rewritten key
                    // sorts in its canonical alphabetical position with the rest.
                    JsonObject rebuilt = new JsonObject();
                    TreeMap<String, JsonElement> sortedAttrs = new TreeMap<>();
                    for (Map.Entry<String, JsonElement> e : body.entrySet()) {
                        String k = e.getKey();
                        if (legacyKey.equals(k)) {
                            sortedAttrs.put(canonicalKey, e.getValue());
                        } else if (k.startsWith(ATTR_PREFIX)) {
                            sortedAttrs.put(k, e.getValue());
                        }
                    }
                    // Emit non-attr keys (name/package/extends/abstract/isArray/children)
                    // in their original positional order, with the @-attrs slotted in
                    // alphabetically between the structural prefix and the children
                    // tail. The original body already emitted them in canonical order;
                    // we just splice the rewritten attr key in via the TreeMap above.
                    for (Map.Entry<String, JsonElement> e : body.entrySet()) {
                        String k = e.getKey();
                        if (!k.startsWith(ATTR_PREFIX) && !k.equals(KEY_CHILDREN)) {
                            rebuilt.add(k, e.getValue());
                        }
                    }
                    for (Map.Entry<String, JsonElement> e : sortedAttrs.entrySet()) {
                        rebuilt.add(e.getKey(), e.getValue());
                    }
                    if (body.has(KEY_CHILDREN)) {
                        rebuilt.add(KEY_CHILDREN, body.get(KEY_CHILDREN));
                    }
                    obj.add(SOURCE_RDB_FUSED_KEY, rebuilt);
                }
            }
        }

        // Recurse through every value (in particular `children`).
        for (Map.Entry<String, JsonElement> e : obj.entrySet()) {
            rewriteSourceRdbPhysicalNames(e.getValue());
        }
    }

    // ---------------------------------------------------------------------------
    // Core serialization
    // ---------------------------------------------------------------------------

    /**
     * Serializes a single node to {@code { "<type>.<subType>": <body> }}.
     *
     * @param node          the node to serialize
     * @param effective     true = use inherited children + attrs (effective view);
     *                      false = use own children + attrs only
     * @param parentPackage the package emitted by the parent node, or {@code null}
     *                      if there is no parent (i.e. this is the tree root).
     *                      Used to suppress redundant {@code package} keys.
     */
    private static JsonElement serializeNode(MetaData node, boolean effective, RefSpelling refs,
                                             String pkgSlot, String parentPackage) {
        String fusedKey = node.getType() + TYPE_SUBTYPE_SEPARATOR + node.getSubType();
        JsonObject body = serializeBody(node, effective, refs, pkgSlot, parentPackage);

        JsonObject wrapper = new JsonObject();
        wrapper.add(fusedKey, body);
        return wrapper;
    }

    /**
     * Builds the body object for a node.
     *
     * <p>Key emission order (canonical):</p>
     * <ol>
     *   <li>{@code name}     — short name, only when authored (skip empty / auto-generated)</li>
     *   <li>{@code package}  — only when introduced here (differs from parent package)</li>
     *   <li>{@code extends}  — only when super data exists</li>
     *   <li>{@code abstract} — only when true (sourced from isAbstract MetaAttribute)</li>
     *   <li>{@code isArray}  — only when true (sourced from native property on MetaField/MetaAttribute)</li>
     *   <li>{@code @}-attrs  — inline attributes, alphabetical, excluding isAbstract/isArray</li>
     *   <li>{@code children} — structural child nodes (recursive); non-empty only</li>
     * </ol>
     */
    private static JsonObject serializeBody(MetaData node, boolean effective, RefSpelling refs,
                                            String pkgSlot, String parentPackage) {
        JsonObject body = new JsonObject();

        // 1. name — omit empty names, auto-generated names, and root-node names.
        //
        // For MetaRoot, the full name (e.g. "acme::commerce") is the package identifier,
        // not an authored node name. The short name ("commerce") must not be emitted.
        String shortName = node.getShortName();
        if (shortName != null && !shortName.isEmpty()
                && !(node instanceof MetaRoot)
                && !isAutoGeneratedName(node)) {
            body.addProperty(KEY_NAME, shortName);
        }

        // 2. package — emit only where the TS oracle sets `model.package`.
        //
        // Special case: MetaRoot's full name IS the package (e.g. "acme::commerce").
        // For all other nodes, getPackage() gives the package prefix of the qualified name.
        //
        // The TS oracle emits `package` iff `model.package` is set, which happens for:
        //   (a) the root node (its package is always present);
        //   (b) a node that explicitly authored a `package` key on its body;
        //   (c) a MetaField whose parent is NOT a MetaObject (field-at-root /
        //       abstract shared field) — TS's package-inheritance rule sets
        //       `model.package` from the file context for these.
        //
        // We must NOT use "differs from parent package" as a trigger: a single
        // loader builds ONE MetaRoot for a multi-file load, so children merged
        // from a file with a different package would spuriously emit a `package`
        // key that TS never emits (it threads authored-package, not effective
        // package). Effective package is recovered structurally on reload from
        // the parent context, so suppressing it here is byte-correct and
        // round-trips.
        // ADR-0059 R8 — in canonical mode the document root assigns every named top-level node's
        // package by the document rule (see documentPackages); nodes below keep their own.
        DocPackages doc = (node instanceof MetaRoot && refs == RefSpelling.CANONICAL)
            ? documentPackages((MetaRoot) node) : null;
        String nodePackage = doc != null ? doc.rootPkg() : resolveNodePackage(node);
        if (pkgSlot != null) {
            // Per-node mode: the package the document rule assigns this top-level node.
            if (!pkgSlot.isEmpty()) body.addProperty(KEY_PACKAGE, pkgSlot);
            nodePackage = pkgSlot;
        } else if (nodePackage != null && !nodePackage.isEmpty()) {
            boolean isRoot = node instanceof MetaRoot;
            // Cross-port byte-parity: when the author explicitly wrote a
            // `package` key on this node's body, round-trip it on the way out.
            // CanonicalJsonParser tracks this via MetaData.isPackageAuthored().
            boolean explicitlyAuthored = node.isPackageAuthored();
            // TS package-inheritance rule (c): a MetaField NOT directly inside a
            // MetaObject (declared at root, or in another non-object container)
            // carries its own package so it stays addressable via `extends`.
            boolean fieldOutsideObject = (node instanceof com.metaobjects.field.MetaField)
                && !(node.getParent() instanceof com.metaobjects.object.MetaObject);
            if (isRoot || explicitlyAuthored || fieldOutsideObject) {
                body.addProperty(KEY_PACKAGE, nodePackage);
            }
        }

        // 3. extends — echo the AUTHORED super-ref string VERBATIM.
        //
        // Cross-port contract: TS / C# / Python all preserve the raw `superRef`
        // the parser read and re-emit it unchanged (TS `model.superRef`). Java
        // must do the same. Recomputing a short-vs-FQN form (the prior behavior)
        // only happened to byte-match fixtures that authored cross-package
        // extends as FQN and same-package extends as short names — a same-package
        // extends authored as a full FQN (or a relative ref) would diverge.
        //
        // The parser stores the as-authored string via setAuthoredSuperRef when
        // it sees an `extends` key; fall back to the resolved super FQN only when
        // no authored string is available (e.g. a programmatically-built tree).
        //
        // Gating on hasSuperData() alone (the prior condition) silently dropped
        // `extends` whenever super resolution never ran or failed to resolve —
        // own mode must echo the AUTHORED ref regardless of resolution (#304:
        // `meta fmt` formats a file standalone, deferring super resolution on
        // purpose, so an authored cross-file `extends` reaches here with
        // hasSuperData() false and must still round-trip).
        // ADR-0059 R8: after the loader's resolveReferences pass the canonical spelling is recorded
        // beside the authored one; canonical mode writes it, authored mode (fmt) writes what was
        // authored.
        String authoredSuperRef = node.getAuthoredSuperRef();
        String canonicalSuperRef = node.getCanonicalSuperRef();
        String superRef = (refs == RefSpelling.CANONICAL && canonicalSuperRef != null && !canonicalSuperRef.isEmpty())
            ? canonicalSuperRef
            : (authoredSuperRef != null && !authoredSuperRef.isEmpty())
                ? authoredSuperRef
                : (node.hasSuperData() ? node.getSuperData().getName() : null);
        if (superRef != null && !superRef.isEmpty()) {
            body.addProperty(KEY_EXTENDS, superRef);
        }

        // 4. abstract — sourced from "isAbstract" MetaAttribute child
        boolean isAbstractValue = getIsAbstractValue(node);
        if (isAbstractValue) {
            body.addProperty(KEY_ABSTRACT, true);
        }

        // 5. isArray — sourced from native property on MetaField / MetaAttribute
        //    (ADR-0039: effective mode resolves through extends; own mode reads raw flag)
        boolean isArrayValue = getNativeIsArray(node, effective);
        if (isArrayValue) {
            body.addProperty(KEY_IS_ARRAY, true);
        }

        // 6. @-attrs (alphabetical, excluding isAbstract / isArray reserved ones)
        //    and 7. children — collect both, then emit attrs first, then children.
        //
        // Strategy: walk children list.
        //   - MetaAttribute children become inline @-attrs (excluded: isAbstract, isArray).
        //   - Non-MetaAttribute children become structural child nodes.
        //
        // In effective mode, getMetaAttrs(false) + getChildren(MetaData, false) would give
        // own-only; for effective we use getMetaAttrs(true) for inherited attrs, but structural
        // children via getChildren(MetaData.class, true) includes inherited structural children.

        List<MetaData> structuralChildren;
        List<MetaAttribute> attrChildren;

        if (effective) {
            // Effective: own + inherited via super chain
            structuralChildren = collectEffectiveStructuralChildren(node);
            attrChildren = node.getMetaAttrs(true); // true = include parent
        } else {
            // Own only: only direct children declared on this node
            structuralChildren = collectOwnStructuralChildren(node);
            attrChildren = node.getMetaAttrs(false); // false = own only
        }

        // Build sorted @-attr map, skipping reserved attr names
        TreeMap<String, JsonElement> sortedAttrs = new TreeMap<>();
        for (MetaAttribute attr : attrChildren) {
            String attrName = attr.getName();
            // Skip attrs that map to reserved body keys
            if (ATTR_NAME_IS_ABSTRACT.equals(attrName) || ATTR_NAME_IS_ARRAY.equals(attrName)) {
                continue;
            }
            // ADR-0039: own — the authored value lives on the declaring attr node.
            JsonElement attrValue = (refs == RefSpelling.AUTHORED && !effective && attr.getAuthoredValue() != null)
                ? authoredAttrToJson(attr)
                : attrValueToJson(attr);
            sortedAttrs.put(ATTR_PREFIX + attrName, attrValue);
        }
        for (Map.Entry<String, JsonElement> e : sortedAttrs.entrySet()) {
            body.add(e.getKey(), e.getValue());
        }

        // Serialize structural children (recursive).
        // Children inherit the current node's resolved package as their "parent package".
        // For root nodes the full name is the package; for all others use getPackage().
        String childParentPackage = (nodePackage != null && !nodePackage.isEmpty()) ? nodePackage : parentPackage;
        if (!structuralChildren.isEmpty()) {
            JsonArray childArray = new JsonArray();
            for (MetaData child : structuralChildren) {
                String childSlot = null;
                if (doc != null && doc.perNode()) {
                    childSlot = (child.getShortName() != null && !child.getShortName().isEmpty())
                        ? topLevelPackage(child) : "";
                }
                childArray.add(serializeNode(child, effective, refs, childSlot, childParentPackage));
            }
            body.add(KEY_CHILDREN, childArray);
        }

        return body;
    }

    // ---------------------------------------------------------------------------
    // Helpers — children collection
    // ---------------------------------------------------------------------------

    /**
     * Returns the own non-attribute children of {@code node} in declaration order.
     * Excludes {@link MetaAttribute} instances (those become inline @-attrs).
     */
    private static List<MetaData> collectOwnStructuralChildren(MetaData node) {
        List<MetaData> result = new ArrayList<>();
        for (MetaData child : node.getChildren()) {
            if (!(child instanceof MetaAttribute)) {
                result.add(child);
            }
        }
        return result;
    }

    /**
     * Returns the effective structural children of {@code node} (own + inherited
     * via the super chain), in the cross-port canonical order.
     *
     * <p>Mirrors the TS oracle's {@code _effectiveChildren} exactly: start from
     * the super's effective children, then for each own child either OVERRIDE
     * the matching (type, name) super child in place (preserving the super's
     * position) or APPEND it at the end when it introduces a new member. This
     * places inherited members first, with newly-introduced own members last —
     * the byte-order the {@code expected-effective.json} fixtures assert.</p>
     *
     * <p>Java's {@code getChildren(MetaData.class, true)} de-duplicates by
     * type+name but lists own children first, which diverges from the oracle —
     * hence this explicit recursive merge.</p>
     */
    public static List<MetaData> collectEffectiveStructuralChildren(MetaData node) {
        return effectiveChildrenMerged(node, new java.util.IdentityHashMap<>());
    }

    private static List<MetaData> effectiveChildrenMerged(MetaData node,
                                                          java.util.Map<MetaData, Boolean> visited) {
        MetaData superData = node.hasSuperData() ? node.getSuperData() : null;

        if (superData == null || visited.containsKey(superData)) {
            return collectOwnStructuralChildren(node);
        }
        visited.put(superData, Boolean.TRUE);

        // Start from the super's effective children (a fresh, mutable copy).
        List<MetaData> result = new ArrayList<>(effectiveChildrenMerged(superData, visited));

        List<MetaData> appendQueue = new ArrayList<>();
        for (MetaData ownChild : collectOwnStructuralChildren(node)) {
            int idx = -1;
            for (int i = 0; i < result.size(); i++) {
                MetaData sc = result.get(i);
                if (sc.getType().equals(ownChild.getType())
                        && canonicalMatchName(sc).equals(canonicalMatchName(ownChild))) {
                    idx = i;
                    break;
                }
            }
            if (idx != -1) {
                result.set(idx, ownChild); // in-place override, super's position kept
            } else {
                appendQueue.add(ownChild);
            }
        }
        result.addAll(appendQueue);
        return result;
    }

    /**
     * The name used for cross-port effective-override matching. Mirrors the TS
     * oracle, whose auto-named nodes carry {@code name === ""}: an auto-generated
     * name (e.g. a {@code source.rdb}'s {@code rdb1}) collapses to the empty
     * string so an own auto-named node overrides its inherited counterpart at the
     * super's position — exactly as TS matches {@code (type, "")} against
     * {@code (type, "")}. Java assigns real {@code rdbN} auto-names (which the
     * serializer suppresses), so without this collapse the per-package counter
     * would make Product's {@code rdb1} and ProductSummary's {@code rdb2} fail to
     * match and the inherited source would wrongly duplicate.
     */
    private static String canonicalMatchName(MetaData node) {
        if (isAutoGeneratedName(node)) {
            return "";
        }
        String s = node.getShortName();
        return s == null ? "" : s;
    }

    // ---------------------------------------------------------------------------
    // Helpers — package resolution
    // ---------------------------------------------------------------------------

    /** The package a top-level node carries: its own (name-derived) package, "" for root-level. */
    private static String topLevelPackage(MetaData node) {
        String p = node.getPackage();
        return p == null ? "" : p;
    }

    /** ADR-0059 R8 — {@code rootPkg} null = write none; {@code perNode} = each named top-level node carries its own. */
    private record DocPackages(String rootPkg, boolean perNode) {}

    /**
     * ADR-0059 R8 document package rule, for a {@code metadata.root} in canonical mode. Every
     * named top-level node in one non-empty package P: the root carries P (a node keeps a
     * package it carries itself, as before) unless the root names none and every node names P
     * itself. Otherwise the root carries none and each packaged top-level node carries its own.
     * A root with no named top-level node keeps its own package.
     */
    private static DocPackages documentPackages(MetaRoot root) {
        // ADR-0039: own — the serializer writes the declared layer; the root has no super.
        List<MetaData> named = new ArrayList<>();
        for (MetaData c : root.getChildren()) {
            if (c instanceof MetaAttribute) continue;
            String sn = c.getShortName();
            if (sn != null && !sn.isEmpty()) named.add(c);
        }
        if (named.isEmpty()) return new DocPackages(resolveNodePackage(root), false);
        java.util.Set<String> pkgs = new java.util.LinkedHashSet<>();
        for (MetaData c : named) pkgs.add(topLevelPackage(c));
        if (pkgs.size() == 1) {
            String only = pkgs.iterator().next();
            if (!only.isEmpty()) {
                String rootOwn = resolveNodePackage(root);
                boolean selfNamed = (rootOwn == null || rootOwn.isEmpty());
                if (selfNamed) {
                    for (MetaData c : named) {
                        if (!c.isPackageAuthored() || !only.equals(topLevelPackage(c))) { selfNamed = false; break; }
                    }
                }
                return new DocPackages(selfNamed ? null : only, false);
            }
        }
        return new DocPackages(null, true);
    }

    /**
     * Returns the "canonical package" for a node.
     *
     * <p>For {@link MetaRoot}, the node's full {@link MetaData#getName()} IS the
     * package (e.g. {@code "acme::commerce"}). The default {@link MetaData#getPackage()}
     * would split on the last {@code ::} and return only the first segment
     * ({@code "acme"}), which is wrong for root nodes.</p>
     *
     * <p>For all other nodes the package is the prefix before the last {@code ::}
     * in the fully-qualified name, i.e. {@link MetaData#getPackage()} is correct.</p>
     */
    private static String resolveNodePackage(MetaData node) {
        if (node instanceof MetaRoot) {
            // The root's name is the package itself — unless the loader had no
            // authored name to bind it to, in which case the canonical wire
            // form is "no package" (TS/C#/Python parity).
            if (((MetaRoot) node).hasSynthesizedName()) {
                return null;
            }
            return node.getName();
        }
        return node.getPackage();
    }

    // ---------------------------------------------------------------------------
    // Helpers — isAbstract / isArray
    // ---------------------------------------------------------------------------

    /**
     * Returns {@code true} if this node has an {@code isAbstract} MetaAttribute child
     * whose value is {@code Boolean.TRUE}.
     *
     * <p>The {@code hasMetaAttr} guard above guarantees the attribute exists before
     * {@code getMetaAttr} is called, so no checked exception is expected here.
     * {@code getMetaAttr} declares {@link com.metaobjects.MetaDataException} (unchecked);
     * we allow it to propagate so unexpected failures surface as test/runtime errors
     * rather than being silently swallowed.</p>
     */
    private static boolean getIsAbstractValue(MetaData node) {
        // ADR-0039: @isAbstract is a declaration-layer marker — never inherited (even in
        // effective mode a concrete node extending an abstract base is itself concrete).
        // KEPT own-only.
        if (!node.hasMetaAttr(ATTR_NAME_IS_ABSTRACT, false)) {
            return false;
        }
        MetaAttribute attr = node.getMetaAttr(ATTR_NAME_IS_ABSTRACT, false);
        Object val = attr.getValue();
        return Boolean.TRUE.equals(val);
    }

    /**
     * Returns the {@code isArray} value from {@link MetaField} or
     * {@link MetaAttribute}. Returns {@code false} for all other MetaData types.
     *
     * <p>ADR-0039: in {@code effective} mode a {@link MetaField} resolves array-ness
     * through the {@code extends} super chain ({@link MetaField#isArrayType()}) so an
     * inherited {@code isArray:true} is inlined into the effective form; in own-mode
     * (round-trip of the authored form) it reads the raw native flag
     * ({@link MetaField#isArray()}) so inherited array-ness is NOT restated.</p>
     */
    private static boolean getNativeIsArray(MetaData node, boolean effective) {
        if (node instanceof MetaField) {
            MetaField<?> f = (MetaField<?>) node;
            return effective ? f.isArrayType() : f.isArray();
        }
        if (node instanceof MetaAttribute) {
            // MetaAttribute has no extends super chain in practice; own flag is effective.
            return ((MetaAttribute<?>) node).isArray();
        }
        return false;
    }

    // ---------------------------------------------------------------------------
    // Helpers — auto-generated name detection
    // ---------------------------------------------------------------------------

    /**
     * Returns {@code true} if the node's short name was synthesised by the parser.
     *
     * <p>Decided by the flag the parser sets at the moment it generates a name
     * ({@link MetaData#isAutoNamed()}), never by the shape of the name: an authored
     * name that merely looks generated (a validator authored as {@code required7})
     * is an authored name and must survive a canonical round trip. Only the
     * auto-naming types ({@link BaseMetaDataParser#isAutoNamingType}) can carry a
     * synthesised name; an empty name is the degenerate "no name" case.</p>
     */
    public static boolean isAutoGeneratedName(MetaData node) {
        if (!BaseMetaDataParser.isAutoNamingType(node.getType())) {
            return false;
        }
        String shortName = node.getShortName();
        if (shortName == null || shortName.isEmpty()) {
            return true;
        }
        return node.isAutoNamed();
    }

    // ---------------------------------------------------------------------------
    // Helpers — attribute value → JsonElement
    // ---------------------------------------------------------------------------

    /**
     * Converts a MetaAttribute's value to a JsonElement for inline emission.
     *
     * <p>Special handling:</p>
     * <ul>
     *   <li>A {@link com.metaobjects.attr.StringAttribute} with {@code isArray=true}
     *       serializes its single value as a one-element JSON array.</li>
     *   <li>A {@link com.metaobjects.attr.StringArrayAttribute} (whose value is a
     *       {@code List<String>}) serializes as a JSON array.</li>
     *   <li>OBJECT-datatype attrs (e.g. {@code attr.filter}, {@code attr.properties},
     *       {@code attr.intMap}, {@code attr.expression}) whose value is a
     *       {@link java.util.Map} serialize as a JSON object via {@code Gson.toJsonTree},
     *       recursively sorting all-scalar maps and preserving declaration order for
     *       maps carrying nested objects or arrays (matching TS/Python/C#/Rust).</li>
     *   <li>Boolean, int/long, double values map to their JSON primitive types.</li>
     *   <li>Everything else serializes as a JSON string.</li>
     * </ul>
     */
    @SuppressWarnings({"unchecked", "rawtypes"})
    public static JsonElement attrValueToJson(MetaAttribute attr) {
        Object value = attr.getValue();

        // OBJECT-datatype attr with a Map value: emit as a JSON object.
        // Guard: DataTypes.OBJECT ensures only attrs that explicitly declare object
        // semantics (FilterAttribute, IntMapAttribute, ExpressionAttribute,
        // PropertiesAttribute) take this path. Gson.toJsonTree handles nested
        // Maps/Lists/primitives/nulls natively.
        //
        // Cross-port value-shape heuristic (mirrors TS's sortAttrValue / C#'s
        // AttrObjectToJsonNode / Python's _sort_attr_value / Rust's sort_value):
        // recursively, any map whose values are all scalar sorts its keys
        // alphabetically; any map carrying at least one nested object/array value
        // preserves declaration order.
        if (attr.getDataType() == DataTypes.OBJECT && value instanceof Map) {
            return GSON.toJsonTree(sortAttrValue(value));
        }

        // Legacy fallback for custom DataTypes.CUSTOM attributes holding java.util.Properties:
        if (value instanceof java.util.Properties) {
            java.util.Properties props = (java.util.Properties) value;
            JsonObject obj = new JsonObject();
            java.util.TreeMap<String, String> sorted = new java.util.TreeMap<>();
            for (String name : props.stringPropertyNames()) {
                sorted.put(name, props.getProperty(name));
            }
            for (Map.Entry<String, String> e : sorted.entrySet()) {
                obj.addProperty(e.getKey(), e.getValue());
            }
            return obj;
        }

        // StringArrayAttribute: value is List<String>
        if (value instanceof List) {
            List<String> list = (List<String>) value;
            JsonArray arr = new JsonArray();
            for (String s : list) {
                arr.add(s);
            }
            return arr;
        }

        // StringAttribute (or any attr) with isArray=true: wrap single value in array.
        if (attr.isArray()) {
            JsonArray arr = new JsonArray();
            if (value != null) {
                arr.add(primitiveToJson(value));
            }
            return arr;
        }

        if (value == null) {
            return new JsonPrimitive(""); // emit empty string for missing values
        }

        return primitiveToJson(value);
    }

    /**
     * Recursively normalizes an object-shaped attribute value for canonical JSON:
     * any map whose values are all scalar sorts its keys alphabetically; any map
     * carrying at least one nested list or map preserves declaration order. Mirrors
     * TS {@code sortAttrValue}, Python {@code _sort_attr_value}, C# {@code AttrObjectToJsonNode},
     * and Rust {@code sort_value}.
     */
    private static Object sortAttrValue(Object value) {
        if (value instanceof List<?> list) {
            List<Object> out = new ArrayList<>(list.size());
            for (Object item : list) {
                out.add(sortAttrValue(item));
            }
            return out;
        }
        if (value instanceof Map<?, ?> map) {
            boolean allScalar = map.values().stream().allMatch(v ->
                v == null || v instanceof String || v instanceof Boolean || v instanceof Number);
            Map<String, Object> out = allScalar
                ? new java.util.TreeMap<>()
                : new java.util.LinkedHashMap<>();
            for (Map.Entry<?, ?> e : map.entrySet()) {
                out.put(String.valueOf(e.getKey()), sortAttrValue(e.getValue()));
            }
            return out;
        }
        return value;
    }

    /** An attribute's authored (pre-canonicalization) value: a string, or a list of strings. */
    @SuppressWarnings("rawtypes")
    private static JsonElement authoredAttrToJson(MetaAttribute attr) {
        Object authored = attr.getAuthoredValue();
        if (authored instanceof List) {
            JsonArray arr = new JsonArray();
            for (Object o : (List<?>) authored) arr.add(String.valueOf(o));
            return arr;
        }
        return new JsonPrimitive(String.valueOf(authored));
    }

    /** Converts a non-null primitive-ish value to a JsonPrimitive. */
    private static JsonElement primitiveToJson(Object value) {
        if (value instanceof Boolean) {
            return new JsonPrimitive((Boolean) value);
        }
        if (value instanceof Number) {
            return new JsonPrimitive((Number) value);
        }
        return new JsonPrimitive(value.toString());
    }

    // ---------------------------------------------------------------------------
    // Output formatting
    // ---------------------------------------------------------------------------

    /**
     * Renders the JsonElement to a canonical string:
     * 2-space indent, no HTML escaping, exactly one trailing newline.
     *
     * <p>Gson's pretty-printer uses 2-space indentation and produces output that
     * matches the TypeScript {@code JSON.stringify(sorted, null, 2)} format.</p>
     */
    private static String toCanonicalString(JsonElement element) {
        String raw = new GsonBuilder()
                .serializeNulls() // a null literal in an expression tree ({ value: null }) is content
                .setPrettyPrinting()
                .disableHtmlEscaping()
                .create()
                .toJson(element);
        // Ensure exactly one trailing newline.
        return raw.stripTrailing() + "\n";
    }
}
