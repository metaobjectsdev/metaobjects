// deploy.sh's last step when the settings name a snapshot server, run for real.
import { describe } from "bun:test";
import { checkPlacement, logged } from "../../../delivery/typescript/test/sending.js";
import { render } from "./render.js";
import { SETTINGS, switchyard } from "./switchyard.js";

describe("the railway pack's deploy.sh", () => {
  checkPlacement({
    render: async (settings) => render(await switchyard(), settings),
    settings: SETTINGS,
    script: "deploy/railway/signals/deploy.sh",
    args: ["production", "--yes"],
    stubs: {
      railway: logged(
        "railway",
        `case "$1 $2" in
  "variable set"|"ssh --service") cat >/dev/null ;;
  "variable list") printf '{}' ;;
  "config apply") exit "\${STUB_APPLY:-0}" ;;
esac`,
      ),
      npm: logged("npm"),
      // The doctor asks which names are set; here, every name it looks for is.
      jq: logged("jq", "cat >/dev/null; grep -oE '[A-Z][A-Z0-9_]+' doctor.sh"),
    },
    failing: { env: { STUB_APPLY: "6" }, status: 6 },
    deploys: "railway config apply",
    names: { system: "Signals", organization: "Switchyard", environment: "switchyard::Production" },
  });
});
