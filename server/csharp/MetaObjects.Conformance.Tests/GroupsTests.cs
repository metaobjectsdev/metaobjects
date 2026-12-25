using MetaObjects.Loader;
using MetaObjects.Meta;
using MetaObjects.Presentation.Screens;
using Xunit;

namespace MetaObjects.Conformance.Tests;

public sealed class GroupsTests
{
    private static LoadResult Load(string json) =>
        new MetaDataLoader(FullCoreRegistry.Compose(), strict: true)
            .Load([new InMemoryStringSource(json, id: "model.json")]);

    [Fact]
    public void GroupMembers_resolves_declared_inherited_extended_and_defaults()
    {
        var result = Load("""
        {
          "metadata.root": {
            "package": "demo",
            "children": [
              {
                "object.entity": {
                  "name": "Tracked",
                  "abstract": true,
                  "children": [
                    { "field.uuid": { "name": "id", "@mutability": "readOnly" } },
                    { "field.timestamp": { "name": "createdAt", "@autoSet": "onCreate" } },
                    { "field.timestamp": { "name": "updatedAt", "@autoSet": "onUpdate" } },
                    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "uuid" } },
                    { "group.members": { "name": "stamps", "children": [
                      { "member.field": { "name": "id" } },
                      { "member.field": { "name": "createdAt" } },
                      { "member.field": { "name": "updatedAt" } }
                    ] } },
                    { "group.members": { "name": "list", "children": [{ "member.field": { "name": "id" } }] } }
                  ]
                }
              },
              {
                "object.entity": {
                  "name": "Client",
                  "extends": "Tracked",
                  "children": [
                    { "source.rdb": { "@table": "client" } },
                    { "field.string": { "name": "name", "@required": true } },
                    { "field.string": { "name": "site" } },
                    { "field.string": { "name": "note", "@formExclude": true } },
                    { "group.members": { "name": "create", "children": [
                      { "member.field": { "name": "name" } },
                      { "member.field": { "name": "site" } }
                    ] } },
                    { "group.members": { "name": "update", "extends": "Client.create" } },
                    { "group.members": { "name": "view", "extends": "Client.create", "children": [
                      { "member.field": { "name": "updatedAt" } }
                    ] } },
                    { "group.members": { "name": "list", "extends": "Tracked.list", "children": [
                      { "member.field": { "name": "name" } },
                      { "member.field": { "name": "site" } }
                    ] } }
                  ]
                }
              },
              {
                "object.entity": {
                  "name": "Plain",
                  "children": [
                    { "field.uuid": { "name": "id" } },
                    { "field.string": { "name": "title" } },
                    { "field.string": { "name": "internal", "@formExclude": true } },
                    { "field.string": { "name": "secret", "@secret": true } },
                    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "uuid" } },
                    { "layout.dataGrid": { "name": "list", "@columns": ["title"] } }
                  ]
                }
              }
            ]
          }
        }
        """);

        Assert.Empty(result.Errors);
        MetaData client = result.Root.Children().Single(c => c.Name == "Client");
        Assert.Equal(["name", "site"], MetaGroups.GroupMembers(client, "create"));
        Assert.Equal(["name", "site"], MetaGroups.GroupMembers(client, "update"));
        Assert.Equal(["name", "site", "updatedAt"], MetaGroups.GroupMembers(client, "view"));
        Assert.Equal(["id", "name", "site"], MetaGroups.GroupMembers(client, "list"));
        Assert.Equal(["id", "createdAt", "updatedAt"], MetaGroups.GroupMembers(client, "stamps"));
        Assert.Empty(MetaGroups.GroupMembers(client, "choice"));

        MetaData plain = result.Root.Children().Single(c => c.Name == "Plain");
        Assert.Equal(["title"], MetaGroups.GroupMembers(plain, "create"));
        Assert.Equal(["title"], MetaGroups.GroupMembers(plain, "update"));
        Assert.Equal(["id", "title", "internal", "secret"], MetaGroups.GroupMembers(plain, "view"));
        Assert.Equal(["title"], MetaGroups.GroupMembers(plain, "list"));
    }

    [Fact]
    public void Load_checks_refuse_invalid_groups()
    {
        var unresolved = Load("""
        {
          "metadata.root": {
            "package": "demo",
            "children": [{
              "object.entity": {
                "name": "Client",
                "children": [
                  { "field.string": { "name": "name" } },
                  { "group.members": { "name": "create", "children": [{ "member.field": { "name": "nmae" } }] } }
                ]
              }
            }]
          }
        }
        """);
        Assert.Equal([ErrorCode.ERR_GROUP_MEMBER_UNRESOLVED], unresolved.Errors.Select(e => e.Code).ToList());

        var notGroup = Load("""
        {
          "metadata.root": {
            "package": "demo",
            "children": [
              { "object.entity": { "name": "Tracked", "abstract": true, "children": [{ "field.uuid": { "name": "id" } }] } },
              {
                "object.entity": {
                  "name": "Client",
                  "extends": "Tracked",
                  "children": [
                    { "field.string": { "name": "name" } },
                    { "group.members": { "name": "create", "extends": "Tracked", "children": [{ "member.field": { "name": "name" } }] } }
                  ]
                }
              }
            ]
          }
        }
        """);
        Assert.Equal([ErrorCode.ERR_GROUP_EXTENDS_NOT_GROUP], notGroup.Errors.Select(e => e.Code).ToList());

        var cycle = Load("""
        {
          "metadata.root": {
            "package": "demo",
            "children": [{
              "object.entity": {
                "name": "Client",
                "children": [
                  { "field.string": { "name": "name" } },
                  { "group.members": { "name": "a", "extends": "Client.b", "children": [{ "member.field": { "name": "name" } }] } },
                  { "group.members": { "name": "b", "extends": "Client.a" } }
                ]
              }
            }]
          }
        }
        """);
        Assert.Equal([ErrorCode.ERR_GROUP_EXTENDS_CYCLE], cycle.Errors.Select(e => e.Code).ToList());

        var formExcluded = Load("""
        {
          "metadata.root": {
            "package": "demo",
            "children": [{
              "object.entity": {
                "name": "Client",
                "children": [
                  { "field.string": { "name": "name" } },
                  { "field.string": { "name": "note", "@formExclude": true } },
                  { "group.members": { "name": "create", "children": [
                    { "member.field": { "name": "name" } },
                    { "member.field": { "name": "note" } }
                  ] } }
                ]
              }
            }]
          }
        }
        """);
        Assert.Equal([ErrorCode.ERR_GROUP_MEMBER_FORM_EXCLUDED], formExcluded.Errors.Select(e => e.Code).ToList());
    }
}
