#!/usr/bin/env bash
# Test of the Rust lane's optional compile cache in scripts/ci-local.sh (rust_cache_start and
# rust_cache_stop): it must never turn a lane red by being absent or broken, and a crate that
# holds its checkout's path must never be shared between checkouts.
#
# The functions are read out of ci-local.sh itself, so this tests the shipped code. sccache is a
# stub, so nothing is compiled and the test does not need it installed.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
ROOT="$PWD"

fails=0
check() { # check "<expected>" "<got>" "<what>"
  if [ "$2" != "$1" ]; then
    echo "FAIL: $3 -> '$2' (expected '$1')" >&2; fails=$((fails+1))
  else
    echo "ok:   $3 -> '$2'"
  fi
}

defs="$(sed -n '/^have() {/p; /^rust_cache_start() {/,/^}/p; /^rust_cache_stop() {/,/^}/p' scripts/ci-local.sh)"
[ -n "$defs" ] || { echo "FAIL: rust_cache_start not found in scripts/ci-local.sh" >&2; exit 1; }
eval "$defs"

CI_TMP="$(mktemp -d "${TMPDIR:-/tmp}/mo-rust-cache.XXXXXX")"
trap 'rm -rf "${CI_TMP:?}"' EXIT
mkdir "$CI_TMP/bin"
cat > "$CI_TMP/bin/sccache" <<'STUB'
#!/bin/sh
case "$1" in
  --version) echo "sccache $STUB_VERSION" ;;
  --start-server) exit "$STUB_START" ;;
esac
STUB
chmod +x "$CI_TMP/bin/sccache"

# after <path> <version> <start exit code> <variable> — the variable's value once the cache started
after() {
  ( unset RUSTC_WRAPPER CARGO_INCREMENTAL SCCACHE_BASEDIRS SCCACHE_BASEDIRS_VERBATIM_ENV_DEPS
    export PATH="$1" STUB_VERSION="$2" STUB_START="$3"
    rust_cache_start >/dev/null || echo "exit $?"
    echo "${!4:-}" )
}
with="$CI_TMP/bin:$PATH"

check ""        "$(after "$CI_TMP" 0.23.0 0 RUSTC_WRAPPER)"     "not installed: a plain compile"
check ""        "$(after "$with" 0.23.0 1 RUSTC_WRAPPER)"       "the server does not start: a plain compile"
check sccache   "$(after "$with" 0.23.0 0 RUSTC_WRAPPER)"       "installed: rustc runs through it"
check 0         "$(after "$with" 0.23.0 0 CARGO_INCREMENTAL)"   "installed: incremental compiles are off"
check "$(pwd -P)" "$(after "$with" 0.23.0 0 SCCACHE_BASEDIRS)"  "this checkout's path is left out of the keys"
check ""        "$(after "$with" 0.19.0 0 SCCACHE_BASEDIRS)"    "a version without the verbatim list keeps whole paths"

# A build script that hands its crate an absolute path must be in the verbatim list.
listed=",$(after "$with" 0.23.0 0 SCCACHE_BASEDIRS_VERBATIM_ENV_DEPS),"
for v in CARGO_MANIFEST_DIR CARGO_BIN_EXE_cargo-meta METAOBJECTS_ENGINE_CRATE_DIRS; do
  case "$listed" in *",$v,"*) got=yes ;; *) got=no ;; esac
  check yes "$got" "$v is hashed with its path"
done
# ...and so must one added later. The source hash is the one that holds no path.
unlisted="$(sed -n 's/.*cargo:rustc-env=\([A-Z_]*\)=.*/\1/p' server/rust/*/build.rs | grep -v '^METAOBJECTS_ENGINE_SOURCE_HASH$' \
  | while read -r v; do case "$listed" in *",$v,"*) ;; *) echo "$v" ;; esac; done)"
check "" "$unlisted" "every build script variable is listed, or known to hold no path"

if [ "$fails" -gt 0 ]; then echo "$fails check(s) failed" >&2; exit 1; fi
echo "Rust compile cache: all checks passed"
