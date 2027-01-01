// A throwaway release repository: a bare `origin` and a working clone pushed to it, which hold the
// files the release gates read and a byte-for-byte copy of this repository's release scripts.
// Shared by `finish-release.test.ts` and `publish-release.test.ts`; why the scripts are copied is
// explained at the top of the first.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fakeGhDir, fullRun, type Job } from "./fake-gh.js";

const REPO = resolve(import.meta.dirname, "../..");
export const EJECT_MANIFEST = "fixtures/generator-registry-conformance/registry.json";
/** The shared file as the release branch leaves it: nothing pending. */
const EJECT_CLEAR = `${JSON.stringify({ eject: { pending: [] } })}\n`;

const created: string[] = [];
/** Delete every fixture; call it in `afterAll`. */
export const removeFixtures = (): void => { for (const d of created) rmSync(d, { recursive: true, force: true }); };
/** A `gh` that reports one green run with these jobs. */
const fakeGh = (jobs: readonly Job[]): string => {
  const dir = fakeGhDir(jobs);
  created.push(dir);
  return dir;
};

export type Coords = { npm: string; pypi: string; nuget: string; maven: string };

/** The release every fixture describes unless a case says otherwise. */
export const RELEASE = "0.24.6";
export const SHIPPED: Coords = { npm: "0.24.6", pypi: "0.24.6", nuget: "0.24.6", maven: "7.24.6" };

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
export function llms(c: Coords, extra = ""): string {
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

export type Spec = {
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

export type Fixture = {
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

export function makeRepo(spec: Spec = {}): Fixture {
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
  // like any other file — otherwise gate 1 would report the fixture dirty. Every script comes
  // along, as it is: the gates share modules, and a stub would let a wrong one pass.
  const scripts = ["scripts", "scripts/lib"].flatMap((dir) => readdirSync(join(REPO, dir))
    .filter((f) => f.endsWith(".mjs")).map((f) => `${dir}/${f}`))
    .filter((rel) => !(rel in files) && !spec.omit?.includes(rel));
  for (const [rel, body] of [...Object.entries(files), ...scripts.map((rel) => [rel, readFileSync(join(REPO, rel), "utf8")] as const)]) {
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
