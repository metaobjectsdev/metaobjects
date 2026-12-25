// The names contract and the address list in prose (round 2 design slice 7; round 1 section
// 6.1 and call 12a). An app reads its settings under names it never declares: each is derived
// from the role it runs as, the grants that role holds and the kind of what each grant is on.
// The same model gives the same names whatever platform, product or settings file deploys it,
// so an app built once runs under any setup without a rebuild. The wiring, how each name gets
// its value in one environment, is each platform emitter's own; the names are not.
//
// Each `value` in `names.json` is the default name: an emitter may qualify or override it per
// environment (for example from a resource's `name` setting or an app's `consumerGroup` setting),
// and an app reads the variable, never the literal. An emitter may also leave a login or secret
// variable unset where the platform supplies the identity (such as IAM roles), and then says so
// in its notes (`unexpressed.md`).
//
//   namesContract(root)          what `names.json` holds: per system the deployed estate runs,
//                                each role's own name, each resource's default physical names
//                                (database, bucket, queue, topics, consumer groups) and each app's
//                                variables, a secret one with the key-store name it is kept under.
//   deliveryNames(root, settings) both files as text: `names.json`, and `addresses.md`, every
//                                address the settings must supply, per environment. The settings
//                                only fill addresses.md's last column; names.json never reads them.
//
// Every name comes from the model. Nothing here reads a product, a platform or a target, and a
// test holds `names.json` byte-identical across the three Quillhaven setups.

import {
  API_SUBTYPE_EVENTING,
  GRANT_ATTR_ACCESS,
  GRANT_ATTR_API,
  GRANT_ATTR_COLLECTION,
  GRANT_ATTR_INDEX,
  GRANT_ATTR_KEY_PREFIX,
  GRANT_ATTR_SCHEMA,
  GRANT_SUBTYPE_API,
  GRANT_SUBTYPE_STREAM,
  OPERATION_SUBTYPE_EVENT,
  RESOURCE_ATTR_DEAD_LETTER,
  RESOURCE_ATTR_SCHEMAS,
  RESOURCE_SUBTYPE_DOCUMENT,
  RESOURCE_SUBTYPE_KEY_VALUE,
  RESOURCE_SUBTYPE_OBJECT_STORE,
  RESOURCE_SUBTYPE_QUEUE,
  RESOURCE_SUBTYPE_RDB,
  RESOURCE_SUBTYPE_SEARCH,
  RESOURCE_SUBTYPE_STREAM,
  RESOURCE_SUBTYPE_VOLUME,
  TYPE_API,
  TYPE_APP,
  TYPE_GRANT,
  TYPE_OPERATION,
  TYPE_RESOURCE,
  TYPE_ROLE,
  ROLE_PASSWORD_OUTPUT,
  keyVariable,
  roleLoginName,
  roleSecretKey as coreRoleSecretKey,
  toKebabCase,
  toSnakeCase,
  type MetaData,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import type { Settings } from "@metaobjectsdev/sdk";
import { ADDRESS_RESOLVED, ERR_NAMES_CLASH, GRANT_ACCESS_CONSUME } from "./constants.js";
import { credentialKey, derivedCredentialKey, grantCredential } from "./credentials.js";
import { Estate, carriedApis, grantResource, grantedApis, heldTokens, nodeAddress, roleOf, stringAttr, usesOf } from "./placement.js";
import { refList, resolveIn } from "./refs.js";
import { addressList, calls, type AddressEntry } from "./residency.js";

/** Where a secret variable's value comes from: made by the generators, or a key someone else issued. */
export type KeySource = "generated" | "adopted";

/** One variable an app reads. An app reads the variable, never the literal. */
export interface NameVariable {
  /** The variable's name, upper snake case. */
  readonly name: string;
  /** What it is about: a resource or an API, by its address. */
  readonly of: string;
  /** Which of that thing's outputs it holds: host, port, database, username, password, address, credential, … */
  readonly output: string;
  /**
   * The default name derived from the model (a database or bucket name, a login, a consumer
   * group). An emitter may qualify or override it per environment; an app reads the variable,
   * never the literal. Absent when a platform always wires the value (host, port, endpoint, address).
   */
  readonly value?: string;
  /**
   * True when the value is a secret: it is kept in a key store under `key` and never written
   * into a generated file. An emitter may leave a login or secret variable unset where the
   * platform supplies the identity, and then says so in its notes.
   */
  readonly secret?: true;
  /** The secret's key-store name. */
  readonly key?: string;
  /** generated: the generators make the value; adopted: the model names a key someone else issued, so a missing one is reported, never made. */
  readonly keySource?: KeySource;
  /**
   * The declared credential the key belongs to (`pkg::System.credential`), whose settings
   * (`credentials.<credential>`) may name the key's store: resolve it with the sdk's
   * `resolveCredentialStore`. Set by {@link appVariables} only, so names.json never holds it.
   */
  readonly credential?: string;
}

/** The declared credential each adopted variable presents: how a platform finds the settings of its key. */
const presents = new WeakMap<NameVariable, MetaData>();

/** The held token that owns a secret variable derived from `role.service @holds`. */
const heldTokenOwners = new WeakMap<NameVariable, MetaData>();

/** The declared credential `v` presents, when it is the credential variable of a call that presents one. */
export function variableCredential(v: NameVariable): MetaData | undefined {
  return presents.get(v);
}

export interface NameRole {
  readonly role: string;
  /** service, user, group or token. */
  readonly kind: string;
  /** The role's name wherever a product has users or roles: `<system>_<role>` in snake case. */
  readonly name: string;
}

/**
 * Default physical names of one resource derived from the model. An emitter may qualify or
 * override a physical name per environment; an app reads its variable, never the literal.
 */
export interface NameResource {
  readonly resource: string;
  readonly kind: string;
  /** rdb, document: the database. */
  readonly database?: string;
  /** rdb: the schemas, declared on the resource or named by a grant. */
  readonly schemas?: readonly string[];
  /** document: the collections its grants name. */
  readonly collections?: readonly string[];
  /** search: the indexes its grants name, each `<system>-<index>`. */
  readonly indexes?: readonly string[];
  /** keyValue: the key prefixes its grants name. */
  readonly keyPrefixes?: readonly string[];
  /** objectStore: the bucket. */
  readonly bucket?: string;
  /** queue: the queue, and its dead-letter queue when `@deadLetter`. */
  readonly queue?: string;
  readonly deadLetterQueue?: string;
  /** stream: one topic per event of each eventing API it carries, and each consumer's group. */
  readonly topics?: readonly string[];
  readonly consumerGroups?: readonly string[];
  /** volume: the volume. */
  readonly volume?: string;
}

export interface NameApp {
  readonly app: string;
  readonly runsAs?: string;
  readonly variables: readonly NameVariable[];
}

export interface NameSystem {
  readonly system: string;
  readonly roles: readonly NameRole[];
  readonly resources: readonly NameResource[];
  readonly apps: readonly NameApp[];
}

/** What `names.json` holds. */
export interface NamesContract {
  readonly systems: readonly NameSystem[];
}

/** Two things the model names differently that would be given one name. Every clash is listed. */
export class NamesError extends Error {
  readonly code = ERR_NAMES_CLASH;
  constructor(readonly clashes: readonly string[]) {
    super(`The names contract gives one name to two things:\n${clashes.map((c) => `  - ${c}`).join("\n")}`);
    this.name = "NamesError";
  }
}

// Each kind's outputs an app reads, in the order written. The output names are the ones
// Service Binding and the platforms share (round 1 section 6.1); a secret one is kept in a key
// store. `fixed` is a name the model chooses, so the contract states its value.
interface Output {
  readonly output: string;
  readonly secret?: true;
  readonly fixed?: "database" | "bucket" | "queue" | "login";
}

const HOST: Output = { output: "host" };
const PORT: Output = { output: "port" };
const LOGIN: Output = { output: "username", fixed: "login" };
const PASSWORD: Output = { output: "password", secret: true };

const OUTPUTS: Readonly<Record<string, readonly Output[]>> = {
  [RESOURCE_SUBTYPE_RDB]: [HOST, PORT, { output: "name", fixed: "database" }, LOGIN, PASSWORD],
  [RESOURCE_SUBTYPE_DOCUMENT]: [HOST, PORT, { output: "name", fixed: "database" }, LOGIN, PASSWORD],
  [RESOURCE_SUBTYPE_KEY_VALUE]: [HOST, PORT, LOGIN, PASSWORD],
  [RESOURCE_SUBTYPE_SEARCH]: [HOST, PORT, LOGIN, PASSWORD],
  [RESOURCE_SUBTYPE_OBJECT_STORE]: [
    { output: "endpoint" },
    { output: "bucket", fixed: "bucket" },
    { output: "accessKeyId" },
    { output: "secretAccessKey", secret: true },
  ],
  [RESOURCE_SUBTYPE_QUEUE]: [HOST, PORT, { output: "name", fixed: "queue" }, LOGIN, PASSWORD],
  [RESOURCE_SUBTYPE_STREAM]: [HOST, PORT, LOGIN, PASSWORD],
  [RESOURCE_SUBTYPE_VOLUME]: [],
};

const upper = (s: string): string => toSnakeCase(s).toUpperCase();
const snake = (s: string): string => toSnakeCase(s);
const kebab = (s: string): string => toKebabCase(s);
const sorted = (xs: Iterable<string>): string[] => [...new Set(xs)].sort();

/** `{ [key]: list }` sorted and de-duplicated, or nothing when the list is empty: names.json omits an empty list. */
function list<K extends string>(key: K, xs: Iterable<string>): Partial<Record<K, string[]>> {
  const v = sorted(xs);
  return v.length > 0 ? ({ [key]: v } as Record<K, string[]>) : {};
}

/** A system's own name in physical names: its node name, as the design's samples write `parcels_api`, `parcels-documents`. */
const sys = (system: MetaData): string => system.name;

/** A role's name wherever a product has users: `<system>_<role>`. Core's derivation, which `meta migrate` connects as. */
export function roleName(role: MetaData): string {
  return roleLoginName(role);
}

/** A consumer group for an app: `<system>.<app>`, the consuming app's own system. */
function appGroupName(app: MetaData): string {
  return `${kebab(sys(app.parent!))}.${kebab(app.name)}`;
}

/** Fallback consumer group for a consuming role that no app runs as (such as an external `role.token`). */
function roleGroupName(role: MetaData): string {
  return `${kebab(sys(role.parent!))}.${kebab(role.name)}`;
}

/** Every app, in any system of the model, that runs as `role` or presents it as a held token. */
function appsRunningAs(root: MetaRoot, role: MetaData): MetaData[] {
  return root
    .children()
    .flatMap((top) => top.children().filter((c) => c.type === TYPE_APP))
    .filter((app) => {
      const runsAs = roleOf(app);
      return runsAs === role || (runsAs !== undefined && heldTokens(runsAs).includes(role));
    });
}

function physical(resource: MetaData): string {
  return `${kebab(sys(resource.parent!))}-${kebab(resource.name)}`;
}

function databaseName(resource: MetaData): string {
  return `${snake(sys(resource.parent!))}_${snake(resource.name)}`;
}

function grantsOn(resource: MetaData): MetaData[] {
  const out: MetaData[] = [];
  const system = resource.parent!;
  // ADR-0039: resolving, the roles and grants the system effectively holds.
  for (const role of system.children().filter((c) => c.type === TYPE_ROLE)) {
    for (const grant of role.children().filter((c) => c.type === TYPE_GRANT && c.subType !== GRANT_SUBTYPE_API)) {
      if (grantResource(grant) === resource) out.push(grant);
    }
  }
  return out;
}

function grantValues(grants: readonly MetaData[], attr: string): string[] {
  return grants.map((g) => stringAttr(g, attr)).filter((v): v is string => v !== undefined);
}

function listAttr(node: MetaData, attr: string): string[] {
  const v = node.attr(attr);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/** Every role, of any system in the model, holding a grant.api on one of `apis`. */
function apiConsumers(root: MetaRoot, apis: ReadonlySet<MetaData>): MetaData[] {
  // ADR-0039: resolving, every system's effective roles.
  return root
    .children()
    .flatMap((top) => top.children().filter((c) => c.type === TYPE_ROLE))
    .filter((role) => grantedApis(role).some((api) => apis.has(api)));
}

function resourceNames(root: MetaRoot, resource: MetaData): NameResource {
  const base = { resource: nodeAddress(resource), kind: resource.subType };
  const grants = grantsOn(resource);
  const system = resource.parent!;
  switch (resource.subType) {
    case RESOURCE_SUBTYPE_RDB:
      return {
        ...base,
        database: databaseName(resource),
        ...list("schemas", [...listAttr(resource, RESOURCE_ATTR_SCHEMAS), ...grantValues(grants, GRANT_ATTR_SCHEMA)]),
      };
    case RESOURCE_SUBTYPE_DOCUMENT:
      return { ...base, database: databaseName(resource), ...list("collections", grantValues(grants, GRANT_ATTR_COLLECTION)) };
    case RESOURCE_SUBTYPE_SEARCH:
      return { ...base, ...list("indexes", grantValues(grants, GRANT_ATTR_INDEX).map((i) => `${kebab(sys(system))}-${kebab(i)}`)) };
    case RESOURCE_SUBTYPE_KEY_VALUE:
      return { ...base, ...list("keyPrefixes", grantValues(grants, GRANT_ATTR_KEY_PREFIX)) };
    case RESOURCE_SUBTYPE_OBJECT_STORE:
      return { ...base, bucket: physical(resource) };
    case RESOURCE_SUBTYPE_QUEUE:
      return {
        ...base,
        queue: physical(resource),
        ...(resource.attr(RESOURCE_ATTR_DEAD_LETTER) === true ? { deadLetterQueue: `${physical(resource)}-dead-letter` } : {}),
      };
    case RESOURCE_SUBTYPE_STREAM: {
      const carried = carriedApis(resource).filter((a) => a.subType === API_SUBTYPE_EVENTING);
      // ADR-0039: resolving, each API's effective operations.
      const topics = carried.flatMap((api) =>
        api
          .children()
          .filter((c) => c.type === TYPE_OPERATION && c.subType === OPERATION_SUBTYPE_EVENT)
          .map((op) => `${kebab(sys(system))}.${kebab(op.name)}`),
      );
      const ownConsumers = grants
        .filter((g) => g.subType === GRANT_SUBTYPE_STREAM && g.attr(GRANT_ATTR_ACCESS) === GRANT_ACCESS_CONSUME)
        .map((g) => g.parent!);
      const consumerRoles = new Set([...ownConsumers, ...apiConsumers(root, new Set(carried))]);
      const groups: string[] = [];
      for (const role of consumerRoles) {
        const apps = appsRunningAs(root, role);
        if (apps.length > 0) groups.push(...apps.map(appGroupName));
        else groups.push(roleGroupName(role));
      }
      return { ...base, ...list("topics", topics), ...list("consumerGroups", groups) };
    }
    default:
      return { ...base, volume: physical(resource) };
  }
}

/** The key a secret output of a resource is kept under for the role. */
function resourceKey(role: MetaData | undefined, system: MetaData, resource: MetaData, output: string): { key: string; keySource: KeySource } {
  // A role's @credential is what it presents to the APIs it calls; the logins the model makes
  // for it on a resource keep generated passwords, as every role's do.
  // A role's key is core's derivation (`roleSecretKey`), the variable `meta migrate` reads the owner's password from.
  const key = role === undefined ? `${upper(sys(system))}_${upper(resource.name)}_${upper(output)}` : coreRoleSecretKey(role, resource, output);
  return { key, keySource: "generated" };
}

/**
 * The key a role's secret output of a resource is kept under (`RATES_API_DB_PASSWORD`), as an
 * app running as the role reads it from names.json, and whether it is generated or adopted.
 * The provisioning step sets a login's password from it even for a role no app runs as.
 */
export function roleSecretKey(role: MetaData, resource: MetaData, output: string): { key: string; keySource: KeySource } {
  return resourceKey(role, role.parent!, resource, output);
}

/** The output a login's password is kept under: `roleSecretKey(role, resource, PASSWORD_OUTPUT)`. */
export const PASSWORD_OUTPUT = ROLE_PASSWORD_OUTPUT;

/** The environment variable a key-store key is read from: the key itself when it is a valid name (core's). */
export { keyVariable };

/**
 * The key the administrator's password of a resource the generators run is kept under:
 * `<SYSTEM>_<RESOURCE>_ADMIN_PASSWORD`. No app reads it, so names.json does not list it; a
 * platform emitter that starts the server (the compose pack) sets the server up with it, and
 * the provisioning step connects with it.
 */
export function adminKey(resource: MetaData): string {
  return `${upper(sys(resource.parent!))}_${upper(resource.name)}_ADMIN_PASSWORD`;
}

/** The variables the model gives an app: what its role's grants are on. */
export function contractVariables(app: MetaData): NameVariable[] {
  const role = roleOf(app);
  const system = app.parent!;
  const out: NameVariable[] = [];
  for (const { resource } of usesOf(app)) {
    const prefix = upper(resource.name);
    for (const o of OUTPUTS[resource.subType] ?? []) {
      const name = `${prefix}_${upper(o.output)}`;
      const of = nodeAddress(resource);
      const value =
        o.fixed === "database"
          ? databaseName(resource)
          : o.fixed === "bucket" || o.fixed === "queue"
            ? physical(resource)
            : o.fixed === "login" && role !== undefined
              ? roleName(role)
              : undefined;
      out.push({
        name,
        of,
        output: o.output,
        ...(value !== undefined ? { value } : {}),
        ...(o.secret === true ? { secret: true as const, ...resourceKey(role, system, resource, o.output) } : {}),
      });
    }
    // A stream the role consumes from: the group this app reads in (`<system>.<app>`).
    if (resource.subType === RESOURCE_SUBTYPE_STREAM && role !== undefined) {
      // ADR-0039: resolving, the grants the role effectively holds.
      const consumes = role
        .children()
        .some((g) => g.type === TYPE_GRANT && g.subType === GRANT_SUBTYPE_STREAM && grantResource(g) === resource && g.attr(GRANT_ATTR_ACCESS) === GRANT_ACCESS_CONSUME);
      if (consumes) out.push({ name: `${prefix}_GROUP`, of: nodeAddress(resource), output: "group", value: appGroupName(app) });
    }
  }
  for (const { grant, api } of calls(app)) {
    const prefix = upper(api.name);
    const of = api.resolutionKey();
    out.push({ name: `${prefix}_ADDRESS`, of, output: "address" });
    // The declared credential the call presents (the grant's, else its role's) is adopted, under
    // its derived name; without one the model makes the key.
    const declared = grantCredential(grant);
    const credential: { key: string; keySource: KeySource } =
      declared !== undefined
        ? { key: derivedCredentialKey(declared), keySource: "adopted" }
        : { key: `${upper(sys(system))}_${role === undefined ? "" : `${upper(role.name)}_`}${prefix}_CREDENTIAL`, keySource: "generated" };
    const variable: NameVariable = { name: `${prefix}_CREDENTIAL`, of, output: "credential", secret: true, ...credential };
    if (declared !== undefined) presents.set(variable, declared);
    out.push(variable);
    if (api.subType === API_SUBTYPE_EVENTING && role !== undefined) {
      out.push({ name: `${prefix}_GROUP`, of, output: "group", value: appGroupName(app) });
    }
  }
  // Tokens of other systems this role presents (`role.service @holds`): each resource or API
  // grant on the token gives the app its variables under the token's own login and key rules,
  // with `keySource: "adopted"` since the token's owning system issues and owns the secret.
  if (role !== undefined) {
    for (const token of heldTokens(role)) {
      const tokenSystem = token.parent!;
      const seenResources = new Set<MetaData>();
      const seenApis = new Set<MetaData>();
      // ADR-0039: resolving, the grants the token effectively holds.
      for (const grant of token.children()) {
        if (grant.type !== TYPE_GRANT) continue;
        if (grant.subType === GRANT_SUBTYPE_API) {
          const raw = refList(grant, GRANT_ATTR_API)[0];
          const api = raw === undefined ? undefined : resolveIn(grant, GRANT_ATTR_API, raw, [TYPE_API]);
          if (api?.type !== TYPE_API || seenApis.has(api)) continue;
          seenApis.add(api);
          const prefix = upper(api.name);
          const of = api.resolutionKey();
          out.push({ name: `${prefix}_ADDRESS`, of, output: "address" });
          const declared = grantCredential(grant);
          const key =
            declared !== undefined
              ? derivedCredentialKey(declared)
              : `${upper(sys(tokenSystem))}_${upper(token.name)}_${prefix}_CREDENTIAL`;
          const variable: NameVariable = {
            name: `${prefix}_CREDENTIAL`,
            of,
            output: "credential",
            secret: true,
            key,
            keySource: "adopted",
          };
          if (declared !== undefined) presents.set(variable, declared);
          heldTokenOwners.set(variable, token);
          out.push(variable);
          if (api.subType === API_SUBTYPE_EVENTING) {
            out.push({ name: `${prefix}_GROUP`, of, output: "group", value: appGroupName(app) });
          }
          continue;
        }
        const resource = grantResource(grant);
        if (resource === undefined || seenResources.has(resource)) continue;
        seenResources.add(resource);
        const prefix = `${upper(sys(tokenSystem))}_${upper(resource.name)}`;
        const of = nodeAddress(resource);
        for (const o of OUTPUTS[resource.subType] ?? []) {
          const name = `${prefix}_${upper(o.output)}`;
          const value =
            o.fixed === "database"
              ? databaseName(resource)
              : o.fixed === "bucket" || o.fixed === "queue"
                ? physical(resource)
                : o.fixed === "login"
                  ? roleName(token)
                  : undefined;
          const variable: NameVariable = {
            name,
            of,
            output: o.output,
            ...(value !== undefined ? { value } : {}),
            ...(o.secret === true
              ? { secret: true as const, key: coreRoleSecretKey(token, resource, o.output), keySource: "adopted" as const }
              : {}),
          };
          if (o.secret === true) heldTokenOwners.set(variable, token);
          out.push(variable);
        }
        if (resource.subType === RESOURCE_SUBTYPE_STREAM) {
          const consumes = token
            .children()
            .some(
              (g) =>
                g.type === TYPE_GRANT &&
                g.subType === GRANT_SUBTYPE_STREAM &&
                grantResource(g) === resource &&
                g.attr(GRANT_ATTR_ACCESS) === GRANT_ACCESS_CONSUME,
            );
          if (consumes) out.push({ name: `${prefix}_GROUP`, of, output: "group", value: appGroupName(app) });
        }
      }
    }
  }
  return out.sort((a, b) => cmp(a.name, b.name));
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Every system the model deploys in some environment, in address order. */
function deployedSystems(root: MetaRoot): MetaData[] {
  const systems = new Set<MetaData>();
  for (const p of new Estate(root).placements()) systems.add(p.app.parent!);
  return [...systems].sort((a, b) => cmp(a.resolutionKey(), b.resolutionKey()));
}

/**
 * The names contract of every system the model deploys: what `names.json` holds. Reads the
 * model only. Throws {@link NamesError}, listing every clash, when two things would share a
 * name: two variables of one app, or two roles, databases, buckets, queues, topics, volumes or
 * key-store keys.
 */
export function namesContract(root: MetaRoot): NamesContract {
  const clashes: string[] = [];
  const taken = new Map<string, string>();
  const claim = (space: string, name: string, owner: string): void => {
    const key = `${space}\u0000${name}`;
    const first = taken.get(key);
    if (first === undefined) taken.set(key, owner);
    else if (first !== owner) {
      const line = `${space} "${name}": ${first} and ${owner}`;
      if (!clashes.includes(line)) clashes.push(line);
    }
  };
  const systems = deployedSystems(root).map((system): NameSystem => {
    // ADR-0039: resolving, the system's effective roles, resources and apps.
    const children = system.children();
    const roles = children
      .filter((c) => c.type === TYPE_ROLE)
      .map((r): NameRole => ({ role: nodeAddress(r), kind: r.subType, name: roleName(r) }))
      .sort((a, b) => cmp(a.role, b.role));
    const resources = children
      .filter((c) => c.type === TYPE_RESOURCE)
      .map((r) => resourceNames(root, r))
      .sort((a, b) => cmp(a.resource, b.resource));
    const apps = children
      .filter((c) => c.type === TYPE_APP)
      .map((a): NameApp => {
        const role = roleOf(a);
        return { app: nodeAddress(a), ...(role !== undefined ? { runsAs: nodeAddress(role) } : {}), variables: contractVariables(a) };
      })
      .sort((a, b) => cmp(a.app, b.app));
    for (const r of roles) claim("role", r.name, r.role);
    for (const r of resources) {
      if (r.database !== undefined) claim("database", r.database, r.resource);
      if (r.bucket !== undefined) claim("bucket", r.bucket, r.resource);
      for (const q of [r.queue, r.deadLetterQueue]) if (q !== undefined) claim("queue", q, r.resource);
      for (const t of r.topics ?? []) claim("topic", t, r.resource);
      if (r.volume !== undefined) claim("volume", r.volume, r.resource);
    }
    for (const a of apps) {
      const seen = new Map<string, string>();
      for (const v of a.variables) {
        const first = seen.get(v.name);
        if (first === undefined) seen.set(v.name, v.of);
        else clashes.push(`variable "${v.name}" of ${a.app}: ${first} and ${v.of}`);
        if (v.key !== undefined) {
          const tokenOwner = heldTokenOwners.get(v);
          const owner = tokenOwner !== undefined ? nodeAddress(tokenOwner) : (a.runsAs ?? system.resolutionKey());
          claim("key", v.key, `${owner} ${v.output} of ${v.of}`);
        }
      }
    }
    return { system: system.resolutionKey(), roles, resources, apps };
  });
  if (clashes.length > 0) throw new NamesError(clashes);
  return { systems };
}

/** Both files as text, each ending in a newline. */
export interface DeliveryNames {
  /** `names.json`: {@link namesContract}, pretty-printed. The same bytes under every settings file. */
  readonly names: string;
  /** `addresses.md`: every address the settings must supply, per environment. */
  readonly addresses: string;
}

const HEADER = "<!-- @generated by @metaobjectsdev/pack-delivery (names): written from the model; edit the model, not this file. -->";

function settingsCell(settings: Settings, environment: string, api: string): string {
  const v = settings.data.environments?.[environment]?.addresses?.[api];
  if (v === undefined) return "not set";
  return typeof v === "string" ? `\`${v}\`` : `borrows ${v.borrow}`;
}

/**
 * `addresses.md`: the address list (residency.ts) grouped by environment, each entry with the
 * variables the calling app reads it under and the settings key that supplies it. With
 * settings, a last column says what that settings file gives each one.
 */
export function addressesMarkdown(root: MetaRoot, contract: NamesContract, settings?: Settings): string {
  // The settings-facing list only: a resolved entry's address the platform wires from the
  // provider's own deployment, so there is no settings key that must supply it.
  const entries = addressList(root).filter((e) => e.kind !== ADDRESS_RESOLVED);
  const vars = new Map<string, NameApp>();
  for (const s of contract.systems) for (const a of s.apps) vars.set(a.app, a);
  const envs = new Map<string, AddressEntry[]>();
  for (const e of entries) envs.set(e.environment, [...(envs.get(e.environment) ?? []), e]);
  const lines: string[] = [
    HEADER,
    "",
    "# API addresses",
    "",
    "Every API an app calls in an environment where this model does not deploy the API's provider.",
    "Each needs an address in that environment's settings, at `environments.<environment>.addresses.<api>`:",
    "an address, or `{ \"borrow\": \"<environment>\" }` to reach the copy another environment runs.",
    "An adopted API is one this model deploys nowhere; its key is issued by someone else and is never generated.",
    "A borrowed API is one this model deploys in another environment.",
  ];
  if (entries.length === 0) lines.push("", "None: every API an app calls is deployed beside it.");
  for (const [env, list] of [...envs].sort(([a], [b]) => cmp(a, b))) {
    const envName = env.slice(env.lastIndexOf("::") + 2);
    lines.push("", `## ${envName}`, "");
    const head = ["API", "Kind", "Called by", "Address variable", "Credential variable", "Key"];
    if (settings !== undefined) head.push("In settings");
    lines.push(`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`);
    for (const e of list) {
      const app = vars.get(e.app);
      const address = app?.variables.find((v) => v.of === e.api && v.output === "address");
      const credential = app?.variables.find((v) => v.of === e.api && v.output === "credential");
      // The settings may keep a declared credential's key under a name of their own.
      const presented = credential === undefined ? undefined : variableCredential(credential);
      const keyName = presented === undefined ? credential?.key : credentialKey(presented, settings);
      const key = keyName === undefined ? "" : `\`${keyName}\` (${credential!.keySource})`;
      const row = [
        `\`${e.api}\``,
        e.kind,
        `\`${e.app}\``,
        address === undefined ? "" : `\`${address.name}\``,
        credential === undefined ? "" : `\`${credential.name}\``,
        key,
      ];
      if (settings !== undefined) row.push(settingsCell(settings, envName, e.api));
      lines.push(`| ${row.join(" | ")} |`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/** `names.json` and `addresses.md` for the model; `settings` only fills addresses.md's last column. */
export function deliveryNames(root: MetaRoot, settings?: Settings): DeliveryNames {
  const contract = namesContract(root);
  return { names: `${JSON.stringify(contract, null, 2)}\n`, addresses: addressesMarkdown(root, contract, settings) };
}
