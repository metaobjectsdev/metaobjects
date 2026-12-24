// What `tenancy` leaves to the author (ADR-0072 section 4): two choices that make it hard to move a
// tenant to a database of its own, or to merge two.
//
// - an owned object whose primary key is a sequence: two databases will have issued the same ids;
// - an `identity.secondary` on an owned object without the owner field: the name is unique across all
//   tenants, which also tells one tenant that another holds it. A key that is global on purpose is
//   listed in `verify.tenancy.globalKeys`, and an entry there that names no key is reported.
//
// Advisory only: never fails the build. An object the generators refuse to classify is their error,
// so it is skipped here.

import {
  GENERATION_INCREMENT,
  IDENTITY_ATTR_GENERATION,
  IDENTITY_SUBTYPE_SECONDARY,
  OBJECT_SUBTYPE_ENTITY,
  isWritableSource,
  tenancyOf,
  tenantOwnerFieldOf,
  type MetaIdentity,
  type MetaObject,
  type MetaRoot,
} from "@metaobjectsdev/metadata";

export const WARN_TENANT_SEQUENCE_KEY = "WARN_TENANT_SEQUENCE_KEY";
export const WARN_TENANT_GLOBAL_KEY = "WARN_TENANT_GLOBAL_KEY";
export const WARN_TENANT_GLOBAL_KEY_UNKNOWN = "WARN_TENANT_GLOBAL_KEY_UNKNOWN";

export interface TenancyFinding {
  rule: string;
  /** The metadata file declaring the object ("" when the loader recorded none). */
  file: string;
  /** The object's FQN, or `<object FQN>.<key name>`. */
  construct: string;
  message: string;
}

export interface TenancyAdvisoryOptions {
  /** `verify.tenancy.globalKeys`: `<object FQN>.<key name>`. */
  globalKeys?: readonly string[];
  /** Skip an object by FQN: imported (dependency) metadata is not the adopter's to edit. */
  skip?: (fqn: string) => boolean;
  configFile?: string;
}

/** True for a key this object declares, or takes from an abstract base: a TPH subtype's inherited
 *  key is its concrete base's, reported there once. */
function isOwnKey(obj: MetaObject, key: MetaIdentity): boolean {
  const declaring = key.parent;
  return declaring === undefined || declaring === obj || declaring.isAbstract;
}

/** Nothing when the project declares no `tenancy`. */
export function scanForTenancy(root: MetaRoot, opts: TenancyAdvisoryOptions = {}): TenancyFinding[] {
  if (tenancyOf(root) === undefined) return [];
  const listed = new Set(opts.globalKeys ?? []);
  const secondaryKeys = new Set<string>();
  const out: TenancyFinding[] = [];
  for (const obj of root.objects()) {
    if (obj.isAbstract || obj.subType !== OBJECT_SUBTYPE_ENTITY) continue;
    const fqn = obj.resolutionKey();
    const secondaries = obj.identities().filter((i) => i.subType === IDENTITY_SUBTYPE_SECONDARY);
    for (const key of secondaries) secondaryKeys.add(`${fqn}.${key.name}`);

    const owner = tenantOwnerFieldOf(obj, root);
    if (owner === undefined || opts.skip?.(fqn) === true || !obj.children().some(isWritableSource)) continue;
    const file = "files" in obj.source ? (obj.source.files[0] ?? "") : "";

    const primary = obj.primaryIdentity();
    if (primary?.attr(IDENTITY_ATTR_GENERATION) === GENERATION_INCREMENT && isOwnKey(obj, primary)) {
      out.push({
        rule: WARN_TENANT_SEQUENCE_KEY,
        file,
        construct: fqn,
        message:
          `${WARN_TENANT_SEQUENCE_KEY}: the rows of ${fqn} belong to a tenant and its primary key is a sequence. ` +
          `Two databases issue the same ids, so a tenant's rows cannot be moved to another database without new ids. ` +
          `Use "@generation": "uuid" if a tenant may ever move.`,
      });
    }
    for (const key of secondaries) {
      const construct = `${fqn}.${key.name}`;
      if (!isOwnKey(obj, key) || key.fields.includes(owner) || listed.has(construct)) continue;
      out.push({
        rule: WARN_TENANT_GLOBAL_KEY,
        file,
        construct,
        message:
          `${WARN_TENANT_GLOBAL_KEY}: ${construct} is unique across all tenants, so one tenant can learn that another ` +
          `holds a value, and two databases may not merge. Add "${owner}" to its @fields, or list it in ` +
          `"verify": { "tenancy": { "globalKeys": ["${construct}"] } } if it is global on purpose.`,
      });
    }
  }
  for (const entry of listed) {
    if (secondaryKeys.has(entry)) continue;
    out.push({
      rule: WARN_TENANT_GLOBAL_KEY_UNKNOWN,
      file: opts.configFile ?? ".metaobjects/config.json",
      construct: entry,
      message:
        `${WARN_TENANT_GLOBAL_KEY_UNKNOWN}: "verify.tenancy.globalKeys" lists "${entry}", which names no ` +
        `identity.secondary in the model. Write it as <object>.<key name>, such as "acme::User.byEmail", or remove it.`,
    });
  }
  return out;
}
