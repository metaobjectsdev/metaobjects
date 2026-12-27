// The credentials a model declares (ADR-0070; the systems vocabulary's `credential` type):
// which one a call presents, and the name its key is kept under.
//
// A credential node is written only for a key the model cannot derive: one another party
// issued, or one that exists already. It never holds a value. `@credential` on a role or on a
// `grant.api` is a typed link to one of the role's own system, which the loader checks. The
// key's name in its store is a setting, `credentials.<pkg::System.credential>.key`; absent, it
// is derived here, `<SYSTEM>_<CREDENTIAL>` in upper snake case. names.json holds the derived
// name, the same under every settings file; a platform reads the setting through
// `appVariables`.

import { GRANT_ATTR_CREDENTIAL, ROLE_ATTR_CREDENTIAL, TYPE_CREDENTIAL, toSnakeCase, type MetaData } from "@metaobjectsdev/metadata";
import type { Settings } from "@metaobjectsdev/sdk";
import { nodeAddress } from "./placement.js";
import { refList, resolveIn } from "./refs.js";

/** The credential node `holder`'s `attr` links to, or undefined when it names none. */
function linked(holder: MetaData, attr: string): MetaData | undefined {
  const ref = refList(holder, attr)[0];
  if (ref === undefined) return undefined;
  const node = resolveIn(holder, attr, ref, [TYPE_CREDENTIAL]);
  return node?.type === TYPE_CREDENTIAL ? node : undefined;
}

/** The credential a role presents (`@credential`), or undefined. */
export function roleCredential(role: MetaData): MetaData | undefined {
  return linked(role, ROLE_ATTR_CREDENTIAL);
}

/** The credential a `grant.api` names itself (`@credential`), or undefined. */
export function grantOwnCredential(grant: MetaData): MetaData | undefined {
  return linked(grant, GRANT_ATTR_CREDENTIAL);
}

/** The credential a `grant.api` presents: its own `@credential`, else its holding role's, else `owner`'s (for a grant inherited through `@memberOf`). Undefined: the model makes the key. */
export function grantCredential(grant: MetaData, owner?: MetaData): MetaData | undefined {
  return (
    grantOwnCredential(grant) ??
    (grant.parent === undefined ? undefined : roleCredential(grant.parent)) ??
    (owner === undefined ? undefined : roleCredential(owner))
  );
}

/** The name a credential's key is kept under when the settings give none: `<SYSTEM>_<CREDENTIAL>`. */
export function derivedCredentialKey(credential: MetaData): string {
  const system = credential.parent!;
  return `${toSnakeCase(system.name)}_${toSnakeCase(credential.name)}`.toUpperCase();
}

/** What the settings say about a credential's key (`credentials.<credential>`): its name and its store, each when given. */
export function credentialSetting(credential: MetaData, settings: Settings | undefined): { readonly key?: string | undefined; readonly store?: string | undefined } {
  const own = settings?.data.credentials;
  const address = nodeAddress(credential);
  return own !== undefined && Object.hasOwn(own, address) ? (own[address] ?? {}) : {};
}

/** The name a credential's key is kept under: `credentials.<credential>.key` in the settings, else the derived one. */
export function credentialKey(credential: MetaData, settings?: Settings): string {
  return credentialSetting(credential, settings).key ?? derivedCredentialKey(credential);
}
