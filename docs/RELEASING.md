# Releasing MetaObjects

> **Who runs releases: the owner approves the release; the workflows publish with no stored npm token.**
> npm is ending direct publishing with tokens that bypass 2FA (target January 2027, per its
> [2026-07-31 changelog](https://github.blog/changelog/2026-07-31-restricting-npm-bypass-2fa-granular-access-tokens/)).
> Locations:
> - **npm** → `.github/workflows/publish-npm.yml` with npm trusted publishing (no stored token,
>   provenance on every package). `bun run release <version>` bumps, checks, commits and pushes,
>   then STOPS and prints the manual start commands for `publish-npm.yml` on that commit: first
>   with `-f dry_run=true`, then with `-f dry_run=false`. The workflow has no tag trigger, so
>   pushing a tag publishes nothing. `bun run release <version> --finalize` is the separate
>   second command once npm is live: it checks the set is live, publishes the Rust crates, and
>   smoke-tests. Fallback when the workflow cannot run: `bun run release <version> --stage`
>   packs with bun and uploads with `npm stage publish`, then the owner approves each staged
>   package with `npm stage approve <stage-id>` (2FA, one per package, in dependency order).
>   Never use both routes for the same version.
> - **PyPI** → the `publish-python.yml` workflow with OIDC trusted publishing (no stored token
>   in the publish path; the protected `pypi` environment puts the upload behind an owner
>   approval in the Actions UI). Push a `python-v<version>` tag. Do not also `uv publish` by
>   hand — see the PyPI procedure.
> - **Maven Central** → a deploy (push a `java-v<maven-version>` tag, `publish-java.yml` signs
>   and deploys from repo secrets; or locally `~/.m2/settings.xml` (server ids `central` +
>   `gpg-credentials`) + the local GPG signing key and `mvn -Prelease deploy` from
>   `server/java`) UPLOADS the signed bundle and STOPS at validated: `autoPublish` is `false`
>   and `waitUntil` is `validated`, so the owner presses **Publish** on the deployment in the
>   Sonatype Central Portal before anything is live. `finish-release` runs after that.
>   One route per version, never both.
> - **NuGet** → keyless OIDC via the `publish-csharp.yml` workflow: `gh workflow run
>   publish-csharp.yml` (or push a `csharp-v<version>` tag).
> - **crates.io** → `bun run release <version> --finalize` publishes the four Rust crates after
>   the npm packages are approved and live, with the token `cargo login` stores. See
>   [Releasing the Rust crates to crates.io](#releasing-the-rust-crates-to-cratesio).
>
> Run network commands via the sandbox-disabled shell. **Publish what changed; converge the
> number when you do (standing policy since 0.24.5, replacing the version-parity rule of
> 0.20.13):** a registry publishes only when it has a changed product file, and when it does it
> adopts the **current shared `minor.patch`** — skipping the numbers it sat out. npm / PyPI /
> NuGet / crates.io on `<M>.<m>.<p>`, Maven on `<M+7>.<m>.<p>` — only the MAJOR differs, and the offset is
> permanent (`scripts/maven-coordinate.mjs` is the single derivation; every script imports it).
> Concretely: npm `0.25.0` is Maven `7.25.0`, and npm `1.0.0` is Maven **`8.0.0`**. Do not type
> a literal `7.` anywhere — at the 1.0 cut it asks Central for a version BELOW the last release.
> Two carve-outs: the **13 npm packages still move atomically with each other** (they
> cross-depend — that is intra-npm lockstep and it is unchanged), and a change to
> `expected-registry.json` / `metamodelVersion` **forces all five**, because that is the
> cross-port contract — whatever the release's level, so a vocabulary-adding PATCH publishes
> all five too (ADR-0035 Amendment 5). The rest of this doc is the per-registry procedure.

## Step 0 (all registries): scan for unmerged work before you cut

Run this **first**, before the CHANGELOG is even written:

```bash
git fetch origin -q
for b in $(git branch -a --no-merged origin/main --format='%(refname)' | grep -v HEAD); do
  d=$(git log -1 --format=%ct "$b" 2>/dev/null); [ -z "$d" ] && continue
  age=$(( ( $(date +%s) - d ) / 86400 ))
  [ "$age" -le 14 ] && printf "%3sd  %s  %s\n" "$age" "$(git log -1 --format=%h "$b")" "${b#refs/}"
done | sort -n
```

The recency filter is load-bearing: a bare `git branch -a --no-merged` returns ~100 branches here
(abandoned spikes, `worktree-agent-*` artifacts, old release branches). A wall that size gets
skimmed, which defeats the check — so bound it to what could plausibly belong in this cut.

Decide explicitly for every branch the scan returns: merge it into this cut, or state why it waits.
Note that `no-mistakes/*` branches are usually gate replays of work already on `main` — confirm
rather than assume. Do not skip past the list.

**The previous maintenance branch is on `main` (minor and major cuts).** Before a minor or
major is cut, every commit on the previous `release/<major>.<minor>` maintenance branch must be
an ancestor of `main`. Otherwise a fix shipped as a patch from that branch is missing from the
new line. Check it by hand while writing the CHANGELOG:

```bash
git fetch origin -q
git merge-base --is-ancestor origin/release/<M>.<m> origin/main && echo merged || git log --oneline origin/main..origin/release/<M>.<m>
```

`scripts/release.mjs` enforces it in its preflight: cutting `X.Y.0` (or an RC of it) is refused
while the highest `release/<M>.<m>` below `X.Y` on origin holds a commit `HEAD` does not. A patch
is not gated. To clear it, merge the maintenance branch into `main` by PR (see "Then bring the
branch to `main`" in the maintenance-branch section).

**Green `local-ci` on `HEAD` (every `scripts/release.mjs` cut).** PR checks run `ts-slow` only when a
pull request selects the `ts` port, and two pull requests that each pass can still break `main`
together, so a failure on `main` can sit red while every PR stays green. Right after the branch checks and
before anything is written, `scripts/release.mjs` runs the SAME check the publish workflows run
(`scripts/check-release-ci.mjs`): `local-ci` must be green on `HEAD`'s exact commit, or on a green
ancestor when every commit after it changes only released version strings and release notes — which
is what lets a re-run after a partial staging work, since the release commit this script makes is
such a version commit and cannot have its own finished run. It refuses on failure, cancellation, a
still-running run with no version-only ancestor to walk to, and an unreadable answer from GitHub,
with no bypass flag. It applies to every version
`scripts/release.mjs` publishes (private-registry candidates via `scripts/prerelease.mjs` are
separate). Because `local-ci` triggers automatically on pushes to `main` only, a commit on a
`release/<major>.<minor>` maintenance branch has no automatic run — dispatch one and wait for it to
pass:

```bash
gh workflow run local-ci.yml --ref <branch> -f tier=full
```

**The publish workflows make the same check** before they build anything
(`scripts/check-release-ci.mjs`), on a tag push and on a manual run. `local-ci` must be green on the
commit being published. The version commits a release adds have no finished run of their own, so a
green parent also counts, for up to three commits, when every commit after it changes only:

- the released version strings, from the old release version to the new one
- `CHANGELOG.md`, `changelog.d/` and `examples/showcase/site-payload.json`

Any other change, a merge commit, or a failed run on the commit itself is refused. Then dispatch a
full run on that commit as above, wait for it to pass, and re-run the publish workflow. A publish you
type by hand (`uv publish`, `mvn deploy`) skips this check, so run
`node scripts/check-release-ci.mjs` yourself first.

**The eject pending list (1.1.0).** 1.1.0 does not ship while
`fixtures/generator-registry-conformance/registry.json` has an entry in `eject.pending`
(ADR-0034 Amendment 8). The scripted paths enforce it: `scripts/release.mjs` (first check of
its preflight), `scripts/finish-release.mjs` (gate 0, before the tag) and the four publish
workflows (the step after checkout) refuse a version with no prerelease suffix while the list
holds an entry. A release candidate (`1.1.0-rc.3`, or `1.1.0rc3` on PyPI) is allowed.

A publish you type by hand passes through none of those, so run the gate yourself as the
command before it. This document has it before both: the PyPI fallback `uv publish` and the local
`mvn -Prelease deploy`. It exits non-zero on a refusal:

```
node scripts/eject-release-gate.mjs <version>    # the version that registry is about to receive
```

To clear it for a final release: close the gaps and delete their entries. There is no other
step. Each port's eject-contract test fails on a gap that is not listed, so an entry cannot be
deleted before its gap is closed.

**Every language answered, in one full run.** A final version does not ship until one green
`local-ci` run of the released commit tested all six languages and compared them with the capability
list ([ADR-0078](../spec/decisions/ADR-0078-language-answers-come-from-test-runs.md)). A green run can
leave lanes out: a push that touches one language runs only that language's lane. The same scripted
paths enforce this through `scripts/answers-release-gate.mjs`, after the green-run check. A release
candidate is allowed. A known gap with a written reason does not stop a release. When it refuses
because a lane did not run, dispatch a full run and wait for it to pass:

```bash
gh workflow run local-ci.yml --ref <branch> -f tier=full
```

Before a publish you type by hand, run it yourself, beside the eject gate:

```
node scripts/answers-release-gate.mjs <version>
```

**Why this is step 0 and not a nicety:** `0.21.1` shipped *without* a `timestampMode` fix that was
already written and sitting on an unmerged branch. Because versions are immutable on all five
registries, the only correction was a full coordinated `0.21.2` within the hour — four publishes, an
~11-minute Maven deploy, and a second round of adopter notification, to ship work that already
existed. The single shared patch number makes an omission cost four publishes, not one.

## Releasing the TypeScript packages to npm

How to publish the `@metaobjectsdev/*` TypeScript packages. Read the **Golden rules** first —
each one cost a broken/burned release to learn.

> **After any release, walk [`RELEASING-docs-checklist.md`](RELEASING-docs-checklist.md)** —
> it lists every doc + website (this repo, metaobjects.dev, metaobjects.com) whose version
> references must be refreshed. A version bump is not done until that list is walked.

## What gets published

The publish-candidate packages, versioned in lockstep — there is no single-package
release (see [Isolated patch (one package)](#isolated-patch-one-package) below).
**Enumerate the set each release — do not trust this count** (it
was **13** at 0.11.5); the lockstep set is "every non-`private` package at the
previous version":

```bash
node scripts/publish-set.mjs --check    # the set + its tier order, and the invariants
```

> `scripts/publish-set.mjs` is the single source of truth for the set and its order.
> Both publish paths read it — `.github/workflows/publish-npm.yml` (the default trusted-publishing
> route) and `scripts/release.mjs --stage` (the staged fallback) — because they used to answer the question
> separately and drifted: the workflow's hardcoded list of 13 directories omitted
> `@metaobjectsdev/docs-site`, which `@metaobjectsdev/cli` depends on at runtime, so a
> release cut through the workflow would have published a `cli` pinning a `docs-site`
> version nobody published (`npm i @metaobjectsdev/cli` → `ETARGET`). It also asserts
> what the tier table below asserts in prose: every member has a declared tier, nothing
> publishes before its own dependencies, and the set is closed over its sibling deps.
> Runs in the `gates` lane; the table stays as the human-readable statement of intent.

> **Mind the gap in that rule.** A non-`private` package on its OWN version line is
> at neither the previous lockstep version nor `private`, so it matches neither
> branch and gets silently skipped by every release. That is exactly what happened
> to `@metaobjectsdev/angular` + `@metaobjectsdev/codegen-ts-angular` (their own
> `0.6.x` line): **never published**, while the README, `CLAUDE.md`, four port docs
> and a full recipe described them as installable. `scripts/check-publish-intent.sh`
> now fails the build on any non-private package that is neither at the lockstep
> version nor declared source-only, so the decision has to be made out loud. It runs
> in the `gates` lane; run it yourself before a cut.
>
> For the Angular pair the decision **has been made**: they stay source-only on
> purpose ([ADR-0048](../spec/decisions/ADR-0048-angular-tier-source-only.md)).
> A release cut must NOT sweep them into lockstep or publish them under any
> dist-tag; they join the tier table only when the ADR's promotion bar is met.

| Tier | Packages |
|---|---|
| 0 | `metadata`, `render` |
| 1 | `codegen-ts`, `runtime-ts`, `migrate-ts`, `sdk`, `docs-site`, `runtime-web` |
| 2 | `codegen-ts-react`, `codegen-ts-tanstack`, `react` |
| 3 | `tanstack` |
| 4 | `cli` (the leaf — nothing depends on it; publish last) |

Publish in tier order so a dependent never lands before its dependency. **`conformance`
and `ai-runtime` are `private: true` and must never be published** (bun refuses them).
`ai-runtime` left the set in 1.3.0: the generated trace helper used to import it, and the
`trace-helper` generator now writes that call loop into the project instead
([ADR-0024](../spec/decisions/ADR-0024-ai-trace-scope-and-llm-caller-boundary.md)
Amendment 2). Its last published version is 1.2.3, and it stays on the registry.

## Golden rules (the non-obvious ones)

1. **Pack with bun; never run `npm publish` in a package directory.** The packages depend on each
   other via `workspace:*`, and only bun rewrites that to the concrete version. `npm publish` in a
   package directory ships the literal string `"workspace:*"` and breaks every consumer. Both
   `.github/workflows/publish-npm.yml` and `scripts/release.mjs --stage` pack with bun and hand
   npm the finished files (`scripts/npm-tarballs.mjs`), because only bun resolves `workspace:*`.
   Publishing runs through trusted publishing in `publish-npm.yml` (default) or `npm stage publish`
   (`--stage` fallback), never a direct local `npm publish` / `bun publish` with a bypass-2FA token.

1b. **Fallback staging is not publishing; the owner's approval is.** Under `--stage`,
   `npm stage publish` uploads a package
   to the registry in a state that is NOT available for public access, and never prompts for 2FA
   (that is the point). Nothing is installable until the owner runs `npm stage approve <stage-id>`
   — one command per staged id, each prompting for 2FA; there is no batch approve (verified against
   the npm 11.21.3 CLI: `approve` takes exactly one `<stage-id>`). A staged package that must not
   go out is withdrawn with `npm stage reject <stage-id>`, also 2FA-gated. `scripts/release.mjs`
   never runs approve or reject; it prints the staged ids and the approve commands and stops. See
   [Prerequisites](#prerequisites) and [Procedure §3](#3-promote-to-latest).

2. **After ANY version bump, move the versions in the lockfile too:
   `node scripts/lock-versions.mjs && bun install --frozen-lockfile`.** bun
   resolves `workspace:*` from `bun.lock`, *not* the live `package.json`. A plain `bun install`
   reports "no changes" and keeps the **stale** member versions — so packages publish with sibling
   deps pinned to the *previous* version (uninstallable). **Never delete `bun.lock` to refresh it:**
   that also re-resolves every third-party range, so the release ships dependencies nobody tested.
   The 1.3.5 cut did that, picked up a new `bun-types`, and stopped with npm already public.
   `scripts/lock-versions.mjs` rewrites only the lockstep packages' version lines;
   `scripts/release.mjs` and `scripts/prerelease.mjs` use it, and both stop before publishing if any
   other line of the lock changed or the packages do not build and typecheck. Then **verify** by
   inspecting a packed tarball, not just that it packs:
   ```bash
   cd server/typescript/packages/cli && bun pm pack --destination /tmp/p
   tar -xzOf /tmp/p/*.tgz package/package.json | grep '@metaobjectsdev'   # must show the version you're releasing
   ```

3. **Runtime imports must be `dependencies`, not `devDependencies`.** The in-workspace test suite
   can't catch a misclassified dep (devDeps are installed there). Only a clean external install does.

4. **Always smoke-test a real external install before promoting to `latest`** — in **both npm and
   pnpm** (pnpm's strict, non-nested `node_modules` exposes resolution bugs npm/bun hide). Install
   the cli into a throwaway dir, run `meta --version`, `meta init`, `meta gen`.

5. **npm versions are immutable, and a burned one never comes back.** You can never
   re-publish a version. Unpublish is not a reliable escape hatch: it is *refused* (`E405`)
   once anything depends on the version, and deprecating it does not free the number.
   `@metaobjectsdev/metadata@0.24.0-rc.1` is burned that way and no other package in the set
   carries it — so a lockstep RC at `0.24.0-rc.1` would publish thirteen packages and then
   fail irreversibly on the fourteenth. `scripts/release.mjs` now preflights the target
   version against **every** package in the set (it used to check only the cli), and
   `bun run prerelease:publish` skips burned numbers when choosing an iteration.

6. **Any commit that bumps a version must regenerate the site payload: `bun run site:payload`.**
   `examples/showcase/site-payload.json` embeds all five coordinates — npm, PyPI, NuGet, Maven
   and `metamodelVersion` — so a bump changes it, and `gate_site_payload` in the `gates` lane
   compares the committed bytes against a fresh build on every `scripts/ci-local.sh` run
   (`--quick` included). A coordinated cut lands as **two** commits and both touch
   coordinates: `scripts/release.mjs` regenerates and stages the payload for the
   TypeScript one automatically, but the
   `chore(release): … PyPI, NuGet and Maven Central` commit is written by hand and must do it
   too. Forget it and the next `scripts/ci-local.sh` run goes red; once the site injection
   lands, the page would publish the previous release's versions.

7. **`v<version>` is cut LAST, and it is not just a marker — the website deploys from it.**
   metaobjects.dev's Pages workflow resolves the newest `vN.N.N` release tag (version-agnostic), clones that tree, and
   injects its `examples/showcase/site-payload.json` into the pages. So the tag decides
   what the site states about the release, **including all five version coordinates.**

   A coordinated cut is **two commits** — npm's, then the hand-written PyPI/NuGet/Maven
   bump. `release.mjs` used to tag between them, which names a tree whose payload reads
   `{npm: <new>, pypi: <old>, nuget: <old>, maven: <old>}`: three versions that were never
   released. `v0.24.5` carries exactly that, and nothing caught it because no page
   displayed a coordinate yet.

   So `release.mjs` pushes the branch it runs on (`main`, or a `release/<major>.<minor>`
   maintenance branch — see the maintenance-branch section below) and **stops**. After the
   ports are bumped, committed,
   pushed and tagged (`python-v*`, `csharp-v*`, `java-v<npm major + 7>.*` — `java-v8.*` at the
   1.0 cut, NOT `java-v7.*`), run:

   ```bash
   bun scripts/finish-release.mjs <version>            # gates, then tags and pushes
   bun scripts/finish-release.mjs <version> --check    # gates only
   ```

   It refuses to tag a tree that does not state the release: a dirty or unpushed tree, a
   **failed `git fetch`** (which makes the sync claim unverifiable, so it is a refusal
   rather than a tick), a tag that already exists (never move one — a moved tag silently
   changes what the site deploys), payload coordinates that disagree with what shipped, a
   missing injector / payload / `site-reference/`, **llms mirrors naming a version this
   release did not ship on any line that makes a registry claim**, a language guide
   (`docs/ports/typescript.md`, `csharp.md`, `rust.md`, `java.md`, `kotlin.md`,
   `server/java/README.md`) naming a version its registry does not ship (a sat-out registry
   keeps its old one; `rust.md` follows the workspace version in `server/rust/Cargo.toml`),
   or a tag the deploy's own filter would not resolve.

   The order of operations: build files (manifests, pom, Cargo.toml) are set to the release
   first, the llms files are refreshed next to match them, and the guides are compared last. Between
   releases the build files on main may be older than the guides, because the guides name the
   version people can install today while the manifests wait for the next release cut.

   **The tag does not trigger the site.** After `finish-release` has pushed the tag, dispatch
   the website repository's **Deploy to GitHub Pages** workflow by hand (the previous releases
   did the same); until you do, the site keeps stating the previous release.

   A registry that genuinely **sat out** the release under publish-what-changed is declared
   (`--sat-out pypi,nuget`) rather than guessed — guessing "sat out" ships the stale number,
   and guessing "published" blocks a correct lagging registry. **npm can never sit out:**
   `<version>` *is* the npm version, so a mismatch there always means
   `bun run site:payload` was not re-run.

   **`--sat-out` is corroborated, not believed.** A registry that truly sat out has an
   UNMOVED manifest (`pyproject.toml`, `Directory.Build.props`, the reactor pom); a payload
   that was simply not rebuilt sits beside a manifest that DID move, and declaring that one
   `--sat-out` is refused with the manifest quoted back. This matters because an earlier
   version printed the flag as a ready-made remedy for any mismatch — which would have
   waived the exact defect the gate exists to catch.

   **Every refusal above is pinned by `scripts/finish-release.test.ts`**, which runs in the
   `gates` lane and exercises the real script against throwaway origin+clone pairs. Before
   it, this file ran in no lane and had no tests while deciding what the website publishes;
   a review found eight defects in 172 lines. If you change a gate, change its case there —
   and check the change against a mutation, not just a green run.

   **A second effect.** `conformance.yml` and `integration-tests.yml` are the heavy gates
   that run on a `v*` tag and nowhere else. (They were dormant while Actions was off,
   2026-09-16 to 09-20, and step 3 above was what gated the cut instead; step 3 still
   earns its place, because it is the only gate that runs BEFORE the tag.) The ordering
   matters because those runs land on the FINAL coordinated tree — all five registries bumped, docs refreshed, payload true —
   instead of the npm-only commit, which is a tree that never actually shipped.
   `publish-npm.yml` no longer has a tag trigger (the staging route replaced it), so moving the
   tag — or pushing any tag — does not re-trigger a publish.

## Versioning policy

**The version number's only mechanical meaning today is npm's caret rule.** For
`0.y.z`, `^0.19.3` resolves `>=0.19.3 <0.20.0`, so: **PATCH is auto-adopted by every
consumer on a routine `npm update`; MINOR requires a deliberate bump of their range.**
That — not semver §8 — is the contract you are versioning against pre-1.0.

**Litmus test.** **Whose surface moved?** If the answer is "a generator, or what one
emits", it is a **PATCH** and the test ends there. Otherwise: can a consumer on `^prev` run
`npm update` and still compile against the codegen ENGINE, the runtime libraries and the CLI
they call? **Yes → PATCH. No → MINOR.** (Vocabulary always moves `metamodelVersion`, and moves
this number by the feature test in "The vocabulary rule" below: vocabulary that augments an
existing feature is a PATCH, a whole new feature is a MINOR.)

**Generated output is never the axis (ADR-0035 Amendment 4).** An adopter owns a COPY of
each generator and gets our edit only by re-running `meta gen` and accepting the diff, so a
generator change cannot reach a build that did not opt into it — the property a MINOR would
signal is already provided by the mechanism. Every generator-tier change is a PATCH, however
large the diff. The axis that remains is **whose surface moved**: the codegen ENGINE, a
runtime library, the CLI's semantics, or the metamodel.

(This paragraph used to argue the opposite — that scaffold-and-own "does not firewall
consumers from engine-output changes" because the `render*` primitives re-propagate. It
conflated two surfaces: the primitives ARE engine API and still move the engine's number;
what they render is generator output and does not.)

| Change class | Example | Pre-1.0 | Post-1.0 |
|---|---|---|---|
| **Anything in the generator tier** — a new generator, a generator emitting different/added/removed output, a reference template rewritten | ADR-0056's payload-tier rewrite; `extStyle` `"none"→"js"`; a new generator | **PATCH** | **PATCH** — always (ADR-0035 **Amendment 4**) |
| Codegen **ENGINE** public surface **additive** (new `render*` primitive, new `GenContext` field, optional param) | new `render*` primitive | PATCH (MINOR if it headlines a feature release) | MINOR |
| Codegen **ENGINE** public surface **breaking**, or changed **CLI semantics** | `relativeModuleSpecifier` +required param | **MINOR** | MAJOR |
| A **runtime library**'s public surface (`runtime-ts`, `render`, OMDB, ObjectManager, web client) — additive / breaking | a new mount option / a removed export | PATCH / **MINOR** | MINOR / MAJOR |
| Vocabulary that **adds to or augments an EXISTING feature** — any kind: type, subtype, attribute, enum value, expression node, view vocabulary — with nothing existing removed, narrowed or reinterpreted | the rc.21 view vocabulary (`origin.function`, `@union`, `@grain`, `cast`), `@dbCheck`, `measure.derived`, `@intValueMap` | **PATCH** (MINOR only by choice, when it headlines a release) | **PATCH**, same choice (ADR-0035 **Amendment 5**) |
| Vocabulary for a **whole NEW FEATURE** (see the vocabulary rule below for the test) | `requirement.*`, FR-044's `object.report` + `dimension.*` / `measure.*` / `segment.*` | **MINOR** | MINOR |
| **Breaking** metamodel-vocabulary change (retire an attr/subtype/type; narrow what is permitted) | FR-037 `@readOnly`, FR-038 `@verifiedBy`, ADR-0052 `@promptStyle` re-homing | **MINOR** (pre-1.0 MINOR *is* the breaking slot) | **`metamodelVersion` MAJOR**, package MINOR (ADR-0035 Am. 2) |
| Wire-contract / conformance behavior change of already-valid deployments | FR-036 enforcement | **MINOR**, loud notice (pre-1.0 MINOR *is* the breaking slot) | **`metamodelVersion` MAJOR** (Metamodel 2.0) + package MINOR — see the two-contracts rule below |
| Wire behavior fixed to match the documented/conformance contract | 0.19.1 `@min` clamp | PATCH | PATCH |
| No changed product file in a port | PyPI/NuGet/Maven at 0.24.4 while npm cuts 0.24.5 | **Do not publish that registry.** It sits the release out and keeps its current version. When it next has a changed file it adopts the shared `minor.patch` then current, skipping the numbers between (publish-what-changed policy, standing since 0.24.5) | same |
| A change to `expected-registry.json` / `metamodelVersion` | any vocabulary move, at any release level — a vocabulary-adding PATCH included | **All five registries publish** (npm, PyPI, NuGet, Maven Central, crates.io), changed file or not — the metamodel is the cross-port contract and every port byte-matches the manifest | same |

### The two-contracts rule (post-1.0; ADR-0035 Amendment 2)

**Package 1.0 does not freeze the metamodel.** After the cut, the project versions two
contracts on two numbers:

- **Package version** (npm/PyPI/NuGet `1.x`, Maven `8.x`) promises the SOFTWARE surface —
  exports, CLI flags, generated-code shape, runtime helpers. A break here is `2.0.0` /
  `9.0.0`.
- **`metamodelVersion`** (`"1.0"` at the cut, `"1.1"` from 1.1.0; the current value is the first key of the
  byte-gated `expected-registry.json`) promises the METADATA contract — registered
  vocabulary, canonical/interchange format, wire contract. A break here moves ITS major,
  and **does not force a package major.**

That severance is the whole point: under the pre-amendment rule one vocabulary retirement
dragged npm to `2.0.0` and Maven to `9.0.0`, so the package majors became a running count
of metamodel edits. Measured cadence at the time of the amendment: **19 minor lines in 87
days**.

**The gate: `node scripts/check-metamodel-version.mjs`** (runs in the `gates` lane, so any
`scripts/ci-local.sh` run that includes `gates` enforces it — `--quick`, `--only gates`, or
the flagless full run). It diffs
`expected-registry.json` — already the byte-exact bill of materials every port is gated
against — against its content at the **last release tag**, classifies every difference,
and fails if the declared version did not move by at least the amount the change
requires. Same shape as `buf breaking --against '.git#tag=…'` / `oasdiff`.

| Change | Required move |
|---|---|
| a type/subtype removed; an attr removed; an attr made required, retyped or re-arrayed; an enum member removed or an open attr closed; a child rule removed, its `min` raised or its `max` lowered; a default subtype changed | **major** (pre-1.0: minor — see below) |
| a type/subtype added; an optional attr added; an enum member added; a child rule added or relaxed; a default subtype added | **minor** |
| prose only (`description` / `rules` / `whenToUse`) | none — but read the warning |

**Pre-1.0 a breaking change moves the MINOR**, for the same reason the package line
works that way while it is `0.x`: `0.y` makes no compatibility claim there is anything to
break. At `1.0` the major becomes real.

**`metamodelVersion` gains a patch component (ADR-0035 Amendment 5, accepted, not yet
implemented).** It becomes `<major>.<minor>.<patch>`, always three components, moved by the same
decision as the release: **patch** for vocabulary that augments an existing feature, **minor**
for a whole new feature (or a correction under the compatibility policy's MINOR bar), **major**
for a break. When it lands, the additive row above requires at least a **patch**, and choosing
minor for a new feature is the maintainer's call made with `--set` — a manifest diff cannot tell
a feature from an augmentation. Readers take a two-component value already written into a
package or lock file as `<major>.<minor>.0`. One value names one vocabulary set: two release
lines that ship the same `metamodelVersion` ship byte-identical `expected-registry.json`. **Until
it lands, the gate is as the table says**: a vocabulary-adding PATCH moves the metamodel minor,
as `1.1.4` did (`1.1` to `1.2`).

**What the gate cannot see, and says so.** A rule can change with NO machine-readable
footprint. #210 is the proof: retiring assembly origins from `object.value` was a
breaking metamodel change whose only manifest edit was a `rules` PROSE string. So prose
changes are reported as a WARNING with a direct question — *did the rule change, or only
its wording?* — rather than classified, because a typo fix and a semantics change are
indistinguishable here and failing on every wording edit trains people to ignore the
gate. **Answering that question is a human step in every release.**

**When you cut a release that moves `metamodelVersion`:**

1. `node scripts/check-metamodel-version.mjs --set <version>` — it writes the manifest
   **and all five port constants** in one go (Kotlin emits through the JVM's). A partial
   edit is caught by `registry-conformance`, but only in the lane for the port you
   forgot, so do not hand-edit. Then re-run the corpus in every port.
2. The changelog entry MUST say the metamodel version moved, and to what. Post-1.0 the
   caret rule is no longer a gate (`^1.0.0` accepts `1.1.0`), so **the changelog is the
   adopter's only signal** until the deferred loader check exists.
3. Ship a migration guide under `docs/features/migrations/`, as every breaking metamodel
   change already does.

`--explain` prints the full classified diff and always exits 0; `--against <ref>` picks a
different baseline.

Design + deferral triggers:
[`docs/superpowers/specs/2026-08-20-two-contracts-versioning-design.md`](superpowers/specs/2026-08-20-two-contracts-versioning-design.md).

**Cadence is a separate lever, and it is free.** Nothing forces one release per merged
change; batching a fortnight of work into one coordinated cut removes most of the number
pressure without touching policy at all.

### The vocabulary rule (the feature test; ADR-0035 Amendment 5, 2026-11-18)

**The unit of the version decision is the FEATURE, not the kind of vocabulary.** Adding or
augmenting metadata for a feature that already exists is a normal PATCH; a whole new feature is
a MINOR; a break stays a MAJOR.

- **Adds to or augments an EXISTING feature ⇒ PATCH**, whatever the kind: a type, a subtype, an
  attribute, an enum value, an expression node, view vocabulary. It need not be inert. It must be
  additive: nothing existing is removed, narrowed or reinterpreted, and every document that loaded
  before still loads with the same meaning. A change to what an existing valid document means or
  produces by default is not an addition and keeps its own rules (a MINOR or a documented opt-in;
  a break is a metamodel MAJOR); generator output stays under Amendment 4.
- **A whole NEW FEATURE ⇒ MINOR.**
- **Breaking ⇒ MAJOR**: the metamodel's major for the metadata contract (shipped in a package
  MINOR, Amendment 2), the package's for the software surface.

**The feature test.** A feature is a modeling concept an adopter opts into as a whole, with its
own page under `docs/features/`, its own vocabulary family and tooling of its own (a `verify`
pass, a generator family, a CLI command). Ask: **could this be documented as a new section of an
existing feature's page, using the tooling that page already describes?** Yes ⇒ augmentation ⇒
PATCH. No ⇒ new feature ⇒ MINOR.

| Change | Verdict |
|---|---|
| `requirement.*` (`0.22.0`): its own page, its own `verify` pass and ledger | new feature ⇒ **MINOR** |
| FR-044 reporting (`1.1.0`): `object.report`, dimensions, measures, segments, a view lowering, served routes, the `cube-model` generator | new feature ⇒ **MINOR** |
| the rc.21 view vocabulary (`origin.function`, `@union` / `@unionAll`, `@grain` / `@grainOrdinal`, `cast`) | augments projections and views ⇒ **PATCH** |
| `@dbCheck` on a validator or `field.enum` | augments the CHECK constraints `meta migrate` already writes ⇒ **PATCH** |
| `measure.derived` | augments reporting ⇒ **PATCH** |

**Why the kind-based rule went.** Amendment 1 (2026-08-17) sorted vocabulary by kind: an
attribute a PATCH, a top-level type a MINOR, a subtype either by whether it was INERT. That
corrected an older and worse reading ("any registry addition ⇒ MINOR", which spent `0.22.0`'s
and `0.23.0`'s minors on changes no adopter could observe; `expected-registry.json` is an
internal gate, and its churn is evidence about the ports, not about an adopter). But the kind
did not track what an adopter experiences either, and it pushed additions to shipped features
into a minor or a long-lived release line.

**`metamodelVersion` moves by the same decision**, and every move of it, at any release level,
publishes all five registries. See "The two-contracts rule" above for its patch component and
what the gate checks until that is implemented.

**Do not invert the caret rule.** "Pre-1.0 `^0.22.x` resolves `<0.23.0`, so a consumer adopts
a MINOR deliberately" is a reason to *choose* MINOR when you want that gate, for instance for an
augmentation that headlines a release. It is not a reason additive vocabulary *must* be MINOR.
The gate exists to be used on purpose, not by reflex — and a minor spent on a change nobody can
observe is a gate you no longer have when something real needs it.

**The `extStyle` 0.20.0 case, for calibration:** it was correctly MINOR — but for the
*API break* (`relativeModuleSpecifier` gained a required param — a public export) **and**
the *default flip* (churns every existing project's diff on regen), NOT because "output
changed." Had it kept `"none"` as the default and only scaffolded `"js"` for new
projects, PATCH would have been defensible.

**Changelog convention (required for output-changing releases).** Every entry in
classes (bugfix-output) and (shape/default-output) must carry the phrase
**"Generated-output change — regenerate to pick it up; three-way merge preserves hand
edits."** The real risk of the (correct) PATCH cadence is a consumer seeing an
unexplained `meta gen` diff after `npm update`; the changelog flag + the planned
gen-state engine-version stamp (see the tracking issue) are how you keep every such
diff explained.

**Entries arrive as fragments.** A pull request does not edit `CHANGELOG.md`. It adds one file
per change under `changelog.d/`, in the format given in
[`changelog.d/README.md`](../changelog.d/README.md), so that parallel PRs never edit the same
lines. The conventions above apply to a fragment as they do to a CHANGELOG entry.
`scripts/release.mjs` places every fragment at the top of `## [Unreleased]` and deletes the
files before it promotes that section. To write a release section by hand ahead of the cut, run
`node scripts/changelog-fragments.mjs --assemble` first, so the entries you are arranging are in
`CHANGELOG.md`. The release then still ships one changelog.

## Prerequisites

- The JS/TS **workspace root is the repo root** (`/package.json`), globbing
  `server/typescript/packages/*` + `client/web/packages/*` (and the private `examples/dynamic-grid` and `examples/lists-and-pages`,
  plus the pack workspaces under `packs/*/typescript` (ADR-0069), which
  [release on their own](#releasing-a-pack) — no core release publishes anything from either). This is what makes `workspace:*`
  resolve uniformly at publish time — don't move it.
- **npm trusted publishing (default route, `publish-npm.yml`).** `publish-npm.yml` has no
  tag trigger; it is started manually on the pushed release commit (`dry_run=true`, then
  `dry_run=false`). It checks GitHub's identity token for that workflow file instead of a stored
  token, and adds provenance. No local npm login is needed for `bun run release <version>`. The
  one-time registration needs an owner of the `metaobjectsdev` org, with an interactive login and
  2FA:

  ```bash
  scripts/npm-register-trusted-publisher.sh --dry-run   # lists the packages, registers nothing
  scripts/npm-register-trusted-publisher.sh
  ```

  - **Run it right before the first trusted-publishing release.** npm deletes a new registration
    that has not published successfully within 2 days. After the first publish it stays.
  - It needs npm 11.15.0 or later (`npm trust`). By hand, use npmjs.com → the package → Settings →
    Trusted Publisher → GitHub Actions: owner `metaobjectsdev`, repository `metaobjects`, workflow
    `publish-npm.yml`, environment empty, direct publish allowed.
  - Renaming `publish-npm.yml` or the repository breaks publishing until every package is
    registered again. The workflow must run on a GitHub-hosted runner.
  - A trusted publisher can only be registered on a package that EXISTS, so the workflow cannot
    publish a brand-new name — stage it (`--stage`, which creates new packages) or publish it
    once from an interactive `npm login`. The script does the first of these itself: it stages an
    empty `0.0.1` of a name npm does not have, and registers it.
- **An npm with `npm stage`, and a login — only for the `--stage` fallback.** When `--stage` is
  passed, `scripts/release.mjs` probes for the command (`npm stage --help`) and checks `npm whoami`
  in its preflight, before the version bump is committed. **Any token type stages** — a Granular
  token with or without bypass, a session token — because `npm stage publish` never prompts for
  2FA; the owner's 2FA happens at `npm stage approve`. The login needs write access to every
  package in the lockstep set. Staged publishing also **creates a package that does not exist
  yet**, so a brand-new name no longer needs a one-off token publish. What could NOT be verified
  without a logged-in registry call: the exact minimum npm version that carries `npm stage` (the
  probe, not a version table, is what the script uses) and the status values `npm stage list`
  reports (the scripts treat anything but an explicit `rejected` as occupying the version — the
  safe direction, since re-staging an occupied version fails loudly at the registry).

- **`NPM_TOKEN`** (Infisical `deploy`/`dev`, and the repository secret) is **used by nothing in
  this repo anymore**: the staging route needs no token, the dist-tag script authenticates as the
  logged-in owner, and `--npm-token` is gone. npm removes direct publishing from bypass-2FA tokens
  around January 2027
  ([changelog](https://github.blog/changelog/2026-07-31-restricting-npm-bypass-2fa-granular-access-tokens/)),
  so the owner may delete the secret (and any `~/.npmrc` token entry) when convenient; until then
  it is inert.

  > **Do NOT try to prove any credential with a write against a published package.** The
  > obvious probe — `npm dist-tag add … auth-probe` then `rm` — is **not reversible**: since
  > 2026-07-31 a bypass-2FA token may still *publish* but may not change package access,
  > so the `add` succeeds and the `rm` returns `403` ("Granular access tokens that bypass
  > two-factor authentication may not perform this action"). That strands a stray tag on a
  > public package needing an interactive-2FA session to clear. It was tried on the 0.24.0
  > cut; don't repeat it.
  >
  > Verify what can be verified read-only, and let the first staged package be the rest:
  > ```bash
  > node scripts/release-verify.mjs --preflight       # auth + scope, no writes
  > ```
  > `whoami` and `access list` are both READS, so neither proves write capability — the
  > preflight says so rather than implying otherwise. **The tier-0 stage is the real
  > probe**: `metadata` stages first, so a wrong credential fails there, before anything
  > depends on it. `scripts/release.mjs` also runs `npm whoami` in phase 0, so a dead
  > session is caught BEFORE the version bump is committed rather than after other
  > registries have shipped irreversibly.
- Packing does **not** apply `publishConfig` field overrides (bin/main/exports) — bun's pack/publish
  honors only `access`/`tag` (oven-sh/bun#19205). So fields like `bin` must be correct at the top
  level, not swapped via `publishConfig`. The staged tarball is what `bun pm pack` produced, so a
  `publishConfig` swap would never reach the registry.

## Procedure

Run everything from the repo root unless noted. Bump the publish-candidate set only
(not the private root, not conformance/ai-runtime) — enumerate it (see "What gets published").

### 0. Build fresh — the stale-`dist` trap
`dist/` is gitignored and `main` points at `dist/`, so a stale `dist` ships code *without* your
change. `tsc` also leaves orphaned `.js` for deleted sources. **Clean-rebuild before packing:**
```bash
bun run clean && bun run build
```
`bun run release` already does this (its Phase 2+3 cleans, rebuilds and typechecks before it
packs), so the scripted route is covered; run it by hand whenever you pack outside the script.
Spot-check `dist` reflects the change (a deleted source's `.js` is gone, new code present).

### 1. Release candidate → `rc`

> **Most changes do not need this.** To try an unreleased change against a downstream
> project, publish a PRE-RELEASE to the private registry instead —
> [`docs/features/prerelease.md`](features/prerelease.md), `bun run prerelease:publish`. It is
> reversible, invisible to the public registries, and costs no version number.
>
> A **public** RC is for the one case a private registry cannot cover: **dependencies or
> package layout changed**, so the thing being tested IS a real external install from the
> real registry — a misclassified `dependencies`/`devDependencies` entry, a peer range, a
> new package name, an `exports` map. Rule 4 below only means something against npmjs.org.
>
> Remember what it costs: an RC version is permanent. Once anything depends on it,
> `npm unpublish` is refused outright and deprecating it does not free the number.
>
> **One public RC per batch, never one per fix.** Verify each fix against a LOCAL build as
> it lands, and cut the public RC once, when the batch is done, for step 2c. For the JVM
> ports, install the reactor into an ISOLATED local repository and build the consumer
> against it at the reactor's own version:
>
> ```bash
> mvn -f server/java/pom.xml -Dmaven.repo.local=<isolated-repo> -DskipTests \
>     -pl maven-plugin,codegen-spring -am install
> mvn -Dmaven.repo.local=<isolated-repo> -Dmetaobjects.version=<reactor version> package   # in the consumer
> ```
>
> Never install into the shared `~/.m2`. Between releases the reactor sits at the last
> RELEASED version, not a `-SNAPSHOT`, so the install silently replaces that release for
> every other build on the machine. The 1.0.5 cycle reached `-rc.7` mostly by cutting a
> candidate to check one fix at a time; almost none of those checks needed a published
> artifact.

An npm candidate is made by the publish workflow, from a commit on `main` as it stands:

```bash
gh workflow run publish-npm.yml --ref main -f candidate=<version>-rc.N -f dry_run=true    # read the log
gh workflow run publish-npm.yml --ref main -f candidate=<version>-rc.N -f dry_run=false   # IRREVERSIBLE
```

The pack job writes the version into its own copy of the lockstep packages
(`scripts/npm-candidate.mjs`), then builds, checks and packs them. Nothing is committed or pushed.
The version must be a strict `X.Y.Z-rc.N`, above the committed version and free on npm for every
package, and the real run needs `local-ci` green on the commit. Every package goes to the npm tag
`rc`; this path cannot move `latest` or `next`. If publishing stops part way, use GitHub's
**"Re-run failed jobs"**.

`rc` and `next` differ because `rc` holds a candidate made from an uncommitted version, while
`next` moves only with a version this repository commits (`bun run release <version>-rc.N`, which
still works, with `--finalize` once it is live).

Note: after approving a **first-ever** publish of a brand-new package name, check
`npm dist-tag ls <pkg>` — historically the first publish of a new name moved `latest` even when
`--tag=next` was asked for; if it did, repoint `latest` at the previous stable after the smoke
test (`node scripts/npm-dist-tag.mjs add <previous-version> latest`, §4).

### 2. Smoke-test the RC (rule 4)
```bash
cd $(mktemp -d) && npm init -y >/dev/null
npm i @metaobjectsdev/cli@rc --prefer-online          # or pnpm in a pnpm project
npx meta --version && npx meta init && npx meta gen
```
Fix anything that surfaces, bump to `-rc.(N+1)`, repeat. (rc.1 missed the lockfile regen; rc.2
missed a runtime dep; rc.3 was clean — expect iterations.)

### 2b. Cross-language persistence conformance (on-demand)

Before promoting to `latest`, run the cross-language persistence suite against real Postgres
(spins up one ephemeral testcontainer per scenario, exercises each port's codegen + runtime
end-to-end). It is **not** part of `bun test` / `dotnet test` because it requires a docker daemon:

```bash
scripts/integration-test.sh           # all runners (typescript + c# + java)
scripts/integration-test.sh ts        # just typescript
scripts/integration-test.sh csharp    # just c#
scripts/integration-test.sh java      # just java
```

The corpus lives at [`fixtures/persistence-conformance/`](../fixtures/persistence-conformance/).
A red run here has caught real cross-port divergence (view-DDL identifier quoting, column-naming
strategy mismatches) that the unit suites missed.

### 2c. Run an adopter estate against the RC (1.0 gate G3d)

> **Staged candidates.** The checklist below is the final-cut gate. Each staged candidate
> (`1.3.0-rc.N`, published to the private registry with `bun run prerelease:candidate`) has its
> own run sheet and a script for its mechanical steps:
> [`tools/prerelease/estate-run.md`](../tools/prerelease/estate-run.md) and
> `tools/prerelease/estate-run.sh`. The commit each candidate was built from is recorded in
> [`tools/prerelease/candidates.md`](../tools/prerelease/candidates.md).

Every corpus in this repo can be green while a real application built on the release is
broken — the defects live where features meet, in models no fixture composes. Before
promoting, run at least one adopter estate against the candidate, end to end, and treat a
red run as a blocker:

1. **Pin** every `@metaobjectsdev/*` dependency to the RC, install clean, and **read the
   resolved versions back** — a declared range is not proof of the version that ran.
2. **`meta gen`, then `meta verify --codegen`.** If the RC changes the estate's generated
   output, the estate regenerates and commits before the run counts.
3. **Compile** the estate's owned codegen tier and every app that consumes generated code.
4. On a **fresh** database: replay the estate's committed migrations, re-diff (must report
   no changes), and `meta verify --db`.
5. **The independent oracle**, which re-derives FKs and columns from the metadata alone and
   reads them from `pg_catalog` — `verify --db` shares its expected schema with `migrate`, so
   it cannot see a constraint both of them omit:
   ```bash
   bun run --cwd server/typescript/packages/integration-tests oracle <estate-dir> <postgres-url>
   ```
6. **Boot** the app on that database and exercise its API.

**Every core change in the batch needs an estate scenario** (ADR-0034 Amendment 3). A corpus
fixture proves the ports agree; only a scenario in a real application proves the change is
usable. A core change with no scenario in the estate holds the promote until one exists. A
change to a reference generator does not need one: a generator is a helper, and its fixtures
are its check.

### 3. Promote to `latest`

**Before you stage: run the FULL local CI on the release commit and confirm it is
green.** Its `ts-slow` section carries the real-Postgres migrate gate. `scripts/release.mjs`
also enforces a green `local-ci` on `HEAD` in Phase 0 (see "Green `local-ci` on `HEAD`" above).
Approval is irreversible on all five registries, and the `v*` tag is pushed only at the very end,
so even though Actions is on (since 2026-09-20), a tag-triggered `integration-tests` run could
never be the pre-publish gate. This is the last gate that can precede the irreversible step,
and it is the only one that runs before it, so the flagless script (all six ports, the
reactor, the docker matrix) is what you run, not `--quick`. Run it on the commit you
release from, after every fix for this release has merged. Only version commits may follow it: the
npm release commit, then the PyPI/NuGet/Maven version commit that carries the `python-v`,
`csharp-v` and `java-v` tags. The publish workflows refuse anything else.

```bash
scripts/ci-local.sh --strict-toolchains        # must end "LOCAL CI PASSED"
```

```bash
bun run release <version>
```

It bumps the set, keeps the tested lock, builds, checks the packed files, asks for confirmation,
commits, pushes the branch, and STOPS — **nothing is on npm yet.** It prints the manual start
commands for `.github/workflows/publish-npm.yml` naming that exact commit:

1. Rehearse (`gh workflow run publish-npm.yml --ref <branch> -f dry_run=true`) and read the log.
2. Publish (`gh workflow run publish-npm.yml --ref <branch> -f dry_run=false`, IRREVERSIBLE).
   Merge nothing to `<branch>` until npm is live. If publishing stops part way, use GitHub's
   **"Re-run failed jobs"**: it uploads the same packed files and skips packages already on npm.
   Never use `--stage` for a version the workflow has started to publish.

```bash
bun run release <version> --finalize    # the SECOND command, once npm is live
```

`--finalize` is the only step that needs the packages to be public: it first checks every package
in the set is **live** at the version (naming any that is missing and stopping), then publishes
the Rust crates if this cut has them, then smoke-tests a clean external install. The `v<version>`
tag is not cut here (golden rule 7).

**Fallback when `publish-npm.yml` cannot run:** `bun run release <version> --stage` commits,
pushes, and stages every package in tier order with `npm stage publish`, then stops and prints
each `npm stage approve <stage-id>` command (2FA, one per package — no batch approve; reject
with `npm stage reject <stage-id>`). If staging stops part way, re-run `bun run release <version>
--stage` (it skips what is already staged or live; `npm stage list` shows what awaits approval).
Never dispatch `publish-npm.yml` for a version that `--stage` has already started.

**The `v<version>` tag is cut LAST, by `scripts/finish-release.mjs`** — after PyPI, NuGet
and Maven have been bumped, committed and published. See golden rule 7.

**After the version propagation, check the site's prose.** The site injects version
numbers but not claims; walk the "Diff the CHANGELOG against the homepage's prose claims"
item in [`RELEASING-docs-checklist.md`](RELEASING-docs-checklist.md) §B.

### 4. Cleanup
```bash
# deprecate any broken/superseded RCs
npm deprecate '@metaobjectsdev/<pkg>@<bad-version>' "superseded; use <version>"
```

**Retire the RC's `next` tag by REPOINTING it, not by deleting it.** `npm dist-tag rm`
returned `403 Forbidden - DELETE …/dist-tags/next` for every token this project held: the
maintainer's local granular token AND the CI `NPM_TOKEN` that used to publish the set, with `--otp`
making no difference to either — so the registry was not asking for a second factor. It is npm's
2026-07-31 restriction: a bypass-2FA token may still publish but may not change package access,
and deleting a dist-tag is package access. Measured across all 14 packages on 2026-09-10.

`dist-tag add` is not restricted, so point `next` at the version you just promoted. That removes
the prerelease install path, which is the actual harm; the tag continuing to exist alongside an
identical `latest` is cosmetic.

Use the local script, which does the whole set at once from your own npm login (the set and its
order come from `scripts/publish-set.mjs`, never a list maintained in the script):

```bash
node scripts/npm-dist-tag.mjs ls                      # report only — the default, no writes
node scripts/npm-dist-tag.mjs add <version> next      # repoint `next` at the version just promoted
node scripts/npm-dist-tag.mjs rm <tag>                # remove `tag` — may still 403 (see above)
```

This replaces the deleted `npm-dist-tag.yml` workflow: with staged publishing no token is needed
to publish, and a dist-tag write should carry the owner's own 2FA session, not a stored secret.
If `rm` is refused, repoint with `add` — the remedy that works.

Then verify: `npm dist-tag ls @metaobjectsdev/<pkg>` — authoritative, where `npm view` is
CDN-cached and lags right after publish.

### 5. Record the export-surface baseline

Once the release is on every registry it went to, record what they published as the baseline the
next release's public names are compared with, and commit it:

```bash
node scripts/export-surface/record-published.mjs <version>
```

Until this lands, `scripts/check-export-surface.mjs` compares the next release with the one before
this one and reads both releases' upgrade lists, so a name this release's list already gave is
taken as named again when the next release removes something with the same name. See
[`scripts/export-surface/README.md`](../scripts/export-surface/README.md).

## Patch from a maintenance branch (`release/<major>.<minor>`)

**When.** `main` already holds work for the next minor (or major) that must not ship yet, and a
fix has to go out on the line already released. Cut the patch from a maintenance branch named
exactly `release/<major>.<minor>` (for example `release/1.2`), branched from that line's last
release commit, with the fix merged into it by PR. If `main` has nothing unreleased beyond the
patch, cut from `main` as usual instead.

**What the scripts do differently.** `scripts/release.mjs` and `scripts/finish-release.mjs`
accept `release/<major>.<minor>` as well as `main` (the rule is
[`scripts/lib/release-branch.mjs`](../scripts/lib/release-branch.mjs), shared by both):

- The version must be on the branch's own line: `release/1.2` cuts `1.2.x` (and `1.2.x-rc.N`)
  and refuses anything else, such as `1.3.0`.
- Every push goes to that branch (`git push origin release/1.2`), never `main`.
- `finish-release`'s sync check compares HEAD with `origin/release/1.2`, not `origin/main`.
- `local-ci` has no automatic run on a maintenance branch, so dispatch a full run on it before
  cutting; the Phase 0 gate refuses until that run succeeds (see "Green `local-ci` on `HEAD`" above).

Every other gate is unchanged. Bump the PyPI/NuGet/Maven manifests, run `bun run site:payload`,
commit and push on the maintenance branch, and push the `python-v*` / `csharp-v*` / `java-v*`
tags from it, exactly as on `main`.

**The site follows the newest tag.** The website deploys from the newest `vN.N.N` release tag
(rule 7), wherever it was cut. A patch tag on a maintenance branch therefore becomes what
metaobjects.dev shows, including its payload and coordinates, until the next release is tagged.
The converse is enforced: `finish-release` refuses to tag a patch on a line older than a tag
that already exists (`v1.2.3` once `v1.3.0` exists), because the deploy would never resolve it.
So a maintenance patch is for a line that is still the newest release. The same holds on npm:
`release.mjs` publishes to `latest`, and a patch cut after a newer minor shipped would move
`latest` backwards — so `release.mjs` refuses, in its preflight and before anything is
published, any version older than the newest release tag, and any release candidate of a
version that has already shipped (npm sorts it below the full release; resolved the same
way the site deploy resolves its tag). It offers no non-`latest` dist-tag path.

**Then bring the branch to `main`.** Re-land each fix on `main` by PR as soon as it ships.
Before the next minor or major is cut, also merge the maintenance branch itself into `main` by
PR, resolving its version bumps, site payload and CHANGELOG in `main`'s favour, so that every
commit on it is an ancestor of `main`. Step 0 checks this and `release.mjs` refuses the cut
until it holds; a fix that exists only on the maintenance branch would otherwise be missing
from the new line.

**A squash forward-port does not satisfy that check.** Re-landing a fix on `main` as a squashed
PR copies the change but not the commit, so the maintenance commit stays "not an ancestor of
`main`" and Step 0 keeps refusing. After the fixes are confirmed present on `main` (by their
tests, not by the commit messages), record the branch as merged with an ancestry-only merge:

```bash
git checkout -b chore/record-release-1.2-merged origin/main
git merge -s ours --no-ff origin/release/1.2     # records ancestry; changes no file
```

Open that as a PR and **merge it with a merge commit, never squash or rebase**: either one
discards the second parent, and the ancestry this exists to record is gone. Check afterwards
that `git rev-list --count origin/main..origin/release/1.2` prints `0`. Use `-s ours`, not a
plain merge: the maintenance branch carries release version bumps and a site payload that must
never reach `main`.

## Isolated patch (one package)

There is no single-package release on npm. The 13 `@metaobjectsdev/*` packages move atomically:
the publish set is `scripts/publish-set.mjs`, and a fix to one of them (a `cli` bugfix, say) is a
patch release of all 13, cut by the procedure above. What a patch can leave out is a
*registry*: a registry with no changed product file sits the release out, under the
convergent-publishing rule. A package that needs a release line of its own is an independent
pack, never a core package published alone.

## Independent packs (`packs/`)

An independent pack ([ADR-0069](../spec/decisions/ADR-0069-independent-packs.md)) is not part of
a core release, and a core release never waits for one. Nothing in this procedure touches
`packs/`: `scripts/publish-set.mjs`, `check-publish-intent.sh` and
`check-no-prerelease-versions.sh` do not enumerate it (`scripts/check-pack-boundary.ts` proves
that in the `gates` lane), a pack's changelog is `packs/<name>/CHANGELOG.md` and not the root
one, and a red pack canary is not a reason to hold a core cut. Pack work never needs the
maintenance-branch procedure either, because core can be cut from `main` with pack work in
flight.

A pack is released on its own, tagged `pack-<name>-v<version>`. Core's tag patterns, the site
deploy and the metamodel gate's baseline all ignore that tag. A pack that is not ready says
`"publish": false` in `pack.json` and `"private": true` in its npm package, and no route
publishes it. Test builds go to the private registry first
([prerelease.md section 8](features/prerelease.md#8-independent-packs-packs)).

### Releasing a pack

npm only, by `publish-packs.yml` (trusted publishing, no stored token). Pushing a tag publishes
nothing.

1. **Bump and merge.** For each pack that goes out: the version in `packs/<name>/pack.json` and in
   `packs/<name>/typescript/package.json`, and its section in `packs/<name>/CHANGELOG.md`. A pack
   that is released on top of a changed sibling needs that sibling bumped too; the plan refuses
   otherwise. A pack that moves outside its dependents' caret range (`0.1` to `0.2`, or `1.x` to `2.0`)
   is refused while a pack that depends on it stays behind: that pack is bumped too, or npm would
   install two copies. `node scripts/pack-release.mjs plan` shows what goes out, in order.
2. **A name npm does not have yet: register it, once, at most two days before the publish.** The
   owner runs it with an interactive login and 2FA:

   ```bash
   scripts/npm-register-trusted-publisher.sh --packs --dry-run   # what it would do; needs no login
   scripts/npm-register-trusted-publisher.sh --packs
   ```

   npm registers a publisher only for a package it knows, so the script first stages an empty
   `0.0.1` of each new name, which nobody can install. **Never approve that staged version.** A name
   registered earlier keeps its registration, and the script names it under `NOT registered`, because
   npm takes one per package.
3. **Dry run on the merged commit.** Actions → `publish-packs` → Run workflow, with `dry_run`
   ticked, or `gh workflow run publish-packs.yml -f dry_run=true`. It builds and packs, installs the
   result beside the lowest core release the packs accept, generates and verifies each worked
   example, and rehearses the upload.
4. **Publish.** The same with `dry_run` unticked (`-f dry_run=false`). It refuses a commit whose
   `local-ci` run is not green. A run that stops half-way can be started again: a version npm already
   has is skipped.
5. **Look, then tag.** `npm view @metaobjectsdev/pack-<name> dist-tags` must say `latest` is the new
   version. `bun scripts/pack-core-floor-test.mjs --all --registry https://registry.npmjs.org`
   installs what npm serves and generates with it. Then `node scripts/pack-release.mjs tag` prints the
   tag command of each live version; push those tags.

**If npm refuses to register a publisher for a name that has only a staged version**, publish that
name once by hand: `node scripts/pack-release.mjs pack <dir>` on the merged commit, then
`npm publish <dir>/<file>.tgz --access public` from an interactive login, in the order
`<dir>/packages.json` lists them; then run the script of step 2. Such a version carries no
provenance, and later ones do.

# Releasing the C# packages to NuGet

How to publish the `MetaObjects*` C# packages to nuget.org. We use **Trusted Publishing**
(OIDC from GitHub Actions) — **no long-lived API key, no signing certificate**. Read the
**Gotchas** first.

## What gets published

Five packages, version-locked at the C# port version (the `<Version>` in
[`server/csharp/Directory.Build.props`](../server/csharp/Directory.Build.props)):

| Package | Contents |
|---|---|
| `MetaObjects` | Loader + canonical serializer |
| `MetaObjects.Render` | Mustache render + payload-VO + `verify` |
| `MetaObjects.Codegen` | EF Core + ASP.NET codegen (writes EF and ASP.NET code as text; depends on neither) |
| `MetaObjects.AspNetCore` | The helper runtime generated routes call (filter parser, EF Core filter dispatch, validation, wire forms); the APP references it, the tool does not |
| `MetaObjects.Cli` | The `dotnet meta` .NET tool (`gen` / `verify` / `agent-docs`; `agent-docs` copies the shipped agent files, no Node) |

Shared package metadata lives in [`server/csharp/Directory.Build.props`](../server/csharp/Directory.Build.props);
per-package `PackageId`/`Title`/`Description` live in each `.csproj`. Test/integration projects set
`IsPackable=false` and never publish. There are no inter-package version-rewrite concerns like npm's
`workspace:*` — `ProjectReference`s become NuGet dependencies pinned to the same `Version`.

## How we publish: Trusted Publishing (OIDC)

The workflow [`.github/workflows/publish-csharp.yml`](../.github/workflows/publish-csharp.yml) packs
the four projects, exchanges a GitHub OIDC token for a short-lived (~1 hour) nuget.org key via
`NuGet/login@v1`, then `dotnet nuget push`es.

**A NuGet publish fundamentally needs Actions for its OIDC exchange — there is no local
stand-in.** That is why Actions was re-enabled on 2026-09-20 after four days off: with it
disabled, NuGet simply cannot be published. Trigger it manually
(**Actions → publish-csharp → Run workflow**, with an optional version override) or by
pushing a `csharp-v*` tag once it fires again.

### One-time nuget.org setup

Create a Trusted Publishing policy (nuget.org → your username → **Trusted Publishing** → **Create**).
For this repo (`github.com/metaobjectsdev/metaobjects`) enter **exactly**:

| Field | Value |
|---|---|
| Policy Name | `metaobjects-csharp-publish` (any name) |
| Package Owner | `metaobjects` (the org) |
| Repository Owner | `metaobjectsdev` |
| Repository | `metaobjects` |
| Workflow File | `publish-csharp.yml` *(filename only — not the `.github/workflows/` path)* |
| Environment | *(leave empty)* |

Then add a GitHub repo secret (**Settings → Secrets and variables → Actions**):

| Secret | Value |
|---|---|
| `NUGET_USER` | Your nuget.org **username** (the profile name at `nuget.org/profiles/<username>`) — **NOT** your `doug@dougmealing.com` login email |

Because this repo is **public**, the policy activates immediately. (The "pending for 7 days" status
the nuget.org docs mention only applies to *private* repos, where NuGet waits for a first publish to
lock the repo/owner IDs against resurrection attacks.)

## Gotchas (the non-obvious ones)

1. **`NuGet/login`'s `user:` is the nuget.org username (profile name), never the email.** Email
   silently fails the token exchange. We pass it via the `NUGET_USER` secret.
2. **NuGet versions are immutable** (like npm). You cannot re-push a version — only *unlist* or
   *deprecate*. So validate the packed `.nupkg` locally before triggering the workflow.
3. **Bump the version in `Directory.Build.props`** (`<Version>`), not per-project. The
   workflow can also override per-run via the `version` dispatch input (`-p:Version=`).
4. **The temp key is single-use and ~1 h.** The workflow requests it immediately before push — don't
   move the `NuGet/login` step earlier.
5. **The policy is bound to the org + repo + workflow *filename*.** Renaming `publish-csharp.yml`, or
   the policy owner leaving/locking the `metaobjects` org, makes the policy inactive until fixed.
6. **Source Link + symbols are on** (`PublishRepositoryUrl`, `EmbedUntrackedSources`, `snupkg`); CI
   sets `ContinuousIntegrationBuild` for deterministic builds. No action needed — just don't strip them.

## Procedure

1. **Pick the publish commit on the branch the release is cut from** (`main`, or the
   `release/<major>.<minor>` maintenance branch for a patch — the workflow publishes the
   COMMITTED `<Version>`, so the tag must name that branch's tree). Ensure
   the packaging config + `publish-csharp.yml` are on it. Set `<Version>` in `Directory.Build.props`.
2. **Validate locally** (catches immutable-version mistakes before they're permanent):
   ```bash
   cd server/csharp
   # NOTE: pack ONE project per invocation. Passing all five to a single `dotnet pack`
   # fails on modern SDKs (verified on 8.0.129) with `MSBUILD : error MSB1008: Only one
   # project can be specified` — MSBuild treats the extra paths as switches.
   for p in MetaObjects/MetaObjects.csproj MetaObjects.Render/MetaObjects.Render.csproj \
            MetaObjects.Codegen/MetaObjects.Codegen.csproj MetaObjects.AspNetCore/MetaObjects.AspNetCore.csproj \
            MetaObjects.Cli/MetaObjects.Cli.csproj; do
     dotnet pack "$p" -c Release -o /tmp/mo-nupkg || echo "PACK FAILED: $p"
   done
   # inspect a nuspec — version, license, readme, deps:
   unzip -p /tmp/mo-nupkg/MetaObjects.Render.0.11.1.nupkg MetaObjects.Render.nuspec | grep -iE '<id>|<version>|<license|<readme>|<dependenc'
   # optional: install the tool from the local dir and smoke-test it
   dotnet tool install --global --add-source /tmp/mo-nupkg MetaObjects.Cli && dotnet meta --help
   ```
3. **Run persistence conformance** if the runtime/codegen changed: `scripts/integration-test.sh csharp`.
4. **Publish:** GitHub → **Actions → publish-csharp → Run workflow** (or push a `csharp-v<version>` tag).
   This is the one registry that CANNOT be published locally — see "How we publish" above.
5. **Verify** on nuget.org: all five packages listed (`MetaObjects.AspNetCore` is a new package id from 1.3.0: check its first push landed) and **owned by the `metaobjects` org**
   (indexing/validation takes a few minutes).

# Releasing the Python package to PyPI

How to publish the **`metaobjects`** Python package to PyPI: push a `python-v<version>` tag and
the workflow publishes it with **OIDC trusted publishing** — no API token in the publish path,
and the protected `pypi` environment puts the upload behind an owner approval in the Actions UI.
PyPI publishing here runs only through that workflow — there is no local stand-in. Note
`publish-python.yml` takes no version override, so it publishes the COMMITTED version: in the RC
dance, do not fire it for a pre-release you have not committed.

## What gets published

One package, `metaobjects` (version in [`server/python/pyproject.toml`](../server/python/pyproject.toml)),
as an **sdist + a universal `py3-none-any` wheel** (pure Python).

## How we publish: a tag-triggered workflow (OIDC trusted publishing)

The workflow [`.github/workflows/publish-python.yml`](../.github/workflows/publish-python.yml)
builds with `uv` in a `build` job and publishes via `pypa/gh-action-pypi-publish` in a separate
`publish` job — the only job with `id-token: write` and `environment: pypi`, so the job that
builds cannot publish. PyPI verifies the OIDC token the job mints against the registered
publisher; no `password:` is set (an explicit password is what DISABLES trusted publishing — the
action logs "an explicit password was also set, disabling Trusted Publishing" when one is). Trigger
it with a `python-v*` tag or manually (**Actions → publish-python → Run workflow**). With a
required reviewer on the `pypi` environment, the upload waits for the owner in the Actions UI.

### Owner setup — one-time, BEFORE the first OIDC run

1. **Create the `pypi` GitHub environment with a REQUIRED REVIEWER** (repo **Settings →
   Environments → New environment** → name `pypi` → Required reviewers → add the owner).
   Do this FIRST: GitHub creates a missing environment on first use **with no protection rules**
   (GitHub's own environments documentation), so an environment created by the workflow itself
   would gate nothing.
2. **Register the publisher on PyPI**: project `metaobjects` → **Settings → Publishing → Add a
   new GitHub publisher**:

   | Field | Value |
   |---|---|
   | Owner | `metaobjectsdev` |
   | Repository | `metaobjects` |
   | Workflow | `publish-python.yml` |
   | Environment | `pypi` |

   PyPI's trusted-publishing documentation describes the environment field exactly for this: it
   lets you apply restrictions such as "requiring manual approval on each run by a trusted subset
   of repository maintainers". The workflow's `environment: pypi` must match it.

(The initial `0.9.0` was published from a local `uv publish`; `1.0.1` and `1.0.4` shipped through
the token route, [#36](https://github.com/metaobjectsdev/metaobjects/issues/36).)

**Keep the `PYPI_API_TOKEN` repo secret until the first OIDC publish has worked.** The workflow
no longer reads it; it stays as the credential for the documented local fallback below. Once one
OIDC publish has succeeded, the owner may delete the secret (and the Infisical copy).

## Gotchas (the non-obvious ones)

1. **PyPI versions are immutable** (like npm/NuGet). You can't re-upload a version — only
   yank. Validate locally first (below).
2. **Bump the version in `pyproject.toml`** (`[project].version`).
3. **The wheel is pure-Python/universal** (`py3-none-any`) — one wheel serves every platform.

   (The wheel carries the shipped agent files as a committed copy of `agent-context-shipped/`
   under `src/metaobjects/agent_context/shipped/`, so `metaobjects agent-docs` needs no Node.
   Refresh it with `scripts/sync-agent-context-shipped.sh`; the `gates` lane and a Python test
   fail when it is stale. There is no build hook and no `force-include` of `../../agent-context`.)

## Procedure

1. **Bump** `[project].version` in `server/python/pyproject.toml`.
2. **Validate locally** (versions are immutable):
   ```bash
   cd server/python
   rm -rf dist && uv build --out-dir dist        # must produce BOTH .tar.gz and .whl
   uvx twine check dist/*                         # metadata + README render
   ```
3. **Publish — push the tag:** `git tag -a python-v<version> -m "…" && git push origin
   python-v<version>`. **Do not ALSO publish by hand.** The `1.0.3` cut ran a local
   `uv publish` and then pushed the tag, so the workflow went red with `400 File already
   exists` on a release that had shipped — a red run that reads exactly like a failed publish.
   The local route is the fallback only when the workflow cannot run. Run
   `node scripts/eject-release-gate.mjs <version>` from the repository root first (it must exit
   0; the workflow runs the same gate), then `node scripts/check-release-ci.mjs` and
   `node scripts/answers-release-gate.mjs <version>`, then `UV_PUBLISH_TOKEN=<a PyPI API token> uv publish
   dist/*` from `server/python`, and then do not push a `python-v*` tag for that version.
4. **Verify:** `curl -s https://pypi.org/pypi/metaobjects/json | python3 -c "import sys,json;print(json.load(sys.stdin)['info']['version'])"`.

# Releasing the Rust crates to crates.io

The four Rust crates ([ADR-0065](../spec/decisions/ADR-0065-rust-is-the-sixth-port.md)
Amendment 3) ship to crates.io on the shared `<M>.<m>.<p>` line, from one workspace version
(`[workspace.package]` in [`server/rust/Cargo.toml`](../server/rust/Cargo.toml)):

| Crate | What it is |
|---|---|
| `metaobjects` | the loader, registry and canonical serializer |
| `metaobjects-render` | prompt render, the reply parser and the output-format fragment |
| `metaobjects-codegen` | the run engine and the shipped generators |
| `metaobjects-cli` | the `cargo-meta` binary (`cargo meta`) |

**`scripts/release.mjs --finalize` publishes them; there is no separate procedure.** The crates
publish in the `--finalize` step — the second command, run after the owner approved the staged npm
packages and they are live — not in the staging command. The rules it applies
live in [`scripts/lib/rust-release.mjs`](../scripts/lib/rust-release.mjs) and are tested by
`scripts/test-rust-release.mjs` (the `gates` lane runs it):

1. **Whether they ship.** Publish what changed: the crates publish when a file they ship (a
   crate's sources, data, build script or manifest, or the workspace manifest and lockfile,
   but not tests, examples, benches or baselines) changed since the newest `rust-v*` tag, and
   always when `expected-registry.json` moved. With no `rust-v*` tag they have never shipped,
   and the cut publishes them. `--crates=publish` or `--crates=skip` overrides the decision;
   the preflight prints the reason either way.
2. **Preflight**, with npm's, before anything is bumped: a crates.io token (from `cargo login`
   or `CARGO_REGISTRY_TOKEN`), and the version free on every crate. crates.io versions are
   permanent: a yank hides a version from new resolutions and does not free its number.
3. **Bump**: the workspace version and every sibling crate's version requirement move to the
   release's, then `cargo update --workspace` updates the lockfile. The commit carries them
   with npm's.
4. **Pack-verify**: `scripts/rust-publish-dry-run.sh` runs `cargo publish --dry-run --workspace`
   with our own crates unpacked fresh and their stale builds cleared, so each crate packages and
   builds against its siblings' tarballs and a crate that builds only from a path in the checkout
   fails before the confirm.
5. **Publish**, in `--finalize` after npm is live and approved: `cargo publish -p <crate>` in dependency order (`metaobjects`,
   `metaobjects-render`, `metaobjects-codegen`, `metaobjects-cli`). cargo waits for each crate
   to reach the index before it returns, so the next one resolves it.
6. **Tag** `rust-v<version>` with the other ports' tags, before `finish-release.mjs`. The next
   cut compares against it.

The generated prompt crates name `metaobjects-render` by this release's major and minor
(`metaobjects_render::REQUIREMENT`), so code generated by 1.3.x needs a 1.3 or later render
crate and never resolves to an older one.

**Nothing is published without the owner's go.** That holds for crates.io as for every
registry. A crate name is reserved only by publishing it, and the CLI's package name is
`metaobjects-cli` because `cargo-meta` is held by an unrelated crate.

# Releasing the Java/Kotlin modules to Maven Central

The 13 `com.metaobjects:*` modules (14 artifacts, counting the parent POM) ship to **Maven Central via the Sonatype Central Portal**,
versioned on its own major line — npm major + 7, so `7.x` while npm was `0.x` and `8.x` from the
1.0 cut (the reactor version in [`server/java/pom.xml`](../server/java/pom.xml)) — in the parent + module poms. Signed with the maintainer's GPG key.

## Procedure

1. **Bump** the version in **all** poms — parent + reactor modules **and the three
   reactor-EXCLUDED modules** (`server/java/integration-tests/pom.xml`,
   `server/java/integration-tests-kotlin/pom.xml`, and — issue #390, excluded for a
   different reason (a newer Kotlin compiler than the reactor's, not docker) —
   `server/java/codegen-kotlin-exposed1x-check/pom.xml`). Use the tree-wide `grep`, NOT
   `mvn versions:set`: `versions:set` only walks the reactor and silently leaves the
   excluded modules behind, so their `<parent><version>` lags and the next tag fails
   `release-gate (java|kotlin)` with "Non-resolvable parent POM".
   **Derive both ends — never type a major.** The offset lives in
   `scripts/maven-coordinate.mjs` and nowhere else; typing `7.` by hand at the 1.0 cut asks
   Central for a version BELOW the last release, which is how two scripts were already wrong:
   ```bash
   CUR=$(sed -n 's:.*<version>\([0-9][0-9.]*\)</version>.*:\1:p' server/java/pom.xml | head -1)
   NEXT=$(node -e 'import("./scripts/maven-coordinate.mjs").then(m=>console.log(m.mavenVersion(process.argv[1])))' <npm-version>)
   echo "$CUR -> $NEXT"        # eyeball it BEFORE the sed; both are immutable once deployed
   grep -rl "$CUR" --include=pom.xml server/java | xargs sed -i "s/${CUR//./\\.}/$NEXT/g"
   ```
   (Verify every `<version>` the grep matched is the project version, not a third-party dep
   that happens to share the number.)
   Then assert the excluded modules are in sync: `scripts/check-pom-versions.sh`
   (also enforced on every push by `.githooks/pre-push` and by `scripts/ci-local.sh`).
2. **Validate locally:** `cd server/java && mvn -q clean verify -DskipTests` (or with tests / `scripts/integration-test.sh java` if runtime changed). Use `verify`, not `install`: a reactor build needs no installed artifacts ([RELEASING-java.md](RELEASING-java.md#3-local-smoke-build)). A hand-run `install` in `server/java` lands in the checkout-private `server/java/.m2/repository`, not the shared `~/.m2`.
3. **Deploy — ONE of two routes, never both** (a second deploy of a published version fails
   with `Component … already exists`): push a `java-v<maven-version>` tag, and
   `publish-java.yml` runs the deploy below in CI with the signing secrets (how `8.0.4`
   shipped; it takes no version override, so it deploys the COMMITTED version — do not fire
   it for an uncommitted pre-release); or run
   `node scripts/eject-release-gate.mjs <maven-version>` from the repository root (it must exit
   0; the workflow runs the same gate), `node scripts/check-release-ci.mjs` and
   `node scripts/answers-release-gate.mjs <maven-version>`, and then `mvn -Prelease deploy` from `server/java`.
   The `central-publishing-maven-plugin`
   (`<publishingServerId>central</publishingServerId>`, `<autoPublish>false</autoPublish>`,
   `<waitUntil>validated</waitUntil>`) uploads the signed bundle and waits until Central has
   **validated** it — then STOPS. **The artifacts are NOT live yet.** Auth + the GPG
   passphrase come from `~/.m2/settings.xml` (server ids `central` + `gpg-credentials`); the GPG
   secret key must be present (`gpg --list-secret-keys`). The release profile activates GPG signing
   + the javadoc/sources jars Central requires.

   **The owner presses Publish.** In the Sonatype Central Portal
   (`https://central.sonatype.com/` → the deployment for this version) the owner reviews the
   validated bundle and presses **Publish**; only then do the modules go live on Central. This is
   the deliberate review window that `autoPublish: false` buys (owner decision 2026-12-23). Do not
   run `scripts/finish-release.mjs` until after that — it gates the `v<version>` tag on the
   coordinates actually shipped, and Maven is one of them.
4. **Verify:** after the owner publishes, the modules appear at `https://central.sonatype.com/` / `https://repo1.maven.org/maven2/com/metaobjects/` (indexing takes minutes).

> Gotchas: Maven Central versions are immutable (like the others); `groupId` ownership is already
> verified for `com.metaobjects`; a missing GPG key or expired Central token fails the deploy with
> an auth error, not a clear message.
>
> **`central-publishing-maven-plugin 0.6.0` crashes COSMETICALLY** (`UnrecognizedPropertyException:
> "warnings"` while parsing Sonatype's response) — `mvn` exits non-zero, but the bundle DID upload.
> (That incident predates `autoPublish: false`, so the modules also went live on its own; today a
> deploy that reaches validation still needs the owner to press Publish.) Do **not** blindly re-run
> (versions are immutable) — first VERIFY:
> ```bash
> for m in metadata om omdb-ktx render codegen-spring spring-boot-starter; do
>   curl -s -o /dev/null -w "%{http_code} metaobjects-$m\n" \
>     "https://repo1.maven.org/maven2/com/metaobjects/metaobjects-$m/<version>/metaobjects-$m-<version>.pom"; done
> ```
> If all are `200`, the release is out — the error was just the response parse. Bump the plugin to
> ≥`0.7.0` to stop the crash on the next release.
>
> **A polling timeout can also report red after the deployment published.** `java-v8.0.11`
> failed with `Polling for … timed out before the deployment completed`, yet 8.0.11 is on
> Central (HTTP 200). Check Central with the loop above before any re-run: a re-run of a
> published version fails as a duplicate.
>
> **The runner's Maven version can change under the workflow.** `java-v8.1.0` was rejected with
> `Bundle has content that does NOT have a .pom file`: the `ubuntu-latest` (24.04) image (2026-10-12 and
> later) ships Maven 3.10.0, which writes `maven-metadata-local.xml` into the install target, and
> `central-publishing-maven-plugin 0.11.0` left it in the staged bundle. Fixed in plugin `0.12.0` (`8.1.0` published with it);
> if that signature returns, inspect the bundle for `maven-metadata-local.xml` and check the
> runner's `mvn -v` before suspecting the poms.

**The `minor.patch` is CONVERGENT across languages, not lockstepped** (standing policy since
0.25.0): npm, PyPI and NuGet share one `major.minor.patch` and Maven Central takes the same
`minor.patch` on **npm major + 7** — but a registry only takes a number when it actually publishes. A port with
no changed product file sits the release out and keeps its current version; the next time it ships,
it adopts whatever `minor.patch` is current and skips the gap.

This used to read *"every release bumps all four registries, with version-parity bumps where a port
has no changed file"* — which contradicted the very next sentence. The cross-language *behavior*
contract is the **conformance corpus + [`fixtures/conformance/CAPABILITIES.json`](../fixtures/conformance/CAPABILITIES.json)**:
each release states which capabilities/conformance level it satisfies, and *that* manifest — not a
shared version — is the coordination point. If the shared version is not the coordination point,
then publishing byte-identical content to three registries to keep that version aligned buys
nothing, and the phrase "version-parity bump" appeared ten times in `CHANGELOG.md` paying for it.
(Generated code runs without any MetaObjects runtime, so a language only publishes the libraries it
actually ships: runtime helpers, and codegen where it exists.)

**A lagging version is now information.** PyPI at `0.24.4` while npm is at `0.24.7` says PyPI has
had no product change since `0.24.4`. Under version-parity that was unreadable, because every
registry carried the same number whether or not anything in it had moved.

**One thing this broke, fixed in the same release.** The agent-context staleness nudge assumed the
four registries shared a `minor.patch`. Under convergent publishing a port legitimately sits behind
npm — while `meta agent-docs`, the canonical scaffolder for every port, stamps the npm version it
ran from — so every port nudged a correct setup, and the remedy re-stamped the same newer version:
[#347](https://github.com/metaobjectsdev/metaobjects/issues/347)'s permanently-loud advisory, in all
four ports at once. A context stamped by a **strictly newer** release is no longer treated as stale.
Anything not orderable as a plain `N.N.N` still nudges — prereleases, build metadata, and the
`0.0.0` unresolved-install sentinel — so the "any drift nudges" property is intact.

**Content, not version, decides in TypeScript (1.1.0).** `meta init` stamps a `contentHash` of the
shipped agent-context tree (and the docs ref its links are pinned to) into the manifest, and the
TypeScript check compares that hash: a context whose content differs from what this CLI ships
nudges even at an equal version, and one whose content is identical is silent at any version. A
manifest written before 1.1.0 has no hash and falls back to the version rule above. The C#,
Python and JVM checks keep the version rule: each stamps its own release into the manifest it
writes, and no port but TypeScript hashes the tree. A context stamped at that port's own version is
the context that release documents, so the version rule is the right answer there.

## Public-repo hygiene

This repo is public. Before committing release changes, ensure no local paths or private/consumer
names leak (the `.githooks/pre-commit` guard enforces this — activate with
`git config core.hooksPath .githooks`). See [CLAUDE.md](../CLAUDE.md) → *Public repository hygiene*.

**Commit identities on hosted pull requests.** The hosted `leak-scan` check also refuses a pull
request that has a commit whose author or committer matches the private word list. The list is the
repository secret `PRIVATE_DENYLIST`: the content of the maintainer's local denylist file (the one
`hooks.denyListPath` names), one extended regular expression per line. After you edit that file, update the secret:

```bash
gh secret set PRIVATE_DENYLIST < <your-denylist-file>
```

The log names commits, never the matched word. A pull request from a fork gets no secrets, so there
the check says the list was not available and passes. Added lines are not compared with the list,
because that scan prints the lines it matches.
