#!/usr/bin/env bash
# Refresh each package's committed copy of the shipped agent files from the repo-root tree
# (agent-context-shipped/, built by TypeScript). The Python wheel and the Rust crate carry a
# copy, because a published sdist or crate holds only files inside its own directory, so
# `metaobjects agent-docs` and `cargo meta agent-docs` need no Node. (C# and the Maven plugin
# embed the repo-root tree at build time and keep no copy.) Run after rebuilding the tree; the
# `gates` lane and each port's test fail when a copy is stale.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
src="$root/agent-context-shipped"
# Keep this list in step with gate_agent_context_copy_drift in scripts/ci-local.sh.
dests=(
  "$root/server/python/src/metaobjects/agent_context/shipped"
  "$root/server/rust/metaobjects-cli/agent-context-shipped"
)
for dst in "${dests[@]}"; do
  mkdir -p "$dst"
  # --delete drops stored files a rebuild renamed away; the README stays at the root only.
  rsync -a --delete --exclude README.md "$src/" "$dst/"
  echo "synced: agent-context-shipped/ -> ${dst#"$root"/}"
done
