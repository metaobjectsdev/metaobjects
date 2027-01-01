/**
 * Reads the estate and the settings into the stacks to write: one shared stack per system,
 * environment and target. Every problem in the settings is collected, so one run names them all.
 *
 * Where each app and resource goes is the delivery pack's placement (`estateTargets`); the start of
 * every name is the names contract's (`namesContract`).
 */
import {
  APP_ATTR_ON_EVENTS,
  APP_ATTR_ON_MESSAGES,
  APP_SUBTYPE_JOB,
  GRANT_ATTR_ACCESS,
  RESOURCE_ATTR_CARRIES,
  RESOURCE_ATTR_DEAD_LETTER,
  RESOURCE_ATTR_ORDERED,
  RESOURCE_ATTR_PUBLIC_READ,
  RESOURCE_SUBTYPE_OBJECT_STORE,
  RESOURCE_SUBTYPE_QUEUE,
  RESOURCE_SUBTYPE_RDB,
  TYPE_API,
  TYPE_OPERATION,
  TYPE_RESOURCE,
  toKebabCase,
  toSnakeCase,
  type MetaData,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import {
  ENVIRONMENT_ATTR_LIFESPAN,
  GRANT_ACCESS_CONSUME,
  PROVISION_ATTR_REPLICATION,
  REPLICATION_MULTI_WRITER,
  REPLICATION_STANDBY,
  appGrants,
  envRef,
  estateTargets,
  grantResource,
  isExistingResource,
  namesContract,
  nodeAddress,
  refList,
  resolveIn,
  resourcePhysicalName,
  stringAttr,
  type EstateTargets,
  type Lifespan,
  type NameResource,
  type ResourceOnTarget,
} from "@metaobjectsdev/pack-delivery";
import { SETTING_BACKUP_DAYS, SETTING_BACKUP_SCHEDULE, SETTING_RESOURCE_NAME, resolveApp, resolveResource, resolveTarget, type Settings } from "@metaobjectsdev/sdk";
import {
  DEFAULT_MAX_RECEIVE_COUNT,
  DEFAULT_TIMEOUT_SECONDS,
  DEFAULT_VISIBILITY_SECONDS,
  ERR_TERRAFORM_NAME_CLASH,
  ERR_TERRAFORM_SETTING,
  MAX_BACKUP_DAYS,
  MAX_VISIBILITY_SECONDS,
  MIN_ALARM_AGE_SECONDS,
  MIN_BACKUP_DAYS,
  PRODUCT_AURORA_POSTGRESQL,
  PRODUCT_S3,
  PRODUCT_SQS,
  SETTING_ALARM_AGE,
  SETTING_CLUSTER,
  SETTING_DELETION_PROTECTION,
  SETTING_INSTANCES,
  SETTING_INSTANCE_CLASS,
  SETTING_MAX_RECEIVE_COUNT,
  SETTING_PARAMETER_GROUP,
  SETTING_PRODUCT,
  SETTING_TIMEOUT,
  SETTING_VERSION,
  SETTING_VISIBILITY_TIMEOUT,
  SHARED_STACK,
  TARGET_ACCOUNT_ID,
  TARGET_ALARM_TOPIC,
  TARGET_DEPLOY_ROLE,
  TARGET_LOAD_BALANCER,
  TARGET_REGION,
  TARGET_STATE_BUCKET,
  TARGET_STATE_KEY_PREFIX,
  TARGET_STATE_REGION,
  TARGET_SUBNETS,
  TARGET_VPC,
  TERRAFORM_EMITTER,
  VISIBILITY_FACTOR,
} from "./constants.js";

export interface TerraformAwsProblem {
  readonly code: typeof ERR_TERRAFORM_SETTING | typeof ERR_TERRAFORM_NAME_CLASH;
  readonly message: string;
}

/** What the settings leave out, or ask that AWS or Terraform would refuse. Every problem is listed. */
export class TerraformAwsError extends Error {
  constructor(readonly problems: readonly TerraformAwsProblem[]) {
    super(problems.map((p) => `${p.code}: ${p.message}`).join("\n"));
    this.name = "TerraformAwsError";
  }
}

/** One target's place in AWS, and what its stacks look up there. */
export interface Place {
  readonly target: string;
  readonly region: string;
  readonly accountId: string;
  /** The VPC's id, or its Name tag. */
  readonly vpc: { readonly id: string } | { readonly name: string };
  /** The subnets' ids, or the one tag they all have. */
  readonly subnets: { readonly ids: readonly string[] } | { readonly tag: string; readonly value: string };
  readonly loadBalancer: string;
  readonly stateBucket: string;
  readonly stateRegion: string;
  readonly stateKeyPrefix?: string;
  readonly deployRole: string;
  readonly alarmTopic?: string;
}

interface Common {
  readonly node: MetaData;
  /** Its name in Terraform: `label_jobs` for the resource `labelJobs`. */
  readonly id: string;
}
/** A resource that is already there: looked up, never made. `setting` is the key that names it. */
interface Existing {
  readonly existing: true;
  readonly setting: string;
}
interface Made {
  readonly existing: false;
}

export type Database = Common & { readonly cluster: string; readonly database: string } & (
    | Existing
    | (Made & {
        readonly version: string;
        readonly instanceClass: string;
        readonly instances: number;
        readonly backupDays: number;
        readonly deletionProtection: boolean;
        readonly finalSnapshot: boolean;
        readonly parameterGroup?: { readonly name: string; readonly setting: string };
      })
  );
export type Bucket = Common & { readonly bucket: string } & (
    | Existing
    | (Made & { readonly publicRead: boolean; readonly keepDays: number; readonly forceDestroy: boolean })
  );
export type Queue = Common & { readonly queue: string } & (
    | Existing
    | (Made & {
        readonly fifo: boolean;
        readonly visibilitySeconds: number;
        readonly alarmAgeSeconds: number;
        readonly deadLetter?: { readonly queue: string; readonly maxReceiveCount: number };
      })
  );

/** What one system's apps share in one environment on one target. */
export interface Stack {
  readonly platform: string;
  readonly environment: MetaData;
  readonly system: MetaData;
  readonly place: Place;
  /** `<environment>/<target>/<system>/shared`: its directory under the platform's, and its place in the state bucket. */
  readonly path: string;
  readonly databases: Database[];
  readonly buckets: Bucket[];
  readonly queues: Queue[];
  /** What the model or the settings say that the stack leaves out. */
  readonly facts: string[];
}

export const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

type Values = ReadonlyMap<string, { readonly value: unknown; readonly path?: readonly string[] | undefined }>;

const REGION = /^[a-z]{2,}(-[a-z]+)+-\d+$/;
const ACCOUNT_ID = /^\d{12}$/;
const VPC_ID = /^vpc-[0-9a-f]+$/;
const SUBNET_ID = /^subnet-[0-9a-f]+$/;
const LOAD_BALANCER = /^(?!internal-)(?!-)[A-Za-z0-9-]{1,32}(?<!-)$/;
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const ROLE = /^[\w+=,.@-]{1,64}$/;
const TOPIC = /^[A-Za-z0-9_-]{1,256}$/;
const KEY_PREFIX = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
const DIRECTORY = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
// A cluster's instances and its last snapshot are named after it, so its own name leaves room for "-final".
const CLUSTER_NEW = /^(?!.*--)[a-z][a-z0-9-]{0,56}(?<!-)$/;
const CLUSTER = /^(?!.*--)[a-z][a-z0-9-]{0,62}(?<!-)$/;
const DATABASE = /^[A-Za-z][A-Za-z0-9_]{0,62}$/;
const INSTANCE_CLASS = /^db\.[a-z0-9-]+\.[a-z0-9-]+$/;
const SERVERLESS = "db.serverless";
const PARAMETER_GROUP = /^[A-Za-z][A-Za-z0-9.-]{0,254}$/;
const VERSION = /^\d+(\.\d+)*$/;
const FIFO = ".fifo";
const QUEUE = /^[A-Za-z0-9_-]{1,80}$/;
const FIFO_QUEUE = /^[A-Za-z0-9_-]{1,75}\.fifo$/;
const DEAD_LETTER_SUFFIX = "-dead-letter";

const PRODUCT_OF_KIND: Readonly<Record<string, string>> = {
  [RESOURCE_SUBTYPE_RDB]: PRODUCT_AURORA_POSTGRESQL,
  [RESOURCE_SUBTYPE_OBJECT_STORE]: PRODUCT_S3,
  [RESOURCE_SUBTYPE_QUEUE]: PRODUCT_SQS,
};

const LIFESPAN_EPHEMERAL: Lifespan = "ephemeral";

const text = (pattern: RegExp) => (v: unknown): string | undefined => (typeof v === "string" && pattern.test(v) ? v : undefined);
const whole = (min: number, max: number) => (v: unknown): number | undefined => (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : undefined);
const local = (node: MetaData): string => `${node.parent!.name}.${node.name}`;
const isEphemeral = (environment: MetaData): boolean => stringAttr(environment, ENVIRONMENT_ATTR_LIFESPAN) === LIFESPAN_EPHEMERAL;

class Planner {
  readonly problems: TerraformAwsProblem[] = [];
  private readonly estate: EstateTargets;
  private readonly names: ReadonlyMap<string, NameResource>;
  /** AWS names given so far, and what has each: one account and region holds a name once, and all of AWS a bucket's. */
  private readonly taken = new Map<string, string>();

  constructor(
    private readonly root: MetaRoot,
    private readonly settings: Settings,
  ) {
    this.estate = estateTargets(root, settings);
    this.names = new Map(namesContract(root).systems.flatMap((s) => s.resources.map((r) => [r.resource, r] as const)));
  }

  plan(): Stack[] {
    const places = new Map<string, Place | undefined>();
    const stacks = new Map<string, Stack>();
    const stackOf = (node: MetaData, environment: MetaData, target: string): Stack | undefined => {
      const { platform, platformSettings } = resolveTarget(this.settings, target);
      if (platformSettings.emitter !== TERRAFORM_EMITTER) return undefined;
      if (!places.has(target)) places.set(target, this.place(target, platform));
      const place = places.get(target);
      if (place === undefined) return undefined;
      const system = node.parent!;
      const path = [toKebabCase(environment.name), target, toKebabCase(system.name), SHARED_STACK].join("/");
      const there = stacks.get(`${platform}/${path}`);
      if (there === undefined) {
        const stack: Stack = { platform, environment, system, place, path, databases: [], buckets: [], queues: [], facts: [] };
        stacks.set(`${platform}/${path}`, stack);
        return stack;
      }
      for (const [what, a, b] of [["systems", there.system, system], ["environments", there.environment, environment]] as const) {
        if (a !== b) this.problem(ERR_TERRAFORM_NAME_CLASH, `${what} ${nodeAddress(a)} and ${nodeAddress(b)} would both be written to deploy/${platform}/${path}: rename one of them`);
      }
      return there.system === system && there.environment === environment ? there : undefined;
    };
    for (const app of this.estate.apps) stackOf(app.app, app.environment, app.target);
    for (const kept of this.estate.resources) {
      const stack = stackOf(kept.resource, kept.environment, kept.target);
      if (stack !== undefined) this.resource(stack, kept);
    }
    const all = [...stacks.values()].sort((a, b) => cmp(a.platform, b.platform) || cmp(a.path, b.path));
    for (const stack of all) {
      for (const list of [stack.databases, stack.buckets, stack.queues]) list.sort((a, b) => cmp(a.id, b.id));
      this.leftOut(stack);
    }
    return all;
  }

  private problem(code: TerraformAwsProblem["code"], message: string): void {
    if (!this.problems.some((p) => p.message === message)) this.problems.push({ code, message });
  }

  private invalid(key: string, v: unknown, wants: string): void {
    this.problem(ERR_TERRAFORM_SETTING, `${key} is ${v === undefined ? "not set" : JSON.stringify(v)}: give ${wants}`);
  }

  // ── The target ─────────────────────────────────────────────────────────────

  /** The target's settings, or undefined when any is missing or wrong: each such key is a problem of its own. */
  private place(target: string, platform: string): Place | undefined {
    const values = resolveTarget(this.settings, target).target as Readonly<Record<string, unknown>>;
    let whole = true;
    const bad = (key: string, v: unknown, wants: string): undefined => {
      this.invalid(`targets.${target}.${key}`, v, wants);
      whole = false;
      return undefined;
    };
    const optional = (key: string, pattern: RegExp, wants: string): string | undefined => {
      const v = values[key];
      return v === undefined ? undefined : (text(pattern)(v) ?? bad(key, v, wants));
    };
    const required = (key: string, pattern: RegExp, wants: string): string => optional(key, pattern, wants) ?? (values[key] === undefined ? bad(key, undefined, wants) : undefined) ?? "";

    for (const [what, name] of [["target", target], ["platform", platform]] as const) {
      if (DIRECTORY.test(name)) continue;
      this.problem(ERR_TERRAFORM_SETTING, `the ${what} name ${JSON.stringify(name)} is also a directory's name: use letters, digits, ".", "_" and "-"`);
      whole = false;
    }
    const region = required(TARGET_REGION, REGION, "the AWS region, such as eu-west-1");
    const accountId = required(TARGET_ACCOUNT_ID, ACCOUNT_ID, "the AWS account's 12 digits, in quotes: Terraform then refuses any other account");
    const vpc = required(TARGET_VPC, /\S/, "the id (vpc-…) or the Name tag of the VPC to run in");
    const subnetsWant = "the ids of the private subnets (subnet-…,subnet-…), or one tag they all have (Tier=private)";
    const subnets = required(TARGET_SUBNETS, /\S/, subnetsWant);
    const chosen = subnets === "" ? undefined : (this.subnets(subnets) ?? bad(TARGET_SUBNETS, subnets, subnetsWant));
    const loadBalancer = required(TARGET_LOAD_BALANCER, LOAD_BALANCER, "the name of the application load balancer the apps are reached through");
    const stateBucket = required(TARGET_STATE_BUCKET, BUCKET, "the name of the S3 bucket that keeps Terraform's state");
    const stateRegion = optional(TARGET_STATE_REGION, REGION, "the state bucket's AWS region, such as eu-west-1");
    const stateKeyPrefix = optional(TARGET_STATE_KEY_PREFIX, KEY_PREFIX, "a path in the state bucket, with no slash at either end");
    const deployRole = required(TARGET_DEPLOY_ROLE, ROLE, "the name, not the ARN, of the IAM role that deploys");
    const alarmTopic = optional(TARGET_ALARM_TOPIC, TOPIC, "the name, not the ARN, of the SNS topic that alarms are sent to");
    if (!whole || chosen === undefined) return undefined;
    return {
      target,
      region,
      accountId,
      vpc: VPC_ID.test(vpc) ? { id: vpc } : { name: vpc },
      subnets: chosen,
      loadBalancer,
      stateBucket,
      stateRegion: stateRegion ?? region,
      ...(stateKeyPrefix !== undefined ? { stateKeyPrefix } : {}),
      deployRole,
      ...(alarmTopic !== undefined ? { alarmTopic } : {}),
    };
  }

  private subnets(raw: string): Place["subnets"] | undefined {
    const eq = raw.indexOf("=");
    if (eq > 0 && raw.slice(eq + 1).trim() !== "") return { tag: raw.slice(0, eq).trim(), value: raw.slice(eq + 1).trim() };
    const ids = [...new Set(raw.split(",").map((s) => s.trim()))].sort();
    return ids.every((id) => SUBNET_ID.test(id)) ? { ids } : undefined;
  }

  // ── The resources ──────────────────────────────────────────────────────────

  private resource(stack: Stack, kept: ResourceOnTarget): void {
    const { resource: node, provision } = kept;
    const env = envRef(kept.environment);
    const address = nodeAddress(node);
    const { values } = resolveResource(this.settings, {
      kind: node.subType,
      target: kept.target,
      resource: address,
      ...(env !== undefined ? { environment: env } : {}),
      ...(provision !== undefined ? { provision: provision.node.name } : {}),
    });
    const existing = isExistingResource(values);
    const product = values.get(SETTING_PRODUCT)?.value;
    if (PRODUCT_OF_KIND[node.subType] === undefined || PRODUCT_OF_KIND[node.subType] !== product) {
      stack.facts.push(`${node.type}.${node.subType} \`${local(node)}\`${typeof product === "string" ? ` (${product})` : ""}: this version writes no Terraform for it. ${existing ? "It is already there" : "Make it"} outside these files.`);
      return;
    }
    const replication = provision === undefined ? undefined : stringAttr(provision.node, PROVISION_ATTR_REPLICATION);
    const primary = this.estate.resources.find((r) => r.provision !== undefined && r.provision === provision)?.target;
    const targets = new Set(this.estate.resources.filter((r) => provision !== undefined && r.provision === provision).map((r) => r.target));
    const shared = provision !== undefined && targets.size < provision.locations.length;
    const takeover = node.subType === RESOURCE_SUBTYPE_RDB && !existing ? ` For an instance that takes over, set \`${SETTING_INSTANCES}\` to 2 or more.` : "";
    if (replication === REPLICATION_STANDBY) {
      if (primary !== undefined && primary !== kept.target) {
        stack.facts.push(`\`${local(node)}\`: provision \`${provision!.node.name}\` keeps a standby copy here. Only the first location's copy is made, on target \`${primary}\`; the standby is not made and nothing is copied.`);
        return;
      }
      if (shared || targets.size > 1) stack.facts.push(`\`${local(node)}\`: this is the only copy. The standby that provision \`${provision!.node.name}\` asks for is not made.${takeover}`);
    } else {
      if (shared) stack.facts.push(`\`${local(node)}\`: provision \`${provision!.node.name}\` names ${provision!.locations.length} locations, and these files have one for each target it is on (${targets.size}), not one for each location.${takeover}`);
      if (replication === REPLICATION_MULTI_WRITER && targets.size > 1) {
        stack.facts.push(`\`${local(node)}\`: provision \`${provision!.node.name}\` asks for a copy in each location that takes writes and is kept in step. Each target has its own, and nothing copies between them.`);
      }
    }
    const at: At = { stack, node, id: toSnakeCase(node.name), values, existing, settingPath: `environments.${kept.environment.name}.${provision === undefined ? `resources.${address}` : `provisions.${provision.node.name}`}`, name: resourcePhysicalName(this.settings, kept.environment, address, undefined, provision?.node.name) };
    this.claim(`${stack.platform}/${stack.path} ${at.id}`, `the Terraform name "${at.id}"`, `${node.type}.${node.subType} ${address}`, "rename one of them");
    if (node.subType === RESOURCE_SUBTYPE_RDB) this.database(at);
    else if (node.subType === RESOURCE_SUBTYPE_OBJECT_STORE) this.bucket(at);
    else this.queue(at);
  }

  private database(at: At): void {
    const { stack, node, id, values } = at;
    const names = this.names.get(nodeAddress(node))!;
    const database = this.named(at, SETTING_RESOURCE_NAME, at.name ?? names.database!, DATABASE, "a database name of at most 63 letters, digits and underscores that starts with a letter");
    const set = values.get(SETTING_CLUSTER)?.value;
    if (at.existing) {
      const cluster = this.lookedUp(at, SETTING_CLUSTER, set, CLUSTER, "the identifier of the Aurora cluster that is already there");
      if (cluster !== undefined && database !== undefined) stack.databases.push({ node, id, cluster, database, existing: true, setting: this.pathOf(at, SETTING_CLUSTER) });
      return;
    }
    const cluster = this.named(at, SETTING_CLUSTER, set ?? `${toKebabCase(stack.environment.name)}-${toKebabCase(local(node).replace(".", "-"))}`, CLUSTER_NEW, "a cluster identifier of at most 57 lower-case letters, digits and single hyphens");
    const instanceClass = this.instanceClass(at);
    const version = this.checked(at, SETTING_VERSION, "Aurora's PostgreSQL version, such as \"17\" or \"17.5\"", text(VERSION));
    if (!values.has(SETTING_VERSION)) this.invalid(this.pathOf(at, SETTING_VERSION), undefined, "Aurora's PostgreSQL version, such as \"17\"");
    const instances = this.checked(at, SETTING_INSTANCES, "a number of instances from 1 to 16", whole(1, 16)) ?? 1;
    const days = this.checked(at, SETTING_BACKUP_DAYS, `a number of days up to ${MAX_BACKUP_DAYS}, the longest Aurora keeps its own backups`, whole(0, MAX_BACKUP_DAYS));
    if (days === 0) stack.facts.push(`\`${local(node)}\`: \`${SETTING_BACKUP_DAYS}\` is 0, and Aurora cannot turn its backups off. It keeps them for ${MIN_BACKUP_DAYS} day.`);
    this.schedule(at, "Aurora picks its own backup time each day");
    const parameterGroup = this.checked(at, SETTING_PARAMETER_GROUP, "the name of an Aurora cluster parameter group", text(PARAMETER_GROUP));
    const protection = this.checked(at, SETTING_DELETION_PROTECTION, "true or false", (v) => (typeof v === "boolean" ? v : undefined));
    if ("ids" in stack.place.subnets && stack.place.subnets.ids.length < 2) {
      this.invalid(`targets.${stack.place.target}.${TARGET_SUBNETS}`, stack.place.subnets.ids.join(","), `two subnets or more, in different zones: Aurora needs them for ${local(node)}`);
    }
    if (cluster === undefined || database === undefined || instanceClass === undefined || version === undefined) return;
    this.claimName(stack, "Aurora cluster", cluster, node, SETTING_CLUSTER);
    stack.databases.push({
      node,
      id,
      cluster,
      database,
      existing: false,
      version,
      instanceClass,
      instances,
      backupDays: Math.max(MIN_BACKUP_DAYS, days ?? MIN_BACKUP_DAYS),
      deletionProtection: protection ?? !isEphemeral(stack.environment),
      finalSnapshot: !isEphemeral(stack.environment),
      ...(parameterGroup !== undefined ? { parameterGroup: { name: parameterGroup, setting: this.pathOf(at, SETTING_PARAMETER_GROUP) } } : {}),
    });
  }

  private instanceClass(at: At): string | undefined {
    const wants = "the Aurora instance class to pay for, such as db.t4g.medium";
    const v = at.values.get(SETTING_INSTANCE_CLASS)?.value;
    if (v === undefined) {
      this.invalid(this.pathOf(at, SETTING_INSTANCE_CLASS), v, wants);
      return undefined;
    }
    return this.checked(at, SETTING_INSTANCE_CLASS, v === SERVERLESS ? `${wants}: this version does not write Aurora Serverless` : wants, (x) => (x === SERVERLESS ? undefined : text(INSTANCE_CLASS)(x)));
  }

  private bucket(at: At): void {
    const { stack, node, id, values } = at;
    if (at.existing) {
      const bucket = this.lookedUp(at, SETTING_RESOURCE_NAME, at.name, BUCKET, "the name of the bucket that is already there");
      if (bucket !== undefined) stack.buckets.push({ node, id, bucket, existing: true, setting: this.pathOf(at, SETTING_RESOURCE_NAME) });
      return;
    }
    const fallback = `${toKebabCase(stack.environment.name)}-${this.names.get(nodeAddress(node))!.bucket!}-${stack.place.accountId}-${stack.place.region}`;
    const bucket = this.named(at, SETTING_RESOURCE_NAME, at.name ?? fallback, BUCKET, "a bucket name of 3 to 63 lower-case letters, digits and hyphens");
    const days = this.checked(at, SETTING_BACKUP_DAYS, "a whole number of days", whole(0, Number.MAX_SAFE_INTEGER)) ?? 0;
    this.schedule(at, `S3 keeps each replaced or deleted file${values.has(SETTING_BACKUP_DAYS) ? "" : ` when \`${SETTING_BACKUP_DAYS}\` is set`}, and has no backup run`);
    if (bucket === undefined) return;
    this.claim(`bucket ${bucket}`, `S3 bucket "${bucket}"`, `${local(node)} in ${stack.environment.name} on ${stack.place.target}`, `set "${SETTING_RESOURCE_NAME}" on one of them; a bucket's name is unique in all of AWS`);
    stack.buckets.push({ node, id, bucket, existing: false, publicRead: node.attr(RESOURCE_ATTR_PUBLIC_READ) === true, keepDays: days, forceDestroy: isEphemeral(stack.environment) });
  }

  private queue(at: At): void {
    const { stack, node, id } = at;
    const fifo = node.attr(RESOURCE_ATTR_ORDERED) === true;
    const wants = fifo ? `a queue name of at most 80 characters that ends in ${FIFO}: the model says it is ordered` : "a queue name of at most 80 letters, digits, hyphens and underscores";
    const pattern = fifo ? FIFO_QUEUE : QUEUE;
    if (at.existing) {
      const queue = this.lookedUp(at, SETTING_RESOURCE_NAME, at.name, pattern, `the name of the queue that is already there${fifo ? `, which ends in ${FIFO}: the model says it is ordered` : ""}`);
      if (queue !== undefined) stack.queues.push({ node, id, queue, existing: true, setting: this.pathOf(at, SETTING_RESOURCE_NAME) });
      return;
    }
    const names = this.names.get(nodeAddress(node))!;
    const queue = this.named(at, SETTING_RESOURCE_NAME, at.name ?? `${toKebabCase(stack.environment.name)}-${names.queue!}${fifo ? FIFO : ""}`, pattern, wants);
    const visibilitySeconds = this.visibility(at);
    const alarmAge = this.checked(at, SETTING_ALARM_AGE, "a number of seconds above 0", whole(1, Number.MAX_SAFE_INTEGER));
    const receives = this.checked(at, SETTING_MAX_RECEIVE_COUNT, "a number of tries from 1 to 1000", whole(1, 1000));
    this.schedule(at, "SQS has no backup");
    if (at.values.has(SETTING_BACKUP_DAYS)) stack.facts.push(`\`${local(node)}\`: \`${SETTING_BACKUP_DAYS}\` is set, and SQS has no backup.`);
    if (queue === undefined || visibilitySeconds === undefined) return;
    this.claimName(stack, "queue", queue, node, SETTING_RESOURCE_NAME);
    let deadLetter: { queue: string; maxReceiveCount: number } | undefined;
    if (node.attr(RESOURCE_ATTR_DEAD_LETTER) === true) {
      const name = fifo ? `${queue.slice(0, -FIFO.length)}${DEAD_LETTER_SUFFIX}${FIFO}` : `${queue}${DEAD_LETTER_SUFFIX}`;
      if (!pattern.test(name)) return this.invalid(this.pathOf(at, SETTING_RESOURCE_NAME), at.name, `a shorter queue name: its dead-letter queue would be ${JSON.stringify(name)}, and a queue's name has at most 80 characters`);
      this.claimName(stack, "queue", name, node, SETTING_RESOURCE_NAME);
      this.claim(`${stack.platform}/${stack.path} ${id}_dead_letter`, `the Terraform name "${id}_dead_letter"`, `the dead-letter queue of ${nodeAddress(node)}`, "rename one of them");
      deadLetter = { queue: name, maxReceiveCount: receives ?? DEFAULT_MAX_RECEIVE_COUNT };
    } else {
      stack.facts.push(`\`${local(node)}\` has no dead-letter queue in the model, so a message that always fails is tried until SQS drops it after 4 days. Say \`deadLetter: true\` to keep it, with an alarm.`);
    }
    if (stack.place.alarmTopic === undefined) stack.facts.push(`\`${local(node)}\`: its alarms are made and tell nobody. Set \`targets.${stack.place.target}.${TARGET_ALARM_TOPIC}\` to the name of an SNS topic.`);
    stack.queues.push({ node, id, queue, existing: false, fifo, visibilitySeconds, alarmAgeSeconds: alarmAge ?? Math.max(MIN_ALARM_AGE_SECONDS, visibilitySeconds), ...(deadLetter !== undefined ? { deadLetter } : {}) });
  }

  /**
   * How long the queue hides a message it handed out: six times the slowest reader's timeout, or
   * the setting. A shorter time than a reader's would hand the message to a second reader while the
   * first still works on it, so that is a problem.
   */
  private visibility(at: At): number | undefined {
    const { stack, node, values } = at;
    const set = values.get(SETTING_VISIBILITY_TIMEOUT);
    const given = this.checked(at, SETTING_VISIBILITY_TIMEOUT, `a number of seconds from 1 to ${MAX_VISIBILITY_SECONDS}, SQS's longest`, whole(1, MAX_VISIBILITY_SECONDS));
    if (set !== undefined && given === undefined) return undefined;
    let slowest: { app: MetaData; seconds: number } | undefined;
    for (const { app, environment, target } of this.estate.apps) {
      if (environment !== stack.environment || !readsQueue(app, node)) continue;
      if (target !== stack.place.target && this.estate.resources.some((r) => r.resource === node && r.environment === environment && r.target === target)) continue;
      const seconds = this.timeout(app, environment);
      if (seconds === undefined) {
        stack.facts.push(`\`${local(node)}\`: its reader \`${local(app)}\` has no \`${SETTING_TIMEOUT}\`, so the queue may hand a message out again while that app still works on it. Set \`environments.${stack.environment.name}.apps.${nodeAddress(app)}.${SETTING_TIMEOUT}\`.`);
      } else if (slowest === undefined || seconds > slowest.seconds) slowest = { app, seconds };
    }
    if (slowest === undefined) return given ?? DEFAULT_VISIBILITY_SECONDS;
    const { app, seconds } = slowest;
    const advised = Math.min(MAX_VISIBILITY_SECONDS, seconds * VISIBILITY_FACTOR);
    const chosen = given ?? advised;
    if (chosen <= seconds) {
      if (given === undefined) this.invalid(`environments.${stack.environment.name}.apps.${nodeAddress(app)}.${SETTING_TIMEOUT}`, seconds, `less than ${MAX_VISIBILITY_SECONDS} seconds: ${local(node)} can hide a message no longer than that`);
      else this.invalid(this.pathOf(at, SETTING_VISIBILITY_TIMEOUT), given, `more than ${seconds} seconds, the timeout of its reader ${local(app)}: a message would be handed out again while it is still worked on`);
      return undefined;
    }
    if (chosen < advised) stack.facts.push(`\`${local(node)}\`: \`${SETTING_VISIBILITY_TIMEOUT}\` is ${chosen}. AWS advises ${VISIBILITY_FACTOR} times the timeout of its reader \`${local(app)}\`, which is ${advised}.`);
    return chosen;
  }

  /** A reader's `timeoutSeconds`. A service has no default: nothing here ends its work on a message. */
  private timeout(app: MetaData, environment: MetaData): number | undefined {
    const env = envRef(environment);
    const v = resolveApp(this.settings, { app: nodeAddress(app), ...(env !== undefined ? { environment: env } : {}) }).get(SETTING_TIMEOUT);
    if (v === undefined) return app.subType === APP_SUBTYPE_JOB ? DEFAULT_TIMEOUT_SECONDS : undefined;
    const seconds = whole(1, Number.MAX_SAFE_INTEGER)(v.value);
    if (seconds === undefined) this.invalid((v.path ?? [SETTING_TIMEOUT]).join("."), v.value, "a number of seconds above 0");
    return seconds;
  }

  // ── Settings and names ─────────────────────────────────────────────────────

  /** Where `key` is set for this resource, or the narrowest place to set it. */
  private pathOf(at: At, key: string): string {
    return at.values.get(key)?.path?.join(".") ?? `${at.settingPath}.${key}`;
  }

  /** A setting's value, or undefined when there is none or it cannot be used, which is a problem. */
  private checked<T>(at: At, key: string, wants: string, read: (v: unknown) => T | undefined): T | undefined {
    const v = at.values.get(key)?.value;
    if (v === undefined) return undefined;
    const out = read(v);
    if (out === undefined) this.invalid(this.pathOf(at, key), v, wants);
    return out;
  }

  /** A name AWS takes, set or derived. A derived one it would not take is a problem too: cutting it short could make two the same. */
  private named(at: At, key: string, v: unknown, pattern: RegExp, wants: string): string | undefined {
    const out = text(pattern)(v);
    if (out !== undefined) return out;
    if (at.values.has(key)) this.invalid(this.pathOf(at, key), v, wants);
    else this.problem(ERR_TERRAFORM_SETTING, `${local(at.node)} in ${at.stack.environment.name} would be named ${JSON.stringify(v)}, which AWS refuses: set ${this.pathOf(at, key)} to ${wants}`);
    return undefined;
  }

  /** The name of a resource that is already there. It has no default: a guess could be somebody else's. */
  private lookedUp(at: At, key: string, v: unknown, pattern: RegExp, wants: string): string | undefined {
    const out = text(pattern)(v);
    if (out === undefined) this.invalid(this.pathOf(at, key), v, wants);
    return out;
  }

  private schedule(at: At, why: string): void {
    const v = at.values.get(SETTING_BACKUP_SCHEDULE);
    if (v !== undefined) at.stack.facts.push(`\`${local(at.node)}\`: \`${SETTING_BACKUP_SCHEDULE}\` is ${JSON.stringify(v.value)}, and ${why}.`);
  }

  private claimName(stack: Stack, what: string, name: string, node: MetaData, key: string): void {
    this.claim(`${what} ${stack.place.accountId} ${stack.place.region} ${name}`, `${what} "${name}" in ${stack.place.region}`, `${local(node)} in ${stack.environment.name} on ${stack.place.target}`, `set "${key}" on one of them`);
  }

  private claim(key: string, what: string, by: string, fix: string): void {
    const other = this.taken.get(key);
    if (other === undefined) this.taken.set(key, by);
    else this.problem(ERR_TERRAFORM_NAME_CLASH, `${other} and ${by} would both be ${what}: ${fix}`);
  }

  // ── What the stack leaves out ──────────────────────────────────────────────

  private leftOut(stack: Stack): void {
    const here = (x: { environment: MetaData; target: string }): boolean => x.environment === stack.environment && x.target === stack.place.target;
    const apps = [...new Set(this.estate.apps.filter((a) => here(a) && a.app.parent === stack.system).map((a) => `\`${a.app.name}\``))].sort();
    if (apps.length > 0) stack.facts.push(`Apps ${apps.join(", ")}: this version writes no services, jobs or IAM roles.`);
    const made = stack.databases.filter((d) => !d.existing).map((d) => `\`${d.database}\``);
    if (made.length > 0) stack.facts.push(`Logins, schemas and privileges in ${made.join(", ")}: the cluster is made with its administrator only. Nothing may reach it yet: its security group lets nobody in.`);
    const placed = new Set(this.estate.resources.filter(here).map((r) => r.resource));
    for (const r of stack.system.children().filter((c) => c.type === TYPE_RESOURCE && !placed.has(c))) {
      stack.facts.push(`${r.type}.${r.subType} \`${local(r)}\`: no app here has a grant on it and no provision places it here, so it is not made.`);
    }
    if (isEphemeral(stack.environment)) stack.facts.push(`Environment \`${stack.environment.name}\` is ephemeral, one copy per branch. This stack is one copy: every branch would share it.`);
  }
}

/** What building one resource needs to hand. */
interface At {
  readonly stack: Stack;
  readonly node: MetaData;
  readonly id: string;
  readonly values: Values;
  readonly existing: boolean;
  /** Where a setting of this resource in this environment goes. */
  readonly settingPath: string;
  /** The `name` setting, if there is one. */
  readonly name: string | undefined;
}

/** Whether `app` takes messages from `queue`: started by them or by an event the queue carries, or through a grant to consume. */
function readsQueue(app: MetaData, queue: MetaData): boolean {
  const carried = refList(queue, RESOURCE_ATTR_CARRIES).flatMap((ref) => resolveIn(queue, RESOURCE_ATTR_CARRIES, ref, [TYPE_API])?.children() ?? []);
  return (
    refList(app, APP_ATTR_ON_MESSAGES).some((ref) => resolveIn(app, APP_ATTR_ON_MESSAGES, ref, [TYPE_RESOURCE]) === queue) ||
    refList(app, APP_ATTR_ON_EVENTS).some((ref) => carried.includes(resolveIn(app, APP_ATTR_ON_EVENTS, ref, [TYPE_OPERATION])!)) ||
    appGrants(app).some(({ grant }) => grantResource(grant) === queue && stringAttr(grant, GRANT_ATTR_ACCESS) === GRANT_ACCESS_CONSUME)
  );
}

/** Every stack to write. Throws one TerraformAwsError listing every problem. */
export function terraformStacks(root: MetaRoot, settings: Settings): Stack[] {
  const planner = new Planner(root, settings);
  const stacks = planner.plan();
  if (planner.problems.length > 0) throw new TerraformAwsError(planner.problems);
  return stacks;
}
