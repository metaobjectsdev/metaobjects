// What every pack's control.sh shares: the words it takes, the sentences it answers with and its
// exit codes. How a host does each word is the pack's own; this module only keeps the answers alike.
//
// Exit 0: running and healthy, or the word worked. 1: not. 2: wrong use, or this host cannot do it.

export const FILE_CONTROL = "control.sh";

/** How many lines `logs` shows. */
export const CONTROL_LOG_LINES = 200;

/** A process name a pack may put in a script, a unit's name or a service's: nothing a shell, a path or a line of a file reads. */
export const CONTROL_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

/** What a stopped app does next, in the script's answer and in each README. */
export const STAYS_STOPPED = 'It stays stopped, also after a reboot, until "start" or the next deploy.';

const VERBS = "start|stop|restart|status|logs";

/** The usage text, `before` being the words that come ahead of the verb: `bash control.sh ` or with an environment. */
export const controlUsage = (before: string, what: string): string =>
  `usage: ${before}start|stop|restart|status [<${what}>]\n       ${before}logs [<${what}>] [--follow]`;

/** Reads the verb, one name and --follow into `verb`, `process` and `follow`. `usage` is a function the script defines. */
export const CONTROL_ARGS_SH: readonly string[] = `verb="\${1:-}" process="" follow=""
case "$verb" in ${VERBS}) shift ;; *) usage ;; esac
while [ $# -gt 0 ]; do
  case "$1" in
    --follow) [ "$verb" = logs ] || usage; follow=1 ;;
    "" | -*) usage ;;
    *) [ -z "$process" ] || usage; process="$1" ;;
  esac
  shift
done`.split("\n");

/** Prints one line of an answer. A time is in UTC, so it reads the same on every host. */
export const CONTROL_ROW_SH: readonly string[] = `row() { # <process> <state> <detail>
  printf '  %-*s  %-9s  %s\\n' "$width" "$1" "$2" "$3" | sed 's/ *$//'
}`.split("\n");

/** `row`, and `ending` for a host whose processes this pack stops itself. */
export const CONTROL_ROWS_SH: readonly string[] = [...CONTROL_ROW_SH, ...`
# Says how a process ended once it was told to stop.
ending() { # <seconds it took> <its exit status, or - when that is not known> <the most it is given, or ->
  local limit=""
  [ "$3" = - ] || limit=" (limit $3 s)"
  case "$2" in
    0) echo "finished its work in $1 s$limit" ;;
    -) echo "ended in $1 s$limit" ;;
    137) echo "was cut off after $1 s$limit, before its work was finished" ;;
    143) echo "ended at the stop signal, in $1 s$limit" ;;
    *) echo "ended with status $2, in $1 s$limit" ;;
  esac
}`.split("\n")];
