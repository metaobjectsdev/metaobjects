#!/usr/bin/env bash
# `cargo publish --dry-run --workspace` that always verifies each crate against the sibling
# crates it has just packaged, whatever an earlier run left in the target directory or in
# CARGO_HOME. Nothing is uploaded. The `rust` lane (scripts/ci-local.sh) and the release
# pack-verify (scripts/release.mjs) both run it.
#
# Three kinds of stale state can make a dependency compile from old source. All happen when
# the version stays the same while the source changes, which is every merge between releases:
#
#   1. Unpacked source. The dry run publishes each crate to a temporary overlay registry
#      (<target>/package/tmp-registry) and unpacks the ones a later crate depends on into
#      $CARGO_HOME/registry/src/-<hash>/<name>-<version>/. cargo never unpacks again once
#      that directory is complete. CARGO_HOME is shared by every checkout on the machine, so
#      deleting stale copies there can take a folder a parallel run is compiling from. The dry
#      run therefore gets a CARGO_HOME of its own, inside its target directory and rebuilt
#      every time: our crates are unpacked there, fresh, and nothing in the shared
#      registry/src is ever removed. Everything else in it is a link to the shared home, so
#      the index, the downloaded crates, the unpacked third-party sources, the settings and
#      cargo's own lock files are the shared ones and nothing is downloaded again.
#   2. Compiled artifacts. cargo treats a registry crate as immutable for its version, so the
#      fingerprint of `metaobjects v1.3.1` from the overlay registry does not look at its
#      source files: a build of it left by an earlier run is reported `Fresh` and linked into
#      the next crate's verify build. A hosted runner restores server/rust/target from its
#      cache, so a build made before a new module landed in `metaobjects` broke
#      `metaobjects-codegen`'s verify with E0432 on some runners and not others. The dry run
#      therefore uses its own target directory and removes this workspace's crates from it
#      first; third-party crates stay built.
#   3. The overlay registry itself. cargo rewrites <target>/package/tmp-registry/<name>.crate
#      without truncating it, so a tarball shorter than the one an earlier run left there
#      keeps that run's trailing bytes. Its checksum then no longer matches the overlay index,
#      the overlay download fails, and cargo falls back to crates.io's PUBLISHED copy of the
#      same version without saying so. `metaobjects-cli`'s verify then compiled against the
#      released `metaobjects-codegen` and failed with E0609 on a field added since. The dry
#      run therefore removes <target>/package before it starts.
#
# With that directory fresh, crates.io's copy of the same version is not involved: the
# overlay registry takes precedence for a version it holds ("Unpacking ... (registry
# .../tmp-registry)").
#
# Usage: scripts/rust-publish-dry-run.sh [workspace-dir]   (default server/rust)
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
ws="$(cd "${1:-$root/server/rust}" && pwd)"
cd "$ws"
target="$ws/target/publish-verify"

# The private CARGO_HOME (1. above). `rm -rf` removes the links, never what they point at.
mkdir -p "${CARGO_HOME:-$HOME/.cargo}"
shared="$(cd "${CARGO_HOME:-$HOME/.cargo}" && pwd -P)"
home="$target/cargo-home"
mkdir -p "$shared/registry/index" "$shared/registry/cache" "$shared/registry/src"
# cargo's lock files must exist to be linked: both homes have to lock the same file.
touch -a "$shared/.package-cache" "$shared/.package-cache-mutate"
rm -rf "$home"
mkdir -p "$home/registry/src"
# The trailing slash makes find enter a directory that is itself a link.
link_all() { # link_all <from-dir> <to-dir> <name to leave out>
  local entry
  while IFS= read -r -d '' entry; do
    ln -s "$entry" "$2/"
  done < <(find "$1/" -mindepth 1 -maxdepth 1 ! -name "$3" -print0)
}
link_all "$shared" "$home" registry
link_all "$shared/registry" "$home/registry" src
# Overlay registries are the unnamed `-<hash>` directories; crates.io's and others are named.
link_all "$shared/registry/src" "$home/registry/src" '-*'

members=$(cargo metadata --no-deps --format-version 1 --locked | python3 -c '
import json, sys
print(" ".join("-p " + p["name"] for p in json.load(sys.stdin)["packages"]))
')
# shellcheck disable=SC2086 # one word per `-p <name>`
cargo clean -q --locked --target-dir "$target" $members
rm -rf "$target/package"

CARGO_HOME="$home" cargo publish --dry-run --workspace --locked --allow-dirty --target-dir "$target"
