/*
 * Copyright 2026 Doug Mealing LLC dba Meta Objects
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
package com.metaobjects.systems;

import com.metaobjects.MetaRoot;
import com.metaobjects.loader.InMemoryStringSource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.MetaDataSource;
import com.metaobjects.modelrules.ModelRule;
import com.metaobjects.modelrules.ModelRuleContext;
import com.metaobjects.modelrules.ModelRuleFinding;
import com.metaobjects.modelrules.RegisteredModelRule;
import org.junit.Test;

import java.util.ArrayList;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/**
 * The systems provider's model rules ({@link SystemsRules}): the edges the Quillhaven corpus
 * ({@code fixtures/systems-conformance/}, stage "verify") does not reach — weekly and monthly
 * promises, cron's either-day rule, a schedule with no one meaning, a stub system and a model with no
 * system at all — and the message text. Mirrors the TypeScript {@code test/systems-rules.test.ts} and
 * the C# {@code SystemsRulesTests} case for case, except the imported-API case, which the corpus's
 * rules arm holds.
 */
public class SystemsRulesTest {

    private static String model(String schedule, String frequency, String availableBy, String op, boolean carries) {
        String by = availableBy == null ? "" : "\n              availableBy: \"" + availableBy + "\"";
        return """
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
                          name: drops%CARRIES%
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
                          schedule: "%SCHEDULE%"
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
                      - operation.%OP%:
                          name: lines
                          %REF%: Row
                          frequency: %FREQUENCY%%BY%
                          children:
                            - binding.file:
                                transport: sftp
                                path: lines/
                                fileName: "lines-{date}.csv"
                                format: csv
            """
            .replace("%CARRIES%", carries ? "\n              carries: [Feed]" : "")
            .replace("%SCHEDULE%", schedule == null ? "0 2 * * *" : schedule)
            .replace("%OP%", op)
            .replace("%REF%", "export".equals(op) ? "outputRef" : "inputRef")
            .replace("%FREQUENCY%", frequency == null ? "daily" : frequency)
            .replace("%BY%", by);
    }

    private static String model() {
        return model(null, null, null, "export", true);
    }

    private static MetaRoot load(String yaml) {
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL, "systems_rules_test");
        loader.init();
        loader.load(List.of(new InMemoryStringSource(yaml, "model.yaml", MetaDataSource.MetaDataFormat.YAML)));
        assertTrue("no load errors: " + loader.getErrors(), loader.getErrors().isEmpty());
        return loader.getRoot();
    }

    private static final List<ModelRule> RULES = List.of(SystemsRules.APIS, SystemsRules.EXTRACTS, SystemsRules.SCHEDULES, SystemsRules.SECURITY);

    private static List<String> codes(MetaRoot root) {
        List<String> out = new ArrayList<>();
        for (ModelRule r : RULES) for (ModelRuleFinding f : r.check(root, ModelRuleContext.EMPTY)) out.add(f.code());
        return out;
    }

    @Test
    public void theSystemsProviderRegistersApisExtractsSchedulesAndSecurityInThatOrder() {
        List<String> ids = new ArrayList<>();
        for (RegisteredModelRule r : load(model()).getModelRules()) {
            if (SystemsTypesMetaDataProvider.LOGICAL_ID.equals(r.providerId())) ids.add(r.rule().id());
        }
        assertEquals(List.of("apis", "extracts", "schedules", "security", "triggers"), ids);
    }

    @Test
    public void aModelThatKeepsEveryPromiseFindsNothing() {
        assertEquals(List.of(), codes(load(model())));
    }

    @Test
    public void schedules() {
        Object[][] cases = {
            {"weekly by Mon 06:00, run Mondays at 05:00", "weekly", "Mon 06:00", "0 5 * * 1", "export", true},
            {"weekly by Mon 06:00, run Mondays at 07:00", "weekly", "Mon 06:00", "0 7 * * 1", "export", false},
            {"weekly by Wed 06:00, run Tuesdays", "weekly", "Wed 06:00", "0 23 * * 2", "export", true},
            {"weekly, no time, run Sundays", "weekly", null, "0 23 * * 7", "export", true},
            {"weekly, run on the 1st of the month", "weekly", null, "0 1 1 * *", "export", false},
            {"monthly by 1 06:00, run on the 1st at 05:00", "monthly", "1 06:00", "0 5 1 * *", "export", true},
            {"monthly by 3 06:00, run on the 2nd", "monthly", "3 06:00", "0 9 2 * *", "export", true},
            {"monthly, run on the 31st", "monthly", null, "0 1 31 * *", "export", false},
            {"monthly, run on the 28th", "monthly", null, "0 1 28 * *", "export", true},
            {"monthly, run in January only", "monthly", null, "0 1 1 1 *", "export", false},
            // Both day fields restricted: cron runs on either, so the 1st OR any Monday.
            {"daily, the 1st or Mondays", "daily", null, "0 1 1 * 1", "export", false},
            {"weekly, the 1st or Mondays", "weekly", null, "0 1 1 * 1", "export", true},
            {"hourly by :30, run at :15", "hourly", ":30", "15 * * * *", "export", true},
            {"hourly by :10, run at :15", "hourly", ":10", "15 * * * *", "export", false},
            {"hourly, every other hour", "hourly", null, "0 */2 * * *", "export", false},
            {"daily by 03:00, run twice, the first before", "daily", "03:00", "0 2,14 * * *", "export", true},
            {"an import, daily, run weekly", "daily", null, "0 2 * * 1", "import", false},
            {"an import, weekly, run daily", "weekly", null, "0 2 * * *", "import", true},
        };
        for (Object[] c : cases) {
            List<String> got = codes(load(model((String) c[3], (String) c[1], (String) c[2], (String) c[4], true)));
            assertEquals((String) c[0], (Boolean) c[5] ? List.of() : List.of(SystemsRules.ERR_SCHEDULE_BREAKS_PROMISE), got);
        }
    }

    @Test
    public void aScheduleWithNoOneMeaningIsNotJudged() {
        assertEquals(List.of(), codes(load(model("not a cron", "hourly", null, "export", true))));
    }

    @Test
    public void aBrokenPromiseSaysWhichAndWhy() {
        List<ModelRuleFinding> found = SystemsRules.SCHEDULES.check(load(model("0 4 * * *", null, "03:00", "export", true)), ModelRuleContext.EMPTY);
        assertEquals(1, found.size());
        assertEquals(
            "job \"acme::Parcels.feedJob\" runs on \"0 4 * * *\", and export \"acme::Feed.lines\" promises a file daily, by 03:00 UTC: it does not run by 03:00 every day. Change the schedule or the promise.",
            found.get(0).message());
        assertEquals("feedJob", found.get(0).node().getShortName());
    }

    private static String viaGroup(String grant) {
        return model().replaceFirst("          - role\\.service:[\\s\\S]*?maintain: true\\n",
            java.util.regex.Matcher.quoteReplacement(
                "          - role.group:\n"
                    + "              name: support\n"
                    + "              children:\n"
                    + "                - grant.rdb:\n"
                    + "                    resource: db\n"
                    + "                    schema: reporting\n"
                    + grant + "\n"
                    + "          - role.service:\n"
                    + "              name: exporter\n"
                    + "              memberOf: [support]\n"));
    }

    @Test
    public void aGrantTheJobsRoleHoldsThroughAGroupCounts() {
        assertEquals(List.of(), codes(load(viaGroup("                    access: read\n                    maintain: true"))));
    }

    @Test
    public void aGroupGrantWithNoMaintainLeavesAMaterializedViewUnrefreshedNotUngranted() {
        List<ModelRuleFinding> found = SystemsRules.EXTRACTS.check(load(viaGroup("                    access: read")), ModelRuleContext.EMPTY);
        assertEquals(List.of(SystemsRules.WARN_MATVIEW_NEVER_REFRESHED), found.stream().map(ModelRuleFinding::code).toList());
        assertEquals(
            "job \"acme::Parcels.feedJob\" extracts the materialized view \"acme::Line\", and its role \"acme::Parcels.exporter\" may not refresh it (no grant on resource \"acme::Parcels.db\" (schema reporting) with @maintain: true or @access: owner), so the job reads it as last refreshed. Add @maintain: true to the grant if the job should refresh it first.",
            found.get(0).message());
    }

    @Test
    public void aGrantHeldThroughAGroupOfAGroupCountsAndAMembershipCycleEnds() {
        String yaml = viaGroup("                    access: owner")
            .replace("memberOf: [support]", "memberOf: [staff]")
            .replace("          - role.service:", "          - role.group:\n              name: staff\n              memberOf: [support]\n          - role.service:")
            .replace("name: support\n", "name: support\n              memberOf: [staff]\n");
        assertEquals(List.of(), codes(load(yaml)));
    }

    @Test
    public void aBatchApiNothingCarriesIsErrApiNotCarriedAtTheProvidingApp() {
        List<ModelRuleFinding> found = SystemsRules.APIS.check(load(model(null, null, null, "export", false)), ModelRuleContext.EMPTY);
        assertEquals(List.of(SystemsRules.ERR_API_NOT_CARRIED), found.stream().map(ModelRuleFinding::code).toList());
        assertEquals("feedJob", found.get(0).node().getShortName());
        assertEquals(
            "app \"acme::Parcels.feedJob\" provides api.batch \"acme::Feed\", and no resource of system \"acme::Parcels\" carries it. Name it in the @carries of the resource.objectStore its files sit in.",
            found.get(0).message());
    }

    @Test
    public void anApiNoAppProvidesNamesTheAttributeToFix() {
        List<ModelRuleFinding> found = SystemsRules.APIS.check(load(model().replace("provides: [Feed]", "provides: []")), ModelRuleContext.EMPTY);
        assertEquals(
            List.of("api.batch \"acme::Feed\" has no provider: no app names it in @provides. Add it to the @provides of the app that serves it."),
            found.stream().map(ModelRuleFinding::message).toList());
    }

    @Test
    public void aSystemThatDeclaresNoResourceIsKnownByItsContractAndNotJudged() {
        String yaml = """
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
        assertEquals(List.of(), codes(load(yaml)));
    }

    @Test
    public void aModelWhoseOwnSourcesDeclareNoSystemRunsNoProviderCheck() {
        String yaml = """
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
        assertEquals(List.of(), codes(load(yaml)));
    }

    @Test
    public void aCronLineWithNoOneMeaningSaysWhy() {
        String[][] cases = {
            {"0 0 */2 * 1", "cron implementations disagree on whether \"*/2\" and \"1\" must both match or either may: list the days instead of stepping over \"*\""},
            {"0 22-2 * * *", "\"22-2\" ends before it starts"},
            {"5/15 * * * *", "cron implementations read \"5/15\", a step on a single value, differently: write the range (5-59/15)"},
            {"0 2 * *", "it has 4 fields, and a schedule is a five-field cron expression"},
            {"", "it has 1 field, and a schedule is a five-field cron expression"},
            {"0 24 * * *", "hour 24 is outside 0 to 23"},
            {"*/0 * * * *", "\"*/0\" steps by 0"},
            // A number too long for any integer is still a value, written as TypeScript's Number() writes it.
            {"0 0 99999999999999999999999999999 * *", "day of month 1e+29 is outside 1 to 31"},
            {"0 0 12345678901234567890 * *", "day of month 12345678901234567000 is outside 1 to 31"},
            {"0 0 123456789012345678901234 * *", "day of month 1.2345678901234569e+23 is outside 1 to 31"},
            {"0 99999999999999999999 * * *", "hour 100000000000000000000 is outside 0 to 23"},
            {"0 0 " + "9".repeat(400) + " * *", "day of month Infinity is outside 1 to 31"},
            {"0 0 1-" + "9".repeat(400) + " * *", "day of month Infinity is outside 1 to 31"},
            {"0 0 1/99999999999999999999999999999 * *", "cron implementations read \"1/99999999999999999999999999999\", a step on a single value, differently: write the range (1-31/99999999999999999999999999999)"},
        };
        for (String[] c : cases) assertEquals(c[0], c[1], Cron.read(c[0]).why());
    }

    @Test
    public void aLongNumberThatReadsAsAValueIsOne() {
        assertEquals(List.of(1), Cron.read("0 0 1-31/99999999999999999999999999999 * *").schedule().day());
        assertEquals(List.of(1), Cron.read("0 0 0000000000000000000000000000001 * *").schedule().day());
        assertEquals(List.of(1, 16, 31),
            Cron.read("0 0 1-0000000000000000000000000000031/0000000000000000000000000000015 * *").schedule().day());
    }

    @Test
    public void aScheduleWithAnOverLongNumberIsNotJudgedAndDoesNotFailTheRule() {
        assertEquals(List.of(), codes(load(model("0 2 99999999999999999999999999999 * *", null, null, "export", true))));
        assertEquals(List.of(), codes(load(model("0 2 " + "9".repeat(400) + " * *", null, null, "export", true))));
    }

    @Test
    public void aCronLineReadsNamesRangesStepsAndSundayAsSeven() {
        Cron.Schedule cron = Cron.read("0-30/15 */6 1,15 jan-mar sun,5-7").schedule();
        assertEquals(List.of(0, 15, 30), cron.minute());
        assertEquals(List.of(0, 6, 12, 18), cron.hour());
        assertEquals(List.of(1, 15), cron.day());
        assertEquals(List.of(1, 2, 3), cron.month());
        assertEquals(List.of(5, 6, 7), cron.weekday());
    }
}
