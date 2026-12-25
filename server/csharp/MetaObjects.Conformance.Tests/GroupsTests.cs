using MetaObjects.Loader;
using MetaObjects.Meta;
using MetaObjects.Presentation.Screens;
using Xunit;

namespace MetaObjects.Conformance.Tests;

public sealed class GroupsTests
{
    private static LoadResult LoadYaml(string yaml) =>
        new MetaDataLoader(FullCoreRegistry.Compose(), strict: true)
            .Load([new InMemoryStringSource(yaml, id: "model.yaml", format: MetaDataFormat.Yaml)]);

    private static MetaData GetObj(MetaRoot root, string name) =>
        root.OwnChildren().First(c => c.Type == "object" && c.Name == name);

    [Fact]
    public void GroupViews_same_field_twice_inherited_view_validator_and_defaults()
    {
        var result = LoadYaml("""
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
        Assert.Empty(result.Errors);
        var order = GetObj(result.Root, "Order");

        var listEntries = MetaGroups.GroupViews(order, "list");
        Assert.Equal(
            [
                ("id", "id", "plain", "text"),
                ("id.link", "id", "link", "hotlink"),
                ("orderNumber", "orderNumber", null, null),
                ("email", "email", "entry", "text"),
            ],
            listEntries.Select(e => (e.Text, e.Field?.Name, e.View?.Name, e.View?.SubType)).ToList());

        var updateEntries = MetaGroups.GroupViews(order, "update");
        var entryView = updateEntries[0].View;
        Assert.NotNull(entryView);
        var validators = entryView!.Children().Where(c => c.Type == "validator").ToList();
        Assert.Single(validators);
        Assert.Equal("regex", validators[0].SubType);
        Assert.Equal("looksLikeEmail", validators[0].Name);

        Assert.Equal(["createdAt", "updatedAt"], MetaGroups.GroupViews(order, "stamps").Select(e => e.Text).ToList());
        Assert.Equal(["id", "id.link", "orderNumber", "email"], MetaGroups.GroupViews(order, "compact").Select(e => e.Text).ToList());
        Assert.Equal(["orderNumber"], MetaGroups.GroupViews(order, "choice").Select(e => e.Text).ToList());
        Assert.Empty(MetaGroups.GroupViews(order, "unknown"));

        var widget = GetObj(result.Root, "Widget");
        Assert.Equal(["code", "title"], MetaGroups.GroupViews(widget, "create").Select(e => e.Text).ToList());
        Assert.Equal(["title"], MetaGroups.GroupViews(widget, "update").Select(e => e.Text).ToList());
        Assert.Equal(["title", "code"], MetaGroups.GroupViews(widget, "list").Select(e => e.Text).ToList());
        Assert.Equal(["title"], MetaGroups.GroupViews(widget, "choice").Select(e => e.Text).ToList());
        Assert.Equal(["label"], MetaGroups.GroupViews(GetObj(result.Root, "OptionalTextOnly"), "choice").Select(e => e.Text).ToList());
        Assert.Equal(["id"], MetaGroups.GroupViews(GetObj(result.Root, "NumericOnly"), "choice").Select(e => e.Text).ToList());
    }

    [Fact]
    public void GroupValidation_reports_unresolved_extends_not_group_and_cycle()
    {
        var unresolved = LoadYaml("""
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
          - group: { name: stamps, views: [id] }
          - group: { name: list, views: [missing, status.nope, stamps] }
""");
        Assert.Equal(
            [ErrorCode.ERR_GROUP_VIEW_UNRESOLVED, ErrorCode.ERR_GROUP_VIEW_UNRESOLVED, ErrorCode.ERR_GROUP_VIEW_UNRESOLVED],
            unresolved.Errors.Select(e => e.Code).ToList());
        foreach (var err in unresolved.Errors)
        {
            Assert.Contains("field of \"Order\"", err.Message);
            Assert.Contains("\"<field>.<view>\"", err.Message);
        }

        var notGroup = LoadYaml("""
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
        Assert.Equal([ErrorCode.ERR_GROUP_EXTENDS_NOT_GROUP], notGroup.Errors.Select(e => e.Code).ToList());

        var cycle = LoadYaml("""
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
        Assert.Equal([ErrorCode.ERR_GROUP_EXTENDS_CYCLE], cycle.Errors.Select(e => e.Code).ToList());
    }
}
