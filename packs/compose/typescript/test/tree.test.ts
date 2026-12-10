// composeTree's refusals and rules that the golden trees do not show on their own.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ComposeError, ERR_COMPOSE_SERVICE_CLASH, composeTree, keyVariable } from "../src/index.js";
import { HARBOUR, harbour, harbourSettings } from "./harbour.js";

const YAML = readFileSync(join(HARBOUR, "meta.harbour.yaml"), "utf8");

test("an app spelled like a resource of its system is refused, naming both (ERR_COMPOSE_SERVICE_CLASH)", async () => {
  const clash = YAML.replace(
    "          - app.service:\n              name: web\n",
    "          - app.service:\n              name: sessions\n              runsAs: web\n          - app.service:\n              name: web\n",
  );
  const root = await harbour(clash);
  let err: unknown;
  try {
    composeTree(root, await harbourSettings());
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(ComposeError);
  expect((err as ComposeError).code).toBe(ERR_COMPOSE_SERVICE_CLASH);
  expect((err as ComposeError).message).toContain('resource.keyValue harbour::Tides.sessions and app.service harbour::Tides.sessions would both be service "sessions"');
});

test("a key that is not a variable name is read from one that is", () => {
  expect(keyVariable("RATES_API_DB_PASSWORD")).toBe("RATES_API_DB_PASSWORD");
  expect(keyVariable("keys/LARKSPUR_API_KEY")).toBe("KEYS_LARKSPUR_API_KEY");
  expect(keyVariable("9lives")).toBe("_9LIVES");
});

test("a target on a platform with another emitter gets nothing", async () => {
  const settings = await harbourSettings();
  const other = { ...settings, data: { ...settings.data, platforms: { docker: { emitter: "railway-ts" } } } };
  expect(composeTree(await harbour(), other)).toEqual([]);
});
