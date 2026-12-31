# C# server runtime

The C# runtime tier **is the generated EF Core stack itself** — there is no separate
`ObjectManager` engine to wire. `EntityGenerator` + `DbContextGenerator` emit
`<Entity>.g.cs` classes plus one `AppDbContext.g.cs` that ARE the persistence layer (EF
Core), and `RoutesGenerator` emits ASP.NET minimal-API routes that mount on your
`WebApplication`. Unlike the other ports, C# leaves **no repository seam** — the generated
code is what runs. Schema migrations are EF Core Migrations or the Node `meta migrate`
reference helper (ADR-0015); EF Core is pure data-access at runtime.

## Contents
- The generated persistence layer
- Query + persist with EF Core
- Return-type contract
- Serving the REST contract
- Guarding generated routes and declaring access rules
- Physical names below LINQ
- Enum members and guarded status writes

## The generated persistence layer

`dotnet meta gen` emits an entity POCO per `object.entity` / projection and a single
`AppDbContext` with a `DbSet<T>` per entity (naively pluralized) plus an `OnModelCreating`
that carries the mapping:

```csharp
// generated AppDbContext.g.cs
public class AppDbContext : DbContext
{
    public AppDbContext(DbContextOptions<AppDbContext> options) : base(options) { }

    public DbSet<Author> Authors { get; set; } = default!;

    protected override void OnModelCreating(ModelBuilder b)
    {
        // .HasConversion<string>() (enums), .OwnsOne(...).ToJson(...) / .OwnsMany(...).ToJson(...)
        // (jsonb object fields), .HasPrecision(p,s) (decimals), .ToView("v_...") (projections),
        // .HasDiscriminator(...).HasValue<Sub>(...) (TPH single-table).
    }
}
```

## Query + persist with EF Core

Register the generated context against your provider, then query/write with plain LINQ +
`SaveChangesAsync` — the generated entities and `AppDbContext` are ordinary EF Core:

```csharp
builder.Services.AddDbContext<AppDbContext>(o => o.UseNpgsql(connString));
// ...
var authors = await db.Authors.AsNoTracking()
    .Where(a => a.Name == "Ada").ToListAsync();

db.Authors.Add(new Author { Name = "Ada" });
await db.SaveChangesAsync();   // server-generated PK round-trips back onto the entity
```

## Return-type contract

The EF Core query path materializes **native in-process CLR types**, never wire strings
(ADR-0019), verified by the port's runtime-return-type test:

- `field.decimal` → `decimal` — exact, **lossless end-to-end**, no float round-tripping.
- `field.long` → `long`; other scalars to their native CLR types.
- a default `field.timestamp` (instant) → `DateTimeOffset` over a `timestamptz` column; a
  naive `@localTime:true` timestamp → `DateTime` — native temporals, not strings.
- an untyped `@dbColumnType:jsonb` open-JSON column → a `System.Text.Json.JsonDocument` (the
  parsed value, not raw text); a **typed** `field.object @storage:jsonb` (with `@objectRef`)
  materializes the generated value-object class via `OwnsOne`/`OwnsMany(...).ToJson(...)`.

Wire canonicalization (currency → integer minor units, temporals → ISO-8601, UUID →
canonical hex) happens only when a row leaves over HTTP — at the serialization boundary in
the generated routes — never inside the EF Core query path. Currency is integer minor units
on the wire and in storage (a native `long` in-process); the server never formats —
formatting is client-side in the universal (TS/Angular) web client.

## Serving the REST contract

`RoutesGenerator` emits `<Entity>Routes.g.cs` — full CRUD per writable entity
(`source.rdb @kind="table"`), read-only list/get for a projection/view, and a collection-GET
for a composite-/no-PK entity — on the
cross-port REST contract (five CRUD endpoints, `?filter[field][op]=`, `?sort=field:asc`,
`?limit`/`?offset`, `?withCount=1` envelope, 400/404 envelopes). Under `api.guard: "required"`
(the `dotnet meta init` default), list `ServiceGenerator` beside `RoutesGenerator` so the
generated extension is `Map<Entity>Routes<TActor>(this IEndpointRouteBuilder, Func<HttpContext, TActor?> actorOf, string prefix = "/api")`. A TPH `@discriminator`
base emits polymorphic `GET /<base>(+/{id})` plus a per-subtype CRUD set at
`/<base>/<discriminatorValue lowercased>` (create injects the discriminator, cross-subtype
get/update/delete → 404). Wire it after registering the context and policy:

The routes class lives in its entity's package namespace (`acme::blog` → `Acme.Blog`), so add a
`using` for it:

```csharp
using Acme.Blog;   // the entity's package namespace

builder.Services.AddSingleton<IBlogPolicy<string>, BlogPolicy>();
var app = builder.Build();
app.MapAuthorRoutes<string>(http => http.Request.Headers["x-user"].FirstOrDefault(), "/api");   // prefix defaults to "/api"
app.Run();
```

Filter operators (`eq` `ne` `gt` `gte` `lt` `lte` `in` `like` `isNull`) ship via the
per-entity `<Entity>FilterAllowlist` (from `FilterAllowlistGenerator`); the generated list
handler calls the `ListQueryParser` / `EfCoreFilterDispatch` runtime helpers in the
`MetaObjects.AspNetCore` package, so your ASP.NET host references that package. After
`dotnet meta eject routes` it calls your own copies in `codegen/runtime/` (namespace
`Codegen.Runtime`) instead: compile that folder into the app and the reference goes away. The same
universal TS/Angular web client consumes those routes unchanged — the wire format matches
the Java, Kotlin, and Python backends byte-for-byte.

### Guarding generated routes and declaring access rules

`dotnet meta init` writes `"api": { "guard": "required" }` in `.metaobjects/config.json`,
so generated CRUD routes ask `I<Stem>Policy<TActor>` on every verb (`401 unauthenticated`
with no actor, `403 forbidden` when refused) and require `actorOf` at mount time as shown
above. In an older project without `api.guard: "required"`, guard the mount with ASP.NET
Core authorization — no edit to the generated file is needed:

```csharp
app.MapGroup("").RequireAuthorization().MapAuthorRoutes("/api");
```

**For any rule beyond "is the caller signed in", declare it.** A named action or read is an
`operation.command` or `operation.query` under an `api.operational` with `@permission`, served
by `service` and `service-routes` (`I<Stem>Bodies<TActor>`, `I<Stem>Policy<TActor>`,
`Map<Stem>ServiceRoutes<TActor>(actorOf, prefix)`). The generated shell validates the input,
asks your policy for `@permission` (answering 403 on refusal), and then runs your body. Never
type a permission check into a handler.

**For owner-scoped rows**, omit stock CRUD for that entity (do not wire it, or exclude it in
`RoutesGenerator`) and declare an owner-scoped `operation.query` or `operation.command` with
`@permission`. Its route, input validation and permission point are generated, and the body
reads `ctx.Actor` to filter or enforce ownership. A non-API response (an HTML page, SSE) may
be hand-written, and asks the same policy.

## Physical names below LINQ

Inside LINQ keep the property (`db.Authors.Where(a => a.Name == …)`): it is type-checked
against the model, and a string constant there trades a compile error for a runtime one.
Where LINQ does not reach — raw SQL, a migration script, a log line — take the physical
name from the generated `<Entity>Names.g.cs`. `names` is opt-in — list it in
`codegen/Generators.cs` — and once listed the generated entity and `AppDbContext` already read
it, so it cannot disagree with the
mapping: `AuthorNames.SourcePrimaryTable` is the table (the member is named for the
source's `@kind`, so a view reads `SourceReplicaView` / `SourcePrimaryView` and a stored
procedure `SourcePrimaryProc`), `AuthorNames.<Field>Column` the column,
`AuthorNames.ColumnsByField` the whole map. `AuthorNames.Name` is the OBJECT's name —
`Author`, not `authors` — so it is the one member that compiles while meaning something
else than it did before 0.25.0. Never a literal — and never
`nameof(Author.Name)`, which is the CLR property, not the column.

## Enum members and guarded status writes

An enum declared on a field is nested in the entity (`Order.OrderStatus`); a shared one is a
top-level type in `Enums.g.cs`. No generated C# service enforces a lifecycle yet, so a status
change is an `ExecuteUpdateAsync` whose `Where` names the state it moves from:

```csharp
var moved = await db.Orders
    .Where(o => o.Id == id && o.Status == Order.OrderStatus.PENDING)
    .ExecuteUpdateAsync(s => s.SetProperty(o => o.Status, Order.OrderStatus.PAID));
if (moved == 0) { /* it was not PENDING: refuse or skip, never ignore */ }
```

Loading the entity, setting `Status` and calling `SaveChangesAsync` updates by key alone, so it
is not a guard.
