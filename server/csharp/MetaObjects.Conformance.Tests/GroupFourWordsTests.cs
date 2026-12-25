// Behaviour tests for ADR-0075 build 5: relationships, relationship.group, nested sections,
// actions (transition.action, operation.command, create/update/delete), @confirm,
// groupViews flattening, groupSettableFields, ERR_GROUP_VIEW_AMBIGUOUS and ERR_GROUP_NESTING_CYCLE.

using MetaObjects.Core.Field;
using MetaObjects.Loader;
using MetaObjects.Meta;
using MetaObjects.Presentation.Screens;
using Xunit;
using static MetaObjects.Presentation.Screens.ScreensConstants;

namespace MetaObjects.Conformance.Tests;

public class GroupFourWordsTests
{
    private const string ShopYaml = """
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

    private static LoadResult LoadYaml(string yaml) =>
        new MetaDataLoader(FullCoreRegistry.Compose(), strict: true)
            .Load([new InMemoryStringSource(yaml, id: "model.yaml", format: MetaDataFormat.Yaml)]);

    private static MetaData GetObj(MetaRoot root, string name) =>
        root.OwnChildren().First(c => c.Type == "object" && c.Name == name);

    [Fact]
    public void GroupViews_flattens_sections_and_resolves_relationships_actions_and_confirm()
    {
        var result = LoadYaml(ShopYaml);
        Assert.Empty(result.Errors);

        var order = GetObj(result.Root, "Order");
        var list = MetaGroups.GroupViews(order, "list");
        Assert.Equal(
            [
                ("id", GroupViewEntryKind.Field, (GroupViewActionKind?)null, (string?)null),
                ("orderNumber", GroupViewEntryKind.Field, null, "core"),
                ("customerId", GroupViewEntryKind.Field, null, "core"),
                ("customer", GroupViewEntryKind.Relationship, null, null),
                ("ship", GroupViewEntryKind.Action, GroupViewActionKind.Transition, null),
                ("cancel", GroupViewEntryKind.Action, GroupViewActionKind.Command, null),
                ("refund", GroupViewEntryKind.Action, GroupViewActionKind.Command, null),
                ("create", GroupViewEntryKind.Action, GroupViewActionKind.Builtin, null),
            ],
            list.Select(e => (e.Text, e.Kind, e.ActionKind, e.Section?.Name)).ToList());

        Assert.Equal(true, list.First(e => e.Text == "cancel").Action?.Attr(ACTION_ATTR_CONFIRM));
        Assert.Null(list.First(e => e.Text == "ship").Action?.Attr(ACTION_ATTR_CONFIRM));
        Assert.Equal(true, list.First(e => e.Text == "refund").Action?.Attr(ACTION_ATTR_CONFIRM));

        var view = MetaGroups.GroupViews(order, "view");
        Assert.Equal(
            [
                ("orderNumber", GroupViewEntryKind.Field, "core"),
                ("customerId", GroupViewEntryKind.Field, "core"),
                ("notes", GroupViewEntryKind.Field, "details"),
                ("createdAt", GroupViewEntryKind.Field, "stamps"),
                ("updatedAt", GroupViewEntryKind.Field, "stamps"),
                ("customer.contact", GroupViewEntryKind.RelationshipGroup, null),
                ("items", GroupViewEntryKind.Relationship, null),
                ("items.brief", GroupViewEntryKind.RelationshipGroup, null),
                ("update", GroupViewEntryKind.Action, null),
                ("delete", GroupViewEntryKind.Action, null),
            ],
            view.Select(e => (e.Text, e.Kind, e.Section?.Name)).ToList());
        var relGroup = view.First(e => e.Text == "customer.contact");
        Assert.Equal("customer", relGroup.Relationship?.Name);
        Assert.Equal("contact", relGroup.TargetGroup?.Name);
        Assert.Equal("Customer", relGroup.TargetGroup?.Parent?.Name);

        var ext = GetObj(result.Root, "OrderExtended");
        var extList = MetaGroups.GroupViews(ext, "list");
        Assert.Equal(
            ["id", "customerName", "createdAt", "updatedAt", "ship", "cancel", "refund", "create"],
            extList.Select(e => e.Text).ToList());
        Assert.Equal(GroupViewActionKind.Command, extList.First(e => e.Text == "refund").ActionKind);
    }

    [Fact]
    public void GroupSettableFields_counts_section_fields_and_allows_to_many_in_forms()
    {
        var result = LoadYaml(ShopYaml);
        Assert.Empty(result.Errors);
        var order = GetObj(result.Root, "Order");

        Assert.Equal(
            ["orderNumber", "customerId", "notes"],
            MetaGroups.GroupSettableFields(order, InputMode.Create).Select(f => f.Name).ToList());
        Assert.Equal(
            ["customerId", "notes"],
            MetaGroups.GroupSettableFields(order, InputMode.Update).Select(f => f.Name).ToList());
    }

    [Fact]
    public void Validation_reports_ambiguous_entries_and_nesting_cycles()
    {
        var ambig = LoadYaml("""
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
        Assert.Equal([ErrorCode.ERR_GROUP_VIEW_AMBIGUOUS], ambig.Errors.Select(e => e.Code).ToList());
        Assert.Contains("field \"stamps\", group \"stamps\"", ambig.Errors[0].Message);

        var cycle = LoadYaml("""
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
        Assert.Equal([ErrorCode.ERR_GROUP_NESTING_CYCLE], cycle.Errors.Select(e => e.Code).ToList());
        Assert.Contains("Order.a -> Order.b -> Order.a", cycle.Errors[0].Message);
    }

    [Fact]
    public void Confirm_rejects_bad_type_on_command_and_is_unknown_on_query()
    {
        var loader = new MetaDataLoader(FullCoreRegistry.Compose(), strict: true);
        var badCmd = loader.Load([
            new InMemoryStringSource(
                """
                {
                  "metadata": {
                    "package": "demo",
                    "children": [
                      { "object": { "subType": "entity", "name": "Order", "children": [ { "field": { "subType": "long", "name": "id" } } ] } },
                      { "api": { "subType": "operational", "name": "shopApi", "children": [ { "operation": { "subType": "command", "name": "refund", "objectRef": "Order", "confirm": "yes" } } ] } }
                    ]
                  }
                }
                """,
                id: "bad-cmd.json",
                format: MetaDataFormat.Json)
        ]);
        Assert.Equal([ErrorCode.ERR_BAD_ATTR_VALUE], badCmd.Errors.Select(e => e.Code).ToList());

        var badQuery = LoadYaml("""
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
        Assert.Equal([ErrorCode.ERR_UNKNOWN_ATTR], badQuery.Errors.Select(e => e.Code).ToList());
    }
}
