// `meta gen` on a clone: the snapshot bodies are gitignored, so the merge base is rebuilt
// from the metadata committed at HEAD. Every test drives the real CLI over a real clone.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { GENERATED_EDIT_NOTE, RETIRED_EDIT_NOTES } from "@metaobjectsdev/codegen-ts/engine";
import { run } from "../../src/index.js";

setDefaultTimeout(30_000);

// Under the workspace so the generated config's package imports resolve.
const TMP = resolve(import.meta.dirname, "../fixtures/__tmp__");
const OUT = "generated/Author.ts";
const META = "metaobjects/meta.blog.json";
const EDIT = "\n// hand-written\nexport const HAND_EDIT = 1;\n";

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

const model = (fields: string[]): string => JSON.stringify({
  "metadata.root": {
    package: "acme::blog",
    children: [{
      "object.entity": {
        name: "Author",
        children: [
          { "source.rdb": { "@table": "authors" } },
          { "field.long": { name: "id" } },
          ...fields.map((name) => ({ "field.string": { name } })),
          { "identity.primary": { name: "id", "@fields": ["id"] } },
        ],
      },
    }],
  },
});

const CONFIG = `
import { defineConfig } from "@metaobjectsdev/codegen-ts";
import { banner } from "./codegen/generators/banner";
export default defineConfig({
  outDir: "generated", outputLayout: "flat", dialect: "sqlite", dbImport: "~/db", extStyle: "none",
  generators: ["entity", banner()],
});
`;
/** An owned generator whose one file is easy to edit and to conflict with. */
const BANNER = `
export const banner = () => ({
  name: "banner",
  generate: (ctx: any) => [{ path: "banner.txt", content: ctx.entities.map((e: any) => e.name + ": " + e.fields().map((f: any) => f.name).join(",")).join("\\n") + "\\n" }],
});
`;

let base: string;
let origin: string;
let seq = 0;
const lines: string[] = [];
const orig = { log: console.log, error: console.error, warn: console.warn };

async function gen(root: string, ...args: string[]): Promise<{ code: number; output: string }> {
  lines.length = 0;
  const sink = (...a: unknown[]): void => { lines.push(a.map(String).join(" ")); };
  console.log = sink; console.error = sink; console.warn = sink;
  try {
    const code = await run(["gen", "--cwd", root, "--format", "text", ...args]);
    return { code, output: lines.join("\n") };
  } finally {
    Object.assign(console, orig);
  }
}

/** A clone of the origin with a hand edit in the generated entity. */
function clone(...flags: string[]): string {
  const dir = join(base, `clone-${seq++}`);
  git(base, "clone", "-q", ...flags, pathToFileURL(origin).href, dir);
  appendFileSync(join(dir, OUT), EDIT);
  return dir;
}

const read = (root: string, rel: string): string => readFileSync(join(root, rel), "utf8");
const addField = (root: string): void => writeFileSync(join(root, META), model(["name", "penName"]));

async function expectRefused(root: string): Promise<void> {
  const before = read(root, OUT);
  const { code, output } = await gen(root);
  expect(code).toBe(1);
  expect(output).toContain(`Refused to overwrite ${join(root, OUT)}: this file has been edited since it was generated`);
  expect(output).toContain("To KEEP your version of the file(s) above");
  expect(read(root, OUT)).toBe(before);
}

beforeAll(async () => {
  mkdirSync(TMP, { recursive: true });
  base = mkdtempSync(join(TMP, "gen-merge-"));
  origin = join(base, "origin");
  for (const d of ["metaobjects", ".metaobjects", "codegen/generators"]) mkdirSync(join(origin, d), { recursive: true });
  writeFileSync(join(origin, ".metaobjects/config.json"), JSON.stringify({ schema_version: 1 }));
  writeFileSync(join(origin, ".metaobjects/.gitignore"), ".gen-state/*\n!.gen-state/.hashes/\n");
  writeFileSync(join(origin, "metaobjects.config.ts"), CONFIG);
  writeFileSync(join(origin, "codegen/generators/banner.ts"), BANNER);
  git(base, "init", "-q", origin);
  // Two commits, so a depth-1 clone really is missing history.
  writeFileSync(join(origin, META), model([]));
  git(origin, "add", "-A"); git(origin, "commit", "-qm", "first");
  writeFileSync(join(origin, META), model(["name"]));
  const { code, output } = await gen(origin);
  if (code !== 0) throw new Error(output);
  git(origin, "add", "-A"); git(origin, "commit", "-qm", "generated");
});
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

describe("meta gen on a clone — the merge base is rebuilt from HEAD", () => {
  for (const [label, flags] of [["fresh", []], ["shallow", ["--depth", "1"]]] as const) {
    test(`a ${label} clone merges a hand edit with a metadata change`, async () => {
      const root = clone(...flags);
      expect(existsSync(join(root, ".metaobjects/.gen-state/generated"))).toBe(false);
      expect(existsSync(join(root, ".git/shallow"))).toBe(label === "shallow");
      addField(root);
      const scratchBefore = readdirSync(tmpdir()).filter((n) => n.startsWith("meta-gen-head-"));
      const { code, output } = await gen(root);
      expect(output).not.toContain("Refused");
      expect(code).toBe(0);
      expect(read(root, OUT)).toContain("HAND_EDIT");
      expect(read(root, OUT)).toContain("penName");
      expect(readdirSync(tmpdir()).filter((n) => n.startsWith("meta-gen-head-") && !scratchBefore.includes(n))).toEqual([]);
      // Nothing of the rebuild reaches the repository's own index.
      expect(spawnSync("git", ["-C", root, "diff", "--cached", "--name-only"], { encoding: "utf8" }).stdout).toBe("");
      // The base is a snapshot body from here on, as on the machine that generated it.
      expect((await gen(root, "--force")).code).toBe(0);
      expect(read(root, OUT)).toContain("HAND_EDIT");
    });
  }

  test("a dry run previews the merge and writes nothing", async () => {
    const root = clone();
    addField(root);
    const before = read(root, OUT);
    const { code, output } = await gen(root, "--dry-run");
    expect(code).toBe(0);
    expect(output).not.toContain("Refused");
    expect(read(root, OUT)).toBe(before);
  });

  test("a conflicting edit is marked, and its resolution is kept by the next run", async () => {
    const root = clone();
    addField(root);
    writeFileSync(join(root, "generated/banner.txt"), "Author: mine\n");
    expect((await gen(root)).code).not.toBe(0);
    expect(read(root, "generated/banner.txt")).toContain("<<<<<<<");
    expect(read(root, ".metaobjects/.gen-state/generated/banner.txt")).toBe("Author: id,name\n");
    writeFileSync(join(root, "generated/banner.txt"), "Author: mine, resolved\n");
    writeFileSync(join(root, META), model(["name"]));
    expect((await gen(root)).code).toBe(0);
    expect(read(root, "generated/banner.txt")).toBe("Author: mine, resolved\n");
  });

  test("a changed owned generator refuses", async () => {
    const root = clone();
    appendFileSync(join(root, "codegen/generators/banner.ts"), "\n// changed\n");
    await expectRefused(root);
  });

  test("an untracked file beside the generators refuses", async () => {
    const root = clone();
    writeFileSync(join(root, "codegen/helper.ts"), "export {};\n");
    await expectRefused(root);
  });

  test("a deleted template refuses", async () => {
    const root = clone();
    mkdirSync(join(root, "templates"));
    writeFileSync(join(root, "templates/a.mustache"), "x");
    git(root, "add", "templates"); git(root, "commit", "-qm", "template");
    rmSync(join(root, "templates"), { recursive: true });
    await expectRefused(root);
  });

  for (const file of ["metaobjects.config.ts", ".metaobjects/config.json"]) {
    test(`a changed ${file} refuses`, async () => {
      const root = clone();
      appendFileSync(join(root, file), "\n");
      await expectRefused(root);
    });
  }

  test("a manifest that does not match HEAD's metadata refuses", async () => {
    const root = clone();
    addField(root);
    git(root, "add", META); git(root, "commit", "-qm", "metadata without its generated code");
    await expectRefused(root);
  });

  test("no commit, and no repository, refuse", async () => {
    const root = clone();
    rmSync(join(root, ".git"), { recursive: true });
    git(root, "init", "-q");
    await expectRefused(root);
    const ceiling = process.env.GIT_CEILING_DIRECTORIES;
    rmSync(join(root, ".git"), { recursive: true });
    process.env.GIT_CEILING_DIRECTORIES = base;
    try { await expectRefused(root); } finally {
      if (ceiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
      else process.env.GIT_CEILING_DIRECTORIES = ceiling;
    }
  });
});

// An earlier version wrote another note in the header. The upgrade itself must never read as a
// hand edit, conflict with one, or lose one.
describe("the first meta gen after an upgrade that changed the note", () => {
  const HASHES = ".metaobjects/.gen-state/.hashes/acme.blog.json";
  const OLD = RETIRED_EDIT_NOTES[0]!;
  const toOld = (text: string): string => text.replace(GENERATED_EDIT_NOTE, OLD);
  let old: string;

  /** The origin as the earlier version left it: files, snapshot bodies and committed hashes. */
  beforeAll(() => {
    old = join(base, "old");
    git(base, "clone", "-q", pathToFileURL(origin).href, old);
    const manifest = JSON.parse(read(old, HASHES)) as Record<string, { hash: string }>;
    const text = toOld(read(old, OUT));
    expect(text).toContain(OLD);
    writeFileSync(join(old, OUT), text);
    mkdirSync(join(old, ".metaobjects/.gen-state/generated"), { recursive: true });
    writeFileSync(join(old, ".metaobjects/.gen-state", OUT), text);
    manifest[OUT]!.hash = createHash("sha256").update(text).digest("hex");
    writeFileSync(join(old, HASHES), `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(join(old, "package.json"), '{"name":"app"}\n');
    git(old, "add", "-A"); git(old, "commit", "-qm", "generated by the earlier version");
  });

  /** On the machine that generated it, or on a fresh clone, which has the hashes only. */
  function upgraded(where: "same machine" | "fresh clone"): string {
    const root = join(base, `upgrade-${seq++}`);
    if (where === "same machine") cpSync(old, root, { recursive: true });
    else git(base, "clone", "-q", pathToFileURL(old).href, root);
    // The upgrade itself: a changed package.json that is not committed yet.
    writeFileSync(join(root, "package.json"), '{"name":"app","devDependencies":{"@metaobjectsdev/cli":"9.9.9"}}\n');
    return root;
  }
  const edit = (root: string, f: (text: string) => string): void => writeFileSync(join(root, OUT), f(read(root, OUT)));
  const verify = async (root: string): Promise<{ code: number; output: string }> => {
    lines.length = 0;
    const sink = (...a: unknown[]): void => { lines.push(a.map(String).join(" ")); };
    console.log = sink; console.error = sink; console.warn = sink;
    try {
      const code = await run(["verify", "--codegen", "--cwd", root, "--format", "text"]);
      return { code, output: lines.join("\n") };
    } finally { Object.assign(console, orig); }
  };

  const EDITS: [string, (text: string) => string][] = [
    ["at the end", (t) => t + EDIT],
    ["right under the header", (t) => t.replace("\n", "\nimport \"./HAND_EDIT\";\n")],
    ["on the first line, after the note", (t) => t.replace(OLD, `${OLD} HAND_EDIT`)],
  ];

  for (const where of ["same machine", "fresh clone"] as const) {
    test(`${where}: files nobody edited get the new note`, async () => {
      const root = upgraded(where);
      const { code, output } = await gen(root);
      expect(output).not.toContain("Refused");
      expect(code).toBe(0);
      expect(read(root, OUT)).toBe(read(origin, OUT));
    });

    for (const [place, change] of EDITS) {
      test(`${where}: an edit ${place} is kept, without a conflict`, async () => {
        const root = upgraded(where);
        edit(root, change);
        const { code, output } = await gen(root);
        expect(output).not.toContain("Refused");
        expect(code).toBe(0);
        const text = read(root, OUT);
        expect(text).toContain("HAND_EDIT");
        expect(text).toContain(GENERATED_EDIT_NOTE);
        expect(text).not.toContain(OLD);
        expect(text).not.toContain("<<<<<<<");
      });
    }

    test(`${where}: an edit and a metadata change merge in the same run`, async () => {
      const root = upgraded(where);
      edit(root, (t) => t + EDIT);
      addField(root);
      expect((await gen(root)).code).toBe(0);
      expect(read(root, OUT)).toContain("HAND_EDIT");
      expect(read(root, OUT)).toContain("penName");
    });

    test(`${where}: verify fails until meta gen runs, and says the note is the only difference`, async () => {
      const root = upgraded(where);
      const before = await verify(root);
      expect(before.code).toBe(1);
      expect(before.output).toContain("1 generated file(s) carry the note from an earlier version of MetaObjects. Nothing else in the generated code changed. Run 'meta gen' once and commit:");
      expect(before.output).not.toContain("differs from a fresh regen");
      expect((await gen(root)).code).toBe(0);
      expect((await verify(root)).code).toBe(0);
    });

    test(`${where}: verify still reports a stale file as stale`, async () => {
      const root = upgraded(where);
      addField(root);
      const { code, output } = await verify(root);
      expect(code).toBe(1);
      expect(output).toContain("codegen drift");
    });
  }
});
