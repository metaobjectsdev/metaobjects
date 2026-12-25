// GroupMembers(object, name) — the single helper every generator and hand code calls to read
// an object's effective member names for a named group, with the section 3 defaults (ADR-0075).
//
// ADR-0039: resolving throughout — reads effective groups, effective members, effective fields,
// effective identities and effective layout.dataGrid @columns.

using MetaObjects.Core.Field;
using MetaObjects.Meta;
using static MetaObjects.Core.Field.FieldConstants;
using static MetaObjects.Core.Identity.IdentityConstants;
using static MetaObjects.Presentation.Layout.LayoutConstants;
using static MetaObjects.Presentation.Screens.ScreensConstants;
using static MetaObjects.Shared.BaseTypes;

namespace MetaObjects.Presentation.Screens;

public static class MetaGroups
{
    private static bool IsDbAutoDefault(MetaData field)
    {
        if (field.Attr("dbDefault") is string dbDef)
        {
            string upper = dbDef.ToUpperInvariant();
            return upper is "CURRENT_TIMESTAMP" or "NOW" or "NOW()";
        }
        if (field.SubType == "enum") return false;
        if (field.Attr(FIELD_ATTR_DEFAULT) is not string def) return false;
        string defUpper = def.ToUpperInvariant();
        return defUpper is "CURRENT_TIMESTAMP" or "NOW" or "NOW()";
    }

    private static HashSet<string> GeneratedPrimaryKeyFields(MetaData obj)
    {
        var outSet = new HashSet<string>(StringComparer.Ordinal);
        foreach (var child in obj.Children())
        {
            if (child.Type != TYPE_IDENTITY || child.SubType != IDENTITY_SUBTYPE_PRIMARY) continue;
            if (child.Attr(IDENTITY_ATTR_GENERATION) is not string gen || gen.Length == 0 || gen == GENERATION_ASSIGNED)
                continue;
            if (child.Attr(IDENTITY_ATTR_FIELDS) is IEnumerable<object?> list)
            {
                foreach (var item in list)
                {
                    if (item is string s) outSet.Add(s);
                }
            }
            else if (child.Attr(IDENTITY_ATTR_FIELDS) is IEnumerable<string> strList)
            {
                foreach (var s in strList) outSet.Add(s);
            }
        }
        return outSet;
    }

    private static bool IsServerSetForCreate(MetaData field, HashSet<string> generatedPks)
    {
        if (field.Attr(FIELD_ATTR_FORM_EXCLUDE) is true) return true;
        if (CredentialFields.IsCredential(field)) return true;
        if (field.Attr(FIELD_ATTR_MUTABILITY) is string m && m == MUTABILITY_READ_ONLY) return true;
        if (field.Attr(FIELD_ATTR_AUTO_SET) is string autoSet && autoSet.Length > 0) return true;
        if (field.Children().Any(c => c.Type == TYPE_ORIGIN)) return true;
        if (generatedPks.Contains(field.Name)) return true;
        if (IsDbAutoDefault(field)) return true;
        return false;
    }

    private static List<MetaData> EffectiveFields(MetaData obj) =>
        obj.Children().Where(c => c.Type == TYPE_FIELD).ToList();

    private static MetaData? EffectiveGroup(MetaData obj, string name) =>
        obj.Children().FirstOrDefault(
            c => c.Type == TYPE_GROUP && c.SubType == GROUP_SUBTYPE_MEMBERS && c.Name == name);

    private static List<string>? DataGridColumns(MetaData obj)
    {
        var grids = obj.Children()
            .Where(c => c.Type == TYPE_LAYOUT && c.SubType == LAYOUT_SUBTYPE_DATA_GRID)
            .ToList();
        var ordered = grids.Where(g => g.Name == GROUP_NAME_LIST)
            .Concat(grids.Where(g => g.Name != GROUP_NAME_LIST));
        foreach (var grid in ordered)
        {
            var raw = grid.Attr(LAYOUT_DATA_GRID_ATTR_COLUMNS);
            var cols = new List<string>();
            if (raw is IEnumerable<string> sl)
            {
                cols.AddRange(sl);
            }
            else if (raw is IEnumerable<object?> ol)
            {
                foreach (var item in ol)
                {
                    if (item is string s) cols.Add(s);
                }
            }
            if (cols.Count > 0) return cols;
        }
        return null;
    }

    /// <summary>
    /// Return the ordered field names of group <paramref name="name"/> on <paramref name="obj"/>,
    /// applying the ADR-0075 defaults when the group is not explicitly declared.
    /// </summary>
    public static IReadOnlyList<string> GroupMembers(MetaData obj, string name)
    {
        MetaData? group = EffectiveGroup(obj, name);
        if (group is not null)
        {
            return group.Children()
                .Where(c => c.Type == TYPE_MEMBER && c.SubType == MEMBER_SUBTYPE_FIELD)
                .Select(m => m.Name)
                .ToList();
        }
        if (name == GROUP_NAME_UPDATE)
        {
            return GroupMembers(obj, GROUP_NAME_CREATE);
        }
        if (name == GROUP_NAME_CREATE)
        {
            var generatedPks = GeneratedPrimaryKeyFields(obj);
            return EffectiveFields(obj)
                .Where(f => !IsServerSetForCreate(f, generatedPks))
                .Select(f => f.Name)
                .ToList();
        }
        if (name == GROUP_NAME_VIEW)
        {
            return EffectiveFields(obj).Select(f => f.Name).ToList();
        }
        if (name == GROUP_NAME_LIST)
        {
            List<string>? cols = DataGridColumns(obj);
            if (cols is not null) return cols;
            return EffectiveFields(obj).Select(f => f.Name).ToList();
        }
        return [];
    }
}
