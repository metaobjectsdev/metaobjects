package com.metaobjects.screens;

import com.metaobjects.ErrorCode;
import com.metaobjects.MetaData;
import com.metaobjects.MetaDataException;
import com.metaobjects.loader.InMemoryStringSource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.MetaDataSource;
import org.junit.Test;

import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

public class GroupsTest {

    private static MetaDataLoader loadYaml(String yaml) {
        LoaderOptions opts = LoaderOptions.create(false, false, true);
        MetaDataLoader loader = new MetaDataLoader(opts, MetaDataLoader.SUBTYPE_MANUAL, "groups-test");
        loader.init();
        loader.load(List.of(new InMemoryStringSource(yaml, "model.yaml", MetaDataSource.MetaDataFormat.YAML)));
        return loader;
    }

    private static List<String> texts(MetaData obj, String name) {
        return MetaGroups.groupViews(obj, name).stream().map(GroupViewEntry::text).toList();
    }

    @Test
    public void groupViewsResolvesSameFieldTwiceInheritedViewValidatorAndDefaults() {
        MetaDataLoader loader = loadYaml("""
metadata.root:
  package: shop
  children:
    - object.entity:
        name: Tracked
        abstract: true
        children:
          - field.long:
              name: id
              children:
                - view.text: { name: plain }
                - view.hotlink: { name: link }
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.timestamp: { name: createdAt, autoSet: onCreate }
          - field.timestamp: { name: updatedAt, autoSet: onUpdate }
          - group:
              name: stamps
              title: Timestamps
              description: Inherited audit stamps.
              views: [createdAt, updatedAt]
    - object.entity:
        name: Order
        extends: Tracked
        children:
          - source.rdb: { table: orders }
          - field.string:
              name: orderNumber
              required: true
              mutability: writeOnce
          - field.string:
              name: email
              children:
                - view.text:
                    name: entry
                    children:
                      - validator.regex: { name: looksLikeEmail, pattern: "^[^@ ]+@[^@ ]+$" }
          - field.string: { name: notes }
          - group: { name: list, title: Orders, views: [id, id.link, orderNumber, email] }
          - group: { name: update, views: [email.entry, notes] }
          - group: { name: compact, extends: Order.list }
    - object.entity:
        name: Widget
        children:
          - source.rdb: { table: widget }
          - field.uuid: id
          - identity.primary: { name: pk, fields: [id], generation: uuid }
          - field.string: { name: code, mutability: writeOnce }
          - field.string: { name: title, required: true, children: [view.text: heading] }
          - field.string: { name: secretToken, secret: true, required: true }
          - field.string: { name: internalNotes, formExclude: true }
          - field.string: { name: computedLabel, mutability: readOnly }
          - field.timestamp: { name: stampedAt, dbDefault: CURRENT_TIMESTAMP }
          - layout.dataGrid: { name: list, columns: [title, code] }
    - object.entity:
        name: OptionalTextOnly
        children:
          - source.rdb: { table: opt_text }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.string: { name: label }
    - object.entity:
        name: NumericOnly
        children:
          - source.rdb: { table: num_only }
          - field.long: id
          - identity.primary: { name: pk, fields: [id], generation: increment }
          - field.int: { name: qty }
""");
        MetaData order = loader.getMetaObjectByName("shop::Order");
        List<GroupViewEntry> listEntries = MetaGroups.groupViews(order, "list");
        assertEquals(4, listEntries.size());
        assertEquals("id", listEntries.get(0).text());
        assertEquals("id", listEntries.get(0).field().getShortName());
        assertEquals("plain", listEntries.get(0).view().getShortName());
        assertEquals("text", listEntries.get(0).view().getSubType());

        assertEquals("id.link", listEntries.get(1).text());
        assertEquals("id", listEntries.get(1).field().getShortName());
        assertEquals("link", listEntries.get(1).view().getShortName());
        assertEquals("hotlink", listEntries.get(1).view().getSubType());

        assertEquals("orderNumber", listEntries.get(2).text());
        assertNull(listEntries.get(2).view());

        assertEquals("email", listEntries.get(3).text());
        assertEquals("entry", listEntries.get(3).view().getShortName());

        List<GroupViewEntry> updateEntries = MetaGroups.groupViews(order, "update");
        MetaData entryView = updateEntries.get(0).view();
        assertNotNull(entryView);
        List<MetaData> validators = MetaGroups.effectiveChildrenInOrder(entryView).stream()
                .filter(c -> "validator".equals(c.getType()))
                .toList();
        assertEquals(1, validators.size());
        assertEquals("regex", validators.get(0).getSubType());
        assertEquals("looksLikeEmail", validators.get(0).getShortName());

        assertEquals(List.of("createdAt", "updatedAt"), texts(order, "stamps"));
        assertEquals(List.of("id", "id.link", "orderNumber", "email"), texts(order, "compact"));
        assertEquals(List.of("orderNumber"), texts(order, "choice"));
        assertEquals(List.of(), texts(order, "unknown"));

        MetaData widget = loader.getMetaObjectByName("shop::Widget");
        assertEquals(List.of("code", "title"), texts(widget, "create"));
        assertEquals(List.of("title"), texts(widget, "update"));
        assertEquals(List.of("title", "code"), texts(widget, "list"));
        assertEquals(List.of("title"), texts(widget, "choice"));
        assertEquals(List.of("label"), texts(loader.getMetaObjectByName("shop::OptionalTextOnly"), "choice"));
        assertEquals(List.of("id"), texts(loader.getMetaObjectByName("shop::NumericOnly"), "choice"));
    }

    @Test
    public void groupValidationReportsUnresolvedExtendsNotGroupAndCycle() {
        try {
            loadYaml("""
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Order
        children:
          - field.long: id
          - field.string:
              name: status
              children:
                - view.text: { name: plain }
          - group: { name: list, views: [missing, status.nope] }
""");
            fail("expected ERR_GROUP_VIEW_UNRESOLVED");
        } catch (MetaDataException ex) {
            assertEquals(ErrorCode.ERR_GROUP_VIEW_UNRESOLVED, ex.getCode().orElse(null));
            assertTrue(ex.getMessage().contains("field of \"Order\""));
            assertTrue(ex.getMessage().contains("\"<field>.<view>\""));
        }

        try {
            loadYaml("""
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Other
        children:
          - field.string: name
    - object.entity:
        name: Client
        children:
          - field.string: name
          - group: { name: list, extends: Other }
""");
            fail("expected ERR_GROUP_EXTENDS_NOT_GROUP");
        } catch (MetaDataException ex) {
            assertEquals(ErrorCode.ERR_GROUP_EXTENDS_NOT_GROUP, ex.getCode().orElse(null));
        }

        try {
            loadYaml("""
metadata.root:
  package: demo
  children:
    - object.entity:
        name: Client
        children:
          - field.string: name
          - group: { name: a, extends: Client.b }
          - group: { name: b, extends: Client.a }
""");
            fail("expected ERR_GROUP_EXTENDS_CYCLE");
        } catch (MetaDataException ex) {
            assertEquals(ErrorCode.ERR_GROUP_EXTENDS_CYCLE, ex.getCode().orElse(null));
        }
    }
}
