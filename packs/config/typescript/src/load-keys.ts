/**
 * The start script a deploy pack generates for one app: `sh load-keys.sh <command>`. It asks the
 * key stores for that app's own names, puts them in the environment and becomes the command, so
 * the app gets its settings the same way whatever language it is written in.
 *
 * What it promises, each with a test in `test/load-keys.test.ts`:
 *  - it asks for the names in the model and no other;
 *  - a store that does not answer, refuses, or lacks a required key stops the start, naming the
 *    setting and never a value;
 *  - it writes nothing to disk, and no value is on a command line, in a message or in a shell trace;
 *  - it replaces itself with the command, so signals and the exit code are the command's own.
 *
 * One kind of store is one entry of {@link READERS}: how a script opens the store, and how it asks
 * for one name. A new kind is one entry more; nothing else in the script knows which kinds exist.
 */
import {
  DEFAULT_INFISICAL_URL,
  STORE_KEY_ENV,
  STORE_KEY_PATH,
  STORE_KEY_PROJECT,
  STORE_KEY_URL,
  STORE_PRODUCT_ENV_FILE,
  STORE_PRODUCT_INFISICAL,
} from "./constants.js";
import type { SecretStore } from "./stores.js";

/** The start script's file name, in every deploy pack. */
export const FILE_LOAD_KEYS = "load-keys.sh";

/** How long the script waits for one answer of a store. */
export const LOAD_KEYS_SECONDS = 10;

/** One variable the script fills. */
export interface LoadKey {
  /** The environment variable the app reads. */
  readonly name: string;
  /** What a message calls it: `setting payments.stripeKey`. */
  readonly what: string;
  /** The key's name in the store. */
  readonly key: string;
  /** The store it is in, by its name in `secrets.stores`. */
  readonly store: string;
  readonly required: boolean;
  /** What an optional key has when the store does not hold it; absent, the variable is left out. */
  readonly default?: string;
}

export interface StartScript {
  /** The app's name in the messages. */
  readonly app: string;
  readonly keys: readonly LoadKey[];
  readonly stores: readonly SecretStore[];
  /** Comment lines for the top of the file, each starting with `#`. */
  readonly header: readonly string[];
}

/** A key list or a store no start script can be written for. Every problem is listed. */
export class LoadKeysError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`The keys cannot be loaded at start:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "LoadKeysError";
  }
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** One word for a POSIX shell. */
const quoted = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

const upper = (store: string): string => store.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase();

// ── the stores ───────────────────────────────────────────────────────────────

interface Reader {
  /** What is wrong with the store's settings, for a script. */
  problems(store: SecretStore): string[];
  /** The variables the host gives the script to open the store. Each may be `<NAME>_FILE` instead where `orFile`. */
  hostVariables(store: SecretStore): readonly string[];
  /** The programs the script needs for it. */
  readonly tools: readonly string[];
  /** Shell functions, written once however many stores of the kind there are. */
  readonly functions: string;
  /** Runs before the environment is cleaned: takes what the host gave. `n` is the store's number in this script. */
  take(store: SecretStore, n: number): string[];
  /** The body of `mo_ask_<n>`: asks for the key `$1`, and leaves `mo_found` (1 or empty) and `mo_value`. */
  ask(store: SecretStore, n: number): string[];
}

/** The variables an Infisical store's login comes in. */
export const infisicalLogin = (store: string): { readonly id: string; readonly secret: string } => ({
  id: `KEYS_${upper(store)}_CLIENT_ID`,
  secret: `KEYS_${upper(store)}_CLIENT_SECRET`,
});

/** The variable that says where a local file is when it is not at its own path, such as inside a container. */
export const localFileVariable = (store: string): string => `KEYS_${upper(store)}_FILE`;

/** Addresses whose traffic does not leave the machine or its private network: the only ones a login may go to without TLS. */
const PRIVATE_HOST = /^(localhost|127(\.\d{1,3}){3}|\[::1\]|[^.:]+|.+\.internal)$/;

function infisicalUrl(store: SecretStore): { readonly url: string } | { readonly problem: string } {
  const at = `secrets.stores.${store.name}.${STORE_KEY_URL}`;
  const raw = store.values[STORE_KEY_URL] ?? DEFAULT_INFISICAL_URL;
  if (!URL.canParse(raw)) return { problem: `${at} is "${raw}": give the store's address, such as "${DEFAULT_INFISICAL_URL}" or "http://127.0.0.1:8080"` };
  const url = new URL(raw);
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") return { problem: `${at} holds more than an address: a login never goes in the settings` };
  if (url.protocol !== "https:" && (url.protocol !== "http:" || !PRIVATE_HOST.test(url.hostname))) {
    return { problem: `${at} is "${raw}": it has to start with https://, because the store's login is sent there (http:// is for a relay on this machine, such as http://127.0.0.1:8080 or http://host.docker.internal:8080)` };
  }
  return { url: `${url.origin}${url.pathname.replace(/\/+$/, "")}` };
}

/** The address a start script asks an Infisical store at, or undefined when its settings are wrong. */
export function infisicalAddress(store: SecretStore): string | undefined {
  const read = infisicalUrl(store);
  return "url" in read ? read.url : undefined;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const JSON_SH = String.raw`# Reads one text out of a JSON answer, and prints it with a "." behind it, so that the shell keeps a last line
# end. Exit 3: it is not there. 4: the store hides it from this login. 5: this is not JSON.
mo_json() { # <where, as a.b>
  LC_ALL=C awk -v want="$1" '
    function fail() { exit 5 }
    function space() { while (i <= n && index(" \t\r\n", substr(s, i, 1))) i++ }
    function hex(  k, v, d) {
      v = 0
      for (k = 1; k <= 4; k++) {
        d = index("0123456789abcdef", tolower(substr(s, i + k, 1)))
        if (d == 0 || i + k > n) fail()
        v = v * 16 + d - 1
      }
      i += 4
      return v
    }
    function utf8(u) {
      if (u < 128) return sprintf("%c", u)
      if (u < 2048) return sprintf("%c%c", 192 + int(u / 64), 128 + u % 64)
      if (u < 65536) return sprintf("%c%c%c", 224 + int(u / 4096), 128 + int(u / 64) % 64, 128 + u % 64)
      return sprintf("%c%c%c%c", 240 + int(u / 262144), 128 + int(u / 4096) % 64, 128 + int(u / 64) % 64, 128 + u % 64)
    }
    function text(  out, c, u, low) {
      out = ""
      for (i++; i <= n; i++) {
        c = substr(s, i, 1)
        if (c == "\"") { i++; return out }
        if (c != "\\") { out = out c; continue }
        i++
        c = substr(s, i, 1)
        if (c == "n") out = out "\n"
        else if (c == "t") out = out "\t"
        else if (c == "r") out = out "\r"
        else if (c == "b") out = out "\b"
        else if (c == "f") out = out "\f"
        else if (c == "u") {
          u = hex()
          if (u == 0) fail()
          if (u >= 55296 && u < 56320 && substr(s, i + 1, 2) == "\\u") {
            i += 2
            low = hex()
            if (low < 56320 || low > 57343) fail()
            u = 65536 + (u - 55296) * 1024 + low - 56320
          }
          out = out utf8(u)
        }
        else if (index("\"\\/", c)) out = out c
        else fail()
      }
      fail()
    }
    function value(at,  c, name, start) {
      space()
      c = substr(s, i, 1)
      if (c == "\"") {
        c = text()
        if (at == want) { found = 1; answer = c }
      } else if (c == "{") {
        i++
        space()
        if (substr(s, i, 1) == "}") { i++; return }
        while (1) {
          space()
          if (substr(s, i, 1) != "\"") fail()
          name = text()
          space()
          if (substr(s, i, 1) != ":") fail()
          i++
          value(at == "" ? name : at "." name)
          space()
          c = substr(s, i, 1)
          i++
          if (c == "}") return
          if (c != ",") fail()
        }
      } else if (c == "[") {
        i++
        space()
        if (substr(s, i, 1) == "]") { i++; return }
        while (1) {
          value(at "[]")
          space()
          c = substr(s, i, 1)
          i++
          if (c == "]") return
          if (c != ",") fail()
        }
      } else {
        start = i
        while (i <= n && !index(",]} \t\r\n", substr(s, i, 1))) i++
        if (i == start) fail()
        if (at == want "Hidden" && substr(s, start, i - start) == "true") hidden = 1
      }
    }
    { s = s $0 "\n" }
    END {
      n = length(s)
      i = 1
      value("")
      space()
      if (i <= n) exit 5
      if (hidden) exit 4
      if (!found) exit 3
      printf "%s.", answer
    }'
}`;

const INFISICAL: Reader = {
  problems(store) {
    const url = infisicalUrl(store);
    return [
      ...(store.values[STORE_KEY_PROJECT] === undefined ? [`secrets.stores.${store.name}: an ${STORE_PRODUCT_INFISICAL} store needs "${STORE_KEY_PROJECT}" (the Infisical project slug or id)`] : []),
      ...("problem" in url ? [url.problem] : []),
    ];
  },
  hostVariables(store) {
    const { id, secret } = infisicalLogin(store.name);
    return [id, secret];
  },
  tools: ["curl", "awk"],
  functions: `mo_nl="
"

# A login: a variable, or a file that <variable>_FILE names.
mo_take() { # <variable>
  eval "mo_given=\\\${$1:-} mo_from=\\\${$1_FILE:-}"
  unset "$1" "$1_FILE"
  [ -n "$mo_from" ] || return 0
  mo_given=$(cat -- "$mo_from" 2>/dev/null) || mo_cannot "$mo_from, which $1_FILE names, cannot be read by user $(id -u)"
}

${JSON_SH}

# Asks a store one thing. The request comes in on a pipe, so curl's command line shows no login and no key.
# Leaves mo_answer: the body, and the HTTP status on a last line.
mo_curl() {
  curl -q --silent --config - --connect-timeout ${LOAD_KEYS_SECONDS} --max-time ${LOAD_KEYS_SECONDS} --write-out '\\n%{http_code}' 2>/dev/null
}
mo_answered() { # <curl's exit code>
  case $1 in
    0) ;;
    28) mo_cannot "store \\"$mo_store\\" did not answer within ${LOAD_KEYS_SECONDS} seconds when asked for $mo_what" ;;
    5 | 6 | 7) mo_cannot "store \\"$mo_store\\" cannot be reached at $mo_url, to ask for $mo_what" ;;
    35 | 60 | 77) mo_cannot "store \\"$mo_store\\" at $mo_url has no certificate that is trusted here (curl exit $1; a slim image may lack its ca-certificates package), to ask for $mo_what" ;;
    *) mo_cannot "store \\"$mo_store\\" at $mo_url gave no answer (curl exit $1) when asked for $mo_what" ;;
  esac
  mo_status=\${mo_answer##*"$mo_nl"}
  mo_answer=\${mo_answer%"$mo_nl"*}
}

# Logs in with what the host gave, and leaves the pass in mo_pass.
mo_login() { # <client id> <client secret> <the id's variable> <the secret's variable>
  [ -n "$1" ] || mo_cannot "$3 is not set, and store \\"$mo_store\\" needs it to log in, to ask for $mo_what"
  [ -n "$2" ] || mo_cannot "$4 is not set, and store \\"$mo_store\\" needs it to log in, to ask for $mo_what"
  case $1$2 in *[!A-Za-z0-9._~+/=-]*) mo_cannot "$3 or $4 has a character that no login of store \\"$mo_store\\" has" ;; esac
  mo_answer=$(printf 'url = "%s/api/v1/auth/universal-auth/login"\\n%sheader = "Content-Type: application/json"\\ndata = "{\\\\"clientId\\\\":\\\\"%s\\\\",\\\\"clientSecret\\\\":\\\\"%s\\\\"}"\\n' "$mo_url" "$mo_direct" "$1" "$2" | mo_curl)
  mo_answered $?
  case $mo_status in
    200) ;;
    400 | 401 | 403 | 404) mo_cannot "store \\"$mo_store\\" refused the login in $3 and $4 (HTTP $mo_status), to ask for $mo_what" ;;
    *) mo_cannot "store \\"$mo_store\\" answered HTTP $mo_status to the login, to ask for $mo_what" ;;
  esac
  mo_pass=$(printf '%s' "$mo_answer" | mo_json accessToken) || mo_cannot "store \\"$mo_store\\" at $mo_url did not answer the login as Infisical does, to ask for $mo_what"
  mo_pass=\${mo_pass%.}
  case $mo_pass in '' | *[!A-Za-z0-9._~+/=-]*) mo_cannot "store \\"$mo_store\\" at $mo_url did not answer the login as Infisical does, to ask for $mo_what" ;; esac
}

mo_infisical() { # <the key, as an address has it> <the key> <the rest of the address>
  mo_answer=$(printf 'url = "%s/api/v3/secrets/raw/%s?%s"\\n%sheader = "Authorization: Bearer %s"\\n' "$mo_url" "$1" "$3" "$mo_direct" "$mo_pass" | mo_curl)
  mo_answered $?
  case $mo_status in
    200) ;;
    401 | 403) mo_cannot "store \\"$mo_store\\" refused to give $mo_what (HTTP $mo_status): its login may not read that key" ;;
    404)
      # A key that is not there names itself; a wrong project or environment does not, and is never taken for a missing key.
      mo_said=$(printf '%s' "$mo_answer" | mo_json message) || mo_said=
      mo_said=\${mo_said%.}
      case $mo_said in
        *"'$2'"* | 'Secret not found.' | 'Secret not found') return 0 ;;
        *) mo_cannot "store \\"$mo_store\\" has no such project or environment, or its login may not see it (HTTP 404), when asked for $mo_what" ;;
      esac
      ;;
    *) mo_cannot "store \\"$mo_store\\" answered HTTP $mo_status when asked for $mo_what" ;;
  esac
  mo_value=$(printf '%s' "$mo_answer" | mo_json secret.secretValue)
  case $? in
    0) mo_value=\${mo_value%.} mo_found=1 ;;
    4) mo_cannot "store \\"$mo_store\\" hides the value of $mo_what from this login: it may see the key's name and not read it" ;;
    *) mo_value='' && mo_cannot "store \\"$mo_store\\" at $mo_url did not answer as Infisical does when asked for $mo_what" ;;
  esac
}`,
  take(store, n) {
    const { id, secret } = infisicalLogin(store.name);
    return [`mo_take ${id}`, `mo_id_${n}=$mo_given`, `mo_take ${secret}`, `mo_secret_${n}=$mo_given`, `mo_pass_${n}=''`];
  },
  ask(store, n) {
    const read = infisicalUrl(store);
    const url = "url" in read ? read.url : "";
    const { id, secret } = infisicalLogin(store.name);
    const project = store.values[STORE_KEY_PROJECT] ?? "";
    const where = [
      `${UUID.test(project) ? "workspaceId" : "workspaceSlug"}=${encodeURIComponent(project)}`,
      `environment=${encodeURIComponent(store.values[STORE_KEY_ENV] ?? store.name)}`,
      "secretPath=%2F",
      "expandSecretReferences=true",
      "include_imports=true",
    ].join("&");
    return [
      `mo_url=${quoted(url)}`,
      // A relay on this machine is never asked through the proxy the rest of the world is asked through.
      `mo_direct=${url.startsWith("http:") ? `'noproxy = "*"'"$mo_nl"` : "''"}`,
      `if [ -z "$mo_pass_${n}" ]; then`,
      `  mo_login "$mo_id_${n}" "$mo_secret_${n}" ${id} ${secret}`,
      `  mo_pass_${n}=$mo_pass`,
      "fi",
      `mo_pass=$mo_pass_${n}`,
      `mo_infisical "$2" "$1" ${quoted(where)}`,
    ];
  },
};

/**
 * `mo_private <file>` and `mo_file <file> <key>`: the one way a private file of keys is read, by a start script and
 * by a script on the machine that deploys. They read `mo_store` and `mo_what`, stop through `mo_cannot <why>`, and
 * leave `mo_found` and `mo_value`.
 */
export const PRIVATE_FILE_SH = `# Stops unless the file is one that only its owner can read.
mo_private() { # <file>
  case $(ls -ldL -- "$1" 2>/dev/null) in
    -???------*) ;;
    -*) mo_cannot "$1, store \\"$mo_store\\", can be read or changed by others than its owner: run chmod 600 $1 (asked for $mo_what)" ;;
    *) mo_cannot "$1, store \\"$mo_store\\", is not a file that can be read, to ask for $mo_what" ;;
  esac
}

# Reads one key of a file of NAME=value lines. A value stands as it is, or in quotes; nothing in it is run or replaced.
mo_file() { # <file> <the key>
  [ -r "$1" ] || mo_cannot "$1, store \\"$mo_store\\", is not there or cannot be read by user $(id -u), to ask for $mo_what"
  mo_value=$(LC_ALL=C awk -v want="$2" '
    function trim(x) { sub(/^[ \\t]+/, "", x); sub(/[ \\t\\r]+$/, "", x); return x }
    {
      line = trim($0)
      if (line ~ /^#/ || !(at = index(line, "="))) next
      name = trim(substr(line, 1, at - 1))
      sub(/^export[ \\t]+/, "", name)
      if (name != want) next
      found = 1
      bad = 0
      answer = trim(substr(line, at + 1))
      quote = substr(answer, 1, 1)
      if (quote == "\\"" || quote == "\\047") {
        if (length(answer) < 2 || substr(answer, length(answer)) != quote) bad = 1
        answer = substr(answer, 2, length(answer) - 2)
        if (index(answer, quote) || (quote == "\\"" && answer ~ /[\\\\$\`]/)) bad = 1
      }
    }
    END {
      if (bad) exit 4
      if (!found) exit 3
      printf "%s.", answer
    }' "$1")
  case $? in
    0) mo_value=\${mo_value%.} mo_found=1 ;;
    3) ;;
    4) mo_cannot "the line of $2 in $1, store \\"$mo_store\\", has quotes that cannot be read one way only: put the value in single quotes, or in none ($mo_what)" ;;
    *) mo_cannot "$1, store \\"$mo_store\\", cannot be read, to ask for $mo_what" ;;
  esac
}`;

const LOCAL_FILE: Reader = {
  problems(store) {
    const path = store.values[STORE_KEY_PATH];
    const at = `secrets.stores.${store.name}.${STORE_KEY_PATH}`;
    if (path === undefined) return [`secrets.stores.${store.name}: a service reads its keys from this file when it starts, so it needs "${STORE_KEY_PATH}", the file's place on the machine it runs on, such as "/etc/shop/keys.env"`];
    return path.startsWith("/") ? [] : [`${at} is "${path}": a service reads it when it starts, so give its place on the machine it runs on, from the root, such as "/etc/shop/keys.env"`];
  },
  hostVariables: () => [],
  tools: ["awk", "ls"],
  functions: PRIVATE_FILE_SH,
  take(store, n) {
    const given = localFileVariable(store.name);
    return [`mo_path_${n}=\${${given}:-}`, `unset ${given}`];
  },
  ask(store, n) {
    const path = quoted(store.values[STORE_KEY_PATH] ?? "");
    return [
      // systemd hands a copy over that only this service can read. The file itself is still looked at, where this user can see it.
      `if [ -n "\${CREDENTIALS_DIRECTORY:-}" ] && [ -e "$CREDENTIALS_DIRECTORY/${credentialName(store.name)}" ]; then`,
      `  [ ! -e ${path} ] || mo_private ${path}`,
      `  mo_path_${n}=$CREDENTIALS_DIRECTORY/${credentialName(store.name)}`,
      "else",
      `  [ -n "$mo_path_${n}" ] || mo_path_${n}=${path}`,
      `  [ ! -e "$mo_path_${n}" ] || mo_private "$mo_path_${n}"`,
      "fi",
      `mo_file "$mo_path_${n}" "$1"`,
    ];
  },
};

/** The name systemd hands a local file over under, with `LoadCredential=`. */
export const credentialName = (store: string): string => `keys-${store.replace(/[^A-Za-z0-9]+/g, "-").toLowerCase()}`;

/** The kinds of store a service can ask when it starts, by `product`. A new kind is one entry here. */
const READERS: Readonly<Record<string, Reader>> = {
  [STORE_PRODUCT_INFISICAL]: INFISICAL,
  [STORE_PRODUCT_ENV_FILE]: LOCAL_FILE,
};

/** The products a start script can ask. */
export const LOADED_PRODUCTS: readonly string[] = Object.keys(READERS);

/** The variables the host has to give the start script, to open `store`. */
export const hostVariables = (store: SecretStore): readonly string[] => (Object.hasOwn(READERS, store.product) ? READERS[store.product]!.hostVariables(store) : []);

// ── the script ───────────────────────────────────────────────────────────────

const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function problemsOf({ keys, stores }: StartScript): string[] {
  const problems: string[] = [];
  for (const k of keys) {
    if (!VARIABLE.test(k.name)) problems.push(`${k.what}: ${JSON.stringify(k.name)} is no name an environment variable can have`);
    if (/[\u0000-\u001f\u007f]/.test(k.key)) problems.push(`${k.what}: its key's name holds a control character`);
    if (!stores.some((s) => s.name === k.store)) problems.push(`${k.what} is in store "${k.store}", which secrets.stores does not declare`);
  }
  const names = new Map<string, string>();
  for (const s of stores) {
    if (!Object.hasOwn(READERS, s.product)) {
      problems.push(`secrets.stores.${s.name} is a ${s.product} store, which a service cannot ask when it starts (it can ask: ${LOADED_PRODUCTS.join(", ")})`);
      continue;
    }
    problems.push(...READERS[s.product]!.problems(s));
    const other = names.get(upper(s.name));
    if (other !== undefined) problems.push(`stores "${other}" and "${s.name}" would be opened with the same variables, KEYS_${upper(s.name)}_...: rename one of them`);
    names.set(upper(s.name), s.name);
  }
  return problems;
}

/** The start script of one app, or a {@link LoadKeysError} that lists every reason there can be none. */
export function renderStartScript(script: StartScript): string {
  const problems = problemsOf(script);
  if (problems.length > 0) throw new LoadKeysError(problems);
  const keys = [...script.keys].sort((a, b) => cmp(a.name, b.name));
  const stores = script.stores.filter((s) => keys.some((k) => k.store === s.name)).sort((a, b) => cmp(a.name, b.name));
  const readers = [...new Set(stores.map((s) => READERS[s.product]!))];
  const tools = [...new Set(readers.flatMap((r) => r.tools))];
  const number = (store: string): number => stores.findIndex((s) => s.name === store) + 1;
  const lines = [
    "#!/bin/sh",
    ...script.header,
    `# Starts ${script.app} with its own keys: asks the key store for the names below and no other, puts them in the`,
    "# environment and becomes the command it is given. It stops, and names the setting, when a store does not answer or",
    "# a required key is not there. It writes nothing to disk and prints no value.",
    `# Needs, where the app runs: sh${tools.map((t) => `, ${t}`).join("")}.`,
    "#",
    `#   sh ${FILE_LOAD_KEYS} <command> [<argument>...]`,
    "",
    "# A shell that prints what it runs would print the values.",
    "set +x +v +a",
    `mo_app=${quoted(script.app)}`,
    `mo_cannot() { # <why>`,
    `  printf 'start: %s cannot start: %s\\n' "$mo_app" "$1" >&2`,
    "  exit 1",
    "}",
    `[ "$#" -gt 0 ] || { echo 'usage: sh ${FILE_LOAD_KEYS} <command> [<argument>...]' >&2; exit 2; }`,
    "# As a container's first process it would not hear a stop while it waits for a store.",
    `[ "$$" != 1 ] || trap 'exit 143' TERM INT`,
    "# With a printf that is a program of its own, a value would be on a command line.",
    "case $(type printf 2>/dev/null) in *builtin*) ;; *) mo_cannot 'this sh has no printf of its own: start it with dash, bash or busybox sh' ;; esac",
    `for mo_tool in ${tools.join(" ")}; do`,
    `  command -v "$mo_tool" >/dev/null 2>&1 || mo_cannot "$mo_tool is not installed where it runs, and reading its keys needs it"`,
    "done",
    "",
    readers.map((r) => r.functions).join("\n\n"),
    "",
    "# What the host gives to open each store. The app never sees it.",
    ...stores.flatMap((s) => READERS[s.product]!.take(s, number(s.name))),
    "",
    ...stores.flatMap((s) => [
      `# Store ${oneLine(s.name)}: ${s.product}.`,
      `mo_ask_${number(s.name)}() { # <key> <the key, as an address has it>`,
      `  mo_store=${quoted(s.name)}`,
      ...READERS[s.product]!.ask(s, number(s.name)).map((l) => `  ${l}`),
      "}",
      "",
    ]),
    "mo_missing=''",
    "mo_key() { # <the store's number> <key> <the key, as an address has it> <required, or optional> <what a message calls it>",
    "  mo_found='' mo_value='' mo_what=$5",
    '  "mo_ask_$1" "$2" "$3"',
    "  # An empty key is a key that nobody filled in.",
    `  [ -n "$mo_value" ] || mo_found=''`,
    '  if [ -z "$mo_found" ] && [ "$4" = required ]; then mo_missing="$mo_missing${mo_missing:+, }$mo_what is not in store \\"$mo_store\\""; fi',
    "}",
    ...keys.flatMap((k, i) => [
      `mo_key ${number(k.store)} ${quoted(k.key)} ${quoted(encodeURIComponent(k.key))} ${k.required ? "required" : "optional"} ${quoted(`${k.what} (${k.key === k.name ? k.name : `${k.name}, key ${k.key}`})`)}`,
      ...(k.required || k.default === undefined ? [] : [`[ -n "$mo_found" ] || { mo_found=1 && mo_value=${quoted(k.default)}; }`]),
      `mo_value_${i + 1}=$mo_value${k.required ? "" : ` mo_found_${i + 1}=$mo_found`}`,
    ]),
    '[ -z "$mo_missing" ] || mo_cannot "$mo_missing"',
    "",
    "# Only now, so that no program above was given a value.",
    ...keys.map((k, i) =>
      k.required || k.default !== undefined
        ? `${k.name}=$mo_value_${i + 1} && export ${k.name}`
        : `if [ -n "$mo_found_${i + 1}" ]; then ${k.name}=$mo_value_${i + 1} && export ${k.name}; else unset ${k.name}; fi`,
    ),
    "trap - TERM INT",
    'exec "$@"',
  ];
  return `${lines.join("\n")}\n`;
}

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

/** `command` for a shell, become by it when it is one plain command, so that signals reach the program and not the shell. */
export function execCommand(command: string): string {
  return /^[A-Za-z0-9_./:@%+,=-]+( +[A-Za-z0-9_./:@%+,=-]+)*$/.test(command) && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(command) && !/^(exec|cd|export|set|unset|\.|:|eval|if|while|for|until|case|exit|trap|ulimit|umask|time)( |$)/.test(command)
    ? `exec ${command}`
    : command;
}

/**
 * The start command of an app whose platform holds its keys itself, such as Railway's variables: no
 * store is asked, every required one has to be there, and the command only starts when it is. One
 * line for `sh`, since such a platform has no file to put a script in.
 */
export function checkedCommand(app: string, keys: readonly Omit<LoadKey, "store">[], command: string): string {
  const problems = keys.filter((k) => !VARIABLE.test(k.name)).map((k) => `${k.what}: ${JSON.stringify(k.name)} is no name an environment variable can have`);
  if (problems.length > 0) throw new LoadKeysError(problems);
  const sorted = [...keys].sort((a, b) => cmp(a.name, b.name));
  const body = [
    "set +x +v",
    "m=",
    ...sorted.filter((k) => k.required).map((k) => `[ -n "\${${k.name}:-}" ] || m="$m, "${quoted(`${k.what} (${k.name})`)}`),
    `[ -z "$m" ] || { printf "start: %s cannot start: not set here: %s\\n" ${quoted(app)} "\${m#, }" >&2; exit 1; }`,
    ...sorted
      .filter((k) => !k.required)
      .map((k) => (k.default === undefined ? `[ -n "\${${k.name}:-}" ] || unset ${k.name}` : `[ -n "\${${k.name}:-}" ] || export ${k.name}=${quoted(k.default)}`)),
    "unset m",
    execCommand(command),
  ].join("; ");
  return `/bin/sh -c ${quoted(body)}`;
}
