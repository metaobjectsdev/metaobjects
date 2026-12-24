#!/usr/bin/env bash
# Test of scripts/rust-publish-dry-run.sh: two checkouts may run it at the same time, and a
# rerun in one checkout never verifies against source an earlier run unpacked.
#
# cargo is a stand-in that keeps the two behaviours that matter: it unpacks a crate into
# $CARGO_HOME/registry/src/-<hash>/ only when no complete copy is there, and then compiles from
# that folder for a while. Its <hash> is the same for every checkout, which is harsher than
# cargo's own. Needs no Rust toolchain; everything is under $DEV_SCRATCH, removed at the end.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

fails=0
check() { # check "<expected>" "<got>" "<what>"
  if [ "$2" != "$1" ]; then
    echo "FAIL: $3 -> '$2' (expected '$1')" >&2; fails=$((fails+1))
  else
    echo "ok:   $3 -> '$2'"
  fi
}

tmp="$(mktemp -d "${DEV_SCRATCH:-${TMPDIR:-/tmp}}/mo-rust-dry-run.XXXXXX")" || exit 1
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin" "$tmp/meet"
cat > "$tmp/bin/cargo" <<'STUB'
#!/usr/bin/env bash
set -eu
case "$1" in
  metadata) echo '{"packages":[{"name":"demo","version":"1.0.0"}]}' ;;
  clean) ;;
  publish)
    [ -e "$CARGO_HOME/registry/cache/index.crates.io-1/dep.crate" ] || { echo "would download dep"; exit 1; }
    [ -e "$CARGO_HOME/registry/src/index.crates.io-1/dep-1.0.0/lib.rs" ] || { echo "would unpack dep"; exit 1; }
    [ -e "$CARGO_HOME/config.toml" ] || { echo "lost the settings"; exit 1; }
    [ "$CARGO_HOME/.package-cache" -ef "$SHARED_HOME/.package-cache" ] || { echo "locks another file"; exit 1; }
    copy="$CARGO_HOME/registry/src/-feed/demo-1.0.0"
    if [ ! -e "$copy/.cargo-ok" ]; then mkdir -p "$copy"; cp lib.rs "$copy/"; touch "$copy/.cargo-ok"; fi
    if [ -n "${MEET:-}" ]; then # hold the folder open until the other run has unpacked too
      touch "$MEET/$(cat lib.rs)"
      for _ in $(seq 200); do [ "$(ls "$MEET" | wc -l)" -ge 2 ] && break; sleep 0.05; done
      [ "$(ls "$MEET" | wc -l)" -ge 2 ] || { echo "the other run never arrived"; exit 1; }
    fi
    cmp -s lib.rs "$copy/lib.rs" || { echo "compiled '$(cat "$copy/lib.rs" 2>&1)'"; exit 1; } ;;
esac
STUB
chmod +x "$tmp/bin/cargo"

# The shared home is reached through a link, as when ~/.cargo lives on another drive.
mkdir "$tmp/drive"; ln -s "$tmp/drive" "$tmp/shared"
export SHARED_HOME="$tmp/shared"
reg="$SHARED_HOME/registry"
mkdir -p "$reg/cache/index.crates.io-1" "$reg/src/index.crates.io-1/dep-1.0.0" "$reg/src/-feed/demo-1.0.0"
touch "$reg/cache/index.crates.io-1/dep.crate" "$reg/src/index.crates.io-1/dep-1.0.0/lib.rs" "$SHARED_HOME/config.toml"
# A complete copy some other run is using: older source, same version.
echo other > "$reg/src/-feed/demo-1.0.0/lib.rs"; touch "$reg/src/-feed/demo-1.0.0/.cargo-ok"

for c in one two; do mkdir -p "$tmp/$c"; echo "$c" > "$tmp/$c/lib.rs"; done
dry_run() { # dry_run <checkout> — prints pass, or what went wrong
  local out
  if out="$(CARGO_HOME="$SHARED_HOME" PATH="$tmp/bin:$PATH" scripts/rust-publish-dry-run.sh "$tmp/$1" 2>&1)"; then echo pass; else echo "$out"; fi
}

MEET="$tmp/meet" dry_run one > "$tmp/one.out" & first=$!
MEET="$tmp/meet" dry_run two > "$tmp/two.out" & second=$!
wait "$first" "$second"
check pass "$(cat "$tmp/one.out")" "two checkouts at once: the first compiles its own source"
check pass "$(cat "$tmp/two.out")" "two checkouts at once: the second compiles its own source"

echo newer > "$tmp/one/lib.rs"
check pass "$(dry_run one)" "a rerun after a source change at the same version compiles the new source"
check other "$(cat "$reg/src/-feed/demo-1.0.0/lib.rs" 2>&1)" "a copy in the shared home is left alone"
check yes "$([ -e "$reg/src/index.crates.io-1/dep-1.0.0/lib.rs" ] && [ -e "$reg/cache/index.crates.io-1/dep.crate" ] && echo yes)" \
  "rebuilding the private home leaves the shared sources and downloads in place"

if [ "$fails" -gt 0 ]; then echo "$fails check(s) failed" >&2; exit 1; fi
echo "rust publish dry run: all checks passed"
