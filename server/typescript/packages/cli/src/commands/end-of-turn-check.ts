// `meta agent-docs --end-of-turn-check on|off`: the one entry in .claude/settings.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AGENT_CHECK_COMMAND, AGENT_CHECK_MARKER, editSettings, SETTINGS_FILE, settingsByHand, type Switch } from "../lib/agent-check.js";
import { log } from "../lib/log.js";

export function switchEndOfTurnCheck(dir: string, to: Switch): number {
  const path = join(dir, SETTINGS_FILE);
  const before = existsSync(path) ? readFileSync(path, "utf8") : undefined;
  const edit = editSettings(before, to, AGENT_CHECK_COMMAND, AGENT_CHECK_MARKER);
  if ("refused" in edit) {
    log.error(
      `${SETTINGS_FILE} is not valid JSON, or its hooks have a shape this version does not know, so it was left alone. ` +
        (to === "on" ? `Add this to it by hand:\n${settingsByHand(AGENT_CHECK_COMMAND)}` : `Remove the Stop hook that runs "${AGENT_CHECK_MARKER}" by hand.`),
    );
    return 1;
  }
  if (edit.write !== undefined) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, edit.write);
  }
  log.info(`End-of-turn check for Claude Code: ${to} (${SETTINGS_FILE}).`);
  return 0;
}
