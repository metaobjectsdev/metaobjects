// deploy.sh's last step when the settings name a snapshot server, run for real.
import { describe } from "bun:test";
import { TOKEN_KEY, checkPlacement, logged } from "../../../delivery/typescript/test/sending.js";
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
  "variable list")
    jq -n '{DB_PASSWORD:"x",SESSION_SECRET:"x",TIMES_API_CREDENTIAL:"x",YARD_API_CREDENTIAL:"x",MOVES_HOST:"x",MOVES_PASSWORD:"x",MOVES_PORT:"x"}' ;;
  "config plan")
    out=""
    args=("$@")
    for ((i=0; i<\${#args[@]}; i++)); do
      if [ "\${args[$i]}" = --out ] && [ $((i + 1)) -lt \${#args[@]} ]; then out="\${args[$((i + 1))]}"; fi
    done
    [ -z "$out" ] || printf '{"kind":"railway.config.plan","version":1,"changeSet":{"version":1,"changes":[{"kind":"variable.set","address":"service.console","variable":"LOG_LEVEL","summary":"Update variable console.LOG_LEVEL","severity":"safe"}],"diagnostics":[]},"destructive":false}' > "$out" ;;
  "config apply") exit "\${STUB_APPLY:-0}" ;;
esac`,
      ),
      "keys-axi": logged(
        "keys-axi",
        `[ -z "\${STUB_KEYS_FAIL:-}" ] || { echo "no such identity"; exit 4; }
if [ "$1" = ls ]; then
  printf '{"secrets":[{"name":"SIGNALS_CONSOLE_DB_PASSWORD"},{"name":"CONSOLE_SESSION_SECRET"},{"name":"SIGNALS_CONSOLE_YARD_API_CREDENTIAL"},{"name":"SIGNALS_YARD_DB_PASSWORD"},{"name":"SIGNALS_YARD_MOVES_PASSWORD"},{"name":"SIGNALS_REPORTS_DB_PASSWORD"},{"name":"TIMETABLE_API_KEY"}]}'
  exit 0
fi
[ "$1" = run ] || exit 0
names=()
while [ "$#" -gt 0 ] && [ "$1" != -- ]; do
  if [ "$1" = --only ]; then shift; while [ "$#" -gt 0 ] && [ "$1" != -- ]; do names+=("$1"); shift; done; else shift; fi
done
shift
for n in "\${names[@]}"; do
  if [ "$n" = ${TOKEN_KEY} ]; then export "$n=$STUB_TOKEN"; else export "$n=value-of-$n"; fi
done
exec "$@"`,
      ),
      npm: logged("npm"),
    },
    failing: { env: { STUB_APPLY: "6" }, status: 6 },
    deploys: "railway config apply",
    names: { system: "Signals", organization: "Switchyard", environment: "switchyard::Production" },
  });
});
