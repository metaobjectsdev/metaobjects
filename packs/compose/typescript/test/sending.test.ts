// deploy.sh's last step when the settings name a snapshot server, run for real.
import { describe } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkPlacement, logged } from "../../../delivery/typescript/test/sending.js";
import { GOLDEN } from "./golden.js";
import { HARBOUR, harbour } from "./harbour.js";
import { render } from "./render.js";

const PROJECT = "deploy/docker/production/tides/harbour-01";
const passwords = [...readFileSync(join(GOLDEN, "harbour", PROJECT, "provision.sh"), "utf8").matchAll(/\$\{(\w+):\?/g)].map((m) => [m[1]!, "pw"]);

describe("the compose pack's deploy.sh", () => {
  checkPlacement({
    render: async (settings) => render(await harbour(), settings),
    settings: readFileSync(join(HARBOUR, "settings.json"), "utf8"),
    script: `${PROJECT}/deploy.sh`,
    env: Object.fromEntries(passwords),
    stubs: {
      docker: logged(
        "docker",
        `case "$*" in
  *valkey-cli*) cat >/dev/null; echo OK ;;
  *" psql "*) cat >/dev/null ;;
  "compose up -d --no-deps --wait "*) exit "\${STUB_UP:-0}" ;;
esac`,
      ),
    },
    failing: { env: { STUB_UP: "17" }, status: 17 },
    deploys: "docker compose up -d --no-deps --wait ",
    names: { system: "Tides", organization: "Harbour", environment: "harbour::Production" },
  });
});
