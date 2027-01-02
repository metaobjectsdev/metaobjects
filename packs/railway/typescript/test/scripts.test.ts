// The golden scripts run for real, against stand-ins for every command that would reach outside:
// `railway`, `keys-axi`, `npm` and `curl` are small scripts that write what they were given to a
// log. Nothing here calls Railway or a key store. It checks order, what each command is told, and
// that no secret value is ever on a command line or printed.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { railwayTree } from "../src/index.js";
import { GOLDEN } from "./golden.js";
import { SETTINGS, TOLLBRIDGE_YAML, settingsFrom, switchyard, tollbridge, tollbridgeSettings } from "./switchyard.js";

const SIGNALS = "switchyard/deploy/railway/signals";
const WAYFINDER = "quillhaven-b/deploy/railway/wayfinder-eu";
const TOLLS = "tollbridge/deploy/railway/tolls";
/** Signals again, from the same settings without `"reader": "keys-axi"`: its scripts read their environment. */
const PLAIN = "plain/deploy/railway/signals";
/** All services uploaded (two uploaded services, one with watchInclude). */
const ALL_UPLOAD = "all-upload/deploy/railway/tolls";
/** Mixed environments: production has repo/image services, trial has only uploaded services. */
const MIXED_UPLOAD = "mixed-upload/deploy/railway/signals";
/** What the stand-in key store holds under every name: it has what a shell or SQL would trip on. */
const SECRET = `p'a"ss $word\\1`;

const SIGNALS_KEYS = [
  "SIGNALS_CONSOLE_DB_PASSWORD",
  "CONSOLE_SESSION_SECRET",
  "SIGNALS_CONSOLE_YARD_API_CREDENTIAL",
  "SIGNALS_YARD_DB_PASSWORD",
  "SIGNALS_YARD_MOVES_PASSWORD",
  "SIGNALS_REPORTS_DB_PASSWORD",
  "TIMETABLE_API_KEY",
] as const;

const SIGNALS_VARS = [
  "DB_PASSWORD",
  "SESSION_SECRET",
  "TIMES_API_CREDENTIAL",
  "YARD_API_CREDENTIAL",
  "MOVES_HOST",
  "MOVES_PASSWORD",
  "MOVES_PORT",
] as const;

const savedPlan = (changes: readonly Record<string, unknown>[], extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    kind: "railway.config.plan",
    version: 1,
    cliVersion: "5.91.2",
    sourceTree: "sha256:abc",
    environmentId: "env-prod",
    configEtag: "etag-1",
    changeSetHash: "sha256:def",
    changeSet: { version: 1, changes, diagnostics: [] },
    destructive: changes.some((c) => c["severity"] === "destructive"),
    ...extra,
  });

const DEFAULT_PLAN_JSON = savedPlan([
  { kind: "variable.set", address: "service.console", variable: "LOG_LEVEL", summary: "Update variable console.LOG_LEVEL", severity: "safe" },
]);

const RAILWAY = `#!/usr/bin/env bash
stdin=""
case "$1 $2" in
  "variable set"|"ssh --service") stdin=$(cat) ;;
esac
printf 'railway' >> "$LOG"; printf ' %s' "$@" >> "$LOG"; printf '\\n' >> "$LOG"
if [ -n "$stdin" ]; then printf '%s\\n' "$stdin" >> "$STDIN_LOG"; fi
case "$1 $2" in
  "config plan")
    if [ "\${3:-}" = --detailed-exit-code ]; then exit "\${PLAN_EXIT:-0}"; fi
    if [ -n "\${PLAN_FAIL:-}" ]; then echo "Error: plan failed" >&2; exit 1; fi
    n=0; [ ! -e "$STATE/plan_calls" ] || n=$(cat "$STATE/plan_calls")
    n=$((n + 1)); printf '%s' "$n" > "$STATE/plan_calls"
    out_path=""
    args=("$@")
    for ((i=0; i<\${#args[@]}; i++)); do
      if [ "\${args[$i]}" = --out ] && [ $((i + 1)) -lt \${#args[@]} ]; then out_path="\${args[$((i + 1))]}"; fi
    done
    if [ -n "$out_path" ]; then
      if [ -n "\${PLAN_BAD+set}" ]; then
        printf '%s' "$PLAN_BAD" > "$out_path"
      elif [ "$n" = 1 ] && [ -n "\${PLAN_1_JSON:-}" ]; then
        printf '%s' "$PLAN_1_JSON" > "$out_path"
      elif [ "$n" -ge 2 ] && [ -n "\${PLAN_2_JSON:-}" ]; then
        printf '%s' "$PLAN_2_JSON" > "$out_path"
      else
        printf '%s' "\${DEFAULT_PLAN_JSON:-}" > "$out_path"
      fi
    fi
    if [ "$n" = 1 ] && [ -n "\${PLAN_1:-}" ]; then printf '%s\\n' "$PLAN_1"
    elif [ "$n" -ge 2 ] && [ -n "\${PLAN_2:-}" ]; then printf '%s\\n' "$PLAN_2"
    fi ;;
  "config apply")
    plan_arg=""
    has_yes=0
    has_confirm_destructive=0
    args=("$@")
    for ((i=0; i<\${#args[@]}; i++)); do
      case "\${args[$i]}" in
        --yes) has_yes=1 ;;
        --confirm-destructive) has_confirm_destructive=1 ;;
        --plan) if [ $((i + 1)) -lt \${#args[@]} ]; then plan_arg="\${args[$((i + 1))]}"; fi ;;
      esac
    done
    if [ -n "$plan_arg" ]; then
      if [ ! -s "$plan_arg" ]; then echo "Error: saved plan missing or empty: $plan_arg" >&2; exit 1; fi
      cp "$plan_arg" "$STATE/applied_plan.json"
      if jq -e '(.destructive // false) == true or any(.changeSet.changes[]?; .severity == "destructive")' "$plan_arg" >/dev/null 2>&1; then
        if [ "$has_confirm_destructive" = 0 ]; then
          echo "Error: Destructive changes require --confirm-destructive" >&2
          exit 1
        fi
      fi
    fi
    if [ "$has_yes" = 0 ] && [ ! -t 0 ]; then
      echo "Error: Non-interactive mode requires --yes" >&2
      exit 1
    fi
    if [ -n "\${APPLY_FAIL:-}" ]; then echo "Error Apply finished with status failed" >&2; exit 1; fi
    if [ -n "\${APPLY_FAIL_FIRST:-}" ]; then
      case " $* " in *" --confirm-destructive "*) ;; *) echo "Error Apply finished with status failed" >&2; exit 1 ;; esac
    fi ;;
  "up "*)
    svc="" msg=""
    args=("$@")
    for ((i=0; i<\${#args[@]}; i++)); do
      case "\${args[$i]}" in
        --service) svc="\${args[$((i + 1))]}" ;;
        --message) msg="\${args[$((i + 1))]}" ;;
      esac
    done
    if [ -n "\${UP_FAIL_SERVICE:-}" ] && [ "$svc" = "$UP_FAIL_SERVICE" ]; then
      echo "Build failed for $svc" >&2
      exit 1
    fi
    if [ -n "\${UP_SKIP_SERVICE:-}" ] && [ "$svc" = "$UP_SKIP_SERVICE" ]; then
      echo "no changes detected in watch paths, build will skip"
      prev='[]'
      [ ! -e "$STATE/$svc.json" ] || prev="$(cat "$STATE/$svc.json")"
      jq --arg id "$svc-skip-new" --arg msg "$msg" '[{id: $id, status: "SKIPPED", createdAt: "2027-01-02T00:00:00Z", meta: {cliMessage: $msg}}] + .' <<<"$prev" > "$STATE/$svc.json"
      exec /bin/sleep 30
    fi ;;
  "status --json")
    printf '{"id":"proj-1","name":"signals","environments":{"edges":[{"node":{"id":"env-prod","name":"production"}},{"node":{"id":"env-stag","name":"staging"}}]}}' ;;
  "deployment list")
    if [ -e "$STATE/$4.json" ]; then cat "$STATE/$4.json"; exit 0; fi
    status=SUCCESS
    [ ! -e "$STATE/$4" ] || status=$(cat "$STATE/$4")
    if [ "$status" = NONE ]; then printf '[]'; else printf '[{"id":"%s-1","status":"%s","createdAt":"2026-01-01T00:00:00Z","meta":{}}]' "$4" "$status"; fi ;;
  "down --service")
    if [ -e "$STATE/$3.json" ]; then
      jq 'map(if .status == "SUCCESS" then .status = "REMOVED" else . end)' "$STATE/$3.json" > "$STATE/$3.json.new" && mv "$STATE/$3.json.new" "$STATE/$3.json"
    else
      printf REMOVED > "$STATE/$3"
    fi ;;
  "redeploy --service")
    if [ -e "$STATE/$3.json" ]; then
      if ! jq -e 'any(.[]; .status != "REMOVED")' "$STATE/$3.json" >/dev/null; then
        echo "No deployment found for service" >&2; exit 1
      fi
      jq --arg status "\${ROLLED:-SUCCESS}" '
        (sort_by(.createdAt) | reverse) as $all
        | [first($all[] | select(.status != "REMOVED")) | . + {id: (.id + "-again"), status: $status, createdAt: "2026-02-\\(($all | length) + 10)T00:00:00Z"}] + $all' "$STATE/$3.json" > "$STATE/$3.json.new" && mv "$STATE/$3.json.new" "$STATE/$3.json"
    elif [ -e "$STATE/$3" ] && { [ "$(cat "$STATE/$3")" = REMOVED ] || [ "$(cat "$STATE/$3")" = NONE ]; }; then
      echo "No deployment found for service" >&2; exit 1
    else
      printf SUCCESS > "$STATE/$3"
    fi ;;
  "restart --service")
    if [ -n "\${RESTART_HANG:-}" ]; then exec /bin/sleep 30; fi
    if [ -n "\${RESTART_FAIL:-}" ]; then echo "Restart failed" >&2; exit 1; fi ;;
  "domain list") printf '{"domains":['; [ ! -e "$STATE/$4.domain" ] || printf '{"id":"1","type":"service","domain":"%s"}' "$(cat "$STATE/$4.domain")"; printf ']}' ;;
  "domain --service") printf '%s-staging.up.railway.app' "$3" > "$STATE/$3.domain" ;;
  "api query"*)
    case "$2" in
      *environmentPatches*)
        if [ -n "\${PATCH_ERROR:-}" ]; then
          jq -n --arg err "$PATCH_ERROR" '{data:{environmentPatches:{edges:[{node:{createdAt:"2026-12-31T15:08:37Z",status:"COMMITTED",message:"Deploy PostgreSQL",lastAppliedError:null}},{node:{createdAt:"2026-12-31T15:08:36Z",status:"FAILED",message:"Apply Railway configuration",lastAppliedError:$err}}]}}}'
        else
          printf '{"data":{"environmentPatches":{"edges":[]}}}'
        fi ;;
      *)
        if grep -qx "\${4#id=}" "$STATE/gone" 2>/dev/null; then printf '{"data":{"deployment":{"canRollback":false}}}'; else printf '{"data":{"deployment":{"canRollback":true}}}'; fi ;;
    esac ;;
  "api mutation"*)
    id="\${4#id=}"
    case "$2" in
      *deploymentRestart*)
        if [ -n "\${RESTART_FAIL:-}" ]; then printf '{"data":{"deploymentRestart":false}}'; else printf '{"data":{"deploymentRestart":true}}'; fi ;;
      *deploymentRedeploy*)
        if [ -n "\${REFUSED:-}" ]; then printf '{"data":{"deploymentRedeploy":null}}'; exit 0; fi
        for f in "$STATE"/*.json; do
          [ -e "$f" ] || continue
          if jq -e --arg id "$id" 'any(.[]; .id == $id)' "$f" >/dev/null; then
            # Like Railway in step 7b, deploymentRedeploy keeps the service's current variables ($STATE/service_vars).
            jq --arg id "$id" --arg status "\${ROLLED:-SUCCESS}" '
              [first(.[] | select(.id == $id)) + {id: ($id + "-again"), status: $status, createdAt: "2026-02-\\(length + 10)T00:00:00Z"}] + map(if .status == "SUCCESS" or .status == "FAILED" or .status == "CRASHED" then .status = "REMOVED" else . end)' "$f" > "$f.new" && mv "$f.new" "$f"
          fi
        done
        printf '{"data":{"deploymentRedeploy":{"id":"%s-again","status":"%s"}}}' "$id" "\${ROLLED:-SUCCESS}" ;;
      *)
        if [ -n "\${ROLLBACK_ERROR:-}" ]; then jq -n --arg err "$ROLLBACK_ERROR" '{errors:[{message:$err}],data:{deploymentRollback:null}}'; exit 0; fi
        if [ -n "\${REFUSED:-}" ]; then printf '{"data":{"deploymentRollback":false}}'; exit 0; fi
        matched=0
        for f in "$STATE"/*.json; do
          [ -e "$f" ] || continue
          if jq -e --arg id "$id" 'any(.[]; .id == $id)' "$f" >/dev/null; then
            if jq -e --arg id "$id" 'first(.[] | select(.id == $id)) | has("vars")' "$f" >/dev/null; then
              jq -r --arg id "$id" 'first(.[] | select(.id == $id)).vars' "$f" > "$STATE/service_vars"
            fi
            jq --arg id "$id" --arg status "\${ROLLED:-SUCCESS}" '
              [first(.[] | select(.id == $id)) + {id: ($id + "-again"), status: $status, createdAt: "2026-02-\\(length + 10)T00:00:00Z"}] + map(if .status == "SUCCESS" or .status == "FAILED" or .status == "CRASHED" then .status = "REMOVED" else . end)' "$f" > "$f.new" && mv "$f.new" "$f"
            matched=1
          fi
        done
        if [ "$matched" = 0 ] && [ -e "$STATE/\${id%-1}" ]; then printf '%s' "\${ROLLED:-SUCCESS}" > "$STATE/\${id%-1}"; fi
        printf '{"data":{"deploymentRollback":true}}' ;;
    esac ;;
  "ssh --service")
    if [ -n "\${SSH_FAIL:-}" ]; then echo "$SSH_FAIL" >&2; exit 1; fi ;;
  "variable list") printf '%s' "\${VARIABLES:-{\\}}" ;;
esac
`;
const KEYS_AXI = `#!/usr/bin/env bash
printf 'keys-axi' >> "$LOG"; printf ' %s' "$@" | head -n 1 >> "$LOG"; printf '\\n' >> "$LOG"
if [ "$1" = ls ]; then
  if [ -n "\${VAULT+set}" ]; then
    printf '%s' "$VAULT"
  else
    jq -n --arg missing "\${MISSING:-}" '{secrets: ["SIGNALS_CONSOLE_DB_PASSWORD","CONSOLE_SESSION_SECRET","SIGNALS_CONSOLE_YARD_API_CREDENTIAL","SIGNALS_YARD_DB_PASSWORD","SIGNALS_YARD_MOVES_PASSWORD","SIGNALS_REPORTS_DB_PASSWORD","TIMETABLE_API_KEY"] | map(select(. != $missing) | {name: .})}'
  fi
  exit 0
fi
while [ "$#" -gt 0 ] && [ "$1" != -- ]; do [ "$1" = --only ] && name=$2; shift; done
shift
[ "$name" = "\${MISSING:-}" ] || export "$name=$SECRET"
exec "$@"
`;
const LOGGED = (name: string): string => `#!/usr/bin/env bash\nprintf '${name}' >> "$LOG"; printf ' %s' "$@" >> "$LOG"; printf '\\n' >> "$LOG"\n`;

let dir = "";
beforeAll(async () => {
  dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-railway-scripts-"));
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "state"));
  for (const [name, text] of Object.entries({ railway: RAILWAY, "keys-axi": KEYS_AXI, npm: LOGGED("npm"), sleep: "#!/bin/sh\n", curl: `${LOGGED("curl")}exit "\${CURL_EXIT:-0}"\n` })) {
    writeFileSync(join(dir, "bin", name), text, { mode: 0o755 });
  }
  for (const p of [SIGNALS, WAYFINDER, TOLLS]) cpSync(join(GOLDEN, p), join(dir, p), { recursive: true });
  for (const p of [SIGNALS, WAYFINDER, TOLLS]) for (const f of ["stamp.sh", "stamp.model"]) cpSync(join(GOLDEN, p, "../..", f), join(dir, p, "../..", f));
  const settings = JSON.parse(SETTINGS) as { secrets: { stores: Record<string, { reader?: string }> } };
  for (const store of Object.values(settings.secrets.stores)) delete store.reader;
  for (const { path, content } of railwayTree(await switchyard(), await settingsFrom(JSON.stringify(settings)), "ab".repeat(32))) {
    mkdirSync(dirname(join(dir, "plain", path)), { recursive: true });
    writeFileSync(join(dir, "plain", path), content);
  }
  // All-upload Tollbridge: every service uses source: upload, with watchInclude on gate.
  const uploadYaml = TOLLBRIDGE_YAML.replace("                    context: gate\n", "                    context: gate\n                    watchInclude: [gate/**]\n");
  const uploadSettings = JSON.parse(tollbridgeSettings()) as { environments: { Production: { apps: Record<string, Record<string, unknown>> } } };
  uploadSettings.environments.Production.apps["tollbridge::Tolls.gate"] = { source: "upload" };
  uploadSettings.environments.Production.apps["tollbridge::Tolls.ledger"] = { source: "upload" };
  uploadSettings.environments.Production.apps["tollbridge::Tolls.kiosk"] = { source: "upload" };
  for (const { path, content } of railwayTree(await tollbridge(uploadYaml), await settingsFrom(JSON.stringify(uploadSettings)), "ab".repeat(32))) {
    mkdirSync(dirname(join(dir, "all-upload", path)), { recursive: true });
    writeFileSync(join(dir, "all-upload", path), content);
  }
  // Mixed Signals: Production uses repo/image, Staging uses only uploads.
  const mixedSettings = JSON.parse(SETTINGS) as { environments: { Staging: { apps: Record<string, Record<string, unknown>> } } };
  for (const app of Object.keys(mixedSettings.environments.Staging.apps)) {
    mixedSettings.environments.Staging.apps[app] = { source: "upload" };
  }
  for (const app of ["switchyard::Signals.lamps", "switchyard::Signals.yard", "switchyard::Signals.seed", "switchyard::Signals.tidy"]) {
    // Only console is a non-image app in staging unless lamps stays image; keep staging with only uploaded console + yard + seed + tidy.
    if (app !== "switchyard::Signals.lamps") mixedSettings.environments.Staging.apps[app] = { source: "upload" };
  }
  for (const { path, content } of railwayTree(await switchyard(), await settingsFrom(JSON.stringify(mixedSettings)), "ab".repeat(32))) {
    mkdirSync(dirname(join(dir, "mixed-upload", path)), { recursive: true });
    writeFileSync(join(dir, "mixed-upload", path), content);
  }
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The release, as CI passes it where there is no git checkout: the scripts run outside one here. */
const RELEASE = {
  RELEASE_COMMIT: "1".repeat(40),
  RELEASE_VERSION: "1.2.3",
  RELEASE_CREATED: "2026-01-31T09:30:00Z",
  RELEASE_REPOSITORY: "https://git.example.com/tolls.git",
};

interface Run {
  readonly status: number | null;
  readonly output: string;
  /** Each command the script ran, as it was given. */
  readonly calls: string[];
  /** Everything piped into `railway`. */
  readonly piped: string;
}

function run(project: string, script: string, args: readonly string[], env: Readonly<Record<string, string>> = {}, timeout?: number): Run {
  const log = join(dir, "log");
  const stdinLog = join(dir, "stdin");
  for (const f of [log, stdinLog]) rmSync(f, { force: true });
  const r = spawnSync("bash", [join(dir, project, script), ...args], {
    encoding: "utf8",
    input: "",
    ...(timeout !== undefined ? { timeout } : {}),
    env: { PATH: `${join(dir, "bin")}:${process.env["PATH"]}`, HOME: dir, LOG: log, STDIN_LOG: stdinLog, STATE: join(dir, "state"), SECRET, DEFAULT_PLAN_JSON, ...RELEASE, ...env },
  });
  const read = (f: string): string => (existsSync(f) ? readFileSync(f, "utf8") : "");
  return { status: r.status, output: r.stdout + r.stderr, calls: read(log).split("\n").filter((l) => l !== ""), piped: read(stdinLog) };
}

/** Runs a script inside a real pseudo-terminal (`[ -t 0 ]` is true), sending `reply` when prompted. */
function runPty(project: string, script: string, args: readonly string[], reply: string, env: Readonly<Record<string, string>> = {}): Run {
  const log = join(dir, "log");
  const stdinLog = join(dir, "stdin");
  for (const f of [log, stdinLog]) rmSync(f, { force: true });
  const py = `
import os, pty, select, sys, time
pid, fd = pty.fork()
if pid == 0:
    os.execvp("bash", ["bash"] + sys.argv[2:])
reply = sys.argv[1].encode("utf-8")
sent = False
out = bytearray()
deadline = time.time() + 10
while time.time() < deadline:
    r, _, _ = select.select([fd], [], [], 0.1)
    if r:
        try:
            chunk = os.read(fd, 4096)
        except OSError:
            break
        if not chunk:
            break
        out.extend(chunk)
        if not sent and b"yes" in out.lower() and b"confirm" in out.lower():
            os.write(fd, reply)
            sent = True
    done_pid, status = os.waitpid(pid, os.WNOHANG)
    if done_pid == pid:
        while True:
            r2, _, _ = select.select([fd], [], [], 0.05)
            if not r2:
                break
            try:
                chunk = os.read(fd, 4096)
                if not chunk:
                    break
                out.extend(chunk)
            except OSError:
                break
        sys.stdout.buffer.write(out)
        sys.stdout.buffer.flush()
        sys.exit(os.waitstatus_to_exitcode(status))
if time.time() < deadline:
    _, status = os.waitpid(pid, 0)
    sys.stdout.buffer.write(out)
    sys.stdout.buffer.flush()
    sys.exit(os.waitstatus_to_exitcode(status))
sys.stdout.buffer.write(out)
sys.exit(124)
`;
  const r = spawnSync("python3", ["-c", py, reply, join(dir, project, script), ...args], {
    encoding: "utf8",
    timeout: 15_000,
    env: { PATH: `${join(dir, "bin")}:${process.env["PATH"]}`, HOME: dir, LOG: log, STDIN_LOG: stdinLog, STATE: join(dir, "state"), SECRET, DEFAULT_PLAN_JSON, ...RELEASE, ...env },
  });
  const read = (f: string): string => (existsSync(f) ? readFileSync(f, "utf8") : "");
  return { status: r.status, output: r.stdout + r.stderr, calls: read(log).split("\n").filter((l) => l !== ""), piped: read(stdinLog) };
}

/** The secret is in no argument and in nothing printed. */
function keptSecret(r: Run): void {
  expect(r.calls.join("\n")).not.toContain(SECRET);
  expect(r.output).not.toContain(SECRET);
}

describe("every script refuses what it does not know, before it reaches anything", () => {
  test.each(["deploy.sh", "doctor.sh", "provision.sh", "sync-secrets.sh"])("%s", (script) => {
    for (const args of [[], ["prod"], ["production", "--force"]]) {
      // doctor.sh takes no flag after the environment; the rest name the one they do not know.
      if (script === "doctor.sh" && args.length === 2) continue;
      const r = run(SIGNALS, script, args);
      expect(r.status).toBe(2);
      expect(r.output).toContain("usage: bash deploy/railway/signals/");
      expect(r.calls).toEqual([]);
    }
  });
});

describe("sync-secrets.sh", () => {
  test("checks the vault, links the project, then pipes each key to its variable", () => {
    const r = run(SIGNALS, "sync-secrets.sh", ["production"]);
    expect(r.status).toBe(0);
    expect(r.calls[0]).toBe("keys-axi ls --project signals --env prod --json");
    expect(r.calls[1]).toBe("railway link --project signals --environment production");
    expect(r.calls).toContain("railway variable set SESSION_SECRET --stdin --service console --environment production --skip-deploys");
    expect(r.output).toContain("copied CONSOLE_SESSION_SECRET to SESSION_SECRET on service console (production)");
    expect(r.piped.split("\n")[0]).toBe(SECRET);
    keptSecret(r);
  });

  test("--dry-run names them and calls nothing", () => {
    const r = run(SIGNALS, "sync-secrets.sh", ["staging", "--dry-run"]);
    expect(r.status).toBe(0);
    expect(r.calls).toEqual([]);
    expect(r.output).toContain("would copy CONSOLE_SESSION_SECRET from signals/staging to SESSION_SECRET on service console (staging)");
  });

  test("stops at a key the store does not have, and sets nothing for it", () => {
    const r = run(SIGNALS, "sync-secrets.sh", ["production"], { MISSING: "CONSOLE_SESSION_SECRET" });
    expect(r.status).not.toBe(0);
    expect(r.output).toContain("CONSOLE_SESSION_SECRET is not in the vault");
    expect(r.calls.some((c) => c.includes("variable set SESSION_SECRET"))).toBe(false);
  });
});

describe("provision.sh", () => {
  test("sends the model's SQL to the database, and leaves passwords alone", () => {
    const r = run(WAYFINDER, "provision.sh", ["production"]);
    expect(r.status).toBe(0);
    expect(r.piped).toContain(readFileSync(join(GOLDEN, WAYFINDER, "provision/wayfinder_db.sql"), "utf8").trim());
    expect(r.piped).not.toContain("PASSWORD '");
    expect(r.calls.some((c) => c.includes("variable set"))).toBe(false);
  });

  test("--passwords gives a login one new password, and the same one to the service that runs as it", () => {
    const r = run(WAYFINDER, "provision.sh", ["production", "--passwords"]);
    expect(r.status).toBe(0);
    const made = /ALTER ROLE wayfinder_planner PASSWORD '([0-9a-f]{64})';\n([0-9a-f]{64})\n/.exec(r.piped);
    expect(made?.[1]).toBeDefined();
    expect(made![2]).toBe(made![1]!);
    expect(r.calls).toContain("railway variable set DB_PASSWORD --stdin --service wayfinder-planner --environment production --skip-deploys");
    expect(r.calls.join("\n") + r.output).not.toContain(made![1]!);
    // Each login has its own.
    expect(/ALTER ROLE wayfinder_solver PASSWORD '([0-9a-f]{64})'/.exec(r.piped)![1]).not.toBe(made![1]!);
  });

  test("a stored password reaches the database quoted, and nothing else", () => {
    const r = run(SIGNALS, "provision.sh", ["production", "--passwords"]);
    expect(r.status).toBe(0);
    expect(r.piped).toContain(`ALTER ROLE signals_yard PASSWORD '${SECRET.replace("'", "''")}';`);
    keptSecret(r);
  });

  test("a password the store does not have is an error, not an empty password", () => {
    const r = run(SIGNALS, "provision.sh", ["production", "--passwords"], { MISSING: "SIGNALS_YARD_DB_PASSWORD" });
    expect(r.status).not.toBe(0);
    expect(r.piped).not.toContain("ALTER ROLE signals_yard PASSWORD");
  });

  test("prints the last railway ssh error when waiting for the database times out", () => {
    const r = run(WAYFINDER, "provision.sh", ["production"], { PROVISION_WAIT: "0", SSH_FAIL: "Permission denied (publickey)." });
    expect(r.status).toBe(1);
    expect(r.output).toContain("took no connection over railway ssh within 0 seconds");
    expect(r.output).toContain("Permission denied (publickey).");
  });

  test("stops on the first signup_required refusal with the IdentityAgent reason instead of retrying", () => {
    const r = run(WAYFINDER, "provision.sh", ["production"], { SSH_FAIL: "ssh: signup_required" }, 2000);
    expect(r.status).toBe(1);
    expect(r.calls.filter((c) => c.startsWith("railway ssh "))).toHaveLength(1);
    expect(r.output).toContain("signup_required");
    expect(r.output).toContain("IdentityAgent");
    expect(r.output).toContain("SSH_AUTH_SOCK");
    expect(r.output).not.toContain("took no connection");
  });
});

describe("deploy.sh", () => {
  const VAULT = JSON.stringify({ secrets: [] });
  const steps = (r: Run): string[] => r.calls.map((c) => c.split(" ").slice(0, 3).join(" ")).filter((c, i, all) => c !== all[i - 1]);

  test("a checkout with uncommitted changes never reaches production, and nothing is called", () => {
    const refused = run(TOLLS, "deploy.sh", ["production"], { RELEASE_VERSION: "1.2.3-dirty" });
    expect({ status: refused.status === 0, calls: refused.calls }).toEqual({ status: false, calls: [] });
    expect(refused.output).toContain("has uncommitted changes (version 1.2.3-dirty): that never goes to production");
    const unsaid = run(TOLLS, "deploy.sh", ["production"], { RELEASE_COMMIT: "" });
    expect({ status: unsaid.status === 0, calls: unsaid.calls }).toEqual({ status: false, calls: [] });
  });

  test("a version a shell would act on reaches Railway as it is", () => {
    const version = `1.0$(touch "$HOME/pwned")'"\`id\`;x`;
    const r = run(TOLLS, "deploy.sh", ["production", "--yes"], { VARIABLES: JSON.stringify({ DB_PASSWORD: SECRET }), RELEASE_VERSION: version });
    expect(r.calls).toContain(`railway variable set RELEASE_VERSION=${version} --service tolls-kiosk --environment production --skip-deploys`);
    expect(existsSync(join(dir, "pwned"))).toBe(false);
  });

  test("copies the keys, plans, applies, then checks", () => {
    const r = run(SIGNALS, "deploy.sh", ["staging", "--yes"]);
    const at = (text: string): number => r.calls.findIndex((c) => c.startsWith(text));
    expect(at("railway variable set")).toBeGreaterThan(-1);
    expect(at("railway config plan")).toBeGreaterThan(at("railway variable set"));
    expect(at("railway config apply")).toBeGreaterThan(at("railway config plan"));
    expect(at("railway variable list")).toBeGreaterThan(at("railway config apply"));
    expect(r.calls.some((c) => c.startsWith("railway redeploy"))).toBe(false);
    keptSecret(r);
  });

  test("--first applies before anything is set on a service, then provisions, copies and deploys again", () => {
    const r = run(SIGNALS, "deploy.sh", ["production", "--first", "--yes"]);
    const at = (text: string): number => r.calls.findIndex((c) => c.startsWith(text));
    expect(r.calls.some((c) => c.startsWith("railway config apply") && c.includes("--yes"))).toBe(true);
    expect(at("railway ssh")).toBeGreaterThan(at("railway config apply"));
    expect(at("railway variable set")).toBeGreaterThan(at("railway ssh"));
    expect(at("railway redeploy")).toBeGreaterThan(at("railway variable set"));
    expect(r.calls.filter((c) => c.startsWith("railway redeploy"))).toEqual(
      ["console", "signals-lamps", "signals-seed", "signals-tidy", "signals-yard"].map((s) => `railway redeploy --service ${s} --yes`),
    );
    expect(r.calls).toContain("curl -fsS -o /dev/null --max-time 10 https://signals.switchyard.example/health");
    expect(steps(r).at(-1)).toBe("curl -fsS -o");
  });

  test("--first leaves a service with no source to the upload that gives it one", () => {
    const r = run(SIGNALS, "deploy.sh", ["staging", "--first", "--yes"]);
    expect(r.calls.filter((c) => c.startsWith("railway redeploy"))).toEqual(["railway redeploy --service console --yes"]);
  });

  test("uploads a service whose source is an upload after the apply, from its folder of the repository, at every run", () => {
    for (const args of [["production", "--yes"], ["production", "--yes", "--redeploy"]]) {
      const r = run(TOLLS, "deploy.sh", args, { VARIABLES: JSON.stringify({ DB_PASSWORD: SECRET }) });
      expect(r.status).toBe(0);
      const at = (text: string): number => r.calls.findIndex((c) => c.startsWith(text));
      expect(r.calls).toContain(`railway up ../../../kiosk --path-as-root --service tolls-kiosk --environment production --ci --message 1.2.3, commit ${RELEASE.RELEASE_COMMIT}`);
      expect(at("railway up")).toBeGreaterThan(at("railway config apply"));
      // Told before the upload that runs with it, and after the apply, which keeps what the file names.
      const told = r.calls.filter((c) => c.startsWith("railway variable set RELEASE_"));
      expect(told.slice(0, 4)).toEqual(Object.entries(RELEASE).map(([k, v]) => `railway variable set ${k}=${v} --service tolls-kiosk --environment production --skip-deploys`));
      expect(told[4]).toMatch(/^railway variable set RELEASE_MODEL=sha256:[0-9a-f]{64} --service tolls-kiosk /);
      expect(at("railway variable set RELEASE_COMMIT")).toBeGreaterThan(at("railway config apply"));
      expect(at("railway up")).toBeGreaterThan(at("railway variable set RELEASE_MODEL"));
      expect(at("curl -fsS -o /dev/null --max-time 10 https://kiosk.tollbridge.example/ready")).toBeGreaterThan(at("railway up"));
      // The upload deployed it: --redeploy deploys the others again, and never it.
      expect(r.calls.filter((c) => c.startsWith("railway redeploy"))).toEqual(args.includes("--redeploy") ? ["railway redeploy --service tolls-gate --yes", "railway redeploy --service tolls-ledger --yes"] : []);
    }
  });

  test("--first with a region moves a newly created empty database, never an existing one, and prints Railway's apply reason", () => {
    const resetPlan = (): void => rmSync(join(dir, "state", "plan_calls"), { force: true });
    const fullVault = JSON.stringify({ secrets: SIGNALS_KEYS.map((name) => ({ name })) });
    const fullVars = JSON.stringify(Object.fromEntries(SIGNALS_VARS.map((n) => [n, SECRET])));
    const reason = "Services with volumes cannot be deployed to multiple regions.";
    const createPlan = [
      "Plan: 2 to add, 1 to change, 0 to destroy",
      "  + Create database signals-db",
      "  ~ Set signals-db source during creation",
      "  + Create service console",
    ].join("\n");
    const createPlanJson = savedPlan([
      { kind: "resource.create", address: "database.signals-db", resource: { type: "database", name: "signals-db" }, summary: "Create database signals-db", severity: "safe" },
      { kind: "resource.update", address: "database.signals-db", summary: "Set signals-db source during creation", severity: "safe" },
      { kind: "resource.create", address: "service.console", resource: { type: "service", name: "console" }, summary: "Create service console", severity: "safe" },
    ]);
    const movePlan = [
      "Plan: 0 to add, 1 to change, 0 to destroy",
      "  ~ Move database signals-db to europe-west4-drams3a",
      "",
      "! 1 destructive change(s) will remove Railway resources or variables.",
    ].join("\n");
    const movePlanJson = savedPlan([
      { kind: "resource.update", address: "database.signals-db", field: "deploy", summary: "Move database signals-db to europe-west4-drams3a", severity: "destructive" },
    ]);

    // 1. Brand-new database created by this --first run: moves empty DB and reaches a running app.
    resetPlan();
    const ok = run(SIGNALS, "deploy.sh", ["production", "--first", "--yes"], {
      VAULT: fullVault,
      VARIABLES: fullVars,
      PLAN_1: createPlan,
      PLAN_1_JSON: createPlanJson,
      PLAN_2: movePlan,
      PLAN_2_JSON: movePlanJson,
      APPLY_FAIL_FIRST: "1",
      PATCH_ERROR: reason,
    });
    expect(ok.status).toBe(0);
    const applyCalls = ok.calls.filter((c) => c.startsWith("railway config apply"));
    expect(applyCalls.some((c) => c.includes("--confirm-destructive"))).toBe(true);
    expect(applyCalls.findIndex((c) => c.includes("--confirm-destructive"))).toBeGreaterThan(applyCalls.findIndex((c) => !c.includes("--confirm-destructive")));
    expect(ok.calls).toContain("curl -fsS -o /dev/null --max-time 10 https://signals.switchyard.example/health");

    // 2. Existing database (not created in plan 1): must never move or offer to move it without confirmation.
    for (const args of [["production", "--first", "--yes"], ["production", "--first"]]) {
      resetPlan();
      const existing = run(SIGNALS, "deploy.sh", args, {
        VAULT: fullVault,
        PLAN_1: movePlan,
        PLAN_1_JSON: movePlanJson,
        PLAN_2: movePlan,
        PLAN_2_JSON: movePlanJson,
        APPLY_FAIL_FIRST: "1",
        PATCH_ERROR: reason,
      });
      expect(existing.status).toBe(1);
      expect(existing.calls.some((c) => c.includes("--confirm-destructive"))).toBe(false);
    }

    // 3. Mixed: one new database + one existing database to move -> must refuse to move.
    resetPlan();
    const mixed = run(SIGNALS, "deploy.sh", ["production", "--first", "--yes"], {
      VAULT: fullVault,
      PLAN_1: "Plan: 1 to add, 0 to change, 0 to destroy\n  + Create database signals-cache",
      PLAN_1_JSON: savedPlan([{ kind: "resource.create", address: "database.signals-cache", resource: { type: "database", name: "signals-cache" }, summary: "Create database signals-cache", severity: "safe" }]),
      PLAN_2: "Plan: 0 to add, 2 to change, 0 to destroy\n  ~ Move database signals-db to europe-west4-drams3a\n  ~ Move database signals-cache to europe-west4-drams3a",
      PLAN_2_JSON: savedPlan([
        { kind: "resource.update", address: "database.signals-db", field: "deploy", summary: "Move database signals-db to europe-west4-drams3a", severity: "destructive" },
        { kind: "resource.update", address: "database.signals-cache", field: "deploy", summary: "Move database signals-cache to europe-west4-drams3a", severity: "destructive" },
      ]),
      APPLY_FAIL_FIRST: "1",
      PATCH_ERROR: reason,
    });
    expect(mixed.status).toBe(1);
    expect(mixed.calls.some((c) => c.includes("--confirm-destructive"))).toBe(false);
    expect(mixed.output).toContain(reason);

    // 4. Normal deploy apply failure prints Railway's own reason.
    resetPlan();
    const failed = run(SIGNALS, "deploy.sh", ["production", "--yes"], {
      VAULT: fullVault,
      APPLY_FAIL: "1",
      PATCH_ERROR: "Invalid service configuration.",
    });
    expect(failed.status).toBe(1);
    expect(failed.output).toContain("Invalid service configuration.");
  });

  test("deletions: lists kind and name, stops without terminal, never lets --yes confirm alone, pins the exact plan, and refuses when the list changes", () => {
    const resetPlan = (): void => {
      rmSync(join(dir, "state", "plan_calls"), { force: true });
      rmSync(join(dir, "state", "applied_plan.json"), { force: true });
    };
    const fullVault = JSON.stringify({ secrets: SIGNALS_KEYS.map((name) => ({ name })) });
    const fullVars = JSON.stringify(Object.fromEntries(SIGNALS_VARS.map((n) => [n, SECRET])));
    const delPlanA = savedPlan([
      { kind: "resource.delete", address: "service.legacy-api", previous: { type: "service", name: "legacy-api" }, summary: "Delete service legacy-api", severity: "destructive" },
      { kind: "variable.delete", address: "service.console", variable: "LEGACY_KEY", previous: SECRET, summary: "Delete variable console.LEGACY_KEY", severity: "destructive" },
    ]);
    const delPlanB = savedPlan([
      { kind: "resource.delete", address: "service.legacy-api", previous: { type: "service", name: "legacy-api" }, summary: "Delete service legacy-api", severity: "destructive" },
      { kind: "variable.delete", address: "service.console", variable: "LEGACY_KEY", previous: SECRET, summary: "Delete variable console.LEGACY_KEY", severity: "destructive" },
      { kind: "resource.delete", address: "database.old-db", previous: { type: "database", name: "old-db" }, summary: "Delete database old-db", severity: "destructive" },
    ]);

    // 1. Without a terminal, even with --yes: stops, lists each deletion by kind and name, prints one --confirm-deletions option, never calls apply.
    resetPlan();
    const blocked = run(SIGNALS, "deploy.sh", ["production", "--yes"], { VAULT: fullVault, VARIABLES: fullVars, PLAN_1_JSON: delPlanA });
    expect(blocked.status).toBe(1);
    expect(blocked.output).toContain("service legacy-api");
    expect(blocked.output).toContain("variable console.LEGACY_KEY");
    expect(blocked.calls.some((c) => c.startsWith("railway config apply"))).toBe(false);
    keptSecret(blocked);
    const match = /--confirm-deletions=([0-9a-f]{12})/.exec(blocked.output);
    expect(match).not.toBeNull();
    const fpA = match![1]!;

    // 2. Re-running with that exact option applies THAT pinned plan (--plan <same file>) with --confirm-destructive and reaches doctor.sh.
    for (const args of [["production", "--yes", `--confirm-deletions=${fpA}`], ["production", `--confirm-deletions=${fpA}`]]) {
      resetPlan();
      const confirmed = run(SIGNALS, "deploy.sh", args, { VAULT: fullVault, VARIABLES: fullVars, PLAN_1_JSON: delPlanA });
      expect(confirmed.status).toBe(0);
      const planCall = confirmed.calls.find((c) => c.startsWith("railway config plan --out "));
      const applyCall = confirmed.calls.find((c) => c.startsWith("railway config apply "));
      expect(planCall).toBeDefined();
      expect(applyCall).toBeDefined();
      const outPath = /--out (\S+)/.exec(planCall!)![1]!;
      expect(applyCall).toContain(`--plan ${outPath}`);
      expect(applyCall).toContain("--confirm-destructive");
      expect(readFileSync(join(dir, "state", "applied_plan.json"), "utf8")).toBe(delPlanA);
      expect(confirmed.calls).toContain("curl -fsS -o /dev/null --max-time 10 https://signals.switchyard.example/health");
      keptSecret(confirmed);
    }

    // 3. When the deletion list changes (an extra deletion appears, or deletions disappear): old fingerprint is refused and apply is NEVER called.
    resetPlan();
    const changed = run(SIGNALS, "deploy.sh", ["production", "--yes", `--confirm-deletions=${fpA}`], { VAULT: fullVault, VARIABLES: fullVars, PLAN_1_JSON: delPlanB });
    expect(changed.status).toBe(1);
    expect(changed.output).toContain("database old-db");
    expect(changed.calls.some((c) => c.startsWith("railway config apply"))).toBe(false);
    const fpB = /re-run with --confirm-deletions=([0-9a-f]{12})/.exec(changed.output)?.[1];
    expect(fpB).toBeDefined();
    expect(fpB).not.toBe(fpA);

    resetPlan();
    const noMoreDeletions = run(SIGNALS, "deploy.sh", ["production", "--yes", `--confirm-deletions=${fpA}`], { VAULT: fullVault, VARIABLES: fullVars, PLAN_1_JSON: savedPlan([]) });
    expect(noMoreDeletions.status).toBe(1);
    expect(noMoreDeletions.calls.some((c) => c.startsWith("railway config apply"))).toBe(false);

    // 3b. Only the documented --confirm-deletions=<hash> spelling is accepted; a space-separated value is rejected.
    resetPlan();
    const spaceSeparated = run(SIGNALS, "deploy.sh", ["production", "--yes", "--confirm-deletions", fpA], { VAULT: fullVault, VARIABLES: fullVars, PLAN_1_JSON: delPlanA });
    expect(spaceSeparated.status).toBe(2);
    expect(spaceSeparated.output).toContain("usage:");
    expect(spaceSeparated.calls.some((c) => c.startsWith("railway config apply"))).toBe(false);

    // 4. Unreadable, empty, malformed, or inconsistent plan output stops and NEVER calls apply.
    for (const bad of ["", "not-json", "{}", JSON.stringify({ changeSet: { changes: "nope" } }), JSON.stringify({ changeSet: { changes: [] }, destructive: true }), JSON.stringify({ changeSet: { changes: [{ kind: "resource.delete", severity: "destructive" }] }, destructive: true })]) {
      resetPlan();
      const unreadable = run(SIGNALS, "deploy.sh", ["production", "--yes"], { VAULT: fullVault, VARIABLES: fullVars, PLAN_BAD: bad });
      expect(unreadable.status).toBe(1);
      expect(unreadable.calls.some((c) => c.startsWith("railway config apply"))).toBe(false);
    }
    resetPlan();
    const planFailed = run(SIGNALS, "deploy.sh", ["production", "--yes"], { VAULT: fullVault, VARIABLES: fullVars, PLAN_FAIL: "1" });
    expect(planFailed.status).toBe(1);
    expect(planFailed.calls.some((c) => c.startsWith("railway config apply"))).toBe(false);

    // 5. At a real terminal: asks a separate confirmation question (even with --yes); "no" or "y" stops, "yes" applies the pinned plan.
    for (const args of [["production"], ["production", "--yes"]]) {
      for (const reply of ["no\n", "y\n"]) {
        resetPlan();
        const declined = runPty(SIGNALS, "deploy.sh", args, reply, { VAULT: fullVault, VARIABLES: fullVars, PLAN_1_JSON: delPlanA });
        expect(declined.status).toBe(1);
        expect(declined.output).toContain("service legacy-api");
        expect(declined.output).toContain("variable console.LEGACY_KEY");
        expect(declined.calls.some((c) => c.startsWith("railway config apply"))).toBe(false);
      }

      resetPlan();
      const accepted = runPty(SIGNALS, "deploy.sh", args, "yes\n", { VAULT: fullVault, VARIABLES: fullVars, PLAN_1_JSON: delPlanA });
      expect(accepted.status).toBe(0);
      const planCall = accepted.calls.find((c) => c.startsWith("railway config plan --out "));
      const applyCall = accepted.calls.find((c) => c.startsWith("railway config apply "));
      expect(applyCall).toContain(`--plan ${/--out (\S+)/.exec(planCall!)![1]!}`);
      expect(applyCall).toContain("--confirm-destructive");
      expect(readFileSync(join(dir, "state", "applied_plan.json"), "utf8")).toBe(delPlanA);
    }
  });

  test("without a terminal, without --yes, and with nothing to change: goes on to the health check instead of exit 1", () => {
    const fullVault = JSON.stringify({ secrets: SIGNALS_KEYS.map((name) => ({ name })) });
    const fullVars = JSON.stringify(Object.fromEntries(SIGNALS_VARS.map((n) => [n, SECRET])));
    rmSync(join(dir, "state", "plan_calls"), { force: true });
    const noop = run(SIGNALS, "deploy.sh", ["production"], { VAULT: fullVault, VARIABLES: fullVars, PLAN_1_JSON: savedPlan([]) });
    expect(noop.status).toBe(0);
    expect(noop.calls.some((c) => c.startsWith("railway config apply"))).toBe(false);
    expect(noop.calls).toContain("curl -fsS -o /dev/null --max-time 10 https://signals.switchyard.example/health");

    // Contrast: when there IS a safe change, no terminal and no --yes still refuses.
    rmSync(join(dir, "state", "plan_calls"), { force: true });
    const hasChange = run(SIGNALS, "deploy.sh", ["production"], { VAULT: fullVault, VARIABLES: fullVars });
    expect(hasChange.status).toBe(1);
    expect(hasChange.calls.some((c) => c.startsWith("railway config apply"))).toBe(true);
  });

  test("an upload Railway marks SKIPPED does not hang: remaining uploaded services and health checks still run", () => {
    rmSync(join(dir, "state"), { recursive: true });
    mkdirSync(join(dir, "state"));
    const vars = JSON.stringify({ DB_PASSWORD: SECRET });
    // tolls-gate is uploaded first and marked SKIPPED by Railway (which hangs railway up --ci);
    // tolls-kiosk and tolls-ledger follow, then doctor.sh.
    const r = run(
      ALL_UPLOAD,
      "deploy.sh",
      ["production", "--yes"],
      { VARIABLES: vars, UP_SKIP_SERVICE: "tolls-gate" },
      8_000,
    );
    expect(r.status).toBe(0);
    expect(r.output).toContain("skipped by Railway");
    expect(r.calls.some((c) => c.includes("railway up") && c.includes("--service tolls-gate"))).toBe(true);
    expect(r.calls.some((c) => c.includes("railway up") && c.includes("--service tolls-kiosk"))).toBe(true);
    expect(r.calls.some((c) => c.includes("railway up") && c.includes("--service tolls-ledger"))).toBe(true);
    expect(r.calls).toContain("curl -fsS -o /dev/null --max-time 10 https://gate.tollbridge.example/health");
    expect(r.calls).toContain("curl -fsS -o /dev/null --max-time 10 https://kiosk.tollbridge.example/ready");

    // Negative check: an OLD SKIPPED deployment does not mask a real upload failure on this run.
    writeFileSync(
      join(dir, "state", "tolls-gate.json"),
      JSON.stringify([{ id: "old-skip", status: "SKIPPED", createdAt: "2026-01-01T00:00:00Z", meta: {} }]),
    );
    const failed = run(
      ALL_UPLOAD,
      "deploy.sh",
      ["production", "--yes"],
      { VARIABLES: vars, UP_FAIL_SERVICE: "tolls-gate" },
      8_000,
    );
    expect(failed.status).not.toBe(0);
  }, 15_000);

  test("--redeploy when all apps are uploaded is left out or refused with a reason, and ShellCheck is clean", async () => {
    // 1. All-uploaded project: usage omits --redeploy, passing --redeploy exits 2 with a reason before calling Railway, ShellCheck passes.
    const allUploadScript = readFileSync(join(dir, ALL_UPLOAD, "deploy.sh"), "utf8");
    expect(allUploadScript).not.toContain("REDEPLOY=");
    const refusedAll = run(ALL_UPLOAD, "deploy.sh", ["production", "--redeploy"]);
    expect({ status: refusedAll.status, calls: refusedAll.calls }).toEqual({ status: 2, calls: [] });
    expect(refusedAll.output).toContain("--redeploy");
    expect(refusedAll.output).toContain("uploaded");
    if (Bun.which("shellcheck") !== null) {
      const sc = spawnSync("shellcheck", ["--shell=bash", "--severity=style", join(dir, ALL_UPLOAD, "deploy.sh")], { encoding: "utf8" });
      expect(sc.stdout).toBe("");
      expect(sc.status).toBe(0);
    }

    // No generated file in an upload-only project recommends --redeploy (only deploy.sh's refusal branch names it).
    const allUploadRoot = join(dir, "all-upload");
    const uploadYaml = TOLLBRIDGE_YAML.replace("                    context: gate\n", "                    context: gate\n                    watchInclude: [gate/**]\n");
    const uploadSettings = JSON.parse(tollbridgeSettings()) as { environments: { Production: { apps: Record<string, Record<string, unknown>> } } };
    uploadSettings.environments.Production.apps["tollbridge::Tolls.gate"] = { source: "upload" };
    uploadSettings.environments.Production.apps["tollbridge::Tolls.ledger"] = { source: "upload" };
    uploadSettings.environments.Production.apps["tollbridge::Tolls.kiosk"] = { source: "upload" };
    const uploadFiles = railwayTree(await tollbridge(uploadYaml), await settingsFrom(JSON.stringify(uploadSettings)), "ab".repeat(32));
    for (const f of uploadFiles) {
      const nonRefusalLines = f.content
        .split("\n")
        .filter((line) => !line.includes("deploy: --redeploy does nothing here: every service is uploaded on every run"));
      expect({ path: f.path, mentionsRedeploy: nonRefusalLines.some((line) => line.includes("--redeploy")) }).toEqual({
        path: f.path,
        mentionsRedeploy: false,
      });
    }
    expect(readFileSync(join(allUploadRoot, "deploy/railway/tolls/provision.sh"), "utf8")).toContain("run `deploy.sh <environment>` next.");
    expect(readFileSync(join(allUploadRoot, ".claude/skills/railway-tolls/SKILL.md"), "utf8")).toContain("then `deploy.sh <environment>`.");

    // 2. Mixed project: production accepts --redeploy; staging (upload-only) refuses --redeploy with a reason before calling Railway, while --first still works.
    const refusedMixed = run(MIXED_UPLOAD, "deploy.sh", ["staging", "--redeploy"]);
    expect({ status: refusedMixed.status, calls: refusedMixed.calls }).toEqual({ status: 2, calls: [] });
    expect(refusedMixed.output).toContain("--redeploy");
    expect(refusedMixed.output).toContain("uploaded");
    expect(readFileSync(join(dir, MIXED_UPLOAD, "provision.sh"), "utf8")).toContain("Leave `--redeploy` off in `staging`: every service there is uploaded on every run.");
    const mixedSkill = readFileSync(join(dir, "mixed-upload/.claude/skills/railway-signals/SKILL.md"), "utf8");
    expect(mixedSkill).toContain("   Add `--redeploy` to deploy again now and wait for the health check.\n   Leave `--redeploy` off in `staging`: every service there is uploaded on every run.");
    expect(mixedSkill).toContain("- Leave `--redeploy` off in `staging`: every service there is uploaded on every run.");
    const firstMixed = run(MIXED_UPLOAD, "deploy.sh", ["staging", "--first", "--yes"], {
      VARIABLES: JSON.stringify(Object.fromEntries(SIGNALS_VARS.map((n) => [n, SECRET]))),
    });
    expect(firstMixed.calls.some((c) => c.startsWith("railway up"))).toBe(true);
    if (Bun.which("shellcheck") !== null) {
      const sc = spawnSync("shellcheck", ["--shell=bash", "--severity=style", join(dir, MIXED_UPLOAD, "deploy.sh")], { encoding: "utf8" });
      expect(sc.stdout).toBe("");
      expect(sc.status).toBe(0);
    }
  });
});

describe("doctor.sh", () => {
  const KEYS = ["SIGNALS_CONSOLE_DB_PASSWORD", "CONSOLE_SESSION_SECRET", "SIGNALS_CONSOLE_YARD_API_CREDENTIAL", "SIGNALS_YARD_DB_PASSWORD", "SIGNALS_YARD_MOVES_PASSWORD", "SIGNALS_REPORTS_DB_PASSWORD", "TIMETABLE_API_KEY"];
  const NAMES = ["DB_PASSWORD", "SESSION_SECRET", "TIMES_API_CREDENTIAL", "YARD_API_CREDENTIAL", "MOVES_HOST", "MOVES_PASSWORD", "MOVES_PORT"];
  const vault = (keys: readonly string[]): string => JSON.stringify({ secrets: keys.map((name) => ({ name })) });
  const variables = (names: readonly string[]): string => JSON.stringify(Object.fromEntries(names.map((n) => [n, SECRET])));

  test("passes when every name is there and the plan is clean, and prints no value", () => {
    const r = run(SIGNALS, "doctor.sh", ["production"], { VAULT: vault(KEYS), VARIABLES: variables(NAMES) });
    expect(r.output).not.toContain("FAIL");
    expect(r.status).toBe(0);
    keptSecret(r);
  });

  test("names a missing password that only provision.sh reads", () => {
    const r = run(SIGNALS, "doctor.sh", ["production"], { VAULT: vault(KEYS.filter((k) => k !== "SIGNALS_REPORTS_DB_PASSWORD")), VARIABLES: variables(NAMES) });
    expect(r.status).toBe(1);
    expect(r.output).toContain("FAIL SIGNALS_REPORTS_DB_PASSWORD is read from the vault and is not in it (signals/prod)");
  });

  test("names what is missing and what differs", () => {
    const r = run(SIGNALS, "doctor.sh", ["production"], { VAULT: vault(KEYS.slice(1)), VARIABLES: variables(NAMES.slice(1)), PLAN_EXIT: "2" });
    expect(r.status).toBe(1);
    expect(r.output).toContain("FAIL SIGNALS_CONSOLE_DB_PASSWORD is read from the vault and is not in it (signals/prod)");
    expect(r.output).toContain("FAIL DB_PASSWORD is not listed on service console (production)");
    expect(r.output).toContain("FAIL .railway/railway.ts differs from Railway (production): run deploy.sh production");
  });
});

describe("keys read from the environment, which is the default", () => {
  const KEYS = ["CONSOLE_SESSION_SECRET", "SIGNALS_CONSOLE_DB_PASSWORD", "SIGNALS_CONSOLE_YARD_API_CREDENTIAL", "SIGNALS_REPORTS_DB_PASSWORD", "SIGNALS_YARD_DB_PASSWORD", "SIGNALS_YARD_MOVES_PASSWORD", "TIMETABLE_API_KEY"];
  /** Each key with a value of its own, holding what a shell or SQL would trip on. */
  const value = (key: string): string => `${SECRET}-${key}`;
  const given = (...without: string[]): Record<string, string> => Object.fromEntries(KEYS.filter((k) => !without.includes(k)).map((k) => [k, value(k)]));
  /** The run without a key store's tool: a call of it would be in the log. */
  const plain = (script: string, args: readonly string[], env: Readonly<Record<string, string>>): Run => {
    const r = run(PLAIN, script, args, env);
    expect(r.calls.filter((c) => c.startsWith("keys-axi"))).toEqual([]);
    keptSecret(r);
    // No file under the scratch folder but the log of what was piped holds a value.
    expect(spawnSync("grep", ["-rlF", "--exclude=stdin", "-e", SECRET, dir], { encoding: "utf8" }).stdout).toBe("");
    return r;
  };

  test("sync-secrets.sh pipes each to its variable", () => {
    const r = plain("sync-secrets.sh", ["production"], given());
    expect(r.status).toBe(0);
    expect(r.calls[0]).toBe("railway link --project signals --environment production");
    expect(r.calls).toContain("railway variable set SESSION_SECRET --stdin --service console --environment production --skip-deploys");
    expect(r.output).toContain("copied CONSOLE_SESSION_SECRET to SESSION_SECRET on service console (production)");
    const copied = [...r.output.matchAll(/^copied (\S+) /gm)].map((m) => value(m[1]!));
    expect(copied.length).toBeGreaterThan(5);
    expect(r.piped.trimEnd().split("\n")).toEqual(copied);
  });

  test("sync-secrets.sh stops at one that is not set, and a dry run needs none", () => {
    const r = plain("sync-secrets.sh", ["production"], given("CONSOLE_SESSION_SECRET"));
    expect(r.status).toBe(1);
    expect(r.output).toContain("sync-secrets: CONSOLE_SESSION_SECRET is not set in the environment");
    expect(r.calls.some((c) => c.includes("variable set SESSION_SECRET"))).toBe(false);
    const dry = plain("sync-secrets.sh", ["production", "--dry-run"], {});
    expect({ status: dry.status, calls: dry.calls }).toEqual({ status: 0, calls: [] });
    expect(dry.output).toContain("would copy CONSOLE_SESSION_SECRET from the environment to SESSION_SECRET on service console (production)");
  });

  test("provision.sh --passwords gives a login its own, and stops at one that is not set", () => {
    const r = plain("provision.sh", ["production", "--passwords"], given());
    expect(r.status).toBe(0);
    expect(r.piped).toContain(`ALTER ROLE signals_yard PASSWORD '${value("SIGNALS_YARD_DB_PASSWORD").replace("'", "''")}';`);
    const none = plain("provision.sh", ["production", "--passwords"], given("SIGNALS_YARD_DB_PASSWORD"));
    expect(none.status).not.toBe(0);
    expect(none.output).toContain("provision: SIGNALS_YARD_DB_PASSWORD is not set in the environment");
    expect(none.piped).not.toContain("ALTER ROLE signals_yard PASSWORD");
  });

  test("doctor.sh says by name which are set", () => {
    const r = plain("doctor.sh", ["production"], given("TIMETABLE_API_KEY"));
    expect(r.status).toBe(1);
    expect(r.output).toContain("ok   CONSOLE_SESSION_SECRET is set in the environment");
    expect(r.output).toContain("FAIL TIMETABLE_API_KEY is not set in the environment");
  });

  test("deploy.sh --first does it all", () => {
    const names = ["DB_PASSWORD", "SESSION_SECRET", "TIMES_API_CREDENTIAL", "YARD_API_CREDENTIAL", "MOVES_HOST", "MOVES_PASSWORD", "MOVES_PORT"];
    const r = plain("deploy.sh", ["production", "--first", "--yes"], { ...given(), VARIABLES: JSON.stringify(Object.fromEntries(names.map((n) => [n, "x"]))) });
    expect(r.output).not.toContain("FAIL");
    expect(r.status).toBe(0);
  });

  test("the skill names each environment's keys and a public way to give them", () => {
    const skill = readFileSync(join(dir, "plain/.claude/skills/railway-signals/SKILL.md"), "utf8");
    expect(skill).toContain("`infisical run --env=<slug> -- bash deploy/railway/signals/deploy.sh <environment>`");
    expect(skill).toContain(`\`production\` reads ${KEYS.map((k) => `\`${k}\``).join(", ")}.`);
  });

  test.skipIf(Bun.which("shellcheck") === null)("ShellCheck finds nothing", () => {
    const r = spawnSync("shellcheck", ["--shell=bash", "--severity=style", ...["deploy.sh", "doctor.sh", "provision.sh", "sync-secrets.sh"].map((f) => join(dir, PLAIN, f))], { encoding: "utf8" });
    expect(r.stdout).toBe("");
  });
});

describe("control.sh", () => {
  const LINK = "railway link --project signals --environment production";
  const list = (service: string): string => `railway deployment list --service ${service} --environment production --limit 20 --json`;
  const is = (service: string, status: string): void => writeFileSync(join(dir, "state", service), status);
  const control = (args: readonly string[], env: Readonly<Record<string, string>> = {}): Run => run(SIGNALS, "control.sh", args, env);
  beforeEach(() => {
    rmSync(join(dir, "state"), { recursive: true });
    mkdirSync(join(dir, "state"));
  });

  test("wrong use, an unknown environment and a service that is not there end with 2, before Railway is asked", () => {
    const wrong = [[], ["production"], ["production", "pause", "console"], ["production", "stop", "--follow"], ["production", "stop", "console", "signals-yard"], ["prod", "status"], ["production", "stop", "$(touch pwned)"], ["production", "logs", "--follow"]];
    for (const args of wrong) {
      const r = control(args);
      expect({ args, status: r.status, calls: r.calls }).toEqual({ args, status: 2, calls: [] });
    }
    expect(existsSync(join(dir, SIGNALS, "pwned"))).toBe(false);
  });

  test("pause and resume say that Railway cannot hold a pause, exit 2 and call nothing", () => {
    for (const word of ["pause", "resume"]) {
      const r = control(["production", word]);
      expect({ status: r.status, calls: r.calls }).toEqual({ status: 2, calls: [] });
      expect(r.output).toContain("Railway cannot hold a pause: a push or a deploy starts the service again, and a schedule cannot be switched off. Nothing was changed.");
    }
  });

  test("status only reads: it lists deployments, asks the health page, and says 1 when the page does not answer", () => {
    const up = control(["production", "status", "console"]);
    expect(up.status).toBe(0);
    expect(up.output).toMatch(/console +running +health ok/);
    expect(up.calls).toEqual([LINK, list("console"), "curl -fsS -o /dev/null --max-time 10 https://signals.switchyard.example/health"]);
    const down = control(["production", "status", "console"], { CURL_EXIT: "22" });
    expect(down.status).toBe(1);
    expect(down.output).toContain("https://signals.switchyard.example/health does not answer 2xx");
  });

  test("status of every service is 1 when one of them is stopped", () => {
    is("signals-yard", "CRASHED");
    const r = control(["production", "status"]);
    expect(r.status).toBe(1);
    expect(r.output).toMatch(/signals-yard +stopped +its newest deployment is CRASHED/);
    expect(r.output).toMatch(/signals-tidy +waiting +its schedule starts it/);
  });

  test("stop, status, stop again and start of one service", () => {
    const stop = control(["production", "stop", "signals-yard"]);
    expect({ status: stop.status, calls: stop.calls }).toEqual({ status: 0, calls: [LINK, list("signals-yard"), "railway down --service signals-yard --environment production --yes"] });
    expect(control(["production", "status", "signals-yard"]).status).toBe(1);
    const again = control(["production", "stop", "signals-yard"]);
    expect({ status: again.status, calls: again.calls }).toEqual({ status: 0, calls: [LINK, list("signals-yard")] });
    expect(again.output).toContain("it was not running");
    const start = control(["production", "start", "signals-yard"]);
    expect(start.status).toBe(0);
    expect(start.calls).toEqual([
      LINK,
      list("signals-yard"),
      "railway api query deployment($id: String!) { deployment(id: $id) { canRollback } } --raw-var id=signals-yard-1",
      "railway api mutation deploymentRollback($id: String!) { deploymentRollback(id: $id) } --raw-var id=signals-yard-1",
      list("signals-yard"),
    ]);
  });

  test("restart restarts each service that runs and leaves a scheduled job alone; start does nothing to one that runs", () => {
    const restarted = control(["production", "restart"]).calls.filter((c) => c.startsWith("railway restart"));
    expect(restarted).toEqual(["console", "signals-lamps", "signals-seed", "signals-yard"].map((s) => `railway restart --service ${s} --yes`));
    expect(control(["production", "start", "signals-yard"]).calls).toEqual([LINK, list("signals-yard"), list("signals-yard")]);
  });

  test("nothing deployed, and a deployment on its way, are not called stopped", () => {
    is("signals-yard", "NONE");
    for (const verb of ["start", "stop", "restart"]) {
      const r = control(["production", verb, "signals-yard"]);
      expect({ status: r.status, calls: r.calls }).toEqual({ status: 1, calls: [LINK, list("signals-yard")] });
      expect(r.output).toContain("it has no deployment: run deploy.sh");
    }
    is("signals-yard", "BUILDING");
    const r = control(["production", "stop", "signals-yard"]);
    expect({ status: r.status, calls: r.calls }).toEqual({ status: 1, calls: [LINK, list("signals-yard")] });
  });

  test("logs shows the last lines, and --follow streams one service", () => {
    expect(control(["production", "logs", "console"]).calls).toEqual([LINK, "railway logs --service console --environment production --lines 200"]);
    expect(control(["production", "logs", "console", "--follow"]).calls).toEqual([LINK, "railway logs --service console --environment production"]);
  });

  test("start after stop starts the newest healthy release through deploymentRollback, skipping failed ones", () => {
    const c1 = "a".repeat(40), c2 = "b".repeat(40), c3 = "c".repeat(40);
    const writeHistory = (rows: readonly Record<string, unknown>[]): void => writeFileSync(join(dir, "state", "console.json"), JSON.stringify(rows));

    // 1. Good v1, good v2 (running), then stop, then start -> rolls back to v2 and ends healthy.
    writeHistory([
      { id: "dep-2", status: "SUCCESS", createdAt: "2026-01-02T00:00:00Z", meta: { cliMessage: `1.2.0, commit ${c2}` } },
      { id: "dep-1", status: "REMOVED", createdAt: "2026-01-01T00:00:00Z", meta: { cliMessage: `1.1.0, commit ${c1}` } },
    ]);
    expect(control(["production", "stop", "console"]).status).toBe(0);
    const started = control(["production", "start", "console"]);
    expect(started.status).toBe(0);
    expect(started.output).toMatch(/console +running +health ok/);
    expect(started.calls.some((c) => c.includes("deploymentRollback") && c.includes("id=dep-2"))).toBe(true);
    expect(started.calls.some((c) => c.startsWith("railway redeploy"))).toBe(false);

    // 2. Good v1, failed v3 (REMOVED with meta.failedReason) while stopped -> start skips v3 and starts v1.
    writeHistory([
      { id: "dep-3", status: "REMOVED", createdAt: "2026-01-03T00:00:00Z", meta: { cliMessage: `1.3.0, commit ${c3}`, failedReason: "The deploy failed to start." } },
      { id: "dep-1", status: "REMOVED", createdAt: "2026-01-01T00:00:00Z", meta: { cliMessage: `1.1.0, commit ${c1}` } },
    ]);
    const skipped = control(["production", "start", "console"]);
    expect(skipped.status).toBe(0);
    expect(skipped.calls.some((c) => c.includes("deploymentRollback") && c.includes("id=dep-1"))).toBe(true);

    // 3. Only failed deployments (never came up) -> starts newest again and says no release was healthy yet.
    writeHistory([
      { id: "dep-3", status: "REMOVED", createdAt: "2026-01-03T00:00:00Z", meta: { cliMessage: `1.3.0, commit ${c3}`, failedReason: "The deploy failed to start." } },
    ]);
    const none = control(["production", "start", "console"]);
    expect(none.status).toBe(0);
    expect(none.output).toContain("no release was healthy yet");
    expect(none.calls.some((c) => c.includes("deploymentRedeploy") && c.includes("id=dep-3"))).toBe(true);

    // 4. Newest healthy release's image no longer kept by Railway -> clear message, exit 1.
    writeHistory([
      { id: "dep-1", status: "REMOVED", createdAt: "2026-01-01T00:00:00Z", meta: { cliMessage: `1.1.0, commit ${c1}` } },
    ]);
    writeFileSync(join(dir, "state", "gone"), "dep-1\n");
    const gone = control(["production", "start", "console"]);
    expect(gone.status).toBe(1);
    expect(gone.output).toContain("no longer keeps the image");
  });
  test("a crashed release is deployed again, never an older one, and one that does not come up names rollback.sh", () => {
    const at = (n: number, status: string, meta: Record<string, unknown> = {}): Record<string, unknown> => ({ id: `dep-${n}`, status, createdAt: `2026-01-0${n}T00:00:00Z`, meta: { cliMessage: `1.${n}.0, commit ${String(n).repeat(40)}`, ...meta } });
    const write = (rows: readonly Record<string, unknown>[]): void => writeFileSync(join(dir, "state", "console.json"), JSON.stringify(rows));
    const acted = (r: Run): string[] => r.calls.filter((c) => c.startsWith("railway redeploy") || c.includes("mutation"));

    for (const verb of ["restart", "start"]) {
      write([at(3, "CRASHED"), at(1, "REMOVED")]);
      const r = control(["production", verb, "console"]);
      expect({ status: r.status, acted: acted(r) }).toEqual({ status: 0, acted: ["railway redeploy --service console --yes"] });
      expect(r.output).toMatch(/console +running +health ok, started 1\.3\.0 \(commit 333333333333\)/);
    }

    write([at(3, "CRASHED"), at(1, "REMOVED")]);
    const fast = join(dir, "fast-crash");
    cpSync(join(dir, SIGNALS), fast, { recursive: true });
    writeFileSync(join(fast, "control.sh"), readFileSync(join(fast, "control.sh"), "utf8").replace("has console service 120 ", "has console service 1 "));
    const down = run("fast-crash", "control.sh", ["production", "start", "console"], { ROLLED: "CRASHED" }, 5000);
    expect({ status: down.status, acted: acted(down) }).toEqual({ status: 1, acted: ["railway redeploy --service console --yes"] });
    expect(down.output).toContain("1.3.0 (commit 333333333333) did not come up: bash rollback.sh production --list --service console");
  }, 15_000);

  test("after stop, a release whose first deployment failed and whose redeploy served is started", () => {
    const commit = "d".repeat(40);
    writeFileSync(join(dir, "state", "console.json"), JSON.stringify([
      { id: "dep-2", status: "REMOVED", createdAt: "2026-01-02T00:00:00Z", meta: { cliMessage: `1.2.0, commit ${commit}` } },
      { id: "dep-1", status: "REMOVED", createdAt: "2026-01-01T00:00:00Z", meta: { cliMessage: `1.2.0, commit ${commit}`, failedReason: "The deploy failed to start." } },
    ]));
    const r = control(["production", "start", "console"]);
    expect(r.status).toBe(0);
    expect(r.calls.some((c) => c.includes("mutation") && c.endsWith("id=dep-2"))).toBe(true);
    expect(r.output).toContain("started 1.2.0 (commit dddddddddddd)");
  });

  test("restart imposes a time limit on a hanging railway restart, then checks the health page and reports what it found", () => {
    // 1. railway restart hangs, health page answers -> returns promptly, checks health, exits 0.
    const ok = run(SIGNALS, "control.sh", ["production", "restart", "console"], { RESTART_HANG: "1", RESTART_TIMEOUT: "1" }, 5000);
    expect(ok.status).toBe(0);
    expect(ok.output).toContain("did not return within 1 s");
    expect(ok.output).toMatch(/console +running +health ok/);
    expect(ok.calls).toContain("curl -fsS -o /dev/null --max-time 10 https://signals.switchyard.example/health");

    // 2. railway restart hangs, health page does NOT answer -> returns promptly after health limit, reports failure, exits 1.
    const fast = join(dir, "fast-control");
    cpSync(join(dir, SIGNALS), fast, { recursive: true });
    writeFileSync(join(fast, "control.sh"), readFileSync(join(fast, "control.sh"), "utf8").replace("has console service 120 ", "has console service 1 "));
    const down = run("fast-control", "control.sh", ["production", "restart", "console"], { RESTART_HANG: "1", RESTART_TIMEOUT: "1", CURL_EXIT: "22" }, 5000);
    expect(down.status).toBe(1);
    expect(down.output).toContain("did not return within 1 s");
    expect(down.output).toContain("https://signals.switchyard.example/health does not answer 2xx");

    // 3. railway restart refuses immediately -> reports refusal, exits 1.
    const refused = run(SIGNALS, "control.sh", ["production", "restart", "console"], { RESTART_FAIL: "1", RESTART_TIMEOUT: "5" }, 5000);
    expect(refused.status).toBe(1);
    expect(refused.output).toContain("Railway did not restart console-1");
  }, 15_000);
});

describe("a public service the settings give no host name has Railway's free address", () => {
  const domain = join("state", "console.domain");
  const health = "curl -fsS -o /dev/null --max-time 10 https://console-staging.up.railway.app/health";
  beforeEach(() => {
    rmSync(join(dir, "state"), { recursive: true });
    mkdirSync(join(dir, "state"));
  });

  test("deploy.sh asks for it once, after the apply, and checks the health there", () => {
    const first = run(SIGNALS, "deploy.sh", ["staging", "--redeploy", "--yes"]);
    const made = "railway domain --service console --environment staging --port 8080 --json";
    expect(first.calls).toContain(made);
    expect(first.calls.indexOf(made)).toBeGreaterThan(first.calls.findIndex((c) => c.startsWith("railway config apply") && c.includes("--yes")));
    expect(first.calls.indexOf(health)).toBeGreaterThan(first.calls.indexOf("railway redeploy --service console --yes"));
    expect(first.output).toContain("service console (staging) is public at https://console-staging.up.railway.app");
    expect(first.output).toContain("healthy: https://console-staging.up.railway.app/health");
    const second = run(SIGNALS, "deploy.sh", ["staging", "--yes"]);
    expect(second.calls).not.toContain(made);
  });

  test("doctor.sh and control.sh ask it, and say when there is none", () => {
    const vault = { VAULT: JSON.stringify({ secrets: [] }) };
    expect(run(SIGNALS, "doctor.sh", ["staging"], vault).output).toContain("FAIL service console (staging) is public and has no address: run deploy.sh staging");
    const none = run(SIGNALS, "control.sh", ["staging", "status", "console"]);
    expect({ status: none.status, said: none.output.includes("it has no address: run deploy.sh") }).toEqual({ status: 1, said: true });
    writeFileSync(join(dir, domain), "console-staging.up.railway.app");
    const doctor = run(SIGNALS, "doctor.sh", ["staging"], vault);
    expect(doctor.output).toContain("ok   service console (staging) is public at https://console-staging.up.railway.app");
    expect(doctor.calls).toContain(health);
    const up = run(SIGNALS, "control.sh", ["staging", "status", "console"]);
    expect({ status: up.status, asked: up.calls.at(-1) }).toEqual({ status: 0, asked: health });
  });
});

describe("rollback.sh", () => {
  const COMMITS = ["a", "b", "c"].map((c) => c.repeat(40)) as [string, string, string];
  interface Listed { id: string; status: string; createdAt: string; meta: Record<string, unknown> | null }
  const upload = (n: number, status: string): Listed => ({ id: `id-${n}`, status, createdAt: `2026-01-0${n}T00:00:00Z`, meta: { reason: "deploy", cliMessage: `1.${n}.0, commit ${COMMITS[n - 1]!}` } });
  const lists = (service: string, all: readonly Listed[]): void => writeFileSync(join(dir, "state", `${service}.json`), JSON.stringify(all));
  const back = (args: readonly string[], env: Readonly<Record<string, string>> = {}): Run => run(TOLLS, "rollback.sh", ["production", ...args], env);
  const KIOSK = ["--service", "tolls-kiosk"];
  const wentTo = (r: Run): string[] => r.calls.filter((c) => c.includes("mutation")).map((c) => c.slice(c.indexOf("id=") + 3));
  beforeEach(() => {
    rmSync(join(dir, "state"), { recursive: true });
    mkdirSync(join(dir, "state"));
    // Railway lists no order in its documentation: the script sorts.
    lists("tolls-kiosk", [upload(1, "REMOVED"), upload(3, "SUCCESS"), upload(2, "REMOVED")]);
  });

  test("wrong use, and several services with none named, end with 2 and change nothing", () => {
    for (const args of [["--service"], ["--force"], ["a", "b"], ["--list", "1.1.0"], [], ["--service", "nobody"]]) {
      const r = back(args);
      expect({ args, status: r.status, calls: r.calls }).toEqual({ args, status: 2, calls: [] });
    }
    expect(back([]).output).toContain("each service goes back by itself, name one with --service: tolls-gate tolls-kiosk");
  });

  test("goes back to the release before the running one, asks its health, and once more goes further back", () => {
    const r = back(KIOSK);
    expect({ status: r.status, to: wentTo(r) }).toEqual({ status: 0, to: ["id-2"] });
    expect(r.calls.at(-1)).toBe("curl -fsS -o /dev/null --max-time 10 https://kiosk.tollbridge.example/ready");
    expect(r.output).toContain("tolls-kiosk: going back to 1.2.0 (commit bbbbbbbbbbbb). A rollback swaps code only: the database schema stays as the migration left it.");
    expect(r.output).toContain("tolls-kiosk: rolled back: 1.2.0 (commit bbbbbbbbbbbb) is deployed again");
    expect(wentTo(back(KIOSK))).toEqual(["id-1"]);
    const end = back(KIOSK);
    expect({ status: end.status, to: wentTo(end) }).toEqual({ status: 1, to: [] });
    expect(end.output).toContain("No earlier release was found, so nothing was changed.");
  });

  test("skips what a rollback left and what failed to start, and with only one release starts nothing", () => {
    const at = (day: number, release: number, status: string): Listed => ({ ...upload(release, status), id: `id-${day}`, createdAt: `2026-01-0${day}T00:00:00Z` });
    // Good, bad, back, and the bad one again: back to the good one.
    lists("tolls-kiosk", [at(4, 2, "SUCCESS"), at(3, 1, "REMOVED"), at(2, 2, "REMOVED"), at(1, 1, "REMOVED")]);
    expect(wentTo(back(KIOSK))).toEqual(["id-1"]);
    // A deploy that was cut off never ran.
    lists("tolls-kiosk", [at(3, 3, "FAILED"), at(2, 2, "SUCCESS"), at(1, 1, "REMOVED")]);
    expect(wentTo(back(KIOSK))).toEqual(["id-1"]);
    // The way back to 1 failed: it is not chosen again by itself.
    lists("tolls-kiosk", [at(3, 1, "FAILED"), at(2, 2, "SUCCESS"), at(1, 1, "REMOVED")]);
    const failed = back(KIOSK);
    expect({ status: failed.status, to: wentTo(failed) }).toEqual({ status: 1, to: [] });
    lists("tolls-kiosk", [at(1, 1, "SUCCESS")]);
    const only = back(KIOSK);
    expect({ status: only.status, to: wentTo(only) }).toEqual({ status: 1, to: [] });
  });

  test("takes a version, a commit or an id, and says when that is what runs or is not there", () => {
    for (const wanted of ["1.1.0", COMMITS[0].slice(0, 7), "id-1"]) {
      lists("tolls-kiosk", [upload(3, "SUCCESS"), upload(2, "REMOVED"), upload(1, "REMOVED")]);
      expect(wentTo(back([wanted, ...KIOSK]))).toEqual(["id-1"]);
    }
    lists("tolls-kiosk", [upload(3, "SUCCESS"), upload(2, "REMOVED")]);
    const same = back(["1.3.0", ...KIOSK]);
    expect({ status: same.status, to: wentTo(same) }).toEqual({ status: 0, to: [] });
    const none = back(["9.9.9", ...KIOSK]);
    expect({ status: none.status, to: wentTo(none) }).toEqual({ status: 1, to: [] });
    expect(none.output).toContain("9.9.9 is not among the releases Railway lists. No such earlier release was found, so nothing was changed.");
  });

  test("a service of a repository is known by its commit, one of an image by the image", () => {
    const at = (n: number, status: string, meta: Record<string, unknown>): Listed => ({ id: `id-${n}`, status, createdAt: `2026-01-0${n}T00:00:00Z`, meta });
    lists("tolls-gate", [at(4, "SUCCESS", { commitHash: COMMITS[1], repo: "a/b" }), at(3, "REMOVED", { commitHash: COMMITS[1] }), at(2, "FAILED", { commitHash: COMMITS[2] }), at(1, "REMOVED", { commitHash: COMMITS[0] })]);
    // The same commit deployed twice is one release, and one that never ran is none.
    expect(wentTo(back(["--service", "tolls-gate"]))).toEqual(["id-1"]);
    lists("tolls-gate", [at(2, "SUCCESS", { image: "example.com/gate:2" }), at(1, "REMOVED", { image: "example.com/gate:1" })]);
    expect(back(["example.com/gate:1", "--service", "tolls-gate"]).output).toContain("rolled back: example.com/gate:1 is deployed again");
  });

  test("a release whose image Railway no longer keeps, and a deployment on its way, change nothing", () => {
    writeFileSync(join(dir, "state", "gone"), "id-2\n");
    const gone = back(KIOSK);
    expect({ status: gone.status, to: wentTo(gone) }).toEqual({ status: 1, to: [] });
    expect(gone.output).toContain("Railway no longer keeps the image of 1.2.0 (commit bbbbbbbbbbbb), so nothing was changed.");
    lists("tolls-kiosk", [upload(3, "BUILDING"), upload(2, "SUCCESS"), upload(1, "REMOVED")]);
    const busy = back(KIOSK);
    expect({ status: busy.status, to: wentTo(busy) }).toEqual({ status: 1, to: [] });
    expect(busy.output).toContain("a deployment is on its way (BUILDING)");
  });

  test("a refusal, a deployment that fails and a page that does not answer each end with 1 and say so", () => {
    const refused = back(KIOSK, { REFUSED: "1" });
    expect(refused.status).toBe(1);
    expect(refused.output).toContain("Railway did not go back. What ran before still runs.");
    const failed = back(KIOSK, { ROLLED: "FAILED" });
    expect(failed.status).toBe(1);
    expect(failed.output).toContain("THE ROLLBACK FAILED: the deployment of 1.2.0 (commit bbbbbbbbbbbb) is FAILED on Railway.");
    lists("tolls-kiosk", [upload(2, "SUCCESS"), upload(1, "REMOVED")]);
    const silent = back(KIOSK, { CURL_EXIT: "22" });
    expect(silent.status).toBe(1);
    expect(silent.output).toContain("THE ROLLBACK FAILED: 1.1.0 (commit aaaaaaaaaaaa) is deployed again and https://kiosk.tollbridge.example/ready does not answer 2xx. If a migration changed a table");
  });

  test("--list names each release, the running one, and those Railway no longer keeps", () => {
    writeFileSync(join(dir, "state", "gone"), "id-1\n");
    const r = back(["--list", ...KIOSK]);
    expect({ status: r.status, to: wentTo(r) }).toEqual({ status: 0, to: [] });
    expect(r.output.trim().split("\n")).toEqual([
      "tolls-kiosk: 1.3.0 (commit cccccccccccc), deployed 2026-01-03T00:00:00Z, id-3, running",
      "tolls-kiosk: 1.2.0 (commit bbbbbbbbbbbb), deployed 2026-01-02T00:00:00Z, id-2",
      "tolls-kiosk: 1.1.0 (commit aaaaaaaaaaaa), deployed 2026-01-01T00:00:00Z, id-1, no longer kept by Railway",
    ]);
  });

  test("skips a release that was never healthy, also after a rollback to it, in rollback and --list", () => {
    const failedMeta = (n: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
      reason: "deploy",
      cliMessage: `1.${n}.0, commit ${COMMITS[n - 1]!}`,
      failedReason: "The deploy failed to start. Check the deploy logs.",
      ...extra,
    });
    // Good 1, failed 2 (marked REMOVED once good 3 took over, with meta.failedReason), good 3:
    // going back must land on 1, and --list must not offer 2 as good.
    lists("tolls-kiosk", [
      upload(3, "SUCCESS"),
      { id: "id-2", status: "REMOVED", createdAt: "2026-01-02T00:00:00Z", meta: failedMeta(2) },
      upload(1, "REMOVED"),
    ]);
    const list1 = back(["--list", ...KIOSK]);
    expect(list1.status).toBe(0);
    expect(list1.output).not.toContain("1.2.0");
    expect(list1.output).toContain("1.3.0");
    expect(list1.output).toContain("1.1.0");
    const r1 = back(KIOSK);
    expect({ status: r1.status, to: wentTo(r1) }).toEqual({ status: 0, to: ["id-1"] });

    // A rollback to the failed release copies the note, so it does not make the release healthy.
    lists("tolls-kiosk", [
      { id: "id-4", status: "SUCCESS", createdAt: "2026-01-04T00:00:00Z", meta: { reason: "deploy", cliMessage: `1.3.0, commit ${COMMITS[2]!}` } },
      { id: "id-3", status: "REMOVED", createdAt: "2026-01-03T00:00:00Z", meta: failedMeta(2, { reason: "rollback" }) },
      { id: "id-2", status: "REMOVED", createdAt: "2026-01-02T00:00:00Z", meta: failedMeta(2) },
      upload(1, "REMOVED"),
    ]);
    const list2 = back(["--list", ...KIOSK]);
    expect(list2.status).toBe(0);
    expect(list2.output).not.toContain("1.2.0");
    const r2 = back(KIOSK);
    expect({ status: r2.status, to: wentTo(r2) }).toEqual({ status: 0, to: ["id-1"] });
  });

  test("a release whose first deployment failed and whose redeploy served can be gone back to", () => {
    lists("tolls-kiosk", [
      upload(3, "SUCCESS"),
      { ...upload(2, "REMOVED"), id: "id-2-again", createdAt: "2026-01-02T01:00:00Z" },
      { ...upload(2, "REMOVED"), meta: { ...upload(2, "REMOVED").meta, failedReason: "The deploy failed to start." } },
      upload(1, "REMOVED"),
    ]);
    expect(back(["--list", ...KIOSK]).output).toContain("id-2-again");
    expect(wentTo(back(KIOSK))).toEqual(["id-2-again"]);
  });

  test("naming the crashed running release says that it is in place, and changes nothing", () => {
    lists("tolls-kiosk", [upload(3, "CRASHED"), upload(2, "REMOVED")]);
    expect(back(["--list", ...KIOSK]).output).toContain("id-3, running");
    for (const wanted of ["1.3.0", "id-3", COMMITS[2].slice(0, 7)]) {
      const r = back([wanted, ...KIOSK]);
      expect({ status: r.status, to: wentTo(r) }).toEqual({ status: 0, to: [] });
      expect(r.output).toContain("1.3.0 (commit cccccccccccc) is the release in place: nothing was changed. bash control.sh production restart tolls-kiosk starts it again.");
    }
  });

  test("never goes back to a crashed deployment, and does not list one as a release to go to", () => {
    lists("tolls-kiosk", [upload(3, "SUCCESS"), upload(2, "CRASHED"), upload(1, "REMOVED")]);
    const listed = back(["--list", ...KIOSK]);
    expect(listed.status).toBe(0);
    expect(listed.output).not.toContain("1.2.0");
    const r = back(KIOSK);
    expect({ status: r.status, to: wentTo(r) }).toEqual({ status: 0, to: ["id-1"] });
  });

  test("the ten release-in-place cases hold identically for control.sh start/restart and rollback.sh", () => {
    const row = (day: number, rel: number, status: string, failed = false): Listed => ({
      id: `id-${day}`,
      status,
      createdAt: `2026-01-0${day}T00:00:00Z`,
      meta: {
        reason: "deploy",
        cliMessage: `1.${rel}.0, commit ${COMMITS[rel - 1]!}`,
        ...(failed ? { failedReason: "The deploy failed to start." } : {}),
      },
    });
    const setKiosk = (rows: readonly Listed[]): void => lists("tolls-kiosk", rows);
    const ctl = (verb: "start" | "restart", env: Readonly<Record<string, string>> = {}): Run => run(TOLLS, "control.sh", ["production", verb, "tolls-kiosk"], env);
    const actions = (r: Run): string[] => r.calls.filter((c) => c.startsWith("railway restart") || c.startsWith("railway redeploy") || c.includes("mutation"));

    // 1. v1 SUCCESS: restart restarts v1; rollback says no earlier one.
    setKiosk([row(1, 1, "SUCCESS")]);
    const c1 = ctl("restart");
    expect({ status: c1.status, act: actions(c1) }).toEqual({ status: 0, act: ["railway restart --service tolls-kiosk --yes"] });
    expect(c1.output).toContain("started 1.1.0 (commit aaaaaaaaaaaa)");
    setKiosk([row(1, 1, "SUCCESS")]);
    expect({ status: back(KIOSK).status, to: wentTo(back(KIOSK)) }).toEqual({ status: 1, to: [] });

    // 2. v2 FAILED, v1 SUCCESS: restart asks Railway to restart v1 by id (not plain railway restart) without counting the still-running old process as restarted; rollback says no earlier one.
    setKiosk([row(2, 2, "FAILED", true), row(1, 1, "SUCCESS")]);
    const c2 = ctl("restart");
    expect({ status: c2.status, act: actions(c2) }).toEqual({
      status: 0,
      act: ["railway api mutation deploymentRestart($id: String!) { deploymentRestart(id: $id) } --raw-var id=id-1"],
    });
    expect(c2.calls.some((c) => c.startsWith("curl "))).toBe(false);
    expect(c2.output).toContain("restart asked for 1.1.0 (commit aaaaaaaaaaaa)");
    expect(c2.output).toContain("may still be running");
    expect(c2.output).not.toContain("started 1.1.0");
    setKiosk([row(2, 2, "FAILED", true), row(1, 1, "SUCCESS")]);
    expect({ status: back(KIOSK).status, to: wentTo(back(KIOSK)) }).toEqual({ status: 1, to: [] });

    // 3. v2 FAILED, v1 REMOVED clean (stopped): start/restart brings back v1 via rollback (never redeploy of v2); rollback says no earlier one.
    for (const verb of ["start", "restart"] as const) {
      setKiosk([row(2, 2, "FAILED", true), row(1, 1, "REMOVED")]);
      const c3 = ctl(verb);
      expect({ status: c3.status, act: actions(c3) }).toEqual({
        status: 0,
        act: ["railway api mutation deploymentRollback($id: String!) { deploymentRollback(id: $id) } --raw-var id=id-1"],
      });
      expect(c3.output).toContain("started 1.1.0 (commit aaaaaaaaaaaa)");
    }
    setKiosk([row(2, 2, "FAILED", true), row(1, 1, "REMOVED")]);
    expect({ status: back(KIOSK).status, to: wentTo(back(KIOSK)) }).toEqual({ status: 1, to: [] });

    // 4. v2 CRASHED, v1 REMOVED clean: start/restart redeploys v2; rollback goes back to v1.
    for (const verb of ["start", "restart"] as const) {
      setKiosk([row(2, 2, "CRASHED"), row(1, 1, "REMOVED")]);
      const c4 = ctl(verb);
      expect({ status: c4.status, act: actions(c4) }).toEqual({ status: 0, act: ["railway redeploy --service tolls-kiosk --yes"] });
      expect(c4.output).toContain("started 1.2.0 (commit bbbbbbbbbbbb)");
    }
    setKiosk([row(2, 2, "CRASHED"), row(1, 1, "REMOVED")]);
    expect(wentTo(back(KIOSK))).toEqual(["id-1"]);

    // 5. v3 FAILED, v2 CRASHED, v1 REMOVED clean: start/restart rolls back to v2 by id so it keeps its own variables (never deploymentRedeploy); rollback goes back to v1, and naming v2 says it is in place.
    for (const verb of ["start", "restart"] as const) {
      setKiosk([row(3, 3, "FAILED", true), row(2, 2, "CRASHED"), row(1, 1, "REMOVED")]);
      const c5 = ctl(verb);
      expect({ status: c5.status, act: actions(c5) }).toEqual({
        status: 0,
        act: ["railway api mutation deploymentRollback($id: String!) { deploymentRollback(id: $id) } --raw-var id=id-2"],
      });
      expect(c5.output).toContain("started 1.2.0 (commit bbbbbbbbbbbb)");
    }
    setKiosk([row(3, 3, "FAILED", true), row(2, 2, "CRASHED"), row(1, 1, "REMOVED")]);
    expect(wentTo(back(KIOSK))).toEqual(["id-1"]);
    setKiosk([row(3, 3, "FAILED", true), row(2, 2, "CRASHED"), row(1, 1, "REMOVED")]);
    expect(back(["1.2.0", ...KIOSK]).output).toContain("1.2.0 (commit bbbbbbbbbbbb) is the release in place");

    // 6. v2 FAILED, v1 SLEEPING: start/restart rolls back to v1 by id so it keeps its own variables; rollback says no earlier one.
    for (const verb of ["start", "restart"] as const) {
      setKiosk([row(2, 2, "FAILED", true), row(1, 1, "SLEEPING")]);
      const c6 = ctl(verb);
      expect({ status: c6.status, act: actions(c6) }).toEqual({
        status: 0,
        act: ["railway api mutation deploymentRollback($id: String!) { deploymentRollback(id: $id) } --raw-var id=id-1"],
      });
      expect(c6.output).toContain("started 1.1.0 (commit aaaaaaaaaaaa)");
    }
    setKiosk([row(2, 2, "FAILED", true), row(1, 1, "SLEEPING")]);
    expect({ status: back(KIOSK).status, to: wentTo(back(KIOSK)) }).toEqual({ status: 1, to: [] });

    // 7. v3 SUCCESS, v2 REMOVED with the note, v1 REMOVED clean: restart restarts v3; rollback goes back to v1.
    setKiosk([row(3, 3, "SUCCESS"), row(2, 2, "REMOVED", true), row(1, 1, "REMOVED")]);
    const c7 = ctl("restart");
    expect({ status: c7.status, act: actions(c7) }).toEqual({ status: 0, act: ["railway restart --service tolls-kiosk --yes"] });
    expect(c7.output).toContain("started 1.3.0 (commit cccccccccccc)");
    setKiosk([row(3, 3, "SUCCESS"), row(2, 2, "REMOVED", true), row(1, 1, "REMOVED")]);
    expect(wentTo(back(KIOSK))).toEqual(["id-1"]);

    // 8. v3 REMOVED clean (stopped), v2 REMOVED with the note, v1 REMOVED clean: start/restart starts v3; rollback without name says no earlier one (as today).
    for (const verb of ["start", "restart"] as const) {
      setKiosk([row(3, 3, "REMOVED"), row(2, 2, "REMOVED", true), row(1, 1, "REMOVED")]);
      const c8 = ctl(verb);
      expect({ status: c8.status, act: actions(c8) }).toEqual({
        status: 0,
        act: ["railway api mutation deploymentRollback($id: String!) { deploymentRollback(id: $id) } --raw-var id=id-3"],
      });
      expect(c8.output).toContain("started 1.3.0 (commit cccccccccccc)");
    }
    setKiosk([row(3, 3, "REMOVED"), row(2, 2, "REMOVED", true), row(1, 1, "REMOVED")]);
    expect({ status: back(KIOSK).status, to: wentTo(back(KIOSK)) }).toEqual({ status: 1, to: [] });

    // 9. c1 SUCCESS (redeploy), c1 REMOVED with the note: restart restarts c1; rollback says no earlier one.
    setKiosk([row(2, 1, "SUCCESS"), row(1, 1, "REMOVED", true)]);
    const c9 = ctl("restart");
    expect({ status: c9.status, act: actions(c9) }).toEqual({ status: 0, act: ["railway restart --service tolls-kiosk --yes"] });
    expect(c9.output).toContain("started 1.1.0 (commit aaaaaaaaaaaa)");
    setKiosk([row(2, 1, "SUCCESS"), row(1, 1, "REMOVED", true)]);
    expect({ status: back(KIOSK).status, to: wentTo(back(KIOSK)) }).toEqual({ status: 1, to: [] });

    // 10. v1 FAILED only: start/restart starts newest again and says no release was healthy yet; rollback says no earlier one.
    for (const verb of ["start", "restart"] as const) {
      setKiosk([row(1, 1, "FAILED", true)]);
      const c10 = ctl(verb);
      expect({ status: c10.status, act: actions(c10) }).toEqual({ status: 0, act: ["railway redeploy --service tolls-kiosk --yes"] });
      expect(c10.output).toContain("no release was healthy yet");
      expect(c10.output).toContain("started 1.1.0 (commit aaaaaaaaaaaa)");
    }
    setKiosk([row(1, 1, "FAILED", true)]);
    expect({ status: back(KIOSK).status, to: wentTo(back(KIOSK)) }).toEqual({ status: 1, to: [] });
  });

  test("restart by id under a newer failed deployment does not count the still-answering old process as restarted", () => {
    // Matches saved Railway trial outputs: deploymentRestart returns true immediately while
    // deployment list is unchanged and the old process still answers 200.
    const rows = [
      { id: "id-3", status: "FAILED", createdAt: "2026-01-03T00:00:00Z", meta: { reason: "deploy", cliMessage: `1.3.0, commit ${COMMITS[2]!}`, failedReason: "The deploy failed to start. Check the deploy logs." } },
      { id: "id-2", status: "SUCCESS", createdAt: "2026-01-02T00:00:00Z", meta: { reason: "redeploy", cliMessage: `1.2.0, commit ${COMMITS[1]!}` } },
    ];
    lists("tolls-kiosk", rows);
    const ok = run(TOLLS, "control.sh", ["production", "restart", "tolls-kiosk"], { CURL_EXIT: "0" });
    expect(ok.status).toBe(0);
    expect(ok.calls).toContain("railway api mutation deploymentRestart($id: String!) { deploymentRestart(id: $id) } --raw-var id=id-2");
    expect(ok.calls.some((c) => c.startsWith("curl "))).toBe(false);
    expect(ok.output).toContain("restarting");
    expect(ok.output).toContain("restart asked for 1.2.0 (commit bbbbbbbbbbbb)");
    expect(ok.output).toContain("may still be running");
    expect(ok.output).toContain("bash control.sh production logs tolls-kiosk");
    expect(ok.output).not.toContain("started 1.2.0");
    expect(ok.output).not.toMatch(/tolls-kiosk +running/);

    // Refusal by Railway is reported and exits 1.
    lists("tolls-kiosk", rows);
    const refused = run(TOLLS, "control.sh", ["production", "restart", "tolls-kiosk"], { RESTART_FAIL: "1" });
    expect(refused.status).toBe(1);
    expect(refused.output).toContain("Railway did not restart 1.2.0 (commit bbbbbbbbbbbb)");
  });

  test.each(["CRASHED", "SLEEPING"])("start of a %s release under a failed upload uses deploymentRollback to keep its own variables, and never hides a refusal", (status) => {
    const varsFile = join(dir, "state", "service_vars");
    const setup = (): void => {
      // Failed 1.3.0 upload wrote its variables onto the service before failing healthcheck;
      // 1.2.0 then crashed or slept underneath it.
      writeFileSync(varsFile, JSON.stringify({ RELEASE_VERSION: "1.3.0" }));
      writeFileSync(join(dir, "state", "tolls-kiosk.json"), JSON.stringify([
        { id: "id-3", status: "FAILED", createdAt: "2026-01-03T00:00:00Z", meta: { reason: "deploy", cliMessage: `1.3.0, commit ${COMMITS[2]!}`, failedReason: "The deploy failed to start. Check the deploy logs." }, vars: JSON.stringify({ RELEASE_VERSION: "1.3.0" }) },
        { id: "id-2", status, createdAt: "2026-01-02T00:00:00Z", meta: { reason: "redeploy", cliMessage: `1.2.0, commit ${COMMITS[1]!}` }, vars: JSON.stringify({ RELEASE_VERSION: "1.2.0" }) },
        { id: "id-1", status: "REMOVED", createdAt: "2026-01-01T00:00:00Z", meta: { reason: "deploy", cliMessage: `1.1.0, commit ${COMMITS[0]!}` }, vars: JSON.stringify({ RELEASE_VERSION: "1.1.0" }) },
      ]));
      rmSync(join(dir, "state", "gone"), { force: true });
    };
    const mutations = (r: Run): string[] => r.calls.filter((c) => c.startsWith("railway redeploy") || c.includes("mutation"));

    // 1. Railway accepts deploymentRollback -> restores 1.2.0's own variables (not 1.3.0's).
    for (const verb of ["start", "restart"] as const) {
      setup();
      const ok = run(TOLLS, "control.sh", ["production", verb, "tolls-kiosk"]);
      expect({ status: ok.status, muts: mutations(ok) }).toEqual({
        status: 0,
        muts: ["railway api mutation deploymentRollback($id: String!) { deploymentRollback(id: $id) } --raw-var id=id-2"],
      });
      expect(JSON.parse(readFileSync(varsFile, "utf8"))).toEqual({ RELEASE_VERSION: "1.2.0" });
      expect(ok.output).toMatch(/tolls-kiosk +running +health ok, started 1\.2\.0 \(commit bbbbbbbbbbbb\)/);
    }

    // 2. Railway reports canRollback=false -> refuses loudly, never falls back to deploymentRedeploy, names deploy.sh with the good version.
    setup();
    writeFileSync(join(dir, "state", "gone"), "id-2\n");
    const cannot = run(TOLLS, "control.sh", ["production", "start", "tolls-kiosk"]);
    expect({ status: cannot.status, muts: mutations(cannot) }).toEqual({ status: 1, muts: [] });
    expect(cannot.output).toContain("1.2.0 (commit bbbbbbbbbbbb)");
    expect(cannot.output).toContain("failed version's variables");
    expect(cannot.output).toContain("bash deploy.sh production");

    // 3. Railway refuses deploymentRollback (false) -> never hides the refusal or falls back to deploymentRedeploy.
    setup();
    const refused = run(TOLLS, "control.sh", ["production", "start", "tolls-kiosk"], { REFUSED: "1" });
    expect({ status: refused.status, muts: mutations(refused) }).toEqual({
      status: 1,
      muts: ["railway api mutation deploymentRollback($id: String!) { deploymentRollback(id: $id) } --raw-var id=id-2"],
    });
    expect(refused.output).toContain("Railway refused to roll back 1.2.0 (commit bbbbbbbbbbbb)");
    expect(refused.output).toContain("failed version's variables");
    expect(refused.output).toContain("bash deploy.sh production");

    // 4. Railway refuses deploymentRollback with a GraphQL error -> surfaces Railway's error and never falls back to deploymentRedeploy.
    setup();
    const err = run(TOLLS, "control.sh", ["production", "start", "tolls-kiosk"], { ROLLBACK_ERROR: "Cannot rollback to a crashed deployment" });
    expect({ status: err.status, muts: mutations(err) }).toEqual({
      status: 1,
      muts: ["railway api mutation deploymentRollback($id: String!) { deploymentRollback(id: $id) } --raw-var id=id-2"],
    });
    expect(err.output).toContain("Cannot rollback to a crashed deployment");
    expect(err.output).toContain("failed version's variables");
    expect(err.output).toContain("bash deploy.sh production");
  });
});
