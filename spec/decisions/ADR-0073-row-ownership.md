# ADR-0073: Row ownership on generated record routes — gate first, then the row

## Status

**Accepted** (2026-12-24). `api.rowCheck` is built in TypeScript; the other ports refuse it. The order of steps
in section 3 is what the TypeScript service already follows when `tenancy` (ADR-0072) is set. This
record registers no vocabulary. It adds one project setting, `api.rowCheck`, beside `api.guard` in
`.metaobjects/config.json`, and it corrects one sentence of ADR-0066 Amendment 1.

It is the "separate later design" that ADR-0066 Amendment 1 left open. It builds on ADR-0066 §6
(the order of a transition), ADR-0067 §4 (the write transaction) and §7 (the actor), and it is the
companion of ADR-0072 (tenant scoping). The row scope planned in issue 757 is a different thing,
and section 5 says how the three fit.

## Context

With `api.guard: "required"`, a generated route asks the application's policy "may this actor do
this?" before it serves a request. For the derived record routes the policy is given the
permission name and the actor, and nothing else. A policy therefore cannot say "the author may edit
this comment" or "this token may read one environment and not another."

What the ports do today, read from the generators:

- **Every port asks the policy before it reads anything, and passes no row.** TypeScript, C#,
  Java, Kotlin, Python and Rust all do this on create, read, update, delete and list.
- ADR-0066 Amendment 1 says "the JVM, Python and C# shells ask the policy before reading the row
  while TypeScript loads after". **That sentence is wrong about TypeScript.** Its derived routes ask
  first too. Only lifecycle transitions and keyed declared operations load the row first, and they
  pass it.
- After the policy has said yes, the ports differ. C#, Rust and the TypeScript service read the row
  and then write. Java, Kotlin, Python and the flat TypeScript mounts update or delete with one
  statement and never read the row. So on an update with a bad body for an id that does not exist,
  some ports answer `404` and others `400`.
- The typed request the JVM, C# and Python policies receive has a key and an input and no row. The
  TypeScript and Rust policies already have a row parameter, unused by the derived routes.

So the ports already agree on the first step. What is missing is a second step that has the row,
and one order for what follows.

## Decision

### 1. Two questions, asked in order

1. **The gate** — "may this actor do this at all?" Asked before any read, with the permission and
   the actor and no row. This is today's call, unchanged.
2. **The row check** — "may this actor do this to *this* row?" Asked after the row has been read
   through whatever filters apply, with the row and the validated input.

Both are the same policy function. The policy is told which question it is by what it is given: no
row means the gate. A policy that ignores the row gives the same answer twice, and its application
behaves exactly as before.

The row check is opt-in:

```jsonc
"api": { "guard": "required", "rowCheck": "on" }   // "off" when absent
```

`rowCheck: "on"` needs `guard: "required"`. With it off, generated output is byte for byte what it
is today in every port.

### 2. What a filter does and what a policy does

**A filter hides. A policy refuses.**

| Who stops the request | What the caller sees | Why |
|---|---|---|
| A filter: the tenant term of ADR-0072, the inheritance discriminator, a row scope from issue 757 | `404 {"error":"not_found"}`, the same bytes as an id that does not exist; the row is absent from lists and totals | Saying "forbidden" would confirm the row exists. A dedicated database would say "not found", and a shared one must be indistinguishable from it. |
| The gate | `401 {"error":"unauthenticated"}` with no actor, else `403 {"error":"forbidden"}` | Nothing has been read, so nothing is revealed. |
| The row check | `403 {"error":"forbidden"}` | The row passed every filter, so the caller can already see it in a list. Its existence is not a secret, and "forbidden" tells a client what to do next. |

An application that wants a row to be invisible to someone inside the same tenant needs a filter,
which is issue 757. A policy never hides.

### 3. The order of steps for one record

This is the one order, for read, update, delete, a lifecycle transition and a keyed declared
operation, in every port. It applies when `tenancy` or `api.rowCheck` is set. Each step names the
answer it gives when it stops the request.

| # | Step | Stops with |
|---|---|---|
| 1 | A write verb on a read-only or shared object | `405 method_not_allowed` |
| 2 | Resolve the actor through the application's resolver | |
| 3 | **Gate**: `policy(permission, actor, no row, no input)` | `401` with no actor, else `403` |
| 4 | Tenant, for an owned object: `tenantOf(actor)` | `401` with no actor, `403` with no tenant |
| 5 | Parse the key | `400 invalid_id` |
| 6 | Begin the transaction, where the store has one and the request writes | |
| 7 | **Read the row** with one statement keyed by `id AND every filter`, locked for a write where the store can | `404 not_found` |
| 8 | Validate the input; check each reference to an owned object | `400 validation`; a reference miss answers as a missing target does |
| 9 | **Row check**, when on: `policy(permission, actor, row, validated input)` | `403 forbidden` |
| 10 | State check, for a transition | `409` |
| 11 | Before hook, body, stamps | |
| 12 | **Write**, keyed again by `id AND every filter` in the statement itself; a read-back is keyed the same | `404` when no row was written |
| 13 | After hook, event, commit, respond | |

Steps 7 to 10 are ADR-0066 §6's order (row, then validation, then permission, then state). This
record puts the gate in front of it and applies it to every single-row route.

**Create** has no row. Steps 1 to 4, then validate the input and its references (step 8), stamp
the server-set fields including the owner, then the row check with no row and the validated input
(step 9), then insert.

**Read** stops after step 9 and responds.

The row the policy is given is the stored row as the port's generated entity type, before any
response shaping, so a column that is never sent to a client can still decide the answer. On an
update it is the row as it was before the change, and the change is the input. When an object
declares a read-only view beside its writable table (an extended object or write-through entity),
update, delete, transitions and keyed commands still lock the base table row as above, then read
the row through the object's read source in the same transaction and pass that row to the policy,
so a row rule sees one row shape — with the joined and derived fields — on every verb.

On a store with no interactive transaction (ADR-0067's `interactiveTransactions: false`), steps 7
and 12 are two statements with no lock between them. Filters are safe, because step 12 carries
them itself. A row check there can be one concurrent write out of date. This is stated in the
generated code's header.

### 4. The order of steps for a list

For a list, a search, an export, a report and a many-to-many traversal:

| # | Step | Stops with |
|---|---|---|
| 1–4 | As above, with the object's `list` permission | `401` / `403` |
| 5 | Parse filter, sort, page and search | `400` |
| 6 | Build one `WHERE`: every filter, then the caller's terms. A server term is never inside a caller's `or`. | |
| 7 | Rows and total come from that one `WHERE` | |
| 8 | Respond `200`, with an empty list when nothing is visible | |

**What a policy is given for a list: the permission, the actor, and no row. It is asked once, at
the gate, and never per row.** There is no row check on a list.

Narrowing a list is always a filter's job. Checking each row after the query would break paging
and totals, would make a list and a read disagree in a way no client can predict, and would run
application code once per row. A many-to-many traversal is a list of the target, so it has no row
check either; a source the caller cannot reach answers `200 []`, as an unknown source does today.

The consequence is deliberate and should be read plainly: with a row check and no filter, a caller
can see a row in a list and be refused when opening it. Where that is wrong for an application,
the row needs a filter.

### 5. How tenant scoping, row scope and row ownership fit

| | Kind | Declared by | Effect |
|---|---|---|---|
| Tenant scoping (ADR-0072) | Filter, mandatory | The `tenancy` setting and the declared reference | The owner term in every statement |
| Row scope (issue 757) | Filter, per entity | Vocabulary, to be decided there | Further terms through the same generated seam |
| Row ownership (this record) | Check | The application's policy | A yes or no on the one row the filters let through |

Each port gets one internal seam: a per-object list of `column = value taken from the actor`
terms, added to every statement beside the inheritance discriminator. ADR-0072 puts the first term
in it. Issue 757 adds declared ones. The policy runs after the seam, on step 7's row.

### 6. What changes in the policy's signature

| Port | Today | With `rowCheck: "on"` |
|---|---|---|
| TypeScript, Rust | `allows(permission, actor, row, input, tx)`; derived routes pass no row | No signature change. Derived routes make the second call. |
| Java, Kotlin, C#, Python | `PermissionRequest(permission, actor, key, input)` | `PermissionRequest` gains `row`. Derived routes make the second call. |

The flat route policy that takes only a permission and an actor is the gate, and stays as it is.
With the setting off, transitions and keyed declared operations keep the order they have today
(row, then one policy call). With it on they follow section 3, which adds the gate in front. That
closes a small leak: today a transition answers `404` or `403` to a caller with no permission at
all, depending on whether the id exists.

### 7. Correction to ADR-0066 Amendment 1

The sentence "The JVM, Python and C# shells ask the policy before reading the row while TypeScript
loads after" is replaced by: "Every port asks the policy before it reads the row on a derived
record route, and passes no row. Row ownership is decided by ADR-0073." The rule it justified, that
a derived permission point never passes a row, holds for the gate and is unchanged.

## Alternatives considered

**One call, after the row is read.** Move today's single call behind the read and give it the row.
The policy author writes one case. It is not chosen for three reasons. It changes the order of
answers for every application with `guard: "required"`, in every port, so the output and the
guarded sub-corpus both change. Any caller, signed in or not, could then tell an id that exists
(`401` or `403`) from one that does not (`404`). And a request that was always going to be refused
costs a database read.

**Rows checked one by one on a list.** Rejected for the reasons in section 4.

## Consequences

- A project that does not set `api.rowCheck` gets identical output and pays nothing.
- A project that sets it and whose policy ignores the row sees the same answers as before, and
  pays one more policy call and, in the ports that had none, one read before each update and
  delete.
- A policy must treat "no row" as the gate. A policy written for transitions that assumes the row
  is always present must handle the gate call before the setting is turned on. A wrong one refuses
  everything, which is seen at once.
- Java, Kotlin and Python gain a read before update and delete on a record route. Their order of
  answers then matches C#, Rust and TypeScript.
- Conformance: the `guarded/` sub-corpus gains scenarios, pinned with `rowCheck: "on"`, where one
  actor is allowed one row and refused another, and where a missing row, a filtered row and a
  refused row each give the answer in section 2.

## Release

`api.guard`, `@permission` and the policy interfaces are the experimental business-rules surface,
which may change in a MINOR. The setting and the TypeScript routes can go in **1.4.0**. The other
ports follow in the next MINOR, together with their tenant scoping, since both need the same read
before a write. Turning the row check on by default is a later MINOR decision.
