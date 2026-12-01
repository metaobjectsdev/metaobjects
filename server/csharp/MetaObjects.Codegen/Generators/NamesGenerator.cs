// names-generator — emits one <Entity>Names.g.cs per object with a declared (or
// inherited) primary source (#248): GENERATED per-object physical database name
// constants (spec A1/A2/A6) a hand-written consumer references instead of a string
// literal.
//
// The artifact MIRRORS THE METADATA TREE. Every node it describes — the object, each
// source, each identity, each index — carries its own `type`, `subType` and `name`, and a
// physical name sits under the member that says what it IS: `SourcePrimaryTable`,
// `SourceReplicaView`, `SourcePrimaryProc`, using PHYSICAL_NAME_ATTR_BY_KIND, the
// metamodel's own FR-016/ADR-0018 alias map. Before 0.25.0 one member called `Name` held a
// table, a view and a stored procedure in the same run, told apart only by a sibling
// `Kind`, and in none of them did it hold the object's own name.
//
// Fields are the ONE node kind that keeps a bare `<Pascal>Field`/`<Pascal>Column` pair,
// and the asymmetry is deliberate: a field's subType does not change what `Column`
// denotes, while an object's subType decides table-vs-view and an identity's decides
// unique-vs-not (ADR-0040 put uniqueness in the type).
//
// const, not static readonly: a [Table("...")]/[Column("...")] attribute argument
// requires a compile-time constant, and those two sites are the whole reason this
// artifact can replace a literal rather than sit beside one. ColumnsByField is
// `static readonly` because a Dictionary cannot be const — it serves iteration, not
// the attributes.

using MetaObjects.Codegen.Writer;
using MetaObjects.Meta;
using static MetaObjects.Persistence.Source.SourceConstants;

namespace MetaObjects.Codegen.Generators;

/// <summary>Generates one <c>&lt;Entity&gt;Names.g.cs</c> per object with a declared primary source.</summary>
public class NamesGenerator : PerEntityGenerator
{
    public override string Name => "names";

    /// <summary>
    /// Pass 1 — every matched object that participates in the database (#248). Pass 2 — the
    /// abstract bases those participants EXTEND, each carrying the columns it declares so a
    /// child states them once rather than restating its parent's.
    /// <para>Pass 2 is reached by walking UP from a participant, never by scanning for
    /// abstracts: that is what keeps #248 intact. A sourceless object nothing persistable
    /// extends — an <c>object.value</c>, say — is not reached, so it acquires no artifact
    /// and no phantom participation.</para>
    /// </summary>
    /// <summary>
    /// What this run writes before a framework name (<c>System.…</c>, <c>Microsoft.…</c>):
    /// <c>"global::"</c> when package namespaces are on, else <c>""</c>
    /// (<see cref="CSharpNaming.FrameworkPrefix"/>). Set when a run starts; a hook or an owned copy that
    /// writes a framework name spells it <c>$"{Fx}System.…"</c>, so the output is right as written.
    /// </summary>
    protected string Fx { get; set; } = "";

    public override IEnumerable<EmittedFile> Generate(GenContext ctx)
    {
        Fx = CSharpNaming.FrameworkPrefix(ctx.Config);
        var emitted = new HashSet<string>(StringComparer.Ordinal);
        var files = new List<EmittedFile>();

        var participants = ctx.Narrow(Include).Entities.Where(Filter).ToList();
        foreach (var entity in participants)
        {
            emitted.Add(entity.Name);
            // A null here is an override's "no file for this one"; stock Render never answers null
            // for a participant (it throws, below).
            if (Render(entity, ctx, fragment: false) is { } file) files.Add(file);
        }

        foreach (var entity in participants)
        {
            for (var sup = CSharpNaming.NamesArtifactSuperOf(entity); sup is not null;
                 sup = CSharpNaming.NamesArtifactSuperOf(sup))
            {
                // Already emitted, and so is everything above it.
                if (!emitted.Add(sup.Name)) break;
                // "Fragment" means "declares no source", so it is DERIVED rather than
                // asserted. Hardcoding true was right for the shape this pass was written
                // for — an abstract base with columns and no table — and wrong for the one
                // it also reaches: a scoped run walks up to a TPH BASE, which owns the
                // shared table, and a fragment renders no source members at all while the
                // subtype's class still inherits them.
                var fragment = Render(sup, ctx,
                    fragment: SourceResolution.PrimaryRdbSource(sup) is null);
                if (fragment is not null) files.Add(fragment);
            }
        }
        return files;
    }

    // #248: participation derives from a declared primary source, never from the
    // object subtype — never gate on IsEntity()/abstract/etc. A cheap existence check;
    // the strategy-sensitive full resolve happens once, in GenerateOne, against the real
    // ctx.Config.ColumnNamingStrategy. The divergence refusal is not this generator's to
    // own and never was — it lives in MetaObjects.Meta.SourceResolution, which every
    // caller that resolves a physical name goes through, codegen and runtime alike.
    // FR-044 — a report has no names artifact (ResolveObjectNames answers null for one):
    // its generated row binds its view and columns by literal.
    public override bool Filter(MetaObject entity) =>
        !entity.IsReport() && CSharpNaming.HasPrimarySource(entity);

    protected override EmittedFile GenerateOne(MetaObject entity, GenContext ctx) =>
        Render(entity, ctx, fragment: false)
        ?? throw new InvalidOperationException($"{entity.Name}: Render returned no names artifact.");

    /// <summary>One emitted constant: its member name, its declaration body, the metadata
    /// node it came from (named in the collision refusal, so a failure points at the model), and an
    /// optional attribute line above it.</summary>
    protected readonly record struct Member(string Name, string Decl, string NodePath, string? Attribute = null);

    // A @storage: flattened field's own column constant names no column of the table: its members
    // are the columns. It is still emitted (owned copies and existing code that read it must keep
    // compiling) but deprecated. [Obsolete] on a declaration warns nothing; only a use does, so a
    // project that never reads it gets no new warning.
    private const string FlattenedColumnObsolete =
        "[System.Obsolete(\"A flattened field has no column of its own; use the member constants.\")]";

    /// <summary>
    /// One string constant. The VALUE is author-controlled — an object name, a key name, a
    /// <c>@schema</c>, a <c>@column</c> — so it is escaped rather than spliced. Unescaped, a
    /// physical name containing a quote emitted a file that does not compile, and one
    /// containing a backslash compiled to a silently DIFFERENT value (<c>\t</c> in a
    /// column name becoming a tab). Neither is exotic: <c>@column</c> is a quoted SQL
    /// identifier and may hold either character.
    /// </summary>
    private static Member Str(string name, string value, string nodePath) =>
        new(name, $"const string {name} = \"{CSharpNaming.CSharpStringLiteral(value)}\";", nodePath);

    /// <summary>
    /// Every constant an artifact declares, in emission order, grouped so the emitter can
    /// separate the groups with blank lines.
    /// <para><paramref name="ownOnly"/> selects what a class with a BASE declares — its own
    /// members, the rest reached through C# inheritance. Without a base every member must be
    /// here: a consumer looks a column up by field name, and an inherited miss falls back to
    /// a literal, which is the defect the artifact exists to remove.</para>
    /// <para>The SOURCE group needs no <c>InheritsSource</c> test: a TPH subtype declares no
    /// own source, so its <c>OwnSources</c> is empty and base-class inheritance carries the
    /// base's <c>SourcePrimaryTable</c> down. The structural fact and the emission rule are
    /// the same fact, read once.</para>
    /// </summary>
    protected static List<List<Member>> MemberGroups(ObjectNames n, bool ownOnly)
    {
        var skipped = CollidingFlattenedMembers(n);
        var groups = new List<List<Member>>();

        // The object's own identity. `Name` is the METAMODEL name — it held the physical name
        // until 0.25.0, and that member changing meaning without changing shape is the one
        // thing here a hand-written consumer adopts without a compile error.
        groups.Add(
        [
            Str(CSharpNaming.Pascal(CSharpNaming.MEMBER_TYPE), n.Type, "object"),
            Str(CSharpNaming.Pascal(CSharpNaming.MEMBER_SUB_TYPE), n.SubType, "object"),
            Str(CSharpNaming.Pascal(CSharpNaming.MEMBER_NAME), n.Name, "object"),
        ]);

        var sources = ownOnly ? n.OwnSources : n.Sources;
        var sourceMembers = new List<Member>();
        foreach (var role in sources.Keys.OrderBy(k => k, StringComparer.Ordinal))
        {
            var src = sources[role];
            var path = $"source @role \"{role}\"";
            string M(string member) => CSharpNaming.SourceMemberName(role, member);
            sourceMembers.Add(Str(M(CSharpNaming.MEMBER_TYPE), src.Type, path));
            sourceMembers.Add(Str(M(CSharpNaming.MEMBER_SUB_TYPE), src.SubType, path));
            sourceMembers.Add(Str(M(CSharpNaming.MEMBER_KIND), src.Kind, path));
            // Omitted, never emitted as null: absent means undeclared, and a `null` constant
            // would read as "declared empty".
            if (!string.IsNullOrEmpty(src.Schema))
                sourceMembers.Add(Str(M(SOURCE_ATTR_SCHEMA), src.Schema, path));
            if (src.PhysicalNameAlias is { } alias && src.PhysicalName is { } physical)
                sourceMembers.Add(Str(M(alias), physical, path));
        }
        groups.Add(sourceMembers);

        var fields = ownOnly ? n.OwnFields : n.Fields;
        var fieldMembers = new List<Member>();
        foreach (var f in fields.Values.OrderBy(v => v.Name, StringComparer.Ordinal))
        {
            var path = $"field \"{f.Name}\"";
            fieldMembers.Add(Str(CSharpNaming.FieldMemberName(f.Name, CSharpNaming.MEMBER_FIELD), f.Name, path));
            if (f.Column is not null)
                fieldMembers.Add(Str(CSharpNaming.FieldMemberName(f.Name, CSharpNaming.MEMBER_COLUMN), f.Column, path));
            // A flattened field has no column of its own (Column is null): its members are the
            // columns, so only they get constants. A member constant that would collide with another
            // constant is not emitted; see CollidingFlattenedMembers.
            foreach (var m in FlattenedMembers(f))
            {
                var memberName = CSharpNaming.FlattenedColumnMemberName(f.Name, m.Name);
                if (!skipped.Contains(memberName))
                    fieldMembers.Add(Str(memberName, m.Column!, $"field \"{f.Name}.{m.Name}\""));
            }
        }
        groups.Add(fieldMembers);

        foreach (var keys in new[]
                 {
                     ownOnly ? n.OwnIdentities : n.Identities,
                     ownOnly ? n.OwnIndexes : n.Indexes,
                 })
        {
            var keyMembers = new List<Member>();
            foreach (var k in keys.Values.OrderBy(v => v.Name, StringComparer.Ordinal))
            {
                var path = $"{k.Type}.{k.SubType} \"{k.Name}\"";
                string M(string member) => CSharpNaming.KeyMemberName(k.Type, k.Name, member);
                keyMembers.Add(Str(M(CSharpNaming.MEMBER_TYPE), k.Type, path));
                keyMembers.Add(Str(M(CSharpNaming.MEMBER_SUB_TYPE), k.SubType, path));
                keyMembers.Add(Str(M(CSharpNaming.MEMBER_NAME), k.Name, path));
                if (k.Index is { } index)
                    keyMembers.Add(Str(M(CSharpNaming.MEMBER_INDEX), index, path));
            }
            groups.Add(keyMembers);
        }

        return groups;
    }

    private static IEnumerable<FieldNames> FlattenedMembers(FieldNames f) =>
        (f.Members ?? new Dictionary<string, FieldNames>()).Values.OrderBy(v => v.Name, StringComparer.Ordinal);

    /// <summary>
    /// The flattened-member constants of <paramref name="n"/> that would share a name with
    /// another constant of the same artifact — a field <c>shipToStreet</c> beside the member
    /// <c>street</c> of a flattened <c>shipTo</c>. They are left out, with a warning, rather than
    /// refused: such a model generated before member constants existed, and every other
    /// constant it had is still emitted. Computed over the WHOLE resolved member set, so an
    /// artifact and its base agree about what is skipped.
    /// </summary>
    private static HashSet<string> CollidingFlattenedMembers(ObjectNames n)
    {
        var taken = new HashSet<string>(StringComparer.Ordinal)
        {
            CSharpNaming.Pascal(CSharpNaming.MEMBER_TYPE),
            CSharpNaming.Pascal(CSharpNaming.MEMBER_SUB_TYPE),
            CSharpNaming.Pascal(CSharpNaming.MEMBER_NAME),
        };
        foreach (var (role, src) in n.Sources)
        {
            taken.Add(CSharpNaming.SourceMemberName(role, CSharpNaming.MEMBER_TYPE));
            taken.Add(CSharpNaming.SourceMemberName(role, CSharpNaming.MEMBER_SUB_TYPE));
            taken.Add(CSharpNaming.SourceMemberName(role, CSharpNaming.MEMBER_KIND));
            taken.Add(CSharpNaming.SourceMemberName(role, SOURCE_ATTR_SCHEMA));
            if (src.PhysicalNameAlias is { } alias) taken.Add(CSharpNaming.SourceMemberName(role, alias));
        }
        foreach (var f in n.Fields.Values)
        {
            taken.Add(CSharpNaming.FieldMemberName(f.Name, CSharpNaming.MEMBER_FIELD));
            if (f.Column is not null) taken.Add(CSharpNaming.FieldMemberName(f.Name, CSharpNaming.MEMBER_COLUMN));
        }
        foreach (var k in n.Identities.Values.Concat(n.Indexes.Values))
        {
            foreach (var member in new[] { CSharpNaming.MEMBER_TYPE, CSharpNaming.MEMBER_SUB_TYPE, CSharpNaming.MEMBER_NAME, CSharpNaming.MEMBER_INDEX })
                taken.Add(CSharpNaming.KeyMemberName(k.Type, k.Name, member));
        }
        var skipped = new HashSet<string>(StringComparer.Ordinal);
        foreach (var f in n.Fields.Values.OrderBy(v => v.Name, StringComparer.Ordinal))
        {
            foreach (var m in FlattenedMembers(f))
            {
                var name = CSharpNaming.FlattenedColumnMemberName(f.Name, m.Name);
                if (!taken.Add(name)) skipped.Add(name);
            }
        }
        return skipped;
    }

    /// <summary>
    /// The member names this artifact's BASE CLASS CHAIN already declares — what a member
    /// emitted here would HIDE, so it is emitted with <c>new</c>.
    /// <para>Not cosmetic: every artifact now declares <c>Type</c>/<c>SubType</c>/<c>Name</c>
    /// of its own, so every derived one hides three of its base's members (CS0108). A
    /// generator that emits warnings trains a reader to ignore them.</para>
    /// </summary>
    private static HashSet<string> InheritedMembers(MetaObject obj, ColumnNamingStrategy strategy)
    {
        var set = new HashSet<string>(StringComparer.Ordinal);
        for (var sup = CSharpNaming.NamesArtifactSuperOf(obj); sup is not null;
             sup = CSharpNaming.NamesArtifactSuperOf(sup))
        {
            // The SAME fragment rule Generate() uses: pass 1 emits a participant with its
            // sources, pass 2 emits everything above it as a fragment. A super that resolves
            // object names IS a participant.
            var names = CSharpNaming.ResolveObjectNames(sup, strategy)
                        ?? CSharpNaming.ResolveSuperFragmentNames(sup, strategy);
            if (names is null) continue;
            var supOwnOnly = CSharpNaming.NamesArtifactSuperOf(sup) is not null;
            foreach (var m in MemberGroups(names, supOwnOnly).SelectMany(g => g)) set.Add(m.Name);
        }
        return set;
    }

    /// <summary>
    /// Hook — the one <c>&lt;Entity&gt;Names.g.cs</c> file for <paramref name="entity"/>, or null for
    /// none. Called once per artifact: for every participant (<paramref name="fragment"/> false), and
    /// for every base a participant extends (true when that base declares no source of its own, so
    /// its artifact carries columns only). Override to adjust the file base returns, or to emit none
    /// for an object whose names an adopter supplies itself.
    /// </summary>
    protected virtual EmittedFile? Render(MetaObject entity, GenContext ctx, bool fragment)
    {
        var cls = CSharpNaming.NamesClassName(entity);
        var strategy = ctx.Config.ColumnNamingStrategy;

        // A3: the SAME resolver the EF Core bindings are meant to call, with the same
        // arguments, in the same run — CSharpNaming.ResolveObjectNames (beside
        // NamesClassName) is the ONE place a data name is resolved.
        var names = fragment
            ? CSharpNaming.ResolveSuperFragmentNames(entity, strategy)
            : CSharpNaming.ResolveObjectNames(entity, strategy);
        if (names is null)
        {
            // Filter() is the participation test: an object it accepts always resolves names.
            if (!fragment && Filter(entity))
                throw new InvalidOperationException(
                    $"{entity.Name}: Filter() matched (a primary source exists) but ResolveObjectNames " +
                    "returned null.");
            return null;
        }

        var superCls = names.SuperNames is null
            ? null
            : CSharpNaming.NamesClassName(names.SuperNames.Name);

        // The collision guard runs over the WHOLE effective member set, never just what this
        // class declares, and never per-collection. Two reasons, and both were paid for:
        //
        //  - Once a child stopped restating its inherited constants, an own-only check could
        //    no longer see a collision that spans the inheritance boundary — and the compiler
        //    would not catch it either, because a derived `const` HIDES the base's rather than
        //    clashing with it. The file would compile while ColumnsByField mapped the
        //    inherited field name to the child's column.
        //  - Per-collection is not enough now that four node kinds share one flat member
        //    namespace: `uq_cust_email` (an identity) and `uqCustEmail` (an index) yield the
        //    same member from different collections, and one would silently overwrite the
        //    other.
        var byMember = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var m in MemberGroups(names, ownOnly: false).SelectMany(g => g))
        {
            if (byMember.TryGetValue(m.Name, out var first))
                throw new InvalidOperationException(
                    $"{entity.Name}: {first} and {m.NodePath} both yield the constant member " +
                    $"\"{m.Name}\". Rename one, or give it an explicit @column.");
            byMember[m.Name] = m.NodePath;
        }

        foreach (var member in CollidingFlattenedMembers(names).OrderBy(m => m, StringComparer.Ordinal))
            ctx.Warn($"names: {entity.Name}: the flattened column constant \"{member}\" would share its name " +
                "with another constant of the artifact, so it is not emitted. Rename the field or the " +
                "value-object member to get it.");

        // C# class inheritance makes every base constant a member of this class too. When this
        // object resolves a field differently from its base (a flattened field redeclared as
        // jsonb, say), a base constant can name a column this table does not have; then the
        // artifact is emitted complete, with no base, rather than inheriting it.
        var inherited = InheritedMembers(entity, strategy);
        var full = MemberGroups(names, ownOnly: false).SelectMany(g => g).Select(m => m.Name).ToHashSet(StringComparer.Ordinal);
        if (superCls is not null && !inherited.IsSubsetOf(full))
        {
            superCls = null;
            inherited = [];
        }
        var groups = MemberGroups(names, ownOnly: superCls is not null);

        var ns = PackageBindingResolver.Resolve(ctx.Config, PackageBindingResolver.EffectivePackage(entity), entity.Name, fallbackContext: entity.Name);
        ctx.Claim($"the C# namespace {ns}", cls, entity.ResolutionKey(),
            "map the packages to distinct namespaces (csharp.packageNamespaces, or GenConfig.PackageNamespaces), or rename one");
        // The base artifact is emitted in the BASE's namespace (the same resolution, below, applied
        // to it), which is not this one when the two bind to different packages. Without the
        // `using` the `: <Base>Names` clause does not resolve (CS0246).
        string? superNs = null;
        if (superCls is not null && CSharpNaming.NamesArtifactSuperOf(entity) is { } sup)
        {
            var resolved = PackageBindingResolver.Resolve(ctx.Config, PackageBindingResolver.EffectivePackage(sup), sup.Name, fallbackContext: sup.Name);
            if (!string.IsNullOrEmpty(resolved) && resolved != ns) superNs = resolved;
        }

        var w = NewWriter();
        WriteFileHeader(w, superNs);
        w.Blank();
        // Task 4 (§A6) — the same per-package resolution EntityGenerator uses for the
        // entity itself, so a package carrying a PackageNamespaces override still lands
        // its <Entity>Names companion in the SAME namespace as the entity it describes
        // (the promise the consumption sites rely on: no new `using` is required).
        // Bare ctx.Config.Namespace would silently break that promise whenever a
        // per-package override is configured.
        w.Line($"namespace {ns};");
        w.Blank();
        WriteTypeDoc(w, entity);
        // `abstract class`, not `static class`: a static class can neither inherit nor be
        // inherited, and this artifact now extends its parent's rather than restating it.
        // Abstract keeps the "never instantiate this" guarantee a static class gave, and a
        // `const` is inherited — `CouponAuthNames.IdColumn` resolves through the base — so
        // every consumption site is unchanged.
        var extends = superCls is null ? "" : $" : {superCls}";
        using (w.Braced($"public abstract class {cls}{extends}"))
        {
            WriteMembers(w, groups.Where(g => g.Count > 0), inherited);
            WriteColumnsByField(w, names, hasBase: superCls is not null);
        }

        return new EmittedFile(OutputPaths.Of(entity, ctx, $"{cls}.g.cs"), w.ToString()) { SourceNode = entity.ResolutionKey() };
    }

    // The pieces of the file, one overridable method each (ADR-0063 item 7): a subclass changes the
    // piece it wants and keeps the rest. Not a stability contract.

    /// <summary>The writer the file is written on.</summary>
    protected virtual CsWriter NewWriter() => new();

    /// <summary>The generated-file marker, the nullable context and the usings, with the base artifact's
    /// namespace when it is not this one.</summary>
    protected virtual void WriteFileHeader(CsWriter w, string? baseNamespace)
    {
        w.GeneratedFileHeader("names-generator");
        w.Using("System.Collections.Generic");
        if (baseNamespace is not null) w.Using(baseNamespace);
    }

    /// <summary>The XML doc on the artifact's class.</summary>
    protected virtual void WriteTypeDoc(CsWriter w, MetaObject entity) => w.DocSummary(
        $"GENERATED — per-object physical database names for {CSharpNaming.Pascal(entity.Name)} (spec A1/A2/A6).");

    /// <summary>The constants, one group after another, a blank line after each.</summary>
    protected virtual void WriteMembers(CsWriter w, IEnumerable<List<Member>> groups, IReadOnlySet<string> inherited)
    {
        foreach (var group in groups)
        {
            foreach (var m in group)
            {
                if (m.Attribute is { } attribute) w.Line(attribute);
                w.Line($"public {(inherited.Contains(m.Name) ? "new " : "")}{m.Decl}");
            }
            w.Blank();
        }
    }

    /// <summary>
    /// <c>ColumnsByField</c>, COMPLETE — every field, inherited included — because it is
    /// the lookup surface, and a miss on an inherited field is exactly the fallback-to-
    /// literal this artifact removes. It repeats no LITERAL: an inherited entry's value
    /// is the base's own const, reached through the base class. <c>new</c> because a derived
    /// class hides the base's field rather than overriding it (a static field cannot be
    /// virtual), which is what makes <c>&lt;Sub&gt;Names.ColumnsByField</c> the complete one.
    /// </summary>
    protected virtual void WriteColumnsByField(CsWriter w, ObjectNames names, bool hasBase)
    {
        var hides = hasBase ? "new " : "";
        using (w.Braced($"public static {hides}readonly Dictionary<string, string> ColumnsByField = new({Fx}System.StringComparer.Ordinal)", "};"))
        {
            var skippedMembers = CollidingFlattenedMembers(names);
            foreach (var f in names.Fields.Values.OrderBy(v => v.Name, StringComparer.Ordinal))
            {
                // A flattened field has no entry of its own: only its member keys.
                if (f.Column is not null)
                    w.Line($"[\"{f.Name}\"] = {CSharpNaming.FieldMemberName(f.Name, CSharpNaming.MEMBER_COLUMN)},");
                // A flattened member is keyed `<field>.<member>`, the path the naming corpus uses.
                foreach (var m in FlattenedMembers(f))
                {
                    var memberName = CSharpNaming.FlattenedColumnMemberName(f.Name, m.Name);
                    if (!skippedMembers.Contains(memberName))
                        w.Line($"[\"{f.Name}.{m.Name}\"] = {memberName},");
                }
            }
        }
    }
}
