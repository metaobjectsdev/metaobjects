// What the model declares about each golden test stack, derived from the model itself and committed
// as stack-model.json: the live test tries every role and grant in it, and imports no package.
// emit.test.ts holds the committed file to this, so a role or grant added to the model is either in
// the file, and tried, or turns that test red. It reads the grants on its own and shares only names
// with the code that writes the scripts, so an error in what a grant becomes is not repeated here.
import { dirname, relative } from "node:path";
import {
  FIELD_ATTR_COLUMN,
  GRANT_ATTR_ACCESS,
  GRANT_ATTR_KEY_PREFIX,
  GRANT_ATTR_MAINTAIN,
  GRANT_ATTR_SCHEMA,
  GRANT_SUBTYPE_KEY_VALUE,
  GRANT_SUBTYPE_RDB,
  RESOURCE_SUBTYPE_KEY_VALUE,
  RESOURCE_SUBTYPE_RDB,
  RESOURCE_SUBTYPE_VOLUME,
  ROLE_ATTR_MEMBER_OF,
  ROLE_SUBTYPE_GROUP,
  SOURCE_ATTR_KIND,
  SOURCE_ATTR_MATERIALIZED_VIEW,
  SOURCE_ATTR_RESOURCE,
  SOURCE_ATTR_SCHEMA,
  SOURCE_KIND_MATERIALIZED_VIEW,
  TYPE_FIELD,
  TYPE_GRANT,
  TYPE_OBJECT,
  TYPE_RESOURCE,
  TYPE_ROLE,
  TYPE_SOURCE,
  toKebabCase,
  toSnakeCase,
  type MetaData,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import { PASSWORD_OUTPUT, adminKey, grantResource, keyVariable, namesContract, nodeAddress, refList, resolveIn, roleName, roleSecretKey, stringAttr } from "@metaobjectsdev/pack-delivery";
import { COMPOSE_TEST_FILE, GOLDEN, walk } from "./golden.js";
import { SCENARIOS } from "./scenarios.js";
import type { StackModel, StackRole } from "./stack-behaviour.js";

/** Each golden compose.test.yaml's directory, relative to the golden trees, and its system's declarations. */
export async function stackModels(): Promise<Record<string, StackModel>> {
  const out: Record<string, StackModel> = {};
  for (const file of walk(GOLDEN).filter((f) => f.endsWith(`/${COMPOSE_TEST_FILE}`)).sort()) {
    const dir = relative(GOLDEN, dirname(file));
    // <scenario>/deploy/<platform>/<environment>/<system>/<target>
    const [scenario, , , , system] = dir.split("/");
    out[dir] = stackModel(await SCENARIOS[scenario!]!.model(), system!);
  }
  return out;
}

const PUBLIC_SCHEMA = "public";

function stackModel(root: MetaRoot, systemDir: string): StackModel {
  // ADR-0039: resolving throughout, what the model effectively declares.
  const contract = namesContract(root);
  const names = contract.systems.find((s) => toKebabCase(s.system.split("::").pop()!) === systemDir)!;
  const system = root.children().find((c) => c.resolutionKey() === names.system)!;
  const roles = system.children().filter((c) => c.type === TYPE_ROLE);
  const resources = (subType: string): MetaData[] => system.children().filter((c) => c.type === TYPE_RESOURCE && c.subType === subType);
  const nameOf = (r: MetaData) => names.resources.find((n) => n.resource === nodeAddress(r))!;
  const groupsOf = (r: MetaData): MetaData[] => refList(r, ROLE_ATTR_MEMBER_OF).map((g) => resolveIn(r, ROLE_ATTR_MEMBER_OF, g, [TYPE_ROLE])!);
  const reaches = (r: MetaData, holds: (x: MetaData) => boolean): boolean => holds(r) || groupsOf(r).some((g) => reaches(g, holds));

  /** Every role that holds a grant on `resource`, itself or through a group. */
  const rolesOn = <G>(resource: MetaData, subType: string, read: (g: MetaData) => G): StackRole<G>[] => {
    const grants = (r: MetaData): MetaData[] => r.children().filter((g) => g.type === TYPE_GRANT && g.subType === subType && grantResource(g) === resource);
    const onIt = (r: MetaData): boolean => reaches(r, (x) => grants(x).length > 0);
    return roles
      .filter(onIt)
      .map((r) => ({
        role: `${system.name}.${r.name}`,
        name: roleName(r),
        ...(r.subType === ROLE_SUBTYPE_GROUP ? { group: true as const } : { passwordVariable: keyVariable(roleSecretKey(r, resource, PASSWORD_OUTPUT).key) }),
        // A group with nothing on this resource is no part of it.
        memberOf: groupsOf(r).filter(onIt).map(roleName),
        grants: grants(r).map(read),
      }))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
  };

  const views = (resource: MetaData) =>
    root
      .children()
      .filter((o) => o.type === TYPE_OBJECT)
      .flatMap((o) =>
        o
          .children()
          .filter((s) => s.type === TYPE_SOURCE && stringAttr(s, SOURCE_ATTR_KIND) === SOURCE_KIND_MATERIALIZED_VIEW)
          .filter((s) => resolveIn(s, SOURCE_ATTR_RESOURCE, stringAttr(s, SOURCE_ATTR_RESOURCE) ?? "", [TYPE_RESOURCE]) === resource)
          .map((s) => ({
            schema: stringAttr(s, SOURCE_ATTR_SCHEMA) ?? PUBLIC_SCHEMA,
            name: stringAttr(s, SOURCE_ATTR_MATERIALIZED_VIEW)!,
            columns: o.children().filter((f) => f.type === TYPE_FIELD).map((f) => stringAttr(f, FIELD_ATTR_COLUMN) ?? toSnakeCase(f.name)),
          })),
      );

  return {
    databases: resources(RESOURCE_SUBTYPE_RDB).map((r) => ({
      service: toKebabCase(r.name),
      name: nameOf(r).database!,
      schemas: nameOf(r).schemas ?? [PUBLIC_SCHEMA],
      materializedViews: views(r),
      roles: rolesOn(r, GRANT_SUBTYPE_RDB, (g) => {
        const schema = stringAttr(g, GRANT_ATTR_SCHEMA);
        return {
          ...(schema !== undefined ? { schema } : {}),
          access: stringAttr(g, GRANT_ATTR_ACCESS)!,
          ...(g.attr(GRANT_ATTR_MAINTAIN) === true ? { maintain: true } : {}),
        };
      }),
    })),
    caches: resources(RESOURCE_SUBTYPE_KEY_VALUE).map((r) => ({
      service: toKebabCase(r.name),
      resource: `${system.name}.${r.name}`,
      adminVariable: keyVariable(adminKey(r)),
      roles: rolesOn(r, GRANT_SUBTYPE_KEY_VALUE, (g) => ({ keyPrefix: stringAttr(g, GRANT_ATTR_KEY_PREFIX) ?? "", access: stringAttr(g, GRANT_ATTR_ACCESS)! })),
    })),
    volumes: resources(RESOURCE_SUBTYPE_VOLUME).map((r) => nameOf(r).volume!),
  };
}
