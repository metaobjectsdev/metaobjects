/**
 * Every file of the Railway tree: `.railway/railway.ts`, the scripts beside it that set up the
 * databases, copy secrets, deploy and check, the skill an agent follows to deploy, and the facts
 * the file cannot hold.
 *
 * The scripts call `railway`, `jq`, `npm` and `curl`, and `keys-axi` where the store's settings ask
 * for it; MetaObjects writes them and stops. A secret's value only ever passes through a pipe, or
 * through an environment, the script's own or the one `keys-axi run` gives a command: no script
 * prints one, writes one to a file or puts one on a command line.
 */
import { posix } from "node:path";
import { GENERATED_EDIT_NOTE } from "@metaobjectsdev/codegen-ts";
import { type MetaRoot } from "@metaobjectsdev/metadata";
import { CONTROL_ARGS_SH, CONTROL_LOG_LINES, CONTROL_ROW_SH, FILE_CONTROL, FILE_ROLLBACK, READER_ENVIRONMENT, READER_KEYS_AXI, ROLLBACK_NOTE, ROLLBACK_SCHEMA, ROLLBACK_SECTION, envRef, fileKeys, keysReadme, nodeAddress, placesNeed, snapshotStep, stampChecks, stampFiles, STAMP_FILE, type SecretPlace, type SecretReader, type SnapshotStep } from "@metaobjectsdev/pack-delivery";
import { resolveApp, type Settings } from "@metaobjectsdev/sdk";
import {
  FILE_DEPLOY,
  FILE_DOCTOR,
  FILE_PROVISION,
  FILE_RAILWAY_TS,
  FILE_SYNC_SECRETS,
  FILE_UNEXPRESSED,
  RAILWAY_PACKAGE,
  RAILWAY_SDK_VERSION,
  SETTINGS_INPUT,
} from "./constants.js";
import { cmp, local, placesRead, railwayProjects, RELEASE_VARIABLES, shellWord as sh, skillName, type Project, type RailwayEnvironment, type Service } from "./plan.js";
import { renderRailwayTs } from "./railway-ts.js";
import { RELEASES_SH, ROLLBACK_ARGS, ROLLBACK_FLAGS_SH, rollbackBody, UNDER_WAY } from "./rollback.js";

/** One file, its path relative to the generator's output directory. */
export interface RailwayFile {
  readonly path: string;
  readonly content: string;
}

const md = (s: string): string => `\`${s}\``;
const text = (lines: readonly string[]): string => `${lines.join("\n")}\n`;
const services = (p: Project): Service[] => p.environments.flatMap((e) => e.services);
const logins = (p: Project) => p.environments.flatMap((e) => e.databases.flatMap((d) => d.logins));
const copies = (p: Project): boolean => services(p).some((s) => s.variables.some((v) => v.copy !== undefined));
/** What reads the project's keys: one reader for all its scripts, undefined when they read none. */
const reader = (p: Project): SecretReader | undefined => p.environments.flatMap(placesRead)[0]?.reader;
/** A key a script reads, as its arguments: with keys-axi, where to read it, then its name. */
const placeArgs = (p: SecretPlace): string => (p.reader === READER_KEYS_AXI ? `${sh(p.project)} ${sh(p.env)} ${p.key}` : p.key);
/** What the scripts need to read their keys, as an entry of a list of tools. */
const readerTool = (p: Project): string => (reader(p) === undefined ? "" : reader(p) === READER_KEYS_AXI ? "keys-axi, " : `${placesNeed(p.environments.flatMap(placesRead))}, `);
/** The keys provision.sh and sync-secrets.sh each read, of one environment. */
const loginPlaces = (e: RailwayEnvironment): SecretPlace[] => e.databases.flatMap((d) => d.logins.flatMap((l) => (l.password.kind === "copy" ? [l.password.from] : [])));
const copyPlaces = (e: RailwayEnvironment): SecretPlace[] => e.services.flatMap((s) => s.variables.flatMap((v) => (v.copy === undefined ? [] : [v.copy])));
/** The lines that read the keys kept in private files, for one script. */
const filled = (script: string, p: Project, places: (e: RailwayEnvironment) => SecretPlace[], when?: string): string[] => fileKeys(script, p.environments.map((e) => ({ name: e.name, places: places(e) })), when);
const provisions = (p: Project): boolean => p.environments.some((e) => e.databases.some((d) => d.script !== undefined));
const uploaded = (s: Service): s is Service & { readonly source: { readonly upload: string } } => s.source !== undefined && "upload" in s.source;
const allUploaded = (xs: readonly Service[]): boolean => xs.length > 0 && xs.every(uploaded);
const takesRedeploy = (p: Project): boolean => !allUploaded(services(p));
/** The environments that refuse `--redeploy` in a project that otherwise takes it, for the instructions that name it. */
const redeployExceptions = (p: Project): string[] => {
  const off = takesRedeploy(p) ? p.environments.filter((e) => allUploaded(e.services)).map((e) => md(e.name)) : [];
  return off.length === 0 ? [] : [`Leave \`--redeploy\` off in ${off.join(" and ")}: every service there is uploaded on every run.`];
};
/** The one script that says which release this is, from a project's directory (`deploy/<platform>/<slug>`). */
const STAMP = `../../${posix.basename(STAMP_FILE)}`;
const uploads = (p: Project): boolean => services(p).some(uploaded);
/** The directory deploy.sh uploads for `s`, from the script's own directory `dir` (relative to the output directory, the repository's root). */
const uploadPath = (dir: string, s: Service & { readonly source: { readonly upload: string } }): string =>
  [...dir.split("/").filter((x) => x !== "").map(() => ".."), ...(s.source.upload === "" ? [] : [s.source.upload])].join("/");
/** A service's health pages: an address for each of its hosts, or the bare path when only Railway's free address has it. */
const healthPages = (s: Service): string[] => {
  const path = s.process?.healthPath;
  if (path === undefined) return [];
  return s.freeAddress ? [path] : s.hosts.map((host) => `https://${host}${path}`);
};
const freeAddresses = (p: Project): boolean => services(p).some((s) => s.freeAddress);

function header(p: Project, what: string, comment: string): string[] {
  return [
    `${comment} @generated by ${RAILWAY_PACKAGE} (${what}) — ${GENERATED_EDIT_NOTE}`,
    `${comment} Railway project ${p.name} (platform ${p.platform}), from the model and ${SETTINGS_INPUT}.`,
  ];
}

// ── shared shell pieces ──────────────────────────────────────────────────────

interface Script {
  readonly project: Project;
  readonly file: string;
  /** The directory the script is in, relative to the output directory, for its usage line. */
  readonly dir: string;
  readonly args: string;
}

const usage = (s: Script): string => `bash ${s.dir}/${s.file} ${s.args}`;

function head(s: Script, purpose: readonly string[], strict: string): string[] {
  return [
    "#!/usr/bin/env bash",
    ...header(s.project, s.file, "#"),
    "#",
    ...purpose.map((l) => (l === "" ? "#" : `# ${l}`)),
    "#",
    `#   ${usage(s)}`,
    strict,
    'cd "$(dirname "$0")" || exit 2',
    "",
    `PROJECT=${sh(s.project.name)}`,
    'ENVIRONMENT="${1:-}"',
  ];
}

/** The loop that reads the flags after the environment: each sets its variable. */
function flags(s: Script, of: Readonly<Record<string, string>>): string[] {
  return [
    'for arg in "${@:2}"; do',
    '  case "$arg" in',
    ...Object.entries(of).map(([flag, set]) => `    ${flag}) ${set} ;;`),
    `    *) echo ${sh(`usage: ${usage(s)}`)} >&2; exit 2 ;;`,
    "  esac",
    "done",
  ];
}

function perEnvironment(s: Script, body: (env: RailwayEnvironment) => string[]): string[] {
  return [
    'case "$ENVIRONMENT" in',
    ...s.project.environments.flatMap((env) => [`  ${sh(env.name)})`, ...body(env).map((l) => (l === "" ? "" : `    ${l}`)), "    ;;"]),
    `  *) echo ${sh(`usage: ${usage(s)} (environments: ${s.project.environments.map((e) => e.name).join(", ")})`)} >&2; exit 2 ;;`,
    "esac",
  ];
}

/** Points this directory at the project, so a command can never reach another one's services. */
const LINK = [
  "# link <environment>: points this directory at the Railway project and environment",
  'link() { railway link --project "$PROJECT" --environment "$1" >/dev/null; }',
];

/** The free address of a service: Railway makes it up, so only Railway can say it. */
const ADDRESS = [
  "# address <service> <environment>: the free address Railway gave the service, empty when it has none",
  "address() {",
  `  railway domain list --service "$1" --environment "$2" --json | jq -r '[.domains[] | select(.type == "service") | .domain][0] // empty'`,
  "}",
];

/** Turns a health page into its address, for a script whose services may have only a path. */
const PAGE = [
  ...ADDRESS,
  "# page <service> <health page>: its address; one that is only a path is at Railway's free address",
  "page() {",
  "  local host",
  '  case "$2" in',
  '    /*) host="$(address "$1" "$ENVIRONMENT")" && [ -n "$host" ] && echo "https://$host$2" ;;',
  '    *) echo "$2" ;;',
  "  esac",
  "}",
];

const ENSURE_SDK = [
  "ensure_sdk() {",
  `  [ -d .railway/node_modules/railway ] || npm install --no-save --prefix .railway railway@${RAILWAY_SDK_VERSION} >/dev/null`,
  "}",
];

// ── provision.sh ─────────────────────────────────────────────────────────────

function provisionSh(project: Project, dir: string): string {
  const s: Script = { project, file: FILE_PROVISION, dir, args: "<environment> [--passwords]" };
  const generates = logins(project).some((l) => l.password.kind === "generate");
  const reads = logins(project).some((l) => l.password.kind === "copy");
  return text([
    ...head(
      s,
      [
        "Sets up the project's PostgreSQL databases from the model's grants: the roles, databases, schemas",
        `and privileges of provision/*.sql, sent through \`railway ssh\` to psql in each database's container.`,
        "Running it again changes nothing. Run it after the first apply, and before a deploy that needs a",
        "new grant.",
        "",
        "--passwords also sets each login's password: a new one, given to every service that runs as the",
        "login, where Railway is the store, and the store's own where a script can read it. Each service",
        `keeps its old password until it is deployed again, so run \`${FILE_DEPLOY} <environment>${takesRedeploy(project) ? " --redeploy" : ""}\` next.`,
        ...redeployExceptions(project),
        "",
        `Needs: railway (logged in, with an SSH key registered: \`railway ssh keys\`)${reads ? ` and ${placesNeed(project.environments.flatMap(loginPlaces))}` : ""}.`,
      ],
      "set -euo pipefail",
    ),
    "PASSWORDS=0",
    ...flags(s, { "--passwords": "PASSWORDS=1" }),
    ...filled("provision", project, loginPlaces, '[ "$PASSWORDS" = 1 ]'),
    "",
    ...LINK,
    "",
    "# sql <database service> <environment>: runs the SQL on its input as the database's administrator",
    'sql() { railway ssh --service "$1" --environment "$2" -- psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres; }',
    "",
    "# ready <database service> <environment>: waits until the database takes a connection",
    "ready() {",
    '  local wait="${PROVISION_WAIT:-300}" err=""',
    "  local deadline=$((SECONDS + wait))",
    `  until err=$(echo 'SELECT 1;' | sql "$1" "$2" 2>&1); do`,
    '    case "$err" in',
    "      *signup_required*)",
    '        echo "provision: railway ssh was refused with signup_required ($err)" >&2',
    '        echo "provision: if ~/.ssh/config sets IdentityAgent, ssh uses it instead of SSH_AUTH_SOCK and offers that agent\'s keys instead of Railway\'s" >&2',
    "        return 1 ;;",
    "    esac",
    '    [ "$SECONDS" -lt "$deadline" ] || { echo "provision: $1 took no connection over railway ssh within $wait seconds${err:+: $err}" >&2; return 1; }',
    "    sleep 5",
    "  done",
    "}",
    ...(generates || reads
      ? [
          "",
          "# password <database service> <environment> <login>: sets the login's password to its input",
          "password() {",
          `  local value q="'"`,
          "  value=$(cat)",
          '  [ -n "$value" ] || { echo "provision: no password for $3" >&2; return 1; }',
          `  printf "ALTER ROLE %s PASSWORD '%s';\\n" "$3" "\${value//$q/$q$q}" | sql "$1" "$2"`,
          '  echo "set the password of $3 on $1 ($2)"',
          "}",
        ]
      : []),
    ...(generates
      ? [
          "",
          "# new_password <database service> <environment> <login> [<service> <variable>]...",
          "new_password() {",
          "  local database=$1 environment=$2 login=$3 value",
          "  shift 3",
          "  value=$(od -An -vtx1 -N32 /dev/urandom | tr -d ' \\n')",
          '  printf %s "$value" | password "$database" "$environment" "$login"',
          '  while [ "$#" -gt 0 ]; do',
          '    printf %s "$value" | railway variable set "$2" --stdin --service "$1" --environment "$environment" --skip-deploys >/dev/null',
          '    echo "set $2 on service $1 ($environment)"',
          "    shift 2",
          "  done",
          "}",
        ]
      : []),
    ...(reads && reader(project) === READER_ENVIRONMENT
      ? [
          "",
          "# stored <KEY>: the key's value from the environment, for a pipe",
          'stored() { [ -n "${!1:-}" ] || { echo "provision: $1 is not set in the environment" >&2; return 1; }; printf %s "${!1}"; }',
        ]
      : []),
    ...(reads && reader(project) === READER_KEYS_AXI
      ? [
          "",
          "# stored <vault project> <vault environment> <KEY>: the key's value, for a pipe",
          "stored() {",
          "  # shellcheck disable=SC2016 # the inner shell expands it: the value never enters this one",
          `  keys-axi run --project "$1" --env "$2" --only "$3" -- bash -c 'printf %s "\${!1:?is not in the vault}"' stored "$3"`,
          "}",
        ]
      : []),
    "",
    ...perEnvironment(s, (env) => {
      const body: string[] = [];
      for (const d of env.databases) {
        if (d.script === undefined) continue;
        const at = `${sh(d.name)} ${sh(env.name)}`;
        body.push(`# resource.${d.node.subType} ${local(d.node)}`, `ready ${at}`, `sql ${at} < provision/${d.script.database}.sql`);
        if (d.logins.length === 0) continue;
        body.push('if [ "$PASSWORDS" = 1 ]; then');
        for (const l of d.logins) {
          if (l.password.kind === "generate") body.push(`  new_password ${at} ${l.name}${l.password.to.map((t) => ` ${sh(t.service)} ${t.variable}`).join("")}`);
          else body.push(`  stored ${placeArgs(l.password.from)} | password ${at} ${l.name}`);
        }
        body.push("fi");
      }
      return body.length === 0 ? [`echo ${sh(`no database to set up in ${env.name}`)}`] : [`link ${sh(env.name)}`, ...body];
    }),
  ]);
}

// ── sync-secrets.sh ──────────────────────────────────────────────────────────

function syncSecretsSh(project: Project, dir: string): string {
  const s: Script = { project, file: FILE_SYNC_SECRETS, dir, args: "<environment> [--dry-run]" };
  const keysAxi = reader(project) === READER_KEYS_AXI;
  const files = filled("sync-secrets", project, copyPlaces);
  const hasOptional = services(project).some((x) => x.variables.some((v) => v.optional === true && v.copy !== undefined));
  const hasRequired = services(project).some((x) => x.variables.some((v) => v.optional !== true && v.copy !== undefined));
  return text([
    ...head(
      s,
      [
        ...(keysAxi
          ? [
              "Copies every key the services read from its Infisical store to their Railway variables, for one",
              "environment. Checks every required key name before the first copy, skips optional keys that are",
              "absent, and pipes each value from keys-axi's environment into `railway variable set --stdin`:",
            ]
          : [
              "Copies every key the services read from this script's environment to their Railway variables, for",
              "one environment. Checks every required key name before the first copy, skips optional keys that",
              "are unset, and pipes each value into `railway variable set --stdin`:",
            ]),
        "a value is never printed and never on a command line. It sets with --skip-deploys, so the next",
        "deploy picks the values up.",
        "",
        `Needs: ${placesNeed(project.environments.flatMap(copyPlaces))}${keysAxi ? ", jq" : ""} and railway (logged in).`,
      ],
      "set -euo pipefail",
    ),
    "DRY_RUN=0",
    ...flags(s, { "--dry-run": "DRY_RUN=1" }),
    ...files,
    "",
    ...LINK,
    "",
    ...(keysAxi
      ? [
          ...(hasOptional ? ["vault_cache=\"\""] : []),
          "missing_keys=()",
          "",
          "# load_vault <vault project> <vault environment> [<REQUIRED KEY>...]: lists the vault once and records missing required keys",
          "load_vault() {",
          "  local proj=$1 venv=$2 names k",
          "  shift 2",
          '  names="$(keys-axi ls --project "$proj" --env "$venv" --json | jq -r \'.secrets[].name\')" || {',
          '    echo "sync-secrets: cannot list the keys of $proj/$venv" >&2',
          "    exit 1",
          "  }",
          ...(hasOptional
            ? [
                "  while IFS= read -r k; do",
                '    [ -z "$k" ] || vault_cache+="${proj}"$\'\\t\'"${venv}"$\'\\t\'"${k}"$\'\\n\'',
                '  done <<<"$names"',
              ]
            : []),
          '  for k in "$@"; do',
          '    if ! grep -qxF "$k" <<<"$names"; then',
          '      echo "sync-secrets: $k is not in the vault ($proj/$venv)" >&2',
          '      missing_keys+=("$k")',
          "    fi",
          "  done",
          "}",
          "",
          "# require_checked: stops before the first copy when any required key is missing",
          "require_checked() {",
          '  if [ "${#missing_keys[@]}" -gt 0 ]; then',
          '    echo "sync-secrets: stopping before copying any key; missing required key(s): ${missing_keys[*]}" >&2',
          "    exit 1",
          "  fi",
          "}",
          "",
          "# copy <vault project> <vault environment> <KEY> <service> <railway environment> <VARIABLE>",
          "copy() {",
          '  if [ "$DRY_RUN" = 1 ]; then echo "would copy $3 from $1/$2 to $6 on service $4 ($5)"; return; fi',
          "  # shellcheck disable=SC2016 # the inner shell expands it: the value never enters this one",
          `  keys-axi run --project "$1" --env "$2" --only "$3" -- bash -c '`,
          `    [ -n "\${!1:-}" ] || { echo "sync-secrets: $1 is not in the vault" >&2; exit 1; }`,
          `    printf %s "\${!1}" | railway variable set "$4" --stdin --service "$2" --environment "$3" --skip-deploys >/dev/null`,
          `  ' sync-secrets "$3" "$4" "$5" "$6"`,
          '  echo "copied $3 to $6 on service $4 ($5)"',
          "}",
          ...(hasOptional
            ? [
                "",
                "# copy_if_set <vault project> <vault environment> <KEY> <service> <railway environment> <VARIABLE>: for an optional key",
                "copy_if_set() {",
                '  if [ "$DRY_RUN" = 1 ]; then echo "would copy $3 from $1/$2 to $6 on service $4 ($5) if set"; return; fi',
                '  if grep -qxF "${1}"$\'\\t\'"${2}"$\'\\t\'"${3}" <<<"$vault_cache"; then',
                '    copy "$@"',
                "  else",
                '    echo "skipped $3 for service $4 ($5): it is not in the vault ($1/$2), and the app starts without it. What Railway has stays"',
                "  fi",
                "}",
              ]
            : []),
        ]
      : [
          ...(hasRequired
            ? [
                "# check_env <REQUIRED KEY>...: checks every required key name before copying anything; names only, never a value",
                "check_env() {",
                "  local k missing=()",
                '  for k in "$@"; do',
                '    if [ -z "${!k:-}" ]; then',
                '      echo "sync-secrets: $k is not set in the environment" >&2',
                '      missing+=("$k")',
                "    fi",
                "  done",
                '  if [ "${#missing[@]}" -gt 0 ]; then',
                '    echo "sync-secrets: stopping before copying any key; missing required key(s): ${missing[*]}" >&2',
                "    exit 1",
                "  fi",
                "}",
                "",
              ]
            : []),
          "# copy <KEY> <service> <railway environment> <VARIABLE>",
          "copy() {",
          ...(files.length === 0 ? [] : ['  if [ "$DRY_RUN" = 1 ] && [ -z "${!1:-}" ]; then echo "would stop at $1: it is not set, and the app needs it"; return; fi']),
          '  if [ "$DRY_RUN" = 1 ]; then echo "would copy $1 from the environment to $4 on service $2 ($3)"; return; fi',
          '  [ -n "${!1:-}" ] || { echo "sync-secrets: $1 is not set in the environment" >&2; exit 1; }',
          `  printf %s "\${!1}" | railway variable set "$4" --stdin --service "$2" --environment "$3" --skip-deploys >/dev/null`,
          '  echo "copied $1 to $4 on service $2 ($3)"',
          "}",
          ...(hasOptional
            ? [
                "",
                "# copy_if_set <KEY> <service> <railway environment> <VARIABLE>: for a key the app starts without",
                "copy_if_set() {",
                `  if [ -n "\${!1:-}" ]; then copy "$@"; else echo "skipped $1 for service $2 ($3): it is not set, and the app starts without it. What Railway has stays"; fi`,
                "}",
              ]
            : []),
        ]),
    "",
    ...perEnvironment(s, (env) => {
      const entries = env.services.flatMap((x) =>
        x.variables.flatMap((v) => (v.copy === undefined ? [] : [{ service: x.name, variable: v.name, copy: v.copy, optional: v.optional === true }])),
      );
      if (entries.length === 0) return [`echo ${sh(`no key to copy in ${env.name}`)}`];
      const precheck: string[] = [];
      if (keysAxi) {
        const byVault = new Map<string, { readonly project: string; readonly env: string; readonly required: Set<string> }>();
        for (const e of entries) {
          if (e.copy.reader !== READER_KEYS_AXI) continue;
          const id = `${e.copy.project}\0${e.copy.env}`;
          let slot = byVault.get(id);
          if (slot === undefined) {
            slot = { project: e.copy.project, env: e.copy.env, required: new Set() };
            byVault.set(id, slot);
          }
          if (!e.optional) slot.required.add(e.copy.key);
        }
        for (const slot of [...byVault.values()].sort((a, b) => cmp(a.project, b.project) || cmp(a.env, b.env))) {
          const req = [...slot.required].sort();
          precheck.push(`[ "$DRY_RUN" = 1 ] || load_vault ${sh(slot.project)} ${sh(slot.env)}${req.length === 0 ? "" : ` ${req.join(" ")}`}`);
        }
        precheck.push('[ "$DRY_RUN" = 1 ] || require_checked');
      } else {
        const req = [...new Set(entries.filter((e) => !e.optional).map((e) => e.copy.key))].sort();
        if (req.length > 0) precheck.push(`[ "$DRY_RUN" = 1 ] || check_env ${req.join(" ")}`);
      }
      const body = entries.map((e) => `copy${e.optional ? "_if_set" : ""} ${placeArgs(e.copy)} ${sh(e.service)} ${sh(env.name)} ${e.variable}`);
      return [...precheck, `[ "$DRY_RUN" = 1 ] || link ${sh(env.name)}`, ...body];
    }),
  ]);
}

// ── doctor.sh ────────────────────────────────────────────────────────────────

function doctorSh(project: Project, dir: string): string {
  const s: Script = { project, file: FILE_DOCTOR, dir, args: "<environment>" };
  const from = reader(project);
  const kept = (x: Service): string[] => x.variables.filter((v) => v.value === undefined && v.release !== true && v.optional !== true).map((v) => v.name);
  const needed = (e: RailwayEnvironment): SecretPlace[] => [...e.services.flatMap((x) => x.variables.flatMap((v) => (v.copy === undefined || v.optional === true ? [] : [v.copy]))), ...loginPlaces(e)];
  const anyKept = services(project).some((x) => kept(x).length > 0);
  const fix = [...(copies(project) ? [FILE_SYNC_SECRETS] : []), ...(logins(project).length > 0 ? [`${FILE_PROVISION} --passwords`] : []), `../${FILE_UNEXPRESSED}`];
  return text([
    ...head(
      s,
      [
        "Checks the project against the model, for one environment, by name only:",
        `${from === undefined ? "" : `every key the services and logins read is in ${from === READER_KEYS_AXI ? "its store" : "the environment"}; `}every variable whose value Railway holds is set;`,
        `\`${FILE_RAILWAY_TS}\` matches what Railway runs (\`railway config plan\`); each domain answers on the`,
        "health path. Exits 1 when a check fails. It prints names, never a value.",
        "",
        `Needs: railway (logged in), ${readerTool(project)}jq, npm, curl.`,
      ],
      "set -uo pipefail",
    ),
    "FAIL=0",
    'ok() { echo "ok   $*"; }',
    'bad() { echo "FAIL $*"; FAIL=1; }',
    `for tool in railway${from === READER_KEYS_AXI ? " keys-axi" : ""} jq npm curl; do`,
    '  command -v "$tool" >/dev/null || { echo "doctor: $tool is not installed" >&2; exit 2; }',
    "done",
    ...filled("doctor", project, needed),
    ...LINK,
    ...ENSURE_SDK,
    ...(from === READER_ENVIRONMENT
      ? [
          "",
          "# in_environment <KEY>...",
          "in_environment() {",
          '  for n in "$@"; do',
          '    if [ -n "${!n:-}" ]; then ok "$n is set in the environment"; else bad "$n is not set in the environment"; fi',
          "  done",
          "}",
        ]
      : []),
    ...(from === READER_KEYS_AXI
      ? [
          "",
          "# in_vault <vault project> <vault environment> <KEY>...",
          "in_vault() {",
          "  local names",
          `  names=$(keys-axi ls --project "$1" --env "$2" --json | jq -r '.secrets[].name') || { bad "cannot list the keys of $1/$2"; return; }`,
          '  local where="$1/$2"; shift 2',
          '  for n in "$@"; do',
          '    if grep -qx "$n" <<<"$names"; then ok "$n is in the vault ($where)"; else bad "$n is read from the vault and is not in it ($where)"; fi',
          "  done",
          "}",
        ]
      : []),
    ...(anyKept
      ? [
          "",
          "# on_railway <service> <environment> <NAME>...",
          "on_railway() {",
          "  local names",
          `  names=$(railway variable list --service "$1" --environment "$2" --json | jq -r 'if type == "object" then keys[] else .[].name end') || { bad "cannot list the variables of service $1 ($2)"; return; }`,
          '  local where="service $1 ($2)"; shift 2',
          '  for n in "$@"; do',
          `    if grep -qx "$n" <<<"$names"; then ok "$n is set on $where"; else bad "$n is not listed on $where: set it (${fix.join(", ")}), or see in Railway that it is sealed"; fi`,
          "  done",
          "}",
        ]
      : []),
    "",
    "# plan_clean <environment>: the file matches Railway",
    "plan_clean() {",
    '  ensure_sdk || { bad "cannot install the railway SDK into .railway"; return; }',
    "  railway config plan --detailed-exit-code >/dev/null 2>&1",
    "  case $? in",
    `    0) ok "${FILE_RAILWAY_TS} matches Railway ($1)" ;;`,
    `    2) bad "${FILE_RAILWAY_TS} differs from Railway ($1): run ${FILE_DEPLOY} $1" ;;`,
    '    *) bad "railway config plan failed ($1): run it by hand to see why" ;;',
    "  esac",
    "}",
    // Only when some domain is checked: shellcheck flags a function nothing calls.
    ...(services(project).some((x) => healthPages(x).length > 0 || x.freeAddress)
      ? ["", "# answers <url>", "answers() {", '  if curl -fsS -o /dev/null --max-time 10 "$1"; then ok "$1 answers"; else bad "$1 does not answer 2xx"; fi', "}"]
      : []),
    ...(freeAddresses(project)
      ? [
          "",
          ...ADDRESS,
          "",
          "# public_at <service> <environment> <health path, or nothing>",
          "public_at() {",
          "  local host",
          '  host="$(address "$1" "$2")" || { bad "cannot list the domains of service $1 ($2)"; return; }',
          `  if [ -z "$host" ]; then bad "service $1 ($2) is public and has no address: run ${FILE_DEPLOY} $2"; return; fi`,
          '  ok "service $1 ($2) is public at https://$host"',
          '  [ -z "$3" ] || answers "https://$host$3"',
          "}",
        ]
      : []),
    "",
    ...perEnvironment(s, (env) => {
      const body = [`link ${sh(env.name)} || { echo ${sh(`doctor: cannot link environment ${env.name} of Railway project ${project.name}`)} >&2; exit 2; }`];
      const keys = new Map<string, Set<string>>();
      for (const k of needed(env)) {
        const at = k.reader === READER_KEYS_AXI ? `in_vault ${sh(k.project)} ${sh(k.env)}` : "in_environment";
        keys.set(at, (keys.get(at) ?? new Set()).add(k.key));
      }
      for (const [at, names] of [...keys].sort(([a], [b]) => cmp(a, b))) body.push(`${at} ${[...names].sort().join(" ")}`);
      for (const x of env.services) if (kept(x).length > 0) body.push(`on_railway ${sh(x.name)} ${sh(env.name)} ${kept(x).join(" ")}`);
      body.push(`plan_clean ${sh(env.name)}`);
      for (const x of env.services) {
        if (x.freeAddress) body.push(`public_at ${sh(x.name)} ${sh(env.name)} ${x.process?.healthPath === undefined ? "''" : sh(x.process.healthPath)}`);
        else for (const url of healthPages(x)) body.push(`answers ${sh(url)}`);
      }
      return body;
    }),
    "",
    'exit "$FAIL"',
  ]);
}

// ── deploy.sh ────────────────────────────────────────────────────────────────

/** Railway's own default wait for a health check, when the process declares none. */
const HEALTH_SECONDS = 300;

function deploySh(project: Project, dir: string, send: SnapshotStep | undefined, projectDir: string, settings: Settings): string {
  const sync = copies(project);
  const provision = provisions(project);
  const upload = uploads(project);
  const hasRedeployable = takesRedeploy(project);
  const s: Script = {
    project,
    file: FILE_DEPLOY,
    dir,
    args: `<environment> [--first] [--yes] [--confirm-deletions=<hash>]${hasRedeployable ? " [--redeploy]" : ""}`,
  };
  const movesEmpty = project.environments.some((e) => e.region !== undefined && e.databases.length > 0);
  const waitFor = (x: Service, page: string): string => (x.freeAddress ? `"$(page ${sh(x.name)} ${sh(page)})"` : sh(page));
  const checks = (env: RailwayEnvironment): string => {
    const ref = envRef(env.node);
    return stampChecks(env.node, env.services.map((x) => resolveApp(settings, { app: nodeAddress(x.node), ...(ref !== undefined ? { environment: ref } : {}) })));
  };
  const steps = [
    `reads the release from the checkout (${STAMP_FILE}), which refuses production a checkout with uncommitted changes,`,
    ...(sync ? [`copies the keys from their store (${FILE_SYNC_SECRETS}),`] : []),
    `plans and applies \`${FILE_RAILWAY_TS}\` (\`railway config plan --out\`, then \`apply --plan\`),`,
    ...(freeAddresses(project) ? ["gives each public service with no host name in the settings Railway's own free address (`railway domain`),"] : []),
    ...(upload ? ["tells each service whose source is an upload its release, uploads it (`railway up`), and waits for its health path,"] : []),
    ...(hasRedeployable ? [`with --redeploy, deploys each ${upload ? "other " : ""}service again and waits for its health path,`] : []),
    `runs ${FILE_DOCTOR}${send === undefined ? "." : ","}`,
    ...(send === undefined ? [] : [`${send.summary}.`]),
  ];
  const first = [...(provision ? [`sets up the databases (${FILE_PROVISION} --passwords)`] : []), ...(sync ? ["copies the keys"] : []), ...(hasRedeployable ? ["deploys each service again"] : upload ? ["uploads each service"] : [])];
  return text([
    ...head(
      s,
      [
        "Deploys the project to one environment from the model:",
        ...steps.map((x, i) => `  ${i + 1}. ${x}`),
        "--first is for an environment nothing has been deployed to yet: it applies the file, which creates",
        `the services${provision ? " and databases" : ""}${first.length === 0 ? "." : `, then ${first.length === 1 ? first[0] : `${first.slice(0, -1).join(", ")} and ${first[first.length - 1]}`}.`}`,
        "A push to a service's GitHub branch also deploys it on Railway; this script is for settings and",
        "keys, for a new image tag, and for a deploy that cannot wait for a push. --yes applies non-destructive",
        movesEmpty
          ? "changes without the prompt (never a deletion, except moving a newly created empty database to its region on --first)."
          : "changes without the prompt (never a deletion: --yes alone never confirms deletions).",
        "When a plan deletes or destructively changes anything, each item is listed by kind and name; at a",
        "terminal a separate yes is asked, and without a terminal the script stops and prints the",
        "--confirm-deletions=<hash> option for that exact list. That option is refused if the list changes.",
        ...(upload ? ["A service whose source is an upload is deployed by this script alone, at every run; a SKIPPED upload ends cleanly."] : []),
        "",
        `Needs: railway (logged in), ${readerTool(project)}git, jq, npm, curl${send === undefined ? "" : `; ${send.needs}`}.`,
      ],
      "set -euo pipefail",
    ),
    hasRedeployable ? 'FIRST=0; YES=""; REDEPLOY=0' : 'FIRST=0; YES=""',
    'confirm_deletions=""',
    'if [ "$#" -gt 1 ]; then',
    "  shift",
    '  while [ "$#" -gt 0 ]; do',
    '    case "$1" in',
    hasRedeployable ? "      --first) FIRST=1; REDEPLOY=1 ;;" : "      --first) FIRST=1 ;;",
    "      --yes) YES=--yes ;;",
    hasRedeployable
      ? "      --redeploy) REDEPLOY=1 ;;"
      : '      --redeploy) echo "deploy: --redeploy does nothing here: every service is uploaded on every run" >&2; exit 2 ;;',
    "      --confirm-deletions=*)",
    '        confirm_deletions="${1#*=}"',
    '        [ -n "$confirm_deletions" ] || { echo "deploy: --confirm-deletions needs the fingerprint shown for the deletions" >&2; exit 2; }',
    "        ;;",
    `      *) echo ${sh(`usage: ${usage(s)}`)} >&2; exit 2 ;;`,
    "    esac",
    "    shift",
    "  done",
    "fi",
    "plan_files=()",
    'trap \'[ "${#plan_files[@]}" -eq 0 ] || rm -f "${plan_files[@]}"\' EXIT',
    ...LINK,
    ...ENSURE_SDK,
    ...(services(project).some((x) => healthPages(x).length > 0)
      ? [
          "",
          "# wait_healthy <url> <seconds>",
          "wait_healthy() {",
          "  local deadline=$((SECONDS + $2))",
          '  until curl -fsS -o /dev/null --max-time 10 "$1"; do',
          '    [ "$SECONDS" -lt "$deadline" ] || { echo "deploy: $1 did not answer 2xx within $2 seconds" >&2; return 1; }',
          "    sleep 10",
          "  done",
          '  echo "healthy: $1"',
          "}",
        ]
      : []),
    ...(freeAddresses(project)
      ? [
          "",
          ...(services(project).some((x) => x.freeAddress && healthPages(x).length > 0) ? PAGE : ADDRESS),
          "",
          "# free_address <service> <environment> <port, or nothing>: has Railway give the service its own free address, once",
          "free_address() {",
          "  local host",
          '  host="$(address "$1" "$2")"',
          '  if [ -z "$host" ]; then',
          '    railway domain --service "$1" --environment "$2" ${3:+--port "$3"} --json >/dev/null',
          '    host="$(address "$1" "$2")"',
          "  fi",
          '  [ -n "$host" ] || { echo "deploy: Railway gave service $1 ($2) no address" >&2; return 1; }',
          '  echo "service $1 ($2) is public at https://$host"',
          "}",
        ]
      : []),
    ...(upload
      ? [
          "",
          "# upload <service> <environment> <directory>: sends the directory to Railway, which builds and deploys it",
          "upload() {",
          "  local pair before_id skipped_flag up_pid watcher_pid up_msg rc=0",
          `  for pair in ${RELEASE_VARIABLES.map((v) => `"${v}=$${v}"`).join(" ")}; do`,
          "    # A checkout with no origin has no repository to tell",
          '    [ -z "${pair#*=}" ] || railway variable set "$pair" --service "$1" --environment "$2" --skip-deploys >/dev/null',
          "  done",
          '  up_msg="$RELEASE_VERSION, commit $RELEASE_COMMIT"',
          '  before_id="$(railway deployment list --service "$1" --environment "$2" --limit 10 --json 2>/dev/null | jq -r \'if length == 0 then "__NONE__" else (sort_by(.createdAt? // "") | reverse | .[0].id // "") end\' 2>/dev/null)" || before_id=""',
          '  skipped_flag="$(mktemp "${TMPDIR:-/tmp}/railway-up-skip.XXXXXX")"',
          '  plan_files+=("$skipped_flag")',
          '  railway up "$3" --path-as-root --service "$1" --environment "$2" --ci --message "$up_msg" &',
          "  up_pid=$!",
          "  (",
          '    while kill -0 "$up_pid" 2>/dev/null; do',
          "      sleep 5",
          '      kill -0 "$up_pid" 2>/dev/null || break',
          '      if railway deployment list --service "$1" --environment "$2" --limit 10 --json 2>/dev/null \\',
          "        | jq -e --arg before \"$before_id\" --arg msg \"$up_msg\" '",
          '            sort_by(.createdAt? // "") | reverse',
          '            | if $before == "__NONE__" then .',
          '              elif $before != "" then',
          '                (map(.id) | index($before)) as $idx',
          '                | if $idx == null then [ .[] | select((.meta.cliMessage? // "") == $msg) ] else .[:$idx] end',
          "              else",
          '                [ .[] | select((.meta.cliMessage? // "") == $msg) ]',
          "              end",
          '            | any(.[]; .status == "SKIPPED")',
          "          ' >/dev/null 2>&1; then",
          '        printf \'1\\n\' > "$skipped_flag"',
          '        kill "$up_pid" 2>/dev/null || true',
          "        break",
          "      fi",
          "    done",
          "  ) </dev/null >/dev/null 2>&1 &",
          "  watcher_pid=$!",
          '  wait "$up_pid" 2>/dev/null || rc=$?',
          '  kill "$watcher_pid" 2>/dev/null || true',
          '  wait "$watcher_pid" 2>/dev/null || true',
          '  if [ -s "$skipped_flag" ]; then',
          '    rm -f "$skipped_flag"',
          '    echo "deploy: upload for $1 ($2) was skipped by Railway (nothing to build)"',
          "    return 0",
          "  fi",
          '  return "$rc"',
          "}",
        ]
      : []),
    "",
    "# hash_text <text>: short 12-character sha256 fingerprint of its input",
    "hash_text() {",
    "  local sum",
    "  if command -v sha256sum >/dev/null 2>&1; then",
    '    sum="$(printf \'%s\\n\' "$1" | sha256sum)"',
    "  elif command -v shasum >/dev/null 2>&1; then",
    '    sum="$(printf \'%s\\n\' "$1" | shasum -a 256)"',
    "  elif command -v openssl >/dev/null 2>&1; then",
    '    sum="$(printf \'%s\\n\' "$1" | openssl dgst -sha256 | awk \'{print $NF}\')"',
    "  else",
    '    echo "deploy: need sha256sum, shasum, or openssl to fingerprint deletions" >&2',
    "    return 1",
    "  fi",
    '  sum="${sum%% *}"',
    '  printf \'%s\' "${sum:0:12}"',
    "}",
    "",
    "# read_deletions <plan_file>: validates the saved plan JSON and prints sorted kind-and-name lines for destructive changes",
    "read_deletions() {",
    '  [ -s "$1" ] || return 1',
    "  jq -er '",
    '    if (type == "object")',
    '      and (.changeSet | type == "object")',
    '      and (.changeSet.changes | type == "array")',
    '      and (.destructive == null or (.destructive | type == "boolean"))',
    '      and (.changeSet.changes | all(type == "object" and (.kind | type == "string") and (.severity | type == "string")))',
    "    then .",
    '    else error("unreadable plan")',
    "    end",
    "    | [",
    "        .changeSet.changes[]",
    '        | select(.severity == "destructive" or (.kind | test("delete|destroy"; "i")))',
    '        | if .kind == "resource.delete" then',
    '            ((.previous.type? // (.address // "" | split(".")[0])) as $k',
    '            | (.previous.name? // (.address // "" | sub("^[^.]+\\\\."; ""))) as $n',
    '            | if ($k | length) > 0 and ($n | length) > 0 then "\\($k) \\($n)" else error("unreadable deletion") end)',
    '          elif .kind == "variable.delete" then',
    '            ((if (.summary? // "") | startswith("Delete variable ") then',
    '                (.summary | sub("^Delete variable "; ""))',
    "              else",
    '                ((.address // "" | sub("^[^.]+\\\\."; "")) + "." + (.variable // ""))',
    "              end) as $n",
    '            | if ($n | length) > 0 and ($n | startswith(".") | not) and ($n | endswith(".") | not) then "variable \\($n)" else error("unreadable variable deletion") end)',
    "          else",
    '            ((.address // "" | split(".")[0]) as $k',
    '            | (.address // "" | sub("^[^.]+\\\\."; "")) as $n',
    '            | (.summary? // "") as $s',
    '            | if ($k | length) > 0 and ($n | length) > 0 and ($s | length) > 0 then "\\($k) \\($n) (\\($s))"',
    '              elif ($s | length) > 0 then "\\(.kind) \\($s)"',
    '              else error("unreadable destructive change") end)',
    "          end",
    "      ] as $items",
    '    | if ((.destructive // false) == true) and (($items | length) == 0) then',
    '        error("plan marked destructive with no destructive items")',
    "      else",
    '        ($items | sort | join("\\n"))',
    "      end",
    '  \' "$1"',
    "}",
    "",
    "# plan_needs_apply <plan_file>: succeeds when the plan has changes or a partial ownership claim to apply",
    "plan_needs_apply() {",
    '  jq -e \'((.changeSet.changes | length) > 0) or ((.claim // false) == true)\' "$1" >/dev/null 2>&1',
    "}",
    "",
    "# apply_reason <environment>: Railway's own error from the newest failed environment patch, if any",
    "apply_reason() {",
    "  local env_id reason",
    `  env_id="$(railway status --json 2>/dev/null | jq -r --arg env "$1" '[.environments.edges[]?.node | select(.name == $env) | .id][0] // .environment?.id // .environmentId // empty' 2>/dev/null)" || return 0`,
    '  [ -n "$env_id" ] || return 0',
    "  # shellcheck disable=SC2016 # $id is GraphQL's own",
    `  reason="$(railway api 'query($id: String!) { environmentPatches(environmentId: $id, first: 10) { edges { node { createdAt status message lastAppliedError } } } }' --raw-var "id=$env_id" 2>/dev/null | jq -r '[.data.environmentPatches.edges[]?.node | select(.status == "FAILED" and (.lastAppliedError // "") != "")] | sort_by(.createdAt) | reverse | .[0].lastAppliedError // empty' 2>/dev/null)" || return 0`,
    '  [ -z "$reason" ] || echo "deploy: Railway\'s reason: $reason" >&2',
    "}",
    ...(movesEmpty
      ? [
          "",
          "# empty_moves <plan1_file> <plan2_file>: succeeds when plan2 destroys nothing and only moves databases plan1 creates",
          "empty_moves() {",
          '  [ -s "$1" ] && [ -s "$2" ] || return 1',
          '  jq -e --slurpfile p2 "$2" \'',
          "    ([ .changeSet.changes[]?",
          '       | select(.kind == "resource.create" and ((.resource.type? == "database") or ((.address // "") | startswith("database."))))',
          '       | (.resource.name? // ((.address // "") | sub("^database\\\\."; "")))',
          "       | select(length > 0)",
          "     ] | unique) as $created",
          "    | ($p2[0].changeSet.changes // []) as $c2",
          "    | ($created | length) > 0",
          "      and ($c2 | length) > 0",
          "      and ($c2 | all(",
          '        .kind == "resource.update"',
          '        and ((.summary // "") | test("^Move database [^[:space:]]+ to "))',
          '        and (((.summary // "") | capture("^Move database (?<db>[^[:space:]]+) to ").db) as $db | ($created | index($db)) != null)',
          "      ))",
          '  \' "$1" >/dev/null 2>&1',
          "}",
        ]
      : []),
    "",
    "# settle <environment>: plans and applies the file",
    "settle() {",
    `  local plan_file${movesEmpty ? " plan2_file" : ""} deletions fingerprint item answer apply_yes rc=0`,
    '  link "$1"',
    "  ensure_sdk",
    '  plan_file="$(mktemp "${TMPDIR:-/tmp}/railway-plan.XXXXXX")"',
    '  plan_files+=("$plan_file")',
    '  if ! railway config plan --out "$plan_file"; then',
    '    echo "deploy: railway config plan failed ($1); nothing was applied" >&2',
    "    return 1",
    "  fi",
    '  if ! deletions="$(read_deletions "$plan_file" 2>/dev/null)"; then',
    '    echo "deploy: cannot read the plan output ($1); stopping rather than guessing whether it deletes anything" >&2',
    "    return 1",
    "  fi",
    '  if [ -n "$deletions" ]; then',
    '    fingerprint="$(hash_text "$(printf \'%s\\n%s\' "$1" "$deletions")")" || return 1',
    '    echo "deploy: this plan deletes or destructively changes ($1):" >&2',
    "    while IFS= read -r item; do",
    '      [ -z "$item" ] || echo "  - $item" >&2',
    '    done <<<"$deletions"',
    '    if [ -n "$confirm_deletions" ]; then',
    '      if [ "$confirm_deletions" != "$fingerprint" ]; then',
    '        echo "deploy: --confirm-deletions=$confirm_deletions does not match this plan\'s deletions (they have changed since or differ)" >&2',
    '        echo "deploy: re-run with --confirm-deletions=$fingerprint to confirm this exact list" >&2',
    "        return 1",
    "      fi",
    '      apply_yes="--yes"',
    "    elif [ -t 0 ]; then",
    "      # Even with --yes, deletions require a separate confirmation at the terminal.",
    '      printf \'Confirm these exact deletions in %s? Type yes to continue: \' "$1" >&2',
    '      IFS= read -r answer || answer=""',
    '      if [ "$answer" != "yes" ]; then',
    '        echo "deploy: deletions were not confirmed; nothing was applied" >&2',
    "        return 1",
    "      fi",
    '      apply_yes="$YES"',
    "    else",
    '      echo "deploy: --yes alone never confirms deletions, and no terminal is attached" >&2',
    '      echo "deploy: re-run with --confirm-deletions=$fingerprint to confirm this exact list" >&2',
    "      return 1",
    "    fi",
    "    # shellcheck disable=SC2086 # apply_yes is empty or --yes",
    '    if railway config apply --plan "$plan_file" $apply_yes --confirm-destructive; then return 0; else rc=$?; fi',
    '    apply_reason "$1"',
    '    return "$rc"',
    "  fi",
    '  if [ -n "$confirm_deletions" ]; then',
    '    echo "deploy: --confirm-deletions=$confirm_deletions was passed, but this plan has no deletions; refusing rather than applying a changed plan" >&2',
    "    return 1",
    "  fi",
    '  if ! plan_needs_apply "$plan_file"; then',
    '    echo "deploy: .railway/railway.ts matches Railway ($1); nothing to apply"',
    "    return 0",
    "  fi",
    "  # shellcheck disable=SC2086 # YES is empty or one word",
    '  if railway config apply --plan "$plan_file" $YES; then return 0; else rc=$?; fi',
    ...(movesEmpty
      ? [
          '  if [ "$FIRST" = 1 ]; then',
          '    plan2_file="$(mktemp "${TMPDIR:-/tmp}/railway-plan.XXXXXX")"',
          '    plan_files+=("$plan2_file")',
          '    if railway config plan --out "$plan2_file" && empty_moves "$plan_file" "$plan2_file"; then',
          '      echo "deploy: moving newly created empty database to its region"',
          "      # shellcheck disable=SC2086 # YES is empty or one word",
          '      if railway config apply --plan "$plan2_file" $YES --confirm-destructive; then return 0; else rc=$?; fi',
          "    fi",
          "  fi",
        ]
      : []),
    '  apply_reason "$1"',
    '  return "$rc"',
    "}",
    "",
    ...(send === undefined ? [] : [...send.definition, ""]),
    ...perEnvironment(s, (env) => {
      const at = sh(env.name);
      const again = env.services.filter((x) => !uploaded(x));
      const body = [
        ...(hasRedeployable && allUploaded(env.services)
          ? [`if [ "$REDEPLOY" = 1 ] && [ "$FIRST" = 0 ]; then echo ${sh(`deploy: --redeploy does nothing in ${env.name}: every service here is uploaded on every run`)} >&2; exit 2; fi`]
          : []),
        `stamp=$(sh ${STAMP}${checks(env)})`,
        'eval "$stamp"',
        ...(sync ? [`[ "$FIRST" = 1 ] || bash ${FILE_SYNC_SECRETS} ${at}`] : []),
        `settle ${at}`,
      ];
      if (provision || sync) {
        body.push('if [ "$FIRST" = 1 ]; then', ...(provision ? [`  bash ${FILE_PROVISION} ${at} --passwords`] : []), ...(sync ? [`  bash ${FILE_SYNC_SECRETS} ${at}`] : []), "fi");
      }
      for (const x of env.services) if (x.freeAddress) body.push(`free_address ${sh(x.name)} ${at} ${x.port ?? "''"}`);
      for (const x of env.services.filter(uploaded)) {
        body.push(`upload ${sh(x.name)} ${at} ${sh(uploadPath(dir, x))}`);
        for (const url of healthPages(x)) body.push(`wait_healthy ${waitFor(x, url)} ${x.process?.healthTimeoutSeconds ?? HEALTH_SECONDS}`);
      }
      if (again.length > 0) {
        body.push('if [ "$REDEPLOY" = 1 ]; then');
        for (const x of again) {
          // A service with no source has nothing to deploy again until somebody has uploaded it.
          const guard = x.source === undefined ? '[ "$FIRST" = 1 ] || ' : "";
          body.push(`  ${guard}railway redeploy --service ${sh(x.name)} --yes`);
          for (const url of healthPages(x)) body.push(`  ${guard}wait_healthy ${waitFor(x, url)} ${x.process?.healthTimeoutSeconds ?? HEALTH_SECONDS}`);
        }
        body.push("fi");
      }
      body.push(`bash ${FILE_DOCTOR} ${at}`);
      body.push(
        ...(send?.calls({
          root: sh(posix.join(posix.relative(dir, "."), projectDir)),
          deployed: [...env.services, ...env.databases].map((x) => x.node),
          environment: env.node,
          commit: '"$RELEASE_COMMIT"',
          version: '"$RELEASE_VERSION"',
        }) ?? []),
      );
      return body;
    }),
  ]);
}

// ── control.sh ───────────────────────────────────────────────────────────────

const CONTROL_SH = String.raw`
for tool in railway jq curl; do
  command -v "$tool" >/dev/null || { echo "control: $tool is not installed" >&2; exit 2; }
done
chosen=() width=7
for i in "~{!NAMES[@]}"; do
  if [ -n "$process" ] && [ "$process" != "~{NAMES[$i]}" ]; then continue; fi
  chosen+=("$i")
  [ "~{#NAMES[$i]}" -le "$width" ] || width="~{#NAMES[$i]}"
done
if [ "~{#chosen[@]}" = 0 ]; then
  if [ -n "$process" ]; then echo "control: there is no service $process here: ~{NAMES[*]}" >&2; else echo "control: no service runs in $ENVIRONMENT" >&2; fi
  exit 2
fi
if [ "$verb" = logs ] && [ -n "$follow" ] && [ "~{#chosen[@]}" -gt 1 ]; then
  echo "control: Railway streams one service at a time, name one of: ~{NAMES[*]}" >&2
  exit 2
fi
link "$ENVIRONMENT" || { echo "control: cannot link environment $ENVIRONMENT of Railway project $PROJECT" >&2; exit 1; }
[ "$verb" = logs ] || printf '%s on Railway, %s\n' "$PROJECT" "$ENVIRONMENT"

# deployments_json <service>: Railway's deployment list as JSON
deployments_json() { railway deployment list --service "$1" --environment "$ENVIRONMENT" --limit 20 --json; }
# deployments <service>: the status of each on Railway, newest first
deployments() { deployments_json "$1" | jq -r 'sort_by(.createdAt? // "") | reverse | .[].status'; }
serves() { grep -qx SUCCESS <<<"$1"; }
# can_go_back <id>: Railway still has the deployment's image
can_go_back() {
  # shellcheck disable=SC2016 # $id is GraphQL's own
  railway api 'query deployment($id: String!) { deployment(id: $id) { canRollback } }' --raw-var "id=$1" | jq -e '.data.deployment.canRollback == true' >/dev/null
}
${RELEASES_SH}
RESTART_TIMEOUT="~{RESTART_TIMEOUT:-30}"
# run_limited <seconds> <command...>: runs a command with a time limit; exits 124 if it did not return
run_limited() {
  local limit=$1 pid watcher rc=0
  shift
  if command -v timeout >/dev/null 2>&1; then
    timeout "$limit" "$@"
    return
  fi
  "$@" &
  pid=$!
  ( sleep "$limit" && kill "$pid" ) </dev/null >/dev/null 2>&1 &
  watcher=$!
  wait "$pid" 2>/dev/null || rc=$?
  kill "$watcher" 2>/dev/null || true
  wait "$watcher" 2>/dev/null || true
  if [ "$rc" = 143 ]; then return 124; fi
  return "$rc"
}

# Prints one service as it is. Succeeds when it is deployed and each of its pages answers.
report() { # <its place in NAMES>
  local name="~{NAMES[$1]}" all newest detail="" url code=0
  all="$(deployments "$name")" || { row "$name" unknown "Railway did not list its deployments"; return 1; }
  newest="~{all%%$'\n'*}"
  if ! serves "$all"; then
    case "$newest" in
      "") row "$name" stopped "it has no deployment: run deploy.sh" ;;
      ${UNDER_WAY}) row "$name" starting "its deployment is $newest" ;;
      *) row "$name" stopped "its newest deployment is $newest" ;;
    esac
    return 1
  fi
  [ "$newest" = SUCCESS ] || detail="its newest deployment is $newest, an older one serves"
  if [ "~{KINDS[$1]}" = job ]; then row "$name" waiting "~{detail:-its schedule starts it}"; return 0; fi
  while IFS= read -r url; do
    [ -n "$url" ] || continue
    if curl -fsS -o /dev/null --max-time 10 "$url" 2>/dev/null; then detail="~{detail:-health ok}"; else detail="$url does not answer 2xx" code=1; fi
  done <<<"~{PAGES[$1]}"
  row "$name" running "$detail"
  return "$code"
}

code=0
case "$verb" in
  status) for i in "~{chosen[@]}"; do report "$i" || code=1; done ;;
  logs)
    for i in "~{chosen[@]}"; do
      [ "~{#chosen[@]}" = 1 ] || printf '== %s ==\n' "~{NAMES[$i]}"
      if [ -n "$follow" ]; then
        railway logs --service "~{NAMES[$i]}" --environment "$ENVIRONMENT" || code=1
      else
        railway logs --service "~{NAMES[$i]}" --environment "$ENVIRONMENT" --lines ${CONTROL_LOG_LINES} || code=1
      fi
    done
    ;;
  stop)
    for i in "~{chosen[@]}"; do
      name="~{NAMES[$i]}"
      all="$(deployments "$name")" || { row "$name" unknown "Railway did not list its deployments"; code=1; continue; }
      case "~{all%%$'\n'*}" in
        "") row "$name" stopped "it has no deployment: run deploy.sh"; code=1; continue ;;
        ${UNDER_WAY}) row "$name" starting "a deployment is on its way: stop it again once that has ended"; code=1; continue ;;
      esac
      if ! serves "$all"; then row "$name" stopped "it was not running"; continue; fi
      SECONDS=0
      if railway down --service "$name" --environment "$ENVIRONMENT" --yes >/dev/null; then
        row "$name" stopped "Railway removed its deployment in $SECONDS s"
      else
        row "$name" running "Railway did not stop it"
        code=1
      fi
    done
    [ "$code" != 0 ] || echo 'No script here starts it again before "start" or the next deploy. A push to a connected branch is a deploy.'
    ;;
  start | restart)
    for i in "~{chosen[@]}"; do
      name="~{NAMES[$i]}" how="" started="" note="" place_status="" up=1
      json="$(deployments_json "$name")" || { row "$name" unknown "Railway did not list its deployments"; code=1; continue; }
      releases="$(judged <<<"$json")" || { row "$name" unknown "Railway did not list its deployments"; code=1; continue; }
      if [ -z "$releases" ]; then
        row "$name" stopped "it has no deployment: run deploy.sh"
        code=1
        continue
      fi
      IFS=$'\t' read -r top_id top_status _ top_release top_version top_commit _ _ _ <<<"$releases"
      case "$top_status" in
        ${UNDER_WAY}) row "$name" starting "a deployment is on its way ($top_status): try again once it has ended"; code=1; continue ;;
      esac
      if place="$(in_place "$releases")"; then
        IFS=$'\t' read -r place_id place_status release version commit place_first <<<"$place"
        case "$place_status" in
          SUCCESS)
            if [ "$verb" = restart ] && [ "~{KINDS[$i]}" = service ]; then
              started="$(title)"
              if [ "$place_first" = 1 ]; then
                rc=0
                run_limited "$RESTART_TIMEOUT" railway restart --service "$name" --yes >/dev/null || rc=$?
                if [ "$rc" = 124 ]; then
                  echo "control: railway restart for $name did not return within $RESTART_TIMEOUT s; checking health" >&2
                elif [ "$rc" != 0 ]; then
                  row "$name" running "Railway did not restart $started"
                  code=1
                  continue
                fi
              else
                # Railway's deploymentRestart runs asynchronously in place without changing the
                # deployment's id, status, createdAt or meta, and exposes no documented field
                # that tells the old process from the new one. Do not poll the old process's
                # health page and claim it restarted.
                # shellcheck disable=SC2016 # $id is GraphQL's own
                if railway api 'mutation deploymentRestart($id: String!) { deploymentRestart(id: $id) }' --raw-var "id=$place_id" | jq -e '.data.deploymentRestart == true' >/dev/null; then
                  row "$name" restarting "restart asked for $started; Railway runs it in the background and it may still be running (check: bash control.sh $ENVIRONMENT logs $name)"
                else
                  row "$name" running "Railway did not restart $started"
                  code=1
                fi
                continue
              fi
            fi
            ;;
          CRASHED | SLEEPING)
            started="$(title)"
            if [ "$place_first" = 1 ]; then
              how=redeploy
              railway redeploy --service "$name" --yes >/dev/null || { row "$name" stopped "Railway did not start $started again: bash rollback.sh $ENVIRONMENT --list --service $name names what to go back to"; code=1; continue; }
            else
              how=rollback
              # A newer failed upload sits above this crashed or sleeping deployment and may have changed
              # the service's current variables. deploymentRollback restores this release's own
              # variables; never fall back silently to deploymentRedeploy.
              if ! can_go_back "$place_id"; then
                row "$name" stopped "Railway will not roll back $started; redeploying it would give it the failed version's variables: check out $started and run bash deploy.sh $ENVIRONMENT"
                code=1
                continue
              fi
              # shellcheck disable=SC2016 # $id is GraphQL's own
              reply="$(railway api 'mutation deploymentRollback($id: String!) { deploymentRollback(id: $id) }' --raw-var "id=$place_id" 2>&1)" || true
              if ! jq -e '.data.deploymentRollback == true' >/dev/null 2>&1 <<<"$reply"; then
                reason="$(jq -r '(.errors // []) | map(.message // empty) | join("; ")' 2>/dev/null <<<"$reply")" || reason=""
                if [ -z "$reason" ] && ! jq -e 'type == "object"' >/dev/null 2>&1 <<<"$reply"; then
                  reason="$(printf '%s' "$reply" | tr '\n' ' ' | sed 's/  */ /g; s/^ //; s/ $//')"
                fi
                row "$name" stopped "Railway refused to roll back $started~{reason:+ ($reason)}; redeploying it would give it the failed version's variables: check out $started and run bash deploy.sh $ENVIRONMENT"
                code=1
                continue
              fi
            fi
            ;;
          REMOVED | REMOVING)
            how=rollback started="$(title)"
            if ! can_go_back "$place_id"; then
              row "$name" stopped "Railway no longer keeps the image of $started: run deploy.sh"
              code=1
              continue
            fi
            # shellcheck disable=SC2016 # $id is GraphQL's own
            railway api 'mutation deploymentRollback($id: String!) { deploymentRollback(id: $id) }' --raw-var "id=$place_id" | jq -e '.data.deploymentRollback == true' >/dev/null || { row "$name" stopped "Railway did not start $started"; code=1; continue; }
            ;;
        esac
      else
        release="$top_release" version="$top_version" commit="$top_commit"
        how=redeploy started="$(title)" note=" (no release was healthy yet)"
        echo "control: $name: no release was healthy yet; starting $started again" >&2
        if [ "$top_status" = REMOVED ] || [ "$top_status" = REMOVING ]; then
          # shellcheck disable=SC2016 # $id is GraphQL's own
          railway api 'mutation deploymentRedeploy($id: String!) { deploymentRedeploy(id: $id) { id status } }' --raw-var "id=$top_id" | jq -e '.data.deploymentRedeploy.id' >/dev/null || { row "$name" stopped "Railway did not start $started again (no release was healthy yet): run deploy.sh"; code=1; continue; }
        else
          railway redeploy --service "$name" --yes >/dev/null || { row "$name" stopped "Railway did not start $started again (no release was healthy yet): run deploy.sh"; code=1; continue; }
        fi
      fi
      deadline=$((SECONDS + ~{LIMITS[$i]}))
      until line="$(report "$i")"; do
        [ "$SECONDS" -lt "$deadline" ] || { code=1 up=0; break; }
        sleep 5
      done
      printf '%s%s%s\n' "$line" "~{started:+, started $started}" "$note"
      if [ "$up" = 0 ] && { [ "$how" = redeploy ] || [ "$place_status" = CRASHED ] || [ "$place_status" = SLEEPING ]; }; then echo "control: $name: $started did not come up: bash rollback.sh $ENVIRONMENT --list --service $name names what to go back to" >&2; fi
    done
    ;;
esac
exit "$code"`.replaceAll("~{", "${");

/** Where `status` asks a page, and what comes before it when a page may be only a path. */
const ASK_PAGE = '    if curl -fsS -o /dev/null --max-time 10 "$url" 2>/dev/null;';
const FIND_PAGE = `    url="$(page "$name" "$url")" || { detail="it has no address: run ${FILE_DEPLOY}" code=1; continue; }\n`;

/** An environment's services, as control.sh and rollback.sh read them. */
const hasServices = (env: RailwayEnvironment): string[] =>
  env.services.length === 0
    ? [":"]
    : env.services.map((x) => `has ${sh(x.name)} ${x.cron === undefined ? "service" : "job"} ${x.process?.healthTimeoutSeconds ?? HEALTH_SECONDS} ${healthPages(x).length === 0 ? "''" : sh(healthPages(x).join("\n"))}`);

function controlSh(project: Project, dir: string): string {
  const s: Script = { project, file: FILE_CONTROL, dir, args: "<environment> start|stop|restart|pause|resume|status|logs [<service>] [--follow]" };
  return text([
    ...head(
      s,
      [
        "Runs what deploy.sh deployed, through Railway's own commands. `status` and `logs` only read; --follow",
        "goes with `logs`. Exit 0: running and healthy, or the word worked. 1: not. 2: wrong use, or Railway",
        "cannot do it.",
        "",
        "Needs: railway (logged in), jq, curl.",
      ],
      "set -uo pipefail",
    ),
    `usage() { echo ${sh(`usage: ${usage(s)}`)} >&2; exit 2; }`,
    '[ "$#" -gt 0 ] || usage',
    "shift",
    ...CONTROL_ARGS_SH,
    'case "$verb" in pause | resume)',
    `  echo "control: Railway cannot hold a pause: a push or a deploy starts the service again, and a schedule cannot be switched off. Nothing was changed." >&2`,
    "  exit 2 ;;",
    "esac",
    "",
    ...LINK,
    ...(freeAddresses(project) ? PAGE : []),
    "NAMES=() KINDS=() LIMITS=() PAGES=()",
    "# has <service> <service or job> <seconds it may take to be healthy> <its health pages, one a line>",
    'has() { NAMES+=("$1") KINDS+=("$2") LIMITS+=("$3") PAGES+=("$4"); }',
    ...perEnvironment(s, hasServices),
    ...CONTROL_ROW_SH,
  ]) + `${freeAddresses(project) ? CONTROL_SH.replace(ASK_PAGE, FIND_PAGE + ASK_PAGE) : CONTROL_SH}\n`;
}

// ── rollback.sh ──────────────────────────────────────────────────────────────

function rollbackSh(project: Project, dir: string): string {
  const s: Script = { project, file: FILE_ROLLBACK, dir, args: ROLLBACK_ARGS };
  const free = freeAddresses(project);
  return text([
    ...head(
      s,
      [
        "Goes back to an earlier release of one service: Railway starts the image it kept of it, with the",
        "variables it had then, and builds nothing. With no version it takes the release before the running",
        "one that was healthy and whose latest deployment did not fail; `--list` shows them. A project with several services needs --service. Exit 0: the older release",
        "runs and is healthy. 1: it does not, or there is none. 2: wrong use.",
        ROLLBACK_NOTE,
        "",
        "Needs: railway (logged in), jq, curl.",
      ],
      "set -uo pipefail",
    ),
    `usage() { echo ${sh(`usage: ${usage(s)}`)} >&2; exit 2; }`,
    ...ROLLBACK_FLAGS_SH,
    "",
    ...LINK,
    ...(free ? PAGE : ["page() { echo \"$2\"; }"]),
    "NAMES=() KINDS=() LIMITS=() PAGES=()",
    "# has <service> <service or job> <seconds it may take to be healthy> <its health pages, one a line>",
    'has() { NAMES+=("$1") KINDS+=("$2") LIMITS+=("$3") PAGES+=("$4"); }',
    ...perEnvironment(s, hasServices),
  ]) + `${rollbackBody(`.claude/skills/${skillName(project)}/SKILL.md`)}\n`;
}

// ── the deploy skill ─────────────────────────────────────────────────────────

function sourceText(s: Service): string {
  if (s.source === undefined) return "an upload by hand";
  if ("upload" in s.source) return `an upload of ${md(s.source.upload === "" ? "." : s.source.upload)} by ${FILE_DEPLOY}`;
  if ("image" in s.source) return md(s.source.image);
  return `${md(s.source.repo)}${s.source.branch === undefined ? "" : `, branch ${md(s.source.branch)}`}`;
}

function skillMd(project: Project, dir: string, send: SnapshotStep | undefined): string {
  const names = [...new Set(services(project).map((s) => s.name))].sort();
  const envs = project.environments.map((e) => e.name);
  const sync = copies(project);
  const provision = provisions(project);
  const script = (file: string): string => `bash ${dir}/${file}`;
  return text([
    "---",
    `name: ${skillName(project)}`,
    `description: Deploy Railway project ${project.name}${names.length === 0 ? "" : ` (${names.join(", ")})`} to ${envs.join(" or ")} from the generated deploy scripts. Use when asked to deploy it, ship it to Railway, rotate one of its secrets, or check its Railway deployment.`,
    "---",
    "",
    ...header(project, "SKILL.md", "<!--").map((l) => `${l} -->`),
    "",
    `# Deploy ${project.name} to Railway`,
    "",
    `Every deploy fact is in the model and in \`${SETTINGS_INPUT}\`; the files in \`${dir}/\` are written from`,
    "them. To change a deployment, change those and run `meta gen`, never the generated files.",
    "",
    "| Environment | Service | Runs | Domains | Variables Railway holds |",
    "|---|---|---|---|---|",
    ...project.environments.flatMap((e) =>
      e.services.map((s) => `| ${md(e.name)} | ${md(s.name)} | ${sourceText(s)} | ${s.freeAddress ? "Railway's free address" : s.hosts.length === 0 ? "none" : s.hosts.map(md).join(", ")} | ${s.variables.filter((v) => v.value === undefined && v.release !== true).map((v) => md(v.name)).join(", ") || "none"} |`),
    ),
    "",
    "## Before the first deploy",
    "",
    `- \`railway login\`. Each script links \`${dir}/\` to project ${project.name} itself; keep`,
    "  `.railway/node_modules/` and `.railway/config.json` there out of git.",
    `- The project (\`railway init --name ${project.name}\`) and its environments (${envs.map(md).join(", ")}) exist: \`railway environment new <name>\` makes one.`,
    ...(provision ? ["- An SSH key registered with Railway (`railway ssh keys`): the databases are set up through `railway ssh`."] : []),
    ...(reader(project) === READER_KEYS_AXI ? ["- A `keys-axi` identity that may read the keys (`keys-axi` with no arguments shows it)."] : []),
    ...(reader(project) === READER_ENVIRONMENT
      ? keysReadme(project.environments.map((e) => ({ name: e.name, places: placesRead(e) })), `${script(FILE_DEPLOY)} <environment>`)
      : []),
    "- `jq`, `npm` and `curl` on the path.",
    ...(send === undefined ? [] : [`- For its last step, ${FILE_DEPLOY} ${send.summary}: ${send.neededTools}.`]),
    "- If the project has services or databases already: an apply takes over every one of the same name, and",
    "  deletes each variable of it the file does not name. Read the plan first. A variable set by hand in",
    `  Railway goes under \`environments.<Env>.variables\` in \`${SETTINGS_INPUT}\`.`,
    "- If a service still has a Config as Code file (`railway.json` or `railway.toml`): Railway stops reading",
    "  it on 2027-01-01. Run `railway config migrate cutover` before the first plan, and delete the old file",
    "  only after the cutover and the first apply.",
    `- \`${script(FILE_DEPLOY)} <environment> --first\`.`,
    "",
    "## Deploy",
    "",
    `1. \`${script(FILE_DOCTOR)} <environment>\` to see where things stand. It prints names, never values.`,
    ...(sync ? [`2. \`${script(FILE_SYNC_SECRETS)} <environment> --dry-run\` to see which keys will be copied.`] : []),
    `${sync ? 3 : 2}. \`${script(FILE_DEPLOY)} <environment>\`: shows the plan of \`${FILE_RAILWAY_TS}\` and applies it after`,
    "   confirmation. If the plan deletes anything, each deletion is listed by kind and name; at a terminal a",
    "   separate yes is asked, and without a terminal it stops and prints `--confirm-deletions=<hash>` for that exact list.",
    ...(takesRedeploy(project)
      ? [
          "   Add `--redeploy` to deploy again now and wait for the health check.",
          ...redeployExceptions(project).map((x) => `   ${x}`),
        ]
      : []),
    `${sync ? 4 : 3}. \`${script(FILE_DOCTOR)} <environment>\` again. Every line should be \`ok\`.`,
    "",
    ...(names.length === 0
      ? []
      : [
          "## Start, stop and look",
          "",
          `\`${script(FILE_CONTROL)} <environment> start|stop|restart|pause|resume|status|logs [<service>] [--follow]\`. \`status\` and \`logs\``,
          "only read. It exits 0 when the services run and are healthy or the word worked, 1 when not, 2 for wrong use.",
          "After `stop` and `start`, look at `status`. `start` and `restart` bring back the release that last came up, never an older one. A push to a connected branch deploys a stopped service again.",
          "",
        ]),
    ...(names.length === 0
      ? []
      : [
          `## ${ROLLBACK_SECTION}`,
          "",
          `\`${script(FILE_ROLLBACK)} <environment>${names.length === 1 ? "" : " --service <service>"}\` starts the release before the running one again and waits`,
          "until it is healthy; one that was never healthy, or whose latest deployment failed, is not chosen. `--list` shows what there is to go back to; name one by its version, its commit or its id",
          "to go back to it. Railway keeps an old image for some hours or days, by your plan",
          "(https://docs.railway.com/pricing/plans#image-retention-policy). For an older release, check out its commit",
          `and run \`${FILE_DEPLOY}\`, or for an image set its tag and run \`${FILE_DEPLOY}\`.`,
          "",
          "The older release has the variables it had then, a key that was changed since included. The next deploy, a push",
          "to a connected branch included, brings the newer release and the current variables back.",
          "",
          "A release that fails Railway's own health check never takes over: the one before keeps serving.",
          ...(services(project).some((x) => x.mount !== undefined) ? ["Not so for a service with a volume, which Railway stops before it starts the new one."] : []),
          "",
          ROLLBACK_NOTE,
          ...ROLLBACK_SCHEMA,
          ...(project.environments.some((e) => e.databases.some((d) => d.engine === "postgres"))
            ? [
                "Before a migration that renames or drops something, take a backup of the database: in Railway, its volume's",
                "Backups tab, or `pg_dump`. If the older release cannot use the database any more, deploy the newer one again.",
                "Only if that does not help, restore the backup as well, which loses everything written since.",
              ]
            : ["If the older release cannot use the database any more, deploy the newer one again."]),
          "Rollback was run on Railway; the later changes were tested against stand-ins only.",
          "",
        ]),
    "## Rules",
    "",
    "- Never print a secret value, put one on a command line, or paste one into a file.",
    ...(sync ? [`- To rotate a key, change it in its store, then run \`${FILE_SYNC_SECRETS}\` and deploy${takesRedeploy(project) ? " with \`--redeploy\`" : ""}.`] : []),
    ...(provision ? [`- To rotate a database password: \`${FILE_PROVISION} <environment> --passwords\`, then \`${FILE_DEPLOY} <environment>${takesRedeploy(project) ? " --redeploy" : ""}\`. Between`, "  the two, a service that opens a new connection is refused."] : []),
    ...redeployExceptions(project).map((x) => `- ${x}`),
    "- Never pass `--confirm-deletions` or `--confirm-destructive` without a person's explicit go-ahead for that exact list.",
    `- What Railway's file cannot hold is in \`${dir.slice(0, dir.lastIndexOf("/"))}/${FILE_UNEXPRESSED}\`, each with what to do instead.`,
  ]);
}

// ── unexpressed.md ───────────────────────────────────────────────────────────

function unexpressedMd(platform: string, projects: readonly Project[]): string {
  return text([
    `<!-- @generated by ${RAILWAY_PACKAGE} (${FILE_UNEXPRESSED}) — ${GENERATED_EDIT_NOTE} -->`,
    "",
    `# Not expressed in the ${platform} files`,
    "",
    `What the model and ${SETTINGS_INPUT} say that \`${FILE_RAILWAY_TS}\` cannot hold, or leaves to something`,
    "else, and what to do instead. Each is listed so nobody reads its absence as a decision.",
    ...projects.flatMap((p) =>
      p.environments.flatMap((e) => (e.facts.length === 0 ? [] : ["", `## ${p.name}, ${e.node.name}`, "", ...[...new Set(e.facts)].map((f) => `- ${f}`)])),
    ),
  ]);
}

/**
 * Every file for `root` under `settings`, each path under `prefix` except the skills'. Empty when
 * no target's platform names this pack's emitter. Throws one RailwayError listing every setting,
 * schedule and name Railway would refuse, and whatever the names contract and the provisioning
 * scripts throw.
 */
export function railwayTree(root: MetaRoot, settings: Settings, modelHash: string, prefix = "", project = "."): RailwayFile[] {
  const projects = railwayProjects(root, settings);
  const send = projects.length === 0 ? undefined : snapshotStep(settings);
  const files: RailwayFile[] = projects.length === 0 ? [] : stampFiles(modelHash).map((f) => ({ ...f, path: `${prefix}${f.path}` }));
  for (const p of projects) {
    const dir = `${prefix}deploy/${p.platform}/${p.slug}`;
    const add = (file: string, content: string): void => void files.push({ path: `${dir}/${file}`, content });
    add(FILE_RAILWAY_TS, renderRailwayTs(p, header(p, FILE_RAILWAY_TS, "//")));
    add(FILE_DEPLOY, deploySh(p, dir, send, project, settings));
    add(FILE_DOCTOR, doctorSh(p, dir));
    if (services(p).length > 0) {
      add(FILE_CONTROL, controlSh(p, dir));
      add(FILE_ROLLBACK, rollbackSh(p, dir));
    }
    if (copies(p)) add(FILE_SYNC_SECRETS, syncSecretsSh(p, dir));
    if (provisions(p)) {
      add(FILE_PROVISION, provisionSh(p, dir));
      const scripts = new Map(p.environments.flatMap((e) => e.databases.flatMap((d) => (d.script === undefined ? [] : [[d.script.database, d.script.sql] as const]))));
      for (const [database, sql] of scripts) add(`provision/${database}.sql`, sql);
    }
    files.push({ path: `.claude/skills/${skillName(p)}/SKILL.md`, content: skillMd(p, dir, send) });
  }
  for (const platform of [...new Set(projects.map((p) => p.platform))]) {
    files.push({ path: `${prefix}deploy/${platform}/${FILE_UNEXPRESSED}`, content: unexpressedMd(platform, projects.filter((p) => p.platform === platform)) });
  }
  return files.sort((a, b) => cmp(a.path, b.path));
}
