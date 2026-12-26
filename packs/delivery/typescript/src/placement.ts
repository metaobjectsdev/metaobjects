// The placement rules (ADR-0070; round 2 design section 1.5, rules P1 to P6 and P9, and
// round 3's P11 with its two witness rules). Each is decidable from the model alone, and
// each is a model rule: `meta verify` runs it over the loaded model, and the loader never
// does, so a model that breaks one still loads.
//
//   P1   A deployment over more than one region states @mode.              ERR_DEPLOYMENT_MODE_UNDECLARED
//   P2   One app is deployed at most once per region per environment. An
//        app-level deployment replaces its system's deployment for that
//        app in the regions they share.                                     ERR_DEPLOYMENT_OVERLAP
//   P3   A resource used from one region with no provision node is
//        provisioned there. Nothing is written.                            derived (derivedProvisions)
//   P4   A resource used from more than one region has a provision node
//        that states @replication.                                         ERR_REPLICATION_UNDECLARED
//   P5   multiWriter states @consistency.                                  ERR_CONSISTENCY_UNDECLARED
//   P6   A deployment binds to the one provision of each resource it uses
//        that shares a region with it. None is P3 or P4; two is an error.  ERR_PROVISION_AMBIGUOUS
//   P9   An app-level deployment that makes a job active-active is
//        refused: it would run twice. (In an active-active system
//        deployment a job runs at the first location only.)                ERR_JOB_ACTIVE_ACTIVE
//   P11  multiWriter with strong consistency has at least three separate
//        sites, counted from its copies (regions when they span regions,
//        zones when they are in one); its @witness adds one site only
//        when it is separate from them.                                    ERR_STRONG_QUORUM
//        A witness is only for multiWriter with strong consistency.        ERR_WITNESS_WITHOUT_STRONG
//        A witness of a provision over several regions is in a region
//        that holds no copy.                                               ERR_WITNESS_NOT_SEPARATE
//
// What an app uses here (`usesOf`): every resource of its own system it has a grant on
// (through its own @runsAs role or a token of its own system), and every resource of its own
// system that carries an API it provides, since the provider writes to whatever carries its API.
// Grants of held tokens on another system's resources are NOT in usesOf (the owner creates and
// places its own resources); residency, unused-provision/single-writer advice, the address list
// and held-token variable names read them through appGrants().
//
// The residency rules (P7, P8), the active-active advisory (P10), the unused-provision and
// single-region-mode advisories and the address list read the same placements: residency.ts.

import {
  APP_ATTR_PROVIDES,
  APP_ATTR_RUNS_AS,
  APP_SUBTYPE_JOB,
  GRANT_ATTR_ACCESS,
  GRANT_ATTR_API,
  GRANT_ATTR_RESOURCE,
  GRANT_SUBTYPE_API,
  RESOURCE_ATTR_CARRIES,
  ROLE_ATTR_HOLDS,
  ROLE_ATTR_MEMBER_OF,
  ROLE_SUBTYPE_TOKEN,
  TYPE_API,
  TYPE_APP,
  TYPE_GRANT,
  TYPE_RESOURCE,
  TYPE_ROLE,
  TYPE_SYSTEM,
  referrerPackageFor,
  resolveRef,
  type MetaData,
  type MetaRoot,
  type ModelRule,
  type ModelRuleFinding,
} from "@metaobjectsdev/metadata";
import { refList, resolveIn } from "./refs.js";
import {
  CONSISTENCY_STRONG,
  DEPLOYMENT_ATTR_APP,
  DEPLOYMENT_ATTR_ENVIRONMENT,
  DEPLOYMENT_ATTR_LOCATIONS,
  DEPLOYMENT_ATTR_MODE,
  DEPLOYMENT_ATTR_SYSTEM,
  DEPLOYMENT_SUBTYPE_APP,
  DEPLOYMENT_SUBTYPE_SYSTEM,
  ERR_CONSISTENCY_UNDECLARED,
  ERR_DEPLOYMENT_MODE_UNDECLARED,
  ERR_DEPLOYMENT_OVERLAP,
  ERR_JOB_ACTIVE_ACTIVE,
  ERR_PROVISION_AMBIGUOUS,
  ERR_REPLICATION_UNDECLARED,
  ERR_STRONG_QUORUM,
  ERR_WITNESS_NOT_SEPARATE,
  ERR_WITNESS_WITHOUT_STRONG,
  LOCATION_SUBTYPE_REGION,
  LOCATION_SUBTYPE_ZONE,
  MODE_ACTIVE_ACTIVE,
  PROVISION_ATTR_CONSISTENCY,
  PROVISION_ATTR_ENVIRONMENT,
  PROVISION_ATTR_LOCATIONS,
  PROVISION_ATTR_REPLICATION,
  PROVISION_ATTR_RESOURCE,
  PROVISION_ATTR_WITNESS,
  PROVISION_SUBTYPE_RESOURCE,
  REPLICATION_MULTI_WRITER,
  TYPE_DEPLOYMENT,
  TYPE_ENVIRONMENT,
  TYPE_LOCATION,
  TYPE_PROVISION,
  WRITE_ACCESSES,
} from "./constants.js";

/** A deployment.system or deployment.app, its references resolved. */
export interface Deployment {
  readonly node: MetaData;
  readonly environment: MetaData;
  /** The location.region and location.zone nodes it names, in order. */
  readonly locations: readonly MetaData[];
  /** The regions those lie in, in order of first appearance. */
  readonly regions: readonly MetaData[];
  /** deployment.system: its system. */
  readonly system?: MetaData;
  /** deployment.app: its app. */
  readonly app?: MetaData;
}

/** A provision.resource, its references resolved. */
export interface Provision {
  readonly node: MetaData;
  readonly resource: MetaData;
  readonly environment: MetaData;
  readonly locations: readonly MetaData[];
  readonly regions: readonly MetaData[];
  readonly witness?: MetaData;
}

/** One app running in one environment through one deployment, in the regions it holds there. */
export interface Placement {
  readonly app: MetaData;
  readonly deployment: Deployment;
  /** The deployment's regions the app runs in: less those an app-level deployment of this app takes over (P2), and only the first for a job P9 narrows. */
  readonly regions: readonly MetaData[];
}

/** A provision nobody wrote: a resource used from one region with no provision node there (P3). */
export interface DerivedProvision {
  /** The environment, by its resolution key (`quillhaven::estate::Staging`). */
  readonly environment: string;
  /** The resource, as `pkg::System.resource`. */
  readonly resource: string;
  /** The region, as `pkg::Jurisdiction.Region`. */
  readonly location: string;
}

/** A node's package-qualified dotted address: its top-level node's key, then each child's name. */
export function nodeAddress(node: MetaData): string {
  const names: string[] = [];
  let n: MetaData = node;
  while (n.parent !== undefined && n.parent.parent !== undefined) {
    names.unshift(n.name);
    n = n.parent;
  }
  return [n.resolutionKey(), ...names].join(".");
}

export function rootOf(node: MetaData): MetaData | undefined {
  let n: MetaData | undefined = node;
  while (n?.parent !== undefined) n = n.parent;
  return n;
}

// A reference whose owner is a top-level node of `ownerType` (an environment, a system, or a
// jurisdiction with a region or zone path after it), resolved in the package of the node
// that wrote it. Undefined when it names nothing: the loader has reported that already.
function resolveTopRef(node: MetaData, attr: string, raw: string, ownerType: string): MetaData | undefined {
  const root = rootOf(node);
  if (root === undefined) return undefined;
  return resolveRef(root, raw, referrerPackageFor(node, attr), { ownerType }).node;
}

function isPlace(n: MetaData): boolean {
  return n.type === TYPE_LOCATION && (n.subType === LOCATION_SUBTYPE_REGION || n.subType === LOCATION_SUBTYPE_ZONE);
}

function resolveLocations(node: MetaData, attr: string): MetaData[] {
  return refList(node, attr)
    .map((raw) => resolveTopRef(node, attr, raw, TYPE_LOCATION))
    .filter((n): n is MetaData => n !== undefined && isPlace(n));
}

/** The region a location.region or location.zone lies in. */
export function regionOf(location: MetaData): MetaData {
  return location.subType === LOCATION_SUBTYPE_ZONE && location.parent !== undefined ? location.parent : location;
}

function regionsOf(locations: readonly MetaData[]): MetaData[] {
  return [...new Set(locations.map(regionOf))];
}

/** The zones a location covers: a zone itself, or every zone of a region (the region itself when it has none). */
function zonesOf(location: MetaData): MetaData[] {
  if (location.subType === LOCATION_SUBTYPE_ZONE) return [location];
  // ADR-0039: resolving, the zones the region effectively holds.
  const zones = location.children().filter((c) => c.type === TYPE_LOCATION && c.subType === LOCATION_SUBTYPE_ZONE);
  return zones.length > 0 ? zones : [location];
}

export function stringAttr(node: MetaData, attr: string): string | undefined {
  const v = node.attr(attr);
  return typeof v === "string" ? v : undefined;
}

/** How a finding names a node: `provision.resource "rates-db"`; an unnamed node (a grant) by its parent. */
export function where(node: MetaData): string {
  if (node.name !== "") return `${node.type}.${node.subType} "${node.name}"`;
  return `the ${node.type}.${node.subType} of ${node.parent !== undefined ? where(node.parent) : "the model"}`;
}

export function regionNames(regions: readonly MetaData[]): string {
  return regions.map(nodeAddress).join(", ");
}

/** Rule P9: a job in an active-active `deployment.system` runs at the deployment's first location only. */
export function runsAtFirstLocationOnly(app: MetaData, d: Deployment): boolean {
  return (
    d.system !== undefined &&
    app.subType === APP_SUBTYPE_JOB &&
    stringAttr(d.node, DEPLOYMENT_ATTR_MODE) === MODE_ACTIVE_ACTIVE
  );
}

/** Everything the placement rules read, resolved once. The settings rules read it too. */
export class Estate {
  readonly deployments: Deployment[] = [];
  readonly provisions: Provision[] = [];

  constructor(root: MetaRoot) {
    // ADR-0039: resolving, so an estate that `extends` a base node sees what it inherits.
    for (const node of root.children()) {
      if (node.isAbstract) continue; // a template for the nodes that extend it, never placed itself
      if (node.type === TYPE_DEPLOYMENT) this.addDeployment(node);
      else if (node.type === TYPE_PROVISION && node.subType === PROVISION_SUBTYPE_RESOURCE) this.addProvision(node);
    }
  }

  private addDeployment(node: MetaData): void {
    const env = this.environmentOf(node, DEPLOYMENT_ATTR_ENVIRONMENT);
    if (env === undefined) return;
    const locations = resolveLocations(node, DEPLOYMENT_ATTR_LOCATIONS);
    const base = { node, environment: env, locations, regions: regionsOf(locations) };
    if (node.subType === DEPLOYMENT_SUBTYPE_SYSTEM) {
      const raw = refList(node, DEPLOYMENT_ATTR_SYSTEM)[0];
      const system = raw === undefined ? undefined : resolveTopRef(node, DEPLOYMENT_ATTR_SYSTEM, raw, TYPE_SYSTEM);
      if (system?.type === TYPE_SYSTEM) this.deployments.push({ ...base, system });
    } else if (node.subType === DEPLOYMENT_SUBTYPE_APP) {
      const raw = refList(node, DEPLOYMENT_ATTR_APP)[0];
      const app = raw === undefined ? undefined : resolveIn(node, DEPLOYMENT_ATTR_APP, raw, [TYPE_APP]);
      if (app?.type === TYPE_APP) this.deployments.push({ ...base, app });
    }
    // A platform pack's deployment.<platform> names its app its own way and is not placed here.
  }

  private addProvision(node: MetaData): void {
    const env = this.environmentOf(node, PROVISION_ATTR_ENVIRONMENT);
    const raw = refList(node, PROVISION_ATTR_RESOURCE)[0];
    const resource = raw === undefined ? undefined : resolveIn(node, PROVISION_ATTR_RESOURCE, raw, [TYPE_RESOURCE]);
    if (env === undefined || resource?.type !== TYPE_RESOURCE) return;
    const locations = resolveLocations(node, PROVISION_ATTR_LOCATIONS);
    const witness = resolveLocations(node, PROVISION_ATTR_WITNESS)[0];
    this.provisions.push({
      node,
      resource,
      environment: env,
      locations,
      regions: regionsOf(locations),
      ...(witness !== undefined ? { witness } : {}),
    });
  }

  private environmentOf(node: MetaData, attr: string): MetaData | undefined {
    const raw = refList(node, attr)[0];
    const env = raw === undefined ? undefined : resolveTopRef(node, attr, raw, TYPE_ENVIRONMENT);
    return env?.type === TYPE_ENVIRONMENT ? env : undefined;
  }

  /**
   * Every (app, deployment) pair, with the regions the app holds through it (P2). An
   * app-level deployment replaces its system's deployment for that app in the regions they
   * share; a system deployment left with no region for an app places it nowhere. A job that
   * {@link runsAtFirstLocationOnly} holds at most the first location's region (P9).
   */
  placements(): Placement[] {
    const out: Placement[] = [];
    const appLevel = this.deployments.filter((d) => d.app !== undefined);
    for (const d of this.deployments) {
      if (d.app !== undefined) {
        out.push({ app: d.app, deployment: d, regions: d.regions });
        continue;
      }
      // ADR-0039: resolving, the apps the system effectively holds.
      for (const app of d.system!.children().filter((c) => c.type === TYPE_APP)) {
        const taken = new Set(
          appLevel.filter((a) => a.app === app && a.environment === d.environment).flatMap((a) => a.regions),
        );
        const runs = runsAtFirstLocationOnly(app, d) ? d.regions.slice(0, 1) : d.regions;
        const regions = runs.filter((r) => !taken.has(r));
        if (regions.length > 0) out.push({ app, deployment: d, regions });
      }
    }
    return out;
  }
}

/** One grant an app holds: on its `@runsAs` role (directly or via `@memberOf`), or on a `role.token` that role `@holds` (directly or via `@memberOf`). */
export interface AppGrant {
  readonly grant: MetaData;
  /** The signing-in role holding the grant: the app's `@runsAs` role, or the held `role.token` (never a `role.group`). */
  readonly owner: MetaData;
  /** True when the grant comes through `role.service @holds` rather than the app's own role. */
  readonly held: boolean;
}

/** `role` and every group it belongs to (`@memberOf`), directly or through other groups, each once. */
export function rolesHeldBy(role: MetaData, seen: MetaData[] = []): MetaData[] {
  if (seen.includes(role)) return seen;
  seen.push(role);
  for (const raw of refList(role, ROLE_ATTR_MEMBER_OF)) {
    const group = resolveIn(role, ROLE_ATTR_MEMBER_OF, raw, [TYPE_ROLE]);
    if (group?.type === TYPE_ROLE) rolesHeldBy(group, seen);
  }
  return seen;
}

/**
 * Every grant an app effectively holds in delivery: its `@runsAs` role's grants (directly or
 * through `@memberOf` groups), followed by the grants of every `role.token` that role `@holds`
 * (and any `@memberOf` groups of that token).
 */
export function appGrants(app: MetaData): AppGrant[] {
  const role = roleOf(app);
  if (role === undefined) return [];
  const out: AppGrant[] = [];
  // ADR-0039: resolving, the grants the role (and its @memberOf groups) and its held tokens effectively hold.
  for (const r of rolesHeldBy(role)) {
    for (const grant of r.children()) {
      if (grant.type === TYPE_GRANT) out.push({ grant, owner: role, held: false });
    }
  }
  for (const token of heldTokens(role)) {
    for (const r of rolesHeldBy(token)) {
      for (const grant of r.children()) {
        if (grant.type === TYPE_GRANT) out.push({ grant, owner: token, held: true });
      }
    }
  }
  return out;
}

/** One resource an app uses, and whether it writes to it. */
export interface Use {
  readonly resource: MetaData;
  /** A grant whose @access writes, or the resource carries an API the app provides (the provider publishes to it). */
  readonly writes: boolean;
}

/** The resources an app uses here: every resource of its own system it has a grant on (through its own role, its `@memberOf` groups, or a token of its own system), and what carries an API it provides, each once, in that order. Grants on another system's resources are excluded — the owner creates and places its own resources. */
export function usesOf(app: MetaData): Use[] {
  const used = new Map<MetaData, boolean>();
  const add = (r: MetaData, writes: boolean): void => {
    used.set(r, (used.get(r) ?? false) || writes);
  };
  for (const { grant } of appGrants(app)) {
    if (grant.subType === GRANT_SUBTYPE_API) continue;
    const r = grantResource(grant);
    if (r === undefined || r.parent !== app.parent) continue;
    const access = grant.attr(GRANT_ATTR_ACCESS);
    add(r, typeof access === "string" && WRITE_ACCESSES.includes(access));
  }
  const provided = new Set(
    refList(app, APP_ATTR_PROVIDES)
      .map((raw) => resolveIn(app, APP_ATTR_PROVIDES, raw, [TYPE_API]))
      .filter((n): n is MetaData => n?.type === TYPE_API),
  );
  const system = app.parent;
  if (provided.size > 0 && system !== undefined) {
    for (const r of system.children().filter((c) => c.type === TYPE_RESOURCE)) {
      const carried = refList(r, RESOURCE_ATTR_CARRIES).map((raw) => resolveIn(r, RESOURCE_ATTR_CARRIES, raw, [TYPE_API]));
      if (carried.some((api) => api !== undefined && provided.has(api))) add(r, true);
    }
  }
  return [...used].map(([resource, writes]) => ({ resource, writes }));
}

/** The role an app runs as (`@runsAs`), or undefined when it names none that resolves. */
export function roleOf(app: MetaData): MetaData | undefined {
  const raw = refList(app, APP_ATTR_RUNS_AS)[0];
  const role = raw === undefined ? undefined : resolveIn(app, APP_ATTR_RUNS_AS, raw, [TYPE_ROLE]);
  return role?.type === TYPE_ROLE ? role : undefined;
}

/** The `role.token` nodes a `role.service` presents (`@holds`), resolved, each once in order. */
export function heldTokens(role: MetaData): MetaData[] {
  const out: MetaData[] = [];
  for (const raw of refList(role, ROLE_ATTR_HOLDS)) {
    const token = resolveIn(role, ROLE_ATTR_HOLDS, raw, [TYPE_ROLE]);
    if (token?.type === TYPE_ROLE && token.subType === ROLE_SUBTYPE_TOKEN && !out.includes(token)) out.push(token);
  }
  return out;
}

/** The resource a grant (other than grant.api) is on, resolved. */
export function grantResource(grant: MetaData): MetaData | undefined {
  const raw = refList(grant, GRANT_ATTR_RESOURCE)[0];
  const r = raw === undefined ? undefined : resolveIn(grant, GRANT_ATTR_RESOURCE, raw, [TYPE_RESOURCE]);
  return r?.type === TYPE_RESOURCE ? r : undefined;
}

/** The APIs a role holds a grant.api on (directly or through `@memberOf`), resolved, in the order written. */
export function grantedApis(role: MetaData): MetaData[] {
  // ADR-0039: resolving, the grants the role and its @memberOf groups effectively hold.
  return rolesHeldBy(role)
    .flatMap((r) => r.children())
    .filter((g) => g.type === TYPE_GRANT && g.subType === GRANT_SUBTYPE_API)
    .flatMap((g) => refList(g, GRANT_ATTR_API).map((raw) => resolveIn(g, GRANT_ATTR_API, raw, [TYPE_API])))
    .filter((n): n is MetaData => n?.type === TYPE_API);
}

/** The APIs a resource `@carries`, resolved, in the order written. */
export function carriedApis(resource: MetaData): MetaData[] {
  return refList(resource, RESOURCE_ATTR_CARRIES)
    .map((raw) => resolveIn(resource, RESOURCE_ATTR_CARRIES, raw, [TYPE_API]))
    .filter((n): n is MetaData => n?.type === TYPE_API);
}

function finding(code: string, node: MetaData, message: string): ModelRuleFinding {
  return { severity: "error", code, node, message };
}

/** P1: a deployment over more than one region states its mode. */
function* checkModes(estate: Estate): Iterable<ModelRuleFinding> {
  for (const d of estate.deployments) {
    if (d.regions.length > 1 && stringAttr(d.node, DEPLOYMENT_ATTR_MODE) === undefined) {
      yield finding(
        ERR_DEPLOYMENT_MODE_UNDECLARED,
        d.node,
        `${where(d.node)} runs in ${d.regions.length} regions (${regionNames(d.regions)}) and states no @${DEPLOYMENT_ATTR_MODE}: say whether every site serves (activeActive) or the first serves and the rest take over (activePassive). Nothing defaults it.`,
      );
    }
  }
}

/**
 * P2: one app, once per region per environment. One finding per (later deployment, earlier
 * deployment, region), naming every app the two both place there, on the later deployment.
 */
function* checkOverlaps(placements: readonly Placement[]): Iterable<ModelRuleFinding> {
  const first = new Map<string, Deployment>();
  const clashes = new Map<string, { later: Deployment; earlier: Deployment; region: MetaData; apps: MetaData[] }>();
  for (const p of placements) {
    for (const region of p.regions) {
      const key = `${nodeAddress(p.app)}|${nodeAddress(p.deployment.environment)}|${nodeAddress(region)}`;
      const earlier = first.get(key);
      if (earlier === undefined) {
        first.set(key, p.deployment);
      } else if (earlier !== p.deployment) {
        const pair = `${nodeAddress(p.deployment.node)}|${nodeAddress(earlier.node)}|${nodeAddress(region)}`;
        const clash = clashes.get(pair) ?? { later: p.deployment, earlier, region, apps: [] };
        clash.apps.push(p.app);
        clashes.set(pair, clash);
      }
    }
  }
  for (const { later, earlier, region, apps } of clashes.values()) {
    const named = apps.map((a) => `"${nodeAddress(a)}"`).join(", ");
    yield finding(
      ERR_DEPLOYMENT_OVERLAP,
      later.node,
      `${where(later.node)} deploys ${apps.length === 1 ? "app" : "apps"} ${named} in environment "${later.environment.name}" at ${nodeAddress(region)}, where ${where(earlier.node)} already deploys ${apps.length === 1 ? "it" : "them"}. An app runs at most once per region per environment; to place one app apart from its system, write a deployment.app, which replaces the system's deployment for that app in the regions they share.`,
    );
  }
}

/** P4 (on the node), P5, P11 and the witness rules: what one provision says about its copies. */
function* checkProvisions(estate: Estate): Iterable<ModelRuleFinding> {
  for (const p of estate.provisions) {
    const replication = stringAttr(p.node, PROVISION_ATTR_REPLICATION);
    const consistency = stringAttr(p.node, PROVISION_ATTR_CONSISTENCY);
    if (p.regions.length > 1 && replication === undefined) {
      yield finding(
        ERR_REPLICATION_UNDECLARED,
        p.node,
        `${where(p.node)} keeps copies in ${p.regions.length} regions (${regionNames(p.regions)}) and states no @${PROVISION_ATTR_REPLICATION}: say how they relate (none, standby or multiWriter). The tool never guesses.`,
      );
    }
    if (replication === REPLICATION_MULTI_WRITER && consistency === undefined) {
      yield finding(
        ERR_CONSISTENCY_UNDECLARED,
        p.node,
        `${where(p.node)} is multiWriter and states no @${PROVISION_ATTR_CONSISTENCY}: say whether a write is visible everywhere before it is acknowledged (strong) or the sites converge afterwards (eventual).`,
      );
    }
    const strong = replication === REPLICATION_MULTI_WRITER && consistency === CONSISTENCY_STRONG;
    if (p.witness !== undefined && !strong) {
      yield finding(
        ERR_WITNESS_WITHOUT_STRONG,
        p.node,
        `${where(p.node)} names a @${PROVISION_ATTR_WITNESS} (${nodeAddress(p.witness)}), which only multiWriter with strong consistency has: a witness is the third vote of a majority.`,
      );
    }
    if (p.witness !== undefined && p.regions.length > 1 && p.regions.includes(regionOf(p.witness))) {
      yield finding(
        ERR_WITNESS_NOT_SEPARATE,
        p.node,
        `${where(p.node)} has its @${PROVISION_ATTR_WITNESS} ${nodeAddress(p.witness)} in ${nodeAddress(regionOf(p.witness))}, which already holds a copy. A witness of copies in several regions is in a region of its own, or it adds no separate vote.`,
      );
    }
    if (strong) {
      const multiRegion = p.regions.length > 1;
      const sites = multiRegion ? p.regions : [...new Set(p.locations.flatMap(zonesOf))];
      const w = p.witness;
      const witnessSeparate =
        w !== undefined &&
        (!p.regions.includes(regionOf(w)) || (!multiRegion && w.subType === LOCATION_SUBTYPE_ZONE && !sites.includes(w)));
      const count = sites.length + (witnessSeparate ? 1 : 0);
      if (count < 3) {
        const unit = multiRegion ? "regions" : "zones";
        const vote = witnessSeparate ? ` and the witness ${nodeAddress(w)}` : "";
        yield finding(
          ERR_STRONG_QUORUM,
          p.node,
          `${where(p.node)} is multiWriter with strong consistency over ${count} separate sites: copies in ${sites.length} ${unit} (${regionNames(sites)})${vote}. Strong agreement is a majority vote, which needs at least three separate sites: add a location, or a @${PROVISION_ATTR_WITNESS} at a site that holds no copy.`,
        );
      }
    }
  }
}

/** One placement's use of one resource, and the written provisions it binds to (P6). */
export interface BoundUse {
  readonly placement: Placement;
  readonly use: Use;
  /** The provisions of the resource in the placement's environment that share a region with it. */
  readonly provisions: readonly Provision[];
}

/** Every placement's use of every resource, with the provisions it binds to, in placement then use order. */
export function boundUses(estate: Estate, placements: readonly Placement[]): BoundUse[] {
  const out: BoundUse[] = [];
  for (const p of placements) {
    for (const use of usesOf(p.app)) {
      const provisions = estate.provisions.filter(
        (v) => v.resource === use.resource && v.environment === p.deployment.environment && v.regions.some((r) => p.regions.includes(r)),
      );
      out.push({ placement: p, use, provisions });
    }
  }
  return out;
}

/** The outcome of binding every placement to the provisions of what it uses. */
interface Binding {
  readonly findings: ModelRuleFinding[];
  readonly derived: DerivedProvision[];
}

/** P3, P4 (on the deployment) and P6. */
function bind(estate: Estate, placements: readonly Placement[]): Binding {
  const findings: ModelRuleFinding[] = [];
  const derived = new Map<string, DerivedProvision>();
  const reported = new Set<string>();
  for (const { placement: p, use, provisions: bound } of boundUses(estate, placements)) {
    const d = p.deployment;
    const resource = use.resource;
    const key = `${nodeAddress(d.node)}|${nodeAddress(resource)}`;
    if (bound.length > 1) {
      if (reported.has(key)) continue;
      reported.add(key);
      findings.push(
        finding(
          ERR_PROVISION_AMBIGUOUS,
          d.node,
          `${where(d.node)} runs "${nodeAddress(p.app)}", which uses "${nodeAddress(resource)}", in ${regionNames(p.regions)}, where ${bound.length} provisions of it are kept: ${bound.map((v) => `"${v.node.name}"`).join(", ")}. A deployment binds to one provision of each resource it uses; keep one per region.`,
        ),
      );
    } else if (bound.length === 0 && p.regions.length > 1) {
      if (reported.has(key)) continue;
      reported.add(key);
      findings.push(
        finding(
          ERR_REPLICATION_UNDECLARED,
          d.node,
          `${where(d.node)} runs "${nodeAddress(p.app)}", which uses "${nodeAddress(resource)}", in ${p.regions.length} regions (${regionNames(p.regions)}), and no provision.resource of it says how its copies there relate. Write one with @${PROVISION_ATTR_REPLICATION}; the tool never guesses.`,
        ),
      );
    } else if (bound.length === 0) {
      const entry: DerivedProvision = {
        environment: d.environment.resolutionKey(),
        resource: nodeAddress(resource),
        location: nodeAddress(p.regions[0]!),
      };
      derived.set(`${entry.environment}|${entry.resource}|${entry.location}`, entry);
    }
  }
  const sorted = [...derived.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, v]) => v);
  return { findings, derived: sorted };
}

/** P9: an app-level deployment does not make a job active-active. */
function* checkJobs(estate: Estate): Iterable<ModelRuleFinding> {
  for (const d of estate.deployments) {
    if (d.app?.subType === APP_SUBTYPE_JOB && stringAttr(d.node, DEPLOYMENT_ATTR_MODE) === MODE_ACTIVE_ACTIVE) {
      yield finding(
        ERR_JOB_ACTIVE_ACTIVE,
        d.node,
        `${where(d.node)} makes job "${nodeAddress(d.app)}" activeActive, so it would run at every site. A job runs once: in an active-active system deployment it runs at the first location only. Give it activePassive or one location.`,
      );
    }
  }
}

/** Every placement finding over `root`, in rule order: P1, P2, the provisions' own rules, P4 and P6 by use, P9. */
export function placementFindings(root: MetaRoot): ModelRuleFinding[] {
  const estate = new Estate(root);
  const placements = estate.placements();
  return [
    ...checkModes(estate),
    ...checkOverlaps(placements),
    ...checkProvisions(estate),
    ...bind(estate, placements).findings,
    ...checkJobs(estate),
  ];
}

/**
 * The provisions nobody wrote (P3): each resource an app uses from a single region where no
 * provision.resource of it is kept, once per (environment, resource, region), sorted. A
 * reviewer sees the list move when a change moves what runs where.
 */
export function derivedProvisions(root: MetaRoot): DerivedProvision[] {
  const estate = new Estate(root);
  return bind(estate, estate.placements()).derived;
}

/** The placement rules as one model rule, registered by the delivery provider. */
export const placementRule: ModelRule = {
  id: "placement",
  description:
    "Rules P1 to P6, P9 and P11 of ADR-0070: modes, one app per region, replication, consistency, one provision per binding, jobs that would run twice, and strong agreement's quorum.",
  check: placementFindings,
};
