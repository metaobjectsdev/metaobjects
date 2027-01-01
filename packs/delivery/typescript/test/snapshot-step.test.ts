// The sending step on its own: its real shell text at the end of a one-line deploy script, run
// against a server on this machine, a closed port and stand-ins for `meta` and `keys-axi`.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders, type MetaData, type MetaRoot } from "@metaobjectsdev/metadata";
import { loadSettingsFile, type Settings } from "@metaobjectsdev/sdk";
import { READER_ENVIRONMENT, READER_KEYS_AXI, SnapshotServerError, projectDirFrom, provider, snapshotStep, type SecretReader, type SnapshotCall } from "../src/index.js";
import { TOKEN, checkout, closedAddress, holding, keptToken, logged, namingServer, snapshotServer, warnings, type Result, type SnapshotServer } from "./sending.js";

const MODEL = `
metadata:
  package: pier
  children:
    - organization.company:
        name: Pier
    - environment.stage:
        name: Production
        owner: Pier
        purpose: production
    - system.software:
        name: Ferry
        owner: Pier
    - system.software:
        name: Buoy
`;
let root: MetaRoot;
let scratch = "";
beforeAll(async () => {
  scratch = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-delivery-step-"));
  const res = await new MetaDataLoader({ registry: composeRegistry([...coreProviders, provider]), strict: true }).load([new InMemoryStringSource(MODEL, { id: "meta.pier.yaml", format: "yaml" })]);
  if (res.errors.length > 0) throw new Error(res.errors.map((e) => e.message).join("\n"));
  root = res.root;
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

async function settings(json: string): Promise<Settings> {
  const file = join(scratch, "settings.json");
  writeFileSync(file, json);
  return loadSettingsFile(file);
}

const node = (name: string): MetaData => root.children().find((c) => c.name === name && c.type !== "organization")!;

/** A deploy script whose deployment is one line, with the step for `address` last. */
async function script(address: string, call: Partial<SnapshotCall> = {}, reader: SecretReader = READER_ENVIRONMENT): Promise<string> {
  const step = snapshotStep(await settings(namingServer("{}", address, reader)))!;
  const calls = step.calls({ root: "..", deployed: [node("Ferry")], environment: node("Production"), commit: "abc123", version: "v1", ...call });
  return `${["#!/usr/bin/env bash", "set -euo pipefail", 'cd "$(dirname "$0")"', ...step.definition, "", "echo deployed", ...calls].join("\n")}\n`;
}

interface Options {
  readonly env?: Readonly<Record<string, string>>;
  readonly stubs?: Readonly<Record<string, string>>;
  readonly call?: Partial<SnapshotCall>;
  readonly edit?: (text: string) => string;
  readonly reader?: SecretReader;
}

async function send(address: string, { env, stubs, call, edit = (t) => t, reader = READER_ENVIRONMENT }: Options = {}): Promise<Result> {
  const r = await checkout(new Map([["deploy.sh", edit(await script(address, call, reader))]]), stubs).run("deploy.sh", [], { ...holding(reader), ...env });
  expect(r.status).toBe(0);
  expect(r.stdout).toStartWith("deployed\n");
  keptToken(r);
  return r;
}

async function serving<T>(answer: Parameters<typeof snapshotServer>[0], body: (server: SnapshotServer) => Promise<T>): Promise<T> {
  const server = snapshotServer(answer);
  try {
    return await body(server);
  } finally {
    server.stop();
  }
}

/** The one warning of a run, without the parts every warning has. */
function why(r: Result, address: string): string {
  const [line, ...more] = warnings(r);
  expect(more).toEqual([]);
  expect(r.stderr.trimEnd().split("\n")).toEqual([line!]);
  const start = `warning: the metadata snapshot of Ferry in pier::Production was not sent to ${address}: `;
  const end = ". The deployment itself succeeded.";
  expect(line).toStartWith(start);
  expect(line).toEndWith(end);
  return line!.slice(start.length, -end.length);
}

const answering = (status: number) => (): Response => new Response("a page", { status, ...(status === 302 ? { headers: { location: "/elsewhere" } } : {}) });

describe("what the server answers", () => {
  test("any 2xx is success", () =>
    serving(answering(202), async (server) => {
      const r = await send(server.address);
      expect(r.stderr).toBe("");
      expect(r.stdout).toEndWith(`sent the metadata snapshot of Ferry in pier::Production to ${server.address}\n`);
      expect(server.received).toHaveLength(1);
    }));

  test("a 5xx is tried twice more, then a warning", () =>
    serving(answering(503), async (server) => {
      expect(why(await send(server.address), server.address)).toBe("the server answered 503, tried 3 times");
      expect(server.received).toHaveLength(3);
    }), 20_000);

  test("a retry that succeeds is a success", () =>
    serving((n) => new Response(null, { status: n === 1 ? 500 : 201 }), async (server) => {
      expect((await send(server.address)).stderr).toBe("");
      expect(server.received.map((r) => r.body)).toEqual(['{"snapshot":true}\n', '{"snapshot":true}\n']);
    }), 20_000);

  test.each([302, 401, 404, 413])("%d is not tried again, and a redirect is not followed", (status) =>
    serving(answering(status), async (server) => {
      expect(why(await send(server.address), server.address)).toBe(`the server answered ${status}`);
      expect(server.received).toHaveLength(1);
    }));

  test("each try has a time limit", () =>
    serving(async () => (await Bun.sleep(8_000), new Response()), async (server) => {
      const limit = (t: string): string => t.replace("--max-time 10 ", "--max-time 1 ");
      expect(limit(await script(server.address))).not.toBe(await script(server.address));
      expect(why(await send(server.address, { edit: limit }), server.address)).toBe("no answer within 10 seconds, tried 3 times");
      expect(server.received).toHaveLength(3);
    }), 20_000);

  test("a closed port is tried twice more, then a warning", async () => {
    const address = closedAddress();
    const r = await send(address);
    expect(why(r, address)).toBe("the server could not be reached (curl exit status 7), tried 3 times");
    expect(r.calls.filter((c) => c.startsWith("curl "))).toHaveLength(3);
  }, 20_000);
});

describe("what is missing on the machine that deploys", () => {
  /** A PATH with the tools the step needs, but the ones named, and nothing else. */
  function without(...missing: string[]): Record<string, string> {
    const bin = mkdtempSync(join(scratch, "bin-"));
    for (const tool of ["bash", "env", "dirname", "mktemp", "rm", "timeout", "sleep", "grep", "tr", "cut", "cat", "curl"]) {
      const at = Bun.which(tool);
      if (at !== null && !missing.includes(tool)) symlinkSync(at, join(bin, tool));
    }
    for (const [tool, text] of [["meta", 'while [ "$#" -gt 1 ] && [ "$1" != --out ]; do shift; done; echo {} > "$2"'], ["keys-axi", 'while [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done; shift; SNAPSHOT_TOKEN="$STUB_TOKEN" exec "$@"']] as const) {
      if (!missing.includes(tool)) writeFileSync(join(bin, tool), logged(tool, text), { mode: 0o755 });
    }
    return { PATH: bin };
  }

  test.each([
    ["meta", "the meta command is not installed", READER_ENVIRONMENT],
    ["curl", "curl is not installed", READER_ENVIRONMENT],
    ["keys-axi", "keys-axi, which reads the server's token, is not installed", READER_KEYS_AXI],
  ] as const)("no %s", (tool, said, reader) =>
    serving(undefined, async (server) => {
      expect(why(await send(server.address, { env: without(tool), reader }), server.address)).toBe(said);
      expect(server.received).toEqual([]);
    }));

  test("without the timeout command it still sends", () =>
    serving(undefined, async (server) => {
      expect((await send(server.address, { env: without("timeout") })).stderr).toBe("");
      expect(server.received).toHaveLength(1);
    }));

  test("a token in the environment needs no keys-axi", () =>
    serving(undefined, async (server) => {
      expect((await send(server.address, { env: without("keys-axi") })).stderr).toBe("");
      expect(server.received.map((r) => r.authorization)).toEqual([`Bearer ${TOKEN}`]);
    }));

  test("the project's own meta is used before the one on the path", () =>
    serving(undefined, async (server) => {
      const repo = checkout(new Map([["deploy.sh", await script(server.address)]]));
      const bin = join(repo.project, "node_modules/.bin");
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, "meta"), logged("own-meta", 'while [ "$#" -gt 1 ] && [ "$1" != --out ]; do shift; done; echo {} > "$2"'));
      chmodSync(join(bin, "meta"), 0o755);
      const r = await repo.run("deploy.sh", [], holding(READER_ENVIRONMENT));
      expect(r.calls[0]).toStartWith("own-meta metadata-snapshot ");
      expect(server.received).toHaveLength(1);
    }));

  const BREAKING = `${TOKEN}"\nurl = "http://127.0.0.1:1"`;
  test.each<[string, Options, string]>([
    ["meta fails", { env: { STUB_META_ERROR: "meta: the model does not load" } }, "meta metadata-snapshot failed: meta: the model does not load"],
    ["meta hangs", { env: { STUB_META_SLEEP: "5" }, edit: (t) => t.replace("limited 60 \"$meta\"", "limited 1 \"$meta\"") }, "meta metadata-snapshot did not finish within 60 seconds"],
    ["keys-axi fails", { reader: READER_KEYS_AXI, env: { STUB_KEYS_FAIL: "1" } }, "keys-axi could not read key SNAPSHOT_TOKEN (keys-axi project release-tools, environment prod)"],
    ["the token is empty", { reader: READER_KEYS_AXI, env: { STUB_TOKEN: "" } }, "its token is empty or is not in the store"],
    ["the token from keys-axi would break the header", { reader: READER_KEYS_AXI, env: { STUB_TOKEN: BREAKING } }, "its token holds a character a bearer token cannot have"],
    ["the token is not set", { env: holding(READER_ENVIRONMENT, "") }, "its token SNAPSHOT_TOKEN is not set in the environment"],
    ["the token would break the header", { env: holding(READER_ENVIRONMENT, BREAKING) }, "its token holds a character a bearer token cannot have"],
    ["the pack refuses", { call: { refusal: "'the checkout has changes'" } }, "the checkout has changes"],
    ["the project is gone", { call: { root: "../nowhere" } }, "the project directory ../nowhere is not there"],
  ])("%s", (_name, options, said) =>
    serving(undefined, async (server) => {
      const r = await send(server.address, options);
      expect(r.stderr).toContain("warning: ");
      expect(why({ ...r, stderr: r.stderr.replace(/^.*No such file or directory\n/, "") }, server.address)).toBe(said);
      expect(server.received).toEqual([]);
    }), 20_000);
});

describe("what is sent", () => {
  test("one snapshot for each system deployed; no organization, commit or version is named that is not known", () =>
    serving(undefined, async (server) => {
      const r = await send(server.address, { call: { deployed: [node("Ferry"), node("Buoy"), node("Ferry")], commit: '""', version: '""' } });
      const asked = r.calls.filter((c) => c.startsWith("meta ")).map((c) => c.trimEnd().replace(/--out \S+/, "--out F"));
      expect(asked).toEqual([
        "meta metadata-snapshot --application Ferry --environment pier::Production --out F --organization Pier",
        "meta metadata-snapshot --application Buoy --environment pier::Production --out F",
      ]);
      expect(server.received).toHaveLength(2);
    }));
});

describe("the settings", () => {
  test("no server, no step", async () => {
    expect(snapshotStep(await settings("{}"))).toBeUndefined();
  });

  const step = async (address: string): Promise<string> => snapshotStep(await settings(namingServer("{}", address)))!.address;

  test.each(["https://snapshots.example.com/in?team=pier", "http://localhost:8080/", "http://127.0.0.1:8080/in", "http://[::1]:8080/in"])("%s is accepted", async (address) => {
    expect(await step(address)).toBe(address);
  });

  test.each([
    ["http://snapshots.example.com/in", "is not an https address"],
    ["http://127.0.0.1.example.com/in", "is not an https address"],
    ["ftp://localhost/in", "is not an https address"],
    ["https://snapshots.example.com/in#x", "#fragment"],
    ["snapshots", "is not a URL"],
  ])("%s is refused", async (address, said) => {
    const given = step(address);
    await expect(given).rejects.toBeInstanceOf(SnapshotServerError);
    await expect(given).rejects.toThrow(said);
  });

  test("a password in the address is refused and not repeated", async () => {
    const error = await step("https://someone:hunter2@snapshots.example.com/in").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SnapshotServerError);
    expect(String(error)).toContain("user name or password");
    expect(String(error)).not.toContain("hunter2");
  });

  const server = { address: "https://snapshots.example.com/in", key: "SNAPSHOT_TOKEN" };
  test.each<[string, object, string]>([
    ["a store keys-axi cannot read", { snapshotServer: { ...server, store: "bao" }, secrets: { stores: { bao: { product: "openbao", reader: "keys-axi" } } } }, 'secrets.stores.bao.reader is "keys-axi", which reads an infisical store'],
    ["a reader there is not", { snapshotServer: { ...server, store: "v" }, secrets: { stores: { v: { product: "infisical", reader: "curl" } } } }, 'secrets.stores.v.reader is "curl"'],
    ["a key the script sets itself", { snapshotServer: { ...server, key: "TOKEN", store: "v" }, secrets: { stores: { v: { product: "infisical" } } } }, 'snapshotServer.key is "TOKEN"'],
    ["a store with no project for keys-axi", { snapshotServer: { ...server, store: "v" }, secrets: { stores: { v: { product: "infisical", reader: "keys-axi" } } } }, "secrets.stores.v.project is not set"],
    ["no store at all", { snapshotServer: server }, "names no store"],
    ["a key a shell cannot read", { snapshotServer: { ...server, key: "snapshot-token", store: "v" }, secrets: { stores: { v: { product: "infisical", project: "p" } } } }, 'snapshotServer.key is "snapshot-token"'],
  ])("%s is refused", async (_name, json, said) => {
    const given = await settings(JSON.stringify(json));
    expect(() => snapshotStep(given)).toThrow(said);
  });
});

describe("the scripts these tests run", () => {
  // What a stand-in that never ends looks like: a busy loop, and one more under `timeout`, which
  // moves it to a process group of its own. It gives up after 20 seconds, so none can be left.
  const spin = "while (( SECONDS < 20 )); do :; done";
  const own = (): string => spawnSync("pgrep", ["-f", scratchMark], { encoding: "utf8" }).stdout;
  // pgrep sees the whole machine: another run of these tests must not answer for this one.
  const scratchMark = `spin-mark-${process.pid}-`;

  test("one that never ends is killed with everything it started", async () => {
    const repo = checkout(new Map([["deploy.sh", `timeout 60 bash -c '${spin}' ${scratchMark} & bash -c '${spin}' ${scratchMark}\n`]]));
    await expect(repo.run("deploy.sh", [], {}, 1)).rejects.toThrow("still ran after 1 seconds and was killed");
    expect(own()).toBe("");
  });

  test("one that leaves a process behind fails its test, and the process is killed", async () => {
    const repo = checkout(new Map([["deploy.sh", `bash -c '${spin}' ${scratchMark} >/dev/null 2>&1 &\n`]]));
    await expect(repo.run("deploy.sh")).rejects.toThrow("left a process running");
    expect(own()).toBe("");
  });
});

test("projectDirFrom climbs from where a script is written to the project", () => {
  expect(projectDirFrom({ projectRoot: "/p", config: { outDir: "/p/out" } }, "ops/")).toBe("../..");
  expect(projectDirFrom({ projectRoot: "/p", config: { outDir: "." } })).toBe(".");
  expect(projectDirFrom({ projectRoot: "/repo/app", config: { outDir: ".." } })).toBe("app");
});

test("the token can be in a private file of the machine that deploys, which others may not read", async () => {
  const keys = join(scratch, "keys.env");
  const deploy = async (address: string, mode: number): Promise<Result> => {
    writeFileSync(keys, `${"SNAPSHOT_TOKEN"}='${TOKEN}'\n`);
    chmodSync(keys, mode);
    const doc = JSON.parse(namingServer("{}", address)) as { secrets: { stores: Record<string, unknown> } };
    doc.secrets.stores["snapshots"] = { product: "env-file", path: keys, reader: "file" };
    const step = snapshotStep(await settings(JSON.stringify(doc)))!;
    expect(step.needs).toContain("in the private file of store snapshots");
    const calls = step.calls({ root: "..", deployed: [node("Ferry")], environment: node("Production"), commit: "abc123", version: "v1" });
    const text = ["#!/usr/bin/env bash", "set -euo pipefail", 'cd "$(dirname "$0")"', ...step.definition, "echo deployed", ...calls].join("\n");
    return checkout(new Map([["deploy.sh", `${text}\n`]])).run("deploy.sh", [], {});
  };
  await serving(undefined, async (server) => {
    const ok = await deploy(server.address, 0o600);
    expect(warnings(ok)).toEqual([]);
    expect(server.received.map((r) => r.authorization)).toEqual([`Bearer ${TOKEN}`]);
    const open = await deploy(server.address, 0o644);
    expect(open.status).toBe(0);
    expect(warnings(open)[0]).toContain("can be read or changed by others than its owner");
    expect(server.received).toHaveLength(1);
    for (const r of [ok, open]) keptToken(r);
  });
});
