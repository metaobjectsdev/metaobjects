#!/usr/bin/env bash
#
# Registers a publish workflow as the trusted publisher of the @metaobjectsdev/* packages it
# publishes, so GitHub can publish them with no stored npm token. Publishes nothing.
#
#   scripts/npm-register-trusted-publisher.sh [--dry-run]           # core's lockstep set, publish-npm.yml
#   scripts/npm-register-trusted-publisher.sh --packs [--dry-run]   # the independent packs, publish-packs.yml
#
# It asks for an npm login and 2FA. --dry-run shows what would be registered, and needs neither.
#
# RUN IT RIGHT BEFORE A RELEASE: npm deletes a new registration that has not published
# successfully within 2 days. After the first publish it stays.
#
# npm registers a publisher only for a name that exists. A name it does not have is created by
# staging an empty 0.0.1 of it (`npm stage publish`), which nobody can install: a staged version
# goes live only when the owner approves it. Never approve that one.
#
# At the first 2FA prompt, choose "skip two-factor authentication for the next 5 minutes", or npm
# asks again for each package. The login goes to a temporary file, never your ~/.npmrc: npm does
# not accept a bypass-2FA token here, and that file may hold one.
set -euo pipefail

ROOT="$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)"
REGISTRY=https://registry.npmjs.org
DRY=()
PACKS=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=(--dry-run) ;;
    --packs) PACKS=1 ;;
    *) echo "usage: npm-register-trusted-publisher.sh [--packs] [--dry-run]" >&2; exit 2 ;;
  esac
done

npm trust --help >/dev/null 2>&1 || { echo "npm $(npm --version) has no 'npm trust'; install npm 11.15.0 or later" >&2; exit 1; }

if [ "$PACKS" = 1 ]; then
  WORKFLOW=publish-packs.yml
  NAMES="$(node "$ROOT/scripts/pack-release.mjs" names)"
else
  WORKFLOW=publish-npm.yml
  NAMES="$(node "$ROOT/scripts/publish-set.mjs" | while read -r dir; do node -p "require('$ROOT/$dir/package.json').name"; done)"
fi

work="$(mktemp -d)"
export NPM_CONFIG_USERCONFIG="$work/npmrc"
cleanup() {
  [ "${#DRY[@]}" -gt 0 ] || npm logout >/dev/null 2>&1 || true
  rm -rf "${work:?}"
}
trap cleanup EXIT
[ "${#DRY[@]}" -gt 0 ] || npm login

# 0 when npm has the name, 1 when it does not. Any other answer stops the script: guessing "new"
# would stage a setup version of a package that is live.
on_npm() {
  local code
  code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "$REGISTRY/${1/\//%2f}")" || code="no answer"
  case "$code" in
    200) return 0 ;;
    404) return 1 ;;
    *) echo "npm answered $code for $1; run this again later" >&2; exit 1 ;;
  esac
}

create_name() { # create_name <package>
  local name="$1" dir="$work/setup"
  if [ "${#DRY[@]}" -gt 0 ]; then echo "new on npm: would stage an empty $name@0.0.1 to create the name"; return 0; fi
  rm -rf "${dir:?}"
  mkdir -p "$dir"
  printf '{ "name": "%s", "version": "0.0.1", "license": "Apache-2.0", "description": "Creates the name. Install a later version." }\n' "$name" > "$dir/package.json"
  npm stage publish "$dir" --access public --tag setup || return 1
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
    on_npm "$name" && return 0
    sleep 5
  done
  echo "npm took the staged $name but does not show the name after a minute" >&2
  return 1
}

# The loop reads package names on fd 3, so npm keeps the terminal for its 2FA prompt.
failed=()
while read -r name <&3; do
  echo "── $name"
  if ! on_npm "$name"; then
    create_name "$name" || { failed+=("$name"); continue; }
  fi
  npm trust github "$name" --file "$WORKFLOW" --repo metaobjectsdev/metaobjects \
    --allow-publish --yes ${DRY[@]+"${DRY[@]}"} || failed+=("$name")
  [ "${#DRY[@]}" -gt 0 ] || sleep 2   # npm asks for a pause between calls
done 3<<< "$NAMES"

if [ "${#failed[@]}" -gt 0 ]; then
  echo "" >&2
  echo "NOT registered: ${failed[*]}" >&2
  echo "A package takes one configuration. See an existing one with 'npm trust list <package>'" >&2
  echo "and remove it with 'npm trust revoke <package> --id <id>', then run this again." >&2
  exit 1
fi
echo ""
[ "${#DRY[@]}" -gt 0 ] && echo "dry run: nothing was registered" || echo "registered. Publish within 2 days, or npm removes these registrations."
