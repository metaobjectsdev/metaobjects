// How a generated deploy script reads a secret's value on the machine that deploys: from its own
// environment, under the key's name, which any store's own command line tool can fill
// (`infisical run -- bash deploy.sh production`, `op run`, `doppler run`, a CI job's secrets); or,
// where the store's settings say `"reader": "keys-axi"`, through that tool, one key at a time; or, for
// an `env-file` store with `"reader": "file"`, from that private file, which the script itself puts in
// its own environment first, so that everything after it is as for the environment.
// The platform packs that write such a script share this module, so a store reads the same way in
// each. Nothing here holds or prints a value.
import { PRIVATE_FILE_SH, STORE_KEY_PATH, STORE_PRODUCT_ENV_FILE } from "@metaobjectsdev/pack-config";
import type { ResolvedStore } from "@metaobjectsdev/sdk";

/** On a store of `secrets.stores`: what reads its keys for a generated script. Absent: the environment. */
export const STORE_KEY_READER = "reader";
export const READER_ENVIRONMENT = "environment";
export const READER_KEYS_AXI = "keys-axi";
/** Reads an `env-file` store, whose `path` is then on the machine that deploys. */
export const READER_FILE = "file";
/** How a script comes by a key once it runs; a private file's keys are in its environment by then. */
export type SecretReader = typeof READER_ENVIRONMENT | typeof READER_KEYS_AXI;

/** The one store product keys-axi reads, and the keys that say where in it. */
const KEYS_AXI_PRODUCT = "infisical";

/** Where a script reads one key. */
export type SecretPlace =
  | { readonly reader: typeof READER_ENVIRONMENT; readonly store: string; readonly key: string; /** The private file that {@link fileKeys} fills the variable from. */ readonly file?: string }
  | { readonly reader: typeof READER_KEYS_AXI; readonly store: string; readonly key: string; readonly project: string; readonly env: string };

const SHELL_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The names the generated scripts give their own variables, or that a shell or Wrangler reads: a
 * key of that name would be overwritten in the script before it is read. A test over every pack's
 * scripts keeps this list whole.
 */
const TAKEN = new Set(
  [
    "ACCOUNT APP BUILD BUILD_COMMAND CHECKS CLOUDFLARE_ACCOUNT_ID DEPLOYMENT DRY_RUN ENVIRONMENT FAIL FIRST HOME",
    "HOST IDENTITY IFS IMAGE IMAGE_TAG KEYS_AXI LC_ALL NAME PASSWORDS PATH PROJECT PWD QUEUES REDEPLOY SCOPE",
    "SECONDS SECRETS STAMP STORE_ENV STORE_PROJECT TAG TARGET TMPDIR TOKEN WRANGLER_VERSION YES",
  ].flatMap((l) => l.split(" ")),
);

/** True when a shell can read `key` from a variable of that name and, where the script's own environment holds it, no script uses the name for itself. */
export function readableKey({ reader, key }: Pick<SecretPlace, "reader" | "key">): boolean {
  return SHELL_NAME.test(key) && (reader === READER_KEYS_AXI || (!TAKEN.has(key) && !key.startsWith("RELEASE_")));
}

/** What reads `store`'s keys, or the sentence that says what is wrong with its settings. */
export function secretReader(store: ResolvedStore): { readonly reader: SecretReader; readonly file?: string } | { readonly problem: string } {
  const { product, [STORE_KEY_READER]: reader } = store.store;
  if (reader === undefined || reader === READER_ENVIRONMENT) return { reader: READER_ENVIRONMENT };
  const at = `secrets.stores.${store.name}.${STORE_KEY_READER}`;
  if (reader === READER_FILE) {
    if (product !== STORE_PRODUCT_ENV_FILE) return { problem: `${at} is "${READER_FILE}", which reads an ${STORE_PRODUCT_ENV_FILE} store, and ${store.name} is a ${product} store: leave it out` };
    const path = store.store[STORE_KEY_PATH];
    if (path === undefined || !/^(\/|~\/)[^\u0000-\u001f]+$/.test(path)) {
      return { problem: `secrets.stores.${store.name}.${STORE_KEY_PATH} is ${path === undefined ? "not set" : `"${path}"`}: give the private file's place on the machine that deploys, from the root or from "~/", outside the repository` };
    }
    return { reader: READER_ENVIRONMENT, file: path };
  }
  if (reader !== READER_KEYS_AXI) {
    return { problem: `${at} is "${reader}": leave it out, and a script reads each key from the environment variable of its name, or give "${product === STORE_PRODUCT_ENV_FILE ? READER_FILE : READER_KEYS_AXI}"` };
  }
  if (product !== KEYS_AXI_PRODUCT) return { problem: `${at} is "${READER_KEYS_AXI}", which reads an ${KEYS_AXI_PRODUCT} store, and ${store.name} is a ${product} store: leave it out` };
  return { reader };
}

/** Where a script reads `key` of `store`, or the sentence that says what is wrong with the store's settings. */
export function secretPlace(store: ResolvedStore, key: string): SecretPlace | { readonly problem: string } {
  const read = secretReader(store);
  if ("problem" in read) return read;
  if (read.reader === READER_ENVIRONMENT) return { reader: read.reader, store: store.name, key, ...(read.file === undefined ? {} : { file: read.file }) };
  const { project, env } = store.store;
  if (project === undefined) return { problem: `secrets.stores.${store.name}.project is not set: give the Infisical project its keys are in` };
  return { reader: read.reader, store: store.name, key, project, env: env ?? store.name };
}

/**
 * Why one set of scripts cannot read `places`, by environment: a script reads every store the same
 * way, and one environment variable holds one value.
 */
export function placesProblem(environments: readonly { readonly name: string; readonly places: readonly SecretPlace[] }[]): string | undefined {
  const readers = new Map<SecretReader, string>();
  for (const p of environments.flatMap((e) => e.places)) if (!readers.has(p.reader)) readers.set(p.reader, p.store);
  if (readers.size > 1) {
    const [a, b] = [...readers.values()].sort();
    return `the same scripts read stores ${a} and ${b}, and only one of them has "${STORE_KEY_READER}": "${READER_KEYS_AXI}": give both the same ${STORE_KEY_READER}`;
  }
  for (const { name, places } of environments) {
    const stores = new Map<string, string>();
    for (const p of places) {
      if (p.reader !== READER_ENVIRONMENT) continue;
      const other = stores.get(p.key);
      if (other !== undefined && other !== p.store) {
        const [a, b] = [other, p.store].sort();
        return `key ${p.key} is read from store ${a} and from store ${b} in ${name}, and the scripts read each from the environment variable ${p.key}, which holds one value: keep one of them under another name`;
      }
      stores.set(p.key, p.store);
    }
  }
  return undefined;
}

/** What a script needs to read its keys, for its own header and a README. */
export function readerNeeds(reader: SecretReader): string {
  return reader === READER_KEYS_AXI ? "keys-axi (an identity that may read the keys)" : "each key in the environment variable of its name";
}

/** {@link readerNeeds} for the places a set of scripts reads, which may be in private files. Not for an empty list. */
export function placesNeed(places: readonly SecretPlace[]): string {
  const reader = places[0]!.reader;
  const inFile = places.filter((p) => p.reader === READER_ENVIRONMENT && p.file !== undefined).length;
  if (inFile === 0) return readerNeeds(reader);
  return inFile === places.length ? "the private file its keys are in" : `${readerNeeds(reader)}, or in the private file of its store`;
}

/** The private files `places` are in, each with its store and the keys read from it, sorted. */
function filesOf(places: readonly SecretPlace[]): { readonly store: string; readonly file: string; readonly keys: readonly string[] }[] {
  const files = new Map<string, { store: string; file: string; keys: Set<string> }>();
  for (const p of places) {
    if (p.reader !== READER_ENVIRONMENT || p.file === undefined) continue;
    const at = files.get(p.store) ?? { store: p.store, file: p.file, keys: new Set<string>() };
    files.set(p.store, { ...at, keys: at.keys.add(p.key) });
  }
  return [...files.values()].sort((a, b) => (a.store < b.store ? -1 : 1)).map((f) => ({ ...f, keys: [...f.keys].sort() }));
}

const word = (s: string): string => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`);
const fileWord = (path: string): string => (path.startsWith("~/") ? `"$HOME"/${word(path.slice(2))}` : word(path));

/** The calls that fill the variables of `places` from their private files; none when no place is in one. */
const fileCalls = (places: readonly SecretPlace[]): string[] => filesOf(places).map((f) => `mo_fill ${word(f.store)} ${fileWord(f.file)} ${f.keys.join(" ")}`);

/**
 * Lines of a bash script that put the keys of its private files into its own environment, not exported, before it
 * reads any: nothing when no key is in one, so other scripts stay as they are. `$ENVIRONMENT` picks the
 * environment. A file that others can read stops the script; a key that is not there is named and left unset, which
 * whatever needs it then reports. With `when`, a shell test, the files are read only where it holds.
 */
export function fileKeys(script: string, environments: readonly { readonly name: string; readonly places: readonly SecretPlace[] }[], when?: string): string[] {
  const calls = environments.map((e) => ({ name: e.name, lines: fileCalls(e.places) })).filter((e) => e.lines.length > 0);
  if (calls.length === 0) return [];
  const read = ['case "$ENVIRONMENT" in', ...calls.flatMap((e) => [`  ${word(e.name)})`, ...e.lines.map((l) => `    ${l}`), "    ;;"]), "esac"];
  return [
    "",
    ...fileFunctions(`echo "${script}: $1" >&2; exit 1`, `echo "${script}: $mo_what is not in $mo_from, store $mo_store" >&2`),
    ...(when === undefined ? read : [`if ${when}; then`, ...read.map((l) => `  ${l}`), "fi"]),
    "",
  ];
}

/** The same for one key inside a script's function, exported for the program that sends it. `cannot <why>` ends the function. */
export function fileKeyOf(place: SecretPlace, cannot: string): string[] {
  const calls = fileCalls([place]);
  return calls.length === 0 ? [] : [...fileFunctions(`${cannot} "$1"`, ":"), ...calls, `export ${place.key}`];
}

const fileFunctions = (cannot: string, missing: string): string[] => [
  `mo_cannot() { ${cannot}; }`,
  ...PRIVATE_FILE_SH.split("\n"),
  "",
  "# mo_fill <store> <file> <KEY>...: each key's variable has what the file says, whatever it had before",
  "mo_fill() {",
  "  local mo_store=$1 mo_from=$2 mo_what mo_found mo_value",
  "  shift 2",
  '  for mo_what in "$@"; do',
  '    unset "$mo_what"',
  "    mo_found='' mo_value=''",
  '    [ ! -e "$mo_from" ] || mo_private "$mo_from"',
  "    # Not under set -e: mo_file looks at an exit code itself.",
  '    mo_file "$mo_from" "$mo_what" || exit 1',
  `    if [ -n "$mo_found" ]; then printf -v "$mo_what" %s "$mo_value"; else ${missing}; fi`,
  "  done",
  "}",
  "",
];

/** The sentences of a README on the private files the scripts read, by environment; none when they read none. */
export function fileKeysReadme(places: readonly SecretPlace[]): string[] {
  return filesOf(places).map((f) => `${f.keys.map((k) => `\`${k}\``).join(", ")} from \`${f.file}\` (store ${f.store}), a private file on the machine that deploys: \`NAME=value\` lines, \`chmod 600\`, never in the repository`);
}

/** A deploy skill's lines on the keys the person or agent that runs its scripts has to have ready. `command` is one script's. */
export function keysReadme(environments: readonly { readonly name: string; readonly places: readonly SecretPlace[] }[], command: string): string[] {
  const named = environments.map((e) => ({
    name: e.name,
    variables: [...new Set(e.places.filter((p) => p.reader === READER_ENVIRONMENT && p.file === undefined).map((p) => p.key))].sort(),
    files: fileKeysReadme(e.places),
  }));
  return [
    ...(named.some((e) => e.variables.length > 0)
      ? [
          "- Each script reads a key from the environment variable of its name, and passes it on without printing",
          "  it. Run a script under your store's own tool, with the keys of the environment it is for, such as",
          `  \`infisical run --env=<slug> -- ${command}\`.`,
          ...named.flatMap((e) => (e.variables.length === 0 ? [] : [`  \`${e.name}\` reads ${e.variables.map((k) => `\`${k}\``).join(", ")}.`])),
        ]
      : []),
    ...named.flatMap((e) => e.files.map((f) => `- For \`${e.name}\`, the scripts read ${f}.`)),
  ];
}
