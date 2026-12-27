// ApiContractCorpusPaths — locate the api-contract-conformance corpus directory
// relative to the test assembly. Mirrors the Java runner's findCorpusRoot()
// walk so the fixture path resolves identically across ports.

using MetaObjects.Config;
using MetaObjects.Meta;

namespace MetaObjects.IntegrationTests.Api;

internal static class ApiContractCorpusPaths
{
    // Test assemblies run from bin/Debug/net8.0; the corpus lives 6 levels up
    // at the repo root. AppContext.BaseDirectory points at the bin dir.
    public static readonly string Repo = Path.GetFullPath(
        Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", ".."));

    public static readonly string Corpus = Path.Combine(Repo, "fixtures", "api-contract-conformance");
    public static readonly string ScenariosDir = Path.Combine(Corpus, "scenarios");
    public static readonly string SeedFile = Path.Combine(Corpus, "seed.json");

    /// <summary>
    /// ADR-0058 — the corpus's committed physical-naming rules, read with the C# config
    /// reader (not hardcoded): <c>fixtures/api-contract-conformance/.metaobjects/config.json</c>
    /// pins <c>{"naming":{"columns":"literal"}}</c>, matching every generated-server lane's
    /// committed expectations. Every lane that generates from this corpus's meta.json files
    /// reads this instead of passing a strategy value.
    /// </summary>
    public static readonly PhysicalNaming Naming = NeutralConfig.Read(Corpus)?.Naming ?? PhysicalNaming.Default;

    /// <summary>
    /// ADR-0019 Amendment 2 — the corpus's pinned wire setting, read from the same file as
    /// <see cref="Naming"/>: the corpus pins the cross-port form
    /// (<c>{"wire":{"decimals":"string","nullMembers":"omit"}}</c>); a project's default is native.
    /// </summary>
    public static readonly WireFormat Wire = NeutralConfig.Read(Corpus)?.Wire ?? WireFormat.Default;

    // The corpus Author model — fed to the C# generators in the SP-F generated-server
    // lane (GeneratedAuthorServerFactory) to produce + host the real routes/AppDbContext.
    public static readonly string MetaJson = Path.Combine(Corpus, "meta.json");

    // FR-018 M:N traversal corpus — a separate entity model (Post/Tag/PostTag +
    // Person/Follow/Friendship, plus the FW-8 Account TPH hierarchy + its four M:N
    // junctions) with its own seed + scenarios under m2m/.
    public static readonly string M2mDir = Path.Combine(Corpus, "m2m");
    public static readonly string M2mScenariosDir = Path.Combine(M2mDir, "scenarios");
    public static readonly string M2mSeedFile = Path.Combine(M2mDir, "seed.json");
    public static readonly string M2mMetaJson = Path.Combine(M2mDir, "meta.json");

    // FR-017 TPH polymorphic-CRUD corpus — a discriminator base (Auth) + concrete
    // subtypes (Bridge/Coupon/Permit) sharing one `auths` table, under tph/.
    public static readonly string TphDir = Path.Combine(Corpus, "tph");
    public static readonly string TphScenariosDir = Path.Combine(TphDir, "scenarios");
    public static readonly string TphSeedFile = Path.Combine(TphDir, "seed.json");
    public static readonly string TphMetaJson = Path.Combine(TphDir, "meta.json");

    // #98 jsonb open-bag corpus — a single Document entity with one
    // `field.string @dbColumnType:jsonb` open-JSON column, under jsonb/. The
    // contract: a posted JSON OBJECT round-trips as an OBJECT (not a stringified
    // `"{\"k\":\"v\"}"`).
    public static readonly string JsonbDir = Path.Combine(Corpus, "jsonb");
    public static readonly string JsonbScenariosDir = Path.Combine(JsonbDir, "scenarios");
    public static readonly string JsonbSeedFile = Path.Combine(JsonbDir, "seed.json");
    public static readonly string JsonbMetaJson = Path.Combine(JsonbDir, "meta.json");

    // F22 view-only projection subcorpus — a writable Invoice table plus an
    // InvoiceSummary object.projection whose only source is a read-only view. Reads
    // are served; every write verb answers the cross-port 405 envelope.
    public static readonly string ProjectionDir = Path.Combine(Corpus, "projection");
    public static readonly string ProjectionScenariosDir = Path.Combine(ProjectionDir, "scenarios");
    public static readonly string ProjectionSeedFile = Path.Combine(ProjectionDir, "seed.json");
    public static readonly string ProjectionMetaJson = Path.Combine(ProjectionDir, "meta.json");

    // ADR-0074 @appendOnly subcorpus (generated lane only, every port).
    public static readonly string AppendOnlyDir = Path.Combine(Corpus, "append-only");
    public static readonly string AppendOnlyScenariosDir = Path.Combine(AppendOnlyDir, "scenarios");
    public static readonly string AppendOnlySeedFile = Path.Combine(AppendOnlyDir, "seed.json");
    public static readonly string AppendOnlyMetaJson = Path.Combine(AppendOnlyDir, "meta.json");

    // Declared-operations subcorpus (ADR-0066 §1) — one entity (Note) and six declared commands
    // and queries in api.operational "Notes", served by the generated `service-routes` over the
    // generated `service`, with the bodies, actor and policy the subcorpus README specifies. No
    // database: the bodies keep the seeded notes in memory.
    public static readonly string OperationsDir = Path.Combine(Corpus, "operations");
    public static readonly string OperationsScenariosDir = Path.Combine(OperationsDir, "scenarios");
    public static readonly string OperationsSeedFile = Path.Combine(OperationsDir, "seed.json");
    public static readonly string OperationsMetaJson = Path.Combine(OperationsDir, "meta.json");

    // FR-044 report subcorpus — a writable Invoice table plus four object.report nodes,
    // three served (each declares a view) and one sourceless. The list GET is served; POST
    // answers the cross-port 405 envelope; no /{id} address is mounted. The schema is the
    // committed TypeScript-produced artifact (ADR-0015): this port executes it and writes
    // no view SQL of its own.
    public static readonly string ReportDir = Path.Combine(Corpus, "report");
    public static readonly string ReportScenariosDir = Path.Combine(ReportDir, "scenarios");
    public static readonly string ReportSeedFile = Path.Combine(ReportDir, "seed.json");
    public static readonly string ReportMetaJson = Path.Combine(ReportDir, "meta.json");
    public static readonly string ReportSchemaSql = Path.Combine(ReportDir, "schema.postgres.sql");
    public static readonly string ReportSchemaSqliteSql = Path.Combine(ReportDir, "schema.sqlite.sql");
    public static readonly string ReportSchemaMysqlSql = Path.Combine(ReportDir, "schema.mysql.sql");

    // ADR-0019 Amendment 1 decimal subcorpus — a writable Entry (a decimal(28,10) amount) plus a
    // served EntryTotals report over it. Generated lane only; `engines:` is exact per scenario.
    public static readonly string DecimalDir = Path.Combine(Corpus, "decimal");
    public static readonly string DecimalScenariosDir = Path.Combine(DecimalDir, "scenarios");
    public static readonly string DecimalSeedFile = Path.Combine(DecimalDir, "seed.json");
    public static readonly string DecimalMetaJson = Path.Combine(DecimalDir, "meta.json");
    public static readonly string DecimalSchemaSql = Path.Combine(DecimalDir, "schema.postgres.sql");
    public static readonly string DecimalSchemaSqliteSql = Path.Combine(DecimalDir, "schema.sqlite.sql");
    public static readonly string DecimalSchemaMysqlSql = Path.Combine(DecimalDir, "schema.mysql.sql");

    // field.duration subcorpus — one writable Timer with a nullable duration, under duration/.
    public static readonly string DurationDir = Path.Combine(Corpus, "duration");
    public static readonly string DurationScenariosDir = Path.Combine(DurationDir, "scenarios");
    public static readonly string DurationSeedFile = Path.Combine(DurationDir, "seed.json");
    public static readonly string DurationMetaJson = Path.Combine(DurationDir, "meta.json");
    public static readonly string DurationSchemaSql = Path.Combine(DurationDir, "schema.postgres.sql");
    public static readonly string DurationSchemaSqliteSql = Path.Combine(DurationDir, "schema.sqlite.sql");
    public static readonly string DurationSchemaMysqlSql = Path.Combine(DurationDir, "schema.mysql.sql");

    // #214 write-through read-your-writes subcorpus.
    // One table, two objects: Order, and OrderListing, which extends it and adds only a view.
    public static readonly string ExtendedDir = Path.Combine(Corpus, "extended");
    public static readonly string ExtendedScenariosDir = Path.Combine(ExtendedDir, "scenarios");
    public static readonly string ExtendedSeedFile = Path.Combine(ExtendedDir, "seed.json");
    public static readonly string ExtendedMetaJson = Path.Combine(ExtendedDir, "meta.json");
    public static readonly string ExtendedSchemaSql = Path.Combine(ExtendedDir, "schema.postgres.sql");

    // ADR-0075 view groups & view validators on create/update routes subcorpus.
    public static readonly string GroupsDir = Path.Combine(Corpus, "groups");
    public static readonly string GroupsScenariosDir = Path.Combine(GroupsDir, "scenarios");
    public static readonly string GroupsSeedFile = Path.Combine(GroupsDir, "seed.json");
    public static readonly string GroupsMetaJson = Path.Combine(GroupsDir, "meta.json");
    public static readonly string GroupsSchemaSql = Path.Combine(GroupsDir, "schema.postgres.sql");

    public static readonly string WriteThroughDir = Path.Combine(Corpus, "write-through");
    public static readonly string WriteThroughScenariosDir = Path.Combine(WriteThroughDir, "scenarios");
    public static readonly string WriteThroughSeedFile = Path.Combine(WriteThroughDir, "seed.json");
    public static readonly string WriteThroughMetaJson = Path.Combine(WriteThroughDir, "meta.json");

    // #484 secret-fields subcorpus (credentials and @formExclude fields), generated lane only.
    public static readonly string SecretFieldsDir = Path.Combine(Corpus, "secret-fields");
    public static readonly string SecretFieldsScenariosDir = Path.Combine(SecretFieldsDir, "scenarios");
    public static readonly string SecretFieldsSeedFile = Path.Combine(SecretFieldsDir, "seed.json");
    public static readonly string SecretFieldsMetaJson = Path.Combine(SecretFieldsDir, "meta.json");
    public static readonly string SecretFieldsTphDir = Path.Combine(SecretFieldsDir, "tph");
    public static readonly string SecretFieldsTphScenariosDir = Path.Combine(SecretFieldsTphDir, "scenarios");
    public static readonly string SecretFieldsTphMetaJson = Path.Combine(SecretFieldsTphDir, "meta.json");

    // api-settings subcorpus (api.pagination + api.unknownFields from its own config), generated lane only.
    public static readonly string ApiSettingsDir = Path.Combine(Corpus, "api-settings");
    public static readonly string ApiSettingsScenariosDir = Path.Combine(ApiSettingsDir, "scenarios");
    public static readonly string ApiSettingsSeedFile = Path.Combine(ApiSettingsDir, "seed.json");
    public static readonly string ApiSettingsMetaJson = Path.Combine(ApiSettingsDir, "meta.json");

    // declared-sort subcorpus: the root model and seed, served with RoutesSort.Declared.
    public static readonly string DeclaredSortScenariosDir = Path.Combine(Corpus, "declared-sort", "scenarios");

    // request-key-filters subcorpus: unmarked single-field PK and to-many back-references accept eq/in only.
    public static readonly string RequestKeyFiltersDir = Path.Combine(Corpus, "request-key-filters");
    public static readonly string RequestKeyFiltersScenariosDir = Path.Combine(RequestKeyFiltersDir, "scenarios");
    public static readonly string RequestKeyFiltersSeedFile = Path.Combine(RequestKeyFiltersDir, "seed.json");
    public static readonly string RequestKeyFiltersMetaJson = Path.Combine(RequestKeyFiltersDir, "meta.json");

    // enum-default subcorpus (a defaulted enum on create), generated lane only.
    public static readonly string EnumDefaultDir = Path.Combine(Corpus, "enum-default");
    public static readonly string EnumDefaultScenariosDir = Path.Combine(EnumDefaultDir, "scenarios");
    public static readonly string EnumDefaultSeedFile = Path.Combine(EnumDefaultDir, "seed.json");
    public static readonly string EnumDefaultMetaJson = Path.Combine(EnumDefaultDir, "meta.json");

    // key-types subcorpus (uuid, natural string and int primary keys), generated lane only.
    public static readonly string KeyTypesDir = Path.Combine(Corpus, "key-types");
    public static readonly string KeyTypesScenariosDir = Path.Combine(KeyTypesDir, "scenarios");
    public static readonly string KeyTypesSeedFile = Path.Combine(KeyTypesDir, "seed.json");
    public static readonly string KeyTypesMetaJson = Path.Combine(KeyTypesDir, "meta.json");

    // list-query subcorpus (the REST standard's list handling over a 60-row Part seed), generated lane only.
    public static readonly string ListQueryDir = Path.Combine(Corpus, "list-query");
    public static readonly string ListQueryScenariosDir = Path.Combine(ListQueryDir, "scenarios");
    public static readonly string ListQuerySeedFile = Path.Combine(ListQueryDir, "seed.json");
    public static readonly string ListQueryMetaJson = Path.Combine(ListQueryDir, "meta.json");

    // guarded subcorpus (derived CRUD permission points and 401/403 under api.guard: required, ADR-0066 Amendment 1).
    public static readonly string GuardedDir = Path.Combine(Corpus, "guarded");
    public static readonly string GuardedScenariosDir = Path.Combine(GuardedDir, "scenarios");
    public static readonly string GuardedSeedFile = Path.Combine(GuardedDir, "seed.json");
    public static readonly string GuardedMetaJson = Path.Combine(GuardedDir, "meta.json");
}
