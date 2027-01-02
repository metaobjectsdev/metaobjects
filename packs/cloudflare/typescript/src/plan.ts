// What runs on Cloudflare, read from the one deploy model (ADR-0070): the delivery pack's
// placement and names contract, and the project's settings. The files are written from this plan.
//
// An app placed on a target whose platform's emitter is `wrangler` is a Worker, or a Pages project
// when it is an app.client with no process (the `product` setting says otherwise). A job whose
// Worker `name` is a service's in the same environment is that Worker's Cron Trigger. A resource the
// app uses through its role's grants, and that the settings keep in a Cloudflare product
// (`cloudflare-d1`, `-kv`, `-r2`, `-queues`), is a binding; any other product is kept elsewhere,
// and the app's variables for it are set by hand.
//
// What wrangler's file cannot hold is a fact for unexpressed.md; what Cloudflare would refuse is a
// problem, and every problem is reported at once.

import {
  APP_ATTR_ON_EVENTS,
  APP_ATTR_ON_FILES,
  APP_ATTR_ON_MESSAGES,
  APP_ATTR_PUBLIC,
  APP_ATTR_SCHEDULE,
  APP_ATTR_TIME_ZONE,
  APP_SUBTYPE_CLIENT,
  APP_SUBTYPE_JOB,
  APP_SUBTYPE_SERVICE,
  GRANT_ATTR_ACCESS,
  GRANT_ATTR_API,
  GRANT_SUBTYPE_API,
  GRANT_SUBTYPE_QUEUE,
  RESOURCE_SUBTYPE_KEY_VALUE,
  RESOURCE_SUBTYPE_OBJECT_STORE,
  RESOURCE_SUBTYPE_QUEUE,
  RESOURCE_SUBTYPE_RDB,
  RESOURCE_SUBTYPE_VOLUME,
  TYPE_API,
  TYPE_GRANT,
  TYPE_RESOURCE,
  TYPE_ROLE,
  toKebabCase,
  toSnakeCase,
  type MetaData,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import {
  BUILD_SUBTYPE_STATIC,
  GRANT_ACCESS_CONSUME,
  appGrants,
  appVariables,
  envRef,
  estateTargets,
  grantResource,
  isExistingResource,
  namesContract,
  nodeAddress,
  placesProblem,
  providers,
  publicHosts,
  publicPaths,
  readBuild,
  readCron,
  readProcesses,
  readableKey,
  refList,
  resolveIn,
  secretPlace,
  stringAttr,
  usesOf,
  type Build,
  type EstateTargets,
  type KeySource,
  type SecretPlace,
  type NameResource,
  type NameVariable,
  SETTING_REQUIRE_IMAGE_DIGEST,
  SETTING_REQUIRE_RELEASE_TAG,
  heldKeys,
  loadsKeys,
  READER_KEYS_AXI,
  SETTING_LOAD_KEYS,
  type LoadKey,
} from "@metaobjectsdev/pack-delivery";
import {
  SETTING_CONSUMER_GROUP,
  SETTING_PROVISION,
  SETTING_RESOURCE_NAME,
  resolveAdoptedStore,
  resolveApp,
  resolveCredentialStore,
  resolveDefaultStore,
  resolveGeneratedStore,
  resolveResource,
  resolveTarget,
  type Resolved,
  type ResolvedStore,
  type Settings,
} from "@metaobjectsdev/sdk";
import {
  APP_PRODUCTS,
  CLOUDFLARE_EMITTER,
  ERR_CLOUDFLARE_NAME_CLASH,
  ERR_CLOUDFLARE_SCHEDULE,
  ERR_CLOUDFLARE_SETTING,
  ERR_CLOUDFLARE_TRIGGER,
  ERR_CLOUDFLARE_VOLUME,
  NOT_FOUND_VALUES,
  PAGES_ENV_PREVIEW,
  PAGES_ENV_PRODUCTION,
  PRODUCT_D1,
  PRODUCT_KV,
  PRODUCT_PAGES,
  PRODUCT_QUEUES,
  PRODUCT_R2,
  PRODUCT_WORKERS,
  SETTING_ASSETS_BINDING,
  SETTING_BRANCH,
  SETTING_BUCKET,
  SETTING_COMPATIBILITY_DATE,
  SETTING_COMPATIBILITY_FLAGS,
  SETTING_DATABASE_ID,
  SETTING_DATABASE_NAME,
  SETTING_MAIN,
  SETTING_MIGRATIONS_DIR,
  SETTING_NAME,
  SETTING_NAMESPACE_ID,
  SETTING_NOT_FOUND,
  SETTING_PRODUCT,
  SETTING_QUEUE,
  SETTING_RESOURCE_PRODUCT,
  SETTING_WORKERS_DEV,
  SETTING_WORKER_FIRST,
  TARGET_ACCOUNT_ID,
  TARGET_TOKEN,
  TARGET_TOKEN_STORE,
  type AppProduct,
  type PagesEnvironment,
} from "./constants.js";

export interface CloudflareProblem {
  readonly code: typeof ERR_CLOUDFLARE_SETTING | typeof ERR_CLOUDFLARE_SCHEDULE | typeof ERR_CLOUDFLARE_NAME_CLASH | typeof ERR_CLOUDFLARE_TRIGGER | typeof ERR_CLOUDFLARE_VOLUME;
  readonly message: string;
}

/** What the model and settings ask that Cloudflare would refuse. Every problem is listed. */
export class CloudflareError extends Error {
  readonly code: CloudflareProblem["code"];
  constructor(readonly problems: readonly CloudflareProblem[]) {
    super(`Cloudflare cannot run what the model and settings ask:\n${problems.map((p) => `  - ${p.code}: ${p.message}`).join("\n")}`);
    this.name = "CloudflareError";
    this.code = problems[0]!.code;
  }
}

export interface Variable {
  readonly name: string;
  /** What gives it, for the comment beside it. */
  readonly from: string;
  readonly value?: string;
  /** A secret's key-store name; the value is never in a file. */
  readonly key?: string;
  /** Where sync-secrets.sh reads the value it copies, when it can. */
  readonly copy?: SecretPlace;
  /** The app says it runs without it, and its settings ask for the check at deploy: nothing stops when it is not set. */
  readonly optional?: true;
}

interface BindingBase {
  readonly binding: string;
  /** The model node it comes from, for the comment beside it. */
  readonly from: string;
  /** The resource's address, as the names contract's variables name it. */
  readonly of: string;
}

export type Binding = BindingBase &
  (
  | { readonly kind: "d1"; readonly databaseName: string; readonly databaseId?: string; readonly migrationsDir?: string }
  | { readonly kind: "kv"; readonly namespaceId?: string }
  | { readonly kind: "r2"; readonly bucket: string }
  | { readonly kind: "queue"; readonly queue: string; readonly consumes: boolean; readonly publishes: boolean }
  );

/** What control.sh pause can hold of an environment, and what the model marks @pausable that it cannot. */
export interface Pause {
  /** The queues whose delivery is paused. */
  readonly queues: string[];
  /** One sentence each. */
  readonly notHeld: string[];
}

export interface Cron {
  readonly schedule: string;
  readonly from: string;
}

/** Every key the scripts read for one environment: the deploy token, and each secret they copy. */
export const placesRead = (e: SiteEnvironment): SecretPlace[] => [e.token, ...e.secrets.flatMap((v) => (v.copy === undefined ? [] : [v.copy]))];

/** One environment of a Worker or a Pages project. */
export interface SiteEnvironment {
  readonly node: MetaData;
  /** Wrangler's name for it: the model's, in kebab case. */
  readonly name: string;
  readonly target: string;
  readonly accountId: string;
  /** The deploy token's key and where the runner reads it. */
  readonly token: SecretPlace;
  /** The Worker's or the Pages project's name on Cloudflare. */
  readonly cfName: string;
  readonly apps: readonly MetaData[];
  readonly main?: string;
  readonly compatibilityDate?: string;
  readonly compatibilityFlags: readonly string[];
  readonly workersDev?: boolean;
  readonly assets?: { readonly directory: string; readonly binding?: string; readonly notFound?: string; readonly workerFirst?: true | readonly string[] };
  readonly build?: Build;
  readonly hosts: readonly string[];
  /** The path a domain is checked on. */
  readonly healthPath: string;
  readonly crons: Cron[];
  readonly bindings: Binding[];
  readonly pause: Pause;
  /** Plain values: a Worker's `vars`, a Pages build's environment. */
  readonly vars: Variable[];
  readonly secrets: Variable[];
  /** The secrets deploy.sh stops without: a Worker has no start command that could check them. Empty: the settings do not ask for it. */
  readonly required: Pick<LoadKey, "name" | "what">[];
  /** Pages only. */
  readonly branch?: string;
  readonly pagesEnvironment?: PagesEnvironment;
  readonly facts: string[];
}

export interface Site {
  readonly platform: string;
  readonly product: AppProduct;
  /** The app the site is named after: the Worker's service, or the app alone. */
  readonly app: MetaData;
  /** Its directory under `deploy/<platform>/` and its skill's name: `<system>-<app>` in kebab case. */
  readonly slug: string;
  /** The environment deployed with no `--env`: the production one, else the first. */
  top?: SiteEnvironment;
  readonly environments: SiteEnvironment[];
  /** What concerns every environment. */
  readonly facts: string[];
}

const OUTPUT_ADDRESS = "address";
/** A name a shell can read from its environment, which is where a script reads a key. */
const SHELL_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Cloudflare's Cron Triggers number Sunday 1 to Saturday 7; the names say the same thing everywhere. */
const CRON_WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"] as const;
const UTC_TIME_ZONE = "UTC";
/** A Worker's or a Pages project's name: what Cloudflare accepts. */
const CF_NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const kebab = (s: string): string => toKebabCase(s);
const upper = (s: string): string => toSnakeCase(s).toUpperCase();
export const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** Words separated by spaces or commas. */
const words = (s: string): string[] => s.split(/[\s,]+/).filter((w) => w !== "");

/** The name of a site's deploy skill, and its directory under `.claude/skills/`. */
export const skillName = (s: Site): string => `${kebab(s.platform)}-${s.slug}`.replace(/[^a-z0-9-]+/g, "-");

/** A node's name without its package: `Quiz.site` for `acme::quiz::Quiz.site`. */
export function local(node: MetaData): string {
  const names: string[] = [];
  for (let n: MetaData | undefined = node; n?.parent !== undefined; n = n.parent) names.unshift(n.name);
  return names.join(".");
}

/** Whether an app has a process the model marks @pausable. */
const marked = (app: MetaData): boolean => readProcesses(app).some((x) => x.pausable === true);

/** The queue grants on the app's own system that the app effectively holds (own role or same-system token). Cross-system held tokens are excluded. */
const queueGrants = (app: MetaData): MetaData[] =>
  appGrants(app)
    .filter(({ grant }) => grant.subType === GRANT_SUBTYPE_QUEUE)
    .map(({ grant }) => grant)
    .filter((g) => {
      const r = grantResource(g);
      return r !== undefined && r.parent === app.parent;
    });

/** The queues an app.job triggers on (`@onMessages`), resolved. */
const onMessagesOf = (app: MetaData): MetaData[] =>
  refList(app, APP_ATTR_ON_MESSAGES)
    .map((raw) => resolveIn(app, APP_ATTR_ON_MESSAGES, raw, [TYPE_RESOURCE]))
    .filter((r): r is MetaData => r?.type === TYPE_RESOURCE);

/** The object stores an app.job triggers on (`@onFiles`), resolved. */
const onFilesOf = (app: MetaData): MetaData[] =>
  refList(app, APP_ATTR_ON_FILES)
    .map((raw) => resolveIn(app, APP_ATTR_ON_FILES, raw, [TYPE_RESOURCE]))
    .filter((r): r is MetaData => r?.type === TYPE_RESOURCE);

/** The events an app.job triggers on (`@onEvents`), as written. */
const onEventsOf = (app: MetaData): string[] => refList(app, APP_ATTR_ON_EVENTS);

const what = (node: MetaData): string => `${node.type}.${node.subType} ${local(node)}`;

type Values = ReadonlyMap<string, Resolved>;

/** One app in one environment, before apps that share a Worker are put together. */
interface Placed {
  readonly app: MetaData;
  readonly env: MetaData;
  readonly target: string;
  readonly platform: string;
  readonly product: AppProduct;
  readonly cfName: string;
  readonly values: Values;
}

class Planner {
  readonly problems: CloudflareProblem[] = [];
  private readonly estate: EstateTargets;
  private readonly contract: ReadonlyMap<string, readonly NameVariable[]>;
  private readonly resources: ReadonlyMap<string, NameResource>;
  private readonly providerOf: ReadonlyMap<string, MetaData>;

  constructor(
    private readonly root: MetaRoot,
    private readonly settings: Settings,
  ) {
    this.estate = estateTargets(root, settings);
    const names = namesContract(root);
    this.contract = new Map(names.systems.flatMap((s) => s.apps.map((a) => [a.app, a.variables] as const)));
    this.resources = new Map(names.systems.flatMap((s) => s.resources.map((r) => [r.resource, r] as const)));
    this.providerOf = new Map([...providers(root)].map(([api, app]) => [api.resolutionKey(), app] as const));
  }

  plan(): Site[] {
    const on = this.targets();
    const placed: Placed[] = [];
    for (const a of this.estate.apps) {
      const platform = on.get(a.target);
      if (platform === undefined || placed.some((p) => p.app === a.app && p.env === a.environment)) continue;
      const other = this.estate.apps.find((x) => x.app === a.app && x.environment === a.environment && x.target !== a.target && on.has(x.target));
      if (other !== undefined) {
        this.clash(`${what(a.app)} is placed on targets ${[a.target, other.target].sort().join(" and ")} in ${a.environment.name}: Cloudflare runs one copy of a Worker or a Pages project everywhere, so place it on one target per environment`);
        continue;
      }
      const p = this.placed(a.app, a.environment, a.target, platform);
      if (p !== undefined) placed.push(p);
    }
    return this.sites(placed);
  }

  private problem(code: CloudflareProblem["code"], message: string): void {
    if (!this.problems.some((p) => p.code === code && p.message === message)) this.problems.push({ code, message });
  }

  private clash(message: string): void {
    this.problem(ERR_CLOUDFLARE_NAME_CLASH, message);
  }

  /** Each target of a platform whose emitter is this pack's, by its platform. */
  private targets(): Map<string, string> {
    const out = new Map<string, string>();
    for (const target of Object.keys(this.settings.data.targets ?? {}).sort()) {
      const { platform, platformSettings } = resolveTarget(this.settings, target);
      if (platformSettings.emitter === CLOUDFLARE_EMITTER) out.set(target, platform);
    }
    return out;
  }

  /** A setting whose value this pack cannot use, or undefined when it can or there is none. */
  private checked<T>(values: Values, key: string, wants: string, read: (v: unknown) => T | undefined): T | undefined {
    const v = values.get(key);
    if (v === undefined) return undefined;
    const out = read(v.value);
    if (out === undefined) this.problem(ERR_CLOUDFLARE_SETTING, `${(v.path ?? [key]).join(".")} is ${JSON.stringify(v.value)}: give ${wants}`);
    return out;
  }

  private placed(app: MetaData, env: MetaData, target: string, platform: string): Placed | undefined {
    const ref = envRef(env);
    const values = resolveApp(this.settings, { app: nodeAddress(app), ...(ref !== undefined ? { environment: ref } : {}) });
    const pagesByDefault = app.subType === APP_SUBTYPE_CLIENT && readProcesses(app).length === 0;
    const chosen = this.checked(values, SETTING_PRODUCT, `"${PRODUCT_WORKERS}" or "${PRODUCT_PAGES}"`, (v) => APP_PRODUCTS.find((p) => p === v));
    const product = chosen ?? (pagesByDefault ? PRODUCT_PAGES : PRODUCT_WORKERS);
    const top = ref?.purpose === "production";
    const fallback = `${kebab(app.parent!.name)}-${kebab(app.name)}${top ? "" : `-${kebab(env.name)}`}`;
    const cfName = this.checked(values, SETTING_NAME, "1 to 63 lower-case letters, digits and -, not starting or ending with -", (v) => (typeof v === "string" && CF_NAME.test(v) ? v : undefined)) ?? fallback;
    if (!CF_NAME.test(cfName)) {
      this.problem(ERR_CLOUDFLARE_SETTING, `${what(app)} in ${env.name} would be named "${cfName}", which Cloudflare refuses: set environments.${env.name}.apps.${nodeAddress(app)}.${SETTING_NAME}`);
      return undefined;
    }
    return { app, env, target, platform, product, cfName, values };
  }

  /** Apps of one environment that share a Worker's name are that Worker; each site is the apps named after one app across the environments. */
  private sites(placed: readonly Placed[]): Site[] {
    const sites = new Map<string, Site>();
    const deployed = new Map<string, Placed>();
    const byEnv = new Map<MetaData, Placed[]>();
    for (const p of placed) byEnv.set(p.env, [...(byEnv.get(p.env) ?? []), p]);
    for (const [env, all] of [...byEnv].sort(([a], [b]) => cmp(a.name, b.name))) {
      const groups = new Map<string, Placed[]>();
      for (const p of all) {
        const key = `${p.product} ${p.target} ${p.cfName}`;
        groups.set(key, [...(groups.get(key) ?? []), p]);
      }
      for (const group of groups.values()) {
        const members = [...group].sort((a, b) => cmp(nodeAddress(a.app), nodeAddress(b.app)));
        const head = this.head(members, env);
        if (head === undefined) continue;
        const slug = `${kebab(head.app.parent!.name)}-${kebab(head.app.name)}`;
        const key = `${head.platform} ${slug}`;
        let site = sites.get(key);
        if (site === undefined) {
          site = { platform: head.platform, product: head.product, app: head.app, slug, environments: [], facts: [] };
          sites.set(key, site);
        } else if (site.app !== head.app || site.product !== head.product) {
          this.clash(`${what(site.app)} and ${what(head.app)} would both be written to deploy/${head.platform}/${slug}`);
          continue;
        }
        for (const m of members) this.volumes(m);
        const e = head.product === PRODUCT_PAGES ? this.pages(head) : this.worker(head, members);
        if (e === undefined) continue;
        const project = `${head.product} ${e.accountId} ${e.cfName}`;
        const other = deployed.get(project);
        if (other !== undefined && other.app !== head.app) {
          this.clash(
            `${what(other.app)} in ${other.env.name} and ${what(head.app)} in ${env.name} would both be ${head.product === PRODUCT_PAGES ? "Pages project" : "Worker"} "${e.cfName}" on account ${e.accountId}: give one of them a ${SETTING_NAME} of its own, or a target on another account`,
          );
          continue;
        }
        deployed.set(project, head);
        site.environments.push(e);
      }
    }
    const skills = new Map<string, Site>();
    const out = [...sites.values()].filter((s) => s.environments.length > 0);
    for (const s of out) {
      const skill = skillName(s);
      const other = skills.get(skill);
      if (other !== undefined) this.clash(`${what(other.app)} (platform ${other.platform}) and ${what(s.app)} (platform ${s.platform}) would both be written to .claude/skills/${skill}/SKILL.md`);
      else skills.set(skill, s);
      s.environments.sort((a, b) => cmp(a.name, b.name));
      s.top = s.environments.find((e) => envRef(e.node)?.purpose === "production") ?? s.environments[0]!;
      this.distinct(s);
      const unread = placesProblem(s.environments.map((e) => ({ name: e.node.name, places: placesRead(e) })));
      if (unread !== undefined) this.problem(ERR_CLOUDFLARE_SETTING, `${what(s.app)}: ${unread}`);
    }
    return out.sort((a, b) => cmp(a.platform, b.platform) || cmp(a.slug, b.slug));
  }

  /** Two environments of one site that would be one Worker, or one Pages environment holding different secrets. */
  private distinct(s: Site): void {
    const seen = new Map<string, SiteEnvironment>();
    for (const e of s.environments) {
      const key = s.product === PRODUCT_PAGES ? `${e.accountId} ${e.cfName} ${e.pagesEnvironment}` : `${e.accountId} ${e.cfName}`;
      const other = seen.get(key);
      if (other === undefined) {
        seen.set(key, e);
        continue;
      }
      if (s.product === PRODUCT_WORKERS) this.clash(`environments ${other.node.name} and ${e.node.name} of ${what(s.app)} would both deploy Worker "${e.cfName}": set ${SETTING_NAME} in one of them`);
      else if (other.secrets.length > 0 || e.secrets.length > 0) {
        this.clash(`environments ${other.node.name} and ${e.node.name} of ${what(s.app)} both deploy to the ${e.pagesEnvironment} environment of Pages project "${e.cfName}", which keeps one value per secret: give one of them a project of its own`);
      }
    }
  }

  /** The app a Worker is named after: its one service or client; a job alone is its own. */
  private head(members: readonly Placed[], env: MetaData): Placed | undefined {
    if (members[0]!.product === PRODUCT_PAGES && members.length > 1) {
      this.clash(`${members.map((m) => what(m.app)).join(" and ")} would all be Pages project "${members[0]!.cfName}" in ${env.name}: a Pages project serves one app`);
      return undefined;
    }
    const servers = members.filter((m) => m.app.subType !== APP_SUBTYPE_JOB);
    if (servers.length > 1) {
      this.clash(`${servers.map((m) => what(m.app)).join(" and ")} would all be Worker "${members[0]!.cfName}" in ${env.name}: give each a ${SETTING_NAME} of its own`);
      return undefined;
    }
    return servers[0] ?? (members.length === 1 ? members[0] : (this.clash(`${members.map((m) => what(m.app)).join(" and ")} would all be Worker "${members[0]!.cfName}" in ${env.name}, and none of them is a service it could run in`), undefined));
  }

  // ── the account and the token ────────────────────────────────────────────────────────────

  private account(target: string): { accountId: string; token: SecretPlace } | undefined {
    const { target: values } = resolveTarget(this.settings, target);
    const accountId = values[TARGET_ACCOUNT_ID];
    const key = values[TARGET_TOKEN];
    let ok = true;
    if (accountId === undefined || !/^[0-9a-f]{32}$/.test(accountId)) {
      this.problem(ERR_CLOUDFLARE_SETTING, `targets.${target}.${TARGET_ACCOUNT_ID} is ${accountId === undefined ? "not set" : `"${accountId}"`}: give the Cloudflare account's id, 32 hex digits`);
      ok = false;
    }
    if (key === undefined || !SHELL_NAME.test(key)) {
      this.problem(ERR_CLOUDFLARE_SETTING, `targets.${target}.${TARGET_TOKEN} is ${key === undefined ? "not set" : `"${key}"`}: give the key the deploy token is kept under, a name a shell can read (letters, digits and _)`);
      ok = false;
    }
    const named = values[TARGET_TOKEN_STORE];
    const stores = this.settings.data.secrets?.stores ?? {};
    const store: ResolvedStore | undefined =
      named === undefined ? resolveDefaultStore(this.settings) : Object.hasOwn(stores, named) ? { name: named, store: stores[named]!, chosenBy: ["targets", target, TARGET_TOKEN_STORE], file: undefined } : undefined;
    const where = named === undefined ? `secrets.default` : `targets.${target}.${TARGET_TOKEN_STORE}`;
    if (store === undefined) {
      this.problem(ERR_CLOUDFLARE_SETTING, named === undefined ? `targets.${target} names no ${TARGET_TOKEN_STORE}, and the settings have no secrets.default: name the store that keeps the deploy token` : `${where} is "${named}", which secrets.stores does not declare`);
      return undefined;
    }
    if (!ok) return undefined;
    const place = secretPlace(store, key!);
    if ("problem" in place) {
      this.problem(ERR_CLOUDFLARE_SETTING, place.problem);
      return undefined;
    }
    if (!readableKey(place)) {
      this.problem(ERR_CLOUDFLARE_SETTING, `targets.${target}.${TARGET_TOKEN} is "${key}", a name the generated scripts use themselves: keep the deploy token under another one`);
      return undefined;
    }
    return { accountId: accountId!, token: place };
  }

  // ── secrets ────────────────────────────────────────────────────────────────────────────────

  private store(env: MetaData, target: string, source: KeySource | undefined, credential?: string): ResolvedStore | undefined {
    if (credential !== undefined) return resolveCredentialStore(this.settings, credential, env.name);
    return source === "adopted" ? resolveAdoptedStore(this.settings, env.name) : resolveGeneratedStore(this.settings, target);
  }

  /** Where the scripts read `key`: undefined when they cannot, so that it is set by hand. */
  private readable(store: ResolvedStore | undefined, key: string): SecretPlace | undefined {
    if (store === undefined) return undefined;
    const place = secretPlace(store, key);
    if ("problem" in place) {
      this.problem(ERR_CLOUDFLARE_SETTING, place.problem);
      return undefined;
    }
    return readableKey(place) ? place : undefined;
  }

  // ── Access ─────────────────────────────────────────────────────────────────────────────────

  /** The roles holding a grant.api on an API `app` provides: who the model says reaches it. */
  private callers(app: MetaData): string[] {
    const apis = new Set([...this.providerOf].filter(([, provider]) => provider === app).map(([api]) => api));
    const out: string[] = [];
    // ADR-0039: resolving, every system's effective roles and the grants they hold.
    for (const system of this.root.children()) {
      for (const role of system.children().filter((c) => c.type === TYPE_ROLE)) {
        const held = role
          .children()
          .filter((g) => g.type === TYPE_GRANT && g.subType === GRANT_SUBTYPE_API)
          .flatMap((g) => refList(g, GRANT_ATTR_API).map((raw) => resolveIn(g, GRANT_ATTR_API, raw, [TYPE_API])))
          .filter((api): api is MetaData => api?.type === TYPE_API && apis.has(api.resolutionKey()));
        for (const api of held) out.push(`${what(role)}, through grant.api ${local(api)}`);
      }
    }
    return [...new Set(out)].sort(cmp);
  }

  /** A service the model keeps to its callers, on a host name anyone can reach: an Access application, set by hand. */
  private access(app: MetaData, hosts: readonly string[]): string {
    const callers = this.callers(app);
    const who = callers.length === 0 ? "The model names no role that calls it." : `The model names who calls it: ${callers.join("; ")}.`;
    return (
      `${what(app)} is not @public, so only the apps and roles the model names should reach it, and the settings give it ${hosts.join(", ")}, which anyone can reach. ${who} ` +
      `Protect ${hosts.length === 1 ? "it" : "each"} with a Cloudflare Access application, set by hand once: in Zero Trust, Access, Applications, add a self-hosted application for ${hosts.join(", ")}, with a policy that lets in only those callers (a service token for an app or a token, an identity rule for a user or a group). ` +
      `Then have the code check the \`Cf-Access-Jwt-Assertion\` header against the application's team domain and AUD tag, which go in its settings variables. Nothing here writes or checks the application.`
    );
  }

  /** Whatever the settings say about a volume, `provision: "existing"` included: there is nothing to mount it on. */
  private volumes(p: Placed): void {
    for (const { resource } of usesOf(p.app)) {
      if (resource.subType !== RESOURCE_SUBTYPE_VOLUME) continue;
      this.problem(
        ERR_CLOUDFLARE_VOLUME,
        `${what(p.app)} in ${p.env.name} uses ${what(resource)}, and Cloudflare gives an app no disk that lasts. Keep the files in a resource.objectStore (R2), or place the app on another target`,
      );
    }
  }

  // ── a Pages project ────────────────────────────────────────────────────────────────────────

  private common(p: Placed, used: string[]): Omit<SiteEnvironment, "main" | "compatibilityDate" | "compatibilityFlags" | "assets" | "crons" | "bindings" | "pause" | "branch" | "pagesEnvironment" | "workersDev"> | undefined {
    const account = this.account(p.target);
    if (account === undefined) return undefined;
    const build = readBuild(p.app);
    const facts: string[] = [];
    const locations = this.estate.apps.filter((a) => a.app === p.app && a.environment === p.env && a.target === p.target).flatMap((a) => a.locations);
    const hosts = publicHosts(this.settings, p.env, p.app, locations);
    if (hosts.length === 0 && p.app.attr(APP_ATTR_PUBLIC) === true) facts.push(`${what(p.app)} is public, and the settings give it no host name here: it answers on Cloudflare's own name only. Set environments.${p.env.name}.hosts.${nodeAddress(p.app)}.`);
    if (hosts.length > 0 && guarded(p.app)) facts.push(this.access(p.app, hosts));
    const routePaths = publicPaths(this.settings, p.env, p.app);
    if (routePaths.length > 0) facts.push(`${what(p.app)} has route paths (${routePaths.join(", ")}) in the settings: custom domain routes cover a whole host; add path route patterns by hand in wrangler.jsonc.`);
    used.push(SETTING_PRODUCT, SETTING_NAME);
    return {
      node: p.env,
      name: kebab(p.env.name),
      target: p.target,
      accountId: account.accountId,
      token: account.token,
      cfName: p.cfName,
      apps: [p.app],
      ...(build !== undefined ? { build } : {}),
      hosts,
      healthPath: readProcesses(p.app)[0]?.healthPath ?? "/",
      vars: [],
      secrets: [],
      required: [],
      facts,
    };
  }

  private pages(p: Placed): SiteEnvironment | undefined {
    const used: string[] = [];
    const base = this.common(p, used);
    if (base === undefined) return undefined;
    const at = `environments.${p.env.name}.apps.${nodeAddress(p.app)}`;
    const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v : undefined);
    const branch = this.checked(p.values, SETTING_BRANCH, "a branch's name", text);
    used.push(SETTING_BRANCH);
    const pagesEnvironment: PagesEnvironment = envRef(p.env)?.purpose === "production" ? PAGES_ENV_PRODUCTION : PAGES_ENV_PREVIEW;
    if (branch === undefined) {
      this.problem(ERR_CLOUDFLARE_SETTING, `${at}.${SETTING_BRANCH} is not set: a Pages deployment names its branch, the project's production branch for ${p.env.name}${pagesEnvironment === PAGES_ENV_PRODUCTION ? "" : " being any other"}, or wrangler takes the checkout's`);
    }
    if (base.build?.kind !== BUILD_SUBTYPE_STATIC || base.build.directory === undefined) {
      this.problem(ERR_CLOUDFLARE_SETTING, `${what(p.app)}: a Pages project uploads a directory of files, so the app needs a build.static with @directory`);
      return undefined;
    }
    const e: SiteEnvironment = { ...base, compatibilityFlags: [], crons: [], bindings: [], pause: { queues: [], notHeld: [] }, ...(branch !== undefined ? { branch } : {}), pagesEnvironment };
    e.facts.push(`${what(p.app)} deploys to the ${pagesEnvironment} environment of Pages project \`${p.cfName}\`${branch === undefined ? "" : `, branch \`${branch}\``}, from deploy.sh: a push to the branch deploys nothing unless the project is connected to git, which is set in Cloudflare by hand.`);
    if (base.hosts.length > 0) e.facts.push(pagesDomain(p, base.hosts, pagesEnvironment, branch));
    for (const proc of readProcesses(p.app)) e.facts.push(`${what(p.app)} declares process ${proc.name}: a Pages project serves files, so it is not run. Make it a Worker with ${at}.${SETTING_PRODUCT} "${PRODUCT_WORKERS}".`);
    if (marked(p.app)) e.pause.notHeld.push(`${what(p.app)} is not held: a Pages project serves files, and Cloudflare has no switch for that.`);
    this.variables(e, p, []);
    this.unused(e, what(p.app), p.values, used);
    this.release(e, p);
    return e;
  }

  // ── a Worker ───────────────────────────────────────────────────────────────────────────────

  private worker(head: Placed, members: readonly Placed[]): SiteEnvironment | undefined {
    const used: string[] = [];
    const base = this.common(head, used);
    if (base === undefined) return undefined;
    const at = `environments.${head.env.name}.apps.${nodeAddress(head.app)}`;
    const v = head.values;
    const text = (x: unknown): string | undefined => (typeof x === "string" && x.trim() !== "" ? x : undefined);
    const bool = (x: unknown): boolean | undefined => (typeof x === "boolean" ? x : undefined);
    const main = this.checked(v, SETTING_MAIN, "the Worker's entry module, from the repository's root", text);
    const date = this.checked(v, SETTING_COMPATIBILITY_DATE, "a date as YYYY-MM-DD", (x) => (typeof x === "string" && DATE.test(x) ? x : undefined));
    if (date === undefined && !v.has(SETTING_COMPATIBILITY_DATE)) this.problem(ERR_CLOUDFLARE_SETTING, `${at}.${SETTING_COMPATIBILITY_DATE} is not set: a Worker is deployed against a compatibility date (YYYY-MM-DD)`);
    const flags = this.checked(v, SETTING_COMPATIBILITY_FLAGS, "flags separated by spaces or commas", text);
    const workersDev = this.checked(v, SETTING_WORKERS_DEV, "true or false", bool);
    const assetsBinding = this.checked(v, SETTING_ASSETS_BINDING, "a binding's name (letters, digits and _)", (x) => (typeof x === "string" && SHELL_NAME.test(x) ? x : undefined));
    const notFound = this.checked(v, SETTING_NOT_FOUND, NOT_FOUND_VALUES.map((n) => `"${n}"`).join(", ").replace(/, ([^,]+)$/, " or $1"), (x) => NOT_FOUND_VALUES.find((n) => n === x));
    const workerFirst = this.checked(v, SETTING_WORKER_FIRST, "true, false, or route patterns separated by spaces or commas", (x) =>
      typeof x === "boolean" ? x : typeof x === "string" && words(x).length > 0 ? words(x) : undefined,
    );
    used.push(SETTING_MAIN, SETTING_COMPATIBILITY_DATE, SETTING_COMPATIBILITY_FLAGS, SETTING_WORKERS_DEV, SETTING_ASSETS_BINDING, SETTING_NOT_FOUND, SETTING_WORKER_FIRST);
    if (main === undefined && base.build?.kind !== BUILD_SUBTYPE_STATIC) {
      this.problem(ERR_CLOUDFLARE_SETTING, `${at}.${SETTING_MAIN} is not set, and ${what(head.app)} has no build.static: a Worker runs an entry module, or serves its assets alone`);
    }
    const directory = base.build?.kind === BUILD_SUBTYPE_STATIC ? base.build.directory : undefined;
    const assetKeys = [assetsBinding, notFound, workerFirst].filter((x) => x !== undefined);
    if (directory === undefined && assetKeys.length > 0) {
      this.problem(ERR_CLOUDFLARE_SETTING, `${at} sets ${SETTING_ASSETS_BINDING}, ${SETTING_NOT_FOUND} or ${SETTING_WORKER_FIRST}, and ${what(head.app)} serves no files: declare a build.static with @directory`);
    }
    const e: SiteEnvironment = {
      ...base,
      apps: members.map((m) => m.app),
      ...(main !== undefined ? { main } : {}),
      ...(date !== undefined ? { compatibilityDate: date } : {}),
      compatibilityFlags: flags === undefined ? [] : words(flags),
      ...(workersDev !== undefined ? { workersDev } : {}),
      ...(directory !== undefined
        ? {
            assets: {
              directory,
              ...(assetsBinding !== undefined ? { binding: assetsBinding } : {}),
              ...(notFound !== undefined ? { notFound } : {}),
              ...(workerFirst !== undefined && workerFirst !== false ? { workerFirst: workerFirst === true ? (true as const) : workerFirst } : {}),
            },
          }
        : {}),
      crons: [],
      bindings: [],
      pause: { queues: [], notHeld: [] },
    };
    if (e.hosts.length > 0) {
      e.facts.push(`${what(head.app)} answers at ${e.hosts.join(", ")}: each is a custom domain route, whose DNS record and certificate Cloudflare makes on deploy. The domain's zone must be on the same account.`);
    }
    if (workersDev === true && guarded(head.app)) {
      e.facts.push(
        `${what(head.app)} is not @public, and ${at}.${SETTING_WORKERS_DEV} is true: Worker \`${e.cfName}\` also answers on its workers.dev name, which an Access application for its custom domain does not cover. Turn Access on for workers.dev in the Worker's settings (Domains & Routes) by hand, or set ${SETTING_WORKERS_DEV} false.`,
      );
    }
    for (const proc of readProcesses(head.app).slice(1)) e.facts.push(`${what(head.app)} declares a second process, ${proc.name}: a Worker runs one entry module. Run this one as an app of its own.`);
    const port = readProcesses(head.app)[0]?.port;
    if (port !== undefined) e.facts.push(`${what(head.app)} listens on port ${port} in the model: a Worker answers requests through its fetch handler, and no port is written.`);
    for (const m of members) {
      for (const proc of readProcesses(m.app)) {
        if (proc.healthCommand !== undefined) {
          e.facts.push(`${what(m.app)} has a process, ${proc.name}, with @healthCommand (${proc.healthCommand.join(" ")}): Cloudflare Workers have no container process to run a health command in, so no command health check is written.`);
        }
      }
      if (m.app.subType === APP_SUBTYPE_JOB) {
        this.cron(e, m, m === head ? undefined : head);
        for (const store of onFilesOf(m.app)) {
          e.facts.push(`${what(m.app)} triggers on new files in ${what(store)} (@onFiles): wrangler.jsonc has no bucket-notification trigger block. Configure an R2 event notification by hand (\`wrangler r2 bucket notification create <bucket> --event-type object-create --queue <queue>\`) to a Cloudflare Queue that the Worker consumes.`);
        }
        for (const ev of onEventsOf(m.app)) {
          e.facts.push(`${what(m.app)} triggers on event ${ev} (@onEvents): Cloudflare Workers have no direct event-stream trigger in wrangler.jsonc; wire the event consumer by hand.`);
        }
      } else if (m !== head) continue;
      if (m !== head) this.unused(e, what(m.app), m.values, [SETTING_PRODUCT, SETTING_NAME]);
    }
    this.bind(e, members);
    this.pause(e, members);
    this.variables(e, head, members.filter((m) => m !== head));
    this.unused(e, what(head.app), v, used);
    this.release(e, head);
    this.names(e);
    return e;
  }

  /** Two things of one Worker that would be one name: a binding, the assets binding, a variable or a secret. */
  private names(e: SiteEnvironment): void {
    const owners = new Map<string, string[]>();
    const add = (name: string, owner: string): void => void owners.set(name, [...(owners.get(name) ?? []), owner]);
    for (const b of e.bindings) if (b.kind !== "queue" || b.publishes) add(b.binding, `the binding of ${b.from}`);
    if (e.assets?.binding !== undefined) add(e.assets.binding, `the assets binding (${SETTING_ASSETS_BINDING})`);
    for (const v of [...e.vars, ...e.secrets]) add(v.name, `the ${v.key === undefined ? "variable" : "secret"} from ${v.from}`);
    for (const [name, by] of [...owners].sort(([a], [b]) => cmp(a, b))) {
      if (by.length > 1) this.clash(`Worker \`${e.cfName}\` would have ${name} more than once in ${e.node.name}: ${by.join(", ")}`);
    }
  }

  private cron(e: SiteEnvironment, job: Placed, into: Placed | undefined): void {
    const schedule = stringAttr(job.app, APP_ATTR_SCHEDULE);
    if (schedule === undefined) {
      const hasTriggers = onMessagesOf(job.app).length > 0 || onEventsOf(job.app).length > 0 || onFilesOf(job.app).length > 0;
      if (!hasTriggers) {
        e.facts.push(`${what(job.app)} has no schedule: a Worker runs only on a request, a queue consumer or a Cron Trigger, so nothing starts it. Give it @schedule or @onMessages, or run it by hand.`);
      }
      return;
    }
    const zone = stringAttr(job.app, APP_ATTR_TIME_ZONE);
    if (zone !== undefined && zone !== UTC_TIME_ZONE) {
      this.problem(
        ERR_CLOUDFLARE_SCHEDULE,
        `${what(job.app)}: Cloudflare runs schedules in UTC only, and @timeZone is ${JSON.stringify(zone)}: remove @timeZone and give @schedule in UTC, or run the job on a platform that keeps a zone`,
      );
      return;
    }
    const c = readCron(schedule);
    if ("why" in c) {
      this.problem(ERR_CLOUDFLARE_SCHEDULE, `${what(job.app)}: Cloudflare cannot keep @schedule "${schedule}": ${c.why}`);
      return;
    }
    const fields = schedule.trim().split(/\s+/);
    // Cloudflare numbers the days of the week from 1, Sunday; the model's cron from 0 or 7, Sunday.
    if (/\d/.test(fields[4]!)) fields[4] = c.weekday!.map((d) => CRON_WEEKDAYS[d % 7]!).join(",");
    e.crons.push({ schedule: fields.join(" "), from: `${what(job.app)} @schedule` });
    e.facts.push(
      `${what(job.app)} runs on "${schedule}" in UTC as a Cron Trigger of Worker \`${e.cfName}\`${into === undefined ? "" : `, whose scheduled handler is ${what(into.app)}'s code`}: Cloudflare may start a run late and does not wait for the last one to end.`,
    );
  }

  /** Splits what the model marks @pausable into the queues whose delivery Cloudflare can pause and the rest. */
  private pause(e: SiteEnvironment, members: readonly Placed[]): void {
    const reading = new Set<Placed>();
    for (const b of e.bindings) {
      if (b.kind !== "queue" || !b.consumes) continue;
      const readers = members.filter((m) => m.app.subType === APP_SUBTYPE_JOB && onMessagesOf(m.app).some((q) => nodeAddress(q) === b.of));
      const free = readers.filter((m) => !marked(m.app));
      if (free.length === readers.length) continue;
      for (const m of readers) reading.add(m);
      if (free.length === 0) e.pause.queues.push(b.queue);
      else e.pause.notHeld.push(`queue ${b.queue} is not held: ${free.map((m) => what(m.app)).join(" and ")} reads it too and is not marked.`);
    }
    for (const { app } of members.filter((m) => marked(m.app))) {
      if (app.subType === APP_SUBTYPE_JOB && stringAttr(app, APP_ATTR_SCHEDULE) !== undefined) {
        e.pause.notHeld.push(`${what(app)} is not held: Cloudflare cannot switch a Cron Trigger off without a deploy that removes it.`);
      } else if (![...reading].some((m) => m.app === app)) {
        e.pause.notHeld.push(`${what(app)} is not held: it reads no queue here, and a queue's delivery is all that Cloudflare can pause.`);
      }
    }
    if (e.pause.queues.length > 0) {
      e.facts.push(
        `${e.pause.queues.map((q) => `Queue \`${q}\``).join(", ")} is read only by what is @pausable: \`control.sh pause\` pauses its delivery, and \`resume\` starts it again. Messages wait in it no longer than its retention time, and wrangler has no command that shows a pause: the dashboard does.`,
      );
    }
    for (const line of e.pause.notHeld) e.facts.push(`\`control.sh pause\`: ${line}`);
  }

  /** The resources the Worker's apps use through their roles' grants, bound where the settings keep them in a Cloudflare product. */
  private bind(e: SiteEnvironment, members: readonly Placed[]): void {
    const seen = new Set<MetaData>();
    for (const m of members) {
      for (const { resource } of usesOf(m.app)) {
        if (resource.subType === RESOURCE_SUBTYPE_VOLUME) continue; // refused in volumes()
        if (seen.has(resource)) continue;
        seen.add(resource);
        const kept = this.estate.resources.find((k) => k.resource === resource && k.environment === e.node && k.target === e.target);
        const ref = envRef(e.node);
        const values = resolveResource(this.settings, {
          kind: resource.subType,
          target: e.target,
          resource: nodeAddress(resource),
          ...(ref !== undefined ? { environment: ref } : {}),
          ...(kept?.provision !== undefined ? { provision: kept.provision.node.name } : {}),
        }).values;
        const product = values.get(SETTING_RESOURCE_PRODUCT)?.value;
        const r = what(resource);
        const names = this.resources.get(nodeAddress(resource));
        const binding = upper(resource.name);
        const text = (key: string, wants: string): string | undefined => this.checked(values, key, wants, (x) => (typeof x === "string" && x.trim() !== "" ? x : undefined));
        const of = nodeAddress(resource);
        const from = `${r}${kept?.provision === undefined ? "" : `, provision ${kept.provision.node.name}`}`;
        const kind = resource.subType;
        const existing = isExistingResource(values);
        const physicalName = text(SETTING_RESOURCE_NAME, "the resource's physical name");
        let used: string[] = [SETTING_RESOURCE_PRODUCT, SETTING_RESOURCE_NAME, SETTING_PROVISION];
        if (kind === RESOURCE_SUBTYPE_RDB && product === PRODUCT_D1) {
          const databaseId = text(SETTING_DATABASE_ID, "the D1 database's id");
          const migrationsDir = text(SETTING_MIGRATIONS_DIR, "the directory of its migrations, from the repository's root");
          e.bindings.push({ kind: "d1", binding, from, of, databaseName: physicalName ?? text(SETTING_DATABASE_NAME, "the D1 database's name") ?? names?.database ?? kebab(resource.name), ...(databaseId !== undefined ? { databaseId } : {}), ...(migrationsDir !== undefined ? { migrationsDir } : {}) });
          if (existing) {
            if (databaseId === undefined) this.problem(ERR_CLOUDFLARE_SETTING, `${r} in ${e.node.name} is marked provision: "existing": give ${SETTING_DATABASE_ID} so wrangler binds the existing D1 database instead of creating a new one`);
            else e.facts.push(`${r} is marked provision: "existing": bound by database_id, not created, backed up or removed.`);
          } else if (databaseId === undefined) {
            e.facts.push(`${r} has no ${SETTING_DATABASE_ID} in the settings: wrangler makes the D1 database on the first deploy and writes its id into wrangler.jsonc, a hand edit meta gen keeps. Copy it into the settings so the file says it.`);
          }
          used = [...used, SETTING_DATABASE_NAME, SETTING_DATABASE_ID, SETTING_MIGRATIONS_DIR];
        } else if (kind === RESOURCE_SUBTYPE_KEY_VALUE && product === PRODUCT_KV) {
          const namespaceId = text(SETTING_NAMESPACE_ID, "the KV namespace's id");
          e.bindings.push({ kind: "kv", binding, from, of, ...(namespaceId !== undefined ? { namespaceId } : {}) });
          if (existing) {
            if (namespaceId === undefined) this.problem(ERR_CLOUDFLARE_SETTING, `${r} in ${e.node.name} is marked provision: "existing": give ${SETTING_NAMESPACE_ID} so wrangler binds the existing KV namespace instead of creating a new one`);
            else e.facts.push(`${r} is marked provision: "existing": bound by id, not created, backed up or removed.`);
          } else if (namespaceId === undefined) {
            e.facts.push(`${r} has no ${SETTING_NAMESPACE_ID} in the settings: wrangler makes the KV namespace on the first deploy and writes its id into wrangler.jsonc, a hand edit meta gen keeps. Copy it into the settings so the file says it.`);
          }
          used = [...used, SETTING_NAMESPACE_ID];
        } else if (kind === RESOURCE_SUBTYPE_OBJECT_STORE && product === PRODUCT_R2) {
          e.bindings.push({ kind: "r2", binding, from, of, bucket: physicalName ?? text(SETTING_BUCKET, "the R2 bucket's name") ?? names?.bucket ?? kebab(resource.name) });
          if (existing) e.facts.push(`${r} is marked provision: "existing": bound by bucket_name, not created, backed up or removed.`);
          used = [...used, SETTING_BUCKET];
        } else if (kind === RESOURCE_SUBTYPE_QUEUE && product === PRODUCT_QUEUES) {
          // Queue consumers are declared by app.job @onMessages — never guessed from grant.queue consume.
          const grants = members.flatMap((x) => queueGrants(x.app)).filter((g) => grantResource(g) === resource);
          const triggered = members.filter((x) => x.app.subType === APP_SUBTYPE_JOB && onMessagesOf(x.app).includes(resource));
          const consumes = triggered.length > 0;
          for (const x of members) {
            const hasConsumeGrant = queueGrants(x.app).some(
              (g) => grantResource(g) === resource && g.attr(GRANT_ATTR_ACCESS) === GRANT_ACCESS_CONSUME,
            );
            if (!hasConsumeGrant) continue;
            if (x.app.subType !== APP_SUBTYPE_JOB) {
              this.problem(
                ERR_CLOUDFLARE_TRIGGER,
                `${what(x.app)} holds grant.queue @access: consume on ${what(resource)}, and only an app.job can declare @onMessages to bind a Cloudflare Queue consumer: a grant never starts a consumer. Move the consumer to an app.job with \`onMessages: [${resource.name}]\`.`,
              );
            } else if (!consumes) {
              this.problem(
                ERR_CLOUDFLARE_TRIGGER,
                `${what(x.app)} holds grant.queue @access: consume on ${what(resource)}, and no job on Worker \`${e.cfName}\` names it in @onMessages: a grant never starts a consumer. Add \`onMessages: [${resource.name}]\` to ${what(x.app)}.`,
              );
            }
          }
          e.bindings.push({ kind: "queue", binding, from, of, queue: physicalName ?? text(SETTING_QUEUE, "the queue's name") ?? names?.queue ?? kebab(resource.name), consumes, publishes: grants.some((g) => g.attr(GRANT_ATTR_ACCESS) !== GRANT_ACCESS_CONSUME) });
          if (existing) e.facts.push(`${r} is marked provision: "existing": bound by queue name, not created, backed up or removed.`);
          used = [...used, SETTING_QUEUE];
        } else {
          const why = existing
            ? 'the settings mark it provision: "existing" and it is not a Cloudflare binding'
            : product === undefined
              ? "the settings name no product for it (meta verify reports ERR_PRODUCT_UNSET)"
              : `the settings keep it in ${String(product)}, which a Worker has no binding for`;
          const idle = members.filter((x) => onMessagesOf(x.app).includes(resource)).map((x) => what(x.app));
          e.facts.push(`${r} is not bound to Worker \`${e.cfName}\`: ${why}. Its variables are listed below.${idle.length === 0 ? "" : ` No queue consumer starts ${idle.join(" and ")}, although @onMessages names it.`}`);
          continue;
        }
        this.unused(e, r, values, [...used, "version"]);
      }
    }
    e.bindings.sort((a, b) => cmp(a.binding, b.binding));
  }

  // ── variables ──────────────────────────────────────────────────────────────────────────────

  private variables(e: SiteEnvironment, head: Placed, others: readonly Placed[]): void {
    const pages = e.pagesEnvironment !== undefined;
    const byHand: string[] = [];
    const bound = new Map(e.bindings.map((b) => [b.of, b] as const));
    const throughBinding = new Map<string, { consumeOnly: boolean; vars: Set<string> }>();
    const taken = new Map<string, { read: Variable; app: MetaData }>();
    const provisions = new Map(
      this.estate.resources
        .filter((k) => k.environment === e.node && k.target === e.target && k.provision !== undefined)
        .map((k) => [nodeAddress(k.resource), k.provision!.node.name] as const),
    );
    for (const m of [head, ...others]) {
      const workerBuildVars: string[] = [];
      const pagesBuildSecrets: string[] = [];
      const ownResources = new Set(usesOf(m.app).map((u) => nodeAddress(u.resource)));
      const all = appVariables(this.settings, e.node, m.app, this.contract.get(nodeAddress(m.app)) ?? [], { provisions, target: e.target });
      const checked = new Map(loadsKeys(m.values) ? heldKeys(all).map((k) => [k.name, k] as const) : []);
      for (const v of all) {
        if (v.phase === "build") {
          if (!pages) {
            workerBuildVars.push(`\`${v.name}\``);
            continue;
          }
          if (v.secret === true) {
            pagesBuildSecrets.push(`\`${v.name}\``);
            continue;
          }
        }
        // Only an app that uses the resource here (`usesOf`) reads it through the Worker's binding;
        // an app in another system holding a token on that resource gets its own variables instead.
        const binding = ownResources.has(v.of) ? bound.get(v.of) : undefined;
        if (binding !== undefined) {
          const through = throughBinding.get(binding.binding) ?? { consumeOnly: binding.kind === "queue" && binding.consumes && !binding.publishes, vars: new Set<string>() };
          through.vars.add(v.name);
          throughBinding.set(binding.binding, through);
          continue;
        }
        const found = this.variable(e, m.app, v);
        const held = found.key === undefined ? undefined : checked.get(found.name);
        if (held?.required === true && !e.required.some((k) => k.name === held.name)) e.required.push({ name: held.name, what: held.what });
        // keys-axi hands over a named key or fails, so with it every key has to be in the store.
        const read: Variable = held?.required === false && found.copy?.reader !== READER_KEYS_AXI ? { ...found, optional: true } : found;
        const before = taken.get(read.name);
        if (before !== undefined) {
          if (before.read.value !== read.value || before.read.key !== read.key) {
            this.clash(
              `${what(before.app)} and ${what(m.app)} are one Worker, \`${e.cfName}\`, and read variable ${read.name} with different values in ${e.node.name}: give the job a Worker of its own (its own ${SETTING_NAME} setting), or both apps the same role`,
            );
          }
          continue;
        }
        taken.set(read.name, { read, app: m.app });
        if (read.key !== undefined) e.secrets.push(read);
        else if (read.value !== undefined) e.vars.push(read);
        else byHand.push(`\`${read.name}\` (${read.from})`);
        if (read.key !== undefined && read.copy === undefined) {
          byHand.push(`\`${read.name}\` (key \`${read.key}\` in ${storeText(this.store(e.node, e.target, v.keySource, v.credential))}, which sync-secrets.sh cannot read)`);
        }
      }
      if (workerBuildVars.length > 0) {
        e.facts.push(
          `${what(m.app)} has build-time setting${workerBuildVars.length === 1 ? "" : "s"} ${workerBuildVars.join(", ")} (@phase: build): Wrangler vars and secrets are runtime bindings, not build-time variables, so this pack cannot pass them at build time.`,
        );
      }
      if (pagesBuildSecrets.length > 0) {
        e.facts.push(
          `${what(m.app)} has build-time secret${pagesBuildSecrets.length === 1 ? "" : "s"} ${pagesBuildSecrets.join(", ")} (@phase: build): deploy.sh does not export secrets for the build; pass ${pagesBuildSecrets.length === 1 ? "it" : "them"} in the build environment by hand.`,
        );
      }
    }
    for (const [name, { consumeOnly, vars }] of [...throughBinding].sort(([a], [b]) => cmp(a, b))) {
      const unset = `the names contract's ${[...vars].sort().join(", ")} ${vars.size === 1 ? "is" : "are"} not set`;
      e.facts.push(
        consumeOnly
          ? `Worker \`${e.cfName}\` consumes ${name} through its queue consumer, not by address: ${unset}. Its messages arrive in the Worker's queue() handler, and there is no \`env.${name}\` binding.`
          : `Worker \`${e.cfName}\` reaches ${name} through its binding, not by address: ${unset}. Read the binding \`env.${name}\` in the Worker.`,
      );
    }
    if (byHand.length > 0) {
      const how = pages
        ? `\`… | wrangler pages secret put <NAME> --project-name ${e.cfName} --env ${e.pagesEnvironment}\` for a secret, and the project's settings for a value`
        : `\`… | bash wrangler.sh ${e.name} secret put <NAME>\` in the Worker's directory`;
      e.facts.push(`${what(head.app)} reads ${byHand.join(", ")}, and nothing here sets ${byHand.length === 1 ? "it" : "them"}. Set each by hand: ${how}.`);
    }
    e.vars.sort((a, b) => cmp(a.name, b.name));
    e.secrets.sort((a, b) => cmp(a.name, b.name));
  }

  private variable(e: SiteEnvironment, app: MetaData, v: NameVariable): Variable {
    if (v.secret === true && v.key !== undefined) {
      const store = this.store(e.node, e.target, v.keySource, v.credential);
      const copy = this.readable(store, v.key);
      return { name: v.name, from: `key ${v.key}, in store ${store?.name ?? "(none named)"}`, key: v.key, ...(copy !== undefined ? { copy } : {}) };
    }
    if (v.value !== undefined) return { name: v.name, from: v.of === nodeAddress(app) ? `environments.${e.node.name}.variables.${v.of}.${v.name}` : `the ${v.output} of ${shortened(v.of)}`, value: v.value };
    if (v.output === OUTPUT_ADDRESS) {
      const given = this.settings.data.environments?.[e.node.name]?.addresses?.[v.of];
      if (typeof given === "string") return { name: v.name, from: `the address of ${shortened(v.of)}`, value: given };
      const provider = this.providerOf.get(v.of);
      if (provider !== undefined) {
        const copies = this.estate.apps.filter((a) => a.app === provider && a.environment === e.node);
        const hosts = [...new Set(copies.flatMap((c) => publicHosts(this.settings, e.node, provider, c.locations)))];
        if (hosts.length === 1) return { name: v.name, from: `the address of ${shortened(v.of)}`, value: `https://${hosts[0]!}` };
      }
    }
    return { name: v.name, from: `the ${v.output} of ${shortened(v.of)}` };
  }

  /** What says which release is running: the names the systemd pack gives an app, where Cloudflare can carry them. */
  private release(e: SiteEnvironment, p: Placed): void {
    const add = (name: string, value: string, from: string): void => void e.vars.push({ name, value, from });
    add("RELEASE_PROJECT", p.app.parent!.resolutionKey(), "the system");
    add("RELEASE_APP", nodeAddress(p.app), "the app");
    add("RELEASE_ENVIRONMENT", p.env.name, "the environment");
    e.vars.sort((a, b) => cmp(a.name, b.name));
    if (e.pagesEnvironment !== undefined) {
      e.facts.push(
        `${what(p.app)} is told its release (RELEASE_PROJECT, RELEASE_APP, RELEASE_ENVIRONMENT, and RELEASE_VERSION, RELEASE_COMMIT, RELEASE_CREATED, RELEASE_REPOSITORY, RELEASE_MODEL, RELEASE_DEPLOY_COMMIT from the checkout) at build time only: deploy.sh exports them for the build, and records the commit on the deployment (\`--commit-hash\`). A Pages Function does not see them at runtime.`,
      );
    } else {
      e.facts.push(
        `${what(p.app)} is told RELEASE_VERSION, RELEASE_COMMIT, RELEASE_CREATED, RELEASE_REPOSITORY, RELEASE_MODEL and RELEASE_DEPLOY_COMMIT by deploy.sh (\`wrangler deploy --var\`, from the checkout it deploys), not by wrangler.jsonc: naming them in the file would change it at every commit. A deploy run some other way leaves them unset.`,
      );
    }
  }

  /** The settings no file here carries, as facts about `subject`. */
  private unused(e: SiteEnvironment, subject: string, values: Values, used: readonly string[]): void {
    const rest = [...values.entries()].filter(([k, v]) => !used.includes(k) && k !== SETTING_REQUIRE_RELEASE_TAG && k !== SETTING_REQUIRE_IMAGE_DIGEST && k !== SETTING_CONSUMER_GROUP && k !== SETTING_LOAD_KEYS && v.layer !== "generator").sort(([a], [b]) => cmp(a, b));
    if (rest.length > 0) {
      e.facts.push(`${subject} has ${rest.map(([k, v]) => `\`${k}\` ${JSON.stringify(v.value)}`).join(", ")} in the settings, and the files have no place for ${rest.length === 1 ? "it" : "them"}. Set ${rest.length === 1 ? "it" : "them"} in Cloudflare by hand, where Cloudflare has such a setting.`);
    }
  }
}

/** A service the model keeps to the apps and roles it names (not `@public`). A client or job has no such word. */
const guarded = (app: MetaData): boolean => app.subType === APP_SUBTYPE_SERVICE && app.attr(APP_ATTR_PUBLIC) !== true;

/** A Pages branch's alias, as Cloudflare names its preview: lower case, anything else a hyphen. */
const branchAlias = (branch: string): string => branch.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** How a Pages project's host names are attached by hand: wrangler has no command for a Pages custom domain. */
function pagesDomain(p: Placed, hosts: readonly string[], env: PagesEnvironment, branch: string | undefined): string {
  const names = hosts.join(", ");
  const one = hosts.length === 1;
  if (env === PAGES_ENV_PRODUCTION) {
    return (
      `${what(p.app)} answers at ${names}, a custom domain of Pages project \`${p.cfName}\` that wrangler cannot attach. Attach ${one ? "it" : "each"} by hand, once: in Workers & Pages, project \`${p.cfName}\`, Custom domains, Set up a custom domain. ` +
      `Cloudflare makes the DNS record when the zone is on the same account; otherwise first add a CNAME record from ${one ? "the name" : "each name"} to \`${p.cfName}.pages.dev\` where the zone's DNS is kept. doctor.sh checks that ${one ? "it answers" : "each answers"}, not that ${one ? "it is" : "they are"} attached.`
    );
  }
  const alias = branch === undefined ? `<branch>.${p.cfName}.pages.dev` : `${branchAlias(branch)}.${p.cfName}.pages.dev`;
  return (
    `${what(p.app)} answers at ${names} in ${p.env.name}, a preview of Pages project \`${p.cfName}\`: a custom domain attached to the project serves its production branch, so ${one ? "this name" : "these names"} must point at the branch's alias instead. ` +
    `Add a proxied CNAME record from ${one ? "it" : "each"} to \`${alias}\` by hand, in a zone on Cloudflare (Cloudflare shortens a long branch name in the alias: copy it from a preview deployment). doctor.sh checks that ${one ? "it answers" : "each answers"}.`
  );
}

/** The package left off an address: `Quiz.db` for `acme::quiz::Quiz.db`. */
const shortened = (address: string): string => address.slice(address.lastIndexOf("::") + 2);

function storeText(s: ResolvedStore | undefined): string {
  if (s === undefined) return "no store: the settings name none";
  const { product, ...rest } = s.store;
  return `store ${s.name} (${[product, ...Object.entries(rest).map(([k, v]) => `${k} ${String(v)}`)].join(", ")})`;
}

/** A word for bash: bare when safe, else single-quoted. */
export function shellWord(s: string): string {
  return /^[A-Za-z0-9_./:@=,+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Every Worker and Pages project of `root` under `settings`. Throws one {@link CloudflareError} with every problem. */
export function cloudflareSites(root: MetaRoot, settings: Settings): Site[] {
  const platforms = Object.values(settings.data.platforms ?? {});
  if (!platforms.some((p) => p.emitter === CLOUDFLARE_EMITTER)) return [];
  const planner = new Planner(root, settings);
  const sites = planner.plan();
  if (planner.problems.length > 0) throw new CloudflareError(planner.problems);
  return sites;
}
