// The bodies of deploy.sh and control.sh (run where the repository is) and host.sh (runs on the
// host, handed to bash over ssh by either). They are the same for every app: what differs is the
// block of variables the tree writes above each. None copies into a directory a release runs from.
// In these templates a shell `\${` is written with its backslash, and a bare one is this module's.
import { CONTROL_LOG_LINES, CONTROL_PAUSE_SH, CONTROL_ROWS_SH, NOTHING_PAUSABLE, ROLLBACK_SECTION, STAYS_STOPPED } from "@metaobjectsdev/pack-delivery";
import { BACKUP_SCRIPT, BUILD_INFO_FILE, ENV_FILE, HOST_LOCAL, LEFT_FILE, MIGRATE_ENV_FILE, PASSED_FILE, PAUSABLE_FILE, PAUSED_FILE, PROCESSES_FILE, RELEASE_DIR, RELEASE_FILE, STEADY_SECONDS } from "./constants.js";

/** Where a last step goes in `DEPLOY_SH`: its definition before the first, its call after the second. */
export const DEPLOY_MAIN = "main() {\n";
export const DEPLOY_LAST = '  on_host bash -s -- activate "$commit" "$staging" < "$here/host.sh"\n';

/** How both scripts that run where the repository is reach the host. */
const ON_HOST_SH = `# Runs one command on the host, its input and output passed through, as root when the units are the system's.
as_root=""
on_host() {
  local words
  words="$as_root$(printf '%q ' "$@")"
  if [ "$HOST" = ${HOST_LOCAL} ]; then
    bash -c "$words"
  else
    # shellcheck disable=SC2029 # the words are quoted here for the shell there
    ssh -o BatchMode=yes "$HOST" "$words"
  fi
}`;

/** control.sh, from its parsed words on: the host's half of each word is `control` in host.sh. */
export const CONTROL_SH = `
${ON_HOST_SH}

here="$(cd "$(dirname "$0")" && pwd)"
if [ "$SCOPE" = system ] && [ "$(on_host id -u)" != 0 ]; then as_root="sudo -n "; fi
[ "$verb" = logs ] || printf '%s on %s\\n' "$NAME" "$TARGET"
code=0
on_host bash -s -- "$verb" "$process" "$follow" < "$here/host.sh" || code=$?
case "$code" in
  0 | 1 | 2) exit "$code" ;;
  *) printf '%s: the command on host %s ended with status %s\\n' "$NAME" "$HOST" "$code" >&2; exit 1 ;;
esac
`;

/** rollback.sh, from its parsed arguments on: the host's half is `kept` and `rollback` in host.sh. */
export const ROLLBACK_SH = `
${ON_HOST_SH}

here="$(cd "$(dirname "$0")" && pwd)"
if [ "$SCOPE" = system ] && [ "$(on_host id -u)" != 0 ]; then as_root="sudo -n "; fi
if [ "$mode" = list ]; then on_host bash -s -- kept < "$here/host.sh"; exit; fi
# A tag or a branch is the commit it names in this repository; the host knows a release by its commit and its version.
commit=""
[ -z "$wanted" ] || commit="$(git -C "$here" rev-parse --verify --quiet "$wanted^{commit}" 2>/dev/null)" || true
on_host bash -s -- rollback "$wanted" "$commit" < "$here/host.sh"
`;

export const DEPLOY_SH = String.raw`
set -euo pipefail

say() { printf '%s: %s\n' "$NAME" "$*"; }
stop() { printf '%s: %s\n' "$NAME" "$*" >&2; exit 1; }

${ON_HOST_SH}

# One label of the image, or nothing.
image_label() { on_host docker image inspect --format "{{with .Config.Labels}}{{index . \"$1\"}}{{end}}" "$IMAGE"; }

# A value for ${RELEASE_FILE}: systemd reads that file, so nothing it would quote or expand stays in.
plain() { printf '%s' "$1" | tr -c 'A-Za-z0-9._/@:+-' '_'; }

main() {
  local here repo prefix commit version source_commit repository image="" stamp created model facts dir running staging="-" tree
  here="$(cd "$(dirname "$0")" && pwd)"
  repo="$(git -C "$here" rev-parse --show-toplevel)"
  prefix="$(git -C "$here" rev-parse --show-prefix)"
  commit="$(git -C "$repo" rev-parse --verify --quiet "$1^{commit}")" || stop "no commit $1 in $repo"
  git -C "$repo" cat-file -e "$commit:\${prefix}release" 2>/dev/null ||
    stop "commit $commit does not hold \${prefix}release/: commit the generated files, then deploy"
  [ -z "$(git -C "$repo" status --porcelain)" ] || say "note: uncommitted changes are not deployed; this deploys commit $commit"
  # What is deployed is a commit, so no uncommitted change is ever in it. An image is checked once it is pulled.
  if [ -n "$IMAGE" ]; then
    stamp="$(sh "$here/$STAMP" --commit "$commit")"
  else
    stamp="$(sh "$here/$STAMP" "\${CHECKS[@]}" --commit "$commit")"
  fi
  eval "$stamp"
  version="\${IMAGE_TAG:-$RELEASE_VERSION}"
  source_commit="$commit"
  repository="$RELEASE_REPOSITORY"

  if [ "$SCOPE" = system ] && [ "$(on_host id -u)" != 0 ]; then as_root="sudo -n "; fi
  facts="$(on_host bash -s -- check < "$here/host.sh")"
  dir="$(sed -n 's/^dir=//p' <<<"$facts")"
  running="$(sed -n 's/^running=//p' <<<"$facts")"
  [ -n "$dir" ] || stop "the host did not say where the app is installed"

  if [ "$running" = "$commit" ]; then
    say "commit $commit is the running release: migrating and restarting it, nothing to build or copy"
  else
    work="$(mktemp -d)"
    trap 'rm -rf "$work"' EXIT
    mkdir "$work/source" "$work/empty"
    git -C "$repo" archive --format=tar "$commit" | tar -xf - -C "$work/source"
    cp -R "$work/source/\${prefix}release" "$work/release"
    if [ -n "$IMAGE" ]; then
      tree="$work/empty"
      on_host docker pull --quiet "$IMAGE" >/dev/null
      image="$(on_host sh -s -- pin "\${CHECKS[@]}" "$IMAGE" < "$here/$STAMP")"
      source_commit="$(image_label org.opencontainers.image.revision)"
      [ -n "$source_commit" ] ||
        stop "image $IMAGE does not say which commit it was built from: build it with --label org.opencontainers.image.revision=<commit>"
      repository="$(image_label org.opencontainers.image.source)"
      version="$(image_label org.opencontainers.image.version)"
      version="\${version:-\${IMAGE_TAG:-$image}}"
      created="$(image_label org.opencontainers.image.created)"
      model="$(image_label dev.metaobjects.model)"
    else
      tree="$work/source"
      [ ! -e "$tree/${RELEASE_DIR}" ] || stop "the repository holds ${RELEASE_DIR}, the name a release keeps its own record under"
      say "building commit $commit ($version)"
      (cd "$tree" && bash -c "$BUILD_COMMAND")
    fi
    cp -R "$work/release" "$tree/${RELEASE_DIR}"
    if [ -z "$image" ]; then
      sh "$here/$STAMP" build-info "\${IDENTITY[@]}" --commit "$commit" > "$tree/${RELEASE_DIR}/${BUILD_INFO_FILE}"
    elif ! RELEASE_COMMIT="$source_commit" RELEASE_VERSION="$version" RELEASE_CREATED="$created" RELEASE_REPOSITORY="$repository" RELEASE_MODEL="$model" \
      sh "$here/$STAMP" build-info "\${IDENTITY[@]}" -C "$work" > "$work/${BUILD_INFO_FILE}"; then
      say "note: the image's labels do not hold the whole record, so this release has no ${BUILD_INFO_FILE}; ${RELEASE_FILE} holds what they say"
    else
      cp "$work/${BUILD_INFO_FILE}" "$tree/${RELEASE_DIR}/"
    fi
    {
      printf 'RELEASE_PROJECT=%s\n' "$PROJECT"
      printf 'RELEASE_APP=%s\n' "$APP"
      printf 'RELEASE_ENVIRONMENT=%s\n' "$ENVIRONMENT"
      printf 'RELEASE_DEPLOYMENT=%s\n' "$DEPLOYMENT"
      printf 'RELEASE_VERSION=%s\n' "$(plain "$version")"
      printf 'RELEASE_COMMIT=%s\n' "$(plain "$source_commit")"
      printf 'RELEASE_REPOSITORY=%s\n' "$(plain "$repository")"
      printf 'RELEASE_DEPLOY_COMMIT=%s\n' "$commit"
      [ -z "$image" ] || printf 'RELEASE_IMAGE=%s\n' "$(plain "$image")"
    } > "$tree/${RELEASE_DIR}/${RELEASE_FILE}"
    staging="$dir/releases/.incoming-$commit-$$"
    say "copying the release to $staging"
    # shellcheck disable=SC2016 # the host's shell expands these
    if ! tar -czf - -C "$tree" . | on_host sh -c 'umask 022 && mkdir -p "$1" && tar -xzf - --no-same-owner -C "$1"' sh "$staging"; then
      on_host rm -rf "$staging" || true
      stop "the copy failed; the running release was not touched"
    fi
  fi
  on_host bash -s -- activate "$commit" "$staging" < "$here/host.sh"
}

main "\${1:-HEAD}"
`.replaceAll("\\${", "${");

export const HOST_SH = String.raw`
set -euo pipefail

say() { printf '%s: %s\n' "$NAME" "$*"; }
stop() { printf '%s: %s\n' "$NAME" "$*" >&2; exit 1; }

# Whose units: root's under /etc, or one account's under its home.
if [ "$SCOPE" = system ]; then
  [ "$(id -u)" -eq 0 ] || stop "system units need root"
  units=/etc/systemd/system
  systemctl() { command systemctl "$@"; }
  systemd_run() { command systemd-run "$@"; }
  journal() { journalctl --no-pager "$@"; }
else
  [ "$(id -u)" -ne 0 ] || stop "user units belong to an account: run this as that account, not as root"
  export XDG_RUNTIME_DIR="\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
  units="$HOME/.config/systemd/user"
  systemctl() { command systemctl --user "$@"; }
  systemd_run() { command systemd-run --user "$@"; }
  journal() { journalctl --user --no-pager "$@"; }
fi
# shellcheck disable=SC2088 # the settings' own spelling of the account's home, not a path to expand
case "$INSTALL_ROOT" in
  "~/"*) dir="$HOME/\${INSTALL_ROOT#"~/"}/$NAME" ;;
  *) dir="$INSTALL_ROOT/$NAME" ;;
esac
releases="$dir/releases"

release_at() { if [ -L "$dir/$1" ]; then basename "$(readlink "$dir/$1")"; fi; } # <current or previous>

# ---- A pause: control.sh pause holds the units of the @pausable processes until control.sh resume ----
# Its record lies beside the releases, so a deployment, a rollback and a reboot all keep it.
record="$dir/${PAUSED_FILE}"

${CONTROL_PAUSE_SH.join("\n")}

# The units a release marks.
marked() { # <release>
  local file="$releases/$1/${RELEASE_DIR}/${PAUSABLE_FILE}"
  [ ! -f "$file" ] || sed '/^#/d' "$file"
}

# The units held now: the ones the pause recorded, so that a release from before the mark holds them too, and the
# ones this release marks. Nothing when there is no pause.
held_units() { # <release>
  [ -f "$record" ] || return 0
  sed 1d "$record"
  marked "$1"
}

is_held() { grep -Fxq -e "$1" <<<"$2"; } # <unit> <the held units>

# Whether ${ENV_FILE} sets every variable the app cannot start without.
has_variables() {
  local name absent=()
  [ "\${#REQUIRED[@]}" -gt 0 ] || return 0
  [ -f "$dir/${ENV_FILE}" ] || { say "$dir/${ENV_FILE} does not exist. On the host, make the directory (install -d $dir), then write that file, mode 600, with the variables README.md lists" >&2; return 1; }
  for name in "\${REQUIRED[@]}"; do grep -q "^$name=" "$dir/${ENV_FILE}" || absent+=("$name"); done
  [ "\${#absent[@]}" -eq 0 ] || { say "$dir/${ENV_FILE} does not set \${absent[*]}" >&2; return 1; }
}

# Everything that can be known to be missing before a build starts.
check() {
  local tool name file mode
  for tool in "\${TOOLS[@]}"; do command -v "$tool" >/dev/null || stop "the host has no $tool"; done
  if [ "$SCOPE" = user ]; then
    systemctl show-environment >/dev/null 2>&1 || stop "the account's service manager is not running: log in, or run loginctl enable-linger $(id -un)"
    [ -e "/var/lib/systemd/linger/$(id -un)" ] || say "note: these units stop when $(id -un) logs out; loginctl enable-linger $(id -un) keeps them" >&2
  fi
  [ -z "$RUN_AS" ] || id "$RUN_AS" >/dev/null 2>&1 || stop "the host has no account $RUN_AS"
  has_variables || exit 1
  for name in "\${BACKUPS[@]}"; do
    [ -f "\${dir%/*}/$name/${BACKUP_SCRIPT}" ] || stop "\${dir%/*}/$name/${BACKUP_SCRIPT} does not exist: run the provision.sh of database $name first"
  done
  [ -z "$NEEDS_MIGRATE_ENV" ] || [ -f "$dir/${MIGRATE_ENV_FILE}" ] ||
    stop "$dir/${MIGRATE_ENV_FILE} does not exist. On the host, make the directory (install -d $dir), then write that file as README.md says, even empty"
  for file in "$dir/${ENV_FILE}" "$dir/${MIGRATE_ENV_FILE}"; do
    [ -f "$file" ] || continue
    mode="$(stat -c %a "$file")"
    case "$mode" in *0) ;; *) stop "$file has mode $mode, so any account can read it: chmod 600 it" ;; esac
  done
  printf 'dir=%s\nrunning=%s\n' "$dir" "$(release_at current)"
}

# Installs a release's units, points current at it and starts it; removes the units only the other release has.
# What can be known to be missing is looked at first: until "touched" is set, no unit and no mark has changed.
touched="" leaving=""
start_release() { # <release> <the release it replaces, or nothing>
  local from="$releases/$1/${RELEASE_DIR}/units" other="$releases/$2/${RELEASE_DIR}/units" unit name held image left=()
  touched=""
  held="$(held_units "$1")" || return 1
  [ -d "$from" ] && [ -r "$releases/$1/${RELEASE_DIR}/health" ] || { say "$releases/$1 is not a whole release" >&2; return 1; }
  mkdir -p "$units" || return 1
  has_variables || return 1
  image="$(record_of "$1" RELEASE_IMAGE)"
  [ -z "$image" ] || docker image inspect "$image" >/dev/null 2>&1 || docker pull --quiet "$image" >/dev/null ||
    { say "the image $image is not on the host and cannot be fetched" >&2; return 1; }
  remember "$1"
  touched=1
  # It is good again only when it has passed its health checks.
  rm -f "$releases/$1/${RELEASE_DIR}/${PASSED_FILE}" || return 1
  leave "$1" || return 1
  [ -z "$leaving" ] || leave "$leaving" || return 1
  started_at="$(date +%s)"
  touch "$releases/$1/${RELEASE_DIR}" || return 1
  for unit in "$from"/*; do install -m 644 "$unit" "$units/" || return 1; done
  if [ -n "$2" ]; then
    for unit in "$other"/*; do
      name="\${unit##*/}"
      [ ! -e "$from/$name" ] || continue
      case "$name" in *@.service) ;; *) systemctl disable --quiet --now "$name" || true ;; esac
      rm -f "$units/$name"
    done
  fi
  ln -sfn "releases/$1" "$dir/.current" || return 1
  mv -Tf "$dir/.current" "$dir/current" || return 1
  systemctl daemon-reload || return 1
  for unit in "$from"/*; do
    grep -q '^\[Install\]' "$unit" || continue # started by its timer, or by the migration step
    name="\${unit##*/}"
    if is_held "$name" "$held"; then
      # Stopped too: the release before may not have marked it, and so left it running.
      systemctl disable --quiet --now "$name" || return 1
      left+=("$name")
      continue
    fi
    systemctl reset-failed "$name" 2>/dev/null || true
    systemctl enable --quiet "$name" || return 1
    systemctl restart "$name" || return 1
  done
  [ "\${#left[@]}" -eq 0 ] || say "paused $(since "$(head -n 1 "$record")"): \${left[*]} left stopped. To continue: bash control.sh resume"
}

# Prints the status a URL answers with: 000 when nothing answers.
ask() { curl --silent --noproxy '*' --max-time 5 --output /dev/null --write-out '%{http_code}' "$1" || true; }

# Runs a shell-quoted health command: inside the container for an image unit; for a native unit, in a transient
# unit with the account, directory and variables that the installed unit file gives the service.
run_health_cmd() { # <unit> <shell-quoted command and arguments>
  local unit="$1" line properties=()
  eval "set -- $2"
  if [ -n "$IS_IMAGE" ]; then
    timeout 5 docker exec "\${unit%.service}" "$@" >/dev/null 2>&1
    return
  fi
  while IFS= read -r line; do
    case "$line" in
      Environment=*) properties+=("--property=\${line//%%/%}") ;;
      User=* | DynamicUser=* | WorkingDirectory=* | EnvironmentFile=*) properties+=("--property=\${line//%h/$HOME}") ;;
    esac
  done < "$units/$unit"
  set -- /bin/sh -c 'exec "$@"' sh "$@"
  # systemd-run fills in $NAME in a command's words, and $$ stands for one $.
  systemd_run --quiet --wait --collect --pipe --property=RuntimeMaxSec=5 --property=TimeoutStopSec=1 \
    "\${properties[@]}" -- "\${@//\$/\$\$}" </dev/null >/dev/null 2>&1
}

# Waits until a service answers 2xx on its health URL, passes its health command (cmd ...), or, with -, stays up ${STEADY_SECONDS} seconds.
wait_for() { # <unit> <seconds> <url, cmd ..., or ->
  local deadline=$((SECONDS + $2)) pid last="" steady=0 code=""
  while :; do
    pid="$(systemctl show --property=MainPID --value "$1")"
    if systemctl is-active --quiet "$1" && [ "$pid" != 0 ]; then
      case "$3" in
        -)
          if [ "$pid" = "$last" ]; then
            steady=$((steady + 1))
            [ "$steady" -lt ${STEADY_SECONDS} ] || return 0
          else
            steady=0
          fi ;;
        "cmd "*)
          if run_health_cmd "$1" "\${3#cmd }"; then
            [ "$(systemctl show --property=MainPID --value "$1")" != "$pid" ] || return 0
          fi ;;
        *)
          code="$(ask "$3")"
          # The same process is still there, so it was this release that answered.
          case "$code" in 2??) [ "$(systemctl show --property=MainPID --value "$1")" != "$pid" ] || return 0 ;; esac ;;
      esac
      last="$pid"
    else
      steady=0
      last=""
    fi
    if [ "$SECONDS" -ge "$deadline" ]; then
      case "$3" in
        -) say "$1 was not healthy within $2 seconds" >&2 ;;
        "cmd "*) say "$1 was not healthy within $2 seconds (health command failed)" >&2 ;;
        *) say "$1 was not healthy within $2 seconds (GET $3: \${code:-no answer})" >&2 ;;
      esac
      return 1
    fi
    sleep 1
  done
}

unchecked="" # the units with a check that a pause held back from it
healthy() { # <release>
  local unit timeout url held
  unchecked=""
  held="$(held_units "$1")"
  while read -r unit timeout url; do
    case "$unit" in "#"*) continue ;; esac
    if is_held "$unit" "$held"; then unchecked="$unchecked\${unchecked:+ }$unit"; continue; fi
    wait_for "$unit" "$timeout" "$url" || return 1
  done < "$releases/$1/${RELEASE_DIR}/health"
}

# The last 20 different lines each of a release's services wrote since it was started, to show why it failed. Lines
# that differ only in their numbers and in what is in [brackets], as at each health check, are shown once and counted.
started_at=0
explain() { # <release>
  local unit
  for unit in "$releases/$1/${RELEASE_DIR}/units"/*.service; do
    case "$unit" in *@.service) continue ;; esac
    journal --quiet --lines=500 --since="@$started_at" --unit "\${unit##*/}" | awk '
      {
        like = $0
        gsub(/\[[^]]*\]/, "[]", like)
        gsub(/[0-9]+/, "0", like)
        if (!(like in seen)) { order[++n] = like; first[like] = $0 }
        seen[like]++
      }
      END {
        for (i = (n > 20 ? n - 19 : 1); i <= n; i++) {
          print first[order[i]]
          if (seen[order[i]] > 1) printf "    (and %d more like it)\n", seen[order[i]] - 1
        }
      }' >&2 || true
  done
}

# ---- The releases rollback.sh can go back to: each that passed its health checks and is still here ----

record_of() { sed -n "s/^$2=//p" "$releases/$1/${RELEASE_DIR}/${RELEASE_FILE}"; } # <release> <name>
title() { printf '%s (commit %s)' "$(record_of "$1" RELEASE_VERSION)" "\${1:0:12}"; } # <release>
passed() { touch "$releases/$1/${RELEASE_DIR}/${PASSED_FILE}" && rm -f "$releases/$1/${RELEASE_DIR}/${LEFT_FILE}"; } # <release>
good() { [ -f "$releases/$1/${RELEASE_DIR}/${PASSED_FILE}" ] && [ ! -f "$releases/$1/${RELEASE_DIR}/${LEFT_FILE}" ]; } # <release>
leave() { [ ! -d "$releases/$1/${RELEASE_DIR}" ] || touch "$releases/$1/${RELEASE_DIR}/${LEFT_FILE}"; } # <release>
# A release deployed before there was a rollback.sh has neither file: the running one and the one it replaced passed.
adopt() { [ -z "$1" ] || [ ! -d "$releases/$1/${RELEASE_DIR}" ] || [ -f "$releases/$1/${RELEASE_DIR}/${LEFT_FILE}" ] || passed "$1"; } # <release>
# What a release was before a start or a new copy of it took its marks: good, left (it passed, and a rollback left it), or nothing.
declare -A marks=()
remember() { # <release>
  [ -z "\${marks[$1]+set}" ] || return 0
  marks[$1]=""
  if good "$1"; then marks[$1]=good; elif [ -f "$releases/$1/${RELEASE_DIR}/${PASSED_FILE}" ]; then marks[$1]=left; fi
}
restore() { # <release>
  case "\${marks[$1]}" in
    good) passed "$1" ;;
    left) touch "$releases/$1/${RELEASE_DIR}/${PASSED_FILE}" && leave "$1" ;;
  esac
}
# A release that a pause held back from a check is as good as it was before: only its checks make it good.
start_healthy() { # <release> <the release it replaces, or nothing>
  start_release "$1" "$2" && healthy "$1" || return 1
  if [ -z "$unchecked" ]; then passed "$1"; else restore "$1"; fi
}
# How a release that start_healthy started runs.
runs() { # <release>
  if [ -z "$unchecked" ]; then printf 'and passed its health checks.'; return; fi
  printf 'but a pause holds %s, so it was not checked.' "$unchecked"
  good "$1" || printf ' It is not kept as good, so nothing goes back to it by itself: after bash control.sh resume, deploy it once more.'
}

# One a line, the last deployed first: when, and its directory's name.
kept_releases() {
  local file sha at current
  current="$(release_at current)"
  for file in "$releases"/*/${RELEASE_DIR}; do
    [ -d "$file" ] || continue
    sha="\${file%/${RELEASE_DIR}}"
    sha="\${sha##*/}"
    [ -f "$file/${PASSED_FILE}" ] || [ "$sha" = "$current" ] || continue
    at="$(record_of "$sha" RELEASE_DEPLOYED)"
    printf '%s %s\n' "\${at:--}" "$sha"
  done | sort -r
}

newest_good() { # <a release it is not, or nothing>
  local at sha
  while read -r at sha; do
    if [ -z "$sha" ] || [ "$sha" = "$1" ] || ! good "$sha"; then continue; fi
    printf '%s' "$sha"
    return
  done <<<"$(kept_releases)"
}

kept() {
  local at sha current any=""
  current="$(release_at current)"
  while read -r at sha; do
    [ -n "$sha" ] || continue
    any=1
    printf '%s, deployed %s%s\n' "$(title "$sha")" "$at" "$([ "$sha" != "$current" ] || printf ', running')"
  done <<<"$(kept_releases)"
  [ -n "$any" ] || say "no release is kept yet: deploy.sh keeps each one that passes its health checks"
}

older_note() { printf 'If a migration changed a table so that %s cannot use it, README.md says what to do: ${ROLLBACK_SECTION}.' "$(title "$1")"; } # <release>

# Starts a release that is still here, without building, copying or migrating anything.
rollback() { # <commit, version or image tag, or nothing for the newest good release> <the commit a tag names, or nothing>
  local current list at sha goal="" next="" newer=()
  exec 9> "$dir/.lock" || stop "nothing is deployed in $dir"
  flock -n 9 || stop "a deployment of this app, or its control.sh, is at work"
  current="$(release_at current)"
  [ -n "$current" ] || stop "nothing is deployed, so there is nothing to go back from"
  adopt "$current"
  adopt "$(release_at previous)"
  list="$(kept_releases)"
  while read -r at sha; do
    [ -n "$sha" ] || continue
    if [ -n "$goal" ]; then
      if good "$sha"; then next="$sha"; break; fi
      continue
    fi
    if [ -z "$1" ]; then
      if [ "$sha" != "$current" ] && good "$sha"; then goal="$sha"; else newer+=("$sha"); fi
    elif [ "$sha" = "$2" ] || [ "$1" = "$(record_of "$sha" RELEASE_VERSION)" ] || { [ "\${#1}" -ge 7 ] && [[ "$sha" == "$1"* ]]; }; then
      goal="$sha"
    else
      newer+=("$sha")
    fi
  done <<<"$list"
  if [ -z "$goal" ]; then
    stop "\${1:+$1 is not kept here. }No \${1:+such }release to go back to is kept, so nothing was changed. The kept ones: bash rollback.sh --list. For an older one: bash deploy.sh <commit or tag>, which builds it again and runs its migration command."
  fi
  # Named by hand after a stop and a restored database, the current one is only started again.
  if [ "$goal" = "$current" ]; then
    say "$(title "$goal") is the current release: starting it again"
    if start_healthy "$goal" ""; then
      say "release $(title "$goal") is running $(runs "$goal")"
      return 0
    fi
    [ -n "$touched" ] || stop "release $(title "$goal") cannot be started again, for the reason above, so nothing was changed."
    explain "$goal"
    stop "release $(title "$goal") was started again and is not healthy. $(older_note "$goal")"
  fi
  say "going back to $(title "$goal"). $ROLLBACK_NOTE"
  # What this goes away from is not chosen by itself again: the running release, and the newer ones once the way back is healthy.
  local before=""
  [ ! -f "$releases/$current/${RELEASE_DIR}/${PASSED_FILE}" ] || before=" To start the one that ran before: bash rollback.sh \${current:0:12}"
  leaving="$current"
  if ! start_healthy "$goal" "$current"; then
    [ -n "$touched" ] || stop "THE ROLLBACK STOPPED before it started anything: release $(title "$goal") cannot be started, for the reason above, so nothing was changed: try again when that is put right."
    explain "$goal"
    stop "THE ROLLBACK FAILED: release $(title "$goal") is installed and is not healthy. $(older_note "$goal")$before"
  fi
  for sha in \${newer[@]+"\${newer[@]}"}; do leave "$sha"; done
  if [ -n "$next" ]; then ln -sfn "releases/$next" "$dir/previous"; else rm -f "$dir/previous"; fi
  say "rolled back: release $(title "$goal") is running $(runs "$goal") $(older_note "$goal")"
}

# Keeps $KEEP releases: the running one, the one it replaced, and the newest of the others.
prune() {
  local old current previous others
  current="$(release_at current)"
  previous="$(release_at previous)"
  others=$((KEEP - 1))
  [ -z "$previous" ] || others=$((others - 1))
  find "$releases" -mindepth 1 -maxdepth 1 -name '.incoming-*' -mmin +1440 -exec rm -rf {} +
  find "$releases" -mindepth 3 -maxdepth 3 -path '*/${RELEASE_DIR}/${RELEASE_FILE}' ! -path "$releases/.*" -printf '%h\n' |
    while read -r old; do stat -c '%.Y %n' "$old"; done | sort -rn | cut -d' ' -f2- |
    while read -r old; do
      old="\${old%/${RELEASE_DIR}}"
      [ "\${old##*/}" != "$current" ] && [ "\${old##*/}" != "$previous" ] || continue
      if [ "$others" -gt 0 ]; then
        others=$((others - 1))
        continue
      fi
      say "removing old release \${old##*/}"
      rm -rf "$old"
    done
}

activate() { # <release> <where its files were copied, or -, when it is the running one>
  local sha="$1" staging="$2" previous goal next migration="$NAME-migrate@.service" unit name
  exec 9> "$dir/.lock"
  flock -n 9 || stop "another deployment of this app, or its control.sh, is at work"
  previous="$(release_at current)"
  adopt "$previous"
  if [ "$staging" != - ]; then
    if [ "$sha" = "$previous" ]; then
      rm -rf "$staging" # another deployment got here first; never write into the running release
    else
      if [ "$SCOPE" = system ]; then chmod -R a+rX,go-w "$staging"; fi
      remember "$sha"
      [ -z "\${marks[$sha]}" ] || [ "$(record_of "$sha" RELEASE_IMAGE)" = "$(record_of "\${staging##*/}" RELEASE_IMAGE)" ] || marks[$sha]=""
      touch "$staging/${RELEASE_DIR}/${LEFT_FILE}"
      rm -rf "\${releases:?}/$sha"
      mv -T "$staging" "$releases/$sha"
    fi
  fi

  if [ -e "$releases/$sha/${RELEASE_DIR}/units/$migration" ]; then
    for name in "\${BACKUPS[@]}"; do
      say "backing up database $name before the migration"
      bash "\${dir%/*}/$name/${BACKUP_SCRIPT}" "before-$sha" || stop "the backup of $name failed, so nothing was migrated. The running release (\${previous:-none}) was not touched."
    done
    say "migrating. $ROLLBACK_NOTE"
    mkdir -p "$units"
    install -m 644 "$releases/$sha/${RELEASE_DIR}/units/$migration" "$units/"
    systemctl daemon-reload
    if ! systemctl start "$NAME-migrate@$sha.service"; then
      journal --lines=20 --unit "$NAME-migrate@$sha.service" >&2 || true
      systemctl reset-failed "$NAME-migrate@$sha.service" 2>/dev/null || true
      stop "the migration failed. The running release (\${previous:-none}) was not touched; the schema is as the failed migration left it."
    fi
  else
    say "no migration command is set, so none ran. $ROLLBACK_NOTE"
  fi

  sed -i '/^RELEASE_DEPLOYED=/d' "$releases/$sha/${RELEASE_DIR}/${RELEASE_FILE}"
  printf 'RELEASE_DEPLOYED=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$releases/$sha/${RELEASE_DIR}/${RELEASE_FILE}"
  say "starting release $sha"
  local was_good=""
  if [ -n "$previous" ] && good "$previous"; then was_good=1; fi
  if start_healthy "$sha" "$([ "$sha" = "$previous" ] || printf '%s' "$previous")"; then
    [ -z "$was_good" ] || [ "$sha" = "$previous" ] || ln -sfn "releases/$previous" "$dir/previous"
    prune
    say "release $sha is running$([ -z "$unchecked" ] || printf ', %s' "$(runs "$sha")")"
    return 0
  fi
  [ -n "$touched" ] || stop "release $sha cannot be started, for the reason above. The running release (\${previous:-none}) was not touched."
  explain "$sha"
  if [ -z "$previous" ]; then
    for unit in "$releases/$sha/${RELEASE_DIR}/units"/*; do
      name="\${unit##*/}"
      case "$name" in *@.service) ;; *) systemctl disable --quiet --now "$name" || true ;; esac
      rm -f "$units/$name"
    done
    systemctl daemon-reload
    rm -f "$dir/current"
    stop "release $sha failed and was stopped. It was the first, so there is nothing to roll back to."
  fi
  [ "$sha" != "$previous" ] || [ -z "$was_good" ] || stop "release $sha failed. It was already the running release, so there is nothing to roll back to: deploy another commit."
  # The one it replaced may never have passed: deployed during a pause, it was not checked.
  goal="$previous"
  [ -n "$was_good" ] || goal="$(newest_good "")"
  [ -n "$goal" ] || stop "release $sha failed. No earlier release that passed its health checks is kept, so there is nothing to go back to. What was started stays."
  say "release $sha failed: rolling back to $goal. $ROLLBACK_NOTE" >&2
  if start_healthy "$goal" "$sha"; then
    if [ "$goal" != "$previous" ]; then
      next="$(newest_good "$goal")"
      if [ -n "$next" ]; then ln -sfn "releases/$next" "$dir/previous"; else rm -f "$dir/previous"; fi
    fi
    stop "rolled back: release $goal is running again$([ -z "$unchecked" ] && printf . || printf ', %s' "$(runs "$goal")") The failed release is kept in $releases/$sha. $(older_note "$goal")"
  fi
  [ -n "$touched" ] || stop "THE ROLLBACK STOPPED TOO: release $goal cannot be started, for the reason above. What was started of $sha stays."
  explain "$goal"
  stop "THE ROLLBACK FAILED TOO: release $goal is installed and is not healthy. $(older_note "$goal")"
}

# ---- What control.sh asks for ----

${CONTROL_ROWS_SH.join("\n")}

refuse() { printf '%s: %s\n' "$NAME" "$*" >&2; exit 2; }
prop() { TZ=UTC systemctl show --property="$2" --value "$1"; } # <unit> <property>
# A time as systemd prints it, "Thu 2026-12-24 17:43:02 UTC", to the minute.
when() {
  local date time
  read -r _ date time _ <<<"$1"
  printf '%s %s UTC' "$date" "\${time%:*}"
}

# The processes asked for, one index each: what the running release says of them.
kinds=() bases=() limits=() names=()
processes() { # <one name, or nothing for all>
  local file="$dir/current/${RELEASE_DIR}/${PROCESSES_FILE}" kind base limit name known=""
  [ -L "$dir/current" ] || stop "nothing is deployed: run deploy.sh first"
  [ -f "$file" ] || stop "the running release was deployed before there was a control.sh: run deploy.sh once"
  while read -r kind base limit name; do
    [ "$kind" != "#" ] || continue
    known="$known $name"
    [ -z "$1" ] || [ "$1" = "$name" ] || continue
    kinds+=("$kind") bases+=("$base") limits+=("$limit") names+=("$name")
    [ "\${#name}" -le "$width" ] || width="\${#name}"
  done < "$file"
  [ "\${#names[@]}" -gt 0 ] || refuse "there is no process $1 here:$known"
}

# The unit a boot starts for a process: its service, or a job's timer. Nothing for a job with no schedule.
starter() { # <index>
  case "\${kinds[$1]}" in
    service) echo "\${bases[$1]}.service" ;;
    timer) echo "\${bases[$1]}.timer" ;;
  esac
}

# Prints a held process as it is. Succeeds when it is stopped, now and after a reboot.
report_held() { # <index> <its unit>
  local name="\${names[$1]}" base="\${bases[$1]}" state service detail
  detail="$(since "$(head -n 1 "$record")")"
  state="$(prop "$2" ActiveState)"
  case "$state" in
    inactive | failed) ;;
    deactivating) row "$name" stopping "$detail"; return 1 ;;
    *) row "$name" running "but the pause says stopped: bash control.sh pause holds it again"; return 1 ;;
  esac
  if systemctl is-enabled --quiet "$2" 2>/dev/null; then
    row "$name" paused "$detail, but a reboot would start it: bash control.sh pause holds it again"
    return 1
  fi
  if [ "\${kinds[$1]}" = timer ]; then
    service="$(prop "$base.service" ActiveState)"
    case "$service" in
      activating) detail="a run started $(when "$(prop "$base.service" StateChangeTimestamp)") is still going" ;;
      failed) row "$name" paused "$detail, and its last run failed"; return 1 ;;
    esac
  fi
  row "$name" paused "$detail"
}

# Prints one process as it is. Succeeds when it is running and healthy, waits for its schedule, or is held by a pause.
report() { # <index>
  local name="\${names[$1]}" kind="\${kinds[$1]}" base="\${bases[$1]}" state since url code unit
  unit="$(starter "$1")"
  if [ -n "$unit" ] && is_held "$unit" "$held"; then report_held "$1" "$unit"; return; fi
  state="$(prop "$base.service" ActiveState)"
  since="since $(when "$(prop "$base.service" StateChangeTimestamp)")"
  if [ "$state" = deactivating ]; then row "$name" stopping "$since"; return 1; fi
  if [ "$kind" != service ]; then
    if [ "$state" = activating ]; then row "$name" running "$since"; return 0; fi
    if [ "$kind" = job ]; then
      if [ "$state" = failed ]; then row "$name" failed "its last run, $since"; return 1; fi
      row "$name" idle "it has no schedule: nothing starts it but systemctl start $base.service"
      return 0
    fi
    if ! systemctl is-active --quiet "$base.timer"; then row "$name" stopped ""; return 1; fi
    since="next run $(when "$(prop "$base.timer" NextElapseUSecRealtime)")"
    if [ "$state" = failed ]; then row "$name" scheduled "$since, but its last run failed"; return 1; fi
    row "$name" scheduled "$since"
    return 0
  fi
  case "$state" in
    active) ;;
    activating) row "$name" starting "$since"; return 1 ;;
    failed) row "$name" failed "$since ($(prop "$base.service" Result))"; return 1 ;;
    *) row "$name" stopped ""; return 1 ;;
  esac
  url="$(sed -n "s/^$base\.service [0-9]* //p" "$dir/current/${RELEASE_DIR}/health")"
  case "$url" in
    "" | -) row "$name" running "$since"; return 0 ;;
    "cmd "*)
      if run_health_cmd "$base.service" "\${url#cmd }"; then
        row "$name" running "$since  health ok"
        return 0
      fi
      row "$name" running "$since  health: command failed"
      return 1 ;;
  esac
  code="$(ask "$url")"
  case "$code" in
    2??) row "$name" running "$since  health ok" ;;
    000) row "$name" running "$since  health: no answer"; return 1 ;;
    *) row "$name" running "$since  health: answers $code"; return 1 ;;
  esac
}

# Prints how a process that was told to stop ended.
ended() { # <index> <the state it was in> <when it was told> <stopped or paused>
  local base="\${bases[$1]}" at took status
  case "$2" in
    inactive | failed)
      if [ "\${kinds[$1]}" = service ]; then row "\${names[$1]}" "$4" "it was not running"; else row "\${names[$1]}" "$4" "no run was in hand"; fi
      return 0 ;;
  esac
  case "$(prop "$base.service" ActiveState)" in
    inactive | failed) ;;
    *) report "$1" || true; return 1 ;;
  esac
  at="$(prop "$base.service" InactiveEnterTimestamp)"
  at="$(if [ -n "$at" ]; then date -d "$at" +%s; else date +%s; fi)"
  took=$((at > $3 ? at - $3 : 0))
  status="$(prop "$base.service" ExecMainStatus)"
  [ "$(prop "$base.service" ExecMainCode)" = 1 ] || status=$((128 + status))
  [ "$(prop "$base.service" Result)" != timeout ] || status=137
  row "\${names[$1]}" "$4" "$(ending "$took" "$status" "\${limits[$1]}")"
}

# Starts units, now and at every boot, and waits until each service among them is healthy.
bring_up() { # <start or restart> <unit>...
  local word="$1" code=0 unit seconds url
  shift
  systemctl reset-failed "$@" 2>/dev/null || true
  systemctl enable --quiet "$@" || code=1
  systemctl "$word" "$@" || code=1
  while read -r unit seconds url; do
    case " $* " in *" $unit "*) wait_for "$unit" "$seconds" "$url" || code=1 ;; esac
  done < "$dir/current/${RELEASE_DIR}/health"
  return "$code"
}

footer() { [ ! -f "$record" ] || echo "Paused $(since "$(head -n 1 "$record")"). To continue: bash control.sh resume"; }

# Stops the @pausable processes and keeps them stopped. A pause already there is kept as it was, and holds again
# what was started in spite of it.
pause() {
  local i unit code=0 began holding=() units=() services=() was=()
  if [ -f "$record" ]; then
    echo "already paused $(since "$(head -n 1 "$record")")"
  else
    held="$(marked "$(release_at current)")"
    if [ -z "$held" ]; then
      [ -f "$dir/current/${RELEASE_DIR}/${PAUSABLE_FILE}" ] || refuse "${NOTHING_PAUSABLE}"
      refuse "nothing starts \${names[0]} on a schedule, so pause has nothing to hold"
    fi
    # Written before anything stops: a pause that is cut off here is one that status shows and pause can finish.
    { printf '%s %s\n%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "\${SUDO_USER:-$(id -un)}" "$held" > "$record.new" && mv -f "$record.new" "$record"; } ||
      stop "the host cannot record the pause in $record, so nothing was stopped"
  fi
  for i in "\${!bases[@]}"; do
    unit="$(starter "$i")"
    if [ -z "$unit" ] || ! is_held "$unit" "$held"; then continue; fi
    holding+=("$i") units+=("$unit") was+=("$(prop "$unit" ActiveState)")
    [ "\${kinds[$i]}" != service ] || services+=("$unit")
  done
  [ "\${#units[@]}" -gt 0 ] || stop "this release has none of the processes the pause holds"
  began="$(date +%s)"
  systemctl stop "\${units[@]}" || code=1
  for i in "\${!holding[@]}"; do
    # A job's run in hand is left to end: only its timer was stopped.
    [ "\${kinds[\${holding[$i]}]}" = service ] || continue
    ended "\${holding[$i]}" "\${was[$i]}" "$began" paused || code=1
  done
  systemctl disable --quiet "\${units[@]}" || code=1
  [ "\${#services[@]}" -eq 0 ] || systemctl reset-failed "\${services[@]}" 2>/dev/null || true
  for i in "\${holding[@]}"; do
    [ "\${kinds[$i]}" = timer ] || continue
    # Its last run may have failed: that is status's to say, not a failure to hold it.
    report "$i" || ! systemctl is-active --quiet "\${bases[$i]}.timer" || code=1
  done
  if [ "$code" -eq 0 ]; then footer; else say "not everything is held: bash control.sh status says what still runs" >&2; fi
  return "$code"
}

# Starts what the pause holds, on the release that is current now.
resume() {
  local i unit code=0 units=() starting=()
  if [ ! -f "$record" ]; then echo "not paused"; return 0; fi
  for i in "\${!bases[@]}"; do
    unit="$(starter "$i")"
    if [ -z "$unit" ] || ! is_held "$unit" "$held"; then continue; fi
    starting+=("$i") units+=("$unit")
  done
  rm -f "$record" || stop "the host cannot remove $record, so it is still paused"
  held=""
  if [ "\${#units[@]}" -eq 0 ]; then echo "resumed: this release has none of the processes the pause held"; return 0; fi
  bring_up start "\${units[@]}" || code=1
  for i in "\${starting[@]}"; do
    report "$i" || code=1
    [ "\${kinds[$i]}" != timer ] ||
      echo "A run missed during the pause is not made up. To run \${names[$i]} once now: systemctl$([ "$SCOPE" = system ] || printf ' --user') start \${bases[$i]}.service"
  done
  return "$code"
}

held="" # the units a pause holds now, one a line
control() { # <word> <one process, or nothing> <1 to follow the logs, or nothing>
  local i base code=0 began own=() stopping=() was=() width=7 unit free=()
  if [ "$SCOPE" = user ]; then systemctl show-environment >/dev/null 2>&1 || stop "the account's service manager is not running"; fi
  processes "$2"
  held="$(held_units "$(release_at current)")"
  for i in "\${!bases[@]}"; do
    base="\${bases[$i]}"
    stopping+=("$base.service")
    [ "\${kinds[$i]}" != timer ] || stopping+=("$base.timer")
    unit="$(starter "$i")"
    [ -n "$unit" ] || continue
    own+=("$unit")
    is_held "$unit" "$held" || free+=("$unit")
  done

  case "$1" in
    logs)
      own=()
      for base in "\${bases[@]}"; do own+=(--unit "$base.service"); done
      if [ -n "$3" ]; then own+=(--follow); fi
      journal --lines=${CONTROL_LOG_LINES} --utc --output=with-unit "\${own[@]}"
      return ;;
    status)
      for i in "\${!bases[@]}"; do report "$i" || code=1; done
      local release="$dir/current/${RELEASE_DIR}/${RELEASE_FILE}" at by
      at="$(sed -n 's/^RELEASE_DEPLOYED=//p' "$release")"
      by="$(sed -n 's/^RELEASE_DEPLOYMENT=//p' "$release")"
      row release "$(sed -n 's/^RELEASE_VERSION=//p' "$release")" "\${at:+deployed $at}\${by:+  deployment $by}"
      footer
      return "$code" ;;
  esac

  exec 9> "$dir/.lock"
  flock -n 9 || stop "a deployment of this app, or another control.sh, is at work"
  case "$1" in
    pause) pause; return ;;
    resume) resume; return ;;
  esac
  if [ "$1" = stop ]; then
    for i in "\${!bases[@]}"; do was+=("$(prop "\${bases[$i]}.service" ActiveState)"); done
    began="$(date +%s)"
    systemctl stop "\${stopping[@]}" || code=1
    # Read before the units are disabled: systemd forgets a stopped unit that nothing refers to.
    for i in "\${!bases[@]}"; do ended "$i" "\${was[$i]}" "$began" stopped || code=1; done
    if [ "\${#own[@]}" -gt 0 ]; then
      systemctl disable --quiet "\${own[@]}" || code=1
      [ "$code" -ne 0 ] || echo ${"'" + STAYS_STOPPED + "'"}
    fi
    systemctl reset-failed "\${stopping[@]}" 2>/dev/null || true
    footer
    return "$code"
  fi

  [ "\${#own[@]}" -gt 0 ] || refuse "a job with no schedule is not a process to $1. To run it once: systemctl start \${bases[0]}.service"
  # Only resume ends a pause.
  [ "\${#free[@]}" -gt 0 ] || refuse "\${2:-everything here} is paused $(since "$(head -n 1 "$record")"): bash control.sh resume"
  bring_up "$1" "\${free[@]}" || code=1
  for i in "\${!bases[@]}"; do report "$i" || code=1; done
  footer
  return "$code"
}

# Read whole before it runs, and given no input, so nothing it starts can read the script that follows.
main() {
  case "$1" in
    check) check ;;
    activate) activate "$2" "$3" ;;
    kept) kept ;;
    rollback) rollback "$2" "$3" ;;
    start | status | stop | restart | pause | resume | logs) control "$1" "$2" "$3" ;;
    *) stop "host.sh takes check, activate, kept, rollback or a word of control.sh" ;;
  esac
}
main "$@" < /dev/null
`.replaceAll("\\${", "${");
