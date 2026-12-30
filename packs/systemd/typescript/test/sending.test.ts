// deploy.sh's last step when the settings name a snapshot server, run for real. The host is a
// stand-in for ssh that says the commit already runs there, so nothing is built or copied.
import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { READER_ENVIRONMENT } from "@metaobjectsdev/pack-delivery";
import { checkPlacement, checkout, holding, logged, namingServer, snapshotServer, warnings } from "../../../delivery/typescript/test/sending.js";
import { SETTINGS, lighthouse } from "./lighthouse.js";
import { render } from "./render.js";

const SCRIPT = "deploy/host/production/beacon/beacon-01/api/deploy.sh";
const stubs = {
  ssh: logged(
    "ssh",
    `case "$*" in
  *" id "*) echo 0 ;;
  *" check "*) cat >/dev/null; echo "dir=/opt/api"; echo "running=\${STUB_RUNNING:-$(git -C "$REPO" rev-parse HEAD)}" ;;
  *" activate "*) cat >/dev/null; exit "\${STUB_ACTIVATE:-0}" ;;
esac`,
  ),
};

describe("the systemd pack's deploy.sh", () => {
  checkPlacement({
    render: async (settings) => render(await lighthouse(), settings),
    settings: SETTINGS,
    script: SCRIPT,
    stubs,
    failing: { env: { STUB_ACTIVATE: "9" }, status: 9 },
    deploys: "ssh ",
    names: { system: "Beacon", organization: "Lighthouse", environment: "lighthouse::Production" },
  });

  test("a checkout that is not the deployed commit, or has changes, deploys and sends nothing", async () => {
    const server = snapshotServer();
    try {
      const repo = checkout(await render(await lighthouse(), namingServer(SETTINGS, server.address)), stubs);
      const refused = async (commit: string, args: string[]): Promise<void> => {
        const r = await repo.run(SCRIPT, args, { ...holding(READER_ENVIRONMENT), STUB_RUNNING: commit });
        expect(r.status).toBe(0);
        expect(warnings(r)).toHaveLength(1);
        expect(warnings(r)[0]).toContain(`the checkout is not commit ${commit} without changes`);
        expect(r.calls.filter((c) => /^(meta|curl) /.test(c))).toEqual([]);
      };
      writeFileSync(join(repo.project, "notes.txt"), "not committed");
      await refused(repo.commit, []);
      repo.git("add", "-A");
      repo.git("commit", "-qm", "later");
      await refused(repo.commit, [repo.commit]);
      expect(server.received).toEqual([]);
    } finally {
      server.stop();
    }
  }, 30_000);
});
