// The `sources` block of `meta metadata-snapshot` (docs/features/metadata-snapshot-format.md):
// which file each declaration came from, and what the project publishes. Every test writes real
// files and runs the real command; only the Windows separators need the path rule by itself.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, win32 } from "node:path";
import Ajv2020 from "ajv/dist/2020";
import { run } from "../../src/index.js";
import { assertRepositoryName, snapshotPath } from "../../src/lib/snapshot-paths.js";

const REPO = join(import.meta.dir, "..", "..", "..", "..", "..", "..");
const QUILLHAVEN = join(REPO, "fixtures", "systems-conformance", "quillhaven", "repos");
const TIMEOUT_MS = 60_000;
const NAMES = ["--application", "Billing", "--organization", "Acme"];

const validate = new Ajv2020({ allErrors: true, strict: true }).compile(
  JSON.parse(readFileSync(join(REPO, "spec", "metadata-snapshot.schema.json"), "utf8")) as object,
);

interface SourceFile { path: string; from: string; hash: string; names: string[] }
interface Sources {
  repository?: string;
  project?: string;
  files: SourceFile[];
  publishes?: Record<string, Record<string, unknown>>;
}
interface Written { sources: Sources; text: string; facts: Record<string, { data: Record<string, unknown> }> }

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** A new folder, by its real path. No `.git` is above it. */
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "meta-snapshot-sources-")));
  dirs.push(dir);
  return dir;
}

function put(file: string, content: unknown): string {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  return file;
}

const value = (name: string, ...fields: string[]) =>
  ({ "object.value": { name, children: fields.map((f) => ({ "field.string": { name: f } })) } });
const model = (pkg: string, ...children: unknown[]) => ({ "metadata.root": { package: pkg, children } });
const hashOf = (content: unknown): string =>
  `sha256-${createHash("sha256").update(typeof content === "string" ? content : JSON.stringify(content)).digest("hex")}`;

const INVOICE = model("acme::billing", value("Invoice", "number"));
const CUSTOMER = model("acme::common", value("Customer", "email"));

/** A project at `dir` with `Invoice` of its own, reading each of `more` too. */
function project(dir: string, more: string[] = [], extra: Record<string, unknown> = {}): string {
  put(join(dir, "metaobjects", "meta.billing.json"), INVOICE);
  put(join(dir, ".metaobjects", "config.json"), {
    schema_version: 1, sources: [{ path: "metaobjects" }, ...more.map((path) => ({ path }))], ...extra,
  });
  return dir;
}

async function snapshot(dir: string, ...flags: string[]): Promise<{ exit: number; err: string; text: string }> {
  const out = join(tempDir(), "snapshot.json");
  const err: string[] = [];
  const { error, log } = console;
  console.error = (...a: unknown[]) => { err.push(a.map(String).join(" ")); };
  console.log = () => {};
  try {
    const exit = await run(["metadata-snapshot", "--cwd", dir, "--out", out, ...flags]);
    return { exit, err: err.join("\n"), text: exit === 0 ? readFileSync(out, "utf8") : "" };
  } finally {
    Object.assign(console, { error, log });
  }
}

async function written(dir: string, ...flags: string[]): Promise<Written> {
  const { exit, err, text } = await snapshot(dir, ...NAMES, ...flags);
  expect({ exit, err: exit === 0 ? "" : err }).toEqual({ exit: 0, err: "" });
  const file = JSON.parse(text) as { facts: Written["facts"] };
  validate(file);
  expect(validate.errors ?? []).toEqual([]);
  // Whatever the case, nothing says where the files are on this machine or whose they are.
  for (const secret of [tmpdir(), realpathSync(tmpdir()), homedir()]) expect(text).not.toContain(secret);
  return { sources: file.facts["sources"]!.data as unknown as Sources, text, facts: file.facts };
}

const places = (s: Sources): string[] => s.files.map((f) => `${f.from}:${f.path}`);
const namesIn = (s: Sources): Record<string, string[]> => Object.fromEntries(s.files.map((f) => [f.path, f.names]));

describe("the path of a file", () => {
  test("1. inside the project: from the project's folder", async () => {
    const { sources } = await written(project(tempDir()));
    expect(sources).toEqual({
      files: [{ path: "metaobjects/meta.billing.json", from: "project", hash: hashOf(INVOICE), names: ["acme::billing::Invoice"] }],
    });
  }, TIMEOUT_MS);

  test("2. elsewhere in the repository: from its top, and the project's own folder is named", async () => {
    const top = tempDir();
    mkdirSync(join(top, ".git"));
    put(join(top, "shared", "meta.common.json"), CUSTOMER);
    const { sources } = await written(project(join(top, "apps", "billing"), ["../../shared"]), "--repository", "acme/shop");
    expect(sources.repository).toBe("acme/shop");
    expect(sources.project).toBe("apps/billing");
    expect(places(sources)).toEqual(["project:metaobjects/meta.billing.json", "repository:shared/meta.common.json"]);
    expect(sources.files[1]).toMatchObject({ hash: hashOf(CUSTOMER), names: ["acme::common::Customer"] });
  }, TIMEOUT_MS);

  test("a project that is the whole repository is the folder '.'", async () => {
    const dir = project(tempDir());
    mkdirSync(join(dir, ".git"));
    expect((await written(dir)).sources.project).toBe(".");
  }, TIMEOUT_MS);

  test("3. outside the repository: the file name only, however the source is written", async () => {
    const shared = dirname(put(join(tempDir(), "secret-client", "meta.common.json"), CUSTOMER));
    const dir = tempDir();
    mkdirSync(join(dir, ".git"));
    const { sources, text } = await written(project(join(dir, "app"), [shared]));
    expect(places(sources)).toEqual(["outside:meta.common.json", "project:metaobjects/meta.billing.json"]);
    expect(text).not.toContain("secret-client");
  }, TIMEOUT_MS);

  test("4. no .git: outside, until --repository-root gives the top", async () => {
    const top = tempDir();
    put(join(top, "shared", "meta.common.json"), CUSTOMER);
    const dir = project(join(top, "apps", "billing"), ["../../shared"]);
    const without = (await written(dir)).sources;
    expect(without).not.toHaveProperty("project");
    expect(places(without)).toEqual(["outside:meta.common.json", "project:metaobjects/meta.billing.json"]);

    const given = (await written(dir, "--repository-root", "../..")).sources;
    expect(given.project).toBe("apps/billing");
    expect(places(given)).toEqual(["project:metaobjects/meta.billing.json", "repository:shared/meta.common.json"]);
  }, TIMEOUT_MS);

  test("5. a git worktree, where .git is a file, is the top like any other", async () => {
    const main = tempDir();
    const git = (...args: string[]): void => {
      const r = Bun.spawnSync(["git", "-C", main, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
      expect(r.exitCode, r.stderr.toString()).toBe(0);
    };
    put(join(main, "shared", "meta.common.json"), CUSTOMER);
    project(join(main, "apps", "billing"), ["../../shared"]);
    git("init", "-q");
    git("remote", "add", "origin", "https://user:hunter2@git.example.com/acme/private.git");
    git("add", ".");
    git("-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "commit", "-qm", "x");
    const tree = join(tempDir(), "tree");
    git("worktree", "add", "-q", tree);
    expect(readFileSync(join(tree, ".git"), "utf8")).toStartWith("gitdir:");

    const { sources, text } = await written(join(tree, "apps", "billing"));
    expect(sources.project).toBe("apps/billing");
    expect(places(sources)).toEqual(["project:metaobjects/meta.billing.json", "repository:shared/meta.common.json"]);
    expect(sources).toEqual((await written(join(main, "apps", "billing"))).sources);
    // Nothing is read from git's remotes.
    expect(sources).not.toHaveProperty("repository");
    expect(text).not.toContain("git.example.com");
  }, TIMEOUT_MS);

  test("6. two outside files with one name stay two entries, each with its own names", async () => {
    const [a, b] = [tempDir(), tempDir()];
    const order = model("acme::orders", value("Order", "total"));
    put(join(a, "meta.common.json"), CUSTOMER);
    put(join(b, "meta.common.json"), order);
    const { sources } = await written(project(tempDir(), [a, b]));
    const outside = sources.files.filter((f) => f.from === "outside");
    expect(outside).toHaveLength(2);
    expect(outside).toEqual(expect.arrayContaining([
      { path: "meta.common.json", from: "outside", hash: hashOf(CUSTOMER), names: ["acme::common::Customer"] },
      { path: "meta.common.json", from: "outside", hash: hashOf(order), names: ["acme::orders::Order"] },
    ]));
    // The order comes from the files, not from the folders that hold them.
    expect((await written(project(tempDir(), [b, a]))).sources).toEqual(sources);
  }, TIMEOUT_MS);

  test("7. Windows separators and drives: the same names, with '/'", () => {
    const bases = { project: "C:\\Users\\kimberlain\\shop\\apps\\billing", repository: "C:\\Users\\kimberlain\\shop", home: "C:\\Users\\kimberlain" };
    const at = (p: string) => snapshotPath(p, bases, win32);
    expect(at("C:\\Users\\kimberlain\\shop\\apps\\billing\\metaobjects\\meta.a.json")).toEqual({ path: "metaobjects/meta.a.json", from: "project" });
    expect(at("c:\\users\\kimberlain\\shop\\shared\\meta.b.json")).toEqual({ path: "shared/meta.b.json", from: "repository" });
    expect(at("C:\\Users\\kimberlain\\other\\meta.c.json")).toEqual({ path: "meta.c.json", from: "outside" });
    expect(at("D:\\models\\meta.d.json")).toEqual({ path: "meta.d.json", from: "outside" });
    expect(at("\\\\server\\share\\meta.e.json")).toEqual({ path: "meta.e.json", from: "outside" });
    expect(at("C:\\Users\\kimberlain")).toEqual({ path: ".", from: "outside" });
  });

  test("7b. a file checked out with CRLF has the hash of the same file with LF", async () => {
    const lf = `${JSON.stringify(INVOICE, null, 2)}\n`;
    const [unix, windows] = [project(tempDir()), project(tempDir())];
    put(join(unix, "metaobjects", "meta.billing.json"), lf);
    put(join(windows, "metaobjects", "meta.billing.json"), lf.replaceAll("\n", "\r\n"));
    const { sources } = await written(windows);
    expect(sources.files[0]?.hash).toBe(hashOf(lf));
    expect(sources).toEqual((await written(unix)).sources);
  }, TIMEOUT_MS);

  test("8. a link to a folder outside is outside, whatever the link is called", async () => {
    const real = dirname(put(join(tempDir(), "private-folder", "meta.common.json"), CUSTOMER));
    const dir = tempDir();
    mkdirSync(join(dir, ".git"));
    project(dir, ["linked"]);
    symlinkSync(real, join(dir, "linked"));
    const { sources, text } = await written(dir);
    expect(places(sources)).toEqual(["outside:meta.common.json", "project:metaobjects/meta.billing.json"]);
    expect(text).not.toContain("private-folder");
  }, TIMEOUT_MS);

  test("9. the same project checked out in two places gives the same bytes", async () => {
    const checkout = (top: string): string => {
      mkdirSync(join(top, ".git"), { recursive: true });
      put(join(top, "shared", "meta.common.json"), CUSTOMER);
      return project(join(top, "apps", "billing"), ["../../shared"]);
    };
    const one = await written(checkout(tempDir()));
    const two = await written(checkout(join(tempDir(), "a", "deeper", "place")));
    expect(JSON.stringify(two.sources)).toBe(JSON.stringify(one.sources));
    const bytes = (t: string): string => t.replace(/"createdAt": "[^"]*"/, "");
    expect(bytes(two.text)).toBe(bytes(one.text));
  }, TIMEOUT_MS);

  test("a repository that holds the home folder is no top for a project inside it", () => {
    const users = join("/", "home");
    const home = join(users, "kimberlain");
    const bases = { project: join(home, "shop"), repository: "/", home };
    expect(snapshotPath(join(home, "shared", "meta.a.json"), bases)).toEqual({ path: "meta.a.json", from: "outside" });
    expect(snapshotPath(home, bases)).toEqual({ path: ".", from: "outside" });
    // Another user's home folder is not named either.
    expect(snapshotPath(join(users, "kim"), { project: "/srv/shop", home })).toEqual({ path: ".", from: "outside" });
  });
});

describe("the names of a file", () => {
  const overlay = (pkg: string, name: string, ...children: unknown[]) =>
    model(pkg, { "object.value": { name, overlay: true, children } });

  test("an overlay's file names what it changes, down to one attribute of a field", async () => {
    const dir = project(tempDir());
    put(join(dir, "metaobjects", "meta.length.json"),
      overlay("acme::billing", "Invoice", { "field.string": { name: "number", "@maxLength": 20 } }));
    put(join(dir, "metaobjects", "meta.more.json"),
      overlay("acme::billing", "Invoice", { "field.string": { name: "note" } }));
    expect(namesIn((await written(dir)).sources)).toEqual({
      "metaobjects/meta.billing.json": ["acme::billing::Invoice"],
      "metaobjects/meta.length.json": ["acme::billing::Invoice"],
      "metaobjects/meta.more.json": ["acme::billing::Invoice"],
    });
  }, TIMEOUT_MS);

  test("an overlay with the base file's own name, in another folder, is still found", async () => {
    const dir = project(tempDir(), ["overlays"]);
    put(join(dir, "overlays", "meta.billing.json"),
      overlay("acme::billing", "Invoice", { "field.string": { name: "note" } }));
    expect(namesIn((await written(dir)).sources)).toEqual({
      "metaobjects/meta.billing.json": ["acme::billing::Invoice"],
      "overlays/meta.billing.json": ["acme::billing::Invoice"],
    });
  }, TIMEOUT_MS);

  test("a file that repeats a declaration word for word declares it, and one that extends does not", async () => {
    const dir = project(tempDir());
    put(join(dir, "metaobjects", "meta.copy.json"), INVOICE);
    put(join(dir, "metaobjects", "meta.credit.json"),
      model("acme::billing", { "object.value": { name: "Credit", extends: "Invoice" } }, value("Zone", "a"), value("Area", "a")));
    put(join(dir, "metaobjects", "meta.empty.json"), model("acme::billing"));
    expect(namesIn((await written(dir)).sources)).toEqual({
      "metaobjects/meta.billing.json": ["acme::billing::Invoice"],
      "metaobjects/meta.copy.json": ["acme::billing::Invoice"],
      "metaobjects/meta.credit.json": ["acme::billing::Area", "acme::billing::Credit", "acme::billing::Zone"],
      "metaobjects/meta.empty.json": [],
    });
  }, TIMEOUT_MS);

  test("a dependency's file and a library's are left out", async () => {
    const dir = tempDir();
    cpSync(join(QUILLHAVEN, "quillhaven-parcels"), dir, { recursive: true });
    const { sources, facts } = await written(dir);
    expect(facts["dependencies"]).toBeDefined();
    expect(sources.files.length).toBeGreaterThan(0);
    expect(sources.files.every((f) => f.path.startsWith("metaobjects/"))).toBe(true);

    const withLibrary = (await written(project(tempDir(), [], { libraries: ["iam"] }))).sources;
    expect(places(withLibrary)).toEqual(["project:metaobjects/meta.billing.json"]);
  }, TIMEOUT_MS);
});

describe("the repository's name and top", () => {
  test("an address or a token is refused, and never repeated", async () => {
    const dir = project(tempDir());
    for (const [given, says] of [
      ["https://git.example.com/acme/shop", "not an address"],
      ["git@git.example.com:acme/shop", "not an address"],
      ["ghp_abcdefghij", "looks like a token"],
      ["acme/glpat-abcdefghij", "looks like a token"],
      ["0123456789abcdef0123456789abcdef", "looks like a token"],
      ["sk-abc-def0123456789xyz", "looks like a token"],
      ["acme/01234567-89ab-cdef-0123-456789abcdef", "looks like a token"],
      ["/srv/code/shop", "not a name"],
      ["C:\\code\\shop", "not a name"],
      ["../shop", "not a name"],
      ["acme shop", "not a name"],
    ] as const) {
      const r = await snapshot(dir, ...NAMES, "--repository", given);
      expect({ given, exit: r.exit }).toEqual({ given, exit: 2 });
      expect(r.err).toContain(says);
      expect(r.err).not.toContain(given);
    }
  }, TIMEOUT_MS);

  test("a name that only starts like a token is a name", () => {
    for (const name of [
      "shop", "acme/shop", "git.example.com/acme/shop.js", "acme/global-shop", "acme/glass-app", "acme/sk-learn",
      "acme/hf_models", "acme/npm_tools", "acme/a-very-long-name-for-a-repository-of-2026-orders",
    ]) expect(() => assertRepositoryName(name)).not.toThrow();
  });

  test("--repository without a known top is refused, until --repository-root gives it", async () => {
    const top = tempDir();
    const dir = project(join(top, "apps", "billing"));
    const r = await snapshot(dir, ...NAMES, "--repository", "acme/shop");
    expect(r.exit).toBe(2);
    expect(r.err).toContain("--repository-root");

    const { sources } = await written(dir, "--repository", "acme/shop", "--repository-root", "../..");
    expect(sources).toMatchObject({ repository: "acme/shop", project: "apps/billing" });
  }, TIMEOUT_MS);

  test("--repository-root must be a folder that holds the project", async () => {
    const dir = project(tempDir());
    for (const [root, says] of [["missing", "not a folder"], ["metaobjects", "holds this project"], ["/", "holds this project"]] as const) {
      const r = await snapshot(dir, ...NAMES, "--repository-root", root);
      expect({ root, exit: r.exit }).toEqual({ root, exit: 2 });
      expect(r.err).toContain(says);
    }
  }, TIMEOUT_MS);
});

describe("publishes", () => {
  const config = (...lines: string[]): string => [
    `import { defineConfig } from "@metaobjectsdev/codegen-ts";`,
    `import { sharedModelFile } from "@metaobjectsdev/codegen-ts/generators";`,
    `export default defineConfig({ outDir: "out", dialect: "postgres", ${lines.join(" ")} });`,
  ].join("\n");
  const SHARED = `sharedModelFile({ name: "acme-billing", version: "1.1.0", include: ["acme::billing::*"] })`;

  test("a package the project publishes has a lock entry's fields, and is what meta gen writes", async () => {
    const dir = project(tempDir());
    put(join(dir, "metaobjects.config.ts"), config(`generators: [${SHARED}],`));
    const { sources } = await written(dir);
    expect(sources.publishes).toMatchObject({ "acme-billing": { version: "1.1.0", nodes: ["acme::billing::Invoice"] } });

    expect(await run(["gen", "--cwd", dir])).toBe(0);
    const manifest = JSON.parse(readFileSync(join(dir, "out", "metaobjects.pkg.json"), "utf8")) as Record<string, unknown>;
    const { schema_version: _s, name: _n, ...fields } = manifest;
    expect(sources.publishes).toEqual({ "acme-billing": fields });
    expect((await written(dir)).sources).toEqual(sources);
  }, TIMEOUT_MS);

  test("a project that publishes nothing, or has turned it off, has no such key", async () => {
    const dir = project(tempDir());
    put(join(dir, "metaobjects.config.ts"), config(`generators: [${SHARED}],`, `generatorsOff: ["shared-model"],`));
    expect((await written(dir)).sources).not.toHaveProperty("publishes");
  }, TIMEOUT_MS);

  test("a package that cannot be published is an error, not a file without it", async () => {
    const dir = project(tempDir());
    put(join(dir, "metaobjects.config.ts"), config(`generators: [${SHARED.replace("acme::billing::", "acme::nowhere::")}],`));
    const r = await snapshot(dir, ...NAMES);
    expect(r.exit).toBe(1);
    expect(r.err).toContain("publish");
  }, TIMEOUT_MS);
});

describe("the path of a dependency", () => {
  /** Ledger with its lock's first path rewritten, and the path the snapshot gives for it. */
  async function pathFor(top: string, typed: string): Promise<{ written: unknown; text: string }> {
    const dir = join(top, "apps", "parcels");
    cpSync(join(QUILLHAVEN, "quillhaven-parcels"), dir, { recursive: true });
    const lockFile = join(dir, ".metaobjects", "deps.lock.json");
    const lock = JSON.parse(readFileSync(lockFile, "utf8")) as { dependencies: Record<string, { resolvedFrom: unknown }> };
    const [name] = Object.keys(lock.dependencies);
    lock.dependencies[name!]!.resolvedFrom = { path: typed };
    put(lockFile, lock);
    const { facts, text } = await written(dir);
    const deps = facts["dependencies"]!.data["dependencies"] as Record<string, { resolvedFrom: unknown }>;
    return { written: deps[name!]!.resolvedFrom, text };
  }

  test("follows the same rule: a full local path never travels", async () => {
    const top = tempDir();
    mkdirSync(join(top, ".git"));
    const cases: [string, unknown][] = [
      ["../../libs/common", { path: "libs/common", from: "repository" }],
      ["..\\..\\libs\\common", { path: "libs/common", from: "repository" }],
      [join(top, "libs", "common"), { path: "libs/common", from: "repository" }],
      ["vendor/common", { path: "vendor/common", from: "project" }],
      ["/opt/acme/common", { path: "common", from: "outside" }],
      ["C:\\Users\\kimberlain\\common", { path: "common", from: "outside" }],
      ["C:\\Users\\kimberlain.smith", { path: ".", from: "outside" }],
    ];
    for (const [typed, expected] of cases) {
      const r = await pathFor(top, typed);
      expect({ typed, written: r.written }).toEqual({ typed, written: expected });
      expect(r.text).not.toContain("kimberlain");
    }
  }, TIMEOUT_MS);
});
