// The pilot estate with apps that load their own keys: both processes of its service, and its job.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSettingsFile, type Settings } from "@metaobjectsdev/sdk";
import { PILOT, composeTree, pilot } from "./harbour.js";

export const BOARD = "pilot::Pilot.board";
export const LOG = "pilot::Pilot.log";

const swap = (text: string, from: string, to: string): string => {
  if (!text.includes(from)) throw new Error(`the pilot estate has no ${from}`);
  return text.replace(from, () => to);
};
const yaml = [
  [/ {20}command: exec python3 -u \/app\/server\.py 8080\n {20}port: 8080\n {20}healthPath: \/health\n/.source, "                    command: exec sh /app/app.sh web\n                    healthCommand: [test, -f, /tmp/env]\n"],
].reduce((text, [from, to]) => {
  if (!new RegExp(from!).test(text)) throw new Error("the pilot estate's web process has changed");
  return text.replace(new RegExp(from!), () => to!);
}, swap(swap(readFileSync(join(PILOT, "meta.pilot.yaml"), "utf8"), 'exec python3 -u /app/worker.py "100%" "$RELEASE_APP"\n', "exec sh /app/app.sh worker\n                    healthTimeoutSeconds: 10\n"), "exec python3 /app/log.py", "exec sh /app/app.sh log"));

async function settingsFrom(json: string): Promise<Settings> {
  const dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-compose-settings-"));
  try {
    writeFileSync(join(dir, "settings.json"), json);
    return await loadSettingsFile(join(dir, "settings.json"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface KeyedPilot {
  /** The store its environment names: `vault`, Infisical, or `local`, a file. */
  readonly adopted?: string;
  readonly url?: string;
  readonly file?: string;
  /** More variables of the service. */
  readonly more?: Readonly<Record<string, unknown>>;
  readonly yaml?: (text: string) => string;
}

export async function keyedPilot({ adopted = "vault", url = "http://vault:8090", file = "/etc/pilot/keys.env", more = {}, yaml: change = (t) => t }: KeyedPilot = {}): Promise<Map<string, string>> {
  const settings = JSON.parse(readFileSync(join(PILOT, "settings.json"), "utf8")) as { environments: { Production: { apps: Record<string, object> } } };
  const { apps } = settings.environments.Production;
  const horn = { HORN: { key: "HORN" } };
  const text = JSON.stringify({
    ...settings,
    secrets: { stores: { vault: { product: "infisical", project: "pilot", env: "prod", url }, local: { product: "env-file", path: file } }, adopted },
    environments: {
      Production: {
        apps: { ...apps, [BOARD]: { ...apps[BOARD], loadKeys: true }, [LOG]: { ...apps[LOG], loadKeys: true } },
        variables: { [BOARD]: { LAMP: { key: "BOARD_LAMP" }, ...horn, ...more }, [LOG]: horn },
      },
    },
  });
  return new Map(composeTree(await pilot(change(yaml)), await settingsFrom(text)).map((f) => [f.path, f.content]));
}
