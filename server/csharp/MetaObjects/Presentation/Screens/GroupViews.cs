// GroupViews(object, name) — the single helper every generator and hand code calls to read
// an object's effective view entries for a named group, with the section 3.3 defaults (ADR-0075).
//
// ADR-0039: resolving throughout — reads effective groups, effective `@views`, effective fields,
// effective views on fields, effective identities and effective `layout.dataGrid @columns`.

using MetaObjects.Core.Field;
using MetaObjects.Meta;
using static MetaObjects.Core.Field.FieldConstants;
using static MetaObjects.Core.Identity.IdentityConstants;
using static MetaObjects.Presentation.Layout.LayoutConstants;
using static MetaObjects.Presentation.Screens.ScreensConstants;
using static MetaObjects.Shared.BaseTypes;

namespace MetaObjects.Presentation.Screens;

/// <summary>One resolved entry of a view group (<see cref="MetaGroups.GroupViews"/>).</summary>
public sealed record GroupViewEntry(string Text, MetaData? Field, MetaData? View);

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

    private static List<string> ReadStringListAttr(MetaData node, string attrName)
    {
        var raw = node.Attr(attrName);
        if (raw is IEnumerable<string> sl) return sl.ToList();
        if (raw is IEnumerable<object?> ol) return ol.OfType<string>().ToList();
        return [];
    }

    private static List<string> PrimaryKeyFieldNames(MetaData obj)
    {
        var outList = new List<string>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var child in obj.Children())
        {
            if (child.Type != TYPE_IDENTITY || child.SubType != IDENTITY_SUBTYPE_PRIMARY) continue;
            foreach (var f in ReadStringListAttr(child, IDENTITY_ATTR_FIELDS))
            {
                if (seen.Add(f)) outList.Add(f);
            }
        }
        return outList;
    }

    private static HashSet<string> GeneratedPrimaryKeyFields(MetaData obj)
    {
        var outSet = new HashSet<string>(StringComparer.Ordinal);
        foreach (var child in obj.Children())
        {
            if (child.Type != TYPE_IDENTITY || child.SubType != IDENTITY_SUBTYPE_PRIMARY) continue;
            if (child.Attr(IDENTITY_ATTR_GENERATION) is not string gen || gen.Length == 0 || gen == GENERATION_ASSIGNED)
                continue;
            foreach (var f in ReadStringListAttr(child, IDENTITY_ATTR_FIELDS))
            {
                outSet.Add(f);
            }
        }
        return outSet;
    }

    private static bool IsSettable(MetaData field, HashSet<string> generatedPks, bool isUpdate)
    {
        if (field.Attr(FIELD_ATTR_FORM_EXCLUDE) is true) return false;
        if (CredentialFields.IsCredential(field)) return false;
        if (field.Attr(FIELD_ATTR_MUTABILITY) is string m)
        {
            if (m == MUTABILITY_READ_ONLY) return false;
            if (isUpdate && m == MUTABILITY_WRITE_ONCE) return false;
        }
        if (field.Attr(FIELD_ATTR_AUTO_SET) is string autoSet && autoSet.Length > 0) return false;
        if (field.Children().Any(c => c.Type == TYPE_ORIGIN)) return false;
        if (generatedPks.Contains(field.Name)) return false;
        if (IsDbAutoDefault(field)) return false;
        return true;
    }

    private static bool IsFieldRequired(MetaData field)
    {
        if (field.Attr(FIELD_ATTR_REQUIRED) is true) return true;
        return field.Children().Any(c => c.Type == TYPE_VALIDATOR && c.SubType == "required");
    }

    private static bool IsTextFieldForChoice(MetaData field) =>
        field.SubType == FIELD_SUBTYPE_STRING && !field.IsArray && !CredentialFields.IsCredential(field);

    private static List<MetaData> EffectiveFields(MetaData obj) =>
        obj.Children().Where(c => c.Type == TYPE_FIELD).ToList();

    private static MetaData? DefaultViewForField(MetaData field) =>
        field.Children().FirstOrDefault(c => c.Type == TYPE_VIEW);

    private static GroupViewEntry FieldDefaultEntry(MetaData field) =>
        new(field.Name, field, DefaultViewForField(field));

    private static GroupViewEntry ResolveEntry(Dictionary<string, MetaData> fieldMap, string text)
    {
        int dotIdx = text.IndexOf('.');
        if (dotIdx == -1)
        {
            fieldMap.TryGetValue(text, out MetaData? field);
            return new GroupViewEntry(text, field, field is not null ? DefaultViewForField(field) : null);
        }
        string fieldName = text[..dotIdx];
        string viewName = text[(dotIdx + 1)..];
        if (fieldName.Length == 0 || viewName.Length == 0 || viewName.Contains('.'))
            return new GroupViewEntry(text, null, null);
        if (!fieldMap.TryGetValue(fieldName, out MetaData? resolvedField))
            return new GroupViewEntry(text, null, null);
        MetaData? view = resolvedField.Children().FirstOrDefault(c => c.Type == TYPE_VIEW && c.Name == viewName);
        return new GroupViewEntry(text, resolvedField, view);
    }

    private static MetaData? EffectiveGroup(MetaData obj, string name) =>
        obj.Children().FirstOrDefault(
            c => c.Type == TYPE_GROUP && c.SubType == GROUP_SUBTYPE_VIEWS && c.Name == name);

    private static List<string>? DataGridColumns(MetaData obj)
    {
        var grids = obj.Children()
            .Where(c => c.Type == TYPE_LAYOUT && c.SubType == LAYOUT_SUBTYPE_DATA_GRID)
            .ToList();
        var ordered = grids.Where(g => g.Name == GROUP_NAME_LIST)
            .Concat(grids.Where(g => g.Name != GROUP_NAME_LIST));
        foreach (var grid in ordered)
        {
            var cols = ReadStringListAttr(grid, LAYOUT_DATA_GRID_ATTR_COLUMNS);
            if (cols.Count > 0) return cols;
        }
        return null;
    }

    /// <summary>
    /// Return the ordered view entries of group <paramref name="name"/> on <paramref name="obj"/>,
    /// applying the ADR-0075 section 3.3 defaults when the group is not explicitly declared.
    /// </summary>
    public static IReadOnlyList<GroupViewEntry> GroupViews(MetaData obj, string name)
    {
        var fields = EffectiveFields(obj);
        var fieldMap = new Dictionary<string, MetaData>(StringComparer.Ordinal);
        foreach (var f in fields) fieldMap[f.Name] = f;

        MetaData? group = EffectiveGroup(obj, name);
        if (group is not null)
        {
            return ReadStringListAttr(group, GROUP_ATTR_VIEWS)
                .Select(entry => ResolveEntry(fieldMap, entry))
                .ToList();
        }
        if (name == GROUP_NAME_LIST)
        {
            List<string>? cols = DataGridColumns(obj);
            if (cols is not null) return cols.Select(col => ResolveEntry(fieldMap, col)).ToList();
            return fields.Select(FieldDefaultEntry).ToList();
        }
        if (name == GROUP_NAME_VIEW)
        {
            return fields.Select(FieldDefaultEntry).ToList();
        }
        if (name == GROUP_NAME_CREATE)
        {
            var generatedPks = GeneratedPrimaryKeyFields(obj);
            return fields.Where(f => IsSettable(f, generatedPks, isUpdate: false)).Select(FieldDefaultEntry).ToList();
        }
        if (name == GROUP_NAME_UPDATE)
        {
            var generatedPks = GeneratedPrimaryKeyFields(obj);
            return fields.Where(f => IsSettable(f, generatedPks, isUpdate: true)).Select(FieldDefaultEntry).ToList();
        }
        if (name == GROUP_NAME_CHOICE)
        {
            MetaData? reqText = fields.FirstOrDefault(f => IsTextFieldForChoice(f) && IsFieldRequired(f));
            if (reqText is not null) return [FieldDefaultEntry(reqText)];
            MetaData? firstText = fields.FirstOrDefault(IsTextFieldForChoice);
            if (firstText is not null) return [FieldDefaultEntry(firstText)];
            var pkEntries = new List<GroupViewEntry>();
            foreach (var pkName in PrimaryKeyFieldNames(obj))
            {
                if (fieldMap.TryGetValue(pkName, out MetaData? f)) pkEntries.Add(FieldDefaultEntry(f));
            }
            return pkEntries;
        }
        return [];
    }
}
