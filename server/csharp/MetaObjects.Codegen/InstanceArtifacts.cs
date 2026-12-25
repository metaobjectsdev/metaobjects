// instance-artifacts — the single predicate gate for "does this entity produce
// instance/write artifacts?" Mirrors codegen-ts's instance-artifacts module
// (commit 39f2df9f).
//
// TWO things make an object not a source of instance artifacts:
//
//   1. ABSTRACT (`abstract: true`) — it contributes shape via inheritance only:
//      it must NEVER produce instance/write artifacts — no EF entity mapping, no
//      DbSet<> registration, no CRUD routes, no filter allowlist, no CREATE TABLE DDL.
//
//   2. SOURCELESS — no declared/inherited `source.rdb` at all. #248 settled that DB
//      participation derives from a declared source, never from the object subtype,
//      and this port had the subtype-only test (`IsEntity() || DbView != null`)
//      duplicated across five gates with no source check anywhere in the chain. A
//      concrete `object.entity` declaring no source loads with ZERO errors (the
//      loader's one-primary-source rule fires only when an object declares ≥1
//      source), and it was getting a fabricated `[Table("<Name>")]`, a `DbSet<>`,
//      CRUD routes and a filter allowlist against a table nothing will ever create.
//      Mirrors the TS reference (codegen-ts's instance-artifacts.ts:
//      `emitsInstanceArtifacts = !isAbstract && hasAnyRdbSource`).
//
// Every instance/write generator routes its filter through EmitsInstanceArtifacts
// so the invariant holds in exactly one place.

using MetaObjects.Meta;
using MetaObjects.Codegen.Generators;
using static MetaObjects.Core.Field.FieldConstants;
using static MetaObjects.Core.Object.ObjectConstants;
using static MetaObjects.Persistence.Source.SourceConstants;

namespace MetaObjects.Codegen;

/// <summary>Predicate gate for instance/write artifact emission.</summary>
public static class InstanceArtifacts
{
    /// <summary>True iff <paramref name="entity"/> is abstract (shape-only).</summary>
    public static bool IsAbstract(MetaObject entity) => entity.IsAbstract;

    /// <summary>
    /// True iff <paramref name="entity"/> declares (or inherits via <c>extends</c>)
    /// at least one <c>source.rdb</c> child of ANY kind — writable OR read-only.
    /// Zero sources means "not backed by any store" (the loader's own contract:
    /// zero sources is legal and means not persisted), so the DB-artifact tier must
    /// emit nothing for it. The any-kind sibling of the TS reference's
    /// <c>hasAnyRdbSource</c>.
    ///
    /// RESOLVING, not own-only (ADR-0039): an entity may inherit its source.rdb via
    /// <c>extends</c>, and an own-only read here would classify such an entity as
    /// sourceless and silently delete its table mapping.
    /// </summary>
    public static bool HasAnyRdbSource(MetaObject entity) =>
        entity.Sources().Any(s => s.SubType == SOURCE_SUBTYPE_RDB);

    /// <summary>
    /// True iff <paramref name="entity"/> may produce instance/write artifacts
    /// (EF mapping, DbSet, routes, filter allowlist, CREATE TABLE). Abstract
    /// entities are excluded unconditionally; so are sourceless ones (#248 — see
    /// the file header).
    /// </summary>
    public static bool EmitsInstanceArtifacts(MetaObject entity) =>
        !entity.IsAbstract && HasAnyRdbSource(entity);

    /// <summary>
    /// True iff <paramref name="entity"/> is a record whose store MetaObjects does not
    /// manage: concrete, with a primary identity and no relational (<c>source.rdb</c>) source,
    /// declared or inherited (a MongoDB collection, a Cassandra table, a Neo4j node, a remote API). It
    /// gets no EF mapping, DbSet or routes (#248); the adopter owns the data access. It
    /// keeps its wire contract, because the identity makes it addressable: the entity class
    /// and the filter allowlist for the list endpoint the adopter writes.
    /// <para>
    /// Keyed on the identity rather than the object subtype (#248): ADR-0028 forbids a value
    /// object any identity. The projection exclusion is ADR-0028's own rule — a projection
    /// is read-only because of its subtype. Mirrors TypeScript's <c>isSourcelessEntity</c>.
    /// A <c>source.document</c> or <c>source.search</c> does not count: no generator writes
    /// from one yet, so an object whose only sources are those keeps the sourceless output.
    /// </para>
    /// </summary>
    public static bool IsSourcelessEntity(MetaObject entity) =>
        !entity.IsAbstract
        && entity.SubType != OBJECT_SUBTYPE_PROJECTION
        && entity.PrimaryIdentity() is not null
        && !HasAnyRdbSource(entity);

    /// <summary>
    /// #484 — a credential is a field that carries <c>@secret: true</c> or declares (or inherits,
    /// ADR-0039) a <c>view.password</c> child. It is never returned, written, filtered on or
    /// sorted by a generated route. A model question shared by the routes, report-export and
    /// filter-allowlist generators.
    /// </summary>
    public static bool IsCredentialField(MetaField f) =>
        f.Attr(MetaObjects.Core.Field.FieldConstants.FIELD_ATTR_SECRET) is true
        || f.Views().Any(v => v.SubType == MetaObjects.Presentation.View.ViewConstants.VIEW_SUBTYPE_PASSWORD);

    /// <summary>
    /// True iff <paramref name="field"/> carries <c>@filterable: true</c>, declared or inherited
    /// (ADR-0039). A boolean, or the text "true" in any case, as the other ports read it.
    /// </summary>
    public static bool IsFilterable(MetaField field) => AttrBool(field.Attr(FIELD_ATTR_FILTERABLE)) ?? false;

    /// <summary>
    /// The fields of <paramref name="entity"/> the model marks as sortable: explicit
    /// <c>@sortable: true</c>, or no <c>@sortable</c> and <c>@filterable: true</c>. Never a credential,
    /// an array, or a field with no scalar column (a value object, a map). A model question shared by
    /// the routes and filter-allowlist generators.
    /// </summary>
    public static IReadOnlyList<MetaField> DeclaredSortableFields(MetaObject entity, MetaRoot root)
    {
        var hierarchyCredentials = TphPlanBuilder.HierarchyCredentialNames(entity, root);
        return entity.Fields()
            .Where(f => f.SubType is not (FIELD_SUBTYPE_OBJECT or FIELD_SUBTYPE_MAP) && !f.ResolvedIsArray())
            .Where(f => !IsCredentialField(f) && !hierarchyCredentials.Contains(f.Name))
            .Where(f => AttrBool(f.Attr(FIELD_ATTR_SORTABLE)) ?? IsFilterable(f))
            .ToList();
    }

    private static bool? AttrBool(object? v) => v switch
    {
        bool b => b,
        string s when string.Equals(s, "true", StringComparison.OrdinalIgnoreCase) => true,
        string s when string.Equals(s, "false", StringComparison.OrdinalIgnoreCase) => false,
        _ => null,
    };
}
