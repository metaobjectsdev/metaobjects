package com.metaobjects.screens;

import com.metaobjects.ErrorCode;
import com.metaobjects.MetaData;
import com.metaobjects.MetaDataException;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.InMemoryStringSource;
import com.metaobjects.loader.MetaDataSource;
import org.junit.Test;

import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.fail;

public class GroupsTest {

    private static MetaDataLoader loadJson(String json) {
        LoaderOptions opts = LoaderOptions.create(false, false, true);
        MetaDataLoader loader = new MetaDataLoader(opts, MetaDataLoader.SUBTYPE_MANUAL, "groups-test");
        loader.init();
        loader.load(List.of(new InMemoryStringSource(json, "model.json", MetaDataSource.MetaDataFormat.JSON)));
        return loader;
    }

    @Test
    public void groupMembersResolvesDeclaredInheritedExtendedAndDefaults() {
        MetaDataLoader loader = loadJson("""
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

        MetaData client = loader.getMetaObjectByName("demo::Client");
        assertEquals(List.of("name", "site"), MetaGroups.groupMembers(client, "create"));
        assertEquals(List.of("name", "site"), MetaGroups.groupMembers(client, "update"));
        assertEquals(List.of("name", "site", "updatedAt"), MetaGroups.groupMembers(client, "view"));
        assertEquals(List.of("id", "name", "site"), MetaGroups.groupMembers(client, "list"));
        assertEquals(List.of("id", "createdAt", "updatedAt"), MetaGroups.groupMembers(client, "stamps"));
        assertEquals(List.of(), MetaGroups.groupMembers(client, "choice"));

        MetaData plain = loader.getMetaObjectByName("demo::Plain");
        assertEquals(List.of("title"), MetaGroups.groupMembers(plain, "create"));
        assertEquals(List.of("title"), MetaGroups.groupMembers(plain, "update"));
        assertEquals(List.of("id", "title", "internal", "secret"), MetaGroups.groupMembers(plain, "view"));
        assertEquals(List.of("title"), MetaGroups.groupMembers(plain, "list"));
    }

    private static void assertFails(String json, ErrorCode expected) {
        try {
            loadJson(json);
            fail("Expected " + expected);
        } catch (MetaDataException ex) {
            assertEquals(expected, ex.getCode().orElse(null));
        }
    }

    @Test
    public void loadChecksRefuseInvalidGroups() {
        assertFails("""
            { "metadata.root": { "package": "demo", "children": [{
              "object.entity": { "name": "Client", "children": [
                { "field.string": { "name": "name" } },
                { "group.members": { "name": "create", "children": [{ "member.field": { "name": "nmae" } }] } }
              ] }
            }] } }
            """, ErrorCode.ERR_GROUP_MEMBER_UNRESOLVED);

        assertFails("""
            { "metadata.root": { "package": "demo", "children": [
              { "object.entity": { "name": "Tracked", "abstract": true, "children": [{ "field.uuid": { "name": "id" } }] } },
              { "object.entity": { "name": "Client", "extends": "Tracked", "children": [
                { "field.string": { "name": "name" } },
                { "group.members": { "name": "create", "extends": "Tracked", "children": [{ "member.field": { "name": "name" } }] } }
              ] } }
            ] } }
            """, ErrorCode.ERR_GROUP_EXTENDS_NOT_GROUP);

        assertFails("""
            { "metadata.root": { "package": "demo", "children": [{
              "object.entity": { "name": "Client", "children": [
                { "field.string": { "name": "name" } },
                { "group.members": { "name": "a", "extends": "Client.b", "children": [{ "member.field": { "name": "name" } }] } },
                { "group.members": { "name": "b", "extends": "Client.a" } }
              ] }
            }] } }
            """, ErrorCode.ERR_GROUP_EXTENDS_CYCLE);

        assertFails("""
            { "metadata.root": { "package": "demo", "children": [{
              "object.entity": { "name": "Client", "children": [
                { "field.string": { "name": "name" } },
                { "field.string": { "name": "note", "@formExclude": true } },
                { "group.members": { "name": "create", "children": [
                  { "member.field": { "name": "name" } },
                  { "member.field": { "name": "note" } }
                ] } }
              ] }
            }] } }
            """, ErrorCode.ERR_GROUP_MEMBER_FORM_EXCLUDED);
    }
}
