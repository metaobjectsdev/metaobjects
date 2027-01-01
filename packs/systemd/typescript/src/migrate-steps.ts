// What an app does around its database change, when its settings say so: scripts of its own before and after the
// migration, and a rollback that refuses when the database has changes the older release does not know.
//
// Each is off unless it is set. `stepsOnHost` adds the host's half to host.sh, so an app without them keeps its file.
import { ROLLBACK_SECTION } from "@metaobjectsdev/pack-delivery";
import {
  APPLIED_MIGRATIONS_FILE,
  APP_SETTING_AFTER_MIGRATE,
  APP_SETTING_APPLIED_MIGRATIONS,
  APP_SETTING_BEFORE_MIGRATE,
  APP_SETTING_KNOWN_MIGRATIONS,
  APP_SETTING_MIGRATE,
  KNOWN_MIGRATIONS_FILE,
  MIGRATE_STEPS_FILE,
  RELEASE_DIR,
  UNKNOWN_MIGRATIONS_FILE,
} from "./constants.js";

export const BEFORE = "before";
export const AFTER = "after";
export const APPLIED = "applied";
export const KNOWN = "known";

/** One script: when it runs, its place in the order, and its path in the repository. */
export interface Step {
  readonly when: typeof BEFORE | typeof AFTER;
  readonly place: number;
  readonly script: string;
}

export interface MigrateSteps {
  readonly scripts: readonly Step[];
  /** The commands that list the changes the database has, and the ones a release knows. */
  readonly lists?: { readonly applied: string; readonly known: string };
}

/** A unit and a shell command carry the path as it is, so it holds nothing either would read as more than a name. */
const SCRIPT = /^[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_.-]+)*$/;

export function migrateSteps(setting: (key: string) => unknown, invalid: (key: string, message: string) => void): MigrateSteps {
  const text = (key: string, give: string): string | undefined => {
    const value = setting(key);
    if (value === undefined || value === "") return undefined;
    if (typeof value !== "string" || value.trim() === "") {
      invalid(key, `give ${give}`);
      return undefined;
    }
    if (setting(APP_SETTING_MIGRATE) === undefined) {
      invalid(key, `it needs ${APP_SETTING_MIGRATE} beside it: without a command that changes the database there is nothing to run it around`);
      return undefined;
    }
    return value.trim();
  };
  const scripts = (key: string, when: Step["when"]): Step[] => {
    const paths = text(key, 'scripts of your repository, such as "scripts/close-shop.sh" (several have spaces between)')?.split(/\s+/) ?? [];
    return paths.map((script, i) => {
      if (!SCRIPT.test(script) || script.split("/").some((p) => p === "." || p === "..")) {
        invalid(key, `"${script}" is not the path of a script in your repository, spelled with letters, digits, ".", "_" and "-". Give a script, not a command: what it needs to know goes into the script`);
      } else if (paths.indexOf(script) !== i) invalid(key, `it names ${script} twice`);
      return { when, place: i + 1, script };
    });
  };
  const around = [...scripts(APP_SETTING_BEFORE_MIGRATE, BEFORE), ...scripts(APP_SETTING_AFTER_MIGRATE, AFTER)];
  const give = "a command that prints the name of each database change, one a line";
  const applied = text(APP_SETTING_APPLIED_MIGRATIONS, give);
  const known = text(APP_SETTING_KNOWN_MIGRATIONS, give);
  if (applied !== undefined && known === undefined) invalid(APP_SETTING_APPLIED_MIGRATIONS, `it needs ${APP_SETTING_KNOWN_MIGRATIONS} beside it: what a release knows, to compare with`);
  if (known !== undefined && applied === undefined) invalid(APP_SETTING_KNOWN_MIGRATIONS, `it needs ${APP_SETTING_APPLIED_MIGRATIONS} beside it: what the database has, to compare with`);
  return { scripts: around, ...(applied === undefined || known === undefined ? {} : { lists: { applied, known } }) };
}

/** The templated unit's name, without `@.service`. */
export const stepUnitName = (app: string, s: Step): string => `${app}-${s.when}-migrate-${s.place}`;
export const listUnitName = (app: string, which: typeof APPLIED | typeof KNOWN): string => `${app}-${which}-migrations`;

/** The lines of a release's record of its scripts. */
export const stepsFile = (app: string, steps: MigrateSteps): string[] => steps.scripts.map((s) => `${s.when} ${stepUnitName(app, s)} ${s.script}`);

const swapIn = (text: string, from: string, to: string): string => {
  if (!text.includes(from)) throw new Error(`host.sh has no ${JSON.stringify(from)}`);
  return text.replace(from, () => to);
};

const SCRIPTS_SH = String.raw`
# ---- The app's own scripts around the migration ----

# A release names its scripts itself: a deployment of an older commit runs what that commit says.
scripts_of() { # <release> <before or after>
  local file="$releases/$1/${RELEASE_DIR}/${MIGRATE_STEPS_FILE}"
  [ ! -f "$file" ] || sed -n "s/^$2 //p" "$file"
}

# Before anything changes: each script is there and may be run. What an image holds cannot be seen from here.
check_scripts() { # <release>
  local when unit script
  [ -z "$IS_IMAGE" ] || return 0
  for when in before after; do
    while read -r unit script; do
      [ -n "$unit" ] || continue
      [ -f "$releases/$1/$script" ] || stop "release $1 has no $script, which the settings run $when the migration. Nothing was changed."
      [ -x "$releases/$1/$script" ] || stop "$script may not be run: git add --chmod=+x $script, commit and deploy again. Nothing was changed."
    done <<<"$(scripts_of "$1" "$when")"
  done
}

# Runs them one by one, and stops at the first that fails. What a script wrote is not printed: it has the app's keys.
run_scripts() { # <release> <before or after> <what the server is left as when one fails>
  local unit script ran=""
  while read -r unit script; do
    [ -n "$unit" ] || continue
    say "running $script, $2 the migration"
    mkdir -p "$units"
    install -m 644 "$releases/$1/${RELEASE_DIR}/units/$unit@.service" "$units/"
    systemctl daemon-reload
    if ! systemctl start "$unit@$1.service" </dev/null; then
      systemctl reset-failed "$unit@$1.service" 2>/dev/null || true
      stop "$script FAILED, so the deployment stopped.\${ran:+ These ran before it:$ran.} $3 What the script wrote is on the host: journalctl$([ "$SCOPE" = system ] || printf ' --user') -u $unit@$1.service"
    fi
    ran="$ran $script"
  done <<<"$(scripts_of "$1" "$2")"
}
`.replaceAll("\\${", "${");

const LISTS_SH = String.raw`
# ---- Whether an older release knows every change the database has ----

release_file() { printf '%s/%s/${RELEASE_DIR}/%s' "$releases" "$1" "$2"; } # <release> <file>
lists_changes() { [ -f "$(release_file "$1" "units/$NAME-applied-migrations@.service")" ]; } # <release>

# Runs a release's command that lists changes; its unit writes the names into the release. Says why when it cannot.
# A unit that was not installed is taken away again.
list_changes() { # <release> <applied or known>
  local unit="$NAME-$2-migrations" file out had=1 ok=1
  file="$(release_file "$1" "units/$unit@.service")"
  out="$(release_file "$1" "migrations.$2")"
  [ -f "$units/$unit@.service" ] || had=""
  mkdir -p "$units"
  install -m 644 "$file" "$units/"
  systemctl daemon-reload
  rm -f "$out"
  systemctl start "$unit@$1.service" </dev/null || ok=""
  if [ -z "$ok" ]; then
    systemctl reset-failed "$unit@$1.service" 2>/dev/null || true
    say "the command that lists the $2 changes failed. What it wrote is on the host: journalctl$([ "$SCOPE" = system ] || printf ' --user') -u $unit@$1.service" >&2
  elif grep -Evq '^[A-Za-z0-9_][A-Za-z0-9_.:/@+-]*$' "$out"; then
    ok=""
    say "the command that lists the $2 changes prints something else than one name a line, so it is not used" >&2
  fi
  if [ -z "$had" ]; then rm -f "$units/$unit@.service"; systemctl daemon-reload; fi
  [ -n "$ok" ] || { rm -f "$out"; return 1; }
}

# The changes the database has and a release does not know, one a line. Fails, and says why, when that cannot be told.
unknown_to() { # <release> <the release whose command asks the database>
  local known applied
  known="$(release_file "$1" ${KNOWN_MIGRATIONS_FILE})"
  applied="$(release_file "$2" ${APPLIED_MIGRATIONS_FILE})"
  [ -f "$known" ] || { say "release $(title "$1") has no list of the changes it knows: it was deployed before the settings asked for one" >&2; return 1; }
  list_changes "$2" applied || return 1
  [ -s "$applied" ] || [ ! -s "$known" ] || { say "the command that lists the applied changes prints none, and release $(title "$1") knows some" >&2; return 1; }
  grep -Fxv -f "$known" "$applied" || true
}

# Before the migration: what the new release knows, and for the running one from before these settings, what the
# database has now, since that is what it runs on.
record_changes() { # <release> <the running one, or nothing>
  lists_changes "$1" || return 0
  list_changes "$1" known || stop "nothing was migrated and the running release (\${2:-none}) was not touched."
  if [ -z "$2" ] || [ "$1" = "$2" ] || lists_changes "$2" || [ -f "$(release_file "$2" ${KNOWN_MIGRATIONS_FILE})" ] || [ -f "$(release_file "$2" ${UNKNOWN_MIGRATIONS_FILE})" ]; then return 0; fi
  if list_changes "$1" applied; then
    mv "$(release_file "$1" ${APPLIED_MIGRATIONS_FILE})" "$(release_file "$2" ${KNOWN_MIGRATIONS_FILE})"
  else
    touch "$(release_file "$2" ${UNKNOWN_MIGRATIONS_FILE})"
    say "note: what release $2 knows cannot be told, so nothing will go back to it" >&2
  fi
}

# After the migration: a list that does not fit is found now, not when somebody has to go back.
compare_changes() { # <release>
  local more
  lists_changes "$1" || return 0
  if ! more="$(unknown_to "$1" "$1")"; then
    say "note: until that is put right, no rollback starts" >&2
  elif [ -n "$more" ]; then
    say "note: the database has changes this release does not know: $(paste -sd ' ' <<<"$more"). No rollback starts a release that does not know them" >&2
  fi
}

# Whether going back to a release is allowed. When not: says what is in the way and what can be done. Changes nothing.
may_go_back() { # <release to go back to> <the release that runs>
  local more asks="$2"
  refusal="it could not be told whether release $1 knows every database change, so deploy.sh did not go back"
  lists_changes "$asks" || asks="$1"
  if ! lists_changes "$asks"; then
    say "neither release $(title "$2") nor $(title "$1") can list the changes the database has: both were deployed before the settings asked for it" >&2
  elif more="$(unknown_to "$1" "$asks")"; then
    [ -n "$more" ] || return 0
    refusal="deploy.sh does not go back past a database change"
    say "NOT GOING BACK: the database has moved on. Release $(title "$1") does not know these changes:" >&2
    awk '{ print "  " $0 }' <<<"$more" >&2
    instead "$1"
    return 1
  fi
  say "NOT GOING BACK: whether release $(title "$1") knows every change the database has cannot be told, for the reason above." >&2
  instead "$1"
  return 1
}
instead() { # <release>
  cat >&2 <<TEXT
What can be done instead:
  - Deploy a newer release with the fault mended: bash deploy.sh <commit>
  - Or stop the app, put back the backup from before these changes, and go back again. What was written since is lost.
    README.md has the steps: ${ROLLBACK_SECTION}.
  - Or, when you know that the older release runs on the database as it is: bash deploy.sh \${1:0:12}
    That is a new deployment, with its migration, and it does not ask this again.
TEXT
}
`.replaceAll("\\${", "${");

const NO_TOUCH = "The running release (${previous:-none}) was not touched";
const BEFORE_FAILED = `The migration did not run, so the database is as it was, but for what these scripts did themselves. ${NO_TOUCH}.`;
const AFTER_FAILED = `THE DATABASE HAS BEEN CHANGED: the migration ran, and it stays. ${NO_TOUCH}\${previous:+, and it now runs on the changed database}. Mend the script and deploy again: that runs every step again.`;

/** host.sh's body for an app with scripts around its migration, or with a rollback that looks at the database. */
export function stepsOnHost(steps: MigrateSteps, body: string): string {
  const scripts = steps.scripts.length > 0;
  const lists = steps.lists !== undefined;
  if (!scripts && !lists) return body;
  const start = "activate() { # <release>";
  const migrates = '  if [ -e "$releases/$sha/' + RELEASE_DIR + '/units/$migration" ]; then\n';
  let text = swapIn(body, start, `${scripts ? SCRIPTS_SH.slice(1) + "\n" : ""}${lists ? LISTS_SH.slice(1) + "\n" : ""}${start}`);
  text = swapIn(text, migrates, [migrates.trimEnd(), ...(scripts ? ['    check_scripts "$sha"'] : []), ...(lists ? ['    record_changes "$sha" "$previous"'] : []), ""].join("\n"));
  if (scripts) text = swapIn(text, '    say "migrating. $ROLLBACK_NOTE"\n', `    run_scripts "$sha" before "${BEFORE_FAILED}"\n    say "migrating. $ROLLBACK_NOTE"\n`);
  const left = "the schema is as the failed migration left it.";
  if (steps.scripts.some((s) => s.when === BEFORE)) text = swapIn(text, left, `${left.slice(0, -1)}, and the scripts before it have run.`);
  const migrated = '."\n    fi\n  else\n';
  text = swapIn(text, migrated, [
    '."\n    fi',
    ...(scripts ? [`    run_scripts "$sha" after "${AFTER_FAILED}"`] : []),
    ...(lists ? ['    compare_changes "$sha"'] : []),
    "  else",
    "",
  ].join("\n"));
  if (!lists) return text;
  const back = '  say "going back to $(title "$goal"). $ROLLBACK_NOTE"\n';
  text = swapIn(text, back, `  may_go_back "$goal" "$current" || stop "nothing was changed: release $(title "$current") is still the current one."\n${back}`);
  const goes = '  say "release $sha failed: rolling back to $goal. $ROLLBACK_NOTE" >&2\n';
  return swapIn(text, goes, `  may_go_back "$goal" "$sha" || stop "THE APP STAYS DOWN: release $sha failed its start, and $refusal. Mend the fault, commit, and run: bash deploy.sh"\n${goes}`);
}
