// What a `@renamedFrom` entry (ADR-0076) means for the things MetaObjects cannot rename.
//
// `meta migrate` renames the relational names: schemas, tables, views and columns. Everything
// else an old name reaches outside the repo keeps it: a topic, a key inside stored JSON, a
// permission somebody was granted. This check says so, once per entry, from the model alone.
// It never fails a build. `meta verify` and `meta migrate` both print it.
//
// TypeScript is the reference. Every port's `verify` implements it with the same codes, paths
// and message text, and `fixtures/renamed-from-check-conformance/` is the contract.
//
//   WARN_RENAMED_FROM_NOT_APPLIED   an entry for a marked attribute no tool here renames
//   WARN_RENAMED_FROM_STORED_JSON   a renamed field whose old name is a key in stored data
//   WARN_RENAMED_FROM_PERMISSION    a rename that changes a permission name the model derives

import {
  FIELD_ATTR_COLUMN,
  FIELD_ATTR_OBJECT_REF,
  FIELD_ATTR_STORAGE,
  API_GUARD_REQUIRED,
  RENAMED_FROM_KEY_NAME,
  SOURCE_ATTR_TABLE,
  SOURCE_ATTR_VIEW,
  SOURCE_ROLE_PRIMARY,
  SOURCE_SUBTYPE_DOCUMENT,
  SOURCE_SUBTYPE_SEARCH,
  STORAGE_FLATTENED,
  TYPE_FIELD,
  TYPE_OBJECT,
  TYPE_ORIGIN,
  TYPE_SOURCE,
  apiGuardOf,
  claimedTransitions,
  derivedCommandsOf,
  isRdbSource,
  isWritableSource,
  derivedPermissionName,
  packageOfResolutionKey,
  stripPackage,
  commandEntities,
  modelOperations,
  needsPermissionName,
  commandPermission,
  oldNamesOf,
  operationPermission,
  presentFullName,
  presentNamePath,
  refTarget,
  renamedFromEntries,
  resolveColumnName,
  resolveFlattenedColumnName,
  type MetaData,
  type RulesSettings,
} from "@metaobjectsdev/metadata";
import type { Diagnostic } from "./requirement-check.js";

export const WARN_RENAMED_FROM_NOT_APPLIED = "WARN_RENAMED_FROM_NOT_APPLIED";
export const WARN_RENAMED_FROM_STORED_JSON = "WARN_RENAMED_FROM_STORED_JSON";
export const WARN_RENAMED_FROM_PERMISSION = "WARN_RENAMED_FROM_PERMISSION";

/** The keys `meta migrate` renames, as `<type>.<attribute>` of a relational item. */
const MIGRATED_KEYS: ReadonlySet<string> = new Set([
  `${TYPE_FIELD}.${FIELD_ATTR_COLUMN}`,
  `${TYPE_SOURCE}.${SOURCE_ATTR_TABLE}`,
  `${TYPE_SOURCE}.${SOURCE_ATTR_VIEW}`,
]);

/** Stands for each of list, get, create, update and delete: one message for the five names. */
const EVERY_VERB = "<verb>";

/** Every advisory for the model's `@renamedFrom` entries, in model order within each code. */
export function checkRenames(root: MetaData, settings: Pick<RulesSettings, "lifecycleCommands">): Diagnostic[] {
  return [...notApplied(root), ...storedJson(root), ...movedPermissions(root, settings)];
}

function warn(code: string, path: string, message: string): Diagnostic {
  return { severity: "warn", code, path, message };
}

/** `"a"`, or `"a" or "b"`: the old names of one entry, each written once. */
function eitherOf(names: Iterable<string>): string {
  return [...new Set(names)].map((n) => `"${n}"`).join(" or ");
}

/** A node's address: its own when it has a name, else its owner's (a source is often unnamed). */
function addressOf(node: MetaData): string {
  const named = node.name === "" && node.parent !== undefined ? node.parent : node;
  return presentNamePath(named).join(".");
}

function formerSimpleNames(node: MetaData): string[] {
  // An entry that differs only in its owner leaves the item's own name as it was.
  return oldNamesOf(node, RENAMED_FROM_KEY_NAME).map((n) => n[n.length - 1]!).filter((n) => n !== node.name);
}

// ---------------------------------------------------------------------------
// A marked attribute whose store no tool here changes.
// ---------------------------------------------------------------------------

function notApplied(root: MetaData): Diagnostic[] {
  const found: Diagnostic[] = [];
  const visit = (node: MetaData): void => {
    for (const { key, oldNames } of renamedFromEntries(node)) {
      if (key === RENAMED_FROM_KEY_NAME || MIGRATED_KEYS.has(`${node.type}.${key}`)) continue;
      const now = presentFullName(node, key)?.join(".");
      const kind = `${node.type}.${node.subType}`;
      const article = /^[aeiou]/.test(kind) ? "an" : "a";
      const address = addressOf(node);
      found.push(warn(
        WARN_RENAMED_FROM_NOT_APPLIED,
        address,
        `${address} @${key} was renamed from ${eitherOf(oldNames.map((n) => n.join(".")))}` +
          `${now !== undefined ? ` to "${now}"` : ""}. ` +
          `MetaObjects has no tool that renames ${article} ${kind} @${key}. Nothing was changed.`,
      ));
    }
    // ADR-0039: own — an entry belongs to the node that declares it, and each is visited once.
    for (const child of node.ownChildren()) visit(child);
  };
  visit(root);
  return found;
}

// ---------------------------------------------------------------------------
// Stored JSON and documents, keyed by field name.
// ---------------------------------------------------------------------------

/** The value object a field holds, or undefined for a field that holds a plain value. */
function heldObject(field: MetaData): MetaData | undefined {
  const target = refTarget(field, FIELD_ATTR_OBJECT_REF);
  return target?.type === TYPE_OBJECT ? target : undefined;
}

function isFlattened(field: MetaData): boolean {
  // ADR-0039: resolving — @storage may be inherited through `extends`.
  return field.attr(FIELD_ATTR_STORAGE) === STORAGE_FLATTENED;
}

function fieldsOf(object: MetaData): MetaData[] {
  // ADR-0039: resolving — an inherited field is stored under its name too.
  return object.children().filter((c) => c.type === TYPE_FIELD);
}

/** A field an `origin` fills is read, never stored. */
function isDerivedField(field: MetaData): boolean {
  return field.children().some((c) => c.type === TYPE_ORIGIN);
}

/** `schema.table` of the one table an object is written to, or undefined when it has none. */
function tableOf(sources: readonly MetaData[]): string | undefined {
  const source = sources.find((s) => isWritableSource(s) && s.role === SOURCE_ROLE_PRIMARY);
  return source === undefined ? undefined : presentFullName(source, SOURCE_ATTR_TABLE)?.join(".");
}

function storedJson(root: MetaData): Diagnostic[] {
  // The renamed fields in the order they are met, each with every place that stores its name.
  const places = new Map<MetaData, Set<string>>();
  const keysIn = (object: MetaData, place: string, seen: Set<MetaData>): void => {
    if (seen.has(object)) return;
    seen.add(object);
    for (const field of fieldsOf(object)) {
      if (formerSimpleNames(field).length > 0) {
        const at = places.get(field);
        if (at === undefined) places.set(field, new Set([place]));
        else at.add(place);
      }
      const held = heldObject(field);
      if (held !== undefined) keysIn(held, place, seen);
    }
  };

  for (const object of root.children()) {
    if (object.type !== TYPE_OBJECT || object.isAbstract) continue;
    const sources = object.children().filter((c) => c.type === TYPE_SOURCE);
    for (const s of sources) {
      if (s.subType === SOURCE_SUBTYPE_DOCUMENT || s.subType === SOURCE_SUBTYPE_SEARCH) {
        keysIn(object, `${object.resolutionKey()} (source.${s.subType})`, new Set());
      }
    }
    const table = tableOf(sources);
    if (table === undefined) continue;
    for (const field of fieldsOf(object)) {
      const held = heldObject(field);
      if (held === undefined || isDerivedField(field)) continue;
      if (!isFlattened(field)) {
        keysIn(held, `${table}.${resolveColumnName(field)}`, new Set());
        continue;
      }
      // Each member of a flattened object is a column of its own, which `meta migrate` renames;
      // only a member that itself holds an object is stored as JSON.
      for (const member of fieldsOf(held)) {
        const inner = heldObject(member);
        if (inner === undefined) continue;
        keysIn(inner, `${table}.${resolveFlattenedColumnName(field, member)}`, new Set());
      }
    }
  }

  return [...places].map(([field, at]) => {
    const address = addressOf(field);
    return warn(
      WARN_RENAMED_FROM_STORED_JSON,
      address,
      `${address} was renamed from ${eitherOf(formerSimpleNames(field))} to "${field.name}". What is already stored ` +
        `keeps the old key, in: ${[...at].join(", ")}. MetaObjects does not rewrite stored data; rewrite those keys yourself.`,
    );
  });
}

// ---------------------------------------------------------------------------
// Permission names built from the names in the model.
// ---------------------------------------------------------------------------

/** The names an item was known by before its rename, or its present one when it was not renamed. */
function before(former: readonly string[], present: string): readonly string[] {
  return former.length > 0 ? former : [present];
}

/** The permission names `owner` (a root-level item) gave before, for the paths under it. */
function formerPermissions(owner: MetaData, paths: (ownerName: string) => readonly string[], now: string): string[] {
  const owners = oldNamesOf(owner, RENAMED_FROM_KEY_NAME).map((n) => n[0]!);
  const names = before(owners, presentNamePath(owner)[0]!).flatMap((fqn) => {
    const pkg = packageOfResolutionKey(fqn);
    return paths(stripPackage(fqn)).map((path) => (pkg === "" ? path : `${pkg}.${path}`));
  });
  return [...new Set(names)].filter((n) => n !== now);
}

function movedPermissions(root: MetaData, settings: Pick<RulesSettings, "lifecycleCommands">): Diagnostic[] {
  const found: Diagnostic[] = [];
  const report = (path: string, now: string | undefined, former: readonly string[], keep: string): void => {
    if (now === undefined || former.length === 0) return;
    found.push(warn(
      WARN_RENAMED_FROM_PERMISSION,
      path,
      `${path} now asks for permission "${now}", which was ${eitherOf(former)} before the rename. ` +
        `Grant the new name to everybody who holds the old one${keep}.`,
    ));
  };
  const orDeclare = ", or keep the old one with @permission";

  for (const op of modelOperations(root)) {
    const now = needsPermissionName(op) ? operationPermission(op) : undefined;
    if (now === undefined || op.parent === undefined) continue;
    report(addressOf(op), now, formerPermissions(op.parent, () => before(formerSimpleNames(op), op.name), now), orDeclare);
  }

  const claimed = claimedTransitions(root);
  for (const entity of commandEntities(root)) {
    for (const t of derivedCommandsOf(entity, claimed, settings)) {
      const now = needsPermissionName(t) ? commandPermission(entity, t) : undefined;
      if (now === undefined) continue;
      const paths = (name: string) => before(formerSimpleNames(t), t.name).map((n) => `${name}.${n}`);
      // Named by the concrete entity: a transition on a shared base gives each of them its own.
      const path = [entity.resolutionKey(), ...presentNamePath(t).slice(1)].join(".");
      report(path, now, formerPermissions(entity, paths, now), orDeclare);
    }
  }

  if (apiGuardOf(root) !== API_GUARD_REQUIRED) return found;
  for (const object of root.children()) {
    if (object.type !== TYPE_OBJECT || object.isAbstract || !object.children().some(isRdbSource)) continue;
    const verbs = (name: string) => [`${name}.${EVERY_VERB}`];
    const now = derivedPermissionName(object, verbs(object.name)[0]!);
    report(object.resolutionKey(), now, formerPermissions(object, verbs, now), "");
  }
  return found;
}
