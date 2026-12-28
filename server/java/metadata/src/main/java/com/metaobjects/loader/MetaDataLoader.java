/*
 * Copyright 2003 Doug Mealing LLC dba Meta Objects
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
package com.metaobjects.loader;

import com.metaobjects.MetaData;
import com.metaobjects.ErrorCode;
import com.metaobjects.MetaDataException;
import com.metaobjects.MetaDataNotFoundException;
import com.metaobjects.MetaRoot;
import com.metaobjects.loader.parser.json.CanonicalJsonParser;
import com.metaobjects.loader.parser.yaml.ParserYaml;
import com.metaobjects.registry.MetaDataRegistry;
import com.metaobjects.registry.MetaDataLoaderRegistry;
import com.metaobjects.registry.ServiceRegistryFactory;
import com.metaobjects.object.MetaObject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.metaobjects.loader.uri.URIHelper;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ForkJoinPool;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * MetaDataLoader serves as the foundation for loading and managing metadata definitions.
 *
 * <p>As of H3a Task 4, {@code MetaDataLoader} is a <strong>plain class</strong> — it is no
 * longer a {@link MetaData} node. Instead it <em>produces</em> and owns a {@link MetaRoot}
 * (the real tree-root node), accessible via {@link #getRoot()}. All loaded objects/fields
 * attach as children of that root. The loader retains source consumption, parse
 * orchestration, deferred super-resolution, the validation passes, freeze, registry
 * integration, and error/warning collection — but no longer carries node identity
 * (no children/parent/attrs of its own).</p>
 *
 * <p>MetaDataLoader operates exactly like Java's ClassLoader - it loads metadata definitions
 * once at startup and keeps them permanently in memory for the application lifetime. This is
 * <strong>NOT</strong> a typical data access pattern but rather a metadata definition system
 * analogous to the Java reflection system.</p>
 *
 * <strong>Loading vs Runtime Phases</strong>:
 * <pre>{@code
 * // LOADING PHASE - Happens once at startup
 * MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true), "manual", "myLoader");
 * loader.setSourceURIs(Arrays.asList(URIHelper.toURI("model:file:/path/to/metadata.json")));
 * loader.init(); // Loads ALL metadata into permanent memory structures (including URI sources)
 *
 * // RUNTIME PHASE - All operations are READ-ONLY
 * MetaObject userMeta = loader.getMetaObjectByName("User");  // O(1) lookup
 * MetaField field = userMeta.getMetaField("email");          // Cached access
 * }</pre>
 *
 * @author Doug Mealing
 * @version 6.0.0
 * @since 1.0
 * @see MetaRoot
 */
public class MetaDataLoader implements LoaderConfigurable {

    private static final Logger log = LoggerFactory.getLogger(MetaDataLoader.class);

    // Concurrent loading protection
    private static final ConcurrentHashMap<String, CompletableFuture<MetaDataLoader>> activeLoaders = new ConcurrentHashMap<>();

    public final static String TYPE_LOADER = "loader";
    public final static String SUBTYPE_MANUAL = "manual";

    /** Package separator — re-exported for parser convenience (mirrors {@link MetaData#PKG_SEPARATOR}). */
    public final static String PKG_SEPARATOR = MetaData.PKG_SEPARATOR;

    // TODO:  Allow for custom configurations for overloaded MetaDataLoaders
    private final LoaderOptions loaderOptions;

    // Loader identity (the loader is no longer a MetaData node, so it keeps its
    // own type/subType/name fields).
    private final String subType;
    private final String name;

    // Process-unique instance discriminator. Used ONLY to scope the activeLoaders
    // concurrency-protection key to THIS instance (#233): two loaders sharing
    // class/subType/name (e.g. two reactor modules with the same <loader> name)
    // must NOT share one init() future — the future loads into whichever instance
    // won the race, leaving the other's tree empty. Not part of identity / equals /
    // hashCode / toString.
    private static final java.util.concurrent.atomic.AtomicLong INSTANCE_SEQ =
            new java.util.concurrent.atomic.AtomicLong();
    private final long instanceId = INSTANCE_SEQ.incrementAndGet();

    // The tree-root node this loader produces and owns.
    private final MetaRoot root;

    // ClassLoader used for resolving metadata-referenced Java classes.
    private ClassLoader metaDataClassLoader = null;

    // v6.0.0: Unified registry
    private MetaDataRegistry typeRegistry = null;
    private MetaDataLoaderRegistry loaderRegistry = null;

    // Enhanced thread-safe loading state management (sole lifecycle authority;
    // the legacy isInitialized/isRegistered/isDestroyed booleans were removed
    // in H3a Task 4).
    private final LoadingState loadingState = new LoadingState();

    // URI-based source list (H3a Task 5: lifted from SimpleLoader).
    // If set before init(), sources are loaded automatically during init().
    private List<URI> sourceURIs = null;

    /** Reference sources (see {@link #setReferenceURIs}): loaded with the sources, generated by nobody here. */
    private List<URI> referenceURIs = null;

    /** The {@link MetaDataSource#getId() ids} of the reference sources; a node only they declare is a reference node. */
    private java.util.Set<String> referenceSourceIds = java.util.Set.of();

    /** Top-level node FQN to the ids of EVERY source that declared it (overlays included). */
    private final Map<String, java.util.Set<String>> topLevelDeclaredIn = new java.util.LinkedHashMap<>();

    // MetaObjects-shipped library packages this loader opts into (#332). If set before
    // init(), their sources are loaded FIRST, so an `extends` onto a library-shipped
    // abstract base resolves. Opt-in and empty by default: a library package registers
    // real top-level nodes, and a project that never references one must not find them
    // in its model.
    private List<String> libraries = null;

    // FR-023: the project's resolved metadata dependencies. Their snapshot artifacts load before
    // the project's own sources. Empty (nothing imported) by default.
    private com.metaobjects.config.DependencySet dependencies = com.metaobjects.config.DependencySet.EMPTY;

    // Validation-phase warnings accumulator.
    //
    // Mirrors the TS/C#/Python warning surfaces (a per-load list of human-readable
    // warning strings produced by {@link ValidationPhase}). Consumers — primarily
    // the conformance harness today — read this after {@link #load(List)} returns
    // (which is the call site that runs {@link ValidationPhase#run(MetaRoot)}).
    //
    // Cleared at the start of every {@link #load(List)} so a subsequent load on
    // the same loader does not accumulate prior-batch warnings. Errors continue
    // to be eager-thrown — warnings are non-fatal, errors are not.
    //
    // Package-private mutator ({@link #addWarning(String)}) keeps callers
    // restricted to the loader package (where {@link ValidationPhase} lives).
    private final List<String> warnings = new ArrayList<>();

    // Validation-phase errors accumulator.
    //
    // Mirrors {@link #warnings} but for ErrorCode-bearing validation errors that
    // a phase chose to RECORD rather than eager-throw. The Java loader continues
    // to be eager-throw on the first hard error in any phase, but phases may
    // opt to call {@link #addError(MetaDataException)} when they have collected
    // multiple extractable errors in a single pass — see the conformance contract
    // (spec/conformance-tests.md): the sorted set of error codes from a load
    // attempt MUST equal the expected set, so multi-error fixtures need every
    // collected error visible to the harness.
    //
    // Cleared at the start of every {@link #load(List)} so a subsequent load on
    // the same loader does not see stale errors. The conformance harness reads
    // this list AFTER catching the load's (final) thrown MetaDataException and
    // merges the two into a single per-fixture error set.
    private final List<MetaDataException> errors = new ArrayList<>();
    private final List<MetaDataException> deferredAttrErrors = new ArrayList<>();

    // FR5c — envelope-shaped warnings accumulator (cross-port parallel channel).
    //
    // Distinct from the {@link #warnings} legacy-string channel: envelope
    // warnings already carry their own {@code WARN_*} code + {@link
    // com.metaobjects.source.ErrorSource} provenance and are produced by
    // FR5c-onward sites (the canonical first emitter is the duplicate-
    // declaration site in {@code CanonicalJsonParser}). The conformance harness
    // today reads warnings as a flat string list via {@link #getWarnings()};
    // FR5c parser sites also push the {@link com.metaobjects.source.LoaderWarning#message()}
    // string into the legacy channel so the harness sees both forms without
    // needing a new contract.
    //
    // Cleared at the start of every {@link #load(List)} so a subsequent load on
    // the same loader does not see stale warnings. Mirrors the TS
    // {@code envelopeWarnings: LoaderWarning[]} channel on {@code ParseResult}.
    private final List<com.metaobjects.source.LoaderWarning> envelopeWarnings = new ArrayList<>();

    /**
     * Deferred-extends queue. The parser cannot always resolve a node's
     * {@code extends} ref at parse time (e.g. cross-file forward references).
     * It queues unresolved cases here; {@link #resolvePendingExtends()} runs
     * after all sources in a batch are parsed and either binds them or throws
     * {@code ERR_UNRESOLVED_SUPER}.
     */
    private final List<PendingExtends> pendingExtends = new ArrayList<>();

    /** One row in the deferred-extends queue. */
    public static final class PendingExtends {
        public final MetaData child;
        public final String typeName;
        public final String superName;
        public final String packageName;
        public final String filename;
        public PendingExtends(MetaData child, String typeName, String superName,
                              String packageName, String filename) {
            this.child = child;
            this.typeName = typeName;
            this.superName = superName;
            this.packageName = packageName;
            this.filename = filename;
        }
    }

    /** Queue an unresolved {@code extends} for post-load resolution. */
    public void addPendingExtends(PendingExtends pending) {
        if (pending != null) pendingExtends.add(pending);
    }

    /**
     * ADR-0055 — deferred-overlay queue. The parser no longer resolves an
     * {@code overlay: true} declaration against the accumulating root the instant
     * it meets it; it queues the declaration here and
     * {@link #applyPendingOverlays()} applies the whole queue once every source has
     * been parsed and BEFORE {@link #resolvePendingExtends()}. Exactly the shape
     * {@code extends} has always used, and for the same reason: the target may be
     * declared in a source parsed later, or later in this same document.
     *
     * <p>Order is encounter order, which — because sources are parsed sequentially
     * and the walk is pre-order — already IS "source order, then declaration order
     * within a source" (G2). No sort is needed; stability is by construction.</p>
     */
    private final List<CanonicalJsonParser.PendingOverlay> pendingOverlays = new ArrayList<>();

    /**
     * ADR-0055 — true while {@link #load(List)} is parsing a batch, so the parser
     * leaves its queue for the loader to drain instead of draining per document.
     */
    private boolean deferringOverlays = false;

    /** Queue an {@code overlay: true} declaration for post-parse application. */
    public void addPendingOverlay(CanonicalJsonParser.PendingOverlay pending) {
        if (pending != null) pendingOverlays.add(pending);
    }

    /**
     * ADR-0055 — whether this loader is mid-batch and owns the overlay drain.
     * A parser invoked outside {@link #load(List)} drains its own queue at the end
     * of its document (see {@code CanonicalJsonParser.buildTree}).
     */
    public boolean isDeferringOverlays() {
        return deferringOverlays;
    }

    /**
     * ADR-0055 — apply every queued {@code overlay: true} declaration against the
     * complete tree.
     *
     * <p>By the time this runs, all plain declarations from all sources are in the
     * tree (G1), so a base/overlay relation no longer depends on file order (G4).
     * It runs BEFORE super resolution so a node an overlay contributes is visible
     * to every {@code extends} (G5) — the ordering the #160 partition was reaching
     * for, now guaranteed rather than approximated.</p>
     *
     * <p>Each element is applied independently: a failure is RECORDED and the
     * element skipped, so one bad overlay no longer takes its whole source down
     * with it. The eager throw abandoned the entire document, losing every sibling
     * declaration and cascading into {@code ERR_UNRESOLVED_SUPER}.</p>
     */
    public void applyPendingOverlays() {
        if (pendingOverlays.isEmpty()) return;
        // Copy-and-clear: an overlay nested inside an APPLIED unit resolves in
        // place rather than re-queueing, so the queue cannot grow here — but
        // draining a snapshot keeps that guarantee from being load-bearing.
        List<CanonicalJsonParser.PendingOverlay> queue = new ArrayList<>(pendingOverlays);
        pendingOverlays.clear();
        for (CanonicalJsonParser.PendingOverlay pending : queue) {
            try {
                pending.apply();
            } catch (MetaDataException e) {
                addError(e);
            }
        }
    }

    /**
     * Resolve queued cross-file/forward {@code extends} refs. Mirrors the
     * TS/C# behaviour: defer the lookup until every source has populated the
     * tree, then bind. Anything still unresolved throws ERR_UNRESOLVED_SUPER.
     *
     * <p><b>TODO: cycle detection.</b> Single-pass resolve matches TS reference
     * behavior (parity, not regression), but a cycle (a → b → a) would land
     * silently and only surface at usage time. Add a one-pass cycle check at
     * queue drain when this becomes a real-world hazard.</p>
     */
    /**
     * Drain the deferred-extends queue. Public for harnesses that drive the
     * parse pipeline manually (e.g. the YAML conformance runner, which calls
     * desugar → buildTree → THIS → ValidationPhase to collect per-stage
     * diagnostics) — the normal {@link #load} path calls it automatically.
     * FR-024: validation passes (e.g. identity @fields-through-inheritance)
     * depend on extends being resolved first, so any manual pipeline MUST
     * drain before validating.
     */
    public void drainPendingExtends() {
        resolvePendingExtends();
    }

    private void resolvePendingExtends() {
        if (pendingExtends.isEmpty()) return;
        // #188 — deferred super-resolution must be ORDER-INDEPENDENT. The former
        // single pre-order pass resolved each queued node's `extends` in physical-
        // declaration (= load) order, so a dotted `extends: Owner.member` ref to an
        // INHERITED member (Owner gets `member` via its OWN `extends`) only
        // succeeded when Owner's own chain happened to be wired first — green under
        // one directory-scan order, ERR_UNRESOLVED_SUPER under another (Node vs Bun
        // readdir). Instead resolve ON DEMAND with memoization + cycle detection
        // (topological): before a dotted ref reads the owner's EFFECTIVE children,
        // resolve the owner node's whole chain first. The result is a pure function
        // of the source SET, independent of enumeration order. Mirrors the TS
        // reference (super-resolve.ts, #188).
        //
        // Identity-keyed maps/sets: MetaData nodes are compared by reference here
        // (a queued entry's `child` is the SAME tree-node instance that
        // resolveOwnerObject / getChildOfType returns), never by value-equality.
        java.util.IdentityHashMap<MetaData, PendingExtends> byChild =
            new java.util.IdentityHashMap<>();
        for (PendingExtends p : pendingExtends) {
            byChild.put(p.child, p);
        }
        java.util.Set<MetaData> inProgress =
            java.util.Collections.newSetFromMap(new java.util.IdentityHashMap<>());
        java.util.Set<MetaData> resolved =
            java.util.Collections.newSetFromMap(new java.util.IdentityHashMap<>());
        for (PendingExtends p : pendingExtends) {
            resolvePendingNode(p, byChild, inProgress, resolved);
        }
        pendingExtends.clear();
    }

    /**
     * Resolve ONE deferred {@code extends} entry, ON DEMAND and memoized (#188).
     *
     * <p>For a dotted child-targeting ref, the OWNER object's own {@code extends}
     * chain is resolved FIRST (recursively, memoized) so the owner's EFFECTIVE
     * children include inherited members before {@link #resolveChildTargetingRef}
     * reads them — regardless of the order the sources were enumerated. After the
     * node itself is wired, the resolved TARGET's own chain is resolved too, so a
     * later effective-children read on this node sees the full multi-level
     * inherited set (e.g. {@code Base extends AbstractRoot}). Memoization means no
     * node is resolved twice; the {@code inProgress} set breaks a genuine super
     * cycle (the node is left for its originating frame, which reports the failure
     * as {@code ERR_UNRESOLVED_SUPER}).</p>
     *
     * <p>The Tier-1 contract is unchanged: an unresolved ref throws
     * {@code ERR_UNRESOLVED_SUPER} and a type/subtype-mismatched dotted target
     * throws {@code ERR_EXTENDS_TARGET_MISMATCH}, both via the existing helpers.</p>
     */
    private void resolvePendingNode(PendingExtends p,
                                    java.util.IdentityHashMap<MetaData, PendingExtends> byChild,
                                    java.util.Set<MetaData> inProgress,
                                    java.util.Set<MetaData> resolved) {
        if (resolved.contains(p.child)) return;   // already wired (memoized)
        if (inProgress.contains(p.child)) return; // cycle — leave to the outer frame
        inProgress.add(p.child);

        MetaData superData;
        // FR-024 (ADR-0029): dotted child-targeting ref `<ownerRef>.<childName>` —
        // the final ::-segment containing '.' is unambiguous (names cannot contain
        // '.'). Resolve the OWNER object with the existing strategies, then select
        // the child among the owner's EFFECTIVE children (includeParentData) by
        // name + the REFERRER'S type (type-scoped: a field ref resolves fields,
        // an identity ref identities). Dotted refs never fall through to the bare
        // top-level lookup; the multi-dot form (X.y.z) is reserved → unresolved.
        // A resolved dotted target whose type/subtype differs from the referrer's
        // is ERR_EXTENDS_TARGET_MISMATCH (dotted-only — top-level extends behavior
        // is unchanged). Mirrors the TS reference (super-resolve.ts) and C#
        // SuperResolve.cs. The parser's getSuperMetaData never resolves dotted refs
        // (no top-level node has a dotted name), so every dotted ref arrives here
        // via the pending queue — single resolution site.
        if (overDrops(p)) {
            throw new com.metaobjects.MetaDataException(
                "the extends ref [" + p.superName + "] on [" + p.child.getShortName()
                    + "] climbs above the root package — each '..::' drops one segment of the declaring package"
                    + " in file [" + p.filename + "]",
                com.metaobjects.ErrorCode.ERR_BAD_ATTR_VALUE,
                com.metaobjects.source.ResolvedSource.from(
                    p.child.getSource(), p.child.getShortName(), p.superName));
        }
        if (isChildTargetingRef(p.superName)) {
            // #188: wire the owner's OWN chain first so its effective children
            // include inherited members before resolveChildTargetingRef reads them.
            MetaData owner = resolveOwnerObject(p);
            if (owner != null) {
                PendingExtends ownerPending = byChild.get(owner);
                if (ownerPending != null) {
                    resolvePendingNode(ownerPending, byChild, inProgress, resolved);
                }
            }
            superData = resolveChildTargetingRef(p, owner);
        } else {
            superData = resolveTopLevelSuper(p);
        }
        if (superData == null) {
            throwUnresolvedSuper(p);
        }

        p.child.setSuperData(superData);
        inProgress.remove(p.child);
        resolved.add(p.child);

        // #188: resolve the TARGET's own chain too (multi-level inheritance),
        // memoized — so a subsequent effective read on this node sees every
        // inherited member. No-op when the target had no deferred extends.
        PendingExtends targetPending = byChild.get(superData);
        if (targetPending != null) {
            resolvePendingNode(targetPending, byChild, inProgress, resolved);
        }
    }

    /**
     * Resolve a non-dotted top-level {@code extends} ref: try the package-prepended
     * name first, then the raw/FQN name. Returns {@code null} when neither resolves
     * (the caller throws {@code ERR_UNRESOLVED_SUPER}). Extracted verbatim from the
     * former inline {@link #resolvePendingExtends} loop body.
     */
    /** ADR-0059 R2: a {@code ..::} dropping more package segments than the declaring node has. */
    private boolean overDrops(PendingExtends p) {
        try {
            References.ownerCandidateKeys(References.splitChildTail(p.superName).owner(),
                References.extendsPackageOf(p.child));
            return false;
        } catch (References.OverDropException e) {
            return true;
        }
    }

    private MetaData resolveTopLevelSuper(PendingExtends p) {
        // ADR-0059 R2/R3 — the same candidate keys every reference uses, matched EXACTLY against
        // top-level nodes of the referrer's type; a bare ref never binds another package.
        String pkg = References.extendsPackageOf(p.child);
        MetaData found = References.resolveOwner(root, p.superName, pkg, p.typeName).node();
        // ADR-0075: a group extending a top-level non-group (e.g. an entity or field) binds so
        // GroupsValidation reports ERR_GROUP_EXTENDS_NOT_GROUP identically to TS/C#/Python/Rust.
        if (found == null && com.metaobjects.screens.MetaGroup.TYPE_GROUP.equals(p.typeName)) {
            found = References.resolveOwner(root, p.superName, pkg, null).node();
        }
        return found;
    }

    /**
     * FR5d — emit format=resolved with referrer + target. The referrer's
     * parse-time source supplies files + jsonPath (the location of the
     * broken {@code extends:} on disk); referrer = the declaring node's bare
     * (short) name to match the TS/C#/Python reference (TS's MetaData
     * .fqn() does not propagate the root {@code package:} to root-level
     * objects); target = the unresolved supertype ref. Mirrors TS
     * {@code resolveDeferredSupers} in server/typescript/packages/metadata/
     * src/loader/meta-data-loader.ts.
     */
    private void throwUnresolvedSuper(PendingExtends p) {
        com.metaobjects.source.ErrorSource envelope =
            com.metaobjects.source.ResolvedSource.from(
                p.child.getSource(), p.child.getShortName(), p.superName);
        throw new com.metaobjects.MetaDataException(
            "Invalid MetaData [" + p.typeName + "][" + p.child.getShortName()
                + "], the SuperClass [" + p.superName + "] does not exist (deferred resolution)"
                + " in file [" + p.filename + "]"
                + ValidationPhase.didYouMeanExtendsHint(root, p.superName),
            com.metaobjects.ErrorCode.ERR_UNRESOLVED_SUPER,
            envelope);
    }

    /**
     * FR-024 (ADR-0029): true when a ref's final {@code ::}-segment contains a
     * {@code .} — i.e. the ref targets a child nested inside an object
     * ({@code Customer.id}, {@code acme::sales::Customer.id}). Names cannot
     * contain {@code .}, so the form is unambiguous.
     */
    private static boolean isChildTargetingRef(String ref) {
        int lastSep = ref.lastIndexOf(PKG_SEPARATOR);
        String lastSegment = lastSep < 0 ? ref : ref.substring(lastSep + PKG_SEPARATOR.length());
        return lastSegment.indexOf('.') >= 0;
    }

    /**
     * FR-024 (ADR-0029): resolve just the OWNER object of a dotted child-targeting
     * ref — the {@code <ownerRef>} before the first {@code .} of the final
     * {@code ::}-segment. Uses the same pkg-prepend → referrer-ancestry-package →
     * FQN strategies as {@link #resolveChildTargetingRef}; returns {@code null}
     * when the owner object is not found (or the ref is not a well-formed dotted
     * ref). Extracted so #188's order-independent resolver can wire the owner's
     * OWN {@code extends} chain before the effective-children read.
     */
    private MetaData resolveOwnerObject(PendingExtends p) {
        int lastSep = p.superName.lastIndexOf(PKG_SEPARATOR);
        int segStart = lastSep < 0 ? 0 : lastSep + PKG_SEPARATOR.length();
        String lastSegment = p.superName.substring(segStart);
        String[] parts = lastSegment.split("\\.", -1);
        if (parts.length < 2) {
            return null;
        }
        for (String part : parts) {
            if (part.isEmpty()) {
                return null; // degenerate (empty segment)
            }
        }
        String ownerRef = p.superName.substring(0, segStart) + parts[0];
        // ADR-0059 R2/R3 — the owner resolves by the one resolver, in the declaring node's
        // package (a nested referrer takes its enclosing top-level node's). An object owner
        // first, as before; failing that, a top-level node of any type (ADR-0029: the package
        // qualifies the root-level node, whatever its type — a `System.child` extends), as the
        // TS and C# resolvers do.
        String pkg = References.extendsPackageOf(p.child);
        MetaData owner = References.resolveOwner(root, ownerRef, pkg,
            com.metaobjects.object.MetaObject.TYPE_OBJECT).node();
        return owner != null ? owner : References.resolveOwner(root, ownerRef, pkg, null).node();
    }

    /**
     * FR-024 (ADR-0029): resolve a dotted child-targeting {@code extends} ref.
     * Splits {@code <rootRef>.<child>...<child>} (any depth), then selects the
     * owner's EFFECTIVE child (includeParentData) by name + the referrer's type.
     * The owner object is supplied by the caller ({@link #resolvePendingNode},
     * which resolves it first to wire its own {@code extends} chain per #188) —
     * resolved once, not re-resolved here. A resolved target whose type/subtype
     * differs from the referrer's throws {@code ERR_EXTENDS_TARGET_MISMATCH}
     * (dotted-only check).
     */
    private MetaData resolveChildTargetingRef(PendingExtends p, MetaData owner) {
        // Addressing model (ADR-0029): the package qualifies the ROOT-level node
        // only; each subsequent segment traverses CHILD NAMES to any depth
        // (object → field → view: "Customer.priceCents.display"). INTERMEDIATE
        // segments select by UNIQUE name among the current node's effective
        // children (a cross-type name collision is ambiguous → unresolved); the
        // FINAL segment is type-scoped to the referrer. Mirrors the TS reference.
        int lastSep = p.superName.lastIndexOf(PKG_SEPARATOR);
        int segStart = lastSep < 0 ? 0 : lastSep + PKG_SEPARATOR.length();
        String lastSegment = p.superName.substring(segStart);
        String[] parts = lastSegment.split("\\.", -1);
        if (parts.length < 2) {
            return null;
        }
        for (String part : parts) {
            if (part.isEmpty()) {
                return null; // degenerate (empty segment)
            }
        }
        if (owner == null) {
            return null;
        }

        // Traverse INTERMEDIATE segments by unique child name (effective view);
        // a missing name or a cross-type collision (e.g. a field AND an identity
        // both named "id") is unresolved.
        MetaData current = owner;
        for (int i = 1; i < parts.length - 1; i++) {
            String seg = parts[i];
            MetaData match = null;
            for (MetaData c : current.getChildren(MetaData.class, true)) {
                if (seg.equals(c.getName())) {
                    if (match != null) {
                        return null; // ambiguous intermediate
                    }
                    match = c;
                }
            }
            if (match == null) {
                return null;
            }
            current = match;
        }

        MetaData target;
        try {
            // FINAL segment: type-scoped + EFFECTIVE (includeParentData) — a field
            // ref selects among fields (own + inherited), an identity ref among
            // identities, a view ref among views. Nested child names are BARE
            // (the FR-024 addressing model: a package qualifies root-level
            // metadata only).
            target = current.getChildOfType(p.child.getType(), parts[parts.length - 1]);
        } catch (com.metaobjects.MetaDataNotFoundException notFound) {
            return null;
        }

        // #310 — type must match exactly; subtype must match too, with ONE exception on
        // identities. ADR-0040 encodes uniqueness in the TYPE, so primary and secondary are
        // both UNIQUE KEYS and differ only in which one the entity nominated as its main
        // handle. Borrowing a key borrows uniqueness, not that nomination — so a read model
        // may key off a business key the entity models as identity.secondary while never
        // surfacing its surrogate identity.primary. identity.reference stays out: a foreign
        // key is not unique, so it can never back a borrowed key.
        boolean compatible = target.getType().equals(p.child.getType())
                && (target.getSubType().equals(p.child.getSubType())
                    || (com.metaobjects.identity.MetaIdentity.TYPE_IDENTITY.equals(p.child.getType())
                        && com.metaobjects.identity.MetaIdentity.isUniqueKeySubType(p.child.getSubType())
                        && com.metaobjects.identity.MetaIdentity.isUniqueKeySubType(target.getSubType())));
        if (!compatible) {
            com.metaobjects.source.ErrorSource envelope =
                com.metaobjects.source.ResolvedSource.from(
                    p.child.getSource(), p.child.getShortName(), p.superName);
            throw new com.metaobjects.MetaDataException(
                "Invalid MetaData [" + p.typeName + "][" + p.child.getShortName()
                    + "], the dotted extends target [" + p.superName + "] is ["
                    + target.getType() + "." + target.getSubType() + "] but the extending node is ["
                    + p.child.getType() + "." + p.child.getSubType()
                    + "] — a dotted extends must target a node of the same type and subtype"
                    + " — the one exception is an identity, which may extend any UNIQUE key"
                    + " (identity.primary or identity.secondary)"
                    + " in file [" + p.filename + "]",
                com.metaobjects.ErrorCode.ERR_EXTENDS_TARGET_MISMATCH,
                envelope);
        }
        return target;
    }

    /**
     * Convenience constructor accepting only a name.
     * Uses {@link LoaderOptions} defaults (no-register, non-verbose, strict) and
     * {@link #SUBTYPE_MANUAL} as the subType.
     *
     * <p>This constructor satisfies the {@code Constructor(String)} reflection contract
     * required by {@code AbstractMetaDataMojo.getConfiguredLoader()} when
     * {@code MetaDataLoader} is specified as the loader classname in a Maven plugin
     * configuration.</p>
     *
     * @param name the loader name
     */
    public MetaDataLoader(String name) {
        this(LoaderOptions.create(false, false, true), SUBTYPE_MANUAL, name);
    }

    /**
     * Constructs a new MetaDataLoader
     * @param subtype The subType for the metadata loader
     */
    public MetaDataLoader(LoaderOptions loaderOptions, String subtype ) {
        this( loaderOptions, subtype, TYPE_LOADER + "-" + System.currentTimeMillis());
    }

    /**
     * Constructs a new MetaDataLoader
     * @param subtype The subtype of the metadata loader
     * @param name The name of the metadata loader
     */
    public MetaDataLoader(LoaderOptions loaderOptions, String subtype, String name ) {
        this.loaderOptions = loaderOptions;
        this.subType = subtype;
        this.name = name;
        // Produce the tree-root node. The root's name must satisfy the metadata
        // identifier pattern, so loader-name hyphens are normalized to underscores.
        // When the loader name is empty we fall back to a sentinel and mark the
        // root as synthesized so the canonical serializer does not leak it as a
        // top-level `package`.
        boolean synthesized = (name == null || name.isEmpty());
        this.root = new MetaRoot( sanitizeRootName( name ) );
        this.root.setLoader( this );
        if (synthesized) {
            this.root.markSynthesizedName();
        }
    }

    /** Normalize a loader name into a metadata-identifier-safe root name. */
    private static String sanitizeRootName(String loaderName) {
        if (loaderName == null || loaderName.isEmpty()) return "root";
        return loaderName.replace('-', '_');
    }

    /**
     * Manually construct a MetaDataLoader.  Usually used for unit testing.
     * @param name The name of the Manually create MetaDataLoader
     * @return The created MetaDataLoader
     */
    public static MetaDataLoader createManual( boolean shouldRegister, String name ) {
        return new MetaDataLoader(
                LoaderOptions.create( false, false, false),
                        SUBTYPE_MANUAL, name );
    }

    ///////////////////////////////////////////////////////////////////////
    // Unified static factories (cross-language consistent — see TS / C# / Python)

    /**
     * Build a {@link DirectorySource} for the given path and load all files
     * in deterministic order. Convenience for the 99% case.
     *
     * @param name      the loader name
     * @param directory the directory containing metadata files
     * @return a fully-initialized loader with all directory files loaded
     */
    public static MetaDataLoader fromDirectory(String name, Path directory) {
        return fromDirectory(name, directory, new DirectorySource.Options());
    }

    /**
     * Build a {@link DirectorySource} for the given path with the supplied
     * options and load all matching files.
     *
     * @param name      the loader name
     * @param directory the directory containing metadata files
     * @param opts      expansion options (exclude list, recursion)
     * @return a fully-initialized loader with all directory files loaded
     */
    public static MetaDataLoader fromDirectory(String name, Path directory, DirectorySource.Options opts) {
        return fromDirectory(name, directory, opts, null);
    }

    /**
     * {@link #fromDirectory(String, Path, DirectorySource.Options)} plus an opt-in list of
     * MetaObjects-shipped library packages, loaded BEFORE the directory's own files so that
     * an {@code extends} onto a library base resolves (#332).
     *
     * <p>Mirrors the TypeScript {@code fromDirectory(dir, { libraries })} and the Python
     * loader's {@code libraries=} keyword — same names, same semantics, same order.</p>
     *
     * @param name      the loader name
     * @param directory the directory containing metadata files
     * @param opts      expansion options (exclude list, recursion)
     * @param libraries library package names (e.g. {@code ["ai"]}); null or empty loads none
     * @return a fully-initialized loader with the libraries and all directory files loaded
     */
    public static MetaDataLoader fromDirectory(String name, Path directory,
                                               DirectorySource.Options opts, List<String> libraries) {
        return fromDirectory(name, directory, opts, libraries, List.of());
    }

    /**
     * {@link #fromDirectory(String, Path, DirectorySource.Options, List)} with a project's own
     * vocabulary: {@code providers} are composed after the metamodel set (see
     * {@link LoaderOptions#setProviders}). Empty is byte-identical to the overload without it.
     *
     * @param providers extra {@link com.metaobjects.registry.MetaDataTypeProvider}s; null or empty adds none
     */
    public static MetaDataLoader fromDirectory(String name, Path directory,
                                               DirectorySource.Options opts, List<String> libraries,
                                               List<com.metaobjects.registry.MetaDataTypeProvider> providers) {
        MetaDataLoader loader = new MetaDataLoader(
            LoaderOptions.create(false, false, false).setProviders(providers), SUBTYPE_MANUAL, name);
        try {
            loader.init();
            List<MetaDataSource> sources = new ArrayList<>(
                com.metaobjects.library.LibrarySources.librarySources(libraries));
            sources.addAll(new DirectorySource(directory, opts).expandToList());
            loader.load(sources);
            loader.register();
            // ADR-0058: the same naming discovery fromUris does, walking up from the directory.
            loader.getRoot().setPhysicalNaming(
                discoverNamingOrWarn(name, List.of(directory.toAbsolutePath().toUri())));
            // ADR-0019 Amendment 2: the wire setting from the same file, else the native default.
            loader.getRoot().setWireFormat(com.metaobjects.config.SourceResolver
                .discoverWireFormat(List.of(directory.toAbsolutePath().toUri()))
                .orElse(com.metaobjects.config.WireFormat.DEFAULT));
            loader.getRoot().setEnumDefaults(com.metaobjects.config.SourceResolver
                .discoverEnumDefaults(List.of(directory.toAbsolutePath().toUri()))
                .orElse(com.metaobjects.config.EnumDefaults.DEFAULT));
            loader.getRoot().setApiSettings(com.metaobjects.config.SourceResolver
                .discoverApiSettings(List.of(directory.toAbsolutePath().toUri()))
                .orElse(com.metaobjects.config.ApiSettings.DEFAULT));
            loader.getRoot().setTenancySet(com.metaobjects.config.SourceResolver
                .discoverTenancySet(List.of(directory.toAbsolutePath().toUri())));
            loader.getRoot().setRulesSettings(com.metaobjects.config.SourceResolver
                .discoverRulesSettings(List.of(directory.toAbsolutePath().toUri()))
                .orElse(com.metaobjects.config.RulesSettings.DEFAULT));
            loader.getRoot().setMigrateSettings(com.metaobjects.config.SourceResolver
                .discoverMigrateSettings(List.of(directory.toAbsolutePath().toUri()))
                .orElse(com.metaobjects.config.MigrateSettings.DEFAULT));
            loader.getRoot().setTimersSettings(com.metaobjects.config.SourceResolver
                .discoverTimersSettings(List.of(directory.toAbsolutePath().toUri()))
                .orElse(com.metaobjects.config.TimersSettings.DEFAULT));
        } catch (MetaDataLoadingException e) {
            throw e;
        } catch (Exception e) {
            throw new MetaDataLoadingException(
                "Failed to load from directory " + directory, name,
                loader.getLoadingState().getCurrentPhase(), 0, e);
        }
        return loader;
    }

    /**
     * Build {@link UriSource}s and load them. The cross-language URI-based
     * factory — every port (TS/Java/C#/Python) exposes the same shape.
     *
     * <p>Uses {@link #createManual(boolean, String)} defaults
     * ({@code shouldRegister=false, verbose=false, strict=false}). Callers that
     * need a different {@link LoaderOptions} (e.g. {@code strict=true}) should
     * use {@link #fromUris(String, List, LoaderOptions)}.</p>
     *
     * @param name the loader name
     * @param uris model URIs to load
     * @return a fully-initialized loader with all URIs loaded
     */
    public static MetaDataLoader fromUris(String name, List<URI> uris) {
        return fromUris(name, uris, null);
    }

    /**
     * Build {@link UriSource}s and load them with the supplied options.
     *
     * <p>Preserves the caller's {@link LoaderOptions} (notably {@code strict},
     * which {@link #createManual(boolean, String)} defaults to {@code false}).
     * Pass {@code null} to use the {@code createManual} defaults.</p>
     *
     * @param name the loader name
     * @param uris model URIs to load
     * @param opts loader options (may be {@code null} for defaults)
     * @return a fully-initialized loader with all URIs loaded
     */
    public static MetaDataLoader fromUris(String name, List<URI> uris, LoaderOptions opts) {
        return fromUris(name, uris, opts, null);
    }

    /**
     * The naming of the {@code .metaobjects/config.json} found above {@code locations}, else ONE
     * WARN and the default (ADR-0058). Shared by {@code fromUris} and {@code fromDirectory}.
     */
    private static com.metaobjects.database.PhysicalNaming discoverNamingOrWarn(String name, List<URI> locations) {
        return com.metaobjects.config.SourceResolver.discoverPhysicalNaming(locations).orElseGet(() -> {
            log.warn("No .metaobjects/config.json found above the metadata sources of loader '{}': "
                + "using the default physical naming (columns snake_case, tables snake_case). "
                + "If your database columns are named like the fields, set "
                + "\"naming\": { \"columns\": \"literal\" } in the project's .metaobjects/config.json "
                + "and, for a classpath runtime, point the Spring property "
                + "metaobjects.physical-naming-config at it.", name);
            return com.metaobjects.database.PhysicalNaming.DEFAULT;
        });
    }

    /**
     * Like {@link #fromUris(String, List, LoaderOptions)}, with the project's physical-naming
     * rules supplied by the caller (ADR-0058).
     *
     * <p>When {@code physicalNaming} is non-null it is set on the loaded root and nothing is
     * discovered. When it is {@code null} the loader reads the {@code naming} block of the
     * {@code .metaobjects/config.json} it finds by walking up from the first {@code file:} URI
     * (the walk the Maven plugin does), and logs ONE WARN when it finds none and falls back to
     * the {@code snake_case} default. An explicit {@code root.setPhysicalNaming(...)} made by
     * the caller after this returns always wins.</p>
     */
    public static MetaDataLoader fromUris(String name, List<URI> uris, LoaderOptions opts,
                                          com.metaobjects.database.PhysicalNaming physicalNaming) {
        return fromUris(name, uris, opts, physicalNaming, com.metaobjects.config.DependencySet.EMPTY);
    }

    /**
     * Like {@link #fromUris(String, List, LoaderOptions, com.metaobjects.database.PhysicalNaming)}, for a
     * project that imports a shared model (FR-023): the {@code dependencies}' snapshot artifacts load
     * FIRST, ahead of {@code uris}, in the same batch the build-time path uses; the set is attached to the
     * root, and a new top-level node declared into a package a dependency owns is refused
     * ({@code ERR_DEPENDENCY_PACKAGE_NOT_OWNED}) after the loader's own errors.
     */
    public static MetaDataLoader fromUris(String name, List<URI> uris, LoaderOptions opts,
                                          com.metaobjects.database.PhysicalNaming physicalNaming,
                                          com.metaobjects.config.DependencySet dependencies) {
        MetaDataLoader loader = (opts == null)
            ? createManual(false, name)
            : new MetaDataLoader(opts, SUBTYPE_MANUAL, name);
        try {
            loader.init();
            // Not setDependencies(): that is read by init(), which has already run. The snapshot
            // sources join this batch instead, and the root carries the set for codegen and runtime.
            loader.getRoot().setDependencySet(dependencies);
            List<MetaDataSource> sources = new ArrayList<>(dependencies.sources());
            for (URI uri : uris) sources.add(new UriSource(uri));
            loader.load(sources);
            // After the loader's own errors, never before: a strict load records them rather than throwing.
            if (loader.getErrors().isEmpty()) dependencies.refuseUnownedPackages(loader.getRoot());
            loader.register();
            com.metaobjects.database.PhysicalNaming naming = physicalNaming != null
                ? physicalNaming : discoverNamingOrWarn(name, uris);
            loader.getRoot().setPhysicalNaming(naming);
            // ADR-0019 Amendment 2: the wire setting from the same file, else the native default.
            loader.getRoot().setWireFormat(com.metaobjects.config.SourceResolver
                .discoverWireFormat(uris).orElse(com.metaobjects.config.WireFormat.DEFAULT));
            loader.getRoot().setEnumDefaults(com.metaobjects.config.SourceResolver
                .discoverEnumDefaults(uris).orElse(com.metaobjects.config.EnumDefaults.DEFAULT));
            loader.getRoot().setApiSettings(com.metaobjects.config.SourceResolver
                .discoverApiSettings(uris).orElse(com.metaobjects.config.ApiSettings.DEFAULT));
            loader.getRoot().setTenancySet(com.metaobjects.config.SourceResolver.discoverTenancySet(uris));
            loader.getRoot().setRulesSettings(com.metaobjects.config.SourceResolver
                .discoverRulesSettings(uris).orElse(com.metaobjects.config.RulesSettings.DEFAULT));
            loader.getRoot().setMigrateSettings(com.metaobjects.config.SourceResolver
                .discoverMigrateSettings(uris).orElse(com.metaobjects.config.MigrateSettings.DEFAULT));
            loader.getRoot().setTimersSettings(com.metaobjects.config.SourceResolver
                .discoverTimersSettings(uris).orElse(com.metaobjects.config.TimersSettings.DEFAULT));
        } catch (MetaDataLoadingException e) {
            throw e;
        } catch (MetaDataException e) {
            // The ownership refusal keeps its own coded error, as it does on the build-time path.
            if (e.getCode().filter(ErrorCode.ERR_DEPENDENCY_PACKAGE_NOT_OWNED::equals).isPresent()) throw e;
            throw new MetaDataLoadingException(
                "Failed to load from URIs", name,
                loader.getLoadingState().getCurrentPhase(), 0, e);
        } catch (Exception e) {
            throw new MetaDataLoadingException(
                "Failed to load from URIs", name,
                loader.getLoadingState().getCurrentPhase(), 0, e);
        }
        return loader;
    }

    /**
     * Load a list of classpath resource paths. Each path is wrapped as a
     * {@code model:resource:<path>} URI and routed through {@link #fromUris(String, List)}.
     *
     * @param name      the loader name
     * @param resources classpath resource paths (no {@code model:} prefix needed)
     * @return a fully-initialized loader with all resources loaded
     */
    public static MetaDataLoader fromResources(String name, List<String> resources) {
        return fromResources(name, resources, null);
    }

    /**
     * Load a list of classpath resource paths with the supplied options.
     *
     * <p>Symmetric with {@link #fromUris(String, List, LoaderOptions)} — preserves
     * caller-supplied {@link LoaderOptions} (notably {@code strict}).</p>
     *
     * @param name      the loader name
     * @param resources classpath resource paths (no {@code model:} prefix needed)
     * @param opts      loader options (may be {@code null} for defaults)
     * @return a fully-initialized loader with all resources loaded
     */
    public static MetaDataLoader fromResources(String name, List<String> resources, LoaderOptions opts) {
        List<URI> uris = new ArrayList<>();
        for (String r : resources) uris.add(URIHelper.toURI("model:resource:" + r));
        return fromUris(name, uris, opts);
    }

    /**
     * Load a single in-memory string of the given format.
     *
     * @param name    the loader name
     * @param content the raw document content
     * @param format  the document format
     * @return a fully-initialized loader with the inline content loaded
     */
    public static MetaDataLoader fromString(String name, String content, MetaDataSource.MetaDataFormat format) {
        return fromString(name, content, format, null);
    }

    /**
     * Load a single in-memory string with the supplied options.
     *
     * <p>Preserves the caller's {@link LoaderOptions} (notably {@code strict}, which
     * {@link #createManual(boolean, String)} defaults to {@code false}). Pass {@code null}
     * to use the {@code createManual} defaults.</p>
     *
     * <p>This overload existed for {@link #fromUris(String, java.util.List, LoaderOptions)}
     * and {@link #fromResources(String, java.util.List, LoaderOptions)} but not here, and the
     * asymmetry had a cost: a caller loading an inline model — which is what every codegen
     * test does — had NO way to ask for strict, so a fixture using an attribute the sealed
     * registry forbids (ADR-0023) loaded clean and the test asserting {@code errors == []}
     * proved only that the document parses. That is how the unregistered {@code @procName}
     * survived in a shipped generator long enough to be found by a review rather than by a
     * gate.</p>
     *
     * @param name    the loader name
     * @param content the raw document content
     * @param format  the document format
     * @param opts    loader options, or {@code null} for the {@code createManual} defaults
     * @return a fully-initialized loader with the inline content loaded
     */
    public static MetaDataLoader fromString(
            String name, String content, MetaDataSource.MetaDataFormat format, LoaderOptions opts) {
        MetaDataLoader loader = (opts == null)
            ? createManual(false, name)
            : new MetaDataLoader(opts, SUBTYPE_MANUAL, name);
        try {
            loader.init();
            loader.load(List.of(new InMemoryStringSource(content, "<inline>", format)));
            loader.register();
        } catch (MetaDataLoadingException e) {
            throw e;
        } catch (Exception e) {
            throw new MetaDataLoadingException(
                "Failed to load from string", name,
                loader.getLoadingState().getCurrentPhase(), 0, e);
        }
        return loader;
    }

    ///////////////////////////////////////////////////////////////////////
    // Identity

    /** Returns the loader name. */
    public String getName() {
        return name;
    }

    /** Returns the loader subType. */
    public String getSubType() {
        return subType;
    }

    /** Returns the loader type — always {@link #TYPE_LOADER}. */
    public String getType() {
        return TYPE_LOADER;
    }

    /** Returns the short (unqualified) loader name. */
    public String getShortName() {
        int i = name.lastIndexOf(MetaData.PKG_SEPARATOR);
        return i >= 0 ? name.substring(i + MetaData.PKG_SEPARATOR.length()) : name;
    }

    ///////////////////////////////////////////////////////////////////////
    // Root access (H3a Task 4)

    /**
     * Returns the {@link MetaRoot} tree-root node this loader produces and owns.
     * Loaded metadata attaches as children of this root.
     *
     * @return the owned MetaRoot; never null
     */
    public MetaRoot getRoot() {
        return root;
    }

    /**
     * {@inheritDoc}
     * <p>The loader is a {@link LoaderConfigurable}; {@code getLoader()} returns
     * the loader itself.</p>
     */
    @Override
    public MetaDataLoader getLoader() {
        return this;
    }

    ///////////////////////////////////////////////////////////////////////
    // Validation warnings (cross-language warning surface)

    /**
     * Returns the validation warnings produced by the most recent {@link #load(List)}
     * call (or accumulated across multiple loads in this batch). The list is reset
     * at the start of every {@link #load(List)} invocation.
     *
     * <p>Warnings are non-fatal advisory messages emitted by {@link ValidationPhase}.
     * Errors continue to be eager-thrown — only warnings accumulate here.</p>
     *
     * <p>Mirrors the TS/C#/Python warning surfaces; the canonical consumer is the
     * conformance harness comparing against {@code expected-warnings.json}.</p>
     *
     * @return an unmodifiable snapshot of the accumulated warnings (never {@code null})
     */
    public List<String> getWarnings() {
        return Collections.unmodifiableList(new ArrayList<>(warnings));
    }

    /**
     * Append a validation warning. Package-private — only the loader-package
     * validation passes ({@link ValidationPhase}) should be calling this.
     *
     * @param warning the warning message; ignored when {@code null} or empty
     */
    void addWarning(String warning) {
        if (warning == null || warning.isEmpty()) return;
        warnings.add(warning);
    }

    /**
     * Clear accumulated warnings. Called at the start of {@link #load(List)} so
     * a fresh batch does not see stale warnings from a prior load on the same
     * loader instance.
     */
    void clearWarnings() {
        warnings.clear();
    }

    /**
     * Returns the validation errors RECORDED by the most recent {@link #load(List)}
     * call. The list is reset at the start of every {@link #load(List)} invocation.
     *
     * <p>The Java loader is eager-throw: hard errors raised from any phase
     * abort the load. This list captures errors that a phase COLLECTED before a
     * subsequent throw (or, in a future evolution, instead of throwing) so
     * downstream consumers — primarily the conformance harness — can see the
     * full set of errors from one load attempt rather than only the first.</p>
     *
     * <p>Today the list is typically empty (no phase records errors here),
     * which preserves the current behaviour: harnesses extract the single code
     * from the thrown {@link MetaDataException} and that's the per-load
     * error-set. Phases may begin emitting into this list as needs arise; the
     * harness side merges {@link #getErrors()} with the thrown exception so
     * either form is honoured.</p>
     *
     * @return an unmodifiable snapshot of recorded errors (never {@code null})
     */
    public List<MetaDataException> getErrors() {
        return Collections.unmodifiableList(new ArrayList<>(errors));
    }

    /**
     * Append a validation error. Loader-internal API — callers are the
     * loader's validation passes and the FR5c merge-attribution site in
     * {@link com.metaobjects.loader.parser.json.CanonicalJsonParser} (which
     * lives in a sub-package, so this method must be {@code public} for
     * cross-package access — mirroring the precedent set by
     * {@link #addPendingExtends(PendingExtends)}).
     *
     * @param error the error to record; ignored when {@code null}
     */
    public void addError(MetaDataException error) {
        if (error == null) return;
        errors.add(error);
    }

    /**
     * Record an {@code ERR_UNKNOWN_ATTR} found while parsing, to be appended to {@link #getErrors()}
     * once every source of this batch has been parsed. The cross-port contract orders structural
     * errors (unknown type / subtype, ...) ahead of attribute-schema errors, because the TypeScript
     * reference checks attributes in a pass after the tree is built; recording this one inline would
     * interleave it in document order (see {@code provider-custom-vocabulary-missing-provider-fails}).
     */
    public void addDeferredAttrError(MetaDataException error) {
        if (error == null) return;
        deferredAttrErrors.add(error);
    }

    private void flushDeferredAttrErrors() {
        errors.addAll(deferredAttrErrors);
        deferredAttrErrors.clear();
    }

    /**
     * Clear accumulated errors. Called at the start of {@link #load(List)} so
     * a fresh batch does not see stale errors from a prior load on the same
     * loader instance.
     */
    void clearErrors() {
        errors.clear();
        deferredAttrErrors.clear();
    }

    /**
     * Returns the FR5c envelope-shaped warnings accumulated during the most
     * recent {@link #load(List)}. Each entry carries a {@code WARN_*} code
     * plus a {@link com.metaobjects.source.ErrorSource} envelope (canonical
     * first emitter: {@code WARN_DUPLICATE_DECLARATION} with
     * {@link com.metaobjects.source.MergedSource}).
     *
     * <p>Cross-port aligned with the TS {@code ParseResult.envelopeWarnings}
     * channel and the C# / Python {@code LoaderWarning[]} return surfaces.</p>
     *
     * @return an unmodifiable snapshot of envelope warnings (never {@code null})
     */
    public List<com.metaobjects.source.LoaderWarning> getEnvelopeWarnings() {
        return Collections.unmodifiableList(new ArrayList<>(envelopeWarnings));
    }

    /**
     * Append a FR5c envelope-shaped warning. Loader-internal API — callers
     * are the loader pipeline plus the FR5c merge-attribution site in
     * {@link com.metaobjects.loader.parser.json.CanonicalJsonParser} (which
     * lives in a sub-package, so this method must be {@code public} for
     * cross-package access — mirroring the precedent set by
     * {@link #addPendingExtends(PendingExtends)}).
     *
     * <p>This method ALSO pushes the warning's {@link
     * com.metaobjects.source.LoaderWarning#message()} into the legacy
     * {@link #warnings} channel so the existing conformance harness — which
     * reads a flat string list via {@link #getWarnings()} — picks up FR5c
     * warnings without needing a new contract. The envelope is available
     * separately via {@link #getEnvelopeWarnings()} for callers that want
     * the full provenance.</p>
     *
     * @param warning the envelope warning; ignored when {@code null}
     */
    public void addEnvelopeWarning(com.metaobjects.source.LoaderWarning warning) {
        if (warning == null) return;
        envelopeWarnings.add(warning);
        // Mirror into the legacy channel for the conformance harness.
        warnings.add(warning.message());
    }

    /**
     * Clear accumulated envelope warnings. Called at the start of
     * {@link #load(List)} so a fresh batch does not see stale entries.
     */
    void clearEnvelopeWarnings() {
        envelopeWarnings.clear();
    }

    ///////////////////////////////////////////////////////////////////////
    // ClassLoader

    /**
     * Sets the ClassLoader used to resolve metadata-referenced Java classes.
     * @param <T> the loader type for fluent chaining
     * @param classLoader the ClassLoader to use
     * @return this loader
     */
    @SuppressWarnings("unchecked")
    public <T extends MetaDataLoader> T setMetaDataClassLoader( ClassLoader classLoader ) {
        this.metaDataClassLoader = classLoader;
        return (T) this;
    }

    protected ClassLoader getDefaultMetaDataClassLoader() {
        return getClass().getClassLoader();
    }

    public ClassLoader getMetaDataClassLoader() {
        if (metaDataClassLoader != null) {
            return metaDataClassLoader;
        }
        return getDefaultMetaDataClassLoader();
    }

    ///////////////////////////////////////////////////////////////////////
    // Source URIs (H3a Task 5: lifted from SimpleLoader)

    /**
     * Reference sources: files that load into this same root (so {@code @responseRef},
     * {@code extends}, {@code @objectRef} resolve against them) but whose top-level nodes no
     * generator emits when ONLY reference files declare them. Read once during {@link #init()},
     * after {@link #setSourceURIs}; a file also named there is the project's own.
     */
    public MetaDataLoader setReferenceURIs(List<URI> referenceURIs) {
        this.referenceURIs = referenceURIs;
        java.util.Set<String> ids = new java.util.HashSet<>();
        if (referenceURIs != null) for (URI uri : referenceURIs) ids.add(new UriSource(uri).getId());
        setReferenceSourceIds(ids);
        return this;
    }

    /**
     * The ids ({@link MetaDataSource#getId()}) of the sources that are reference sources. A caller
     * that hands {@link #load(List)} its own sources names the reference ones here, before loading.
     */
    public MetaDataLoader setReferenceSourceIds(java.util.Set<String> ids) {
        this.referenceSourceIds = (ids == null) ? java.util.Set.of() : java.util.Set.copyOf(ids);
        return this;
    }

    /** Parser hook: records that source {@code sourceId} declared (or overlaid) the top-level node {@code node}. */
    public void recordTopLevelDeclaration(MetaData node, String sourceId) {
        // Nothing to record on a load with no reference source (the common case).
        if (referenceSourceIds.isEmpty()) return;
        topLevelDeclaredIn.computeIfAbsent(node.getName(), k -> new java.util.LinkedHashSet<>()).add(sourceId);
    }

    /**
     * The top-level nodes every one of whose declaring sources is a reference source, computed
     * from what the parser recorded. A node with no recorded declaration (a library's, say) is
     * never one.
     */
    private java.util.Set<String> computeReferenceNodes() {
        java.util.Set<String> out = new java.util.TreeSet<>();
        if (referenceSourceIds.isEmpty()) return out;
        for (Map.Entry<String, java.util.Set<String>> e : topLevelDeclaredIn.entrySet()) {
            if (!e.getValue().isEmpty() && referenceSourceIds.containsAll(e.getValue())) out.add(e.getKey());
        }
        return out;
    }

    /**
     * Refuses a {@code template.*} declared ONLY in reference sources
     * ({@link ErrorCode#ERR_REFERENCE_SOURCE_TEMPLATE}): template generators read the whole root, not
     * the selection, so a reference-source prompt would be generated by both runs. Run by
     * {@link #load(List)} after the validation passes.
     */
    public void refuseReferenceTemplates() {
        java.util.Set<String> referenceNodes = getRoot().getReferenceNodes();
        if (referenceNodes.isEmpty()) return;
        for (MetaData node : getRoot().getChildren()) {
            String fqn = node.getName();
            if (referenceNodes.contains(fqn)
                    && com.metaobjects.template.TemplateConstants.TYPE_TEMPLATE.equals(node.getType())) {
                throw new MetaDataException(
                        "template \"" + fqn + "\" is declared only in a reference source. A reference source holds "
                                + "shapes another run generates; declare the prompt in one of the project's own "
                                + "sources, where its parser and payload are generated.",
                        ErrorCode.ERR_REFERENCE_SOURCE_TEMPLATE);
            }
        }
    }

    /**
     * Set the URI list to be loaded during {@link #init()}.
     *
     * @param sourceURIs list of model URIs; must not be {@code null}
     * @return this loader (for fluent chaining)
     */
    @SuppressWarnings("unchecked")
    public <T extends MetaDataLoader> T setSourceURIs(List<URI> sourceURIs) {
        this.sourceURIs = sourceURIs;
        return (T) this;
    }

    /**
     * Returns the URI list set via {@link #setSourceURIs}, or {@code null} if none was set.
     */
    public List<URI> getSourceURIs() {
        return sourceURIs;
    }

    ///////////////////////////////////////////////////////////////////////
    // Configs

    public LoaderOptions getLoaderOptions() {
        return loaderOptions;
    }

    public MetaDataRegistry getTypeRegistry() {
        if (typeRegistry == null) {
            // ADR-0023 Decision 2 — the JVM load-time pivot. Default to the sealed,
            // defined-metamodel-provider-set registry (the cross-port logical
            // vocabulary), NOT the unbounded classpath-SPI getInstance() singleton
            // (which the codegen-base/om doc-generator providers pollute with
            // ai*/json*/object.managed tooling vocabulary). Downstream apps that
            // need extra vocabulary use setTypeRegistry(compose(...)) — their own
            // unsealed registry.
            typeRegistry = resolveDefaultTypeRegistry();
        }
        return typeRegistry;
    }

    /**
     * The registry this loader uses when none was set explicitly: the shared sealed default, or —
     * when {@link LoaderOptions#getProviders()} is non-empty — a sealed registry composed from the
     * metamodel set plus those providers (the sanctioned project-vocabulary path).
     */
    private com.metaobjects.registry.MetaDataRegistry resolveDefaultTypeRegistry() {
        List<com.metaobjects.registry.MetaDataTypeProvider> extra =
            loaderOptions == null ? List.of() : loaderOptions.getProviders();
        return extra.isEmpty()
            ? com.metaobjects.registry.RegistryManifest.defaultLoaderRegistry()
            : com.metaobjects.registry.RegistryManifest.composeLoaderRegistry(extra);
    }

    public MetaDataLoader setTypeRegistry(MetaDataRegistry typeRegistry) {
        this.typeRegistry = typeRegistry;
        return this;
    }

    public MetaDataLoaderRegistry getLoaderRegistry() {
        if (loaderRegistry == null) {
            loaderRegistry = new MetaDataLoaderRegistry(ServiceRegistryFactory.getDefault());
        }
        return loaderRegistry;
    }

    public MetaDataLoader setLoaderRegistry(MetaDataLoaderRegistry loaderRegistry) {
        this.loaderRegistry = loaderRegistry;
        return this;
    }

    /**
     * Check the state of the MetaDataLoader to ensure it is initialized and not destroyed.
     */
    protected void checkState() {
        if (!loadingState.isUsable()) {
            throw new IllegalStateException(
                String.format("MetaDataLoader [%s] is not usable. %s",
                    getName(), loadingState.getStatusDescription()));
        }
    }

    /**
     * Get the current loading state
     * @return The LoadingState instance
     */
    public LoadingState getLoadingState() {
        return loadingState;
    }

    /**
     * Check if the loader is currently loading
     * @return true if loading is in progress
     */
    public boolean isLoading() {
        return loadingState.isLoadingInProgress();
    }

    /**
     * Get detailed status information
     * @return String describing the current loader status
     */
    public String getDetailedStatus() {
        return String.format("MetaDataLoader[%s] %s", getName(), loadingState.getStatusDescription());
    }

    /**
     * Build a unique key for THIS loader instance for concurrent loading protection.
     * Includes {@link #instanceId} so the {@code activeLoaders} dedup only ever
     * coalesces concurrent {@code init()} on the same instance (#233). Package-private
     * for {@code LoaderKeyIsolationTest}.
     */
    String buildLoaderKey() {
        return String.format("%s:%s:%s:%d",
                getClass().getSimpleName(), getSubType(), getName(), instanceId);
    }

    /**
     * Check if this loader is currently being initialized by another thread
     * @return true if initialization is in progress
     */
    public boolean isInitializationInProgress() {
        String loaderKey = buildLoaderKey();
        CompletableFuture<MetaDataLoader> future = activeLoaders.get(loaderKey);
        return future != null && !future.isDone();
    }

    /**
     * Get the number of loaders currently being initialized
     * @return Number of active initializations
     */
    public static int getActiveInitializationCount() {
        return (int) activeLoaders.values().stream().filter(f -> !f.isDone()).count();
    }

    /**
     * Force cleanup of failed or stale loader initialization attempts
     * @param loaderKey The key of the loader to cleanup, or null to cleanup all failed attempts
     */
    public static void cleanupFailedInitializations(String loaderKey) {
        if (loaderKey != null) {
            CompletableFuture<MetaDataLoader> future = activeLoaders.get(loaderKey);
            if (future != null && (future.isDone() || future.isCompletedExceptionally())) {
                activeLoaders.remove(loaderKey);
                log.debug("Cleaned up failed initialization for loader: {}", loaderKey);
            }
        } else {
            activeLoaders.entrySet().removeIf(entry -> {
                CompletableFuture<MetaDataLoader> future = entry.getValue();
                if (future.isDone() || future.isCompletedExceptionally()) {
                    log.debug("Cleaned up initialization for loader: {}", entry.getKey());
                    return true;
                }
                return false;
            });
        }
    }

    /**
     * Retry initialization with error extraction
     * @param maxRetries Maximum number of retry attempts
     * @param retryDelayMs Delay between retries in milliseconds
     * @return This MetaDataLoader
     * @throws MetaDataLoadingException if all retries fail
     */
    public MetaDataLoader initWithRetry(int maxRetries, long retryDelayMs) {
        MetaDataLoadingException lastException = null;

        for (int attempt = 0; attempt <= maxRetries; attempt++) {
            try {
                if (attempt > 0) {
                    log.debug("Retrying initialization for loader [{}], attempt {} of {}",
                           getName(), attempt + 1, maxRetries + 1);

                    resetForRetry();

                    if (retryDelayMs > 0) {
                        Thread.sleep(retryDelayMs);
                    }
                }

                return init();

            } catch (MetaDataLoadingException e) {
                lastException = e;
                log.warn("Initialization attempt {} failed for loader [{}]: {}",
                        attempt + 1, getName(), e.getMessage());

                cleanupFailedInitializations(buildLoaderKey());

                if (attempt == maxRetries) {
                    break;
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new MetaDataLoadingException(
                    "Initialization retry interrupted for loader: " + getName(), e);
            }
        }

        throw new MetaDataLoadingException(
            "Failed to initialize loader [" + getName() + "] after " + (maxRetries + 1) + " attempts",
            getName(), LoadingState.Phase.INITIALIZING, 0, lastException);
    }

    /**
     * Reset loader state for retry attempts
     */
    private void resetForRetry() {
        loadingState.forceTransition(LoadingState.Phase.UNINITIALIZED);
        loadingState.clearError();

        if (typeRegistry != null || loaderRegistry != null) {
            log.debug("Clearing partial registry state for retry");
            typeRegistry = null;
            loaderRegistry = null;
        }

        log.debug("Reset loader state for retry: {}", getName());
    }

    /**
     * Graceful shutdown with cleanup
     */
    public void shutdown() {
        try {
            log.info("Shutting down MetaDataLoader [{}]", getName());

            String loaderKey = buildLoaderKey();
            CompletableFuture<MetaDataLoader> future = activeLoaders.get(loaderKey);
            if (future != null && !future.isDone()) {
                future.cancel(true);
                log.debug("Cancelled active initialization for loader: {}", loaderKey);
            }

            if (!isDestroyed()) {
                destroy();
            }

            cleanupFailedInitializations(loaderKey);

            log.info("Successfully shut down MetaDataLoader [{}]", getName());

        } catch (Exception e) {
            log.error("Error during shutdown of MetaDataLoader [{}]", getName(), e);
        }
    }

    ////////////////////////////////////////////////////////////////////////////////////////////
    // LoaderConfigurable Support Methods
    private String configSourceDir = null;

    @Override
    public void configure(LoaderConfiguration config) {
        if (config.getClassLoader() != null) {
            if (log.isDebugEnabled()) log.debug("Setting ClassLoader: " + config.getClassLoader());
            setMetaDataClassLoader(config.getClassLoader());
        }

        if (config.getSourceDir() != null) {
            File sd = new File(config.getSourceDir());
            if (!sd.exists()) throw new IllegalStateException("SourceDir [" + config.getSourceDir() + "] does not exist");
            if (log.isDebugEnabled()) log.debug("Setting SourceDir: " + config.getSourceDir());
            configSourceDir = config.getSourceDir();
        }

        if (config.getSources() != null && !config.getSources().isEmpty()) {
            if (log.isDebugEnabled()) log.debug("Processing sources: " + config.getSources());
            processSources(configSourceDir, config.getSources());
        }

        if (config.getReferenceSources() != null && !config.getReferenceSources().isEmpty()) {
            setReferenceURIs(toSourceURIs(configSourceDir, config.getReferenceSources()));
        }

        // Set BEFORE init(): both this and the URI list are read once during
        // initialization, and configure() is the call that ends in init().
        if (config.getLibraries() != null && !config.getLibraries().isEmpty()) {
            if (log.isDebugEnabled()) log.debug("Processing libraries: " + config.getLibraries());
            setLibraries(config.getLibraries());
        }

        // FR-023: the snapshot artifacts load FIRST, in the same batch as the sources.
        setDependencies(config.getDependencies());

        processArguments(config.getArguments());
        init();
    }

    /**
     * Convert a list of source strings to URIs and store them for loading during {@link #init()}.
     * Each string may be a bare path (resolved against {@code sourceDir} or the classpath) or a
     * fully-qualified {@code model:…} URI string.  This is the same logic that used to live in
     * {@code SimpleLoader.processSources()} and is invoked by {@link #configure(LoaderConfiguration)}.
     */
    protected void processSources(String sourceDir, List<String> sourceList) {
        if (sourceList == null) throw new IllegalArgumentException(
                "sourceList was null on processSources for " + getName());
        setSourceURIs(toSourceURIs(sourceDir, sourceList));
    }

    private List<URI> toSourceURIs(String sourceDir, List<String> sourceList) {
        List<URI> uris = new ArrayList<>();
        for (String s : sourceList) {
            if (s.indexOf(':') < 0) {
                if (sourceDir != null) {
                    s = "model:file:" + s + ";" + com.metaobjects.loader.uri.URIHelper.URI_ARG_SOURCEDIR + "=" + sourceDir;
                } else if (new File(s).exists()) {
                    s = "model:file:" + s;
                } else {
                    s = "model:resource:" + s;
                }
            }
            uris.add(URIHelper.toURI(s));
        }
        return uris;
    }

    protected void processArguments(Map<String, String> args) {
        if (args == null) return;

        if (args.get(LoaderConfigurationConstants.ARG_REGISTER) != null) {
            getLoaderOptions().setShouldRegister(Boolean.parseBoolean(args.get(LoaderConfigurationConstants.ARG_REGISTER)));
        }
        if (args.get(LoaderConfigurationConstants.ARG_VERBOSE) != null) {
            getLoaderOptions().setVerbose(Boolean.parseBoolean(args.get(LoaderConfigurationConstants.ARG_VERBOSE)));
        }
        if (args.get(LoaderConfigurationConstants.ARG_STRICT) != null) {
            getLoaderOptions().setStrict(Boolean.parseBoolean(args.get(LoaderConfigurationConstants.ARG_STRICT)));
        }
        String timeout = args.get(LoaderConfigurationConstants.ARG_INIT_TIMEOUT_MS);
        if (timeout != null) {
            try {
                getLoaderOptions().setInitTimeoutMs(Long.parseLong(timeout.trim()));
            } catch (NumberFormatException e) {
                throw new IllegalArgumentException("Loader argument '" + LoaderConfigurationConstants.ARG_INIT_TIMEOUT_MS
                    + "' must be a positive number of milliseconds, got \"" + timeout + "\"", e);
            }
        }
    }

    ////////////////////////////////////////////////////////////////////////////////////////////
    // Initialization Methods

    protected void initDefaultRegistries() {
        if (typeRegistry == null) {
            // ADR-0023 Decision 2 — default to the sealed defined-provider-set
            // registry (see getTypeRegistry()), not the polluted SPI singleton.
            typeRegistry = resolveDefaultTypeRegistry();
            log.debug("Initialized default (sealed metamodel) MetaDataRegistry for loader: {}", getName());
        }

        if (loaderRegistry == null) {
            loaderRegistry = new MetaDataLoaderRegistry(ServiceRegistryFactory.getDefault());
            log.debug("Initialized default MetaDataLoaderRegistry for loader: {}", getName());
        }
    }

    /**
     * Initialize the MetaDataLoader with enhanced thread-safe state management and concurrent protection.
     * Waits up to {@link LoaderOptions#getInitTimeoutMs()} for the load.
     * @return This MetaDataLoader
     * @throws MetaDataLoadingException if initialization fails or times out
     */
    public MetaDataLoader init() {
        return initWithConcurrencyProtection(loaderOptions.getInitTimeoutMs());
    }

    /**
     * Initialize the MetaDataLoader with concurrent protection and custom timeout.
     * @param timeoutMs Maximum time to wait for initialization in milliseconds
     * @return This MetaDataLoader
     * @throws MetaDataLoadingException if initialization fails or times out
     */
    public MetaDataLoader initWithTimeout(long timeoutMs) {
        return initWithConcurrencyProtection(timeoutMs);
    }

    /**
     * Internal initialization method with concurrent protection
     */
    private MetaDataLoader initWithConcurrencyProtection(long timeoutMs) {
        // #233: deterministically warm the process-global registry singletons on the
        // caller thread BEFORE any parallel first-init can race their independent locks.
        // Covers every loader embedder (Spring, parallel test runners, servers), not
        // just Maven. Idempotent (no-op after the first init in this JVM).
        com.metaobjects.registry.RegistryBootstrap.warmUpDefaults();
        String loaderKey = buildLoaderKey();

        CompletableFuture<MetaDataLoader> loadingFuture = activeLoaders.computeIfAbsent(loaderKey,
            key -> CompletableFuture.supplyAsync(() -> performInitialization(key),
                                               ForkJoinPool.commonPool()));

        try {
            return loadingFuture.get(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            activeLoaders.remove(loaderKey);
            throw new MetaDataLoadingException(
                "Loader initialization timeout after " + timeoutMs + "ms: " + loaderKey
                    + ". A large model can need longer: raise LoaderOptions.setInitTimeoutMs, the loader"
                    + " argument '" + LoaderConfigurationConstants.ARG_INIT_TIMEOUT_MS + "' (Maven: -Dmeta.loaderTimeoutMs),"
                    + " or -D" + LoaderOptions.INIT_TIMEOUT_PROPERTY + ".",
                getName(), LoadingState.Phase.INITIALIZING, timeoutMs, e);
        } catch (InterruptedException | ExecutionException e) {
            activeLoaders.remove(loaderKey);
            Throwable cause = e instanceof ExecutionException ? e.getCause() : e;
            throw new MetaDataLoadingException(
                "Loader initialization failed: " + loaderKey,
                getName(), LoadingState.Phase.INITIALIZING, 0, cause);
        }
    }

    /**
     * Internal method that performs the actual initialization work
     */
    private MetaDataLoader performInitialization(String loaderKey) {
        long startTime = System.currentTimeMillis();

        try {
            return performInitializationInternal(startTime);
        } catch (Exception e) {
            throw new RuntimeException("Failed to initialize loader: " + loaderKey, e);
        } finally {
            activeLoaders.remove(loaderKey);
        }
    }

    /**
     * Core initialization logic
     */
    private MetaDataLoader performInitializationInternal(long startTime) {
        validateAndTransitionToInitializing();

        try {
            logInitializationStart();
            initializeRegistriesIfNeeded();
            // Libraries BEFORE the project's own sources. Super resolution is deferred and
            // order-independent, so this is determinism rather than correctness — but it
            // matches every other port, and a load order that differs per port is the kind
            // of difference that only shows up in someone else's bug report.
            loadLibrarySourcesIfPresent();
            loadSourceURIsIfPresent();
            transitionToInitialized(startTime);
            registerIfRequested();
            logInitializationSuccess(startTime);

            return this;

        } catch (Exception e) {
            handleInitializationFailure(e, startTime);
            throw e;
        }
    }

    /**
     * If {@link #sourceURIs} has been populated (e.g. via {@link #setSourceURIs} or
     * {@link #processSources}), parse each URI into this loader's {@link MetaRoot}.
     * Called automatically from {@link #performInitializationInternal} so that
     * {@code setSourceURIs(...).init()} is the standard URI-based loading pattern.
     *
     * <p>Each URI is wrapped in a {@link UriSource} (which infers JSON vs XML
     * from the file extension) and routed through the canonical
     * {@link #load(List)} method, ensuring a single parser-dispatch path.</p>
     */
    /**
     * Load the opted-into library packages, when {@link #setLibraries(List)} named any.
     *
     * <p>An unrecognised package contributes no sources and is not an error here — the
     * cross-port contract, so a programmatic caller asking for a package this version does
     * not ship can still load its own metadata. The caller that read the name from a human
     * (the Maven mojo reading a pom) validates against
     * {@link com.metaobjects.library.LibrarySources#knownPackages()} first.</p>
     */
    private void loadLibrarySourcesIfPresent() {
        if (libraries == null || libraries.isEmpty()) return;
        List<MetaDataSource> sources =
            com.metaobjects.library.LibrarySources.librarySources(libraries);
        if (!sources.isEmpty()) load(sources);
    }

    /**
     * Set the MetaObjects-shipped library packages to load during {@link #init()}.
     *
     * <p>Must be called BEFORE {@code init()} — like {@link #setSourceURIs(List)}, this is
     * read once during initialization.</p>
     *
     * @param libraries package names (e.g. {@code ["ai"]}); null or empty loads none
     * @return this loader, for chaining
     */
    public MetaDataLoader setLibraries(List<String> libraries) {
        this.libraries = (libraries == null) ? null : new ArrayList<>(libraries);
        return this;
    }

    /**
     * The library packages this loader will load (or has loaded) during {@link #init()}.
     *
     * @return the requested package names; never null
     */
    public List<String> getLibraries() {
        return (libraries == null) ? Collections.emptyList() : Collections.unmodifiableList(libraries);
    }

    private void loadSourceURIsIfPresent() {
        boolean hasSources = sourceURIs != null && !sourceURIs.isEmpty();
        boolean hasReferences = referenceURIs != null && !referenceURIs.isEmpty();
        if (!hasSources && !hasReferences && dependencies.isEmpty()) return;

        // FR-023: a dependency's snapshot artifacts LEAD the batch, in dependency-name order, so
        // the project's own files overlay and extend them. They share the batch rather than loading
        // before it, because each load() resets the recorded-error accumulators and an error in the
        // snapshot must survive to be reported.
        List<MetaDataSource> sources = new ArrayList<>(dependencies.sources());
        if (hasSources) {
            for (URI uri : sourceURIs) {
                sources.add(new UriSource(uri));
            }
        }
        if (hasReferences) {
            // After the project's own sources; a file the project also names as its own loads once, as its own.
            java.util.Set<String> own = new java.util.HashSet<>();
            for (MetaDataSource s : sources) own.add(s.getId());
            java.util.Set<String> ownedReferences = new java.util.HashSet<>();
            for (URI uri : referenceURIs) {
                UriSource ref = new UriSource(uri);
                if (own.contains(ref.getId())) ownedReferences.add(ref.getId());
                else sources.add(ref);
            }
            if (!ownedReferences.isEmpty()) {
                java.util.Set<String> ids = new java.util.HashSet<>(referenceSourceIds);
                ids.removeAll(ownedReferences);
                referenceSourceIds = java.util.Set.copyOf(ids);
            }
        }
        load(sources);
    }

    /**
     * FR-023 — the project's resolved metadata dependencies, attached to the root so codegen can
     * exclude what they own. Must be set BEFORE {@code init()}: the snapshot artifacts are read
     * once during initialization, ahead of the sources.
     *
     * @param dependencies the resolved set; {@code null} restores the empty set
     * @return this loader, for chaining
     */
    public MetaDataLoader setDependencies(com.metaobjects.config.DependencySet dependencies) {
        this.dependencies = (dependencies == null) ? com.metaobjects.config.DependencySet.EMPTY : dependencies;
        getRoot().setDependencySet(this.dependencies);
        return this;
    }

    private void validateAndTransitionToInitializing() {
        if (!loadingState.tryTransition(LoadingState.Phase.UNINITIALIZED, LoadingState.Phase.INITIALIZING)) {
            LoadingState.Phase currentPhase = loadingState.getCurrentPhase();
            if (currentPhase == LoadingState.Phase.INITIALIZED || currentPhase == LoadingState.Phase.REGISTERED) {
                throw new IllegalStateException("MetaDataLoader [" + getName() + "] was already initialized");
            } else {
                throw new IllegalStateException("MetaDataLoader [" + getName() + "] cannot be initialized from phase: " + currentPhase);
            }
        }
    }

    private void logInitializationStart() {
        if (loaderOptions.isVerbose()) {
            log.info("Loading the [" + getClass().getSimpleName() + "] MetaDataLoader with name [" + getName() + "]");
        }
    }

    private void initializeRegistriesIfNeeded() {
        if (typeRegistry == null || loaderRegistry == null) {
            initDefaultRegistries();
        }
    }

    private void transitionToInitialized(long startTime) {
        if (!loadingState.tryTransition(LoadingState.Phase.INITIALIZING, LoadingState.Phase.INITIALIZED)) {
            throw new MetaDataLoadingException(
                "Failed to transition to INITIALIZED phase",
                getName(), loadingState.getCurrentPhase(),
                System.currentTimeMillis() - startTime);
        }
    }

    private void registerIfRequested() {
        if (loaderOptions.shouldRegister()) {
            register();
        }
    }

    private void logInitializationSuccess(long startTime) {
        if (loaderOptions.isVerbose()) {
            log.info("Successfully loaded MetaDataLoader [" + getName() + "] in " +
                    (System.currentTimeMillis() - startTime) + "ms");
        }
    }

    private void handleInitializationFailure(Exception e, long startTime) {
        loadingState.setError(e, LoadingState.Phase.UNINITIALIZED);

        if (!(e instanceof MetaDataLoadingException)) {
            throw new MetaDataLoadingException(
                "Failed to initialize MetaDataLoader [" + getName() + "]",
                getName(), LoadingState.Phase.INITIALIZING,
                System.currentTimeMillis() - startTime, e);
        }
    }

    /**
     * Returns if the MetaDataLoader is initialized
     * @return True if initialized
     */
    public boolean isInitialized() {
        return loadingState.isInPhase(LoadingState.Phase.INITIALIZED, LoadingState.Phase.REGISTERED);
    }

    /**
     * Register this MetaDataLoader using enhanced state management
     */
    public MetaDataLoader register() {
        if (!loadingState.tryTransition(LoadingState.Phase.INITIALIZED, LoadingState.Phase.REGISTERING)) {
            LoadingState.Phase currentPhase = loadingState.getCurrentPhase();
            if (currentPhase == LoadingState.Phase.REGISTERED) {
                return this;
            } else {
                throw new IllegalStateException(
                    "Cannot register MetaDataLoader [" + getName() + "] from phase: " + currentPhase);
            }
        }

        try {
            if (!loadingState.tryTransition(LoadingState.Phase.REGISTERING, LoadingState.Phase.REGISTERED)) {
                throw new IllegalStateException(
                    "Failed to transition to REGISTERED phase for MetaDataLoader [" + getName() + "]");
            }

            // FR-031: the tree is now load-complete and immutable — freeze every
            // node so the resolving read-path accessors (getChildren/getMetaAttrs/
            // isArrayType) may memoize their extends-chain walks (frozen-only, so
            // nothing computed during the mutable load phase is cached stale).
            if (root != null) {
                root.freeze();
            }

            if (loaderOptions.isVerbose()) {
                log.info("Successfully registered MetaDataLoader [" + getName() + "]");
            }

            return this;

        } catch (Exception e) {
            loadingState.setError(e, LoadingState.Phase.INITIALIZED);
            throw new MetaDataLoadingException(
                "Failed to register MetaDataLoader [" + getName() + "]",
                getName(), LoadingState.Phase.REGISTERING, 0, e);
        }
    }

    /**
     * Returns whether the MetaDataLoader is registered
     */
    public boolean isRegistered() {
        return loadingState.isInPhase(LoadingState.Phase.REGISTERED);
    }

    ////////////////////////////////////////////////////////////////////////////////////////////
    // Source-based load pipeline (H3a Task 4)

    /**
     * Load metadata from a list of {@link MetaDataSource} instances. Each source's
     * raw content is read and parsed into this loader's {@link MetaRoot}; parsed
     * nodes accumulate on the root across sources. Mirrors the TypeScript
     * {@code MetaDataLoader.load(MetaDataSource[])} pipeline.
     *
     * <p>This is a thin wrapper over the existing parser machinery — it routes
     * each source to the JSON or XML parser based on {@link MetaDataSource#getFormat()}.
     * The loader must already be initialized (see {@link #init()}).</p>
     *
     * @param sources the sources to consume, in order
     * @return this loader
     */
    public MetaDataLoader load(List<MetaDataSource> sources) {
        if (sources == null) throw new IllegalArgumentException("sources must not be null");

        // Reset the per-load warning + error accumulators so callers see only
        // diagnostics produced by THIS batch.
        clearWarnings();
        clearErrors();
        clearEnvelopeWarnings();
        pendingExtends.clear();
        pendingOverlays.clear();

        // ADR-0055 — sources are parsed in the order given. Overlays are not applied
        // during the walk: each parse QUEUES its `overlay: true` declarations and the
        // loader applies them below, once every base exists. That retired the #160
        // overlay-only source partition, whose file-level predicate could not rescue a
        // MIXED file (plain + overlay declarations together) and therefore left the
        // load order-dependent — and divergent across ports, since every port's
        // directory walk orders files differently.
        deferringOverlays = true;
        try {
            for (MetaDataSource source : sources) {
                String content;
                try {
                    content = source.read();
                } catch (IOException e) {
                    throw new MetaDataLoadingException(
                        "Failed to read metadata source [" + source.getId() + "]: " + e.getMessage(),
                        getName(), LoadingState.Phase.INITIALIZING, 0, e);
                }

                // Dispatch by format: canonical JSON → CanonicalJsonParser; sigil-free
                // authoring YAML → ParserYaml (which desugars to canonical JSON before
                // calling the same buildTree). ADR-0006 D4.
                InputStream is = new ByteArrayInputStream(content.getBytes(StandardCharsets.UTF_8));
                com.metaobjects.loader.parser.MetaDataFileParser parser;
                if (source.getFormat() == MetaDataSource.MetaDataFormat.YAML) {
                    parser = new ParserYaml(this, source.getId());
                } else {
                    parser = new CanonicalJsonParser(this, source.getId());
                }
                parser.loadFromStream(is);
            }
        } finally {
            deferringOverlays = false;
            flushDeferredAttrErrors();
        }

        // ADR-0076 — an error that quotes a former name says what the item is called now.
        try {
            // ADR-0055 — apply every queued overlay now, before super resolution.
            applyPendingOverlays();

            // Resolve any deferred {@code extends} refs before validation runs —
            // cross-file forward references show up here. Anything still unresolved
            // becomes ERR_UNRESOLVED_SUPER.
            resolvePendingExtends();

            // Run post-load validation passes after all sources in this batch are parsed.
            // Fires both when called from init() (via loadSourceURIsIfPresent) and when
            // called directly by tests or the conformance runner. The loader handle is
            // passed so non-fatal validation findings can be recorded via
            // {@link #addWarning(String)} (errors continue to be eager-thrown).
            ValidationPhase.run(root, this);

            // Which top-level nodes only reference sources declare (read by every generator's selection).
            root.setReferenceNodes(computeReferenceNodes());
            // The registry's model rules ride on the root, for verify's model-rules gate to run.
            root.setModelRules(getTypeRegistry().getModelRules());
            // Refused here, like a validation error, so every Java entry point (the mojo, a
            // programmatic loader, the runtime) refuses a reference-only template as every port does.
            refuseReferenceTemplates();
        } catch (MetaDataException e) {
            addFormerNameHints(e);
            throw e;
        }
        addFormerNameHints(null);

        return this;
    }

    /** Add the former-name sentence to every recorded error and to the one about to be thrown. */
    private void addFormerNameHints(MetaDataException thrown) {
        if (thrown == null && errors.isEmpty()) return;
        java.util.function.UnaryOperator<String> hint = com.metaobjects.renames.RenamedFrom.formerNameHints(root);
        for (MetaDataException e : errors) e.addHint(hint);
        if (thrown != null) thrown.addHint(hint);
    }

    ////////////////////////////////////////////////////////////////////////////////////////////
    // Node-style QUERY accessors — read-only delegations to the owned MetaRoot.
    //
    // As of H3a Task 4 the loader carries no node identity. Tree MUTATION
    // (addChild/clearChildren/addMetaAttr) is NOT exposed here — callers that
    // need to build the tree must do so through {@link #getRoot()}.

    /** Wrap the MetaDataLoader (unsupported). */
    public MetaDataLoader overload() {
        throw new IllegalStateException( "You cannot wrap a MetaDataLoader!" );
    }

    /** Returns all direct children of the root node. */
    public List<MetaData> getChildren() {
        return root.getChildren();
    }

    /** Returns all children of the root node of the given class. */
    public <N extends MetaData> List<N> getChildren(Class<N> c) {
        return root.getChildren(c);
    }

    /** Returns all children of the root node of the given class. */
    public <N extends MetaData> List<N> getChildren(Class<N> c, boolean includeParentData) {
        return root.getChildren(c, includeParentData);
    }

    /** Returns the root child with the given type and name. */
    public MetaData getChildOfType(String type, String name) throws MetaDataNotFoundException {
        return root.getChildOfType(type, name);
    }

    /** Returns the root child with the given name and class. */
    public <T extends MetaData> T getChild(String name, Class<T> c) throws MetaDataNotFoundException {
        return root.getChild(name, c);
    }

    /**
     * Whether the MetaDataLoader handles the object specified
     */
    protected boolean handles(Object obj) {
        checkState();
        return getMetaObjectFor(obj) != null;
    }

    /**
     * Retrieves a collection of all MetaData of the specified type
     */
    public List<MetaData> getMetaDataOfType( String type ) {
        return getMetaDataOfType(type, true);
    }

    /**
     * Retrieves a collection of all MetaData of the specified type
     */
    public List<MetaData> getMetaDataOfType( String type, boolean includeParentData ) {
        checkState();
        return root.getChildrenOfType(type, includeParentData);
    }

    /**
     * Retrieves a collection of all MetaObjects
     */
    public List<MetaObject> getMetaObjects() {
        checkState();
        return root.getChildren( MetaObject.class, true );
    }

    /**
     * Retrieves a MetaObject by name
     */
    public MetaObject getMetaObjectByName(String name ) {
        checkState();
        return (MetaObject) root.getChildOfType( MetaObject.TYPE_OBJECT, name );
    }

    /**
     * Return the matching object instance
     */
    @SuppressWarnings("unchecked")
    public <T> T newObjectInstance(Class<T> clazz) throws ClassNotFoundException {
        for(MetaObject mo : getMetaObjects()) {
            if (mo.getObjectClass().equals(clazz)) {
                return (T) mo.newInstance();
            }
        }
        throw new ClassNotFoundException("Could not find MetaObject for class ["+clazz.getName()+"]");
    }

    /**
     * Gets the MetaObject of the specified Object
     */
    public MetaObject getMetaObjectFor(Object obj) {
        checkState();
        for (MetaObject mc : root.getChildren( MetaObject.class, true )) {
            if (mc.produces(obj)) {
                return mc;
            }
        }
        return null;
    }

    /**
     * Retrieves a collection of all MetaData of the specified Class type
     */
    public <N extends MetaData> List<N> getMetaData(Class<N> c ) {
        return getMetaData(c, true);
    }

    /**
     * Retrieves a collection of all MetaData of the specified Class type
     */
    public <N extends MetaData> List<N> getMetaData( Class<N> c, boolean includeParentData ) {
        checkState();
        return root.getChildren(c, includeParentData);
    }

    /**
     * Gets the MetaData with the specified Class type and name
     */
    @SuppressWarnings("unchecked")
    public <N extends MetaData> N getMetaDataByName( Class<N> c, String metaDataName) throws MetaDataNotFoundException {

        checkState();

        String KEY = "QuickCache-"+c.getName()+"-"+metaDataName;

        MetaData mc = (MetaData) root.getCacheValue(KEY);
        if (mc == null) {
            synchronized( this ) {
                mc = (MetaData) root.getCacheValue(KEY);
                if (mc == null) {
                    for (MetaData mc2 : getMetaData( c )) {
                        if (mc2.getName().equals(metaDataName)) {
                            mc = mc2;
                            break;
                        }
                    }
                    if (mc != null) {
                        root.setCacheValue(KEY, mc);
                    }
                }
            }

            if (mc == null) {
                throw new MetaDataNotFoundException( "MetaData with name [" + metaDataName + "] not found in MetaDataLoader [" + toString() + "]", metaDataName );
            }
        }

        return (N) mc;
    }

    /**
     * Gets the MetaData with the specified name in parent hierarchy.
     * Only uses direct 'super' relationship, not 'inherits'
     */
    @SuppressWarnings("unchecked")
    protected List<MetaObject> getMetaDataBySuper(String metaDataName, List<MetaObject> objects) throws MetaDataNotFoundException {

        checkState();

        String KEY = "QuickCacheDerived-" + metaDataName;
        List<MetaObject> result = (List<MetaObject>) root.getCacheValue(KEY);
        if (result == null) {
            synchronized (this) {
                result = (List<MetaObject>) root.getCacheValue(KEY);
                if (result == null) {
                    result = new ArrayList<>();

                    for (MetaObject mo : objects) {
                        if (null != mo.getSuperObject()) {
                            if (mo.getSuperObject().getName().equals(metaDataName)) {
                                result.add( mo);
                                result.addAll( getMetaDataBySuper(mo.getName(), objects));
                            }
                        }
                    }
                    root.setCacheValue(KEY, result);
                }
            }
        }
        return result;
    }

    /**
     * Gets the MetaData with the specified name in parent hierarchy.
     * Only uses direct 'super' relationship, not 'inherits'
     */
    @SuppressWarnings("unchecked")
    public List<MetaObject> getMetaDataBySuper(String metaDataName) throws MetaDataNotFoundException {

        checkState();

        String KEY = "QuickCacheDerived-" + metaDataName;
        List<MetaObject> result = (List<MetaObject>) root.getCacheValue(KEY);
        if (result == null) {
            synchronized (this) {
                result = (List<MetaObject>) root.getCacheValue(KEY);
                if (result == null) {
                    List<MetaObject> objects = getMetaObjects();
                    result = getMetaDataBySuper(metaDataName, objects);
                }
            }
        }

        return result;
    }

    /**
     * Lookup the specified class by name
     */
    public Class<?> loadClass(String className ) throws ClassNotFoundException {

        checkState();
        try {
            return getClass().getClassLoader().loadClass( className );
        } catch (ClassNotFoundException e) {
            throw new ClassNotFoundException("Specified Java Class [" + className + "] was not found: " + e.getMessage(), e);
        }
    }

    /**
     * Unloads the MetaDataLoader with enhanced state management
     */
    public void destroy() {
        if (loadingState.isDestroyed()) {
            throw new IllegalStateException("MetaDataLoader [" + getName() + "] was already destroyed!");
        }

        if (loaderOptions.isVerbose()) {
            log.info("Destroying the [" + getName() + "] MetaDataLoader");
        }

        try {
            root.clearChildren();

            loadingState.forceTransition(LoadingState.Phase.DESTROYED);

            if (loaderOptions.isVerbose()) {
                log.info("Successfully destroyed MetaDataLoader [" + getName() + "]");
            }

        } catch (Exception e) {
            loadingState.setError(e);
            log.error("Error during destruction of MetaDataLoader [" + getName() + "]", e);
            throw new RuntimeException("Failed to destroy MetaDataLoader [" + getName() + "]", e);
        }
    }

    public boolean isDestroyed() {
        return loadingState.isDestroyed();
    }

    ////////////////////////////////////////////////////
    // MISC METHODS

    public String toString() {
        return getClass().getSimpleName() + "[" + getSubType() + ":" + getName() + "]";
    }

}
