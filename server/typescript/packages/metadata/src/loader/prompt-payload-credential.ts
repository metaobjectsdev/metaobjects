// ERR_PROMPT_PAYLOAD_CREDENTIAL: a `template.prompt`'s payload may not reach a credential field.
//
// A prompt sends its payload to an LLM, so a credential anywhere in the payload is a credential
// sent out. The reach is typed links only, never a name or the prompt text:
//   - the payload's effective fields (inherited ones too);
//   - the objects a `field.object` / `field.map` holds, at any depth;
//   - the field a value is COPIED from: `origin.passthrough @from`, `origin.first @of`, and
//     `origin.aggregate` `min` / `max` / `collect` (and `sum` of a currency, which a report's read
//     model also treats as its source field). A whole object is copied member by member, by name.
// `origin.computed` and `origin.function` are not followed: `isNotNull(passwordHash)` is a fact
// about a secret, not the secret. Nor is an `avg`, a `count` or another `sum`.

import type { MetaData } from "../shared/meta-data.js";
import { TYPE_FIELD, TYPE_ORIGIN } from "../shared/base-types.js";
import { refTarget, splitChildTail } from "../naming-refs.js";
import { CHILD_REF_SEPARATOR } from "../shared/structural.js";
import { hasCredentialMark, isSecretField } from "../core/field/credential.js";
import { resolveFlattenedMember } from "../core/field/flattened-member.js";
import {
  FIELD_ATTR_OBJECT_REF,
  FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_MAP,
  FIELD_SUBTYPE_OBJECT,
} from "../core/field/field-constants.js";
import { OBJECT_SUBTYPE_VALUE } from "../core/object/object-constants.js";
import {
  AGG_COLLECT,
  ORIGIN_AGGREGATE_ATTR_AGG,
  ORIGIN_AGGREGATE_ATTR_OF,
  ORIGIN_FIRST_ATTR_OF,
  ORIGIN_PASSTHROUGH_ATTR_FROM,
  ORIGIN_SUBTYPE_AGGREGATE,
  ORIGIN_SUBTYPE_FIRST,
  ORIGIN_SUBTYPE_PASSTHROUGH,
} from "../persistence/origin/origin-constants.js";
import { AGG_MAX, AGG_MIN, AGG_SUM } from "../core/reporting/reporting-constants.js";
import { originFilterEntity } from "./validation-passes.js";

/** A field as one object has it; `embedding` when it is a member of a flattened value object. */
interface FieldOn {
  readonly owner: MetaData;
  readonly field: MetaData;
  readonly embedding?: MetaData;
}

/** A credential a payload reaches: the payload path that carries it, and `Object.field` it is. */
export interface ReachedCredential {
  readonly path: string;
  readonly credential: string;
}

/** The credentials `payload` reaches, in declaration order, each payload path once. */
export function credentialsReachedBy(payload: MetaData, root: MetaData): readonly ReachedCredential[] {
  const reached = new Map<string, string>();
  const seen: (readonly [MetaData, MetaData | undefined])[] = [];

  /** Walk `owner`'s fields; `copied` is the object its members are copied from by name, when there is one. */
  const walk = (owner: MetaData, copied: MetaData | undefined, prefix: string): void => {
    if (seen.some(([o, c]) => o === owner && c === copied)) return;
    seen.push([owner, copied]);
    for (const field of fieldsOf(owner)) {
      const path = prefix + field.name;
      const from = copied === undefined ? undefined : fieldNamed(copied, field.name);
      const sources = valueSources([
        { owner, field },
        ...(copied === undefined || from === undefined ? [] : [{ owner: copied, field: from }]),
      ]);
      const credential = sources.map(credentialName).find((name) => name !== undefined);
      if (credential !== undefined) {
        if (!reached.has(path)) reached.set(path, credential);
        continue;
      }
      const nested = heldObject(field);
      if (nested === undefined) continue;
      walk(nested, undefined, `${path}${CHILD_REF_SEPARATOR}`);
      for (const source of sources) {
        for (const object of [heldObject(source.field), ...collectedObjects(source.field, root)]) {
          if (object !== undefined && object !== nested) walk(nested, object, `${path}${CHILD_REF_SEPARATOR}`);
        }
      }
    }
  };

  walk(payload, undefined, "");
  return [...reached].map(([path, credential]) => ({ path, credential }));
}

/** `Object.field` when the field is a credential where it sits, else undefined. */
function credentialName({ owner, field, embedding }: FieldOn): string | undefined {
  const name = (f: MetaData): string => `${owner.name}${CHILD_REF_SEPARATOR}${f.name}`;
  // A flattened value object's members are columns of the owning row, so its mark covers them.
  if (embedding !== undefined && hasCredentialMark(embedding)) return name(embedding);
  const marked = owner.subType === OBJECT_SUBTYPE_VALUE ? isValueMemberCredential(field) : hasCredentialMark(field);
  return marked ? name(field) : undefined;
}

/**
 * `view.password` on a value object's member only masks a form input (WARN_CREDENTIAL_BY_VIEW says
 * so); `@secret` marks it, and so does a credential it `extends` from outside a value object.
 */
function isValueMemberCredential(field: MetaData): boolean {
  if (isSecretField(field)) return true;
  const seen = new Set<MetaData>();
  for (let at: MetaData | undefined = field; at !== undefined && !seen.has(at); at = at.superData) {
    seen.add(at);
    if (at.parent?.subType !== OBJECT_SUBTYPE_VALUE && hasCredentialMark(at)) return true;
  }
  return false;
}

/** `starts`, then every field their values are copied from, however many origins away. */
function valueSources(starts: readonly FieldOn[]): readonly FieldOn[] {
  const out = [...starts];
  // `out` grows while it is walked; a field already in it is not added again, so a cycle ends.
  for (const at of out) {
    for (const origin of originsOf(at.field)) {
      const source = copiedField(origin);
      if (source !== undefined && !out.some((o) => o.field === source.field && o.owner === source.owner)) out.push(source);
    }
  }
  return out;
}

/** The field an origin copies its value from, or undefined when it derives a new value. */
function copiedField(origin: MetaData): FieldOn | undefined {
  if (origin.subType === ORIGIN_SUBTYPE_PASSTHROUGH) return fieldAt(origin, ORIGIN_PASSTHROUGH_ATTR_FROM);
  if (origin.subType === ORIGIN_SUBTYPE_FIRST) return fieldAt(origin, ORIGIN_FIRST_ATTR_OF);
  if (origin.subType !== ORIGIN_SUBTYPE_AGGREGATE) return undefined;
  const agg = origin.attr(ORIGIN_AGGREGATE_ATTR_AGG);
  const source = fieldAt(origin, ORIGIN_AGGREGATE_ATTR_OF);
  if (agg === AGG_MIN || agg === AGG_MAX || agg === AGG_COLLECT) return source;
  return agg === AGG_SUM && source?.field.subType === FIELD_SUBTYPE_CURRENCY ? source : undefined;
}

/** The `Entity.field` an origin attribute names. Undefined when it does not resolve: validateOriginPaths reports that. */
function fieldAt(origin: MetaData, attrName: string): FieldOn | undefined {
  const ref = origin.attr(attrName);
  const owner = refTarget(origin, attrName);
  if (typeof ref !== "string" || owner === undefined) return undefined;
  const path = splitChildTail(ref).tail.slice(CHILD_REF_SEPARATOR.length);
  const field = fieldNamed(owner, path);
  if (field !== undefined) return { owner, field };
  const flattened = resolveFlattenedMember(owner, path);
  return flattened === undefined ? undefined : { owner, field: flattened.member, embedding: flattened.embedding };
}

/** The entity whose rows a whole-object `collect` (no `@of`) copies into the field's value object. */
function collectedObjects(field: MetaData, root: MetaData): readonly MetaData[] {
  return originsOf(field).flatMap((origin) => {
    if (origin.subType !== ORIGIN_SUBTYPE_AGGREGATE || origin.attr(ORIGIN_AGGREGATE_ATTR_AGG) !== AGG_COLLECT) return [];
    if (origin.attr(ORIGIN_AGGREGATE_ATTR_OF) !== undefined) return [];
    const rows = originFilterEntity(origin, root);
    return rows === undefined ? [] : [rows];
  });
}

/** The object a `field.object` / `field.map` holds. */
function heldObject(field: MetaData): MetaData | undefined {
  if (field.subType !== FIELD_SUBTYPE_OBJECT && field.subType !== FIELD_SUBTYPE_MAP) return undefined;
  return refTarget(field, FIELD_ATTR_OBJECT_REF);
}

// ADR-0039: resolving throughout. A payload field that `extends` a derived field takes its origin.
function originsOf(field: MetaData): readonly MetaData[] {
  return field.children().filter((c) => c.type === TYPE_ORIGIN);
}

function fieldsOf(object: MetaData): readonly MetaData[] {
  return object.children().filter((c) => c.type === TYPE_FIELD);
}

function fieldNamed(object: MetaData, name: string): MetaData | undefined {
  return fieldsOf(object).find((f) => f.name === name);
}
