// The systems provider's model rules (MetaObjects/Core/Systems/SystemsRules.cs): the edges the
// Quillhaven corpus (fixtures/systems-conformance/, stage "verify") does not reach — weekly and
// monthly promises, cron's either-day rule, a schedule with no one meaning, a stub system and a
// model with no system at all. Mirrors the TS test/systems-rules.test.ts case for case, except the
// imported-API case, which the corpus's rules arm holds (a repository loads contract packages whose
// APIs have no provider in sight).

using MetaObjects.Core.Systems;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Conformance.Tests;

public class SystemsRulesTests
{
    private sealed record Shape(
        string? Schedule = null, string? Frequency = null, string? AvailableBy = null, string Op = "export", bool Carries = true);

    private static string Model(Shape? shape = null)
    {
        var s = shape ?? new Shape();
        var by = s.AvailableBy is null ? "" : $"\n              availableBy: \"{s.AvailableBy}\"";
        return $$"""
            metadata:
              package: acme
              children:
                - system.software:
                    name: Parcels
                    children:
                      - resource.rdb:
                          name: db
                          schemas: [reporting]
                      - resource.objectStore:
                          name: drops{{(s.Carries ? "\n              carries: [Feed]" : "")}}
                      - role.service:
                          name: exporter
                          children:
                            - grant.rdb:
                                resource: db
                                schema: reporting
                                access: read
                                maintain: true
                      - app.job:
                          name: feedJob
                          runsAs: exporter
                          schedule: "{{s.Schedule ?? "0 2 * * *"}}"
                          extracts: Line
                          provides: [Feed]
                - object.value:
                    name: Row
                    children:
                      - field.string: { name: code }
                      - field.int: { name: count }
                - object.projection:
                    name: Line
                    children:
                      - source.rdb:
                          resource: Parcels.db
                          schema: reporting
                          kind: materializedView
                          materializedView: line
                      - field.string: { name: code }
                      - field.int: { name: count }
                - api.batch:
                    name: Feed
                    children:
                      - operation.{{s.Op}}:
                          name: lines
                          {{(s.Op == "export" ? "outputRef" : "inputRef")}}: Row
                          frequency: {{s.Frequency ?? "daily"}}{{by}}
                          children:
                            - binding.file:
                                transport: sftp
                                path: lines/
                                fileName: "lines-{date}.csv"
                                format: csv
            """;
    }

    private static MetaRoot Load(string yaml)
    {
        var res = new MetaDataLoader(FullCoreRegistry.Compose(), strict: true)
            .Load([new InMemoryStringSource(yaml, id: "model.yaml", MetaDataFormat.Yaml)]);
        Assert.Empty(res.Errors.Select(e => $"{e.CodeName}: {e.Message}"));
        return (MetaRoot)res.Root;
    }

    private static readonly IModelRule[] Rules = [SystemsRules.ApisRule, SystemsRules.ExtractsRule, SystemsRules.SchedulesRule, SystemsRules.SecurityRule, SystemsRules.TriggersRule];

    private static List<string> Codes(MetaRoot root) =>
        Rules.SelectMany(r => r.Check(root, ModelRuleContext.Empty)).Select(f => f.Code).ToList();

    [Fact]
    public void The_systems_provider_registers_apis_extracts_schedules_and_security_in_that_order() =>
        Assert.Equal(
            ["apis", "extracts", "schedules", "security", "triggers"],
            Load(Model()).ModelRules.Where(r => r.ProviderId == SystemsMetaDataProvider.ProviderId).Select(r => r.Rule.Id).ToList());

    [Fact]
    public void A_model_that_keeps_every_promise_finds_nothing() => Assert.Empty(Codes(Load(Model())));

    public static TheoryData<string, string, string?, string, string, bool> ScheduleCases => new()
    {
        { "weekly by Mon 06:00, run Mondays at 05:00", "weekly", "Mon 06:00", "0 5 * * 1", "export", true },
        { "weekly by Mon 06:00, run Mondays at 07:00", "weekly", "Mon 06:00", "0 7 * * 1", "export", false },
        { "weekly by Wed 06:00, run Tuesdays", "weekly", "Wed 06:00", "0 23 * * 2", "export", true },
        { "weekly, no time, run Sundays", "weekly", null, "0 23 * * 7", "export", true },
        { "weekly, run on the 1st of the month", "weekly", null, "0 1 1 * *", "export", false },
        { "monthly by 1 06:00, run on the 1st at 05:00", "monthly", "1 06:00", "0 5 1 * *", "export", true },
        { "monthly by 3 06:00, run on the 2nd", "monthly", "3 06:00", "0 9 2 * *", "export", true },
        { "monthly, run on the 31st", "monthly", null, "0 1 31 * *", "export", false },
        { "monthly, run on the 28th", "monthly", null, "0 1 28 * *", "export", true },
        { "monthly, run in January only", "monthly", null, "0 1 1 1 *", "export", false },
        // Both day fields restricted: cron runs on either, so the 1st OR any Monday.
        { "daily, the 1st or Mondays", "daily", null, "0 1 1 * 1", "export", false },
        { "weekly, the 1st or Mondays", "weekly", null, "0 1 1 * 1", "export", true },
        { "hourly by :30, run at :15", "hourly", ":30", "15 * * * *", "export", true },
        { "hourly by :10, run at :15", "hourly", ":10", "15 * * * *", "export", false },
        { "hourly, every other hour", "hourly", null, "0 */2 * * *", "export", false },
        { "daily by 03:00, run twice, the first before", "daily", "03:00", "0 2,14 * * *", "export", true },
        { "an import, daily, run weekly", "daily", null, "0 2 * * 1", "import", false },
        { "an import, weekly, run daily", "weekly", null, "0 2 * * *", "import", true },
    };

    [Theory]
    [MemberData(nameof(ScheduleCases))]
    public void Schedules(string name, string frequency, string? availableBy, string schedule, string op, bool keeps)
    {
        _ = name;
        var got = Codes(Load(Model(new Shape(schedule, frequency, availableBy, op))));
        Assert.Equal(keeps ? [] : [SystemsRules.ERR_SCHEDULE_BREAKS_PROMISE], got);
    }

    [Fact]
    public void A_schedule_with_no_one_meaning_is_not_judged() =>
        Assert.Empty(Codes(Load(Model(new Shape(Schedule: "not a cron", Frequency: "hourly")))));

    [Fact]
    public void A_broken_promise_says_which_and_why()
    {
        var found = SystemsRules.SchedulesRule.Check(Load(Model(new Shape(Schedule: "0 4 * * *", AvailableBy: "03:00"))), ModelRuleContext.Empty).Single();
        Assert.Equal(
            "job \"acme::Parcels.feedJob\" runs on \"0 4 * * *\", and export \"acme::Feed.lines\" promises a file daily, by 03:00 UTC: it does not run by 03:00 every day. Change the schedule or the promise.",
            found.Message);
        Assert.Equal("feedJob", found.Node?.Name);
    }

    private static string ViaGroup(string grant) =>
        System.Text.RegularExpressions.Regex.Replace(
            Model(),
            @"          - role\.service:[\s\S]*?maintain: true\n",
            "          - role.group:\n" +
            "              name: support\n" +
            "              children:\n" +
            "                - grant.rdb:\n" +
            "                    resource: db\n" +
            "                    schema: reporting\n" +
            grant + "\n" +
            "          - role.service:\n" +
            "              name: exporter\n" +
            "              memberOf: [support]\n");

    [Fact]
    public void A_grant_the_jobs_role_holds_through_a_group_counts() =>
        Assert.Empty(Codes(Load(ViaGroup("                    access: read\n                    maintain: true"))));

    [Fact]
    public void A_group_grant_with_no_maintain_leaves_a_materialized_view_unrefreshed_not_ungranted()
    {
        var found = SystemsRules.ExtractsRule.Check(Load(ViaGroup("                    access: read")), ModelRuleContext.Empty).ToList();
        Assert.Equal([SystemsRules.WARN_MATVIEW_NEVER_REFRESHED], found.Select(f => f.Code).ToList());
        Assert.Equal(
            "job \"acme::Parcels.feedJob\" extracts the materialized view \"acme::Line\", and its role \"acme::Parcels.exporter\" may not refresh it (no grant on resource \"acme::Parcels.db\" (schema reporting) with @maintain: true or @access: owner), so the job reads it as last refreshed. Add @maintain: true to the grant if the job should refresh it first.",
            found[0].Message);
    }

    [Fact]
    public void A_grant_held_through_a_group_of_a_group_counts_and_a_membership_cycle_ends()
    {
        var yaml = ViaGroup("                    access: owner")
            .Replace("memberOf: [support]", "memberOf: [staff]")
            .Replace("          - role.service:", "          - role.group:\n              name: staff\n              memberOf: [support]\n          - role.service:")
            .Replace("name: support\n", "name: support\n              memberOf: [staff]\n");
        Assert.Empty(Codes(Load(yaml)));
    }

    [Fact]
    public void A_batch_API_nothing_carries_is_ERR_API_NOT_CARRIED_at_the_providing_app()
    {
        var found = SystemsRules.ApisRule.Check(Load(Model(new Shape(Carries: false))), ModelRuleContext.Empty).ToList();
        Assert.Equal([SystemsRules.ERR_API_NOT_CARRIED], found.Select(f => f.Code).ToList());
        Assert.Equal("feedJob", found[0].Node?.Name);
        Assert.Equal(
            "app \"acme::Parcels.feedJob\" provides api.batch \"acme::Feed\", and no resource of system \"acme::Parcels\" carries it. Name it in the @carries of the resource.objectStore its files sit in.",
            found[0].Message);
    }

    [Fact]
    public void An_API_no_app_provides_names_the_attribute_to_fix()
    {
        var found = SystemsRules.ApisRule.Check(Load(Model().Replace("provides: [Feed]", "provides: []")), ModelRuleContext.Empty).ToList();
        Assert.Equal(
            ["api.batch \"acme::Feed\" has no provider: no app names it in @provides. Add it to the @provides of the app that serves it."],
            found.Select(f => f.Message).ToList());
    }

    [Fact]
    public void A_system_that_declares_no_resource_is_known_by_its_contract_and_not_judged()
    {
        const string yaml = """
            metadata:
              package: broker
              children:
                - system.software:
                    name: Brokerage
                    children:
                      - app.service: { name: intake, provides: [Intake] }
                - object.value:
                    name: Filing
                    children:
                      - field.string: { name: ref }
                - api.batch:
                    name: Intake
                    children:
                      - operation.import:
                          name: filings
                          inputRef: Filing
                          frequency: daily
                          children:
                            - binding.file: { transport: sftp, path: in/, fileName: "f-{date}.csv", format: csv }
            """;
        Assert.Empty(Codes(Load(yaml)));
    }

    [Fact]
    public void A_model_whose_own_sources_declare_no_system_runs_no_provider_check()
    {
        const string yaml = """
            metadata:
              package: shop
              children:
                - object.value:
                    name: Quote
                    children:
                      - field.string: { name: sku }
                - api.operational:
                    name: Pricing
                    children:
                      - operation.query:
                          name: quote
                          outputRef: Quote
                          children:
                            - binding.rest: { method: GET, path: /quote }
            """;
        Assert.Empty(Codes(Load(yaml)));
    }

    [Theory]
    [InlineData("0 0 */2 * 1", "cron implementations disagree on whether \"*/2\" and \"1\" must both match or either may: list the days instead of stepping over \"*\"")]
    [InlineData("0 22-2 * * *", "\"22-2\" ends before it starts")]
    [InlineData("5/15 * * * *", "cron implementations read \"5/15\", a step on a single value, differently: write the range (5-59/15)")]
    [InlineData("0 2 * *", "it has 4 fields, and a schedule is a five-field cron expression")]
    [InlineData("", "it has 1 field, and a schedule is a five-field cron expression")]
    [InlineData("0 24 * * *", "hour 24 is outside 0 to 23")]
    [InlineData("*/0 * * * *", "\"*/0\" steps by 0")]
    // A number too long for any integer is still a value, written as TypeScript's Number() writes it.
    [InlineData("0 0 99999999999999999999999999999 * *", "day of month 1e+29 is outside 1 to 31")]
    [InlineData("0 0 12345678901234567890 * *", "day of month 12345678901234567000 is outside 1 to 31")]
    [InlineData("0 0 123456789012345678901234 * *", "day of month 1.2345678901234569e+23 is outside 1 to 31")]
    [InlineData("0 99999999999999999999 * * *", "hour 100000000000000000000 is outside 0 to 23")]
    [InlineData("0 0 1/99999999999999999999999999999 * *", "cron implementations read \"1/99999999999999999999999999999\", a step on a single value, differently: write the range (1-31/99999999999999999999999999999)")]
    public void A_cron_line_with_no_one_meaning_says_why(string line, string why) =>
        Assert.Equal(why, CronReader.Read(line).Why);

    [Theory]
    [InlineData("0 0 1-31/99999999999999999999999999999 * *", new[] { 1 })]
    [InlineData("0 0 0000000000000000000000000000001 * *", new[] { 1 })]
    [InlineData("0 0 1-0000000000000000000000000000031/0000000000000000000000000000015 * *", new[] { 1, 16, 31 })]
    public void A_long_number_that_reads_as_a_value_is_one(string line, int[] days) =>
        Assert.Equal(days, CronReader.Read(line).Cron!.Day);

    [Fact]
    public void A_schedule_with_an_over_long_number_is_not_judged_and_does_not_fail_the_rule() =>
        Assert.Empty(Codes(Load(Model(new Shape(Schedule: "0 2 99999999999999999999999999999 * *")))));

    [Fact]
    public void A_cron_line_reads_names_ranges_steps_and_sunday_as_seven()
    {
        var cron = CronReader.Read("0-30/15 */6 1,15 jan-mar sun,5-7").Cron!;
        Assert.Equal([0, 15, 30], cron.Minute);
        Assert.Equal([0, 6, 12, 18], cron.Hour);
        Assert.Equal([1, 15], cron.Day);
        Assert.Equal([1, 2, 3], cron.Month);
        Assert.Equal([5, 6, 7], cron.Weekday);
    }
}
