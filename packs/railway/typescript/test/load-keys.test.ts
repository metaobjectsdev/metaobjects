// `"loadKeys": true` on Railway, which holds the keys itself: the start command checks that each key
// is there, and asks no store. The start command of the generated file is run for real, and so are
// the scripts that put keys there, against stand-ins for `railway` and `npm`. No key here is real.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders, type MetaRoot } from "@metaobjectsdev/metadata";
import { provider as configProvider } from "@metaobjectsdev/pack-config";
import { provider as deliveryProvider } from "@metaobjectsdev/pack-delivery";
import { provider as railwayProvider, railwayTree } from "../src/index.js";
import { SETTINGS, YAML, settingsFrom } from "./switchyard.js";

const CONSOLE = "switchyard::Signals.console";
const LAMPS = "switchyard::Signals.lamps";
const SIGNALS = "deploy/railway/signals";
const VALUE = `p'a"ss $word\\1`;

interface Store {
  readonly product: string;
  readonly path?: string;
  readonly project?: string;
  readonly env?: string;
  readonly reader?: string;
}
interface Estate {
  secrets: { stores: Record<string, Store> };
  environments: Record<string, { apps: Record<string, Record<string, unknown>>; variables: Record<string, Record<string, unknown>> }>;
}

/** The console reads a group of settings: one key it needs, and one it starts without. */
const KEYED = YAML.replace("              name: console\n              runsAs: console\n              public: true\n", (found) => `${found}              settings: [Horn]\n`).replace(
  "    - system.software:\n        name: Signals\n",
  (found) => `    - object.settings:
        name: Horn
        children:
          - field.string: { name: tone, required: true, secret: true }
          - field.string: { name: echo, secret: true }

${found}`,
);

async function model(yaml: string): Promise<MetaRoot> {
  const registry = composeRegistry([...coreProviders, configProvider, deliveryProvider, railwayProvider]);
  const res = await new MetaDataLoader({ registry, strict: true }).load([new InMemoryStringSource(yaml, { id: "meta.switchyard.yaml", format: "yaml" })]);
  expect(res.errors).toEqual([]);
  return res.root;
}

async function tree(change: (s: Estate) => void = () => {}, { loadKeys = true, reader }: { loadKeys?: boolean; reader?: string } = {}): Promise<Map<string, string>> {
  const s = JSON.parse(SETTINGS) as Estate;
  for (const [name, { reader: _, ...store }] of Object.entries(s.secrets.stores)) s.secrets.stores[name] = { ...store, ...(reader === undefined ? {} : { reader }) };
  for (const env of Object.values(s.environments)) {
    if (loadKeys) env.apps[CONSOLE]!["loadKeys"] = true;
    env.variables[CONSOLE] = { ...env.variables[CONSOLE], HORN_TONE: { key: "HORN_TONE" }, HORN_ECHO: { key: "HORN_ECHO" } };
  }
  change(s);
  return new Map(railwayTree(await model(KEYED), await settingsFrom(JSON.stringify(s)), "ab".repeat(32)).map((f) => [f.path, f.content]));
}

/** The start commands in the generated Railway file. */
const starts = (files: Map<string, string>): string[] =>
  [...files.get(`${SIGNALS}/.railway/railway.ts`)!.matchAll(/startCommand: (".*"),?$/gm)].map((m) => JSON.parse(m[1]!) as string);

/** What the console cannot start without: its settings, and the logins of what it uses. */
const NEEDED = Object.fromEntries(["SESSION_SECRET", "HORN_TONE", "CACHE_PASSWORD", "DB_PASSWORD", "TIMES_API_CREDENTIAL", "YARD_API_CREDENTIAL"].map((k) => [k, VALUE]));
const infisical = await tree();

const dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-railway-keys-"));
const FILE = join(dir, "outside", "keys.env");
/** The adopted keys are in a private file on the computer that deploys. */
const local = await tree((s) => {
  s.secrets.stores["production"] = { product: "env-file", path: FILE, reader: "file" };
});
beforeAll(() => {
  mkdirSync(join(dir, "bin"));
  mkdirSync(dirname(FILE));
  const log = (name: string): string => `#!/usr/bin/env bash\nprintf '${name} %s\\n' "$*" >> "$LOG"\n`;
  writeFileSync(join(dir, "bin/railway"), `${log("railway")}case "$1 $2" in "variable set") printf '%s=%s\\n' "$3" "$(cat)" >> "$PIPED" ;; esac\n`, { mode: 0o755 });
  writeFileSync(join(dir, "bin/npm"), log("npm"), { mode: 0o755 });
  for (const [name, files] of [["infisical", infisical], ["local", local]] as const) {
    for (const [path, content] of files) {
      mkdirSync(dirname(join(dir, name, path)), { recursive: true });
      writeFileSync(join(dir, name, path), content);
    }
  }
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(of: "infisical" | "local", script: string, args: readonly string[], env: Readonly<Record<string, string>> = {}) {
  const [log, piped] = [join(dir, "log"), join(dir, "piped")];
  for (const f of [log, piped]) rmSync(f, { force: true });
  const r = spawnSync("bash", [join(dir, of, SIGNALS, script), ...args], { encoding: "utf8", input: "", env: { PATH: `${join(dir, "bin")}:${process.env["PATH"]}`, HOME: dir, LOG: log, PIPED: piped, ...env } });
  const read = (f: string): string => (existsSync(f) ? readFileSync(f, "utf8") : "");
  return { status: r.status, output: r.stdout + r.stderr, calls: read(log), piped: read(piped) };
}
/** The keys as the store names them. */
const KEYS: Readonly<Record<string, string>> = Object.fromEntries(
  ["CONSOLE_SESSION_SECRET", "TIMETABLE_API_KEY", "HORN_TONE", "SIGNALS_CONSOLE_DB_PASSWORD", "SIGNALS_CONSOLE_YARD_API_CREDENTIAL", "SIGNALS_YARD_DB_PASSWORD", "SIGNALS_YARD_MOVES_PASSWORD"].map((k) => [k, VALUE]),
);
const keyFile = (keys: Readonly<Record<string, string>>, mode = 0o600): void => {
  writeFileSync(FILE, Object.entries(keys).map(([k, v]) => `${k}=${v}\n`).join(""));
  chmodSync(FILE, mode);
};

test("the start command stops for each key that is not there, by its setting, and says no value", () => {
  const start = starts(infisical).filter((c) => c.includes("dist/server.js"));
  expect(start.length).toBeGreaterThan(0);
  const command = start[0]!.replace(/node dist\/server\.js/, "echo started");
  const at = (env: Readonly<Record<string, string>>) => {
    const r = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "", ...env } });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  expect(at(NEEDED)).toMatchObject({ status: 0, out: expect.stringContaining("started"), err: "" });
  for (const name of Object.keys(NEEDED)) {
    const r = at({ ...NEEDED, [name]: "" });
    expect(r.status).not.toBe(0);
    expect(r.out).toBe("");
    expect(r.err).toContain(`(${name})`);
    expect(r.err).not.toContain(VALUE);
  }
  expect(at({ ...NEEDED, HORN_TONE: "" }).err).toContain("Horn.tone");
});

test("Railway asks no key store, and an app that does not ask for the check starts as it did", () => {
  const all = starts(infisical).join("\n");
  expect(all).not.toMatch(/curl|infisical|KEYS_/i);
  expect([...infisical.keys()].filter((p) => p.endsWith("load-keys.sh"))).toEqual([]);
  expect(starts(infisical)).toContain("java -jar yard/build/yard.jar");
});

test("without the setting, or with it off, the tree is the same", async () => {
  const off = await tree((s) => void (s.environments["Production"]!.apps[CONSOLE]!["loadKeys"] = false), { loadKeys: false });
  expect([...off]).toEqual([...(await tree(undefined, { loadKeys: false }))]);
});

test("an app that starts the image's own command cannot check, and says so", async () => {
  await expect(tree((s) => void (s.environments["Production"]!.apps[LAMPS]!["loadKeys"] = true))).rejects.toThrow(/loadKeys.*lamps.*@command/s);
});

test("sync-secrets.sh leaves out a key the app starts without, and stops at one it needs", () => {
  const r = run("infisical", "sync-secrets.sh", ["production"], KEYS);
  expect({ status: r.status, skipped: r.output.includes("skipped HORN_ECHO") }).toEqual({ status: 0, skipped: true });
  expect(r.piped).not.toContain("HORN_ECHO");
  expect(run("infisical", "sync-secrets.sh", ["production"], { ...KEYS, HORN_ECHO: VALUE }).piped).toContain(`HORN_ECHO=${VALUE}`);
  const missing = run("infisical", "sync-secrets.sh", ["production"], { ...KEYS, HORN_TONE: "" });
  expect(missing.status).not.toBe(0);
  expect(missing.output).toContain("HORN_TONE");
});

test("sync-secrets.sh takes the same keys from a private file, and passes on only the app's", () => {
  keyFile({ ...KEYS, SOMEONE_ELSES: "not-ours" });
  const r = run("local", "sync-secrets.sh", ["production"]);
  expect({ status: r.status, output: r.output }).toMatchObject({ status: 0 });
  expect(r.piped).toBe(run("infisical", "sync-secrets.sh", ["production"], KEYS).piped);
  expect(r.piped).toContain(VALUE);
  expect(r.output + r.calls).not.toContain(VALUE);
  expect(r.piped + r.output + r.calls).not.toMatch(/SOMEONE_ELSES|not-ours/);
});

test("a practice run says what the real run does with the private file as it is", () => {
  const dry = (): ReturnType<typeof run> => run("local", "sync-secrets.sh", ["production", "--dry-run"]);
  keyFile(KEYS);
  const without = dry();
  expect({ status: without.status, piped: without.piped }).toEqual({ status: 0, piped: "" });
  expect(without.output).toContain("skipped HORN_ECHO");
  expect(without.output).not.toContain("would copy HORN_ECHO");
  expect(without.output).toContain("would copy HORN_TONE");
  keyFile({ ...KEYS, HORN_ECHO: VALUE });
  expect(dry().output).toContain("would copy HORN_ECHO");
  expect(dry().output).not.toContain(VALUE);
  keyFile({ ...KEYS, HORN_TONE: "" });
  expect(dry().output).toContain("would stop at HORN_TONE");
  rmSync(FILE, { force: true });
  const none = dry();
  expect(none.status).toBe(run("local", "sync-secrets.sh", ["production"]).status!);
  expect(none.output).toContain(FILE);
  expect(none.output).not.toContain("would copy");
});

test("a run that uses no key value needs no private file", () => {
  rmSync(FILE, { force: true });
  expect(run("local", "provision.sh", ["production"])).toMatchObject({ status: 0 });
  const passwords = run("local", "provision.sh", ["production", "--passwords"]);
  expect(passwords.status).not.toBe(0);
  expect(passwords.output).toContain(FILE);
});

test("sync-secrets.sh refuses a file others can read, and names a key the file lacks", () => {
  keyFile(KEYS, 0o644);
  const open = run("local", "sync-secrets.sh", ["production"]);
  expect({ status: open.status === 0, piped: open.piped }).toEqual({ status: false, piped: "" });
  expect(open.output).toContain(FILE);
  keyFile(Object.fromEntries(Object.entries(KEYS).filter(([k]) => k !== "HORN_TONE")));
  const lacks = run("local", "sync-secrets.sh", ["production"]);
  expect(lacks.status).not.toBe(0);
  expect(lacks.output).toContain("HORN_TONE");
  expect(open.output + lacks.output).not.toContain(VALUE);
});

test("missing required keys stop before the first copy with all missing names, and missing optional keys are skipped without loadKeys or with keys-axi", async () => {
  // Both without loadKeys (default) and with keys-axi: optional keys are skipped by name,
  // and missing required keys stop before the first railway variable set, listing every missing name.
  const noLoadEnv = await tree(undefined, { loadKeys: false });
  const noLoadAxi = await tree(undefined, { loadKeys: false, reader: "keys-axi" });
  const loadAxi = await tree(undefined, { loadKeys: true, reader: "keys-axi" });

  const scratch = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-railway-opt-"));
  try {
    mkdirSync(join(scratch, "bin"));
    const log = join(scratch, "log");
    const piped = join(scratch, "piped");
    writeFileSync(
      join(scratch, "bin/railway"),
      `#!/usr/bin/env bash\nprintf 'railway %s\\n' "$*" >> "$LOG"\ncase "$1 $2" in "variable set") printf '%s=%s\\n' "$3" "$(cat)" >> "$PIPED" ;; esac\n`,
      { mode: 0o755 },
    );
    writeFileSync(
      join(scratch, "bin/keys-axi"),
      `#!/usr/bin/env bash
printf 'keys-axi %s\\n' "$*" >> "$LOG"
if [ "$1" = ls ]; then printf '%s' "$VAULT"; exit 0; fi
name=""
while [ "$#" -gt 0 ] && [ "$1" != -- ]; do [ "$1" = --only ] && name=$2; shift; done
shift
export "$name=$SECRET"
exec "$@"
`,
      { mode: 0o755 },
    );
    for (const [label, files] of [["noLoadEnv", noLoadEnv], ["noLoadAxi", noLoadAxi], ["loadAxi", loadAxi]] as const) {
      for (const [path, content] of files) {
        mkdirSync(dirname(join(scratch, label, path)), { recursive: true });
        writeFileSync(join(scratch, label, path), content);
      }
    }
    const exec = (label: "noLoadEnv" | "noLoadAxi" | "loadAxi", env: Readonly<Record<string, string>>) => {
      for (const f of [log, piped]) rmSync(f, { force: true });
      const r = spawnSync("bash", [join(scratch, label, SIGNALS, "sync-secrets.sh"), "production"], {
        encoding: "utf8",
        input: "",
        env: { PATH: `${join(scratch, "bin")}:${process.env["PATH"]}`, HOME: scratch, LOG: log, PIPED: piped, SECRET: VALUE, ...env },
      });
      const read = (f: string): string => (existsSync(f) ? readFileSync(f, "utf8") : "");
      return { status: r.status, output: r.stdout + r.stderr, calls: read(log), piped: read(piped) };
    };

    // 1. Environment reader, WITHOUT loadKeys: missing optional HORN_ECHO is named and skipped; all required keys are copied.
    const envOptMissing = exec("noLoadEnv", KEYS);
    expect(envOptMissing.status).toBe(0);
    expect(envOptMissing.output).toContain("skipped HORN_ECHO");
    expect(envOptMissing.piped).not.toContain("HORN_ECHO");
    expect(envOptMissing.piped).toContain(`HORN_TONE=${VALUE}`);
    expect(envOptMissing.output).not.toContain(VALUE);

    // 2. Environment reader: two missing required keys stop BEFORE the first copy and name BOTH missing keys.
    const envTwoMissing = exec("noLoadEnv", { ...KEYS, HORN_TONE: "", TIMETABLE_API_KEY: "" });
    expect(envTwoMissing.status).toBe(1);
    expect(envTwoMissing.output).toContain("HORN_TONE");
    expect(envTwoMissing.output).toContain("TIMETABLE_API_KEY");
    expect(envTwoMissing.calls).not.toContain("variable set");
    expect(envTwoMissing.piped).toBe("");
    expect(envTwoMissing.output).not.toContain(VALUE);

    // 3. keys-axi reader (both with and without loadKeys): missing optional HORN_ECHO is named and skipped; present HORN_ECHO is copied.
    const vaultRequiredOnly = JSON.stringify({ secrets: Object.keys(KEYS).map((name) => ({ name })) });
    const vaultWithOpt = JSON.stringify({ secrets: [...Object.keys(KEYS), "HORN_ECHO"].map((name) => ({ name })) });
    for (const label of ["noLoadAxi", "loadAxi"] as const) {
      expect(filesFor(label).get(`${SIGNALS}/sync-secrets.sh`)).toContain("copy_if_set");
      const optSkip = exec(label, { VAULT: vaultRequiredOnly });
      expect(optSkip.status).toBe(0);
      expect(optSkip.output).toContain("skipped HORN_ECHO");
      expect(optSkip.piped).not.toContain("HORN_ECHO");
      expect(optSkip.piped).toContain(`HORN_TONE=${VALUE}`);
      expect(optSkip.output).not.toContain(VALUE);

      const optPresent = exec(label, { VAULT: vaultWithOpt });
      expect(optPresent.status).toBe(0);
      expect(optPresent.piped).toContain(`HORN_ECHO=${VALUE}`);

      // Two missing required keys stop BEFORE the first copy and name BOTH missing keys.
      const vaultMissingTwo = JSON.stringify({
        secrets: Object.keys(KEYS).filter((k) => k !== "HORN_TONE" && k !== "TIMETABLE_API_KEY").map((name) => ({ name })),
      });
      const axiTwoMissing = exec(label, { VAULT: vaultMissingTwo });
      expect(axiTwoMissing.status).toBe(1);
      expect(axiTwoMissing.output).toContain("HORN_TONE");
      expect(axiTwoMissing.output).toContain("TIMETABLE_API_KEY");
      expect(axiTwoMissing.calls).not.toContain("variable set");
      expect(axiTwoMissing.piped).toBe("");
      expect(axiTwoMissing.output).not.toContain(VALUE);
    }

    // ShellCheck on keys-axi sync-secrets.sh too.
    if (Bun.which("shellcheck") !== null) {
      const sc = spawnSync("shellcheck", ["--shell=bash", "--severity=style", join(scratch, "noLoadAxi", SIGNALS, "sync-secrets.sh")], { encoding: "utf8" });
      expect(sc.stdout).toBe("");
      expect(sc.status).toBe(0);
    }
    function filesFor(label: "noLoadAxi" | "loadAxi"): Map<string, string> {
      return label === "noLoadAxi" ? noLoadAxi : loadAxi;
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("the documents name the file, and ShellCheck finds nothing", () => {
  const said = [...local].filter(([p]) => p.endsWith(".md")).map(([, t]) => t).join("\n");
  expect(said).toContain(FILE);
  if (Bun.which("shellcheck") === null) return;
  for (const of of ["infisical", "local"]) {
    const scripts = spawnSync("find", [join(dir, of, "deploy"), "-name", "*.sh"], { encoding: "utf8" }).stdout.trim().split("\n");
    expect(spawnSync("shellcheck", ["--shell=bash", "--severity=style", ...scripts], { encoding: "utf8" }).stdout).toBe("");
  }
}, 60_000);
