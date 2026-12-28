// The reference facet (spec/metamodel-definitions.md): the spec reader carries `ref` on an
// attr entry, the loader's generic resolver enforces it, the symbol table resolves
// `System.child` and `pkg::System.child`, the lookup is kind-typed, and the registry manifest
// writes the facet only when an attr has one.
//
// No shipped definition file uses the facet yet, so these tests compose a test provider with a
// small system vocabulary of their own: the types are registered in code, and the reference
// attributes come from a provider definition read by the spec reader. Mirrors the TS
// test/reference-facet.test.ts case for case.

using System.Text.Json;
using MetaObjects;
using MetaObjects.Loader;
using MetaObjects.Meta;
using MetaObjects.Registry.Spec;
using MetaObjects.Validation;
using Xunit;

namespace MetaObjects.Conformance.Tests;

public sealed class ReferenceFacetTests
{
    private sealed class SystemTestNode(TypeId typeId, string name) : MetaData(typeId, name);

    private const string ProviderId = "test-reference-facet";

    /// <summary>The reference attributes, as a provider definition: an `extends` entry per type.</summary>
    private const string Definition = """
        {
          "provider": "test-reference-facet",
          "extends": [
            { "type": "app", "subType": "service", "children": [
              { "type": "attr", "subType": "string", "name": "runsAs", "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": "role", "sameSystem": true, "wrongSystemCode": "ERR_RUNSAS_OTHER_SYSTEM" } },
              { "type": "attr", "subType": "string", "name": "calls", "isArray": true, "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": "app" } },
              { "type": "attr", "subType": "string", "name": "reads", "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": "resource", "fieldPath": true } },
              { "type": "attr", "subType": "string", "name": "uses", "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": ["role", "resource"] } }
            ] },
            { "type": "grant", "subType": "rdb", "children": [
              { "type": "attr", "subType": "string", "name": "resource", "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": "resource", "targetSubTypes": ["rdb"], "sameSystem": true,
                         "wrongSystemCode": "ERR_GRANT_CROSSES_SYSTEM" } }
            ] },
            { "type": "deployment", "subType": "test", "children": [
              { "type": "attr", "subType": "string", "name": "app", "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": "app" } },
              { "type": "attr", "subType": "string", "name": "anyRole", "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": "role", "errorCode": "ERR_TEST_ROLE" } },
              { "type": "attr", "subType": "string", "name": "pinnedRole", "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": "role", "sameSystem": true, "wrongSystemCode": "ERR_TEST_OUTSIDE" } },
              { "type": "attr", "subType": "string", "name": "via", "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": "role" } },
              { "type": "attr", "subType": "string", "name": "holder", "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": ["system", "app"], "targetSubTypes": ["software", "service"] } }
            ] }
          ]
        }
        """;

    private sealed class TestProvider : IMetaDataTypeProvider
    {
        public string Id => ProviderId;
        public IReadOnlyList<string> Dependencies => ["metaobjects-core-types"];

        public void RegisterTypes(TypeRegistry registry)
        {
            Type("system", "software");
            Type("app", "service");
            Type("role", "service");
            Type("grant", "rdb");
            Type("resource", "rdb");
            Type("resource", "queue");
            Type("deployment", "test");
            // The children go on as extensions: the strict pass rebuilds a type the shipped
            // definitions declare from those definitions, and an extension survives it.
            registry.Extend("system", "software", childRules: new[] { "app", "role", "resource" }.Select(Any).ToList());
            registry.Extend("role", "service", childRules: new[] { "grant", "resource" }.Select(Any).ToList());
            registry.Extend(TYPE_METADATA, "root", childRules:
                new[] { "system", "deployment", "app", "resource" }.Select(Any).ToList());
            registry.ApplyProviderExtends(SpecMetamodelReader.FromJson(Definition), ProviderId);

            // The systems pack registers some of these names itself (a shared-model build
            // composes this provider on top of the default bundle), so skip a registered one.
            void Type(string type, string subType)
            {
                if (registry.Find(type, subType) is not null) return;
                registry.Register(new TypeDefinition(
                    typeId: new TypeId(type, subType),
                    description: $"A test {type}.",
                    childRules: [new ChildRule(TYPE_ATTR, CHILD_RULE_WILDCARD, CHILD_RULE_WILDCARD)],
                    factory: (typeId, name) => new SystemTestNode(typeId, name),
                    attributes: []));
            }
        }

        private static ChildRule Any(string type) => new(type, CHILD_RULE_WILDCARD, CHILD_RULE_WILDCARD);
    }

    /// <summary>
    /// Only `permit.rdb`, on top of the shipped systems vocabulary: a shared-model build composes
    /// its provider over the default bundle, which already registers the system types (and the
    /// shipped `grant.rdb`, whose code is built in; this one carries a provider's own code).
    /// </summary>
    private const string GrantDefinition = """
        {
          "provider": "test-reference-facet-grant",
          "extends": [
            { "type": "permit", "subType": "rdb", "children": [
              { "type": "attr", "subType": "string", "name": "resource", "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": "resource", "targetSubTypes": ["rdb"], "sameSystem": true,
                         "wrongSystemCode": "ERR_TEST_PERMIT_CROSSES_SYSTEM" } }
            ] }
          ]
        }
        """;

    private sealed class GrantProvider : IMetaDataTypeProvider
    {
        public string Id => "test-reference-facet-grant";
        public IReadOnlyList<string> Dependencies => ["metaobjects-core-types", MetaObjects.Core.Systems.SystemsMetaDataProvider.ProviderId];

        public void RegisterTypes(TypeRegistry registry)
        {
            registry.Register(new TypeDefinition(
                typeId: new TypeId("permit", "rdb"),
                description: "A test permit.",
                childRules: [new ChildRule(TYPE_ATTR, CHILD_RULE_WILDCARD, CHILD_RULE_WILDCARD)],
                factory: (typeId, name) => new SystemTestNode(typeId, name),
                attributes: []));
            registry.Extend("role", "service", childRules: [new ChildRule("permit", CHILD_RULE_WILDCARD, CHILD_RULE_WILDCARD)]);
            registry.ApplyProviderExtends(SpecMetamodelReader.FromJson(GrantDefinition), "test-reference-facet-grant");
        }
    }

    private static TypeRegistry Registry() =>
        Provider.ComposeRegistry([.. BaseProviders, new TestProvider()]);

    /// <summary>Core without the systems provider, whose type names the test vocabulary reuses.</summary>
    private static readonly IReadOnlyList<IMetaDataTypeProvider> BaseProviders =
        CoreTypes.LibraryProviders.Where(p => p.Id != MetaObjects.Core.Systems.SystemsMetaDataProvider.ProviderId).ToList();

    private static LoadResult Load(string text, MetaDataFormat format = MetaDataFormat.Yaml) =>
        new MetaDataLoader(Registry(), strict: true)
            .Load([new InMemoryStringSource(text, id: format == MetaDataFormat.Yaml ? "systems.yaml" : "systems.json", format)]);

    private static List<string> Codes(LoadResult r) => r.Errors.Select(e => e.CodeName).ToList();

    private static void Clean(LoadResult r) => Assert.Empty(r.Errors.Select(e => $"{e.CodeName}: {e.Message}"));

    /// <summary>Two systems in package `acme`: Parcels (an app and a role both named `api`) and Ledger.</summary>
    private static string Model(string parcelsExtra = "", string outside = "") => $"""
        metadata.root:
          package: acme
          children:
            - system.software:
                name: Parcels
                children:
                  - resource.rdb: {"{"} name: db {"}"}
                  - resource.queue: {"{"} name: jobs {"}"}
                  - role.service:
                      name: api
                      children:
                        - grant.rdb: {"{"} name: g1, resource: db {"}"}
                  - app.service:
                      name: api
                      runsAs: api
        {parcelsExtra}
            - system.software:
                name: Ledger
                children:
                  - resource.rdb: {"{"} name: books {"}"}
                  - role.service: {"{"} name: clerk {"}"}
                  - app.service: {"{"} name: web, runsAs: clerk {"}"}
        {outside}
        """;

    /// <summary>A node by its path from the root; a step is `name` or `type:name`.</summary>
    private static MetaData At(MetaData root, params string[] steps) =>
        steps.Aggregate(root, (n, step) =>
        {
            int colon = step.IndexOf(':');
            string? type = colon < 0 ? null : step[..colon];
            string name = colon < 0 ? step : step[(colon + 1)..];
            return n.OwnChildren().First(c => c.Name == name && (type is null || c.Type == type));
        });

    /// <summary>The node the loader bound <paramref name="attr"/> on <paramref name="node"/> to (the first, for a list).</summary>
    private static MetaData? BoundTo(MetaData node, string attr) =>
        node.ResolvedTargetOf(attr) ?? node.ResolvedTargetsOf(attr)?[0];

    // ------------------------------------------------------------------
    // The spec reader
    // ------------------------------------------------------------------

    [Fact]
    public void The_reader_lowers_ref_onto_the_attribute_schema()
    {
        var schema = Registry().FindAttrSchema("grant", "rdb", "resource");
        Assert.NotNull(schema?.Ref);
        Assert.Equal(["resource"], schema!.Ref!.TargetTypes);
        Assert.Equal(["rdb"], schema.Ref.TargetSubTypes!);
        Assert.True(schema.Ref.SameSystem);
        Assert.False(schema.Ref.FieldPath);
        Assert.Null(schema.Ref.ErrorCode);
        Assert.Equal("ERR_GRANT_CROSSES_SYSTEM", schema.Ref.WrongSystemCode);
    }

    private static string WithRef(string reference, string subType = "string") => $$"""
        { "provider": "bad", "types": [ { "type": "widget", "subType": "x", "description": "x", "children": [
          { "type": "attr", "subType": "{{subType}}", "name": "to", "min": 0, "max": 1, "description": "x", "ref": {{reference}} }
        ] } ] }
        """;

    [Theory]
    [InlineData("""{ "targetType": "role" }""", "int", "only a string attr")]
    [InlineData("""{ "targetType": "*" }""", "string", "targetType")]
    [InlineData("""{ "targetType": "role", "targetSubTypes": [] }""", "string", "targetSubTypes")]
    [InlineData("""{ "targetType": "role", "targetSubTypes": ["*"] }""", "string", "targetSubTypes")]
    [InlineData("""{ "targetType": "role", "targetSubTypes": ["a", "a"] }""", "string", "targetSubTypes")]
    [InlineData("""{ "targetType": "role", "sameSystem": true }""", "string", "wrongSystemCode")]
    [InlineData("""{ "targetType": "role", "wrongSystemCode": "ERR_X" }""", "string", "wrongSystemCode")]
    [InlineData("""{ "targetType": "role", "fieldPath": true, "sameSystem": true, "wrongSystemCode": "ERR_X" }""", "string", "fieldPath and sameSystem")]
    [InlineData("""{ "targetType": "role", "errorCode": "bad" }""", "string", "loader code")]
    [InlineData("""{ "targetType": "role", "targetSubType": "rdb" }""", "string", "unknown key \"targetSubType\"")]
    [InlineData("""{ "targetType": "role", "fieldPath": "yes" }""", "string", "fieldPath must be a boolean")]
    [InlineData("""[ "role" ]""", "string", "ref must be an object")]
    public void The_reader_refuses_a_facet_the_format_does_not_allow(string reference, string subType, string why)
    {
        var ex = Assert.Throws<InvalidOperationException>(() => SpecMetamodelReader.FromJson(WithRef(reference, subType)));
        Assert.Contains(why, ex.Message);
        Assert.Contains("attr \"to\" on \"widget.x\"", ex.Message);
    }

    [Fact]
    public void The_reader_lowers_a_targetType_list_as_written()
    {
        var uses = Registry().FindAttrSchema("app", "service", "uses");
        Assert.Equal(["role", "resource"], uses!.Ref!.TargetTypes);
    }

    [Theory]
    [InlineData("""[]""")]
    [InlineData("""["role"]""")]
    [InlineData("""["role", "role"]""")]
    [InlineData("""["role", "*"]""")]
    [InlineData("""["role", 7]""")]
    public void The_reader_refuses_a_short_repeated_or_wildcard_targetType_list(string list)
    {
        var ex = Assert.Throws<InvalidOperationException>(
            () => SpecMetamodelReader.FromJson(WithRef($$"""{ "targetType": {{list}} }""")));
        Assert.Contains("targetType", ex.Message);
    }

    [Fact]
    public void The_reader_refuses_a_facet_on_a_structural_child()
    {
        const string json = """
            { "provider": "bad", "types": [ { "type": "widget", "subType": "x", "description": "x", "children": [
              { "type": "role", "subType": "*", "name": "*", "min": 0, "max": null, "ref": { "targetType": "role" } }
            ] } ] }
            """;
        var ex = Assert.Throws<InvalidOperationException>(() => SpecMetamodelReader.FromJson(json));
        Assert.Contains("only an attr may be a reference", ex.Message);
    }

    [Fact]
    public void The_reader_carries_a_facet_on_a_types_entry_attr()
    {
        var reader = SpecMetamodelReader.FromJson(WithRef("""{ "targetType": "role", "targetSubTypes": ["b", "a"] }"""));
        var facet = reader.AttrDoc("widget", "x", "to")?.Ref;
        Assert.NotNull(facet);
        Assert.Equal(["b", "a"], facet!.TargetSubTypes!);
    }

    // The attributes that carry a facet in the shipped definitions: core's four older
    // references (spec/metamodel-definitions.md, "Existing references keep their codes"),
    // each naming its existing code, and the systems vocabulary's (ADR-0070), each
    // written on every subtype that inherits it. Checked on the bundled registry below.
    private static readonly string[] SystemsFacets =
    [
        "app.base @runsAs role/service False  sameSystem ERR_RUNSAS_OTHER_SYSTEM",
        "app.client @runsAs role/service False  sameSystem ERR_RUNSAS_OTHER_SYSTEM",
        "app.job @runsAs role/service False  sameSystem ERR_RUNSAS_OTHER_SYSTEM",
        "app.job @extracts object/entity|projection False ",
        "app.job @onEvents operation/event False ",
        "app.job @onFiles resource/objectStore False  sameSystem ERR_TRIGGER_OTHER_SYSTEM",
        "app.job @onMessages resource/queue False  sameSystem ERR_TRIGGER_OTHER_SYSTEM",
        "app.job @provides api False ",
        "app.service @provides api False ",
        "app.service @runsAs role/service False  sameSystem ERR_RUNSAS_OTHER_SYSTEM",
        "grant.api @api api False ",
        "credential.base @issuerSystem system False ",
        "credential.base @issuerOrganization organization False ",
        "credential.secret @issuerSystem system False ",
        "credential.secret @issuerOrganization organization False ",
        "grant.api @credential credential False  sameSystem ERR_CREDENTIAL_OTHER_SYSTEM",
        "grant.api @operations operation False ERR_GRANT_OPERATION_UNKNOWN within api",
        "role.base @credential credential False  sameSystem ERR_CREDENTIAL_OTHER_SYSTEM",
        "role.group @credential credential False  sameSystem ERR_CREDENTIAL_OTHER_SYSTEM",
        "role.service @credential credential False  sameSystem ERR_CREDENTIAL_OTHER_SYSTEM",
        "role.token @credential credential False  sameSystem ERR_CREDENTIAL_OTHER_SYSTEM",
        "role.user @credential credential False  sameSystem ERR_CREDENTIAL_OTHER_SYSTEM",
        "grant.rdb @credential credential False  sameSystem ERR_CREDENTIAL_OTHER_SYSTEM",
        "grant.rdb @resource resource/rdb False  sameSystem ERR_GRANT_CROSSES_SYSTEM",
        "grant.keyValue @credential credential False  sameSystem ERR_CREDENTIAL_OTHER_SYSTEM",
        "grant.keyValue @resource resource/keyValue False  sameSystem ERR_GRANT_CROSSES_SYSTEM",
        "grant.objectStore @credential credential False  sameSystem ERR_CREDENTIAL_OTHER_SYSTEM",
        "grant.objectStore @resource resource/objectStore False  sameSystem ERR_GRANT_CROSSES_SYSTEM",
        "grant.volume @resource resource/volume False  sameSystem ERR_GRANT_CROSSES_SYSTEM",
        "grant.document @credential credential False  sameSystem ERR_CREDENTIAL_OTHER_SYSTEM",
        "grant.document @resource resource/document False  sameSystem ERR_GRANT_CROSSES_SYSTEM",
        "grant.search @credential credential False  sameSystem ERR_CREDENTIAL_OTHER_SYSTEM",
        "grant.search @resource resource/search False  sameSystem ERR_GRANT_CROSSES_SYSTEM",
        "grant.queue @credential credential False  sameSystem ERR_CREDENTIAL_OTHER_SYSTEM",
        "grant.queue @resource resource/queue False  sameSystem ERR_GRANT_CROSSES_SYSTEM",
        "grant.stream @credential credential False  sameSystem ERR_CREDENTIAL_OTHER_SYSTEM",
        "grant.stream @resource resource/stream False  sameSystem ERR_GRANT_CROSSES_SYSTEM",
        "role.base @memberOf role/group False ",
        "role.group @memberOf role/group False ",
        "role.service @holds role/token False ",
        "role.service @memberOf role/group False ",
        "role.token @heldBy organization|system False ",
        "role.token @memberOf role/group False ",
        "role.user @memberOf role/group False ",
        "resource.objectStore @carries api/batch False ",
        "resource.queue @carries api/eventing False ",
        "resource.stream @carries api/eventing False ",
        "source.document @resource resource/document False ",
        "source.rdb @resource resource/rdb False ",
        "source.search @resource resource/search False ",
        "system.base @owner organization False ",
        "system.software @owner organization False ",
    ];

    private static readonly string[] CoreFacets =
    [
        "field.map @objectRef object False ERR_UNRESOLVED_OBJECT_REF",
        "field.object @objectRef object False ERR_UNRESOLVED_OBJECT_REF",
        "identity.reference @references object True ERR_INVALID_REFERENCE",
        "relationship.aggregation @objectRef object False ERR_INVALID_RELATIONSHIP",
        "relationship.association @objectRef object False ERR_INVALID_RELATIONSHIP",
        "relationship.base @objectRef object False ERR_INVALID_RELATIONSHIP",
        "relationship.composition @objectRef object False ERR_INVALID_RELATIONSHIP",
    ];

    [Fact]
    public void The_core_definitions_declare_exactly_the_four_core_references()
    {
        var registry = Provider.ComposeRegistry(CoreTypes.LibraryProviders);
        var found = new List<string>();
        foreach (var id in registry.AllTypes())
        {
            foreach (var a in registry.AttrsOf(id.Type, id.SubType))
            {
                if (a.Ref is not { } f) continue;
                if (id.Type is "app" or "role" or "system" or "grant" or "source" or "resource" or "credential")
                {
                    // The systems vocabulary: the grants and @runsAs stay inside their system,
                    // each with its own wrong-system code; the other references do not.
                    found.Add($"{id.Type}.{id.SubType} @{a.Name} {string.Join("|", f.TargetTypes)}"
                        + $"{(f.TargetSubTypes is { } ts ? "/" + string.Join("|", ts) : "")} {f.FieldPath} {f.ErrorCode}"
                        + $"{(f.SameSystem ? " sameSystem " + f.WrongSystemCode : "")}"
                        + $"{(f.Within is { } w ? " within " + w : "")}");
                    continue;
                }
                Assert.Null(f.TargetSubTypes);
                Assert.False(f.SameSystem);
                found.Add($"{id.Type}.{id.SubType} @{a.Name} {string.Join("|", f.TargetTypes)} {f.FieldPath} {f.ErrorCode}");
            }
        }
        found.Sort(StringComparer.Ordinal);
        Assert.Equal(CoreFacets.Concat(SystemsFacets).Order(StringComparer.Ordinal).ToList(), found);
        Assert.All(registry.GetCommonAttrs(), a => Assert.Null(a.Ref));
    }

    // ------------------------------------------------------------------
    // The loader
    // ------------------------------------------------------------------

    [Fact]
    public void A_valid_model_loads_clean()
    {
        Clean(Load(Model()));
    }

    [Fact]
    public void A_role_and_an_app_both_named_api_the_lookup_is_kind_typed()
    {
        var r = Load(Model("          - app.service: { name: worker, runsAs: api, calls: [api, Parcels.api] }"));
        Clean(r);
        var worker = At(r.Root, "Parcels", "worker");
        // runsAs targets a role: the role `api`, not the app `api`.
        Assert.Equal("role", NamingRefs.RefTarget(worker, "runsAs")?.Type);
        Assert.Equal("acme::Parcels.api", worker.Attr("runsAs"));
        // calls targets an app: both spellings bind the app `api`.
        Assert.Equal(new[] { "acme::Parcels.api", "acme::Parcels.api" }, (IEnumerable<string>)worker.Attr("calls")!);
        Assert.All(worker.ResolvedTargetsOf("calls")!, t => Assert.Same(At(r.Root, "Parcels", "app:api"), t));
    }

    [Fact]
    public void Unresolved_a_value_naming_no_node()
    {
        var r = Load(Model("          - app.service: { name: worker, calls: [nobody] }"));
        Assert.Equal(["ERR_REF_UNRESOLVED"], Codes(r));
        Assert.Equal(ErrorCode.ERR_REF_UNRESOLVED, r.Errors[0].Code);
        Assert.Contains("@calls \"nobody\"", r.Errors[0].Message);
    }

    [Fact]
    public void Wrong_kind_normative_case_a()
    {
        var r = Load(Model("          - app.service: { name: worker, runsAs: db }"));
        Assert.Equal(["ERR_REF_WRONG_KIND"], Codes(r));
        Assert.Equal(ErrorCode.ERR_REF_WRONG_KIND, r.Errors[0].Code);
        Assert.Contains("resource.rdb", r.Errors[0].Message);
    }

    [Fact]
    public void Unresolved_normative_case_b()
    {
        var r = Load(Model("          - app.service: { name: worker, runsAs: nobody }"));
        Assert.Equal(["ERR_REF_UNRESOLVED"], Codes(r));
    }

    [Fact]
    public void Wrong_kind_when_two_top_level_nodes_of_other_types_share_the_name()
    {
        const string outside = """
                - system.software: { name: Shared }
                - deployment.test: { name: Shared }
            """;
        var r = Load(Model("          - app.service: { name: worker, runsAs: Shared }", outside));
        Assert.Equal(["ERR_REF_WRONG_KIND"], Codes(r));
    }

    [Fact]
    public void Wrong_subtype_a_grant_rdb_naming_a_resource_queue()
    {
        var r = Load(Model("""
                      - role.service:
                          name: mover
                          children:
                            - grant.rdb: { name: g2, resource: jobs }
            """));
        Assert.Equal(["ERR_REF_WRONG_KIND"], Codes(r));
        Assert.Contains("resource.queue", r.Errors[0].Message);
        Assert.Contains("system \"acme::Parcels\"", r.Errors[0].Message);
    }

    [Fact]
    public void Crosses_system_raises_the_facet_wrongSystemCode()
    {
        var r = Load(Model("""
                      - role.service:
                          name: auditor
                          children:
                            - grant.rdb: { name: g3, resource: Ledger.books }
            """));
        Assert.Equal(["ERR_GRANT_CROSSES_SYSTEM"], Codes(r));
        // The systems vocabulary's wrong-system code is a built-in member (ADR-0070).
        Assert.Equal(ErrorCode.ERR_GRANT_CROSSES_SYSTEM, r.Errors[0].Code);
        Assert.Contains("system \"acme::Ledger\"", r.Errors[0].Message);
    }

    [Fact]
    public void A_shared_model_refusal_keeps_the_provider_code()
    {
        string file = Path.Combine(Path.GetTempPath(), $"reference-facet-{Guid.NewGuid():N}.yaml");
        File.WriteAllText(file, Model("""
                      - role.service:
                          name: auditor
                          children:
                            - permit.rdb: { name: g3, resource: Ledger.books }
            """)
            // The default bundle ships grant.rdb, which requires @access.
            .Replace("grant.rdb: { name: g1, resource: db }", "grant.rdb: { name: g1, resource: db, access: owner }"));
        try
        {
            var ex = Assert.Throws<MetaModelException>(() => MetaObjects.Config.SharedModel.Build(
                new MetaObjects.Config.SharedModelInput("acme", [file], Providers: [new GrantProvider()])));
            Assert.StartsWith("ERR_TEST_PERMIT_CROSSES_SYSTEM: ", ex.Message);
        }
        finally
        {
            File.Delete(file);
        }
    }

    [Fact]
    public void A_facet_errorCode_replaces_both_default_codes()
    {
        const string outside = """
                - deployment.test: { name: d1, anyRole: Parcels.nobody }
                - deployment.test: { name: d2, anyRole: Parcels.db }
            """;
        Assert.Equal(["ERR_TEST_ROLE", "ERR_TEST_ROLE"], Codes(Load(Model("", outside))));
    }

    [Fact]
    public void System_child_and_pkg_System_child_resolve_from_outside_any_system()
    {
        var r = Load(Model("", "    - deployment.test: { name: d1, app: Parcels.api, anyRole: acme::Ledger.clerk }"));
        Clean(r);
        var d1 = At(r.Root, "d1");
        Assert.Equal("app", NamingRefs.RefTarget(d1, "app")?.Type);
        Assert.Equal("acme::Parcels.api", d1.Attr("app"));
        Assert.Equal("acme::Ledger.clerk", d1.Attr("anyRole"));
        Assert.Same(At(r.Root, "Ledger", "clerk"), BoundTo(d1, "anyRole"));
    }

    [Fact]
    public void A_bare_value_from_outside_a_system_does_not_see_inside_one()
    {
        Assert.Equal(["ERR_REF_UNRESOLVED"], Codes(Load(Model("", "    - deployment.test: { name: d1, app: web }"))));
    }

    [Fact]
    public void SameSystem_from_a_node_outside_any_system_fails_with_wrongSystemCode()
    {
        Assert.Equal(["ERR_TEST_OUTSIDE"], Codes(Load(Model("", "    - deployment.test: { name: d1, pinnedRole: Parcels.api }"))));
    }

    [Fact]
    public void An_intermediate_segment_shared_by_two_children_is_ambiguous()
    {
        // `Parcels.api.g1`: `api` names both a role and an app under Parcels.
        Assert.Equal(["ERR_REF_UNRESOLVED"], Codes(Load(Model("", "    - deployment.test: { name: d1, app: Parcels.api.g1 }"))));
    }

    [Fact]
    public void An_over_dropping_parent_relative_value_is_a_bad_attr_value()
    {
        var r = Load(Model("", "    - deployment.test: { name: d1, app: \"..::..::Parcels.api\" }"));
        Assert.Equal(["ERR_BAD_ATTR_VALUE"], Codes(r));
        Assert.Contains("climbs above the root package", r.Errors[0].Message);
    }

    [Fact]
    public void A_parent_relative_dotted_value_resolves_its_owner()
    {
        // ADR-0059 §2: `..::Parcels.api` from `acme::sub` names `acme::Parcels`, then its app `api`.
        var r = Load(Model("", "    - deployment.test: { name: d1, package: \"acme::sub\", app: \"..::Parcels.api\" }"));
        Clean(r);
        var d1 = At(r.Root, "d1");
        Assert.Same(At(r.Root, "Parcels", "app:api"), BoundTo(d1, "app"));
        Assert.Equal("acme::Parcels.api", d1.Attr("app"));
    }

    [Fact]
    public void A_parent_relative_dotted_value_naming_another_type_is_the_wrong_kind()
    {
        var r = Load(Model("", "    - deployment.test: { name: d1, package: \"acme::sub\", app: \"..::Parcels.db\" }"));
        Assert.Equal(["ERR_REF_WRONG_KIND"], Codes(r));
        Assert.Contains("resource.rdb", r.Errors[0].Message);
    }

    [Fact]
    public void A_parent_relative_dotted_value_naming_no_node_is_unresolved()
    {
        var r = Load(Model("", "    - deployment.test: { name: d1, package: \"acme::sub\", app: \"..::Parcels.nobody\" }"));
        Assert.Equal(["ERR_REF_UNRESOLVED"], Codes(r));
        Assert.Contains("@app \"..::Parcels.nobody\"", r.Errors[0].Message);
    }

    // ------------------------------------------------------------------
    // Inheritance and canonical spelling
    // ------------------------------------------------------------------

    /// <summary>Load, serialize canonically, reload: the reloaded model loads clean and
    /// <paramref name="attr"/> on the node at <paramref name="referrer"/> names the node at
    /// <paramref name="target"/> in both trees. Returns the value written.</summary>
    private static object? RoundTrip(string yaml, string[] referrer, string attr, string[] target)
    {
        var first = Load(yaml);
        Clean(first);
        Assert.Same(At(first.Root, target), BoundTo(At(first.Root, referrer), attr));
        var second = Load(SerializerJson.CanonicalSerialize(first.Root), MetaDataFormat.Json);
        Clean(second);
        Assert.Same(At(second.Root, target), BoundTo(At(second.Root, referrer), attr));
        return At(second.Root, referrer).Attr(attr);
    }

    [Fact]
    public void An_inherited_reference_is_looked_up_where_it_was_written()
    {
        // Ledger has no role `api`: `web` inherits `runsAs: api` from Parcels' `base`.
        var r = Load("""
            metadata.root:
              package: acme
              children:
                - system.software:
                    name: Parcels
                    children:
                      - role.service: { name: api }
                      - app.service: { name: base, runsAs: api }
                - system.software:
                    name: Ledger
                    children:
                      - app.service: { name: web, extends: acme::Parcels.base }
            """);
        Clean(r);
        Assert.Same(At(r.Root, "Parcels", "api"), NamingRefs.RefTarget(At(r.Root, "Ledger", "web"), "runsAs"));
    }

    [Fact]
    public void An_inherited_sameSystem_reference_is_judged_where_it_was_written()
    {
        // Ledger has its own role `api`, but `web`'s `runsAs: api` was written in Parcels.
        var r = Load("""
            metadata.root:
              package: acme
              children:
                - system.software:
                    name: Parcels
                    children:
                      - role.service: { name: api }
                      - app.service: { name: base, runsAs: api }
                - system.software:
                    name: Ledger
                    children:
                      - role.service: { name: api }
                      - app.service: { name: web, extends: acme::Parcels.base }
            """);
        Clean(r);
        Assert.Same(At(r.Root, "Parcels", "role:api"), NamingRefs.RefTarget(At(r.Root, "Ledger", "web"), "runsAs"));
    }

    private static string Inheriting(string extra) => $"""
        metadata.root:
          package: acme
          children:
            - system.software:
                name: Parcels
                children:
                  - role.service: {"{"} name: clerk {"}"}
            - system.software:
                name: Ledger
                extends: Parcels
                children:
                  - app.service: {"{"} name: web, runsAs: clerk {"}"}
        {extra}
        """;

    [Fact]
    public void An_inherited_child_keeps_the_path_it_was_addressed_by_and_is_in_that_system()
    {
        var written = RoundTrip(
            Inheriting("    - deployment.test: { name: d1, anyRole: Ledger.clerk }"),
            ["d1"], "anyRole", ["Parcels", "clerk"]);
        Assert.Equal("acme::Ledger.clerk", written);
        // `web` reaches the inherited `clerk` through its own system, so sameSystem holds.
        var r = Load(Inheriting(""));
        Clean(r);
        Assert.Equal("acme::Ledger.clerk", At(r.Root, "Ledger", "web").Attr("runsAs"));
    }

    [Fact]
    public void A_path_through_a_shared_intermediate_name_keeps_the_value_as_written()
    {
        var written = RoundTrip("""
            metadata.root:
              package: acme
              children:
                - system.software:
                    name: Parcels
                    children:
                      - app.service: { name: api }
                      - role.service:
                          name: api
                          children:
                            - resource.rdb: { name: local }
                            - grant.rdb: { name: g1, resource: local }
            """,
            ["Parcels", "role:api", "g1"], "resource", ["Parcels", "role:api", "local"]);
        Assert.Equal("local", written);
    }

    [Fact]
    public void A_top_level_key_shared_by_two_types_keeps_the_value_as_written()
    {
        var written = RoundTrip("""
            metadata.root:
              package: acme
              children:
                - deployment.test: { name: Shared }
                - system.software:
                    name: Shared
                    children:
                      - role.service: { name: r }
                      - app.service: { name: a, runsAs: r }
            """,
            ["system:Shared", "a"], "runsAs", ["system:Shared", "r"]);
        Assert.Equal("r", written);
    }

    [Fact]
    public void A_root_absolute_value_a_container_child_would_shadow_keeps_its_root_prefix()
    {
        var written = RoundTrip("""
            metadata.root:
              children:
                - app.service: { name: api }
                - system.software:
                    name: S
                    children:
                      - app.service: { name: api }
                      - app.service: { name: worker, calls: ["::api"] }
            """,
            ["S", "worker"], "calls", ["app:api"]);
        Assert.Equal(new[] { "::api" }, (IEnumerable<string>)written!);
    }

    [Fact]
    public void A_fieldPath_value_names_a_top_level_target_never_a_container_child()
    {
        var r = Load(Model("          - app.service: { name: worker, reads: db.name }", "    - resource.rdb: { name: db }"));
        Clean(r);
        var worker = At(r.Root, "Parcels", "worker");
        Assert.Same(At(r.Root, "db"), NamingRefs.RefTarget(worker, "reads"));
        Assert.Equal("acme::db.name", worker.Attr("reads"));
    }

    [Fact]
    public void A_facet_attribute_named_like_a_core_reference_is_bound_by_its_facet()
    {
        var r = Load(Model("", "    - deployment.test: { name: d1, via: Parcels.api }"));
        Clean(r);
        var d1 = At(r.Root, "d1");
        Assert.Equal("role", NamingRefs.RefTarget(d1, "via")?.Type);
        Assert.Equal("acme::Parcels.api", d1.Attr("via"));
    }

    // ------------------------------------------------------------------
    // The core object references keep their codes and hints
    // ------------------------------------------------------------------

    [Fact]
    public void A_wrong_kind_object_reference_still_suggests_the_object_in_another_package()
    {
        // `@objectRef: Address` finds the field itself among its containers (wrong kind); the
        // object `Address` exists only in package `common`.
        var r = Load("""
            metadata.root:
              children:
                - object.value: { name: Address, package: common, children: [ { field.string: { name: street } } ] }
                - object.value:
                    name: Order
                    package: shop
                    children:
                      - field.object: { name: Address, objectRef: Address }
            """);
        Assert.Equal(["ERR_UNRESOLVED_OBJECT_REF"], Codes(r));
        Assert.Contains("An object named \"Address\" exists in: common::Address.", r.Errors[0].Message);
    }

    [Fact]
    public void A_parent_relative_references_value_still_suggests_the_object_in_another_package()
    {
        // ADR-0059 §2: `..::Address.id` from `acme::shop` names `acme::Address`; only `common::Address` exists.
        var r = Load("""
            metadata.root:
              children:
                - object.value: { name: Address, package: common, children: [ { field.string: { name: id } } ] }
                - object.entity:
                    name: Order
                    package: acme::shop
                    children:
                      - field.long: { name: id }
                      - field.string: { name: addressId }
                      - identity.primary: { name: pk, fields: [id] }
                      - identity.reference: { name: address, fields: [addressId], references: "..::Address.id" }
            """);
        Assert.Equal(["ERR_INVALID_REFERENCE"], Codes(r));
        Assert.Contains("An object named \"Address\" exists in: common::Address.", r.Errors[0].Message);
    }

    [Fact]
    public void A_parent_relative_references_value_resolves_its_owner()
    {
        var r = Load("""
            metadata.root:
              children:
                - object.entity:
                    name: Address
                    package: acme
                    children:
                      - field.long: { name: id }
                      - identity.primary: { name: pk, fields: [id] }
                - object.entity:
                    name: Order
                    package: acme::shop
                    children:
                      - field.long: { name: id }
                      - field.long: { name: addressId }
                      - identity.primary: { name: pk, fields: [id] }
                      - identity.reference: { name: address, fields: [addressId], references: "..::Address.id" }
            """);
        Clean(r);
        var reference = At(r.Root, "Order", "address");
        Assert.Same(At(r.Root, "Address"), NamingRefs.RefTarget(reference, "references"));
        Assert.Equal("acme::Address.id", reference.Attr("references"));
    }

    // ------------------------------------------------------------------
    // A list of target types
    // ------------------------------------------------------------------

    private static string Deploy(string holder, string extraTop = "") => $"""
        metadata.root:
          package: acme
          children:
            - system.software:
                name: Ledger
                children:
                  - app.service: {"{"} name: web {"}"}
            - app.service: {"{"} name: Feeds {"}"}
        {extraTop}
            - deployment.test: {"{"} name: d1, holder: {holder} {"}"}
        """;

    [Theory]
    [InlineData("Ledger", "system")]
    [InlineData("Feeds", "app")]
    [InlineData("Ledger.web", "app")]
    public void A_value_resolves_to_a_node_of_any_listed_type(string holder, string type)
    {
        var r = Load(Deploy(holder));
        Clean(r);
        Assert.Equal(type, NamingRefs.RefTarget(At(r.Root, "d1"), "holder")?.Type);
    }

    [Fact]
    public void A_node_of_an_unlisted_type_is_the_wrong_kind_and_the_message_lists_every_type()
    {
        var r = Load("""
            metadata.root:
              package: acme
              children:
                - resource.rdb: { name: Store }
                - deployment.test: { name: d1, holder: Store }
            """);
        Assert.Equal(["ERR_REF_WRONG_KIND"], Codes(r));
        Assert.Contains("not a system or an app of subtype software or service", r.Errors[0].Message);
    }

    [Fact]
    public void Two_listed_types_sharing_the_name_at_the_top_level_are_ambiguous()
    {
        var r = Load(Deploy("Shared", "    - system.software: { name: Shared }\n    - app.service: { name: Shared }"));
        Assert.Equal(["ERR_REF_UNRESOLVED"], Codes(r));
        Assert.Contains("ambiguous: it names both system.software \"Shared\" and app.service \"Shared\"", r.Errors[0].Message);
        Assert.Null(NamingRefs.RefTarget(At(r.Root, "d1"), "holder"));
    }

    [Fact]
    public void Two_listed_types_sharing_the_name_in_a_container_are_ambiguous_and_a_nearer_container_shadows()
    {
        static string Yaml(string uses) => $"""
            metadata.root:
              package: acme
              children:
                - system.software:
                    name: Ledger
                    children:
                      - role.service: {"{"} name: shared {"}"}
                      - resource.rdb: {"{"} name: shared {"}"}
                      - app.service: {"{"} name: web, uses: {uses} {"}"}
                - resource.rdb: {"{"} name: top {"}"}
            """;
        Assert.Equal(["ERR_REF_UNRESOLVED"], Codes(Load(Yaml("shared"))));
        Clean(Load(Yaml("top")));
    }

    // ------------------------------------------------------------------
    // The registry manifest
    // ------------------------------------------------------------------

    private static JsonElement ManifestAttr(JsonDocument manifest, string type, string subType, string name) =>
        manifest.RootElement.GetProperty("types").EnumerateArray()
            .First(t => t.GetProperty("type").GetString() == type && t.GetProperty("subType").GetString() == subType)
            .GetProperty("attrs").EnumerateArray()
            .First(a => a.GetProperty("name").GetString() == name);

    [Fact]
    public void The_manifest_writes_ref_only_on_an_attribute_that_has_one_in_the_fixed_key_order()
    {
        using var manifest = JsonDocument.Parse(RegistryManifest.Emit(Registry()));
        var resource = ManifestAttr(manifest, "grant", "rdb", "resource");
        Assert.Equal(
            ["name", "valueType", "isArray", "required", "ref", "description"],
            resource.EnumerateObject().Select(p => p.Name).ToList());
        Assert.Equal(
            """{"targetType":"resource","targetSubTypes":["rdb"],"sameSystem":true,"wrongSystemCode":"ERR_GRANT_CROSSES_SYSTEM"}""",
            JsonSerializer.Serialize(resource.GetProperty("ref")));
        Assert.Equal(
            """{"targetType":"role","errorCode":"ERR_TEST_ROLE"}""",
            JsonSerializer.Serialize(ManifestAttr(manifest, "deployment", "test", "anyRole").GetProperty("ref")));
        Assert.Equal(
            """{"targetType":"resource","fieldPath":true}""",
            JsonSerializer.Serialize(ManifestAttr(manifest, "app", "service", "reads").GetProperty("ref")));
    }

    [Fact]
    public void An_attribute_with_no_facet_writes_no_ref_key()
    {
        // One "ref" per facet in the shipped definitions (core's and the systems vocabulary's), and none anywhere else.
        var manifest = RegistryManifest.Emit(Provider.ComposeRegistry(CoreTypes.LibraryProviders));
        Assert.Equal(CoreFacets.Length + SystemsFacets.Length, manifest.Split("\"ref\"").Length - 1);
    }

    [Fact]
    public void The_manifest_writes_a_targetType_list_sorted()
    {
        using var manifest = JsonDocument.Parse(RegistryManifest.Emit(Registry()));
        Assert.Equal(
            """{"targetType":["app","system"],"targetSubTypes":["service","software"]}""",
            JsonSerializer.Serialize(ManifestAttr(manifest, "deployment", "test", "holder").GetProperty("ref")));
    }

    [Fact]
    public void Single_type_with_subtype_keeps_indefinite_article()
    {
        var missing = Load(Model().Replace("grant.rdb: { name: g1, resource: db }", "grant.rdb: { name: g1, resource: Missing }"));
        Assert.Equal(["ERR_REF_UNRESOLVED"], Codes(missing));
        Assert.Contains("does not resolve to a resource.rdb.", missing.Errors[0].Message);

        var wrong = Load(Model().Replace("grant.rdb: { name: g1, resource: db }", "grant.rdb: { name: g1, resource: jobs }"));
        Assert.Equal(["ERR_REF_WRONG_KIND"], Codes(wrong));
        Assert.Contains("not a resource.rdb.", wrong.Errors[0].Message);

        var vowel = new MetaDataLoader(Provider.ComposeRegistry(CoreTypes.LibraryProviders), strict: true)
            .Load([new InMemoryStringSource("""
                metadata.root:
                  package: acme
                  children:
                    - system.software:
                        name: S
                        children:
                          - app.job: { name: j, extracts: NoSuchObj }
                """, id: "vowel.yaml", MetaDataFormat.Yaml)]);
        Assert.Equal(["ERR_REF_UNRESOLVED"], Codes(vowel));
        Assert.Contains("does not resolve to an object.entity or an object.projection.", vowel.Errors[0].Message);
    }
}
