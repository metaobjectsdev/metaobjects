// The bodies of a host resource's scripts (plan row HS3): provision.sh (runs where the repository
// is), its host.sh (runs on the host, from a copy of the resource's directory) and backup.sh (kept
// on the host, run by the backup timer and by an app's deployment before it migrates). What
// differs per resource is the block of variables the tree writes above each. In these templates a
// shell `\${` is written with its backslash, and a bare one is this module's.
import { BACKUP_SCRIPT, BACKUPS_DIR, DATA_DIR, ENV_FILE, HOST_LOCAL, LOOPBACK } from "./constants.js";

export const PROVISION_SH = String.raw`
set -euo pipefail

say() { printf '%s: %s\n' "$NAME" "$*"; }

# Runs one command on the host, its input and output passed through, as root when the units are the system's.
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
}

main() {
  local here
  here="$(cd "$(dirname "$0")" && pwd)"
  if [ "$SCOPE" = system ] && [ "$(on_host id -u)" != 0 ]; then as_root="sudo -n "; fi
  say "provisioning on $HOST"
  # This directory goes to the host as one archive; host.sh runs there from a copy, removed after.
  # shellcheck disable=SC2016 # the host's shell expands these
  tar -czf - -C "$here" --exclude=README.md --exclude=provision.sh . |
    on_host bash -c 'set -e; d="$(mktemp -d)"; trap "rm -rf \"\$d\"" EXIT; tar -xzf - --no-same-owner -C "$d"; bash "$d/host.sh" "$d" < /dev/null'
}

main
`.replaceAll("\\${", "${");

export const RESOURCE_HOST_SH = String.raw`
set -euo pipefail

say() { printf '%s: %s\n' "$NAME" "$*"; }
stop() { printf '%s: %s\n' "$NAME" "$*" >&2; exit 1; }

here="$1" # the copy of the resource's directory provision.sh sent
if [ "$SCOPE" = system ]; then
  [ "$(id -u)" -eq 0 ] || stop "system units need root"
  units=/etc/systemd/system
  systemctl() { command systemctl "$@"; }
  systemd_run() { command systemd-run "$@"; }
else
  [ "$(id -u)" -ne 0 ] || stop "user units belong to an account: run this as that account, not as root"
  export XDG_RUNTIME_DIR="\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
  units="$HOME/.config/systemd/user"
  systemctl() { command systemctl --user "$@"; }
  systemd_run() { command systemd-run --user "$@"; }
fi
# shellcheck disable=SC2088 # the settings' own spelling of the account's home, not a path to expand
case "$INSTALL_ROOT" in
  "~/"*) root="$HOME/\${INSTALL_ROOT#"~/"}" ;;
  *) root="$INSTALL_ROOT" ;;
esac
dir="$root/$NAME"

# Installs a file only when its content differs, so that running this again changes nothing.
changed=""
put() { # <file> <mode> <destination>
  if ! cmp -s "$1" "$3"; then
    install -m "$2" "$1" "$3"
    changed=1
  fi
}

# psql as the cluster's administrator, over the host's local socket.
pg() {
  if [ "$SCOPE" = system ]; then
    runuser -u "$ADMIN" -- psql -X -q -v ON_ERROR_STOP=1 -p "$PORT" -d postgres "$@"
  else
    psql -X -q -v ON_ERROR_STOP=1 -p "$PORT" -U "$ADMIN" -d postgres "$@"
  fi
}

# One variable of an app's ${ENV_FILE}, read by systemd itself: the value the app's unit is given.
app_value() { # <file> <name>
  systemd_run --quiet --wait --pipe --collect --property=EnvironmentFile="$1" /usr/bin/env printenv "$2" 2>/dev/null || true
}

# The database in the cluster already on the host: what the model grants, and each login's password.
postgres() {
  local tool entry login app variable file value
  for tool in psql pg_dump; do command -v "$tool" >/dev/null || stop "the host has no $tool"; done
  [ "$SCOPE" != system ] || command -v runuser >/dev/null || stop "the host has no runuser"
  pg -c 'SELECT 1' >/dev/null || stop "no PostgreSQL cluster on this host answers on port $PORT to $ADMIN over its local socket"
  say "creating what is missing of database $DATABASE: its roles, schemas and grants"
  pg < "$here/$DATABASE.sql"
  for entry in "\${LOGINS[@]}"; do
    read -r login app variable <<<"$entry"
    if [ "$app" = - ]; then
      say "note: no app on this host runs as $login, so its password is not set here: README.md says how to set it"
      continue
    fi
    file="$root/$app/${ENV_FILE}"
    value=""
    [ ! -f "$file" ] || value="$(app_value "$file" "$variable")"
    if [ -z "$value" ]; then
      say "note: $file does not set $variable, so the password of $login is not set: write it, then run provision.sh again"
      continue
    fi
    # A login that already logs in with it keeps its password as it is.
    if PGPASSWORD="$value" psql -X -q -w -h ${LOOPBACK} -p "$PORT" -U "$login" -d "$DATABASE" -c 'SELECT 1' >/dev/null 2>&1; then continue; fi
    say "setting the password of $login to $variable of $file"
    PASSWORD="$value" pg <<SQL
\\getenv pw PASSWORD
ALTER ROLE "$login" PASSWORD :'pw';
SQL
    PGPASSWORD="$value" psql -X -q -w -h ${LOOPBACK} -p "$PORT" -U "$login" -d "$DATABASE" -c 'SELECT 1' >/dev/null ||
      stop "$login still cannot log in to $DATABASE on ${LOOPBACK}:$PORT with its password: let pg_hba.conf accept a password login from there"
  done
}

# A directory, or a SQLite file in one, and the timer that backs it up.
files() {
  local unit
  mkdir -p "$dir/${DATA_DIR}"
  if [ -n "$OWNER" ]; then
    id "$OWNER" >/dev/null 2>&1 || stop "the host has no account $OWNER"
    chown "$OWNER:" "$dir/${DATA_DIR}"
  fi
  [ "$KIND" != sqlite ] || command -v sqlite3 >/dev/null || stop "the host has no sqlite3, which backs the file up"
  [ "$KIND" != sqlite ] || [ "$SCOPE" != system ] || command -v runuser >/dev/null || stop "the host has no runuser"
  if [ -d "$here/units" ]; then
    mkdir -p "$units"
    changed=""
    for unit in "$here/units"/*; do put "$unit" 644 "$units/\${unit##*/}"; done
    [ -z "$changed" ] || systemctl daemon-reload
    systemctl enable --quiet --now "$NAME-backup.timer"
  fi
}

umask 022
if [ -f "$here/${BACKUP_SCRIPT}" ]; then
  mkdir -p "$dir/${BACKUPS_DIR}"
  chmod 700 "$dir/${BACKUPS_DIR}"
  put "$here/${BACKUP_SCRIPT}" 755 "$dir/${BACKUP_SCRIPT}"
fi
case "$KIND" in
  postgres) postgres ;;
  *) files ;;
esac
say "provisioned: $dir"
`.replaceAll("\\${", "${");

export const BACKUP_SH = String.raw`
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
label="\${1:-scheduled}"
case "$label" in
  "" | *[!A-Za-z0-9._-]*) printf '%s: a backup is labelled with letters, digits, ".", "_" and "-"\n' "$NAME" >&2; exit 2 ;;
esac
cd /
umask 077
mkdir -p "$here/${BACKUPS_DIR}"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
out=""
stage=""
trap '[ -z "$out" ] || rm -f "$out.partial"; [ -z "$stage" ] || rm -rf "$stage"' EXIT
case "$KIND" in
  postgres)
    out="$here/${BACKUPS_DIR}/$DATABASE-$stamp-$label.dump"
    if [ "$SCOPE" = system ]; then
      runuser -u "$ADMIN" -- pg_dump -p "$PORT" -Fc "$DATABASE" > "$out.partial"
    else
      pg_dump -p "$PORT" -U "$ADMIN" -Fc "$DATABASE" > "$out.partial"
    fi
    ;;
  sqlite)
    if [ ! -f "$here/${DATA_DIR}/$FILE" ]; then
      printf '%s: %s does not exist yet, so there is nothing to back up\n' "$NAME" "$here/${DATA_DIR}/$FILE"
      exit 0
    fi
    out="$here/${BACKUPS_DIR}/$FILE-$stamp-$label"
    uid=0
    [ "$SCOPE" != system ] || uid="$(stat -L -c %u "$here/${DATA_DIR}/$FILE")"
    if [ "$uid" != 0 ]; then
      if ! owner="$(id -nu "$uid" 2>/dev/null)"; then
        printf '%s: %s belongs to user id %s, which has no name on this host\n' "$NAME" "$here/${DATA_DIR}/$FILE" "$uid" >&2
        exit 1
      fi
      stage="$(mktemp -d "$here/.backup.XXXXXX")"
      chown "$owner:" "$stage"
      runuser -u "$owner" -- sqlite3 "$here/${DATA_DIR}/$FILE" ".backup '$stage/backup'"
      chown 0:0 "$stage"
      if [ -L "$stage/backup" ] || [ ! -f "$stage/backup" ]; then
        printf '%s: backup did not write a regular file\n' "$NAME" >&2
        exit 1
      fi
      cat "$stage/backup" > "$out.partial"
      rm -rf "$stage"
      stage=""
    else
      sqlite3 "$here/${DATA_DIR}/$FILE" ".backup '$out.partial'"
    fi
    ;;
  volume)
    out="$here/${BACKUPS_DIR}/${DATA_DIR}-$stamp-$label.tar.gz"
    tar -czf "$out.partial" -C "$here/${DATA_DIR}" .
    ;;
esac
mv "$out.partial" "$out"
printf '%s: backed up to %s\n' "$NAME" "$out"
# Keeps backups written in the last $BACKUP_DAYS days, and always the newest one.
newest="\${out##*/}"
find "$here/${BACKUPS_DIR}" -maxdepth 1 -type f ! -name '*.partial' -mmin "+$((BACKUP_DAYS * 1440))" -printf '%f\n' |
  while read -r old; do [ "$old" = "$newest" ] || rm -f "$here/${BACKUPS_DIR}/$old"; done
`.replaceAll("\\${", "${");

/** RESOURCE_HOST_SH's note for a login no file here has the password of, and what stands there when an app loads one itself. */
export const NO_LOGIN_APP = `      say "note: no app on this host runs as $login, so its password is not set here: README.md says how to set it"
`;
export const LOADED_LOGIN = `      if [ "$variable" = - ]; then
  ${NO_LOGIN_APP}      else
        say "note: $variable loads the password of $login from its key store when it starts, so it is not set here: README.md says how to set it"
      fi
`;
