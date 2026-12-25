/*
 * Copyright 2003 Doug Mealing LLC dba Meta Objects
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
package com.metaobjects.screens;

import com.metaobjects.ErrorCode;
import com.metaobjects.MetaData;
import com.metaobjects.MetaDataException;
import com.metaobjects.field.InputMode;
import com.metaobjects.loader.InMemoryStringSource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.MetaDataSource;
import com.metaobjects.object.MetaObject;
import org.junit.Test;

import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * Behaviour tests for ADR-0075 build 5: relationship, relationship.group, nested sections,
 * actions (transition.action, operation.command, create/update/delete), @confirm,
 * groupViews flattening, groupSettableFields, ERR_GROUP_VIEW_AMBIGUOUS and ERR_GROUP_NESTING_CYCLE.
 */
public class GroupFourWordsTest {

    private static final String SHOP_YAML = """
metadata.root:
  package: shop
  children:
    - object.entity:
        name: Customer
        children:
          - source.rdb: { name: tbl, table: customers }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.string: { name: name, required: true }
          - field.string: email
          - group: { name: contact, title: Contact, views: [name, email] }
    - object.entity:
        name: LineItem
        children:
          - source.rdb: { name: tbl, table: line_items }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.long: orderId
          - identity.reference: { name: fkOrder, fields: [orderId], references: Order }
          - field.string: sku
          - group: { name: brief, views: [sku] }
    - object.entity:
        name: Order
        children:
          - source.rdb: { name: tbl, table: orders }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.string: { name: orderNumber, required: true, mutability: writeOnce }
          - field.long: customerId
          - identity.reference: { name: fkCustomer, fields: [customerId], references: Customer }
          - field.string: notes
          - field.timestamp: { name: createdAt, autoSet: onCreate }
          - field.timestamp: { name: updatedAt, autoSet: onUpdate }
          - field.enum:
              name: status
              values: [draft, placed, shipped, cancelled]
              default: draft
              children:
                - transition.action: { name: ship, from: [placed], to: shipped }
                - transition.action: { name: cancel, from: [draft, placed], to: cancelled, confirm: true }
          - relationship.association: { name: customer, objectRef: Customer, cardinality: one }
          - relationship.composition: { name: items, objectRef: LineItem, cardinality: many }
          - group: { name: core, title: Core, views: [orderNumber, customerId] }
          - group: { name: stamps, title: Timestamps, views: [createdAt, updatedAt] }
          - group: { name: details, title: Details, views: [core, notes] }
          - group: { name: list, views: [id, core, customer, ship, cancel, refund, create] }
          - group: { name: view, views: [details, stamps, customer.contact, items, items.brief, update, delete] }
          - group: { name: create, views: [core, notes, items] }
          - group: { name: update, views: [details, orderNumber, stamps, customer.contact, items, ship] }
    - object.entity:
        name: OrderExtended
        extends: Order
        children:
          - source.rdb: { name: tbl, role: primary, table: orders }
          - source.rdb: { name: readView, role: replica, kind: view, view: v_order_extended }
          - field.string:
              name: customerName
              children:
                - origin.passthrough: { name: fromCustomer, from: Customer.name, via: Order.customer }
          - group: { name: list, views: [id, customerName, stamps, ship, cancel, refund, create] }
    - api.operational:
        name: shopApi
        children:
          - operation.command: { name: cancel, objectRef: Order, transitions: [cancel], confirm: true }
          - operation.command: { name: refund, objectRef: Order, confirm: true }
""";

    private static MetaDataLoader loadYaml(String yaml) {
        LoaderOptions opts = LoaderOptions.create(false, false, true);
        MetaDataLoader loader = new MetaDataLoader(opts, MetaDataLoader.SUBTYPE_MANUAL, "group-four-words-test");
        loader.init();
        loader.load(List.of(new InMemoryStringSource(yaml, "model.yaml", MetaDataSource.MetaDataFormat.YAML)));
        return loader;
    }

    @Test
    public void groupViewsFlattensSectionsAndResolvesRelationshipsActionsAndConfirm() {
        MetaDataLoader loader = loadYaml(SHOP_YAML);
        MetaObject order = loader.getMetaObjectByName("shop::Order");

        List<GroupViewEntry> list = MetaGroups.groupViews(order, "list");
        assertEquals(
                List.of("id", "orderNumber", "customerId", "customer", "ship", "cancel", "refund", "create"),
                list.stream().map(GroupViewEntry::text).toList());
        assertEquals(GroupViewEntryKind.FIELD, list.get(1).kind());
        assertEquals("core", list.get(1).section().getShortName());
        assertEquals(GroupViewEntryKind.RELATIONSHIP, list.get(3).kind());
        assertEquals("customer", list.get(3).relationship().getShortName());
        assertEquals(GroupViewEntryKind.ACTION, list.get(4).kind());
        assertEquals(GroupViewActionKind.TRANSITION, list.get(4).actionKind());
        assertFalse(list.get(4).action().hasMetaAttr(MetaGroup.ATTR_CONFIRM));
        assertEquals(GroupViewActionKind.COMMAND, list.get(5).actionKind());
        assertEquals(Boolean.TRUE, list.get(5).action().getMetaAttr(MetaGroup.ATTR_CONFIRM).getValue());
        assertEquals(GroupViewActionKind.COMMAND, list.get(6).actionKind());
        assertEquals(Boolean.TRUE, list.get(6).action().getMetaAttr(MetaGroup.ATTR_CONFIRM).getValue());
        assertEquals(GroupViewActionKind.BUILTIN, list.get(7).actionKind());
        assertNull(list.get(7).action());

        List<GroupViewEntry> view = MetaGroups.groupViews(order, "view");
        assertEquals(
                List.of("orderNumber", "customerId", "notes", "createdAt", "updatedAt",
                        "customer.contact", "items", "items.brief", "update", "delete"),
                view.stream().map(GroupViewEntry::text).toList());
        GroupViewEntry relGroup = view.get(5);
        assertEquals(GroupViewEntryKind.RELATIONSHIP_GROUP, relGroup.kind());
        assertEquals("customer", relGroup.relationship().getShortName());
        assertNotNull(relGroup.targetGroup());
        assertEquals("contact", relGroup.targetGroup().getShortName());
        assertEquals("Customer", relGroup.targetGroup().getParent().getShortName());

        MetaObject ext = loader.getMetaObjectByName("shop::OrderExtended");
        List<GroupViewEntry> extList = MetaGroups.groupViews(ext, "list");
        assertEquals(
                List.of("id", "customerName", "createdAt", "updatedAt", "ship", "cancel", "refund", "create"),
                extList.stream().map(GroupViewEntry::text).toList());
        assertEquals(GroupViewActionKind.COMMAND, extList.get(6).actionKind());
    }

    @Test
    public void groupSettableFieldsCountsSectionFieldsAndAllowsToManyInForms() {
        MetaDataLoader loader = loadYaml(SHOP_YAML);
        MetaObject order = loader.getMetaObjectByName("shop::Order");

        assertEquals(
                List.of("orderNumber", "customerId", "notes"),
                MetaGroups.groupSettableFields(order, InputMode.CREATE).stream().map(MetaData::getShortName).toList());
        assertEquals(
                List.of("customerId", "notes"),
                MetaGroups.groupSettableFields(order, InputMode.UPDATE).stream().map(MetaData::getShortName).toList());
    }

    @Test
    public void validationReportsAmbiguousEntriesAndNestingCycles() {
        try {
            loadYaml("""
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Order
        children:
          - field.long: id
          - field.string: stamps
          - group: { name: stamps, views: [id] }
          - group: { name: list, views: [stamps] }
""");
            fail("expected ERR_GROUP_VIEW_AMBIGUOUS");
        } catch (MetaDataException ex) {
            assertEquals(ErrorCode.ERR_GROUP_VIEW_AMBIGUOUS, ex.getCode().orElse(null));
            assertTrue(ex.getMessage().contains("field \"stamps\", group \"stamps\""));
        }

        try {
            loadYaml("""
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Order
        children:
          - field.long: id
          - group: { name: a, views: [b] }
          - group: { name: b, views: [a] }
""");
            fail("expected ERR_GROUP_NESTING_CYCLE");
        } catch (MetaDataException ex) {
            assertEquals(ErrorCode.ERR_GROUP_NESTING_CYCLE, ex.getCode().orElse(null));
            assertTrue(ex.getMessage().contains("Order.a -> Order.b -> Order.a"));
        }
    }

    @Test
    public void confirmRejectsBadTypeOnCommandAndIsUnknownOnQuery() {
        try {
            LoaderOptions opts = LoaderOptions.create(false, false, true);
            MetaDataLoader loader = new MetaDataLoader(opts, MetaDataLoader.SUBTYPE_MANUAL, "confirm-bad-cmd");
            loader.init();
            loader.load(List.of(new InMemoryStringSource("""
                {
                  "metadata": {
                    "package": "demo",
                    "children": [
                      { "object": { "subType": "entity", "name": "Order", "children": [ { "field": { "subType": "long", "name": "id" } } ] } },
                      { "api": { "subType": "operational", "name": "shopApi", "children": [ { "operation": { "subType": "command", "name": "refund", "objectRef": "Order", "confirm": "yes" } } ] } }
                    ]
                  }
                }
                """, "bad-cmd.json", MetaDataSource.MetaDataFormat.JSON)));
            fail("expected ERR_BAD_ATTR_VALUE");
        } catch (MetaDataException ex) {
            assertEquals(ErrorCode.ERR_BAD_ATTR_VALUE, ex.getCode().orElse(null));
        }

        try {
            loadYaml("""
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Order
        children:
          - field.long: id
    - api.operational:
        name: shopApi
        children:
          - operation.query: { name: findOrders, objectRef: Order, confirm: true }
""");
            fail("expected ERR_UNKNOWN_ATTR");
        } catch (MetaDataException ex) {
            assertEquals(ErrorCode.ERR_UNKNOWN_ATTR, ex.getCode().orElse(null));
        }
    }
}
