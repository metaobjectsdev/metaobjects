---
name: releasing
description: Use when cutting or publishing a release of the @metaobjectsdev npm/TypeScript packages — e.g. "do a release", "release 0.x.y", bumping the published npm version, promoting merged work to npm latest, or refreshing version references after a release.
disable-model-invocation: true
---

# Releasing the npm/TypeScript packages

Orchestrate a full-lockstep release of the `@metaobjectsdev/*` npm packages: gate
on readiness, build, publish a release candidate, smoke-test, **stop for human
confirmation**, promote to `latest`, tag, then propagate versions to docs + the
websites.

**Core principle:** evidence before every step; **npm versions are immutable**, so
the promote-to-`latest` step is irreversible and human-gated. Every phase is
idempotent — check "is this already done?" before doing it (a half-finished
release must be re-runnable without double-publishing or double-tagging).

**The mechanics live in [`docs/RELEASING.md`](../../../docs/RELEASING.md) (golden
rules, tier order, auth) and
[`docs/RELEASING-docs-checklist.md`](../../../docs/RELEASING-docs-checklist.md)
(every doc/site to refresh).** This skill is the *gated workflow* over them — read
both before publishing.

## When to use
- "Do a release", "ship 0.11.6", "publish to npm", "bump the published version".
- After a release-bound change is **merged to `main`** and you intend to publish it.
- Not for: committing/merging code (that's done first — release runs on merged `main`).

## Phase 0 — Preflight gate (ALL must pass; show the evidence)

Do not bump or publish anything until every check is green. Print each result.

| Check | Command | Pass condition |
|---|---|---|
| On `main`, synced | `git rev-parse --abbrev-ref HEAD`; `git fetch && git status -sb` | on `main`, `up to date with origin/main` |
| Clean tree | `git status --short` | no uncommitted **release-relevant** changes (an unrelated untracked file is fine; uncommitted source/version edits are not) |
| Work is **merged via a reviewed PR** | `gh pr list --state merged --base main --limit 5`; `gh pr view <#> --json reviews,mergedAt` | the release-bound PR is merged AND has a review/approval (or you explicitly note none was requested) |
| **CI green on the exact release SHA** | `gh run list --branch main --limit 5`; `gh pr checks <#>` | all required checks `pass` on `HEAD` — not "passed sometime" |
| Published vs local version | `npm view @metaobjectsdev/cli dist-tags.latest`; compare to `package.json` | you know current `latest` and the target bump |
| **Target version is free** | `npm view @metaobjectsdev/cli@<version> version` (a 404 = free); `git tag -l v<version>` | the target version is NOT already published or tagged (npm versions are permanent — a taken version can never be reused) |
| CHANGELOG ready | `sed -n '1,20p' CHANGELOG.md`; `ls changelog.d/` | an entry or a fragment exists, or you will add one (see Phase 8). `release.mjs` assembles the `changelog.d/` fragments into `[Unreleased]`; `node scripts/changelog-fragments.mjs --assemble` does it by hand |
| **`metamodelVersion` moved if the metamodel did** | `node scripts/check-metamodel-version.mjs` | exit 0. It diffs `expected-registry.json` against the last release tag and fails if the vocabulary changed without the version moving. Read its PROSE warning too — a rule can change with no machine-readable footprint (#210 changed only a `rules` string). Fix with `--set <version>`; detail with `--explain`. |
| **You CAN publish** | `gh run list --workflow publish-npm.yml --event push --limit 1` | the last release's run is `success`, so the trusted publisher works (see the note under this table) |

**Check that you CAN publish.** npm publishes from `publish-npm.yml` with trusted publishing, so no
token is needed once every package is registered (`scripts/npm-register-trusted-publisher.sh`, run
by the maintainer right before the first release that uses it). For the `--npm-token` fallback,
`scripts/release.mjs` runs `npm whoami` in preflight; do the same
by hand if you are publishing manually, and use an **Automation / bypass-2FA** token. A "Publish"
token passes `whoami`, shows `read-write`, passes `--dry-run`, and then `EOTP`s on every write,
at which point `bun publish` falls back to a browser flow that cannot complete non-interactively
(`--otp=` is ignored; a code must be piped on stdin). Verify BEFORE the version bump: the bump is
committed and pushed well before the first publish, so a dead credential strands the cut with
other registries already shipped. See `docs/RELEASING.md` → Prerequisites.

If the code-review check fails (no PR, or unmerged/dirty tree): **stop** — releases
ship reviewed, merged `main`, never a working tree.

**"It builds and `bun test` is green on my branch" is NOT the release bar.** The
in-workspace test suite structurally cannot catch the failures that matter for an
npm publish — a `devDependency` that should be a runtime `dependency` (present
in-workspace, so the test passes; only a clean external install fails), the stale
`bun.lock` sibling-pinning bug, or pnpm-strict resolution bugs. Local green tells
you nothing about whether the *published artifact* installs. That is what the RC +
external smoke test (Phases 4–5) exist to prove. Do not let urgency skip them.

### Two numbers, two contracts

**The package version and `metamodelVersion` answer different questions, and a release
may move either, both, or neither** (ADR-0035 Amendment 2):

- **package version** — did the SOFTWARE surface change? (exports, CLI flags,
  generated-code shape). This is what you publish.
- **`metamodelVersion`** — did the METADATA contract change? (registered vocabulary,
  canonical/interchange format, wire contract). A breaking metamodel change moves ITS
  major and **does not** force a package major.

Post-1.0 the caret rule no longer gates the metadata axis (`^1.0.0` accepts `1.1.0`), so
**a release that moves `metamodelVersion` must say so in the CHANGELOG** — that line is
the adopter's only signal. Bump with `node scripts/check-metamodel-version.mjs --set
<version>`, which writes all five declaring sites at once; a port left behind fails
`registry-conformance`, but only in that port's lane.

## Phase 1 — Decide scope + version

The lockstep set = every package currently at the previous version (it is NOT a
fixed list; the `client/web/packages/*` are in it, and the private `ai-runtime` and `conformance` are not). Enumerate it:

```bash
for f in server/typescript/packages/*/package.json client/web/packages/*/package.json; do
  node -e "const p=require('./$f'); if(p.version==='<PREV>'&&!p.private) console.log(p.version,p.name)"
done
```

`conformance` and `ai-runtime` are `private` (never publish). Confirm each candidate is
actually on npm (`npm view <pkg> dist-tags`). Patch bump unless a public API
changed; this repo bumps the whole set in lockstep.

**The generator tier never forces a MINOR — it is always a PATCH** (ADR-0035
**Amendment 4**). A new generator, a generator emitting different output, a reference
template rewritten: PATCH, however large the diff. Adopters own a COPY of each
generator under scaffold-and-own and take our edit only by re-running `meta gen`, so
the opt-in a MINOR would signal is already in the mechanism. What still moves the
package number is the codegen **ENGINE**'s surface, a runtime library's surface, or
CLI semantics; vocabulary moves `metamodelVersion` instead. Do NOT reason from
"generated output changed" — ask whose surface moved.

**Vocabulary is decided by FEATURE, not by kind** (ADR-0035 **Amendment 5**): a type,
subtype, attribute, enum value or view vocabulary that adds to or augments an EXISTING
feature is a PATCH, inert or not, as long as nothing existing is removed, narrowed or
reinterpreted; a whole new feature (its own docs page and tooling, as `requirement.*` was)
is a MINOR. See `docs/RELEASING.md` → "The vocabulary rule" for the feature test before
choosing the level. Any `metamodelVersion` move still publishes all four registries.

## Phase 2 — Build fresh (the stale-`dist` trap)

`dist/` is gitignored, `bun publish` does NOT rebuild, and `main` points at `dist/`
— a stale `dist` ships code *without* your change. `tsc` also leaves orphaned `.js`
for deleted sources, so **clean-rebuild**:

```bash
bun run clean && bun run build
```

Then spot-check `dist` reflects the change (a deleted file is gone, new code present).

## Phase 3 — RC version + lockfile + packed-deps verify

```bash
# bump the lockstep set to <version>-rc.1 (sed the "version" field of each)
node scripts/lock-versions.mjs && bun install --frozen-lockfile   # CRITICAL: re-pins workspace:* from the lockfile, not package.json
# verify a packed tarball pins siblings to the RC (catches the stale-lockfile bug):
( cd server/typescript/packages/cli && bun pm pack --destination /tmp/p )
tar -xzOf /tmp/p/*.tgz package/package.json | grep '@metaobjectsdev'   # must show <version>-rc.1, no workspace:*
```

## Phase 4 — Publish RC to `next`

Commit only the version change on top of a commit with a green `local-ci`, push the branch, then
`git tag npm-v<version>-rc.1 && git push origin npm-v<version>-rc.1`. `publish-npm.yml` publishes the
set in tier order to `next`. RC does not move `latest`.

## Phase 5 — External smoke test (npm AND pnpm)

In throwaway dirs, install the published RC and exercise it — pnpm's strict
`node_modules` catches resolution bugs npm hides:

```bash
npm i @metaobjectsdev/cli@next && npx meta --version && npx meta init && npx meta gen
pnpm add @metaobjectsdev/cli@next && pnpm exec meta --version
```

`meta --version` must report the RC. Any module-resolution error = a misclassified
dep; fix, bump `-rc.2`, repeat.

## Phase 6 — STOP. Confirm before promoting.

Promoting to `latest` is **irreversible** (npm versions are permanent — no reuse
even after unpublish). Summarize the evidence (CI SHA, packed deps, smoke results)
and get explicit human confirmation before Phase 7. Do not auto-promote.

## Phase 7 — Promote to `latest`

`bun run release <version>`: bumps the set, keeps the tested lock, checks the packed files, commits,
pushes the `npm-v<version>` tag, and waits for `publish-npm.yml` to publish in tier order.

## Phase 8 — Tag + GitHub release + changelog

```bash
git push origin main && git tag v<version> && git push origin v<version>
```
Add the `CHANGELOG.md` entry (Keep-a-Changelog format) if not already committed.

## Phase 9 — Cleanup

`npm deprecate <pkg>@<version>-rc.1 "superseded; use <version>"` for each package.

Retire the RC's `next` tag by **repointing, not deleting**: `npm dist-tag rm` is refused
for every token we hold. Repoint per package with `npm dist-tag add <pkg>@<version> next`,
or dispatch the npm dist-tag workflow for the whole set. See `docs/RELEASING.md` §4.

## Phase 10 — Propagate versions (docs + websites)

Walk [`docs/RELEASING-docs-checklist.md`](../../../docs/RELEASING-docs-checklist.md).
**npm-only edits** — the npm line bumps; NuGet/PyPI and Maven Central are *different
ports on different version lines* and must NOT change:
- This repo: `CHANGELOG.md`, `CLAUDE.md` Status, `README.md`, `docs/llms/llms.txt`,
  `docs/llms/llms-full.txt`, `docs/ports/typescript.md`.
- Site repo `metaobjectsdev.github.io` (→ metaobjects.dev): `www/index.html`,
  `www/llms.txt`, `www/llms-full.txt`. **Pushing deploys the live site** — confirm first.
- `metaobjects.com` is version-agnostic — no change.

Audit: `git grep -nE "0\.11\.1\b"` — every remaining old-npm hit must be a
NuGet/PyPI/C#/Python reference, never npm.

## Phase 11 — Verify the published release

`npm dist-tag ls <pkg>` (authoritative; `npm view` is CDN-cached) shows
`latest: <version>`. A clean external `npm i @metaobjectsdev/cli` → `meta --version`
reports `<version>`. Live site serves the new version (`curl metaobjects.dev/llms.txt`).

## Idempotency / resuming a half-done release
Before each action, check state: already-published version (`npm view`), tag exists
(`git tag -l`), dist-tag present (`npm dist-tag ls`). Re-publishing an existing npm
version FAILS by design — skip what's done, never force.

## Common mistakes
- **Shipping stale `dist`** — forgot `bun run clean && bun run build`; the tarball lacks your change.
- **Not updating `bun.lock`** after a version bump — siblings publish pinned to the *previous* version (uninstallable). Always `node scripts/lock-versions.mjs && bun install --frozen-lockfile`; never delete the lock, which re-resolves every third-party dependency. Then verify the packed tarball.
- **`npm publish` in a package directory** — ships the literal `workspace:*`, breaking every consumer.
- **Bumping NuGet/PyPI/Maven** version refs in docs — those are separate release lines; npm-only.
- **Trusting "CI is green"** without checking it's green on the *release SHA*.
- **Auto-promoting to `latest`** — it's immutable; always stop-and-confirm (Phase 6).
- **A changed golden/snapshot file is not "just regenerate"** — if generated output changed, prove the new output is correct (run the real conformance scenario) BEFORE regenerating the committed artifact.

## Red flags — STOP
- Working tree dirty (release-relevant), or the change isn't merged to `main` → not releasable yet.
- "It builds and `bun test` is green on my branch, just publish it" → local green ≠ releasable; the work must be merged + CI-green on the release SHA + RC-smoke-tested first.
- A required check is `pending`/`fail` on `HEAD` → wait/fix, don't override.
- Urgency pressure pushing you to skip the RC + npm/pnpm smoke test (Phases 4–5) → those are exactly what protect an immutable `latest`; never collapse them.
- About to publish to `latest` without human confirmation → stop.
- About to push the site repo without confirming the live deploy → stop.

## npm credentials and Trusted Publishing
The trusted publisher registration, the few uses left for the npm token, and its read-only auth
preflight are in `docs/RELEASING.md` → Prerequisites. Read them before the
first publish of a cut.

Separately, and optional: **Changesets** (per-PR intent files → a reviewable "Version
Packages" PR → automated bump + CHANGELOG). Adopting it would replace Phases 1/3/7's manual
steps; the preflight gate, smoke test, and stop-and-confirm in this skill stay.

## Verify with the committed script, not ad-hoc shell
`node scripts/release-verify.mjs [--preflight] [<version>] [--smoke]` is the one place
release verification lives — auth preflight, all four registries, stray dist-tags, and a
real external install in npm + pnpm (outside `/tmp`, so nothing shadows it). Use it
instead of improvising checks per release: the 0.24.0 cut was verified by a dozen
throwaway scripts, and the improvised auth check was a **write** against a published
package that could not be undone. **Never probe credentials by mutating a published
package.** It is read-only; extend it there when a release needs a check it lacks.
