// control.sh: start, stop, restart, pause, resume, status and logs of what deploy.sh deployed. It finds the
// project's containers by the labels Compose gives them and never asks Compose to create one, so
// it needs none of compose.yaml's variables and never touches a database or cache.
import { CONTROL_ARGS_SH, CONTROL_LOG_LINES, CONTROL_ROWS_SH, NOTHING_PAUSABLE, STAYS_STOPPED } from "@metaobjectsdev/pack-delivery";
import { DOCKER_HOST_SH, HEALTHY_SH } from "./health.js";
import { HELD_LABEL, PAUSED_LABEL, PAUSE_SH } from "./pause.js";

/** One line of the table control.sh reads. */
export interface ControlledService {
  readonly kind: "service" | "job";
  readonly service: string;
  readonly copies: number;
  /** The restart rule to put back after a stop, or `-` when Docker keeps a stop by itself. */
  readonly restart: string;
  /** The seconds the model gives it to finish. */
  readonly limit?: number;
  /** How long it may take to be healthy, and the page that says so. */
  readonly seconds: number;
  readonly page?: { readonly port: number; readonly path: string };
  readonly pausable: boolean;
}

const rowOf = (s: ControlledService): string =>
  [s.kind, s.service, s.copies, s.restart, s.limit ?? "-", s.seconds, s.page?.port ?? "-", s.page?.path ?? "-"].join(" ");

/** control.sh from its usage on; the caller sets `name` and `target` above it. */
export function controlBody(services: readonly ControlledService[], usage: string): string[] {
  const pages = services.some((s) => s.page !== undefined);
  const marked = (kind: string): string => services.filter((s) => s.kind === kind && s.pausable).map((s) => s.service).join(" ");
  return [
    `usage() { printf '%s\\n' ${usage} >&2; exit 2; }`,
    ...CONTROL_ARGS_SH,
    ...HEAD.split("\n").flatMap((l) => (l === "@SERVICES@" ? services.map(rowOf) : [l.replace("@MARKED@", marked("service")).replace("@MARKED_JOBS@", marked("job"))])),
    ...PAUSE_SH,
    '[ "$verb" = logs ] || read_pause',
    ...CONTROL_ROWS_SH,
    ...STOP_AND_LOGS.split("\n"),
    // A host control.sh cannot work with is exit 2; to deploy.sh it is a failed deploy.
    ...(pages ? DOCKER_HOST_SH.map((l) => l.replace("exit 1", "exit 2")) : []),
    "",
    ...HEALTHY_SH,
    ...LOOK_AND_START.split("\n"),
  ];
}

const HEAD = String.raw`
refuse() { printf '%s: %s\n' "$name" "$*" >&2; exit 2; }
fail() { printf '%s: %s\n' "$name" "$*" >&2; exit 1; }

# Compose reads the file of the directory it is run in, and compose.yaml stops it while a variable is unset.
unset COMPOSE_FILE
cd /
compose() { docker compose --project-name "$name" "$@"; }

# Each service: <service or job> <name> <copies> <restart rule to put back, or -> <seconds it is given to finish, or ->
# <seconds it may take to be healthy> <port of its health page, or -> <the page>
services="$(cat <<'SERVICES'
@SERVICES@
SERVICES
)"
# What the model marks @pausable: the services pause holds, and the jobs it cannot hold, since nothing here starts them.
marked="@MARKED@" marked_jobs="@MARKED_JOBS@"
if [ -n "$process" ]; then
  chosen=""
  while read -r kind service rest; do
    [ "$service" != "$process" ] || chosen="$kind $service $rest"
  done <<<"$services"
  [ -n "$chosen" ] || refuse "there is no process $process here: $(cut -d' ' -f2 <<<"$services" | paste -sd' ' -)"
else
  chosen="$services"
fi
width=7
while read -r _ service _; do [ "\${#service}" -le "$width" ] || width="\${#service}"; done <<<"$chosen"

docker version >/dev/null || fail "Docker does not answer"
[ "$verb" = logs ] || printf '%s on %s\n' "$name" "$target"

# The containers of a service, one id a line; of a job, its runs in hand.
containers() { # <service or job> <name>
  local which=(--all --filter label=com.docker.compose.oneoff=False)
  [ "$1" = service ] || which=(--filter label=com.docker.compose.oneoff=True)
  docker ps --quiet --no-trunc "\${which[@]}" --filter "label=com.docker.compose.project=$name" --filter "label=com.docker.compose.service=$2"
}
`.replaceAll("\\${", "${");

const STOP_AND_LOGS = String.raw`
# Stops one service, or a job's run in hand, and says how it ended.
stop_one() { # <service or job> <name> <restart rule, or -> <seconds it is given, or ->
  local ids id code=0 ended status="" waiting
  SECONDS=0
  ids="$(containers "$1" "$2")"
  # Docker starts an "always" container again after a reboot, even one stopped by hand.
  for id in $ids; do
    [ "$(docker inspect --format '{{.HostConfig.RestartPolicy.Name}}' "$id")" != always ] || docker update --restart unless-stopped "$id" >/dev/null || code=1
  done
  # Docker starts an on-failure container again after a reboot when it ended with an error, even one stopped by hand.
  if [ "$3" != - ] && [ -n "$ids" ]; then docker update --restart no $ids >/dev/null || code=1; fi
  ids="$(for id in $ids; do docker inspect --format '{{if or .State.Running .State.Restarting}}{{.Id}}{{end}}' "$id"; done | sed '/^$/d')"
  if [ -z "$ids" ]; then
    if [ "$1" = job ]; then row "$2" idle "no run was in hand"; else row "$2" "$stopped_as" "it was not running"; fi
    return "$code"
  fi
  # Asked before the stop: a job's container is removed as soon as it ends.
  docker wait $ids > "$work/$2:ended" 2>/dev/null &
  waiting=$!
  docker stop $ids >/dev/null || { kill "$waiting" 2>/dev/null; row "$2" running "Docker could not stop it"; return 1; }
  wait "$waiting" || true
  while read -r ended; do
    [ "$ended" = 137 ] || [ "\${status:-0}" = 0 ] || continue
    [ "$status" = 137 ] || status="$ended"
  done < "$work/$2:ended"
  row "$2" "$stopped_as" "$(ending "$SECONDS" "\${status:--}" "$4")"
  return "$code"
}

# Stops what is chosen. Each is told at the same moment, and answers in its own time.
stop_chosen() {
  local kind service rule limit pid pids="" code=0
  work="$(mktemp -d)"
  trap 'rm -rf "\${work:?}"' EXIT
  while read -r kind service _ rule limit _ <&3; do
    stop_one "$kind" "$service" "$rule" "$limit" > "$work/$service" 3<&- &
    pids="$pids $service:$!"
  done 3<<<"$chosen"
  for pid in $pids; do
    wait "\${pid##*:}" || code=1
    cat "$work/\${pid%:*}"
  done
  return "$code"
}

# The rows of the services a pause holds.
held_rows() {
  local kind service rest
  while read -r kind service rest; do
    [ "$kind" = job ] || ! is_held "$service" || echo "$kind $service $rest"
  done <<<"$services"
}

stopped_as=stopped
footer() { [ -z "$paused" ] || echo "Paused $(since "$paused"). To continue: bash control.sh resume"; }

case "$verb" in
  pause)
    [ -n "$marked$marked_jobs$paused" ] || refuse "${NOTHING_PAUSABLE}"
    not_held="" code=0
    for service in $marked_jobs; do
      not_held="$not_held$name: $service is not held: this Compose project does not start it on its schedule. Stop whatever starts it by hand."$'\n'
      code=1
    done
    if [ -z "$marked$paused" ]; then printf '%sNothing was changed.\n' "$not_held" >&2; exit 2; fi
    if [ -n "$paused" ]; then
      echo "already paused $(since "$paused")"
    else
      for service in $marked; do
        [ -n "$(containers service "$service")" ] || fail "$service has no container: run deploy.sh first"
      done
      # Made before anything stops: a pause that is cut off here is one that status shows and pause can finish.
      docker volume create --label "${PAUSED_LABEL}=$(date -u +%Y-%m-%dT%H:%M:%SZ) $(id -un)" --label "${HELD_LABEL}=$marked" "$pause_volume" >/dev/null ||
        fail "Docker cannot record the pause in a volume, so nothing was stopped"
      read_pause
      [ -n "$paused" ] || fail "Docker did not keep the pause in the volume $pause_volume, so nothing was stopped"
    fi
    chosen="$(held_rows)"
    [ -n "$chosen" ] || fail "this release has none of the processes the pause holds"
    stopped_as=paused
    held_all=1
    stop_chosen || held_all=""
    printf '%s' "$not_held" >&2
    [ -n "$held_all" ] || fail "not everything is held: bash control.sh status says what still runs"
    footer
    exit "$code"
    ;;
  resume)
    if [ -z "$paused" ]; then echo "not paused"; exit 0; fi
    chosen="$(held_rows)"
    # Before the record goes: what cannot be started stays paused.
    while read -r _ service _ <&3; do
      [ -z "$service" ] || [ -n "$(containers service "$service")" ] || fail "$service has no container, so it is still paused: run deploy.sh first"
    done 3<<<"$chosen"
    docker volume rm "$pause_volume" >/dev/null || fail "Docker cannot remove the volume $pause_volume, so it is still paused"
    paused="" held=""
    if [ -z "$chosen" ]; then echo "resumed: this release has none of the processes the pause held"; exit 0; fi
    verb=start
    ;;
  start | restart)
    free="" kept=""
    while read -r kind service rest; do
      if [ "$kind" = service ] && is_held "$service"; then kept="$kept $service"; else free="$free$kind $service $rest"$'\n'; fi
    done <<<"$chosen"
    if [ -n "$kept" ]; then
      grep -q '^service ' <<<"$free" || refuse "\${process:-everything here} is paused $(since "$paused"): bash control.sh resume"
      for service in $kept; do row "$service" paused "$(since "$paused")"; done
      chosen="\${free%$'\n'}"
    fi
    ;;
  stop)
    found="" missing="" stopped=""
    while read -r kind service _ <&3; do
      if [ -n "$(containers "$kind" "$service")" ]; then found=1; elif [ "$kind" = service ]; then missing=1; fi
      [ "$kind" = job ] || stopped=1
    done 3<<<"$chosen"
    [ -n "$found" ] || [ -z "$missing" ] || fail "there is no container: run deploy.sh first"
    code=0
    stop_chosen || code=1
    if [ "$code" = 0 ] && [ -n "$stopped" ]; then echo '${STAYS_STOPPED}'; fi
    exit "$code"
    ;;
  logs)
    all=()
    while read -r kind service _ <&3; do
      if [ -n "$process" ] && [ "$kind" = job ]; then
        ids="$(containers job "$service")"
        [ -n "$ids" ] || fail "no run of $service is in hand, and a finished one keeps no log here"
        docker logs --tail ${CONTROL_LOG_LINES} \${follow:+--follow} "$(head -n 1 <<<"$ids")"
        exit
      fi
      [ "$kind" = job ] || [ -z "$(containers service "$service")" ] || all+=("$service")
    done 3<<<"$chosen"
    [ "\${#all[@]}" -gt 0 ] || fail "there is no container: run deploy.sh first"
    compose logs --tail ${CONTROL_LOG_LINES} \${follow:+--follow} "\${all[@]}"
    exit
    ;;
esac
`.replaceAll("\\${", "${");

const LOOK_AND_START = String.raw`
# "2026-12-24T17:43:02.1Z" to the minute.
when() { printf '%s %s UTC' "\${1%%T*}" "$(cut -c12-16 <<<"$1")"; }

releases="" nl=$'\n'
# Prints one service as it is. Succeeds when each copy of it runs and is healthy, when a pause holds it and none runs,
# or when a job has nothing in hand.
report() { # <service or job> <name> <copies> <restart rule> <limit> <seconds> <port or -> <path>
  local ids id facts state started health status up=0 since="" code said="" version=""
  ids="$(containers "$1" "$2")"
  if [ -z "$ids" ]; then
    if [ "$1" = job ]; then row "$2" idle "nothing here starts it on a schedule"; return 0; fi
    row "$2" stopped "there is no container: run deploy.sh"
    return 1
  fi
  for id in $ids; do
    facts="$(docker inspect --format '{{.State.Status}} {{.State.StartedAt}} {{.State.ExitCode}} {{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}' "$id")"
    read -r state started status health <<<"$facts"
    # The image's version is its own only when build.sh built it; else it may be its base image's.
    [ -n "$version" ] || version="$(docker inspect --format '{{if index .Config.Labels "dev.metaobjects.model"}}{{index .Config.Labels "org.opencontainers.image.version"}}{{end}}' "$id")"
    [ -n "$version" ] || version="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$id" | sed -n 's/^RELEASE_VERSION=//p')"
    case "$state" in
      running) up=$((up + 1)) since="since $(when "$started")" ;;
      restarting) said="Docker is starting it again: it ended with status $status"; continue ;;
      *) [ "$status" = 0 ] || [ "$status" = 143 ] || [ "$status" = 137 ] || said="it ended with status $status"; continue ;;
    esac
    if [ "$7" != - ]; then
      code="$(answer "$id" "$7" "$8")"
      case "$code" in 2??) health=ok ;; "" | 000) health="no answer" ;; *) health="answers $code" ;; esac
    fi
    case "$health" in
      -) ;;
      healthy | ok) [ -n "$said" ] || said="health ok" ;;
      *) said="health: $health" up=$((up - 1)) ;;
    esac
  done
  releases="$releases$(row release "\${version:-unknown}" "$2")$nl"
  if [ "$1" = service ] && is_held "$2"; then
    case "$since$said" in
      *since* | Docker*) row "$2" running "but the pause says stopped"; return 1 ;;
      *) row "$2" paused "$(since "$paused")"; return 0 ;;
    esac
  fi
  if [ -z "$since" ]; then
    case "$said" in Docker*) row "$2" starting "$said" ;; *) row "$2" stopped "$said" ;; esac
    return 1
  fi
  if [ "$1" = service ] && [ "$3" -gt 1 ]; then since="$since  $up of $3 copies"; fi
  row "$2" running "$since\${said:+  $said}"
  [ "$1" = job ] || [ "$up" -ge "$3" ]
}

code=0
if [ "$verb" != status ]; then
  ids=""
  while read -r kind service _ rule _ <&3; do
    [ "$kind" = service ] || continue
    found="$(containers service "$service")"
    [ -n "$found" ] || fail "$service has no container: run deploy.sh first"
    if [ "$rule" != - ]; then docker update --restart "$rule" $found >/dev/null || code=1; fi
    ids="$ids $found"
  done 3<<<"$chosen"
  [ -n "$ids" ] || refuse "a job is not a process to $verb: run it once with docker compose run --rm \${process:-<job>}"
  docker "$verb" $ids >/dev/null || code=1
  while read -r kind service copies _ _ seconds port path <&3; do
    [ "$kind" = job ] || healthy "$service" "$copies" "$seconds" "$port" "$path" || code=1
  done 3<<<"$chosen"
fi
while read -r kind service copies rule limit seconds port path <&3; do
  report "$kind" "$service" "$copies" "$rule" "$limit" "$seconds" "$port" "$path" || code=1
done 3<<<"$chosen"
if [ "$verb" = status ]; then
  [ -n "$releases" ] || releases="$(row release unknown "")$nl"
  printf '%s' "$releases"
fi
footer
exit "$code"
`.replaceAll("\\${", "${");
