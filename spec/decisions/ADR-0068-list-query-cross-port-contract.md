# ADR-0068: The list query is part of the cross-port REST contract

## Status

**Accepted** (2026-11-21), for 1.3.0. Registers no vocabulary: `metamodelVersion` is unchanged. It
changes what the REST standard promises about a list route, in every port.

## Context

The REST standard's list handling was TypeScript-only in several places. `?search`,
`filter[or]` / `filter[and]`, the nesting cap, the bare-field and leading-`%` refusals, the
filter-value format check and the `in` list cap existed in the TypeScript runtime and nowhere
else. The `invalid_json`, `invalid_id`, `pagination.invalid_value` and `constraint_violation`
responses were the same. `docs/features/api-contract.md` said these were deferred until a consumer
asked, and told adopters not to assume them on a non-TypeScript backend.

A client that is generated once and runs against any backend needs one answer to one query
string. Where ports differ, the difference reaches the adopter as a silently different result
set or a 5xx instead of a named 400. The ports also have no shared test of how a list route reads
its query string, so a port could not be held to the TypeScript behaviour.

## Decision

1. These are part of the REST contract, with TypeScript's wire names unchanged:
   - `?search`, a case-insensitive substring match across the entity's `@filterable` text fields;
   - `filter[or]` and `filter[and]`, and the nesting cap of five levels;
   - the refusal of a bare field parameter and of a `like` pattern that starts with `%`;
   - the filter-value format check, and the cap on the length of an `in` list;
   - the `invalid_json`, `invalid_id`, `pagination.invalid_value` and `constraint_violation`
     responses.
2. Two shared corpora are the authority, not the prose:
   - `fixtures/list-query-conformance/`: a query string in, and a filter tree or the exact 400
     body out, with no server and no database;
   - the `list-query/` sub-corpus of `fixtures/api-contract-conformance/`: what a parsed query
     matches in a real store, over HTTP, in the generated lane.
3. A name every object inherits (`constructor`, `toString`, `__proto__`) is not an allowlisted
   field. A port looks fields up as own keys only, so such a name is `invalid_sort` or an unknown
   filter field, like any other name that is not declared.
4. Each port passes both corpora before the 1.3.0 release candidate `rc.4`. Until a port's
   runner is in, `docs/CONFORMANCE.md` records that port as pending. Each port's change flips its
   own entry; the prose in `docs/features/api-contract.md` is true of a port once its entry reads
   as passing.

## Consequences

- An adopter can rely on one list-query behaviour on any backend once that backend's entry reads
  as passing.
- A port that diverges fails a shared corpus. It no longer diverges unnoticed.
- The TypeScript behaviour becomes a compatibility constraint: changing a wire name or a refusal
  needs a new corpus case and an amendment to this ADR.
- At the time of writing only TypeScript passes both corpora. C#, Java, Kotlin, Python and Rust
  are pending their 1.3.0 REST-standard work.

## Amendment 1 (2026-12-25) — 1.4.0 list additions and six-port completion

**Accepted** (2026-12-25), for 1.4.0. Registers no vocabulary (`metamodelVersion` unchanged) and
adds no project setting. All six ports — TypeScript, C#, Java, Kotlin, Python and Rust — now
pass both `fixtures/list-query-conformance/` (110 cases) and
`fixtures/api-contract-conformance/list-query/` (27 scenarios; plus 14 in `projection/`).

Four additions extend the cross-port list contract while keeping every existing request's answer
unchanged (apart from deterministic tie-breaking by primary identity):

1. **Multi-key sort (`sort=a:asc,b:desc`).** Up to 3 keys; a fourth answers
   `400 { "error": "sort.too_many_keys", "limit": 3 }`. Each key obeys the existing allowlist,
   default-direction and nulls-as-larger rules; a repeated field answers
   `400 { "error": "invalid_sort", "field": "<f>", "expected": "each field at most once", "allowed": [...] }`.
   The object's primary identity is always appended last (unless already named), ascending
   whatever the direction of the sort keys, so pages never overlap or shuffle ties.
2. **`withMore=1` and additive page envelopes.** `withMore=1` reads `limit + 1` rows and answers
   `{ rows, more }` without running a `COUNT(*)`. `withCount`, `withMore` and `withNext` combine
   additively in one `{ rows, total?, more?, next? }` envelope rather than refusing each other,
   so future optional envelope keys remain pure additions with no pairwise-refusal matrix.
3. **Keyset pagination (`withNext=1`, `after=<marker>`).** Answers `{ rows, next }` with
   `next: null` on the last page (sending `after` alone also returns `{ rows, next }`). The
   opaque marker carries the effective sort keys and identity values (nulls included) and generates
   an index-friendly keyset predicate with nulls-as-larger semantics so inserts or deletes between
   pages neither duplicate nor skip rows. `after` with `offset` answers
   `400 { "error": "pagination.after_with_offset" }`; an empty, malformed or wrong-sort marker
   answers `400 pagination.invalid_value` (`param: "after"`); `limit=0` with `withNext` or
   `after` answers `400 pagination.invalid_value` (`param: "limit"`); keyless lists (reports and
   keyless projections) answer `400 { "error": "pagination.no_identity", "param": "withNext" | "after" }`.
   When combined with `withCount=1`, `total` ignores `after`. Marker bytes are per-language; the
   accepted and returned contract is identical.
4. **Entity and projection CSV export (`format=csv`).** When `report-export` is wired (and in
   Rust's generated list routes), entity and projection lists answer `?format=csv` with the
   filtered and sorted rows, reusing `report-export`'s RFC 4180 CSV writer, formula-injection
   guard, `maxRows` cap and refusals (`invalid_format` with `expected: ["csv", "json"]`,
   `export_with_count`, `export_too_large`, and `export_with_paging` with `param` for
   `withMore` / `withNext` / `after`). Columns come from `layout.dataGrid @columns` when present,
   else all declared fields, never a credential (`@secret` or `view.password`), computed in one
   function per language so a later change can insert view-group selection there.
