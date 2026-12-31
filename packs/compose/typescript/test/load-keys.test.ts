// `loadKeys`: which containers start through their own key loader, what they are given for it, and what is refused.
import { expect, test } from "bun:test";
import { ComposeError, ERR_COMPOSE_KEYS } from "../src/index.js";
import { BOARD, LOG, keyedPilot, type KeyedPilot } from "./keyed-pilot.js";

const DIR = "deploy/docker/production/pilot/pilot-01";
const file = async (name: string, options?: KeyedPilot): Promise<string> => (await keyedPilot(options)).get(`${DIR}/${name}`)!;
/** One service of compose.yaml. */
const service = (compose: string, name: string): string => new RegExp(`\\n {2}${name}:\\n(?: {4}.*\\n)+`).exec(compose)![0];

async function refusal(options: KeyedPilot): Promise<ComposeError> {
  try {
    await keyedPilot(options);
  } catch (e) {
    if (e instanceof ComposeError) return e;
    throw e;
  }
  throw new Error("nothing was refused");
}

test("each process of the app starts through the script, and another app does not", async () => {
  const compose = await file("compose.yaml");
  for (const [name, command] of [["board", "exec sh /app/app.sh web"], ["board-worker", "exec sh /app/app.sh worker"], ["log", "exec sh /app/app.sh log"]] as const) {
    const s = service(compose, name);
    expect(s).toContain('    entrypoint: ["/bin/sh", "/run/load-keys.sh", "/bin/sh", "-c"]\n');
    expect(s).toContain(`    command: ["${command}"]\n`);
    expect(s).toContain(`      - source: ${name === "log" ? "log" : "board"}-load-keys\n`);
  }
  expect(service(compose, "gauge")).not.toMatch(/load-keys|secrets|KEYS_/);
});

test("the login is a Compose secret that stops every command while it is not set, and the keys are nobody's to set", async () => {
  const compose = await file("compose.yaml");
  expect(compose).toContain('  KEYS_VAULT_CLIENT_SECRET:\n    environment: "${KEYS_VAULT_CLIENT_SECRET:+KEYS_VAULT_CLIENT_SECRET}"\n');
  expect(service(compose, "board")).toContain('      KEYS_VAULT_CLIENT_SECRET_FILE: "/run/secrets/KEYS_VAULT_CLIENT_SECRET"\n');
  expect(service(compose, "board")).not.toMatch(/^ {6}(LAMP|HORN):/m);
  const variables = /## Variables\n([\s\S]*)/.exec(await file("README.md"))![1]!;
  expect(variables).toContain("`KEYS_VAULT_CLIENT_ID`");
  expect(variables).not.toMatch(/LAMP|HORN/);
});

test("a local store is a file on Docker's machine, mounted for reading only, and needs no login", async () => {
  const compose = await file("compose.yaml", { adopted: "local", file: "/etc/pilot/keys.env" });
  expect(service(compose, "board")).toMatch(/type: bind\n\s+source: "?\/etc\/pilot\/keys\.env"?\n\s+target: "?\/run\/secrets\/keys-local"?\n\s+read_only: true\n\s+bind:\n\s+create_host_path: false/);
  expect(service(compose, "board")).toContain('      KEYS_LOCAL_FILE: "/run/secrets/keys-local"\n');
  expect(compose).not.toMatch(/KEYS_VAULT|^secrets:/m);
});

test("a store on Docker's own machine gets a name the container can use", async () => {
  expect(await file("compose.yaml")).not.toContain("extra_hosts");
  const compose = await file("compose.yaml", { url: "http://host.docker.internal:8090" });
  expect(service(compose, "board")).toContain('    extra_hosts:\n      - "host.docker.internal:host-gateway"\n');
});

test("a store at a loopback address is refused, because that is the container itself", async () => {
  const e = await refusal({ url: "http://127.0.0.1:8090" });
  expect(e.code).toBe(ERR_COMPOSE_KEYS);
  expect(e.message).toContain(BOARD);
  expect(e.message).toContain("host.docker.internal");
});

test("a process with no @command is refused, because the script would not know what to start", async () => {
  const e = await refusal({ yaml: (text) => text.replace(/ {20}command: exec sh \/app\/app\.sh log\n/, "") });
  expect(e.code).toBe(ERR_COMPOSE_KEYS);
  expect(e.message).toContain(LOG);
  expect(e.message).toContain("@command");
});

test("a process with no check counts as up only after the store had its time to answer", async () => {
  expect(await file("deploy.sh")).toContain("15");
  expect(await file("README.md")).toContain("it has stayed up for 15 seconds");
});
