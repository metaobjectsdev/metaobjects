// deploy.sh's health checks. They run on the machine Docker runs on, against the published port,
// because an image need not hold curl, wget or a shell command that could ask from inside.
import { LOOPBACK } from "./constants.js";

/** Finds the machine whose loopback address holds the published ports, before anything is changed. */
export const DOCKER_HOST_SH: readonly string[] = `# A health page is asked on the machine Docker runs on, where its port is open on ${LOOPBACK}: this one, or the one
# Docker is reached on over ssh. The image needs no program for it.
docker_at="$(docker context inspect --format '{{.Endpoints.docker.Host}}')"
on_docker_host() { # <command> <argument>...
  # shellcheck disable=SC2029 # quoted here for the shell there
  case "$docker_at" in
    ssh://*) ssh -n "$docker_at" "$(printf '%q ' "$@")" ;;
    *) "$@" ;;
  esac
}
case "$docker_at" in
  tcp://${LOOPBACK}:* | tcp://localhost:*) ;;
  tcp://*)
    echo "$name: Docker is reached at $docker_at, and nothing can ask a health page there: use DOCKER_HOST=ssh://<host>" >&2
    exit 1
    ;;
esac
on_docker_host sh -c 'command -v curl' >/dev/null || {
  echo "$name: the machine Docker runs on has no curl, which asks each service's health page" >&2
  exit 1
}`.split("\n");

/** Waits for one service, and names it when it does not come up in time. The script gives `name` and `compose`, which runs docker compose on its project. `steady` is how long a process with no check has to stay up. */
export const healthySh = (steady: number): readonly string[] => `# Each running copy of a service, one a line: its container and when that started.
running() { # <service>
  compose ps --quiet "$1" | while read -r id; do
    docker inspect --format '{{if eq .State.Status "running"}}{{.Id}} {{.State.StartedAt}}{{end}}' "$id" 2>/dev/null || true
  done | sed '/^$/d'
}

# The HTTP status one copy answers with, or nothing.
answer() { # <container> <port> <path>
  local at
  at="$(docker port "$1" "$2/tcp" 2>/dev/null)" || return 0
  at="\${at%%$'\\n'*}"
  on_docker_host curl --silent --noproxy '*' --max-time 5 --output /dev/null --write-out '%{http_code}' "http://${LOOPBACK}:\${at##*:}$3" || true
}

# Waits until every copy of a service answers 2xx on its health page, passes its container healthcheck (cmd), or, with -, stays up ${steady} seconds.
healthy() { # <service> <copies> <seconds it may take> <port, cmd, or -> <path>
  local deadline=$((SECONDS + $3)) since=$SECONDS state last="" id code="" up
  while :; do
    state="$(running "$1")"
    [ "$state" = "$last" ] || since=$SECONDS
    last="$state"
    if [ "$(grep -c . <<<"$state")" -ge "$2" ]; then
      if [ "$4" = - ]; then
        [ $((SECONDS - since)) -lt ${steady} ] || return 0
      elif [ "$4" = cmd ]; then
        up=1
        while read -r id _; do
          code="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$id" 2>/dev/null || true)"
          [ "$code" = healthy ] || { up="" && break; }
        done <<<"$state"
        # The same containers are still there, so it was they that passed.
        [ -z "$up" ] || [ "$(running "$1")" != "$state" ] || return 0
      else
        up=1
        while read -r id _; do
          code="$(answer "$id" "$4" "$5")"
          case "$code" in 2??) ;; *) up="" && break ;; esac
        done <<<"$state"
        # The same containers are still there, so it was they that answered.
        [ -z "$up" ] || [ "$(running "$1")" != "$state" ] || return 0
      fi
    fi
    if [ "$SECONDS" -ge "$deadline" ]; then
      [ "$code" != 000 ] || code=""
      if [ "$4" = - ]; then
        echo "$name: service $1 did not stay up for ${steady} seconds within $3 seconds" >&2
      elif [ "$4" = cmd ]; then
        echo "$name: service $1 was not healthy within $3 seconds (healthcheck: \${code:-none})" >&2
      else
        echo "$name: service $1 was not healthy within $3 seconds (GET $5 on port $4: \${code:-no answer})" >&2
      fi
      compose logs --no-color --tail 20 "$1" >&2 || true
      return 1
    fi
    sleep 1
  done
}`.split("\n");
