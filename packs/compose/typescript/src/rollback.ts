// How a project goes back a version. rollback.sh holds all of it: deploy.sh calls it to keep each release
// that passed its health checks, and to start the last of those again when a new one does not.
//
// A kept release is an empty volume on the Docker host, as the pause is, so it is the same from any
// checkout. Its labels hold the release as text: the exact images, the release variables, what is checked,
// and the Compose file as it was, with no variable filled in. A password is never in it. Another label
// holds what Docker showed it running as: each service's Compose config hash.
import { KEPT_RELEASES, ROLLBACK_NOTE, ROLLBACK_SECTION } from "@metaobjectsdev/pack-delivery";
import { CHECKOUT_VARIABLES } from "./constants.js";
import { DOCKER_HOST_SH, healthySh } from "./health.js";
import { PAUSE_SH } from "./pause.js";

/** The labels of a kept release: whose it is, which it is (for a person), and the release itself. */
export const RELEASE_OF_LABEL = "dev.metaobjects.release-of";
export const RELEASE_LABEL = "dev.metaobjects.release";
export const KEPT_LABEL = "dev.metaobjects.kept";
export const RUNS_LABEL = "dev.metaobjects.runs";
/** A second empty volume beside a kept release: rollback.sh does not choose it by itself. */
export const LEFT_LABEL = "dev.metaobjects.left-of";

/** deploy.sh's part: from the first change to the apps on, a failure goes back. */
export const GO_BACK_SH: readonly string[] = `# A variable that is not set stops here, before anything changes.
docker compose config --quiet
# From here the apps change. When this release does not start or is not healthy, the last good one is started again.
go_back() {
  local code=$?
  trap - EXIT
  bash rollback.sh --after-failure || true
  exit "$code"
}
trap go_back EXIT
trap 'trap - EXIT; exit 130' INT`.split("\n");

/** `checked` is each service this deployment waits for or checks: one that a pause holds was not. */
export const keepSh = (checked: readonly string[]): string[] => `trap - EXIT INT
# This release is good, unless a pause held something back from its check: the next one that fails goes back to it.
unchecked=""
${checked.map((s) => `! is_held ${s} || unchecked="$unchecked "${s}\n`).join("")}bash rollback.sh --keep "\${unchecked# }"`.split("\n");

export interface RollbackFacts {
  /** The project's name, when nothing else sets it. */
  readonly name: string;
  /** The app services that keep running. */
  readonly services: readonly string[];
  /** The health checks, as deploy.sh hands them to `healthy`. */
  readonly checks: readonly string[];
  /** The app services `docker compose up --wait` waits for, because nothing here checks them. */
  readonly waits: readonly string[];
  /** Each app's image: the variable that holds it, or the image the settings name. */
  readonly images: readonly { readonly service: string; readonly variable?: string; readonly image: string }[];
  readonly pausable: readonly string[];
  /** The services with a restart rule that control.sh stop turns off. */
  readonly restarts: readonly string[];
  /** How long a process with no check has to stay up. */
  readonly steady: number;
}

const ARGS = "[<version, commit or image> | --list]";

const BODY = String.raw`
usage() { echo "usage: bash rollback.sh ${ARGS}" >&2; exit 2; }
mode=hand
case "~{1:-}" in
  --list | --after-failure) mode="~{1#--}"; shift; [ $# -eq 0 ] || usage ;;
  --keep) mode=keep; shift ;; # deploy.sh gives what a pause held, so that nothing checked it
  -*) usage ;;
esac
[ $# -le 1 ] || usage
wanted="~{1:-}"
file="" release="" others="" unchecked="" touched="" leaving=""

# The kept releases, the newest first. Each is an empty volume on the Docker host whose labels hold the release.
kept_releases() { docker volume ls --quiet --filter "label=${RELEASE_OF_LABEL}=$name" | sort -r; }
# Reads one into "release": lines of facts, then the Compose file it ran with.
read_release() { release="$(docker volume inspect --format '{{index .Labels "${KEPT_LABEL}"}}' "$1" | base64 -d | gzip -dc)"; }
facts() { sed -n -e '/^---$/q' -e "s/^$1 //p" <<<"$release"; } # <kind of line>
title() {
  local commit images
  commit="$(facts commit)" images="$(facts image | tr '\n' ',' | sed -e 's/,$//' -e 's/,/, /g')"
  echo "$(facts version) (commit ~{commit:0:12}~{images:+, $images})"
}
# The name an image goes by here: a tag it has, or its own.
image_name() {
  local tag
  tag="$(docker image inspect --format '{{range .RepoTags}}{{println .}}{{end}}' "$1" 2>/dev/null | sed -n 1p)" || true
  echo "~{tag:-$1}"
}

# What runs, as Docker says it: each app's containers, by service and Compose config hash.
runs_now() {
  docker ps --all --filter "label=com.docker.compose.project=$name" --filter label=com.docker.compose.oneoff=False --filter label=dev.metaobjects.app \
    --format '{{.Label "com.docker.compose.service"}}={{.Label "com.docker.compose.config-hash"}}' | sort -u | tr '\n' ' '
}
runs_of() { docker volume inspect --format '{{index .Labels "${RUNS_LABEL}"}}' "$1"; } # <kept release>
# A release rollback.sh does not choose by itself: one a rollback left, or one that was started and was not healthy.
is_left() { grep -Fxq -- "$1-left" <<<"$left_before"; }
leave() { docker volume create --label "${LEFT_LABEL}=$name" "$1-left" >/dev/null; }
unleave() { ! is_left "$1" || docker volume rm "$1-left" >/dev/null; }
not_checked() { echo "a pause holds $unchecked, so it was not checked"; }
not_good="It is not kept as good, so nothing goes back to it by itself: after bash control.sh resume, deploy it once more."
# Keeps "release" under this name, with what runs now.
record() { # <volume>
  docker volume create --label "${RELEASE_OF_LABEL}=$name" --label "${RELEASE_LABEL}=$(title)" \
    --label "${RUNS_LABEL}=$now" --label "${KEPT_LABEL}=$(gzip -nc <<<"$release" | base64 | tr -d '\n')" "$1" >/dev/null
}`;

const START = String.raw`
compose() { docker compose --project-directory . --file "$file" "$@"; }

# Starts the release in "release" and waits until it is healthy. What a pause holds gets its container and stays stopped.
# What can be known to be missing is asked for first: until "touched" is set, no container and no mark has changed.
start_release() {
  local line id service services all=() going=() left=() waited=()
  while IFS= read -r line; do export "~{line?}"; done < <(facts set)
  file="$(mktemp)" || return 1
  sed '1,/^---$/d' <<<"$release" >"$file"
  services="$(facts service)"
  while read -r service; do all+=("$service"); done <<<"$services"
  compose config --quiet || return 1
  # An image may be on the Docker host only, so just what is missing there is fetched.
  compose pull --quiet --policy missing "~{all[@]}" || return 1
  # A service only the other release has would go on running beside this one.
  others="$(docker ps --all --filter "label=com.docker.compose.project=$name" --filter label=com.docker.compose.oneoff=False --filter label=dev.metaobjects.app \
    --format '{{.ID}} {{.Label "com.docker.compose.service"}}')" || return 1
  # Marked before the first change, so that a start that is cut off leaves no release good that did not pass.
  touched=1
  for id in $leaving "$chosen"; do leave "$id" || return 1; done
  while read -r id service; do
    [ -n "$id" ] || continue
    ! grep -Fxq -- "$service" <<<"$services" || continue
    { docker stop "$id" && docker rm "$id"; } >/dev/null || return 1
    echo "$name: removed $service, which this release does not have"
  done <<<"$others"
  while read -r service; do
    if is_held "$service"; then left+=("$service"); else going+=("$service"); fi
  done <<<"$services"
  if [ "~{#left[@]}" -gt 0 ]; then
    compose up --no-start --no-deps "~{left[@]}" || return 1
    # shellcheck disable=SC2046 # container ids are split into words on purpose
    forget_restarts $(compose ps --all --quiet "~{left[@]}") || return 1
    compose stop "~{left[@]}" || return 1
    echo "$name: paused $(since "$paused"): ~{left[*]} left stopped. To continue: bash control.sh resume"
  fi
  [ "~{#going[@]}" -eq 0 ] || compose up -d --no-deps "~{going[@]}" || return 1
  # control.sh stop turns these restart rules off, and Compose does not put one back on a container it keeps.
  while read -r service; do
    [ -n "$service" ] || continue
    ! is_held "$service" || continue
    for id in $(compose ps --all --quiet "$service"); do docker update --restart on-failure "$id" >/dev/null || return 1; done
  done < <(facts restart)
  while read -r service; do
    [ -n "$service" ] || continue
    if is_held "$service"; then unchecked="$unchecked $service"; else waited+=("$service"); fi
  done < <(facts wait)
  [ "~{#waited[@]}" -eq 0 ] || compose up -d --no-deps --wait "~{waited[@]}" || return 1
  while read -r service line; do
    [ -n "$service" ] || continue
    if is_held "$service"; then unchecked="$unchecked $service"; continue; fi
    # shellcheck disable=SC2086 # the copies, the seconds, the port and the path are words
    healthy "$service" $line || return 1
  done < <(facts check)
  unchecked="~{unchecked# }"
}
# Asks for what a health page needs, when the release has one.
ready_to_ask() {
  facts check | grep -Eq '^[^ ]+ [0-9]+ [0-9]+ [0-9]' || return 0
~{DOCKER_HOST}
}
trap '[ -z "$file" ] || rm -f "$file"' EXIT

kept="$(kept_releases)"
newest="~{kept%%$'\n'*}"
left_before="$(docker volume ls --quiet --filter "label=${LEFT_LABEL}=$name")"
now="$(runs_now)"
case "$mode" in
  list)
    [ -n "$kept" ] || { echo "$name: no release is kept yet: deploy.sh keeps each one that passes its health checks"; exit 0; }
    while read -r volume; do
      read_release "$volume"
      echo "$(title), kept ~{volume##*-release-}$([ "$(runs_of "$volume")" != "$now" ] || echo ", running")"
    done <<<"$kept"
    exit 0
    ;;
  keep)
    this="$(this_release)" unchecked="$wanted"
    if [ -n "$unchecked" ]; then
      # Nothing failed and not everything was checked: a release that is good stays good, and no other becomes it.
      was_good=""
      while read -r volume; do
        [ -n "$volume" ] || continue
        read_release "$volume"
        [ "$this" = "$release" ] || continue
        is_left "$volume" || was_good=1
        break
      done <<<"$kept"
      if [ -z "$was_good" ]; then
        release="$this"
        echo "$name: release $(title) is running, but $(not_checked). $not_good"
        exit 0
      fi
    fi
    volume="$name-release-$(date -u +%Y-%m-%dT%H.%M.%SZ)" release=""
    [ -z "$newest" ] || read_release "$newest"
    if [ "$this" = "$release" ]; then
      unleave "$newest"
      [ "$(runs_of "$newest")" != "$now" ] || exit 0
      docker volume rm "$newest" >/dev/null
      volume="$newest"
    fi
    release="$this"
    record "$volume"
    kept_releases | sed '1,~{KEPT}d' | while read -r volume; do unleave "$volume" && docker volume rm "$volume" >/dev/null; done
    exit 0
    ;;
  after-failure)
    release="$(this_release)"
    this="$release" failed="$(title)"
    chosen="" same=""
    while read -r volume; do
      [ -n "$volume" ] || continue
      read_release "$volume"
      if [ -z "$chosen" ] && ! is_left "$volume"; then
        chosen="$volume"
        [ "$release" != "$this" ] || same=1
      fi
      [ "$release" != "$this" ] || leave "$volume"
    done <<<"$kept"
    if [ -z "$chosen" ]; then
      echo "$name: release $failed failed. No earlier release is kept as good, so there is nothing to go back to. What was started stays." >&2
      exit 1
    fi
    if [ -n "$same" ]; then
      echo "$name: release $failed failed. It was already the last good release, so there is nothing to go back to: deploy another one. What was started stays." >&2
      exit 1
    fi
    read_release "$chosen"
    echo "$name: release $failed failed: rolling back to $(title). ${ROLLBACK_NOTE}" >&2
    ;;
  hand)
    chosen=""
    while read -r volume; do
      [ -n "$volume" ] || continue
      read_release "$volume"
      if [ -z "$wanted" ]; then
        if ! is_left "$volume" && [ "$(runs_of "$volume")" != "$now" ]; then chosen="$volume"; fi
      elif [ "$wanted" = "$(facts version)" ] || facts image | awk -v image="$wanted" '$2 == image { found = 1 } END { exit !found }'; then
        chosen="$volume"
      elif [ "~{#wanted}" -ge 7 ] && [[ "$(facts commit)" == "$wanted"* ]]; then
        chosen="$volume"
      fi
      [ -z "$chosen" ] || break
    done <<<"$kept"
    if [ -z "$chosen" ]; then
      echo "$name: ~{wanted:+$wanted is not kept here. }No ~{wanted:+such }release to go back to is kept, so nothing was changed. The kept ones: bash rollback.sh --list. For an older one, deploy its image again." >&2
      exit 1
    fi
    # What this goes away from is not chosen by itself again: the newer releases, and the one that runs. start_release marks them.
    newer=1
    while read -r volume; do
      if [ "$volume" = "$chosen" ]; then
        newer=""
      elif [ -n "$newer" ] || [ "$(runs_of "$volume")" = "$now" ]; then
        leaving="$leaving $volume"
      fi
    done <<<"$kept"
    read_release "$chosen"
    echo "$name: going back to $(title). ${ROLLBACK_NOTE}"
    ;;
esac

goal="$(title)"
older="If a migration changed a table so that $goal cannot use it, README.md says what to do: ${ROLLBACK_SECTION}."
ready_to_ask
read_pause
if ! start_release; then
  if [ -z "$touched" ] && [ "$mode" = after-failure ]; then
    echo "$name: THE ROLLBACK STOPPED before it started anything: release $goal cannot be started, for the reason above. Release $failed failed, and what was started of it stays." >&2
  elif [ -z "$touched" ]; then
    echo "$name: THE ROLLBACK STOPPED before it started anything: release $goal cannot be started, for the reason above. It changed no container and no mark, so nothing was changed by it: try again when that is put right." >&2
  elif [ "$mode" = after-failure ]; then
    echo "$name: THE ROLLBACK FAILED TOO: release $goal was started again and is not healthy. $older" >&2
  else
    echo "$name: THE ROLLBACK FAILED: release $goal was started and is not healthy. $older The other releases are still kept: bash rollback.sh --list" >&2
  fi
  exit 1
fi
if [ -z "$unchecked" ]; then
  passed="and passed its health checks."
else
  passed="but $(not_checked)."
fi
# Not checked, it is as good as it was before.
if [ -n "$unchecked" ] && is_left "$chosen"; then
  passed="$passed $not_good"
else
  docker volume rm "$chosen-left" >/dev/null
fi
now="$(runs_now)"
docker volume rm "$chosen" >/dev/null
record "$chosen"
if [ "$mode" = after-failure ]; then
  echo "$name: rolled back: release $goal is running again $passed Release $failed failed. $older" >&2
else
  echo "$name: rolled back: release $goal is running $passed $older"
fi`;

const bash = (s: string): string => s.replaceAll("~{", "${");

/** The script's text after its header, or what a project with no running app gets: no script. */
export function rollbackBody(f: RollbackFacts, shellWord: (s: string) => string): string[] {
  const each = (kind: string, lines: readonly string[]): string[] => lines.map((l) => `  echo ${shellWord(`${kind} ${l}`)}`);
  return [
    "set -euo pipefail",
    'cd "$(dirname "$0")"',
    "",
    `name="\${COMPOSE_PROJECT_NAME:-${f.name}}"`,
    ...bash(BODY).slice(1).split("\n"),
    "",
    "# This release, as deploy.sh has just started it: its exact images, its checks and its Compose file, with no variable filled in.",
    "this_release() {",
    '  echo "version $RELEASE_VERSION"',
    '  echo "commit $RELEASE_COMMIT"',
    ...f.images.map((i) => `  echo ${shellWord(`image ${i.service} `)}"$(image_name ${i.variable === undefined ? shellWord(i.image) : `"$${i.variable}"`})"`),
    ...[...f.images.flatMap((i) => (i.variable === undefined ? [] : [i.variable])), ...CHECKOUT_VARIABLES].map((v) => `  echo "set ${v}=$${v}"`),
    ...each("service", f.services),
    ...each("wait", f.waits),
    ...each("restart", f.restarts),
    ...each("check", f.checks),
    "  echo ---",
    "  docker compose config --no-interpolate --no-path-resolution",
    "}",
    "",
    "# The processes the model marks @pausable.",
    `marked=${shellWord(f.pausable.join(" "))}`,
    ...PAUSE_SH,
    "",
    ...healthySh(f.steady),
    ...bash(START.replace("~{DOCKER_HOST}", () => DOCKER_HOST_SH.map((l) => `  ${l}`).join("\n")).replace("~{KEPT}", String(KEPT_RELEASES))).split("\n"),
  ];
}

/** The script's words for a header or a usage line. */
export const ROLLBACK_USAGE = `bash rollback.sh ${ARGS}`;
