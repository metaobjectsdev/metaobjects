// The release tag gate, exercised against throwaway repositories.
//
// `scripts/finish-release.mjs` decides whether `v<version>` is cut, and the website's
// Pages deploy RESOLVES that tag, clones the tree and publishes what it finds. So every
// refusal in it is the difference between metaobjects.dev stating the release and
// metaobjects.dev stating something that never shipped. Until this file it had zero
// automated tests and ran in no lane — a code review found eight defects in 172 lines,
// which is the measure of what an untested release gate can hide. Each case below maps
// to one of those, so a regression fails here rather than on release day.
//
// ── Why a fixture repository, and why the script is COPIED into it ─────────────
//
// The script computes its repo root from its OWN location
// (`resolve(dirname(fileURLToPath(import.meta.url)), "..")`), which is the right thing
// for a release tool — there is no flag or environment variable that could point it at
// the wrong tree. So the test copies the real file, byte for byte, beside a fixture
// repository instead of teaching the production script a test-only escape hatch. The
// copy is made from `scripts/finish-release.mjs` on every run, so it cannot drift.
//
// The fixture is a PAIR — a bare `origin` and a working repository pushed to it —
// because half of gate 1 and all of gate 2 are claims about `origin`: that HEAD matches
// it, that the fetch which justifies saying so actually succeeded, and that the tag is
// free there as well as locally. A single-repository fixture would pass all of that
// without testing any of it.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fakeGhDir, fullRun, type Job } from "./lib/fake-gh.js";

// Most tests here build a git repository and run the script against it: a few dozen processes,
// which a busy CI runner can take longer than bun's default 5 s to start.
setDefaultTimeout(30_000);

const REPO = resolve(import.meta.dirname, "..");
const SCRIPT = readFileSync(resolve(REPO, "scripts/finish-release.mjs"), "utf8");
// A real copy, not a stub: the Maven coordinate is derived here, and the whole point of the
// module is that ONE derivation serves four scripts. Stubbing it would let this suite pass
// while the shipped derivation was wrong — which is the defect the module exists for.
const MAVEN_COORD = readFileSync(resolve(REPO, "scripts/maven-coordinate.mjs"), "utf8");
// Gate 0 asks the eject release gate, and the fixture ships the real one for the same reason.
const EJECT_GATE = readFileSync(resolve(REPO, "scripts/eject-release-gate.mjs"), "utf8");
// Gate 1b asks the answers release gate, which reads the test run through check-release-ci.
const ANSWERS_GATE = Object.fromEntries(
  ["answers-release-gate.mjs", "check-release-ci.mjs", "check-release-tag.mjs", "lib/release-ci.mjs"]
    .map((s) => [`scripts/${s}`, readFileSync(resolve(REPO, "scripts", s), "utf8")]));
// Gate 1's branch rule, shared with release.mjs — the real module, for the same reason.
const RELEASE_BRANCH = readFileSync(resolve(REPO, "scripts/lib/release-branch.mjs"), "utf8");
const EJECT_MANIFEST = "fixtures/generator-registry-conformance/registry.json";
/** The shared file as the release branch leaves it: nothing pending. */
const EJECT_CLEAR = `${JSON.stringify({ eject: { pending: [] } })}\n`;

const created: string[] = [];
/** A `gh` that reports one green run with these jobs. */
const fakeGh = (jobs: readonly Job[]): string => {
  const dir = fakeGhDir(jobs);
  created.push(dir);
  return dir;
};
afterAll(() => { for (const d of created) rmSync(d, { recursive: true, force: true }); });

type Coords = { npm: string; pypi: string; nuget: string; maven: string };

/** The release every fixture describes unless a case says otherwise. */
const RELEASE = "0.24.6";
const SHIPPED: Coords = { npm: "0.24.6", pypi: "0.24.6", nuget: "0.24.6", maven: "7.24.6" };

/**
 * The two llms mirrors, shaped like the real ones: a leading `> …` summary blockquote,
 * some prose that names no registry, and an `## Implementations` heading that repeats
 * every coordinate. Gate 5 reads the summary and the claim lines separately, and the
 * whole point is that they can disagree.
 *
 * The summary's WORDS are deliberately not the real ones. Gate 5 used to find the line
 * by the prefix `"> A cross-language"`, which quietly tied a release gate to the opening
 * sentence of the pitch — and FR-042 rewrote that sentence. It is found by POSITION now
 * (the first blockquote, where llms.txt convention puts the summary), so this fixture
 * proves the lookup survives a rewrite instead of pinning the old prose.
 */
function llms(c: Coords, extra = ""): string {
  return [
    "# MetaObjects",
    "",
    `> One typed model of your app, in five languages. Apache 2.0. Shipping at \`${c.npm}\` on npm and \`${c.maven}\` on Maven Central.`,
    "",
    "The metamodel is the durable spine; generated code is the disposable artifact.",
    extra,
    "",
    `## Implementations (npm \`${c.npm}\` · PyPI \`${c.pypi}\` · NuGet \`${c.nuget}\` · Maven Central \`${c.maven}\`)`,
    "",
  ].join("\n");
}

type Spec = {
  /** What the committed payload SAYS shipped. */
  payload?: Partial<Coords>;
  /** What each port's own manifest reads — the discriminator that makes `--sat-out` safe. */
  manifest?: Partial<Coords>;
  /** The Rust workspace version, which the payload does not carry. */
  crates?: string;
  /** Whole-file body for both mirrors. Defaults to one consistent with `payload`. */
  llms?: string;
  /** Extra tags to create locally before the run (gate 6's tag line). Each is cut on its
   *  own commit stamping `cli/package.json` at the tag's own version, because that
   *  agreement is what identifies the npm release line. */
  tags?: string[];
  /** Per-tag override of the stamped `cli` version, for a tag that must NOT read as the
   *  npm line (the JVM `v7.20.12` ships cli `0.20.11`). */
  tagCli?: Record<string, string>;
  /** Files the tree deliberately does NOT carry (gate 4 / gate 5). */
  omit?: string[];
  /** Verbatim overrides, applied last. */
  files?: Record<string, string>;
  /** Delete the bare origin after pushing, so `git fetch` fails (gate 1). */
  breakOrigin?: boolean;
  /** The jobs of the green test run `gh` reports; a full passing run unless a case says otherwise. */
  jobs?: readonly Job[];
};

type Fixture = {
  work: string;
  origin: string;
  run: (...args: string[]) => { code: number; out: string };
  git: (repo: string, ...args: string[]) => string;
};

function git(repo: string, ...args: string[]): string {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return (r.stdout ?? "").trim();
}

function makeRepo(spec: Spec = {}): Fixture {
  const base = mkdtempSync(join(tmpdir(), "mo-finish-release-"));
  created.push(base);
  const work = join(base, "work");
  const origin = join(base, "origin.git");

  const payload: Coords = { ...SHIPPED, ...spec.payload };
  const manifest: Coords = { ...SHIPPED, ...spec.manifest };
  const mirror = spec.llms ?? llms(payload);
  const crates = spec.crates ?? manifest.npm;

  const files: Record<string, string> = {
    "examples/showcase/site-payload.json":
      `${JSON.stringify({ registries: { ...payload, metamodel: "0.13" }, snippets: {} }, null, 2)}\n`,
    "server/typescript/packages/cli/package.json":
      `${JSON.stringify({ name: "@metaobjectsdev/cli", version: manifest.npm }, null, 2)}\n`,
    "server/python/pyproject.toml":
      `[project]\nname = "metaobjects"\nversion = "${manifest.pypi}"\n`,
    "server/csharp/Directory.Build.props":
      `<Project>\n  <PropertyGroup>\n    <Version>${manifest.nuget}</Version>\n  </PropertyGroup>\n</Project>\n`,
    // `<modelVersion>` comes first in the real pom, exactly as here: the manifest regex
    // must anchor on `<version>` and not be satisfied by the `4.0.0` above it.
    "server/java/pom.xml":
      `<project>\n  <modelVersion>4.0.0</modelVersion>\n  <version>${manifest.maven}</version>\n</project>\n`,
    "server/rust/Cargo.toml":
      `[workspace.package]\nversion = "${crates}"\n`,
    "scripts/site-inject-ci.mjs": "// deploy entrypoint (stub)\n",
    "scripts/site/inject.mjs": "// imported by the entrypoint (stub)\n",
    "site-reference/index.html": "<!doctype html><title>reference</title>\n",
    "docs/llms/llms.txt": mirror,
    "docs/llms/llms-full.txt": mirror,
    [EJECT_MANIFEST]: EJECT_CLEAR,
    // Language guides: the default fixture carries them so gate 5b passes for
    // every test that does not specifically override or omit a guide.
    "docs/ports/typescript.md": `# TypeScript port\n\nThe reference implementation. Published to npm at \`${manifest.npm}\` as 13 packages.\n`,
    "docs/ports/csharp.md": `# C# port\n\nPublished to [NuGet](https://www.nuget.org/packages/MetaObjects) at \`${manifest.nuget}\` — five packages.\n\n\`\`\`xml\n<PackageReference Include="MetaObjects.AspNetCore" Version="${manifest.nuget}" />\n<PackageReference Include="MetaObjects.AspNetCore" Version="${manifest.nuget}" />\n\`\`\`\n`,
    "docs/ports/rust.md": `# Rust port\n\nThe four crates are published on crates.io (since 1.3.0; ${crates} is the latest).\n\nAnother mention: ${crates} is the latest.\n`,
    "docs/ports/java.md": `# Java port\n\nSet \`${"metaobjects.version"}\` to the current Maven Central release (\`${manifest.maven}\`).\n\n\`\`\`xml\n<metaobjects.version>${manifest.maven}</metaobjects.version>\n\`\`\`\n\njava -jar metaobjects-codegen-spring-${manifest.maven}-cli.jar gen\n<dependency org="com.metaobjects" name="metaobjects-codegen-spring" rev="${manifest.maven}"/>\n`,
    "docs/ports/kotlin.md": `# Kotlin port\n\n<properties>\n  <metaobjects.version>${manifest.maven}</metaobjects.version>\n</properties>\n`,
    "server/java/README.md": `# Java\n\n\`\`\`xml\n<dependency>\n  <groupId>com.metaobjects</groupId>\n  <version>${manifest.maven}</version>\n</dependency>\n<dependency>\n  <groupId>com.metaobjects</groupId>\n  <version>${manifest.maven}</version>\n</dependency>\n\`\`\`\n`,
    ...spec.files,
  };
  for (const rel of spec.omit ?? []) delete files[rel];

  spawnSync("git", ["init", "-b", "main", "--quiet", work], { encoding: "utf8" });
  spawnSync("git", ["init", "--bare", "-b", "main", "--quiet", origin], { encoding: "utf8" });
  // `core.hooksPath` off: this repository points it at `.githooks`, whose pre-commit
  // guard scans staged lines and whose pre-push runs a TypeScript typecheck. Neither has
  // anything to say about a fixture, and both would make these tests depend on the
  // developer's checkout.
  //
  // `fetch.pruneTags` off is not cosmetic. It is git's default, but this maintainer's
  // GLOBAL config turns it on — and with it on, gate 1's own `git fetch origin` deletes
  // any local tag origin does not have. Four of these tests silently lost the state they
  // were setting up and passed the gate they meant to trip. A fixture must describe git's
  // documented defaults, not whatever the operator happens to have configured.
  //
  // (For the record, the production script is unharmed by that setting: pruning a stray
  // local tag before gate 2 reads it makes the tag free, so a re-run after a failed push
  // proceeds and re-cuts it on the current tree instead of printing gate 2's recovery
  // advice. That is the same end state, reached quietly.)
  for (const [k, v] of Object.entries({
    "user.name": "Fixture", "user.email": "fixture@example.invalid",
    "core.hooksPath": "/dev/null", "commit.gpgsign": "false", "tag.gpgsign": "false",
    "fetch.prune": "false", "fetch.pruneTags": "false",
  })) git(work, "config", k, v);

  // The script under test lives INSIDE the tree it reasons about, so it is committed
  // like any other file — otherwise gate 1 would report the fixture dirty.
  for (const [rel, body] of Object.entries({
    ...files,
    "scripts/finish-release.mjs": SCRIPT,
    "scripts/maven-coordinate.mjs": MAVEN_COORD,
    "scripts/eject-release-gate.mjs": EJECT_GATE,
    ...ANSWERS_GATE,
    "scripts/lib/release-branch.mjs": RELEASE_BRANCH,
  })) {
    const full = join(work, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, body);
  }
  git(work, "add", "-A");
  git(work, "commit", "--quiet", "-m", "fixture");
  git(work, "remote", "add", "origin", origin);
  git(work, "push", "--quiet", "-u", "origin", "main");
  // A prior release tag must name a tree that AGREES with it. The site deploy — and the
  // gate that mirrors it — identifies the npm release line by the intrinsic property that
  // a tag `vX.Y.Z` ships `cli/package.json` at X.Y.Z, NOT by a version prefix (a prefix
  // goes stale silently at a major: `v0.*` kept resolving v0.25.0 after the 1.0 cut and
  // passed green forever). Tagging every version at one commit made every tag disagree
  // with itself, so the fixture gives each its own commit and returns to the release tree.
  // `tagCli` overrides the stamped version for a tag that must NOT count as the npm line —
  // the real `v7.20.12` is the JVM line and ships cli `0.20.11`, which is why it is skipped.
  const cliRel = "server/typescript/packages/cli/package.json";
  const cliPath = join(work, cliRel);
  const releaseCli = readFileSync(cliPath, "utf8");
  const tags = spec.tags ?? [];
  for (const t of tags) {
    const stamped = spec.tagCli?.[t] ?? t.replace(/^v/, "");
    writeFileSync(cliPath,
      `${JSON.stringify({ name: "@metaobjectsdev/cli", version: stamped }, null, 2)}\n`);
    // --allow-empty: a tag naming the version being cut (gate 2's local-only case) stamps
    // a value the tree already has, and "nothing to commit" is an error, not a no-op.
    git(work, "commit", "--quiet", "-a", "--allow-empty", "-m", `prior release ${t}`);
    git(work, "tag", t);
  }
  if (tags.length > 0) {
    writeFileSync(cliPath, releaseCli);
    git(work, "commit", "--quiet", "-a", "--allow-empty", "-m", "back to the release tree");
    git(work, "push", "--quiet", "origin", "main");
  }
  if (spec.breakOrigin === true) rmSync(origin, { recursive: true, force: true });

  return {
    work, origin, git,
    run: (...args) => {
      const r = spawnSync("node", [join(work, "scripts/finish-release.mjs"), ...args],
        { encoding: "utf8", cwd: work, env: { ...process.env, PATH: `${fakeGh(spec.jobs ?? fullRun())}:${process.env.PATH}` } });
      return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
    },
  };
}

describe("finish-release: the version argument", () => {
  test("refuses a missing version", () => {
    const r = makeRepo().run("--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("usage:");
  });

  test("refuses a non-semver version rather than deriving a Maven coordinate from it", () => {
    const r = makeRepo().run("v0.24.6", "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("usage:");
  });
});

describe("finish-release gate 0: the eject contract", () => {
  const withEject = (eject: unknown) => makeRepo({ files: { [EJECT_MANIFEST]: `${JSON.stringify({ eject })}\n` } });
  const entry = { generator: "entity", port: "typescript", assertion: "depth", gap: 3 };

  test("an entry left in the pending list is refused, before any other gate", () => {
    const r = withEject({ pending: [entry] }).run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("the eject contract does not hold yet");
    expect(r.out).toContain("1 entry is left");
    expect(r.out).not.toContain("on main, clean, synced with origin");
  });

  test("a shared file with no pending list is refused, not read as empty", () => {
    const r = withEject({}).run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("no readable eject.pending");
  });

  test("a tree with no shared file is refused, not waved through", () => {
    const r = makeRepo({ omit: [EJECT_MANIFEST] }).run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("is missing");
  });

  test("an empty list passes this gate", () => {
    const r = makeRepo().run(RELEASE, "--check");
    expect(r.out).toContain("eject contract: the pending list is empty");
  });
});

describe("finish-release gate 1b: every language has an answer", () => {
  test("a full run passes, and the gate says so", () => {
    expect(makeRepo().run(RELEASE, "--check").out).toContain("answers: a full run compared all six languages");
  });

  test("a green run that skipped a language is refused, and nothing is tagged", () => {
    const f = makeRepo({ jobs: fullRun({ rust: "skipped" }) });
    const r = f.run(RELEASE);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("rust: skipped");
    expect(f.git(f.work, "tag", "-l")).toBe("");
  });
});

describe("finish-release gate 1: the tree that will be tagged", () => {
  test("a dirty tree is refused — a tag names a COMMIT, not the disk", () => {
    const f = makeRepo();
    writeFileSync(join(f.work, "examples/showcase/site-payload.json"), "{}");
    const r = f.run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("working tree is dirty");
  });

  test("a branch other than main is refused", () => {
    const f = makeRepo();
    f.git(f.work, "checkout", "--quiet", "-b", "release-prep");
    const r = f.run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("not on main");
  });

  test("an unpushed HEAD is refused — the deploy clones the REMOTE tag", () => {
    const f = makeRepo();
    writeFileSync(join(f.work, "NOTES.md"), "unpushed\n");
    f.git(f.work, "add", "-A");
    f.git(f.work, "commit", "--quiet", "-m", "local only");
    const r = f.run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("HEAD is not origin/main");
  });

  // A maintenance branch `release/<major>.<minor>` may tag a patch on its own line; the
  // rule itself is unit-tested in scripts/test-release-branch.mjs. These cases prove the
  // script wires it: the branch is accepted, a version off its line is refused, and the
  // sync check compares against origin/<that branch>, never origin/main.
  const onMaintenance = (name: string, push = true) => {
    const f = makeRepo();
    f.git(f.work, "checkout", "--quiet", "-b", name);
    if (push) f.git(f.work, "push", "--quiet", "-u", "origin", name);
    return f;
  };

  test("a maintenance branch on the release's own line passes gate 1", () => {
    const r = onMaintenance("release/0.24").run(RELEASE, "--check");
    expect(r.out).toContain("on release/0.24, clean, synced with origin");
    expect(r.code).toBe(0);
  });

  test("a maintenance branch refuses a version off its line", () => {
    const r = onMaintenance("release/0.23").run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("cuts only 0.23.x");
    expect(r.out).not.toContain("synced with origin");
  });

  test("a maintenance branch syncs against its OWN remote, not origin/main", () => {
    const f = onMaintenance("release/0.24");
    writeFileSync(join(f.work, "NOTES.md"), "unpushed\n");
    f.git(f.work, "add", "-A");
    f.git(f.work, "commit", "--quiet", "-m", "local only");
    const r = f.run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("HEAD is not origin/release/0.24");
  });

  test("a maintenance branch never pushed is refused, not crashed on", () => {
    const r = onMaintenance("release/0.24", false).run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("HEAD is not origin/release/0.24");
  });

  // The defect: the fetch was `|| true`, so a failure left `origin/main` at a stale
  // remote-tracking ref and the very next line printed "synced with origin" having
  // verified nothing. The realistic case is the port-bump commit pushed from another
  // checkout — HEAD matches the stale ref and the tag is cut on a tree that predates it.
  test("a FAILED fetch is refused, and does not claim the tree is synced", () => {
    const r = makeRepo({ breakOrigin: true }).run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("git fetch origin failed");
    // The refusal QUOTES the claim it is declining to make, so the assertion has to be
    // on the green tick, not on the phrase.
    expect(r.out).not.toContain("on main, clean, synced with origin");
  });
});

describe("finish-release gate 2: the tag is free", () => {
  test("a tag that exists on both local and origin is refused outright", () => {
    const f = makeRepo();
    f.git(f.work, "tag", `v${RELEASE}`);
    f.git(f.work, "push", "--quiet", "origin", `v${RELEASE}`);
    const r = f.run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("never move a release tag");
  });

  // The one recoverable case, and it says so: a previous run tagged and failed to push.
  test("a tag local-only names the one safe remedy", () => {
    const f = makeRepo({ tags: [`v${RELEASE}`] });
    const r = f.run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("exists LOCALLY but not on origin");
    expect(r.out).toContain(`git tag -d v${RELEASE}`);
  });
});

describe("finish-release gate 3: the payload states what shipped", () => {
  test("a payload naming every coordinate passes", () => {
    const r = makeRepo().run(RELEASE, "--check");
    expect(r.out).toContain("payload states all four coordinates");
    expect(r.code).toBe(0);
  });

  test("a missing payload is named, not crashed on", () => {
    const r = makeRepo({ omit: ["examples/showcase/site-payload.json"] }).run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("missing");
    expect(r.out).toContain("site-payload.json");
  });

  test("an unparseable payload names the file rather than throwing a stack trace", () => {
    const r = makeRepo({ files: { "examples/showcase/site-payload.json": "{ nope\n" } })
      .run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("is not valid JSON");
    expect(r.out).not.toContain("at JSON.parse");
  });

  // ── the `--sat-out` ruling ──────────────────────────────────────────────────
  //
  // Under publish-what-changed a registry may legitimately keep its old number, so a
  // mismatch is not automatically an error. But `--sat-out` used to be offered as a
  // ready-made remedy for ANY mismatch — and the overwhelmingly likely cause of a
  // mismatch is not a sit-out, it is `bun run site:payload` not having been re-run after
  // the bump. An operator following the tool's own advice would have silenced three real
  // mismatches and cut a tag stating three versions that were never released: v0.24.5's
  // defect, reproduced by the tool written to prevent it.
  //
  // The discriminator is the port's OWN manifest. A registry that sat out has an unmoved
  // one; a payload that was not rebuilt sits beside a manifest that DID move.

  test("a STALE payload is refused and no --sat-out is offered", () => {
    // Manifests all moved to 0.24.6. The payload still reads 0.24.5 for two of them —
    // the shape of a forgotten `site:payload` rebuild.
    const r = makeRepo({
      payload: { pypi: "0.24.5", nuget: "0.24.5" },
      llms: llms(SHIPPED),
    }).run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("manifest already moved — payload is STALE");
    expect(r.out).not.toContain("--sat-out");
  });

  test("a declared --sat-out its own manifest contradicts is refused", () => {
    const r = makeRepo({ payload: { pypi: "0.24.5" }, llms: llms(SHIPPED) })
      .run(RELEASE, "--sat-out", "pypi", "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("declared --sat-out, but their own manifests say otherwise");
    expect(r.out).toContain("manifest says 0.24.6, payload says 0.24.5");
  });

  test("a GENUINE sit-out passes — manifest and payload both unmoved", () => {
    const r = makeRepo({
      payload: { pypi: "0.24.5" }, manifest: { pypi: "0.24.5" }, llms: llms(SHIPPED),
    }).run(RELEASE, "--sat-out", "pypi", "--check");
    expect(r.out).toContain("pypi sat this release out, manifests agree");
    expect(r.code).toBe(0);
  });

  test("a genuine sit-out still has to be DECLARED", () => {
    const f = makeRepo({
      payload: { pypi: "0.24.5" }, manifest: { pypi: "0.24.5" }, llms: llms(SHIPPED),
    });
    const r = f.run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("manifest agrees with the payload — may have sat out");
    expect(r.out).toContain("--sat-out pypi");
  });

  // `--sat-out --check` used to make "--check" a registry name, which was harmless only
  // because no registry is called that. It must not silently become an empty declaration
  // either — the mismatch is still unexplained and must still refuse.
  test("a following FLAG is not a --sat-out value", () => {
    const r = makeRepo({
      payload: { pypi: "0.24.5" }, manifest: { pypi: "0.24.5" }, llms: llms(SHIPPED),
    }).run(RELEASE, "--sat-out", "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).not.toContain("sat this release out, manifests agree");
    // It must refuse for the RIGHT reason. Treating "--check" as a registry name also
    // refuses — as an implausible declaration — so asserting only on the exit code
    // cannot tell the fix from the defect. The unexplained mismatch is pypi's.
    expect(r.out).toContain("the site payload does not state this release");
    expect(r.out).toContain("pypi");
  });

  // npm cannot sit out: `<version>` IS the npm version, written into every lockstep package.json
  // files by release.mjs. The accurate message used to fire only when an operator typed
  // `npm` explicitly, which nobody does, so the generic branch answered instead.
  test("an npm mismatch gets the npm-specific message, never an empty --sat-out", () => {
    const r = makeRepo({ payload: { npm: "0.24.5" }, llms: llms(SHIPPED) })
      .run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("npm cannot sit out");
    expect(r.out).toContain("bun run site:payload");
    expect(r.out).not.toContain("--sat-out ");
  });

  test("npm cannot be waived by declaring it", () => {
    const r = makeRepo({ payload: { npm: "0.24.5" }, manifest: { npm: "0.24.5" }, llms: llms(SHIPPED) })
      .run(RELEASE, "--sat-out", "npm", "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("npm cannot sit out");
  });
});

describe("finish-release gate 4: the deploy's own files are in the tree", () => {
  // The deploy runs the injector FROM the tag. Each of these fails the deploy or, worse,
  // publishes a site that renders as though nothing is wrong.
  for (const rel of [
    "scripts/site-inject-ci.mjs",
    "scripts/site/inject.mjs",
    "site-reference/index.html",
  ]) {
    test(`${rel} missing from the tree is refused`, () => {
      const r = makeRepo({ omit: [rel] }).run(RELEASE, "--check");
      expect(r.code).not.toBe(0);
      expect(r.out).toContain(`${rel} is not in the tree being tagged`);
    });
  }
});

describe("finish-release gate 5: the llms mirrors state this release", () => {
  test("mirrors naming this release pass", () => {
    const r = makeRepo().run(RELEASE, "--check");
    expect(r.out).toContain("the llms mirrors state this release");
    expect(r.code).toBe(0);
  });

  test("a mirror missing from the tree is refused, with a diagnostic not a stack trace", () => {
    const r = makeRepo({ omit: ["docs/llms/llms-full.txt"] }).run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("docs/llms/llms-full.txt is not in the tree being tagged");
    expect(r.out).not.toContain("Command failed");
  });

  test("an unrefreshed summary is refused", () => {
    const r = makeRepo({ llms: llms({ ...SHIPPED, npm: "0.24.5", maven: "7.24.5" }) })
      .run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("does not name npm 0.24.6 or Maven 7.24.6");
  });

  test("a summary refreshed for npm but not for Maven is refused", () => {
    const body = llms(SHIPPED).replace(
      "`7.24.6` on Maven Central.", "`7.24.5` on Maven Central.");
    const r = makeRepo({ llms: body }).run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("does not name Maven 7.24.6");
  });

  // Maven sat out 1.0.8 at 8.0.7. Gate 5 checked the summary for the DERIVED 8.0.8 anyway, so
  // a correct mirror was refused, and the only way through was to make the mirror lie.
  test("a summary naming a SAT-OUT Maven's unmoved coordinate passes", () => {
    const r = makeRepo({
      payload: { maven: "7.24.5" }, manifest: { maven: "7.24.5" },
      llms: llms({ ...SHIPPED, maven: "7.24.5" }),
    }).run(RELEASE, "--sat-out", "maven", "--check");
    expect(r.out).toContain("the llms mirrors state this release");
    expect(r.code).toBe(0);
  });

  test("a sat-out Maven does not excuse a summary naming neither coordinate", () => {
    const r = makeRepo({
      payload: { maven: "7.24.5" }, manifest: { maven: "7.24.5" },
      llms: llms({ ...SHIPPED, maven: "7.24.4" }),
    }).run(RELEASE, "--sat-out", "maven", "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("does not name Maven 7.24.5");
  });

  test("a mirror with no summary line at all is refused", () => {
    const r = makeRepo({ llms: "# MetaObjects\n\nno summary here\n" }).run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain(`has no "> …" summary blockquote`);
  });

  // The worse half, and the one a summary-only check leaves open: a refreshed headline
  // beside an install block that still names the previous release.
  test("a refreshed summary beside a stale claim line is refused", () => {
    const body = llms(SHIPPED).replace(
      "## Implementations (npm `0.24.6`",
      "## Implementations (npm `0.24.5`");
    const r = makeRepo({ llms: body }).run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("names a version this release did not ship");
    expect(r.out).toContain("0.24.5");
  });

  // A registry that SAT OUT still ships its previous coordinate, so a mirror stating it is
  // RIGHT. 1.0.2 was the first sit-out release after the scan widened to "any version
  // but the two shipped ones", and the gate refused mirrors that correctly read PyPI
  // `1.0.1` / NuGet `1.0.1` — the only way through was to make them lie.
  test("a sat-out registry's unmoved coordinate passes on its own claim line", () => {
    const payload: Coords = { ...SHIPPED, pypi: "0.24.5" };
    const r = makeRepo({ payload, manifest: { pypi: "0.24.5" }, llms: llms(payload) })
      .run(RELEASE, "--sat-out", "pypi", "--check");
    expect(r.out).toContain("the llms mirrors state this release");
    expect(r.code).toBe(0);
  });

  // The excuse is scoped to the registry that sat out: the same number beside npm on the
  // same line is still a stale claim, and the line naming both must not launder it.
  test("a sat-out coordinate excuses only the registry that sat out", () => {
    const payload: Coords = { ...SHIPPED, pypi: "0.24.5" };
    const body = llms(payload).replace("## Implementations (npm `0.24.6`", "## Implementations (npm `0.24.5`");
    const r = makeRepo({ payload, manifest: { pypi: "0.24.5" }, llms: body })
      .run(RELEASE, "--sat-out", "pypi", "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("names a version this release did not ship");
  });

  // The stale-version scan used to look for the `0.x.y` and `7.x.y` FAMILIES rather than
  // for "not one of the two coordinates". Both literals stop matching at 1.0.0 / 8.0.0,
  // so the gate went silently blind on the one release whose mirrors have the most to get
  // wrong — the same hardcoded 7 that MAVEN_MAJOR exists to avoid, one gate further down.
  test("a stale claim line is caught AFTER 1.0.0, where the version families change", () => {
    const coords: Coords = { npm: "1.0.1", pypi: "1.0.1", nuget: "1.0.1", maven: "8.0.1" };
    const body = llms(coords).replace("## Implementations (npm `1.0.1`", "## Implementations (npm `1.0.0`");
    const r = makeRepo({ payload: coords, manifest: coords, llms: body }).run("1.0.1", "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("names a version this release did not ship");
    expect(r.out).toContain("1.0.0");
  });

  test("a stale MAVEN claim line is caught after the JVM line moves to 8", () => {
    const coords: Coords = { npm: "1.0.1", pypi: "1.0.1", nuget: "1.0.1", maven: "8.0.1" };
    const body = llms(coords).replace("Maven Central `8.0.1`", "Maven Central `8.0.0`");
    const r = makeRepo({ payload: coords, manifest: coords, llms: body }).run("1.0.1", "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("8.0.0");
  });

  // The false-failure this deliberately avoids. A version named on a line that makes NO
  // registry claim is history, and an earlier blanket rule tripped on exactly this
  // sentence — which is correct prose in the shipped mirrors.
  test("a HISTORICAL version on a non-claim line passes", () => {
    const r = makeRepo({
      llms: llms(SHIPPED, "\n`abandoned` and `superseded` were retired in `0.24.0`.\n"),
    }).run(RELEASE, "--check");
    expect(r.out).toContain("the llms mirrors state this release");
    expect(r.code).toBe(0);
  });
});

describe("finish-release gate 5b: the language guides name this release", () => {
  const guideFiles = {
    "docs/ports/typescript.md": "# TypeScript port\n\nThe reference implementation. Published to npm at `0.24.6` as 13 packages.\n",
    "docs/ports/csharp.md": "# C# port\n\nPublished to [NuGet](https://www.nuget.org/packages/MetaObjects) at `0.24.6` — five packages.\n\n```xml\n<PackageReference Include=\"MetaObjects.AspNetCore\" Version=\"0.24.6\" />\n<PackageReference Include=\"MetaObjects.AspNetCore\" Version=\"0.24.6\" />\n```\n",
    "docs/ports/rust.md": "# Rust port\n\nThe four crates are published on crates.io (since 1.3.0; 0.24.6 is the latest).\n\nAnother mention: 0.24.6 is the latest.\n",
    "docs/ports/java.md": "# Java port\n\nSet `${metaobjects.version}` to the current Maven Central release (`7.24.6`).\n\n```xml\n<metaobjects.version>7.24.6</metaobjects.version>\n```\n\njava -jar metaobjects-codegen-spring-7.24.6-cli.jar gen\n<dependency org=\"com.metaobjects\" name=\"metaobjects-codegen-spring\" rev=\"7.24.6\"/>\n",
    "docs/ports/kotlin.md": "# Kotlin port\n\n<properties>\n  <metaobjects.version>7.24.6</metaobjects.version>\n</properties>\n",
    "server/java/README.md": "# Java\n\n```xml\n<dependency>\n  <groupId>com.metaobjects</groupId>\n  <version>7.24.6</version>\n</dependency>\n<dependency>\n  <groupId>com.metaobjects</groupId>\n  <version>7.24.6</version>\n</dependency>\n```\n",
  };

  test("guides naming this release pass", () => {
    const r = makeRepo({ files: guideFiles }).run(RELEASE, "--check");
    expect(r.out).toContain("the language guides name this release");
    expect(r.code).toBe(0);
  });

  test("a guide naming the previous release is refused with file and line", () => {
    const stale = { ...guideFiles, "docs/ports/typescript.md": guideFiles["docs/ports/typescript.md"].replace("0.24.6", "0.24.5") };
    const r = makeRepo({ files: stale }).run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("docs/ports/typescript.md:3");
    expect(r.out).toContain("names 0.24.5, but this release ships 0.24.6");
  });

  test("a Maven guide naming the previous release is refused", () => {
    const stale = { ...guideFiles, "docs/ports/java.md": guideFiles["docs/ports/java.md"].replace("7.24.6", "7.24.5") };
    const r = makeRepo({ files: stale }).run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("docs/ports/java.md");
    expect(r.out).toContain("names 7.24.5, but this release ships 7.24.6");
  });

  test("a second stale place in one file is refused with its own line number", () => {
    // csharp.md has two PackageReference lines; make the second one stale
    const stale = {
      ...guideFiles,
      "docs/ports/csharp.md": guideFiles["docs/ports/csharp.md"].replace(
        /Version="0\.24\.6" \/>\n```/,
        'Version="0.24.5" />\n```'
      ),
    };
    const r = makeRepo({ files: stale }).run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("docs/ports/csharp.md:7 names 0.24.5, but this release ships 0.24.6");
  });

  test.each([
    ["the runnable jar's file name", "metaobjects-codegen-spring-7.24.6-cli.jar", "metaobjects-codegen-spring-7.24.5-cli.jar"],
    ["the Ivy revision", 'rev="7.24.6"', 'rev="7.24.5"'],
  ])("a stale version in %s is refused", (_place, current, previous) => {
    const stale = { ...guideFiles, "docs/ports/java.md": guideFiles["docs/ports/java.md"].replace(current, previous) };
    const r = makeRepo({ files: stale }).run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("names 7.24.5, but this release ships 7.24.6");
  });

  test("a sat-out NuGet's guide names its unmoved version", () => {
    const payload: Coords = { ...SHIPPED, nuget: "0.24.5" };
    const r = makeRepo({ payload, manifest: { nuget: "0.24.5" }, llms: llms(payload) })
      .run(RELEASE, "--sat-out", "nuget", "--check");
    expect(r.out).toContain("the language guides name this release");
    expect(r.code).toBe(0);
  });

  test("crates that sat out keep their unmoved version in the Rust guide", () => {
    const r = makeRepo({ crates: "0.24.5" }).run(RELEASE, "--check");
    expect(r.out).toContain("the language guides name this release");
    expect(r.code).toBe(0);
  });

  test("a missing guide is refused with its name", () => {
    const r = makeRepo({ omit: ["docs/ports/typescript.md"] }).run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("docs/ports/typescript.md is missing");
  });

  test("a guide reworded so it no longer states a version is refused", () => {
    const reworded = { ...guideFiles, "docs/ports/typescript.md": "# TypeScript port\n\nThe reference implementation.\n" };
    const r = makeRepo({ files: reworded }).run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("docs/ports/typescript.md does not name the current release");
  });

  test("a Rust manifest with no workspace version is refused", () => {
    const r = makeRepo({ files: { "server/rust/Cargo.toml": "[workspace]\n" } }).run(RELEASE, "--check");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("server/rust/Cargo.toml states no workspace version");
  });
});

describe("finish-release gate 6: the tag the deploy will resolve", () => {
  // The deploy walks `git tag -l 'v*'` newest-first and takes the first tag whose
  // `cli/package.json` is versioned AS the tag. This mirrors that selector, so a change to
  // either is caught here rather than on a deploy nobody is watching — and the comparison
  // is NUMERIC, which a plain string sort gets wrong at every ten-fold boundary.
  //
  // It deliberately does NOT mirror a version prefix. Both sides used to filter `v0.*`,
  // which was true until the 1.0 cut and then silently resolved v0.25.0 forever: a prefix
  // match selects a stale answer instead of failing, so the gate would have passed green
  // at every future release while checking nothing.
  const cases: Array<{ existing: string[]; cutting: string; passes: boolean; why: string }> = [
    { existing: ["v0.9.0"], cutting: "0.10.0", passes: true, why: "0.10.0 is newer than 0.9.0" },
    { existing: ["v0.24.9"], cutting: "0.24.10", passes: true, why: "0.24.10 is newer than 0.24.9" },
    { existing: ["v0.10.0"], cutting: "0.9.0", passes: false, why: "0.9.0 is OLDER than 0.10.0" },
    { existing: ["v0.24.10"], cutting: "0.24.9", passes: false, why: "0.24.9 is OLDER than 0.24.10" },
    // The two cases that a `v0.*` prefix filter gets WRONG, and the reason this suite could
    // not catch the bug it shipped with: every case above lives on the 0.x line, where the
    // prefix and the intrinsic property agree, so both selectors pass all of them. Once a
    // 1.x tag exists the prefix stops seeing the newest release at all — it resolves the
    // frozen v0.25.0 and waves through a tag the deploy will never resolve.
    { existing: ["v0.25.0", "v1.1.0"], cutting: "1.0.1", passes: false,
      why: "v1.1.0 outranks it — a v0.* filter would resolve v0.25.0 and pass" },
    { existing: ["v0.25.0", "v1.0.0"], cutting: "1.0.1", passes: true,
      why: "v1.0.0 is the newest on the npm line and 1.0.1 is newer still" },
  ];
  for (const c of cases) {
    test(`cutting v${c.cutting} over ${c.existing.join(",")} ${c.passes ? "passes" : "is refused"} — ${c.why}`, () => {
      // The Maven major is npm major + 7, DERIVED — the literal `7.` this line used to
      // carry is correct only while the npm line sits on 0.x, and the 1.x cases below
      // would have failed the manifest-agreement gate for a reason that is not gate 6's.
      const [maj, ...rest] = c.cutting.split(".");
      const coords: Coords = {
        npm: c.cutting, pypi: c.cutting, nuget: c.cutting,
        maven: `${Number(maj) + 7}.${rest.join(".")}`,
      };
      const r = makeRepo({ payload: coords, manifest: coords, llms: llms(coords), tags: c.existing })
        .run(c.cutting, "--check");
      if (c.passes) {
        expect(r.out).toContain(`the site deploy will resolve v${c.cutting}`);
        expect(r.code).toBe(0);
      } else {
        expect(r.code).not.toBe(0);
        expect(r.out).toContain("the deploy would still resolve");
      }
    });
  }

  // The repository carries two tag lines and a bare `v*` sort returns v7.20.12, a tree
  // with no examples/showcase at all. What keeps the JVM line out is that its tree
  // DISAGREES with it: the real v7.20.12 ships cli 0.20.11, not 7.20.12. That is a
  // property of the tag itself, so it needs nothing maintained at the next major — unlike
  // the prefix filter this replaced, which named the npm line by a digit that expired.
  test("the JVM tag line does not count as the newest tag", () => {
    const r = makeRepo({
      tags: ["v7.20.12", "v0.24.5"],
      tagCli: { "v7.20.12": "0.20.11" },
    }).run(RELEASE, "--check");
    expect(r.out).toContain(`the site deploy will resolve v${RELEASE}`);
    expect(r.code).toBe(0);
  });
});

describe("finish-release gate 7: cutting the tag", () => {
  test("tags and pushes, naming both coordinates in the message", () => {
    const f = makeRepo();
    const r = f.run(RELEASE);
    expect(r.out).toContain(`cut and pushed v${RELEASE}`);
    expect(r.code).toBe(0);
    expect(f.git(f.work, "tag", "-l", "--format=%(contents)", `v${RELEASE}`))
      .toContain(`metaobjects ${RELEASE} / 7.${RELEASE.split(".").slice(1).join(".")}`);
    // Pushed, not merely created: the deploy clones the REMOTE tag.
    expect(f.git(f.origin, "tag", "-l")).toContain(`v${RELEASE}`);
  });

  test("tags and pushes from a maintenance branch, leaving origin/main where it was", () => {
    const f = makeRepo();
    const mainBefore = f.git(f.origin, "rev-parse", "main");
    f.git(f.work, "checkout", "--quiet", "-b", "release/0.24");
    writeFileSync(join(f.work, "NOTES.md"), "the patch\n");
    f.git(f.work, "add", "-A");
    f.git(f.work, "commit", "--quiet", "-m", "patch on the maintenance line");
    f.git(f.work, "push", "--quiet", "-u", "origin", "release/0.24");
    const r = f.run(RELEASE);
    expect(r.out).toContain(`cut and pushed v${RELEASE}`);
    expect(r.code).toBe(0);
    expect(f.git(f.origin, "rev-parse", `v${RELEASE}^{commit}`)).toBe(f.git(f.work, "rev-parse", "HEAD"));
    expect(f.git(f.origin, "rev-parse", "main")).toBe(mainBefore);
  });

  test("--check cuts nothing", () => {
    const f = makeRepo();
    expect(f.run(RELEASE, "--check").code).toBe(0);
    expect(f.git(f.work, "tag", "-l")).toBe("");
    expect(f.git(f.origin, "tag", "-l")).toBe("");
  });

  // ADR-0035 and docs/1.0-readiness.md fix the JVM coordinate at 8.0.0 when the other
  // three cut 1.0.0 — a forward major, not a continuation. A hardcoded 7 would demand
  // 7.0.0 while the manifest and Maven Central both said 8.0.0, and the only ways past
  // would be to declare Maven (which definitely published) as --sat-out or to write a
  // wrong coordinate into the payload. Both defeat the gate.
  test("1.0.0 derives Maven 8.0.0, not 7.0.0", () => {
    const coords: Coords = { npm: "1.0.0", pypi: "1.0.0", nuget: "1.0.0", maven: "8.0.0" };
    const f = makeRepo({ payload: coords, manifest: coords, llms: llms(coords) });
    const r = f.run("1.0.0");
    expect(r.out).toContain("Maven 8.0.0");
    expect(r.code).toBe(0);
    expect(f.git(f.work, "tag", "-l", "--format=%(contents)", "v1.0.0"))
      .toContain("metaobjects 1.0.0 / 8.0.0");
  });
});
