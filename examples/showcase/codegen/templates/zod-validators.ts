// Zod validators template — emits InsertSchema (for create) and UpdateSchema (for update).
// Auto-generated PKs are EXCLUDED from InsertSchema (caller doesn't provide them).
// InsertWithNullsSchema is the insert schema plus an explicit null for the fields a create may clear;
// it is what the generated create paths parse with, and exists only where a field takes null.
// @autoSet fields: INSERT → .optional().transform(() => new Date().toISOString())
//                 UPDATE → onCreate fields omitted entirely; onUpdate gets same transform
//
// field.object isArray:true objectRef:<Ref> — emits z.array(<Ref>InsertSchema)
// with a cross-module import so consumers passing the schema to
// zod-to-json-schema get a properly element-typed array. Without this, every
// object-array field collapsed to z.array(z.string()) and the JSON Schema sent
// downstream (e.g. to LLM tool_use input_schema) lost the nested object shape.

import { flatSurfaceFields } from "@metaobjectsdev/codegen-ts/engine";
import { entityTypeNames } from "./entity-type-names.js";
import { frag, importName, importType, type Frag, type TsImport } from "@metaobjectsdev/codegen-ts/engine";
import { CodeWriter } from "@metaobjectsdev/codegen-ts/engine";
import { key as tsKey, TsWriter } from "@metaobjectsdev/codegen-ts/engine";
import { isMetaObject, isMetaRoot, MetaObject, MetaField, type MetaRoot, type MetaValidator, refTarget, stripPackage, groupViews, hasCredentialMark } from "@metaobjectsdev/metadata";
import {
  FIELD_SUBTYPE_STRING, FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_BOOLEAN, FIELD_SUBTYPE_DECIMAL, FIELD_ATTR_PRECISION, FIELD_ATTR_SCALE, FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT,
  FIELD_SUBTYPE_DATE, FIELD_SUBTYPE_TIME, FIELD_SUBTYPE_TIMESTAMP,
  FIELD_SUBTYPE_ENUM, FIELD_SUBTYPE_OBJECT, FIELD_SUBTYPE_MAP, FIELD_SUBTYPE_UUID, FIELD_SUBTYPE_URI, FIELD_SUBTYPE_INET,
  FIELD_SUBTYPE_DURATION,
  VALIDATOR_SUBTYPE_REQUIRED, VALIDATOR_SUBTYPE_LENGTH, VALIDATOR_SUBTYPE_REGEX,
  VALIDATOR_SUBTYPE_NUMERIC, VALIDATOR_SUBTYPE_ARRAY,
  IDENTITY_ATTR_FIELDS, IDENTITY_ATTR_GENERATION,
  FIELD_ATTR_STRING_FORMAT, FIELD_ATTR_LENIENT, FIELD_ATTR_LOCAL_TIME, STRING_FORMAT_EMAIL, STRING_FORMAT_HOSTNAME,
  FIELD_ATTR_REQUIRED, FIELD_ATTR_MAX_LENGTH, FIELD_ATTR_FORM_EXCLUDE, hasStartingValue,
  FIELD_ATTR_AUTO_SET, FIELD_ATTR_OBJECT_REF, FIELD_ATTR_VALUE_TYPE,
  isReadOnlyMutability, isWriteOnceMutability, tenantOwnerFieldOf,
  FIELD_ATTR_DB_COLUMN_TYPE, DB_COLUMN_TYPE_JSONB,
  AUTO_SET_ON_CREATE, AUTO_SET_ON_UPDATE,
  VALIDATOR_ATTR_MAX, VALIDATOR_ATTR_MIN, VALIDATOR_ATTR_PATTERN,
  VALIDATOR_SUBTYPE_COMPARISON, VALIDATOR_SUBTYPE_REQUIRED_WHEN,
  VALIDATOR_SUBTYPE_PRESENT_IFF, VALIDATOR_SUBTYPE_AT_LEAST_ONE, VALIDATOR_SUBTYPE_EXACTLY_ONE,
  VALIDATOR_ATTR_CONDITION, EXPR_OP_IS_NOT_NULL, EXPR_OP_NOT, EXPR_FN_COALESCE,
  FILTER_OP_IS_NULL, FILTER_COMPOSE_AND, FILTER_COMPOSE_OR, parseDurationLiteral,
  VALIDATOR_ATTR_LEFT, VALIDATOR_ATTR_OP, VALIDATOR_ATTR_RIGHT,
  VALIDATOR_ATTR_FIELD, VALIDATOR_ATTR_WHEN, VALIDATOR_ATTR_EQUALS, VALIDATOR_ATTR_FIELDS,
  GENERATION_INCREMENT, GENERATION_UUID,
  OBJECT_ATTR_DISCRIMINATOR, OBJECT_ATTR_DISCRIMINATOR_VALUE,
  OBJECT_SUBTYPE_ENTITY, OBJECT_SUBTYPE_VALUE,
  OPERATION_ATTR_INPUT_REF, OPERATION_SUBTYPE_COMMAND, TYPE_API, TYPE_OPERATION,
} from "@metaobjectsdev/metadata";
import { CodegenError } from "@metaobjectsdev/codegen-ts/engine";
import { isAbstract } from "@metaobjectsdev/codegen-ts/engine";
import { isProjection } from "@metaobjectsdev/codegen-ts/engine";
import { enumValues } from "@metaobjectsdev/codegen-ts/engine";
import { zodEnumExpr } from "./zod-enum.js";
import { ZOD_INET_EXPR } from "./net-regex.js";
import {
  writeUtcTimestampHelper,
  ZOD_DATE_EXPR,
  ZOD_TIME_EXPR,
  ZOD_TIME_NO_OFFSET_EXPR,
  ZOD_TIMESTAMP_EXPR,
  ZOD_TIMESTAMP_UTC_EXPR,
} from "./date-time-regex.js";
import { writeDocsFor } from "./jsdoc.js";
import { writeDecimalWriteHelper, zodDecimalWriteExpr } from "./decimal-wire-helper.js";
import { writeDurationWriteHelper, ZOD_DURATION_EXPR, ZOD_DURATION_WRITE_EXPR } from "./duration-wire-helper.js";
import { sharedEnumForField } from "@metaobjectsdev/codegen-ts/engine";
import {
  isProvidedValueObject,
  providedValueObjectImportSpecifier,
  providedValueObjectImportSpecifierFromPath,
  sharedEnumImportSpecifier,
} from "@metaobjectsdev/codegen-ts/engine";
import { sharedEnumZodConstName, SHARED_ENUMS_BASENAME } from "./enums-file.js";
import { localTypeName, type RenderContext } from "@metaobjectsdev/codegen-ts/engine";
import { valueObjectFieldImport } from "@metaobjectsdev/codegen-ts/engine";
import { contractSpecifier, contractValuePath } from "@metaobjectsdev/codegen-ts/engine";
// FR-035: the SAME required-predicate that drives the Drizzle column's .notNull()
// drives the UpdateSchema's .nullable() exclusion — shared so they cannot drift.
import { isRequired } from "@metaobjectsdev/codegen-ts/engine";
import { effectivePackage } from "@metaobjectsdev/codegen-ts/engine";
import { hasWritableRdbSource } from "@metaobjectsdev/codegen-ts/engine";
import { isTphSubtype, tphDiscriminatorBase, tphDiscriminatorPin, tphStorageObject } from "@metaobjectsdev/codegen-ts/engine";
/** @deprecated Moved to the engine module `tph.ts` (ADR-0034 Amendment 8). Import these from `@metaobjectsdev/codegen-ts`. */
export {
  declaresTphDiscriminator,
  isTphSubtype,
  tphDiscriminatorBase,
  tphDiscriminatorPin,
  tphStorageName,
  tphStorageObject,
} from "@metaobjectsdev/codegen-ts/engine";

// Counts emissions of ZOD_TIMESTAMP_UTC_EXPR. A schema emitter compares it before and after
// building its field lines to learn whether its module needs the local normalizer —
// exactly when a line references it, so the helper is never emitted unused. (Rendering is
// synchronous; each module is rendered by exactly one schema emitter.)
let utcTimestampUses = 0;
// The same device for the decimal write rule (decimal-wire-helper.ts)...
let decimalWriteUses = 0;
// ...and for the duration write rule (duration-wire-helper.ts).
let durationWriteUses = 0;

/** The running use counts, taken before a schema emitter builds its field lines. */
interface HelperUses { readonly utc: number; readonly decimal: number; readonly duration: number }

function helperUses(): HelperUses {
  return { utc: utcTimestampUses, decimal: decimalWriteUses, duration: durationWriteUses };
}

/** Write each local helper a field line built since `since` references, a blank line after each. */
function writeHelpersSince(w: CodeWriter, since: HelperUses): void {
  if (utcTimestampUses > since.utc) writeUtcTimestampHelper(w.blank());
  if (decimalWriteUses > since.decimal) writeDecimalWriteHelper(w.blank());
  if (durationWriteUses > since.duration) writeDurationWriteHelper(w.blank());
  w.blank();
}

/** `.shape.<name>` for a valid identifier, else `.shape["..."]` for a non-identifier @jsonName. */
function shapePropAccess(shape: string, prop: string): string {
  return tsKey(prop) === prop ? `${shape}.shape.${prop}` : `${shape}.shape[${JSON.stringify(prop)}]`;
}

/** `head`, then one `name: expr,` line per field, then `close`: a Zod object written open. */
function writeZodObject(w: CodeWriter, head: readonly unknown[], fieldLines: readonly Frag[], close: string): void {
  if (fieldLines.length === 0) {
    w.line(...head, "{", close);
    return;
  }
  w.open(...head, "{");
  for (const l of fieldLines) w.line(l, ",");
  w.close(close);
}

/** True when this object declares at least one @autoSet timestamp field
 *  (onCreate or onUpdate). Drives whether codegen emits the #203
 *  `<Entity>InsertPreservingSchema` + `insertPreserving<Entity>` escape hatch —
 *  a plain entity has nothing to preserve, so both are omitted. Resolving
 *  (ADR-0039): honors an @autoSet inherited via extends. */
export function hasAutoSetFields(obj: MetaObject): boolean {
  for (const child of flatSurfaceFields(obj)) {
    const autoSet = child.attr(FIELD_ATTR_AUTO_SET);
    if (autoSet === AUTO_SET_ON_CREATE || autoSet === AUTO_SET_ON_UPDATE) return true;
  }
  return false;
}

/** Is this field's column one the TPH BASE declares, rather than a subtype-only one?
 *
 *  Resolving (ADR-0039) and compared by name against `base.fields()` — exactly the set
 *  `collectTphSubtypeFields` treats as "already emitted" when it folds the subtype
 *  columns into the base table, so the two answers cannot drift apart. A field declared
 *  on an abstract level BETWEEN the base and the subtype is subtype-only: the base's own
 *  field set does not carry it, and neither does the base's `.notNull()`. */
function isTphBaseOwnField(obj: MetaObject, field: MetaField): boolean {
  const base = tphDiscriminatorBase(obj);
  if (base === undefined) return false;
  return flatSurfaceFields(base).some((f) => f.name === field.name);
}

/**
 * Is this field NULL-tolerant in a TPH subtype's READ shape?
 *
 * Answered from the PHYSICAL column, because that is the only thing a read can return.
 * A TPH subtype shares one table with its siblings, so a column only some subtypes
 * declare is NULL on every other subtype's row and `drizzle-schema.ts` drops its
 * `.notNull()` whatever `@required` says (its `forceNullable` fold). A column the base
 * itself declares carries `.notNull()` precisely when the field is required. The PRIMARY
 * KEY is the shared base table's key and is present on every row.
 *
 * `@default` is deliberately NOT consulted, and that is the fix rather than an omission.
 * A default decides whether an INSERT may leave the value out; it says nothing about what
 * a READ can see. Asking `fieldWillBeOptional` here widened a `NOT NULL DEFAULT` column to
 * `| null` and — through the `.optional()` that same predicate mirrors — to `| undefined`,
 * which the declared interface did not admit: `parse<Base>()` returned a value not
 * assignable to the base union and the generated module failed to compile (TS2322).
 *
 * ONE predicate, because TWO emitters answer this question about the same field: the
 * Zod read schema (`renderTphSubtypeReadSchema`) and the declared TS type
 * (`renderValueObjectInterface`). A second answer to one question is the defect;
 * keeping the two call sites pointed here is the fix.
 */
export function isTphReadNullTolerant(obj: MetaObject, field: MetaField): boolean {
  if (!isTphSubtype(obj)) return false;
  if (primaryIdentityFieldNames(obj).includes(field.name)) return false;
  if (!isTphBaseOwnField(obj, field)) return true;
  return !isRequired(field);
}

/**
 * FR-017 Tier 2 — the per-subtype FULL read schema `<Sub>Schema`. Unlike the
 * insert schema, this includes every effective field (PK included) so a raw DB
 * row parses through it. The discriminator field is pinned to its literal value
 * (`type: z.literal("Bridge")`) so the schema rejects a row of another subtype.
 *
 * This is the schema parse<Base>(row) dispatches to (see tph-discriminator.ts).
 * Non-required columns are `.nullable()`-tolerant: a nullable TPH column read
 * back from the DB arrives as `null`, not `undefined`, so the read schema must
 * accept null (the insert schema, by contrast, makes them `.optional()`).
 */
export function renderTphSubtypeReadSchema(obj: MetaObject, ctx?: RenderContext): Frag {
  const w = new TsWriter();
  writeTphSubtypeReadSchema(w, obj, ctx);
  return w.toFrag();
}

/** Write {@link renderTphSubtypeReadSchema}'s declaration into `w`. */
export function writeTphSubtypeReadSchema(w: TsWriter, obj: MetaObject, ctx?: RenderContext): void {
  const tphPin = tphDiscriminatorPin(obj);

  const fieldLines: Frag[] = [];
  for (const child of flatSurfaceFields(obj)) {
    const jKey = tsKey(child.effectiveJsonName);
    if (tphPin !== undefined && child.name === tphPin.fieldName) {
      fieldLines.push(frag(jKey, ": z.literal(", JSON.stringify(tphPin.value), ")"));
      continue;
    }
    // forceRequired: a row selected from the table carries every column as a KEY —
    // a nullable one arrives as `null`, never absent — so nothing with a COLUMN in a
    // read shape is `.optional()`. Letting zodFieldExpr append it made the inferred
    // type `T | undefined` while the declared interface said `T`, and the two
    // disagreed. A derived (origin-bearing) field is the one member of obj.fields()
    // with no column — drizzle-schema.ts emits none, and the TPH queries path selects
    // the bare base table — so its key is genuinely absent from every parsed row and
    // it alone keeps `.optional()`, matching the interface's `?: T | null`.
    // Null-tolerance is added below, from the column, by isTphReadNullTolerant.
    const expr = zodFieldExpr(child, obj, ctx, !child.isDerived(), true);
    fieldLines.push(
      isTphReadNullTolerant(obj, child)
        ? frag(jKey, ": ", expr, ".nullable()")
        : frag(jKey, ": ", expr),
    );
  }

  const objName = ctx ? ctx.valueObjectEmittedName(obj) : obj.name;
  writeDocsFor(w, obj);
  writeZodObject(w, [`export const ${objName}Schema = ${w.use("z", "zod")}.object(`], fieldLines, "});");
}

/** Field names participating in the object's PRIMARY identity, normalized to a
 *  list. Empty when the object has no primary identity. Exported for the
 *  view-decl read-schema path, which must type PK columns non-null too. */
export function primaryIdentityFieldNames(obj: MetaObject): string[] {
  const primary = obj.primaryIdentity();
  if (!primary) return [];
  const fields = primary.attr(IDENTITY_ATTR_FIELDS);
  if (Array.isArray(fields)) return fields.map(String);
  if (typeof fields === "string") return [fields];
  return [];
}

/** Auto-generated PK field names that should be omitted from InsertSchema. */
function autoGenPkFieldNames(obj: MetaObject): Set<string> {
  const generation = obj.primaryIdentity()?.attr(IDENTITY_ATTR_GENERATION);
  if (generation !== GENERATION_INCREMENT && generation !== GENERATION_UUID) return new Set();
  return new Set(primaryIdentityFieldNames(obj));
}

/** ALL field names participating in the object's PRIMARY identity, regardless of
 *  @generation. A PK column is never NULL (single-col via Drizzle `.primaryKey()`,
 *  composite via `.notNull()`), so FR-035 PATCH-2 must NOT make a PK field
 *  `.nullable()` in the UpdateSchema even when it carries no @required — otherwise
 *  an explicit null typechecks into Drizzle's `.set()` (which rejects null on a
 *  not-null column) and would violate NOT NULL at runtime. Unlike
 *  autoGenPkFieldNames (which only lists increment/uuid PKs, already excluded from
 *  the schema), this covers assigned + extended-identity projection PKs too. */
function primaryKeyFieldNames(obj: MetaObject): Set<string> {
  return new Set(primaryIdentityFieldNames(obj));
}

/** PK field names the CALLER must supply on insert: an ASSIGNED primary key —
 *  a natural key or an externally-issued id, i.e. a primary identity carrying no
 *  @generation — that also has no @default to fill it.
 *
 *  These are insert-REQUIRED regardless of @required, and that is a typing
 *  necessity rather than a policy choice: the Drizzle column for such a PK is
 *  `text("id").primaryKey()` with no default, so its inferred insert type
 *  requires the value. Deriving the PK's optionality from @required like any
 *  other field emitted `id: z.string().optional()`, and the generated
 *  `create<Entity>` — which pipes `InsertSchema.parse(data)` straight into
 *  `.values()` — then failed to compile (TS2769). It was also a semantic hole:
 *  the schema accepted a create payload with no primary key at all.
 *
 *  Excluded, because each is already insert-optional for a real reason:
 *    • @generation increment|uuid PKs — omitted from the schema entirely
 *      (autoGenPkFieldNames), the caller never supplies them;
 *    • a PK carrying @default — the column gets that default, so omitting is
 *      legal and forcing it required would make callers repeat the default.
 *  Mirrors primaryKeyFieldNames' reasoning for the UpdateSchema: a PK column is
 *  never NULL, so PK optionality can never be read off @required alone. */
export function assignedPkFieldNames(obj: MetaObject): Set<string> {
  const autoGen = autoGenPkFieldNames(obj);
  const out = new Set<string>();
  for (const name of primaryIdentityFieldNames(obj)) {
    if (autoGen.has(name)) continue;
    out.add(name);
  }
  return out;
}

/** True when this field is an assigned PK with no @default — see
 *  assignedPkFieldNames. Kept as one predicate so the emitters and the
 *  documented-shape function (insertSchemaFields) cannot drift. */
export function isInsertRequiredPk(field: MetaField, assignedPk: Set<string>): boolean {
  if (!assignedPk.has(field.name)) return false;
  return !hasStartingValue(field);
}

/** The primary-key fields a create must supply (isInsertRequiredPk): the keys a
 *  generated form renders, because the InsertSchema it validates against requires them. */
export function insertRequiredPkFieldNames(obj: MetaObject): Set<string> {
  const assigned = assignedPkFieldNames(obj);
  const out = new Set<string>();
  for (const name of assigned) {
    const field = obj.findField(name);
    if (field !== undefined && isInsertRequiredPk(field, assigned)) out.add(name);
  }
  return out;
}

// ── Entity-scoped cross-field validators on the full (insert) record ──────────
// validator.comparison / requiredWhen / presentIff / atLeastOne / exactlyOne are enforced on
// the INSERT-shaped schemas only, as one `.superRefine`. A PATCH body cannot see the merged
// row, so the Update schema is deliberately left alone (the DB CHECK stays the guard
// there). Semantics mirror the migrate-ts CHECK derivation: absent / null / undefined is
// SQL NULL, "" is NOT null; a comparison with a NULL side passes; requiredWhen is violated
// only when the gate EQUALS the literal and the target is null; presentIff requires
// (target != null) === (gate equals literal), a null gate being "not equal"; exactlyOne
// requires exactly one non-null field. A rule with an @condition is checked only when the
// condition is TRUE: the CHECK is NOT (condition) OR (rule), so a condition that is false or
// NULL (three-valued, as SQL evaluates it) lets the row through.

const CROSS_FIELD_OPS: Record<string, string> = {
  gt: ">", gte: ">=", lt: "<", lte: "<=", ne: "!==", eq: "===",
};

const NUMERIC_SUBTYPES: ReadonlySet<string> = new Set([
  FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT,
  FIELD_SUBTYPE_DECIMAL, FIELD_SUBTYPE_CURRENCY,
]);

const ORDERED_SUBTYPES: ReadonlySet<string> = new Set([
  FIELD_SUBTYPE_STRING, FIELD_SUBTYPE_DATE, FIELD_SUBTYPE_TIME, FIELD_SUBTYPE_TIMESTAMP, FIELD_SUBTYPE_DURATION,
]);

/** Subtypes with equality but no ordering: a pair of the same one may be tested with eq / ne. */
const EQUALITY_SUBTYPES: ReadonlySet<string> = new Set([
  FIELD_SUBTYPE_BOOLEAN, FIELD_SUBTYPE_ENUM, FIELD_SUBTYPE_UUID, FIELD_SUBTYPE_URI, FIELD_SUBTYPE_INET,
]);

/** Whether a comparison between these two fields has a sound meaning, as in every port:
 *  numerics compare with each other, strings, temporals and durations only with their own subtype and
 *  @localTime flag (a date against a timestamp, or an instant against a wall clock, compares
 *  two differently shaped strings, which is meaningless),
 *  and boolean, enum, uuid, uri and inet fields only test equality. Anything else is skipped, never rejected. */
function crossComparable(left: MetaField, right: MetaField, opName: string): boolean {
  const a = left.subType;
  const b = right.subType;
  if (NUMERIC_SUBTYPES.has(a) && NUMERIC_SUBTYPES.has(b)) return true;
  if (a !== b) return false;
  if ((left.attr(FIELD_ATTR_LOCAL_TIME) === true) !== (right.attr(FIELD_ATTR_LOCAL_TIME) === true)) return false;
  if (ORDERED_SUBTYPES.has(a)) return true;
  return (opName === "eq" || opName === "ne") && EQUALITY_SUBTYPES.has(a);
}

/** Resolved `create` or `update` view group for an entity (ADR-0075). */
export interface WriteGroupResolution {
  /** Distinct field names in the explicit group; undefined when no explicit group is declared. */
  readonly allowedFields: ReadonlySet<string> | undefined;
  /** View-level validators per field name, taken from the field's first entry in `groupViews(obj, verb)`. */
  readonly viewValidatorsByField: ReadonlyMap<string, readonly MetaValidator[]>;
}

const EMPTY_WRITE_GROUP: WriteGroupResolution = {
  allowedFields: undefined,
  viewValidatorsByField: new Map(),
};

/**
 * Resolve the reserved `create` or `update` view group for `obj` (ADR-0075).
 * Only `object.entity` (non-projection) participates in server write groups; value objects
 * and projections return an empty resolution.
 */
export function resolveWriteGroup(obj: MetaObject, verb: "create" | "update"): WriteGroupResolution {
  if (obj.subType !== OBJECT_SUBTYPE_ENTITY || isProjection(obj)) return EMPTY_WRITE_GROUP;
  const seen = new Set<string>();
  const viewValidatorsByField = new Map<string, readonly MetaValidator[]>();
  for (const { field, view } of groupViews(obj, verb)) {
    if (field === undefined || seen.has(field.name)) continue;
    seen.add(field.name);
    const vals = view?.validators() ?? [];
    if (vals.length > 0) viewValidatorsByField.set(field.name, vals);
  }
  return { allowedFields: obj.group(verb) === undefined ? undefined : seen, viewValidatorsByField };
}

/** True when `group` was declared and leaves `field` out. */
const leavesOut = (group: WriteGroupResolution, field: MetaField): boolean =>
  group.allowedFields !== undefined && !group.allowedFields.has(field.name);

/** True when a view of the group makes its field required. */
export const requiredByView = (validators: readonly MetaValidator[] | undefined): boolean =>
  validators?.some((v) => v.subType === VALIDATOR_SUBTYPE_REQUIRED) ?? false;

/**
 * Refuse an explicit `create` group on a concrete entity that omits a caller-supplied required
 * field with no default or generated value (ADR-0075 §5.2).
 */
export function checkCreateGroupRequiredFields(obj: MetaObject, createGroup: WriteGroupResolution): void {
  if (createGroup.allowedFields === undefined) return;
  if (obj.subType !== OBJECT_SUBTYPE_ENTITY || isProjection(obj) || isAbstract(obj)) return;
  const autoGenPkFields = autoGenPkFieldNames(obj);
  const assignedPkFields = assignedPkFieldNames(obj);
  const tphPin = tphDiscriminatorPin(obj);
  const tenantOwner = tenantOwnerFieldOf(obj);
  for (const child of flatSurfaceFields(obj)) {
    if (createGroup.allowedFields.has(child.name)) continue;
    if (autoGenPkFields.has(child.name)) continue;
    if (isReadOnlyMutability(child) || child.isDerived() || child.name === tenantOwner) continue;
    if (tphPin !== undefined && child.name === tphPin.fieldName) continue;
    const autoSet = child.attr(FIELD_ATTR_AUTO_SET);
    if (autoSet === AUTO_SET_ON_CREATE || autoSet === AUTO_SET_ON_UPDATE) continue;
    if (child.attr(FIELD_ATTR_FORM_EXCLUDE) === true || hasCredentialMark(child) || child.hiddenFromResponse) continue;
    if (hasStartingValue(child)) continue;
    if (isRequired(child) || isInsertRequiredPk(child, assignedPkFields)) {
      throw new CodegenError(
        `Entity "${obj.name}" omits required field "${child.name}" from its "create" group with no default or generated value.`,
      );
    }
  }
}

/** Names of the fields the INSERT-shaped schemas carry (same skip rules as the emitters). */
function insertSchemaFieldNameSet(obj: MetaObject): Set<string> {
  const autoGen = autoGenPkFieldNames(obj);
  const tenantOwner = tenantOwnerFieldOf(obj);
  const tphPin = tphDiscriminatorPin(obj);
  const createGroup = resolveWriteGroup(obj, "create");
  const out = new Set<string>();
  for (const f of flatSurfaceFields(obj)) {
    if (autoGen.has(f.name)) continue;
    if (isReadOnlyMutability(f) || f.isDerived() || f.name === tenantOwner) continue;
    const autoSet = f.attr(FIELD_ATTR_AUTO_SET);
    const serverStamped =
      (tphPin !== undefined && f.name === tphPin.fieldName) ||
      autoSet === AUTO_SET_ON_CREATE ||
      autoSet === AUTO_SET_ON_UPDATE;
    if (!serverStamped && leavesOut(createGroup, f)) continue;
    out.add(f.name);
  }
  return out;
}

/** The @equals literal as a TS expression, typed by the gating field's subtype. */
export function crossFieldLiteral(raw: unknown, when: MetaField): { lit: string; numeric: boolean } {
  const s = String(raw);
  if (when.subType === FIELD_SUBTYPE_BOOLEAN) {
    return { lit: s === "true" || s === "1" || s === "TRUE" ? "true" : "false", numeric: false };
  }
  if (NUMERIC_SUBTYPES.has(when.subType) && /^-?\d+(\.\d+)?$/.test(s)) return { lit: s, numeric: true };
  return { lit: JSON.stringify(s), numeric: false };
}

/** Does this object declare at least one cross-field validator that will be enforced
 *  on its insert schema? Exported so the route, query and form emitters can tell a refined
 *  schema (which Zod will not `.omit()` or `.partial()`) from a plain object. What a refined
 *  object's module declares beside its insert schema: {@link writeInsertSchemas}. */
export function hasInsertRefinements(obj: MetaObject): boolean {
  return crossFieldRefinement(obj).rules.length > 0;
}

/**
 * How a value is compared, from the field it is or is compared with: numerically, as a
 * duration's microseconds (the canonical string does not order), or as written (strings,
 * dates and times in their ISO form, booleans, enum members).
 */
type CompareKind = "number" | "duration" | "plain";

export function compareKind(f: MetaField | undefined): CompareKind {
  if (f === undefined) return "plain";
  if (NUMERIC_SUBTYPES.has(f.subType)) return "number";
  if (f.subType === FIELD_SUBTYPE_DURATION) return "duration";
  return "plain";
}

/** The local helpers a refinement body uses, declared once at its top when needed. */
export type RefinementHelper = "cmp" | "tri" | "micros";

/** Each helper's declaration, in the fixed order they are declared in. */
const REFINEMENT_HELPERS: ReadonlyArray<readonly [RefinementHelper, (w: CodeWriter) => void]> = [
  ["cmp", (w) => w.text(`
    const cmp = (a: unknown, b: unknown): number | null => {
      if (a == null || b == null) {
        return null;
      }
      if (typeof a === "number" || typeof b === "number") {
        return Number(a) - Number(b);
      }
      if (a instanceof Date || b instanceof Date) {
        return new Date(a as string).getTime() - new Date(b as string).getTime();
      }
      return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
    };
  `)],
  ["tri", (w) => w.text(`
    const all = (...v: Array<boolean | null>): boolean | null => v.includes(false) ? false : v.includes(null) ? null : true;
    const any = (...v: Array<boolean | null>): boolean | null => v.includes(true) ? true : v.includes(null) ? null : false;
    const not = (v: boolean | null): boolean | null => v === null ? null : !v;
  `)],
  // An ISO-8601 duration (weeks, days, hours, minutes, seconds) as microseconds, or null when the
  // text is not one (the accepted form: `P`, `PT` and `P1DT` are not durations).
  ["micros", (w) => w.text(`
    const micros = (d: unknown): number | null => {
      if (d == null) {
        return null;
      }
      const m = /^([-+])?P(?!$)(?:(\\d+)W)?(?:(\\d+)D)?(?:T(?=\\d)(?:(\\d+)H)?(?:(\\d+)M)?(?:(\\d+)(?:\\.(\\d+))?S)?)?$/.exec(String(d));
      if (m === null) {
        return null;
      }
      const hours = (Number(m[2] ?? 0) * 7 + Number(m[3] ?? 0)) * 24 + Number(m[4] ?? 0);
      const us = ((hours * 60 + Number(m[5] ?? 0)) * 60 + Number(m[6] ?? 0)) * 1e6 + Number((m[7] ?? "").padEnd(6, "0").slice(0, 6));
      return m[1] === "-" ? -us : us;
    };
  `)],
];

/** One rule of the refinement body, written into the writer at the body's indent. */
export type Rule = (w: CodeWriter) => void;

export interface RefinementBuild { rules: Rule[]; helpers: Set<RefinementHelper> }

/**
 * The cross-field rules enforceable over `inSchema`, the fields the body carries: the whole
 * insert schema unless the caller checks fewer (a create form checks only what it shows).
 */
export function crossFieldRefinement(
  obj: MetaObject,
  inSchema?: ReadonlySet<string>,
): RefinementBuild {
  const byName = new Map(flatSurfaceFields(obj).map((f) => [f.name, f] as const));
  const carried = insertSchemaFieldNameSet(obj);
  // A reference must name a field that exists AND is in the insert schema; otherwise skip
  // the validator (migrate skips on a missing field; a readOnly/derived/auto-PK field is
  // never in the body, so enforcing on it would reject every create).
  const ref = (name: unknown): MetaField | undefined => {
    if (typeof name !== "string" || !carried.has(name) || inSchema?.has(name) === false) return undefined;
    return byName.get(name);
  };
  // A TPH subtype's discriminator is pinned to one literal, so the rule reads that literal:
  // the same refinement then holds whether or not the body carries the discriminator.
  const pin = tphDiscriminatorPin(obj);
  const acc = (f: MetaField) => pin !== undefined && f.name === pin.fieldName
    ? JSON.stringify(pin.value)
    : `row[${JSON.stringify(f.effectiveJsonName)}]`;
  const issue = (path: string, msg: string) =>
    `ctx.addIssue({ code: "custom", path: [${path}], message: ${JSON.stringify(msg)} });`;
  // The helpers the rule being built uses; merged into `helpers` only when the rule is kept,
  // so a rule left to the database declares nothing that nothing reads.
  const helpers = new Set<RefinementHelper>();
  let ruleHelpers = new Set<RefinementHelper>();
  /** A value compared as `kind`. */
  const asKind = (expr: string, kind: CompareKind): string => {
    if (kind === "number") return `(${expr} == null ? null : Number(${expr}))`;
    if (kind === "duration") { ruleHelpers.add("micros"); return `micros(${expr})`; }
    return expr;
  };

  /** The field a node compares as: itself, or a coalesce's first field. */
  const nodeField = (node: unknown): MetaField | undefined => {
    const n = (node ?? {}) as Record<string, unknown>;
    if (typeof n["field"] === "string") return byName.get(n["field"]);
    if (n["fn"] === EXPR_FN_COALESCE && Array.isArray(n["args"])) {
      for (const a of n["args"] as unknown[]) { const f = nodeField(a); if (f !== undefined) return f; }
    }
    return undefined;
  };
  /** Every field a value node reads: the field itself, or each field among a coalesce's arguments. */
  const nodeFields = (node: unknown): MetaField[] => {
    const n = (node ?? {}) as Record<string, unknown>;
    if (typeof n["field"] === "string") { const f = byName.get(n["field"]); return f === undefined ? [] : [f]; }
    if (n["fn"] === EXPR_FN_COALESCE && Array.isArray(n["args"])) return (n["args"] as unknown[]).flatMap(nodeFields);
    return [];
  };
  /** A comparison inside a condition follows the validator rule: every pair of fields it reads
   *  must be comparable, or the whole rule is left to the database. */
  const conditionComparable = (left: unknown, right: unknown, opName: string): boolean => {
    const fields = [...nodeFields(left), ...nodeFields(right)];
    return fields.every((a, i) => fields.slice(i + 1).every((b) => crossComparable(a, b, opName)));
  };
  /** A value node (field, literal, coalesce) as a TS expression compared as `kind`, or undefined. */
  const valueTs = (node: unknown, kind: CompareKind): string | undefined => {
    const n = (node ?? {}) as Record<string, unknown>;
    if (typeof n["field"] === "string") {
      const f = ref(n["field"]);
      return f === undefined ? undefined : asKind(acc(f), kind);
    }
    if ("value" in n) {
      const value = n["value"];
      if (kind === "duration" && typeof value === "string") {
        const us = parseDurationLiteral(value);
        return us === undefined ? undefined : String(Number(us));
      }
      return JSON.stringify(value);
    }
    if (n["fn"] === EXPR_FN_COALESCE && Array.isArray(n["args"])) {
      const args = (n["args"] as unknown[]).map((a) => valueTs(a, kind));
      if (args.some((a) => a === undefined)) return undefined;
      return `([${args.join(", ")}].find((x) => x != null) ?? null)`;
    }
    return undefined;
  };
  /** A condition node as a TS expression of type `boolean | null`, or undefined when it names
   *  a field the body does not carry (the rule is then left to the database). */
  const condTs = (node: unknown): string | undefined => {
    const n = (node ?? {}) as Record<string, unknown>;
    const op = n["op"];
    if (typeof op === "string" && CROSS_FIELD_OPS[op] !== undefined) {
      if (!conditionComparable(n["left"], n["right"], op)) return undefined;
      const kind = compareKind(nodeField(n["left"]) ?? nodeField(n["right"]));
      const l = valueTs(n["left"], kind);
      const r = valueTs(n["right"], kind);
      if (l === undefined || r === undefined) return undefined;
      ruleHelpers.add("cmp");
      return `((c) => c === null ? null : c ${CROSS_FIELD_OPS[op]} 0)(cmp(${l}, ${r}))`;
    }
    if (op === FILTER_OP_IS_NULL || op === EXPR_OP_IS_NOT_NULL) {
      const a = valueTs(n["arg"], "plain");
      if (a === undefined) return undefined;
      return op === FILTER_OP_IS_NULL ? `(${a} == null)` : `(${a} != null)`;
    }
    if (op === EXPR_OP_NOT) {
      const a = condTs(n["arg"]);
      if (a === undefined) return undefined;
      ruleHelpers.add("tri");
      return `not(${a})`;
    }
    if ((op === FILTER_COMPOSE_AND || op === FILTER_COMPOSE_OR) && Array.isArray(n["args"])) {
      const args = (n["args"] as unknown[]).map(condTs);
      if (args.some((a) => a === undefined)) return undefined;
      ruleHelpers.add("tri");
      return `${op === FILTER_COMPOSE_AND ? "all" : "any"}(${args.join(", ")})`;
    }
    return undefined;
  };

  const rules: Rule[] = [];
  /** Add a rule, guarded by its @condition when it has one. */
  const push = (v: { attr(name: string): unknown }, rule: Rule): void => {
    const condition = v.attr(VALIDATOR_ATTR_CONDITION);
    const guard = condition === undefined ? undefined : condTs(condition);
    if (condition !== undefined && guard === undefined) return;
    for (const h of ruleHelpers) helpers.add(h);
    rules.push(guard === undefined ? rule : (w) => w.block(`if (${guard} === true) {`, () => rule(w)));
  };
  /** The @fields of an atLeastOne / exactlyOne, each in the body, or undefined. */
  const fieldList = (raw: unknown): MetaField[] | undefined => {
    const names = Array.isArray(raw) ? raw : (typeof raw === "string" ? [raw] : []);
    const refs = names.map(ref);
    if (refs.length === 0 || refs.some((r) => r === undefined)) return undefined;
    return refs as MetaField[];
  };
  // ADR-0039: entity.validators() is the resolving accessor (never ownValidators).
  for (const v of obj.validators()) {
    ruleHelpers = new Set<RefinementHelper>();
    switch (v.subType) {
      case VALIDATOR_SUBTYPE_COMPARISON: {
        const left = ref(v.attr(VALIDATOR_ATTR_LEFT));
        const right = ref(v.attr(VALIDATOR_ATTR_RIGHT));
        const opName = String(v.attr(VALIDATOR_ATTR_OP));
        const op = CROSS_FIELD_OPS[opName];
        if (!left || !right || !op || left.resolvedIsArray() || right.resolvedIsArray()) break;
        if (!crossComparable(left, right, opName)) break;
        const kind = compareKind(left);
        const c = kind === "number" || kind === "duration"
          ? "Number(l) - Number(r)"
          : "l instanceof Date && r instanceof Date ? l.getTime() - r.getTime() : String(l) < String(r) ? -1 : String(l) > String(r) ? 1 : 0";
        // A duration side is read as its microseconds; text that is not a duration reads as
        // null, so the rule is not checked (the field's own schema refuses that text).
        const readKind: CompareKind = kind === "duration" ? "duration" : "plain";
        const l = asKind(acc(left), readKind);
        const r = asKind(acc(right), readKind);
        const raise = issue(JSON.stringify(left.effectiveJsonName), `${left.effectiveJsonName} must be ${opName} ${right.effectiveJsonName}`);
        push(v, (w) => w.block("{", () => {
          w.line(`const l: unknown = ${l};`);
          w.line(`const r: unknown = ${r};`);
          w.block("if (l != null && r != null) {", () => {
            w.line(`const c = ${c};`);
            w.block(`if (!(c ${op} 0)) {`, () => w.line(raise));
          });
        }));
        break;
      }
      case VALIDATOR_SUBTYPE_REQUIRED_WHEN:
      case VALIDATOR_SUBTYPE_PRESENT_IFF: {
        const target = ref(v.attr(VALIDATOR_ATTR_FIELD));
        const when = ref(v.attr(VALIDATOR_ATTR_WHEN));
        if (!target || !when || when.resolvedIsArray()) break;
        const { lit, numeric } = crossFieldLiteral(v.attr(VALIDATOR_ATTR_EQUALS), when);
        const gate = numeric ? `g != null && Number(g) === ${lit}` : `g === ${lit}`;
        const path = JSON.stringify(target.effectiveJsonName);
        const g = acc(when);
        const t = acc(target);
        const equals = String(v.attr(VALIDATOR_ATTR_EQUALS));
        const [test, raise] = v.subType === VALIDATOR_SUBTYPE_REQUIRED_WHEN
          ? ["open && t == null", issue(path, `${target.effectiveJsonName} is required when ${when.effectiveJsonName} is ${equals}`)]
          : ["(t != null) !== open", issue(path, `${target.effectiveJsonName} must be present if and only if ${when.effectiveJsonName} is ${equals}`)];
        push(v, (w) => w.block("{", () => {
          w.line(`const g: unknown = ${g};`);
          w.line(`const t: unknown = ${t};`);
          w.line(`const open = ${gate};`);
          w.block(`if (${test}) {`, () => w.line(raise));
        }));
        break;
      }
      case VALIDATOR_SUBTYPE_AT_LEAST_ONE: {
        const fields = fieldList(v.attr(VALIDATOR_ATTR_FIELDS));
        if (fields === undefined) break;
        const anyPresent = fields.map((f) => `${acc(f)} != null`).join(" || ");
        const raise = issue(JSON.stringify(fields[0]!.effectiveJsonName), `at least one of ${fields.map((f) => f.effectiveJsonName).join(", ")} is required`);
        push(v, (w) => w.block(`if (!(${anyPresent})) {`, () => w.line(raise)));
        break;
      }
      case VALIDATOR_SUBTYPE_EXACTLY_ONE: {
        const fields = fieldList(v.attr(VALIDATOR_ATTR_FIELDS));
        if (fields === undefined) break;
        const present = fields.map((f) => `${acc(f)}`).join(", ");
        const raise = issue(JSON.stringify(fields[0]!.effectiveJsonName), `exactly one of ${fields.map((f) => f.effectiveJsonName).join(", ")} is required`);
        push(v, (w) => w.block(`if ([${present}].filter((x) => x != null).length !== 1) {`, () => w.line(raise)));
        break;
      }
      default:
        break;
    }
  }
  return { rules, helpers };
}

/** The refinement body: the helpers its rules use, in a fixed order (so the output does not
 *  depend on which rule needed one first), then each rule. */
export function writeRefinementBody(w: CodeWriter, { rules, helpers }: RefinementBuild): void {
  for (const [name, write] of REFINEMENT_HELPERS) if (helpers.has(name)) write(w);
  for (const rule of rules) rule(w);
}

/**
 * Close an insert-shaped Zod object that is open in `w`: `});`, or, when the object has an
 * enforceable cross-field validator, `}).superRefine((row, ctx) => { ... });`.
 */
function closeInsertObject(w: TsWriter, obj: MetaObject): void {
  const refinement = crossFieldRefinement(obj);
  if (refinement.rules.length === 0) {
    w.close("});");
    return;
  }
  w.reopen("}).superRefine((row, ctx) => {");
  writeRefinementBody(w, refinement);
  w.close("});");
}

/** An insert-shaped Zod object: `head`, a field per line, then its close (closeInsertObject). */
function writeInsertObject(w: TsWriter, head: string, fieldLines: readonly Frag[], obj: MetaObject): void {
  if (fieldLines.length === 0 && !hasInsertRefinements(obj)) {
    w.line(head, "{});");
    return;
  }
  w.open(head, "{");
  for (const l of fieldLines) w.line(l, ",");
  closeInsertObject(w, obj);
}

/** `export const <name> = <base>` refined by the object's cross-field validators (it has some). */
function writeRefinedAlias(w: TsWriter, name: string, base: string, obj: MetaObject): void {
  w.open(`export const ${name} = ${base}.superRefine((row, ctx) => {`);
  writeRefinementBody(w, crossFieldRefinement(obj));
  w.close("});");
}

/**
 * Emit ONLY the `<Name>InsertSchema`. Used by the value-object file emitter
 * for metaobjects with no writable source.rdb — those have no PATCH/update
 * semantics, so emitting an UpdateSchema would be misleading — and for a stored
 * entity in a contract-only target, which also gets the with-nulls schema the full
 * file has.
 *
 * The schema name is kept as `<Name>InsertSchema` even for pure value objects
 * so consumer imports don't churn. A future polish PR could add a `<Name>Schema`
 * alias for clarity.
 */
export function renderInsertSchemaOnly(obj: MetaObject, ctx?: RenderContext): Frag {
  const w = new TsWriter();
  writeInsertSchemaOnly(w, obj, ctx);
  return w.toFrag();
}

/** Write {@link renderInsertSchemaOnly}'s declarations (and the local helpers they use) into `w`. */
export function writeInsertSchemaOnly(w: TsWriter, obj: MetaObject, ctx?: RenderContext): void {
  const usesBefore = helperUses();
  const autoGenPkFields = autoGenPkFieldNames(obj);
  const assignedPkFields = assignedPkFieldNames(obj);
  const pkFields = primaryKeyFieldNames(obj);
  const tphPin = tphDiscriminatorPin(obj);
  const createGroup = resolveWriteGroup(obj, "create");
  checkCreateGroupRequiredFields(obj, createGroup);

  // ADR-0072: the server stamps the owner of a tenant's row, so no input shape carries it.
  const tenantOwner = tenantOwnerFieldOf(obj);
  const insertFieldLines: Frag[] = [];
  const nullFields: MetaField[] = [];
  for (const child of flatSurfaceFields(obj)) {
    if (autoGenPkFields.has(child.name)) continue;
    // FR-037 R1: an @mutability:"readOnly" field is populated by DB / replication /
    // external owner; the application has no path to write it. Exclude from the
    // create-shape schema entirely. ("writeOnce" is NOT excluded here — that is
    // the whole point of the mode: settable on create, frozen after.)
    // #213 — a derived (origin-bearing) field is read-only (FR-024 §7 / ADR-0028):
    // excluded from the Insert/Update/preserving schemas, exactly like readOnly.
    if (isReadOnlyMutability(child) || child.isDerived() || child.name === tenantOwner) continue;

    // FR-017 Tier 1: TPH subtype pins its discriminator field to z.literal(...).
    const jKey = tsKey(child.effectiveJsonName);
    if (tphPin !== undefined && child.name === tphPin.fieldName) {
      insertFieldLines.push(
        frag(jKey, ": z.literal(", JSON.stringify(tphPin.value), ")"),
      );
      continue;
    }

    const autoSet = child.attr(FIELD_ATTR_AUTO_SET);
    if (autoSet === AUTO_SET_ON_CREATE || autoSet === AUTO_SET_ON_UPDATE) {
      if (takesNullOnCreate(obj, child, pkFields, undefined, ctx?.loadedRoot)) nullFields.push(child);
      insertFieldLines.push(frag(jKey, ": ", autoSetStampExpr(ctx)));
    } else {
      if (leavesOut(createGroup, child)) continue;
      const viewVals = createGroup.viewValidatorsByField.get(child.name);
      // A stored entity in a contract-only target (runtime: false) is written here too.
      if (takesNullOnCreate(obj, child, pkFields, viewVals, ctx?.loadedRoot)) nullFields.push(child);
      insertFieldLines.push(
        frag(jKey, ": ", zodFieldExpr(child, obj, ctx, isInsertRequiredPk(child, assignedPkFields), false, viewVals)),
      );
    }
  }

  // ADR-0044/#228 — the schema name follows the value object's EMITTED name
  // (bare when unique in the run, package-qualified on a cross-package short-name
  // collision) so importers (entity/extract tiers) resolve the same symbol.
  const objName = ctx ? ctx.valueObjectEmittedName(obj) : obj.name;

  w.use("z", "zod");
  writeHelpersSince(w, usesBefore);
  writeInsertSchemas(w, obj, objName, insertFieldLines, nullFields, ctx);
}

/**
 * An @autoSet column in a create or update shape: whatever the caller sends, the column is
 * stamped. `orNull` puts `.nullable()` before the stamp, so a sent null is stamped too.
 */
function autoSetStampExpr(ctx: RenderContext | undefined, orNull = ""): string {
  return ctx?.timestampMode === "date"
    // CRITICAL 1: these schemas validate raw JSON request bodies (wire
    // timestamps are ISO strings), never a live `Date` — z.coerce.date()
    // (not z.date()) so a string round-trips; z.date() rejects every JSON
    // wire value outright (verified: z.date().safeParse(isoString) is false).
    ? `z.coerce.date().optional()${orNull}.transform(() => new Date())`
    : `z.string().optional()${orNull}.transform(() => new Date().toISOString())`;
}

/**
 * Write `<Name>InsertSchema` and, where a create takes more than it, the schema a create is parsed with.
 *
 * `<Name>InsertSchema` never takes null: a project builds on it (`.shape.x.unwrap()` makes a field
 * required), and a null wrapper outside the optional one would change what that yields. The null
 * lives in `<Name>InsertWithNullsSchema`, which extends the insert schema's object with only the
 * fields that take null, so every other rule is written once:
 *
 *   • no field takes null: `<Name>InsertSchema` alone;
 *   • cross-field rules: Zod will not `.extend()`, `.omit()` or `.partial()` a refined object, so
 *     the unrefined shape is `<Name>InsertBaseSchema` and each schema refines it;
 *   • a TPH subtype: the route's path names the discriminator, so the schema with nulls omits it,
 *     and `<Name>InsertWithNullsBaseSchema` is the unrefined shape that still has it (the subtype's
 *     create and update functions). A refined subtype also exports `<Name>InsertBodySchema`, its
 *     insert schema without the discriminator, which takes no null either.
 */
function writeInsertSchemas(
  w: TsWriter,
  obj: MetaObject,
  objName: string,
  fieldLines: readonly Frag[],
  nullFields: readonly MetaField[],
  ctx: RenderContext | undefined,
): void {
  const z = w.use("z", "zod");
  const tphPin = tphDiscriminatorPin(obj);
  const refined = hasInsertRefinements(obj);
  const insert = `${objName}InsertSchema`;
  const withNulls = `${objName}InsertWithNullsSchema`;
  let shape = insert;
  if (refined && (tphPin !== undefined || nullFields.length > 0)) {
    shape = `${objName}InsertBaseSchema`;
    writeZodObject(w, [`${tphPin !== undefined ? "export " : ""}const ${shape} = ${z}.object(`], fieldLines, "});");
    w.blank();
    writeDocsFor(w, obj);
    writeRefinedAlias(w, insert, shape, obj);
  } else {
    writeDocsFor(w, obj);
    writeInsertObject(w, `export const ${insert} = ${z}.object(`, fieldLines, obj);
  }

  const omitPinField = tphPin === undefined ? undefined : obj.findField(tphPin.fieldName);
  const omitPinKey = tphPin === undefined ? "" : tsKey(omitPinField?.effectiveJsonName ?? tphPin.fieldName);
  const omitPin = tphPin === undefined ? "" : `.omit({ ${omitPinKey}: true })`;
  if (refined && tphPin !== undefined) {
    w.blank();
    w.doc(`${insert} without the pinned \`${tphPin.fieldName}\` — the body a per-subtype route accepts.`);
    writeRefinedAlias(w, `${objName}InsertBodySchema`, `${shape}${omitPin}`, obj);
  }
  if (nullFields.length === 0) return;

  const nullLines = nullFields.map((f) => {
    const jName = f.effectiveJsonName;
    const jKey = tsKey(jName);
    return f.attr(FIELD_ATTR_AUTO_SET) === undefined
      ? frag(jKey, `: ${shapePropAccess(shape, jName)}.nullable()`)
      : frag(jKey, ": ", autoSetStampExpr(ctx, ".nullable()"));
  });
  w.blank();
  if (tphPin === undefined) {
    w.doc(`What a create of ${objName} accepts: ${insert}, and an explicit null where the column may hold none.`);
    writeInsertObject(w, `export const ${withNulls} = ${shape}.extend(`, nullLines, obj);
    return;
  }
  const withNullsBase = `${objName}InsertWithNullsBaseSchema`;
  w.doc(`${shape}, and an explicit null where the column may hold none.`);
  writeZodObject(w, [`export const ${withNullsBase} = ${shape}.extend(`], nullLines, "});");
  w.blank();
  w.doc(`What a create of ${objName} accepts: ${withNullsBase} without the pinned \`${tphPin.fieldName}\`.`);
  if (refined) writeRefinedAlias(w, withNulls, `${withNullsBase}${omitPin}`, obj);
  else w.line(`export const ${withNulls} = ${withNullsBase}${omitPin};`);
}

/** One documented field in an Insert/Update schema's accepted shape. */
export interface SchemaFieldShape {
  /** The field name (the schema property key). */
  name: string;
  /** Whether the property is optional in the schema (`.optional()` / omitted-OK). */
  optional: boolean;
  /** For the @discriminator field on a TPH subtype's InsertSchema: the pinned
   *  literal value (`z.literal("Bridge")`). Undefined otherwise. */
  pinnedLiteral?: string;
  /** True for @autoSet timestamp fields the schema fills server-side
   *  (`z.string().optional().transform(...)`). */
  autoSet?: boolean;
  /** In a create shape: whether an explicit null is accepted ({@link takesNullOnCreate}). */
  nullable?: boolean;
}

/** True when `obj` is a concrete `object.value` referenced by an `operation.command`'s `@inputRef`. */
function isCommandInputValue(obj: MetaObject, root?: MetaRoot): boolean {
  if (obj.subType !== OBJECT_SUBTYPE_VALUE || obj.isAbstract) return false;
  const resolvedRoot = root ?? (isMetaRoot(obj.root()) ? obj.root() : undefined);
  if (resolvedRoot === undefined) return false;
  for (const api of resolvedRoot.childrenOfType(TYPE_API)) {
    for (const op of api.childrenOfType(TYPE_OPERATION)) {
      if (op.subType !== OPERATION_SUBTYPE_COMMAND) continue;
      if (refTarget(op, OPERATION_ATTR_INPUT_REF) === obj) return true;
    }
  }
  return false;
}

/**
 * Whether a create (or command input) accepts an explicit null for `field`. True for a field that
 * is neither required nor part of the key, including one with a `@default`: leaving the key out
 * asks for the default (or leaves the field untouched), and null asks to clear it. Applies to
 * stored objects and `operation.command` `@inputRef` value objects (so edit forms built from an
 * input object can clear optional fields with null and the server accepts it). Pure value objects
 * and sourceless entities keep no null on their insert shape.
 */
function takesNullOnCreate(
  obj: MetaObject,
  field: MetaField,
  pkFields: ReadonlySet<string>,
  extraValidators?: readonly MetaValidator[],
  root?: MetaRoot,
): boolean {
  return (hasWritableRdbSource(tphStorageObject(obj)) || isCommandInputValue(obj, root))
    && !isRequired(field)
    && !requiredByView(extraValidators)
    && !pkFields.has(field.name);
}

/**
 * The field SET (name + optionality) a create of `<Name>` accepts — derived
 * by the SAME iteration + skip rules `renderInsertSchemaOnly` /
 * `renderZodValidators` use to EMIT that schema, so a documented create-payload
 * shape can never drift from the real schema:
 *   • auto-generated PK fields are omitted (caller doesn't provide them);
 *   • @readOnly fields are omitted (DB / replication owns the write path);
 *   • a TPH subtype's @discriminator field is a pinned `z.literal(value)`;
 *   • @autoSet fields are present but optional (server fills them);
 *   • an ASSIGNED primary key with no @default is required (see
 *     assignedPkFieldNames — its Drizzle column has no default);
 *   • every other field's optionality is `fieldWillBeOptional` (not required, or
 *     carries a @default);
 *   • a stored object's field that is not required also takes an explicit null
 *     (`nullable`), which `<Name>InsertWithNullsSchema` adds and `<Name>InsertSchema` does not have.
 */
export function insertSchemaFields(obj: MetaObject): SchemaFieldShape[] {
  const autoGenPkFields = autoGenPkFieldNames(obj);
  const assignedPkFields = assignedPkFieldNames(obj);
  const pkFields = primaryKeyFieldNames(obj);
  const tphPin = tphDiscriminatorPin(obj);
  const createGroup = resolveWriteGroup(obj, "create");
  checkCreateGroupRequiredFields(obj, createGroup);
  // ADR-0072: the server stamps the owner of a tenant's row, so no input shape carries it.
  const tenantOwner = tenantOwnerFieldOf(obj);
  const out: SchemaFieldShape[] = [];
  for (const child of flatSurfaceFields(obj)) {
    if (autoGenPkFields.has(child.name)) continue;
    // #213 — a derived (origin-bearing) field is read-only (FR-024 §7 / ADR-0028):
    // excluded from the Insert/Update/preserving schemas, exactly like readOnly.
    // "writeOnce" stays IN the create shape — it is settable exactly once.
    if (isReadOnlyMutability(child) || child.isDerived() || child.name === tenantOwner) continue;
    if (tphPin !== undefined && child.name === tphPin.fieldName) {
      out.push({ name: child.name, optional: false, pinnedLiteral: tphPin.value });
      continue;
    }
    const autoSet = child.attr(FIELD_ATTR_AUTO_SET);
    if (autoSet === AUTO_SET_ON_CREATE || autoSet === AUTO_SET_ON_UPDATE) {
      out.push({ name: child.name, optional: true, autoSet: true, nullable: takesNullOnCreate(obj, child, pkFields) });
    } else {
      if (leavesOut(createGroup, child)) continue;
      const viewVals = createGroup.viewValidatorsByField.get(child.name);
      out.push({
        name: child.name,
        optional: isInsertRequiredPk(child, assignedPkFields) ? false : fieldWillBeOptional(child, viewVals),
        nullable: takesNullOnCreate(obj, child, pkFields, viewVals),
      });
    }
  }
  return out;
}

/** Whether a create of `obj` takes an explicit null for some field, so its module declares
 *  `<Name>InsertWithNullsSchema` for it (see {@link writeInsertSchemas}). */
export function createTakesNull(obj: MetaObject): boolean {
  return insertSchemaFields(obj).some((f) => f.nullable === true);
}

/**
 * The schema a generated create parses its body with, as an expression: `<Name>InsertWithNullsSchema`
 * where the entity's module has one, else `<Name>InsertSchema`, without the pinned discriminator
 * for a TPH subtype. `use` imports a name from that module. `withNulls: false` says the module comes
 * from a generator that writes no null-taking schema (`RenderContext.entityCreateBody`).
 */
export function createBodySchema(obj: MetaObject, use: (name: string) => string, withNulls = true): string {
  if (withNulls && createTakesNull(obj)) return use(`${obj.name}InsertWithNullsSchema`);
  const tphPin = tphDiscriminatorPin(obj);
  if (tphPin === undefined) return use(`${obj.name}InsertSchema`);
  if (hasInsertRefinements(obj)) return use(`${obj.name}InsertBodySchema`);
  const discField = flatSurfaceFields(obj).find((f) => f.name === tphPin.fieldName);
  const discKey = tsKey(discField?.effectiveJsonName ?? tphPin.fieldName);
  return `${use(`${obj.name}InsertSchema`)}.omit({ ${discKey}: true })`;
}

/**
 * The field SET the `<Name>UpdateSchema` accepts — same iteration + skip rules
 * as `insertSchemaFields`, but mirroring the UpdateSchema branch of
 * `renderZodValidators`:
 *   • a primary-key field is OMITTED, generated or assigned (the URL names the row);
 *   • a TPH subtype's @discriminator field is OMITTED (clients can't change subtype);
 *   • @autoSet onCreate fields are OMITTED (creation timestamps are immutable);
 *   • @autoSet onUpdate fields are present + optional (server fills them);
 *   • every other field is optional (PATCH semantics).
 */
export function updateSchemaFields(obj: MetaObject): SchemaFieldShape[] {
  const autoGenPkFields = autoGenPkFieldNames(obj);
  const pkFields = primaryKeyFieldNames(obj);
  const tphPin = tphDiscriminatorPin(obj);
  const updateGroup = resolveWriteGroup(obj, "update");
  // ADR-0072: the server stamps the owner of a tenant's row, so no input shape carries it.
  const tenantOwner = tenantOwnerFieldOf(obj);
  const out: SchemaFieldShape[] = [];
  for (const child of flatSurfaceFields(obj)) {
    if (autoGenPkFields.has(child.name)) continue;
    // #213 — a derived (origin-bearing) field is read-only (FR-024 §7 / ADR-0028):
    // excluded from the Insert/Update/preserving schemas, exactly like readOnly.
    if (isReadOnlyMutability(child) || child.isDerived() || child.name === tenantOwner) continue;
    // FR-037 R1 — "writeOnce" leaves the UPDATE shape, and only the update shape.
    // Omitted, not rejected: a key absent from the settable set is STRIPPED on this
    // path today (D1), and the generated edit form submits EVERY registered field
    // (0.19.2 switched the resolver to UpdateSchema on edit and does not
    // diff-and-omit), so 400-on-present would fail every save on every generated
    // edit form for an entity carrying one. Clearing counts as a write, so the
    // FR-035 present-null arm never reaches it either.
    if (isWriteOnceMutability(child)) continue;
    // A primary-key field is the row's identity, which the URL names: an ASSIGNED key is
    // omitted from the update shape exactly like a generated one, so a client-sent id is
    // stripped and can never re-key the row.
    if (pkFields.has(child.name)) continue;
    // TPH subtype discriminator: omitted from the update schema entirely.
    if (tphPin !== undefined && child.name === tphPin.fieldName) continue;
    const autoSet = child.attr(FIELD_ATTR_AUTO_SET);
    if (autoSet === AUTO_SET_ON_CREATE) {
      // Omitted: creation timestamps cannot change after creation.
      continue;
    }
    if (autoSet === AUTO_SET_ON_UPDATE) {
      out.push({ name: child.name, optional: true, autoSet: true });
      continue;
    }
    if (leavesOut(updateGroup, child)) continue;
    // All non-autoSet fields are optional in the update schema (PATCH semantics).
    out.push({ name: child.name, optional: true });
  }
  return out;
}

export function renderZodValidators(obj: MetaObject, ctx?: RenderContext): Frag {
  const w = new TsWriter();
  writeZodValidators(w, obj, ctx);
  return w.toFrag();
}

/**
 * Write the insert and update schemas, their input types and (for an @autoSet entity) the
 * preserving insert shape into `w`, after the local helpers their field lines use.
 */
export function writeZodValidators(w: TsWriter, obj: MetaObject, ctx?: RenderContext): void {
  const usesBefore = helperUses();
  const autoGenPkFields = autoGenPkFieldNames(obj);
  const pkFields = primaryKeyFieldNames(obj);
  const assignedPkFields = assignedPkFieldNames(obj);
  const tphPin = tphDiscriminatorPin(obj);
  const createGroup = resolveWriteGroup(obj, "create");
  const updateGroup = resolveWriteGroup(obj, "update");
  checkCreateGroupRequiredFields(obj, createGroup);

  const insertFieldLines: Frag[] = [];
  const updateFieldLines: Frag[] = [];
  // #203 — the `insertPreserving` escape hatch's schema: same shape as the insert
  // schema, but @autoSet columns are written VERBATIM (no create-time now()
  // transform). Only emitted when the entity declares @autoSet fields.
  const preservingFieldLines: Frag[] = [];
  const emitPreserving = hasAutoSetFields(obj);
  // ADR-0072: the server stamps the owner of a tenant's row, so no input shape carries it.
  const tenantOwner = tenantOwnerFieldOf(obj);
  const nullFields: MetaField[] = [];
  const preservingNullFields: MetaField[] = [];
  for (const child of flatSurfaceFields(obj)) {
    if (autoGenPkFields.has(child.name)) continue;
    // FR-037 R1: an @mutability:"readOnly" field appears in neither InsertSchema
    // nor UpdateSchema. The DB / trigger / replication owns the write path; the app
    // must not pass these values in POST/PATCH bodies (routesFile enforces the same
    // contract at the boundary with a 400 response).
    // #213 — a derived (origin-bearing) field is read-only (FR-024 §7 / ADR-0028):
    // excluded from the Insert/Update/preserving schemas, exactly like readOnly.
    if (isReadOnlyMutability(child) || child.isDerived() || child.name === tenantOwner) continue;

    // FR-017 Tier 1: TPH subtype pins its discriminator field to z.literal(...).
    // The discriminator is implicit on subtype rows (controlled by URL / insert
    // path) — the app never writes it via the body and never updates it.
    // Insert: pinned literal. Update: omitted entirely (clients can't change subtype).
    const jKey = tsKey(child.effectiveJsonName);
    if (tphPin !== undefined && child.name === tphPin.fieldName) {
      const litLine = frag(jKey, ": z.literal(", JSON.stringify(tphPin.value), ")");
      insertFieldLines.push(litLine);
      preservingFieldLines.push(litLine);
      continue;
    }

    const autoSet = child.attr(FIELD_ATTR_AUTO_SET);
    if (takesNullOnCreate(obj, child, pkFields)) preservingNullFields.push(child);

    // Insert schema: @autoSet fields use transform (always override client input).
    if (autoSet === AUTO_SET_ON_CREATE || autoSet === AUTO_SET_ON_UPDATE) {
      if (takesNullOnCreate(obj, child, pkFields)) nullFields.push(child);
      insertFieldLines.push(frag(jKey, ": ", autoSetStampExpr(ctx)));
      // Preserving schema: the @autoSet column is validated verbatim (its natural
      // field expr) so an import/restore keeps the caller's original timestamp.
      preservingFieldLines.push(frag(jKey, ": ", zodFieldExpr(child, obj, ctx)));
    } else {
      const insertRequiredPk = isInsertRequiredPk(child, assignedPkFields);
      const preservingLine = frag(jKey, ": ", zodFieldExpr(child, obj, ctx, insertRequiredPk));
      preservingFieldLines.push(preservingLine);
      if (!leavesOut(createGroup, child)) {
        const createViewVals = createGroup.viewValidatorsByField.get(child.name);
        if (takesNullOnCreate(obj, child, pkFields, createViewVals)) nullFields.push(child);
        const fieldLine = createViewVals === undefined
          ? preservingLine
          : frag(jKey, ": ", zodFieldExpr(child, obj, ctx, insertRequiredPk, false, createViewVals));
        insertFieldLines.push(fieldLine);
      }
    }

    // FR-037 R1 — "writeOnce": present in Insert + preserving (both are CREATE
    // shapes), absent from Update. Same mechanism that drops @autoSet onCreate
    // below; a value presented on PATCH is stripped, not 400'd (see
    // updateSchemaFields for the grounding).
    if (isWriteOnceMutability(child)) continue;
    // The row's identity is the URL's: an ASSIGNED primary key leaves the update shape too
    // (a generated one never entered it), so a client-sent id is stripped, never a re-key.
    if (pkFields.has(child.name)) continue;

    // Update schema: @autoSet onCreate → omit entirely; onUpdate → transform
    if (autoSet === AUTO_SET_ON_CREATE) {
      // Omit: creation timestamps cannot be changed after creation
    } else if (autoSet === AUTO_SET_ON_UPDATE) {
      updateFieldLines.push(frag(jKey, ": ", autoSetStampExpr(ctx)));
    } else {
      if (leavesOut(updateGroup, child)) continue;
      const updateViewVals = updateGroup.viewValidatorsByField.get(child.name);
      // All non-autoSet fields are optional in the update schema (PATCH semantics).
      // zodFieldExpr already appends .optional() when the field is non-required
      // OR has a default; only append once more when it didn't.
      const baseExpr = zodFieldExpr(child, obj, ctx, false, false, updateViewVals);
      let expr = fieldWillBeOptional(child, updateViewVals) ? baseExpr : frag(baseExpr, ".optional()");
      // FR-035 PATCH-2: a NON-@required field additionally accepts an explicit
      // null — a present null CLEARS the column (`.set({field: null})` writes NULL).
      // Keyed on required-ness, NOT fieldWillBeOptional: a required-with-@default
      // field stays non-nullable so an explicit null on it is a 400 (validation),
      // never a silent clear.
      if (!isRequired(child) && !requiredByView(updateViewVals)) expr = frag(expr, ".nullable()");
      updateFieldLines.push(frag(jKey, ": ", expr));
    }
  }

  // ADR-0044/#228 — schema + type-alias names follow the object's EMITTED name.
  // For entities (never in the value-object collision set) and non-colliding value
  // objects this equals `obj.name` (byte-identical).
  const objName = ctx ? ctx.valueObjectEmittedName(obj) : obj.name;
  const insertSchemaName = `${objName}InsertSchema`;
  const updateSchemaName = `${objName}UpdateSchema`;
  const { create: createName, patch: patchName } = entityTypeNames(obj, { name: objName });

  const z = w.use("z", "zod");
  writeHelpersSince(w, usesBefore);

  writeInsertSchemas(w, obj, objName, insertFieldLines, nullFields, ctx);

  w.blank();
  writeDocsFor(w, obj);
  writeZodObject(w, [`export const ${updateSchemaName} = ${z}.object(`], updateFieldLines, "});");

  w.blank();
  w.doc(
    `Typed create shape for ${objName}: the insert schema's INPUT (pre-transform) type. A`,
    `renamed/dropped/misspelt field is a compile error at every \`create${objName}\` call site;`,
    "the schema still validates at runtime.",
  );
  w.line(`export type ${createName} = ${z}.input<typeof ${insertSchemaName}>;`);

  w.blank();
  w.doc(
    `Typed patch shape for ${objName}: every settable field, optional (FR-035 PATCH). A`,
    `renamed/dropped field is a compile error at every \`update${objName}\` call site.`,
  );
  w.line(`export type ${patchName} = ${z}.input<typeof ${updateSchemaName}>;`);

  // #203 — emit the preserving insert-shape only for @autoSet entities (nothing to
  // preserve otherwise). Backs `insertPreserving<Entity>` (import/restore/replication).
  if (emitPreserving) {
    w.blank();
    w.doc(
      `Insert-shape for import / restore / replication of ${objName}: identical to`,
      `${insertSchemaName}, but the @autoSet timestamp columns are written VERBATIM`,
      "(no create-time now() stamp) so the caller's original values are preserved.",
    );
    writePreservingSchemas(w, obj, objName, preservingFieldLines, preservingNullFields);
    w.blank();
    w.doc(`Typed input of \`insertPreserving${objName}\` — ${objName}InsertPreservingSchema's pre-transform shape.`);
    w.line(`export type ${objName}CreatePreserving = ${z}.input<typeof ${objName}InsertPreservingSchema>;`);
  }
}

/**
 * Write `<Name>InsertPreservingSchema` and, when a field takes null, the
 * `<Name>InsertPreservingWithNullsSchema` that `insertPreserving<Name>` parses with, built as
 * {@link writeInsertSchemas} builds a create's. A null @autoSet column counts as left out, as a
 * create's stamp has it.
 */
function writePreservingSchemas(
  w: TsWriter,
  obj: MetaObject,
  objName: string,
  fieldLines: readonly Frag[],
  nullFields: readonly MetaField[],
): void {
  const z = w.use("z", "zod");
  const preserving = `${objName}InsertPreservingSchema`;
  if (nullFields.length === 0) {
    writeInsertObject(w, `export const ${preserving} = ${z}.object(`, fieldLines, obj);
    return;
  }
  let shape = preserving;
  if (hasInsertRefinements(obj)) {
    shape = `${objName}InsertPreservingBaseSchema`;
    writeZodObject(w, [`const ${shape} = ${z}.object(`], fieldLines, "});");
    w.blank();
    writeRefinedAlias(w, preserving, shape, obj);
  } else {
    writeInsertObject(w, `export const ${preserving} = ${z}.object(`, fieldLines, obj);
  }
  const withNulls = `${objName}InsertPreservingWithNullsSchema`;
  w.blank();
  w.doc(`What \`insertPreserving${objName}\` accepts: ${preserving}, and an explicit null where the column may hold none.`);
  writeInsertObject(w, `export const ${withNulls} = ${shape}.extend(`, nullFields.map((f) => {
    const jName = f.effectiveJsonName;
    return frag(tsKey(jName), `: ${shapePropAccess(shape, jName)}.nullable()`,
      f.attr(FIELD_ATTR_AUTO_SET) === undefined ? "" : ".transform((value) => value ?? undefined)");
  }), obj);
}

/**
 * ADR-0036/0037 Wave 3 — the CANONICAL hostname matcher for @stringFormat:
 * hostname, emitted as a Zod `.regex(...)` literal. The matcher lives in codegen
 * (NOT author validator.regex) so every port can replicate the SAME canonical
 * form — cross-language regex engines diverge, so the byte-identical source of
 * truth is this one expression. RFC 1123 labels: 1–63 chars each, alphanumeric
 * + internal hyphens, dot-separated; total form anchored.
 */
export const HOSTNAME_REGEX_LITERAL =
  "/^(?=.{1,253}$)([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(?:\\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/";

/** The wire shape of a `field.uuid` value: 8-4-4-4-12 hex, either case. */
export const UUID_REGEX_LITERAL = "/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/";

/** Zod expression for a scalar value subtype (used for a field.map's @valueType). */
function zodScalarFor(subType: string): string {
  if (subType === FIELD_SUBTYPE_INT || subType === FIELD_SUBTYPE_LONG || subType === FIELD_SUBTYPE_CURRENCY) return "z.number().int()";
  if (subType === FIELD_SUBTYPE_DOUBLE || subType === FIELD_SUBTYPE_FLOAT) return "z.number()";
  if (subType === FIELD_SUBTYPE_BOOLEAN) return "z.boolean()";
  // A map value is JSON in a jsonb column — always the ISO string, never a Date.
  if (subType === FIELD_SUBTYPE_DATE) return ZOD_DATE_EXPR;
  if (subType === FIELD_SUBTYPE_TIME) return ZOD_TIME_EXPR;
  if (subType === FIELD_SUBTYPE_TIMESTAMP) return ZOD_TIMESTAMP_EXPR;
  return "z.string()"; // string/uuid/decimal/enum on the wire
}

/** The `@provided` value objects being inlined, each with the name of the recursive function
 *  that writes it, or null while it has none. */
type ProvidedInlining = ReadonlyMap<string, string | null>;

/**
 * Inline Zod schema for an externally-provided value object (`object.value @provided: true`).
 * No `<VO>.ts` module is emitted for a provided value object, so consumers cannot import
 * `<VO>InsertSchema` from one — instead, validation rules declared on the value object's model
 * fields (and cross-field validators on write shapes) are emitted inline and typed onto the
 * imported external class via `.transform((v) => v as <VO>)` (compatible with both Zod 3 and 4).
 */
export function inlineProvidedValueObjectZod(
  vo: MetaObject,
  ctx: RenderContext,
  importFromPkg: string | undefined,
  readShape = false,
  /** The emitting file's path relative to outDir, for a file that does not sit beside its
   *  package's entity modules. Every import in the inlined schema resolves from it. */
  fromPath?: string,
  seen: ProvidedInlining = new Map(),
): Frag {
  const key = vo.resolutionKey();
  const open = seen.get(key);
  if (typeof open === "string") return frag(`z.lazy(${open})`);
  // A value object that reaches itself is written once more as a named function, which its
  // own references then call, so every depth is held to the same rules.
  const helper = open === null ? `recursive${localTypeName(vo, ctx.loadedRoot)}Schema` : null;
  const nextSeen = new Map(seen).set(key, helper);

  const local = localTypeName(vo, ctx.loadedRoot);
  const spec = fromPath === undefined
    ? providedValueObjectImportSpecifier(ctx, vo, importFromPkg)
    : providedValueObjectImportSpecifierFromPath(ctx, vo, fromPath);
  const typeSym = importType(vo.name, spec, local);

  const entries: Frag[] = [];
  for (const child of flatSurfaceFields(vo)) {
    const expr = zodFieldExpr(child, vo, ctx, false, readShape, undefined, importFromPkg, nextSeen, fromPath);
    entries.push(frag(tsKey(child.effectiveJsonName), ": ", expr));
  }

  let out: Frag = entries.length === 0
    ? frag("z.object({})")
    : frag("z.object({ ", ...entries.flatMap((e, i) => (i === 0 ? [e] : [", ", e])), " })");

  if (!readShape) {
    const refinement = crossFieldRefinement(vo);
    if (refinement.rules.length > 0) {
      const rw = new CodeWriter();
      rw.open(".superRefine((row, ctx) => {");
      writeRefinementBody(rw, refinement);
      rw.close("})");
      out = frag(out, rw.toString().trimEnd());
    }
  }
  out = frag(out, ".transform((v) => v as ", typeSym, ")");
  return helper === null ? out : frag(`z.lazy(function ${helper}(): z.ZodTypeAny { return `, out, "; })");
}

/**
 * Emit `export const <stem>InputSchema = <inlineZod>;` and `export type <stem>Input = <External>;`
 * for an operation whose `@inputRef` is a `@provided` value object, including any wire helpers
 * (`utcTimestamp`, `decimal`, `duration`) the inlined fields require.
 */
export function writeOperationProvidedInputSchema(
  w: TsWriter,
  stem: string,
  vo: MetaObject,
  ctx: RenderContext,
  fromPath: string,
): void {
  const usesBefore = helperUses();
  const spec = providedValueObjectImportSpecifierFromPath(ctx, vo, fromPath);
  const expr = inlineProvidedValueObjectZod(vo, ctx, undefined, false, fromPath);
  w.use("z", "zod");
  if (utcTimestampUses > usesBefore.utc || decimalWriteUses > usesBefore.decimal || durationWriteUses > usesBefore.duration) {
    writeHelpersSince(w, usesBefore);
  }
  const local = localTypeName(vo, ctx.loadedRoot);
  const typeName = w.useType(vo.name, spec, local);
  w.line(`export const ${stem}InputSchema = `, expr, ";");
  w.line(`export type ${stem}Input = ${typeName};`);
}

/** `<VO>InsertSchema` of the generated value object `field` names, from the emitting file. */
function insertSchemaImport(
  ctx: RenderContext,
  field: MetaField,
  fromPkg: string | undefined,
  fromPath: string | undefined,
): TsImport {
  const vo = ctx.resolveValueObject(field);
  if (fromPath === undefined || vo === undefined || !isMetaObject(vo)) {
    return valueObjectFieldImport(ctx, field, fromPkg, "InsertSchema", false);
  }
  const specifier = contractSpecifier(fromPath, contractValuePath(ctx.outputLayout, vo), ctx.extStyle);
  return importName(`${vo.name}InsertSchema`, specifier, `${ctx.resolveValueObjectName(field)}InsertSchema`);
}

function zodFieldExpr(
  field: MetaField,
  owner?: MetaObject,
  ctx?: RenderContext,
  /** Suppress the trailing `.optional()`. Set by the insert-shape emitters for an
   *  assigned PK (see assignedPkFieldNames) and by the TPH read shape, where every
   *  column is a present key. The UPDATE shape must stay optional (PATCH semantics). */
  forceRequired = false,
  /** The TPH READ shape parses rows the database already holds, so it keeps the
   *  calendar/clock subtypes a bare `z.string()`: a row written before the write-side
   *  format check existed must still read back. Every other caller builds a WRITE shape. */
  readShape = false,
  /** Additional validators attached to the active create/update view (ADR-0075). */
  extraValidators?: readonly MetaValidator[],
  /** The package of the file being emitted (for cross-module imports inside an inlined
   *  `@provided` value object). Defaults to `owner`'s effective package. */
  importFromPkg?: string,
  /** The `@provided` value objects being inlined around this field. */
  seenProvided?: ProvidedInlining,
  /** See {@link inlineProvidedValueObjectZod}. */
  fromPath?: string,
): Frag {
  const fromPkg = importFromPkg !== undefined ? importFromPkg : (owner ? effectivePackage(owner) : undefined);
  // `@dbColumnType: jsonb` on a scalar (legal only on field.string) is the
  // sanctioned "open JSON bag" escape hatch — a genuinely untyped JSON column
  // with no value-object to reference. Its Drizzle column is a bare `jsonb()`,
  // which node-postgres returns as a PARSED JS value (object/array/scalar), not
  // a string. Emitting `z.string()` here would 400-reject the real value on
  // insert and fail the same schema on read-back, contradicting the column type
  // AND the native-object runtime-return contract (ADR-0019). Emit `z.unknown()`
  // (jsonb holds any JSON value — same treatment as an objectRef-less
  // field.object below).
  if (field.attr(FIELD_ATTR_DB_COLUMN_TYPE) === DB_COLUMN_TYPE_JSONB) {
    let base: Frag = frag("z.unknown()");
    if (field.resolvedIsArray()) base = frag("z.array(", base, ")");
    return appendValidatorChain(base, field, forceRequired, extraValidators);
  }

  // FIELD_SUBTYPE_OBJECT: emit z.array(<Ref>InsertSchema) / <Ref>InsertSchema
  // via an import symbol so the writer hoists the cross-module import. Without this the
  // field used to collapse to z.string() / z.array(z.string()) and downstream
  // JSON Schema (e.g. LLM tool_use input_schema) lost the nested object shape.
  if (field.subType === FIELD_SUBTYPE_OBJECT) {
    const ref = field.attr(FIELD_ATTR_OBJECT_REF);
    if (typeof ref === "string" && ref.length > 0) {
      const target = ctx?.resolveValueObject(field);
      if (ctx && target !== undefined && isMetaObject(target) && isProvidedValueObject(target)) {
        let base: Frag = inlineProvidedValueObjectZod(target, ctx, fromPkg, readShape, fromPath, seenProvided);
        if (field.resolvedIsArray()) base = frag("z.array(", base, ")");
        return appendValidatorChain(base, field, forceRequired);
      }
      // @objectRef may be authored fully-qualified or bare. The referenced
      // <Ref>InsertSchema is the bound value object's, imported under its local name
      // (aliased when another object shares the short name) through the
      // shared layout/package/extStyle-aware helper the field's TS type + Drizzle
      // .$type<> use, so all three agree. Without owner/ctx (bare unit-test calls)
      // fall back to the bare name + flat same-dir.
      const refImp = (ctx && owner)
        ? insertSchemaImport(ctx, field, fromPkg, fromPath)
        : importName(`${stripPackage(ref)}InsertSchema`, `./${stripPackage(ref)}.js`);
      let base: Frag = frag(refImp);
      if (field.resolvedIsArray()) base = frag("z.array(", base, ")");
      return appendValidatorChain(base, field, forceRequired, extraValidators);
    }
    // No resolvable @objectRef — fall through to z.unknown(); downstream code
    // can still pass a value through but loses validation.
    let base: Frag = frag("z.unknown()");
    if (field.resolvedIsArray()) base = frag("z.array(", base, ")");
    return appendValidatorChain(base, field, forceRequired, extraValidators);
  }

  // field.map → z.record(z.string(), V): value is a VO's InsertSchema (@objectRef)
  // or a scalar zod (@valueType). Keys are always strings.
  if (field.subType === FIELD_SUBTYPE_MAP) {
    const ref = field.attr(FIELD_ATTR_OBJECT_REF);
    if (typeof ref === "string" && ref.length > 0) {
      const target = ctx?.resolveValueObject(field);
      if (ctx && target !== undefined && isMetaObject(target) && isProvidedValueObject(target)) {
        return appendValidatorChain(
          frag("z.record(z.string(), ", inlineProvidedValueObjectZod(target, ctx, fromPkg, readShape, fromPath, seenProvided), ")"),
          field,
          forceRequired,
        );
      }
      const refImp = (ctx && owner)
        ? insertSchemaImport(ctx, field, fromPkg, fromPath)
        : importName(`${stripPackage(ref)}InsertSchema`, `./${stripPackage(ref)}.js`);
      return appendValidatorChain(frag("z.record(z.string(), ", refImp, ")"), field, forceRequired, extraValidators);
    }
    const vt = field.attr(FIELD_ATTR_VALUE_TYPE);
    return appendValidatorChain(frag("z.record(z.string(), ", zodScalarFor(typeof vt === "string" ? vt : "string"), ")"), field, forceRequired, extraValidators);
  }

  let baseStr: string;
  switch (field.subType) {
    case FIELD_SUBTYPE_INT:
    case FIELD_SUBTYPE_CURRENCY:
    case FIELD_SUBTYPE_LONG:
      baseStr = "z.number().int()";
      break;
    case FIELD_SUBTYPE_DOUBLE:
    case FIELD_SUBTYPE_FLOAT:
      baseStr = "z.number()";
      break;
    case FIELD_SUBTYPE_BOOLEAN:
      baseStr = "z.boolean()";
      break;
    // Calendar date / time-of-day — always ISO-string-shaped, not governed by
    // timestampMode. A WRITE shape checks that shape (date-time-regex.ts); the TPH
    // READ shape keeps a bare string, so a row that predates the check still parses.
    case FIELD_SUBTYPE_DATE:
      baseStr = readShape ? "z.string()" : ZOD_DATE_EXPR;
      break;
    case FIELD_SUBTYPE_TIME: {
      // A MySQL TIME column refuses an offset (date-time-regex.ts). A value object's member
      // is JSON, which stores any string, so it keeps the portable check.
      const mysqlColumn = ctx?.dialect === "mysql" && owner?.subType !== OBJECT_SUBTYPE_VALUE;
      baseStr = readShape ? "z.string()" : mysqlColumn ? ZOD_TIME_NO_OFFSET_EXPR : ZOD_TIME_EXPR;
      break;
    }
    case FIELD_SUBTYPE_TIMESTAMP: {
      // Must agree with column-mapper.ts's mapColumnType, which already honors
      // ctx.timestampMode for the Drizzle column itself — z.string() here regardless would
      // disagree with a "date"-mode column (Date-typed) and fail to typecheck downstream
      // (reported against an adopting project).
      //
      // IMPORTANT 5: a VO-hosted (object.value) timestamp is jsonb storage —
      // inherently ISO-string JSON, never a live `Date` — so it stays z.string()
      // regardless of ctx.timestampMode; that matches the VO structural interface
      // (inferred-types.ts's SCALAR_TS_BY_SUBTYPE, deliberately NOT mode-aware —
      // the two are documented as lock-step). An entity/TPH-subtype field (a real
      // DB column) honors the mode.
      const voHosted = owner?.subType === OBJECT_SUBTYPE_VALUE;
      // CRITICAL 1: z.coerce.date() (not z.date()) — the ONE expression correct
      // for both readers of zodFieldExpr's output: the TPH read schema parses DB
      // rows (already a `Date` under pg date mode — z.coerce.date() passes a
      // Date through unchanged) while insert/update/preserving parse wire JSON
      // (an ISO string — z.coerce.date() parses it; z.date() would reject it).
      // A WRITE shape rewrites a zoned value to UTC (date-time-regex.ts) — except on an
      // @localTime field, which is a wall clock: shifting it would change its meaning.
      const localTime = field.attr(FIELD_ATTR_LOCAL_TIME) === true;
      baseStr = ctx?.timestampMode === "date" && !voHosted
        ? "z.coerce.date()"
        : readShape ? "z.string()" : localTime ? ZOD_TIMESTAMP_EXPR : ZOD_TIMESTAMP_UTC_EXPR;
      if (baseStr === ZOD_TIMESTAMP_UTC_EXPR) utcTimestampUses++;
      break;
    }
    case FIELD_SUBTYPE_ENUM: {
      const values = enumValues(field);
      if (values === undefined) {
        baseStr = "z.string()";
        break;
      }
      // FR-019: a field extending a MATERIALIZED root-level abstract enum uses the
      // shared `<E>Enum` Zod const (imported from ./enums) instead of inlining
      // z.enum([...]). A @provided enum keeps inline z.enum([...]) — validation
      // stays metaobjects-owned (the @values SSOT); only the TS type is external.
      // Inline enums (and bare-ctx unit-test calls) keep inlining as before.
      if (ctx !== undefined) {
        const shared = sharedEnumForField(field);
        if (shared !== undefined && !shared.provided) {
          const constName = sharedEnumZodConstName(shared.name);
          const spec = fromPath === undefined
            ? sharedEnumImportSpecifier(ctx, fromPkg)
            : contractSpecifier(fromPath, `${SHARED_ENUMS_BASENAME}.ts`, ctx.extStyle);
          const sharedConst = importName(constName, spec);
          let base: Frag = frag(sharedConst);
          if (field.resolvedIsArray()) base = frag("z.array(", base, ")");
          return appendValidatorChain(base, field, forceRequired, extraValidators);
        }
      }
      baseStr = zodEnumExpr(values);
      break;
    }
    case FIELD_SUBTYPE_URI:
      // ADR-0036/0037 Wave 3: a URI/URL string — codegen owns the canonical
      // URL matcher (Zod .url()), never author regex. #234: @lenient opts out
      // of well-formedness — bind a plain string.
      baseStr = field.attr(FIELD_ATTR_LENIENT) === true ? "z.string()" : "z.string().url()";
      break;
    case FIELD_SUBTYPE_INET:
      // ADR-0036/0037 Wave 3 + #234: an IP-address string (v4 or v6 literal) —
      // codegen owns the canonical IP matcher. Zod-version-agnostic regex union
      // (Zod 4 removed `z.string().ip()`); see net-regex.ts. @lenient → a plain string.
      baseStr = field.attr(FIELD_ATTR_LENIENT) === true ? "z.string()" : ZOD_INET_EXPR;
      break;
    case FIELD_SUBTYPE_DURATION:
      // An ISO-8601 duration (weeks, days, hours, minutes, seconds; no years or months). A WRITE
      // shape rewrites it to the canonical form (duration-wire-helper.ts), so equal spans are
      // equal strings on the wire and in a jsonb value object (the column codec binds the
      // column's own form); the TPH read shape parses rows the codec has already put in it.
      if (readShape) {
        baseStr = ZOD_DURATION_EXPR;
        break;
      }
      baseStr = ZOD_DURATION_WRITE_EXPR;
      durationWriteUses++;
      break;
    case FIELD_SUBTYPE_STRING: {
      // ADR-0036/0037 Wave 3: @stringFormat narrows a plain string to a closed
      // validated format. The canonical matcher per format lives HERE (codegen),
      // not author validator.regex. The field stays a plain string.
      const fmt = field.attr(FIELD_ATTR_STRING_FORMAT);
      if (fmt === STRING_FORMAT_EMAIL) {
        baseStr = "z.string().email()";
      } else if (fmt === STRING_FORMAT_HOSTNAME) {
        baseStr = `z.string().regex(${HOSTNAME_REGEX_LITERAL})`;
      } else {
        baseStr = "z.string()";
      }
      break;
    }
    case FIELD_SUBTYPE_DECIMAL: {
      // ADR-0019 Amendment 1 (W2, W3): a WRITE shape takes a decimal as a string in the
      // JSON-number grammar or a JSON number, stores its canonical string, and refuses what the
      // column cannot hold. A decimal inside a jsonb value object follows the same rule (captain
      // ruling C1: its @precision / @scale bound it, the stored JSON holds the canonical string).
      // Only the TPH read shape, which parses rows the database already holds, keeps a bare string.
      if (readShape) {
        baseStr = "z.string()";
        break;
      }
      const precision = field.attr(FIELD_ATTR_PRECISION);
      const scale = field.attr(FIELD_ATTR_SCALE);
      baseStr = zodDecimalWriteExpr(
        typeof precision === "number" ? precision : undefined,
        typeof scale === "number" ? scale : undefined,
      );
      decimalWriteUses++;
      break;
    }
    case FIELD_SUBTYPE_UUID:
      // The 8-4-4-4-12 hex shape, the same check the filter parser applies to a uuid
      // operand. Without it a malformed value (`"nope"` in a uuid FK) reached Postgres and
      // answered 500 ("invalid input syntax for type uuid") instead of a 400. Deliberately
      // not Zod's `.uuid()`: Zod 4 also demands RFC version bits, which would refuse
      // well-formed keys such as 00000000-0000-0000-0000-000000000001. The TPH read shape
      // keeps a bare string, as it does for every other format check.
      baseStr = readShape ? "z.string()" : `z.string().regex(${UUID_REGEX_LITERAL}, "Invalid uuid")`;
      break;
    default:
      baseStr = "z.string()";
      break;
  }

  if (field.resolvedIsArray()) baseStr = `z.array(${baseStr})`;
  return appendValidatorChain(frag(baseStr), field, forceRequired, extraValidators);
}

/** Mirrors the optional-or-not decision inside appendValidatorChain so the update-schema
 *  caller can avoid stacking a second `.optional()` onto an already-optional expression. */
export function fieldWillBeOptional(field: MetaField, extraValidators?: readonly MetaValidator[]): boolean {
  const hasDefault = hasStartingValue(field);
  return (!isRequired(field) && !requiredByView(extraValidators)) || hasDefault;
}

/** Numeric field subtypes whose Zod base is `z.number()` — value bounds apply. */
export const NUMERIC_FIELD_SUBTYPES = new Set<string>([
  FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT,
]);

/** What a field's validators and attributes require of its value, folded once for every emitter
 *  that enforces them (the Zod chain below, and the plain-contracts readers). */
export interface FieldBounds {
  /** `@required`, or a validator.required. */
  readonly isRequired: boolean;
  /** Character bounds of a scalar string; the implicit floor of a required one included. */
  readonly minLen: number | undefined;
  readonly maxLen: number | undefined;
  /** The first full-match pattern source (`^(?:…)$`) of a scalar string (back-compat alias for `patterns[0]`). */
  readonly pattern: string | undefined;
  /** All full-match pattern sources (`^(?:…)$`) of a scalar string (field + active view validators). */
  readonly patterns: readonly string[];
  /** Value bounds of a scalar number. */
  readonly numMin: number | undefined;
  readonly numMax: number | undefined;
  /** Element-count bounds of an array. */
  readonly arrMin: number | undefined;
  readonly arrMax: number | undefined;
}

/** The {@link FieldBounds} that apply to `field`'s own shape: an array has only its element
 *  counts, a scalar string its lengths and pattern(s), a scalar number its range. */
export function fieldBounds(field: MetaField, extraValidators?: readonly MetaValidator[]): FieldBounds {
  let isRequired = field.attr(FIELD_ATTR_REQUIRED) === true;
  let maxLen: number | undefined = field.attr(FIELD_ATTR_MAX_LENGTH) as number | undefined;
  let minLen: number | undefined;
  const rawPatterns: string[] = [];
  let numMin: number | undefined;
  let numMax: number | undefined;
  let arrMin: number | undefined;
  let arrMax: number | undefined;
  const allValidators = extraValidators === undefined || extraValidators.length === 0
    ? field.validators()
    : [...field.validators(), ...extraValidators];
  for (const child of allValidators) {
    if (child.subType === VALIDATOR_SUBTYPE_REQUIRED) isRequired = true;
    // ADR-0039: resolving — a validator may inherit @min/@max/@pattern via extends
    // (matches Java attrInt's resolving getMetaAttr(attr)).
    if (child.subType === VALIDATOR_SUBTYPE_LENGTH) {
      const max = child.attr(VALIDATOR_ATTR_MAX);
      const min = child.attr(VALIDATOR_ATTR_MIN);
      // FR-036 A3: @maxLength × validator.length @max = strictest-wins (min).
      // maxLen already carries the field-level @maxLength; fold the validator's
      // @max in as a lower bound so the effective cap is min(@maxLength, @max).
      if (typeof max === "number") maxLen = maxLen === undefined ? max : Math.min(maxLen, max);
      if (typeof min === "number") minLen = minLen === undefined ? min : Math.max(minLen, min);
    }
    if (child.subType === VALIDATOR_SUBTYPE_REGEX) {
      const p = child.attr(VALIDATOR_ATTR_PATTERN);
      if (typeof p === "string" && !rawPatterns.includes(p)) rawPatterns.push(p);
    }
    if (child.subType === VALIDATOR_SUBTYPE_NUMERIC) {
      const max = child.attr(VALIDATOR_ATTR_MAX);
      const min = child.attr(VALIDATOR_ATTR_MIN);
      if (typeof max === "number") numMax = numMax === undefined ? max : Math.min(numMax, max);
      if (typeof min === "number") numMin = numMin === undefined ? min : Math.max(numMin, min);
    }
    if (child.subType === VALIDATOR_SUBTYPE_ARRAY) {
      const max = child.attr(VALIDATOR_ATTR_MAX);
      const min = child.attr(VALIDATOR_ATTR_MIN);
      if (typeof max === "number") arrMax = arrMax === undefined ? max : Math.min(arrMax, max);
      if (typeof min === "number") arrMin = arrMin === undefined ? min : Math.max(arrMin, min);
    }
  }

  // A `field.string` + `@dbColumnType: jsonb` open bag has a `z.unknown()` base, so
  // the string character-count validators (.min/.max/.regex) do NOT apply — chaining
  // `.min(1)` for a required bag yields `z.unknown().min(1)`, a TS compile error.
  // "Required" for an open bag means non-optional only (handled by the optional()
  // logic below). A jsonb ARRAY still gets element-count bounds via the array branch.
  const isJsonbBag = field.attr(FIELD_ATTR_DB_COLUMN_TYPE) === DB_COLUMN_TYPE_JSONB;

  const isArray = field.resolvedIsArray();
  const isText = !isArray && field.subType === FIELD_SUBTYPE_STRING && !isJsonbBag;
  const isNumber = !isArray && NUMERIC_FIELD_SUBTYPES.has(field.subType);
  // FR-036 Pin 1: a @required string is non-empty by default (implicit floor of
  // 1) — but an explicitly authored `validator.length @min` is ALWAYS
  // authoritative over that floor (#224 / ADR-0044): `@min: 0` opts back to
  // presence-only, restoring "must be provided, may be empty". The floor
  // applies only when no @min was authored at all. A non-required field keeps
  // its authored @min unchanged (undefined -> 0, i.e. no minimum).
  const effectiveMin = minLen !== undefined ? minLen : isRequired ? 1 : 0;
  // FR-036 Pin 2: validator.regex @pattern is FULL-MATCH — the whole value
  // must match. JS RegExp.test searches, so anchor as ^(?:…)$ (always-wrap;
  // a redundant anchor on an already-anchored pattern still matches identically).
  const patterns = isText ? rawPatterns.map((p) => `^(?:${p})$`) : [];
  return {
    isRequired,
    minLen: isText && effectiveMin > 0 ? effectiveMin : undefined,
    maxLen: isText ? maxLen : undefined,
    pattern: patterns[0],
    patterns,
    numMin: isNumber ? numMin : undefined,
    numMax: isNumber ? numMax : undefined,
    arrMin: isArray ? arrMin : undefined,
    arrMax: isArray ? arrMax : undefined,
  };
}

/** Append .min/.max/.regex/.optional() based on field-level validators + required state.
 *
 * Bound semantics by field shape:
 *  - string (scalar)        → .min/.max = character count (validator.length + @maxLength)
 *  - numeric (scalar)       → .min/.max = numeric value     (validator.numeric)
 *  - array (any element)    → .min/.max = element count     (validator.array)
 */
function appendValidatorChain(
  base: Frag,
  field: MetaField,
  forceRequired = false,
  extraValidators?: readonly MetaValidator[],
): Frag {
  const b = fieldBounds(field, extraValidators);
  const fieldPatternSet = extraValidators !== undefined && extraValidators.length > 0
    ? new Set(fieldBounds(field).patterns)
    : undefined;
  let chain: Frag = base;
  // A bound is set only where it applies, so at most one of these pairs is.
  for (const [min, max] of [[b.arrMin, b.arrMax], [b.minLen, b.maxLen], [b.numMin, b.numMax]]) {
    if (min !== undefined) chain = frag(chain, ".min(", min, ")");
    if (max !== undefined) chain = frag(chain, ".max(", max, ")");
  }
  for (const p of b.patterns) {
    if (fieldPatternSet !== undefined && !fieldPatternSet.has(p)) {
      chain = frag(chain, ".regex(new RegExp(", JSON.stringify(p), '), "Invalid format")');
    } else {
      chain = frag(chain, ".regex(new RegExp(", JSON.stringify(p), "))");
    }
  }

  // An assigned PK is insert-REQUIRED whatever @required says — its Drizzle
  // column has no default, so an optional value cannot typecheck into
  // `.values()`. Only the caller knows this (the update/read shapes must stay
  // optional), hence the explicit opt-in. See assignedPkFieldNames.
  if (forceRequired) return chain;

  // Fields with DB-level defaults are optional in the InsertSchema: the caller
  // can omit them and the DB will fill in. Otherwise required-with-default
  // would force callers to repeat the default at every call site.
  const hasDefault = hasStartingValue(field);
  if (!b.isRequired || hasDefault) chain = frag(chain, ".optional()");
  return chain;
}
