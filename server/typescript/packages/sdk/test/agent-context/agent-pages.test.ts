import { describe, expect, test } from "bun:test";
import { proveCase } from "@metaobjectsdev/conformance/proof";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AGENT_PAGES_TEMPLATE,
  renderAgentPagesSection,
  wiredAgentPages,
  withAgentPagesSection,
} from "../../src/agent-context/agent-pages.js";

const REPO = join(import.meta.dir, "..", "..", "..", "..", "..", "..");
const CASES = join(REPO, "fixtures", "agent-pages-pointer", "cases");
const TEMPLATE = readFileSync(join(REPO, "agent-context", "templates", AGENT_PAGES_TEMPLATE), "utf8");

describe("agent-pages-pointer corpus", () => {
  for (const name of readdirSync(CASES).sort()) {
    test(name, () => {
      const dir = join(CASES, name);
      const section = renderAgentPagesSection(TEMPLATE, wiredAgentPages(dir));
      expect(section).toBe(readFileSync(join(dir, "expected-section.md"), "utf8"));
      proveCase(`agent-pages-pointer/cases/${name}`);
    });
  }
});

describe("withAgentPagesSection", () => {
  test("inserts above the rules and leaves the rest", () => {
    const file = "# T\n\nintro\n\n## Rules\n\n- a\n";
    expect(withAgentPagesSection(file, "## Pages\n\nx\n\n")).toBe("# T\n\nintro\n\n## Pages\n\nx\n\n## Rules\n\n- a\n");
  });
  test("an empty section leaves the file unchanged", () => {
    expect(withAgentPagesSection("no anchor", "")).toBe("no anchor");
  });
  test("a file with no rules heading is refused", () => {
    expect(() => withAgentPagesSection("no anchor", "## Pages\n")).toThrow(/Rules/);
  });
});
