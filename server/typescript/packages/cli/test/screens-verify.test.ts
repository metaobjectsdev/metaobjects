// End-to-end CLI tests for screen-map build checks and advisories:
//   - A move (@opens) to a missing place fails the build (both `meta gen` and `meta verify`)
//     with `ERR_PLACE_UNRESOLVED`.
//   - `WARN_PLACE_UNREACHABLE` advises on places no arrow reaches from any frame (exit 0).
//   - `WARN_PLACE_NO_COMPONENT` advises on written places with no component in `defineScreens({ pages })` (exit 0),
//     while staying silent on frames, steps, pure menu sections, and bound pages.
//   - `meta verify --codegen` holds `screen-map.svg` to the model (fails on drift, passes after `meta gen`).

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  WARNING_CODES,
  WARN_PLACE_NO_COMPONENT,
  WARN_PLACE_UNREACHABLE,
} from "@metaobjectsdev/metadata";
import { filterScreenMapScope } from "@metaobjectsdev/codegen-ts/engine";
import { run } from "../src/index.js";

const WORKSPACE_TMP = resolve(import.meta.dirname, "fixtures", "__tmp__");
const dirs: string[] = [];
let out: string[];
let err: string[];
let origLog: typeof console.log;
let origErr: typeof console.error;
let origWarn: typeof console.warn;
let origStdoutWrite: typeof process.stdout.write;

beforeEach(() => {
  out = [];
  err = [];
  origLog = console.log;
  origErr = console.error;
  origWarn = console.warn;
  origStdoutWrite = process.stdout.write.bind(process.stdout);
  console.log = (...a: unknown[]) => { out.push(a.map(String).join(" ")); };
  console.error = (...a: unknown[]) => { err.push(a.map(String).join(" ")); };
  console.warn = (...a: unknown[]) => { err.push(a.map(String).join(" ")); };
  process.stdout.write = ((chunk: unknown) => { out.push(String(chunk)); return true; }) as typeof process.stdout.write;
});

afterEach(() => {
  console.log = origLog;
  console.error = origErr;
  console.warn = origWarn;
  process.stdout.write = origStdoutWrite;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeProject(yaml: string, opts?: { screensTsx?: string; withConfig?: boolean; ownRepo?: boolean }): string {
  mkdirSync(WORKSPACE_TMP, { recursive: true });
  const root = mkdtempSync(join(opts?.ownRepo ? tmpdir() : WORKSPACE_TMP, "cli-screens-"));
  dirs.push(root);
  if (opts?.ownRepo) spawnSync("git", ["init", "-q"], { cwd: root });
  mkdirSync(join(root, "metaobjects"), { recursive: true });
  writeFileSync(join(root, "metaobjects", "meta.app.yaml"), yaml, "utf8");
  mkdirSync(join(root, ".metaobjects"), { recursive: true });
  writeFileSync(join(root, ".metaobjects", "config.json"), JSON.stringify({ schema_version: 1, sources: [] }), "utf8");
  if (opts?.screensTsx !== undefined) {
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "screens.tsx"), opts.screensTsx, "utf8");
  }
  if (opts?.withConfig) {
    writeFileSync(
      join(root, "metaobjects.config.ts"),
      `import { defineConfig } from "@metaobjectsdev/codegen-ts";
import { screenMapFile, agentDocsFile } from "@metaobjectsdev/codegen-ts/generators";
export default defineConfig({
  outDir: "src/generated",
  dialect: "sqlite",
  dbImport: "../db",
  extStyle: "none",
  targets: { docs: { outDir: "docs/generated" } },
  generators: [screenMapFile(), agentDocsFile()],
});
`,
      "utf8",
    );
  }
  return root;
}

describe("screens verify & build checks", () => {
  test("shared warning codes include WARN_PLACE_UNREACHABLE and WARN_PLACE_NO_COMPONENT", () => {
    expect(WARNING_CODES).toContain(WARN_PLACE_UNREACHABLE);
    expect(WARNING_CODES).toContain(WARN_PLACE_NO_COMPONENT);
  });

  test("a move (@opens) to a missing place fails the build in both meta verify and meta gen", async () => {
    const brokenYaml = `metadata:
  package: demo::shop
  children:
    - object.entity:
        name: Order
        children:
          - source.rdb: { table: orders }
          - field.long: { name: id }
          - identity.primary: { name: pk, fields: id, generation: increment }
    - system.software:
        name: Shop
        children:
          - app.client: { name: web, shell: main }
    - place: { name: main, title: Shop, opens: [Order.list, missingDestination] }
`;
    const root = makeProject(brokenYaml, { withConfig: true });

    const verifyCode = await run(["verify", "--cwd", root]);
    const verifyText = `${out.join("\n")}\n${err.join("\n")}`;
    expect(verifyCode).toBe(1);
    expect(verifyText).toContain("ERR_PLACE_UNRESOLVED");
    expect(verifyText).toContain("missingDestination");

    out = [];
    err = [];
    const genCode = await run(["gen", "--cwd", root]);
    const genText = `${out.join("\n")}\n${err.join("\n")}`;
    expect(genCode).toBe(1);
    expect(genText).toContain("ERR_PLACE_UNRESOLVED");
    expect(genText).toContain("missingDestination");
  });

  test("WARN_PLACE_UNREACHABLE and WARN_PLACE_NO_COMPONENT are reported as advisories without failing verify", async () => {
    const modelYaml = `metadata:
  package: demo::studio
  children:
    - object.entity:
        name: Booking
        children:
          - source.rdb: { table: bookings }
          - field.long: { name: id }
          - field.string: { name: title, required: true }
          - identity.primary: { name: pk, fields: id, generation: increment }
    - object.entity:
        name: SecretNote
        children:
          - source.rdb: { table: secret_notes }
          - field.long: { name: id }
          - identity.primary: { name: pk, fields: id, generation: increment }
    - system.software:
        name: Studio
        children:
          - app.client: { name: web, shell: studioFrame }
    - place: { name: studioFrame, title: Studio, opens: [home, menuGroup] }
    - place: { name: menuGroup, title: Manage, opens: [Booking.list, unboundPage] }
    - place: { name: home, title: Home, opens: [Booking.list] }
    - place: { name: unboundPage, title: Unbound Page }
    - place: { name: emailLanding, title: Email Landing }
`;
    const screensTsx = `import { defineScreens } from "@metaobjectsdev/runtime-web";
function HomePage() { return null; }
function EmailLandingPage() { return null; }
export const screens = defineScreens({
  fetcher: async () => undefined as never,
  pages: {
    home: { path: "/", component: HomePage },
    emailLanding: EmailLandingPage,
  },
});
`;
    const root = makeProject(modelYaml, { screensTsx });
    writeFileSync(
      join(root, "metaobjects", "meta.lib.yaml"),
      `metadata:
  package: demo::lib
  children:
    - object.entity:
        name: SecretNote
        abstract: true
        children:
          - field.long: { name: id }
`,
      "utf8",
    );
    const code = await run(["verify", "--cwd", root, "--format", "json"]);
    expect(code).toBe(0);

    const payload = JSON.parse(out.join("")) as {
      antiPatterns: { rows: { rule: string; file: string; construct: string; message: string }[] };
    };
    const secretNoteFiles = payload.antiPatterns.rows
      .filter((r) => r.rule === WARN_PLACE_UNREACHABLE && r.construct.startsWith("SecretNote."))
      .map((r) => r.file);
    expect(secretNoteFiles.every((f) => f.endsWith("meta.app.yaml"))).toBe(true);
    const unreachable = payload.antiPatterns.rows
      .filter((r) => r.rule === WARN_PLACE_UNREACHABLE)
      .map((r) => r.construct)
      .sort();
    // emailLanding and SecretNote.* are unreachable from studioFrame; home, menuGroup, Booking.*, unboundPage ARE reachable.
    expect(unreachable).toEqual([
      "SecretNote.create",
      "SecretNote.list",
      "SecretNote.update",
      "SecretNote.view",
      "emailLanding",
    ]);

    const unbound = payload.antiPatterns.rows
      .filter((r) => r.rule === WARN_PLACE_NO_COMPONENT)
      .map((r) => r.construct);
    // Only unboundPage lacks a component: studioFrame is a frame, menuGroup is a pure menu section,
    // home & emailLanding are bound in defineScreens({ pages }).
    expect(unbound).toEqual(["unboundPage"]);
  });

  test("an object scope keeps that object's places and their direct neighbors only", () => {
    const place = (name: string) => ({
      name, label: name, kind: "page" as const, isFrame: false,
      parent: null, object: null, group: null, reachable: true,
      nodeId: null, whoMayOpen: "anyone", arrowsIn: [], arrowsOut: [],
    });
    const scoped = filterScreenMapScope(
      {
        places: ["Customer.view", "Item.list", "Order.list", "Order.view"].map(place),
        arrows: [
          { from: "Customer.view", to: "Order.list", kind: "written" },
          { from: "Order.list", to: "Order.view", kind: "written" },
          { from: "Order.view", to: "Item.list", kind: "written" },
        ],
        frames: [],
        objects: [{ id: "object:Customer", kind: "object", name: "Customer", label: "Customer", places: ["Customer.view"] }],
      },
      "object:Customer",
    );
    expect(scoped.places.map((p) => p.name)).toEqual(["Customer.view", "Order.list"]);
  });

  test("meta gen writes screen-map.svg and meta verify --codegen catches drift", async () => {
    const modelYaml = `metadata:
  package: demo::desk
  children:
    - object.entity:
        name: Ticket
        children:
          - source.rdb: { table: tickets }
          - field.long: { name: id }
          - field.string: { name: subject, required: true }
          - identity.primary: { name: pk, fields: id, generation: increment }
    - system.software:
        name: Desk
        children:
          - app.client: { name: web, shell: desk }
    - place: { name: desk, title: Desk, opens: [Ticket.list] }
`;
    const root = makeProject(modelYaml, { withConfig: true });
    // Initialize an independent git repo inside the workspace scratch dir so `docs/generated/`
    // is NOT git-ignored by the parent repository (verify --codegen skips git-ignored docs).
    spawnSync("git", ["init", "-q"], { cwd: root });
    const gen1 = await run(["gen", "--cwd", root]);
    expect(gen1).toBe(0);
    const svgPath = join(root, "docs", "generated", "screen-map.svg");
    const agentPath = join(root, "docs", "generated", "agent", "screens.md");
    expect(existsSync(svgPath)).toBe(true);
    expect(existsSync(agentPath)).toBe(true);
    const original = readFileSync(svgPath, "utf8");
    expect(original).toContain('data-place="Ticket.list"');
    expect(original).toContain('data-place="desk"');

    // Drift check passes cleanly right after meta gen.
    out = [];
    err = [];
    const v1 = await run(["verify", "--codegen", "--no-antipatterns", "--cwd", root]);
    expect(v1).toBe(0);

    // Changing the model without regenerating fails meta verify --codegen with drift in screen-map.svg.
    const updatedYaml = modelYaml.replace(
      "opens: [Ticket.list]",
      "opens: [Ticket.list, help]",
    ) + "    - place: { name: help, title: Help }\n";
    writeFileSync(join(root, "metaobjects", "meta.app.yaml"), updatedYaml, "utf8");
    out = [];
    err = [];
    const v2 = await run(["verify", "--codegen", "--no-antipatterns", "--cwd", root]);
    expect(v2).toBe(1);
    const driftOutput = `${out.join("\n")}\n${err.join("\n")}`;
    expect(driftOutput).toContain("screen-map.svg");

    // Regenerating updates screen-map.svg with the new place and clears drift.
    out = [];
    err = [];
    const gen2 = await run(["gen", "--cwd", root]);
    expect(gen2).toBe(0);
    expect(readFileSync(svgPath, "utf8")).toContain('data-place="help"');
    out = [];
    err = [];
    const v3 = await run(["verify", "--codegen", "--no-antipatterns", "--cwd", root]);
    expect(v3).toBe(0);
  });
});
