// A report's derived fields (FR-044, contract Table B): one field per `@dimensions` item
// in listed order, then one per `@measures` item in listed order. `required` follows
// Table C of docs/superpowers/plans/2026-10-09-fr-044-zero-rows-and-measure-defaults.md,
// which amends Table B for a report with `@spine` and a measure with `@default`.
//
// Ported rule for rule from
// server/typescript/packages/metadata/src/core/reporting/report-shape.ts, and gated
// against it by fixtures/persistence-conformance/report-shapes.json (the TS-produced
// artifact every port byte-matches; see ReportShapeTests).

using System.Text;
using MetaObjects.Core.Relationship;
using MetaObjects.Loader;
using MetaObjects.Meta;

namespace MetaObjects.Core.Reporting;

/// <summary>Whether a derived report field comes from a dimension or a measure.</summary>
public enum ReportFieldRole
{
    Dimension,
    Measure,
}

/// <summary>One derived field of a report (one Table B row).</summary>
/// <param name="Name">The derived field name; the physical column is the naming strategy applied to it.</param>
/// <param name="Role">Dimension or measure.</param>
/// <param name="SubType">A field subtype name (<c>FIELD_SUBTYPE_*</c>).</param>
/// <param name="Required">False when the column can be null.</param>
/// <param name="TypeSource">The <c>@of</c> field whose type-shaping attrs this field carries, or null.</param>
/// <param name="Dimension">The dimension node, for a dimension field.</param>
/// <param name="Grain">The time grain, for a <c>dimension.time</c> field.</param>
/// <param name="Measure">The measure node, for a measure field.</param>
public sealed record ReportField(
    string Name,
    ReportFieldRole Role,
    string SubType,
    bool Required,
    MetaField? TypeSource = null,
    MetaDimension? Dimension = null,
    string? Grain = null,
    MetaMeasure? Measure = null);

/// <summary>The read shape of an <c>object.report</c>.</summary>
/// <param name="Report">The report node.</param>
/// <param name="From">The resolved <c>@from</c> entity.</param>
/// <param name="Fields">The derived fields, dimensions first, in declared order.</param>
public sealed record ReportShape(MetaObject Report, MetaObject From, IReadOnlyList<ReportField> Fields);

/// <summary>Derives a report's read shape (Table B) and serialises the conformance artifact.</summary>
public static class ReportShapes
{
    private static readonly HashSet<string> SumLong =
        new(StringComparer.Ordinal) { FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG };

    private static readonly HashSet<string> Floating =
        new(StringComparer.Ordinal) { FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT };

    /// <summary>
    /// The entity that DECLARES a dimension or measure reached through <paramref name="from"/>:
    /// the member's parent, which is <paramref name="from"/> itself or an entity it extends. A
    /// bare entity name inside the member (<c>@of</c>, <c>@via</c>) resolves in THIS entity's
    /// package, exactly as the loader's <c>ValidateReporting</c> resolves it
    /// (<c>EffectivePackage(ctx.Declaring)</c>), never in <paramref name="from"/>'s package or
    /// the report's.
    /// </summary>
    public static MetaData ReportingMemberOwner(MetaData member, MetaObject from) => member.Parent ?? from;

    /// <summary>
    /// Resolve a dimension's or measure's <c>Entity.field</c> reference to the field node.
    /// The ONE rule, the same as the loader's (<c>ValidateReporting</c> D1 / M1) and as the
    /// TypeScript <c>resolveReportingFieldRef</c>:
    /// <list type="number">
    /// <item>The entity half resolves relative to the package of <paramref name="declaring"/>,
    /// the entity that declares the member (<see cref="ReportingMemberOwner"/>).</item>
    /// <item>With <paramref name="host"/> (a measure, or a dimension without <c>@via</c>: the
    /// reference is about the <c>@from</c> entity's own rows) the named entity must be
    /// <paramref name="host"/> or an entity it extends, and the field is read from
    /// <paramref name="host"/>, so a field it redeclares wins.</item>
    /// <item>Without <paramref name="host"/> the field is read from the named entity. A
    /// dimension with <c>@via</c> passes the entity its <c>@via</c> reaches as both
    /// <paramref name="declaring"/> and <paramref name="host"/> (see
    /// <see cref="ResolveDimensionOf"/>).</item>
    /// </list>
    /// Null when any step fails.
    /// </summary>
    public static MetaField? ResolveReportingFieldRef(
        string reference, MetaData declaring, MetaRoot root, MetaObject? host = null) =>
        ResolveReportingFieldRefNamed(reference, declaring, root, host)?.Field;

    /// <summary>
    /// <see cref="ResolveReportingFieldRef"/>, also returning <c>Named</c>: the entity the
    /// reference's entity half names (which, with <paramref name="host"/>, may be an ancestor
    /// of the entity the field is read from). Table C reads <c>Named</c>'s primary identity.
    /// </summary>
    private static (MetaObject Named, MetaField Field)? ResolveReportingFieldRefNamed(
        string reference, MetaData declaring, MetaRoot root, MetaObject? host)
    {
        // `Entity.field` or `Entity.field.member`; a package qualifier uses `::` and holds no `.`,
        // so the owner ends at the first `.` after the last `::`.
        int lastSep = reference.LastIndexOf(PACKAGE_SEPARATOR, StringComparison.Ordinal);
        int dot = reference.IndexOf(CHILD_REF_SEPARATOR, lastSep == -1 ? 0 : lastSep + PACKAGE_SEPARATOR.Length, StringComparison.Ordinal);
        if (dot <= 0) return null;
        string[] path = reference[(dot + CHILD_REF_SEPARATOR.Length)..].Split(CHILD_REF_SEPARATOR);
        if (path.Length > 2) return null;
        if (NamingRefs.ResolveObjectRef(root, reference[..dot], NamingRefs.EffectivePackage(declaring))
            is not MetaObject named) return null;
        if (host is not null && !ValidationPasses.IsSelfOrAncestor(named, host)) return null;
        // ADR-0039: resolving, so a field inherited through extends is found.
        var field = (host ?? named).FindField(path[0]);
        if (field is null) return null;
        if (path.Length == 1) return (named, field);
        var member = FlattenedMemberOf(field, path[1]);
        return member is null ? null : (named, member);
    }

    /// <summary>
    /// FR-044 R12: member <paramref name="name"/> of the value object a flattened
    /// <c>field.object</c> embeds (resolving, so an inherited member counts). Null when the field
    /// is not flattened, names no value object, or the value object has no such member.
    /// </summary>
    public static MetaField? FlattenedMemberOf(MetaField embedding, string name) =>
        ValidationPasses.IsFlattenedField(embedding) &&
        NamingRefs.RefTarget(embedding, FIELD_ATTR_OBJECT_REF) is MetaObject valueObject
            ? valueObject.FindField(name)
            : null;

    /// <summary>
    /// A dimension's <c>@of</c> field, read as the loader's rule D1 reads it. Without
    /// <c>@via</c> it is <see cref="ResolveReportingFieldRef"/> with <paramref name="from"/> as
    /// the host. With <c>@via</c> the host is the entity the <c>@via</c> reaches, and a bare
    /// entity name in <c>@of</c> resolves in THAT entity's package: the path already fixes the
    /// entity, so <c>Realm.name</c> after a hop onto <c>world::Realm</c> names
    /// <c>world::Realm</c>. The field is read from the reached entity, so a field it redeclares
    /// wins. Null when the <c>@via</c> or the <c>@of</c> does not resolve.
    /// </summary>
    public static (MetaObject Named, MetaField Field)? ResolveDimensionOf(MetaDimension dim, MetaObject from, MetaRoot root)
    {
        string of = dim.Of() ?? "";
        string? via = dim.Via();
        if (via is null) return ResolveReportingFieldRefNamed(of, ReportingMemberOwner(dim, from), root, from);
        if (ReportingViaTerminal(via, ReportingMemberOwner(dim, from), from, root) is not MetaObject terminal)
            return null;
        return ResolveReportingFieldRefNamed(of, terminal, root, terminal);
    }

    /// <summary>
    /// The target entity of one hop of a <c>@via</c>/<c>@spine</c> path, walked as the loader
    /// walks it: the <c>relationship.*</c> (through its <c>@objectRef</c>) or
    /// <c>identity.reference</c> (through its <c>@references</c>) of <paramref name="current"/>
    /// named <paramref name="hopName"/>, resolved in the package of the node that declares the hop's reference attribute (ADR-0059 R3). Null
    /// for a hop that is neither, or whose target does not resolve.
    /// </summary>
    private static MetaObject? ResolveViaHopTarget(MetaObject current, string hopName, MetaRoot root)
    {
        // ADR-0039: resolving Relationships()/ReferenceIdentities(), so an inherited hop is found.
        var rel = current.Relationships().FirstOrDefault(r => r.Name == hopName);
        var refNode = rel is null ? current.ReferenceIdentities().FirstOrDefault(r => r.Name == hopName) : null;
        MetaData? hop = rel ?? (MetaData?)refNode;
        if (hop is null) return null;
        return NamingRefs.RefTarget(hop, rel is not null ? RELATIONSHIP_ATTR_OBJECT_REF : IDENTITY_REFERENCE_ATTR_REFERENCES) as MetaObject;
    }

    /// <summary>
    /// The entity at the end of a <c>@via</c> walked from <paramref name="from"/> (hops as
    /// <see cref="ReportingViaHops"/> reads them, each target resolved by
    /// <see cref="ResolveViaHopTarget"/>). Null when any hop does not resolve.
    /// </summary>
    private static MetaObject? ReportingViaTerminal(string via, MetaData declaring, MetaObject from, MetaRoot root)
    {
        var hops = ReportingViaHops(via, declaring, from, root);
        if (hops is null) return null;
        MetaObject current = from;
        foreach (string hop in hops)
        {
            if (ResolveViaHopTarget(current, hop, root) is not MetaObject target) return null;
            current = target;
        }
        return current;
    }

    /// <summary>
    /// The hop names of a dimension's <c>@via</c> (<c>Owner.hop[.hop...]</c>), read as the
    /// loader reads it (<c>ValidateReporting</c> rule D2): <c>Owner</c> resolves in the package
    /// of <paramref name="declaring"/> (<see cref="ReportingMemberOwner"/>) and must be
    /// <paramref name="from"/> or an entity <paramref name="from"/> extends. The walk itself
    /// then starts AT <paramref name="from"/>, whichever of the two <c>Owner</c> named. Null
    /// when the reference has no owner, no hop, or an owner that is not <paramref name="from"/>
    /// or an ancestor of it.
    /// </summary>
    public static string[]? ReportingViaHops(string via, MetaData declaring, MetaObject from, MetaRoot root)
    {
        // The owner ends at the first `.` after the last `::` (a package qualifier has no `.`).
        int lastSep = via.LastIndexOf(PACKAGE_SEPARATOR, StringComparison.Ordinal);
        int segStart = lastSep == -1 ? 0 : lastSep + PACKAGE_SEPARATOR.Length;
        int dot = via.IndexOf(CHILD_REF_SEPARATOR, segStart, StringComparison.Ordinal);
        if (dot <= segStart) return null;
        string[] hops = via[(dot + CHILD_REF_SEPARATOR.Length)..].Split(CHILD_REF_SEPARATOR);
        if (hops.Any(h => h == "")) return null;
        var owner = NamingRefs.ResolveObjectRef(root, via[..dot], NamingRefs.EffectivePackage(declaring));
        if (owner is null || !ValidationPasses.IsSelfOrAncestor(owner, from)) return null;
        return hops;
    }

    private static InvalidOperationException Unresolved(string reportName, string what) =>
        new($"report '{reportName}': {what} does not resolve.");

    /// <summary>
    /// The hop names of a report's <c>@spine</c> (<c>Owner.hop[.hop...]</c>), read as
    /// <see cref="ReportingViaHops"/> reads a <c>@via</c>, the owner resolving in
    /// <paramref name="from"/>'s package (loader rule R8): Owner must be <paramref name="from"/>
    /// or an entity it extends, so a bare name means <paramref name="from"/>'s package even
    /// when the report lives in another one. Null when the report declares no <c>@spine</c>.
    /// Throws <see cref="InvalidOperationException"/> naming the report when a declared
    /// <c>@spine</c> does not resolve (a report that passed <c>ValidateReporting</c> always
    /// resolves): reading it as "no spine" would claim a column non-null that a spine row with
    /// no facts leaves null.
    /// </summary>
    public static string[]? ReportSpineHops(MetaObject report, MetaObject from, MetaRoot root)
    {
        string? spine = ReportAccessors.ReportSpine(report);
        if (spine is null) return null;
        return ReportingViaHops(spine, from, from, root) ?? throw Unresolved(report.Name, $"@spine '{spine}'");
    }

    /// <summary>True when <paramref name="field"/> is one of the <c>@fields</c> of <paramref name="entity"/>'s <c>identity.primary</c>.</summary>
    private static bool IsPrimaryKeyField(MetaObject entity, MetaField field)
    {
        // ADR-0039: resolving — an identity.primary (and its @fields) inherited from an
        // abstract base counts.
        var pk = entity.PrimaryIdentity();
        return pk is not null && (ValidationPasses.IdentityEffectiveFields(pk) ?? []).Contains(field.Name);
    }

    /// <summary>
    /// True when every hop of <paramref name="hops"/>, walked from <paramref name="from"/>,
    /// is certain to match: a belongs-to hop (the reference is held by the entity the hop leaves)
    /// whose FK fields all exist and are effectively required, whose reference is enforced (not
    /// <c>@enforce: false</c>, which can name a row that does not exist), onto a target that hides
    /// no rows (not a TPH subtype, whose join carries the discriminator). That is exactly when a
    /// LEFT OUTER join returns what INNER would, whichever join type the view lowering picks; this
    /// reads the model, never the join type. Ported from report-shape.ts <c>viaAlwaysMatches</c>.
    /// </summary>
    private static bool ViaAlwaysMatches(IReadOnlyList<string> hops, MetaObject from, MetaRoot root)
    {
        var current = from;
        foreach (string hopName in hops)
        {
            // ADR-0039: resolving Relationships()/ReferenceIdentities(), so an inherited hop is found.
            var rel = current.Relationships().FirstOrDefault(r => r.Name == hopName);
            var refNode = rel is null ? current.ReferenceIdentities().FirstOrDefault(r => r.Name == hopName) : null;
            MetaData? hop = rel ?? (MetaData?)refNode;
            if (hop is null) return false;
            if (NamingRefs.RefTarget(hop, rel is not null ? RELATIONSHIP_ATTR_OBJECT_REF : IDENTITY_REFERENCE_ATTR_REFERENCES) is not MetaObject target)
                return false;

            // The reference the hop crosses, as the lowering resolves it. A has-many hop, whose FK
            // sits on the child, matches none of the current entity's own references.
            var reference = refNode
                ?? RelationshipReferences.ResolveRelationshipReference(current, hopName, target, rel!.SourceRefField);
            if (reference is null || !reference.Enforce) return false;
            var fkFields = reference.Fields;
            if (fkFields.Count == 0) return false;
            foreach (string fkName in fkFields)
            {
                var fk = current.FindField(fkName);
                if (fk is null || !fk.IsRequired) return false;
            }
            if (HidesRows(target)) return false;
            current = target;
        }
        return true;
    }

    /// <summary>
    /// True when a join onto <paramref name="obj"/> carries a row scope of its own: a TPH subtype, or
    /// an abstract level beneath a TPH base, both scoped by the discriminator. The model has no
    /// soft-delete or query-filter vocabulary, so this is the only row-hiding scope.
    /// </summary>
    private static bool HidesRows(MetaObject obj)
    {
        // ADR-0039: own — the discriminator is declared on the level that owns it.
        if (obj.OwnAttr(OBJECT_ATTR_DISCRIMINATOR) is not null) return false;
        var seen = new HashSet<MetaData>(ReferenceEqualityComparer.Instance) { obj };
        for (var s = obj.SuperData; s is not null && seen.Add(s); s = s.SuperData)
            if (s.OwnAttr(OBJECT_ATTR_DISCRIMINATOR) is not null) return true;
        return false;
    }

    /// <summary>
    /// Table C (<c>required</c> of a dimension). Without <c>@spine</c>: only a dimension over an
    /// <c>@of</c> field that is effectively required (<c>@required</c> or a <c>validator.required</c> child)
    /// and, when it has a <c>@via</c>, only when every hop is a required belongs-to reference, the
    /// hops certain to match (<see cref="ViaAlwaysMatches"/>). With
    /// <c>@spine</c>: only a dimension whose <c>@via</c> hops equal the spine's (a column of
    /// the spine entity itself, whose rows are the report's rows) over an <c>@of</c> field that
    /// is required (same rule) or a primary-key column of the entity <c>@of</c> names. A dimension
    /// beyond the spine is reached by a LEFT OUTER join.
    /// </summary>
    private static bool DimensionRequired(
        MetaDimension dim, MetaObject named, MetaField of, MetaObject from, MetaRoot root,
        string[]? spine, string reportName)
    {
        string? via = dim.Via();
        // Effective required-ness, resolving (ADR-0039): the @required attr OR a validator.required child.
        bool ofRequired = of.IsRequired;
        if (spine is null)
        {
            if (via is null) return ofRequired;
            if (!ofRequired) return false;
            var viaHops = ReportingViaHops(via, ReportingMemberOwner(dim, from), from, root)
                ?? throw Unresolved(reportName, $"dimension '{dim.Name}' @via '{via}'");
            return ViaAlwaysMatches(viaHops, from, root);
        }
        if (via is null) return false; // a column of @from: null in a spine row with no facts
        var hops = ReportingViaHops(via, ReportingMemberOwner(dim, from), from, root)
            ?? throw Unresolved(reportName, $"dimension '{dim.Name}' @via '{via}'");
        bool onSpine = hops.SequenceEqual(spine, StringComparer.Ordinal);
        return onSpine && (ofRequired || IsPrimaryKeyField(named, of));
    }

    private static T? DeclaredMember<T>(MetaObject from, string type, string name) where T : MetaData =>
        // ADR-0039: resolving Children(), so a member declared on an abstract base is found.
        from.Children().OfType<T>().FirstOrDefault(c => c.Type == type && c.Name == name);

    private static ReportField DimensionField(
        ReportDimensionItem item, MetaObject from, MetaRoot root, string reportName, string[]? spine)
    {
        var dim = DeclaredMember<MetaDimension>(from, TYPE_DIMENSION, item.Name)
            ?? throw Unresolved(reportName, $"dimension '{item.Name}' on '{from.Name}'");
        // A @via that does not walk is the @via's error, not the @of's (the @of resolves at its end).
        string? via = dim.Via();
        if (via is not null && ReportingViaTerminal(via, ReportingMemberOwner(dim, from), from, root) is null)
        {
            throw Unresolved(reportName, $"dimension '{dim.Name}' @via '{via}'");
        }
        var (named, of) = ResolveDimensionOf(dim, from, root)
            ?? throw Unresolved(reportName, $"dimension '{item.Name}' @of");
        string name = ReportAccessors.ReportDerivedFieldName(item);
        bool required = DimensionRequired(dim, named, of, from, root, spine, reportName);
        if (dim.IsTime())
        {
            // Loader rule R2 guarantees a grain from the closed set; a tree built in code does not.
            string? grain = item.Grain;
            if (grain is null || !TIME_GRAINS.Contains(grain, StringComparer.Ordinal))
                throw Unresolved(reportName, $"time dimension '{item.Name}' grain '{grain ?? ""}'");
            return grain == GRAIN_HOUR
                ? new ReportField(name, ReportFieldRole.Dimension, FIELD_SUBTYPE_TIMESTAMP, required, of, dim, grain)
                : new ReportField(name, ReportFieldRole.Dimension, FIELD_SUBTYPE_DATE, required, null, dim, grain);
        }
        return new ReportField(name, ReportFieldRole.Dimension, of.SubType, required, of, dim);
    }

    /// <summary>
    /// One <c>@measures</c> item, bare (<c>total</c>) or dotted (<c>Sale.total</c>, loader
    /// rule R3). The measure is named by the item's last segment and looked up on
    /// <paramref name="from"/>; a qualifier resolves in the REPORT's package and must be
    /// <paramref name="from"/> or an entity it extends.
    /// </summary>
    private static ReportField MeasureField(string item, MetaObject report, MetaObject from, MetaRoot root)
    {
        string reportName = report.Name;
        string name = ReportAccessors.ReportMeasureItemName(item);
        if (ReportAccessors.ReportMeasureItemOwner(item) is { } qualifier)
        {
            var owner = NamingRefs.ResolveObjectRef(root, qualifier, NamingRefs.EffectivePackage(report));
            if (owner is null || !ValidationPasses.IsSelfOrAncestor(owner, from))
                throw Unresolved(reportName, $"measure '{item}' on '{from.Name}'");
        }
        var m = DeclaredMember<MetaMeasure>(from, TYPE_MEASURE, name)
            ?? throw Unresolved(reportName, $"measure '{item}' on '{from.Name}'");
        var (subType, typeSource) = DeriveMeasure(m, from, root)
            ?? throw Unresolved(reportName, $"measure '{name}' @of");
        // Table C: a count is never null; any other measure is not null when it has a @default.
        bool required = (!m.IsRatio() && m.Agg() == AGG_COUNT) || m.DefaultValue() is not null;
        return new ReportField(name, ReportFieldRole.Measure, subType, required, typeSource, Measure: m);
    }

    /// <summary>
    /// Table B for one measure: its subtype, and the <c>@of</c> field it carries type attrs
    /// from (if any). Null when its <c>@of</c> does not resolve.
    /// </summary>
    private static (string SubType, MetaField? TypeSource)? DeriveMeasure(MetaMeasure m, MetaObject from, MetaRoot root)
    {
        if (m.IsRatio() || m.IsDerived()) return (FIELD_SUBTYPE_DECIMAL, null);
        string? agg = m.Agg();
        if (agg == AGG_COUNT) return (FIELD_SUBTYPE_LONG, null);
        // any / all are boolean whatever the source (the loader's M4 refuses a non-boolean @of).
        if (agg == AGG_ANY || agg == AGG_ALL) return (FIELD_SUBTYPE_BOOLEAN, null);
        var of = ResolveReportingFieldRef(m.OfColumns().FirstOrDefault() ?? "", ReportingMemberOwner(m, from), root, from);
        if (of is null) return null;
        string src = of.SubType;
        if (agg == AGG_SUM)
        {
            if (src == FIELD_SUBTYPE_CURRENCY) return (FIELD_SUBTYPE_CURRENCY, of);
            string sumType = SumLong.Contains(src) ? FIELD_SUBTYPE_LONG
                : Floating.Contains(src) ? FIELD_SUBTYPE_DOUBLE
                : FIELD_SUBTYPE_DECIMAL;
            return (sumType, null);
        }
        if (agg == AGG_AVG) return (Floating.Contains(src) ? FIELD_SUBTYPE_DOUBLE : FIELD_SUBTYPE_DECIMAL, null);
        // min / max keep the source field's type.
        return (src, of);
    }

    /// <summary>
    /// Table B's subtype for one measure of <paramref name="from"/>, whether or not a report
    /// lists it (a ratio's operands are measures a report need not list). The same rule
    /// <see cref="Of"/> applies to a listed measure. Null when its <c>@of</c> does not resolve,
    /// which the loader (rule M6) reads before the model is known to be valid.
    /// </summary>
    public static string? MeasureResultSubType(MetaMeasure measure, MetaObject from, MetaRoot root) =>
        DeriveMeasure(measure, from, root)?.SubType;

    /// <summary>
    /// Table B, with Table C's <c>required</c>. Throws <see cref="InvalidOperationException"/>
    /// naming the report when a reference does not resolve (a report that passed the loader's
    /// report validation always resolves).
    /// </summary>
    public static ReportShape Of(MetaObject report, MetaRoot root)
    {
        string fromName = ReportAccessors.ReportFrom(report) ?? throw Unresolved(report.Name, "@from");
        var from = (NamingRefs.RefTarget(report, OBJECT_REPORT_ATTR_FROM)
                ?? NamingRefs.ResolveObjectRef(root, fromName, NamingRefs.ReferrerPackageFor(report, OBJECT_REPORT_ATTR_FROM))) as MetaObject
            ?? throw Unresolved(report.Name, $"@from '{fromName}'");
        string[]? spine = ReportSpineHops(report, from, root);
        var fields = new List<ReportField>();
        foreach (var item in ReportAccessors.ReportDimensionItems(report))
            fields.Add(DimensionField(item, from, root, report.Name, spine));
        foreach (string item in ReportAccessors.ReportMeasureNames(report))
            fields.Add(MeasureField(item, report, from, root));
        return new ReportShape(report, from, fields.AsReadOnly());
    }

    /// <summary>
    /// The source a report is READ from: its own read-only source with <c>@role: primary</c>,
    /// else its first own read-only source; null when it declares none (Table A: not lowered).
    /// The same rule that names the lowered view in the TypeScript lowering, so a reader
    /// lands on the relation the lowering created.
    /// </summary>
    public static MetaSource? ReadSource(MetaObject report)
    {
        // ADR-0039: own — source classification reads the sources the report declares
        // ITSELF, exactly as the lowering's view-name rule does.
        var readOnly = report.OwnSources().Where(s => s.IsReadOnly()).ToList();
        return readOnly.FirstOrDefault(s => s.Role == SOURCE_ROLE_PRIMARY) ?? readOnly.FirstOrDefault();
    }

    // -----------------------------------------------------------------------
    // The conformance artifact (fixtures/persistence-conformance/report-shapes.json)
    // -----------------------------------------------------------------------

    /// <summary>
    /// The report-shapes artifact for a loaded model: every <c>object.report</c> in
    /// declaration order, serialised byte for byte as the TypeScript generator
    /// (<c>integration-tests/src/gen-report-shapes.ts</c>) writes it — keys in a fixed
    /// order, two-space indent, every object expanded, one trailing newline.
    /// </summary>
    public static string ToArtifactJson(MetaRoot root)
    {
        var reports = root.Objects().Where(o => o.IsReport()).ToList();
        var sb = new StringBuilder();
        sb.Append("{\n  \"reports\": ");
        if (reports.Count == 0)
        {
            sb.Append("[]");
        }
        else
        {
            sb.Append("[\n");
            for (int i = 0; i < reports.Count; i++)
            {
                AppendReport(sb, Of(reports[i], root));
                sb.Append(i < reports.Count - 1 ? ",\n" : "\n");
            }
            sb.Append("  ]");
        }
        sb.Append("\n}\n");
        return sb.ToString();
    }

    private static void AppendReport(StringBuilder sb, ReportShape shape)
    {
        sb.Append("    {\n");
        sb.Append("      \"report\": ").Append(JsonString(shape.Report.ResolutionKey())).Append(",\n");
        sb.Append("      \"from\": ").Append(JsonString(shape.From.ResolutionKey())).Append(",\n");
        sb.Append("      \"view\": ").Append(JsonStringOrNull(ReadSource(shape.Report)?.PhysicalName)).Append(",\n");
        sb.Append("      \"fields\": ");
        if (shape.Fields.Count == 0)
        {
            sb.Append("[]\n");
        }
        else
        {
            sb.Append("[\n");
            for (int i = 0; i < shape.Fields.Count; i++)
            {
                var f = shape.Fields[i];
                sb.Append("        {\n");
                sb.Append("          \"name\": ").Append(JsonString(f.Name)).Append(",\n");
                sb.Append("          \"role\": ").Append(JsonString(RoleName(f.Role))).Append(",\n");
                sb.Append("          \"subType\": ").Append(JsonString(f.SubType)).Append(",\n");
                sb.Append("          \"required\": ").Append(f.Required ? "true" : "false").Append(",\n");
                sb.Append("          \"typeSource\": ").Append(JsonStringOrNull(TypeSourceKey(f.TypeSource))).Append('\n');
                sb.Append(i < shape.Fields.Count - 1 ? "        },\n" : "        }\n");
            }
            sb.Append("      ]\n");
        }
        sb.Append("    }");
    }

    /// <summary>The wire name of a role, as the artifact spells it.</summary>
    public static string RoleName(ReportFieldRole role) =>
        role == ReportFieldRole.Dimension ? "dimension" : "measure";

    // `<resolutionKey of the entity that DECLARES the field>.<field name>`, or null.
    private static string? TypeSourceKey(MetaField? field)
    {
        if (field is null) return null;
        var owner = field.Parent
            ?? throw new InvalidOperationException($"field '{field.Name}' has no owning entity.");
        return $"{owner.ResolutionKey()}{CHILD_REF_SEPARATOR}{field.Name}";
    }

    private static string JsonStringOrNull(string? s) => s is null ? "null" : JsonString(s);

    // JSON.stringify's string escaping: `"`, `\`, the short escapes, and \u00XX for the
    // remaining control characters. Everything else is written as is.
    private static string JsonString(string s)
    {
        var sb = new StringBuilder(s.Length + 2);
        sb.Append('"');
        foreach (char c in s)
        {
            switch (c)
            {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\b': sb.Append("\\b"); break;
                case '\f': sb.Append("\\f"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
                    else sb.Append(c);
                    break;
            }
        }
        sb.Append('"');
        return sb.ToString();
    }
}
