// Issue #368 — direct unit tests for the reference-resolution ladder
// (MetaObjects.Core.Relationship.RelationshipReferences).
//
// C# port of the TS reference suite
// (server/typescript/packages/metadata/test/resolve-relationship-reference.test.ts)
// and its Python port (server/python/tests/unit/test_relationship_references.py) —
// exercises ReferenceCandidatesFor / ResolveRelationshipReference directly against
// a loaded model, rather than only through the loader's error output (see
// Issue368RelationshipReferenceValidationTests.cs for the loader-integration tests
// covering rule (d) / rule (e)).

using MetaObjects.Core.Relationship;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Conformance.Tests;

public class Issue368RelationshipReferenceLadderTests
{
    private static LoadResult LoadInline(string json) =>
        new MetaDataLoader().Load([new InMemoryStringSource(json, id: "inline.json")]);

    private const string MatchModel = """
    { "metadata.root": { "package": "repro", "children": [
      { "object.entity": { "name": "Team", "children": [
        { "field.long": { "name": "id" } },
        { "identity.primary": { "name": "id", "@fields": ["id"] } }
      ]}},
      { "object.entity": { "name": "Match", "children": [
        { "field.long": { "name": "id" } },
        { "field.long": { "name": "homeTeamId" } },
        { "field.long": { "name": "awayTeamId" } },
        { "identity.primary": { "name": "id", "@fields": ["id"] } },
        { "identity.reference": { "name": "homeTeamRef", "@fields": ["homeTeamId"], "@references": "Team" } },
        { "relationship.association": { "name": "homeTeam", "@objectRef": "Team", "@cardinality": "one" } },
        { "identity.reference": { "name": "awayTeamRef", "@fields": ["awayTeamId"], "@references": "Team" } },
        { "relationship.association": { "name": "awayTeam", "@objectRef": "Team", "@cardinality": "one" } }
      ]}}
    ]}}
    """;

    private static MetaObject LoadMatch()
    {
        var result = LoadInline(MatchModel);
        Assert.Empty(result.Errors);
        return result.Root.FindObject("Match")!;
    }

    private static MetaObject TeamOf(MetaObject holder) => ((MetaRoot)holder.Root()).FindObject("Team")!;

    [Fact]
    public void Enumerates_every_candidate_reference_for_the_target()
    {
        var match = LoadMatch();
        var candidates = RelationshipReferences.ReferenceCandidatesFor(match, TeamOf(match));
        Assert.Equal(["homeTeamRef", "awayTeamRef"], candidates.Select(c => c.Name));
    }

    [Fact]
    public void Name_pairing_resolves_each_association_to_its_own_reference()
    {
        var match = LoadMatch();
        Assert.Equal("homeTeamRef", RelationshipReferences.ResolveRelationshipReference(match, "homeTeam", TeamOf(match))?.Name);
        Assert.Equal("awayTeamRef", RelationshipReferences.ResolveRelationshipReference(match, "awayTeam", TeamOf(match))?.Name);
    }

    [Fact]
    public void Source_ref_field_wins_over_name_pairing()
    {
        var match = LoadMatch();
        Assert.Equal(
            "awayTeamRef",
            RelationshipReferences.ResolveRelationshipReference(match, "homeTeam", TeamOf(match), "awayTeamId")?.Name);
    }

    [Fact]
    public void A_single_candidate_resolves_regardless_of_name()
    {
        const string doc = """
        { "metadata.root": { "package": "repro", "children": [
          { "object.entity": { "name": "Team", "children": [
            { "field.long": { "name": "id" } },
            { "identity.primary": { "name": "id", "@fields": ["id"] } }
          ]}},
          { "object.entity": { "name": "Match", "children": [
            { "field.long": { "name": "id" } },
            { "field.long": { "name": "winnerFk" } },
            { "identity.primary": { "name": "id", "@fields": ["id"] } },
            { "identity.reference": { "name": "anythingAtAll", "@fields": ["winnerFk"], "@references": "Team" } },
            { "relationship.association": { "name": "champion", "@objectRef": "Team", "@cardinality": "one" } }
          ]}}
        ]}}
        """;
        var result = LoadInline(doc);
        Assert.Empty(result.Errors);
        var match = result.Root.FindObject("Match")!;
        Assert.Equal("anythingAtAll", RelationshipReferences.ResolveRelationshipReference(match, "champion", TeamOf(match))?.Name);
    }

    [Fact]
    public void Unpairable_names_return_null_rather_than_guessing()
    {
        // #368 rule (e) flags this fixture as a load error -- it's the exact
        // ambiguity the ladder returning null exists to surface. Load with the
        // merge/validation pipeline still run (errors non-empty is expected here),
        // then assert the ladder's return value directly.
        const string doc = """
        { "metadata.root": { "package": "repro", "children": [
          { "object.entity": { "name": "Team", "children": [
            { "field.long": { "name": "id" } },
            { "identity.primary": { "name": "id", "@fields": ["id"] } }
          ]}},
          { "object.entity": { "name": "Match", "children": [
            { "field.long": { "name": "id" } },
            { "field.long": { "name": "alphaFk" } },
            { "field.long": { "name": "betaFk" } },
            { "identity.primary": { "name": "id", "@fields": ["id"] } },
            { "identity.reference": { "name": "alphaRef", "@fields": ["alphaFk"], "@references": "Team" } },
            { "identity.reference": { "name": "betaRef", "@fields": ["betaFk"], "@references": "Team" } },
            { "relationship.association": { "name": "winner", "@objectRef": "Team", "@cardinality": "one" } }
          ]}}
        ]}}
        """;
        var result = LoadInline(doc);
        Assert.Equal([ErrorCode.ERR_INVALID_RELATIONSHIP], result.Errors.Select(e => e.Code));
        var match = result.Root.FindObject("Match")!;
        Assert.Null(RelationshipReferences.ResolveRelationshipReference(match, "winner", TeamOf(match)));
    }

    [Fact]
    public void Suffix_stripping_never_applies_to_the_relationship_name()
    {
        // "valid" must NOT be stripped to "val" and pair with valRef.
        const string doc = """
        { "metadata.root": { "package": "repro", "children": [
          { "object.entity": { "name": "Team", "children": [
            { "field.long": { "name": "id" } },
            { "identity.primary": { "name": "id", "@fields": ["id"] } }
          ]}},
          { "object.entity": { "name": "Match", "children": [
            { "field.long": { "name": "id" } },
            { "field.long": { "name": "valFk" } },
            { "field.long": { "name": "otherFk" } },
            { "identity.primary": { "name": "id", "@fields": ["id"] } },
            { "identity.reference": { "name": "valRef", "@fields": ["valFk"], "@references": "Team" } },
            { "identity.reference": { "name": "otherRef", "@fields": ["otherFk"], "@references": "Team" } },
            { "relationship.association": { "name": "valid", "@objectRef": "Team", "@cardinality": "one" } }
          ]}}
        ]}}
        """;
        var result = LoadInline(doc);
        Assert.Equal([ErrorCode.ERR_INVALID_RELATIONSHIP], result.Errors.Select(e => e.Code));
        var match = result.Root.FindObject("Match")!;
        Assert.Null(RelationshipReferences.ResolveRelationshipReference(match, "valid", TeamOf(match)));
    }

    [Fact]
    public void Composite_source_ref_field_picks_later_column_and_refuses_shared_columns()
    {
        const string doc = """
        { "metadata.root": { "package": "repro", "children": [
          { "object.entity": { "name": "Party", "children": [
            { "field.long": { "name": "tenantId" } },
            { "field.long": { "name": "partyId" } },
            { "identity.primary": { "name": "pk", "@fields": ["tenantId", "partyId"] } }
          ]}},
          { "object.entity": { "name": "Contract", "children": [
            { "field.long": { "name": "id" } },
            { "field.long": { "name": "tenantId" } },
            { "field.long": { "name": "buyerId" } },
            { "field.long": { "name": "sellerId" } },
            { "identity.primary": { "name": "pk", "@fields": ["id"] } },
            { "identity.reference": { "name": "buyerRef", "@fields": ["tenantId", "buyerId"], "@references": "Party" } },
            { "identity.reference": { "name": "sellerRef", "@fields": ["tenantId", "sellerId"], "@references": "Party" } },
            { "relationship.association": { "name": "firstParty", "@objectRef": "Party", "@cardinality": "one", "@sourceRefField": "buyerId" } },
            { "relationship.association": { "name": "secondParty", "@objectRef": "Party", "@cardinality": "one", "@sourceRefField": "sellerId" } }
          ]}}
        ]}}
        """;
        var result = LoadInline(doc);
        Assert.Empty(result.Errors);
        var contract = result.Root.FindObject("Contract")!;
        var party = result.Root.FindObject("Party")!;
        Assert.Equal("buyerRef", RelationshipReferences.ResolveRelationshipReference(contract, "firstParty", party, "buyerId")?.Name);
        Assert.Equal("sellerRef", RelationshipReferences.ResolveRelationshipReference(contract, "secondParty", party, "sellerId")?.Name);
        Assert.Null(RelationshipReferences.ResolveRelationshipReference(contract, "buyer", party, "tenantId"));
    }

    [Fact]
    public void Composite_shared_column_fails_load_with_candidates_and_hint()
    {
        const string doc = """
        { "metadata.root": { "package": "repro", "children": [
          { "object.entity": { "name": "Hub", "children": [
            { "field.long": { "name": "tenantId" } },
            { "field.long": { "name": "regionId" } },
            { "field.string": { "name": "hubCode" } },
            { "identity.primary": { "name": "pk", "@fields": ["tenantId", "regionId", "hubCode"] } }
          ]}},
          { "object.entity": { "name": "Shipment", "children": [
            { "field.long": { "name": "id" } },
            { "field.long": { "name": "tenantId" } },
            { "field.long": { "name": "regionId" } },
            { "field.string": { "name": "originCode" } },
            { "field.string": { "name": "destCode" } },
            { "identity.primary": { "name": "pk", "@fields": ["id"] } },
            { "identity.reference": { "name": "originRef", "@fields": ["tenantId", "regionId", "originCode"], "@references": "Hub" } },
            { "identity.reference": { "name": "destRef", "@fields": ["tenantId", "regionId", "destCode"], "@references": "Hub" } },
            { "relationship.association": { "name": "origin", "@objectRef": "Hub", "@cardinality": "one", "@sourceRefField": "regionId" } }
          ]}}
        ]}}
        """;
        var result = LoadInline(doc);
        Assert.Equal([ErrorCode.ERR_INVALID_RELATIONSHIP], result.Errors.Select(e => e.Code));
        string msg = result.Errors[0].Message;
        Assert.Contains("originRef(tenantId, regionId, originCode)", msg);
        Assert.Contains("destRef(tenantId, regionId, destCode)", msg);
        Assert.Contains("only one of them", msg);
    }

    [Fact]
    public void Composite_directed_m2m_picks_later_column_and_refuses_shared_column()
    {
        const string validDoc = """
        { "metadata.root": { "package": "repro", "children": [
          { "object.entity": { "name": "Vertex", "children": [
            { "field.long": { "name": "tenantId" } },
            { "field.long": { "name": "vertexId" } },
            { "identity.primary": { "name": "pk", "@fields": ["tenantId", "vertexId"] } },
            { "relationship.association": { "name": "outgoing", "@cardinality": "many", "@objectRef": "Vertex", "@through": "Edge", "@sourceRefField": "fromVertexId" } }
          ]}},
          { "object.entity": { "name": "Edge", "children": [
            { "field.long": { "name": "tenantId" } },
            { "field.long": { "name": "fromVertexId" } },
            { "field.long": { "name": "toVertexId" } },
            { "identity.primary": { "name": "pk", "@fields": ["tenantId", "fromVertexId", "toVertexId"] } },
            { "identity.reference": { "name": "fromRef", "@fields": ["tenantId", "fromVertexId"], "@references": "Vertex" } },
            { "identity.reference": { "name": "toRef", "@fields": ["tenantId", "toVertexId"], "@references": "Vertex" } }
          ]}}
        ]}}
        """;
        var ok = LoadInline(validDoc);
        Assert.Empty(ok.Errors);
        var vertex = ok.Root.FindObject("Vertex")!;
        var rel = vertex.Relationships().Single(r => r.Name == "outgoing");
        var refs = M2MDerivation.DeriveM2MReferences(rel, vertex, ok.Root);
        Assert.Equal("fromRef", refs.Source.Name);
        Assert.Equal("toRef", refs.Target.Name);

        var bad = LoadInline(validDoc.Replace("\"@sourceRefField\": \"fromVertexId\"", "\"@sourceRefField\": \"tenantId\""));
        Assert.Equal([ErrorCode.ERR_INVALID_RELATIONSHIP], bad.Errors.Select(e => e.Code));
        Assert.Contains("fromRef(tenantId, fromVertexId)", bad.Errors[0].Message);
        Assert.Contains("toRef(tenantId, toVertexId)", bad.Errors[0].Message);
        Assert.Contains("only one of them", bad.Errors[0].Message);
    }
}
