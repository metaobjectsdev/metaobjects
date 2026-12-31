// The golden scripts run for real here. Each tool a script calls that talks to the outside is
// replaced by a stub first on PATH, and each stub writes what it was given under $STUB_DIR.
// Nothing here calls Cloudflare or a key store:
//   keys-axi  logs `<command> --project <P> --env <E> --only <names>` per call; `ls --json`
//             lists the names the fake store holds, less $STUB_MISSING; `run` gives every
//             `--only` name a value of its own (`value-of-<NAME>`; empty for $STUB_EMPTY), but
//             $STUB_MISSING, then runs the command
//   npx       logs its arguments, its environment and its stdin; `secret list` and
//             `pages secret list` list the names as wrangler prints them; `deployments status` and
//             `pages deployment list` say there is one (the latter prints $STUB_DEPLOYMENTS);
//             a call whose arguments hold $STUB_NPX_FAIL fails
//   curl      a call to Cloudflare's API logs its method, its path and its stdin, and answers $STUB_API/<name>.json;
//             any other fails when $STUB_CURL_FAIL is 1
//   sleep     does nothing
//   npm       logs its arguments and the environment it builds in
// jq is the real one: the doctor reads the stubs' JSON through it.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cloudflareTree, type CloudflareFile } from "../src/index.js";
import { ESTATES, load, settingsFrom, settingsOf, yamlOf, type Estate } from "./estates.js";
import { GOLDEN } from "./golden.js";

const LIST = `held() {
  while IFS= read -r n; do
    [ -n "$n" ] || continue
    [ "$n" = "\${STUB_MISSING:-}" ] || "$@"
  done < "$STUB_NAMES"
}`;

const STUBS: Readonly<Record<string, string>> = {
  "keys-axi": `#!/usr/bin/env bash
${LIST}
sub="$1"
project="" scope="" names=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --project) project="$2"; shift 2 ;;
    --env) scope="$2"; shift 2 ;;
    --only) shift; while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do names+=("$1"); shift; done ;;
    --) shift; break ;;
    *) shift ;;
  esac
done
echo "$sub --project $project --env $scope --only \${names[*]}" >> "$STUB_DIR/keys-axi.log"
if [ "$sub" = ls ]; then
  out='{"secrets":[' sep=""
  name() { out="$out$sep{\\"name\\":\\"$n\\"}"; sep=","; }
  held name
  echo "$out]}"
  exit 0
fi
for n in "\${names[@]}"; do
  [ "$n" = "\${STUB_MISSING:-}" ] || export "$n=$([ "$n" = "\${STUB_EMPTY:-}" ] || echo "value-of-$n")"
done
exec "$@"
`,
  npx: `#!/usr/bin/env bash
${LIST}
echo "npx $*" >> "$STUB_DIR/npx.log"
env | sort > "$STUB_DIR/npx.env"
cat >> "$STUB_DIR/npx.stdin"
[ -z "\${STUB_NPX_FAIL:-}" ] || { case "$*" in *"$STUB_NPX_FAIL"*) echo "wrangler: refused" >&2; exit 1 ;; esac; }
case "$*" in
  *" deployments status "*) printf '{"created_on":"2026-01-02T03:04:05Z"}' ;;
  *" pages deployment list "*) printf '%s' "\${STUB_DEPLOYMENTS:-[1]}" ;;
  *" secret list"*" --format json")
    out="[" sep=""
    one() { out="$out$sep{\\"name\\":\\"$n\\",\\"type\\":\\"secret\\"}"; sep=","; }
    held one
    echo "$out]" ;;
  *" pages secret list "*)
    # \`wrangler pages secret list\` as wrangler 4.168.0 prints it (\`pagesSecretListCommand\` in
    # packages/wrangler/src/pages/secret/index.ts), with its colour dropped because it is piped
    project="" environment=production
    while [ "$#" -gt 1 ]; do
      case "$1" in --project-name) project="$2" ;; --env) environment="$2" ;; esac
      shift
    done
    echo "The \\"$environment\\" environment of your Pages project \\"$project\\" has access to the following secrets:"
    one() { echo "  - $n: Value Encrypted"; }
    held one ;;
esac
`,
  sleep: "#!/usr/bin/env bash\n",
  curl: `#!/usr/bin/env bash
url="\${*: -1}"
case "$url" in
  https://api.cloudflare.com/*)
    [ "$#" -eq 8 ] || exit 2
    echo "$5 \${url#*/accounts/}" >> "$STUB_DIR/curl.log"
    cat >> "$STUB_DIR/curl.stdin"
    [ "\${STUB_API_FAIL:-}" != "$5" ] || { echo '{"success":false,"errors":[{"message":"no such thing"}]}'; exit 0; }
    case "$url" in
      */versions\\?* | */deployments\\?*) cat "$STUB_API/list.json" ;;
      */rollback) echo '{"success":true,"result":{}}' ;;
      *) cat "$STUB_API/now.json" ;;
    esac
    exit 0 ;;
esac
[ "\${STUB_CURL_FAIL:-0}" = 1 ] && exit 22
exit 0
`,
  npm: `#!/usr/bin/env bash
echo "npm $*" >> "$STUB_DIR/npm.log"
env | sort > "$STUB_DIR/npm.env"
`,
};

/** One run of a generated script: its exit, its output, and what the stubs were given. */
interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** Every call of `tool`, each as it logged itself. */
  readonly calls: (tool: "npx" | "keys-axi" | "npm" | "curl") => string[];
  /** Each `keys-axi run` as the store's project, its environment and the names it was asked for. */
  readonly storeRuns: () => string[][];
  /** The environment the last call of `tool` ran in. */
  readonly envOf: (tool: "npx" | "npm") => Record<string, string>;
  /** Everything piped into every npx call, in order. */
  readonly npxStdin: () => string;
  /** What Cloudflare's API was given on stdin. */
  readonly apiStdin: () => string;
}

const staged: string[] = [];
afterAll(() => {
  for (const dir of staged) rmSync(dir, { recursive: true, force: true });
});

/** A git checkout holding `estate`'s golden tree, or the `files` given, the stubs in `bin/` and a fake key store of `names`. */
function stage(estate: string, names: readonly string[], files?: readonly CloudflareFile[]): string {
  const dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-cloudflare-scripts-"));
  staged.push(dir);
  if (files === undefined) cpSync(join(GOLDEN, estate), dir, { recursive: true });
  for (const { path, content } of files ?? []) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const git = (...args: string[]): void => void spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
  git("init", "-q");
  writeFileSync(join(dir, ".git/info/exclude"), "/bin/\n/stub/\n/tmp/\n/names\n/.npm/\n");
  git("remote", "add", "origin", "https://someone:secret@git.example.com/waypost/site.git");
  git("add", "-A");
  git("commit", "-qm", "the release");
  git("tag", "v1.2.3");
  mkdirSync(join(dir, "bin"));
  for (const [tool, script] of Object.entries(STUBS)) writeFileSync(join(dir, "bin", tool), script, { mode: 0o755 });
  writeFileSync(join(dir, "names"), `${names.join("\n")}\n`);
  return dir;
}

function run(dir: string, script: string, args: readonly string[], env: Record<string, string> = {}): Run {
  const stubDir = join(dir, "stub");
  rmSync(stubDir, { recursive: true, force: true });
  mkdirSync(stubDir, { recursive: true });
  mkdirSync(join(dir, "tmp"), { recursive: true });
  const res = spawnSync("bash", [join(dir, script), ...args], {
    encoding: "utf8",
    input: "",
    env: {
      PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`,
      HOME: dir,
      TMPDIR: join(dir, "tmp"),
      STUB_DIR: stubDir,
      STUB_NAMES: join(dir, "names"),
      CLOUDFLARE_EMAIL: "someone@example.com",
      CLOUDFLARE_API_KEY: "the-global-key",
      CLOUDFLARE_API_TOKEN: "the-shells-token",
      ...env,
    },
  });
  const written = (file: string): string => {
    try {
      return readFileSync(join(stubDir, file), "utf8");
    } catch {
      return "";
    }
  };
  const lines = (file: string): string[] =>
    written(file)
      .split("\n")
      .filter((l) => l !== "");
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    calls: (tool) => lines(`${tool}.log`),
    storeRuns: () =>
      lines("keys-axi.log")
        .filter((l) => l.startsWith("run "))
        .map((l) => /^run --project (\S+) --env (\S+) --only (.*)$/.exec(l)!.slice(1)),
    envOf: (tool) => Object.fromEntries(lines(`${tool}.env`).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])),
    npxStdin: () => written("npx.stdin"),
    apiStdin: () => written("curl.stdin"),
  };
}

const W = "4.168.0";
const QUIZ = "deploy/cloudflare/quiz-site";
const TRIPS = "deploy/cloudflare/trips-api";
const DOCS = "deploy/cloudflare/docs-site";
const HELP = "deploy/cloudflare/help-site";
const QUIZ_TOKEN = "WORKERS_DEPLOY_TOKEN";
const QUIZ_ACCOUNT = "0123456789abcdef0123456789abcdef";
const TRIPS_TOKEN = "WAYPOST_DEPLOY_TOKEN";
/** Each Trips secret: the key in its store, and the name the Worker reads. */
const TRIPS_SECRETS = [
  ["MAIL_API_KEY", "MAIL_API_CREDENTIAL"],
  ["TRIPS_SESSION_SECRET", "SESSION_SECRET"],
] as const;
/** The doctor reads JSON with jq, which the stubs do not replace. */
const HAS_JQ = spawnSync("jq", ["--version"]).status === 0;
const doctorTest = HAS_JQ ? test : test.skip;
const findings = (r: Run): string[] => r.stdout.split("\n").filter((l) => l.startsWith("FAIL"));
const head = (dir: string): string => spawnSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();

const createdAt = (dir: string): string => spawnSync("git", ["-C", dir, "log", "-1", "--format=%cd", "--date=format-local:%Y-%m-%dT%H:%M:%SZ"], { encoding: "utf8", env: { ...process.env, TZ: "UTC" } }).stdout.trim();
const modelOf = (dir: string): string => /^model=(.+)$/m.exec(readFileSync(join(dir, "deploy/stamp.model"), "utf8"))![1]!;

describe("wrangler.sh", () => {
  test("runs the pinned wrangler as the store's token and the settings' account, with the global key and the shell's token gone", () => {
    const dir = stage("quizbowl", [QUIZ_TOKEN]);
    const r = run(dir, `${QUIZ}/wrangler.sh`, ["staging", "whoami"]);
    expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: "" });
    expect(r.calls("npx")).toEqual([`npx --yes wrangler@${W} whoami`]);
    expect(r.storeRuns()).toEqual([["quiz", "prod", QUIZ_TOKEN]]);
    const env = r.envOf("npx");
    expect({ token: env["CLOUDFLARE_API_TOKEN"], account: env["CLOUDFLARE_ACCOUNT_ID"] }).toEqual({ token: `value-of-${QUIZ_TOKEN}`, account: QUIZ_ACCOUNT });
    expect(env[QUIZ_TOKEN]).toBeUndefined();
    expect(env["CLOUDFLARE_EMAIL"]).toBeUndefined();
    expect(env["CLOUDFLARE_API_KEY"]).toBeUndefined();
  });

  test("stops before wrangler when the token is missing or empty: Wrangler would otherwise run as a logged-in account", () => {
    const dir = stage("quizbowl", [QUIZ_TOKEN]);
    const stopped = { status: 1, npx: [], stderr: `wrangler.sh: the deploy token ${QUIZ_TOKEN} is empty or is not in its store\n` };
    for (const env of [{ STUB_MISSING: QUIZ_TOKEN }, { STUB_EMPTY: QUIZ_TOKEN }]) {
      const r = run(dir, `${QUIZ}/wrangler.sh`, ["production", "deploy"], env);
      expect({ status: r.status, npx: r.calls("npx"), stderr: r.stderr }).toEqual(stopped);
    }
  });

  test("refuses an environment the model does not deploy", () => {
    const r = run(stage("quizbowl", [QUIZ_TOKEN]), `${QUIZ}/wrangler.sh`, ["preview", "deploy"]);
    expect({ status: r.status, npx: r.calls("npx") }).toEqual({ status: 2, npx: [] });
    expect(r.stderr).toContain("(environments: production, staging)");
  });
});

describe("keys read from the environment, which is the default", () => {
  /** A checkout of `estate` as its settings without `"reader": "keys-axi"` write it. */
  async function plain(estate: Estate, held: readonly string[] = []): Promise<string> {
    const settings = JSON.parse(settingsOf(estate)) as { secrets: { stores: Record<string, { reader?: string }> } };
    for (const store of Object.values(settings.secrets.stores)) delete store.reader;
    return stage(estate, held, cloudflareTree(await load(estate, yamlOf(estate)), await settingsFrom(JSON.stringify(settings)), "ab".repeat(32)));
  }
  const given = (...keys: string[]): Record<string, string> => Object.fromEntries(keys.map((k) => [k, `value-of-${k}`]));
  /** No key store's tool was called, and no value is printed, on a command line or in a file. */
  const kept = (dir: string, r: Run): void => {
    expect(r.calls("keys-axi")).toEqual([]);
    expect([r.stdout, r.stderr, ...r.calls("npx"), ...r.calls("npm")].join("\n")).not.toContain("value-of-");
    // The stand-ins themselves keep what they were given in stub/.
    expect(spawnSync("grep", ["-rl", "--exclude-dir=stub", "--exclude-dir=bin", "-e", "value-of-", dir], { encoding: "utf8" }).stdout).toBe("");
  };

  test("wrangler.sh runs as the target's token alone, whatever else the shell holds", async () => {
    const dir = await plain("quizbowl");
    const r = run(dir, `${QUIZ}/wrangler.sh`, ["staging", "whoami"], given(QUIZ_TOKEN));
    expect({ status: r.status, stderr: r.stderr, npx: r.calls("npx") }).toEqual({ status: 0, stderr: "", npx: [`npx --yes wrangler@${W} whoami`] });
    const env = r.envOf("npx");
    expect({ token: env["CLOUDFLARE_API_TOKEN"], account: env["CLOUDFLARE_ACCOUNT_ID"] }).toEqual({ token: `value-of-${QUIZ_TOKEN}`, account: QUIZ_ACCOUNT });
    for (const gone of [QUIZ_TOKEN, "CLOUDFLARE_EMAIL", "CLOUDFLARE_API_KEY", "token_value"]) expect(env[gone]).toBeUndefined();
    kept(dir, r);
  });

  test("wrangler.sh stops before wrangler when the token is not set or empty", async () => {
    const dir = await plain("quizbowl");
    for (const env of [{}, { [QUIZ_TOKEN]: "" }]) {
      const r = run(dir, `${QUIZ}/wrangler.sh`, ["production", "deploy"], env);
      expect({ status: r.status, npx: r.calls("npx"), stderr: r.stderr }).toEqual({ status: 1, npx: [], stderr: `wrangler.sh: the deploy token ${QUIZ_TOKEN} is not set in the environment\n` });
    }
  });

  test("a Worker's deploy.sh pipes each secret, then deploys", async () => {
    const dir = await plain("waypost");
    const keys = TRIPS_SECRETS.map(([key]) => key);
    const r = run(dir, `${TRIPS}/deploy.sh`, ["production"], given(TRIPS_TOKEN, ...keys));
    expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: "" });
    expect(r.calls("npx").slice(0, 2)).toEqual(TRIPS_SECRETS.map(([, name]) => `npx --yes wrangler@${W} secret put ${name} --config ${TRIPS}/wrangler.jsonc`));
    expect(r.calls("npx")[2]).toStartWith(`npx --yes wrangler@${W} deploy --config `);
    expect(r.npxStdin()).toBe(keys.map((key) => `value-of-${key}`).join(""));
    expect(r.envOf("npx")["CLOUDFLARE_API_TOKEN"]).toBe(`value-of-${TRIPS_TOKEN}`);
    kept(dir, r);
  });

  test("sync-secrets.sh stops at a key that is not set, and a dry run needs none", async () => {
    const dir = await plain("waypost");
    const [first, second] = TRIPS_SECRETS;
    const r = run(dir, `${TRIPS}/sync-secrets.sh`, ["production"], given(TRIPS_TOKEN, first[0]));
    expect({ status: r.status, stderr: r.stderr, npx: r.calls("npx").length }).toEqual({ status: 1, stderr: `sync-secrets: ${second[0]} is not set in the environment\n`, npx: 1 });
    const dry = run(dir, `${TRIPS}/sync-secrets.sh`, ["production", "--dry-run"]);
    expect({ status: dry.status, stdout: dry.stdout, npx: dry.calls("npx") }).toEqual({ status: 0, stdout: TRIPS_SECRETS.map(([key, name]) => `would copy ${key} from the environment to ${name} on the Worker (production)\n`).join(""), npx: [] });
  });

  doctorTest("doctor.sh says by name which are set", async () => {
    const dir = await plain("waypost", TRIPS_SECRETS.map(([, name]) => name));
    const r = run(dir, `${TRIPS}/doctor.sh`, ["production"], given(TRIPS_TOKEN, TRIPS_SECRETS[0][0]));
    expect(findings(r)).toEqual([`FAIL ${TRIPS_SECRETS[1][0]} is not set in the environment`]);
    expect(r.stdout).toContain(`ok   ${TRIPS_TOKEN} is set in the environment`);
    kept(dir, r);
  });

  test("no file names keys-axi, and ShellCheck finds nothing", async () => {
    for (const estate of ESTATES) {
      const dir = await plain(estate);
      expect(spawnSync("grep", ["-rliE", "--exclude-dir=bin", "--exclude-dir=.git", "keys[-_]axi", dir], { encoding: "utf8" }).stdout).toBe("");
      if (Bun.which("shellcheck") === null) continue;
      const scripts = spawnSync("find", [join(dir, "deploy"), "-name", "*.sh"], { encoding: "utf8" }).stdout.trim().split("\n");
      expect(spawnSync("shellcheck", ["--shell=bash", "--severity=style", ...scripts], { encoding: "utf8" }).stdout).toBe("");
    }
  }, 60_000);
});

describe("a Worker's sync-secrets.sh and deploy.sh", () => {
  test("sync-secrets.sh pipes each secret from its store to `wrangler secret put`: the value on no command line and in no output", () => {
    const dir = stage("waypost", [TRIPS_TOKEN, ...TRIPS_SECRETS.map(([key]) => key)]);
    const r = run(dir, `${TRIPS}/sync-secrets.sh`, ["production"]);
    expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: "" });
    expect(r.calls("npx")).toEqual(TRIPS_SECRETS.map(([, name]) => `npx --yes wrangler@${W} secret put ${name} --config ${TRIPS}/wrangler.jsonc`));
    expect(r.npxStdin()).toBe(TRIPS_SECRETS.map(([key]) => `value-of-${key}`).join(""));
    expect(r.storeRuns()).toEqual(TRIPS_SECRETS.flatMap(([key]) => [["waypost", "prod", key], ["waypost-deploy", "prod", TRIPS_TOKEN]]));
    expect(r.stdout).toBe(TRIPS_SECRETS.map(([key, name]) => `copied ${key} to ${name} on the Worker (production)\n`).join(""));
    for (const text of [r.stdout, r.stderr, ...r.calls("npx"), ...r.calls("keys-axi")]) expect(text).not.toContain("value-of-");
  });

  test("sync-secrets.sh stops at the first key its store lacks, before wrangler", () => {
    const [first, second] = TRIPS_SECRETS;
    const dir = stage("waypost", [TRIPS_TOKEN, first[0], second[0]]);
    const r = run(dir, `${TRIPS}/sync-secrets.sh`, ["production"], { STUB_MISSING: second[0] });
    expect({ status: r.status, stderr: r.stderr, npx: r.calls("npx") }).toEqual({
      status: 1,
      stderr: `sync-secrets: ${second[0]} is not in its store\n`,
      npx: [`npx --yes wrangler@${W} secret put ${first[1]} --config ${TRIPS}/wrangler.jsonc`],
    });
  });

  test("sync-secrets.sh --dry-run names each copy and reads nothing", () => {
    const r = run(stage("quizbowl", []), `${QUIZ}/sync-secrets.sh`, ["staging", "--dry-run"]);
    expect({ stdout: r.stdout, npx: r.calls("npx"), keysAxi: r.calls("keys-axi") }).toEqual({
      stdout: "would copy SEARCH_URL from quiz/staging to SEARCH_URL on the Worker (staging)\n",
      npx: [],
      keysAxi: [],
    });
  });

  test("deploy.sh builds, copies the secrets, and deploys the environment's block, telling the Worker its release", () => {
    const dir = stage("waypost", [TRIPS_TOKEN, ...TRIPS_SECRETS.map(([key]) => key)]);
    const r = run(dir, `${TRIPS}/deploy.sh`, ["production"]);
    expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: "" });
    expect(r.calls("npm")).toEqual(["npm run build"]);
    const commit = head(dir);
    expect(r.calls("npx")).toEqual([
      ...TRIPS_SECRETS.map(([, name]) => `npx --yes wrangler@${W} secret put ${name} --config ${TRIPS}/wrangler.jsonc`),
      `npx --yes wrangler@${W} deploy --config ${TRIPS}/wrangler.jsonc --tag 1.2.3 --message ${commit} --var RELEASE_VERSION:1.2.3 --var RELEASE_COMMIT:${commit} --var RELEASE_CREATED:${createdAt(dir)} --var RELEASE_REPOSITORY:https://git.example.com/waypost/site.git --var RELEASE_MODEL:${modelOf(dir)} --var RELEASE_DEPLOY_COMMIT:${commit}`,
    ]);
  });

  test("deploy.sh refuses production a checkout with uncommitted changes before it builds, and lets staging have one", () => {
    const dir = stage("waypost", [TRIPS_TOKEN, ...TRIPS_SECRETS.map(([key]) => key)]);
    writeFileSync(join(dir, "notes.txt"), "not committed\n");
    const r = run(dir, `${TRIPS}/deploy.sh`, ["production"]);
    expect({ status: r.status === 0, npm: r.calls("npm"), npx: r.calls("npx") }).toEqual({ status: false, npm: [], npx: [] });
    expect(r.stderr).toContain("this checkout has uncommitted changes (version 1.2.3-dirty): that never goes to production");

    const quiz = stage("quizbowl", [QUIZ_TOKEN]);
    writeFileSync(join(quiz, "notes.txt"), "not committed\n");
    const s = run(quiz, `${QUIZ}/deploy.sh`, ["staging", "--no-secrets"]);
    expect(s.status).toBe(0);
    expect(s.calls("npx")[0]).toContain("--tag 1.2.3-dirty --message ");
  });

  test("deploy.sh gives the commit as the tag when the version is longer than Cloudflare keeps, and a hostile tag as it is", () => {
    const deployed = (tag: string): string => {
      const dir = stage("quizbowl", [QUIZ_TOKEN]);
      spawnSync("git", ["-C", dir, "tag", "-d", "v1.2.3"]);
      spawnSync("git", ["-C", dir, "tag", tag]);
      const r = run(dir, `${QUIZ}/deploy.sh`, ["staging", "--no-secrets"]);
      expect(r.status).toBe(0);
      expect(existsSync(join(dir, "pwned"))).toBe(false);
      return r.calls("npx")[0]!.replaceAll(head(dir), "<commit>");
    };
    const long = `v${"9".repeat(101)}`;
    expect(deployed(long)).toContain(`--tag <commit> --message <commit> --var RELEASE_VERSION:${long.slice(1)} `);
    const hostile = `x$(touch\${IFS}pwned)'"\`id\``;
    expect(deployed(hostile)).toContain(`--tag ${hostile} --message <commit> `);
  });

  test("deploy.sh deploys a non-top environment with --env, and skips what it is told to", () => {
    const r = run(stage("quizbowl", [QUIZ_TOKEN]), `${QUIZ}/deploy.sh`, ["staging", "--no-secrets"]);
    expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: "" });
    expect(r.calls("npx")).toHaveLength(1);
    expect(r.calls("npx")[0]).toStartWith(`npx --yes wrangler@${W} deploy --config ${QUIZ}/wrangler.jsonc --env staging --tag `);
  });
});

describe("a Pages project's scripts", () => {
  test("deploy.sh exports the app's values and its release for the build, a value already set winning, and uploads to the environment's branch", () => {
    const dir = stage("waypost", [TRIPS_TOKEN]);
    const r = run(dir, `${DOCS}/deploy.sh`, ["staging"], { RELEASE_APP: "set-by-the-caller" });
    expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: "" });
    expect(r.calls("npm")).toEqual(["npm run build --prefix docs"]);
    const env = r.envOf("npm");
    const commit = head(dir);
    expect({
      SITE_URL: env["SITE_URL"],
      RELEASE_APP: env["RELEASE_APP"],
      RELEASE_ENVIRONMENT: env["RELEASE_ENVIRONMENT"],
      RELEASE_PROJECT: env["RELEASE_PROJECT"],
      RELEASE_VERSION: env["RELEASE_VERSION"],
      RELEASE_COMMIT: env["RELEASE_COMMIT"],
    }).toEqual({
      SITE_URL: "https://staging.docs.pages.example.com",
      RELEASE_APP: "set-by-the-caller",
      RELEASE_ENVIRONMENT: "Staging",
      RELEASE_PROJECT: "waypost::Docs",
      RELEASE_VERSION: "1.2.3",
      RELEASE_COMMIT: commit,
    });
    expect(r.calls("npx")).toEqual([`npx --yes wrangler@${W} pages deploy docs/dist --project-name=docs --branch=staging --commit-hash=${commit} --commit-message=1.2.3`]);
  });

  test.each([
    ["production", "prod", "production"],
    ["staging", "staging", "preview"],
  ] as const)("sync-secrets.sh %s copies from waypost/%s to the Pages %s environment", (environment, storeEnv, pagesEnvironment) => {
    const r = run(stage("waypost", [TRIPS_TOKEN, "HELP_SEARCH_API_KEY"]), `${HELP}/sync-secrets.sh`, [environment]);
    expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: "" });
    expect(r.calls("npx")).toEqual([`npx --yes wrangler@${W} pages secret put SEARCH_API_KEY --project-name help --env ${pagesEnvironment}`]);
    expect(r.npxStdin()).toBe("value-of-HELP_SEARCH_API_KEY");
    expect(r.storeRuns()).toEqual([["waypost", storeEnv, "HELP_SEARCH_API_KEY"], ["waypost-deploy", "prod", TRIPS_TOKEN]]);
    expect(r.stdout).toBe(`copied HELP_SEARCH_API_KEY to SEARCH_API_KEY on Pages project help, ${pagesEnvironment} environment (${environment})\n`);
  });

  doctorTest("doctor.sh checks the secret against the Pages environment the deployment serves, and fails by name", () => {
    // One list stands in for both the store and the Pages project.
    const dir = stage("waypost", [TRIPS_TOKEN, "HELP_SEARCH_API_KEY", "SEARCH_API_KEY"]);
    const ok = run(dir, `${HELP}/doctor.sh`, ["staging"]);
    expect({ status: ok.status, stderr: ok.stderr, stdout: ok.stdout }).toEqual({
      status: 0,
      stderr: "",
      stdout: [
        `ok   ${TRIPS_TOKEN} is in its store (waypost-deploy/prod)`,
        "ok   HELP_SEARCH_API_KEY is in its store (waypost/staging)",
        "ok   SEARCH_API_KEY is set on Pages project help, preview environment",
        "",
      ].join("\n"),
    });
    expect(ok.calls("npx")).toEqual([`npx --yes wrangler@${W} pages secret list --project-name help --env preview`]);
    const missing = run(dir, `${HELP}/doctor.sh`, ["staging"], { STUB_MISSING: "SEARCH_API_KEY" });
    expect({ status: missing.status, findings: findings(missing) }).toEqual({
      status: 1,
      findings: ["FAIL SEARCH_API_KEY is read and not set on Pages project help, preview environment (run sync-secrets.sh, or see ../unexpressed.md)"],
    });
  });
});

describe("a Worker's doctor.sh", () => {
  doctorTest("checks the token, each secret, the build and each domain by name, and a failing check fails the run", () => {
    // One list stands in for both the store and the Worker.
    const dir = stage("waypost", [TRIPS_TOKEN, ...TRIPS_SECRETS.flatMap(([key, name]) => [key, name])]);
    const ok = run(dir, `${TRIPS}/doctor.sh`, ["production"]);
    expect({ status: ok.status, stderr: ok.stderr, stdout: ok.stdout }).toEqual({
      status: 0,
      stderr: "",
      stdout: [
        `ok   ${TRIPS_TOKEN} is in its store (waypost-deploy/prod)`,
        ...TRIPS_SECRETS.map(([key]) => `ok   ${key} is in its store (waypost/prod)`),
        ...TRIPS_SECRETS.map(([, name]) => `ok   ${name} is set on the Worker`),
        "ok   wrangler.jsonc builds (production)",
        "ok   https://trips.example.com/health answers",
        "",
      ].join("\n"),
    });
    expect(ok.calls("npx")).toEqual([
      `npx --yes wrangler@${W} secret list --config ${TRIPS}/wrangler.jsonc --format json`,
      expect.stringMatching(new RegExp(`^npx --yes wrangler@4\\.168\\.0 deploy --dry-run --outdir \\S+ --config ${TRIPS}/wrangler\\.jsonc$`)),
    ]);
    const down = run(dir, `${TRIPS}/doctor.sh`, ["production"], { STUB_CURL_FAIL: "1" });
    expect({ status: down.status, findings: findings(down) }).toEqual({ status: 1, findings: ["FAIL https://trips.example.com/health does not answer 2xx"] });
  });
});

describe("control.sh", () => {
  test("start, stop and restart are Cloudflare's own, wrong use is refused, and nothing is called", () => {
    const dir = stage("waypost", [TRIPS_TOKEN]);
    for (const args of [["production", "start"], ["production", "stop"], ["production", "restart"]]) {
      const r = run(dir, `${TRIPS}/control.sh`, args);
      expect({ status: r.status, npx: r.calls("npx") }).toEqual({ status: 2, npx: [] });
      expect(r.stderr).toContain("Cloudflare does this itself");
    }
    for (const args of [[], ["production"], ["production", "pause", "trips"], ["elsewhere", "status"], ["production", "status", "$(touch pwned)"], ["production", "logs"]]) {
      const r = run(dir, `${TRIPS}/control.sh`, args);
      expect({ args, status: r.status, npx: r.calls("npx") }).toEqual({ args, status: 2, npx: [] });
    }
  });

  doctorTest("status of a Worker reads its deployment and asks its domain", () => {
    const dir = stage("waypost", [TRIPS_TOKEN]);
    const ok = run(dir, `${TRIPS}/control.sh`, ["production", "status"]);
    expect({ status: ok.status, stderr: ok.stderr }).toEqual({ status: 0, stderr: "" });
    expect(ok.stdout).toContain("since 2026-01-02T03:04:05Z  https://trips.example.com/health answers");
    expect(ok.calls("npx")).toEqual([`npx --yes wrangler@${W} deployments status --config ${TRIPS}/wrangler.jsonc --json`]);
    const down = run(dir, `${TRIPS}/control.sh`, ["production", "status"], { STUB_CURL_FAIL: "1" });
    expect(down.status).toBe(1);
    expect(down.stdout).toContain("https://trips.example.com/health does not answer 2xx");
  });

  doctorTest("status of a Pages project is 1 when nothing is deployed", () => {
    const dir = stage("waypost", [TRIPS_TOKEN]);
    const ok = run(dir, `${DOCS}/control.sh`, ["production", "status"]);
    expect({ status: ok.status, stderr: ok.stderr }).toEqual({ status: 0, stderr: "" });
    expect(ok.calls("npx")).toEqual([`npx --yes wrangler@${W} pages deployment list --project-name docs --environment production --json`]);
    const none = run(dir, `${DOCS}/control.sh`, ["production", "status"], { STUB_DEPLOYMENTS: "[]" });
    expect(none.status).toBe(1);
    expect(none.stdout).toContain("it has no deployment: run deploy.sh");
  });

  test("logs --follow tails", () => {
    const dir = stage("waypost", [TRIPS_TOKEN]);
    expect(run(dir, `${TRIPS}/control.sh`, ["production", "logs", "--follow"]).calls("npx")).toEqual([`npx --yes wrangler@${W} tail --config ${TRIPS}/wrangler.jsonc`]);
    expect(run(dir, `${DOCS}/control.sh`, ["production", "logs", "--follow"]).calls("npx")).toEqual([`npx --yes wrangler@${W} pages deployment tail --project-name docs --environment production`]);
  });

  /** The waypost checkout, its control.sh written from the model with each `[from, to]` applied. */
  async function waypost(...edits: (readonly [string, string])[]): Promise<string> {
    const dir = stage("waypost", [TRIPS_TOKEN]);
    const yaml = edits.reduce((text, [from, to]) => {
      expect(text).toContain(from);
      return text.replace(from, to);
    }, yamlOf("waypost"));
    const files = cloudflareTree(await load("waypost", yaml), await settingsFrom(settingsOf("waypost")), "ab".repeat(32));
    writeFileSync(join(dir, `${TRIPS}/control.sh`), files.find((f) => f.path.endsWith("trips-api/control.sh"))!.content);
    return dir;
  }
  const NO_SCHEDULE = ['              schedule: "0 4 * * 1-5"\n', ""] as const;
  const queues = (word: string): string => `npx --yes wrangler@${W} queues ${word}-delivery trips-events`;
  const CRON = "control: app.job Trips.sweep is not held: Cloudflare cannot switch a Cron Trigger off without a deploy that removes it.";

  test("pause and resume hold and free the delivery of a queue that only marked parts read", async () => {
    const dir = await waypost(NO_SCHEDULE);
    const paused = run(dir, `${TRIPS}/control.sh`, ["production", "pause"]);
    expect({ status: paused.status, stderr: paused.stderr }).toEqual({ status: 0, stderr: "" });
    expect(paused.stdout).toMatch(/trips-events +paused +queue delivery held/);
    expect(paused.stdout).toContain("production resume");
    expect(paused.calls("npx").map((c) => c.replace(/ --config \S+/, ""))).toEqual([queues("pause")]);
    const resumed = run(dir, `${TRIPS}/control.sh`, ["production", "resume"]);
    expect({ status: resumed.status, stderr: resumed.stderr }).toEqual({ status: 0, stderr: "" });
    expect(resumed.calls("npx").map((c) => c.replace(/ --config \S+/, ""))).toEqual([queues("resume")]);
  });

  test("a queue is held but a schedule is not: pause names the schedule and exits 1", () => {
    const r = run(stage("waypost", [TRIPS_TOKEN]), `${TRIPS}/control.sh`, ["production", "pause"]);
    expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 1, stderr: `${CRON}\n` });
    expect(r.stdout).toMatch(/trips-events +paused/);
  });

  test("when nothing marked can be held, pause and resume exit 2 and Cloudflare is not called", async () => {
    const dir = await waypost(
      ["                    access: consume", "                    access: publish"],
      ["              onMessages:\n                - events\n", ""],
    );
    for (const word of ["pause", "resume"]) {
      const r = run(dir, `${TRIPS}/control.sh`, ["production", word]);
      expect({ status: r.status, stderr: r.stderr, npx: r.calls("npx") }).toEqual({ status: 2, stderr: `${CRON}\ncontrol: Nothing was changed.\n`, npx: [] });
    }
    const unmarked = run(stage("waypost", [TRIPS_TOKEN]), `${DOCS}/control.sh`, ["production", "pause"]);
    expect({ status: unmarked.status, npx: unmarked.calls("npx") }).toEqual({ status: 2, npx: [] });
    expect(unmarked.stderr).toContain("marked @pausable");
  });

  test("a queue that an unmarked app reads too is not held", async () => {
    const dir = stage("waypost", [TRIPS_TOKEN]);
    const yaml = yamlOf("waypost")
      .replace(NO_SCHEDULE[0], NO_SCHEDULE[1])
      .replace(
        "                    pausable: true\n",
        "                    pausable: true\n          - app.job:\n              name: audit\n              runsAs: sweeper\n              onMessages:\n                - events\n",
      );
    const rawSettings = JSON.parse(settingsOf("waypost")) as { environments: { Production: { apps: Record<string, unknown> } } };
    rawSettings.environments.Production.apps["waypost::Trips.audit"] = { name: "trips" };
    const files = cloudflareTree(await load("waypost", yaml), await settingsFrom(JSON.stringify(rawSettings)), "ab".repeat(32));
    writeFileSync(join(dir, `${TRIPS}/control.sh`), files.find((f) => f.path.endsWith("trips-api/control.sh"))!.content);
    const r = run(dir, `${TRIPS}/control.sh`, ["production", "pause"]);
    expect({ status: r.status, npx: r.calls("npx") }).toEqual({ status: 2, npx: [] });
    expect(r.stderr).toContain("queue trips-events is not held: app.job Trips.audit reads it too and is not marked.");
  });

  test("a pause that wrangler refuses is not reported as one", async () => {
    const dir = await waypost(NO_SCHEDULE);
    for (const word of ["pause", "resume"]) {
      const r = run(dir, `${TRIPS}/control.sh`, ["production", word], { STUB_NPX_FAIL: `${word}-delivery` });
      expect(r.status).toBe(1);
      expect(r.stdout).toMatch(new RegExp(`trips-events +unknown +wrangler did not ${word} its delivery`));
    }
  });
});

/** rollback.sh asks Cloudflare what it keeps, and reads the answer with jq. */
describe.if(HAS_JQ)("rollback.sh", () => {
  const COMMITS = ["a", "b", "c", "d"].map((c) => c.repeat(40));
  const at = (day: number): string => `2026-01-0${day}T00:00:00.000Z`;
  const answer = (dir: string, now: unknown, list: unknown): Record<string, string> => {
    const api = join(dir, "tmp-api");
    mkdirSync(api, { recursive: true });
    writeFileSync(join(api, "now.json"), JSON.stringify({ success: true, result: now }));
    writeFileSync(join(api, "list.json"), JSON.stringify({ success: true, result: list }));
    return { STUB_API: api };
  };

  describe("a Worker", () => {
    const release = (n: number): object => ({ id: `v${n}`, metadata: { created_on: at(n) }, annotations: { "workers/tag": `1.${n}.0`, "workers/message": COMMITS[n - 1], "workers/triggered_by": "upload" } });
    const secret = { id: "s9", metadata: { created_on: at(4) }, annotations: { "workers/triggered_by": "secret" } };
    const trips = (running: string, items: object[] = [secret, release(3), release(2), release(1)]) => {
      const dir = stage("waypost", [TRIPS_TOKEN]);
      const env = answer(dir, { deployments: [{ versions: [{ version_id: running, percentage: 100 }] }, { versions: [{ version_id: "v1", percentage: 100 }] }] }, { items });
      return (args: string[], more: Record<string, string> = {}) => run(dir, `${TRIPS}/rollback.sh`, ["production", ...args], { ...env, ...more });
    };
    const back = (id: string, commit: string): string => `npx --yes wrangler@${W} rollback ${id} --config ${TRIPS}/wrangler.jsonc --message rollback.sh: back to ${commit} --yes`;

    test("goes back to the named release, asks its health, and prints no token", () => {
      const r = trips("s9")(["1.2.0"]);
      expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: "" });
      expect(r.calls("npx")).toEqual([back("v2", COMMITS[1]!)]);
      expect(r.stdout).toContain("trips: going back to 1.2.0 (commit bbbbbbbbbbbb). A rollback swaps code only");
      expect(r.stdout).toContain("trips: https://trips.example.com/health answers");
      expect(r.stdout).toContain("trips: rolled back: 1.2.0 (commit bbbbbbbbbbbb) is deployed again.");
      expect(r.stdout).toContain("deploy.sh production --no-secrets");
      // The token reaches curl on its stdin, and nothing prints it.
      expect(r.calls("curl")).toEqual([`GET ${"fedcba9876543210".repeat(2)}/workers/scripts/trips/deployments`, `GET ${"fedcba9876543210".repeat(2)}/workers/scripts/trips/versions?deployable=true`]);
      expect(r.apiStdin()).toContain(`Authorization: Bearer value-of-${TRIPS_TOKEN}`);
      expect(`${r.stdout}${r.stderr}`).not.toContain("value-of-");
    });

    test("with no name it changes nothing and lists the other releases, the running commit's left out", () => {
      // A changed secret made the running version: its release is the one before it.
      const r = trips("s9")([]);
      expect({ status: r.status, npx: r.calls("npx") }).toEqual({ status: 2, npx: [] });
      expect(r.stderr.split("\n").slice(1)).toEqual([`1.2.0 (commit bbbbbbbbbbbb), deployed ${at(2)}, v2`, `1.1.0 (commit aaaaaaaaaaaa), deployed ${at(1)}, v1`, ""]);
      const again = { ...release(4), annotations: (release(3) as { annotations: object }).annotations };
      expect(trips("v4", [again, release(3), release(2)])([]).stderr.split("\n").slice(1)).toEqual([`1.2.0 (commit bbbbbbbbbbbb), deployed ${at(2)}, v2`, ""]);
    });

    test("lists the releases, and goes to the one named by version, commit or id", () => {
      const go = trips("v3");
      const listed = go(["--list"]);
      expect({ status: listed.status, stdout: listed.stdout, npx: listed.calls("npx") }).toEqual({
        status: 0,
        stdout: [`1.3.0 (commit cccccccccccc), deployed ${at(3)}, v3, running`, `1.2.0 (commit bbbbbbbbbbbb), deployed ${at(2)}, v2`, `1.1.0 (commit aaaaaaaaaaaa), deployed ${at(1)}, v1`, ""].join("\n"),
        npx: [],
      });
      for (const name of ["1.1.0", COMMITS[0]!.slice(0, 7), "v1"]) expect(go([name]).calls("npx")).toEqual([back("v1", COMMITS[0]!)]);
      const same = go(["1.3.0"]);
      expect({ status: same.status, npx: same.calls("npx") }).toEqual({ status: 0, npx: [] });
      expect(same.stdout).toContain("is what runs already");
    });

    test("changes nothing when there is none, when Cloudflare refuses, and on a wrong argument", () => {
      const cases: [Run, number, string][] = [
        [trips("v1", [release(1)])([]), 1, "no other release was found, so nothing was changed"],
        [trips("v3")(["9.9.9"]), 1, "9.9.9 is not among the releases Cloudflare lists"],
        [trips("v3")(["1.1.0"], { STUB_API_FAIL: "GET" }), 1, "Cloudflare refused: no such thing"],
        [trips("v3")(["1.1.0"], { STUB_MISSING: TRIPS_TOKEN }), 1, `the deploy token ${TRIPS_TOKEN} is empty or is not in its store`],
        [trips("v3")(["--what"]), 2, "usage: "],
        [trips("v3")(["1.1.0", "more"]), 2, "usage: "],
      ];
      for (const [r, status, said] of cases) {
        expect({ status: r.status, npx: r.calls("npx") }).toEqual({ status, npx: [] });
        expect(r.stderr).toContain(said);
      }
    });

    test("says so when wrangler refuses, and when the older release does not answer", () => {
      const refused = trips("v3")(["1.2.0"], { STUB_NPX_FAIL: "rollback" });
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain("wrangler did not go back. What ran before still runs.");
      const unwell = trips("v3")(["1.2.0"], { STUB_CURL_FAIL: "1" });
      expect(unwell.status).toBe(1);
      expect(unwell.stderr).toContain("THE ROLLBACK FAILED: 1.2.0 (commit bbbbbbbbbbbb) is deployed again and https://trips.example.com/health does not answer 2xx. If a migration changed a table");
    });
  });

  describe("a Pages project", () => {
    const deployment = (n: number, status = "success"): object => ({ id: `p${n}`, created_on: at(n), latest_stage: { name: "deploy", status }, deployment_trigger: { metadata: { commit_hash: COMMITS[n - 1], commit_message: `v1.${n}.0` } } });

    test("goes back through Cloudflare's API, past a deployment that failed", () => {
      const dir = stage("waypost", [TRIPS_TOKEN]);
      const env = answer(dir, { canonical_deployment: deployment(4) }, [deployment(4), deployment(3, "failure"), deployment(2), deployment(1)]);
      const asked = run(dir, `${DOCS}/rollback.sh`, ["production"], env);
      expect({ status: asked.status, post: asked.calls("curl").some((c) => c.startsWith("POST ")) }).toEqual({ status: 2, post: false });
      const r = run(dir, `${DOCS}/rollback.sh`, ["production", "v1.2.0"], env);
      expect({ status: r.status, stderr: r.stderr, npx: r.calls("npx") }).toEqual({ status: 0, stderr: "", npx: [] });
      expect(r.calls("curl").at(-1)).toMatch(/^POST [0-9a-f]{32}\/pages\/projects\/[a-z-]+\/deployments\/p2\/rollback$/);
      expect(r.stdout).toContain("rolled back: v1.2.0 (commit bbbbbbbbbbbb) is deployed again.");
      const refused = run(dir, `${DOCS}/rollback.sh`, ["production", "v1.2.0"], { ...env, STUB_API_FAIL: "POST" });
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain("Cloudflare did not go back. What ran before still runs.");
    });

    test("lists and goes back to a deployment uploaded with no commit", () => {
      const dir = stage("waypost", [TRIPS_TOKEN]);
      const bare = (n: number): object => ({ id: `p${n}`, created_on: at(n), latest_stage: { name: "deploy", status: "success" }, deployment_trigger: { metadata: { commit_hash: "", commit_message: " \n" } } });
      const env = answer(dir, { canonical_deployment: bare(3) }, [bare(3), bare(2), deployment(1)]);
      const listed = run(dir, `${DOCS}/rollback.sh`, ["production", "--list"], env);
      expect(listed.stdout).toBe([`deployment p3, deployed ${at(3)}, p3, running`, `deployment p2, deployed ${at(2)}, p2`, `v1.1.0 (commit aaaaaaaaaaaa), deployed ${at(1)}, p1`, ""].join("\n"));
      const r = run(dir, `${DOCS}/rollback.sh`, ["production", "p2"], env);
      expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: "" });
      expect(r.calls("curl").at(-1)).toMatch(/\/deployments\/p2\/rollback$/);
    });
  });

  test("reads the token from the environment when no reader is set", async () => {
    const settings = JSON.parse(settingsOf("waypost")) as { secrets: { stores: Record<string, { reader?: string }> } };
    for (const store of Object.values(settings.secrets.stores)) delete store.reader;
    const dir = stage("waypost", [], cloudflareTree(await load("waypost", yamlOf("waypost")), await settingsFrom(JSON.stringify(settings)), "ab".repeat(32)));
    const env = answer(dir, { deployments: [] }, { items: [] });
    const none = run(dir, `${TRIPS}/rollback.sh`, ["production", "--list"], env);
    expect({ status: none.status, stderr: none.stderr }).toEqual({ status: 1, stderr: `rollback: the deploy token ${TRIPS_TOKEN} is not set in the environment\n` });
    const r = run(dir, `${TRIPS}/rollback.sh`, ["production", "--list"], { ...env, [TRIPS_TOKEN]: "the-token" });
    expect({ status: r.status, stdout: r.stdout }).toEqual({ status: 0, stdout: "trips: Cloudflare lists no release that deploy.sh made\n" });
    expect(r.apiStdin()).toBe("Authorization: Bearer the-token".repeat(2));
  });
});
