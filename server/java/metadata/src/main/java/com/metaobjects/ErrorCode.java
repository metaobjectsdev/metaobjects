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

/**
 * Stable, language-neutral error codes — mirrors
 * {@code fixtures/conformance/ERROR-CODES.json} and the C# {@code ErrorCode} enum.
 *
 * <p>This is a <strong>closed</strong> set. Every member corresponds to an entry in
 * the shared conformance error-code registry. When a new code is added to
 * {@code ERROR-CODES.json} it must also be added here (and to the parallel C# and
 * TypeScript constants).</p>
 *
 * <p>Only the enum-validation path adopts coded exceptions in this phase. Other
 * call sites continue to throw {@link MetaDataException} with message-embedded codes
 * until they are migrated; the {@code ErrorCode} field on those exceptions remains
 * {@code null}.</p>
 *
 * @since 6.1.0
 */
public enum ErrorCode {

    /** The input is not valid JSON (parse failure before structural checks). */
    ERR_MALFORMED_JSON,

    /** The metadata document root is not a JSON object. */
    ERR_TOP_LEVEL_NOT_OBJECT,

    /**
     * The document's top-level wrapper key is a registered type other than
     * {@code metadata} / {@code metadata.root} (for example {@code object.entity} at
     * the top level without a surrounding {@code metadata:} wrapper).
     */
    ERR_ROOT_NOT_METADATA,

    /**
     * A child wrapper's BODY is not a JSON object. Distinct from
     * {@link #ERR_TOP_LEVEL_NOT_OBJECT}, which is about the document root — a code named
     * TOP_LEVEL cannot honestly describe a field three levels down, and this one was
     * borrowed for that until 1.0.5. Raised AFTER the wrapper key's type resolves, so a
     * bad key is still diagnosed as a bad key.
     */
    ERR_CHILD_NOT_OBJECT,

    /**
     * A structural child is placed under a parent whose registered child rules do not admit it
     * (the structural analogue of {@code ERR_UNKNOWN_ATTR}). Reported on the PARENT.
     */
    ERR_CHILD_NOT_ALLOWED,

    /** A node uses a type not registered in the registry. */
    ERR_UNKNOWN_TYPE,

    /** A node uses a subType not valid for its type. */
    ERR_UNKNOWN_SUBTYPE,

    /**
     * A document AUTHORS a {@code <type>.base} node. Every registered {@code base} subtype
     * is an abstract registry anchor — the shared root concrete subtypes inherit from, with
     * no runtime semantics of its own ({@code spec/metamodel/object.json} says so in as many
     * words: "not authored directly").
     *
     * <p>This port already refused the shape, but by ACCIDENT and with an unhelpful message:
     * its impl classes are {@code public abstract}, so instantiation failed with a raw
     * {@code NoSuchMethodException}-shaped cause. TypeScript, C# and Python accepted it
     * outright, so one document loaded on three ports and failed to load on two. The code
     * exists so all five now refuse it the same way, for the same stated reason.</p>
     */
    ERR_ABSTRACT_SUBTYPE_AUTHORED,

    /** A node omits subType and the type has no default subType. */
    ERR_MISSING_SUBTYPE,

    /** Two sibling nodes share the same name. */
    ERR_DUPLICATE_NAME,

    /** An extends/super reference names a node that does not exist. */
    ERR_UNRESOLVED_SUPER,

    /**
     * FR-024 (ADR-0029): a dotted extends ref resolved to a node whose type or
     * subtype does not match the extending node (a field may only extend a field
     * of the same subtype; an identity only an identity).
     */
    ERR_EXTENDS_TARGET_MISMATCH,

    /**
     * FR-024: an identity.* node has no name. Identities are named,
     * author-chosen (e.g. "id"), so the dotted by-name extends form can
     * address them. Vocabulary-only here until FR-024 Phase E (the Java
     * loader does not enforce the requirement yet).
     */
    ERR_IDENTITY_NAME_REQUIRED,

    /**
     * A {@code type.subType} declared with {@code maxOccurs} (e.g.
     * identity.primary, maxOccurs:1) appears more times than allowed under one
     * parent. The TS reference loader enforces it; other ports track the
     * vocabulary until they apply the singleton constraint.
     */
    ERR_TOO_MANY_OCCURRENCES,

    /**
     * FR-024: an identity.* on an object.projection lacks extends — a
     * projection identity is a pass-through of an entity identity.
     * Vocabulary-only here until FR-024 Phase E.
     */
    ERR_PROJECTION_IDENTITY_NOT_EXTENDED,

    /**
     * FR-024: identity key correspondence broken — an extended-identity field
     * has no local pass-through field extending it, or an explicit @fields
     * disagrees with the computed pass-through key. Vocabulary-only here
     * until FR-024 Phase E.
     */
    ERR_IDENTITY_KEY_MISMATCH,

    /**
     * FR-024 (ADR-0028): a source.* on an object.projection has a writable
     * @kind (table, or @kind omitted which defaults to table) — projection
     * sources must be read-only kinds. Vocabulary-only here until FR-024
     * Phase E.
     */
    ERR_PROJECTION_SOURCE_WRITABLE,
    ERR_PROJECTION_INHERITED_SOURCE,

    /** A child node type/subType is not permitted under its parent. */
    ERR_INVALID_SUBTYPE_CHILD,

    /** An attribute name is not declared on the node's type. */
    ERR_UNKNOWN_ATTR,

    /**
     * A reserved structural keyword ({@code name}, {@code package}, {@code extends},
     * {@code abstract}, {@code overlay}, {@code isArray}, {@code children}, {@code value})
     * was written as an {@code @}-prefixed attribute in canonical JSON.
     * The rule is unconditional — write the key bare.
     */
    ERR_RESERVED_ATTR,

    /** A required attribute is absent from the node. */
    ERR_MISSING_REQUIRED_ATTR,

    /** An attribute value fails its declared schema (type/range). */
    ERR_BAD_ATTR_VALUE,

    /** A {@code @renamedFrom} old name is in use now, or two items claim it (ADR-0076). */
    ERR_RENAMED_FROM_IN_USE,

    /** A {@code @renamedFrom} old name belongs to another object: a move is not a rename (ADR-0076). */
    ERR_RENAMED_FROM_OTHER_OWNER,

    /** A layout @defaultSortField names a field absent from the entity. */
    ERR_BAD_DEFAULT_SORT_FIELD,

    /** Provider composition has a dependency cycle. */
    ERR_PROVIDER_DEPENDENCY_CYCLE,

    /** Two providers in a composition share the same id. */
    ERR_PROVIDER_DUPLICATE_ID,

    /** A provider declares a dependency id with no matching provider. */
    ERR_PROVIDER_MISSING_DEPENDENCY,

    /** A provider extend redefines an attr another provider already declared. */
    ERR_PROVIDER_ATTR_CONFLICT,

    /**
     * ADR-0062: a provider declares an attribute name another provider already declares on
     * the type it inherits from (or on a subtype that inherits from it).
     */
    ERR_PROVIDER_ATTR_SHADOW,

    /**
     * ADR-0050: a provider tried to project a REQUIRED attribute onto a type it does
     * not own (via extends). Projection is optional-only — a required attr registered
     * this way disappears silently whenever that provider is composed out, taking its
     * validation rule with it. Declare it with the type instead.
     */
    ERR_EXTEND_REQUIRED_ATTR,

    /** A node violates a subtype composition rule. */
    ERR_SUBTYPE_RULE_VIOLATION,

    /** An overlay node has no existing target to merge into. */
    ERR_OVERLAY_NO_TARGET,

    /** The YAML metadata input is not valid YAML, or cannot be desugared. */
    ERR_MALFORMED_YAML,

    /**
     * A YAML 1.2 silent type coercion produced a value whose runtime type differs from
     * the attribute's declared valueType (e.g. an unquoted {@code column: TRUE} parsed
     * as boolean for a string-typed attr). Emitted only by the YAML loader; canonical
     * JSON is unaffected.
     */
    ERR_YAML_COERCION,

    /** A field origin (passthrough/aggregate) declares an invalid path or attribute. */
    ERR_INVALID_ORIGIN,

    /**
     * FR-024 (ADR-0029): an implicit (omitted-{@code @via}) origin path is ambiguous —
     * more than one single-hop relationship leads from the base entity to the
     * {@code @from}/{@code @of} entity, or a projection's base entity cannot be derived
     * because its fields extend multiple entities and no extended identity anchors the
     * base. Vocabulary-only here until FR-024 Phase E (the Java loader does not run
     * the inference yet).
     */
    ERR_AMBIGUOUS_PATH,

    /**
     * FR-024 (ADR-0029): origin cardinality contract broken — a passthrough
     * {@code @via} path crosses a to-many hop (row-multiplying passthrough — you meant
     * aggregate), or an aggregate {@code @via} path is to-one at every hop (you meant
     * passthrough). Vocabulary-only here until FR-024 Phase E.
     */
    ERR_ORIGIN_CARDINALITY,

    /**
     * FR-024 (ADR-0029 decision 7): a field declares both an entity-nested extends
     * (shape lineage) and an {@code origin.passthrough @from} (data lineage) and they
     * disagree — the resolved {@code @from} target is not the field's resolved extends
     * target (nor anywhere on its extends chain). Host-agnostic (projections, entities,
     * values); aggregates and top-level abstract extends targets are never judged.
     * Vocabulary-only here until FR-024 Phase E (the Java loader does not run the
     * agreement check yet).
     */
    ERR_EXTENDS_ORIGIN_MISMATCH,

    /**
     * #185: a field carrying {@code origin.passthrough @from: "Entity.field"} declares a
     * {@code field.<subType>} or array-ness that differs from its resolved source field —
     * a passthrough forwards the value unchanged, so the type must be identical. Host-agnostic
     * (projections, entities, values, and the FR-015 stored-proc parameter refs the retired
     * {@code ERR_PARAMETER_REF_PASSTHROUGH_TYPE_MISMATCH} used to cover). Nullability is NOT
     * judged. Opt out of a deliberate type change with {@code @convert: true} (acknowledgement
     * only — no generated cast).
     */
    ERR_PASSTHROUGH_TYPE_MISMATCH,

    /**
     * FR-024 (spec §7): an object.entity field carrying an origin.* child is derived
     * (read-only) and must be providable — the entity must declare at least one source
     * with a read-only kind (view/materializedView/storedProc/tableFunction) to carry
     * it; table-only or source-less entities with origin-bearing fields error.
     * Projections and object.value hosts are exempt. Vocabulary-only here until
     * FR-024 Phase E.
     */
    ERR_DERIVED_FIELD_NO_READ_SOURCE,

    /** FR-024 (ADR-0028) hard cutover: an entity's PRIMARY source has a read-only @kind —
     *  read-only kinds are legal only in non-primary roles; a derived read model is an
     *  object.projection. Vocabulary-only here until Phase-E validation parity. */
    ERR_ENTITY_PRIMARY_SOURCE_READONLY,

    /**
     * FR-017: a M:N relationship's slim vocabulary is invalid — {@code @through} does not
     * name a junction declaring two {@code identity.reference} children, {@code @sourceRefField}
     * does not match one of them, or a M:N-only attr is set on a non-M:N relationship;
     * OR a relationship's {@code @objectRef} does not resolve to any object in the tree.
     */
    ERR_INVALID_RELATIONSHIP,

    /**
     * An {@code identity.reference} {@code @references} names an FK target object that
     * does not resolve to any object in the loaded tree (a dangling cross-reference).
     */
    ERR_INVALID_REFERENCE,

    /** A template declares a @payloadRef that does not resolve, or @requiredSlots that are not fields. */
    ERR_INVALID_TEMPLATE,

    /** A {@code template.prompt}'s @payloadRef object reaches a credential field ({@code @secret} or {@code view.password}). */
    ERR_PROMPT_PAYLOAD_CREDENTIAL,

    /** ADR-0075: an entry in a {@code group.views} {@code @views} list does not resolve to an effective field or {@code field.view}. */
    ERR_GROUP_VIEW_UNRESOLVED,

    /** ADR-0075: an entry in a {@code group.views} {@code @views} list matches more than one target on the owning object. */
    ERR_GROUP_VIEW_AMBIGUOUS,

    /** ADR-0075: a {@code group.views}'s {@code extends} resolves to a node that is not a group. */
    ERR_GROUP_EXTENDS_NOT_GROUP,

    /** ADR-0075: a {@code group.views}'s {@code extends} chain forms a cycle. */
    ERR_GROUP_EXTENDS_CYCLE,

    /** ADR-0075: section entries in {@code group.views} {@code @views} form a nesting cycle. */
    ERR_GROUP_NESTING_CYCLE,

    /** Screens flows: an {@code @opens} attribute names no place, or a place of an object that is not drawn. */
    ERR_PLACE_UNRESOLVED,
    /** Build-time verify: a template variable references a field the payload does not declare. */
    ERR_VAR_NOT_ON_PAYLOAD,

    /** Codegen (ADR-0044): two value-object FQNs in one payload artifact derive the same emitted
     *  record name even after package-qualification. Peer of ERR_VAR_NOT_ON_PAYLOAD. */
    ERR_PAYLOAD_NAME_COLLISION,

    /** Build-time verify: a template partial does not resolve in the configured provider. */
    ERR_PARTIAL_UNRESOLVED,

    /** Build-time verify (warning): a template's declared @requiredSlots slot is never referenced. */
    ERR_REQUIRED_SLOT_UNUSED,

    /**
     * Build-time verify: a template declares @requiredTags but its text omits a required
     * output tag's opening or closing form.
     */
    ERR_OUTPUT_TAG_MISSING,

    /** Build-time verify (ADR-0061, Jinja, Python and TypeScript only): a reference the check cannot settle statically. */
    ERR_TEMPLATE_NOT_STATIC,

    /** Build-time verify (ADR-0061, Jinja, Python and TypeScript only): the template body does not parse. */
    ERR_TEMPLATE_SYNTAX,

    /** Verify and render (ADR-0061): a body written for an engine this port does not ship (Jinja, here). */
    ERR_TEMPLATE_ENGINE_UNSUPPORTED,

    /** A dataGrid @filter references a non-filterable field or uses a disallowed op. */
    ERR_BAD_ATTR_FILTER,

    /** @storage "flattened" cannot be combined with isArray=true. */
    ERR_STORAGE_FLATTENED_ARRAY,

    /** @flattenedColumnPrefix on a field.object whose @storage is not "flattened" (absent is jsonb). */
    ERR_FLATTENED_COLUMN_PREFIX_WITHOUT_FLATTENED_STORAGE,
    ERR_ENUM_VALUE_EXCEEDS_MAX_LENGTH,
    ERR_ENUM_MAX_LENGTH_WITH_INT_VALUE_MAP,
    ERR_SEQUENCE_WITHOUT_INCREMENT,
    ERR_SEQUENCE_START_OUT_OF_RANGE,
    /** A CHECK-generating validator or field.enum sets @dbCheck: false and @constraintName. */
    ERR_CONSTRAINT_NAME_WITHOUT_CHECK,
    /** A cross-field validator (enforced only by its CHECK) sets @dbCheck: false. */
    ERR_CROSS_FIELD_WITHOUT_CHECK,
    /** A field sets both @default (a plain value) and @dbDefault (a SQL expression). */
    ERR_DEFAULT_AND_DB_DEFAULT,

    /** @storage was set on a field that has no @objectRef. */
    ERR_STORAGE_WITHOUT_OBJECT_REF,

    /** ADR-0013: a field.object declares no @objectRef (use @dbColumnType: jsonb for an open map). */
    ERR_OBJECT_FIELD_WITHOUT_OBJECT_REF,

    /**
     * ADR-0042: a {@code field.object} / {@code field.map} {@code @objectRef} does not
     * resolve to any object in the loaded tree (a dangling target). The ref resolves
     * package-locally when bare (the referrer's package, else a root-level object) and
     * exactly when FQN — a bare cross-package ref no longer binds elsewhere. The
     * required-attr pass owns absence ({@code ERR_OBJECT_FIELD_WITHOUT_OBJECT_REF});
     * this code fires only when {@code @objectRef} is present but resolves to nothing.
     */
    ERR_UNRESOLVED_OBJECT_REF,

    /**
     * spec/metamodel-definitions.md: an attribute carrying the reference facet ({@code ref})
     * names a node that resolves to nothing. The facet's default code when it names no
     * {@code errorCode}.
     */
    ERR_REF_UNRESOLVED,

    /**
     * spec/metamodel-definitions.md: an attribute carrying the reference facet ({@code ref})
     * names a node of the wrong type or subtype. The facet's default code when it names no
     * {@code errorCode}.
     */
    ERR_REF_WRONG_KIND,

    /** ADR-0070: a grant names a resource of another system than its role's. */
    ERR_GRANT_CROSSES_SYSTEM,

    /** ADR-0070: an app's {@code @runsAs} names a role of another system than its own. */
    ERR_RUNSAS_OTHER_SYSTEM,

    /** ADR-0070: a role's or grant's {@code @credential} names a credential of another system. */
    ERR_CREDENTIAL_OTHER_SYSTEM,

    /** ADR-0070: a {@code grant.api @operations} entry is not an operation of the API in {@code @api}. */
    ERR_GRANT_OPERATION_UNKNOWN,

    /** ADR-0070 Amendment 9: an {@code app.job}'s {@code @onMessages} or {@code @onFiles} names another system's resource. */
    ERR_TRIGGER_OTHER_SYSTEM,

    /** ADR-0070 Amendment 9: a {@code role.service}'s {@code @holds} names a token whose {@code @heldBy} does not name its system. */
    ERR_TOKEN_NOT_HELD_BY_SYSTEM,

    /** An object declares source nodes but none has role=primary. */
    ERR_SOURCE_NO_PRIMARY,

    /** An object declares more than one source node with role=primary. */
    ERR_SOURCE_MULTIPLE_PRIMARY,

    /** Phase-1 metadata-source-resolution: a {@code path} source declared in {@code .metaobjects/config.json} does not exist on disk. */
    ERR_SOURCE_UNRESOLVED,

    /** Phase-1 metadata-source-resolution: a declared source kind ({@code resource} or {@code package}) is not supported by this toolchain. */
    ERR_SOURCE_KIND_UNSUPPORTED,

    /** Phase-1 metadata-source-resolution: a {@code scope} include/exclude package pattern is malformed (empty pattern or empty {@code ::} segment). */
    ERR_SCOPE_PATTERN_INVALID,

    /** Phase-1 metadata-source-resolution: no metadata collection was discovered — no config declaring {@code sources}, and no default {@code metaobjects/} directory. */
    ERR_COLLECTION_NOT_FOUND,

    /**
     * FR-043 — {@code .metaobjects/config.json}'s {@code libraries} names a shipped library
     * or layer this build does not have. Refused with the available tokens rather than
     * skipped: skipped, it resurfaces as {@code ERR_UNRESOLVED_SUPER} against the adopter's
     * own metadata, which is the wrong place to send someone looking.
     */
    ERR_UNKNOWN_LIBRARY,

    /**
     * FR-043: a node is declared by BOTH an adopter's own metadata and a shipped library
     * the project opts into — the {@code meta eject} copy with the library still named in
     * {@code libraries}. The two merge silently and ASYMMETRICALLY: additions take,
     * deletions do not, because the library still declares what was removed.
     *
     * <p>Raised by the TypeScript SDK's load path; registered in every port so the shared
     * corpus list stays one set.</p>
     */
    ERR_LIBRARY_PACKAGE_COLLISION,

    /**
     * FR-043: a NEW top-level node is declared into a package a shipped library owns while
     * that library is opted in — a later release of the library may ship a node of that
     * name and merge into it. {@code overlay: true} on one of the library's OWN nodes is
     * the documented amendment door and is untouched.
     */
    ERR_LIBRARY_PACKAGE_NOT_OWNED,

    /** FR-023: a declared dependency's transport could not locate a directory holding {@code metaobjects.pkg.json}. Raised by {@code meta deps sync}/{@code check}; registered here so the shared list stays one set. */
    ERR_DEPENDENCY_UNRESOLVED,

    /** FR-023: a dependency's {@code metaobjects.pkg.json} fails its schema, names a different dependency, or points at a missing or hash-mismatched artifact. */
    ERR_DEPENDENCY_MANIFEST_INVALID,

    /** FR-023: the committed snapshot does not match {@code .metaobjects/deps.lock.json} (lock missing, entry missing or extra, artifact missing, or hash mismatch) — run {@code meta deps sync}. */
    ERR_DEPENDENCY_SNAPSHOT_STALE,

    /** FR-023: two dependencies export the same fully-qualified node. */
    ERR_DEPENDENCY_NODE_COLLISION,

    /** FR-023: a local top-level node is declared into a package owned by a dependency. */
    ERR_DEPENDENCY_PACKAGE_NOT_OWNED,

    /**
     * A {@code template.*} is declared only in reference sources
     * ({@code {"path": ..., "reference": true}}): its parser and payload type would be generated
     * by nobody, so the load refuses it.
     */
    ERR_REFERENCE_SOURCE_TEMPLATE,

    /** FR-023: a dependency's {@code metamodelVersion} major differs from this toolchain's. */
    ERR_DEPENDENCY_METAMODEL_INCOMPATIBLE,

    /** FR-023: {@code meta deps check} found the installed dependency differs from the committed snapshot. Raised by the check command; registered so the shared list stays one set. */
    ERR_DEPENDENCY_UPSTREAM_DRIFT,

    /**
     * FR-016 / ADR-0018: a {@code source.rdb} declares a kind-aware physical-name
     * alias ({@code @view} / {@code @materializedView} / {@code @proc} /
     * {@code @function}) that does not match its {@code @kind}. The legacy
     * {@code @table}-for-non-table case warns rather than errors.
     */
    ERR_PHYSICAL_NAME_KIND_MISMATCH,

    /**
     * FR-016 / ADR-0018: a {@code source.rdb} declares two or more kind-aware
     * physical-name aliases at once (e.g. both {@code @table} and {@code @view}).
     * Exactly one is permitted.
     */
    ERR_PHYSICAL_NAME_MULTIPLE,

    /**
     * FR-013: a field with {@code @readOnly: true} is the target of an
     * {@code identity.primary} with {@code @generation: "assigned"}. The
     * application has no path to populate the identity value.
     */
    ERR_MUTABILITY_AUTOSET_CONFLICT,

    ERR_MUTABILITY_DOWNGRADE,

    ERR_READONLY_ASSIGNED_PRIMARY,

    /**
     * FR-013: a concrete entity declares {@code @readOnly: false} on a field
     * whose extends-chain parent declares {@code @readOnly: true}. Read-only-ness
     * can only be upgraded, never downgraded.
     */

    /** FR-015: source.rdb @parameterRef names an object that does not exist. */
    ERR_PARAMETER_REF_UNRESOLVED,

    /** FR-015: source.rdb @parameterRef references an object.entity (not object.value). */
    ERR_PARAMETER_REF_NOT_VALUE_OBJECT,

    /** FR-015: source.rdb @parameterRef set on a non-callable kind (table/view/materializedView). */
    ERR_PARAMETER_REF_ON_NON_CALLABLE_KIND,

    // #185: ERR_PARAMETER_REF_PASSTHROUGH_TYPE_MISMATCH RETIRED — the narrow FR-015 parameter-ref
    // passthrough type check is generalized by the universal ERR_PASSTHROUGH_TYPE_MISMATCH (above),
    // which validateOrigins already applies to every origin.passthrough (value hosts included).

    /** FR-014: object.entity @discriminator names a field that does not exist on the entity. */
    ERR_DISCRIMINATOR_FIELD_NOT_FOUND,

    /** FR-014: two subtypes of the same root claim the same @discriminatorValue. */
    ERR_DISCRIMINATOR_VALUE_DUPLICATE,

    /** FR-014: a concrete subtype of a @discriminator-bearing root is missing @discriminatorValue. */
    ERR_DISCRIMINATOR_VALUE_MISSING,

    /** FR-014: @discriminatorValue is not a member of an enum discriminator's @values, or fails the field's coercion. */
    ERR_DISCRIMINATOR_VALUE_TYPE_MISMATCH,

    /**
     * Two contributing files set the same {@code @attr} on the same node to
     * different non-empty values during overlay merge (FR5c). Envelope is
     * {@code format: "merged"} with both contributors listed.
     */
    ERR_MERGE_CONFLICT,

    /**
     * SP-H Unit9 — a field carries {@code @filterable: true} but its subtype has
     * no filter-operator band (e.g. {@code field.object}). Generating a filter
     * for it would emit an empty operator set — a route that rejects every request.
     */
    ERR_FILTERABLE_UNSUPPORTED_SUBTYPE,

    /**
     * #335 Half B — a field carries {@code @sortable: true} but is an array or
     * its subtype has no filter-operator band (e.g. {@code field.object}), the
     * same subtype-support signal {@code @filterable} uses. Generating a sort
     * entry for it would emit an ORDER BY no dialect can execute.
     */
    ERR_SORTABLE_UNSUPPORTED_SUBTYPE,

    /**
     * #335 Half A — a whole-object {@code @agg:collect} (no {@code @of}; the carrying
     * {@code field.object} rolls related rows up as its declared {@code @objectRef} value
     * object) is malformed: the carrier is not a {@code field.object} with {@code @objectRef},
     * {@code @via} is absent, {@code @distinct} is declared (refused — a no-op whenever the
     * value object carries the primary key), an {@code @orderBy} key does not resolve against
     * the {@code @via} TERMINAL entity, or a member's declared type disagrees with the matched
     * terminal field's. Distinct from {@code ERR_INVALID_ORIGIN} so a conformance fixture can
     * tell this arm from a loader that still requires {@code @of}.
     */
    ERR_COLLECT_WHOLE_OBJECT,

    /**
     * #335 Half A — a whole-object {@code @agg:collect}'s value-object member has no
     * matching field (by name) on the {@code @via} terminal entity. The lowering
     * projects exactly the declared members; failing open here is how #270 turned a
     * curated value object into the full entity.
     */
    ERR_COLLECT_MEMBER_UNRESOLVED,

    /**
     * ADR-0023 Decision 2: a registration ({@code register}/{@code extendType}/
     * {@code registerCommonAttribute}/{@code addConstraint}/{@code registerType}/
     * {@code setDefaultSubType}/{@code addGlobalChildRequirement}/{@code registerProviders})
     * was attempted against a registry that has been sealed after its agreed
     * metamodel-provider bootstrap. Made-up metamodel attributes/types are
     * structurally impossible: codegen cannot register post-bootstrap.
     */
    ERR_REGISTRY_SEALED,

    /**
     * Index-key resolution for {@code index.lookup} AND {@code identity.secondary}
     * (#342) — the key is {@code @fields} XOR {@code @expr}: neither declared, BOTH
     * declared ({@code @expr} is used INSTEAD of {@code @fields}), whichever is
     * declared supplies no key, or a named field does not exist on the owning
     * entity's effective (resolved, via {@code extends:}) field set.
     */
    ERR_INVALID_INDEX,
    /** Two fields of one stored object resolve to the same PHYSICAL column (snake_case folds
     *  {@code userId} and {@code userID} together, or two fields share an @column). */
    ERR_COLUMN_NAME_COLLISION,
    /** ADR-0077: two fields of one object resolve to the same effective JSON name
     *  (declared {@code @jsonName} or defaulted from {@code field.name}). */
    ERR_JSON_NAME_COLLISION,
    /** FR-039 — @status: retired declares @implementedBy. Refused rather than exempted:
     *  a retired capability has no implementation BY DEFINITION, so forbidding the
     *  attribute makes the dangling-reference class unreachable instead of tolerated. */
    ERR_REQUIREMENT_RETIRED_HAS_IMPLEMENTORS,
    /** FR-039 — @supersededBy on a requirement whose @status is not `retired`. */
    ERR_REQUIREMENT_SUPERSEDED_BY_NOT_RETIRED,

    /**
     * #195: an {@code origin.computed} {@code @expr} tree contains a node whose
     * kind/op/fn is not in the closed expression grammar (field/value refs,
     * comparisons sharing the filter op vocabulary, {@code isNull}/{@code isNotNull},
     * {@code and}/{@code or}/{@code not}, {@code coalesce}). Fail-closed per ADR-0023;
     * the detail names the offending token.
     */
    ERR_UNKNOWN_EXPR_NODE,

    /**
     * #195: an {@code origin.computed} {@code @expr} tree's inferred root type does
     * not equal the carrying field's declared {@code field.<subType>}. A computed
     * column's type is DERIVED from its expression, never asserted (no {@code @convert}
     * escape), so a mismatch is a hard load error (sibling of
     * {@code ERR_PASSTHROUGH_TYPE_MISMATCH}).
     */
    ERR_COMPUTED_TYPE_MISMATCH,

    /**
     * #208 (DDL-ownership escape valves, design doc §5 R1): a {@code source.rdb}
     * declares both {@code @sql} and {@code @unmanaged} — the two mutually
     * exclusive non-default states of one DDL-ownership axis (an author-supplied
     * body contradicts "someone else owns this DDL").
     */
    ERR_SQL_BODY_WITH_UNMANAGED,

    /**
     * #208 (design doc §5 R2): a {@code source.rdb} declares {@code @sql} with a
     * writable {@code @kind} ("table", the default) — {@code @sql} is legal only
     * on a read-only kind (view/materializedView/storedProc/tableFunction); a
     * writable table is either fully modeled or marked {@code @unmanaged}, never
     * opaque-bodied.
     */
    ERR_SQL_BODY_ON_WRITABLE_KIND,

    /**
     * #208 (design doc §5 R4/R5): a field carrying an {@code origin.*} (derived)
     * child — or, for an {@code object.projection}, a row-scope {@code @filter}
     * (#207) — lives under a host object that declares an {@code @sql} read
     * source. The synthesized derivation/filter and the author's verbatim SQL
     * body are two sources of truth for the same data.
     */
    ERR_ORIGIN_UNDER_SQL_BODY,

    /**
     * #246: a {@code field.enum} both extends a shared package-level abstract
     * enum and declares its own {@code @values}. One shared enum type has one
     * member set — the own {@code @values} would be silently dropped in
     * codegen. Remove the own {@code @values} to inherit the shared set, or
     * extend a concrete (non-shared) enum instead.
     */
    ERR_ENUM_EXTENDS_VALUES_CONFLICT,

    /**
     * Two declared members of one {@code field.enum} normalize to the same key under the
     * default {@code @normalize: strip}; rename a member or set {@code collapse} / {@code none}.
     */
    ERR_ENUM_NORMALIZE_COLLISION,

    /**
     * FR-044: a {@code dimension.*} is invalid: {@code @of} is not Entity.field on the
     * owning entity (or, with {@code @via}, on the {@code @via} terminal) or names no
     * field (D1); {@code @via} does not start at the owning entity, names an unknown hop,
     * or crosses a hop that is not {@code @cardinality: one} or an identity.reference (D2);
     * a {@code dimension.time}'s {@code @of} is not a field.date or field.timestamp (D3);
     * or a {@code dimension.time} over a field.date declares the 'hour' grain (D4).
     */
    ERR_INVALID_DIMENSION,

    /**
     * FR-044: a {@code measure.*} is invalid: an {@code @of} item is not a field of the
     * owning entity (M1); more than one {@code @of} item without {@code @agg: count} and
     * {@code @distinct: true} (M2); {@code @distinct: true} with an {@code @agg} other than
     * count (M3); sum/avg over a non-numeric field or min/max over a boolean, object or
     * map field (M4); {@code @segment} names no segment of the owning entity (M5); or a
     * {@code measure.ratio} operand does not name a measure.aggregate of the same entity (M6).
     */
    ERR_INVALID_MEASURE,

    /**
     * FR-044: an {@code object.report} is invalid: {@code @from} does not resolve to an
     * object.entity (R1); a {@code @dimensions} item is unknown, mis-grained or repeated
     * (R2); a {@code @measures} item resolves to no measure at all (R3); the report
     * declares a field.* or identity.* child (R4) or a writable source (R5); two items
     * derive the same report field name (R6); or {@code @segment} names no segment of
     * {@code @from} (R7).
     */
    ERR_INVALID_REPORT,

    /**
     * FR-044: an {@code object.report} lists a measure (bare or dotted) that belongs to an
     * entity other than {@code @from} (R3). All measures of a report come from
     * {@code @from}; combining two fact tables is a second report.
     */
    ERR_REPORT_FOREIGN_MEASURE,

    /** ADR-0066: a transition.action @from or @to names a value that is not a member of its enum (L4). */
    ERR_TRANSITION_UNKNOWN_STATE,

    /** ADR-0066: a transition.action on a field of anything but an object.entity, or a concrete entity with a lifecycle and a source but no writable one; an entity with no source is inert (L1, L2). */
    ERR_TRANSITION_NOT_ON_ENTITY,

    /** ADR-0066: a field.enum declares transitions but no @default, its initial state (L3). */
    ERR_LIFECYCLE_NO_INITIAL,

    /** ADR-0066: an entity redeclares an inherited lifecycle field without extending it, dropping the base's transitions (L10). */
    ERR_LIFECYCLE_REDECLARED,

    /** ADR-0066: a transition or operation is named create, get, list, update or delete, or two transitions of one entity share a name (L5, L6, O0). */
    ERR_TRANSITION_NAME_COLLISION,

    /** ADR-0066: an operation @objectRef is not an object.entity, or a command lists @transitions with no target (O2). */
    ERR_OPERATION_TARGET_UNRESOLVED,

    /** ADR-0066: a declared @objectRef disagrees with the derived target (O3). */
    ERR_OPERATION_TARGET_MISMATCH,

    /** ADR-0066: a @transitions name is not a transition of the operation's target (O4). */
    ERR_OPERATION_UNKNOWN_TRANSITION,

    /** ADR-0066: @inputRef is not an object.value, or @outputRef is not an entity, projection or value (O1). */
    ERR_OPERATION_SHAPE,

    /** ADR-0066: @public: true together with @permission (P1). */
    ERR_PERMISSION_PUBLIC_CONFLICT,

    /** ADR-0066: a binding.rest @path whose placeholders are not the target's key fields (B1). */
    ERR_BINDING_PATH_MISMATCH,

    /** An internal loader error with no stable error code. */
    ERR_UNKNOWN,
}
