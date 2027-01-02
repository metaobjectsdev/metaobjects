// `loadKeys` run for real when MO_SYSTEMD_LIVE=1 (the `estate` lane), against the throwaway container of
// host.ts. The app is written in Python and knows nothing of a key store. The store is a small made-up one
// in the container, which writes down every request; no real store and no real key is used.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { systemdTree } from "../src/index.js";
import { ESTATE, LIGHT, SETTINGS, SWEEP, buoy } from "./buoy.js";
import { LIVE } from "./golden.js";
import { ok } from "./host.js";
import { lighthouse, settingsFrom } from "./lighthouse.js";
import { storeOf } from "./made-up-store.js";

const LAMP = `a "b" $HOME 100% 'c' \\n é`;
const HORN = "made-up-horn-value";
const BROOM = "made-up-broom-value";
const SECRET = "made-up-store-secret";

const swap = (text: string, from: string, to: string): string => {
  if (!text.includes(from)) throw new Error(`the estate has no ${from}`);
  return text.replace(from, () => to);
};
let estate = swap(ESTATE, "exec python3 -u dist/web.py", "python3 dist/lit.py web && exec python3 -u dist/web.py");
estate = swap(estate, "command: exec python3 -u dist/worker.py\n", 'command: exec python3 -u dist/worker.py\n                    healthCommand: [python3, dist/lit.py, health, "$HOME", "100%"]\n                    healthTimeoutSeconds: 15\n');
estate = swap(estate, "exec python3 -u dist/sweep.py", "python3 dist/lit.py sweep");

const LIGHT_APP = "lighthouse::Buoy.light";
const SWEEP_APP = "lighthouse::Buoy.sweep";
const settingsWith = (adopted: string): string => JSON.stringify({
  ...(JSON.parse(SETTINGS) as Record<string, unknown>),
  secrets: {
    stores: {
      vault: { product: "infisical", project: "buoy", env: "prod", url: "http://127.0.0.1:8090" },
      broom: { product: "env-file", path: "/etc/buoy/keys.env" },
    },
    adopted,
  },
  environments: {
    Production: {
      apps: { [LIGHT_APP]: { user: "beacon", loadKeys: true }, [SWEEP_APP]: { user: "beacon", loadKeys: true } },
      variables: { [LIGHT_APP]: { LAMP: { key: "BUOY_LAMP" }, HORN: { key: "HORN" } }, [SWEEP_APP]: { BROOM: { key: "BROOM" } } },
    },
  },
});

// Says what the process was given, in a file of the test's and never in its log.
const LIT = `import json, os, sys
who = sys.argv[1]
open("/srv/buoy/env." + who, "w").write(json.dumps(dict(os.environ)))
if who == "health":
    assert sys.argv[2:] == ["$HOME", "100%"], sys.argv[2:]
    assert sys.stdin.read() == ""
    if not os.environ.get("HORN"):
        sys.exit(1)
    p = "/srv/buoy/health-fails"
    if os.path.exists(p):
        n = int(open(p).read().strip() or "0")
        if n > 0:
            open(p, "w").write(str(n - 1))
            sys.exit(1)
sys.exit(0)
`;
const STORE = storeOf({ BUOY_LAMP: LAMP, HORN, SOMEONE_ELSES: "not-for-buoy" }, SECRET);

const { script, control, inHost, repo, git, up, down } = buoy("keys", estate, settingsWith("vault"), { "lit.py": LIT });
const ENV = `/opt/apps/${LIGHT}/app.env`;
const store = (mode: string): string => inHost(`echo ${mode} > /srv/store/mode && : > /srv/store/asked && : > /srv/store/logins`);
const env = (process: string): Record<string, string> => JSON.parse(inHost(`cat /srv/buoy/env.${process}`)) as Record<string, string>;
const journal = (unit: string): string => inHost(`journalctl --no-pager -o cat -u ${unit}`);
/** Everything the host shows of what ran, but for the two files whoever operates it wrote. */
const kept = (): string =>
  inHost("journalctl --no-pager -o export; systemctl show 'buoy-*'; cat /proc/[0-9]*/cmdline | tr '\\0' ' '; grep -rh '' /opt/apps /etc/systemd/system --exclude=app.env 2>/dev/null || true");
async function until(what: string, holds: () => boolean): Promise<void> {
  for (let i = 0; !holds(); i++) {
    if (i === 60) throw new Error(`${what} did not happen within 30 seconds`);
    await Bun.sleep(500);
  }
}

beforeAll(async () => {
  if (!LIVE) return;
  await up();
  inHost(`mkdir -m 700 /srv/store && echo ${Buffer.from(STORE).toString("base64")} | base64 -d > /srv/store/store.py`);
  store("well");
  inHost("systemd-run --quiet --unit=store python3 /srv/store/store.py");
}, 300_000);
afterAll(down);

const live = test.skipIf(!LIVE);

live("a deployment stops before it changes anything while the store's login is not on the host", () => {
  const none = script("light", "deploy.sh");
  expect(none.status).not.toBe(0);
  expect(none.out).toContain(`${ENV} does not exist`);
  inHost(`mkdir -p /opt/apps/${LIGHT} && umask 077 && echo KEYS_VAULT_CLIENT_ID=buoy > ${ENV}`);
  const half = script("light", "deploy.sh");
  expect(half.status).not.toBe(0);
  expect(half.out).toContain("does not set KEYS_VAULT_CLIENT_SECRET");
  expect(inHost(`ls /opt/apps/${LIGHT}`)).toBe("app.env");
  inHost(`umask 077 && echo ${SECRET} > /etc/buoy.secret && echo KEYS_VAULT_CLIENT_SECRET_FILE=/etc/buoy.secret >> ${ENV} && chown beacon /etc/buoy.secret`);
}, 60_000);

live("an app in Python gets its own keys and no other, and so does its health command", () => {
  ok(script("light", "deploy.sh"));
  for (const process of ["web", "health"]) {
    const given = env(process);
    expect({ LAMP: given["LAMP"], HORN: given["HORN"] }).toEqual({ LAMP, HORN });
    expect(Object.keys(given).filter((n) => n.startsWith("KEYS_") || n.startsWith("mo_"))).toEqual([]);
  }
  expect([...new Set(inHost("cat /srv/store/asked").split("\n"))].sort()).toEqual(["BUOY_LAMP", "HORN"]);
  expect(ok(control("light", "status"))).toContain("health ok");
}, 120_000);

live("a health command wait loads keys once across retries, passes the keys, and leaves no transient unit behind", () => {
  const logins = (): number => Number(inHost("wc -l < /srv/store/logins").trim());
  const transientUnits = (): string => inHost("systemctl list-units --all --no-legend 'run-*.service' 'run-*.scope' 2>/dev/null || true").trim();

  // Good case: health command fails twice, then passes on the 3rd check.
  // 1 login for worker.service start + 1 login for the whole 3-check wait + 1 login for final status report = 3.
  store("well");
  inHost("echo 2 > /srv/buoy/health-fails && chmod 666 /srv/buoy/health-fails && rm -f /srv/buoy/env.health");
  ok(control("light", "restart", "worker"));
  expect(inHost("cat /srv/buoy/health-fails").trim()).toBe("0");
  expect(env("health")).toMatchObject({ LAMP, HORN });
  expect(logins()).toBe(3);
  expect(inHost("grep -cx HORN /srv/store/asked")).toBe("3");
  expect(transientUnits()).toBe("");

  // Timeout case: health command fails for the full 15s wait; still 1 login for the whole wait, and no transient unit left behind.
  store("well");
  inHost("echo 99 > /srv/buoy/health-fails && chmod 666 /srv/buoy/health-fails");
  const timedOut = control("light", "restart", "worker");
  inHost("rm -f /srv/buoy/health-fails");
  expect(timedOut.status).toBe(1);
  expect(timedOut.out).toContain("was not healthy within 15 seconds (health command failed)");
  expect(logins()).toBe(3);
  expect(inHost("grep -cx HORN /srv/store/asked")).toBe("3");
  expect(transientUnits()).toBe("");
}, 120_000);

live("a stop reaches the app itself, which finishes its work", () => {
  ok(control("light", "stop", "worker"));
  expect(journal(`${LIGHT}-worker`)).toContain("work finished");
  ok(control("light", "start", "worker"));
}, 60_000);

live("while the store is silent the app does not start, says which setting it wanted, and starts by itself once the store answers", async () => {
  store("slow");
  expect(control("light", "restart", "web").status).toBe(1);
  await until("the message", () => journal(LIGHT).includes("did not answer within 10 seconds"));
  expect(journal(LIGHT)).toMatch(/start: lighthouse::Buoy\.light cannot start: store "vault" did not answer within 10 seconds when asked for .*HORN/);
  store("well");
  await until("the start", () => control("light", "status", "web").status === 0);
}, 120_000);

live("without a required key the app does not start", async () => {
  store("HORN");
  expect(control("light", "restart", "web").status).toBe(1);
  await until("the message", () => /cannot start: .*HORN.* is not in store "vault"/.test(journal(LIGHT)));
  store("well");
}, 60_000);

live("a rollback stops before it changes anything while the store's login is not on the host", async () => {
  await until("the start", () => control("light", "status", "web").status === 0);
  const running = (): string => inHost(`systemctl show -p MainPID --value ${LIGHT}`);
  const before = running();
  const commit = inHost(`sed -n 's/^RELEASE_COMMIT=//p' /opt/apps/${LIGHT}/current/.release/release.env`).trim();
  inHost(`sed -i 's/^KEYS_VAULT_CLIENT_ID=/#&/' ${ENV}`);
  const none = script("light", "rollback.sh", commit);
  inHost(`sed -i 's/^#KEYS_VAULT/KEYS_VAULT/' ${ENV}`);
  expect(none.status).toBe(1);
  expect(none.out).toContain("does not set KEYS_VAULT_CLIENT_ID");
  expect(none.out).toContain("so nothing was changed");
  expect(running()).toBe(before);
}, 60_000);

live("another store is one line in the settings: the same apps read a private file, which systemd hands them", async () => {
  for (const f of await systemdTree(await lighthouse(estate), await settingsFrom(settingsWith("broom")), "ab".repeat(32))) {
    mkdirSync(dirname(join(repo, f.path)), { recursive: true });
    writeFileSync(join(repo, f.path), f.content);
  }
  git("add", "-A");
  git("commit", "--quiet", "-m", "keys from a file");
  inHost(`mkdir -p /etc/buoy && printf '%s' ${Buffer.from(`BUOY_LAMP=${LAMP}\nHORN='${HORN}'\nBROOM="${BROOM}"\n`).toString("base64")} | base64 -d > /etc/buoy/keys.env && chmod 644 /etc/buoy/keys.env`);
  const open = script("light", "deploy.sh");
  expect(open.status).not.toBe(0);
  expect(open.out).toContain("/etc/buoy/keys.env has mode 644");
  inHost("chmod 600 /etc/buoy/keys.env; rm -f /srv/buoy/env.*; systemctl stop store");
  ok(script("light", "deploy.sh"));
  ok(script("sweep", "deploy.sh"));
  inHost(`systemctl start ${SWEEP}.service`);
  expect(env("web")).toMatchObject({ LAMP, HORN });
  expect(env("health")).toMatchObject({ LAMP, HORN });
  const sweep = env("sweep");
  expect(sweep["BROOM"]).toBe(BROOM);
  expect([sweep["LAMP"], sweep["HORN"]]).toEqual([undefined, undefined]);
}, 120_000);

live("no value is in the journal, a unit, a release or a command line", () => {
  const all = kept();
  expect(all).toContain("cannot start");
  for (const value of [LAMP, "100% 'c'", HORN, BROOM, SECRET, "a-pass"]) expect(all.includes(value)).toBe(false);
});
