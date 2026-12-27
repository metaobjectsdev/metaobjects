// `meta verify` runs the whole-model rules a project's providers register (round 2 call 16(a)).
// The provider here stands in for a pack: it is named in `metaobjects.config.ts`, as a pack's
// provider is, and registers one rule that reports an error and one that reports an advisory.
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/index.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

const PACK = [
  `const probePack = {`,
  `  id: "probe-pack",`,
  `  dependencies: ["metaobjects-core-types"],`,
  `  registerTypes(registry) {`,
  `    registry.registerModelRule({ id: "objects-without-fields", check: (root) => root.objects()`,
  `      .filter((o) => o.fields().length === 0)`,
  `      .map((o) => ({ severity: "error", code: "ERR_PROBE_OBJECT_NO_FIELDS", node: o, message: \`object "\${o.name}" declares no field\` })) });`,
  `    registry.registerModelRule({ id: "lower-case-objects", check: (root) => root.objects()`,
  `      .filter((o) => /^[a-z]/.test(o.name))`,
  `      .map((o) => ({ severity: "warn", code: "WARN_PROBE_OBJECT_NAME_CASE", node: o, message: \`object "\${o.name}" starts with a lower-case letter\` })) });`,
  `  },`,
  `};`,
].join("\n");

const config = (providers: string) =>
  [`import { defineConfig } from "@metaobjectsdev/codegen-ts";`, PACK,
   `export default defineConfig({ outDir: "out", dialect: "postgres", generators: [], providers: [${providers}] });`].join("\n");

const model = (children: unknown[]) => JSON.stringify({ "metadata.root": { package: "acme", children } });
const note = { "object.value": { name: "Note", children: [{ "field.string": { name: "text" } }] } };
const empty = { "object.value": { name: "Empty" } };
const draft = { "object.value": { name: "draft", children: [{ "field.string": { name: "body" } }] } };

async function project(cfg: string, meta: string): Promise<string> {
  const root = await mkdtemp(join(process.env.DEV_SCRATCH ?? tmpdir(), "mts-model-rules-"));
  dirs.push(root);
  await mkdir(join(root, "metaobjects"), { recursive: true });
  await writeFile(join(root, "metaobjects", "meta.acme.json"), meta, "utf8");
  await writeFile(join(root, "metaobjects.config.ts"), cfg, "utf8");
  return root;
}

async function verify(root: string, args: string[] = []) {
  const errs: string[] = [];
  const outs: string[] = [];
  const e = spyOn(console, "error").mockImplementation((...a: unknown[]) => { errs.push(a.map(String).join(" ")); });
  const w = spyOn(console, "warn").mockImplementation((...a: unknown[]) => { errs.push(a.map(String).join(" ")); });
  const l = spyOn(console, "log").mockImplementation((...a: unknown[]) => { outs.push(a.map(String).join(" ")); });
  const o = spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => { outs.push(String(chunk)); return true; });
  try {
    return { code: await run(["verify", ...args, "--cwd", root, "--no-antipatterns"]), err: errs.join("\n"), out: outs.join("\n") };
  } finally {
    e.mockRestore(); w.mockRestore(); l.mockRestore(); o.mockRestore();
  }
}

describe("meta verify runs a pack's model rules", () => {
  test("text: the error fails the run, the advisory is printed and does not", async () => {
    const root = await project(config("probePack"), model([note, empty, draft]));
    const { code, err, out } = await verify(root);
    const text = `${out}\n${err}`;
    expect(code).toBe(1);
    // The probe pack's two rules, beside core's append-only-cascade-delete and credential-by-view, the db provider's default-is-expression, the systems provider's five (apis, extracts, schedules, security, triggers), and screens' groups rule.
    expect(text).toContain("meta verify — model rules: 11 rule(s) from 5 provider(s).");
    expect(text).toContain("ERR_PROBE_OBJECT_NO_FIELDS");
    expect(text).toContain(`object "Empty" declares no field`);
    expect(text).toContain("WARN_PROBE_OBJECT_NAME_CASE");
    expect(text).toContain(`object "draft" starts with a lower-case letter`);
    expect(text).toContain("meta verify — model rules: 1 error(s).");
  });

  test("text: an advisory alone leaves the run green", async () => {
    const root = await project(config("probePack"), model([note, draft]));
    const { code, err, out } = await verify(root);
    expect(code).toBe(0);
    expect(`${out}\n${err}`).toContain("WARN_PROBE_OBJECT_NAME_CASE");
  });

  test("--format json: the gate row, both findings and the counts", async () => {
    const root = await project(config("probePack"), model([note, empty, draft]));
    const { code, out } = await verify(root, ["--format", "json"]);
    expect(code).toBe(1);
    const payload = JSON.parse(out) as Record<string, unknown>;
    expect(payload.verify).toContainEqual({ gate: "model-rules", ran: true, ok: false });
    expect(payload.modelRulesCounts).toEqual({ rules: 11, providers: 5 });
    const section = payload.modelRules as { total: number; rows: Record<string, unknown>[] };
    expect(section.total).toBe(2);
    expect(section.rows).toContainEqual(expect.objectContaining({
      severity: "error", code: "ERR_PROBE_OBJECT_NO_FIELDS", path: "acme::Empty", message: `object "Empty" declares no field`,
    }));
    expect(section.rows).toContainEqual(expect.objectContaining({
      severity: "warn", code: "WARN_PROBE_OBJECT_NAME_CASE", path: "acme::draft", message: `object "draft" starts with a lower-case letter`,
    }));
    expect(payload.summary).toContain("model-rules");
  });

  test("no pack: the core providers' own rules run, find nothing in a model with no system, and pass", async () => {
    const root = await project(config(""), model([note, empty, draft]));
    const { code, out } = await verify(root, ["--format", "json"]);
    expect(code).toBe(0);
    const payload = JSON.parse(out) as Record<string, unknown>;
    expect(payload.verify).toContainEqual({ gate: "model-rules", ran: true, ok: true });
    expect(payload.modelRulesCounts).toEqual({ rules: 9, providers: 4 });
    expect((payload.modelRules as { total: number }).total).toBe(0);
  });
});

// ADR-0070: a rule may read the project's settings. `meta verify` loads `.metaobjects/settings.json`
// when some provider registers a rule, and hands it to every rule as `context.settings`.
const SETTINGS_PACK = [
  `const settingsPack = {`,
  `  id: "settings-probe",`,
  `  dependencies: ["metaobjects-core-types"],`,
  `  registerTypes(registry) {`,
  `    registry.registerModelRule({ id: "targets", check: (root, context) => context?.settings === undefined`,
  `      ? [{ severity: "warn", code: "WARN_PROBE_NO_SETTINGS", message: "no settings" }]`,
  `      : Object.keys(context.settings.data.targets ?? {}).map((t) => ({ severity: "warn", code: "WARN_PROBE_TARGET", path: "/targets/" + t, message: "target " + t })) });`,
  `  },`,
  `};`,
].join("\n");
const settingsConfig = [`import { defineConfig } from "@metaobjectsdev/codegen-ts";`, SETTINGS_PACK,
  `export default defineConfig({ outDir: "out", dialect: "postgres", generators: [], providers: [settingsPack] });`].join("\n");

async function withSettings(settings: unknown): Promise<string> {
  const root = await project(settingsConfig, model([note]));
  await mkdir(join(root, ".metaobjects"), { recursive: true });
  await writeFile(join(root, ".metaobjects", "settings.json"), JSON.stringify(settings), "utf8");
  return root;
}

describe("meta verify hands a rule the project's settings", () => {
  test("a rule reads the targets the settings declare", async () => {
    const root = await withSettings({ platforms: { docker: { emitter: "compose" } }, targets: { lab: { platform: "docker", country: "NL" } } });
    const { code, out } = await verify(root, ["--format", "json"]);
    expect(code).toBe(0);
    const rows = (JSON.parse(out) as { modelRules: { rows: Record<string, unknown>[] } }).modelRules.rows;
    expect(rows).toContainEqual(expect.objectContaining({ code: "WARN_PROBE_TARGET", path: "/targets/lab" }));
  });

  test("with no settings file the rule is told there are none", async () => {
    const root = await project(settingsConfig, model([note]));
    const { out } = await verify(root, ["--format", "json"]);
    const rows = (JSON.parse(out) as { modelRules: { rows: Record<string, unknown>[] } }).modelRules.rows;
    expect(rows).toContainEqual(expect.objectContaining({ code: "WARN_PROBE_NO_SETTINGS" }));
  });

  test("a settings file that does not load fails the run with its code", async () => {
    const root = await withSettings({ platforms: { docker: { emitter: "compose" } }, targets: { lab: { platform: "aws", country: "NL" } } });
    const { code, out } = await verify(root, ["--format", "json"]);
    expect(code).toBe(1);
    const rows = (JSON.parse(out) as { modelRules: { rows: Record<string, unknown>[] } }).modelRules.rows;
    expect(rows).toContainEqual(expect.objectContaining({ severity: "error", code: "ERR_SETTINGS_UNKNOWN_PLATFORM" }));
  });

  test("meta verify hands installed generators' settingsKeys to model rules so unread keys are reported", async () => {
    const cfg = [
      `import { defineConfig } from "@metaobjectsdev/codegen-ts";`,
      `const probePack = {`,
      `  id: "settings-keys-probe",`,
      `  dependencies: ["metaobjects-core-types"],`,
      `  registerTypes(registry) {`,
      `    registry.registerModelRule({ id: "keys", check: (_root, context) => {`,
      `      const ks = Array.isArray(context?.settingsKeys) ? context.settingsKeys : [];`,
      `      const known = new Set(ks.flatMap((k) => k.app ?? []));`,
      `      const apps = context?.settings?.data?.apps ?? {};`,
      `      const out = [];`,
      `      for (const [app, vals] of Object.entries(apps)) {`,
      `        for (const key of Object.keys(vals)) {`,
      `          if (!known.has(key)) out.push({ severity: "warn", code: "WARN_SETTING_UNREAD", path: \`/apps/\${app}/\${key}\`, message: \`\${context.settings.originOf(["apps", app, key])}: unread "\${key}"\` });`,
      `        }`,
      `      }`,
      `      return out;`,
      `    } });`,
      `  },`,
      `};`,
      `const fakeGen = { name: "fake-deploy", settingsKeys: { emitter: "compose", app: ["replicas"] }, generate: () => [] };`,
      `export default defineConfig({ outDir: "out", dialect: "postgres", generators: [fakeGen], providers: [probePack] });`,
    ].join("\n");
    const root = await project(cfg, model([note]));
    await mkdir(join(root, ".metaobjects"), { recursive: true });
    const settingsPath = join(root, ".metaobjects", "settings.json");
    await writeFile(
      settingsPath,
      JSON.stringify({
        platforms: { docker: { emitter: "compose" } },
        targets: { lab: { platform: "docker", country: "NL" } },
        apps: { "acme::Shop.api": { replicas: 2, replica: 3 } },
      }),
      "utf8",
    );
    const { code, out } = await verify(root, ["--format", "json"]);
    expect(code).toBe(0);
    const rows = (JSON.parse(out) as { modelRules: { rows: Record<string, unknown>[] } }).modelRules.rows;
    expect(rows).toContainEqual(
      expect.objectContaining({
        severity: "warn",
        code: "WARN_SETTING_UNREAD",
        path: "/apps/acme::Shop.api/replica",
        message: expect.stringContaining(settingsPath),
      }),
    );
    expect(rows.some((r) => r.path === "/apps/acme::Shop.api/replicas")).toBe(false);
  });
});
