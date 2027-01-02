// ApiContractAssertions — assertion vocabulary for api-contract-conformance.
// The recognized keys (equals / length / ids / names / row / hasId / envelope /
// error / issues / empty / fieldsEqual / fieldsNotEqual) are the cross-port contract —
// every per-port runner must implement them identically. See
// fixtures/api-contract-conformance/README.md.
//
// fieldsEqual / fieldsNotEqual (#203 / ADR-0045, the @autoSet gate) compare RAW
// response-object fields to EACH OTHER (never a literal): fieldsEqual asserts all
// listed fields equal one another; fieldsNotEqual asserts the two listed fields
// differ. Field-vs-field so timestamp non-determinism is a non-issue.

namespace MetaObjects.IntegrationTests.Api;

internal static class ApiContractAssertions
{
    public static void AssertResponse(string scenarioName, ApiRequest request, int status, object? body)
    {
        if (status != request.ExpectStatus)
            throw new Xunit.Sdk.XunitException(
                $"{scenarioName} / {request.Id}: expected status {request.ExpectStatus}, got {status}; body: {Render(body)}");

        var want = request.ExpectBody;
        if (want is null) return;

        if (want.TryGetValue("empty", out var emp) && emp is bool eb && eb)
        {
            if (!IsEmpty(body))
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: expected empty body, got: {Render(body)}");
            return;
        }
        if (want.TryGetValue("equals", out var eq) && eq is not null)
        {
            if (!StructuralEquals(body, eq))
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: body mismatch\n  expected: {Render(eq)}\n  actual:   {Render(body)}");
            return;
        }
        if (want.TryGetValue("envelope", out var env) && env is bool envB && envB)
        {
            if (body is not Dictionary<string, object?> map)
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: expected envelope {{ rows, ... }}, got: {Render(body)}");
            if (!map.TryGetValue("rows", out var rowsObj) || rowsObj is not List<object?> rows)
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: envelope.rows missing or not a list; got: {Render(body)}");
            if (want.TryGetValue("rowsLength", out var wantLenObj) && wantLenObj is not null)
            {
                int wantLen = Convert.ToInt32(wantLenObj);
                if (rows.Count != wantLen)
                    throw new Xunit.Sdk.XunitException(
                        $"{scenarioName} / {request.Id}: expected rows.length={wantLen}, got {rows.Count}");
            }
            if (want.TryGetValue("rowsIds", out var wantRowsIdsObj) && wantRowsIdsObj is List<object?> wantRowsIds)
            {
                var actualIds = rows.Select(it =>
                    it is Dictionary<string, object?> m && m.TryGetValue("id", out var idV) && idV is not null
                        ? (long?)Convert.ToInt64(idV)
                        : null).ToList();
                var wantLongs = wantRowsIds.Select(it => it is null ? (long?)null : (long?)Convert.ToInt64(it)).ToList();
                if (!actualIds.SequenceEqual(wantLongs))
                    throw new Xunit.Sdk.XunitException(
                        $"{scenarioName} / {request.Id}: expected rowsIds [{string.Join(", ", wantLongs)}], got [{string.Join(", ", actualIds)}]");
            }
            if (want.TryGetValue("total", out var wantTotalObj) && wantTotalObj is not null)
            {
                if (!map.TryGetValue("total", out var totalObj) || totalObj is null)
                    throw new Xunit.Sdk.XunitException(
                        $"{scenarioName} / {request.Id}: envelope.total missing; got: {Render(body)}");
                long total = Convert.ToInt64(totalObj);
                long wantTotal = Convert.ToInt64(wantTotalObj);
                if (total != wantTotal)
                    throw new Xunit.Sdk.XunitException(
                        $"{scenarioName} / {request.Id}: expected total={wantTotal}, got {total}");
            }
            if (want.TryGetValue("more", out var wantMoreObj) && wantMoreObj is bool wantMore)
            {
                if (!map.TryGetValue("more", out var moreObj) || moreObj is not bool actualMore || actualMore != wantMore)
                    throw new Xunit.Sdk.XunitException(
                        $"{scenarioName} / {request.Id}: expected more={wantMore}, got: {Render(body)}");
            }
            if (want.TryGetValue("nextIsString", out var nisObj) && nisObj is bool nis && nis)
            {
                if (!map.TryGetValue("next", out var nextObj) || nextObj is not string ns || ns.Length == 0)
                    throw new Xunit.Sdk.XunitException(
                        $"{scenarioName} / {request.Id}: expected non-empty string next, got: {Render(body)}");
            }
            if (want.TryGetValue("nextIsNull", out var ninObj) && ninObj is bool nin && nin)
            {
                if (!map.TryGetValue("next", out var nextObj) || nextObj is not null)
                    throw new Xunit.Sdk.XunitException(
                        $"{scenarioName} / {request.Id}: expected next=null, got: {Render(body)}");
            }
            if (want.TryGetValue("absent", out var envAbsentObj) && envAbsentObj is List<object?> envAbsentKeys)
            {
                var present = envAbsentKeys.Select(k => k?.ToString() ?? "").Where(map.ContainsKey).ToList();
                if (present.Count > 0)
                    throw new Xunit.Sdk.XunitException(
                        $"{scenarioName} / {request.Id}: expected no {string.Join(", ", present)} in envelope, got: {Render(body)}");
            }
            if (want.TryGetValue("rowsAbsent", out var rowsAbsentObj) && rowsAbsentObj is List<object?> rowsAbsentKeys)
            {
                var keys = rowsAbsentKeys.Select(k => k?.ToString() ?? "").ToList();
                for (int i = 0; i < rows.Count; i++)
                {
                    if (rows[i] is not Dictionary<string, object?> rowMap)
                        throw new Xunit.Sdk.XunitException(
                            $"{scenarioName} / {request.Id}: expected object at rows[{i}] for rowsAbsent, got: {Render(rows[i])}");
                    var present = keys.Where(rowMap.ContainsKey).ToList();
                    if (present.Count > 0)
                        throw new Xunit.Sdk.XunitException(
                            $"{scenarioName} / {request.Id}: expected no {string.Join(", ", present)} in rows[{i}], got: {Render(rowMap)}");
                }
            }
            return;
        }
        if (want.TryGetValue("error", out var errObj) && errObj is string wantErr)
        {
            string? actual = null;
            if (body is Dictionary<string, object?> bm
                && bm.TryGetValue("error", out var e) && e is string s) actual = s;
            if (!wantErr.Equals(actual))
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: expected error=\"{wantErr}\", got: {Render(body)}");
            // `field` rides INSIDE this branch, not beside it: the branch returns, so a
            // scenario declaring both would have its `field` silently skipped — the same
            // un-gateable shape F20 closed one layer down.
            if (want.TryGetValue("field", out var fieldObj) && fieldObj is string wantField)
            {
                string? actualField = null;
                if (body is Dictionary<string, object?> fbm
                    && fbm.TryGetValue("field", out var fv) && fv is string fs) actualField = fs;
                if (!wantField.Equals(actualField))
                    throw new Xunit.Sdk.XunitException(
                        $"{scenarioName} / {request.Id}: expected field=\"{wantField}\", got: {Render(body)}");
            }
            if (want.TryGetValue("limit", out var limObj) && limObj is not null)
            {
                long wantLim = Convert.ToInt64(limObj);
                long? actualLim = body is Dictionary<string, object?> lbm && lbm.TryGetValue("limit", out var lv) && lv is not null
                    ? Convert.ToInt64(lv) : null;
                if (actualLim != wantLim)
                    throw new Xunit.Sdk.XunitException(
                        $"{scenarioName} / {request.Id}: expected limit={wantLim}, got: {Render(body)}");
            }
            if (want.TryGetValue("param", out var paramObj) && paramObj is string wantParam)
            {
                string? actualParam = body is Dictionary<string, object?> pbm && pbm.TryGetValue("param", out var pv) && pv is string ps
                    ? ps : null;
                if (!wantParam.Equals(actualParam))
                    throw new Xunit.Sdk.XunitException(
                        $"{scenarioName} / {request.Id}: expected param=\"{wantParam}\", got: {Render(body)}");
            }
            if (want.TryGetValue("issues", out var issuesObj) && issuesObj is List<object?> wantIssues)
                AssertIssues(scenarioName, request.Id, body, wantIssues);
            return;
        }
        if (want.TryGetValue("length", out var lenObj) && lenObj is not null)
        {
            int wantLen = Convert.ToInt32(lenObj);
            if (body is not List<object?> list)
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: expected array, got: {Render(body)}");
            if (list.Count != wantLen)
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: expected length={wantLen}, got {list.Count}");
        }
        if (want.TryGetValue("ids", out var idsObj) && idsObj is List<object?> wantIds)
        {
            if (body is not List<object?> list)
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: expected array, got: {Render(body)}");
            var actualIds = list.Select(it =>
                it is Dictionary<string, object?> m && m.TryGetValue("id", out var idV) && idV is not null
                    ? (long?)Convert.ToInt64(idV)
                    : null).ToList();
            var wantLongs = wantIds.Select(it => it is null ? (long?)null : (long?)Convert.ToInt64(it)).ToList();
            if (!actualIds.SequenceEqual(wantLongs))
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: expected ids [{string.Join(", ", wantLongs)}], got [{string.Join(", ", actualIds)}]");
        }
        if (want.TryGetValue("names", out var namesObj) && namesObj is List<object?> wantNames)
        {
            if (body is not List<object?> list)
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: expected array, got: {Render(body)}");
            var actualNames = list.Select(it =>
                it is Dictionary<string, object?> m && m.TryGetValue("name", out var n) ? n?.ToString() : null).ToList();
            var wantStrs = wantNames.Select(it => it?.ToString()).ToList();
            if (!actualNames.SequenceEqual(wantStrs))
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: expected names [{string.Join(", ", wantStrs)}], got [{string.Join(", ", actualNames)}]");
        }
        if (want.TryGetValue("namesUnordered", out var namesUObj) && namesUObj is List<object?> wantNamesU)
        {
            // M:N traversal (FR-018): related-row order through a junction is not
            // contractual, so compare the multiset of `name` fields order-insensitively.
            if (body is not List<object?> list)
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: expected array, got: {Render(body)}");
            var actualNames = list.Select(it =>
                it is Dictionary<string, object?> m && m.TryGetValue("name", out var n) ? n?.ToString() : null)
                .OrderBy(s => s, StringComparer.Ordinal).ToList();
            var wantStrs = wantNamesU.Select(it => it?.ToString())
                .OrderBy(s => s, StringComparer.Ordinal).ToList();
            if (!actualNames.SequenceEqual(wantStrs))
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: expected names (unordered) [{string.Join(", ", wantStrs)}], got [{string.Join(", ", actualNames)}]");
        }
        if (want.TryGetValue("row", out var rowObj) && rowObj is Dictionary<string, object?> wantRow)
        {
            if (body is not Dictionary<string, object?> row)
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: expected object, got: {Render(body)}");
            foreach (var kvp in wantRow)
            {
                row.TryGetValue(kvp.Key, out var actual);
                if (!StructuralEquals(actual, kvp.Value))
                    throw new Xunit.Sdk.XunitException(
                        $"{scenarioName} / {request.Id}: expected row.{kvp.Key}={Render(kvp.Value)}, got {Render(actual)}");
            }
        }
        // The listed keys must not be on the object (or any object in a list) at all (not even as
        // null): a key the client may not set or read never comes back.
        if (want.TryGetValue("absent", out var absentObj) && absentObj is List<object?> absentKeys)
        {
            var keys = absentKeys.Select(k => k?.ToString() ?? "").ToList();
            if (body is List<object?> absentList)
            {
                for (int i = 0; i < absentList.Count; i++)
                {
                    if (absentList[i] is not Dictionary<string, object?> rowMap)
                        throw new Xunit.Sdk.XunitException(
                            $"{scenarioName} / {request.Id}: expected object at [{i}] for absent, got: {Render(absentList[i])}");
                    var present = keys.Where(rowMap.ContainsKey).ToList();
                    if (present.Count > 0)
                        throw new Xunit.Sdk.XunitException(
                            $"{scenarioName} / {request.Id}: expected no {string.Join(", ", present)} in row [{i}], got: {Render(rowMap)}");
                }
            }
            else if (body is Dictionary<string, object?> absentRow)
            {
                var present = keys.Where(absentRow.ContainsKey).ToList();
                if (present.Count > 0)
                    throw new Xunit.Sdk.XunitException(
                        $"{scenarioName} / {request.Id}: expected no {string.Join(", ", present)} in body, got: {Render(body)}");
            }
            else
            {
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: expected object or array for absent, got: {Render(body)}");
            }
        }
        // Each listed key is missing or null: a value the client may not set never reached storage.
        // (Missing-or-null, not strictly missing: ports differ on echoing an unset column as null.)
        if (want.TryGetValue("unset", out var unsetObj) && unsetObj is List<object?> unsetKeys)
        {
            if (body is not Dictionary<string, object?> unsetRow)
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: expected object for unset, got: {Render(body)}");
            var stored = unsetKeys.Select(k => k?.ToString() ?? "")
                .Where(k => unsetRow.TryGetValue(k, out var v) && v is not null).ToList();
            if (stored.Count > 0)
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: expected {string.Join(", ", stored)} unset, got: {Render(body)}");
        }
        if (want.TryGetValue("hasId", out var hasIdObj) && hasIdObj is bool hi && hi)
        {
            if (body is not Dictionary<string, object?> row)
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: expected object, got: {Render(body)}");
            if (!row.TryGetValue("id", out var id) || id is null
                || (id is not int && id is not long && id is not double && id is not decimal))
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: expected numeric id in body, got: {Render(body)}");
        }
        // #203 / ADR-0045 @autoSet gate — every listed response field must equal EACH OTHER
        // (raw field-vs-field, no literal). Missing keys compare as null.
        if (want.TryGetValue("fieldsEqual", out var feObj) && feObj is List<object?> feFields)
        {
            if (body is not Dictionary<string, object?> row)
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: expected object for fieldsEqual, got: {Render(body)}");
            var names = feFields.Select(f => f?.ToString() ?? "").ToList();
            for (int i = 1; i < names.Count; i++)
            {
                row.TryGetValue(names[0], out var v0);
                row.TryGetValue(names[i], out var vi);
                if (!StructuralEquals(v0, vi))
                    throw new Xunit.Sdk.XunitException(
                        $"{scenarioName} / {request.Id}: expected fields [{string.Join(", ", names)}] all equal, "
                        + $"but {names[0]}={Render(v0)} != {names[i]}={Render(vi)}");
            }
        }
        // #203 / ADR-0045 @autoSet gate — the two listed response fields must DIFFER from each
        // other (e.g. after a PATCH, autoCreatedAt (onCreate, preserved) != autoUpdatedAt
        // (onUpdate, bumped)). Missing keys compare as null.
        if (want.TryGetValue("fieldsNotEqual", out var fneObj) && fneObj is List<object?> fneFields)
        {
            if (body is not Dictionary<string, object?> row)
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: expected object for fieldsNotEqual, got: {Render(body)}");
            var names = fneFields.Select(f => f?.ToString() ?? "").ToList();
            if (names.Count != 2)
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: fieldsNotEqual expects exactly two field names, "
                    + $"got [{string.Join(", ", names)}]");
            row.TryGetValue(names[0], out var v0);
            row.TryGetValue(names[1], out var v1);
            if (StructuralEquals(v0, v1))
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {request.Id}: expected fields {names[0]} and {names[1]} to DIFFER, "
                    + $"but both = {Render(v0)}");
        }
    }

    // The validation envelope lists its issues: `issues` is an array, every issue carries a string
    // `code`, an array `path` and a string `message`, and each expected { path, code } is among them.
    private static void AssertIssues(string scenarioName, string requestId, object? body, List<object?> expected)
    {
        if (body is not Dictionary<string, object?> bm || !bm.TryGetValue("issues", out var io) || io is not List<object?> issues)
            throw new Xunit.Sdk.XunitException(
                $"{scenarioName} / {requestId}: expected an issues array, got: {Render(body)}");
        foreach (var issue in issues)
        {
            if (issue is not Dictionary<string, object?> im
                || !im.TryGetValue("code", out var c) || c is not string
                || !im.TryGetValue("path", out var p) || p is not List<object?>
                || !im.TryGetValue("message", out var m) || m is not string)
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {requestId}: an issue lacks code, path or message: {Render(issue)}");
        }
        foreach (var want in expected)
        {
            if (want is not Dictionary<string, object?> wm)
                throw new Xunit.Sdk.XunitException($"{scenarioName} / {requestId}: malformed expected issue: {Render(want)}");
            wm.TryGetValue("code", out var wantCode);
            wm.TryGetValue("path", out var wantPath);
            var found = issues.Any(issue =>
            {
                var im = (Dictionary<string, object?>)issue!;
                return StructuralEquals(im["code"], wantCode) && StructuralEquals(im["path"], wantPath);
            });
            if (!found)
                throw new Xunit.Sdk.XunitException(
                    $"{scenarioName} / {requestId}: expected an issue {Render(want)}, got: {Render(issues)}");
        }
    }

    /// <summary>
    /// Structural equality that normalizes numeric subtypes (int/long/etc are equal
    /// when their long value matches), recurses into maps + lists, and treats
    /// missing keys as null.
    /// </summary>
    private static bool StructuralEquals(object? a, object? b)
    {
        if (a is null && b is null) return true;
        if (a is null || b is null) return false;
        // Exact compare: integers and decimals meet as decimal (every integer type and
        // decimal widen losslessly), so 0.4 != 0 and 12345678901234567.89 != 12345678901234568.
        // A number is never equal to a string, so a wire number where "0.3" is expected fails.
        if (IsNumber(a) && IsNumber(b)) return Convert.ToDecimal(a) == Convert.ToDecimal(b);
        if (a is List<object?> al && b is List<object?> bl)
        {
            if (al.Count != bl.Count) return false;
            for (int i = 0; i < al.Count; i++)
                if (!StructuralEquals(al[i], bl[i])) return false;
            return true;
        }
        if (a is Dictionary<string, object?> am && b is Dictionary<string, object?> bm)
        {
            // Two-way key check.
            foreach (var k in am.Keys) if (!bm.ContainsKey(k)) return false;
            foreach (var k in bm.Keys) if (!am.ContainsKey(k)) return false;
            foreach (var k in am.Keys) if (!StructuralEquals(am[k], bm[k])) return false;
            return true;
        }
        return a.Equals(b);
    }

    private static bool IsNumber(object o) =>
        o is sbyte or byte or short or ushort or int or uint or long or ulong or decimal;

    private static bool IsEmpty(object? body) => body switch
    {
        null => true,
        string s => s.Length == 0,
        Dictionary<string, object?> m => m.Count == 0,
        List<object?> l => l.Count == 0,
        _ => false,
    };

    private static string Render(object? o)
    {
        if (o is null) return "null";
        if (o is string s) return $"\"{s}\"";
        if (o is List<object?> l) return "[" + string.Join(", ", l.Select(Render)) + "]";
        if (o is Dictionary<string, object?> m)
            return "{" + string.Join(", ", m.Select(kvp => $"{kvp.Key}={Render(kvp.Value)}")) + "}";
        return o.ToString() ?? "null";
    }
}
