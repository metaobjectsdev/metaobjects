package com.metaobjects.metadata.ktx

import com.metaobjects.loader.InMemoryStringSource
import com.metaobjects.loader.LoaderOptions
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.loader.MetaDataSource
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class GroupsKtxTest {
    @Test
    fun `groupViews extension and top-level helper resolve declared, same-field-twice, and default groups`() {
        val opts = LoaderOptions.create(false, false, true)
        val loader = MetaDataLoader(opts, MetaDataLoader.SUBTYPE_MANUAL, "groups-ktx-test")
        loader.init()
        loader.load(
            listOf(
                InMemoryStringSource(
                    """
                    metadata.root:
                      package: shop
                      children:
                        - object.entity:
                            name: Order
                            children:
                              - field.long:
                                  name: id
                                  children:
                                    - view.text: { name: plain }
                                    - view.hotlink: { name: link }
                              - identity.primary: { name: pk, fields: [id], generation: increment }
                              - field.string: { name: orderNumber, required: true, mutability: writeOnce }
                              - field.string: { name: notes }
                              - group: { name: list, views: [id, id.link, orderNumber] }
                    """.trimIndent(),
                    "model.yaml",
                    MetaDataSource.MetaDataFormat.YAML,
                ),
            ),
        )
        val order = loader.metaObjectOrNull("shop::Order")!!
        assertNotNull(order.group("list"))
        assertNull(order.group("missing"))
        assertEquals(listOf("list"), order.groups().map { it.shortName })

        val listEntries = groupViews(order, "list")
        assertEquals(
            listOf(
                Triple("id", "id", "plain"),
                Triple("id.link", "id", "link"),
                Triple("orderNumber", "orderNumber", null),
            ),
            listEntries.map { Triple(it.text(), it.field()?.shortName, it.view()?.shortName) },
        )
        assertEquals(listOf("orderNumber", "notes"), order.groupViews("create").map { it.text() })
        assertEquals(listOf("notes"), order.groupViews("update").map { it.text() })
        assertEquals(listOf("orderNumber"), order.groupViews("choice").map { it.text() })
    }
}
