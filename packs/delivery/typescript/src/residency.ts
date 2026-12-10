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
//
// Two derived lists ride with them, printed and never judged:
//
//   addressList    every API call that leaves what the model deploys in an environment:
//                  the provider's system is not deployed there. Each entry needs an
//                  address in that environment's settings.
//   providerCopies the nearest-copy rule of round 2 call 6, on trial: which deployed copy of
//                  a provider each consumer reaches (same region, else same jurisdiction,
//                  else the only one; when several remain, each).

import {
  APP_ATTR_PROVIDES,
  APP_ATTR_RUNS_AS,
  APP_SUBTYPE_JOB,
  GRANT_ATTR_API,
  GRANT_ATTR_CREDENTIAL,
  GRANT_SUBTYPE_API,
  RESIDENCY_CONFINED,
  RESOURCE_ATTR_RESIDENCY,
  TYPE_API,
  TYPE_APP,
  TYPE_GRANT,
  TYPE_ROLE,
  type MetaData,
  type MetaRoot,
  type ModelRule,
  type ModelRuleFinding,
} from "@metaobjectsdev/metadata";
import { refList, resolveSystemRef } from "@metaobjectsdev/pack-systems";
import {
  ADDRESS_ADOPTED,
  ADDRESS_BORROWED,
  DEPLOYMENT_ATTR_MODE,
  ERR_JURISDICTIONS_SHARE_COUNTRY,
  ERR_RESIDENCY_REACHED_FROM_OUTSIDE,
  ERR_RESIDENCY_SPLIT,
  LOCATION_ATTR_COUNTRIES,
  LOCATION_SUBTYPE_JURISDICTION,
  MODE_ACTIVE_ACTIVE,
  PROVISION_ATTR_REPLICATION,
  PROVISION_ATTR_WITNESS,
  REPLICATION_STANDBY,
  TYPE_LOCATION,
  WARN_ACTIVE_ACTIVE_SINGLE_WRITER,
  WARN_DEPLOYMENT_MODE_WITHOUT_REGIONS,
  WARN_PROVISION_UNUSED,
  type AddressKind,
} from "./constants.js";
import {
  Estate,
  boundUses,
  nodeAddress,
  regionNames,
  regionOf,
  stringAttr,
  where,
  type Placement,
  type Provision,
} from "./placement.js";

/** One entry of the address list: an API an app calls in an environment whose provider the model does not deploy there. */
export interface AddressEntry {
  /** The environment, by its resolution key. */
  readonly environment: string;
  /** The calling app, as `pkg::System.app`. */
  readonly app: string;
  /** The API it calls, by its resolution key. */
  readonly api: string;
  /** adopted: the model deploys the provider in no environment, so its address (and key) are handed in. borrowed: the model deploys it, in another environment, which this one points at. */
  readonly kind: AddressKind;
  /** The grant's @credential: the name of the key to call it with, when one is given. */
  readonly credential?: string;
}

/** One consumer site's view of a provider deployed in its environment, under the nearest-copy rule on trial. */
export interface ProviderCopies {
  readonly environment: string;
  /** The consuming app, as `pkg::System.app`. */
  readonly app: string;
  /** The region it calls from. */
  readonly from: string;
  readonly api: string;
  /** How the copies were chosen: sameRegion, sameJurisdiction, only (one copy, elsewhere) or several (each is given). */
  readonly rule: "sameRegion" | "sameJurisdiction" | "only" | "several";
  /** The copies reached, each `deployment@region`. */
  readonly reaches: readonly string[];
}

/** The jurisdiction a region or zone lies in. */
function jurisdictionOf(location: MetaData): MetaData | undefined {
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
 * P8, P10 and the unused provisions: what each binding of a placement to a single written
 * provision says. Ambiguous bindings (P6) are skipped for P8 and P10, and count as used.
 */
function* checkBindings(estate: Estate, placements: readonly Placement[]): Iterable<ModelRuleFinding> {
  const used = new Set<Provision>();
  const reported = new Set<string>();
  for (const { placement: pl, use, provisions } of boundUses(estate, placements)) {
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

/** Every residency finding over `root`, in rule order: J, P7, then P8, P10 and the unused provisions by binding, then single-region modes. */
export function residencyFindings(root: MetaRoot): ModelRuleFinding[] {
  const estate = new Estate(root);
  const placements = estate.placements();
  return [
    ...checkJurisdictions(root),
    ...checkSplits(estate),
    ...checkBindings(estate, placements),
    ...checkSingleRegionModes(estate),
  ];
}

/** The provider app of each API, among every app of the model (the first, when two claim one). */
export function providers(root: MetaRoot): Map<MetaData, MetaData> {
  const out = new Map<MetaData, MetaData>();
  // ADR-0039: resolving, the systems' effective apps.
  for (const top of root.children()) {
    for (const app of top.children().filter((c) => c.type === TYPE_APP)) {
      for (const raw of refList(app, APP_ATTR_PROVIDES)) {
        const api = resolveSystemRef(app, raw, APP_ATTR_PROVIDES, [TYPE_API]);
        if (api?.type === TYPE_API && !out.has(api)) out.set(api, app);
      }
    }
  }
  return out;
}

/** The grant.api nodes of an app's @runsAs role, each with the API it names. */
export function calls(app: MetaData): { grant: MetaData; api: MetaData }[] {
  const roleRef = refList(app, APP_ATTR_RUNS_AS)[0];
  const role = roleRef === undefined ? undefined : resolveSystemRef(app, roleRef, APP_ATTR_RUNS_AS, [TYPE_ROLE]);
  if (role?.type !== TYPE_ROLE) return [];
  const out: { grant: MetaData; api: MetaData }[] = [];
  // ADR-0039: resolving, the grants the role effectively holds.
  for (const grant of role.children()) {
    if (grant.type !== TYPE_GRANT || grant.subType !== GRANT_SUBTYPE_API) continue;
    const raw = refList(grant, GRANT_ATTR_API)[0];
    const api = raw === undefined ? undefined : resolveSystemRef(grant, raw, GRANT_ATTR_API, [TYPE_API]);
    if (api?.type === TYPE_API) out.push({ grant, api });
  }
  return out;
}

function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The address list (round 2 section 1.6): every API an app calls in an environment where the
 * model does not deploy the API's provider system. Each entry needs an address, and usually a
 * key, in that environment's settings. An API no app provides is not listed (H2's
 * `ERR_API_NO_PROVIDER` is about that). Once per (environment, app, API), sorted.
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
    for (const { grant, api } of calls(p.app)) {
      const provider = prov.get(api);
      if (provider === undefined) continue;
      const system = provider.parent!;
      if (deployedIn.get(env)?.has(system) === true) continue;
      const credential = grant.attr(GRANT_ATTR_CREDENTIAL);
      const entry: AddressEntry = {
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

/**
 * The nearest-copy rule of round 2 call 6, on trial and not enforced: for each consumer
 * placement, region and API whose provider runs in the same environment, the provider's
 * copies (its placements' regions) it reaches. The copy in the same region, else those in
 * the same jurisdiction, else every copy: one is "only", more than one is "several" and the
 * consumer is given an address for each. Sorted.
 */
export function providerCopies(root: MetaRoot): ProviderCopies[] {
  const estate = new Estate(root);
  const placements = estate.placements();
  const prov = providers(root);
  const out = new Map<string, ProviderCopies>();
  for (const p of placements) {
    const env = p.deployment.environment;
    for (const { api } of calls(p.app)) {
      const provider = prov.get(api);
      if (provider === undefined) continue;
      const copies = placements
        .filter((q) => q.app === provider && q.deployment.environment === env)
        .flatMap((q) => q.regions.map((region) => ({ q, region })));
      if (copies.length === 0) continue;
      for (const from of p.regions) {
        const same = copies.filter((c) => c.region === from);
        const juris = copies.filter((c) => jurisdictionOf(c.region) === jurisdictionOf(from));
        const [rule, chosen] =
          same.length > 0
            ? (["sameRegion", same] as const)
            : juris.length > 0
              ? (["sameJurisdiction", juris] as const)
              : copies.length === 1
                ? (["only", copies] as const)
                : (["several", copies] as const);
        const entry: ProviderCopies = {
          environment: env.resolutionKey(),
          app: nodeAddress(p.app),
          from: nodeAddress(from),
          api: api.resolutionKey(),
          rule,
          reaches: chosen.map((c) => `${c.q.deployment.node.name}@${nodeAddress(c.region)}`),
        };
        out.set(`${entry.environment}|${entry.app}|${entry.from}|${entry.api}`, entry);
      }
    }
  }
  return [...out.entries()].sort(([a], [b]) => compareKeys(a, b)).map(([, v]) => v);
}

/** The residency rules as one model rule, registered by the delivery provider beside placement. */
export const residencyRule: ModelRule = {
  id: "residency",
  description:
    "Rules P7, P8 and P10 of ADR-0070 and round 3's flat jurisdictions: confined data stays in one jurisdiction and is reached only from inside it, jurisdictions share no country, and advice on single-writer active-active, unused provisions and single-region modes.",
  check: residencyFindings,
};
