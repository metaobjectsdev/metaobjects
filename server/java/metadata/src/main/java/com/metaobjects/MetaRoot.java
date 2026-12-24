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
package com.metaobjects;

import com.metaobjects.field.MetaField;
import com.metaobjects.object.MetaObject;
import com.metaobjects.registry.MetaDataRegistry;
import com.metaobjects.validator.MetaValidator;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.List;

/**
 * MetaRoot — the tree-root node for a loaded metadata document.
 *
 * <p>Type: {@code metadata}, subType: {@code root}. Mirrors the TypeScript
 * {@code MetaRoot} class; extends {@link MetaData} directly with no model
 * wrapper or metaOf() indirection.</p>
 *
 * <p>As of H3a Task 4, {@code MetaDataLoader} is a plain class (no longer a
 * {@link MetaData}) that <em>produces</em> a {@code MetaRoot}. The MetaRoot is
 * the actual tree-root node — all loaded objects/fields attach as its children.
 * The loader registers itself on the root via {@link #setLoader}, so that
 * {@link MetaData#getLoader()} (which walks up to the root) can still hand
 * back the owning loader for every node in the tree.</p>
 *
 * @author Doug Mealing
 * @version 6.0.0
 * @since H3a
 * @see MetaData#TYPE_METADATA
 * @see MetaData#SUBTYPE_ROOT
 * @see com.metaobjects.loader.MetaDataLoader
 */
public class MetaRoot extends MetaData implements com.metaobjects.database.PhysicalNamingHolder {

    private static final Logger log = LoggerFactory.getLogger(MetaRoot.class);

    /**
     * The MetaDataLoader that produced and owns this root node.
     * Set by the loader during construction; allows {@link MetaData#getLoader()}
     * to resolve the owning loader by walking up to the root.
     */
    private transient com.metaobjects.loader.MetaDataLoader owningLoader;

    /**
     * True when the root's name was synthesized from an empty/null loader name
     * (cross-port parity: TS / C# / Python all treat "no authored package" as
     * absence, never as a literal "root" package). Set by {@link
     * com.metaobjects.loader.MetaDataLoader} when it falls back to the
     * sentinel; the canonical serializer reads this to suppress emission of a
     * spurious top-level {@code package} key.
     */
    private transient boolean synthesizedName = false;

    // metadata.root accepts the same top-level children as metadata.base; it is
    // the concrete tree-root produced by MetaDataLoader. Its registration is wired
    // into the ServiceLoader bootstrap (CoreTypeMetaDataProvider), invoked on first
    // MetaDataRegistry.getInstance() — including isolated registries created via
    // MetaDataRegistry.createWithCoreProviders(). A self-registering static{} block
    // here is intentionally absent: bootstrapping the registry from this class's
    // <clinit> created a class-init cycle (see the matching note in MetaData).

    /**
     * Registers the metadata.root type with the supplied registry.
     * Invoked via CoreTypeMetaDataProvider on the ServiceLoader bootstrap.
     *
     * @param registry the registry to register with
     */
    public static void registerTypes(MetaDataRegistry registry) {
        try {
            // ADR-0006 Rule 1 — a bare `metadata:` YAML key fuses to `metadata.root`.
            // Register the default subType UNCONDITIONALLY, before the type-registration
            // idempotency guard below. Otherwise, when the metadata.root TYPE is already
            // registered (e.g. a fresh runtime MetaDataLoader bootstrap, or a registry
            // pre-seeded on another path), this method returned early and never set the
            // default — so a bare `metadata:` root failed to desugar with
            // "type 'metadata' has no default subType".
            registry.setDefaultSubType(TYPE_METADATA, SUBTYPE_ROOT);
            // Idempotent: skip if metadata.root is already registered (the
            // provider may run against a registry that already has it).
            if (registry.isRegistered(TYPE_METADATA, SUBTYPE_ROOT)) {
                return;
            }
            // FR-033 (sub-step B2b) — metadata.root is the document-root WRAPPER, not
            // declared in any spec/metamodel/*.json provider file (both this port and
            // the TS reference HAND-CODE the root; it is the single documented
            // hand-coded exception to the JSON-sourced model). The manifest's
            // STRUCTURAL children block must byte-match the cross-port golden:
            // description "Root metadata document" and EXACTLY the four genuinely-open
            // structural wildcards core itself registers — object / field / validator /
            // template (mirrors the TS reference core-types.ts
            // `def(TYPE_METADATA, SUBTYPE_ROOT, "Root metadata document",
            // [wildcard(TYPE_OBJECT), wildcard(TYPE_FIELD), wildcard(TYPE_VALIDATOR),
            // wildcard(TYPE_TEMPLATE)])`. A `requirement` child is admitted by the
            // requirements pack (requirement.json `extends`, applied by
            // RequirementTypesMetaDataProvider), beside the entities it describes. The
            // previously-registered
            // view/identity/relationship/layout STRUCTURAL root wildcards are removed
            // to match the strict contract.
            //
            // The any-attr wildcard (attr/"*"/"*") is RETAINED: it is NOT a structural
            // child (the emitter classifies attr-typed wildcards into the attrs facet,
            // not the children graph, so root still emits attrs:[] and the four
            // children — byte-identical to the golden), and the Java loader runtime
            // legitimately attaches metadata attributes directly to the loader root
            // node (e.g. document-level attrs via MetaRoot.addMetaAttr). Dropping it
            // would break that runtime capability without changing the manifest.
            registry.registerType(MetaRoot.class, def -> def
                .type(TYPE_METADATA).subType(SUBTYPE_ROOT)
                .description("Root metadata document")
                .optionalChild(MetaObject.TYPE_OBJECT, "*", "*")
                .optionalChild(MetaField.TYPE_FIELD, "*", "*")
                .optionalChild(MetaValidator.TYPE_VALIDATOR, "*", "*")
                .optionalChild(com.metaobjects.template.TemplateConstants.TYPE_TEMPLATE, "*", "*")
                .optionalChild(com.metaobjects.attr.MetaAttribute.TYPE_ATTR, "*", "*")
            );
            log.debug("Registered MetaRoot type (metadata.root) with unified registry");
        } catch (Exception e) {
            log.error("Failed to register MetaRoot type with unified registry", e);
        }
    }

    /**
     * Constructs a MetaRoot with the given fully-qualified name.
     *
     * @param name the fully-qualified name of this root node (e.g. the package
     *             or document identifier)
     */
    public MetaRoot(String name) {
        super(TYPE_METADATA, SUBTYPE_ROOT, name);
    }

    /**
     * Returns the MetaDataLoader that produced this root, or {@code null} if
     * this root was constructed without a loader.
     *
     * @return the owning loader, or {@code null}
     */
    @Override
    public com.metaobjects.loader.MetaDataLoader getLoader() {
        return owningLoader;
    }

    /**
     * Associates this root with the loader that produced it.
     * Called by {@link com.metaobjects.loader.MetaDataLoader} during construction.
     *
     * @param loader the owning loader
     */
    public void setLoader(com.metaobjects.loader.MetaDataLoader loader) {
        this.owningLoader = loader;
    }

    /** True when this root's name is the synthesized sentinel (no authored package). */
    public boolean hasSynthesizedName() {
        return synthesizedName;
    }

    /** Loader-only: mark this root as having a synthesized (non-authored) name. */
    public void markSynthesizedName() {
        this.synthesizedName = true;
    }

    /**
     * ADR-0058 — the project's physical-naming rules ({@code naming} in
     * {@code .metaobjects/config.json}). Set by the project-aware load (the CLI-equivalent
     * load path through {@code SourceResolver}/{@code NeutralConfig}, or a classpath-runtime
     * loader told where that file lives); read by every resolver through
     * {@link com.metaobjects.database.PhysicalNaming#of(MetaData)}. A tree loaded with no
     * project keeps the default.
     */
    private transient com.metaobjects.database.PhysicalNaming physicalNaming =
        com.metaobjects.database.PhysicalNaming.DEFAULT;

    /** The project's physical-naming rules for this tree. Never {@code null}. */
    public com.metaobjects.database.PhysicalNaming getPhysicalNaming() {
        return physicalNaming;
    }

    /**
     * Sets the project's physical-naming rules on this root. Called by the project-aware
     * load path once {@code .metaobjects/config.json} (or its default) is resolved; never a
     * bare rule value threaded through a generator arg or a runtime setter (ADR-0058 removed
     * every one of those).
     */
    public void setPhysicalNaming(com.metaobjects.database.PhysicalNaming physicalNaming) {
        this.physicalNaming = (physicalNaming != null)
            ? physicalNaming
            : com.metaobjects.database.PhysicalNaming.DEFAULT;
    }

    /**
     * ADR-0019 Amendment 2 — the project's wire-format setting ({@code wire} in
     * {@code .metaobjects/config.json}), set by the same project-aware load that sets the
     * physical-naming rules and read by codegen through
     * {@link com.metaobjects.config.WireFormat#of(MetaData)}. A tree loaded with no project keeps
     * the {@code native} default.
     */
    private transient com.metaobjects.config.WireFormat wireFormat =
        com.metaobjects.config.WireFormat.DEFAULT;

    /**
     * The project's enum storage defaults ({@code enums} in {@code .metaobjects/config.json}),
     * set by the same project-aware load as the naming rules and read through
     * {@link com.metaobjects.config.EnumDefaults#of(MetaData)}. A tree loaded with no project has none.
     */
    private transient com.metaobjects.config.EnumDefaults enumDefaults =
        com.metaobjects.config.EnumDefaults.DEFAULT;

    /**
     * The project's {@code api} block ({@code api.pagination}, {@code api.unknownFields}), set by
     * the same project-aware load and read through {@link com.metaobjects.config.ApiSettings#of(MetaData)}.
     * A tree loaded with no project has no page size and refuses undeclared body keys.
     */
    private transient com.metaobjects.config.ApiSettings apiSettings =
        com.metaobjects.config.ApiSettings.DEFAULT;

    /** The project's {@code api} settings for this tree. Never {@code null}. */
    public com.metaobjects.config.ApiSettings getApiSettings() {
        return apiSettings;
    }

    /** Sets the project's {@code api} settings on this root ({@code null} restores the default). */
    public void setApiSettings(com.metaobjects.config.ApiSettings apiSettings) {
        this.apiSettings = (apiSettings != null) ? apiSettings : com.metaobjects.config.ApiSettings.DEFAULT;
    }

    /** Whether the project sets {@code tenancy} (ADR-0072), set by the same project-aware load. */
    private transient boolean tenancySet;

    /** Whether the project sets {@code tenancy}: the generators that read and write rows then refuse. */
    public boolean isTenancySet() {
        return tenancySet;
    }

    /** Records whether the project sets {@code tenancy}. */
    public void setTenancySet(boolean tenancySet) {
        this.tenancySet = tenancySet;
    }

    /** Whether the project lists {@code appendOnly} objects (ADR-0074), set by the same project-aware load. */
    private transient boolean appendOnlySet;

    /** Whether the project lists {@code appendOnly} objects: the generators that read and write rows then refuse. */
    public boolean isAppendOnlySet() {
        return appendOnlySet;
    }

    /** Records whether the project lists {@code appendOnly} objects. */
    public void setAppendOnlySet(boolean appendOnlySet) {
        this.appendOnlySet = appendOnlySet;
    }

    /**
     * The project's {@code rules} block (ADR-0066), set by the same project-aware load. The service
     * generators read {@code rules.permissions.names} from it. A tree loaded with no project takes the defaults.
     */
    private transient com.metaobjects.config.RulesSettings rulesSettings =
        com.metaobjects.config.RulesSettings.DEFAULT;

    /** The project's {@code rules} settings for this tree. Never {@code null}. */
    public com.metaobjects.config.RulesSettings getRulesSettings() {
        return rulesSettings;
    }

    /** Sets the project's {@code rules} settings on this root ({@code null} restores the default). */
    public void setRulesSettings(com.metaobjects.config.RulesSettings rulesSettings) {
        this.rulesSettings = (rulesSettings != null) ? rulesSettings : com.metaobjects.config.RulesSettings.DEFAULT;
    }

    public com.metaobjects.config.EnumDefaults getEnumDefaults() {
        return enumDefaults;
    }

    public void setEnumDefaults(com.metaobjects.config.EnumDefaults enumDefaults) {
        this.enumDefaults = (enumDefaults != null) ? enumDefaults : com.metaobjects.config.EnumDefaults.DEFAULT;
    }

    /**
     * The project's {@code migrate} schema settings, set by the same project-aware load as the
     * naming rules and read through {@link com.metaobjects.config.MigrateSettings#of(MetaData)}.
     */
    private transient com.metaobjects.config.MigrateSettings migrateSettings =
        com.metaobjects.config.MigrateSettings.DEFAULT;

    public com.metaobjects.config.MigrateSettings getMigrateSettings() {
        return migrateSettings;
    }

    public void setMigrateSettings(com.metaobjects.config.MigrateSettings migrateSettings) {
        this.migrateSettings = (migrateSettings != null) ? migrateSettings : com.metaobjects.config.MigrateSettings.DEFAULT;
    }

    /** The project's wire-format setting for this tree. Never {@code null}. */
    public com.metaobjects.config.WireFormat getWireFormat() {
        return wireFormat;
    }

    /** Sets the project's wire-format setting on this root ({@code null} restores the default). */
    public void setWireFormat(com.metaobjects.config.WireFormat wireFormat) {
        this.wireFormat = (wireFormat != null) ? wireFormat : com.metaobjects.config.WireFormat.DEFAULT;
    }

    /**
     * FR-023 — what this project's metadata dependencies resolved to (the imported packages and the
     * scope predicates). Set by the project-aware load; read by codegen through
     * {@link #getDependencySet()} to exclude imported objects. A tree
     * loaded with no project keeps the empty set, under which nothing is imported.
     */
    private transient com.metaobjects.config.DependencySet dependencySet =
        com.metaobjects.config.DependencySet.EMPTY;

    /** The project's resolved dependencies for this tree. Never {@code null}. */
    public com.metaobjects.config.DependencySet getDependencySet() {
        return dependencySet;
    }

    /** Sets the project's resolved dependencies on this root ({@code null} restores the empty set). */
    public void setDependencySet(com.metaobjects.config.DependencySet dependencySet) {
        this.dependencySet = (dependencySet != null) ? dependencySet : com.metaobjects.config.DependencySet.EMPTY;
    }

    /**
     * The resolution keys (FQNs) of the top-level nodes only REFERENCE sources declare
     * ({@code {"path": ..., "reference": true}}). They load and resolve like any other node; no
     * generator emits them, because another run owns them. Set by the project-aware load.
     */
    private transient java.util.Set<String> referenceNodes = java.util.Set.of();

    /** The reference nodes of this tree; empty when no reference source was loaded. Never {@code null}. */
    public java.util.Set<String> getReferenceNodes() {
        return referenceNodes;
    }

    /** Sets the reference nodes ({@code null} restores the empty set). */
    public void setReferenceNodes(java.util.Set<String> referenceNodes) {
        this.referenceNodes = (referenceNodes != null) ? java.util.Set.copyOf(referenceNodes) : java.util.Set.of();
    }

    /**
     * The whole-model rules the load that built this tree registered, in registration order
     * ({@link com.metaobjects.registry.MetaDataRegistry#registerModelRule}). {@code verify}'s
     * model-rules gate runs them ({@link com.metaobjects.modelrules.ModelRulesCheck}).
     */
    private transient List<com.metaobjects.modelrules.RegisteredModelRule> modelRules = List.of();

    /** The model rules of this tree; empty when none was registered. Never {@code null}. */
    public List<com.metaobjects.modelrules.RegisteredModelRule> getModelRules() {
        return modelRules;
    }

    /** Sets the model rules ({@code null} restores the empty list). */
    public void setModelRules(List<com.metaobjects.modelrules.RegisteredModelRule> modelRules) {
        this.modelRules = (modelRules != null) ? List.copyOf(modelRules) : List.of();
    }

    /**
     * Returns all {@code object} children of this root node.
     *
     * @return list of MetaObject children; empty list if none
     */
    public List<MetaObject> objects() {
        // ADR-0039: the root node is never extended, so own children is the complete
        // set — no super chain to resolve. (Objects are declared directly under root.)
        return useCache("objects()", () -> getChildren(MetaObject.class, false));
    }

    /**
     * Returns all {@code field} children of this root node.
     * Root-level fields are rare but legal (e.g. shared abstract id fields).
     *
     * @return list of MetaField children; empty list if none
     */
    public List<MetaField> fields() {
        // ADR-0039: root is never extended — own children is the complete set.
        return useCache("fields()", () -> getChildren(MetaField.class, false));
    }

    /**
     * Finds an {@code object} child by name.
     *
     * @param name the object name to look up
     * @return the matching MetaObject, or {@code null} if not found
     */
    public MetaObject findObject(String name) {
        return useCache("findObject()", name, n -> {
            try {
                // ADR-0039: root is never extended — own child lookup is complete.
                return getChild(n, MetaObject.class, false);
            } catch (MetaDataNotFoundException e) {
                // ADR-0059 R7: a canonical value (pkg::Name, ::Name) matches by exact
                // resolution key; a bare name keeps its old meaning above.
                return com.metaobjects.loader.References.lookupCanonical(this, n);
            }
        });
    }
}
