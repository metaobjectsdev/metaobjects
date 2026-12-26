// `meta verify` — the unlinked-copy lint: a field that restates another object's field and
// declares no link to it, so the copy keeps its old type, length and members when the first
// one changes.
//
// It prints in the `fields` section beside field-lint.ts and is muted with it. It has its own
// module because field-lint.ts's codes and fixtures are shared with every port's CLI, and this
// lint is TypeScript only.
//
// EVERY FINDING IS A WARNING, BY CONSTRUCTION: a name match is evidence of a copy, not proof.

import {
  FIELD_ATTR_MAX_LENGTH,
  FIELD_SUBTYPE_ENUM,
  FIELD_SUBTYPE_STRING,
  OBJECT_SUBTYPE_ENTITY,
  TEMPLATE_ATTR_PAYLOAD_REF,
  TEMPLATE_ATTR_RESPONSE_REF,
  TYPE_FIELD,
  TYPE_OBJECT,
  TYPE_ORIGIN,
  TYPE_TEMPLATE,
  refTarget,
  type MetaData,
} from "@metaobjectsdev/metadata";
import type { Diagnostic } from "./requirement-check.js";

/** A template's payload or reply object restates an entity field with no link to it. */
export const WARN_UNLINKED_FIELD_COPY = "WARN_UNLINKED_FIELD_COPY";
/** Three or more objects declare the same field name with differing `@maxLength`. */
export const WARN_FIELD_LENGTHS_DIFFER = "WARN_FIELD_LENGTHS_DIFFER";

/**
 * Names an object usually has for itself, so two objects sharing one says nothing about a copy.
 * The length rule skips them; the payload rule reports one only when a single entity has it.
 */
const EVERYDAY_NAMES: ReadonlySet<string> = new Set([
  "id", "name", "title", "label", "key", "code", "slug", "type", "kind", "status", "state",
  "description", "summary", "notes", "note", "text", "body", "content", "message", "reason",
  "value", "url", "path", "createdAt", "updatedAt", "createdBy", "updatedBy",
]);

const LENGTH_COPIES_MIN = 3;
const NAMED_MAX = 3;

const fieldsOf = (nodes: readonly MetaData[]): MetaData[] => nodes.filter((c) => c.type === TYPE_FIELD);

/** The fields an object declares itself, with no `extends` and no origin. */
function unlinkedFields(object: MetaData): MetaData[] {
  // OWN-ONLY (ADR-0039 sanctioned case): report each DECLARATION once, on the object that
  // declares it. A field the object inherits is linked by that inheritance.
  return fieldsOf(object.ownChildren()).filter(
    (f) => f.superRef === undefined && !f.children().some((c) => c.type === TYPE_ORIGIN),
  );
}

/** Same subtype, or text holding an enum's member: the copy that lost the member list. */
const couldCopy = (copy: MetaData, source: MetaData): boolean =>
  copy.subType === source.subType ||
  (copy.subType === FIELD_SUBTYPE_STRING && source.subType === FIELD_SUBTYPE_ENUM);

function listed(names: readonly string[]): string {
  const more = names.length - NAMED_MAX;
  return names.slice(0, NAMED_MAX).join(", ") + (more > 0 ? ` and ${more} more` : "");
}

/** Report the unlinked copies among the objects the project itself declares. */
export function lintCopiedFields(root: MetaData, imported?: (fqn: string) => boolean): Diagnostic[] {
  // OWN-ONLY (ADR-0039 sanctioned case): a root has no super, and its own children are the
  // declared objects and templates.
  const nodes = root.ownChildren();
  const objects = nodes.filter((n) => n.type === TYPE_OBJECT);
  const authored = objects.filter((o) => imported?.(o.resolutionKey()) !== true);
  return [...payloadCopies(nodes, objects, authored), ...differingLengths(authored)];
}

function payloadCopies(nodes: readonly MetaData[], objects: readonly MetaData[], authored: readonly MetaData[]): Diagnostic[] {
  const templateObjects = new Set<MetaData>();
  for (const template of nodes) {
    if (template.type !== TYPE_TEMPLATE) continue;
    for (const ref of [TEMPLATE_ATTR_PAYLOAD_REF, TEMPLATE_ATTR_RESPONSE_REF]) {
      const target = refTarget(template, ref);
      if (target !== undefined) templateObjects.add(target);
    }
  }
  const entities = objects.filter((o) => o.subType === OBJECT_SUBTYPE_ENTITY);
  const out: Diagnostic[] = [];
  for (const object of authored) {
    if (!templateObjects.has(object) || object.subType === OBJECT_SUBTYPE_ENTITY) continue;
    for (const field of unlinkedFields(object)) {
      // RESOLVING: an entity's inherited field is a field it has.
      const owners = entities.filter((e) =>
        fieldsOf(e.children()).some((f) => f.name === field.name && couldCopy(field, f)));
      if (owners.length === 0 || (owners.length > 1 && EVERYDAY_NAMES.has(field.name))) continue;
      const sources = owners.map((e) => `${e.name}.${field.name}`);
      out.push({
        severity: "warn",
        code: WARN_UNLINKED_FIELD_COPY,
        path: `${object.resolutionKey()}.${field.name}`,
        message:
          `a template reads ${object.name}, and its field ${JSON.stringify(field.name)} has the name of ` +
          `${listed(sources)} with no link to it. If it carries that value, declare extends: ` +
          `${JSON.stringify(sources[0])}, so its type, length and members follow the entity. If the ` +
          `caller computes it, leave it.`,
      });
    }
  }
  return out;
}

function differingLengths(authored: readonly MetaData[]): Diagnostic[] {
  const byName = new Map<string, { object: MetaData; length: number }[]>();
  for (const object of authored) {
    for (const field of unlinkedFields(object)) {
      const length = field.attr(FIELD_ATTR_MAX_LENGTH);
      if (typeof length !== "number" || EVERYDAY_NAMES.has(field.name)) continue;
      const copies = byName.get(field.name);
      if (copies === undefined) byName.set(field.name, [{ object, length }]);
      else copies.push({ object, length });
    }
  }
  const out: Diagnostic[] = [];
  for (const [name, copies] of byName) {
    if (copies.length < LENGTH_COPIES_MIN || new Set(copies.map((c) => c.length)).size === 1) continue;
    out.push({
      severity: "warn",
      code: WARN_FIELD_LENGTHS_DIFFER,
      path: `${copies[0]!.object.resolutionKey()}.${name}`,
      message:
        `${copies.length} objects each declare the field ${JSON.stringify(name)}, with differing @maxLength: ` +
        `${copies.map((c) => `${c.object.name} ${c.length}`).join(", ")}. If they hold the same value, ` +
        `declare it once and link the others to it with extends.`,
    });
  }
  return out;
}
