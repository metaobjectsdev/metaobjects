/**
 * The start script, run for real against made-up stores: a small server that answers as Infisical
 * does, and a private file. No real store and no real key is ever used. The rules that hold for
 * every kind of store run once per kind, from one list.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkedCommand, execCommand, renderStartScript, type LoadKey, type SecretStore } from "../src/index.js";

const ROOT = mkdtempSync(join(process.env["DEV_SCRATCH"] ?? tmpdir(), "load-keys-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const LOGIN = { id: "made-up-id", secret: "made-up-login-secret" };
const PASS = "made-up.pass-token";

type Mode = "ok" | "refuse-login" | "refuse-read" | "broken" | "not-json" | "slow" | "hidden" | "no-place" | "no-project" | "short-missing";

/** What the made-up Infisical server was asked for, and how it behaves. */
const server = { mode: "ok" as Mode, keys: {} as Record<string, string>, asked: [] as string[], places: [] as string[], logins: 0 };
let http: ReturnType<typeof Bun.serve>;
beforeAll(() => {
  http = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/v1/auth/universal-auth/login") {
        server.logins++;
        const body = (await req.json()) as { clientId: string; clientSecret: string };
        if (server.mode === "refuse-login" || body.clientId !== LOGIN.id || body.clientSecret !== LOGIN.secret) return Response.json({ message: "Invalid credentials" }, { status: 401 });
        return Response.json({ accessToken: PASS, expiresIn: 60, tokenType: "Bearer" });
      }
      const key = decodeURIComponent(url.pathname.replace("/api/v3/secrets/raw/", ""));
      server.asked.push(key);
      server.places.push(`${url.searchParams.get("workspaceSlug") ?? url.searchParams.get("workspaceId")}/${url.searchParams.get("environment")}`);
      if (req.headers.get("authorization") !== `Bearer ${PASS}`) return Response.json({ message: "Token missing" }, { status: 401 });
      if (server.mode === "slow") await Bun.sleep(3000);
      if (server.mode === "refuse-read") return Response.json({ message: "You are not allowed" }, { status: 403 });
      if (server.mode === "broken") return new Response("upstream down", { status: 502 });
      if (server.mode === "not-json") return new Response("<html>hello</html>");
      if (server.mode === "no-place") return Response.json({ message: "Folder with path '/' in environment with slug 'x' not found" }, { status: 404 });
      if (server.mode === "no-project") return Response.json({ message: "Project with ID 'shop' not found" }, { status: 404 });
      const value = server.keys[key];
      if (value === undefined) return Response.json({ message: server.mode === "short-missing" ? "Secret not found." : `Secret with name '${key}' not found` }, { status: 404 });
      return Response.json({ secret: { id: "1", secretKey: key, secretValue: server.mode === "hidden" ? "<hidden-by-infisical>" : value, secretValueHidden: server.mode === "hidden", tags: [], metadata: { secretValue: "decoy" } }, imports: [{ secretValue: "decoy" }] });
    },
  });
});
afterAll(() => http.stop(true));

let made = 0;
const dir = (): string => {
  const d = join(ROOT, `run-${++made}`);
  mkdirSync(d);
  return d;
};

const key = (name: string, more: Partial<LoadKey> = {}): LoadKey => ({ name, what: `setting app.${name.toLowerCase()}`, key: name, store: "prod", required: true, ...more });

interface Outcome {
  readonly code: number | null;
  readonly out: string;
  readonly err: string;
}

/** Runs asynchronously: the made-up server lives in this process. */
function run(script: string, command: readonly string[], env: Record<string, string>, shell: readonly string[] = ["sh"], cwd = dir()): Promise<Outcome> {
  const file = join(cwd, "load-keys.sh");
  writeFileSync(file, script);
  return new Promise((done) => {
    const child = spawn(shell[0]!, [...shell.slice(1), file, ...command], { cwd, env: { PATH: process.env["PATH"]!, ...env } });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => done({ code, out, err }));
  });
}

/** One kind of store, filled with `keys`: its settings and what the host gives the script. */
interface Kind {
  readonly kind: string;
  fill(keys: Record<string, string>): { store: SecretStore; env: Record<string, string>; secrets: readonly string[] };
  /** Makes the store silent or refusing. */
  readonly broken: readonly { readonly how: string; make(): { store: SecretStore; env: Record<string, string> }; readonly says: RegExp }[];
}

const infisical = (more: Record<string, string> = {}): SecretStore => ({ name: "prod", product: "infisical", values: { project: "shop", env: "production", url: `http://127.0.0.1:${http.port}`, ...more } });
const login = { KEYS_PROD_CLIENT_ID: LOGIN.id, KEYS_PROD_CLIENT_SECRET: LOGIN.secret };
const inMode = (mode: Mode) => (): { store: SecretStore; env: Record<string, string> } => {
  Object.assign(server, { mode, keys: { STRIPE_KEY: "sk-made-up" }, asked: [], places: [], logins: 0 });
  return { store: infisical(), env: login };
};
const fileStore = (text: string, mode = 0o600): SecretStore => {
  const path = join(dir(), "keys.env");
  writeFileSync(path, text);
  chmodSync(path, mode);
  return { name: "prod", product: "env-file", values: { path } };
};

const KINDS: readonly Kind[] = [
  {
    kind: "infisical",
    fill(keys) {
      Object.assign(server, { mode: "ok", keys, asked: [], places: [], logins: 0 });
      return { store: infisical(), env: login, secrets: [LOGIN.id, LOGIN.secret, PASS] };
    },
    broken: [
      { how: "is not there", make: () => ({ store: infisical({ url: "http://127.0.0.1:1" }), env: login }), says: /cannot be reached/ },
      { how: "refuses the login", make: inMode("refuse-login"), says: /refused the login.*HTTP 401/ },
      { how: "refuses the key", make: inMode("refuse-read"), says: /refused to give/ },
      { how: "is broken", make: inMode("broken"), says: /HTTP 502/ },
      { how: "answers with something else", make: inMode("not-json"), says: /did not answer as Infisical does/ },
      { how: "hides the value", make: inMode("hidden"), says: /hides the value/ },
      { how: "has no such environment", make: inMode("no-place"), says: /no such project or environment/ },
      { how: "gets no login from the host", make: () => ({ ...inMode("ok")(), env: {} }), says: /KEYS_PROD_CLIENT_ID is not set/ },
    ],
  },
  {
    kind: "env-file",
    fill: (keys) => ({ store: fileStore(Object.entries(keys).map(([k, v]) => `${k}=${v}\n`).join("")), env: {}, secrets: [] }),
    broken: [
      { how: "is not there", make: () => ({ store: { name: "prod", product: "env-file", values: { path: join(ROOT, "nowhere.env") } }, env: {} }), says: /is not there or cannot be read/ },
      ...[0o640, 0o604, 0o620, 0o644].map((mode) => ({ how: `can be opened by others (${mode.toString(8)})`, make: () => ({ store: fileStore("STRIPE_KEY=sk-made-up\n", mode), env: {} }), says: /by others than its owner: run chmod 600/ })),
      { how: "is a directory", make: () => ({ store: { name: "prod", product: "env-file", values: { path: ROOT } }, env: {} }), says: /is not a file/ },
      { how: "has quotes that can be read two ways", make: () => ({ store: fileStore('STRIPE_KEY="sk-$made-up"\n'), env: {} }), says: /single quotes/ },
    ],
  },
];

const PRINT = ["sh", "-c", 'printf "%s|%s|%s" "$STRIPE_KEY" "${MAIL_KEY-unset}" "${LEVEL-unset}"'];

for (const { kind, fill, broken } of KINDS) {
  describe(`a start with a store of kind ${kind}`, () => {
    test("the app gets its own keys, a default for an optional one, and nothing for one with no default", async () => {
      const { store, env } = fill({ STRIPE_KEY: "sk-made-up", OTHER_APPS_KEY: "not-yours" });
      const script = renderStartScript({ app: "api", header: [], stores: [store], keys: [key("STRIPE_KEY"), key("MAIL_KEY", { required: false }), key("LEVEL", { required: false, default: "it's info" })] });
      expect(await run(script, PRINT, { ...env, MAIL_KEY: "from-elsewhere" })).toEqual({ code: 0, out: "sk-made-up|unset|it's info", err: "" });
      const all = await run(script, ["env"], env);
      expect(all.out).not.toContain("not-yours");
      expect(all.out).not.toMatch(/^(mo_|KEYS_)/m);
    });

    test("a required key that is missing or empty stops the start and is named, every one of them", async () => {
      const { store, env } = fill({ STRIPE_KEY: "", MAIL_KEY: "mail-made-up" });
      const script = renderStartScript({ app: "api", header: [], stores: [store], keys: [key("STRIPE_KEY"), key("MAIL_KEY"), key("LEVEL")] });
      const r = await run(script, ["echo", "started"], env);
      expect(r).toEqual({ code: 1, out: "", err: 'start: api cannot start: setting app.level (LEVEL) is not in store "prod", setting app.stripe_key (STRIPE_KEY) is not in store "prod"\n' });
    });

    for (const { how, make, says } of broken) {
      test(`a store that ${how} stops the start, also for an optional key, and prints no value`, async () => {
        for (const required of [true, false]) {
          const { store, env } = make();
          const script = renderStartScript({ app: "api", header: [], stores: [store], keys: [key("STRIPE_KEY", { required })] });
          const r = await run(script, ["echo", "started"], env);
          expect(r.code).toBe(1);
          expect(r.out).toBe("");
          expect(r.err).toMatch(says);
          expect(r.err).toContain("setting app.stripe_key (STRIPE_KEY)");
          expect(r.err).toStartWith("start: api cannot start: ");
          for (const v of ["made-up", PASS]) expect(r.err.replaceAll(ROOT, "")).not.toContain(v);
        }
      });
    }

    test("no value is in the output, in a shell trace or on a command line, and nothing is written", async () => {
      const { store, env, secrets } = fill({ STRIPE_KEY: "sk-made-up" });
      const script = renderStartScript({ app: "api", header: [], stores: [store], keys: [key("STRIPE_KEY")] });
      // Programs that record their own command line, in front of the real ones.
      const bin = dir();
      const log = join(bin, "log");
      for (const tool of ["curl", "awk", "ls", "cat", "id"]) {
        writeFileSync(join(bin, tool), `#!/bin/sh\nprintf '%s ' "$0" "$@" >> ${log}\nexec ${Bun.which(tool)} "$@"\n`);
        chmodSync(join(bin, tool), 0o755);
      }
      const cwd = dir();
      const home = dir();
      const r = await run(script, ["true"], { ...env, PATH: `${bin}:${process.env["PATH"]}`, HOME: home, TMPDIR: home }, ["sh", "-xv"], cwd);
      expect(r.code).toBe(0);
      const seen = r.out + r.err + (await Bun.file(log).text());
      expect(seen).toContain("awk");
      for (const v of ["sk-made-up", ...secrets]) expect(seen).not.toContain(v);
      expect(readdirSync(cwd)).toEqual(["load-keys.sh"]);
      expect(readdirSync(home)).toEqual([]);
    });

    test("the command is the process itself: it gets the signals, and its exit code comes back", async () => {
      const { store, env } = fill({ STRIPE_KEY: "sk-made-up" });
      const script = renderStartScript({ app: "api", header: [], stores: [store], keys: [key("STRIPE_KEY")] });
      expect((await run(script, ["sh", "-c", "exit 7"], env)).code).toBe(7);
      const file = join(dir(), "load-keys.sh");
      writeFileSync(file, script);
      const child = spawn("sh", [file, "python3", "-Iuc", "import os,signal,sys\nsignal.signal(signal.SIGTERM, lambda *_: sys.exit(42))\nsys.stdout.write('%d %d\\n' % (os.getpid(), len(os.environ['STRIPE_KEY'])))\nsignal.pause()"], { env: { PATH: process.env["PATH"]!, ...env } });
      const line = await new Promise<string>((done) => child.stdout.once("data", (d) => done(String(d))));
      expect(line).toBe(`${child.pid} 10\n`);
      child.kill("SIGTERM");
      expect(await new Promise((done) => child.once("close", done))).toBe(42);
    });

    test("it runs the same in every sh there is here", async () => {
      const { store, env } = fill({ STRIPE_KEY: "sk-made-up" });
      const script = renderStartScript({ app: "api", header: [], stores: [store], keys: [key("STRIPE_KEY"), key("MAIL_KEY", { required: false })] });
      const shells = [["dash"], ["bash"], ["bash", "--posix"], ["busybox", "sh"]].filter((s) => Bun.which(s[0]!) !== null);
      for (const shell of shells) expect(await run(script, PRINT, env, shell)).toEqual({ code: 0, out: "sk-made-up|unset|unset", err: "" });
      expect(shells.length).toBeGreaterThan(0);
    });

    test("a value with every awkward character arrives as it is", async () => {
      const awkward = `a'b"c$d\`e\\f %s é€😀 #x=y;&|*`;
      const { store, env } = fill({ STRIPE_KEY: awkward });
      const script = renderStartScript({ app: "api", header: [], stores: [store], keys: [key("STRIPE_KEY")] });
      expect(await run(script, ["printenv", "STRIPE_KEY"], env)).toEqual({ code: 0, out: `${awkward}\n`, err: "" });
    });
  });
}

describe("an Infisical store", () => {
  const start = (keys: readonly LoadKey[], stores: readonly SecretStore[]) => renderStartScript({ app: "api", header: [], stores, keys });

  test("is asked for the app's own names and no other, after one login", async () => {
    inMode("ok")();
    server.keys = { STRIPE_KEY: "a", "mail/key it's": "b", OTHER: "c" };
    const r = await run(start([key("STRIPE_KEY"), key("MAIL_KEY", { key: "mail/key it's" })], [infisical()]), PRINT, login);
    expect(r.out).toBe("a|b|unset");
    expect([...server.asked].sort()).toEqual(["STRIPE_KEY", "mail/key it's"]);
    expect(server.logins).toBe(1);
    expect(new Set(server.places)).toEqual(new Set(["shop/production"]));
  });

  test('an optional key starts when the store answers "Secret not found.", while a missing required key and a wrong project still refuse', async () => {
    inMode("short-missing")();
    server.keys = { STRIPE_KEY: "sk-made-up" };
    const optionalScript = start([key("STRIPE_KEY"), key("MAIL_KEY", { required: false }), key("LEVEL", { required: false, default: "it's info" })], [infisical()]);
    expect(await run(optionalScript, PRINT, { ...login, MAIL_KEY: "from-elsewhere" })).toEqual({ code: 0, out: "sk-made-up|unset|it's info", err: "" });

    const requiredScript = start([key("STRIPE_KEY"), key("MAIL_KEY")], [infisical()]);
    expect(await run(requiredScript, ["echo", "started"], login)).toEqual({
      code: 1,
      out: "",
      err: 'start: api cannot start: setting app.mail_key (MAIL_KEY) is not in store "prod"\n',
    });

    for (const mode of ["no-project", "no-place"] as const) {
      for (const required of [false, true]) {
        const { store, env } = inMode(mode)();
        const r = await run(start([key("STRIPE_KEY", { required })], [store]), ["echo", "started"], env);
        expect(r.code).toBe(1);
        expect(r.out).toBe("");
        expect(r.err).toContain("no such project or environment");
      }
    }
  });

  test("keeps line ends, also the last ones", async () => {
    inMode("ok")();
    server.keys = { STRIPE_KEY: "-----BEGIN\nline\r\n\tEND-----\n\n" };
    const r = await run(start([key("STRIPE_KEY")], [infisical()]), ["sh", "-c", 'printf "%s" "$STRIPE_KEY"'], login);
    expect(r.out).toBe("-----BEGIN\nline\r\n\tEND-----\n\n");
  });

  test("takes its login from files, and says which one cannot be read", async () => {
    inMode("ok")();
    const d = dir();
    writeFileSync(join(d, "id"), `${LOGIN.id}\n`);
    writeFileSync(join(d, "secret"), `${LOGIN.secret}\n`);
    const script = start([key("STRIPE_KEY")], [infisical()]);
    const files = { KEYS_PROD_CLIENT_ID_FILE: join(d, "id"), KEYS_PROD_CLIENT_SECRET_FILE: join(d, "secret") };
    const r = await run(script, ["env"], files);
    expect(r.out).toContain("STRIPE_KEY=sk-made-up");
    expect(r.out).not.toContain("KEYS_");
    expect((await run(script, ["true"], { ...files, KEYS_PROD_CLIENT_ID_FILE: "/nowhere" })).err).toContain("/nowhere, which KEYS_PROD_CLIENT_ID_FILE names, cannot be read");
  });

  test("two stores in one environment each get their own login and their own keys", async () => {
    inMode("ok")();
    server.keys = { STRIPE_KEY: "a", MAIL_KEY: "b" };
    const shared: SecretStore = { ...infisical({ project: "shared" }), name: "shared-prod" };
    const script = start([key("STRIPE_KEY"), key("MAIL_KEY", { store: "shared-prod" })], [infisical(), shared]);
    const r = await run(script, PRINT, { ...login, KEYS_SHARED_PROD_CLIENT_ID: LOGIN.id, KEYS_SHARED_PROD_CLIENT_SECRET: LOGIN.secret });
    expect(r.out).toBe("a|b|unset");
    expect([...server.places].sort()).toEqual(["shared/production", "shop/production"]);
    expect(server.logins).toBe(2);
    expect((await run(script, PRINT, login)).err).toContain("KEYS_SHARED_PROD_CLIENT_ID is not set");
  });

  test("a relay on the same machine is asked directly, whatever proxy is set", async () => {
    inMode("ok")();
    const r = await run(start([key("STRIPE_KEY")], [infisical()]), ["printenv", "STRIPE_KEY"], { ...login, http_proxy: "http://127.0.0.1:1", all_proxy: "http://127.0.0.1:1" });
    expect(r).toEqual({ code: 0, out: "sk-made-up\n", err: "" });
  });

  test("a store that is slow stops the start", async () => {
    const { store, env } = inMode("slow")();
    const script = start([key("STRIPE_KEY")], [store]).replace(/--max-time \d+/, "--max-time 1");
    const r = await run(script, ["echo", "started"], env);
    expect(r).toMatchObject({ code: 1, out: "" });
    expect(r.err).toContain("did not answer within");
  });

  test("an address that would send the login unprotected, or holds a login, is refused", () => {
    for (const url of ["http://keys.example.com", "ftp://127.0.0.1", "nonsense", "https://me:pw@keys.example.com", "https://keys.example.com?x=1"]) expect(() => start([key("STRIPE_KEY")], [infisical({ url })])).toThrow(/secrets.stores.prod.url/);
    for (const url of ["https://keys.example.com", "http://localhost:8080", "http://relay:8080", "http://host.docker.internal:8080", "http://[::1]:8080"]) expect(() => start([key("STRIPE_KEY")], [infisical({ url })])).not.toThrow();
  });
});

describe("a local file", () => {
  const start = (store: SecretStore) => renderStartScript({ app: "api", header: [], stores: [store], keys: [key("STRIPE_KEY")] });

  test("is read, never run: spaces, quotes, comments and export are understood", async () => {
    const cases: [string, string][] = [["STRIPE_KEY = plain ", "plain"], ["export STRIPE_KEY='sin$gle'", "sin$gle"], ['STRIPE_KEY="dou ble"', "dou ble"], ["# STRIPE_KEY=no\nSTRIPE_KEY=$(touch pwned)`id`", "$(touch pwned)`id`"], ["STRIPE_KEY=old\nSTRIPE_KEY=new", "new"], ["STRIPE_KEY=a#b\r", "a#b"]];
    for (const [text, value] of cases) expect((await run(start(fileStore(`${text}\n`)), ["printenv", "STRIPE_KEY"], {})).out).toBe(`${value}\n`);
  });

  test("handed over by systemd is read from there, and the file itself still has to be private", async () => {
    const d = dir();
    writeFileSync(join(d, "keys-prod"), "STRIPE_KEY=handed-over\n");
    chmodSync(join(d, "keys-prod"), 0o440);
    const at = { CREDENTIALS_DIRECTORY: d };
    expect((await run(start(fileStore("STRIPE_KEY=own\n")), ["printenv", "STRIPE_KEY"], at)).out).toBe("handed-over\n");
    expect((await run(start(fileStore("STRIPE_KEY=own\n", 0o644)), ["true"], at)).err).toContain("chmod 600");
  });

  test("at another place, as in a container, is read there and still has to be private", async () => {
    const own = { name: "prod", product: "env-file", values: { path: "/etc/shop/keys.env" } };
    const there = (mode: number) => ({ KEYS_PROD_FILE: fileStore("STRIPE_KEY=mounted\n", mode).values["path"]! });
    expect((await run(start(own), ["printenv", "STRIPE_KEY"], there(0o600))).out).toBe("mounted\n");
    expect((await run(start(own), ["true"], there(0o644))).err).toContain("chmod 600");
  });

  test("needs a place from the root of the machine", () => {
    expect(() => start({ name: "prod", product: "env-file", values: { path: ".env.local" } })).toThrow(/from the root/);
    expect(() => start({ name: "prod", product: "env-file", values: {} })).toThrow(/needs "path"/);
  });
});

describe("the start script", () => {
  test("names a program it needs and does not find, and says how to call it", async () => {
    const { store, env } = inMode("ok")();
    const script = renderStartScript({ app: "api", header: [], stores: [store], keys: [key("STRIPE_KEY")] });
    expect((await run(script, ["true"], { ...env, PATH: dir() }, ["/bin/sh"])).err).toContain("curl is not installed");
    expect(await run(script, [], env)).toMatchObject({ code: 2, err: "usage: sh load-keys.sh <command> [<argument>...]\n" });
  });

  test("is refused for a store it cannot ask, and for two stores opened with the same variables", () => {
    const sealed: SecretStore = { name: "prod", product: "railway-sealed-variables", values: {} };
    expect(() => renderStartScript({ app: "api", header: [], stores: [sealed], keys: [key("A")] })).toThrow(/cannot ask when it starts/);
    const twins = [{ ...infisical(), name: "a-b" }, { ...infisical(), name: "a_b" }];
    expect(() => renderStartScript({ app: "api", header: [], stores: twins, keys: [key("A", { store: "a-b" })] })).toThrow(/same variables/);
  });

  test("starts an app that is not TypeScript, which finds its settings where it always does", async () => {
    const { store, env } = inMode("ok")();
    const app = join(dir(), "app.py");
    writeFileSync(app, "import os\nassert os.environ['STRIPE_KEY'] == 'sk-' + 'made-up'\nprint('python app started')\n");
    const script = renderStartScript({ app: "worker", header: [], stores: [store], keys: [key("STRIPE_KEY")] });
    expect(await run(script, ["python3", "-I", app], env)).toEqual({ code: 0, out: "python app started\n", err: "" });
  });
});

describe("a start that asks no store, on a platform that holds the keys", () => {
  const command = checkedCommand("api", [key("STRIPE_KEY"), key("MAIL_KEY"), key("LEVEL", { required: false, default: "it's info" })], `printf '%s|%s' "$STRIPE_KEY" "$LEVEL"`);
  const start = (env: Record<string, string>) => {
    const r = spawnSync("sh", ["-c", command], { env: { PATH: process.env["PATH"]!, ...env }, encoding: "utf8" });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };

  test("starts when every required key is there", () => {
    expect(start({ STRIPE_KEY: "sk-made-up", MAIL_KEY: "m" })).toEqual({ code: 0, out: "sk-made-up|it's info", err: "" });
  });

  test("stops and names each one that is missing or empty, and no value", () => {
    expect(start({ STRIPE_KEY: "" })).toEqual({ code: 1, out: "", err: "start: api cannot start: not set here: setting app.mail_key (MAIL_KEY), setting app.stripe_key (STRIPE_KEY)\n" });
    expect(start({ MAIL_KEY: "m-made-up" }).err).not.toContain("m-made-up");
  });

  test("a plain command is become by the shell; one that needs a shell is left as it is", () => {
    expect(execCommand("bun run dist/index.js --port=3000")).toBe("exec bun run dist/index.js --port=3000");
    for (const c of ["a && b", "FOO=1 node x", "cd app", "node 'x y'", "node $X"]) expect(execCommand(c)).toBe(c);
  });
});
