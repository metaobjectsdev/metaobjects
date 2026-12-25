#!/usr/bin/env bash
# Tests for tools/prerelease/prerelease-link.sh — the two defects an adopter hit linking a project
# to a pre-release candidate.
#
#   tools/prerelease/test-prerelease-link.sh
#
# D9  the Maven pin is npm major + 7 (1.1.0-rc.N is 8.1.0-rc.N), not a hardcoded 7.
# D11 in a linked git worktree the exclude file is the shared one in the common dir, nothing
#     stray is written into the work tree, and `link` refuses to report success while a written
#     .npmrc (which can hold a registry credential) is not ignored. The exclude entries `link`
#     adds live in one managed block, so `unlink` removes exactly that block (and nothing a
#     user put in the file by hand), and a repeated `link` does not duplicate it. Unlinking one
#     worktree or project keeps an entry another linked worktree or project still needs. A bare
#     entry an earlier version wrote outside the block is named with its cleanup command, never
#     removed, and never duplicated inside the block.
# R3  a link/unlink round trip leaves a pom.xml that lacked a trailing newline byte-identical
#     (the previous awk-based rewrites unconditionally added one), and `link`/`unlink` report
#     "repinned ... in <file>" only for a pom whose own text actually changed — not a module
#     pom that is pinned entirely through its parent's ${metaobjects.version} property, nor for a
#     literal-pinned pom that a second `link` at the same version leaves unchanged.
# O1  admin-css, admin-react and admin-tokens have their own version line, so `link` never pins
#     them to the candidate or sends them to the private registry, and `unlink` puts back what
#     the project had.
# P4  a polyglot repository with one project per port and no root project files: every Maven
#     and Python project is linked and repinned, and the .NET local tool manifest too.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d)"
# The script under test runs from a copy. It sources a `registry.env` beside itself, and a
# maintainer's checkout has one holding the real registry address and token, which would send
# these runs to that registry instead of the local one below.
mkdir -p "$WORK/tool"
cp "$HERE/prerelease-link.sh" "$HERE/detect-prerelease-pins.sh" "$WORK/tool/"
LINK="$WORK/tool/prerelease-link.sh"
SERVER_PID=""
PROBE_PID=""
cleanup() { [ -z "$SERVER_PID" ] || kill "$SERVER_PID" 2>/dev/null || true; [ -z "$PROBE_PID" ] || kill "$PROBE_PID" 2>/dev/null || true; rm -rf "$WORK"; }
trap cleanup EXIT

fails=0
pass() { printf 'ok:   %s\n' "$1"; }
fail() { printf 'FAIL: %s\n' "$1" >&2; fails=$((fails + 1)); }
check() { if eval "$2"; then pass "$1"; else fail "$1"; fi; }

# ── D9: the Maven version, through the function itself ────────────────────────────────
maven_version_fn="$(awk '/^maven_version\(\) \{/,/^\}/' "$LINK")"
eval "$maven_version_fn"
# The shell function carries its own copy of the rule so the script works without Node or a
# checkout; scripts/maven-coordinate.mjs is where the rule is defined, so each input is also
# compared against mavenVersion() there.
reference_maven_version() {
  node --input-type=module -e '
    import { pathToFileURL } from "node:url";
    const { mavenVersion } = await import(pathToFileURL(process.argv[1]).href);
    process.stdout.write(mavenVersion(process.argv[2]));
  ' "$HERE/../../scripts/maven-coordinate.mjs" "$1"
}
for pair in "0.25.0:7.25.0" "0.24.0-rc.3:7.24.0-rc.3" "1.0.0:8.0.0" "1.1.0-rc.2:8.1.0-rc.2" "2.0.0:9.0.0" "10.4.12-rc.11:17.4.12-rc.11"; do
  in="${pair%%:*}"; want="${pair##*:}"; got="$(maven_version "$in")"
  [ "$got" = "$want" ] && pass "maven_version $in -> $want" || fail "maven_version $in -> $got, want $want"
  ref="$(reference_maven_version "$in")"
  [ "$got" = "$ref" ] && pass "maven_version $in agrees with maven-coordinate.mjs" \
    || fail "maven_version $in -> $got, maven-coordinate.mjs says $ref"
done
if maven_version "1.1" >/dev/null 2>&1; then fail "maven_version accepted a two-part version"; else pass "maven_version refuses a two-part version"; fi
# The function runs with no Node on PATH: a collaborator's JVM-only machine.
got="$(PATH=/nonexistent maven_version "1.1.0-rc.2")"
[ "$got" = "8.1.0-rc.2" ] && pass "maven_version needs nothing on PATH" || fail "maven_version without PATH -> $got"

# ── D11: link inside a linked worktree ────────────────────────────────────────────────
# A registry that answers GET / is all `link` needs from the network.
# It also answers the anonymous-read probe (`/api/packages/<owner>/npm/@metaobjectsdev%2Fcli`), so
# no token is needed.
mkdir -p "$WORK/registry/api/packages/owner/npm/@metaobjectsdev"
echo '{}' > "$WORK/registry/api/packages/owner/npm/@metaobjectsdev/cli"
PORT="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"
(cd "$WORK/registry" && exec python3 -m http.server "$PORT" --bind 127.0.0.1 >/dev/null 2>&1) &
SERVER_PID=$!
for _ in $(seq 1 50); do curl -fsS -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null && break; sleep 0.1; done

export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
git init -q "$WORK/main"
cat > "$WORK/main/package.json" <<'JSON'
{ "name": "consumer", "version": "1.0.0", "dependencies": { "@metaobjectsdev/metadata": "^1.0.0" } }
JSON
git -C "$WORK/main" add -A && git -C "$WORK/main" commit -q -m init
git -C "$WORK/main" worktree add -q "$WORK/wt" -b linked

link() {  # link <project> -> runs link, output in $WORK/out
  MO_REGISTRY_BASE="http://127.0.0.1:$PORT" MO_REGISTRY_OWNER=owner MO_REGISTRY_TOKEN="" \
    bash "$LINK" link --project "$1" --version 1.1.0-rc.9 >"$WORK/out" 2>&1
}

if link "$WORK/wt"; then pass "link succeeds in a linked worktree"; else fail "link failed: $(tail -5 "$WORK/out")"; fi
check "the .npmrc is written" '[ -f "$WORK/wt/.npmrc" ]'
check "the .npmrc is ignored by git" 'git -C "$WORK/wt" check-ignore -q -- .npmrc'
check "git status shows no .npmrc" '! git -C "$WORK/wt" status --porcelain | grep -q "\.npmrc"'
# The shared exclude file is the one git reads; no path component of the absolute git dir may
# appear inside the work tree.
common="$(git -C "$WORK/wt" rev-parse --git-common-dir)"
case "$common" in /*) ;; *) common="$WORK/wt/$common" ;; esac
check "the exclude entry is in the shared exclude file" 'grep -qxF .npmrc "$common/info/exclude"'
leading="$(printf '%s' "$WORK" | cut -d/ -f2)"
check "no stray exclude tree in the work tree" '[ ! -e "$WORK/wt/$leading" ]'
check "the dependency is pinned to the candidate" 'grep -q "1.1.0-rc.9" "$WORK/wt/package.json"'
check "the exclude entry is inside a managed block" 'grep -q "metaobjects prerelease (managed)" "$common/info/exclude"'

# D11: a second `link` in the same worktree must not duplicate the entry or the block.
if link "$WORK/wt"; then pass "a second link in the same worktree succeeds"; else fail "second link failed: $(tail -5 "$WORK/out")"; fi
check "the exclude entry still appears exactly once" '[ "$(grep -cxF .npmrc "$common/info/exclude")" = 1 ]'
check "the managed block still appears exactly once (one BEGIN line, one END line)" \
  '[ "$(grep -c "metaobjects prerelease (managed)" "$common/info/exclude")" = 2 ]'

unlink_project() {  # unlink_project <project> -> runs unlink, output in $WORK/out
  MO_REGISTRY_BASE="http://127.0.0.1:$PORT" MO_REGISTRY_OWNER=owner MO_REGISTRY_TOKEN="" \
    bash "$LINK" unlink --project "$1" --to 1.0.13 >"$WORK/out" 2>&1 || true
}

# D11: the exclude file is shared by every work tree of the clone. Unlinking one work tree
# while another is still linked must keep the entry the other one's .npmrc (which can hold a
# registry credential) relies on.
git -C "$WORK/main" worktree add -q "$WORK/wt3" -b linked3
if link "$WORK/wt3"; then pass "link succeeds in a second linked worktree"; else fail "link in wt3 failed: $(tail -5 "$WORK/out")"; fi
unlink_project "$WORK/wt"
check "unlinking one worktree removes its own .npmrc" '[ ! -f "$WORK/wt/.npmrc" ]'
check "the other worktree's .npmrc is still written" '[ -f "$WORK/wt3/.npmrc" ]'
check "the other worktree's .npmrc is still ignored by git" 'git -C "$WORK/wt3" check-ignore -q -- .npmrc'
check "git status in the other worktree shows no .npmrc" '! git -C "$WORK/wt3" status --porcelain | grep -q "\.npmrc"'
check "the entry stays once, inside the managed block" \
  '[ "$(grep -cxF .npmrc "$common/info/exclude")" = 1 ] && [ "$(grep -c "metaobjects prerelease (managed)" "$common/info/exclude")" = 2 ]'

# D11: `unlink` of the last linked work tree must remove exactly the block `link` added, and
# nothing a user put in the shared exclude file by hand.
printf 'a-users-own-rule\n' >> "$common/info/exclude"
unlink_project "$WORK/wt3"
check "unlink removes the managed block from the shared exclude file" '! grep -q "metaobjects prerelease (managed)" "$common/info/exclude"'
check "unlink removes the .npmrc entry it added" '! grep -qxF .npmrc "$common/info/exclude"'
check "unlink leaves a user's own exclude rule alone" 'grep -qxF a-users-own-rule "$common/info/exclude"'

# D11: two projects linked in ONE work tree share the block too, each entry named from the
# repository root. Unlinking one keeps the entry the other's .npmrc still needs.
multi="$WORK/multi"
git init -q "$multi"
mkdir -p "$multi/apps/web" "$multi/apps/api"
for app in web api; do
  printf '{ "name": "%s", "version": "1.0.0", "dependencies": { "@metaobjectsdev/metadata": "^1.0.0" } }\n' "$app" \
    > "$multi/apps/$app/package.json"
done
git -C "$multi" add -A && git -C "$multi" commit -q -m init
mcommon="$(git -C "$multi" rev-parse --git-common-dir)"
case "$mcommon" in /*) ;; *) mcommon="$multi/$mcommon" ;; esac
if link "$multi/apps/web" && link "$multi/apps/api"; then pass "link succeeds for two projects of one worktree"; else fail "link of two subprojects failed: $(tail -5 "$WORK/out")"; fi
unlink_project "$multi/apps/web"
check "unlinking one subproject removes its own .npmrc" '[ ! -f "$multi/apps/web/.npmrc" ]'
check "unlinking one subproject drops its own exclude entry" '! grep -qxF apps/web/.npmrc "$mcommon/info/exclude"'
check "the other subproject's .npmrc is still ignored by git" 'git -C "$multi" check-ignore -q -- apps/api/.npmrc'
check "git status shows no .npmrc after one subproject is unlinked" '! git -C "$multi" status --porcelain | grep -q "\.npmrc"'
unlink_project "$multi/apps/api"
check "unlinking the last subproject removes the managed block" '! grep -q "metaobjects prerelease (managed)" "$mcommon/info/exclude"'

# D11: a clone linked by an earlier version of the script holds a bare `.npmrc` line outside any
# block. `link` must not add a duplicate of it inside the block, and both `link` and `unlink`
# name it with the command that removes it, while leaving the line itself alone.
legacy="$WORK/legacy"
git init -q "$legacy"
cp "$WORK/main/package.json" "$legacy/package.json"
git -C "$legacy" add -A && git -C "$legacy" commit -q -m init
lcommon="$(git -C "$legacy" rev-parse --git-common-dir)"
case "$lcommon" in /*) ;; *) lcommon="$legacy/$lcommon" ;; esac
printf '.npmrc\n' >> "$lcommon/info/exclude"
if link "$legacy"; then pass "link succeeds over a bare legacy exclude line"; else fail "link over a legacy line failed: $(tail -5 "$WORK/out")"; fi
check "link adds no duplicate of the bare legacy line" '[ "$(grep -cxF .npmrc "$lcommon/info/exclude")" = 1 ]'
check "the .npmrc stays ignored by git through the legacy line" 'git -C "$legacy" check-ignore -q -- .npmrc'
check "link names the legacy line" 'grep -q "entries outside the managed block" "$WORK/out" && grep -qx "    .npmrc" "$WORK/out"'
unlink_project "$legacy"
check "unlink names the legacy line" 'grep -q "entries outside the managed block" "$WORK/out" && grep -qx "    .npmrc" "$WORK/out"'
check "unlink leaves the legacy line in place" 'grep -qxF .npmrc "$lcommon/info/exclude"'
cleanup_command() { sed -n 's/^    { grep -vxF /{ grep -vxF /p' "$WORK/out"; }
cleanup_cmd="$(cleanup_command)"
check "the notice carries one cleanup command" '[ "$(printf "%s\n" "$cleanup_cmd" | grep -c .)" = 1 ]'
eval "$cleanup_cmd"
check "the printed cleanup command removes the legacy line" '! grep -qxF .npmrc "$lcommon/info/exclude"'
unlink_project "$legacy"
check "with no legacy line left, unlink prints no notice" '! grep -q "entries outside the managed block" "$WORK/out"'

# A clone made without git's templates had its exclude file created by the earlier script, so
# the legacy line is all it holds. The printed command must still remove it: `grep -v` that
# selects nothing exits 1, which is not a failure here.
bare="$WORK/bare-legacy"
git init -q "$bare"
cp "$WORK/main/package.json" "$bare/package.json"
git -C "$bare" add -A && git -C "$bare" commit -q -m init
bcommon="$(git -C "$bare" rev-parse --git-common-dir)"
case "$bcommon" in /*) ;; *) bcommon="$bare/$bcommon" ;; esac
printf '.npmrc\n' > "$bcommon/info/exclude"
link "$bare" || fail "link over an exclude file holding only the legacy line failed: $(tail -5 "$WORK/out")"
unlink_project "$bare"
cleanup_cmd="$(cleanup_command)"
check "the notice names a cleanup command when the legacy line is the whole file" '[ -n "$cleanup_cmd" ]'
eval "$cleanup_cmd" || fail "the printed cleanup command failed on an exclude file holding only the legacy line"
check "the cleanup command removes a legacy line that is the whole file" '! grep -qxF .npmrc "$bcommon/info/exclude"'
check "the cleanup command leaves no temporary file behind" '[ ! -e "$bcommon/info/exclude.tmp" ]'

# The assertion: an .npmrc git does not ignore makes link fail.
git -C "$WORK/main" worktree add -q "$WORK/wt2" -b linked2
# A global excludes file is not what we control, so defeat the ignore by negating it in .gitignore.
printf '!.npmrc\n' > "$WORK/wt2/.gitignore"
git -C "$WORK/wt2" add .gitignore && git -C "$WORK/wt2" commit -q -m "track a rule that un-ignores .npmrc"
# local_exclude appends to the exclude file, but .gitignore (higher precedence) re-includes it.
if link "$WORK/wt2"; then fail "link reported success with a non-ignored .npmrc"; else
  grep -q "git does not ignore: .npmrc" "$WORK/out" && pass "link refuses when .npmrc is not ignored" \
    || fail "link failed, but not with the ignore message: $(tail -3 "$WORK/out")"
fi

# ── P4: a polyglot repository with one project per port and no root project files ────────
# Each port keeps its own build under ports/<port>/. `link` used to detect Maven and configure
# Python at the root only, so these needed a `link --project` run each, and it never repinned
# the .NET local tool manifest, which left `dotnet meta` on the previous release.
poly="$WORK/poly app"  # a space in the path: every root walker must keep it whole
git init -q "$poly"
mkdir -p "$poly/ports/python" "$poly/ports/java" "$poly/ports/kotlin" "$poly/ports/csharp" "$poly/.config"
cat > "$poly/ports/python/pyproject.toml" <<'TOML'
[project]
name = "consumer"
version = "0.1.0"
dependencies = ["metaobjects==1.0.9"]
TOML
cat > "$poly/ports/java/pom.xml" <<'XML'
<project>
  <properties><metaobjects.version>8.0.9</metaobjects.version></properties>
</project>
XML
mkdir -p "$poly/ports/java/module" "$poly/ports/java/inherits"
cat > "$poly/ports/java/inherits/pom.xml" <<'XML'
<project>
  <dependencies>
    <dependency>
      <groupId>com.metaobjects</groupId>
      <artifactId>metaobjects-om</artifactId>
      <version>${metaobjects.version}</version>
    </dependency>
  </dependencies>
</project>
XML
cat > "$poly/ports/java/module/pom.xml" <<'XML'
<project>
  <dependencies>
    <dependency>
      <groupId>com.metaobjects</groupId>
      <artifactId>metaobjects-om</artifactId>
      <version>8.0.9</version>
    </dependency>
  </dependencies>
</project>
XML
cat > "$poly/ports/kotlin/pom.xml" <<'XML'
<project>
  <dependencies>
    <dependency>
      <groupId>com.metaobjects</groupId>
      <artifactId>metaobjects-metadata-ktx</artifactId>
      <version>8.0.9</version>
    </dependency>
    <dependency>
      <groupId>org.jetbrains.exposed</groupId>
      <artifactId>exposed-core</artifactId>
      <version>0.61.0</version>
    </dependency>
  </dependencies>
  <build>
    <plugins>
      <plugin>
        <groupId>com.metaobjects</groupId>
        <artifactId>metaobjects-maven-plugin</artifactId>
        <configuration>
          <generators>
            <generator><classname>x</classname></generator>
          </generators>
        </configuration>
        <dependencies>
          <dependency>
            <groupId>com.metaobjects</groupId>
            <artifactId>metaobjects-codegen-kotlin</artifactId>
            <version>8.0.9</version>
          </dependency>
          <dependency>
            <groupId>org.jetbrains.kotlin</groupId>
            <artifactId>kotlin-stdlib</artifactId>
            <version>2.0.21</version>
          </dependency>
        </dependencies>
        <version>8.0.9</version>
      </plugin>
    </plugins>
  </build>
</project>
XML
cat > "$poly/ports/csharp/App.csproj" <<'XML'
<Project Sdk="Microsoft.NET.Sdk">
  <ItemGroup><PackageReference Include="MetaObjects.Codegen" Version="1.0.9" /></ItemGroup>
</Project>
XML
cat > "$poly/.config/dotnet-tools.json" <<'JSON'
{
  "version": 1,
  "isRoot": true,
  "tools": {
    "dotnet-ef": { "version": "8.0.0", "commands": ["dotnet-ef"] },
    "metaobjects.cli": { "version": "1.0.9", "commands": ["dotnet-meta"] }
  }
}
JSON
mkdir -p "$poly/ports/csharp/.config"
cat > "$poly/ports/csharp/.config/dotnet-tools.json" <<'JSON'
{ "version": 1, "isRoot": true, "tools": { "metaobjects.cli": { "commands": ["dotnet-meta"] } } }
JSON
git -C "$poly" add -A && git -C "$poly" commit -q -m init
cp "$poly/ports/python/pyproject.toml" "$WORK/poly-pyproject.toml.orig"
if link "$poly"; then pass "link succeeds in a polyglot repository"; else fail "polyglot link failed: $(tail -5 "$WORK/out")"; fi
check "a manifest with no tool version reports that nothing was pinned" 'grep -q "ports/csharp/.config/dotnet-tools.json names MetaObjects.Cli but no version for it was found: nothing pinned" "$WORK/out" && ! grep -q "repinned MetaObjects.Cli to 1.1.0-rc.9 in ports/csharp/" "$WORK/out"'
check "a repinned manifest is reported as repinned" 'grep -q "repinned MetaObjects.Cli to 1.1.0-rc.9 in .config/dotnet-tools.json" "$WORK/out"'
check "link writes a NuGet.config at the root" 'grep -qF "metaobjects-prerelease" "$poly/NuGet.config"'
check "the nested python project is linked" 'grep -q "metaobjects-prerelease" "$poly/ports/python/pyproject.toml"'
check "the nested python project is repinned" 'grep -q "metaobjects==1.1.0rc9" "$poly/ports/python/pyproject.toml"'
check "each independent pom gets the repositories" 'grep -q "<pluginRepositories>" "$poly/ports/java/pom.xml" && grep -q "<pluginRepositories>" "$poly/ports/kotlin/pom.xml"'
check "a module pom inherits rather than gets a block" '! grep -q "<pluginRepositories>" "$poly/ports/java/module/pom.xml"'
check "the version property is repinned" 'grep -q "<metaobjects.version>8.1.0-rc.9</metaobjects.version>" "$poly/ports/java/pom.xml"'
check "an inherited version property is not made literal" 'grep -q "<version>\${metaobjects.version}</version>" "$poly/ports/java/inherits/pom.xml"'
check "a module dependency is repinned" 'grep -q "<version>8.1.0-rc.9</version>" "$poly/ports/java/module/pom.xml"'
check "a literal dependency version is repinned" 'grep -q "<version>8.1.0-rc.9</version>" "$poly/ports/kotlin/pom.xml"'
check "another group's version is left alone" 'grep -q "<version>0.61.0</version>" "$poly/ports/kotlin/pom.xml" && grep -q "<version>2.0.21</version>" "$poly/ports/kotlin/pom.xml"'
check "every metaobjects version in the pom is repinned, a plugin's after its configuration included" '[ "$(grep -c "<version>8.1.0-rc.9</version>" "$poly/ports/kotlin/pom.xml")" = 3 ] && ! grep -q "8.0.9" "$poly/ports/kotlin/pom.xml"'
check "the package reference is repinned" 'grep -q "Version=\"1.1.0-rc.9\"" "$poly/ports/csharp/App.csproj"'
check "the in-place repins leave no sed backup files (BSD sed reads a bare -i -E as suffix -E)" \
  '[ -z "$(find "$poly" \( -name "*-E" -o -name "*.mo-sed-bak" \) -print)" ]'
check "the local tool manifest is repinned" 'grep -q "\"metaobjects.cli\": { \"version\": \"1.1.0-rc.9\"" "$poly/.config/dotnet-tools.json"'
check "another tool in the manifest is left alone" 'grep -q "\"dotnet-ef\": { \"version\": \"8.0.0\"" "$poly/.config/dotnet-tools.json"'
# R3: a second `link` at the same version changes no pom, so it reports no repin, a pom pinned
# by a literal <version> included.
if link "$poly"; then pass "a second polyglot link at the same version succeeds"; else fail "second polyglot link failed: $(tail -5 "$WORK/out")"; fi
check "a second link at the same version reports no literal pom as repinned" \
  '! grep -q "in ports/java/module/pom.xml" "$WORK/out" && ! grep -q "in ports/kotlin/pom.xml" "$WORK/out"'

MO_REGISTRY_BASE="http://127.0.0.1:$PORT" MO_REGISTRY_OWNER=owner MO_REGISTRY_TOKEN="" \
  bash "$LINK" unlink --project "$poly" --to 1.0.13 >"$WORK/out" 2>&1 || true
check "an inherited version property survives link and unlink" 'grep -q "<version>\${metaobjects.version}</version>" "$poly/ports/java/inherits/pom.xml" && ! grep -q "<version>8" "$poly/ports/java/inherits/pom.xml"'
check "unlink removes every managed block" '! grep -rq "metaobjects prerelease (managed)" "$poly/ports"'
check "the round trip leaves the pyproject.toml byte-identical (repin aside)" \
  'sed "s/metaobjects==1.0.13/metaobjects==1.0.9/" "$poly/ports/python/pyproject.toml" | cmp -s - "$WORK/poly-pyproject.toml.orig"'
check "unlink removes the NuGet.config link wrote" '[ ! -e "$poly/NuGet.config" ]'
check "git status shows no NuGet.config after the round trip" '! git -C "$poly" status --porcelain | grep -q "NuGet.config"'
check "unlink repins the nested python project" 'grep -q "metaobjects==1.0.13" "$poly/ports/python/pyproject.toml"'
check "unlink repins every pom" 'grep -q "8.0.13" "$poly/ports/java/pom.xml" && grep -q "8.0.13" "$poly/ports/java/module/pom.xml" && [ "$(grep -c "<version>8.0.13</version>" "$poly/ports/kotlin/pom.xml")" = 3 ]'
check "unlink repins the local tool" 'grep -q "\"metaobjects.cli\": { \"version\": \"1.0.13\"" "$poly/.config/dotnet-tools.json"'
check "unlink removes every .mvn workaround" '[ ! -e "$poly/ports/java/.mvn" ] && [ ! -e "$poly/ports/kotlin/.mvn" ]'

# ── R3: a pom.xml round trip is byte-identical when the pom lacked a trailing newline, and
# `link`/`unlink` only report "repinned" for a pom whose own text actually changed ─────────
# The parent declares the <metaobjects.version> property; the module only ever REFERENCES it
# via ${metaobjects.version} — nothing in the module's own text should ever be rewritten, and
# neither file ends in a newline (the shape an adopter's six real poms were in).
mvnproj="$WORK/mvnproj"
mkdir -p "$mvnproj/app"
printf '%s' '<project>
  <packaging>pom</packaging>
  <modules><module>app</module></modules>
  <properties><metaobjects.version>8.0.10</metaobjects.version></properties>
</project>' > "$mvnproj/pom.xml"
printf '%s' '<project>
  <dependencies>
    <dependency>
      <groupId>com.metaobjects</groupId>
      <artifactId>metaobjects-om</artifactId>
      <version>${metaobjects.version}</version>
    </dependency>
  </dependencies>
</project>' > "$mvnproj/app/pom.xml"
check "the fixture poms have no trailing newline" \
  '[ "$(tail -c1 "$mvnproj/pom.xml" | wc -l | tr -d " ")" = 0 ] && [ "$(tail -c1 "$mvnproj/app/pom.xml" | wc -l | tr -d " ")" = 0 ]'
git init -q "$mvnproj"
git -C "$mvnproj" add -A && git -C "$mvnproj" commit -q -m init
cp "$mvnproj/pom.xml" "$WORK/pom.xml.orig"
cp "$mvnproj/app/pom.xml" "$WORK/app-pom.xml.orig"

if MO_REGISTRY_BASE="http://127.0.0.1:$PORT" MO_REGISTRY_OWNER=owner MO_REGISTRY_TOKEN="" \
     bash "$LINK" link --project "$mvnproj" --version 1.1.0-rc.4 >"$WORK/out" 2>&1
then pass "link succeeds on the no-trailing-newline pom fixture"
else fail "link failed: $(tail -5 "$WORK/out")"
fi
check "link reports the root pom (its property changed) as repinned" \
  'grep -q "repinned com.metaobjects dependencies to 8.1.0-rc.4 in pom.xml (via <metaobjects.version>)" "$WORK/out"'
check "link does NOT report the module pom as repinned (only its parent's property changed)" \
  '! grep -q "in app/pom.xml" "$WORK/out"'

MO_REGISTRY_BASE="http://127.0.0.1:$PORT" MO_REGISTRY_OWNER=owner MO_REGISTRY_TOKEN="" \
  bash "$LINK" unlink --project "$mvnproj" --to 1.0.10 >"$WORK/out" 2>&1 || true
check "unlink does NOT report the module pom as repinned either" '! grep -q "in app/pom.xml" "$WORK/out"'
check "the round trip leaves the root pom byte-identical" 'cmp -s "$WORK/pom.xml.orig" "$mvnproj/pom.xml"'
check "the round trip leaves the module pom byte-identical" 'cmp -s "$WORK/app-pom.xml.orig" "$mvnproj/app/pom.xml"'
check "git status on the poms is clean after the round trip" \
  '[ -z "$(git -C "$mvnproj" status --porcelain -- pom.xml app/pom.xml)" ]'

# ── R4: detect-prerelease-pins.sh flags a stale pre-release agent context ──────────────
# `meta init --refresh-docs` (and `meta init` generally) stamp the running CLI's own
# version into "generatedBy" in .metaobjects/.agent-context.json, a file meant to be
# committed and tracked. Run with a pre-release CLI, that stamp is a pre-release
# version, and before this fix the detector said nothing about it at all: "no
# private-registry config and no pre-release pin" on a tree that plainly had one.
DETECT="$WORK/tool/detect-prerelease-pins.sh"
ctxproj="$WORK/agent-context-proj"
mkdir -p "$ctxproj/.metaobjects"
cat > "$ctxproj/.metaobjects/.agent-context.json" <<'JSON'
{
  "version": 1,
  "generatedBy": "1.1.0-rc.4",
  "servers": ["java"],
  "clients": [],
  "files": {}
}
JSON
if bash "$DETECT" "$ctxproj" >"$WORK/ctx-out" 2>&1; then
  fail "detect-prerelease-pins passes a tree whose agent context was generated by a pre-release CLI"
else
  pass "detect-prerelease-pins fails a tree whose agent context was generated by a pre-release CLI"
fi
check "it names the pre-release agent-context check" 'grep -q "agent context was generated by a pre-release CLI" "$WORK/ctx-out"'
check "it names the stamped version" 'grep -q "1.1.0-rc.4" "$WORK/ctx-out"'
check "it points at the release-CLI refresh command, not the registry unlink command" \
  'grep -q "meta init --refresh-docs --docs-only" "$WORK/ctx-out" && ! grep -q "prerelease-link.sh unlink" "$WORK/ctx-out"'

# A RELEASED generatedBy must not be flagged — the check is on the pre-release suffix,
# never on the key's mere presence.
cat > "$ctxproj/.metaobjects/.agent-context.json" <<'JSON'
{
  "version": 1,
  "generatedBy": "1.1.0",
  "servers": ["java"],
  "clients": [],
  "files": {}
}
JSON
if bash "$DETECT" "$ctxproj" >"$WORK/ctx-out-release" 2>&1; then
  pass "detect-prerelease-pins passes a tree whose agent context was generated by a RELEASE CLI"
else
  fail "detect-prerelease-pins failed a release-generated agent context: $(tail -5 "$WORK/ctx-out-release")"
fi

# ── U1: unlink restores the pins `link` found, and says what to run where ───────────────
# A root manifest on one pin, a bun sub-project on another (and holding a lockfile that
# still names the candidate and a tarball URL on the registry). `unlink` with no --to used to
# repin both to the latest published release, print `bun install npm install` as one command,
# and print the lockfile's tarball URL, registry host included.
bunp="$WORK/bunproj"
mkdir -p "$bunp/sub"
git init -q "$bunp"
cat > "$bunp/package.json" <<'JSON'
{ "name": "root", "version": "1.0.0", "dependencies": { "@metaobjectsdev/metadata": "1.2.0" } }
JSON
cat > "$bunp/sub/package.json" <<'JSON'
{ "name": "sub", "version": "1.0.0", "dependencies": { "@metaobjectsdev/metadata": "~1.1.4" } }
JSON
cat > "$bunp/sub/bun.lock" <<JSON
{
  "packages": {
    "@metaobjectsdev/metadata": {
      "version": "1.1.0-rc.9",
      "resolved": "http://127.0.0.1:$PORT/api/packages/owner/npm/@metaobjectsdev/metadata/-/1.1.0-rc.9/metadata-1.1.0-rc.9.tgz"
    }
  }
}
JSON
git -C "$bunp" add -A && git -C "$bunp" commit -q -m init
unlink_noto() {  # unlink_noto <project> -> unlink with no --to; output in $WORK/out
  MO_REGISTRY_BASE="http://127.0.0.1:$PORT" MO_REGISTRY_OWNER=owner MO_REGISTRY_TOKEN="" \
    bash "$LINK" unlink --project "$1" >"$WORK/out" 2>&1 || true
}
link "$bunp" || fail "link failed on the bun project: $(tail -5 "$WORK/out")"
check "link pins the root manifest to the candidate" 'grep -q "1.1.0-rc.9" "$bunp/package.json"'
check "link pins the sub-project manifest to the candidate" 'grep -q "1.1.0-rc.9" "$bunp/sub/package.json"'
unlink_noto "$bunp"
check "unlink with no --to restores the root manifest byte for byte" 'git -C "$bunp" diff --quiet -- package.json && grep -q "\"1.2.0\"" "$bunp/package.json"'
check "unlink with no --to restores the sub-project manifest byte for byte" 'git -C "$bunp" diff --quiet -- sub/package.json && grep -q "~1.1.4" "$bunp/sub/package.json"'
check "unlink says it restored recorded pins" 'grep -q "restoring the pins this project had before link" "$WORK/out"'
check "unlink prints one reconcile command, in the lockfile directory" 'grep -qxF "  (cd sub && bun install)" "$WORK/out"'
check "unlink does not run two package managers together" '! grep -q "bun install npm install" "$WORK/out"'
check "unlink does not echo the registry host from a lockfile" '! grep -q "127.0.0.1" "$WORK/out"'
check "unlink still names the package version from the lockfile" 'grep -q "<registry>/metadata-1.1.0-rc.9.tgz" "$WORK/out"'
check "the pin record is gone after unlink" '(cd "$bunp" && [ ! -e "$(git rev-parse --git-path prerelease-link-pins)" ])'

# --to overrides the record.
link "$bunp" || fail "second link failed: $(tail -5 "$WORK/out")"
unlink_project "$bunp"
check "unlink --to still repins to the version given" 'grep -q "1.0.13" "$bunp/package.json" && grep -q "1.0.13" "$bunp/sub/package.json"'
git -C "$bunp" checkout -q -- package.json sub/package.json

# A manifest edited after link keeps its pin and is named, not overwritten.
link "$bunp" || fail "third link failed: $(tail -5 "$WORK/out")"
sed -i 's/"version": "1.0.0"/"version": "1.0.1"/' "$bunp/package.json"
unlink_noto "$bunp"
check "a manifest edited since link is left alone and named" 'grep -q "1.1.0-rc.9" "$bunp/package.json" && grep -qx "    package.json" "$WORK/out"'
check "the untouched manifest is still restored" 'git -C "$bunp" diff --quiet -- sub/package.json'
git -C "$bunp" checkout -q -- package.json sub/package.json

# An edit between two links survives unlink: the second link must not adopt it as link's own.
link "$bunp" || fail "fourth link failed: $(tail -5 "$WORK/out")"
sed -i 's/"version": "1.0.0"/"version": "1.0.2"/' "$bunp/package.json"
link "$bunp" || fail "fifth link failed: $(tail -5 "$WORK/out")"
unlink_noto "$bunp"
check "an edit made between two links is kept and named" 'grep -q "\"1.0.2\"" "$bunp/package.json" && grep -qx "    package.json" "$WORK/out"'
check "a manifest untouched between two links is still restored" 'git -C "$bunp" diff --quiet -- sub/package.json'
git -C "$bunp" checkout -q -- package.json sub/package.json

# Manifests put back by hand between two links are still restored to the original.
link "$bunp" || fail "sixth link failed: $(tail -5 "$WORK/out")"
git -C "$bunp" checkout -q -- package.json sub/package.json
link "$bunp" || fail "seventh link failed: $(tail -5 "$WORK/out")"
unlink_noto "$bunp"
check "manifests checked out between two links are restored byte for byte" 'git -C "$bunp" diff --quiet -- package.json sub/package.json'

# A link that fails after the npm repin still records the pins it changed, so unlink with no
# --to restores them rather than repinning to the latest published release.
partp="$WORK/partproj"
mkdir -p "$partp"
git init -q "$partp"
cat > "$partp/package.json" <<'JSON'
{ "name": "partial", "version": "1.0.0", "dependencies": { "@metaobjectsdev/metadata": "1.2.0" } }
JSON
cat > "$partp/App.csproj" <<'XML'
<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="MetaObjects" Version="1.2.0" /></ItemGroup></Project>
XML
git -C "$partp" add -A && git -C "$partp" commit -q -m init
mkdir "$partp/NuGet.config"   # a directory where link_nuget writes its file: that step fails
if link "$partp"; then fail "link succeeded although its NuGet step could not write NuGet.config"; else pass "link fails when a later step fails"; fi
check "the npm manifest was repinned before the failure" 'grep -q "1.1.0-rc.9" "$partp/package.json"'
check "a failed link still records the pins it changed" '(cd "$partp" && [ -s "$(git rev-parse --git-path prerelease-link-pins)/index.tsv" ])'
rmdir "$partp/NuGet.config"
unlink_noto "$partp"
check "unlink after a failed link restores the pre-link pins" 'grep -q "restoring the pins this project had before link" "$WORK/out" && git -C "$partp" diff --quiet -- package.json'

# detector: a lockfile line holding a tarball URL on a non-public host is not echoed with it.
lockproj="$WORK/lockproj"
mkdir -p "$lockproj"
cat > "$lockproj/package-lock.json" <<'JSON'
{
  "packages": {
    "node_modules/@metaobjectsdev/metadata": {
      "version": "1.1.0-rc.9",
      "resolved": "https://registry.widget.internal:3000/api/packages/owner/npm/@metaobjectsdev/metadata/-/1.1.0-rc.9/metadata-1.1.0-rc.9.tgz?token=abc"
    }
  }
}
JSON
MO_REGISTRY_BASE="https://registry.widget.internal:3000" bash "$DETECT" "$lockproj" >"$WORK/lock-out" 2>&1 && fail "detector passed a lockfile pinned to a pre-release" || pass "detector fails a lockfile pinned to a pre-release"
check "detector output carries no registry host" '! grep -q "widget.internal" "$WORK/lock-out" && ! grep -q "token=abc" "$WORK/lock-out"'
check "detector output still names the package and version" 'grep -q "metadata-1.1.0-rc.9.tgz" "$WORK/lock-out" && grep -q "package-lock.json" "$WORK/lock-out"'

# a project that tracks its own copy of the detector: link leaves it alone, so unlink leaves it clean.
detp="$WORK/detp"
mkdir -p "$detp/tools/prerelease"
git -C "$detp" init -q; git -C "$detp" config user.email t@t; git -C "$detp" config user.name t
printf '{"dependencies":{"@metaobjectsdev/metadata":"1.2.0"}}\n' > "$detp/package.json"
printf '#!/usr/bin/env bash\n# the project'"'"'s own older copy\nexit 0\n' > "$detp/tools/prerelease/detect-prerelease-pins.sh"
chmod +x "$detp/tools/prerelease/detect-prerelease-pins.sh"
git -C "$detp" add -A && git -C "$detp" commit -q -m init
link "$detp" || fail "link failed on the project with a tracked detector: $(tail -5 "$WORK/out")"
check "link leaves a tracked detector copy unmodified" 'git -C "$detp" diff --quiet -- tools/prerelease/detect-prerelease-pins.sh'
unlink_noto "$detp"
check "unlink leaves the tracked detector copy unmodified" 'git -C "$detp" diff --quiet -- tools/prerelease/detect-prerelease-pins.sh'
check "unlink leaves the project clean" '[ -z "$(git -C "$detp" status --porcelain --untracked-files=all)" ]'

# Regression: the residue verdict comes from the SHIPPED detector, not an older tracked copy.
# The project's own copy here always exits 0; with the lockfile still pinning a vendor
# package to a pre-release, an unlink that trusted it would report "verified clean".
detr="$WORK/detr"
mkdir -p "$detr/tools/prerelease"
git -C "$detr" init -q; git -C "$detr" config user.email t@t; git -C "$detr" config user.name t
printf '{"dependencies":{"@metaobjectsdev/metadata":"1.2.0"}}\n' > "$detr/package.json"
cat > "$detr/package-lock.json" <<'JSON'
{ "packages": { "node_modules/@metaobjectsdev/metadata": { "version": "1.1.0-rc.9" } } }
JSON
printf '#!/usr/bin/env bash\nexit 0\n' > "$detr/tools/prerelease/detect-prerelease-pins.sh"
chmod +x "$detr/tools/prerelease/detect-prerelease-pins.sh"
git -C "$detr" add -A && git -C "$detr" commit -q -m init
MO_REGISTRY_BASE="http://127.0.0.1:$PORT" MO_REGISTRY_OWNER=owner MO_REGISTRY_TOKEN="" \
  bash "$LINK" unlink --project "$detr" >"$WORK/out" 2>&1 && fail "unlink trusted a tracked older detector and passed over residue" || pass "unlink fails on residue despite a lenient tracked detector"
check "unlink names the shipped detector as the verdict source" 'grep -q "verdict from the shipped detector" "$WORK/out"'

# Regression: bun.lock lines for NON-vendor packages that resolve via the private registry
# are not findings; a vendor line still is.
bunr="$WORK/bunreg"
mkdir -p "$bunr"
cat > "$bunr/bun.lock" <<LOCK
{
  "packages": {
    "left-pad": ["left-pad@1.3.0", "http://127.0.0.1:$PORT/", {}, "sha512-x"],
  }
}
LOCK
MO_REGISTRY_BASE="http://127.0.0.1:$PORT" bash "$DETECT" "$bunr" >"$WORK/bun-out" 2>&1 && pass "detector ignores a non-vendor bun.lock line on the private registry" || fail "detector flagged a non-vendor bun.lock line: $(cat "$WORK/bun-out")"
sed -i 's#"left-pad": \["left-pad@1.3.0"#"@metaobjectsdev/metadata": ["@metaobjectsdev/metadata@1.2.0"#' "$bunr/bun.lock"
MO_REGISTRY_BASE="http://127.0.0.1:$PORT" bash "$DETECT" "$bunr" >"$WORK/bun-out" 2>&1 && fail "detector passed a vendor bun.lock line on the private registry" || pass "detector still flags a vendor bun.lock line on the private registry"

# ── O1: the packages with their own version line stay on the public registry ────────────
# admin-css, admin-react and admin-tokens are released on their own, so no candidate holds
# them. `.npmrc` redirects the whole scope, so each one a project uses, and each one those
# depend on, must name its public tarball instead.
own="$WORK/ownline"
pub="http://127.0.0.1:$PORT/public"
mkdir -p "$own/apps/web" "$own/nested" "$WORK/registry/public/@metaobjectsdev/"{admin-css,admin-react,admin-tokens}
echo '{ "dependencies": { "@metaobjectsdev/admin-tokens": "^0.2.0" } }' > "$WORK/registry/public/@metaobjectsdev/admin-css/0.2.0"
echo '{ "dependencies": { "@metaobjectsdev/admin-css": "^0.2.0", "react": "^19.0.0" } }' > "$WORK/registry/public/@metaobjectsdev/admin-react/0.2.0"
echo '{}' > "$WORK/registry/public/@metaobjectsdev/admin-tokens/0.2.0"
git init -q "$own"
cat > "$own/package.json" <<'JSON'
{
	"name": "root",
	"workspaces": ["apps/*"],
	"dependencies": { "@metaobjectsdev/admin-css": "^0.2.0", "@metaobjectsdev/metadata": "~1.2.0" },
	"overrides": { "left-pad": "1.3.0" }
}
JSON
cat > "$own/apps/web/package.json" <<'JSON'
{ "name": "web", "dependencies": { "@metaobjectsdev/admin-react": "0.2.0", "@metaobjectsdev/react": "1.2.0" } }
JSON
# An install root of its own that uses none of them.
echo '{ "name": "nested", "dependencies": { "@metaobjectsdev/metadata": "1.2.0" } }' > "$own/nested/package.json"
echo '{}' > "$own/nested/package-lock.json"
git -C "$own" add -A && git -C "$own" commit -q -m init
json() { node -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log(eval("p."+process.argv[2]) ?? "")' "$1" "$2"; }
url_of() { echo "$pub/@metaobjectsdev/$1/-/$1-0.2.0.tgz"; }

export MO_PUBLIC_NPM="$pub"
link "$own" || fail "link failed on the own-line project: $(tail -5 "$WORK/out")"
check "link still pins the candidate packages" '[ "$(json "$own/package.json" "dependencies[\"@metaobjectsdev/metadata\"]")" = 1.1.0-rc.9 ] && [ "$(json "$own/apps/web/package.json" "dependencies[\"@metaobjectsdev/react\"]")" = 1.1.0-rc.9 ]'
check "link points a direct admin dependency at its public tarball" '[ "$(json "$own/package.json" "dependencies[\"@metaobjectsdev/admin-css\"]")" = "$(url_of admin-css)" ]'
check "link leaves a workspace member's admin version alone" '[ "$(json "$own/apps/web/package.json" "dependencies[\"@metaobjectsdev/admin-react\"]")" = 0.2.0 ]'
for pkg in admin-css admin-react admin-tokens; do
  check "the install root overrides $pkg with its public tarball" '[ "$(json "$own/package.json" "overrides[\"@metaobjectsdev/$pkg\"]")" = "$(url_of "$pkg")" ]'
done
check "the project's own override is kept" '[ "$(json "$own/package.json" "overrides[\"left-pad\"]")" = 1.3.0 ]'
check "an install root without these packages gets no override" '! grep -q overrides "$own/nested/package.json"'
check "no manifest pins an admin package to the candidate" '! grep -rqE "admin-(css|react|tokens)\": \"1\.1\.0" "$own" --include=package.json'

cp "$own/package.json" "$WORK/own-linked.json"
link "$own" || fail "second link failed on the own-line project: $(tail -5 "$WORK/out")"
check "a second link changes nothing" 'cmp -s "$WORK/own-linked.json" "$own/package.json"'
unlink_noto "$own"
check "unlink with no --to restores the manifests byte for byte" 'git -C "$own" diff --quiet'

link "$own" || fail "third link failed on the own-line project: $(tail -5 "$WORK/out")"
unlink_project "$own"
git -C "$own" diff -U0 | grep '^[+-][^+-]' > "$WORK/own-diff" || true
check "unlink --to moves only the packages of a release" '[ "$(grep -c "^+" "$WORK/own-diff")" = 3 ] && ! grep -q "$pub" "$WORK/own-diff" && [ "$(json "$own/package.json" "dependencies[\"@metaobjectsdev/admin-css\"]")" = "^0.2.0" ]'
git -C "$own" checkout -q -- .

# With no usable record (the manifest was edited after link), --to still takes the URLs out.
link "$own" || fail "fourth link failed on the own-line project: $(tail -5 "$WORK/out")"
sed -i 's/"name": "root"/"name": "renamed"/' "$own/package.json"
unlink_project "$own"
check "unlink --to takes the tarball URLs out of an edited manifest" '! grep -q "$pub" "$own/package.json" && [ "$(json "$own/package.json" "dependencies[\"@metaobjectsdev/admin-css\"]")" = 0.2.0 ]'
check "and keeps the edit and the project's own override" '[ "$(json "$own/package.json" name)" = renamed ] && [ "$(json "$own/package.json" "overrides[\"left-pad\"]")" = 1.3.0 ]'
git -C "$own" checkout -q -- .

# The overrides object `link` added itself goes away whole.
sed -i '/"overrides"/d; s/"~1.2.0" },/"~1.2.0" }/' "$own/package.json"
git -C "$own" commit -qam "no overrides"
link "$own" || fail "fifth link failed on the own-line project: $(tail -5 "$WORK/out")"
check "link adds an overrides object where there was none" '[ "$(json "$own/package.json" "overrides[\"@metaobjectsdev/admin-tokens\"]")" = "$(url_of admin-tokens)" ]'
sed -i 's/"name": "root"/"name": "renamed"/' "$own/package.json"
unlink_project "$own"
check "unlink --to removes the overrides object link added" '! grep -q overrides "$own/package.json" && [ "$(json "$own/package.json" name)" = renamed ]'
git -C "$own" checkout -q -- .

# A reshaped manifest: a nested override of the project's own, and link's entries moved last.
link "$own" || fail "sixth link failed on the own-line project: $(tail -5 "$WORK/out")"
node -e '
  const fs = require("fs"), f = process.argv[1], p = JSON.parse(fs.readFileSync(f, "utf8"));
  p.overrides = { foo: { bar: "1.2.3" }, "left-pad": "1.3.0", ...p.overrides };
  fs.writeFileSync(f, JSON.stringify(p, null, 2) + "\n");
' "$own/package.json"
unlink_project "$own"
check "unlink --to takes only the added entries out of a reshaped overrides object" '[ "$(json "$own/package.json" "constructor && JSON.stringify(p.overrides)")" = "{\"foo\":{\"bar\":\"1.2.3\"},\"left-pad\":\"1.3.0\"}" ]'
unset MO_PUBLIC_NPM

# ── registry probes: only 401/403 is an auth failure; 30s default max-time ────
PROBE_PORT="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"
python3 - "$PROBE_PORT" <<'PY' >/dev/null 2>&1 &
import http.server, socketserver, sys, time
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        if self.path == "/":
            self.send_response(200); self.end_headers(); return
        if "/auth401/" in self.path:
            self.send_response(401); self.end_headers(); return
        if "/auth403/" in self.path:
            self.send_response(403); self.end_headers(); return
        if "/slow/" in self.path:
            time.sleep(2.5)
            self.send_response(200); self.end_headers(); return
        if "/drop/" in self.path:
            self.connection.close(); return
        self.send_response(404); self.end_headers()
socketserver.ThreadingTCPServer.allow_reuse_address = True
with socketserver.ThreadingTCPServer(("127.0.0.1", int(sys.argv[1])), H) as s:
    s.serve_forever()
PY
PROBE_PID=$!
for _ in $(seq 1 50); do curl -fsS -o /dev/null "http://127.0.0.1:$PROBE_PORT/" 2>/dev/null && break; sleep 0.1; done

probeproj="$WORK/probeproj"
mkdir -p "$probeproj"
git -C "$probeproj" init -q; git -C "$probeproj" config user.email t@t; git -C "$probeproj" config user.name t
printf '{"dependencies":{"@metaobjectsdev/metadata":"1.2.0"}}\n' > "$probeproj/package.json"
git -C "$probeproj" add -A && git -C "$probeproj" commit -q -m init

probe_link() {  # probe_link <owner> [max_time]
  MO_REGISTRY_BASE="http://127.0.0.1:$PROBE_PORT" MO_REGISTRY_OWNER="$1" MO_REGISTRY_TOKEN="" \
    MO_REGISTRY_MAX_TIME="${2:-30}" bash "$LINK" link --project "$probeproj" --version 1.1.0-rc.9 >"$WORK/out" 2>&1
}

if probe_link auth401; then fail "link succeeded on HTTP 401 without token"; else
  grep -q "requires authentication for reads" "$WORK/out" && pass "HTTP 401 is reported as requiring authentication" \
    || fail "HTTP 401 gave unexpected message: $(tail -3 "$WORK/out")"
fi
if probe_link auth403; then fail "link succeeded on HTTP 403 without token"; else
  grep -q "requires authentication for reads" "$WORK/out" && pass "HTTP 403 is reported as requiring authentication" \
    || fail "HTTP 403 gave unexpected message: $(tail -3 "$WORK/out")"
fi
if probe_link slow 1; then fail "link succeeded when the probe timed out"; else
  grep -q "timed out" "$WORK/out" && ! grep -q "requires authentication" "$WORK/out" \
    && pass "a probe timeout reports a timeout, not an auth failure" \
    || fail "probe timeout gave unexpected message: $(tail -3 "$WORK/out")"
fi
if probe_link drop; then fail "link succeeded when the probe connection dropped"; else
  grep -q "connection failed" "$WORK/out" && ! grep -q "requires authentication" "$WORK/out" \
    && pass "a probe connection failure reports a connection failure, not an auth failure" \
    || fail "probe connection failure gave unexpected message: $(tail -3 "$WORK/out")"
fi

# A recording `curl` on PATH shows the --max-time each probe really receives.
mkdir -p "$WORK/curlstub"
cat > "$WORK/curlstub/curl" <<SH
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$WORK/curl-args"
exec "$(command -v curl)" "\$@"
SH
chmod +x "$WORK/curlstub/curl"
env -u MO_REGISTRY_MAX_TIME PATH="$WORK/curlstub:$PATH" \
  MO_REGISTRY_BASE="http://127.0.0.1:$PORT" MO_REGISTRY_OWNER=owner MO_REGISTRY_TOKEN="" \
  bash "$LINK" link --project "$probeproj" --version 1.1.0-rc.9 >"$WORK/out" 2>&1 \
  || fail "link with the default probe timeout failed: $(tail -3 "$WORK/out")"
check "the reachability probe defaults to a 30s max-time" \
  'grep -q -- "--max-time 30 http://127.0.0.1:$PORT/\$" "$WORK/curl-args"'
check "the anonymous-read probe defaults to a 30s max-time" \
  'grep -q -- "--max-time 30 http://127.0.0.1:$PORT/api/packages/owner/npm/@metaobjectsdev%2Fcli\$" "$WORK/curl-args"'

[ "$fails" -eq 0 ] || { echo "$fails failure(s)" >&2; exit 1; }
echo "all prerelease-link tests passed"
