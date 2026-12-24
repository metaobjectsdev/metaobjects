#!/usr/bin/env bash
#
# The hosted run of identity-scan.sh (.github/workflows/hygiene.yml): refuses a pull request with a
# commit whose author or committer matches the private word list. The list comes from the repository
# secret PRIVATE_DENYLIST, passed as an environment variable of that name.
#
# The list goes to a temporary file that is deleted on exit, and reaches ONLY identity-scan.sh,
# which reports commit SHAs. It must never reach leak-scan.sh: that scan prints the lines it
# matched, and this log is public.
#
# GitHub gives no secrets to a pull request from a fork, so there the scan cannot run. It says so
# and passes.
#
# Usage: .githooks/hosted-identity-scan.sh <rev-list args...>      # e.g. origin/main..<head sha>
#
# Exit 0 clean or no list, 1 matched or the list is unusable.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ -z "${PRIVATE_DENYLIST:-}" ]; then
  echo "identity scan: NOT RUN, the private word list was not available (a fork, or no PRIVATE_DENYLIST secret)"
  exit 0
fi

list="$(mktemp)"
trap 'rm -f "${list:?}"' EXIT
printf '%s\n' "$PRIVATE_DENYLIST" | tr -d '\r' > "$list"
unset PRIVATE_DENYLIST

# identity-scan.sh reads a list with no entries, or one grep cannot parse, as "nothing matched".
# Here that would be a green check that checked nothing. grep's own message could quote an entry.
patterns="$(grep -vE '^[[:space:]]*(#|$)' "$list" | paste -sd'|' - || true)"
rc=0
grep -qE "$patterns" /dev/null 2>/dev/null || rc=$?
if [ -z "$patterns" ] || [ "$rc" -gt 1 ]; then
  echo "identity scan: the PRIVATE_DENYLIST secret has no usable entries (one extended regular expression per line)" >&2
  exit 1
fi

GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=hooks.denyListPath GIT_CONFIG_VALUE_0="$list" \
  "$HERE/identity-scan.sh" range "$@"
echo "identity scan: clean"
