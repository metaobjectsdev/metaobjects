// EfCoreFilterDispatch — translates the filter tree of a ListQuery into an
// IQueryable<T> filter chain. Generated routes call EfCoreFilterDispatch.Apply(q, query)
// in their list handler after ListQueryParser.Parse returns success. The flat
// ApplyFilter(q, predicates) overload is [Obsolete] (1.3.0) and kept only for hand-written callers.
//
// Each leaf predicate becomes a single Expression<Func<T, bool>> appended via
// IQueryable<T>.Where; sibling predicates AND together.
//
// Translation strategy — the predicate field name is the METADATA field name
// (e.g. "createdAt"), which maps to the entity's PascalCase CLR property
// ("CreatedAt"). We resolve that property on typeof(T) (case-insensitive) and
// build a STRONGLY-TYPED member-access expression (Expression.Property), with
// the raw URL string coerced to the property's CLR type. EF Core translates a
// typed `x.Property OP typedConstant` to SQL directly; an `EF.Property<object>`
// boxed comparison does NOT translate (it throws at query time against a real
// provider), so this dispatcher must use the typed member access.
//
// Part of the codegen runtime surface; sibling of FilterParser.

using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Linq.Expressions;
using System.Reflection;
using System.Runtime.CompilerServices;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;

namespace MetaObjects.AspNetCore;

/// <summary>
/// Apply a list of <see cref="FilterPredicate"/> to an
/// <see cref="IQueryable{T}"/> as a chain of <c>Where(...)</c> calls. Each
/// predicate becomes a strongly-typed <c>x =&gt; x.Property OP value</c>;
/// multiple predicates AND together (one Where per predicate).
/// </summary>
public static class EfCoreFilterDispatch
{
    [Obsolete("Use EfCoreFilterDispatch.Apply with the ListQuery from ListQueryParser.Parse. Will be removed in 2.0.")]
    public static IQueryable<T> ApplyFilter<T>(
        IQueryable<T> source,
        IReadOnlyList<FilterPredicate> predicates,
        IReadOnlyDictionary<string, string>? propertyByField = null) where T : class
    {
        if (predicates is null || predicates.Count == 0) return source;
        var x = Expression.Parameter(typeof(T), "x");
        foreach (var p in predicates)
            source = source.Where(Expression.Lambda<Func<T, bool>>(LeafBody(x, typeof(T), p.Field, p.Op, p.Value, propertyByField), x));
        return source;
    }

    /// <summary>
    /// Check every operand of a successfully parsed filter against the CLR type of its
    /// property, so a malformed operand is the contract's <c>400 invalid_filter_value</c>
    /// (naming the field) instead of an exception out of <see cref="ApplyFilter{T}"/>.
    /// <see cref="FilterParser"/> is substrate-agnostic and cannot know a column's type; this
    /// is the first place that does. A decimal operand is parsed with the wire grammar
    /// (<see cref="DecimalWire.TryParse"/>) and compared exactly, never through a double; a
    /// duration operand with the duration wire grammar (<see cref="DurationWire.TryParse"/>).
    /// A failed parse result is returned unchanged.
    /// </summary>
    [Obsolete("Use EfCoreFilterDispatch.Validate<T>(ListQuery) with the ListQuery from ListQueryParser.Parse. Will be removed in 2.0.")]
    public static FilterParseResult Validate<T>(FilterParseResult parsed, IReadOnlyDictionary<string, string>? propertyByField = null)
    {
        if (parsed.ErrorEnvelope is not null) return parsed;
        foreach (var p in parsed.Predicates)
        {
            if (p.Op is "isNull" or "like") continue;
            var prop = ResolveProperty(typeof(T), p.Field, propertyByField);
            if (prop is null) continue; // the allowlist gate upstream guarantees a match; LeafBody reports a miss
            var memberType = prop.PropertyType;
            var underlying = Nullable.GetUnderlyingType(memberType) ?? memberType;
            try
            {
                if (p.Op == "in")
                    foreach (var item in (IReadOnlyList<string>)p.Value!) CoerceTo(item, memberType, underlying);
                else
                    CoerceTo((string)(p.Value ?? ""), memberType, underlying);
            }
            catch (Exception ex) when (ex is FormatException or InvalidCastException or OverflowException or ArgumentException)
            {
                return FilterParseResult.Err("invalid_filter_value", p.Field);
            }
        }
        return parsed;
    }

    /// <summary>
    /// Apply a parsed list query's filter tree and search (<see cref="ListQueryParser"/>) to
    /// <paramref name="source"/>: and/or groups become <c>AndAlso</c>/<c>OrElse</c> in one
    /// <c>Where</c>, and the search one more <c>Where</c> ORing a case-insensitive pattern match over
    /// its fields. Sort and page are the caller's. Run <see cref="Validate{T}(ListQuery, IReadOnlyDictionary{string, string}?)"/>
    /// first, so an operand the column cannot hold is a 400 and not an exception here.
    /// </summary>
    public static IQueryable<T> Apply<T>(
        IQueryable<T> source,
        ListQuery query,
        IReadOnlyDictionary<string, FilterFieldRule> rules,
        IReadOnlyDictionary<string, string>? propertyByField = null) where T : class
    {
        var x = Expression.Parameter(typeof(T), "x");
        if (query.Filter is not null)
            source = source.Where(Expression.Lambda<Func<T, bool>>(NodeBody(x, typeof(T), query.Filter, propertyByField), x));
        if (query.Search is not null)
            source = source.Where(Expression.Lambda<Func<T, bool>>(SearchBody(x, typeof(T), query.Search, rules, propertyByField), x));
        return source;
    }

    /// <summary>
    /// Check every operand of a parsed list query against the CLR type of its property (a value
    /// out of an <c>int</c> column's range, an enum symbol the CLR enum does not carry). Null when
    /// every operand converts, else the <c>invalid_filter_value</c> refusal for the first that does not.
    /// </summary>
    public static ListQueryError? Validate<T>(ListQuery query, IReadOnlyDictionary<string, string>? propertyByField = null)
    {
        foreach (var leaf in Leaves(query.Filter))
        {
            if (leaf.Op is "isNull" or "like") continue;
            var prop = ResolveProperty(typeof(T), leaf.Field, propertyByField);
            if (prop is null) continue;
            var memberType = prop.PropertyType;
            var underlying = Nullable.GetUnderlyingType(memberType) ?? memberType;
            var operands = leaf.Value is IReadOnlyList<object> list ? list : new[] { leaf.Value };
            foreach (var operand in operands)
            {
                try
                {
                    CoerceTo(OperandText(operand), memberType, underlying);
                }
                catch (Exception ex) when (ex is FormatException or InvalidCastException or OverflowException or ArgumentException)
                {
                    var text = OperandText(operand);
                    return new ListQueryError("invalid_filter_value",
                        $"Field \"{leaf.Field}\" op \"{leaf.Op}\" requires a value of the field's type, got \"{text}\".",
                        new[]
                        {
                            new KeyValuePair<string, object?>("field", leaf.Field),
                            new KeyValuePair<string, object?>("op", leaf.Op),
                            new KeyValuePair<string, object?>("expected", "a value of the field's type"),
                        });
                }
            }
        }
        return null;
    }

    private static IEnumerable<FilterLeaf> Leaves(FilterNode? node) => node switch
    {
        null => Array.Empty<FilterLeaf>(),
        FilterLeaf leaf => new[] { leaf },
        FilterAnd and => and.Nodes.SelectMany(Leaves),
        FilterOr or => or.Nodes.SelectMany(Leaves),
        _ => throw new InvalidOperationException("unknown filter node: " + node.GetType().Name),
    };

    private static Expression NodeBody(ParameterExpression x, Type entityType, FilterNode node, IReadOnlyDictionary<string, string>? propertyByField) => node switch
    {
        FilterLeaf leaf => LeafBody(x, entityType, leaf.Field, leaf.Op, leaf.Value, propertyByField),
        FilterAnd and => and.Nodes.Select(n => NodeBody(x, entityType, n, propertyByField)).Aggregate(Expression.AndAlso),
        FilterOr or => or.Nodes.Select(n => NodeBody(x, entityType, n, propertyByField)).Aggregate(Expression.OrElse),
        _ => throw new InvalidOperationException("unknown filter node: " + node.GetType().Name),
    };

    // `?search` is case-INSENSITIVE (a search box, not the contract's case-sensitive `like`):
    // LOWER(column) LIKE LOWER('%term%') on a text column. The term is a like pattern, as in
    // TypeScript. An enum column is matched in memory against its declared members, and the
    // members that match become `column IN (...)`: a string-backed enum's stored text is its symbol.
    private static Expression SearchBody(ParameterExpression x, Type entityType, ListSearch search,
        IReadOnlyDictionary<string, FilterFieldRule> rules, IReadOnlyDictionary<string, string>? propertyByField)
    {
        var pattern = "%" + search.Term + "%";
        var parts = new List<Expression>();
        foreach (var field in search.Fields)
        {
            var prop = ResolveProperty(entityType, field, propertyByField)
                ?? throw new InvalidOperationException($"search field \"{field}\" has no matching property on {entityType.Name}");
            Expression member = Expression.Property(x, prop);
            var underlying = Nullable.GetUnderlyingType(prop.PropertyType) ?? prop.PropertyType;
            if (underlying.IsEnum)
            {
                var members = rules.TryGetValue(field, out var rule) && rule.EnumValues is { } declared ? declared : Enum.GetNames(underlying);
                var matched = members.Where(m => SearchMatches(m, pattern)).ToList();
                parts.Add(LeafBody(x, entityType, field, "in", matched.Cast<object>().ToList(), propertyByField));
                continue;
            }
            if (underlying != typeof(string)) member = Expression.Call(member, ObjectToStringMethod);
            var lowered = Expression.Call(member, StringToLowerMethod);
            var call = Expression.Call(LikeMethod, EfFunctions, lowered, ParamExpression(typeof(string), pattern.ToLowerInvariant()));
            // A null column matches nothing (and is not dereferenced in memory).
            parts.Add(prop.PropertyType.IsValueType && Nullable.GetUnderlyingType(prop.PropertyType) is null
                ? call
                : Expression.AndAlso(Expression.NotEqual(Expression.Convert(Expression.Property(x, prop), typeof(object)), NullObjectConstant), call));
        }
        return parts.Count == 0 ? Expression.Constant(false) : parts.Aggregate(Expression.OrElse);
    }

    private static readonly MethodInfo LikeMethod = typeof(DbFunctionsExtensions).GetMethod(
        nameof(DbFunctionsExtensions.Like), new[] { typeof(DbFunctions), typeof(string), typeof(string) })!;

    private static readonly MethodInfo LikeEscapeMethod = typeof(DbFunctionsExtensions).GetMethod(
        nameof(DbFunctionsExtensions.Like), new[] { typeof(DbFunctions), typeof(string), typeof(string), typeof(string) })!;

    private static readonly Expression EscapeCharConstant = Expression.Constant("\\");

    private static readonly MethodInfo ObjectToStringMethod = typeof(object).GetMethod(nameof(object.ToString))!;

    private static readonly MethodInfo StringToLowerMethod = typeof(string).GetMethod(nameof(string.ToLower), Type.EmptyTypes)!;

    private static readonly Expression EfFunctions = Expression.Property(null, typeof(EF).GetProperty(nameof(EF.Functions))!);

    private static readonly Expression NullObjectConstant = Expression.Constant(null, typeof(object));

    // Closure-style holder matching C# compiler display classes so EF Core's
    // ParameterExtractingExpressionVisitor binds the value as a SQL parameter instead of
    // inlining a literal constant and missing the compiled-query cache on every distinct value.
    private sealed class ParamBox<TVal>
    {
        public readonly TVal Value;
        public ParamBox(TVal value) => Value = value;
    }

    private sealed class MemberTypeHelpers
    {
        public required Func<object?, Expression> MakeParam { get; init; }
        public required Func<IList> CreateList { get; init; }
        public required Func<IList, Expression> MakeListParam { get; init; }
        public required MethodInfo ListContains { get; init; }
    }

    private static readonly ConditionalWeakTable<Type, ConcurrentDictionary<string, PropertyInfo?>> PropertyCache = new();
    private static readonly ConditionalWeakTable<Type, MemberTypeHelpers> TypeHelperCache = new();

    private static MemberTypeHelpers GetTypeHelpers(Type memberType) =>
        TypeHelperCache.GetValue(memberType, static t =>
        {
            var helperMethod = typeof(EfCoreFilterDispatch)
                .GetMethod(nameof(BuildTypeHelpers), BindingFlags.NonPublic | BindingFlags.Static)!
                .MakeGenericMethod(t);
            return (MemberTypeHelpers)helperMethod.Invoke(null, null)!;
        });

    private static MemberTypeHelpers BuildTypeHelpers<TMember>()
    {
        var valueField = typeof(ParamBox<TMember>).GetField(nameof(ParamBox<TMember>.Value))!;
        var listBoxField = typeof(ParamBox<List<TMember>>).GetField(nameof(ParamBox<List<TMember>>.Value))!;
        var containsMethod = typeof(List<TMember>).GetMethod(nameof(List<TMember>.Contains), new[] { typeof(TMember) })!;
        return new MemberTypeHelpers
        {
            MakeParam = val => Expression.Field(Expression.Constant(new ParamBox<TMember>((TMember)val!)), valueField),
            CreateList = static () => new List<TMember>(),
            MakeListParam = list => Expression.Field(Expression.Constant(new ParamBox<List<TMember>>((List<TMember>)list)), listBoxField),
            ListContains = containsMethod,
        };
    }

    private static Expression ParamExpression(Type memberType, object? value) =>
        GetTypeHelpers(memberType).MakeParam(value);

    /// <summary>
    /// Prepare a contract <c>like</c> pattern for SQL <c>LIKE ... ESCAPE '\'</c>.
    /// A backslash escapes only <c>%</c>, <c>_</c>, or <c>\</c>; any other backslash (including
    /// a trailing one) is a plain backslash and is doubled so SQL engines match it literally
    /// and Postgres never raises 22025.
    /// </summary>
    public static string NormalizeLikePattern(string pattern)
    {
        var sb = new System.Text.StringBuilder(pattern.Length);
        for (int i = 0; i < pattern.Length; i++)
        {
            char ch = pattern[i];
            if (ch == '\\')
            {
                if (i + 1 < pattern.Length && (pattern[i + 1] == '%' || pattern[i + 1] == '_' || pattern[i + 1] == '\\'))
                {
                    sb.Append('\\').Append(pattern[++i]);
                }
                else
                {
                    sb.Append("\\\\");
                }
            }
            else
            {
                sb.Append(ch);
            }
        }
        return sb.ToString();
    }

    // `?search=` keeps its own unescaped LIKE matching on enum members.
    private static bool SearchMatches(string value, string pattern)
    {
        var re = new System.Text.StringBuilder("^");
        foreach (var ch in pattern)
            re.Append(ch switch { '%' => ".*", '_' => ".", _ => System.Text.RegularExpressions.Regex.Escape(ch.ToString()) });
        re.Append('$');
        return System.Text.RegularExpressions.Regex.IsMatch(value, re.ToString(),
            System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.Singleline | System.Text.RegularExpressions.RegexOptions.CultureInvariant);
    }

    // A SQL LIKE pattern (`%` any run, `_` one character, `\` escapes `%`, `_`, `\`; any other `\`
    // is a plain backslash) matched in memory.
    private static bool LikeMatches(string value, string pattern)
    {
        var re = new System.Text.StringBuilder("^");
        for (int i = 0; i < pattern.Length; i++)
        {
            char ch = pattern[i];
            if (ch == '\\')
            {
                if (i + 1 < pattern.Length && (pattern[i + 1] == '%' || pattern[i + 1] == '_' || pattern[i + 1] == '\\'))
                    re.Append(System.Text.RegularExpressions.Regex.Escape(pattern[++i].ToString()));
                else
                    re.Append(@"\\");
            }
            else
            {
                re.Append(ch switch { '%' => ".*", '_' => ".", _ => System.Text.RegularExpressions.Regex.Escape(ch.ToString()) });
            }
        }
        re.Append('$');
        return System.Text.RegularExpressions.Regex.IsMatch(value, re.ToString(),
            System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.Singleline | System.Text.RegularExpressions.RegexOptions.CultureInvariant);
    }

    // A neutral operand (string, long, double, bool) as the text CoerceTo reads.
    private static string OperandText(object? value) => value switch
    {
        null => "",
        string s => s,
        bool b => b ? "true" : "false",
        double d => d.ToString("R", CultureInfo.InvariantCulture),
        IFormattable f => f.ToString(null, CultureInfo.InvariantCulture),
        _ => value.ToString() ?? "",
    };

    /// <summary>One condition on the resolved CLR property, as an expression over <paramref name="x"/>.</summary>
    private static Expression LeafBody(ParameterExpression x, Type entityType, string field, string op, object? value, IReadOnlyDictionary<string, string>? propertyByField)
    {
        var prop = ResolveProperty(entityType, field, propertyByField);
        // The metadata field name must map to a CLR property — the allowlist gate
        // upstream guarantees the field exists on the entity, so a miss here is a
        // generator/runtime contract violation, not user input.
        if (prop is null)
            throw new InvalidOperationException(
                $"filter field \"{field}\" has no matching property on {entityType.Name}");

        Expression member = Expression.Property(x, prop);
        // The non-nullable underlying type the raw string coerces to.
        var memberType = prop.PropertyType;
        var underlying = Nullable.GetUnderlyingType(memberType) ?? memberType;

        switch (op)
        {
            case "isNull":
            {
                // x.Property == null (or != null). Boxing to object keeps the
                // null comparison translatable for both value- and ref-typed
                // members.
                var asObj = Expression.Convert(member, typeof(object));
                return value is true ? Expression.Equal(asObj, NullObjectConstant) : Expression.NotEqual(asObj, NullObjectConstant);
            }

            case "in":
            {
                var helpers = GetTypeHelpers(memberType);
                var typedList = helpers.CreateList();
                foreach (var item in (IEnumerable)value!)
                    typedList.Add(CoerceTo(OperandText(item), memberType, underlying));
                if (typedList.Count == 0) return Expression.Constant(false);

                // Closure-boxed List<TMember>.Contains(x.Property) so EF Core parameterizes
                // the list (e.g. `= ANY ($1)` on Postgres) and reuses its compiled query plan.
                return Expression.Call(helpers.MakeListParam(typedList), helpers.ListContains, member);
            }

            case "like":
            {
                // EF.Functions.Like(x.Property, pattern, "\\") — explicit ESCAPE across Postgres, SQLite, MySQL.
                var memberStr = (underlying == typeof(string))
                    ? member
                    : Expression.Call(member, ObjectToStringMethod);
                var pattern = ParamExpression(typeof(string), NormalizeLikePattern(OperandText(value)));
                return Expression.Call(LikeEscapeMethod, EfFunctions, memberStr, pattern, EscapeCharConstant);
            }

            default:
            {
                // eq / ne / gt / gte / lt / lte — typed comparison against the
                // parameterized coerced value. EF translates each to a SQL parameter.
                var param = ParamExpression(memberType, CoerceTo(OperandText(value), memberType, underlying));
                return op switch
                {
                    "eq"  => Expression.Equal(member, param),
                    "ne"  => Expression.NotEqual(member, param),
                    "gt"  => Expression.GreaterThan(member, param),
                    "gte" => Expression.GreaterThanOrEqual(member, param),
                    "lt"  => Expression.LessThan(member, param),
                    "lte" => Expression.LessThanOrEqual(member, param),
                    _ => throw new InvalidOperationException("unknown filter op: " + op),
                };
            }
        }
    }

    /// <summary>
    /// Resolve the CLR property on <paramref name="entityType"/> matching the
    /// metadata field name. The metadata name is camelCase (e.g. "createdAt") and
    /// the property is PascalCase ("CreatedAt"); match case-insensitively. When the generated
    /// allowlist carries a field-to-property map (a property-naming resolver renamed a property
    /// beyond case), the mapped property name is the one looked up.
    /// </summary>
    private static PropertyInfo? ResolveProperty(Type entityType, string fieldName, IReadOnlyDictionary<string, string>? propertyByField = null)
    {
        var lookup = propertyByField is not null && propertyByField.TryGetValue(fieldName, out var mapped) ? mapped : fieldName;
        var perType = PropertyCache.GetOrCreateValue(entityType);
        return perType.GetOrAdd(lookup, static (name, type) =>
            type.GetProperty(name, BindingFlags.Public | BindingFlags.Instance | BindingFlags.IgnoreCase), entityType);
    }

    /// <summary>
    /// Coerce a raw URL string into <paramref name="targetType"/> (the property's
    /// CLR type), routing through the non-nullable <paramref name="underlying"/>
    /// for parsing. Temporal types parse invariant ISO-8601; everything else uses
    /// Convert.ChangeType. The result is boxed for use as an Expression constant.
    /// </summary>
    private static object? CoerceTo(string raw, Type targetType, Type underlying)
    {
        if (underlying == typeof(string)) return raw;
        if (underlying == typeof(Guid)) return Guid.Parse(raw);
        // A timestamp instant (DateTimeOffset, timestamptz) binds at offset zero; a @localTime wall
        // clock (DateTime, timestamp without time zone) binds with an unspecified kind, which is
        // what Npgsql requires of each. The list query parser has already spelled a zoned bound in UTC.
        if (underlying == typeof(DateTimeOffset))
            return DateTimeOffset.Parse(raw, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal).ToUniversalTime();
        if (underlying == typeof(DateTime))
            return DateTime.SpecifyKind(
                DateTime.Parse(raw, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal),
                DateTimeKind.Unspecified);
        if (underlying == typeof(DateOnly))
            return DateOnly.Parse(raw, CultureInfo.InvariantCulture);
        if (underlying == typeof(TimeOnly))
            return TimeOnly.Parse(raw, CultureInfo.InvariantCulture);
        if (underlying.IsEnum) return Enum.Parse(underlying, raw, ignoreCase: false);
        if (underlying == typeof(bool)) return bool.Parse(raw);
        // ADR-0019 Amendment 1 (W2): a decimal operand is the JSON-number grammar, parsed
        // exactly. Convert.ChangeType accepted surrounding whitespace, thousands separators
        // and a leading '+', and rounded past 28-29 digits.
        if (underlying == typeof(decimal))
            return DecimalWire.TryParse(raw, out var exact)
                ? exact
                : throw new FormatException("not a decimal: " + raw);
        // field.duration: an operand is an ISO-8601 duration in the accepted form (no years or
        // months), compared as a span: `PT90M` equals a stored `PT1H30M`. EF binds it as
        // an interval on Postgres and through the property's microsecond-count converter elsewhere.
        if (underlying == typeof(TimeSpan))
            return DurationWire.TryParse(raw, out var span)
                ? span
                : throw new FormatException("not an ISO-8601 duration: " + raw);
        return Convert.ChangeType(raw, underlying, CultureInfo.InvariantCulture);
    }

    /// <summary>Read one CLR property value off <paramref name="row"/> by metadata or property name.</summary>
    public static object? GetPropertyValue<T>(T row, string field, IReadOnlyDictionary<string, string>? propertyByField = null)
    {
        var prop = ResolveProperty(typeof(T), field, propertyByField)
            ?? throw new InvalidOperationException($"sort field \"{field}\" has no matching property on {typeof(T).Name}");
        return prop.GetValue(row);
    }

    private static readonly MethodInfo StringCompareMethod =
        typeof(string).GetMethod(nameof(string.Compare), new[] { typeof(string), typeof(string) })!;
    private static readonly MethodInfo StringCompareOrdinalMethod =
        typeof(string).GetMethod(nameof(string.CompareOrdinal), new[] { typeof(string), typeof(string) })!;
    private static readonly MethodInfo FoldAsciiMethod =
        typeof(EfCoreFilterDispatch).GetMethod(nameof(FoldAscii), BindingFlags.NonPublic | BindingFlags.Static)
        ?? throw new InvalidOperationException("EfCoreFilterDispatch.FoldAscii method was not found.");
    private static readonly MethodInfo StringReplaceMethod =
        typeof(string).GetMethod(nameof(string.Replace), new[] { typeof(string), typeof(string) })
        ?? throw new InvalidOperationException("string.Replace(string, string) method was not found.");
    private static readonly Lazy<MethodInfo> CollateStringMethod = new(() =>
        Type.GetType("Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions, Microsoft.EntityFrameworkCore.Relational")
            ?.GetMethods(BindingFlags.Public | BindingFlags.Static)
            .FirstOrDefault(m => m.Name == "Collate" && m.IsGenericMethodDefinition && m.GetParameters().Length == 3)
            ?.MakeGenericMethod(typeof(string))
        ?? throw new InvalidOperationException(
            "Microsoft.EntityFrameworkCore.RelationalDbFunctionsExtensions.Collate<string> was not found."));
    private static readonly MethodInfo GuidCompareToMethod =
        typeof(Guid).GetMethod(nameof(Guid.CompareTo), new[] { typeof(Guid) })!;
    private static readonly Expression ZeroInt = Expression.Constant(0);
    private static readonly MethodInfo OrderByMethod = GetQueryableOrderMethod(nameof(Queryable.OrderBy));
    private static readonly MethodInfo OrderByDescMethod = GetQueryableOrderMethod(nameof(Queryable.OrderByDescending));
    private static readonly MethodInfo ThenByMethod = GetQueryableOrderMethod(nameof(Queryable.ThenBy));
    private static readonly MethodInfo ThenByDescMethod = GetQueryableOrderMethod(nameof(Queryable.ThenByDescending));

    private static MethodInfo GetQueryableOrderMethod(string name) =>
        typeof(Queryable).GetMethods(BindingFlags.Public | BindingFlags.Static)
            .First(m => m.Name == name && m.GetParameters().Length == 2);

    private static string? BinaryCollationFor(string? providerName, bool sqliteHint)
    {
        if (!string.IsNullOrEmpty(providerName))
        {
            if (providerName.Contains("Npgsql", StringComparison.OrdinalIgnoreCase)
                || providerName.Contains("Postgres", StringComparison.OrdinalIgnoreCase)) return "C";
            if (providerName.Contains("Sqlite", StringComparison.OrdinalIgnoreCase)) return "BINARY";
            if (providerName.Contains("MySql", StringComparison.OrdinalIgnoreCase)
                || providerName.Contains("MariaDb", StringComparison.OrdinalIgnoreCase)
                || providerName.Contains("Pomelo", StringComparison.OrdinalIgnoreCase)) return "utf8mb4_bin";
            if (providerName.Contains("SqlServer", StringComparison.OrdinalIgnoreCase)) return "Latin1_General_100_BIN2";
        }
        return sqliteHint ? "BINARY" : null;
    }

    private static Expression TextCaseExpr(Expression stringExpr, string textCase, string? collation)
    {
        var insensitive = textCase == "insensitive";
        if (collation is null)
            return insensitive ? Expression.Call(FoldAsciiMethod, stringExpr) : stringExpr;
        var collateMethod = CollateStringMethod.Value;
        Expression Collated(Expression e) => Expression.Call(collateMethod, EfFunctions, e, Expression.Constant(collation));
        if (!insensitive) return Collated(stringExpr);
        // PostgreSQL LOWER folds by the operand's collation; SQLite LOWER folds A to Z only.
        // MySQL REPLACE is always case-sensitive; apply COLLATE on the outside so the string
        // literals do not collide with an EXPLICIT collation inside REPLACE. When stringExpr is
        // a cast (such as a string-backed enum), Pomelo drops the string type mapping on nested
        // REPLACE calls and emits unquoted constant letters, so bind parameters in that branch
        // while keeping plain string columns as exact literals matching the advised index.
        // SQL Server REPLACE matches under its input's collation, so fold the collated operand.
        if (collation == "C") return Expression.Call(Collated(stringExpr), StringToLowerMethod);
        if (collation == "BINARY") return Collated(Expression.Call(stringExpr, StringToLowerMethod));
        var useParams = stringExpr is UnaryExpression;
        var mySql = collation == "utf8mb4_bin";
        var folded = mySql ? stringExpr : Collated(stringExpr);
        for (var c = 'A'; c <= 'Z'; c++)
        {
            var upper = c.ToString();
            var lower = ((char)(c + 32)).ToString();
            folded = Expression.Call(folded, StringReplaceMethod,
                useParams ? ParamExpression(typeof(string), upper) : Expression.Constant(upper),
                useParams ? ParamExpression(typeof(string), lower) : Expression.Constant(lower));
        }
        return mySql ? Collated(folded) : folded;
    }

    private static string FoldAscii(string value) =>
        string.Create(value.Length, value, static (chars, source) =>
        {
            for (var i = 0; i < source.Length; i++)
                chars[i] = source[i] is >= 'A' and <= 'Z' ? (char)(source[i] + 32) : source[i];
        });

    private static Expression AsStringColumnExpr(Expression member, Type memberType)
    {
        var underlying = Nullable.GetUnderlyingType(memberType) ?? memberType;
        if (underlying == typeof(string)) return member;
        return Expression.Convert(Expression.Convert(member, typeof(object)), typeof(string));
    }

    /// <summary>
    /// Apply multi-key sorting (<paramref name="effectiveSort"/>) with nulls sorting as larger than
    /// any value (ASC NULLS LAST, DESC NULLS FIRST) across Postgres, SQLite, MySQL and SQL Server.
    /// </summary>
    public static IQueryable<T> ApplySort<T>(
        IQueryable<T> source,
        IReadOnlyList<ListSort> effectiveSort,
        IReadOnlySet<string>? nonNullFields = null,
        IReadOnlyDictionary<string, string>? propertyByField = null,
        bool sqlite = false,
        string? providerName = null) where T : class
    {
        if (effectiveSort.Count == 0) return source;
        var collation = BinaryCollationFor(providerName, sqlite);
        var x = Expression.Parameter(typeof(T), "x");
        IOrderedQueryable<T>? ordered = null;
        foreach (var key in effectiveSort)
        {
            var prop = ResolveProperty(typeof(T), key.Field, propertyByField)
                ?? throw new InvalidOperationException($"sort field \"{key.Field}\" has no matching property on {typeof(T).Name}");
            Expression member = Expression.Property(x, prop);
            var memberType = prop.PropertyType;
            var underlying = Nullable.GetUnderlyingType(memberType) ?? memberType;
            bool definitelyNonNull = (memberType.IsValueType && Nullable.GetUnderlyingType(memberType) is null)
                || (nonNullFields is not null && nonNullFields.Contains(key.Field));

            if (!definitelyNonNull)
            {
                var isNull = Expression.Equal(Expression.Convert(member, typeof(object)), NullObjectConstant);
                ordered = AppendOrder(ordered, source, x, isNull, typeof(bool), key.Descending);
            }
            Expression sortExpr = member;
            Type sortType = memberType;
            if (key.TextCase is not null)
            {
                var asText = AsStringColumnExpr(member, memberType);
                if (collation is null && !definitelyNonNull)
                {
                    // LINQ-to-Objects guard against dereferencing null on FoldAscii().
                    var isNullTest = Expression.Equal(Expression.Convert(member, typeof(object)), NullObjectConstant);
                    sortExpr = Expression.Condition(isNullTest, Expression.Constant(null, typeof(string)), TextCaseExpr(asText, key.TextCase, null));
                }
                else
                {
                    sortExpr = TextCaseExpr(asText, key.TextCase, collation);
                }
                sortType = typeof(string);
                if (collation is null)
                {
                    ordered = AppendOrder(ordered, source, x, sortExpr, sortType, key.Descending, StringComparer.Ordinal);
                    continue;
                }
            }
            else if (sqlite && underlying == typeof(decimal))
            {
                sortExpr = Expression.Convert(member, typeof(double?));
                sortType = typeof(double?);
            }
            ordered = AppendOrder(ordered, source, x, sortExpr, sortType, key.Descending);
        }
        return ordered ?? source;
    }

    private static readonly MethodInfo OrderByComparerMethod = GetQueryableOrderComparerMethod(nameof(Queryable.OrderBy));
    private static readonly MethodInfo OrderByDescComparerMethod = GetQueryableOrderComparerMethod(nameof(Queryable.OrderByDescending));
    private static readonly MethodInfo ThenByComparerMethod = GetQueryableOrderComparerMethod(nameof(Queryable.ThenBy));
    private static readonly MethodInfo ThenByDescComparerMethod = GetQueryableOrderComparerMethod(nameof(Queryable.ThenByDescending));

    private static MethodInfo GetQueryableOrderComparerMethod(string name) =>
        typeof(Queryable).GetMethods(BindingFlags.Public | BindingFlags.Static)
            .First(m => m.Name == name && m.GetParameters().Length == 3);

    private static IOrderedQueryable<T> AppendOrder<T>(
        IOrderedQueryable<T>? ordered,
        IQueryable<T> source,
        ParameterExpression x,
        Expression body,
        Type keyType,
        bool descending,
        IComparer<string>? stringComparer = null)
    {
        var lambda = Expression.Lambda(body, x);
        if (stringComparer is not null && keyType == typeof(string))
        {
            var methodCmp = ordered is null
                ? (descending ? OrderByDescComparerMethod : OrderByComparerMethod)
                : (descending ? ThenByDescComparerMethod : ThenByComparerMethod);
            var closedCmp = methodCmp.MakeGenericMethod(typeof(T), typeof(string));
            return (IOrderedQueryable<T>)closedCmp.Invoke(null, new object[] { ordered ?? source, lambda, stringComparer })!;
        }
        var method = ordered is null
            ? (descending ? OrderByDescMethod : OrderByMethod)
            : (descending ? ThenByDescMethod : ThenByMethod);
        var closed = method.MakeGenericMethod(typeof(T), keyType);
        return (IOrderedQueryable<T>)closed.Invoke(null, new object[] { ordered ?? source, lambda })!;
    }

    /// <summary>
    /// Apply the keyset <c>WHERE</c> condition for <paramref name="values"/> over
    /// <paramref name="effectiveSort"/>, with nulls sorting as larger (ASC NULLS LAST, DESC NULLS FIRST).
    /// Returns <see langword="false"/> with <c>400 pagination.invalid_value</c> if any marker value
    /// cannot coerce to its column's CLR type.
    /// </summary>
    public static bool TryApplyKeyset<T>(
        IQueryable<T> source,
        IReadOnlyList<ListSort> effectiveSort,
        IReadOnlyList<object?> values,
        IReadOnlySet<string> nonNullFields,
        string rawAfter,
        out IQueryable<T> result,
        out ListQueryError? error,
        IReadOnlyDictionary<string, string>? propertyByField = null,
        IModel? model = null,
        string? providerName = null) where T : class
    {
        result = source;
        error = null;
        if (effectiveSort.Count == 0) return true;

        var collation = BinaryCollationFor(providerName, sqliteHint: false);
        var x = Expression.Parameter(typeof(T), "x");
        var props = new PropertyInfo[effectiveSort.Count];
        var coerced = new object?[effectiveSort.Count];
        for (int i = 0; i < effectiveSort.Count; i++)
        {
            var prop = ResolveProperty(typeof(T), effectiveSort[i].Field, propertyByField)
                ?? throw new InvalidOperationException($"sort field \"{effectiveSort[i].Field}\" has no matching property on {typeof(T).Name}");
            props[i] = prop;
            if (values[i] is null)
            {
                if (nonNullFields.Contains(effectiveSort[i].Field)
                    || (prop.PropertyType.IsValueType && Nullable.GetUnderlyingType(prop.PropertyType) is null))
                {
                    error = ListQueryParser.BrokenMarkerError(rawAfter);
                    return false;
                }
                coerced[i] = null;
            }
            else if (effectiveSort[i].TextCase is { } tc)
            {
                var textVal = OperandText(values[i]);
                coerced[i] = tc == "insensitive" ? FoldAscii(textVal) : textVal;
            }
            else
            {
                var underlying = Nullable.GetUnderlyingType(prop.PropertyType) ?? prop.PropertyType;
                try
                {
                    coerced[i] = CoerceTo(OperandText(values[i]), prop.PropertyType, underlying);
                }
                catch (Exception ex) when (ex is FormatException or InvalidCastException or OverflowException or ArgumentException)
                {
                    error = ListQueryParser.BrokenMarkerError(rawAfter);
                    return false;
                }
            }
        }

        var entityType = model?.FindEntityType(typeof(T));
        var efProps = new IProperty?[effectiveSort.Count];
        for (int i = 0; i < effectiveSort.Count; i++)
            efProps[i] = entityType?.FindProperty(props[i].Name);

        var disjuncts = new List<Expression>();
        for (int i = 0; i < effectiveSort.Count; i++)
        {
            bool desc = effectiveSort[i].Descending;
            var val = coerced[i];
            if (!desc && val is null) continue; // ASC NULLS LAST: nothing strictly greater than NULL

            var parts = new List<Expression>(i + 1);
            for (int j = 0; j < i; j++)
            {
                var pj = props[j];
                var mj = Expression.Property(x, pj);
                if (coerced[j] is null)
                    parts.Add(Expression.Equal(Expression.Convert(mj, typeof(object)), NullObjectConstant));
                else if (effectiveSort[j].TextCase is { } jtc)
                    parts.Add(EqualKeysetTextCase(mj, pj.PropertyType, (string)coerced[j]!, jtc, collation));
                else
                    parts.Add(Expression.Equal(mj, ParamExpression(pj.PropertyType, coerced[j])));
            }

            var pi = props[i];
            var mi = Expression.Property(x, pi);
            bool isNonNull = nonNullFields.Contains(effectiveSort[i].Field)
                || (pi.PropertyType.IsValueType && Nullable.GetUnderlyingType(pi.PropertyType) is null);

            if (desc && val is null)
            {
                // DESC NULLS FIRST: every non-null value follows NULL
                parts.Add(Expression.NotEqual(Expression.Convert(mi, typeof(object)), NullObjectConstant));
            }
            else
            {
                var cmp = effectiveSort[i].TextCase is { } itc
                    ? CompareKeysetTextCase(mi, pi.PropertyType, (string)val!, itc, greater: !desc, orEqual: false, collation)
                    : CompareKeysetValue(mi, pi.PropertyType, val!, greater: !desc, orEqual: false, efProp: efProps[i]);
                if (!desc && !isNonNull)
                    parts.Add(Expression.OrElse(cmp, Expression.Equal(Expression.Convert(mi, typeof(object)), NullObjectConstant)));
                else
                    parts.Add(cmp);
            }

            disjuncts.Add(parts.Aggregate(Expression.AndAlso));
        }

        Expression predicate = disjuncts.Count == 0
            ? Expression.Constant(false)
            : disjuncts.Aggregate(Expression.OrElse);
        if (disjuncts.Count > 0 && effectiveSort.Count > 1)
        {
            var p0 = props[0];
            var m0 = Expression.Property(x, p0);
            bool desc0 = effectiveSort[0].Descending;
            bool nonNull0 = nonNullFields.Contains(effectiveSort[0].Field)
                || (p0.PropertyType.IsValueType && Nullable.GetUnderlyingType(p0.PropertyType) is null);
            Expression? bound = null;
            if (coerced[0] is null)
            {
                if (!desc0) bound = Expression.Equal(Expression.Convert(m0, typeof(object)), NullObjectConstant);
            }
            else if (desc0)
            {
                bound = effectiveSort[0].TextCase is { } tc0
                    ? CompareKeysetTextCase(m0, p0.PropertyType, (string)coerced[0]!, tc0, greater: false, orEqual: true, collation)
                    : CompareKeysetValue(m0, p0.PropertyType, coerced[0]!, greater: false, orEqual: true, efProp: efProps[0]);
            }
            else if (nonNull0)
            {
                bound = effectiveSort[0].TextCase is { } tc0
                    ? CompareKeysetTextCase(m0, p0.PropertyType, (string)coerced[0]!, tc0, greater: true, orEqual: true, collation)
                    : CompareKeysetValue(m0, p0.PropertyType, coerced[0]!, greater: true, orEqual: true, efProp: efProps[0]);
            }
            if (bound is not null) predicate = Expression.AndAlso(bound, predicate);
        }
        result = source.Where(Expression.Lambda<Func<T, bool>>(predicate, x));
        return true;
    }

    private static Expression EqualKeysetTextCase(Expression member, Type memberType, string value, string textCase, string? collation)
    {
        var asText = AsStringColumnExpr(member, memberType);
        var lhs = TextCaseExpr(asText, textCase, collation);
        var param = ParamExpression(typeof(string), value);
        if (collation is not null)
        {
            var rhs = Expression.Call(CollateStringMethod.Value, EfFunctions, param, Expression.Constant(collation));
            return Expression.Equal(lhs, rhs);
        }
        var cmp = Expression.Call(StringCompareOrdinalMethod, lhs, param);
        var eq = Expression.Equal(cmp, ZeroInt);
        return Expression.AndAlso(Expression.NotEqual(Expression.Convert(member, typeof(object)), NullObjectConstant), eq);
    }

    private static Expression CompareKeysetTextCase(
        Expression member, Type memberType, string value, string textCase, bool greater, bool orEqual, string? collation)
    {
        var asText = AsStringColumnExpr(member, memberType);
        var lhs = TextCaseExpr(asText, textCase, collation);
        var param = ParamExpression(typeof(string), value);
        if (collation is not null)
        {
            var rhs = Expression.Call(CollateStringMethod.Value, EfFunctions, param, Expression.Constant(collation));
            var call = Expression.Call(StringCompareMethod, lhs, rhs);
            return greater
                ? (orEqual ? Expression.GreaterThanOrEqual(call, ZeroInt) : Expression.GreaterThan(call, ZeroInt))
                : (orEqual ? Expression.LessThanOrEqual(call, ZeroInt) : Expression.LessThan(call, ZeroInt));
        }
        var ordCall = Expression.Call(StringCompareOrdinalMethod, lhs, param);
        var cmp = greater
            ? (orEqual ? Expression.GreaterThanOrEqual(ordCall, ZeroInt) : Expression.GreaterThan(ordCall, ZeroInt))
            : (orEqual ? Expression.LessThanOrEqual(ordCall, ZeroInt) : Expression.LessThan(ordCall, ZeroInt));
        return Expression.AndAlso(Expression.NotEqual(Expression.Convert(member, typeof(object)), NullObjectConstant), cmp);
    }

    private static Expression CompareKeysetValue(
        Expression member, Type memberType, object coercedValue, bool greater, bool orEqual = false, IProperty? efProp = null)
    {
        var underlying = Nullable.GetUnderlyingType(memberType) ?? memberType;
        if (underlying == typeof(string))
        {
            var param = ParamExpression(typeof(string), coercedValue);
            var call = Expression.Call(StringCompareMethod, member, param);
            return greater
                ? (orEqual ? Expression.GreaterThanOrEqual(call, ZeroInt) : Expression.GreaterThan(call, ZeroInt))
                : (orEqual ? Expression.LessThanOrEqual(call, ZeroInt) : Expression.LessThan(call, ZeroInt));
        }
        if (underlying == typeof(bool))
        {
            bool b = (bool)coercedValue;
            if (greater)
            {
                if (orEqual) return b ? Expression.Equal(member, ParamExpression(memberType, true)) : Expression.Constant(true);
                return b ? Expression.Constant(false) : Expression.Equal(member, ParamExpression(memberType, true));
            }
            if (orEqual) return b ? Expression.Constant(true) : Expression.Equal(member, ParamExpression(memberType, false));
            return b ? Expression.Equal(member, ParamExpression(memberType, false)) : Expression.Constant(false);
        }
        if (underlying == typeof(Guid))
        {
            var param = ParamExpression(typeof(Guid), coercedValue);
            if (Nullable.GetUnderlyingType(memberType) is not null)
            {
                var hasValue = Expression.Property(member, "HasValue");
                var valExpr = Expression.Property(member, "Value");
                var call = Expression.Call(valExpr, GuidCompareToMethod, param);
                var cmp = greater
                    ? (orEqual ? Expression.GreaterThanOrEqual(call, ZeroInt) : Expression.GreaterThan(call, ZeroInt))
                    : (orEqual ? Expression.LessThanOrEqual(call, ZeroInt) : Expression.LessThan(call, ZeroInt));
                return Expression.AndAlso(hasValue, cmp);
            }
            var callNonNull = Expression.Call(member, GuidCompareToMethod, param);
            return greater
                ? (orEqual ? Expression.GreaterThanOrEqual(callNonNull, ZeroInt) : Expression.GreaterThan(callNonNull, ZeroInt))
                : (orEqual ? Expression.LessThanOrEqual(callNonNull, ZeroInt) : Expression.LessThan(callNonNull, ZeroInt));
        }
        var p = ParamExpression(memberType, coercedValue);
        if (underlying.IsEnum)
        {
            var converter = efProp?.GetValueConverter();
            var providerType = efProp?.GetProviderClrType();
            if (providerType == typeof(string))
            {
                var stored = converter is not null
                    ? (string)converter.ConvertToProvider(coercedValue)!
                    : coercedValue.ToString()!;
                var asText = Expression.Convert(Expression.Convert(member, typeof(object)), typeof(string));
                var strParam = ParamExpression(typeof(string), stored);
                var call = Expression.Call(StringCompareMethod, asText, strParam);
                return greater
                    ? (orEqual ? Expression.GreaterThanOrEqual(call, ZeroInt) : Expression.GreaterThan(call, ZeroInt))
                    : (orEqual ? Expression.LessThanOrEqual(call, ZeroInt) : Expression.LessThan(call, ZeroInt));
            }
            if (providerType == typeof(int) || providerType == typeof(long) || providerType == typeof(short))
            {
                var rawStored = converter is not null
                    ? converter.ConvertToProvider(coercedValue)!
                    : Convert.ChangeType(coercedValue, providerType, CultureInfo.InvariantCulture);
                var targetType = Nullable.GetUnderlyingType(memberType) is null
                    ? providerType
                    : typeof(Nullable<>).MakeGenericType(providerType);
                var lhs = Expression.Convert(Expression.Convert(member, typeof(object)), targetType);
                var rhs = ParamExpression(targetType, rawStored);
                return greater
                    ? (orEqual ? Expression.GreaterThanOrEqual(lhs, rhs) : Expression.GreaterThan(lhs, rhs))
                    : (orEqual ? Expression.LessThanOrEqual(lhs, rhs) : Expression.LessThan(lhs, rhs));
            }
            var numeric = Nullable.GetUnderlyingType(memberType) is null ? typeof(int) : typeof(int?);
            member = Expression.Convert(member, numeric);
            p = Expression.Convert(p, numeric);
        }
        return greater
            ? (orEqual ? Expression.GreaterThanOrEqual(member, p) : Expression.GreaterThan(member, p))
            : (orEqual ? Expression.LessThanOrEqual(member, p) : Expression.LessThan(member, p));
    }
}
