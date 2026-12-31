// Verifies the agreed fault-reporting rule is present letter for letter in the always-read
// agent text for every language port and in the fit-assessment skill (and its hosted form).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assemble } from "../../src/agent-context/assemble.js";
import { makeStack } from "../../src/agent-context/resolve.js";
import { buildShippedAgentContext, materializeShippedStack } from "../../src/agent-context/shipped.js";
import { SERVER_LANGS } from "../../src/agent-context/types.js";

const REPO_ROOT = join(import.meta.dir, "../../../../../..");
const CONTENT_ROOT = join(REPO_ROOT, "agent-context");

const SECTION_1_RULE = `**When MetaObjects itself is at fault.** You found a fault or a gap in MetaObjects, not in this project. First get this project's own work going again. Then:

1. Check that it still happens in the newest version, and that no open issue has it already: https://github.com/metaobjectsdev/metaobjects/issues
2. Make the smallest made-up example that shows it. Use no code, names, data, paths or addresses from this project.
3. Show your person the exact text you would send. Say that it will be public and sent from their GitHub account. Ask: "May I send this to the MetaObjects project?"
4. Send it only after a clear yes to that text: an issue, or a pull request if you also have a tested fix. Silence, a general "go on", or a yes to something else is not a yes. If the text changes, show it again.

Ask once for each fault. After a no, send nothing and do not raise that fault again. If your person says never to ask, write that in this project's agent instructions and follow it.

A security fault never goes in a public issue. Prepare it the same way, and after the yes send it privately: https://github.com/metaobjectsdev/metaobjects/security/advisories/new

Without a yes, do not open, comment, fork or push anything, even when you are signed in and able to.`;

const SECTION_3_SENTENCE =
  "Show it to your person. Send it only after their clear yes, by the rule 'When MetaObjects itself is at fault'.";

describe("fault-reporting rule in installed agent context", () => {
  for (const lang of SERVER_LANGS) {
    test(`assembled .metaobjects/AGENTS.md for ${lang} contains Section 1 letter for letter`, () => {
      const files = assemble({ contentRoot: CONTENT_ROOT, stack: makeStack([lang], []) });
      const agents = files.find((f) => f.path === ".metaobjects/AGENTS.md");
      expect(agents).toBeDefined();
      expect(agents!.contents).toContain(SECTION_1_RULE);
    });
  }

  test("every shipped stack's .metaobjects/AGENTS.md contains Section 1 letter for letter", () => {
    const shipped = buildShippedAgentContext(CONTENT_ROOT);
    for (const lang of SERVER_LANGS) {
      const files = materializeShippedStack(shipped, makeStack([lang], []), "v1.4.1");
      const agents = files.find((f) => f.path === ".metaobjects/AGENTS.md");
      expect(agents).toBeDefined();
      expect(agents!.contents).toContain(SECTION_1_RULE);
    }
  });

  test("metaobjects-fit-assessment SKILL.md carries the exact Section 3 sentence and drops the old one", () => {
    const skill = readFileSync(
      join(CONTENT_ROOT, "skills/metaobjects-fit-assessment/SKILL.md"),
      "utf8",
    );
    expect(skill).toContain(SECTION_3_SENTENCE);
    expect(skill).not.toContain("you file\nnothing");
    expect(skill).not.toContain("you file nothing");
  });
});
