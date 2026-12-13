- **Python (`runtime`, `codegen.runtime`, `meta`): reduce per-row decoding and wire-rendering CPU.**
  Plain string `field.enum` fields without value maps are skipped by `decoded_fields`, `find_many`
  and `decode_read_row` avoid extra per-row dictionary comprehensions while still returning
  independent copies so callers cannot mutate shared state, `decimal_wire._render` copies
  scalar-only row dicts without recursing over each scalar, and frozen `MetaData.attrs` /
  `get_meta_attr` reads hit the cache directly without allocating a lambda. Whole HTTP request
  times across five alternating rounds against Postgres 16 overlapped under host load (for example
  `list_default` at `c=1`: `0.992–2.618 ms` to `0.812–2.078 ms`; at `c=8`: `9.598–29.412 ms` to
  `6.714–34.682 ms`). The clear gain is in row reading and wire rendering CPU: over five
  alternating rounds of 600 fifty-row `find_many` + `render_wire` calls against Postgres 16
  (identical responses), process CPU fell from `92.91–101.51 ms` to `32.85–48.83 ms` and wall time
  from `113.54–128.06 ms` to `53.08–73.97 ms` (server-side `cProfile` MetaObjects self-time fell
  from 499 ms to 180 ms). Generated output is unchanged.
