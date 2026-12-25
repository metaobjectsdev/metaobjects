package com.metaobjects.metadata.ktx

import com.metaobjects.field.InputMode
import com.metaobjects.loader.InMemoryStringSource
import com.metaobjects.loader.LoaderOptions
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.loader.MetaDataSource
import com.metaobjects.screens.GroupViewActionKind
import com.metaobjects.screens.GroupViewEntryKind
import com.metaobjects.screens.MetaGroup
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class GroupFourWordsKtxTest {
    @Test
    fun `groupViews and groupSettableFields open sections and resolve relationships, actions, and confirm`() {
        val opts = LoaderOptions.create(false, false, true)
        val loader = MetaDataLoader(opts, MetaDataLoader.SUBTYPE_MANUAL, "group-four-words-ktx")
        loader.init()
        loader.load(
            listOf(
                InMemoryStringSource(
                    """
                    metadata.root:
                      package: shop
                      children:
                        - object.entity:
                            name: Customer
                            children:
                              - source.rdb: { name: tbl, table: customers }
                              - field.long: id
                              - identity.primary: { name: pk, fields: [id], generation: increment }
                              - field.string: name
                              - group: { name: contact, views: [name] }
                        - object.entity:
                            name: Order
                            children:
                              - source.rdb: { name: tbl, table: orders }
                              - field.long: id
                              - identity.primary: { name: pk, fields: [id], generation: increment }
                              - field.string: { name: orderNumber, mutability: writeOnce }
                              - field.string: notes
                              - field.enum:
                                  name: status
                                  values: [draft, placed, cancelled]
                                  default: draft
                                  children:
                                    - transition.action: { name: cancel, from: [draft, placed], to: cancelled, confirm: true }
                              - relationship.association: { name: customer, objectRef: Customer, cardinality: one }
                              - group: { name: core, views: [orderNumber, notes] }
                              - group: { name: list, views: [id, core, customer.contact, cancel, create] }
                              - group: { name: create, views: [core] }
                              - group: { name: update, views: [core, customer.contact] }
                    """.trimIndent(),
                    "model.yaml",
                    MetaDataSource.MetaDataFormat.YAML,
                ),
            ),
        )
        val order = loader.metaObjectOrNull("shop::Order")!!
        val list = order.groupViews("list")
        assertEquals(
            listOf(
                Pair("id", GroupViewEntryKind.FIELD),
                Pair("orderNumber", GroupViewEntryKind.FIELD),
                Pair("notes", GroupViewEntryKind.FIELD),
                Pair("customer.contact", GroupViewEntryKind.RELATIONSHIP_GROUP),
                Pair("cancel", GroupViewEntryKind.ACTION),
                Pair("create", GroupViewEntryKind.ACTION),
            ),
            list.map { Pair(it.text(), it.kind()) },
        )
        assertEquals(GroupViewActionKind.TRANSITION, list[4].actionKind())
        assertEquals(true, list[4].action()!!.getMetaAttr(MetaGroup.ATTR_CONFIRM).value)
        assertEquals(listOf("orderNumber", "notes"), groupSettableFields(order, InputMode.CREATE).map { it.shortName })
        assertEquals(listOf("notes"), order.groupSettableFields(InputMode.UPDATE).map { it.shortName })
    }
}
