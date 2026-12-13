using System.Collections.Concurrent;

namespace MetaObjects.Render;

/// <summary>
/// Keeps what is worked out from a key alone (a template's tags, a tag name's pattern), so one key
/// is worked out once. It never holds more than <see cref="Limit"/> entries: the keys can come from
/// a caller or from a model's reply, so a full cache is emptied and filled again. A compute that
/// throws is not kept.
/// </summary>
internal sealed class BoundedCache<TKey, TValue> where TKey : notnull
{
    internal const int Limit = 256;
    private readonly ConcurrentDictionary<TKey, TValue> _kept = new();

    internal int Count => _kept.Count;

    internal TValue Get(TKey key, Func<TKey, TValue> compute)
    {
        if (_kept.TryGetValue(key, out TValue? hit)) return hit;
        TValue made = compute(key);
        lock (_kept)
        {
            // Another thread may have kept this key meanwhile: every caller gets the same value.
            if (_kept.TryGetValue(key, out TValue? first)) return first;
            if (_kept.Count >= Limit) _kept.Clear();
            _kept[key] = made;
        }
        return made;
    }
}
