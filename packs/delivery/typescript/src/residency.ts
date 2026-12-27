// The residency rules and the estate's advisories (ADR-0070; round 2 design sections 1.5,
// 1.6 and 4.2, rules P7, P8 and P10; round 3's ruling on jurisdictions that share a
// country). Like placement.ts, each is a model rule `meta verify` runs over the loaded
// model; the loader never does.
//
//   J    Two jurisdictions share no country. Whether one jurisdiction lies
//        within another is not settled in 1.4.0, so a model that would depend
//        on the answer is refused and the meaning stays free.             ERR_JURISDICTIONS_SHARE_COUNTRY
//   P7   Every copy of a confined resource's provision, its witness
//        included, lies in one jurisdiction.                              ERR_RESIDENCY_SPLIT
//   P8   A deployment bound to a confined provision runs inside that
//        provision's jurisdiction. Skipped when the binding is ambiguous
//        (P6 reports it) or the provision is split (P7 reports it).       ERR_RESIDENCY_REACHED_FROM_OUTSIDE
//   P10  An active-active app (not a job) that writes to a standby
//        provision: writes from the other sites cross regions to the
//        writer. Legitimate, and worth seeing.                            WARN_ACTIVE_ACTIVE_SINGLE_WRITER
//        A written provision no deployment binds to.                      WARN_PROVISION_UNUSED
//        A deployment in one region that states @mode. Advice, not an
//        error: a base node may state the mode for children that span
//        regions.                                                         WARN_DEPLOYMENT_MODE_WITHOUT_REGIONS
//        A deployed app calls an API whose provider the model deploys
//        nowhere (adopted: a key somebody handed us), and neither its
//        grant nor its role names the credential it presents, so nothing
//        says which key to find. Section 4.2 lists it with the core rules;
//        it reads deployments, so it lives here (ADR-0070 Amendment 5).  WARN_ADOPTED_KEY_UNNAMED
//
// One derived list rides with them, printed and never judged:
//
//   addressList    every API call an app makes in an environment, and where the address it
//                  calls with comes from. A provider the model does not deploy in that
//                  environment is adopted or borrowed, and each entry needs an address in
//                  that environment's settings. A provider it does deploy there is resolved
//                  by the nearest-copy rule (round 2 call 6, adopted): the copy in the same
//                  region, else the one in the same jurisdiction, else the only one; when
//                  several remain, each. An active-passive provider counts as one copy, its
//                  first location, because its address follows the failover; only
//                  operational APIs are resolved, because an event is consumed from the
//                  stream that carries it, not called at an address.

import {
  API_SUBTYPE_OPERATIONAL,
  APP_ATTR_PROVIDES,
  APP_SUBTYPE_JOB,
  GRANT_ATTR_ACCESS,
  GRANT_ATTR_API,
  GRANT_SUBTYPE_API,
  RESIDENCY_CONFINED,
  RESOURCE_ATTR_RESIDENCY,
  TYPE_API,
  TYPE_APP,
  type MetaData,
  type MetaRoot,
  type ModelRule,
  type ModelRuleFinding,
} from "@metaobjectsdev/metadata";
import { grantCredential } from "./credentials.js";
import { refList, resolveIn } from "./refs.js";
import {
  ADDRESS_ADOPTED,
  ADDRESS_BORROWED,
  ADDRESS_RESOLVED,
  DEPLOYMENT_ATTR_MODE,
  ERR_JURISDICTIONS_SHARE_COUNTRY,
  ERR_RESIDENCY_REACHED_FROM_OUTSIDE,
  ERR_RESIDENCY_SPLIT,
  ERR_TOKEN_RESOURCE_UNPROVISIONED,
  LOCATION_ATTR_COUNTRIES,
  LOCATION_SUBTYPE_JURISDICTION,
  MODE_ACTIVE_ACTIVE,
  MODE_ACTIVE_PASSIVE,
  PROVISION_ATTR_REPLICATION,
  PROVISION_ATTR_WITNESS,
  REPLICATION_STANDBY,
  TYPE_LOCATION,
  WARN_ACTIVE_ACTIVE_SINGLE_WRITER,
  WARN_ADOPTED_KEY_UNNAMED,
  WARN_DEPLOYMENT_MODE_WITHOUT_REGIONS,
  WARN_PROVISION_UNUSED,
  WRITE_ACCESSES,
  type NearestCopyRule,
} from "./constants.js";
import {
  Estate,
  appGrants,
  boundUses,
  grantResource,
  nodeAddress,
  regionNames,
  regionOf,
  stringAttr,
  where,
  type Placement,
  type Provision,
} from "./placement.js";

/** What every address-list entry shares: the environment, the calling app and the API. */
interface AddressEntryBase {
  /** The environment, by its resolution key. */
  readonly environment: string;
  /** The calling app, as `pkg::System.app`. */
  readonly app: string;
  /** The API it calls, by its resolution key. */
  readonly api: string;
  /** The declared credential the call presents (the grant's @credential, else its role's), by its address: pkg::System.credential. */
  readonly credential?: string;
}

/** adopted: the model deploys the provider in no environment, so its address (and key) are handed in. borrowed: the model deploys it, in another environment, which this one points at. */
export interface HandedAddressEntry extends AddressEntryBase {
  readonly kind: typeof ADDRESS_ADOPTED | typeof ADDRESS_BORROWED;
}

/** resolved: the model deploys the provider in this environment, and the nearest-copy rule picked the copy the call reaches. */
export interface ResolvedAddressEntry extends AddressEntryBase {
  readonly kind: typeof ADDRESS_RESOLVED;
  /** The region the call is made from, by its resolution key. */
  readonly from: string;
  /** How the copies were chosen: sameRegion, sameJurisdiction, only (one copy, elsewhere) or several (each is given). */
  readonly rule: NearestCopyRule;
  /** The copies reached, each `deployment@region`; every copy when the rule leaves several. */
  readonly reaches: readonly string[];
}

/** One entry of the address list: one API call an app makes in one environment, and where the address it calls with comes from. */
export type AddressEntry = HandedAddressEntry | ResolvedAddressEntry;

/** The jurisdiction a region or zone lies in. */
export function jurisdictionOf(location: MetaData): MetaData | undefined {
  const j = regionOf(location).parent;
  return j?.type === TYPE_LOCATION && j.subType === LOCATION_SUBTYPE_JURISDICTION ? j : undefined;
}

function isConfined(resource: MetaData): boolean {
  return resource.attr(RESOURCE_ATTR_RESIDENCY) === RESIDENCY_CONFINED;
}

function advice(code: string, node: MetaData, message: string): ModelRuleFinding {
  return { severity: "warn", code, node, message };
}

function error(code: string, node: MetaData, message: string): ModelRuleFinding {
  return { severity: "error", code, node, message };
}

/** J: no country is listed by two jurisdictions. One finding per later jurisdiction, naming the earlier. */
function* checkJurisdictions(root: MetaRoot): Iterable<ModelRuleFinding> {
  const owner = new Map<string, MetaData>();
  // ADR-0039: resolving, the jurisdictions the model effectively holds.
  for (const j of root.children()) {
    if (j.isAbstract || j.type !== TYPE_LOCATION || j.subType !== LOCATION_SUBTYPE_JURISDICTION) continue;
    const clashes = new Map<MetaData, string[]>();
    for (const c of new Set(refList(j, LOCATION_ATTR_COUNTRIES))) {
      const first = owner.get(c);
      if (first === undefined) owner.set(c, j);
      else clashes.set(first, [...(clashes.get(first) ?? []), c]);
    }
    for (const [first, countries] of clashes) {
      yield error(
        ERR_JURISDICTIONS_SHARE_COUNTRY,
        j,
        `${where(j)} lists ${countries.join(", ")}, which ${where(first)} already lists. Jurisdictions do not overlap in 1.4.0: whether one lies within another is not yet settled, so a model that depends on it is refused. Keep each country in one jurisdiction.`,
      );
    }
  }
}

/** The one jurisdiction holding every copy (and the witness) of a provision, or undefined when they are split or unplaced. */
function provisionJurisdiction(p: Provision): MetaData | undefined {
  const places = p.witness === undefined ? p.locations : [...p.locations, p.witness];
  const js = new Set(places.map(jurisdictionOf));
  if (js.size !== 1) return undefined;
  return [...js][0];
}

/** P7: a confined provision's copies, witness included, lie in one jurisdiction. */
function* checkSplits(estate: Estate): Iterable<ModelRuleFinding> {
  for (const p of estate.provisions) {
    if (!isConfined(p.resource)) continue;
    const places = p.witness === undefined ? p.locations : [...p.locations, p.witness];
    const js = [...new Set(places.map(jurisdictionOf).filter((j): j is MetaData => j !== undefined))];
    if (js.length > 1) {
      yield error(
        ERR_RESIDENCY_SPLIT,
        p.node,
        `${where(p.node)} keeps "${nodeAddress(p.resource)}", whose @${RESOURCE_ATTR_RESIDENCY} is confined, in ${js.length} jurisdictions (${js.map((j) => j.name).join(", ")}): ${places.map(nodeAddress).join(", ")}. Every copy of confined data in one provision${p.witness !== undefined ? `, and its @${PROVISION_ATTR_WITNESS},` : ""} stays inside one jurisdiction; for a second jurisdiction, write a second provision there.`,
      );
    }
  }
}

/**
 * P8, P10, unprovisioned token-only resources, and the unused provisions: what each binding of a
 * placement to a written or derived copy says. Own-system uses come from `boundUses`; resources
 * reached in another system through `role.service @holds` are judged against every copy the
 * resource has in that environment (written or derived), and only a written copy in the holder's
 * region counts as used.
 */
function* checkBindings(estate: Estate, placements: readonly Placement[]): Iterable<ModelRuleFinding> {
  const used = new Set<Provision>();
  const reported = new Set<string>();
  const ownBounds = boundUses(estate, placements);

  // Track every resource that has an own-system app using it in an environment, plus the regions
  // where P3 derives a copy of it there (single-region own-system use with no written provision).
  const ownerUsedInEnv = new Set<string>();
  const derivedByEnvResource = new Map<string, MetaData[]>();
  const envResKey = (env: MetaData, resource: MetaData): string => `${nodeAddress(env)}|${nodeAddress(resource)}`;

  for (const { placement: pl, use, provisions } of ownBounds) {
    const rk = envResKey(pl.deployment.environment, use.resource);
    ownerUsedInEnv.add(rk);
    if (provisions.length === 0 && pl.regions.length === 1) {
      const list = derivedByEnvResource.get(rk) ?? [];
      if (!list.includes(pl.regions[0]!)) list.push(pl.regions[0]!);
      derivedByEnvResource.set(rk, list);
    }
    for (const v of provisions) used.add(v);
    if (provisions.length !== 1) continue;
    const prov = provisions[0]!;
    const d = pl.deployment;
    const key = (code: string): string => `${code}|${nodeAddress(d.node)}|${nodeAddress(pl.app)}|${nodeAddress(prov.node)}`;
    if (isConfined(use.resource)) {
      const j = provisionJurisdiction(prov);
      const outside = j === undefined ? [] : pl.regions.filter((r) => jurisdictionOf(r) !== j);
      const k = `${ERR_RESIDENCY_REACHED_FROM_OUTSIDE}|${nodeAddress(d.node)}|${nodeAddress(prov.node)}`;
      if (outside.length > 0 && !reported.has(k)) {
        reported.add(k);
        yield error(
          ERR_RESIDENCY_REACHED_FROM_OUTSIDE,
          d.node,
          `${where(d.node)} runs "${nodeAddress(pl.app)}" in ${regionNames(outside)}, outside ${j!.name}, and binds it to ${where(prov.node)}, which keeps confined "${nodeAddress(use.resource)}" inside ${j!.name}. Only apps running inside the jurisdiction may reach confined data directly: keep the deployment inside it, or give the other jurisdiction its own deployment and provision.`,
        );
      }
    }
    if (
      stringAttr(d.node, DEPLOYMENT_ATTR_MODE) === MODE_ACTIVE_ACTIVE &&
      pl.regions.length > 1 &&
      pl.app.subType !== APP_SUBTYPE_JOB &&
      use.writes &&
      stringAttr(prov.node, PROVISION_ATTR_REPLICATION) === REPLICATION_STANDBY &&
      !reported.has(key(WARN_ACTIVE_ACTIVE_SINGLE_WRITER))
    ) {
      reported.add(key(WARN_ACTIVE_ACTIVE_SINGLE_WRITER));
      yield advice(
        WARN_ACTIVE_ACTIVE_SINGLE_WRITER,
        d.node,
        `${where(d.node)} runs "${nodeAddress(pl.app)}" activeActive in ${regionNames(pl.regions)}, and it writes to "${nodeAddress(use.resource)}", whose ${where(prov.node)} is standby: one site accepts writes, so writes from the others cross regions to it. That is legitimate; this says so for the author to decide.`,
      );
    }
  }

  // Cross-system resources reached through `role.service @holds`.
  for (const pl of placements) {
    const env = pl.deployment.environment;
    const d = pl.deployment;
    const heldCrossSystem = new Map<MetaData, boolean>();
    for (const { grant, held } of appGrants(pl.app)) {
      if (!held || grant.subType === GRANT_SUBTYPE_API) continue;
      const r = grantResource(grant);
      if (r === undefined || r.parent === pl.app.parent) continue;
      const access = grant.attr(GRANT_ATTR_ACCESS);
      heldCrossSystem.set(r, (heldCrossSystem.get(r) ?? false) || (typeof access === "string" && WRITE_ACCESSES.includes(access)));
    }
    for (const [resource, writes] of heldCrossSystem) {
      const written = estate.provisions.filter((v) => v.resource === resource && v.environment === env);
      const localWritten = written.filter((v) => v.regions.some((r) => pl.regions.includes(r)));
      // Only a copy in the holder's own region counts as used (case 7).
      for (const v of localWritten) used.add(v);

      const rk = envResKey(env, resource);
      const derived = derivedByEnvResource.get(rk) ?? [];
      const ownerSystem = resource.parent;
      const ownerDeployedInEnv =
        ownerSystem !== undefined &&
        estate.deployments.some((dep) => dep.environment === env && (dep.system === ownerSystem || dep.app?.parent === ownerSystem));

      // Case 10: a resource only tokens reach needs a written provision when owner and holder are both deployed here.
      if (ownerDeployedInEnv && written.length === 0 && !ownerUsedInEnv.has(rk)) {
        const k = `${ERR_TOKEN_RESOURCE_UNPROVISIONED}|${nodeAddress(d.node)}|${nodeAddress(pl.app)}|${nodeAddress(resource)}`;
        if (!reported.has(k)) {
          reported.add(k);
          yield error(
            ERR_TOKEN_RESOURCE_UNPROVISIONED,
            d.node,
            `${where(d.node)} runs "${nodeAddress(pl.app)}" in environment "${env.name}", which reaches "${nodeAddress(resource)}" through a held token, and "${nodeAddress(ownerSystem)}" is deployed there with no app using "${nodeAddress(resource)}" and no provision.resource for it. Write a provision.resource for "${nodeAddress(resource)}" in environment "${env.name}" at the locations where "${nodeAddress(ownerSystem)}" keeps it.`,
          );
        }
        continue;
      }

      // P8 residency: judge against every copy in the environment (written provisions and derived copies).
      if (isConfined(resource)) {
        if (localWritten.length === 1) {
          const prov = localWritten[0]!;
          const j = provisionJurisdiction(prov);
          const outside = j === undefined ? [] : pl.regions.filter((r) => jurisdictionOf(r) !== j);
          const k = `${ERR_RESIDENCY_REACHED_FROM_OUTSIDE}|${nodeAddress(d.node)}|${nodeAddress(prov.node)}`;
          if (outside.length > 0 && !reported.has(k)) {
            reported.add(k);
            yield error(
              ERR_RESIDENCY_REACHED_FROM_OUTSIDE,
              d.node,
              `${where(d.node)} runs "${nodeAddress(pl.app)}" in ${regionNames(outside)}, outside ${j!.name}, and binds it to ${where(prov.node)}, which keeps confined "${nodeAddress(resource)}" inside ${j!.name}. Only apps running inside the jurisdiction may reach confined data directly: keep the deployment inside it, or give the other jurisdiction its own deployment and provision.`,
            );
          }
        } else {
          // No single local written provision: judge against every written and derived copy in this environment.
          const copyJurisdictions = new Set<MetaData>();
          const copyDescriptions: string[] = [];
          for (const prov of written) {
            const j = provisionJurisdiction(prov);
            if (j !== undefined) {
              copyJurisdictions.add(j);
              copyDescriptions.push(`${where(prov.node)} (${j.name})`);
            }
          }
          for (const dr of derived) {
            const j = jurisdictionOf(dr);
            if (j !== undefined) {
              copyJurisdictions.add(j);
              copyDescriptions.push(`derived copy at ${nodeAddress(dr)} (${j.name})`);
            }
          }
          if (copyJurisdictions.size > 0) {
            const outside = pl.regions.filter((r) => {
              const j = jurisdictionOf(r);
              return j === undefined || !copyJurisdictions.has(j);
            });
            const k = `${ERR_RESIDENCY_REACHED_FROM_OUTSIDE}|${nodeAddress(d.node)}|${nodeAddress(resource)}`;
            if (outside.length > 0 && !reported.has(k)) {
              reported.add(k);
              yield error(
                ERR_RESIDENCY_REACHED_FROM_OUTSIDE,
                d.node,
                `${where(d.node)} runs "${nodeAddress(pl.app)}" in ${regionNames(outside)}, outside ${[...copyJurisdictions].map((j) => j.name).join(", ")}, and reaches confined "${nodeAddress(resource)}" (${copyDescriptions.join(", ")}) through a held token. Only apps running inside the jurisdiction may reach confined data directly: keep the deployment inside it, or give the other jurisdiction its own deployment and provision.`,
              );
            }
          }
        }
      }

      // P10 single-writer advice when bound locally to one standby provision.
      if (localWritten.length === 1) {
        const prov = localWritten[0]!;
        const key = `${WARN_ACTIVE_ACTIVE_SINGLE_WRITER}|${nodeAddress(d.node)}|${nodeAddress(pl.app)}|${nodeAddress(prov.node)}`;
        if (
          stringAttr(d.node, DEPLOYMENT_ATTR_MODE) === MODE_ACTIVE_ACTIVE &&
          pl.regions.length > 1 &&
          pl.app.subType !== APP_SUBTYPE_JOB &&
          writes &&
          stringAttr(prov.node, PROVISION_ATTR_REPLICATION) === REPLICATION_STANDBY &&
          !reported.has(key)
        ) {
          reported.add(key);
          yield advice(
            WARN_ACTIVE_ACTIVE_SINGLE_WRITER,
            d.node,
            `${where(d.node)} runs "${nodeAddress(pl.app)}" activeActive in ${regionNames(pl.regions)}, and it writes to "${nodeAddress(resource)}", whose ${where(prov.node)} is standby: one site accepts writes, so writes from the others cross regions to it. That is legitimate; this says so for the author to decide.`,
          );
        }
      }
    }
  }

  for (const p of estate.provisions) {
    if (used.has(p)) continue;
    yield advice(
      WARN_PROVISION_UNUSED,
      p.node,
      `${where(p.node)} keeps "${nodeAddress(p.resource)}" in environment "${p.environment.name}" at ${regionNames(p.regions)}, and no deployment there uses it. Move it to where its users run, or remove it.`,
    );
  }
}

/** A deployment in one region (or none) that states @mode. */
function* checkSingleRegionModes(estate: Estate): Iterable<ModelRuleFinding> {
  for (const d of estate.deployments) {
    const mode = stringAttr(d.node, DEPLOYMENT_ATTR_MODE);
    if (mode !== undefined && d.regions.length <= 1) {
      yield advice(
        WARN_DEPLOYMENT_MODE_WITHOUT_REGIONS,
        d.node,
        `${where(d.node)} states @${DEPLOYMENT_ATTR_MODE} ${mode} and runs in ${d.regions.length === 1 ? `one region (${regionNames(d.regions)})` : "no region"}. A mode says how sites in several regions share traffic, so here it says nothing.`,
      );
    }
  }
}

/** A grant on an adopted API (its provider's system is deployed nowhere) that names no credential, once per grant. */
function* checkAdoptedKeys(root: MetaRoot, placements: readonly Placement[]): Iterable<ModelRuleFinding> {
  const prov = providers(root);
  const deployedAnywhere = new Set(placements.map((p) => p.app.parent!));
  const seen = new Set<MetaData>();
  for (const p of placements) {
    for (const { grant, api, owner } of calls(p.app)) {
      const provider = prov.get(api);
      if (provider === undefined || deployedAnywhere.has(provider.parent!) || seen.has(grant)) continue;
      if (grantCredential(grant, owner) !== undefined) continue;
      seen.add(grant);
      // Reported at the role: a grant has no name, and the role is where the key may be named too.
      yield advice(
        WARN_ADOPTED_KEY_UNNAMED,
        grant.parent!,
        `${where(p.app)} calls "${api.resolutionKey()}", whose provider "${nodeAddress(provider.parent!)}" this model deploys nowhere, so the key it calls with is one somebody handed us. Neither its grant on "${api.resolutionKey()}" nor role "${nodeAddress(grant.parent!)}" names a credential, so nothing says which key to look up. Declare a credential.secret in the calling system and name it in the grant's @credential.`,
      );
    }
  }
}

/** Every residency finding over `root`, in rule order: J, P7, then P8, P10 and the unused provisions by binding, then single-region modes, then adopted keys. */
export function residencyFindings(root: MetaRoot): ModelRuleFinding[] {
  const estate = new Estate(root);
  const placements = estate.placements();
  return [
    ...checkJurisdictions(root),
    ...checkSplits(estate),
    ...checkBindings(estate, placements),
    ...checkSingleRegionModes(estate),
    ...checkAdoptedKeys(root, placements),
  ];
}

/** The provider app of each API, among every app of the model (the first, when two claim one). */
export function providers(root: MetaRoot): Map<MetaData, MetaData> {
  const out = new Map<MetaData, MetaData>();
  // ADR-0039: resolving, the systems' effective apps.
  for (const top of root.children()) {
    for (const app of top.children().filter((c) => c.type === TYPE_APP)) {
      for (const raw of refList(app, APP_ATTR_PROVIDES)) {
        const api = resolveIn(app, APP_ATTR_PROVIDES, raw, [TYPE_API]);
        if (api?.type === TYPE_API && !out.has(api)) out.set(api, app);
      }
    }
  }
  return out;
}

/** The grant.api nodes an app holds (its `@runsAs` role's, its `@memberOf` groups', and any held `role.token`'s), each with the API it names and the signing-in owner role. */
export function calls(app: MetaData): { grant: MetaData; api: MetaData; owner: MetaData }[] {
  const out: { grant: MetaData; api: MetaData; owner: MetaData }[] = [];
  for (const { grant, owner } of appGrants(app)) {
    if (grant.subType !== GRANT_SUBTYPE_API) continue;
    const raw = refList(grant, GRANT_ATTR_API)[0];
    const api = raw === undefined ? undefined : resolveIn(grant, GRANT_ATTR_API, raw, [TYPE_API]);
    if (api?.type === TYPE_API) out.push({ grant, api, owner });
  }
  return out;
}

function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The regions a placement serves callers from. An activePassive deployment serves from its first region only — the rest take over on failover — so the nearest-copy rule counts it as one copy, and the address follows the failover. A placement that no longer holds that first region (an app-level deployment took it, P2) keeps only standby sites and serves from none. */
function servedRegions(p: Placement): readonly MetaData[] {
  if (stringAttr(p.deployment.node, DEPLOYMENT_ATTR_MODE) !== MODE_ACTIVE_PASSIVE) return p.regions;
  const first = p.deployment.regions[0];
  return first !== undefined && p.regions.includes(first) ? [first] : [];
}

/** The nearest-copy rule: the copy in the same region, else those in the same jurisdiction, else the only one; when several remain, each. */
function nearestCopy(
  copies: readonly { q: Placement; region: MetaData }[],
  from: MetaData,
): readonly [NearestCopyRule, readonly { q: Placement; region: MetaData }[]] {
  const same = copies.filter((c) => c.region === from);
  const juris = copies.filter((c) => jurisdictionOf(c.region) === jurisdictionOf(from));
  return same.length > 0
    ? (["sameRegion", same] as const)
    : juris.length > 0
      ? (["sameJurisdiction", juris] as const)
      : copies.length === 1
        ? (["only", copies] as const)
        : (["several", copies] as const);
}

/**
 * The address list (round 2 section 1.6), with the adopted nearest-copy rule (call 6): every
 * API an app calls in an environment, and where the address it calls with comes from. A
 * provider the model deploys nowhere is adopted or borrowed, and each such entry needs an
 * address, and usually a key, in that environment's settings; a provider it deploys in the
 * environment is resolved to the copy the rule picks, and the platform wires the address from
 * that deployment. An API no app provides is not listed (H2's `ERR_API_NO_PROVIDER` is about
 * that). Sorted.
 */
export function addressList(root: MetaRoot): AddressEntry[] {
  const estate = new Estate(root);
  const placements = estate.placements();
  const prov = providers(root);
  const deployedIn = new Map<MetaData, Set<MetaData>>();
  const deployedAnywhere = new Set<MetaData>();
  for (const p of placements) {
    const system = p.app.parent!;
    deployedAnywhere.add(system);
    deployedIn.set(p.deployment.environment, (deployedIn.get(p.deployment.environment) ?? new Set()).add(system));
  }
  const out = new Map<string, AddressEntry>();
  for (const p of placements) {
    const env = p.deployment.environment;
    for (const { grant, api, owner } of calls(p.app)) {
      const provider = prov.get(api);
      if (provider === undefined) continue;
      const system = provider.parent!;
      const presented = grantCredential(grant, owner);
      const credential = presented === undefined ? undefined : nodeAddress(presented);
      if (deployedIn.get(env)?.has(system) === true) {
        // The provider runs in this environment: the nearest-copy rule picks the copy the
        // call reaches. An eventing or batch API is not resolved: an event is consumed from
        // the stream that carries it, not called at an address.
        if (api.subType !== API_SUBTYPE_OPERATIONAL) continue;
        const copies = placements
          .filter((q) => q.app === provider && q.deployment.environment === env)
          .flatMap((q) => servedRegions(q).map((region) => ({ q, region })));
        if (copies.length === 0) continue;
        for (const from of p.regions) {
          const [rule, chosen] = nearestCopy(copies, from);
          const entry: ResolvedAddressEntry = {
            environment: env.resolutionKey(),
            app: nodeAddress(p.app),
            api: api.resolutionKey(),
            kind: ADDRESS_RESOLVED,
            from: nodeAddress(from),
            rule,
            reaches: chosen.map((c) => `${c.q.deployment.node.name}@${nodeAddress(c.region)}`),
            ...(typeof credential === "string" ? { credential } : {}),
          };
          out.set(`${entry.environment}|${entry.app}|${entry.from}|${entry.api}`, entry);
        }
        continue;
      }
      const entry: HandedAddressEntry = {
        environment: env.resolutionKey(),
        app: nodeAddress(p.app),
        api: api.resolutionKey(),
        kind: deployedAnywhere.has(system) ? ADDRESS_BORROWED : ADDRESS_ADOPTED,
        ...(typeof credential === "string" ? { credential } : {}),
      };
      out.set(`${entry.environment}|${entry.app}|${entry.api}`, entry);
    }
  }
  return [...out.entries()].sort(([a], [b]) => compareKeys(a, b)).map(([, v]) => v);
}

/** The residency rules as one model rule, registered by the delivery provider beside placement. */
export const residencyRule: ModelRule = {
  id: "residency",
  description:
    "Rules P7, P8 and P10 of ADR-0070 and round 3's flat jurisdictions: confined data stays in one jurisdiction and is reached only from inside it, jurisdictions share no country, and advice on single-writer active-active, unused provisions, single-region modes and adopted keys with no credential named.",
  check: residencyFindings,
};
