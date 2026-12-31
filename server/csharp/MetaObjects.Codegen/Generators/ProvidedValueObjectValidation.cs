// Model-driven validation emitter for externally-@provided value objects.
//
// A hand-written C# class for a `@provided` value object may live in another assembly (so
// `ValueObjectValidator`'s same-assembly reflection walk skips it) and may carry no
// DataAnnotations attributes (`[Required]`, `[MaxLength]`, `[Range]`, `[RegularExpression]`).
// RoutesGenerator and ServiceRoutesGenerator therefore emit static `ValidateProvided<Name>(...)`
// helper methods ONLY when an entity/operation actually reaches a `@provided` value object —
// keeping output for models without `@provided` value objects 100% byte-identical.
//
// Each generated helper checks every declared model constraint (`@required`, `@maxLength`,
// `validator.length`, `validator.numeric`, `validator.regex`, `validator.array`,
// `@stringFormat`, required non-empty string Pin 1, and nested value objects — both `@provided`
// and generated) against the instance's PascalCase properties, recording issues in
// `ValidationIssues` with the exact same wire paths and Zod codes as `ValueObjectValidator`.

using MetaObjects.Codegen.Writer;
using MetaObjects.Meta;
using static MetaObjects.Core.Field.FieldConstants;
using static MetaObjects.Core.Validator.ValidatorConstants;

namespace MetaObjects.Codegen.Generators;

/// <summary>Emits model-driven validation helpers and call sites for <c>@provided</c> value objects.</summary>
public static class ProvidedValueObjectValidation
{
    /// <summary>True iff <paramref name="vo"/> is itself <c>@provided</c> or transitively reaches one.</summary>
    public static bool NeedsProvidedValidation(MetaObject vo, MetaRoot root) =>
        ValueObjectNames.IsProvided(vo) || ReachesProvided(vo, root);

    /// <summary>True iff <paramref name="obj"/> has any <c>field.object</c> or <c>field.map</c>
    /// (<c>@objectRef</c>) that reaches a <c>@provided</c> value object.</summary>
    public static bool ReachesProvided(MetaObject obj, MetaRoot root)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        return Walk(obj);

        bool Walk(MetaObject cur)
        {
            if (!seen.Add(cur.ResolutionKey())) return false;
            foreach (var f in cur.Fields())
            {
                if (f.SubType != FIELD_SUBTYPE_OBJECT && f.SubType != FIELD_SUBTYPE_MAP) continue;
                if (f.ObjectRef is null) continue;
                if (ValueObjectNames.ResolveFieldRef(f, root) is not { } target || !target.IsValue()) continue;
                if (ValueObjectNames.IsProvided(target) || Walk(target)) return true;
            }
            return false;
        }
    }

    /// <summary>The generated helper method name for <paramref name="vo"/>.</summary>
    public static string MethodName(MetaObject vo, MetaRoot root) =>
        $"ValidateProvided{ValueObjectNames.MemberKey(vo, root)}";

    /// <summary>
    /// Emit the call site that validates a field value (single VO, array of VOs, or map of VOs)
    /// when <see cref="NeedsProvidedValidation"/> is true. For a generated VO that nests a
    /// <c>@provided</c> VO, runs <c>ValueObjectValidator.Collect</c> first (for the generated VO's
    /// own DataAnnotations) and then walks into the nested <c>@provided</c> validator; for a
    /// direct <c>@provided</c> VO, runs the model-driven validator directly.
    /// </summary>
    public static void WriteFieldValidation(
        CsWriter w, MetaObject target, string valueExpr, string wireName,
        bool isArray, bool isMap, string issuesVar, string jsonOptsVar, MetaRoot root)
    {
        var wire = CSharpNaming.CSharpStringLiteral(wireName);
        if (!ValueObjectNames.IsProvided(target))
            w.Line($"ValueObjectValidator.Collect({valueExpr}, {issuesVar}, {jsonOptsVar}, \"{wire}\");");

        var method = MethodName(target, root);
        if (isMap)
        {
            w.Line($"if ({valueExpr} is not null)");
            w.Open("{");
            w.Line($"foreach (var __kv in {valueExpr})");
            using (w.Hanging()) w.Line($"{method}(__kv.Value, {issuesVar}, {jsonOptsVar}, \"{wire}\", __kv.Key);");
            w.Close("}");
        }
        else if (isArray)
        {
            w.Line($"if ({valueExpr} is not null)");
            w.Open("{");
            w.Line("var __idx = 0;");
            w.Line($"foreach (var __el in {valueExpr})");
            using (w.Hanging()) w.Line($"{method}(__el, {issuesVar}, {jsonOptsVar}, \"{wire}\", __idx++);");
            w.Close("}");
        }
        else
        {
            w.Line($"{method}({valueExpr}, {issuesVar}, {jsonOptsVar}, \"{wire}\");");
        }
    }

    /// <summary>
    /// Emit one <c>internal static void ValidateProvided&lt;Name&gt;(...)</c> helper for every
    /// value object reachable from <paramref name="roots"/> that is <c>@provided</c> or bridges to
    /// one. Emits nothing at all when no <c>@provided</c> value object is reached.
    /// </summary>
    public static void WriteHelpers(
        CsWriter w, IEnumerable<MetaObject> roots, MetaRoot root, GenConfig config,
        string fromNamespace, string fx)
    {
        var closure = CollectClosure(roots, root);
        if (closure.Count == 0) return;

        foreach (var vo in closure)
        {
            w.Blank();
            WriteHelperMethod(w, vo, root, config, fromNamespace, fx);
        }
    }

    private static List<MetaObject> CollectClosure(IEnumerable<MetaObject> roots, MetaRoot root)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var queue = new Queue<MetaObject>();
        var result = new List<MetaObject>();

        void Consider(MetaObject? vo)
        {
            if (vo is null || !vo.IsValue() || !NeedsProvidedValidation(vo, root)) return;
            if (seen.Add(vo.ResolutionKey())) queue.Enqueue(vo);
        }

        foreach (var r in roots)
        {
            Consider(r);
            foreach (var f in r.Fields())
            {
                if (f.SubType != FIELD_SUBTYPE_OBJECT && f.SubType != FIELD_SUBTYPE_MAP) continue;
                if (f.ObjectRef is null) continue;
                Consider(ValueObjectNames.ResolveFieldRef(f, root));
            }
        }

        while (queue.Count > 0)
        {
            var vo = queue.Dequeue();
            result.Add(vo);
            foreach (var f in vo.Fields())
            {
                if (f.SubType != FIELD_SUBTYPE_OBJECT && f.SubType != FIELD_SUBTYPE_MAP) continue;
                if (f.ObjectRef is null) continue;
                Consider(ValueObjectNames.ResolveFieldRef(f, root));
            }
        }

        return result
            .OrderBy(v => ValueObjectNames.MemberKey(v, root), StringComparer.Ordinal)
            .ThenBy(v => v.ResolutionKey(), StringComparer.Ordinal)
            .ToList();
    }

    private static void WriteHelperMethod(
        CsWriter w, MetaObject vo, MetaRoot root, GenConfig config, string fromNamespace, string fx)
    {
        var voType = ValueObjectNames.TypeRef(vo, root, config, fromNamespace);
        var method = MethodName(vo, root);
        w.Line($"internal static void {method}({voType}? value, ValidationIssues issues, {fx}System.Text.Json.JsonSerializerOptions? jsonOpts, params object[] path)");
        w.Open("{");
        w.Line("if (value is null) return;");

        if (ValueObjectNames.IsProvided(vo))
        {
            foreach (var field in vo.Fields())
                WriteProvidedFieldChecks(w, vo, field, root, config, fx);
        }
        else
        {
            // Non-@provided bridge value object (e.g., LineItem -> Money): its own scalar
            // DataAnnotations are validated by ValueObjectValidator.Collect; only descend into
            // nested object/map fields that reach a @provided value object.
            foreach (var field in vo.Fields())
                WriteBridgeFieldDescent(w, field, root, config);
        }

        w.Close("}");
    }

    private static void WriteBridgeFieldDescent(CsWriter w, MetaField field, MetaRoot root, GenConfig config)
    {
        if (field.SubType != FIELD_SUBTYPE_OBJECT && field.SubType != FIELD_SUBTYPE_MAP) return;
        if (field.ObjectRef is null) return;
        if (ValueObjectNames.ResolveFieldRef(field, root) is not { } target || !target.IsValue()) return;
        if (!NeedsProvidedValidation(target, root)) return;

        var prop = CSharpNaming.PropertyName(field, config);
        var wire = CSharpNaming.CSharpStringLiteral(CSharpNaming.JsonName(field));
        var method = MethodName(target, root);

        if (field.SubType == FIELD_SUBTYPE_MAP)
        {
            w.Line($"if (value.{prop} is not null)");
            w.Open("{");
            w.Line($"foreach (var __kv in value.{prop})");
            using (w.Hanging()) w.Line($"{method}(__kv.Value, issues, jsonOpts, [.. path, \"{wire}\", __kv.Key]);");
            w.Close("}");
        }
        else if (field.ResolvedIsArray())
        {
            w.Line($"if (value.{prop} is not null)");
            w.Open("{");
            w.Line("var __idx = 0;");
            w.Line($"foreach (var __el in value.{prop})");
            using (w.Hanging()) w.Line($"{method}(__el, issues, jsonOpts, [.. path, \"{wire}\", __idx++]);");
            w.Close("}");
        }
        else
        {
            w.Line($"{method}(value.{prop}, issues, jsonOpts, [.. path, \"{wire}\"]);");
        }
    }

    private static void WriteProvidedFieldChecks(
        CsWriter w, MetaObject vo, MetaField field, MetaRoot root, GenConfig config, string fx)
    {
        var prop = CSharpNaming.PropertyName(field, config);
        var wire = CSharpNaming.CSharpStringLiteral(CSharpNaming.JsonName(field));
        var required = CSharpNaming.IsRequired(vo, field);

        if (field.SubType == FIELD_SUBTYPE_OBJECT)
        {
            var target = field.ObjectRef is not null ? ValueObjectNames.ResolveFieldRef(field, root) : null;
            var hasNested = target is not null && target.IsValue();
            if (field.ResolvedIsArray())
            {
                var (amin, amax) = ArrayBounds(field);
                if (required)
                    w.Line($"if (value.{prop} is null) issues.Add(\"invalid_type\", \"{wire} is required\", [.. path, \"{wire}\"]);");
                if (amin is not null || amax is not null || hasNested)
                {
                    w.Line(required ? "else" : $"if (value.{prop} is not null)");
                    w.Open("{");
                    WriteArrayCountChecks(w, prop, wire, amin, amax, fx);
                    if (hasNested)
                    {
                        if (!ValueObjectNames.IsProvided(target!))
                            w.Line($"ValueObjectValidator.Collect(value.{prop}, issues, jsonOpts, [.. path, \"{wire}\"]);");
                        if (NeedsProvidedValidation(target!, root))
                        {
                            w.Line("var __idx = 0;");
                            w.Line($"foreach (var __el in value.{prop})");
                            using (w.Hanging()) w.Line($"{MethodName(target!, root)}(__el, issues, jsonOpts, [.. path, \"{wire}\", __idx++]);");
                        }
                    }
                    w.Close("}");
                }
            }
            else
            {
                if (required)
                    w.Line($"if (value.{prop} is null) issues.Add(\"invalid_type\", \"{wire} is required\", [.. path, \"{wire}\"]);");
                if (hasNested)
                {
                    w.Line(required ? "else" : $"if (value.{prop} is not null)");
                    w.Open("{");
                    if (!ValueObjectNames.IsProvided(target!))
                        w.Line($"ValueObjectValidator.Collect(value.{prop}, issues, jsonOpts, [.. path, \"{wire}\"]);");
                    if (NeedsProvidedValidation(target!, root))
                        w.Line($"{MethodName(target!, root)}(value.{prop}, issues, jsonOpts, [.. path, \"{wire}\"]);");
                    w.Close("}");
                }
            }
            return;
        }

        if (field.SubType == FIELD_SUBTYPE_MAP)
        {
            var target = field.ObjectRef is not null ? ValueObjectNames.ResolveFieldRef(field, root) : null;
            var hasNested = target is not null && target.IsValue();
            if (required)
                w.Line($"if (value.{prop} is null) issues.Add(\"invalid_type\", \"{wire} is required\", [.. path, \"{wire}\"]);");
            if (hasNested)
            {
                w.Line(required ? "else" : $"if (value.{prop} is not null)");
                w.Open("{");
                if (!ValueObjectNames.IsProvided(target!))
                    w.Line($"ValueObjectValidator.Collect(value.{prop}, issues, jsonOpts, [.. path, \"{wire}\"]);");
                if (NeedsProvidedValidation(target!, root))
                {
                    w.Line($"foreach (var __kv in value.{prop})");
                    using (w.Hanging()) w.Line($"{MethodName(target!, root)}(__kv.Value, issues, jsonOpts, [.. path, \"{wire}\", __kv.Key]);");
                }
                w.Close("}");
            }
            return;
        }

        if (field.ResolvedIsArray())
        {
            var (amin, amax) = ArrayBounds(field);
            if (required)
                w.Line($"if (value.{prop} is null) issues.Add(\"invalid_type\", \"{wire} is required\", [.. path, \"{wire}\"]);");
            var isEnum = field.SubType == FIELD_SUBTYPE_ENUM;
            if (amin is not null || amax is not null || isEnum)
            {
                w.Line(required ? "else" : $"if (value.{prop} is not null)");
                w.Open("{");
                WriteArrayCountChecks(w, prop, wire, amin, amax, fx);
                if (isEnum)
                {
                    w.Line($"foreach (var __member in value.{prop})");
                    using (w.Hanging()) WriteEnumCheck(w, field, "__member", wire);
                }
                w.Close("}");
            }
            return;
        }

        var scalar = CSharpNaming.ScalarFor(field.SubType) is not null
            ? (CSharpNaming.DbColumnTypeClrOverride(field) ?? CSharpNaming.ScalarForField(field))
            : null;

        if (scalar == "string")
        {
            WriteStringChecks(w, field, prop, wire, required, fx);
            return;
        }

        // Non-string scalar or enum.
        if (required)
        {
            var isValueType = field.SubType == FIELD_SUBTYPE_ENUM || (scalar is not null && CSharpNaming.IsValueType(scalar));
            var nullCheck = isValueType ? $"(object?)value.{prop} is null" : $"value.{prop} is null";
            w.Line($"if ({nullCheck}) issues.Add(\"invalid_type\", \"{wire} is required\", [.. path, \"{wire}\"]);");
        }

        if (field.SubType == FIELD_SUBTYPE_ENUM)
            WriteEnumCheck(w, field, $"value.{prop}", wire);

        if (scalar is not null)
            WriteNumericChecks(w, field, prop, wire, scalar);
    }

    // The hand-written member may be a string or an enum, so it is held to @values by its text.
    private static void WriteEnumCheck(CsWriter w, MetaField field, string expr, string wire)
    {
        IReadOnlyList<string> values = field.Attr(FIELD_ATTR_VALUES) switch
        {
            IReadOnlyList<string> ss => ss,
            IReadOnlyList<object?> os => os.Select(o => o?.ToString() ?? "").ToList(),
            _ => [],
        };
        var members = string.Join(" or ", values.Select(v => $"\"{v}\""));
        w.Line($"if (((object?){expr})?.ToString() is not (null or {members})) issues.Add(\"invalid_value\", \"{wire} is not one of the declared values\", [.. path, \"{wire}\"]);");
    }

    private static void WriteStringChecks(
        CsWriter w, MetaField field, string prop, string wire, bool required, string fx)
    {
        var stringFormat = field.Attr(FIELD_ATTR_STRING_FORMAT) as string;
        long? validatorMin = null;
        long? max = field.MaxLength;
        var regexes = new List<string>();

        foreach (var v in field.Validators())
        {
            if (v.SubType == VALIDATOR_SUBTYPE_LENGTH)
            {
                if (v.Min is long lmin)
                    validatorMin = validatorMin is long curMin ? Math.Max(curMin, lmin) : lmin;
                if (v.Max is long lmax)
                    max = max is long curMax ? Math.Min(curMax, lmax) : lmax;
            }
            else if (v.SubType == VALIDATOR_SUBTYPE_REGEX
                     && v is MetaRegexValidator { Pattern: { } pattern })
            {
                regexes.Add(pattern);
            }
        }

        // FR-036 A1 (Pin 1) — @required non-empty floor (1), applied only when no validator.length
        // @min was authored; @min: 0 opts back to presence-only.
        long? min = validatorMin;
        if (required)
        {
            min = validatorMin switch
            {
                null => 1,
                0 => null,
                _ => validatorMin,
            };
        }

        var hasInner = min is not null || max is not null || regexes.Count > 0
            || stringFormat is STRING_FORMAT_EMAIL or STRING_FORMAT_HOSTNAME;

        if (required)
            w.Line($"if (value.{prop} is null) issues.Add(\"invalid_type\", \"{wire} is required\", [.. path, \"{wire}\"]);");

        if (!hasInner) return;

        w.Line(required ? "else" : $"if (value.{prop} is not null)");
        w.Open("{");
        if (min is long mn)
            w.Line($"if (value.{prop}.Length < {mn}) issues.Add(\"too_small\", \"{wire} must be at least {mn} characters\", [.. path, \"{wire}\"]);");
        if (max is long mx)
            w.Line($"if (value.{prop}.Length > {mx}) issues.Add(\"too_big\", \"{wire} must be at most {mx} characters\", [.. path, \"{wire}\"]);");
        foreach (var pattern in regexes)
            w.Line($"if (!{fx}System.Text.RegularExpressions.Regex.IsMatch(value.{prop}, \"^(?:{EscapeAttrString(pattern)})\\\\z\")) issues.Add(\"invalid_format\", \"{wire} does not match pattern\", [.. path, \"{wire}\"]);");
        if (stringFormat == STRING_FORMAT_EMAIL)
            w.Line($"if (!new {fx}System.ComponentModel.DataAnnotations.EmailAddressAttribute().IsValid(value.{prop})) issues.Add(\"invalid_format\", \"{wire} is not a valid email address\", [.. path, \"{wire}\"]);");
        else if (stringFormat == STRING_FORMAT_HOSTNAME)
            w.Line($"if (!{fx}System.Text.RegularExpressions.Regex.IsMatch(value.{prop}, @\"(?:{CSharpNaming.HostnameRegex})\\z\")) issues.Add(\"invalid_format\", \"{wire} is not a valid hostname\", [.. path, \"{wire}\"]);");
        w.Close("}");
    }

    private static void WriteNumericChecks(CsWriter w, MetaField field, string prop, string wire, string scalar)
    {
        foreach (var v in field.Validators())
        {
            if (v.SubType != VALIDATOR_SUBTYPE_NUMERIC) continue;
            if (v.Min is null && v.Max is null) continue;
            if (v.Min is long lo)
                w.Line($"if (value.{prop} < {NumericLiteral(lo, scalar)}) issues.Add(\"too_small\", \"{wire} must be at least {lo}\", [.. path, \"{wire}\"]);");
            if (v.Max is long hi)
                w.Line($"if (value.{prop} > {NumericLiteral(hi, scalar)}) issues.Add(\"too_big\", \"{wire} must be at most {hi}\", [.. path, \"{wire}\"]);");
            return;
        }
    }

    private static string NumericLiteral(long bound, string scalar) => scalar switch
    {
        "decimal" => $"{bound}m",
        "double" => $"{bound}d",
        "float" => $"{bound}f",
        "long" => $"{bound}L",
        _ => $"{bound}",
    };

    private static (long? Min, long? Max) ArrayBounds(MetaField field)
    {
        foreach (var v in field.Validators())
            if (v.SubType == VALIDATOR_SUBTYPE_ARRAY && (v.Min is not null || v.Max is not null))
                return (v.Min, v.Max);
        return (null, null);
    }

    private static void WriteArrayCountChecks(CsWriter w, string prop, string wire, long? min, long? max, string fx)
    {
        if (min is long amin)
            w.Line($"if ({fx}System.Linq.Enumerable.Count(value.{prop}) < {amin}) issues.Add(\"too_small\", \"{wire} must have at least {amin} items\", [.. path, \"{wire}\"]);");
        if (max is long amax)
            w.Line($"if ({fx}System.Linq.Enumerable.Count(value.{prop}) > {amax}) issues.Add(\"too_big\", \"{wire} must have at most {amax} items\", [.. path, \"{wire}\"]);");
    }

    private static string EscapeAttrString(string s)
    {
        var sb = new System.Text.StringBuilder(s.Length + 8);
        foreach (var c in s)
        {
            switch (c)
            {
                case '\\': sb.Append("\\\\"); break;
                case '"': sb.Append("\\\""); break;
                case (char)10: sb.Append("\\n"); break;
                case (char)13: sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (char.IsControl(c) || c is '\u2028' or '\u2029')
                        sb.Append("\\u").Append(((int)c).ToString("x4", System.Globalization.CultureInfo.InvariantCulture));
                    else
                        sb.Append(c);
                    break;
            }
        }
        return sb.ToString();
    }
}
