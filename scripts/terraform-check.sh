#!/usr/bin/env bash
# The `terraform` lane of scripts/ci-local.sh: the terraform-aws pack's committed output
# (packs/terraform-aws/typescript/test/golden/) handed to Terraform. For every stack it runs
# `terraform fmt -check`, `init` without the state store, `validate`, and `terraform test`, whose
# plans use a mocked AWS provider.
#
# No AWS account, no login, nothing applied: Terraform runs in a container that has no network. One
# container before it has network, to download the AWS provider and nothing else. No credential or
# variable of this machine is passed to either.
#
# It reads the committed files only, so nothing needs installing or building first, and a change to
# core cannot turn it red: the `packs` lane holds those files to the generator.
#
# MO_TERRAFORM_JOBS stacks are checked at a time (default 4). MO_TERRAFORM_PROVIDERS names a
# directory that already holds the unpacked provider, and skips the download.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GOLDEN="$ROOT/packs/terraform-aws/typescript/test/golden"
# The version packs/terraform-aws/typescript/src/constants.ts names, held to it by a test.
IMAGE="hashicorp/terraform:1.17.3@sha256:6d6999dfef9c3b8c2e2b34bd13cd8c5f856b17565933d505c62add4893891a0f"
JOBS="${MO_TERRAFORM_JOBS:-4}"

run_dir="$(mktemp -d "${DEV_SCRATCH:-${TMPDIR:-/tmp}}/mo-terraform.XXXXXX")" || exit 1
name="mo-terraform-$$-$RANDOM"
# shellcheck disable=SC2329 # the trap below calls it
clean_up() {
  trap '' INT TERM
  docker rm --force "$name" >/dev/null 2>&1
  rm -rf "${run_dir:?}"
}
trap clean_up EXIT
trap 'exit 130' INT TERM

# in_terraform <docker option>... -- <shell script>: runs it as this user, in /run-dir.
in_terraform() {
  local options=()
  while [ "$1" != "--" ]; do options+=("$1"); shift; done
  shift
  # In the background, so an interrupt reaches this script's trap at once.
  docker run --rm --name "$name" --user "$(id -u):$(id -g)" --env HOME=/tmp --env CHECKPOINT_DISABLE=1 \
    --volume "$run_dir:/run-dir" --workdir /run-dir --entrypoint sh "${options[@]}" "$IMAGE" -c "$1" &
  wait $!
}

mkdir "$run_dir/fetch" "$run_dir/logs"
cp -R "$GOLDEN" "$run_dir/golden"
stacks="$(cd "$run_dir" && find golden -name versions.tf | sort | sed 's|/versions.tf$||')"
[ -n "$stacks" ] || { echo "terraform check: no stack under $GOLDEN" >&2; exit 1; }
printf '%s\n' "$stacks" > "$run_dir/stacks"

if [ -n "${MO_TERRAFORM_PROVIDERS:-}" ]; then
  providers="$MO_TERRAFORM_PROVIDERS"
else
  cp "$run_dir/$(head -n 1 "$run_dir/stacks")/versions.tf" "$run_dir/fetch/"
  in_terraform -- 'cd fetch && terraform init -backend=false -input=false -no-color' > "$run_dir/logs/fetch" 2>&1 || {
    cat "$run_dir/logs/fetch"
    echo "terraform check: could not download the AWS provider" >&2
    exit 1
  }
  providers="$run_dir/fetch/.terraform/providers"
fi

cat > "$run_dir/terraformrc" <<'RC'
provider_installation {
  filesystem_mirror {
    path = "/providers"
  }
}
RC
# One stack, its output kept in a log that is shown when it fails.
cat > "$run_dir/check.sh" <<'CHECK'
log="/run-dir/logs/$(echo "$1" | tr / _)"
cd "/run-dir/$1" || exit 1
if { terraform init -backend=false -input=false -no-color && terraform validate -no-color && terraform test -no-color; } > "$log" 2>&1; then
  echo "ok    $1: $(tail -n 1 "$log")"
else
  echo "FAIL  $1"
  cat "$log"
  exit 1
fi
CHECK
in_terraform --network none --env TF_CLI_CONFIG_FILE=/run-dir/terraformrc --volume "$providers:/providers:ro" -- "
  terraform version | head -n 1
  rc=0
  terraform fmt -check -diff -recursive golden || { echo 'FAIL  terraform fmt'; rc=1; }
  xargs -P $JOBS -n 1 sh check.sh < stacks || rc=1
  exit \$rc"
