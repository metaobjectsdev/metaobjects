// The systems vocabulary's model rules (ADR-0070; round 2 design section 4.2): whole-model
// checks over core vocabulary that `meta verify` runs and the loader never does. The systems
// provider registers them, so every project that loads the core providers runs them; a model
// that declares no system finds nothing.
//
// apis       An API declared in this repository's own sources has exactly one
//            provider: no app's @provides names it, or two do. Runs only when the
//            own sources declare a system, so a model that uses the declared-API
//            vocabulary without systems (ADR-0066) is unchanged.              ERR_API_NO_PROVIDER
//                                                                             ERR_API_TWO_PROVIDERS
//            An eventing or batch API an own app provides is carried by
//            exactly one resource of that app's system (@carries). A system
//            that declares no resource is known only by its contract, and is
//            not judged.                                                      ERR_API_NOT_CARRIED
// extracts   The extract chain of a job with @extracts: its role holds a grant
//            on the resource (and schema) the extracted object's source names; a
//            materialized view it extracts is one its role may refresh
//            (maintain: true, or access: owner); every field an export of an API
//            the job provides promises is on the extracted object, with the same
//            subtype and array-ness.                                          ERR_EXTRACT_NOT_GRANTED
//                                                                             WARN_MATVIEW_NEVER_REFRESHED
//                                                                             ERR_EXTRACT_SHAPE_MISMATCH
// schedules  A scheduled job's cron line can keep the promise of each export and
//            import of a batch API it provides: it runs in every calendar period
//            of the @frequency (UTC; a week starts on Monday), and, for an export
//            with @availableBy, at or before that time within the period.     ERR_SCHEDULE_BREAKS_PROMISE
// security   A browser or device client (app.client) holds no direct resource
//            grant (database, bucket, cache, queue, stream, document, search),
//            directly or through a @memberOf group.                           ERR_CLIENT_STORE_GRANT
//            A running service (app.service) does not run as a role holding
//            grant.rdb @access: owner (advisory; keep owner on migrations).   WARN_SERVICE_RUNS_AS_OWNER
//            A declared credential is not presented by two or more distinct
//            roles of the system (advisory).                                  WARN_CREDENTIAL_SHARED
//            A grant.api on an API with more than one operation lists the
//            operations it needs in @operations rather than granting all of
//            them (advisory).                                                 WARN_GRANT_ALL_OPERATIONS
//
// "Own sources" is every top-level node whose package no dependency owns and that no
// reference source alone declares (MetaRoot.importedPackages, MetaRoot.referenceNodes). A
// dependency's nodes are its owner's to check: a contract package imported without its system
// has no provider in sight, and that is correct.
//
// The design names the advisory ADV_MATVIEW_NEVER_REFRESHED; the rule hook's codes are ERR_ or
// WARN_, so it ships as WARN_. The adopted-key advisory of the same section reads deployments,
// so it is a delivery-pack rule (WARN_ADOPTED_KEY_UNNAMED), not one of these.

import type { MetaData } from "../../shared/meta-data.js";
import type { MetaRoot } from "../../shared/meta-root.js";
import type { ModelRule, ModelRuleFinding } from "../../model-rules.js";
import { lookupReference } from "../../loader/symbol-table.js";
import { packageOfResolutionKey } from "../../naming.js";
import { TYPE_API, TYPE_CREDENTIAL, TYPE_FIELD, TYPE_OBJECT, TYPE_SOURCE, TYPE_OPERATION } from "../../shared/base-types.js";
import {
  API_SUBTYPE_BATCH,
  API_SUBTYPE_EVENTING,
  AVAILABLE_BY_PATTERNS,
  FREQUENCIES,
  FREQUENCY_DAILY,
  FREQUENCY_HOURLY,
  FREQUENCY_MONTHLY,
  FREQUENCY_WEEKLY,
  OPERATION_ATTR_AVAILABLE_BY,
  OPERATION_ATTR_FREQUENCY,
  OPERATION_ATTR_OUTPUT_REF,
  OPERATION_SUBTYPE_EXPORT,
  OPERATION_SUBTYPE_IMPORT,
  type Frequency,
} from "../api/api-constants.js";
import {
  APP_ATTR_EXTRACTS,
  APP_ATTR_ON_EVENTS,
  APP_ATTR_ON_FILES,
  APP_ATTR_ON_MESSAGES,
  APP_ATTR_PROVIDES,
  APP_ATTR_RUNS_AS,
  APP_ATTR_SCHEDULE,
  APP_ATTR_TIME_ZONE,
  APP_SUBTYPE_CLIENT,
  APP_SUBTYPE_JOB,
  APP_SUBTYPE_SERVICE,
  GRANT_ACCESS_CONSUME,
  GRANT_ACCESS_MANAGE,
  GRANT_ACCESS_OWNER,
  GRANT_ACCESS_READ,
  GRANT_ACCESS_READ_WRITE,
  GRANT_ATTR_ACCESS,
  GRANT_ATTR_API,
  GRANT_ATTR_CREDENTIAL,
  GRANT_ATTR_MAINTAIN,
  GRANT_ATTR_OPERATIONS,
  GRANT_ATTR_RESOURCE,
  GRANT_ATTR_SCHEMA,
  GRANT_SUBTYPE_API,
  GRANT_SUBTYPE_OBJECT_STORE,
  GRANT_SUBTYPE_QUEUE,
  GRANT_SUBTYPE_RDB,
  GRANT_SUBTYPE_STREAM,
  RESOURCE_ATTR_CARRIES,
  ROLE_ATTR_CREDENTIAL,
  ROLE_ATTR_MEMBER_OF,
  TYPE_APP,
  TYPE_GRANT,
  TYPE_RESOURCE,
  TYPE_ROLE,
  TYPE_SYSTEM,
} from "./systems-constants.js";
import { readCron, type Cron } from "./cron.js";
import {
  SOURCE_ATTR_KIND,
  SOURCE_ATTR_RESOURCE,
  SOURCE_ATTR_SCHEMA,
  SOURCE_KIND_MATERIALIZED_VIEW,
  SOURCE_SUBTYPE_RDB,
} from "../../persistence/source/source-constants.js";

// ---------------------------------------------------------------------------
// Codes and rule ids
// ---------------------------------------------------------------------------

/** An API declared in the own sources that no app provides. */
export const ERR_API_NO_PROVIDER = "ERR_API_NO_PROVIDER";
/** An API declared in the own sources that two or more apps provide. */
export const ERR_API_TWO_PROVIDERS = "ERR_API_TWO_PROVIDERS";
/** An eventing or batch API an own app provides that no resource, or several, of its system carry. */
export const ERR_API_NOT_CARRIED = "ERR_API_NOT_CARRIED";
/** A job extracts an object from a resource its role holds no grant on. */
export const ERR_EXTRACT_NOT_GRANTED = "ERR_EXTRACT_NOT_GRANTED";
/** A job extracts a materialized view its role may not refresh. */
export const WARN_MATVIEW_NEVER_REFRESHED = "WARN_MATVIEW_NEVER_REFRESHED";
/** An export of an API a job provides promises a field the extracted object lacks or types otherwise. */
export const ERR_EXTRACT_SHAPE_MISMATCH = "ERR_EXTRACT_SHAPE_MISMATCH";
/** A job's schedule cannot keep the frequency or the time an export or import of its API promises. */
export const ERR_SCHEDULE_BREAKS_PROMISE = "ERR_SCHEDULE_BREAKS_PROMISE";
/** An `app.client` runs as a role that holds a grant on a backing resource (database, bucket, cache, etc.). */
export const ERR_CLIENT_STORE_GRANT = "ERR_CLIENT_STORE_GRANT";
/** An `app.service` runs as a role that holds `grant.rdb @access: owner`. */
export const WARN_SERVICE_RUNS_AS_OWNER = "WARN_SERVICE_RUNS_AS_OWNER";
/** A declared credential is presented by two or more distinct roles of its system. */
export const WARN_CREDENTIAL_SHARED = "WARN_CREDENTIAL_SHARED";
/** A `grant.api` omits `@operations` on an API that declares more than one operation. */
export const WARN_GRANT_ALL_OPERATIONS = "WARN_GRANT_ALL_OPERATIONS";
/** A job declares a trigger (@onMessages, @onEvents or @onFiles) without the grant that lets its role consume or read the target. */
export const ERR_TRIGGER_NOT_GRANTED = "ERR_TRIGGER_NOT_GRANTED";

export const SYSTEMS_RULE_APIS = "apis";
export const SYSTEMS_RULE_EXTRACTS = "extracts";
export const SYSTEMS_RULE_SCHEDULES = "schedules";
export const SYSTEMS_RULE_SECURITY = "security";
export const SYSTEMS_RULE_TRIGGERS = "triggers";


// ---------------------------------------------------------------------------
// Reading the model
// ---------------------------------------------------------------------------

/** The string entries of a string or string-array attribute (absent: none). */
function refList(node: MetaData, attr: string): string[] {
  // ADR-0039: resolving, so an inherited value counts.
  const raw = node.attr(attr);
  if (typeof raw === "string") return raw === "" ? [] : [raw];
  return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
}

function stringAttr(node: MetaData, attr: string): string | undefined {
  const raw = node.attr(attr);
  return typeof raw === "string" && raw !== "" ? raw : undefined;
}

/** The node `ref`, a value of `from`'s `attr`, names among nodes of `type`; undefined otherwise. */
function resolve(from: MetaData, attr: string, ref: string, type: string): MetaData | undefined {
  const found = lookupReference(from, attr, ref, { targetType: type });
  if (found.ambiguous !== undefined) return undefined;
  const node = found.path?.[found.path.length - 1];
  return node?.type === type ? node : undefined;
}

/** The first value of `attr` on `from`, resolved to a node of `type`. */
function resolveFirst(from: MetaData, attr: string, type: string): MetaData | undefined {
  const ref = refList(from, attr)[0];
  return ref === undefined ? undefined : resolve(from, attr, ref, type);
}

/** Every value of `attr` on `from` that resolves to a node of `type`, in order, each once. */
function resolveAll(from: MetaData, attr: string, type: string): MetaData[] {
  const out: MetaData[] = [];
  for (const ref of refList(from, attr)) {
    const node = resolve(from, attr, ref, type);
    if (node !== undefined && !out.includes(node)) out.push(node);
  }
  return out;
}

/** The top-level node `node` sits under. */
function topLevelOf(node: MetaData): MetaData {
  let n = node;
  while (n.parent !== undefined && n.parent.parent !== undefined) n = n.parent;
  return n;
}

/**
 * Whether a top-level node is the repository's own: its package is owned by no dependency, and
 * it is not declared only in reference sources.
 */
export function isOwnTopLevel(root: MetaRoot, top: MetaData): boolean {
  const key = top.resolutionKey();
  return !root.importedPackages.has(packageOfResolutionKey(key)) && !root.referenceNodes.has(key);
}

function isOwn(root: MetaRoot, node: MetaData): boolean {
  return isOwnTopLevel(root, topLevelOf(node));
}

/** Every top-level node of the model, in load order. */
function topLevel(root: MetaRoot): readonly MetaData[] {
  // ADR-0039: own — the metadata root has no super chain, so its own children are its nodes.
  return root.ownChildren();
}

/** Every system of the model, in load order. */
function systems(root: MetaRoot): MetaData[] {
  return topLevel(root).filter((n) => n.type === TYPE_SYSTEM);
}

/** A system's children of `type`. ADR-0039: resolving, the system's effective members. */
function membersOf(system: MetaData, type: string): MetaData[] {
  return system.children().filter((c) => c.type === type);
}

/** How a node is named in a message: `pkg::System.child` under a system, else its resolution key. */
function address(node: MetaData): string {
  const top = topLevelOf(node);
  return node === top ? top.resolutionKey() : `${top.resolutionKey()}.${node.name}`;
}

function kind(node: MetaData): string {
  return `${node.type}.${node.subType}`;
}

function finding(severity: ModelRuleFinding["severity"], code: string, node: MetaData, message: string): ModelRuleFinding {
  return { severity, code, node, message };
}

// ---------------------------------------------------------------------------
// apis
// ---------------------------------------------------------------------------

/** The apps of the whole model that provide each API, in load order. */
function providersByApi(root: MetaRoot): Map<MetaData, MetaData[]> {
  const out = new Map<MetaData, MetaData[]>();
  for (const system of systems(root)) {
    for (const app of membersOf(system, TYPE_APP)) {
      for (const api of resolveAll(app, APP_ATTR_PROVIDES, TYPE_API)) {
        out.set(api, [...(out.get(api) ?? []), app]);
      }
    }
  }
  return out;
}

/** What carries an API of `subType`, for a message. */
function carrierWords(subType: string): string {
  return subType === API_SUBTYPE_BATCH ? "the resource.objectStore its files sit in" : "the resource.stream or resource.queue its events travel on";
}

export function* apisFindings(root: MetaRoot): Iterable<ModelRuleFinding> {
  if (!systems(root).some((s) => isOwn(root, s))) return;
  const providers = providersByApi(root);
  for (const api of topLevel(root)) {
    if (api.type !== TYPE_API || !isOwn(root, api)) continue;
    const apps = providers.get(api) ?? [];
    if (apps.length === 0) {
      yield finding(
        "error",
        ERR_API_NO_PROVIDER,
        api,
        `${kind(api)} "${api.resolutionKey()}" has no provider: no app names it in @${APP_ATTR_PROVIDES}. Add it to the @${APP_ATTR_PROVIDES} of the app that serves it.`,
      );
    } else if (apps.length > 1) {
      yield finding(
        "error",
        ERR_API_TWO_PROVIDERS,
        api,
        `${kind(api)} "${api.resolutionKey()}" has ${apps.length} providers (${apps.map(address).join(", ")}); an API has one. Remove it from the @${APP_ATTR_PROVIDES} of all but one.`,
      );
    }
  }
  for (const system of systems(root)) {
    if (!isOwn(root, system)) continue;
    const resources = membersOf(system, TYPE_RESOURCE);
    // A system that declares no resource is known only by its contract (a stub written for a
    // party that publishes no metadata): where it keeps its files and events is not modelled.
    if (resources.length === 0) continue;
    for (const app of membersOf(system, TYPE_APP)) {
      for (const api of resolveAll(app, APP_ATTR_PROVIDES, TYPE_API)) {
        if (api.subType !== API_SUBTYPE_EVENTING && api.subType !== API_SUBTYPE_BATCH) continue;
        const carriers = resources.filter((r) => resolveAll(r, RESOURCE_ATTR_CARRIES, TYPE_API).includes(api));
        if (carriers.length === 1) continue;
        const said =
          carriers.length === 0
            ? `no resource of system "${system.resolutionKey()}" carries it. Name it in the @${RESOURCE_ATTR_CARRIES} of ${carrierWords(api.subType)}.`
            : `${carriers.length} resources of system "${system.resolutionKey()}" carry it (${carriers.map(address).join(", ")}); one carries it. Remove it from the @${RESOURCE_ATTR_CARRIES} of all but one.`;
        yield finding("error", ERR_API_NOT_CARRIED, app, `app "${address(app)}" provides ${kind(api)} "${api.resolutionKey()}", and ${said}`);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// extracts
// ---------------------------------------------------------------------------

/** The jobs of the own systems, in load order. */
function ownJobs(root: MetaRoot): MetaData[] {
  return systems(root)
    .filter((s) => isOwn(root, s))
    .flatMap((s) => membersOf(s, TYPE_APP).filter((a) => a.subType === APP_SUBTYPE_JOB));
}

/** The first source of `object` that names a resource, with that resource. */
function sourceResource(object: MetaData): { source: MetaData; resource: MetaData } | undefined {
  // ADR-0039: resolving, the object's effective sources.
  for (const source of object.children().filter((c) => c.type === TYPE_SOURCE)) {
    const resource = resolveFirst(source, SOURCE_ATTR_RESOURCE, TYPE_RESOURCE);
    if (resource !== undefined) return { source, resource };
  }
  return undefined;
}

/** `role` and every group it belongs to, directly or through other groups, each once. */
function rolesHeldBy(role: MetaData, seen: MetaData[] = []): MetaData[] {
  if (seen.includes(role)) return seen;
  seen.push(role);
  for (const group of resolveAll(role, ROLE_ATTR_MEMBER_OF, TYPE_ROLE)) rolesHeldBy(group, seen);
  return seen;
}

/** The grants of `role` (and of its groups) on `resource` that cover `source`'s schema (a grant with no schema covers every one). */
function grantsCovering(role: MetaData, resource: MetaData, source: MetaData): MetaData[] {
  const schema = stringAttr(source, SOURCE_ATTR_SCHEMA);
  // ADR-0039: resolving, the grants each role effectively holds.
  return rolesHeldBy(role).flatMap((r) => r.children()).filter((g) => {
    if (g.type !== TYPE_GRANT || g.subType === GRANT_SUBTYPE_API) return false;
    if (resolveFirst(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE) !== resource) return false;
    if (g.subType !== GRANT_SUBTYPE_RDB) return true;
    const granted = stringAttr(g, GRANT_ATTR_SCHEMA);
    return granted === undefined || granted === schema;
  });
}

/** A field's shape, for comparison and messages: its subtype, with `[]` when it is an array. */
function shape(field: MetaData): string {
  return `${field.subType}${field.resolvedIsArray() ? "[]" : ""}`;
}

/** The fields of `object`, by name. ADR-0039: resolving, so inherited fields count. */
function fieldsByName(object: MetaData): Map<string, MetaData> {
  return new Map(object.children().filter((c) => c.type === TYPE_FIELD).map((f) => [f.name, f]));
}

function* checkGrantAndRefresh(job: MetaData, object: MetaData): Iterable<ModelRuleFinding> {
  const role = resolveFirst(job, APP_ATTR_RUNS_AS, TYPE_ROLE);
  const found = sourceResource(object);
  if (role === undefined || found === undefined) return;
  const { source, resource } = found;
  const grants = grantsCovering(role, resource, source);
  const schema = stringAttr(source, SOURCE_ATTR_SCHEMA);
  const where = `resource "${address(resource)}"${schema === undefined ? "" : ` (schema ${schema})`}`;
  if (grants.length === 0) {
    yield finding(
      "error",
      ERR_EXTRACT_NOT_GRANTED,
      job,
      `job "${address(job)}" extracts "${object.resolutionKey()}" from ${where}, and its role "${address(role)}" holds no grant on it. Add a grant.${resource.subType} on it to role "${address(role)}".`,
    );
    return;
  }
  if (source.subType !== SOURCE_SUBTYPE_RDB || stringAttr(source, SOURCE_ATTR_KIND) !== SOURCE_KIND_MATERIALIZED_VIEW) return;
  const refreshes = grants.some((g) => g.attr(GRANT_ATTR_MAINTAIN) === true || g.attr(GRANT_ATTR_ACCESS) === GRANT_ACCESS_OWNER);
  if (!refreshes) {
    yield finding(
      "warn",
      WARN_MATVIEW_NEVER_REFRESHED,
      job,
      `job "${address(job)}" extracts the materialized view "${object.resolutionKey()}", and its role "${address(role)}" may not refresh it (no grant on ${where} with @${GRANT_ATTR_MAINTAIN}: true or @${GRANT_ATTR_ACCESS}: ${GRANT_ACCESS_OWNER}), so the job reads it as last refreshed. Add @${GRANT_ATTR_MAINTAIN}: true to the grant if the job should refresh it first.`,
    );
  }
}

function* checkShapes(job: MetaData, object: MetaData): Iterable<ModelRuleFinding> {
  const have = fieldsByName(object);
  for (const api of resolveAll(job, APP_ATTR_PROVIDES, TYPE_API)) {
    if (api.subType !== API_SUBTYPE_BATCH) continue;
    // ADR-0039: resolving, the API's effective operations.
    for (const op of api.children().filter((c) => c.type === TYPE_OPERATION && c.subType === OPERATION_SUBTYPE_EXPORT)) {
      const promised = resolveFirst(op, OPERATION_ATTR_OUTPUT_REF, TYPE_OBJECT);
      if (promised === undefined) continue;
      for (const want of fieldsByName(promised).values()) {
        const got = have.get(want.name);
        if (got !== undefined && shape(got) === shape(want)) continue;
        yield finding(
          "error",
          ERR_EXTRACT_SHAPE_MISMATCH,
          job,
          `job "${address(job)}" extracts "${object.resolutionKey()}" for export "${api.resolutionKey()}.${op.name}", which promises field "${want.name}" (${shape(want)}); "${object.resolutionKey()}" ${got === undefined ? "has no such field" : `has it as ${shape(got)}`}.`,
        );
      }
    }
  }
}

export function* extractsFindings(root: MetaRoot): Iterable<ModelRuleFinding> {
  for (const job of ownJobs(root)) {
    const object = resolveFirst(job, APP_ATTR_EXTRACTS, TYPE_OBJECT);
    if (object === undefined) continue;
    yield* checkGrantAndRefresh(job, object);
    yield* checkShapes(job, object);
  }
}

// ---------------------------------------------------------------------------
// schedules
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;
/** The span every period is judged over: two whole years, one of them a leap year, so every
 *  weekday falls on every date and every month length occurs. */
const SPAN_START = Date.UTC(2027, 0, 1);
const SPAN_END = Date.UTC(2029, 0, 1);
const WEEKDAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

/** One stretch of one day, in minutes from midnight, both ends included. */
interface Stretch {
  readonly day: number;
  readonly from: number;
  readonly to: number;
}

/** ISO weekday: 1 (Monday) to 7 (Sunday). */
function isoWeekday(day: number): number {
  return new Date(day).getUTCDay() || 7;
}

/** Whether the cron runs on `day`: both day fields restricted means either may match (cron's rule). */
function runsOnDay(c: Cron, day: number): boolean {
  const d = new Date(day);
  if (c.month !== undefined && !c.month.includes(d.getUTCMonth() + 1)) return false;
  const byDate = c.day === undefined || c.day.includes(d.getUTCDate());
  const byWeekday = c.weekday === undefined || c.weekday.includes(isoWeekday(day));
  return c.day !== undefined && c.weekday !== undefined ? byDate || byWeekday : byDate && byWeekday;
}

function runsWithin(c: Cron, s: Stretch): boolean {
  if (!runsOnDay(c, s.day)) return false;
  for (let h = Math.floor(s.from / 60); h <= Math.floor(s.to / 60); h++) {
    if (c.hour !== undefined && !c.hour.includes(h)) continue;
    for (let m = 0; m < 60; m++) {
      if (c.minute !== undefined && !c.minute.includes(m)) continue;
      const t = h * 60 + m;
      if (t >= s.from && t <= s.to) return true;
    }
  }
  return false;
}

/** Hours and minutes of `HH:MM`, as minutes from midnight. */
function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h! * 60 + m!;
}

/**
 * Each period of `frequency` in the span, as the stretches a run must fall in: the whole period,
 * or, with `by`, the period's start up to that time. Hourly and daily windows lie in one day;
 * weekly and monthly ones may cover several.
 */
function windows(frequency: Frequency, by: string | undefined): Stretch[][] {
  const out: Stretch[][] = [];
  const fullDays = (first: number, count: number): Stretch[] =>
    Array.from({ length: count }, (_, i) => ({ day: first + i * DAY_MS, from: 0, to: 1439 }));
  for (let day = SPAN_START; day < SPAN_END; day += DAY_MS) {
    const d = new Date(day);
    if (frequency === FREQUENCY_HOURLY) {
      const minute = by === undefined ? 59 : Number(by.slice(1));
      for (let h = 0; h < 24; h++) out.push([{ day, from: h * 60, to: h * 60 + minute }]);
    } else if (frequency === FREQUENCY_DAILY) {
      out.push([{ day, from: 0, to: by === undefined ? 1439 : minutesOf(by) }]);
    } else if (frequency === FREQUENCY_WEEKLY) {
      if (isoWeekday(day) !== 1 || day + 7 * DAY_MS > SPAN_END) continue;
      if (by === undefined) {
        out.push(fullDays(day, 7));
      } else {
        const [name, time] = by.split(" ");
        const offset = WEEKDAY_NAMES.indexOf(name as (typeof WEEKDAY_NAMES)[number]);
        out.push([...fullDays(day, offset), { day: day + offset * DAY_MS, from: 0, to: minutesOf(time!) }]);
      }
    } else if (frequency === FREQUENCY_MONTHLY) {
      if (d.getUTCDate() !== 1) continue;
      const length = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).getTime() / DAY_MS - day / DAY_MS;
      if (by === undefined) {
        out.push(fullDays(day, length));
      } else {
        const [date, time] = by.split(" ");
        const offset = Number(date) - 1;
        out.push([...fullDays(day, offset), { day: day + offset * DAY_MS, from: 0, to: minutesOf(time!) }]);
      }
    }
  }
  return out;
}

/** A period's name in a message: "hour", "day", "week" or "month". */
const PERIOD: Readonly<Record<Frequency, string>> = {
  [FREQUENCY_HOURLY]: "hour",
  [FREQUENCY_DAILY]: "day",
  [FREQUENCY_WEEKLY]: "week (Monday to Sunday, UTC)",
  [FREQUENCY_MONTHLY]: "month",
};

/** Why `cron` cannot keep `frequency` (by `by`), or undefined when it can. */
function breach(cron: Cron, frequency: Frequency, by: string | undefined): string | undefined {
  const keeps = (ws: Stretch[][]): boolean => ws.every((w) => w.some((s) => runsWithin(cron, s)));
  if (!keeps(windows(frequency, undefined))) return `it does not run every ${PERIOD[frequency]}`;
  if (by !== undefined && !keeps(windows(frequency, by))) return `it does not run by ${by} every ${PERIOD[frequency]}`;
  return undefined;
}

/** The default time zone of a scheduled job when `@timeZone` is absent. */
const UTC_TIME_ZONE = "UTC";

export function* schedulesFindings(root: MetaRoot): Iterable<ModelRuleFinding> {
  for (const job of ownJobs(root)) {
    const schedule = stringAttr(job, APP_ATTR_SCHEDULE);
    if (schedule === undefined) continue;
    const cron = readCron(schedule);
    // A schedule with no one meaning is not judged: the platform packs refuse it with the reason.
    if ("why" in cron) continue;
    const zone = stringAttr(job, APP_ATTR_TIME_ZONE);
    // An export's @availableBy is a UTC time and is not judged against a schedule in another zone (ADR-0070).
    const utc = zone === undefined || zone === UTC_TIME_ZONE;
    for (const api of resolveAll(job, APP_ATTR_PROVIDES, TYPE_API)) {
      if (api.subType !== API_SUBTYPE_BATCH) continue;
      // ADR-0039: resolving, the API's effective operations.
      for (const op of api.children().filter((c) => c.type === TYPE_OPERATION)) {
        if (op.subType !== OPERATION_SUBTYPE_EXPORT && op.subType !== OPERATION_SUBTYPE_IMPORT) continue;
        const frequency = stringAttr(op, OPERATION_ATTR_FREQUENCY);
        if (frequency === undefined || !(FREQUENCIES as readonly string[]).includes(frequency)) continue;
        const f = frequency as Frequency;
        const raw = op.subType === OPERATION_SUBTYPE_EXPORT ? stringAttr(op, OPERATION_ATTR_AVAILABLE_BY) : undefined;
        // A malformed @availableBy is the loader's to refuse; here it is read only in its own form.
        const by = utc && raw !== undefined && AVAILABLE_BY_PATTERNS[f].test(raw) ? raw : undefined;
        const why = breach(cron, f, by);
        if (why === undefined) continue;
        const promise =
          op.subType === OPERATION_SUBTYPE_EXPORT
            ? `export "${api.resolutionKey()}.${op.name}" promises a file ${f}${by === undefined ? "" : `, by ${by} UTC`}`
            : `import "${api.resolutionKey()}.${op.name}" expects a file ${f}`;
        yield finding(
          "error",
          ERR_SCHEDULE_BREAKS_PROMISE,
          job,
          `job "${address(job)}" runs on "${schedule}", and ${promise}: ${why}. Change the schedule or the promise.`,
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// security
// ---------------------------------------------------------------------------

/** Every grant (resolving, ADR-0039) held by `role` or any group it belongs to via `@memberOf`. */
function heldGrants(role: MetaData): MetaData[] {
  return rolesHeldBy(role).flatMap((r) => r.children().filter((c) => c.type === TYPE_GRANT));
}

/** Distinct declared credentials `role` presents directly (`role @credential`) or on any `grant.api`. */
function presentedCredentials(role: MetaData): MetaData[] {
  const out: MetaData[] = [];
  const add = (c: MetaData | undefined): void => {
    if (c !== undefined && !out.includes(c)) out.push(c);
  };
  add(resolveFirst(role, ROLE_ATTR_CREDENTIAL, TYPE_CREDENTIAL));
  // ADR-0039: resolving, the grants the role effectively holds.
  for (const g of role.children()) {
    if (g.type === TYPE_GRANT && g.subType === GRANT_SUBTYPE_API) {
      add(resolveFirst(g, GRANT_ATTR_CREDENTIAL, TYPE_CREDENTIAL));
    }
  }
  return out;
}

export function* securityFindings(root: MetaRoot): Iterable<ModelRuleFinding> {
  for (const system of systems(root)) {
    if (!isOwn(root, system)) continue;
    const apps = membersOf(system, TYPE_APP);
    const roles = membersOf(system, TYPE_ROLE);

    // 1. A browser/device client must not hold a direct grant on a backing resource.
    for (const app of apps) {
      if (app.subType !== APP_SUBTYPE_CLIENT) continue;
      const role = resolveFirst(app, APP_ATTR_RUNS_AS, TYPE_ROLE);
      if (role === undefined) continue;
      for (const g of heldGrants(role)) {
        if (g.subType === GRANT_SUBTYPE_API) continue;
        const resource = resolveFirst(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE);
        if (resource === undefined) continue;
        yield finding(
          "error",
          ERR_CLIENT_STORE_GRANT,
          app,
          `client app "${address(app)}" runs as role "${address(role)}", which holds a ${kind(g)} on resource "${address(resource)}". A browser or device client cannot safely hold a store credential; remove the resource grant and call a service API with grant.api instead.`,
        );
      }
    }

    // 2. A long-running service should not run as a schema owner.
    for (const app of apps) {
      if (app.subType !== APP_SUBTYPE_SERVICE) continue;
      const role = resolveFirst(app, APP_ATTR_RUNS_AS, TYPE_ROLE);
      if (role === undefined) continue;
      for (const g of heldGrants(role)) {
        if (g.subType !== GRANT_SUBTYPE_RDB || g.attr(GRANT_ATTR_ACCESS) !== GRANT_ACCESS_OWNER) continue;
        const resource = resolveFirst(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE);
        if (resource === undefined) continue;
        const schema = stringAttr(g, GRANT_ATTR_SCHEMA);
        const where = `resource "${address(resource)}"${schema === undefined ? "" : ` (schema ${schema})`}`;
        yield finding(
          "warn",
          WARN_SERVICE_RUNS_AS_OWNER,
          app,
          `service "${address(app)}" runs as role "${address(role)}", which holds @${GRANT_ATTR_ACCESS}: ${GRANT_ACCESS_OWNER} on ${where}. A running service should hold readWrite or read; keep @${GRANT_ATTR_ACCESS}: ${GRANT_ACCESS_OWNER} on a separate migration role.`,
        );
      }
    }

    // 3. A declared credential shared by two or more distinct roles.
    const holdersByCredential = new Map<MetaData, MetaData[]>();
    for (const role of roles) {
      for (const cred of presentedCredentials(role)) {
        holdersByCredential.set(cred, [...(holdersByCredential.get(cred) ?? []), role]);
      }
    }
    for (const cred of membersOf(system, TYPE_CREDENTIAL)) {
      const holders = holdersByCredential.get(cred) ?? [];
      if (holders.length <= 1) continue;
      yield finding(
        "warn",
        WARN_CREDENTIAL_SHARED,
        cred,
        `credential "${address(cred)}" is shared by ${holders.length} roles (${holders.map(address).join(", ")}). Give each identity its own credential so one can be rotated or revoked without affecting the others.`,
      );
    }

    // 4. A grant.api omitting @operations on an API with more than one operation.
    for (const role of roles) {
      // ADR-0039: resolving, the grants the role effectively holds.
      for (const g of role.children()) {
        if (g.type !== TYPE_GRANT || g.subType !== GRANT_SUBTYPE_API) continue;
        if (refList(g, GRANT_ATTR_OPERATIONS).length > 0) continue;
        const api = resolveFirst(g, GRANT_ATTR_API, TYPE_API);
        if (api === undefined) continue;
        // ADR-0039: resolving, the API's effective operations.
        const ops = api.children().filter((c) => c.type === TYPE_OPERATION);
        if (ops.length <= 1) continue;
        yield finding(
          "warn",
          WARN_GRANT_ALL_OPERATIONS,
          role,
          `role "${address(role)}" holds a grant.api on "${api.resolutionKey()}" with no @${GRANT_ATTR_OPERATIONS}, granting all ${ops.length} operations. List the operations this role needs in @${GRANT_ATTR_OPERATIONS}.`,
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// triggers
// ---------------------------------------------------------------------------

const OBJECT_STORE_READ_ACCESSES: readonly string[] = [GRANT_ACCESS_READ, GRANT_ACCESS_READ_WRITE, GRANT_ACCESS_MANAGE];

/** Every `(api, event)` pair named by `job`'s `@onEvents`, in order, each once. */
function resolveOnEvents(job: MetaData): { readonly api: MetaData; readonly event: MetaData }[] {
  const out: { readonly api: MetaData; readonly event: MetaData }[] = [];
  for (const ref of refList(job, APP_ATTR_ON_EVENTS)) {
    const found = lookupReference(job, APP_ATTR_ON_EVENTS, ref, { targetType: TYPE_OPERATION });
    if (found.ambiguous !== undefined || found.path === undefined || found.path.length < 2) continue;
    const api = found.path[found.path.length - 2]!;
    const event = found.path[found.path.length - 1]!;
    if (api.type !== TYPE_API || event.type !== TYPE_OPERATION) continue;
    if (!out.some((e) => e.api === api && e.event === event)) out.push({ api, event });
  }
  return out;
}

export function* triggersFindings(root: MetaRoot): Iterable<ModelRuleFinding> {
  for (const job of ownJobs(root)) {
    const queues = resolveAll(job, APP_ATTR_ON_MESSAGES, TYPE_RESOURCE);
    const events = resolveOnEvents(job);
    const stores = resolveAll(job, APP_ATTR_ON_FILES, TYPE_RESOURCE);
    if (queues.length === 0 && events.length === 0 && stores.length === 0) continue;

    const role = resolveFirst(job, APP_ATTR_RUNS_AS, TYPE_ROLE);
    const grants = role === undefined ? [] : heldGrants(role);

    for (const queue of queues) {
      const allowed = grants.some(
        (g) =>
          g.subType === GRANT_SUBTYPE_QUEUE &&
          resolveFirst(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE) === queue &&
          stringAttr(g, GRANT_ATTR_ACCESS) === GRANT_ACCESS_CONSUME,
      );
      if (allowed) continue;
      yield finding(
        "error",
        ERR_TRIGGER_NOT_GRANTED,
        job,
        role === undefined
          ? `job "${address(job)}" triggers on queue "${address(queue)}" (@${APP_ATTR_ON_MESSAGES}), and declares no @${APP_ATTR_RUNS_AS} role to consume it. Give the job a @${APP_ATTR_RUNS_AS} role holding grant.queue @${GRANT_ATTR_ACCESS}: ${GRANT_ACCESS_CONSUME} on "${address(queue)}".`
          : `job "${address(job)}" triggers on queue "${address(queue)}" (@${APP_ATTR_ON_MESSAGES}), and its role "${address(role)}" holds no grant.queue with @${GRANT_ATTR_ACCESS}: ${GRANT_ACCESS_CONSUME} on it. Add grant.queue @${GRANT_ATTR_ACCESS}: ${GRANT_ACCESS_CONSUME} on "${address(queue)}" to role "${address(role)}".`,
      );
    }

    for (const { api, event } of events) {
      const eventAddress = `${api.resolutionKey()}.${event.name}`;
      const viaApi = grants.some((g) => {
        if (g.subType !== GRANT_SUBTYPE_API) return false;
        if (resolveFirst(g, GRANT_ATTR_API, TYPE_API) !== api) return false;
        const ops = refList(g, GRANT_ATTR_OPERATIONS);
        return ops.length === 0 || ops.includes(event.name);
      });
      const viaCarrier = grants.some((g) => {
        if (g.subType !== GRANT_SUBTYPE_STREAM && g.subType !== GRANT_SUBTYPE_QUEUE) return false;
        if (stringAttr(g, GRANT_ATTR_ACCESS) !== GRANT_ACCESS_CONSUME) return false;
        const res = resolveFirst(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE);
        return res !== undefined && resolveAll(res, RESOURCE_ATTR_CARRIES, TYPE_API).includes(api);
      });
      if (viaApi || viaCarrier) continue;
      yield finding(
        "error",
        ERR_TRIGGER_NOT_GRANTED,
        job,
        role === undefined
          ? `job "${address(job)}" triggers on event "${eventAddress}" (@${APP_ATTR_ON_EVENTS}), and declares no @${APP_ATTR_RUNS_AS} role to consume it. Give the job a @${APP_ATTR_RUNS_AS} role holding a grant.api covering "${eventAddress}" or a consuming grant.stream / grant.queue on the resource carrying "${api.resolutionKey()}".`
          : `job "${address(job)}" triggers on event "${eventAddress}" (@${APP_ATTR_ON_EVENTS}), and its role "${address(role)}" holds no grant that consumes it. Add a grant.api covering "${eventAddress}" (or a grant.stream / grant.queue with @${GRANT_ATTR_ACCESS}: ${GRANT_ACCESS_CONSUME} on its carrying resource) to role "${address(role)}".`,
      );
    }

    for (const store of stores) {
      const allowed = grants.some((g) => {
        if (g.subType !== GRANT_SUBTYPE_OBJECT_STORE) return false;
        if (resolveFirst(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE) !== store) return false;
        const access = stringAttr(g, GRANT_ATTR_ACCESS);
        return access !== undefined && OBJECT_STORE_READ_ACCESSES.includes(access);
      });
      if (allowed) continue;
      yield finding(
        "error",
        ERR_TRIGGER_NOT_GRANTED,
        job,
        role === undefined
          ? `job "${address(job)}" triggers on object store "${address(store)}" (@${APP_ATTR_ON_FILES}), and declares no @${APP_ATTR_RUNS_AS} role to read it. Give the job a @${APP_ATTR_RUNS_AS} role holding grant.objectStore with read access on "${address(store)}".`
          : `job "${address(job)}" triggers on object store "${address(store)}" (@${APP_ATTR_ON_FILES}), and its role "${address(role)}" holds no grant.objectStore with read access (${OBJECT_STORE_READ_ACCESSES.join(", ")}) on it. Add a reading grant.objectStore on "${address(store)}" to role "${address(role)}".`,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// The rules the systems provider registers, in order
// ---------------------------------------------------------------------------

export const apisRule: ModelRule = {
  id: SYSTEMS_RULE_APIS,
  description:
    "ADR-0070: an API declared in this repository's own sources has exactly one provider, and an eventing or batch API an own app provides is carried by exactly one resource of its system.",
  check: (root) => [...apisFindings(root)],
};

export const extractsRule: ModelRule = {
  id: SYSTEMS_RULE_EXTRACTS,
  description:
    "ADR-0070: a job that extracts an object may read it, may refresh a materialized view it reads, and finds on it every field the exports of its API promise.",
  check: (root) => [...extractsFindings(root)],
};

export const schedulesRule: ModelRule = {
  id: SYSTEMS_RULE_SCHEDULES,
  description: "ADR-0070: a scheduled job runs often enough, and early enough, to keep each export and import of the batch APIs it provides.",
  check: (root) => [...schedulesFindings(root)],
};

export const securityRule: ModelRule = {
  id: SYSTEMS_RULE_SECURITY,
  description:
    "ADR-0070: a client app holds no backing-store grant, a running service does not own a database schema, a declared credential is not shared by two roles, and a grant.api over a multi-operation API names its operations.",
  check: (root) => [...securityFindings(root)],
};

export const triggersRule: ModelRule = {
  id: SYSTEMS_RULE_TRIGGERS,
  description:
    "ADR-0070 Amendment 9: a job with @onMessages, @onEvents or @onFiles runs as a role holding the grant that lets it consume or read each trigger target.",
  check: (root) => [...triggersFindings(root)],
};
