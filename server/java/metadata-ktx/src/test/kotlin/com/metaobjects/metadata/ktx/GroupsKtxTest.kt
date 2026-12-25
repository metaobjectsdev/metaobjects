package com.metaobjects.metadata.ktx

import com.metaobjects.loader.LoaderOptions
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.loader.InMemoryStringSource
import com.metaobjects.loader.MetaDataSource
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class GroupsKtxTest {
    @Test
    fun `groupMembers extension and top-level helper resolve declared and default groups`() {
        val opts = LoaderOptions.create(false, false, true)
        val loader = MetaDataLoader(opts, MetaDataLoader.SUBTYPE_MANUAL, "groups-ktx-test")
        loader.init()
        loader.load(
            listOf(
                InMemoryStringSource(
                    """
                    {
                      "metadata.root": {
                        "package": "demo",
                        "children": [
                          {
                            "object.entity": {
                              "name": "Client",
                              "children": [
                                { "field.uuid": { "name": "id" } },
                                { "field.string": { "name": "name" } },
                                { "field.string": { "name": "site" } },
                                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "uuid" } },
                                { "group.members": { "name": "create", "children": [
                                  { "member.field": { "name": "name" } },
                                  { "member.field": { "name": "site" } }
                                ] } },
                                { "group.members": { "name": "view", "extends": "Client.create", "children": [
                                  { "member.field": { "name": "id" } }
                                ] } }
                              ]
                            }
                          }
                        ]
                      }
                    }
                    """.trimIndent(),
                    "model.json",
                    MetaDataSource.MetaDataFormat.JSON,
                ),
            ),
        )
        val client = loader.metaObjectOrNull("demo::Client")!!
        assertNotNull(client.group("create"))
        assertNull(client.group("missing"))
        assertEquals(listOf("create", "view"), client.groups().map { it.shortName })
        assertEquals(listOf("name", "site"), groupMembers(client, "create"))
        assertEquals(listOf("name", "site"), client.groupMembers("update"))
        assertEquals(listOf("name", "site", "id"), client.groupMembers("view"))
        assertEquals(listOf("id", "name", "site"), client.groupMembers("list"))
    }
}
