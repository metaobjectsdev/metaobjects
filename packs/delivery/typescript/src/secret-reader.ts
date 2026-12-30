// How a generated deploy script reads a secret's value on the machine that deploys: from its own
// environment, under the key's name, which any store's own command line tool can fill
// (`infisical run -- bash deploy.sh production`, `op run`, `doppler run`, a CI job's secrets); or,
// where the store's settings say `"reader": "keys-axi"`, through that tool, one key at a time.
// The platform packs that write such a script share this module, so a store reads the same way in
// each. Nothing here holds or prints a value.
import type { ResolvedStore } from "@metaobjectsdev/sdk";

/** On a store of `secrets.stores`: what reads its keys for a generated script. Absent: the environment. */
export const STORE_KEY_READER = "reader";
export const READER_ENVIRONMENT = "environment";
export const READER_KEYS_AXI = "keys-axi";
export type SecretReader = typeof READER_ENVIRONMENT | typeof READER_KEYS_AXI;

/** The one store product keys-axi reads, and the keys that say where in it. */
const KEYS_AXI_PRODUCT = "infisical";

/** Where a script reads one key. */
export type SecretPlace =
  | { readonly reader: typeof READER_ENVIRONMENT; readonly store: string; readonly key: string }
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
export function secretReader(store: ResolvedStore): { readonly reader: SecretReader } | { readonly problem: string } {
  const { product, [STORE_KEY_READER]: reader } = store.store;
  if (reader === undefined || reader === READER_ENVIRONMENT) return { reader: READER_ENVIRONMENT };
  const at = `secrets.stores.${store.name}.${STORE_KEY_READER}`;
  if (reader !== READER_KEYS_AXI) {
    return { problem: `${at} is "${reader}": leave it out, and a script reads each key from the environment variable of its name, or give "${READER_KEYS_AXI}"` };
  }
  if (product !== KEYS_AXI_PRODUCT) return { problem: `${at} is "${READER_KEYS_AXI}", which reads an ${KEYS_AXI_PRODUCT} store, and ${store.name} is a ${product} store: leave it out` };
  return { reader };
}

/** Where a script reads `key` of `store`, or the sentence that says what is wrong with the store's settings. */
export function secretPlace(store: ResolvedStore, key: string): SecretPlace | { readonly problem: string } {
  const read = secretReader(store);
  if ("problem" in read) return read;
  if (read.reader === READER_ENVIRONMENT) return { reader: read.reader, store: store.name, key };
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
