// grant.volume run for real when MO_SYSTEMD_LIVE=1 (the `estate` lane), against the throwaway container of
// host.ts: one app writes the volume, another reads it and cannot write it, and the files outlive a restart.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { ESTATE, LIGHT, SETTINGS, buoy } from "./buoy.js";
import { LIVE } from "./golden.js";
import { ok } from "./host.js";

const LOG = "/opt/apps/buoy-production-logbook";
const READER = "buoy-production-chart";
const estate = ESTATE.replace(
  "          - app.service:\n              name: light\n",
  `          - resource.volume:
              name: logbook
          - role.service:
              name: writer
              children:
                - grant.volume:
                    resource: logbook
                    access: readWrite
          - role.service:
              name: reader
              children:
                - grant.volume:
                    resource: logbook
                    access: read
          - app.service:
              name: chart
              runsAs: reader
              children:
                - build.command:
                    command: cp -r app dist
                - runtime.process:
                    name: web
                    command: exec python3 -u dist/chart.py
          - app.service:
              name: light
              runsAs: writer
`,
);
// The reader has an account of its own, so the files' owner refuses its write. The unit's ReadOnlyPaths= would
// refuse the owner too, and is only read back here: systemd ignores it where it may not mount anything, and
// the container is given no such privilege.
const settings = JSON.parse(SETTINGS) as { environments: { Production: { apps: Record<string, unknown> } } };
settings.environments.Production.apps["lighthouse::Buoy.chart"] = { user: "www-data" };

const { script, inHost, active, reboot, up, down } = buoy("volume", estate, JSON.stringify(settings), {
  "worker.py": `import os, signal
with open(os.environ["LOGBOOK_PATH"] + "/entries", "a") as f: f.write("lit\\n")
signal.pause()
`,
  "chart.py": `import os, signal
path = os.environ["LOGBOOK_PATH"]
said = open(path + "/entries").read().split()
for file in ("/entries", "/mine"):
    try: open(path + file, "a").close()
    except OSError as e: said.append(e.strerror)
open("/srv/buoy/chart", "w").write(",".join(said))
signal.pause()
`,
});
beforeAll(async () => {
  if (LIVE) await up();
}, 300_000);
afterAll(down);

const live = test.skipIf(!LIVE);

live("one app writes a volume, another reads it and cannot write it, and the files outlive a restart", async () => {
  // Before the directory is there the app does not start, and none is made in its place.
  const early = script("light", "deploy.sh");
  expect(early.status).not.toBe(0);
  inHost(`! test -e ${LOG}`);

  ok(script("logbook", "provision.sh"));
  expect(inHost(`stat -c %U ${LOG}/data`).trim()).toBe("beacon");
  ok(script("light", "deploy.sh"));
  ok(script("chart", "deploy.sh"));
  expect(inHost(`systemctl show --property=ReadOnlyPaths --value ${READER}.service`).trim()).toBe(`${LOG}/data`);
  const refused = "Permission denied,Permission denied";
  expect(inHost("cat /srv/buoy/chart")).toBe(`lit,${refused}`);

  inHost(`systemctl restart ${LIGHT}-worker.service && sleep 1 && systemctl restart ${READER}.service && sleep 1`);
  expect(inHost("cat /srv/buoy/chart")).toBe(`lit,lit,${refused}`);

  await reboot();
  expect(active(`${LIGHT}-worker.service`)).toBe("active");
  expect(inHost(`cat ${LOG}/data/entries`)).toBe("lit\nlit\nlit");
}, 180_000);
