#!/usr/bin/env bash
# Point a downstream project at the private PRE-RELEASE registry — and take it back off
# again — in one command per direction.
#
#   tools/prerelease/prerelease-link.sh link [--version 0.24.0-rc.3]
#   tools/prerelease/prerelease-link.sh unlink [--to 0.23.2]
#   tools/prerelease/prerelease-link.sh check
#
# Run it from the consumer project root, or pass --project <dir>. It detects which
# ecosystems the project uses (npm / python / nuget / maven) and configures only those.
#
# ── why the config is per-project and never machine-global ────────────────────────────
# A user-level ~/.npmrc, ~/.m2/settings.xml, ~/.config/NuGet/NuGet.Config or ~/.pypirc
# would be less typing and is the wrong answer, for three reasons:
#
#   1. It is invisible to the pin detector. The detector reads the PROJECT. A machine-wide
#      redirect leaves nothing in the repository to find, so "is this branch safe to merge?"
#      becomes unanswerable by any check — which is the whole failure this design exists to
#      make impossible.
#   2. It switches every project at once. You cannot have one consumer on a pre-release and
#      the rest on public releases, which is exactly the comparison you usually want.
#   3. A silent fall-back to user-level config is how a pre-release reached a PUBLIC registry
#      during this design's own validation: a tool ignored the config it was handed, found
#      the user-level file instead, and published for real. Machine-global config is not a
#      convenience here, it is the loaded gun.
#
# Everything this script writes is delimited by managed markers, so `unlink` removes exactly
# what `link` added and nothing else.
set -euo pipefail

BEGIN='# >>> metaobjects prerelease (managed) >>>'
END='# <<< metaobjects prerelease (managed) <<<'
XBEGIN='<!-- >>> metaobjects prerelease (managed) >>> -->'
XEND='<!-- <<< metaobjects prerelease (managed) <<< -->'

# The vendor coordinates this manages.
NPM_SCOPE='@metaobjectsdev'
# Packages in that scope with their own version line. They are never part of a candidate, so the
# private registry does not have them: `link` keeps them on the public registry.
NPM_OWN_LINE='admin-css admin-react admin-tokens'
PUBLIC_NPM="${MO_PUBLIC_NPM:-https://registry.npmjs.org}"
PY_DIST='metaobjects'
NUGET_PREFIX='MetaObjects'
MVN_GROUP='com.metaobjects'

HERE="$(cd "$(dirname "$0")" && pwd)"
PROJECT="$PWD"
ACTION="${1:-}"; shift || true
VERSION=""; TO=""; FRESH=0

while [ $# -gt 0 ]; do
  case "$1" in
    --project)  PROJECT="$(cd "$2" && pwd)"; shift 2 ;;
    --version)  VERSION="$2"; shift 2 ;;
    --to)       TO="$2"; shift 2 ;;
    --fresh)    FRESH=1; shift ;;
    --registry) MO_REGISTRY_BASE="$2"; shift 2 ;;
    --owner)    MO_REGISTRY_OWNER="$2"; shift 2 ;;
    -h|--help)  sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

say()  { printf '  %s\n' "$*"; }
ok()   { printf '\033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '\033[33m!\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

# ── registry config: flags, then env, then a registry.env next to this script ─────────
# Nothing is defaulted. The TOKEN is a credential and the OWNER is an account name, which
# are the obvious two — but the registry ADDRESS is infrastructure belonging to whoever
# runs it, and this repository is public, so a committed default would publish one
# operator's hostname to every reader and every fork. Reads are anonymous, so a
# collaborator outside the project needs the address and the owner, and no token:
#
#     MO_REGISTRY_BASE=https://<registry> MO_REGISTRY_OWNER=<owner> \
#       tools/prerelease/prerelease-link.sh link --version <ver>
# shellcheck source=/dev/null
[ -f "$HERE/registry.env" ] && . "$HERE/registry.env"
BASE="${MO_REGISTRY_BASE:-}"; OWNER="${MO_REGISTRY_OWNER:-}"; TOKEN="${MO_REGISTRY_TOKEN:-}"
BASE="${BASE%/}"

need_registry() {
  [ -n "$BASE" ]  || die "set MO_REGISTRY_BASE (or pass --registry) — the pre-release registry's base URL; see tools/prerelease/registry.env.example"
  [ -n "$OWNER" ] || die "set MO_REGISTRY_OWNER (or pass --owner) — the registry account that hosts the packages"
}
HOSTPORT="${BASE#*://}"

# ── version normalization — the same table as scripts/prerelease.mjs ──────────────────
# canonical  <base>-rc.<N>  ->  npm/nuget verbatim · PEP 440 <base>rc<N> · Maven <npm major + 7>.<min>.<pat>-rc.<N>
py_version()    { echo "$1" | sed -E 's/-rc\.([0-9]+)$/rc\1/'; }
# The JVM major runs npm major + 7 (ADR-0035): 0.x -> 7.x, 1.x -> 8.x. Derived here in shell
# rather than through scripts/maven-coordinate.mjs because this script is handed to
# collaborators on its own, and a JVM-only machine has no Node. test-prerelease-link.sh holds
# it to that module's mavenVersion() so the two cannot drift.
maven_version() {
  local v="$1"
  if [[ ! "$v" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)(-.+)?$ ]]; then
    printf '"%s" is not a three-part version\n' "$v" >&2
    return 1
  fi
  echo "$((10#${BASH_REMATCH[1]} + 7)).${BASH_REMATCH[2]}.${BASH_REMATCH[3]}${BASH_REMATCH[4]}"
}

# ── ecosystem detection ───────────────────────────────────────────────────────────────
# Detection walks the project, it does not test the root. A Maven- or pip-rooted monorepo
# with JS apps in sub-directories has no root package.json, so a root-only test skipped npm
# ENTIRELY — no .npmrc, no repin, nothing — and `link` still reported success. Every vendor
# dependency silently stayed on the previous release while the adopter believed they were
# testing the RC: a false green, which is worse than a hard failure for an evaluation.
has_npm()   { [ -n "$(project_find -name package.json | head -1)" ]; }
has_py()    { [ -n "$(project_find \( -name pyproject.toml -o -name 'requirements*.txt' \) | head -1)" ]; }
# Any .NET project/solution file at ANY depth — a single `ls a b c` would require ALL its
# arguments to exist (ls exits non-zero when ANY one is missing) and so essentially never
# fire for a real layout like MyApp.sln + src/MyApp/MyApp.csproj. obj/bin/node_modules are
# build output and vendored deps, not this project's choice of ecosystem.
has_nuget() {
  # `project_find` supplies the -print, so this takes the first line rather than -quit.
  [ -n "$(project_find \( -name '*.csproj' -o -name '*.fsproj' -o -name '*.vbproj' -o -name '*.sln' \) \
             -not -path '*/obj/*' -not -path '*/bin/*' | head -1)" ] || [ -n "$(dotnet_tool_manifests | head -1)" ]
}
has_mvn()   { [ -n "$(mvn_roots | head -1)" ]; }

# Every independent Maven build: a pom.xml with no pom.xml above it inside the project. A repo
# whose ports each have their own build (`ports/java/pom.xml`, `ports/kotlin/pom.xml`, no root
# pom) used to be skipped whole — `has_mvn` tested the root only — and each needed its own
# `link --project` run. A multi-module build is one root: its modules inherit the
# repositories, so only the root pom gets the managed block.
mvn_roots() {
  local f d up nested
  while IFS= read -r f; do
    d="${f%/*}"; up="$d"; nested=0
    while [ "$up" != "$PROJECT" ] && [ "$up" != "/" ]; do
      up="${up%/*}"
      [ -f "$up/pom.xml" ] && { nested=1; break; }
    done
    [ "$nested" -eq 0 ] && echo "$d"
  done < <(mvn_poms)
}

# Every Maven pom in the project, modules included: each may pin a com.metaobjects version.
mvn_poms() { project_find -name pom.xml -not -path '*/target/*'; }

# Every Python project: a directory holding a pyproject.toml, at any depth (virtualenvs and
# installed packages excluded). The root-only version left a `ports/python/` project on the
# public index while `link` reported success.
py_roots() {
  project_find -name pyproject.toml -not -path '*/.venv/*' -not -path '*/venv/*' \
      -not -path '*/site-packages/*' -not -path '*/target/*' \
    | while IFS= read -r f; do printf '%s\n' "${f%/*}"; done | sort -u
}

# .NET local tool manifests (`.config/dotnet-tools.json`, or `dotnet-tools.json` at a root)
# that install MetaObjects.Cli. The C# CLI is a tool, not a PackageReference, so repinning the
# packages left `dotnet meta` on the previous release.
dotnet_tool_manifests() {
  project_find -name dotnet-tools.json -not -path '*/obj/*' -not -path '*/bin/*' \
    | while IFS= read -r f; do grep -qi '"metaobjects\.cli"' "$f" && echo "$f"; done
}

detected() {
  local d=()
  has_npm   && d+=(npm)
  has_py    && d+=(python)
  has_nuget && d+=(nuget)
  has_mvn   && d+=(maven)
  [ ${#d[@]} -gt 0 ] || die "no npm / python / nuget / maven project found in $PROJECT"
  echo "${d[@]}"
}

# Does <file> end in a newline? Absent/empty counts as "yes" — there is nothing to preserve,
# and a freshly written file's own trailing newline is intentional, not a byte this check
# exists to protect.
ends_in_newline() {  # ends_in_newline <file>
  [ -s "$1" ] || return 0
  [ "$(tail -c1 "$1" | wc -l)" -eq 1 ]
}

# `ends_in_newline`, captured into a variable BEFORE a rewrite so `finish_rewrite` can restore
# it afterward (a plain `&&`/`||` can't survive being stored and read back later).
had_newline() { ends_in_newline "$1" && echo 1 || echo 0; }

# In-place extended-regex sed that works on GNU and BSD (macOS) sed alike. Both accept the
# backup suffix only ATTACHED to -i (-i.suffix); a bare `-i -E` makes BSD sed take "-E" as the
# suffix, leaving <file>-E behind and running the expression as a basic regex, whose ( ) groups
# do not capture. Neither sed adds a missing trailing newline here (verified on both).
sed_inplace() {  # sed_inplace <expression> <file>
  sed -E -i.mo-sed-bak "$1" "$2" && rm -f "$2.mo-sed-bak"
}

# Every in-place rewrite in this script writes to a tmp file and moves it over the original.
# awk's `print` unconditionally terminates the last line with a newline, even when the file
# being rewritten had none — so a no-op "link, then unlink" round trip left every pom.xml that
# lacked a trailing newline with one, which `git status` then reported as modified. sed
# does not have this problem (verified: `sed_inplace` above preserves a missing trailing newline whether
# or not anything matched), so only the awk call sites route through this. <had> is
# `had_newline` captured on <file> immediately before the awk call that produced <tmpfile>; a
# caller that already knows nothing needs preserving can pass "1", which is a no-op here.
# In-place extended-regex sed that works on GNU and BSD (macOS) sed alike. Both accept the
# backup suffix only ATTACHED to -i (-i.suffix); a bare `-i -E` makes BSD sed take "-E" as the
# suffix, leaving <file>-E behind and running the expression as a basic regex, whose ( ) groups
# do not capture. Neither sed adds a missing trailing newline here (verified on both).
sed_inplace() {  # sed_inplace <expression> <file>
  sed -E -i.mo-sed-bak "$1" "$2" && rm -f "$2.mo-sed-bak"
}

finish_rewrite() {  # finish_rewrite <file> <tmpfile> <had 0|1>
  local f="$1" tmp="$2" had="$3"
  mv "$tmp" "$f"
  [ "$had" = 1 ] && return 0
  [ -s "$f" ] || return 0
  # `&&` as a function's own LAST statement would make a false test here (nothing to trim)
  # the function's own return status, aborting the caller under `set -e` — the same trap
  # `repin_pom` hit below. The explicit `if` + trailing `return 0` is this fixup's whole job:
  # best-effort, never a reason to fail the rewrite it is cleaning up after.
  if ends_in_newline "$f"; then truncate -s -1 "$f"; fi
  return 0
}

# The END marker of a block appended to a file, ending in a newline only when the file did
# before the block was added (<had>, from `had_newline`). The newline that separates the
# file's last line from the block is the one the block's END would otherwise carry, so
# `strip_block` hands the file back with its own final-newline state.
end_block() {  # end_block <had 0|1>
  if [ "$1" = 1 ]; then echo "$END"; else printf '%s' "$END"; fi
}

# Remove a managed block from a file, leaving the rest byte-identical.
strip_block() {  # strip_block <file> <begin> <end>
  local f="$1" b="$2" e="$3" had
  [ -f "$f" ] || return 0
  had="$(had_newline "$f")"
  awk -v b="$b" -v e="$e" '
    index($0,b) { skip=1 } !skip { print } index($0,e) { skip=0 }
  ' "$f" > "$f.tmp" && finish_rewrite "$f" "$f.tmp" "$had"
  # a file that is now empty (or only blank lines) was entirely ours
  if [ ! -s "$f" ] || ! grep -q '[^[:space:]]' "$f"; then rm -f "$f"; fi
}

# The shared exclude file `local_exclude` writes to — the clone's common-dir info/exclude.
# --git-path, not --git-dir: in a linked worktree the git dir is a private directory, and the
# exclude file git READS is the shared one in the common dir, used by every worktree of this
# clone — git has no per-worktree exclude file, so there is nowhere else for a local-only
# ignore rule to go. `local_exclude` keeps its footprint exact instead. The answer is relative to the directory git
# ran in, or absolute when the git dir is elsewhere; joining an absolute one onto $PROJECT is
# what once wrote a stray `home/.../info/exclude` tree into the work tree.
exclude_file() {
  local ex
  ex="$(git -C "$PROJECT" rev-parse --git-path info/exclude 2>/dev/null)" || return 0
  case "$ex" in /*) echo "$ex" ;; *) echo "$PROJECT/$ex" ;; esac
}

# The paths `local_exclude` currently manages, one per line — read back out of its own block
# so a later call can add to it without re-stating what earlier calls already put there, and
# so `unlink` can remove the whole block by identity rather than line by line.
exclude_block_lines() {  # exclude_block_lines <file>
  awk -v b="$BEGIN" -v e="$END" '
    index($0,b) { skip=1; next } index($0,e) { skip=0; next } skip { print }
  ' "$1" 2>/dev/null
}

# The lines of the exclude file outside the managed block: a user's own rules, and the bare
# entries an earlier version of this script wrote before it kept them in a block.
exclude_outside_lines() {  # exclude_outside_lines <file>
  awk -v b="$BEGIN" -v e="$END" '
    index($0,b) { skip=1; next } index($0,e) { skip=0; next } !skip { print }
  ' "$1" 2>/dev/null
}

# Every exclude entry `link` writes for this project, named from the repository root.
written_exclude_paths() {
  local prefix root rel
  prefix="$(git -C "$PROJECT" rev-parse --show-prefix 2>/dev/null || true)"
  while IFS= read -r root; do echo "$prefix$(rel_prefix "$root").npmrc"; done < <(npm_install_roots)
  if has_nuget; then echo "${prefix}NuGet.config"; fi
  while IFS= read -r root; do
    rel="$(rel_prefix "$root")"
    echo "$prefix${rel}.mvn/settings.xml"; echo "$prefix${rel}.mvn/maven.config"
  done < <(mvn_roots)
}

# An earlier version of this script wrote its exclude entries as bare lines, outside any block.
# They are indistinguishable from a line a user added, so they are named, never removed.
legacy_exclude_notice() {
  local ex stale p cmd
  ex="$(exclude_file)"
  [ -n "$ex" ] && [ -f "$ex" ] || return 0
  stale="$(written_exclude_paths | sort -u | grep -xF -f <(exclude_outside_lines "$ex") || true)"
  [ -n "$stale" ] || return 0
  warn "$ex holds entries outside the managed block that name files this script writes."
  warn "They may have been left by an earlier version of this script; keep any you added yourself."
  warn "unlink never removes a line it did not put in its block:"
  cmd="grep -vxF"
  while IFS= read -r p; do
    printf '    %s\n' "$p"
    cmd+=" -e $(printf '%q' "$p")"
  done <<< "$stale"
  say "once no work tree of this clone is linked, remove them with:"
  say "  { $cmd $(printf '%q' "$ex") || [ \$? -eq 1 ]; } > $(printf '%q' "$ex.tmp") && mv $(printf '%q' "$ex.tmp") $(printf '%q' "$ex")"
}

# Keep an untracked managed file out of commits without touching the shared .gitignore or any
# line a user put in info/exclude themselves. Everything this adds lives in one managed block:
# `unlink` removes exactly that block via `strip_block`, never a line it did not add,
# and a repeated `link` is idempotent — a path already in the block is left alone no matter
# how many install roots or `link` runs ask for it.
local_exclude() {  # local_exclude <relative-path>
  local rel="$1" ex prefix line
  ex="$(exclude_file)"
  [ -n "$ex" ] || return 0
  # Exclude patterns are relative to the repository root, and $PROJECT may be a subdirectory.
  prefix="$(git -C "$PROJECT" rev-parse --show-prefix 2>/dev/null || true)"
  mkdir -p "$(dirname "$ex")"
  [ -f "$ex" ] || : > "$ex"
  line="$prefix$rel"
  exclude_block_lines "$ex" | grep -qxF "$line" && return 0
  exclude_outside_lines "$ex" | grep -qxF "$line" && return 0
  set_exclude_block "$ex" "$(exclude_block_lines "$ex"; printf '%s\n' "$line")"
}

# Replace the managed block in the exclude file with these lines, one per line; with none,
# the block is removed and nothing is written in its place.
set_exclude_block() {  # set_exclude_block <exclude-file> <lines>
  local ex="$1" lines="$2"
  strip_block "$ex" "$BEGIN" "$END"
  [ -n "$lines" ] || return 0
  { [ -s "$ex" ] && { cat "$ex"; ends_in_newline "$ex" || echo; }
    echo "$BEGIN"; printf '%s\n' "$lines"; echo "$END"
  } > "$ex.tmp" && mv "$ex.tmp" "$ex"
}

# Every work tree of this clone, this one included, one path per line. They all read the same
# exclude file, so an entry any of them still needs must outlive an `unlink`.
worktrees() {
  git -C "$PROJECT" worktree list --porcelain 2>/dev/null | sed -n 's/^worktree //p' || true
}

# Whether a file is one `link` wrote and has not removed: it carries a managed marker, or, for
# .mvn/maven.config, which has no room for one, the settings.xml written beside it does.
is_managed_file() {  # is_managed_file <path>
  local f="$1"
  case "$f" in */.mvn/maven.config) f="${f%maven.config}settings.xml" ;; esac
  [ -f "$f" ] && grep -qF -e "$BEGIN" -e "$XBEGIN" "$f"
}

# Refuse to report success while a file this script wrote could still be committed. The managed
# .npmrc can hold a registry credential, and `git add -A` takes anything untracked and not ignored.
# A tracked file is the project's own (the caller has already warned); outside a repository there
# is nothing to commit.
assert_ignored() {  # assert_ignored <relative-path>...
  git -C "$PROJECT" rev-parse --git-dir >/dev/null 2>&1 || return 0
  local rel bad=()
  for rel in "$@"; do
    tracked "$rel" && continue
    git -C "$PROJECT" check-ignore -q -- "$rel" || bad+=("$rel")
  done
  [ ${#bad[@]} -eq 0 ] || die "git does not ignore: ${bad[*]} — they hold the registry address (and a token when one was needed), and 'git add -A' would commit them. Add them to .git/info/exclude or .gitignore, then run link again."
}

tracked() { git -C "$PROJECT" ls-files --error-unmatch "$1" >/dev/null 2>&1; }

# Directories under $PROJECT that are their own repository root — a linked git worktree,
# a submodule, or a vendored unrelated checkout. Everything beneath one belongs to a
# DIFFERENT working tree, on a different branch, with its own dependency pins.
#
# `-not -path '*/.git/*'` does not cover this and cannot: a linked worktree's `.git` is a
# FILE (holding `gitdir: …`), not a directory, so nothing under it was ever pruned. The
# damage is not a stray edit — `unlink` runs the same walk with `--to`, which defaults to
# the current public `latest`, so a link/unlink round-trip silently RELOCATES an unrelated
# branch's pin to a version it was never on. Matching `.git` of either kind is what makes
# the prune correct, and it picks up submodules and vendored repos for free.
foreign_roots() {
  find "$PROJECT" -mindepth 2 -name .git -not -path '*/node_modules/*' -printf '%h\n' 2>/dev/null
}

# `find` over THIS worktree only. Callers pass the match expression; pruning is ours.
project_find() {  # project_find <find-expression...>
  local prune=( -name node_modules -o -name .git ) r
  while IFS= read -r r; do prune+=( -o -path "$r" ); done < <(foreign_roots)
  find "$PROJECT" \( "${prune[@]}" \) -prune -o \( "$@" \) -print 2>/dev/null
}

# "$1" as a path under $PROJECT with a trailing slash — empty when "$1" IS $PROJECT, so
# "${rel}file" names a root file bare and a nested one at its depth. The git-exclude paths
# and the lockfile names all need this same rule, spelled once.
rel_prefix() { local p="${1#"$PROJECT"/}"; [ "$p" = "$1" ] && echo "" || echo "$p/"; }

# Every independent npm install root: a directory owning a lockfile, plus $PROJECT.
# npm and bun read `.npmrc` from the CURRENT directory and the user level — neither walks
# up — so a sub-project with its own lockfile needs its own registry config or it resolves
# the vendor scope against the public registry and fails `notarget` at install time.
npm_install_roots() {
  { # $PROJECT only when it is itself a JS root — a Maven- or pip-rooted repo would
    # otherwise collect a stray .npmrc it has no manifest to use.
    [ -f "$PROJECT/package.json" ] && echo "$PROJECT"
    project_find \( -name package-lock.json -o -name npm-shrinkwrap.json -o -name yarn.lock \
                 -o -name pnpm-lock.yaml -o -name bun.lock -o -name bun.lockb \) \
      | while IFS= read -r f; do dirname "$f"; done
  } | sort -u
}

# Does the registry serve reads without credentials? If it does, no project file ever has
# to hold a token — which is worth a probe. Returns 0 on 2xx, 1 on HTTP 401/403 (auth
# required), and 2 on a timeout, connection failure or other non-2xx response (setting
# ANON_READ_ERR).
REGISTRY_MAX_TIME="${MO_REGISTRY_MAX_TIME:-30}"
ANON_READ_ERR=""
anon_read_ok() {
  local errfile code rc=0
  errfile="$(mktemp)"
  code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time "$REGISTRY_MAX_TIME" \
    "$BASE/api/packages/$OWNER/npm/$NPM_SCOPE%2Fcli" 2>"$errfile")" || rc=$?
  ANON_READ_ERR="$(cat "$errfile")"
  rm -f "$errfile"
  if [ "$rc" = 0 ] && [[ "$code" =~ ^[0-9]+$ ]] && [ "$code" -ge 200 ] && [ "$code" -lt 300 ]; then
    return 0
  fi
  if [ "$code" = 401 ] || [ "$code" = 403 ]; then
    return 1
  fi
  if [ "$rc" = 28 ]; then
    ANON_READ_ERR="registry probe timed out after ${REGISTRY_MAX_TIME}s ($BASE)${ANON_READ_ERR:+: $ANON_READ_ERR}"
  elif [ "$rc" != 0 ]; then
    ANON_READ_ERR="registry probe connection failed ($BASE)${ANON_READ_ERR:+: $ANON_READ_ERR}"
  else
    ANON_READ_ERR="registry probe returned HTTP $code ($BASE)"
  fi
  return 2
}

# ── version repinning, per ecosystem ──────────────────────────────────────────────────
# `unlink` must repin EVERY vendor dependency, not just the one that was installed by
# hand. The scaffolding CLI writes @metaobjectsdev/codegen-ts and @metaobjectsdev/metadata
# into a project's devDependencies at whatever version it was itself, so repinning only
# the obvious entry leaves the project resolving a pre-release it never asked for and
# failing with `notarget` on the next clean install.
repin_npm() {  # repin_npm <version|"">
  local v="$1"; [ -n "$v" ] || return 0
  # EVERY manifest, not just the root one. A workspace/monorepo keeps its vendor
  # dependencies in the member packages, so repinning only `$PROJECT/package.json`
  # leaves them resolving the OLD version — from a private registry that has only the
  # pre-release. The next clean install then fails `notarget`, which is the same failure
  # this function's other half exists to prevent, reached from a different direction.
  # (The nuget and python paths already walk/glob; npm was the odd one out.)
  # Which manifests were actually rewritten, for the caller to report on. `link_npm` warns
  # per TRACKED entry (#338); `unlink_all` deliberately does not — there the repin restores
  # the public version, which is exactly what you DO want to commit.
  REPINNED_NPM_MANIFESTS=()
  local total=0 changed=0 n
  while IFS= read -r f; do
    n="$(node -e '
      const fs=require("fs"), f=process.argv[1], v=process.argv[2], scope=process.argv[3], ownLine=process.argv[4].split(" ");
      let raw; try { raw = fs.readFileSync(f,"utf8"); } catch { console.log(0); process.exit(0); }
      let p; try { p = JSON.parse(raw); } catch { console.log(0); process.exit(0); }
      // PARSE to decide WHICH keys change; SUBSTITUTE textually to change them. The
      // round-trip through JSON.stringify(p,null,2) rewrote the whole file: a tab-indented
      // manifest produced 100 changed lines for one pin, and a \uXXXX escape inside a
      // description came back as a literal character. That works directly against the rule
      // this tool is trying to enforce — "never commit what link writes to a tracked file"
      // is unenforceable if a reviewer has to find one pin among fifty reformatted lines.
      // Substitution leaves the file byte-identical apart from the version literals, so
      // indentation, escapes and line endings all survive without special-casing any of them.
      const keys = new Set();
      for (const s of ["dependencies","devDependencies","peerDependencies","optionalDependencies"])
        for (const k of Object.keys(p[s]||{}))
          if (k.startsWith(scope+"/") && !ownLine.includes(k.slice(scope.length+1))) keys.add(k);
      let out = raw, n = 0;
      for (const k of keys) {
        const re = new RegExp("(\"" + k.replace(/[.*+?^${}()|[\]\\]/g,"\\$&") + "\"\\s*:\\s*\")[^\"]*(\")", "g");
        out = out.replace(re, (_m,a,b) => { n++; return a + v + b; });
      }
      if (n) fs.writeFileSync(f, out);
      console.log(n);
    ' "$f" "$v" "$NPM_SCOPE" "$NPM_OWN_LINE" 2>/dev/null || echo 0)"
    total=$(( total + n ))
    if [ "$n" -gt 0 ]; then
      changed=$(( changed + 1 ))
      REPINNED_NPM_MANIFESTS+=( "$f" )
    fi
  done < <(project_find -name package.json)
  say "repinned $total $NPM_SCOPE/* dependencies to $v across $changed manifest(s)"
}

# Both scripts below edit a manifest as text and need the same object in it.
top_level_object_js() {
  cat <<'JS'
/** Where the object that is the value of a top-level key starts and ends, inside its braces. */
function topLevelObject(text, name) {
  let depth = 0, from;
  for (const m of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]]/g)) {
    if (m[0] === "{" || m[0] === "[") depth++;
    else if (m[0] === "}" || m[0] === "]") {
      depth--;
      if (depth === 1 && from !== undefined) return [from, m.index];
    } else if (depth === 1 && m[0] === `"${name}"`) {
      const open = /^\s*:\s*\{/.exec(text.slice(m.index + m[0].length));
      if (open) from = m.index + m[0].length + open[0].length;
    }
  }
}
JS
}

# ── the packages with their own version line ──────────────────────────────────────────
# Not repinning them is not enough: `.npmrc` can only redirect a whole scope, so the install
# would still ask the private registry for them and get a 404. A tarball URL is the one form
# that ignores the scope's registry. The install root's manifest gets one override per package
# (which also covers workspace members, and one such package depending on another), and a
# direct dependency there gets the same URL, because npm refuses an override that differs.
own_line_link() {  # own_line_link <install-root> <manifest>... -> 0 when the root manifest changed
  { top_level_object_js; cat <<'JS'
const fs = require("fs"), path = require("path"), { execFileSync } = require("child_process");
const [pub, scope, names, root, ...manifests] = process.argv.slice(2);
const own = new Set(names.split(" ").map((n) => `${scope}/${n}`));
const tarball = (k, v) => `${pub}/${k}/-/${k.split("/")[1]}-${v}.tgz`;
const warn = (m) => console.error(`\x1b[33m!\x1b[0m ${m}`);
const SECTIONS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const rootFile = path.join(root, "package.json");
const url = new Map();
const todo = [];
for (const f of [rootFile, ...manifests.filter((m) => m !== rootFile)]) {
  let p; try { p = JSON.parse(fs.readFileSync(f, "utf8")); } catch { continue; }
  for (const s of SECTIONS) for (const [k, spec] of Object.entries(p[s] ?? {})) {
    if (!own.has(k)) continue;
    const v = /^[\^~]?(\d+\.\d+\.\d+)$/.exec(spec)?.[1] ?? /-(\d+\.\d+\.\d+)\.tgz$/.exec(spec)?.[1];
    if (v === undefined || (spec.endsWith(".tgz") && spec !== tarball(k, v))) {
      if (!/^(workspace|file|link|git|https?)[:+]/.test(spec)) warn(`${k} "${spec}" is not a plain version, so it is left alone and will be looked up on the private registry`);
    } else if (!url.has(k)) { url.set(k, tarball(k, v)); todo.push([k, v]); }
    else if (url.get(k) !== tarball(k, v)) warn(`${k} is declared at more than one version; the install uses ${url.get(k)}`);
  }
}
// What those packages depend on among themselves.
for (let next; (next = todo.shift());) {
  const [k, v] = next;
  let deps;
  try {
    deps = JSON.parse(execFileSync("curl", ["-fsSL", "--max-time", "20", `${pub}/${k}/${v}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })).dependencies ?? {};
  } catch { warn(`could not read ${k}@${v} from ${pub}; the install may fail on a package it depends on`); continue; }
  for (const [d, spec] of Object.entries(deps)) {
    const dv = /\d+\.\d+\.\d+/.exec(spec)?.[0];
    if (own.has(d) && !url.has(d) && dv) { url.set(d, tarball(d, dv)); todo.push([d, dv]); }
  }
}
if (url.size === 0 || !fs.existsSync(rootFile)) process.exit(1);

// Edited as text, like repin_npm: everything but these entries keeps its bytes.
const raw = fs.readFileSync(rootFile, "utf8");
const manifest = JSON.parse(raw);
const direct = new Set(SECTIONS.flatMap((s) => Object.keys(manifest[s] ?? {})));
const field = fs.existsSync(path.join(root, "yarn.lock")) ? "resolutions" : "overrides";
if (fs.existsSync(path.join(root, "pnpm-lock.yaml"))) warn(`pnpm reads its overrides elsewhere: add ${[...url].map(([k, u]) => `"${k}": "${u}"`).join(", ")} to them if the install cannot find a package`);
let out = raw;
for (const [k, u] of url) if (direct.has(k)) {
  const key = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  out = out.replace(new RegExp(`("${key}"\\s*:\\s*")[\\^~]?\\d+\\.\\d+\\.\\d+(")`, "g"), (_m, a, b) => a + u + b);
}
const have = manifest[field];
const added = [...url].filter(([k]) => have?.[k] === undefined).map(([k, u]) => `"${k}": "${u}"`).join(", ");
if (added !== "") {
  const at = topLevelObject(out, field)?.[0];
  const nl = raw.includes("\r\n") ? "\r\n" : "\n";
  const indent = /\{\r?\n([ \t]+)"/.exec(raw)?.[1];
  const empty = have !== undefined && Object.keys(have).length === 0;
  out = at === undefined
    ? out.replace("{", () => `{${indent === undefined ? " " : nl + indent}"${field}": { ${added} },`)
    : `${out.slice(0, at)} ${added}${empty ? " " : ","}${out.slice(at)}`;
}
if (out === raw) process.exit(1);
JSON.parse(out);
fs.writeFileSync(rootFile, out);
JS
  } | node - "$PUBLIC_NPM" "$NPM_SCOPE" "$NPM_OWN_LINE" "$@"
}

# Takes out what `own_line_link` wrote, for a manifest the pin record could not restore: a
# dependency goes back to the plain version its URL names.
own_line_unlink() {
  local f
  while IFS= read -r f; do
    { top_level_object_js; cat <<'JS'
const fs = require("fs");
const [pub, scope, names, f] = process.argv.slice(2);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const entry = `"${esc(scope)}/(${names.split(" ").join("|")})"\\s*:\\s*"${esc(pub)}/${esc(scope)}/\\1/-/\\1-(\\d+\\.\\d+\\.\\d+)\\.tgz"`;
const raw = fs.readFileSync(f, "utf8");
let out = raw;
for (const field of ["overrides", "resolutions"]) {
  const span = topLevelObject(out, field);
  if (span === undefined) continue;
  const [from, to] = span;
  const body = out.slice(from, to);
  // A nested object is matched first so that it is kept as it is.
  let left = body.replace(new RegExp(`\\{[^{}]*\\}|(?:\\r?\\n)?[ \\t]*${entry}[ \\t]*,?`, "g"), (m) => (m.startsWith("{") ? m : ""));
  if (left === body) continue;
  left = left.replace(/,(\s*)$/, "$1");
  const close = /^\}\s*,/.exec(out.slice(to));
  out = left.trim() === "" && close
    ? out.slice(0, out.lastIndexOf(`"${field}"`, from)).replace(/(?:\r?\n)?[ \t]*$/, "") + out.slice(to + close[0].length)
    : out.slice(0, from) + left + out.slice(to);
}
out = out.replace(new RegExp(entry, "g"), (_all, name, v) => `"${scope}/${name}": "${v}"`);
if (out !== raw) { JSON.parse(out); fs.writeFileSync(f, out); }
JS
    } | node - "$PUBLIC_NPM" "$NPM_SCOPE" "$NPM_OWN_LINE" "$f"
  done < <(project_find -name package.json)
}

repin_py() {  # repin_py <version|"">
  local v="$1"; [ -n "$v" ] || return 0
  local pv root; pv="$(py_version "$v")"
  while IFS= read -r root; do
    for f in "$root/pyproject.toml" "$root"/requirements*.txt "$root"/constraints*.txt; do
      [ -f "$f" ] || continue
      sed_inplace "s/(${PY_DIST}[[:space:]]*)(==|>=|~=)[[:space:]]*[0-9][^\"',[:space:]]*/\\1==${pv}/g" "$f"
    done
  done < <( { echo "$PROJECT"; py_roots; } | sort -u)
  say "repinned $PY_DIST to $pv"
}

repin_nuget() {  # repin_nuget <version|"">
  local v="$1"; [ -n "$v" ] || return 0
  while IFS= read -r f; do
    sed_inplace "s|(<PackageReference[^>]*Include=\"${NUGET_PREFIX}[^\"]*\"[^>]*Version=\")[^\"]*(\")|\\1${v}\\2|g" "$f"
  done < <(project_find \( -name '*.csproj' -o -name '*.fsproj' -o -name 'Directory.Packages.props' \) \
             -not -path '*/obj/*' -not -path '*/bin/*')
  say "repinned ${NUGET_PREFIX}* package references to $v"
  # The tool's version, textually, in its own entry only: the rest of the manifest is untouched.
  local m pinned
  while IFS= read -r m; do
    node -e '
      const fs=require("fs"), f=process.argv[1], v=process.argv[2];
      const raw=fs.readFileSync(f,"utf8");
      const entry=/("metaobjects\.cli"\s*:\s*\{[^{}]*?"version"\s*:\s*")[^"]*(")/gi;
      if (!entry.test(raw)) process.exit(3);
      const out=raw.replace(entry, (_m,a,b) => a + v + b);
      if (out !== raw) fs.writeFileSync(f, out);
    ' "$m" "$v" && pinned=1 || pinned=0
    if [ "$pinned" = 1 ]; then say "repinned MetaObjects.Cli to $v in ${m#"$PROJECT"/}"
    else warn "${m#"$PROJECT"/} names MetaObjects.Cli but no version for it was found: nothing pinned"; fi
  done < <(dotnet_tool_manifests)
}

repin_mvn() {  # repin_mvn <version|"">
  local v="$1"; [ -n "$v" ] || return 0
  local mv pom; mv="$(maven_version "$v")"
  while IFS= read -r pom; do repin_pom "$pom" "$mv"; done < <(mvn_poms)
}

repin_pom() {  # repin_pom <pom.xml> <maven version>
  local pom="$1" mv="$2" rel="${1#"$PROJECT"/}"
  # A version property is the idiomatic single point of control. When the project has one,
  # rewrite ONLY that: expanding ${metaobjects.version} into a literal would silently
  # destroy the indirection the project chose, and unlink would never put it back.
  if grep -q '<metaobjects\.version>' "$pom"; then
    local before after
    before="$(cat "$pom")"
    sed_inplace "s|(<metaobjects\\.version>)[^<]*(</metaobjects\\.version>)|\\1${mv}\\2|g" "$pom"
    after="$(cat "$pom")"
    # Only when the property's value actually changed — a second `link` at the same version
    # (or a pom already pinned to $mv) must not claim a repin that did not happen.
    [ "$before" != "$after" ] && say "repinned $MVN_GROUP dependencies to $mv in $rel (via <metaobjects.version>)"
    return 0
  fi
  grep -q "$MVN_GROUP" "$pom" || return 0
  # No property: rewrite the <version> of each com.metaobjects <dependency> or <plugin>, at any
  # depth (a plugin's own <dependencies> included). Only an element's OWN version counts: one
  # inside its <configuration>, <executions>, <dependencies> or <exclusions> belongs to something
  # else, and Maven does not fix where among its children an element puts <version>, so the
  # whole element is read before deciding.
  #
  # A module pom that only REFERENCES the parent's ${metaobjects.version} (no literal <version>
  # of its own) matches `grp` above because the groupId appears on some line, but this loop's
  # own property-reference guard, just below, means it never gsubs anything — `rep` is the
  # actual substitution count, not "did this pom mention com.metaobjects at all", so "repinned"
  # is reported only when something really changed (a module pinned entirely through its
  # parent's property was once reported as repinned with nothing in the file touched). A line
  # already at $mv is not counted either: the substitution matches it but leaves it unchanged.
  local had rep
  had="$(had_newline "$pom")"
  rep="$(awk -v grp="$MVN_GROUP" -v ver="$mv" '
    { L[NR] = $0 }
    END {
      sp = 0; rep = 0
      for (i = 1; i <= NR; i++) {
        s = L[i]
        if (s ~ /<(dependency|plugin)>/) { sp++; ours[sp] = 0; nest[sp] = 0; vline[sp] = 0; continue }
        if (sp == 0) continue
        if (s ~ /<\/(dependency|plugin)>/) {
          # A property reference (${metaobjects.version}, inherited from a parent pom) is the
          # indirection the property branch above preserves: rewriting it to a literal would
          # cut the module off from its parent, and unlink would never put it back.
          if (ours[sp] && vline[sp] && L[vline[sp]] !~ /<version>[[:space:]]*\$\{/) {
            was = L[vline[sp]]
            gsub(/<version>[^<]*<\/version>/, "<version>" ver "</version>", L[vline[sp]])
            if (L[vline[sp]] != was) rep++
          }
          sp--; continue
        }
        if (nest[sp] == 0) {
          if (s ~ "<groupId>[[:space:]]*" grp "[[:space:]]*</groupId>") ours[sp] = 1
          if (s ~ /<version>/) vline[sp] = i
        }
        if (s ~ /<(dependencies|configuration|executions|exclusions)>/) nest[sp]++
        if (s ~ /<\/(dependencies|configuration|executions|exclusions)>/) nest[sp]--
      }
      for (i = 1; i <= NR; i++) print L[i]
      print rep > "/dev/stderr"
    }
  ' "$pom" 2>&1 1>"$pom.tmp")"
  finish_rewrite "$pom" "$pom.tmp" "$had"
  # `&&` as the function's own last statement would make a zero `rep` (nothing changed — the
  # case this whole fix is about) the function's return status, aborting the caller under
  # `set -e`.
  if [ "${rep:-0}" -gt 0 ]; then say "repinned $MVN_GROUP dependencies to $mv in $rel"; fi
  return 0
}

# Which package manager owns a root, from the lockfile it keeps. Decides the command we
# tell the adopter to run: printing `npm install` at a bun-managed repo silently migrates
# it to a different package manager and a different resolution, and the .npmrc we wrote is
# read by both tools, so the install SUCCEEDS and the swap goes unnoticed.
npm_manager_for() {  # npm_manager_for <root>
  [ -e "$1/bun.lock" ] || [ -e "$1/bun.lockb" ] && { echo "bun install"; return; }
  [ -e "$1/pnpm-lock.yaml" ] && { echo "pnpm install"; return; }
  [ -e "$1/yarn.lock" ] && { echo "yarn"; return; }
  echo "npm install"
}

# The install line for the npm ecosystem, derived from what each root actually uses.
npm_install_hint() {
  local root cmds=() c
  while IFS= read -r root; do
    c="$(npm_manager_for "$root")"
    case " ${cmds[*]-} " in *" $c "*) ;; *) cmds+=("$c") ;; esac
  done < <(npm_install_roots)
  [ ${#cmds[@]} -eq 0 ] && cmds=("npm install")
  # Joined by hand: `IFS=' / '` joins "${cmds[*]}" on its FIRST character only, which ran two
  # commands together as `bun install npm install`.
  local out="" sep=""
  for c in "${cmds[@]}"; do out+="$sep$c"; sep=" / "; done
  printf '%s' "$out"
}

# Lockfiles that STILL resolve from the pre-release after a repin — the residue `unlink`
# leaves behind and cannot fix by editing manifests.
#
# WHY THIS EXISTS (#336). Before the #330 fix, `link` deleted the lockfile, so the
# post-unlink install regenerated it from the public registry and this state was
# unreachable. Keeping the lockfile closed one hole (a destructive edit to committed state,
# and a full re-resolve that confounded "does the RC work" with "does a fresh resolve
# work") and opened another: a repin rewrites the MANIFEST, while the lockfile keeps its
# `-rc` versions and private-registry tarball URLs. `npm ci` then resolves straight from
# the lockfile, sending every other machine and every CI run to a registry it cannot reach.
#
# Does this lockfile pin a VENDOR package to a pre-release? Mirrors the detector's arm 3b:
# in a lockfile the package name and its version sit on different lines, so the signal is a
# vendor-namespace token within a few lines of a pre-release version.
#
# The namespace half is not optional. Matching the version regex alone reports any
# third-party pre-release — `drizzle-orm@1.0.0-rc.4` is published, and named in this repo's
# own CHANGELOG — as residue this tool then demands you reconcile, which it cannot, because
# there is nothing wrong. The detector's own comment says it: a check that cries wolf is a
# check people learn to ignore.
vendor_prerelease_in() {
  awk -v ns="$2" -v re="$3" '
    { lines[NR] = $0 }
    END {
      pat = "\"" re "\"" "|==" re "|Version=\"" re
      for (i = 1; i <= NR; i++) {
        if (lines[i] !~ pat) continue
        for (j = i - 4; j <= i + 4; j++)
          if (j >= 1 && j <= NR && lines[j] ~ ns) exit 0
      }
      exit 1
    }
  ' "$1" 2>/dev/null
}

# Both regexes are SOURCED from the detector rather than restated here — a second copy would
# drift, and this function exists to explain the detector's own verdict, so a disagreement
# between them is the one failure it must not have.
lockfiles_with_prerelease() {
  local detector="$HERE/detect-prerelease-pins.sh"   # the shipped copy decides — see run_detector
  local re ns
  # `|| true` on both: under `set -euo pipefail` a failing command substitution in a bare
  # assignment aborts the script on the spot, which would make the guard below dead code and
  # turn a renamed detector into a silent half-finished `unlink`.
  re="$(grep -m1 "^PRERELEASE_RE_AWK=" "$detector" | cut -d"'" -f2 || true)"
  ns="$(grep -m1 "^NS_RE_AWK=" "$detector" | cut -d"'" -f2 || true)"
  [ -n "$re" ] && [ -n "$ns" ] || return 0

  local root prefix f
  while IFS= read -r root; do
    prefix="$(rel_prefix "$root")"
    for f in package-lock.json npm-shrinkwrap.json yarn.lock pnpm-lock.yaml bun.lock; do
      [ -e "$root/$f" ] || continue
      vendor_prerelease_in "$root/$f" "$ns" "$re" && printf '%s\n' "${prefix}${f}"
    done
  done < <(npm_install_roots)
  # The same residue exists for every other ecosystem whose lockfile `link` used to drop.
  for f in uv.lock poetry.lock Pipfile.lock packages.lock.json; do
    [ -e "$PROJECT/$f" ] || continue
    vendor_prerelease_in "$PROJECT/$f" "$ns" "$re" && printf '%s\n' "$f"
  done
  # The loops above end on a test that is FALSE in the common case (a lockfile with no
  # residue), and a function returns its last command's status — so without this the caller's
  # `residue="$(lockfiles_with_prerelease)"` aborts `unlink` under `set -e`, after the repin
  # and before the detector runs, with no message.
  return 0
}

# The reconcile command per ecosystem that still holds pre-release residue. `unlink` PRINTS
# these rather than running them: an install is network-dependent, can fail, and — the
# reason that matters — running the wrong one silently migrates a project's package manager,
# which is exactly what npm_manager_for exists to avoid.
reconcile_hints() {
  local residue="$1" f d c seen=""
  # One command per lockfile directory, run IN that directory, from that lockfile's own manager:
  # a sub-project's `bun.lock` is not reconciled by an install at the repository root.
  for f in $residue; do
    case "${f##*/}" in
      package-lock.json|npm-shrinkwrap.json) c="npm install" ;;
      yarn.lock)      c="yarn" ;;
      pnpm-lock.yaml) c="pnpm install" ;;
      bun.lock)       c="bun install" ;;
      *) continue ;;
    esac
    d="${f%/*}"; [ "$d" = "$f" ] && d=""
    case "$seen" in *"|$d|$c|"*) continue ;; esac
    seen+="|$d|$c|"
    if [ -z "$d" ]; then printf '  %s\n' "$c"; else printf '  (cd %s && %s)\n' "$d" "$c"; fi
  done
  case "$residue" in *uv.lock*)           printf '  %s\n' "uv lock && uv sync" ;; esac
  case "$residue" in *poetry.lock*)       printf '  %s\n' "poetry lock --no-update && poetry install" ;; esac
  case "$residue" in *Pipfile.lock*)      printf '  %s\n' "pipenv lock && pipenv sync" ;; esac
  case "$residue" in *packages.lock.json*) printf '  %s\n' "dotnet restore --force-evaluate" ;; esac
}

# Lockfiles are NOT dropped by default. Deleting one is a destructive edit to committed
# state that `unlink` cannot undo, and it turns a targeted pin into a full re-resolution of
# every unrelated transitive dependency — so a pre-release evaluation ends up testing "does
# the RC work" and "does a fresh resolve work" in the same diff, with any breakage landing
# in both. Repin-then-reconcile moves exactly the vendor packages and nothing else.
# `--fresh` opts into the old behaviour when a clean re-resolve is genuinely wanted.
drop_lockfiles() {
  [ "$FRESH" = "1" ] || return 0
  local dropped=() root
  # Every npm install root, not just $PROJECT — leaving a sub-project's lockfile behind
  # lets the two roots disagree about the resolved version, which is the same split-brain
  # the per-root .npmrc exists to prevent.
  local prefix
  while IFS= read -r root; do
    prefix="$(rel_prefix "$root")"
    for l in package-lock.json npm-shrinkwrap.json yarn.lock pnpm-lock.yaml bun.lock bun.lockb; do
      [ -e "$root/$l" ] || continue
      tracked "${prefix}${l}" && warn "${prefix}${l} is TRACKED and is being DELETED — 'unlink' cannot restore it (git checkout -- ${prefix}${l})"
      rm -f "$root/$l"; dropped+=("${prefix}${l}")
    done
  done < <(npm_install_roots)
  for l in uv.lock poetry.lock Pipfile.lock packages.lock.json; do
    [ -e "$PROJECT/$l" ] || continue
    tracked "$l" && warn "$l is TRACKED and is being DELETED — 'unlink' cannot restore it (git checkout -- $l)"
    rm -f "$PROJECT/$l"; dropped+=("$l")
  done
  # A NuGet lock file can also sit next to each project file.
  while IFS= read -r f; do rm -f "$f"; dropped+=("$(basename "$(dirname "$f")")/packages.lock.json"); done \
    < <(project_find -name packages.lock.json -not -path '*/obj/*')
  [ ${#dropped[@]} -gt 0 ] && say "dropped lockfile(s): ${dropped[*]}" || true
}

# ── the pins a project had before `link` ──────────────────────────────────────────────
# `link` repins every vendor dependency to the candidate. `unlink` with no --to used to repin
# them to the latest PUBLISHED release instead, which silently moves a project that was on an
# older (or newer, or ranged) pin. So `link` records each manifest it changed — the original
# bytes, and the hash of the file as `link` left it — in a directory inside the git dir (never
# in the work tree, so nothing to ignore or commit), and `unlink` puts those bytes back. A
# manifest edited since `link` (its hash no longer matches) is NOT overwritten: it keeps its
# pins and is named, and `--to` repins it.
pin_state_dir() {
  local d
  d="$(git -C "$PROJECT" rev-parse --git-path prerelease-link-pins 2>/dev/null)" || return 0
  case "$d" in /*) echo "$d" ;; *) echo "$PROJECT/$d" ;; esac
}
file_hash() { sha256sum < "$1" 2>/dev/null | cut -c1-64 || true; }
pin_files() {
  project_find \( -name package.json -o -name pyproject.toml -o -name 'requirements*.txt' -o -name 'constraints*.txt' \
      -o -name pom.xml -o -name '*.csproj' -o -name '*.fsproj' -o -name '*.vbproj' -o -name 'Directory.Packages.props' \
      -o -name dotnet-tools.json \) \
    -not -path '*/obj/*' -not -path '*/bin/*' -not -path '*/target/*' -not -path '*/.venv/*' -not -path '*/venv/*' \
    -not -path '*/site-packages/*'
}
PIN_STAGE=""
pin_snapshot() {  # before link's edits
  PIN_STAGE="$(mktemp -d "${DEV_SCRATCH:-${TMPDIR:-/tmp}}/pin-stage.XXXXXX")"
  local f rel
  while IFS= read -r f; do
    rel="${f#"$PROJECT"/}"
    cp -p "$f" "$PIN_STAGE/$(printf '%s' "$rel" | sha256sum | cut -c1-16)"
  done < <(pin_files)
}
pin_record() {  # after link's edits
  local dir f rel key h line
  dir="$(pin_state_dir)"
  if [ -z "$dir" ] || [ -z "$PIN_STAGE" ]; then rm -rf "$PIN_STAGE"; return 0; fi
  mkdir -p "$dir/orig"; touch "$dir/index.tsv"
  while IFS= read -r f; do
    rel="${f#"$PROJECT"/}"; key="$(printf '%s' "$rel" | sha256sum | cut -c1-16)"; h="$(file_hash "$f")"
    if line="$(grep "^$key	" "$dir/index.tsv")"; then
      # already recorded by an earlier link: keep the ORIGINAL, and follow the file only when
      # this link found it as the last link left it, or as the original. Anything else was
      # edited in between, and restoring the original would lose that edit: mark it diverged.
      if [ "$(file_hash "$PIN_STAGE/$key")" != "$(printf '%s' "$line" | cut -f2)" ] \
          && ! cmp -s "$PIN_STAGE/$key" "$dir/orig/$key"; then
        h="-"
      fi
      awk -F'\t' -v k="$key" -v h="$h" 'BEGIN{OFS="\t"} $1==k{$2=h} {print}' "$dir/index.tsv" > "$dir/index.tmp" \
        && mv "$dir/index.tmp" "$dir/index.tsv"
    elif [ -e "$PIN_STAGE/$key" ] && ! cmp -s "$PIN_STAGE/$key" "$f"; then
      cp -p "$PIN_STAGE/$key" "$dir/orig/$key"
      printf '%s\t%s\t%s\n' "$key" "$h" "$rel" >> "$dir/index.tsv"
    fi
  done < <(pin_files)
  rm -rf "$PIN_STAGE"; PIN_STAGE=""
  [ -s "$dir/index.tsv" ] || rm -rf "$dir"
}
# Puts back every recorded manifest `link` left untouched since; prints nothing, sets
# PIN_RESTORED (count) and PIN_DIVERGED (names).
PIN_RESTORED=0; PIN_DIVERGED=""
pin_restore() {
  local dir key h rel
  dir="$(pin_state_dir)"
  [ -n "$dir" ] && [ -s "$dir/index.tsv" ] || return 0
  while IFS=$'\t' read -r key h rel; do
    [ -n "$key" ] || continue
    if [ -f "$PROJECT/$rel" ] && [ "$(file_hash "$PROJECT/$rel")" = "$h" ]; then
      cp "$dir/orig/$key" "$PROJECT/$rel"; PIN_RESTORED=$((PIN_RESTORED + 1))
    else
      PIN_DIVERGED+="$rel"$'\n'
    fi
  done < "$dir/index.tsv"
  return 0
}
pin_has_record() { local dir; dir="$(pin_state_dir)"; [ -n "$dir" ] && [ -s "$dir/index.tsv" ]; }
pin_forget() { local dir; dir="$(pin_state_dir)"; [ -z "$dir" ] || rm -rf "$dir"; }

# The newest published release, used as the default `unlink --to`.
latest_public_npm() {
  curl -fsS --max-time 10 "https://registry.npmjs.org/-/package/$NPM_SCOPE%2Fcli/dist-tags" 2>/dev/null \
    | sed -n 's/.*"latest":"\([^"]*\)".*/\1/p'
}

# Keep the packages with their own version line on the public registry, in every install root
# whose manifests use one. Adds the manifests it changed to REPINNED_NPM_MANIFESTS.
own_line_npm() {
  local roots root f r owner mine all
  roots="$(npm_install_roots)"; all="$(project_find -name package.json)"
  while IFS= read -r root; do
    [ -n "$root" ] || continue
    mine=()
    while IFS= read -r f; do
      # a manifest belongs to the deepest install root above it
      owner=""
      while IFS= read -r r; do
        case "$f" in "$r"/*) [ ${#r} -gt ${#owner} ] && owner="$r" ;; esac
      done <<< "$roots"
      [ "$owner" = "$root" ] && mine+=("$f")
    done <<< "$all"
    [ ${#mine[@]} -gt 0 ] && grep -qE "\"$NPM_SCOPE/(${NPM_OWN_LINE// /|})\"" "${mine[@]}" || continue
    own_line_link "$root" "${mine[@]}" || continue
    f="$root/package.json"
    say "kept $NPM_SCOPE/{${NPM_OWN_LINE// /,}} on the public registry in $(rel_prefix "$root")package.json"
    printf '%s\n' ${REPINNED_NPM_MANIFESTS+"${REPINNED_NPM_MANIFESTS[@]}"} | grep -qxF "$f" || REPINNED_NPM_MANIFESTS+=("$f")
  done <<< "$roots"
}

# ── link ──────────────────────────────────────────────────────────────────────────────
link_npm() {
  local auth="" rc=0
  anon_read_ok || rc=$?
  if [ "$rc" = 1 ]; then
    [ -n "$TOKEN" ] || die "the registry requires authentication for reads but no MO_REGISTRY_TOKEN is set"
    auth="//$HOSTPORT/api/packages/$OWNER/npm/:_authToken=$TOKEN"
  elif [ "$rc" != 0 ]; then
    die "$ANON_READ_ERR"
  fi
  # One .npmrc per INSTALL ROOT, not one at the project root. `repin_npm` has always
  # repinned every manifest it finds, so a sub-project with its own lockfile got the
  # pre-release pin and no registry to resolve it from — `link` reported success and the
  # breakage surfaced later as `notarget` inside that sub-project. `check` already walked
  # nested roots; that asymmetry was the bug.
  local wrote=0 root rel f had written=()
  while IFS= read -r root; do
    f="$root/.npmrc"
    strip_block "$f" "$BEGIN" "$END"
    # A pre-existing .npmrc without its own trailing newline would otherwise run its last
    # line straight into the BEGIN marker text (`cat` and `echo "$BEGIN"` land on the same
    # line) — not just a cosmetic newline difference but real content corruption.
    had="$(had_newline "$f")"
    { if [ -f "$f" ]; then cat "$f"; [ "$had" = 1 ] || echo; fi
      echo "$BEGIN"
      echo "$NPM_SCOPE:registry=$BASE/api/packages/$OWNER/npm/"
      [ -n "$auth" ] && echo "$auth"
      end_block "$had"; } > "$f.tmp" && mv "$f.tmp" "$f"
    rel="${f#"$PROJECT"/}"; [ "$rel" = "$f" ] && rel=".npmrc"
    if tracked "$rel"; then
      warn "$rel is TRACKED in this project — the managed block is committable. Remove it with 'unlink' before pushing."
    else
      local_exclude "$rel"
    fi
    written+=("$rel")
    wrote=$(( wrote + 1 ))
  done < <(npm_install_roots)
  assert_ignored ${written+"${written[@]}"}
  say "wrote $wrote .npmrc file(s) (scope $NPM_SCOPE only) + git local excludes"
  [ -n "$auth" ] && warn "the registry required a token, so .npmrc now holds a credential — do not commit it"
  REPINNED_NPM_MANIFESTS=()
  repin_npm "$VERSION"
  own_line_npm
  # Name every TRACKED manifest the repin rewrote, one line each (#338). `link_py` and
  # `link_mvn` already warn for pyproject.toml and pom.xml; package.json is tracked by
  # definition too and got only a bare count — and a count names no file. That is not
  # tidiness: the same repin rode into a commit about something else TWICE in one
  # repository, in two different manifests, and neither was caught in review, because six
  # version-string lines in a large diff read as noise. One of them sat on the default
  # branch for weeks. The global "this project now depends on private artifacts" warning
  # does not cover it — that is a statement about the project, printed before the work
  # starts, naming nothing a reviewer will see in `git status`.
  for f in ${REPINNED_NPM_MANIFESTS+"${REPINNED_NPM_MANIFESTS[@]}"}; do
    rel="${f#"$PROJECT"/}"; [ "$rel" = "$f" ] && rel="package.json"
    tracked "$rel" && warn "$rel is TRACKED — the repin is committable; 'unlink' reverts it"
  done
}

link_py() {
  local root f had n=0
  while IFS= read -r root; do
    f="$root/pyproject.toml"; n=$((n + 1))
    strip_block "$f" "$BEGIN" "$END"
    had="$(had_newline "$f")"
    # `explicit = true` + [tool.uv.sources] is per-package index pinning: nothing resolves
    # from this index unless a source names it, so the rest of PyPI is untouched. pip's
    # --extra-index-url has no equivalent, which is why uv is the documented path.
    { cat "$f"; [ "$had" = 1 ] || echo; echo "$BEGIN"
      echo '[[tool.uv.index]]'
      echo 'name = "metaobjects-prerelease"'
      echo "url = \"$BASE/api/packages/$OWNER/pypi/simple\""
      echo 'explicit = true'
      echo
      echo '[tool.uv.sources]'
      echo "$PY_DIST = { index = \"metaobjects-prerelease\" }"
      end_block "$had"; } > "$f.tmp" && mv "$f.tmp" "$f"
    say "linked ${f#"$PROJECT"/}"
  done < <(py_roots)
  if [ "$n" -eq 0 ]; then warn "no pyproject.toml — configure pip manually, or add one"; return 0; fi
  warn "pyproject.toml is tracked by definition — the managed block is committable; 'unlink' removes it"
  repin_py "$VERSION"
}

link_nuget() {
  local f="$PROJECT/NuGet.config" existed=0
  [ -f "$f" ] && existed=1
  if [ "$existed" -eq 0 ]; then
    cat > "$f" <<XML
<?xml version="1.0" encoding="utf-8"?>
$XBEGIN
<configuration>
  <packageSources>
    <clear />
    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" protocolVersion="3" />
    <add key="metaobjects-prerelease" value="$BASE/api/packages/$OWNER/nuget/index.json" protocolVersion="3" allowInsecureConnections="true" />
  </packageSources>
  <!-- Per-package source pinning: ${NUGET_PREFIX}* may come ONLY from the pre-release
       registry, everything else ONLY from nuget.org. -->
  <packageSourceMapping>
    <packageSource key="nuget.org"><package pattern="*" /></packageSource>
    <packageSource key="metaobjects-prerelease"><package pattern="${NUGET_PREFIX}*" /></packageSource>
  </packageSourceMapping>
</configuration>
$XEND
XML
    local_exclude "NuGet.config"
    say "wrote NuGet.config (packageSourceMapping: ${NUGET_PREFIX}* only) + git local exclude"
  else
    warn "NuGet.config already exists and is not managed by this script."
    warn "Add by hand, inside $XBEGIN / $XEND markers:"
    warn "  <add key=\"metaobjects-prerelease\" value=\"$BASE/api/packages/$OWNER/nuget/index.json\" protocolVersion=\"3\" allowInsecureConnections=\"true\" />"
    warn "  and a <packageSource key=\"metaobjects-prerelease\"><package pattern=\"${NUGET_PREFIX}*\" /></packageSource> mapping"
  fi
  repin_nuget "$VERSION"
}

link_mvn_root() {  # link_mvn_root <dir holding an independent pom.xml>
  local dir="$1" f="$1/pom.xml" had
  strip_block "$f" "$XBEGIN" "$XEND"
  had="$(had_newline "$f")"
  awk -v b="$XBEGIN" -v e="$XEND" -v url="$BASE/api/packages/$OWNER/maven" '
    /<\/project>/ && !done {
      print "  " b
      print "  <repositories>"
      print "    <repository>"
      print "      <id>metaobjects-prerelease</id>"
      print "      <url>" url "</url>"
      print "      <releases><enabled>true</enabled><updatePolicy>always</updatePolicy></releases>"
      print "      <snapshots><enabled>true</enabled><updatePolicy>always</updatePolicy></snapshots>"
      print "    </repository>"
      print "  </repositories>"
      # Maven resolves PLUGINS exclusively from <pluginRepositories>; <repositories> does
      # not apply to them. Without this, `metaobjects-maven-plugin` is looked up in central
      # only and the build fails right after `link` reports success — and Maven-side codegen
      # is the main reason to depend on MetaObjects from Maven at all.
      print "  <pluginRepositories>"
      print "    <pluginRepository>"
      print "      <id>metaobjects-prerelease</id>"
      print "      <url>" url "</url>"
      print "      <releases><enabled>true</enabled><updatePolicy>always</updatePolicy></releases>"
      print "      <snapshots><enabled>true</enabled><updatePolicy>always</updatePolicy></snapshots>"
      print "    </pluginRepository>"
      print "  </pluginRepositories>"
      print "  " e
      done=1
    }
    { print }
  ' "$f" > "$f.tmp" && finish_rewrite "$f" "$f.tmp" "$had"
  say "linked ${f#"$PROJECT"/}"

  # Maven 3.8.1+ ships a built-in `maven-default-http-blocker` mirror that refuses EVERY
  # plain-http repository, so an http:// registry fails with "Blocked mirror for
  # repositories" and no hint that the block is the cause. Unblocking it belongs in
  # settings, and settings are per-user — except that `.mvn/maven.config` is read
  # automatically from the project, and `-gs` MERGES with the user's own settings instead
  # of replacing them (`-s` would replace, silently dropping the user's credentials).
  case "$BASE" in
    http://*)
      if [ -e "$dir/.mvn/maven.config" ] || [ -e "$dir/.mvn/settings.xml" ]; then
        warn ".mvn/ already exists — add by hand so Maven will talk to an http registry:"
        warn "  .mvn/settings.xml   a <mirror> with id maven-default-http-blocker and <blocked>false</blocked>"
        warn "  .mvn/maven.config   the two lines: -gs  and  .mvn/settings.xml"
      else
        mkdir -p "$dir/.mvn"
        cat > "$dir/.mvn/settings.xml" <<XML
<settings xmlns="http://maven.apache.org/SETTINGS/1.0.0">
  $XBEGIN
  <mirrors>
    <!-- Maven 3.8.1+ blocks all plain-http repositories by default. This disables that
         blocker so the pre-release registry is reachable. Merged with (not substituted
         for) your own ~/.m2/settings.xml via -gs in .mvn/maven.config. -->
    <mirror>
      <id>maven-default-http-blocker</id>
      <mirrorOf>dummy</mirrorOf>
      <name>disabled by the metaobjects pre-release link</name>
      <url>http://0.0.0.0/</url>
      <blocked>false</blocked>
    </mirror>
  </mirrors>
  $XEND
</settings>
XML
        printf -- '-gs\n.mvn/settings.xml\n' > "$dir/.mvn/maven.config"
        local rel; rel="$(rel_prefix "$dir")"
        local_exclude "${rel}.mvn/settings.xml"; local_exclude "${rel}.mvn/maven.config"
        say "wrote .mvn/settings.xml + .mvn/maven.config (http repositories are blocked by default since Maven 3.8.1)"
      fi
      warn "the registry is plain http — serve it over https and this workaround goes away" ;;
  esac
}

link_mvn() {
  local root
  while IFS= read -r root; do link_mvn_root "$root"; done < <(mvn_roots)
  warn "pom.xml is tracked by definition — the managed block is committable; 'unlink' removes it"
  repin_mvn "$VERSION"
}

install_detector() {
  local dst="$PROJECT/tools/prerelease/detect-prerelease-pins.sh"
  [ "$HERE/detect-prerelease-pins.sh" -ef "$dst" ] && return 0
  # A copy the project already tracks is its own: overwriting it would leave a modification
  # that `unlink` (which removes only what `link` added) never reverts.
  if git -C "$PROJECT" ls-files --error-unmatch -- tools/prerelease/detect-prerelease-pins.sh >/dev/null 2>&1; then
    say "tools/prerelease/detect-prerelease-pins.sh is tracked here — left as it is"
    return 0
  fi
  mkdir -p "$(dirname "$dst")"
  cp "$HERE/detect-prerelease-pins.sh" "$dst"; chmod +x "$dst"
  say "installed tools/prerelease/detect-prerelease-pins.sh — COMMIT IT and run it in CI"
}

run_detector() {
  # The SHIPPED detector decides, never a copy the project tracks: `link` leaves a tracked copy
  # alone, so it is often older, and an older copy gives `unlink` a verdict on a different
  # rule set than the residue report above it. `check` and `unlink` both go through here.
  local detector="$HERE/detect-prerelease-pins.sh"
  say "verdict from the shipped detector ($detector)"
  MO_REGISTRY_BASE="$BASE" "$detector" "$PROJECT"
}

# ── unlink ────────────────────────────────────────────────────────────────────────────
unlink_all() {
  # Every root `link` could have written to, or a sub-project keeps a managed block
  # pointing at a registry that will not serve it once the pre-release is gone.
  local root
  while IFS= read -r root; do strip_block "$root/.npmrc" "$BEGIN" "$END"; done < <(npm_install_roots)
  while IFS= read -r root; do strip_block "$root/pyproject.toml" "$BEGIN" "$END"; done < <(py_roots)
  strip_block "$PROJECT/NuGet.config"  "$XBEGIN" "$XEND"
  # A NuGet.config `link` wrote is the XML declaration and the managed block, nothing else;
  # what the strip leaves of it is not a valid config, so it goes. A user's own file, with a
  # block added by hand, keeps everything outside the block.
  if [ -f "$PROJECT/NuGet.config" ] && ! grep -v '^<?xml [^>]*?>$' "$PROJECT/NuGet.config" | grep -q '[^[:space:]]'; then
    rm -f "$PROJECT/NuGet.config"
  fi
  while IFS= read -r root; do
    strip_block "$root/pom.xml" "$XBEGIN" "$XEND"
    # The http-blocker workaround is a whole file we authored, not a block inside someone
    # else's — so it is removed by identity (does it carry our marker?), not by stripping.
    # Leaving it behind would keep Maven's plain-http blocker disabled for this project
    # forever, which is a security default we only ever meant to suspend.
    if [ -f "$root/.mvn/settings.xml" ] && grep -qF "$XBEGIN" "$root/.mvn/settings.xml"; then
      rm -f "$root/.mvn/settings.xml"
      if [ -f "$root/.mvn/maven.config" ] && grep -qx -- '-gs' "$root/.mvn/maven.config"; then
        rm -f "$root/.mvn/maven.config"
      fi
      rmdir "$root/.mvn" 2>/dev/null || true
      say "removed the .mvn http-blocker workaround in ${root#"$PROJECT"}"
    fi
  done < <(mvn_roots)
  # The git-exclude block link() wrote — removed by identity, same as every other
  # managed block, so a line a user added to info/exclude by hand survives untouched. The
  # file is shared by every work tree of the clone and names paths from the repository root,
  # so an entry a managed file still needs stays: one another work tree holds, or another
  # project linked in this one. Dropping it would let `git add -A` stage an .npmrc that can
  # hold a registry credential. This runs last, once this project's own files are gone.
  local ex line wt keep=""
  ex="$(exclude_file)"
  if [ -n "$ex" ]; then
    while IFS= read -r line; do
      while IFS= read -r wt; do
        if is_managed_file "$wt/$line"; then keep+="$line"$'\n'; break; fi
      done < <(worktrees)
    done < <(exclude_block_lines "$ex")
    set_exclude_block "$ex" "${keep%$'\n'}"
  fi
  say "removed managed registry config"
}

# ── main ──────────────────────────────────────────────────────────────────────────────
case "$ACTION" in
  link)
    need_registry
    curl -fsS -o /dev/null --max-time "$REGISTRY_MAX_TIME" "$BASE/" || die "registry $BASE is not reachable"
    echo
    echo "── linking $PROJECT → $BASE (owner $OWNER) ──"
    [ -n "$VERSION" ] && say "pinning vendor dependencies to $VERSION"
    pin_snapshot
    trap 'rc=$?; pin_record || true; exit "$rc"' EXIT
    for eco in $(detected); do
      case "$eco" in
        npm)    link_npm ;;
        python) link_py ;;
        nuget)  link_nuget ;;
        maven)  link_mvn ;;
      esac
    done
    pin_record
    trap - EXIT
    legacy_exclude_notice
    install_detector
    drop_lockfiles
    echo
    ok "linked. Install/restore, then iterate:"
    # Derived from each root's own lockfile — see npm_manager_for. With lockfiles now kept
    # (no --fresh), the reconcile is just an install against the edited manifest, which
    # moves the vendor packages and leaves every unrelated transitive dependency alone.
    has_npm   && say "npm    $(npm_install_hint)"
    has_py    && say "python uv lock && uv sync"
    has_nuget && say "nuget  dotnet restore --force-evaluate --no-cache   # both flags: NuGet caches the service index"
    has_mvn   && say "maven  mvn -U compile"
    echo
    warn "this project now depends on artifacts that exist ONLY on the private registry."
    warn "run 'unlink' before pushing anything from it."
    ;;

  unlink)
    RESTORE_PINS=0
    if [ -z "$TO" ]; then
      if pin_has_record; then
        RESTORE_PINS=1
        say "no --to given; restoring the pins this project had before link"
      else
        TO="$(latest_public_npm || true)"
        [ -n "$TO" ] || die "could not determine the latest published version — pass --to <version>"
        say "no --to given and no record of the pins before link; using the current published release $TO"
      fi
    fi
    echo
    echo "── unlinking $PROJECT → ${TO:+public registries @ $TO}${TO:-the pins recorded at link time} ──"
    if [ "$RESTORE_PINS" = 1 ]; then
      pin_restore
      say "restored $PIN_RESTORED manifest(s) to their pre-link pins"
      if [ -n "$PIN_DIVERGED" ]; then
        warn "changed since link, so left as they are (pass --to <version> to repin them):"
        printf '    %s' "$PIN_DIVERGED"
      fi
    else
      # --to repins what is part of a release. Anything else `link` changed goes back first.
      pin_restore
      has_npm && own_line_unlink
    fi
    pin_forget
    unlink_all
    legacy_exclude_notice
    has_npm   && repin_npm   "$TO"
    has_py    && repin_py    "$TO"
    has_nuget && repin_nuget "$TO"
    has_mvn   && repin_mvn   "$TO"
    drop_lockfiles
    echo
    # #336: a repin rewrites MANIFESTS; a kept lockfile still resolves the pre-release. Say
    # so BEFORE the detector runs, so its verdict reads as confirmation rather than a
    # mystery the user has to diagnose.
    residue="$(lockfiles_with_prerelease)"
    if [ -n "$residue" ]; then
      warn "these lockfiles still resolve from the pre-release — repinning cannot fix a lockfile:"
      printf '    %s\n' $residue
      say "reconcile with:"
      reconcile_hints "$residue"
      echo
    fi
    if run_detector; then
      ok "unlinked and verified clean"
    elif [ -n "$residue" ]; then
      # The detector is RIGHT and this is not a false positive — the residue is real and
      # would send every `npm ci` to a private registry. It just has a one-command fix,
      # which the old message left the user to work out.
      die "unlink is incomplete: the lockfile(s) above still carry the pre-release. Run the reconcile command, then 'check'."
    else
      die "unlink left pre-release references behind (listed above) — fix them before pushing"
    fi
    ;;

  check)
    run_detector
    ;;

  -h|--help|help)
    sed -n '2,12p' "$0"
    exit 0 ;;

  *)
    sed -n '2,12p' "$0"
    exit 2 ;;
esac
