// The shared cases of the end-of-turn check: fixtures/agent-check-conformance/README.md.
import { describe, expect, test } from "bun:test";
import { proveCase } from "@metaobjectsdev/conformance/proof";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type CheckNow, type CheckState, decide, editSettings, needsCheck, type Switch, type Verdict } from "../src/lib/agent-check.js";

const DIR = resolve(import.meta.dirname, "../../../../../fixtures/agent-check-conformance");
const load = <T>(name: string): T => JSON.parse(readFileSync(resolve(DIR, name), "utf8")) as T;

const settings = load<{
  command: string;
  marker: string;
  cases: { name: string; before: string | null; to: Switch; expect: "unchanged" | "refused" | { write: string } }[];
}>("settings.json");

describe("the switch in .claude/settings.json", () => {
  for (const c of settings.cases) {
    test(c.name, () => {
      const edit = editSettings(c.before ?? undefined, c.to, settings.command, settings.marker);
      if (c.expect === "refused") expect(edit).toEqual({ refused: true });
      else expect(edit).toEqual({ write: c.expect === "unchanged" ? undefined : c.expect.write });
      proveCase(`agent-check-conformance/settings#${c.name}`);
    });
  }
});

const decisions = load<{
  commands: { gen: string; verify: string };
  cases: { name: string; state: CheckState; now: CheckNow; verdict: Verdict | null; expect: { state: CheckState; output: NonNullable<ReturnType<typeof decide>["output"]> | null } | null }[];
}>("decisions.json");

describe("what the check says", () => {
  for (const c of decisions.cases) {
    test(c.name, () => {
      expect(needsCheck(c.state, c.now)).toBe(c.verdict !== null);
      if (c.verdict === null) {
        proveCase(`agent-check-conformance/decisions#${c.name}`);
        return;
      }
      const { state, output } = decide(c.state, c.now, c.verdict, decisions.commands);
      expect({ state, output: output ?? null }).toEqual(c.expect!);
      proveCase(`agent-check-conformance/decisions#${c.name}`);
    });
  }
});
