#!/usr/bin/env bash
#
# Registers publish-npm.yml as the trusted publisher of every @metaobjectsdev/* package that a
# release publishes, so GitHub can publish them with no stored npm token. Publishes nothing.
#
#   scripts/npm-register-trusted-publisher.sh --dry-run   # show what would be registered
#   scripts/npm-register-trusted-publisher.sh             # register; asks for an npm login and 2FA
#
# RUN IT RIGHT BEFORE A RELEASE: npm deletes a new registration that has not published
# successfully within 2 days. After the first publish it stays.
#
# At the first 2FA prompt, choose "skip two-factor authentication for the next 5 minutes", or npm
# asks again for each package. The login goes to a temporary file, never your ~/.npmrc: npm does
# not accept a bypass-2FA token here, and that file may hold one.
set -euo pipefail

ROOT="$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)"
DRY=()
case "${1:-}" in
  "") ;;
  --dry-run) DRY=(--dry-run) ;;
  *) echo "usage: npm-register-trusted-publisher.sh [--dry-run]" >&2; exit 2 ;;
esac

npm trust --help >/dev/null 2>&1 || { echo "npm $(npm --version) has no 'npm trust'; install npm 11.15.0 or later" >&2; exit 1; }

DIRS="$(node "$ROOT/scripts/publish-set.mjs")"

npmrc="$(mktemp)"
export NPM_CONFIG_USERCONFIG="$npmrc"
cleanup() {
  [ "${#DRY[@]}" -gt 0 ] || npm logout >/dev/null 2>&1 || true
  rm -f "${npmrc:?}"
}
trap cleanup EXIT
[ "${#DRY[@]}" -gt 0 ] || npm login

# The loop reads package directories on fd 3, so npm keeps the terminal for its 2FA prompt.
failed=()
while read -r dir <&3; do
  name="$(node -p "require('$ROOT/$dir/package.json').name")"
  echo "── $name"
  npm trust github "$name" --file publish-npm.yml --repo metaobjectsdev/metaobjects \
    --allow-publish --yes ${DRY[@]+"${DRY[@]}"} || failed+=("$name")
  [ "${#DRY[@]}" -gt 0 ] || sleep 2   # npm asks for a pause between calls
done 3<<< "$DIRS"

if [ "${#failed[@]}" -gt 0 ]; then
  echo "" >&2
  echo "NOT registered: ${failed[*]}" >&2
  echo "A package takes one configuration. See an existing one with 'npm trust list <package>'" >&2
  echo "and remove it with 'npm trust revoke <package> --id <id>', then run this again." >&2
  exit 1
fi
echo ""
[ "${#DRY[@]}" -gt 0 ] && echo "dry run: nothing was registered" || echo "registered. Publish within 2 days, or npm removes these registrations."
