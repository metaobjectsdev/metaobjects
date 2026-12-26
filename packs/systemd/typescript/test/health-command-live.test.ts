// @healthCommand run for real when MO_SYSTEMD_LIVE=1 (the `estate` lane), against the throwaway container
// of host.ts: the command runs with the service's account, variables and directory.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { ESTATE, LIGHT, SETTINGS, buoy } from "./buoy.js";
import { LIVE } from "./golden.js";
import { ok } from "./host.js";

const estate = ESTATE.replace(
  "                    command: exec python3 -u dist/worker.py\n",
  '                    command: exec python3 -u dist/worker.py\n                    healthCommand: [python3, dist/check.py, "$HOME", "100%"]\n                    healthTimeoutSeconds: 10\n',
);
const settings = JSON.parse(SETTINGS) as { environments: { Production: Record<string, unknown> } };
settings.environments.Production["variables"] = { "lighthouse::Buoy.light": { GREETING: 'say "hi" 100% $HOME' } };

const { script, control, inHost, up, down } = buoy("health", estate, JSON.stringify(settings));
beforeAll(async () => {
  if (LIVE) await up();
}, 300_000);
afterAll(down);

const live = test.skipIf(!LIVE);

live("a health command runs as the unit runs its process", () => {
  const env = `/opt/apps/${LIGHT}/app.env`;
  inHost(`mkdir -p /opt/apps/${LIGHT} && umask 077 && echo 'LAMP="a b"' > ${env}`);
  ok(script("light", "deploy.sh"));
  const well = control("light", "status", "worker");
  expect(well.status).toBe(0);
  expect(well.out).toContain("health ok");
  inHost(`echo LAMP=dark > ${env}`);
  const unwell = control("light", "status", "worker");
  expect(unwell.status).toBe(1);
  expect(unwell.out).toContain("health: command failed");
}, 120_000);
