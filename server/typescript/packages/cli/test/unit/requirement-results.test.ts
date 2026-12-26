import { describe, test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseJUnitXml,
  readJUnitResults,
  RequirementResultsError,
} from "../../src/lib/requirement-results.js";

describe("parseJUnitXml", () => {
  test("parses testsuites and nested testsuite with pass, fail, error, and skipped", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!-- comment -->
<testsuites name="bun test">
  <testsuite name="suite-1">
    <testcase name="acme::shop::Orders.Recorded [object.entity]" time="0.001" />
    <testcase name="acme::shop::Orders.Confirmed [object.entity]" time="0.002">
      <failure type="AssertionError" message="nope"><![CDATA[raw <tag> & text]]></failure>
    </testcase>
    <testcase name="acme::shop::Orders.Errored [object.entity]" time="0.001">
      <error message="boom" />
    </testcase>
    <testcase name="acme::shop::Orders.Skipped [object.entity]" time="0">
      <skipped message="planned" />
    </testcase>
    <testcase name="acme::shop::Orders.WithSystemOut [object.entity]" time="0.001">
      <system-out>hello</system-out>
    </testcase>
  </testsuite>
</testsuites>`;
    const map = parseJUnitXml(xml, "results.xml");
    expect(map.get("acme::shop::Orders.Recorded [object.entity]")).toBe("passed");
    expect(map.get("acme::shop::Orders.Confirmed [object.entity]")).toBe("failed");
    expect(map.get("acme::shop::Orders.Errored [object.entity]")).toBe("failed");
    expect(map.get("acme::shop::Orders.Skipped [object.entity]")).toBe("skipped");
    expect(map.get("acme::shop::Orders.WithSystemOut [object.entity]")).toBe("passed");
  });

  test("accepts a single <testsuite> root (Surefire / single-suite runners) and decodes XML entities", () => {
    const xml = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="single">
  <testcase name="acme::shop::A &amp; B [object.entity]" />
  <testcase name="req_acme_shop_Orders_Recorded__object_entity" classname="com.acme.Test"/>
</testsuite>`;
    const map = parseJUnitXml(xml, "TEST-single.xml");
    expect(map.get("acme::shop::A & B [object.entity]")).toBe("passed");
    expect(map.get("req_acme_shop_Orders_Recorded__object_entity")).toBe("passed");
  });

  test("merges duplicate testcase names: failed beats passed beats skipped", () => {
    const xml = `<testsuites>
  <testsuite name="a">
    <testcase name="t1" />
    <testcase name="t2"><skipped /></testcase>
  </testsuite>
  <testsuite name="b">
    <testcase name="t1"><failure /></testcase>
    <testcase name="t2" />
  </testsuite>
</testsuites>`;
    const map = parseJUnitXml(xml, "dup.xml");
    expect(map.get("t1")).toBe("failed");
    expect(map.get("t2")).toBe("passed");
  });

  test("refuses non-JUnit root elements, malformed XML, and empty input, naming the file", () => {
    expect(() => parseJUnitXml("<html><body>hi</body></html>", "bad-root.xml"))
      .toThrow(RequirementResultsError);
    expect(() => parseJUnitXml("<html><body>hi</body></html>", "bad-root.xml"))
      .toThrow(/bad-root\.xml.*<testsuites> or <testsuite>/);

    expect(() => parseJUnitXml("not xml at all", "plain.txt"))
      .toThrow(/plain\.txt.*not valid JUnit XML/);

    expect(() => parseJUnitXml("<testsuite><testcase name='x'></testsuite>", "unclosed.xml"))
      .toThrow(/unclosed\.xml.*not valid JUnit XML/);

    expect(() => parseJUnitXml("   ", "empty.xml"))
      .toThrow(/empty\.xml.*not valid JUnit XML/);
  });

  test("readJUnitResults refuses a missing file and names it", () => {
    const dir = mkdtempSync(join(process.env.DEV_SCRATCH || tmpdir(), "mo-req-results-"));
    try {
      expect(() => readJUnitResults(["does-not-exist.xml"], dir))
        .toThrow(/does-not-exist\.xml/);
      mkdirSync(join(dir, "sub"), { recursive: true });
      writeFileSync(join(dir, "sub", "bad.xml"), "{ \"not\": \"xml\" }");
      expect(() => readJUnitResults(["sub/bad.xml"], dir))
        .toThrow(/sub\/bad\.xml/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
