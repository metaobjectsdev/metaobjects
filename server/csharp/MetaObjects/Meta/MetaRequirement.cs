// MetaRequirement — concrete node class for type=requirement nodes.
// Both registered subtypes (functional / architectural) are backed by this one class.
//
// Ported 1:1 from
// server/typescript/packages/metadata/src/core/requirement/meta-requirement.ts.

namespace MetaObjects.Meta;

/// <summary>
/// Concrete node class for <c>requirement.*</c> nodes.
/// Extends <see cref="MetaData"/> directly: no model wrapper, no metaOf() indirection.
/// </summary>
// ADR-0039: every getter below uses the RESOLVING Attr() accessor — a requirement that
// `extends` an abstract parent inherits its properties.
public class MetaRequirement(TypeId typeId, string name) : MetaData(typeId, name)
{
    /// <summary>What the product does for a user — checked by EXISTENCE.</summary>
    public bool IsFunctional() => SubType == REQUIREMENT_SUBTYPE_FUNCTIONAL;

    /// <summary>How the system is built — checked by UNIVERSALITY (the opposite polarity).</summary>
    public bool IsArchitectural() => SubType == REQUIREMENT_SUBTYPE_ARCHITECTURAL;

    /// <summary>
    /// 1 solution · 2 segment · 3 service · 4 what it does · 5 how it does it. Architectural
    /// requirements carry it OPTIONALLY: absent means a flat, object-independent policy,
    /// present opts the node into a levelled tree (e.g. a quality taxonomy).
    /// ADR-0039: resolving — @level may be inherited via extends.
    /// </summary>
    public int? Level => RawLevel switch
    {
        // Saturating, never wrapping: an out-of-range integer must not read as a valid level.
        // Callers that need the number as authored (the gate's message) read RawLevel.
        long l => (int)Math.Clamp(l, int.MinValue, int.MaxValue),
        _ => null,
    };

    /// <summary>
    /// <c>@level</c> as authored, without narrowing: the number a diagnostic must print, and the one
    /// range checks compare, so a value beyond <c>int</c> is reported as itself.
    /// ADR-0039: resolving — @level may be inherited via extends.
    /// </summary>
    public long? RawLevel =>
        // An `int`-typed attr arrives as long OR int (ValueMatchesType accepts both).
        Attr(REQUIREMENT_ATTR_LEVEL) switch
        {
            int i => i,
            long l => l,
            _ => null,
        };

    /// <summary>
    /// The lifecycle status (a closed enum: planned / live / partial).
    /// ADR-0039: resolving — inheritable via extends.
    /// </summary>
    public string? Status => Attr(REQUIREMENT_ATTR_STATUS) as string;

    /// <summary>
    /// FQN references to the model nodes realising this requirement.
    /// ADR-0039: resolving — inheritable via extends.
    /// </summary>
    public IReadOnlyList<string> ImplementedBy
    {
        get
        {
            var v = Attr(REQUIREMENT_ATTR_IMPLEMENTED_BY);
            return v is IReadOnlyList<string> list ? list : [];
        }
    }

    /// <summary>
    /// What was DECIDED about the outstanding work — a different question from whether the
    /// work is done, which is what <c>@status</c> answers. <c>null</c> means UNDECIDED, a
    /// real state and the one a review exists to find.
    /// ADR-0039: resolving — inheritable via extends.
    /// </summary>
    public string? Disposition => Attr(REQUIREMENT_ATTR_DISPOSITION) as string;

    /// <summary>
    /// Issue/ticket references for outstanding work. Free-form and NEVER resolved —
    /// <c>verify</c> has no network, so nothing here is checked
    /// to exist.
    /// ADR-0039: resolving — inheritable via extends.
    /// </summary>
    public IReadOnlyList<string> TrackedBy
    {
        get
        {
            var v = Attr(REQUIREMENT_ATTR_TRACKED_BY);
            return v is IReadOnlyList<string> list ? list : [];
        }
    }

    /// <summary>
    /// Intended but not built. Its nodes may legitimately not exist yet, and it must NOT
    /// count toward object coverage — planning a capability cannot be allowed to silence
    /// the warning that nothing implements it.
    /// </summary>
    public bool IsPlanned() => Status == REQUIREMENT_STATUS_PLANNED;

    /// <summary>
    /// Built, then deliberately removed. Exempt from every check that assumes a built
    /// thing, never counts toward object coverage, and may not carry
    /// <c>@implementedBy</c> (the loader refuses it).
    /// </summary>
    public bool IsRetired() => Status == REQUIREMENT_STATUS_RETIRED;

    /// <summary>
    /// The requirement that REPLACED this one (FR-039). Legal on <c>retired</c> only;
    /// <c>verify</c> resolves it against the ledger, so a supersession chain stays
    /// walkable. A blank value is absent, as in the TypeScript reference.
    /// ADR-0039: resolving — inheritable via extends.
    /// </summary>
    public string? SupersededBy =>
        Attr(REQUIREMENT_ATTR_SUPERSEDED_BY) is string v && v.Trim() != "" ? v : null;

    /// <summary>True when there is outstanding work, so a <c>@disposition</c> says something.</summary>
    public bool HasOutstandingWork()
    {
        string? status = Status;
        return status is not null
            && REQUIREMENT_STATUSES_WITH_OUTSTANDING_WORK.Contains(status);
    }

    /// <summary>
    /// True when this requirement is permitted to reference the model at all.
    ///
    /// An UNLEVELLED architectural requirement always may — its claim set is the whole
    /// point, and that is the original flat form. Once a level is PRESENT the node has
    /// opted into a tree, and the link floor applies to it exactly as it does to a
    /// functional one, so an "ISO 25010 Security" grouping node cannot quietly start
    /// naming entities. Levelling is the opt-in; enforcing the floor unconditionally would
    /// have broken every existing flat policy.
    /// </summary>
    public bool MayReferenceModel()
    {
        int? level = Level;
        if (level is null) return IsArchitectural();
        return level.Value >= REQUIREMENT_LINK_FLOOR_LEVEL;
    }

    /// <summary>
    /// True when a dangling <c>@implementedBy</c> is an ERROR rather than expected.
    /// `planned` is the only exemption — there the nodes do not exist YET.
    /// </summary>
    public bool RequiresLiveNodes()
    {
        string? status = Status;
        return status is not null
            && REQUIREMENT_STATUSES_REQUIRING_LIVE_NODES.Contains(status);
    }
}
