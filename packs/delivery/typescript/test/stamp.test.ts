// deploy/stamp.sh run for real, in throwaway git checkouts and with a stand-in for docker: what it
// prints, what it refuses, and that nothing it is given (a tag, a branch, a system's name, a
// remote's address) is ever run or breaks what it writes.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StampError, imageDigest, stampFiles } from "../src/index.js";
import { STAMP_EMBEDDED_TS, STAMP_SH, renderStamp } from "../scripts/embed-definition.js";

const scratch = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "mo-delivery-stamp-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const MODEL = "ab".repeat(32);
const TIME = "2026-01-31T10:30:00+01:00";
const DIGEST = `sha256:${"cd".repeat(32)}`;
let n = 0;

interface Checkout {
  readonly dir: string;
  readonly git: (...args: string[]) => string;
  readonly stamp: (args: string[], env?: Record<string, string>) => { status: number | null; out: string; err: string };
}

const without = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith("RELEASE_") && !k.startsWith("GIT_")));

/** A directory with the stamp files in it; a git checkout with one commit unless `git` is false. */
function checkout(options: { git?: boolean; remote?: string } = {}): Checkout {
  const dir = join(scratch, `checkout-${n++}`);
  for (const f of stampFiles(MODEL)) {
    mkdirSync(join(dir, "deploy"), { recursive: true });
    writeFileSync(join(dir, f.path), f.content);
  }
  const git = (...args: string[]): string => {
    const r = spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], {
      encoding: "utf8",
      env: { ...without(process.env), GIT_AUTHOR_DATE: TIME, GIT_COMMITTER_DATE: TIME },
    });
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  if (options.git !== false) {
    git("init", "-q");
    if (options.remote !== undefined) git("remote", "add", "origin", options.remote);
    git("add", "-A");
    git("commit", "-qm", "the release");
  }
  const stamp = (args: string[], env: Record<string, string> = {}) => {
    const r = spawnSync("sh", [join(dir, "deploy/stamp.sh"), ...args], {
      encoding: "utf8",
      cwd: scratch,
      env: { ...without(process.env), GIT_CEILING_DIRECTORIES: scratch, ...env },
    });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  return { dir, git, stamp };
}

/** What a shell has after `eval`-ing the assignments. */
function values(out: string): Record<string, string> {
  const names = ["RELEASE_COMMIT", "RELEASE_VERSION", "RELEASE_CREATED", "RELEASE_REPOSITORY", "RELEASE_MODEL"];
  const r = spawnSync("sh", ["-c", `eval "$1"; printf '%s\\n' ${names.map((x) => `"$${x}"`).join(" ")}`, "sh", out], { encoding: "utf8", cwd: scratch, env: without(process.env) });
  return Object.fromEntries(r.stdout.split("\n").slice(0, names.length).map((v, i) => [names[i]!, v]));
}

test("the embedded copy is the script (bun run embed)", () => {
  expect(readFileSync(STAMP_EMBEDDED_TS, "utf8")).toBe(renderStamp(readFileSync(STAMP_SH, "utf8")));
  expect(stampFiles(MODEL)[0]!.content).toBe(readFileSync(STAMP_SH, "utf8"));
});

test("a clean commit on a release tag: the version without its v, the commit's own time, the remote without its login", () => {
  const c = checkout({ remote: "https://someone:p@ss@git.example.com/acme/shop.git?token=x" });
  c.git("tag", "v1.4.0");
  const r = c.stamp(["--check", "production", "--require-tag"]);
  expect(r.err).toBe("");
  expect(values(r.out)).toEqual({
    RELEASE_COMMIT: c.git("rev-parse", "HEAD"),
    RELEASE_VERSION: "1.4.0",
    RELEASE_CREATED: "2026-01-31T09:30:00Z",
    RELEASE_REPOSITORY: "https://git.example.com/acme/shop.git",
    RELEASE_MODEL: `sha256:${MODEL}`,
  });
});

test("the login is dropped from every form of address, and the rest is kept", () => {
  for (const [remote, kept] of [
    ["ssh://git@git.example.com:22/acme/shop.git", "ssh://git.example.com:22/acme/shop.git"],
    ["git@git.example.com:acme/shop.git", "git.example.com:acme/shop.git"],
    ["https://ghp_token@git.example.com/@scope/shop", "https://git.example.com/@scope/shop"],
    ["https://git.example.com/acme/shop.git", "https://git.example.com/acme/shop.git"],
  ] as const) {
    expect(values(checkout({ remote }).stamp([]).out).RELEASE_REPOSITORY).toBe(kept);
  }
});

test("past a tag, production is allowed unless a release tag is required", () => {
  const c = checkout();
  c.git("tag", "v1.4.0");
  c.git("commit", "-qm", "more", "--allow-empty");
  expect(values(c.stamp(["--check", "production"]).out).RELEASE_VERSION).toMatch(/^1\.4\.0-1-g[0-9a-f]+$/);
  const r = c.stamp(["--check", "production", "--require-tag"]);
  expect([r.status, r.out]).toEqual([1, ""]);
  expect(r.err).toContain("requireReleaseTag");
});

test("uncommitted changes, a new file among them, never go to production and may go elsewhere", () => {
  for (const change of [(c: Checkout) => writeFileSync(join(c.dir, "new.txt"), "x"), (c: Checkout) => writeFileSync(join(c.dir, "deploy/stamp.model"), "model=\n")]) {
    const c = checkout();
    c.git("tag", "v1.4.0");
    // A setting of the person's own that hides new files hides none here.
    c.git("config", "status.showUntrackedFiles", "no");
    change(c);
    const r = c.stamp(["--check", "production"], { RELEASE_VERSION: "1.4.0" });
    expect([r.status, r.out]).toEqual([1, ""]);
    expect(r.err).toContain("uncommitted changes (version 1.4.0-dirty): that never goes to production");
    expect(values(c.stamp(["--check", "staging"]).out).RELEASE_VERSION).toBe("1.4.0-dirty");
    // A named commit is what is built, so the working tree does not matter.
    expect(values(c.stamp(["--check", "production", "--commit", "v1.4.0"]).out).RELEASE_VERSION).toBe("1.4.0");
  }
});

test("without git, the values are the ones passed in, or it stops", () => {
  const c = checkout({ git: false });
  const given = { RELEASE_COMMIT: "a".repeat(40), RELEASE_VERSION: "1.4.0", RELEASE_CREATED: "2026-01-31T09:30:00Z", RELEASE_REPOSITORY: "https://t0ken@git.example.com/x" };
  expect(values(c.stamp(["--check", "production", "--require-tag"], given).out)).toEqual({ ...given, RELEASE_REPOSITORY: "https://git.example.com/x", RELEASE_MODEL: `sha256:${MODEL}` });
  for (const bad of [
    {},
    { ...given, RELEASE_COMMIT: "" },
    { ...given, RELEASE_COMMIT: "abc1234" },
    { ...given, RELEASE_COMMIT: `${"a".repeat(40)}\nx` },
    { ...given, RELEASE_VERSION: "unknown" },
    { ...given, RELEASE_VERSION: "1.4.0-dirty" },
    { ...given, RELEASE_CREATED: "today" },
  ]) {
    const r = c.stamp(["--check", "production"], bad as Record<string, string>);
    expect([bad, r.status, r.out]).toEqual([bad, 1, ""]);
    expect(r.err).not.toBe("");
  }
  expect(c.stamp(["--check", "production", "--require-tag"], { ...given, RELEASE_VERSION: "1.4.0-3-gabcdef1" }).status).toBe(1);
});

test("a checkout with no commit yet, or a commit it does not have, stops", () => {
  const c = checkout({ git: false });
  c.git("init", "-q");
  expect(c.stamp([]).status).toBe(1);
  expect(checkout().stamp(["--commit", "no-such"]).err).toContain("no-such is not a commit");
  expect(checkout().stamp(["--commit", "--help"]).status).toBe(1);
});

test("a hostile tag, branch, system name and remote are text and nothing more", () => {
  const tag = "v1.0';touch${IFS}pwned;`touch${IFS}pwned`$(touch${IFS}pwned)\"";
  const c = checkout({ remote: "https://git.example.com/$(touch pwned)'\";touch pwned;" });
  c.git("checkout", "-q", "-b", "x;$(touch${IFS}pwned)'\"");
  c.git("tag", tag);
  const got = values(c.stamp(["--check", "production", "--require-tag"]).out);
  expect(got.RELEASE_VERSION).toBe(tag.slice(1));
  expect(got.RELEASE_REPOSITORY).toBe("https://git.example.com/$(touch pwned)'\";touch pwned;");

  const system = "acme::Sh\"op\\n\n$(touch pwned)`touch pwned`'%s";
  const info = c.stamp(["build-info", "--check", "production", "--system", system, "--app", "a::B.c", "--owner", ""]);
  expect(JSON.parse(info.out)).toEqual({
    system: system.replace("\n", ""),
    app: "a::B.c",
    source: got.RELEASE_REPOSITORY,
    revision: got.RELEASE_COMMIT,
    version: got.RELEASE_VERSION,
    created: "2026-01-31T09:30:00Z",
    model: `sha256:${MODEL}`,
    metamodelVersion: expect.stringMatching(/^\d+\.\d+$/),
    managedBy: "metaobjects",
  });
  for (const at of [c.dir, scratch, join(c.dir, "deploy")]) expect(existsSync(join(at, "pwned"))).toBe(false);
});

test("build-info of a named commit reads the model that commit has", () => {
  const c = checkout();
  const first = c.git("rev-parse", "HEAD");
  writeFileSync(join(c.dir, "deploy/stamp.model"), "model=sha256:other\nmetamodelVersion=9.9\n");
  c.git("commit", "-qam", "a new model");
  expect(JSON.parse(c.stamp(["build-info", "--system", "s", "--commit", first]).out).model).toBe(`sha256:${MODEL}`);
  expect(JSON.parse(c.stamp(["build-info", "--system", "s"]).out).model).toBe("sha256:other");
});

test("show file prints the record, from the file or its directory", () => {
  const c = checkout();
  writeFileSync(join(c.dir, "build-info.json"), '{"version":"1"}\n');
  expect(c.stamp(["show", "file", c.dir]).out).toBe('{"version":"1"}\n');
  expect(c.stamp(["show", "file", join(c.dir, "build-info.json")]).out).toBe('{"version":"1"}\n');
  expect(c.stamp(["show", "file", join(c.dir, "deploy")]).status).toBe(1);
  expect(c.stamp(["show"]).status).toBe(1);
});

/** docker, standing in: what each `image inspect` format prints, and whether a pull works. */
function docker(facts: { version?: string; revision?: string; model?: string; digests?: string; pull?: boolean }): Record<string, string> {
  const bin = join(scratch, `bin-${n++}`);
  mkdirSync(bin);
  writeFileSync(
    join(bin, "docker"),
    `#!/bin/sh
case "$1 $2 $*" in
  pull*) exit ${facts.pull === false ? 1 : 0} ;;
  *image.version*) echo '${facts.version ?? ""}' ;;
  *image.revision*) echo '${facts.revision ?? ""}' ;;
  *metaobjects.model*) echo '${facts.model ?? ""}' ;;
  *RepoDigests*) printf '${facts.digests ?? ""}' ;;
  *.Id*) echo 'sha256:theid' ;;
esac
`,
  );
  chmodSync(join(bin, "docker"), 0o755);
  return { PATH: `${bin}:${process.env.PATH}` };
}

test("pin gives the image's digest under its own name, or its id when no registry has it", () => {
  const c = checkout({ git: false });
  const digests = `mirror.example.com/shop@${DIGEST}\\nreg.example.com:5000/shop@${DIGEST}\\n`;
  const pin = (image: string, facts: Parameters<typeof docker>[0]) => c.stamp(["pin", image], docker(facts));
  expect(pin("reg.example.com:5000/shop:1.4.0", { digests }).out).toBe(`reg.example.com:5000/shop@${DIGEST}\n`);
  expect(pin("reg.example.com:5000/shop", { digests }).out).toBe(`reg.example.com:5000/shop@${DIGEST}\n`);
  expect(pin(`shop@${DIGEST}`, {}).out).toBe(`shop@${DIGEST}\n`);
  const local = pin("shop:1.4.0", { pull: false });
  expect(local.out).toBe("sha256:theid\n");
  expect(local.err).toContain("the copy already on this Docker host is used");
});

test("pin refuses an image built with uncommitted changes for production, and an untagged one where a tag is required", () => {
  const c = checkout({ git: false });
  const pin = (args: string[], facts: Parameters<typeof docker>[0]) => c.stamp(["pin", ...args, "shop:x"], docker({ model: "a", ...facts }));
  expect(pin(["--check", "production"], { version: "1.4.0-dirty" }).err).toContain("never goes to production");
  expect(pin(["--check", "staging"], { version: "1.4.0-dirty" }).status).toBe(0);
  expect(pin(["--check", "production"], { version: "1.4.0-2-gabcdef1" }).status).toBe(0);
  for (const version of ["1.4.0-2-gabcdef1", ""]) expect(pin(["--check", "production", "--require-tag"], { version }).status).toBe(1);
  expect(pin(["--check", "production", "--require-tag"], { version: "1.4.0" }).status).toBe(0);
  // A date tag is hexadecimal too, and is no commit.
  expect(pin(["--check", "production", "--require-tag"], { version: "20260131", revision: "ab".repeat(20) }).status).toBe(0);
  expect(pin(["--check", "production", "--require-tag"], { version: "abcdef1-dirty", revision: `abcdef1${"0".repeat(33)}` }).status).toBe(1);
  expect(pin(["--check", "production", "--require-tag"], { version: "abcdef1", revision: `abcdef1${"0".repeat(33)}` }).status).toBe(1);
  // A base image's version label names no tag of this release.
  expect(pin(["--check", "production", "--require-tag"], { version: "24.04", model: "" }).status).toBe(1);
  expect(pin(["--check", "production"], { version: "", model: "" }).err).toContain("uncommitted changes in it cannot be ruled out");
});

test("a model hash passed in is the release's own, over the file beside the script", () => {
  const c = checkout({ git: false });
  const given = { RELEASE_COMMIT: "ab".repeat(20), RELEASE_VERSION: "1.4.0", RELEASE_CREATED: "2026-01-31T09:30:00Z" };
  expect(values(c.stamp([], given).out)["RELEASE_MODEL"]).toBe(`sha256:${MODEL}`);
  expect(values(c.stamp([], { ...given, RELEASE_MODEL: "sha256:feed" }).out)["RELEASE_MODEL"]).toBe("sha256:feed");
  const record = c.stamp(["build-info", "--system", "s"], { ...given, RELEASE_MODEL: "" });
  expect(JSON.parse(record.out)).not.toHaveProperty("model");
});

/** docker with one container, whose facts are printed as docker's own %q prints them. */
function container(facts: string): Record<string, string> {
  const bin = join(scratch, `show-${n++}`);
  mkdirSync(bin);
  writeFileSync(join(bin, "facts"), facts);
  writeFileSync(join(bin, "docker"), `#!/bin/sh\ncase "$1 $*" in\n  ps*--all*project=shop*) echo shop-api-1 c1 ;;\n  inspect*) cat "$(dirname "$0")/facts" ;;\nesac\n`);
  chmodSync(join(bin, "docker"), 0o755);
  return { PATH: `${bin}:${process.env["PATH"]}` };
}

test("show compose prints each container's record, including stopped ones, and none of its other variables", () => {
  const c = checkout({ git: false });
  const label = (name: string, value: string): string => `label:${name}=${JSON.stringify(value)}`;
  const identity = [label("dev.metaobjects.system", "acme::Shop$(touch pwned)\n  version       9.9"), label("dev.metaobjects.app", "acme::Shop.api"), label("dev.metaobjects.environment", "Production")];
  const tail = ['image="shop@sha256:cd"', 'id="sha256:theid"', 'deployed="2026-01-31T12:00:00Z"', 'started="2026-02-01T00:00:00Z"', 'env:"DB_PASSWORD=hunter2"', 'env:"RELEASE_DEPLOY_COMMIT=abc"'];
  const oci = [label("org.opencontainers.image.version", "1.4.0"), label("org.opencontainers.image.revision", "abc"), label("dev.metaobjects.model", "sha256:feed")];
  const full = c.stamp(["show", "compose", "shop"], container([...identity, ...oci, 'state="running"', ...tail].join("\n")));
  expect(full.err).toBe("");
  expect(full.out).toContain("shop-api-1\n");
  expect(full.out).not.toContain("(stopped)");
  expect(full.out).toMatch(/^ {2}version +1\.4\.0$/m);
  expect(full.out).toMatch(/^ {2}model +sha256:feed$/m);
  expect(full.out).toMatch(/^ {2}deployed +2026-01-31T12:00:00Z$/m);
  expect(full.out).toMatch(/^ {2}started +2026-02-01T00:00:00Z$/m);
  expect(full.out).toMatch(/^ {2}image +shop@sha256:cd$/m);
  expect(full.out.match(/^ {2}version /gm)).toHaveLength(1);
  expect(full.out).toMatch(/^ {2}source +\(not recorded/m);
  expect(full.out).not.toContain("hunter2");
  expect(existsSync(join(scratch, "pwned"))).toBe(false);

  const stopped = c.stamp(["show", "compose", "shop"], container([...identity, ...oci, 'state="exited"', ...tail].join("\n")));
  expect(stopped.status).toBe(0);
  expect(stopped.out).toContain("shop-api-1 (stopped)\n");
  expect(stopped.out).toMatch(/^ {2}version +1\.4\.0$/m);
  expect(stopped.out).toMatch(/^ {2}started +2026-02-01T00:00:00Z$/m);

  const created = c.stamp(["show", "compose", "shop"], container([...identity, ...oci, 'state="created"', 'image="shop@sha256:cd"', 'id="sha256:theid"', 'deployed="2026-01-31T12:00:00Z"', 'started="0001-01-01T00:00:00Z"'].join("\n")));
  expect(created.status).toBe(0);
  expect(created.out).toContain("shop-api-1 (stopped)\n");
  expect(created.out).not.toMatch(/^ {2}started /m);

  const foreign = c.stamp(["show", "compose", "shop"], container([...identity, 'state="running"', ...tail].join("\n")));
  expect(foreign.out).toMatch(/^ {2}model +\(not recorded: build\.sh did not build this image/m);

  const none = c.stamp(["show", "compose", "other"], container(""));
  expect({ status: none.status, err: none.err }).toEqual({ status: 1, err: "stamp.sh: no container of Compose project other on this Docker host\n" });
});

test.skipIf(spawnSync("shellcheck", ["--version"]).status !== 0)("shellcheck reads the script as POSIX sh and finds nothing", () => {
  const r = spawnSync("shellcheck", ["--shell=sh", "--severity=style", STAMP_SH], { encoding: "utf8" });
  expect({ status: r.status, out: r.stdout }).toEqual({ status: 0, out: "" });
});

test("a digest setting that is no digest is refused", () => {
  const app = { name: "api", resolutionKey: () => "api" } as never;
  expect(imageDigest(new Map([["digest", { value: DIGEST }]]), app)).toBe(DIGEST);
  expect(imageDigest(new Map(), app)).toBeUndefined();
  expect(() => imageDigest(new Map([["digest", { value: "1.4.0" }]]), app)).toThrow(StampError);
});
