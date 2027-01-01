// `"loadKeys": true` on Cloudflare, which holds the keys itself and starts no command before a
// Worker: deploy.sh checks that each key the app needs is there before it deploys. The scripts run
// for real in a git checkout, with a stand-in for `npx wrangler` that keeps the names it was given.
// Nothing here calls Cloudflare, and no key is real.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders, type MetaRoot } from "@metaobjectsdev/metadata";
import { provider as configProvider } from "@metaobjectsdev/pack-config";
import { provider as deliveryProvider } from "@metaobjectsdev/pack-delivery";
import { cloudflareTree, provider as cloudflareProvider } from "../src/index.js";
import { settingsFrom, settingsOf, yamlOf } from "./estates.js";

const API = "waypost::Trips.api";
const HELP = "waypost::Help.site";
const TRIPS_DIR = "deploy/cloudflare/trips-api";
const HELP_DIR = "deploy/cloudflare/help-site";
const VALUE = `p'a"ss $word\\1`;
const TOKEN = "WAYPOST_DEPLOY_TOKEN";

interface Estate {
  secrets: { stores: Record<string, Readonly<Record<string, string>>> };
  environments: Record<string, { apps: Record<string, Record<string, unknown>>; variables: Record<string, Record<string, unknown>> }>;
}

/** The api reads a group of settings: one key it needs, and one it runs without. */
const KEYED = yamlOf("waypost")
  .replace("              name: api\n              runsAs: api\n              public: true\n", (found) => `${found}              settings: [Horn]\n`)
  .replace("    - system.software:\n        name: Trips\n", (found) => `    - object.settings:
        name: Horn
        children:
          - field.string: { name: tone, required: true, secret: true }
          - field.string: { name: echo, secret: true }

${found}`);

async function model(): Promise<MetaRoot> {
  const registry = composeRegistry([...coreProviders, configProvider, deliveryProvider, cloudflareProvider]);
  const res = await new MetaDataLoader({ registry, strict: true }).load([new InMemoryStringSource(KEYED, { id: "meta.waypost.yaml", format: "yaml" })]);
  expect(res.errors).toEqual([]);
  return res.root;
}

async function tree({ loadKeys = true, reader, change = () => {} }: { loadKeys?: boolean; reader?: string; change?: (s: Estate) => void } = {}): Promise<Map<string, string>> {
  const s = JSON.parse(settingsOf("waypost")) as Estate;
  for (const [name, { reader: _, ...store }] of Object.entries(s.secrets.stores)) s.secrets.stores[name] = { ...store, ...(reader === undefined ? {} : { reader }) };
  const { apps, variables } = s.environments["Production"]!;
  variables[API] = { ...variables[API], HORN_TONE: { key: "HORN_TONE" }, HORN_ECHO: { key: "HORN_ECHO" } };
  if (loadKeys) for (const app of [API, HELP]) apps[app]!["loadKeys"] = true;
  change(s);
  return new Map(cloudflareTree(await model(), await settingsFrom(JSON.stringify(s)), "ab".repeat(32)).map((f) => [f.path, f.content]));
}

const staged: string[] = [];
afterAll(() => {
  for (const dir of staged) rmSync(dir, { recursive: true, force: true });
});
const scratch = (): string => {
  const dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-cloudflare-keys-"));
  staged.push(dir);
  return dir;
};

/** Wrangler, whose secrets are the lines of `$HELD`: `secret put` adds one, and a list prints them as wrangler does. */
const NPX = `#!/usr/bin/env bash
echo "npx $*" >> "$LOG"
case "$*" in
  *" secret put "*)
    printf '%s=%s\\n' "$(sed 's/.* secret put \\([A-Z_a-z0-9]*\\).*/\\1/' <<<"$*")" "$(cat)" >> "$PIPED"
    sed 's/.* secret put \\([A-Z_a-z0-9]*\\).*/\\1/' <<<"$*" >> "$HELD" ;;
  *" secret list"*)
    [ -z "\${LIST_FAILS:-}" ] || { echo "wrangler: refused" >&2; exit 1; }
    case "$*" in
      *" pages "*) echo "The environment has access to the following secrets:"; sed 's/.*/  - &: Value Encrypted/' "$HELD" ;;
      *) jq -R '{name: ., type: "secret_text"}' "$HELD" | jq -s . ;;
    esac ;;
esac
`;

function stage(files: Map<string, string>): string {
  const dir = scratch();
  for (const [path, content] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const git = (...args: string[]): void => void spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args]);
  git("init", "-q");
  writeFileSync(join(dir, ".git/info/exclude"), "/bin/\n/out/\n");
  git("add", "-A");
  git("commit", "-qm", "the release");
  git("tag", "v1.2.3");
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "out"));
  for (const [tool, text] of Object.entries({ npx: NPX, npm: "#!/bin/sh\n", curl: "#!/bin/sh\n", sleep: "#!/bin/sh\n" })) writeFileSync(join(dir, "bin", tool), text, { mode: 0o755 });
  return dir;
}

/** Runs a script; `held` is what Cloudflare has before. */
function run(dir: string, script: string, args: readonly string[], env: Readonly<Record<string, string>> = {}, held: readonly string[] = []) {
  const at = (f: string): string => join(dir, "out", f);
  for (const f of ["log", "piped"]) rmSync(at(f), { force: true });
  writeFileSync(at("held"), held.map((h) => `${h}\n`).join(""));
  const r = spawnSync("bash", [join(dir, script), ...args], { encoding: "utf8", input: "", env: { PATH: `${join(dir, "bin")}:${process.env["PATH"]}`, HOME: dir, LOG: at("log"), PIPED: at("piped"), HELD: at("held"), ...env } });
  const read = (f: string): string => (existsSync(at(f)) ? readFileSync(at(f), "utf8") : "");
  const calls = read("log");
  return { status: r.status, output: r.stdout + r.stderr, calls, piped: read("piped"), deployed: / (pages )?deploy /.test(calls) };
}

const KEYS = { [TOKEN]: "a-token", MAIL_API_KEY: VALUE, TRIPS_SESSION_SECRET: VALUE, HORN_TONE: VALUE };
const infisical = stage(await tree());

test("deploy.sh copies the keys, sees them on the Worker, then deploys; one the app runs without may be missing", () => {
  const r = run(infisical, `${TRIPS_DIR}/deploy.sh`, ["production"], KEYS);
  expect({ status: r.status, deployed: r.deployed }).toEqual({ status: 0, deployed: true });
  expect(r.output).toContain("skipped HORN_ECHO");
  expect(r.piped).toBe([`HORN_TONE=${VALUE}`, `MAIL_API_CREDENTIAL=${VALUE}`, `SESSION_SECRET=${VALUE}`].map((l) => `${l}\n`).join(""));
  expect(r.calls.indexOf(" secret list ")).toBeLessThan(r.calls.indexOf(" deploy "));
  expect(r.output + r.calls).not.toContain(VALUE);
});

test("deploy.sh deploys nothing when a key is not on the Worker, and names each that is missing", () => {
  const r = run(infisical, `${TRIPS_DIR}/deploy.sh`, ["production", "--no-secrets"], { [TOKEN]: "a-token" }, ["MAIL_API_CREDENTIAL"]);
  expect(r.deployed).toBe(false);
  expect(r.output).toContain("(HORN_TONE)");
  expect(r.status).not.toBe(0);
  expect(r.output).toContain("Horn.tone");
  expect(r.output).toContain("(SESSION_SECRET)");
  expect(r.output).not.toMatch(/HORN_ECHO|\(MAIL_API_CREDENTIAL\)/);
});

test("deploy.sh deploys nothing when Cloudflare does not say which keys it has", () => {
  const r = run(infisical, `${TRIPS_DIR}/deploy.sh`, ["production", "--no-secrets"], { [TOKEN]: "a-token", LIST_FAILS: "1" });
  expect(r.deployed).toBe(false);
  expect(r.status).not.toBe(0);
  expect(r.output).toContain("cannot list the secrets");
});

test("a Pages site is checked the same way", () => {
  const args = ["production", "--no-secrets"];
  const without = run(infisical, `${HELP_DIR}/deploy.sh`, args, { [TOKEN]: "a-token" });
  expect(without.deployed).toBe(false);
  expect(without.output).toContain("(SEARCH_API_KEY)");
  expect(run(infisical, `${HELP_DIR}/deploy.sh`, args, { [TOKEN]: "a-token" }, ["SEARCH_API_KEY"])).toMatchObject({ status: 0, deployed: true });
});

test("an empty key stops the copy: it would be there and hold nothing", () => {
  const r = run(infisical, `${TRIPS_DIR}/deploy.sh`, ["production"], { ...KEYS, HORN_TONE: "" });
  expect(r.deployed).toBe(false);
  expect(r.output).toContain("HORN_TONE");
});

test("without the setting, or with it off, the tree is the same and deploy.sh asks nothing", async () => {
  const never = await tree({ loadKeys: false });
  const off = await tree({ loadKeys: false, change: (s) => void (s.environments["Production"]!.apps[API]!["loadKeys"] = false) });
  expect([...off]).toEqual([...never]);
  expect(never.get(`${TRIPS_DIR}/deploy.sh`)).not.toContain("secret list");
});

test("the token and the keys come from private files just as well, and a file others can read is refused", async () => {
  const at = scratch();
  const [tokens, keys] = [join(at, "token.env"), join(at, "keys.env")];
  const dir = stage(
    await tree({
      change: (s) => {
        s.secrets.stores["deploy"] = { product: "env-file", path: tokens, reader: "file" };
        s.secrets.stores["production"] = { product: "env-file", path: keys, reader: "file" };
      },
    }),
  );
  const { [TOKEN]: token, ...rest } = KEYS;
  writeFileSync(tokens, `${TOKEN}=${token}\n`, { mode: 0o600 });
  writeFileSync(keys, `${Object.entries(rest).map(([k, v]) => `${k}=${v}`).join("\n")}\nSOMEONE_ELSES=not-ours\n`, { mode: 0o600 });
  const r = run(dir, `${TRIPS_DIR}/deploy.sh`, ["production"]);
  expect({ status: r.status, output: r.output }).toMatchObject({ status: 0 });
  expect(r.piped).toBe(run(infisical, `${TRIPS_DIR}/deploy.sh`, ["production"], KEYS).piped);
  expect(r.output + r.calls + r.piped).not.toMatch(/SOMEONE_ELSES|not-ours|a-token/);
  expect(r.output + r.calls).not.toContain(VALUE);
  // A practice run says what the real run does with the file as it is.
  const dry = (): ReturnType<typeof run> => run(dir, `${TRIPS_DIR}/sync-secrets.sh`, ["production", "--dry-run"]);
  const lacks = dry();
  expect({ status: lacks.status, calls: lacks.calls }).toEqual({ status: 0, calls: "" });
  expect(lacks.output).toContain("skipped HORN_ECHO");
  expect(lacks.output).toContain("would copy HORN_TONE");
  writeFileSync(keys, `${Object.entries(rest).map(([k, v]) => `${k}=${v}`).join("\n")}\nHORN_ECHO=${VALUE}\n`, { mode: 0o600 });
  expect(dry().output).toContain("would copy HORN_ECHO");
  writeFileSync(keys, "HORN_ECHO=x\n", { mode: 0o600 });
  expect(dry().output).toContain("would stop at HORN_TONE");
  rmSync(keys);
  const none = dry();
  expect(none.status).toBe(run(dir, `${TRIPS_DIR}/sync-secrets.sh`, ["production"]).status!);
  expect(none.output).toContain(keys);
  expect(none.output).not.toContain("would copy");
  writeFileSync(keys, `${Object.entries(rest).map(([k, v]) => `${k}=${v}`).join("\n")}\n`, { mode: 0o600 });
  for (const [script, file] of [["deploy.sh", keys], ["wrangler.sh", tokens]] as const) {
    chmodSync(file, 0o644);
    const open = run(dir, `${TRIPS_DIR}/${script}`, script === "deploy.sh" ? ["production"] : ["production", "whoami"]);
    expect({ stopped: open.status !== 0, calls: open.calls }).toEqual({ stopped: true, calls: "" });
    expect(open.output).toContain(file);
    chmodSync(file, 0o600);
  }
  const said = spawnSync("grep", ["-rl", "--include=*.md", "-e", keys, dir], { encoding: "utf8" }).stdout;
  expect(said).not.toBe("");
  shellcheck(dir);
}, 60_000);

test("without the setting, a practice run copies an empty key from a private file as the real run does", async () => {
  const keys = join(scratch(), "keys.env");
  const dir = stage(await tree({ loadKeys: false, change: (s) => void (s.secrets.stores["production"] = { product: "env-file", path: keys, reader: "file" }) }));
  writeFileSync(keys, `${Object.keys(KEYS).filter((k) => k !== TOKEN && k !== "HORN_TONE").map((k) => `${k}=x`).join("\n")}\nHORN_ECHO=x\nHORN_TONE=\n`, { mode: 0o600 });
  const dry = run(dir, `${TRIPS_DIR}/sync-secrets.sh`, ["production", "--dry-run"]);
  expect(dry.output).toContain("would copy HORN_TONE");
  expect(dry.output).not.toContain("would stop at");
});

test("with keys-axi every key has to be in the store", async () => {
  expect((await tree({ reader: "keys-axi" })).get(`${TRIPS_DIR}/sync-secrets.sh`)).not.toContain("copy_if_set");
});

function shellcheck(dir: string): void {
  if (Bun.which("shellcheck") === null) return;
  const scripts = spawnSync("find", [join(dir, "deploy"), "-name", "*.sh"], { encoding: "utf8" }).stdout.trim().split("\n");
  expect(spawnSync("shellcheck", ["--shell=bash", "--severity=style", ...scripts], { encoding: "utf8" }).stdout).toBe("");
}
test("ShellCheck finds nothing", () => shellcheck(infisical), 60_000);
