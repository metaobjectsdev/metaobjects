// M2MResolver — the C# runtime many-to-many query resolver (FR-018).
//
// This is the SHIPPING resolver a real C# adopter references at runtime: given a
// source entity id and an M:N relationship, traverse the junction/through entity
// and return the related target rows (the `GET /<source-plural>/{id}/<relation>`
// contract). It is the C# peer of the Java OMDB `M2MResolver` (the `omdb`
// data-access package), the TS `runtime-ts/src/n2m-resolver.ts`, the Kotlin
// `M2mJoinResolver`, and the Python ObjectManager m2m path.
//
// SITING. The resolver needs the loaded model (`MetaObject` / `MetaRoot`, which
// live in MetaObjects core) to derive junction FK direction, plus a live data
// connection. MetaObjects.Codegen references core and is the documented runtime
// home for consumer-referenced helpers (FilterParser, EfCoreFilterDispatch,
// ExtractObject) — mirroring the Java port's `om`/`omdb` siting and TS's
// `runtime-ts`. The resolver addresses the schema over the provider-neutral
// System.Data.Common abstraction (an open DbConnection the consumer supplies),
// so the shipping assembly takes NO Npgsql package dependency — a consumer hands
// it their NpgsqlConnection (or any ADO.NET connection).
//
// A M:N relationship declares only the slim FR-018 vocabulary on the source
// entity: @cardinality: "many" + @objectRef: <target> + @through: <junction>
// (plus optional @sourceRefField / @symmetric for self-joins). It does NOT
// restate the junction FK columns — those are DERIVED from the junction entity's
// two identity.reference children via the shared M2MDerivation helper (the SSOT
// for FK direction, the same one the loader validator + every other port use).
//
// Resolution has three modes (see the FR-018 design):
//   1. Hetero (source != target): junction WHERE sourceCol = source.pk, collect
//      targetCol, then target WHERE pk IN (...).
//   2. Directed self-join (@sourceRefField): identical traversal; M2MDerivation
//      has already picked which junction FK is the source side.
//   3. Symmetric self-join (@symmetric: true): single-row storage, union on read —
//      junction WHERE sourceCol = id OR targetCol = id; for each row the related
//      id is whichever FK column is NOT the source id (a self-pair where both
//      columns equal the source id yields the source id itself).

using System;
using System.Collections.Generic;
using System.Data.Common;
using System.Globalization;
using System.Linq;
using System.Threading.Tasks;
using MetaObjects.Core.Field;
using MetaObjects.Core.Relationship;
using MetaObjects.Meta;
using static MetaObjects.Core.Relationship.RelationshipConstants;

namespace MetaObjects.Codegen.Runtime;

/// <summary>
/// Resolves a M:N relationship traversal against a live SQL database, deriving the
/// junction FK columns from metadata. Provider-neutral: the caller supplies an open
/// ADO.NET <see cref="DbConnection"/> (e.g. an <c>NpgsqlConnection</c>).
/// </summary>
public static class M2MResolver
{
    /// <summary>
    /// Traverse <paramref name="relationName"/> from the source record identified
    /// by <paramref name="sourceId"/>, returning the related target rows (each a
    /// metadata-field-keyed dictionary). Membership is a set; the caller compares
    /// order-independently.
    /// </summary>
    /// <param name="conn">an open ADO.NET connection (the consumer's, e.g. Npgsql).</param>
    /// <param name="root">the loaded model root (to find junction + target entities).</param>
    /// <param name="entityName">the source entity declaring the relationship.</param>
    /// <param name="sourceId">the source record key. A scalar names a key the junction
    /// addresses on ONE column and is coerced to that column's native type; a key addressed on
    /// more than one column must be passed as a dictionary of field -> value, because one value
    /// can only ever bind to the first column. A scalar for such a key is refused.</param>
    /// <param name="relationName">the M:N relationship name on the source entity.</param>
    public static Task<IReadOnlyList<IReadOnlyDictionary<string, object?>>> RelateAsync(
        DbConnection conn, MetaRoot root, string entityName, object? sourceId, string relationName) =>
        RelateAsync(conn, root, entityName, sourceId, relationName, limit: null, offset: null, targetDiscriminatorColumn: null, targetDiscriminatorValue: null);

    /// <summary>
    /// Traverse <paramref name="relationName"/> from <paramref name="sourceId"/> with optional
    /// <paramref name="limit"/> / <paramref name="offset"/> and optional target TPH discriminator
    /// narrowing, ordered stably by the target primary key ascending in a single SQL query.
    /// </summary>
    public static async Task<IReadOnlyList<IReadOnlyDictionary<string, object?>>> RelateAsync(
        DbConnection conn, MetaRoot root, string entityName, object? sourceId, string relationName,
        long? limit, long? offset,
        string? targetDiscriminatorColumn = null, string? targetDiscriminatorValue = null)
    {
        var source = root.FindObject(entityName)
            ?? throw new InvalidOperationException($"relate: entity '{entityName}' not found in metadata");

        var rel = source.Relationships().FirstOrDefault(r => r.Name == relationName)
            ?? throw new InvalidOperationException(
                $"relate: relationship '{relationName}' not found on '{entityName}'");

        if (rel.Through is null)
            throw new InvalidOperationException(
                $"relate: relationship '{entityName}.{relationName}' is not M:N (no @through)");

        // Derive the source/target junction references from the junction's two identity.reference children.
        var refs = M2MDerivation.DeriveM2MReferences(rel, source, root);

        var junction = NamingRefs.RefTarget(rel, RELATIONSHIP_ATTR_THROUGH) as MetaObject
            ?? throw new InvalidOperationException($"relate: junction '{rel.Through}' not found");
        var target = NamingRefs.RefTarget(rel, RELATIONSHIP_ATTR_OBJECT_REF) as MetaObject
            ?? throw new InvalidOperationException($"relate: target '{rel.ObjectRef}' not found");

        var sourcePairs = MetaReferenceIdentity.CompositeKeyPairs(junction, refs.Source)
            ?? [new ReferenceKeyPair(refs.Source.Fields[0], PrimaryKeyField(source))];
        var targetPairs = MetaReferenceIdentity.CompositeKeyPairs(junction, refs.Target)
            ?? [new ReferenceKeyPair(refs.Target.Fields[0], PrimaryKeyField(target))];

        // One value binds to ONE column, so against a source the junction addresses on several
        // it would match every row sharing that first column — other records' rows. Refuse it:
        // the whole key is the only argument that addresses one record.
        if (sourcePairs.Count > 1 && sourceId is not IReadOnlyDictionary<string, object?>)
            throw new InvalidOperationException(
                $"relate: '{entityName}.{relationName}' matches the source on {sourcePairs.Count} key columns " +
                $"({string.Join(", ", sourcePairs.Select(p => p.TargetField))}); one value names only the first " +
                "and would return other records' rows. Pass the whole key as a dictionary of field -> value.");

        var junctionTable = TableOf(junction);
        var targetTable = TableOf(target);

        if (limit == 0) return Array.Empty<IReadOnlyDictionary<string, object?>>();

        var sqlParams = new List<(string Name, object? Value)>();
        string JoinMatch(IReadOnlyList<ReferenceKeyPair> pairs) =>
            string.Join(" AND ", pairs.Select(p =>
                $"j.{Quote(ColumnOf(junction, p.Field))} = t.{Quote(ColumnOf(target, p.TargetField))}"));

        string SourceMatch(IReadOnlyList<ReferenceKeyPair> pairs, string prefix)
        {
            if (sourceId is IReadOnlyDictionary<string, object?> rec)
            {
                var parts = new List<string>(pairs.Count);
                for (int i = 0; i < pairs.Count; i++)
                {
                    if (!rec.TryGetValue(pairs[i].TargetField, out var raw) || raw is null) return "";
                    var pName = $"{prefix}{i}";
                    sqlParams.Add((pName, CoerceId(raw, source.FindField(pairs[i].TargetField))));
                    parts.Add($"j.{Quote(ColumnOf(junction, pairs[i].Field))} = @{pName}");
                }
                return string.Join(" AND ", parts);
            }
            if (sqlParams.Count == 0)
                sqlParams.Add(("id", CoerceId(sourceId, source.FindField(pairs[0].TargetField))));
            return $"j.{Quote(ColumnOf(junction, pairs[0].Field))} = @id";
        }

        var srcMatch = SourceMatch(sourcePairs, "s");
        if (srcMatch.Length == 0) return Array.Empty<IReadOnlyDictionary<string, object?>>();
        string existsCond;
        if (rel.Symmetric)
        {
            var symSrcMatch = SourceMatch(targetPairs, "r");
            if (symSrcMatch.Length == 0) return Array.Empty<IReadOnlyDictionary<string, object?>>();
            existsCond = $"({srcMatch} AND {JoinMatch(targetPairs)}) OR ({symSrcMatch} AND {JoinMatch(sourcePairs)})";
        }
        else
        {
            existsCond = $"{srcMatch} AND {JoinMatch(targetPairs)}";
        }

        var scalarFields = target.Fields().ToList();
        var selectList = string.Join(", ",
            scalarFields.Select(f => $"t.{Quote(ColumnOf(target, f.Name))} AS {Quote(f.Name)}"));
        var orderBy = string.Join(", ",
            targetPairs.Select(p => $"t.{Quote(ColumnOf(target, p.TargetField))} ASC"));
        var sql =
            $"SELECT {selectList} FROM {Quote(targetTable)} t " +
            $"WHERE EXISTS (SELECT 1 FROM {Quote(junctionTable)} j WHERE {existsCond})";
        if (targetDiscriminatorColumn is not null)
            sql += $" AND t.{Quote(targetDiscriminatorColumn)} = @disc";
        sql += $" ORDER BY {orderBy}";
        if (limit is { } lim) sql += $" LIMIT {lim}";
        if (offset is { } off && off > 0) sql += $" OFFSET {off}";

        await using var cmd = conn.CreateCommand();
        cmd.CommandText = sql;
        foreach (var (name, val) in sqlParams) AddParam(cmd, name, val);
        if (targetDiscriminatorColumn is not null) AddParam(cmd, "disc", targetDiscriminatorValue);

        var rows = new List<IReadOnlyDictionary<string, object?>>();
        await using var reader = await cmd.ExecuteReaderAsync();
        while (await reader.ReadAsync())
        {
            var row = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);
            for (int i = 0; i < reader.FieldCount; i++)
                row[reader.GetName(i)] = reader.IsDBNull(i) ? null : reader.GetValue(i);
            rows.Add(row);
        }
        return rows;
    }

    // -----------------------------------------------------------------------
    // Metadata → physical-name resolution
    // -----------------------------------------------------------------------

    private static string TableOf(MetaObject obj) =>
        obj.DbTable ?? obj.DbView
        ?? throw new InvalidOperationException($"object '{obj.Name}' has no physical source name");

    // The corpus schema uses literal column naming (column == field name); honor an
    // explicit @column override if present.
    private static string ColumnOf(MetaObject obj, string fieldName)
    {
        var field = obj.FindField(fieldName);
        return field?.DbColumn ?? fieldName;
    }

    /// <summary>
    /// Coerce a `by`-id scalar to the source PK's native CLR type so the SQL
    /// parameter binds with the right type (string would trip <c>bigint = text</c>).
    /// </summary>
    private static object? CoerceId(object? raw, MetaField? pkField)
    {
        if (raw is null) return null;
        var subType = pkField?.SubType;
        var s = Convert.ToString(raw, CultureInfo.InvariantCulture)!;
        return subType switch
        {
            FieldConstants.FIELD_SUBTYPE_LONG => long.Parse(s, CultureInfo.InvariantCulture),
            FieldConstants.FIELD_SUBTYPE_INT  => int.Parse(s, CultureInfo.InvariantCulture),
            FieldConstants.FIELD_SUBTYPE_UUID => Guid.Parse(s),
            _ => raw,
        };
    }

    private static string PrimaryKeyField(MetaObject obj)
    {
        var pk = obj.PrimaryIdentity()
            ?? throw new InvalidOperationException($"entity '{obj.Name}' has no primary identity");
        if (pk.Fields.Count == 0)
            throw new InvalidOperationException($"entity '{obj.Name}' primary identity has no fields");
        return pk.Fields[0];
    }

    private static string Quote(string identifier) => "\"" + identifier.Replace("\"", "\"\"") + "\"";

    private static void AddParam(DbCommand cmd, string name, object? value)
    {
        var p = cmd.CreateParameter();
        p.ParameterName = name;
        p.Value = value ?? DBNull.Value;
        cmd.Parameters.Add(p);
    }
}
