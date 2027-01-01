// What the settings add to the units, run for real when MO_SYSTEMD_LIVE=1 (the `estate` lane), against the
// throwaway container of host.ts: a service and a job, each beside a unit as somebody would write it by hand.
//
// systemd sets a sandbox up with mounts, so this container alone may make them: SYS_ADMIN and no filter of
// docker's. It still gets no device, no mount and no network of the host's. Its own mounts are shared, as
// systemd makes them at the boot of a real host: without that no unit in it sees what LoadCredential= hands over.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { systemdTree } from "../src/index.js";
import { ESTATE, LIGHT, SETTINGS, SWEEP, buoy } from "./buoy.js";
import { LIVE } from "./golden.js";
import { ok } from "./host.js";
import { lighthouse, settingsFrom } from "./lighthouse.js";
import { storeOf } from "./made-up-store.js";

const SECRET = "made-up-store-secret";
const HORN = "made-up-horn-value";
const LIGHT_APP = "lighthouse::Buoy.light";
const SWEEP_APP = "lighthouse::Buoy.sweep";
const MAY_MOUNT = ["--cap-add", "SYS_ADMIN", "--security-opt", "seccomp=unconfined", "--security-opt", "apparmor=unconfined"];

const swap = (text: string, from: string, to: string): string => {
  if (!text.includes(from)) throw new Error(`the estate has no ${from}`);
  return text.replace(from, () => to);
};
const REPEATING = swap(
  swap(ESTATE, "exec python3 -u dist/web.py", "python3 dist/report.py web && exec python3 -u dist/web.py"),
  "command: exec python3 -u dist/worker.py\n",
  "command: exec python3 -u dist/worker.py\n                    healthCommand: [python3, dist/report.py, health]\n                    healthTimeoutSeconds: 15\n",
);
// The same job on the model's schedule, every minute.
const SCHEDULED = swap(REPEATING, "exec python3 -u dist/sweep.py", "python3 app/report.py tidy");
const estate = swap(swap(REPEATING, '              schedule: "* * * * *"\n', ""), "exec python3 -u dist/sweep.py", "echo swept >> /srv/buoy/swept");

const LOGIN = "KEYS_VAULT_CLIENT_SECRET:/etc/buoy/login";
const settingsWith = (light: object, sweep: object): string => JSON.stringify({
  ...(JSON.parse(SETTINGS) as Record<string, unknown>),
  secrets: { stores: { vault: { product: "infisical", project: "buoy", env: "prod", url: "http://127.0.0.1:8090" } }, adopted: "vault" },
  environments: {
    Production: {
      apps: { [LIGHT_APP]: { user: "beacon", ...light }, [SWEEP_APP]: { user: "beacon", ...sweep } },
      variables: { [LIGHT_APP]: { HORN: { key: "HORN" } }, [SWEEP_APP]: { HORN: { key: "HORN" } } },
    },
  },
});
const LIGHT_SETTINGS = {
  loadKeys: true,
  loadCredentials: `${LOGIN} chart.json:/etc/buoy/chart.json`,
  lockdown: true,
  protections: "StateDirectory=buoy; UMask=0077; TasksMax=64",
  memoryHigh: "96M",
  memoryMax: "128M",
  startAfter: "store.service",
  restartSeconds: 1,
  restartLimitCount: 3,
  restartLimitSeconds: 60,
};

// What the process can do, in a file of the test's: it tries each thing, and reads what it was handed.
const REPORT = `import ctypes, json, os, socket, sys
def tries(what):
    try:
        what(); return "yes"
    except OSError as e:
        return type(e).__name__
def touch(path):
    return lambda: open(path, "w").close()
handed = os.environ.get("CREDENTIALS_DIRECTORY", "")
status = dict(l.split(":", 1) for l in open("/proc/self/status").read().splitlines())
said = {
    "horn": os.environ.get("HORN"), "login": [n for n in os.environ if n.startswith("KEYS_")],
    "chart": open(handed + "/chart.json").read() if os.path.exists(handed + "/chart.json") else None,
    "original": tries(lambda: open("/etc/buoy/chart.json")), "user": os.getuid() != 0, "cwd": os.getcwd(),
    "writes /srv": tries(touch("/srv/buoy/no")), "writes /etc": tries(touch("/etc/no")), "reads /home": tries(lambda: os.listdir("/home")),
    "writes its own directory": tries(touch(os.environ.get("STATE_DIRECTORY", "/nowhere") + "/yes")),
    "raw socket": tries(lambda: socket.socket(socket.AF_PACKET, socket.SOCK_RAW)),
    "new namespace": "yes" if ctypes.CDLL(None).unshare(0x10000000) == 0 else "no",
    "sees process 1": os.path.exists("/proc/1"), "capabilities": int(status["CapBnd"], 16), "no new privileges": status["NoNewPrivs"].strip(),
    "private /tmp": not os.path.exists("/tmp/of-the-host"), "devices": os.path.exists("/dev/full"), "started": os.environ.get("TIDY_WORD"),
}
out = os.environ.get("STATE_DIRECTORY", "/srv/buoy")
open(out + "/said." + sys.argv[1], "a").write(json.dumps(said) + "\\n")
`;

const { note, script, control, inHost, up, down } = buoy(
  "settings", estate, settingsWith(LIGHT_SETTINGS, { loadKeys: true, loadCredentials: LOGIN, repeatEvery: "3s", repeatFirstAfter: "1s" }), { "report.py": REPORT }, MAY_MOUNT,
);
const put = (path: string, text: string): string => inHost(`mkdir -p "$(dirname ${path})" && echo ${Buffer.from(text).toString("base64")} | base64 -d > ${path}`);
const said = (file: string): Record<string, unknown> => JSON.parse(inHost(`tail -n 1 ${file}`)) as Record<string, unknown>;
async function until(what: string, holds: () => boolean, seconds = 30): Promise<void> {
  for (let i = 0; !holds(); i++) {
    if (i === seconds * 2) throw new Error(`${what} did not happen within ${seconds} seconds`);
    await Bun.sleep(500);
  }
}
/** Every property systemd has for a unit, its words in one order, without those that are its name, its text or its run. */
function properties(unit: string): Map<string, string> {
  const own = /^(Id|Names|Description|FragmentPath|InvocationID|ExecStart(Ex)?|ExecReload(Ex)?|ExecStop(Ex)?|CanStart|SyslogIdentifier|SourcePath|UnitFile\w*|DropInPaths|ActiveState|SubState|LoadState|StateChange\w*|\w*Timestamp\w*|ExecMain\w*|MainPID|ControlGroup\w*|Result|NRestarts|TriggeredBy|Triggers|WantedBy|RequiredBy|ConsistsOf|FreezerState|Job|\w*Current|\w*Peak|MemoryAvailable|EffectiveMemory\w*|EffectiveTasksMax|EffectiveCPUs|\w*NSec|Conflicts|Before|MemoryHigh|CPUUsage\w*|IO\w*|IP\w*(Bytes|Packets)|StatusErrno|StatusText|UID|GID|NeedDaemonReload|CanFreeze|CanLiveMount|DebugInvocation|Perpetual|NextElapse\w*|LastTrigger\w*)=/;
  return new Map(inHost(`systemctl show --all ${unit}`).split("\n").filter((l) => !own.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).split(" ").sort().join(" ")] as const));
}
const score = (unit: string): string => /exposure level for \S+: ([\d.]+)/.exec(inHost(`systemd-analyze security --no-pager ${unit}`))![1]!;

beforeAll(async () => {
  if (!LIVE) return;
  await up();
  inHost("mount --make-rshared / && mkdir -m 700 /srv/store && echo well > /srv/store/mode && touch /tmp/of-the-host");
  put("/srv/store/store.py", storeOf({ HORN }, SECRET));
  put("/etc/systemd/system/store.service", "[Service]\nExecStart=/usr/bin/python3 /srv/store/store.py\n[Install]\nWantedBy=multi-user.target\n");
  inHost("systemctl daemon-reload && systemctl enable --quiet --now store");
  for (const app of [LIGHT, SWEEP]) inHost(`mkdir -p /opt/apps/${app} && umask 077 && echo KEYS_VAULT_CLIENT_ID=buoy > /opt/apps/${app}/app.env`);
}, 300_000);
afterAll(down);

const live = test.skipIf(!LIVE);

live("a deployment stops before it changes anything while a private file is missing or open to others", () => {
  const none = script("light", "deploy.sh");
  expect(none.status).not.toBe(0);
  expect(none.out).toContain("/etc/buoy/login does not exist");
  put("/etc/buoy/login", SECRET);
  put("/etc/buoy/chart.json", '{"made": "up"}');
  inHost("chmod 644 /etc/buoy/login; chmod 600 /etc/buoy/chart.json");
  expect(script("light", "deploy.sh").out).toContain("others than its owner can read /etc/buoy/login");
  expect(inHost(`ls /opt/apps/${LIGHT}`)).toBe("app.env");
  inHost("chmod 600 /etc/buoy/login");
}, 60_000);

live("a locked-down service runs with its private file and its keys, and can do nothing it was not given", () => {
  ok(script("light", "deploy.sh"));
  const web = said("/var/lib/buoy/said.web");
  expect(web).toMatchObject({
    horn: HORN, login: [], chart: '{"made": "up"}', original: "PermissionError", user: true,
    "writes /srv": "OSError", "writes /etc": "OSError", "reads /home": "PermissionError", "writes its own directory": "yes",
    "new namespace": "no", "sees process 1": false, capabilities: 0, "no new privileges": "1", "private /tmp": true, devices: true,
  });
  expect(web["raw socket"]).not.toBe("yes");
  // The health command is handed the same files, with the login among them, and no more of the key store than the app.
  expect(said("/srv/buoy/said.health")).toMatchObject({ horn: HORN, login: [], chart: '{"made": "up"}' });
  expect(ok(control("light", "status"))).toContain("health ok");
}, 120_000);

live("it keeps every protection of a unit written by hand, and systemd rates both the same", () => {
  put("/etc/systemd/system/by-hand.service", `[Unit]
Description=Buoy, by hand
Wants=network-online.target
After=network-online.target store.service
StartLimitIntervalSec=60
StartLimitBurst=3
[Service]
Type=exec
User=beacon
WorkingDirectory=/opt/apps/${LIGHT}/current
EnvironmentFile=/opt/apps/${LIGHT}/app.env
EnvironmentFile=/opt/apps/${LIGHT}/current/.release/release.env
LoadCredential=KEYS_VAULT_CLIENT_SECRET:/etc/buoy/login
LoadCredential=chart.json:/etc/buoy/chart.json
ExecStart=/bin/true
Restart=always
RestartSec=1
TimeoutStopSec=5
MemoryHigh=96M
MemoryMax=128M
TasksMax=64
UMask=0077
StateDirectory=buoy
NoNewPrivileges=true
CapabilityBoundingSet=
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectProc=invisible
ProtectHostname=true
ProtectClock=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectKernelLogs=true
ProtectControlGroups=true
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK
RestrictNamespaces=true
RestrictRealtime=true
RestrictSUIDSGID=true
LockPersonality=true
SystemCallArchitectures=native
SystemCallFilter=@system-service
SystemCallErrorNumber=EPERM
[Install]
WantedBy=multi-user.target
`);
  inHost("systemctl daemon-reload && systemctl start by-hand || true");
  const [hand, made] = [properties("by-hand"), properties(LIGHT)];
  const differs = [...hand.keys()].filter((k) => hand.get(k) !== made.get(k)).map((k) => `${k}: by hand ${hand.get(k)}, generated ${made.get(k)}`);
  note(`# ${hand.size} properties compared; they differ in ${differs.length}\n${differs.join("\n")}\n`);
  expect(differs).toEqual([]);
  note(`# systemd-analyze security: by hand ${score("by-hand")}, generated ${score(LIGHT)}\n\n`);
  expect(score(LIGHT)).toBe(score("by-hand"));
  expect(Number(score(LIGHT))).toBeLessThan(3);
  expect(inHost(`systemctl show -p MemoryHigh,MemoryMax ${LIGHT}`).split("\n").sort()).toEqual(["MemoryHigh=100663296", "MemoryMax=134217728"]);
  expect(inHost(`cat /sys/fs/cgroup/system.slice/${LIGHT}.service/memory.max`)).toBe("134217728");
}, 60_000);

live("a service that keeps failing is left stopped, and control.sh start tries it again", async () => {
  inHost("echo broken > /srv/store/mode && chmod 000 /srv/store/mode; systemctl stop store");
  control("light", "restart", "web");
  await until("the limit", () => inHost(`systemctl show -p Result --value ${LIGHT}`) === "start-limit-hit" || inHost(`systemctl is-failed ${LIGHT} || true`) === "failed", 90);
  inHost("chmod 644 /srv/store/mode; echo well > /srv/store/mode; systemctl start store");
  ok(control("light", "start", "web"));
}, 150_000);

live("a job repeats at its interval, and status has its next run", async () => {
  ok(script("sweep", "deploy.sh"));
  const runs = (): number => inHost("cat /srv/buoy/swept 2>/dev/null || true").split("\n").filter((l) => l !== "").length;
  await until("the third run", () => runs() >= 3, 30);
  expect(ok(control("sweep", "status"))).toMatch(/next run \d{4}-\d\d-\d\d \d\d:\d\d UTC/);
  ok(control("sweep", "stop"));
  const then = runs();
  await Bun.sleep(5_000);
  expect(runs()).toBe(then);
}, 120_000);

live("a job in a directory of its own signs in to the key store and makes up a missed run, from units with no line by hand", async () => {
  const settings = settingsWith(LIGHT_SETTINGS, {
    loadKeys: true, loadCredentials: `${LOGIN} chart.json:/etc/buoy/chart.json`, catchUpMissed: true,
    workingDirectory: "/srv/tidy", environmentFile: "/etc/buoy/tidy.env", lockdown: true, protections: "StateDirectory=tidy",
  });
  const files = systemdTree(await lighthouse(SCHEDULED), await settingsFrom(settings), "ab".repeat(32), ".", { write: "units" }).filter((f) => f.path.includes("/sweep/"));
  expect(files.map((f) => f.path.split("/release/")[1]).sort()).toEqual(["load-keys.sh", `units/${SWEEP}.service`, `units/${SWEEP}.timer`]);
  inHost(`rm -f /etc/systemd/system/${SWEEP}.* && systemctl daemon-reload`);
  for (const f of files) put(f.path.endsWith(".sh") ? "/srv/tidy/.release/load-keys.sh" : `/etc/systemd/system/${f.path.split("/").at(-1)}`, f.content);
  put("/srv/tidy/app/report.py", REPORT);
  put("/etc/buoy/tidy.env", "KEYS_VAULT_CLIENT_ID=buoy\nTIDY_WORD=in-place\n");
  inHost(`chmod 600 /etc/buoy/tidy.env && systemctl daemon-reload && systemd-analyze verify /etc/systemd/system/${SWEEP}.service /etc/systemd/system/${SWEEP}.timer`);
  const runs = (): number => inHost("cat /var/lib/tidy/said.tidy 2>/dev/null || true").split("\n").filter((l) => l !== "").length;
  inHost(`systemctl enable --quiet --now ${SWEEP}.timer`);
  await until("a run on the schedule", () => runs() >= 1, 75);
  expect(said("/var/lib/tidy/said.tidy")).toMatchObject({ horn: HORN, login: [], chart: '{"made": "up"}', cwd: "/srv/tidy", started: "in-place", "writes /srv": "OSError", capabilities: 0 });
  // The host is off over a full minute, as far as the timer can tell, and the run is made up at once when it is on again.
  inHost(`systemctl stop ${SWEEP}.timer && touch -d '-10 minutes' /var/lib/systemd/timers/stamp-${SWEEP}.timer`);
  const second = Number(inHost("date +%-S"));
  if (second > 45) await Bun.sleep((61 - second) * 1000);
  const then = runs();
  inHost(`systemctl start ${SWEEP}.timer`);
  await until("the missed run", () => runs() > then, 8);
  note(`# the made-up run\n${inHost(`systemctl list-timers --all --no-pager ${SWEEP}.timer; tail -n 1 /var/lib/tidy/said.tidy`)}\n`);
}, 180_000);

live("no private value is in a unit, in the journal or in what systemd shows", () => {
  const kept = inHost("journalctl --no-pager -o export; systemctl show 'buoy-*'; cat /etc/systemd/system/buoy-*; cat /proc/[0-9]*/cmdline | tr '\\0' ' '");
  for (const value of [SECRET, HORN]) expect(kept.includes(value)).toBe(false);
});
