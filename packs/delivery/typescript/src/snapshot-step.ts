// The last step of a generated deploy script: send the metadata snapshot to the server the
// settings name (`snapshotServer`), once the deployment has succeeded. This module owns the whole
// step, its settings and its shell text; the packs that write a deploy script only place it.
// docs/features/metadata-snapshot-format.md ("Sending a snapshot") states what it does.
//
// The step never fails a deployment: whatever goes wrong is one warning. The token is read from the
// environment, or by keys-axi where its store says so (secret-reader.ts), in one inner shell, and
// reaches curl on its input, so it is never in the script, in a process's arguments or in anything
// printed.

import {
  TYPE_SYSTEM,
  topLevelNodeOf,
  type MetaData,
} from "@metaobjectsdev/metadata";
import { resolveSnapshotStore, type Settings } from "@metaobjectsdev/sdk";
import { relative, resolve, sep } from "node:path";
import { READER_KEYS_AXI, fileKeyOf, fileKeysReadme, readableKey, secretPlace, type SecretPlace } from "./secret-reader.js";
import { ownerOf } from "./stamp.js";

/** How long one try to send may take, in seconds. */
export const SNAPSHOT_SEND_SECONDS = 10;
/** How often a send is tried again after a connection failure, a time limit or a 5xx answer. */
export const SNAPSHOT_RETRIES = 2;
/** How long `meta metadata-snapshot` may take to write the file, in seconds. */
const WRITE_SECONDS = 60;
/** How long reading the key and every try to send may take together, in seconds. */
const SEND_TOTAL_SECONDS = 60;

/** The settings name a snapshot server the deploy scripts cannot send to. */
export class SnapshotServerError extends Error {
  override readonly name = "SnapshotServerError";
}

/** What a script deployed, and the shell words that say from where. */
export interface SnapshotCall {
  /** The project's directory from where the call stands, as a shell word. */
  readonly root: string;
  /** The deployed nodes: each system they belong to has a snapshot of its own. */
  readonly deployed: readonly MetaData[];
  readonly environment: MetaData;
  /** The deployed commit and version, as shell words that may expand to nothing. */
  readonly commit: string;
  readonly version: string;
  /** A shell word that says why the snapshot must not be sent, or expands to nothing. */
  readonly refusal?: string;
}

/** The sending step, as a deploy script takes it. */
export interface SnapshotStep {
  /** Where the snapshot goes. */
  readonly address: string;
  /** What the step does, for the script's own list of steps and a README. */
  readonly summary: string;
  /** What the step needs on the machine that deploys. */
  readonly needs: string;
  /** The same, for a README. */
  readonly neededTools: string;
  /** The definition of `send_snapshot`, to stand before the deployment's own steps. */
  readonly definition: readonly string[];
  /** The last statements of the script, one for each system it deployed: each always exits 0. */
  calls(send: SnapshotCall): string[];
}

/** The sending step the settings ask for, or undefined when they name no server. */
export function snapshotStep(settings: Settings): SnapshotStep | undefined {
  const server = settings.data.snapshotServer;
  if (server === undefined) return undefined;
  const { address, loopback } = serverAddress(server.address);
  const place = tokenPlace(settings, server.key);
  if (!readableKey(place)) {
    throw new SnapshotServerError(`snapshotServer.key is "${server.key}": give the name the token is kept under, one a shell can read (letters, digits and _) and the scripts do not use themselves`);
  }
  const keysAxi = place.reader === READER_KEYS_AXI;
  const file = fileKeysReadme([place])[0];
  return {
    address,
    summary: `sends the metadata snapshot to ${address} (a failure here is a warning, never a failed deployment)`,
    needs: keysAxi ? "to send the snapshot, meta, keys-axi and curl" : `to send the snapshot, meta, curl and ${server.key} in ${file === undefined ? "the environment" : `the private file of store ${place.store}`}`,
    neededTools: `\`meta\` (from the project's \`node_modules\` or the path), ${keysAxi ? "`keys-axi` with an identity that may read the token, and `curl`" : file !== undefined ? `\`curl\`, and the server's token, ${file}` : `\`curl\`, and the server's token in the environment variable \`${server.key}\``}`,
    definition: definition(address, loopback, place),
    calls: ({ root, deployed, environment, commit, version, refusal }) =>
      [...new Set(deployed.map(topLevelNodeOf))].filter((n) => n.type === TYPE_SYSTEM).map((system) => `send_snapshot ${[root, word(system.name), word(ownerOf(system)?.name ?? ""), word(environment.resolutionKey()), commit, version, ...(refusal === undefined ? [] : [refusal])].join(" ")} || true`),
  };
}

/**
 * The project's directory as seen from `dir` of the output directory: what a script written there
 * climbs to run `meta`. A generator passes its run's own `projectRoot` and `outDir`, so the answer
 * is the same when `meta verify --codegen` writes into a throwaway tree.
 */
export function projectDirFrom(run: { readonly projectRoot?: string; readonly config: { readonly outDir: string } }, dir = ""): string {
  const project = resolve(run.projectRoot ?? ".");
  return relative(resolve(project, run.config.outDir, dir), project).split(sep).join("/") || ".";
}

/** The address as one URL every reader takes the same way: https, or http to this machine alone. */
function serverAddress(given: string): { address: string; loopback: boolean } {
  const refuse = (why: string): never => {
    throw new SnapshotServerError(`snapshotServer.address ${why}`);
  };
  if (!URL.canParse(given)) return refuse("is not a URL: give the full https address the server receives snapshots at");
  const url = new URL(given);
  // Before anything that quotes the address: a password is never repeated.
  if (url.username !== "" || url.password !== "") return refuse("holds a user name or password: keep the token in a store and name its key in snapshotServer.key");
  if (url.hash !== "") return refuse(`"${given}" has a #fragment, which is never sent to a server`);
  const loopback = url.hostname === "localhost" || url.hostname === "[::1]" || /^127(\.\d+){3}$/.test(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    return refuse(`"${given}" is not an https address: the token would travel unprotected (http is accepted for a loopback host only)`);
  }
  return { address: url.href, loopback };
}

/** Where the script reads the token. */
function tokenPlace(settings: Settings, key: string): SecretPlace {
  const store = resolveSnapshotStore(settings);
  if (store === undefined) {
    throw new SnapshotServerError("snapshotServer names no store, and the settings have no secrets.default: name the store that keeps the token");
  }
  const place = secretPlace(store, key);
  if ("problem" in place) throw new SnapshotServerError(place.problem);
  return place;
}

/** A word for bash: bare when safe, else single-quoted. */
function word(s: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`;
}

function definition(address: string, loopback: boolean, place: SecretPlace): string[] {
  const { key } = place;
  // keys-axi starts the inner shell with the key in its environment; without it, the script's own has it.
  const keysAxi = place.reader !== READER_KEYS_AXI ? undefined : {
    found: `
  keys_axi="\${KEYS_AXI:-$(command -v keys-axi || echo "$HOME/.local/bin/keys-axi")}"
  command -v "$keys_axi" >/dev/null || not_sent "keys-axi, which reads the server's token, is not installed"`,
    run: `"$keys_axi" run --project ${word(place.project)} --env ${word(place.env)} --only ${key} -- `,
    failed: word(`keys-axi could not read key ${key} (keys-axi project ${place.project}, environment ${place.env})`),
  };
  return `
# send_snapshot <project directory> <system> <organization> <environment> <commit> <version> [<why not>]
# The last step: sends the metadata snapshot of what was deployed. Whatever goes wrong here is one
# warning: the deployment has succeeded, and stays so.
send_snapshot() (
  set +eu
  address=${word(address)}
  what="the metadata snapshot of $2 in $4"
  not_sent() {
    printf 'warning: %s was not sent to %s: %s. The deployment itself succeeded.\\n' "$what" "$address" "\${1%.}" >&2
    exit 0
  }
  # limited <seconds> <command>...: 124 when the time is up, where the timeout command is installed
  limited() {
    if command -v timeout >/dev/null; then timeout -k 5 "$@"; else shift; "$@"; fi
  }
  [ -z "\${7:-}" ] || not_sent "$7"
  cd "$1" || not_sent "the project directory $1 is not there"
  meta="" dir="$PWD"
  while [ -z "$meta" ]; do
    [ ! -x "$dir/node_modules/.bin/meta" ] || meta="$dir/node_modules/.bin/meta"
    [ "$dir" != / ] || break
    dir="$(dirname "$dir")"
  done
  [ -n "$meta" ] || meta="$(command -v meta)" || not_sent "the meta command is not installed"
  command -v curl >/dev/null || not_sent "curl is not installed"${keysAxi?.found ?? fileKeyOf(place, "not_sent").map((l) => `\n${l === "" ? "" : `  ${l}`}`).join("")}
  work="$(mktemp -d)" || not_sent "no temporary directory could be made"
  trap 'rm -rf "$work"' EXIT

  args=(--application "$2" --environment "$4" --out "$work/snapshot.json")
  [ -z "$3" ] || args+=(--organization "$3")
  [ -z "$5" ] || args+=(--commit "$5")
  [ -z "$6" ] || args+=(--build-version "$6")
  limited ${WRITE_SECONDS} "$meta" metadata-snapshot "\${args[@]}" </dev/null >/dev/null 2>"$work/errors"
  status=$?
  [ "$status" != 124 ] || not_sent "meta metadata-snapshot did not finish within ${WRITE_SECONDS} seconds"
  if [ "$status" != 0 ] || [ ! -s "$work/snapshot.json" ]; then
    why="$(grep -m 1 '[^[:space:]]' "$work/errors" | tr -d '[:cntrl:]' | cut -c 1-300)"
    not_sent "meta metadata-snapshot failed: \${why:-exit status $status}"
  fi

  # The inner shell alone holds the token, and hands it to curl on its input.
  # shellcheck disable=SC2016 # the inner shell expands these
  answer="$(limited ${SEND_TOTAL_SECONDS} ${keysAxi?.run ?? ""}bash -c '
    set +x
    LC_ALL=C
    token="\${!1}"
    unset "$1"
    case "$token" in
      "") echo "snapshot: its token ${keysAxi === undefined ? `${key} is not ${place.reader !== READER_KEYS_AXI && place.file !== undefined ? "in the private file of its store" : "set in the environment"}` : "is empty or is not in the store"}"; exit ;;
      *[!A-Za-z0-9._~+/=-]*) echo "snapshot: its token holds a character a bearer token cannot have"; exit ;;
    esac
    for try in ${Array.from({ length: SNAPSHOT_RETRIES + 1 }, (_, i) => i).join(" ")}; do
      sleep "$try"
      code="$(printf "header = \\"Authorization: Bearer %s\\"\\n" "$token" |
        curl -q --config - --silent --globoff${loopback ? ' --noproxy "*"' : ""} --max-time ${SNAPSHOT_SEND_SECONDS} --output /dev/null --write-out "%{http_code}" \\
          --header "Content-Type: application/json" --data-binary "@$2" "$3")"
      status=$?
      case "$code" in
        2??) echo "snapshot: sent"; exit ;;
        5??) why="the server answered $code"; continue ;;
        [34]??) echo "snapshot: the server answered $code"; exit ;;
      esac
      case "$status" in
        28) why="no answer within ${SNAPSHOT_SEND_SECONDS} seconds" ;;
        5|6|7|16|35|52|55|56|92) why="the server could not be reached (curl exit status $status)" ;;
        *) echo "snapshot: curl failed with exit status $status"; exit ;;
      esac
    done
    echo "snapshot: $why, tried ${SNAPSHOT_RETRIES + 1} times"
  ' snapshot ${key} "$work/snapshot.json" "$address" </dev/null 2>/dev/null)"
  status=$?
  case "$answer" in
    *"snapshot: sent"*) echo "sent $what to $address" ;;
    *"snapshot: "*)
      why="\${answer##*snapshot: }"
      not_sent "\${why%%$'\\n'*}"
      ;;
    *)
      [ "$status" != 124 ] || not_sent "reading its token and sending did not finish within ${SEND_TOTAL_SECONDS} seconds"
      not_sent ${keysAxi?.failed ?? '"sending it ended with exit status $status"'}
      ;;
  esac
)
`.split("\n").slice(1, -1);
}
