// What the audit generator (`auditEvents()`) writes from: the packages whose generated service
// writes something, and for each object those writes touch, the fields an audit row may hold. The
// `audit` library (`library/audit`) declares the row. Everything that would leave the promise half
// kept is refused here, before a file is written: an audit table that generated code could change,
// a service with no write hook, a table one organisation could read another's rows from.

import {
  classifyTenancy,
  CONFIG_KEY_TENANCY,
  AUTO_SET_ON_UPDATE,
  FIELD_ATTR_AUTO_SET,
  FIELD_ATTR_OBJECT_REF,
  FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_MAP,
  isMetaObject,
  refTarget,
  tenancyOf,
  TENANT_CLASS_OWNED,
  type MetaData,
  type MetaField,
  type MetaObject,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import { hiddenFieldNames, isCredentialField, tphHierarchy } from "./api-surface.js";
import { isAppendOnlyObject } from "./append-only.js";
import { CodegenError } from "./errors.js";
import { flatSurfaceFields, isFlattenedObjectField } from "./flattened.js";
import type { GenContext } from "./generator.js";
import { packageToPath } from "./import-path.js";
import type { RenderContext } from "./render-context.js";
import { serviceModelOf, serviceRenderContext, serviceTypeName, type ServicePackage } from "./service-walk.js";
import { hasWritableRdbSource } from "./source-detect.js";

/** The generator's name in `meta gen --list` and `meta eject`. */
export const AUDIT_EVENTS_STABLE_NAME = "audit-events";
/** The object of the `audit` library whose rows the generated hook writes. */
export const AUDIT_ENTRY = "metaobjects::audit::AuditEntry";
/** The folder the generator writes in: at the target's root for what every package shares, and in
 *  each package's own directory for its hook, beside `service/` and `transport/`. */
export const AUDIT_DIR = "audit";
/** What every package's hook shares: the options, and the one insert. */
export const AUDIT_ENTRY_PATH = `${AUDIT_DIR}/entry.ts`;
const AUDIT_EVENTS_FILE = "events.ts";

/** The field of the audit row that holds the organisation. */
export const AUDIT_ORGANISATION_FIELD = "organisationId";
/** Every field the generated insert sets. */
const AUDIT_ENTRY_FIELDS = [
  "occurredAt",
  "actorKind",
  "actorId",
  AUDIT_ORGANISATION_FIELD,
  "objectName",
  "recordKey",
  "action",
  "operation",
  "valuesBefore",
  "valuesAfter",
  "reason",
] as const;
/** The width of `AuditEntry.objectName`: a longer name would fail every write of that object. */
const OBJECT_NAME_MAX = 200;

/** The members of a stored value object an audit row may hold, when it has one that is left out. */
export interface AuditShape {
  /** The column holds a map of them, by key. */
  readonly map: boolean;
  /** Each recorded member, with its own shape when that too has a member left out. */
  readonly members: Readonly<Record<string, AuditShape | undefined>>;
}

/** What an audit row holds of one object. */
export interface AuditedObject {
  /** Its full name, which is what the row says. */
  readonly name: string;
  /** The fields a row records, in model order. */
  readonly recorded: readonly string[];
  /** The stored fields a row never records. A change to one is noticed, and its value is not kept. */
  readonly leftOut: readonly string[];
  /** The fields the database layer stamps on every update: alone, they are no change. */
  readonly stamps: readonly string[];
  /** The recorded value-object columns with a member that is left out. */
  readonly nested: Readonly<Record<string, AuditShape>>;
}

/** One package's hook. */
export interface AuditPackage {
  readonly package: string;
  /** The service type's name without `Service`: `Purchasing`. */
  readonly stem: string;
  /** Where the hook goes, relative to the target. */
  readonly path: string;
  /** Each object the package's service writes, by the bare name its events carry. */
  readonly objects: ReadonlyMap<string, AuditedObject>;
  /** The declared commands on an object of another package, whose bare name could be one of ours. */
  readonly operations: ReadonlyMap<string, AuditedObject>;
}

export interface AuditEventsModel {
  readonly entry: MetaObject;
  /** The TypeScript type of the organisation's id. */
  readonly organisation: "number" | "string";
  /** The project sets `tenancy`, so each write says whose it is. */
  readonly tenancy: boolean;
  readonly packages: readonly AuditPackage[];
}

export interface AuditEventsOpts {
  /**
   * Fields an audit row never holds, besides the ones the model marks as a credential:
   * `"<package>::<Object>.<field>"`. Name every field that holds a secret the model does not mark,
   * such as the hash of a token. A field of a value object is left out wherever the value object
   * is stored. An entry on an abstract base covers every object that extends it.
   */
  omit?: readonly string[];
}

const fail = (message: string): never => {
  throw new CodegenError(`${AUDIT_EVENTS_STABLE_NAME}: ${message}`);
};

/** What the generator writes, or a refusal that says what to change. */
export function auditEventsModelOf(ctx: GenContext, opts: AuditEventsOpts = {}): AuditEventsModel {
  const root = ctx.loadedRoot;
  const entry = auditEntryOf(root, ctx.entityModuleCovers);
  const covers = servicesOf(ctx, entry);
  const omitted = omittedFields(root, opts.omit ?? []);
  const tenancy = tenancyOf(root) !== undefined;
  const organisation = organisationTypeOf(entry);
  const packages: AuditPackage[] = [];
  for (const pkg of serviceModelOf(root, { matches: covers })) {
    const hook = packageOf(pkg, root, omitted);
    if (hook === undefined) continue;
    if (pkg.tenantId !== undefined && pkg.tenantId !== organisation) {
      fail(
        `the tenant's key is a ${pkg.tenantId} and ${AUDIT_ENTRY}.${AUDIT_ORGANISATION_FIELD} holds a ${organisation}. ` +
          "Copy the library with `meta eject audit` and give the field the key's type.",
      );
    }
    packages.push(hook);
  }
  return { entry, organisation, tenancy, packages };
}

/** The render context of the generator's files: they import the service and the audit table, so they go to that target. */
export function auditEventsRenderContext(ctx: GenContext, runtimeImport: string | undefined): RenderContext {
  return serviceRenderContext(ctx, AUDIT_EVENTS_STABLE_NAME, runtimeImport);
}

/** The audit table, present, written by this run, append-only, and each row its organisation's. */
function auditEntryOf(root: MetaRoot, covered: GenContext["entityModuleCovers"]): MetaObject {
  const entry = root.findObject(AUDIT_ENTRY);
  if (entry === undefined || !hasWritableRdbSource(entry)) {
    return fail(`the model has no ${AUDIT_ENTRY} with a table. Add "audit/db" to "libraries" in .metaobjects/config.json.`);
  }
  const missing = AUDIT_ENTRY_FIELDS.filter((name) => entry.fields().every((f) => f.name !== name));
  if (missing.length > 0) fail(`${AUDIT_ENTRY} has no ${missing.join(", ")}, which the generated insert sets. Copy this generator with \`meta eject ${AUDIT_EVENTS_STABLE_NAME}\` to write another row.`);
  if (covered !== undefined && !covered(entry)) {
    fail(`no generator in this run emits the entity module of ${AUDIT_ENTRY}, which the hook writes through. Widen the entity-module generator's filter to include it.`);
  }
  if (!isAppendOnlyObject(entry)) {
    fail(
      `${AUDIT_ENTRY} is not marked @appendOnly: true, so generated code could change an audit row. ` +
        `Mark ${AUDIT_ENTRY} with \`appendOnly: true\` (the shipped \`audit\` library sets it by default).`,
    );
  }
  requireOwned(entry, root);
  return entry;
}

/** Under `tenancy`, each audit row must belong to one organisation, or one could read another's. */
function requireOwned(entry: MetaObject, root: MetaRoot): void {
  const tenancy = tenancyOf(root);
  if (tenancy === undefined) return;
  let owner: string | undefined;
  let why = "";
  try {
    const c = classifyTenancy(entry, root);
    owner = c?.kind === TENANT_CLASS_OWNED ? c.ownerField : undefined;
  } catch (e) {
    // An unclassified object: the message below says what classifies this one.
    why = ` (${e instanceof Error ? e.message : String(e)})`;
  }
  if (owner === AUDIT_ORGANISATION_FIELD) return;
  const overlay = {
    "object.entity": {
      name: "AuditEntry",
      overlay: true,
      children: [
        { "field.uuid": { name: AUDIT_ORGANISATION_FIELD, "@required": true } },
        { "identity.reference": { name: "organisation", "@fields": [AUDIT_ORGANISATION_FIELD], "@references": tenancy.tenant, "@enforce": false } },
      ],
    },
  };
  fail(
    `the project sets "${CONFIG_KEY_TENANCY}", and an audit row does not say which tenant owns it. ` +
      `Leave ${AUDIT_ENTRY} out of ${CONFIG_KEY_TENANCY}.shared and ${CONFIG_KEY_TENANCY}.sharedDefaults, and add this overlay in package metaobjects::audit: ${JSON.stringify(overlay)}${why}`,
  );
}

function organisationTypeOf(entry: MetaObject): "number" | "string" {
  const field = entry.fields().find((f) => f.name === AUDIT_ORGANISATION_FIELD);
  return field?.subType === FIELD_SUBTYPE_INT || field?.subType === FIELD_SUBTYPE_LONG ? "number" : "string";
}

/** Which objects the run's services cover, once each service is one the hook can join. */
function servicesOf(ctx: GenContext, entry: MetaObject): (obj: MetaObject) => boolean {
  const services = ctx.services ?? [];
  if (services.length === 0) {
    fail(
      "no generator in the config writes the services whose write hook it joins. Add serviceFile(). " +
        "If your own copy of the service generator is listed, it is older than this one: add `provides: { service: { interactiveTransactions: true, filter } }` beside its `name`, or eject it again.",
    );
  }
  if (services.some((s) => !s.interactiveTransactions)) {
    fail("the service generator runs with interactiveTransactions: false (Cloudflare D1), so its writes open no transaction and have no write hook. There is nothing an audit row could commit with.");
  }
  const covers = (obj: MetaObject): boolean => (ctx.entityModuleCovers?.(obj) ?? true) && services.some((s) => s.filter?.(obj) ?? true);
  if (covers(entry)) {
    fail(
      `the service covers ${AUDIT_ENTRY}, so its routes would offer a create and anyone allowed to call it could write an audit row. ` +
        `Leave it out of the service, routes, openapi, hook and form generators: filter: (e) => e.resolutionKey() !== "${AUDIT_ENTRY}". ` +
        "People read AuditRecord, which has no write.",
    );
  }
  return covers;
}

function packageOf(pkg: ServicePackage, root: MetaRoot, omitted: ReadonlySet<MetaField>): AuditPackage | undefined {
  const objects = new Map<string, AuditedObject>();
  const operations = new Map<string, AuditedObject>();
  for (const e of pkg.entities) {
    const writes = e.verbs.some((v) => v !== "list" && v !== "get" && !e.refusedVerbs.includes(v));
    if (writes || e.commands.length > 0) objects.set(e.obj.name, auditedObject(e.obj, root, omitted));
  }
  const commands = pkg.operations.filter((o) => o.kind === "command");
  const own = new Set(pkg.entities.map((e) => e.obj));
  for (const op of commands) {
    if (op.target === undefined) continue;
    const audited = auditedObject(op.target.obj, root, omitted);
    if (own.has(op.target.obj)) objects.set(op.target.obj.name, audited);
    else operations.set(op.name, audited);
  }
  if (objects.size === 0 && commands.length === 0) return undefined;
  const dir = packageToPath(pkg.package);
  return {
    package: pkg.package,
    stem: serviceTypeName(pkg.package).replace(/Service$/, ""),
    path: `${dir === "" ? "" : `${dir}/`}${AUDIT_DIR}/${AUDIT_EVENTS_FILE}`,
    objects,
    operations,
  };
}

/** The fields a row of `obj` may be recorded with. A list of what is recorded, so a field nobody considered is left out. */
function auditedObject(obj: MetaObject, root: MetaRoot, omitted: ReadonlySet<MetaField>): AuditedObject {
  const name = obj.resolutionKey();
  if (name.length > OBJECT_NAME_MAX) fail(`'${name}' is longer than the ${OBJECT_NAME_MAX} characters an audit row holds of an object's name.`);
  // Single-table types share one row, so a row of one may carry a column another declared.
  const hierarchy = tphHierarchy(obj, root);
  const secretModelNames = new Set(hierarchy.flatMap((o) => hiddenFieldNames(o, hierarchy)));
  const secret = new Set<string>();
  const fields = new Map<string, MetaField[]>();
  for (const o of hierarchy) {
    for (const key of omittedKeys(o, omitted)) secret.add(key);
    // A derived field is computed on read, and is no value of the row.
    for (const f of flatSurfaceFields(o)) {
      if (f.isDerived()) continue;
      const wire = f.effectiveJsonName;
      if (secretModelNames.has(f.name)) secret.add(wire);
      fields.set(wire, [...(fields.get(wire) ?? []), f]);
    }
  }
  const recorded = [...fields.keys()].filter((f) => !secret.has(f));
  const nested: Record<string, AuditShape> = {};
  for (const name of recorded) {
    for (const f of fields.get(name)!) {
      const shape = shapeOf(f, omitted, []);
      if (shape !== undefined) nested[name] = shape;
    }
  }
  return {
    name,
    recorded,
    leftOut: [...fields.keys()].filter((f) => secret.has(f)),
    stamps: recorded.filter((name) => fields.get(name)!.some((f) => f.attr(FIELD_ATTR_AUTO_SET) === AUTO_SET_ON_UPDATE)),
    nested,
  };
}

/** The keys of `obj`'s row that hold a field the project left out. */
function omittedKeys(obj: MetaObject, omitted: ReadonlySet<MetaField>): string[] {
  if (omitted.size === 0) return [];
  // ADR-0039: resolving, so a field declared on an abstract base is the declaration `omit` names.
  const flat = new Set(flatSurfaceFields(obj).map((f) => f.name));
  return obj.fields().flatMap((f) => {
    if (flat.has(f.name)) return omitted.has(f) ? [f.effectiveJsonName] : [];
    // A flattened value object: its members are the row's keys.
    const vo = valueObjectOf(f);
    if (vo === undefined) return [];
    return vo.fields().filter((m) => omitted.has(f) || omitted.has(m)).map((m) => flatKey(f, m));
  });
}

const flatKey = (field: MetaField, member: MetaField): string => `${field.name}${member.name.charAt(0).toUpperCase()}${member.name.slice(1)}`;

function valueObjectOf(field: MetaField): MetaObject | undefined {
  const target = refTarget(field, FIELD_ATTR_OBJECT_REF);
  return isMetaObject(target) ? target : undefined;
}

/** The shape a stored value object is recorded with, or undefined when nothing in it is left out. */
function shapeOf(field: MetaField, omitted: ReadonlySet<MetaField>, path: readonly MetaObject[]): AuditShape | undefined {
  const vo = valueObjectOf(field);
  if (vo === undefined || !hasLeftOut(vo, omitted, new Set())) return undefined;
  const inside = [...path, vo];
  const members: Record<string, AuditShape | undefined> = {};
  for (const m of vo.fields()) {
    if (omitted.has(m) || isCredentialField(m)) continue;
    const inner = valueObjectOf(m);
    // One that contains itself is recorded one level deep: its shape would have no end.
    if (inner !== undefined && inside.includes(inner) && hasLeftOut(inner, omitted, new Set())) continue;
    members[m.effectiveJsonName] = shapeOf(m, omitted, inside);
  }
  return { map: field.subType === FIELD_SUBTYPE_MAP, members };
}

function hasLeftOut(vo: MetaObject, omitted: ReadonlySet<MetaField>, seen: Set<MetaObject>): boolean {
  if (seen.has(vo)) return false;
  seen.add(vo);
  return vo.fields().some((m) => {
    if (omitted.has(m) || isCredentialField(m)) return true;
    const inner = valueObjectOf(m);
    return inner !== undefined && hasLeftOut(inner, omitted, seen);
  });
}

/** The field declarations the `omit` entries name. One that names nothing is refused: it protects nothing. */
function omittedFields(root: MetaRoot, omit: readonly string[]): ReadonlySet<MetaField> {
  const out = new Set<MetaField>();
  const objects = root.children().filter(isMetaObject);
  for (const entry of omit) {
    const dot = entry.lastIndexOf(".");
    const obj = dot <= 0 ? undefined : root.findObject(entry.slice(0, dot));
    if (obj === undefined) {
      return fail(`omit names '${entry}', and the model has no such object. Write "<package>::<Object>.<field>".`);
    }
    const name = entry.slice(dot + 1);
    // Every object that extends this one, or shares its table, has the same column.
    const related = new Set([...objects.filter((o) => o === obj || isDescendant(o, obj)), ...tphHierarchy(obj, root)]);
    let found = false;
    for (const o of related) {
      for (const f of o.fields()) {
        if (f.name === name) {
          out.add(f);
          found = true;
        } else if (isFlattenedObjectField(f)) {
          // The flat key names one member, here and wherever its value object is stored.
          for (const m of valueObjectOf(f)?.fields() ?? []) {
            if (flatKey(f, m) !== name) continue;
            out.add(m);
            found = true;
          }
        }
      }
    }
    if (!found) fail(`omit names '${entry}', and ${obj.resolutionKey()} has no such field. It has: ${flatSurfaceFields(obj).map((f) => f.name).join(", ")}.`);
  }
  // A field that extends one of them holds the same thing under another object.
  if (out.size > 0) {
    for (const f of objects.flatMap((o) => o.fields())) {
      if (superChain(f).some((s) => out.has(s as MetaField))) out.add(f);
    }
  }
  return out;
}

function isDescendant(obj: MetaObject, base: MetaObject): boolean {
  return superChain(obj).includes(base);
}

/** What `node` extends, nearest first. */
function superChain(node: MetaData): MetaData[] {
  const out: MetaData[] = [];
  for (let s = node.superData; s !== undefined; s = s.superData) out.push(s);
  return out;
}
