// deploy.sh's last step when the settings name a snapshot server, run for real.
import { describe } from "bun:test";
import { checkPlacement, logged } from "../../../delivery/typescript/test/sending.js";
import { load, settingsOf } from "./estates.js";
import { render } from "./render.js";

const stubs = { npm: logged("npm"), npx: logged("npx", `cat >/dev/null; case "$*" in *" deploy "*) exit "\${STUB_DEPLOY:-0}" ;; esac`) };

describe.each([
  ["a Worker", "trips-api", "Trips"],
  ["a Pages project", "docs-site", "Docs"],
])("the cloudflare pack's deploy.sh for %s", (_what, slug, system) => {
  checkPlacement({
    render: async (settings) => render(await load("waypost"), settings),
    settings: settingsOf("waypost"),
    script: `deploy/cloudflare/${slug}/deploy.sh`,
    args: ["production"],
    stubs,
    failing: { env: { STUB_DEPLOY: "5" }, status: 5 },
    deploys: "npx ",
    names: { system, organization: "Waypost", environment: "waypost::Production" },
  });
});
