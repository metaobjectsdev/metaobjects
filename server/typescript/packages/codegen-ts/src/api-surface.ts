// Does this object have a generated HTTP API surface?
//
// THIS is the question the UI tier should ask. A hook, a grid and a form are all
// clients of a REST endpoint: hooks fetch one, a grid renders what a hook returned,
// a form submits to one. None of them knows or cares where the data is stored — that
// is the whole point of the architecture, and `@metaobjectsdev/runtime-web` is
// deliberately browser-only with no database dependency at all.
//
// The UI generators used to ask `hasAnyRdbSource` directly, which produced the RIGHT
// answer for the WRONG reason: routes are currently derived from sources (FR-008/009
// derived CRUD), so "has a relational source" and "has an endpoint" happen to
// coincide today. They are not the same question, and the coincidence is temporary —
// FR-024 declared `api.*` surfaces and #211 non-RDB projection materialization both
// break it, at which point a UI tier reaching through to storage starts refusing to
// generate hooks for entities that genuinely do have endpoints.
//
// So the reach-through lives in exactly one place now, named for what it means. When
// route derivation grows a second source of truth, this function changes and every
// UI generator follows for free.
//
// Three questions since FR-044: `servesReadApi` asks whether a read endpoint exists (the
// route and queries generators), `servesClientHooks` asks whether a typed client hook is
// generated for it, and `servesClientTier` asks whether the rest of the client UI tier (a
// grid, its grid hook, the Angular service) is. They differ for a served report, which has
// a route and a list hook and no grid, form or detail hook.

import {
  FIELD_ATTR_FORM_EXCLUDE,
  FIELD_ATTR_OBJECT_REF,
  FIELD_ATTR_SECRET,
  FIELD_SUBTYPE_DECIMAL,
  FIELD_SUBTYPE_MAP,
  FIELD_SUBTYPE_OBJECT,
  GROUP_NAME_CREATE,
  GROUP_NAME_UPDATE,
  GROUP_SUBTYPE_VIEWS,
  OBJECT_ATTR_DISCRIMINATOR,
  OBJECT_SUBTYPE_VALUE,
  TYPE_FIELD,
  TYPE_GROUP,
  TYPE_VALIDATOR,
  groupViews,
  hasCredentialMark,
  takesInput,
  WIRE_DECIMALS_STRING,
  WIRE_NULL_MEMBERS_NATIVE,
  isMetaObject,
  refTarget,
  tenantOwnerFieldOf,
  wireFormatOf,
  apiPaginationOf,
  apiUnknownFieldsOf,
  timersGenerateOf,
  UNKNOWN_FIELDS_REJECT,
  type MetaData,
  type MetaField,
  type MetaObject,
  type MetaRoot,
} from "@metaobjectsdev/metadata";
import { isAppendOnlyObject } from "./append-only.js";
import { flatSurfaceFields } from "./flattened.js";
import { CodegenError } from "./errors.js";
import { flat } from "./writer/code-writer.js";
import { json, legacyMemberLines } from "./writer/ts-writer.js";
import { isAbstract } from "./instance-artifacts.js";
import { isProjection } from "./projection/projection-detector.js";
import { hasAnyRdbSource, hasWritableRdbSource, isReport, servedReport } from "./source-detect.js";
import { DEFAULT_ID_FIELD, getPkFields } from "./pk-resolver.js";
import { resourcePath, restPath } from "./templates/entity-ui-descriptor.js";
import { declaresTphDiscriminator, isTphSubtype, tphDiscriminatorBase, tphDiscriminatorPin, tphStorageObject } from "./tph.js";
import { tphPlan, tphRouteSegment } from "./templates/tph-discriminator.js";

/**
 * True when the object is served by a generated READ endpoint.
 *
 * Abstract types are excluded (no instance to address). Today the endpoint test is
 * "declares or inherits a `source.rdb`", which is precisely the predicate
 * `routesFile` / `routesFileHono` gate on. The hook generator asks `servesClientHooks`
 * (this answer) and the grid generators ask `servesClientTier`, which is this answer
 * minus reports.
 */
export function servesReadApi(entity: MetaObject): boolean {
  // FR-044 Plan 3: a report is served exactly when Table A says so (`servedReport`: not
  // abstract, read source `@kind: view`). The question is asked of the declared report
  // node by the doors that read the model directly (docs, owned generators) and of its
  // read model by the generators `runGen` drives; both answer the same. A report whose
  // read-only source is any other kind passes the source test below and is served by
  // nothing, so a report never reaches that test.
  if (isReport(entity)) return servedReport(entity);
  return !isAbstract(entity) && hasAnyRdbSource(entity);
}

/**
 * True when the read-only surface of the object has HTTP `/:id` item routes and a detail
 * hook: the object declares a single-column primary identity, and the column it names is a
 * field of the object. The by-id query is a separate question ({@link hasByIdQuery}): it
 * exists for any complete key.
 *
 * - A report (the declared node or its read model) never has one, even when a derived
 *   field happens to be named `id`: a report has no identity, and its rows are groups.
 * - A projection with no declared primary identity has none either, even when it has a
 *   field named `id`. There is no declared key to address a row by, and "a field called
 *   `id`" is a convention, not a key. This is the JVM and C# rule
 *   (`RestSurfaceGate.hasItemRoute`), and the rule of the cross-port `projection/` corpus.
 * - A composite identity answers false: one `/:id` segment cannot name a row by several
 *   columns.
 */
export function hasItemRoute(entity: MetaObject): boolean {
  return itemRouteField(entity) !== undefined;
}

/**
 * The field a read-only object's item routes address a row by, or `undefined` when it has
 * none (`hasItemRoute` is exactly "this is defined"). It is `getPkInfo`'s field, so the
 * by-id query and the mounted `GET /:id` read the same column.
 *
 * The read-only mount addresses `id` unless told otherwise, so a routes template passes
 * this as the mount's `idColumn` whenever it is not `id`. Without that, a projection keyed
 * on `code` mounted a `/:id` route that compared nothing and answered with the view's
 * first row.
 */
export function itemRouteField(entity: MetaObject): string | undefined {
  if (isReport(entity)) return undefined;
  // ADR-0039: resolving. `getPkFields` reads `primaryIdentity()` and `findField` reads
  // `fields()`, both of which walk the super chain; a projection's identity and its key
  // field are typically inherited from its base entity. Only single-column keys can be
  // addressed by a single `/:id` path segment.
  const fields = getPkFields(entity);
  if (fields.length !== 1) return undefined;
  const idField = fields[0];
  return idField !== undefined && entity.findField(idField) !== undefined ? idField : undefined;
}

/**
 * True when the read-only surface of the object has a by-id query: every column of its
 * declared primary identity, one or several, is a field of the object. Never for a report.
 */
export function hasByIdQuery(entity: MetaObject): boolean {
  if (isReport(entity)) return false;
  const fields = getPkFields(entity);
  return fields.length > 0 && fields.every((f) => entity.findField(f) !== undefined);
}

/** True when `entity` (or its TPH storage base) has a multi-column primary key. */
export function hasCompositeKey(entity: MetaObject): boolean {
  return getPkFields(tphStorageObject(entity)).length > 1;
}

/** Comment written above a composite-PK entity's routes explaining which routes are omitted and which helpers read one record. */
export function compositeKeyItemRouteNote(entity: MetaObject, hasM2m = false): string {
  const pkFields = getPkFields(tphStorageObject(entity));
  const omitted = hasM2m ? "/:id item routes and /:id/<relation> routes" : "/:id item routes";
  const alt = isProjection(entity)
    ? `find${entity.name}ById(db, ${pkFields.join(", ")}) or GET ${restPath(entity)}?filter[...]`
    : `find${entity.name}ById / update${entity.name} / delete${entity.name}ById or GET ${restPath(entity)}?filter[...]`;
  return `Entity "${entity.name}" has a composite primary key (${pkFields.join(", ")}); ${omitted} are omitted — use ${alt} instead.`;
}

/**
 * True when a typed client hook is generated for the object: `servesReadApi(entity)`.
 * A served report is included. It gets the list hook (`use<Report>s`, with the report's
 * filter and sort types) and nothing else: `hasItemRoute` is false for it, so no detail
 * hook, and it has no writable source, so no mutation hooks. `agent/ui.md` lists the
 * objects this answers true for.
 */
export function servesClientHooks(entity: MetaObject): boolean {
  return servesReadApi(entity);
}

/**
 * True when the rest of the client UI tier (a grid, its grid hook, the Angular service)
 * is generated for the object: `servesReadApi(entity)` and not a report. A served report
 * has a route and a list hook (`servesClientHooks`) and no grid; a grid over reports
 * belongs to the later `reporting` library.
 */
export function servesClientTier(entity: MetaObject): boolean {
  return servesReadApi(entity) && !isReport(entity);
}

/**
 * The names of an object's `field.decimal` fields, which its generated routes send as canonical
 * strings (ADR-0019 Amendment 1, W1 and W4).
 *
 * A decimal is a canonical string on the wire on EVERY dialect and for every kind of object (an
 * entity, a projection, a report): Postgres `numeric` and MySQL `DECIMAL` hand back the column's
 * scale (`"100.5000"`), and SQLite hands back a JS number (the REAL a report's view computes, or
 * the number a NUMERIC-affinity column stores). The generated route passes these names to the
 * mount as `decimalColumns` and the mount rewrites each row under them. Which keys are decimals
 * comes from the model, never from the shape of a value. Empty for an object with no decimal,
 * which keeps its route byte-identical. A decimal declared `isArray` is listed too: the mount
 * rewrites each element of its array.
 */
export function decimalFieldNames(entity: MetaObject): readonly string[] {
  // ADR-0039: resolving. A decimal may be inherited via extends, and a report read model's
  // derived ratio, average or sum is a field of the report itself.
  return flatSurfaceFields(entity).filter((f) => f.subType === FIELD_SUBTYPE_DECIMAL).map((f) => f.effectiveJsonName);
}

/**
 * True when the field is a credential: it carries `@secret: true` (the core credential
 * marker), or declares/inherits a `view.password` (legacy UI-based marker, deprecated in
 * favour of `@secret: true` and flagged by `WARN_CREDENTIAL_BY_VIEW`).
 *
 * A generated CRUD route can never be a correct writer of a credential (it has no hashing
 * seam), nor a safe reader of one, so a credential is never read or written through the
 * generated API. It is never on a filter or sort allowlist either, whatever `@filterable` or
 * `@sortable` say: a filter on a secret is an oracle for it. The application writes it itself,
 * through its own code.
 */
export function isCredentialField(field: MetaField): boolean {
  // A report's derived tenant column (ADR-0072) is no secret, and no route answers it either.
  if (field.hiddenFromResponse) return true;
  // ADR-0039: resolving. Both `@secret` and views may be inherited via extends.
  return hasCredentialMark(field);
}

/**
 * True when the generated API never writes the field: `@formExclude` (the field is out of the
 * generated form, so no form-driven write reaches it either) or a credential.
 */
export function isApiWriteDenied(field: MetaField): boolean {
  // ADR-0039: resolving. @formExclude may be inherited via extends.
  return field.attr(FIELD_ATTR_FORM_EXCLUDE) === true || isCredentialField(field);
}

/**
 * The names of the fields of `objects` that `isMarked` holds for on ANY declaration in
 * `hierarchy`, in field order. A single-table (TPH) column declared by several subtypes is one
 * column, so a credential or `@formExclude` on one declaration counts on every subtype that has it.
 */
function markedFieldNames(
  objects: readonly MetaObject[],
  hierarchy: readonly MetaObject[],
  isMarked: (f: MetaField) => boolean,
): string[] {
  const marked = new Set(hierarchy.flatMap((o) => flatSurfaceFields(o).filter(isMarked).map((f) => f.name)));
  return [...new Set(objects.flatMap((o) => flatSurfaceFields(o).map((f) => f.name)))].filter((n) => marked.has(n));
}

function markedJsonFieldNames(
  objects: readonly MetaObject[],
  hierarchy: readonly MetaObject[],
  isMarked: (f: MetaField) => boolean,
): string[] {
  const marked = new Set(hierarchy.flatMap((o) => flatSurfaceFields(o).filter(isMarked).map((f) => f.name)));
  return [...new Set(objects.flatMap((o) => flatSurfaceFields(o).filter((f) => marked.has(f.name)).map((f) => f.effectiveJsonName)))];
}

/** The objects that share `obj`'s table: a TPH base and every subtype, else `obj` alone. */
export function tphHierarchy(obj: MetaObject, root: MetaRoot): readonly MetaObject[] {
  const plan = tphPlan(tphStorageObject(obj), root);
  return plan === null ? [obj] : [plan.base, ...plan.subtypes.map((s) => s.entity)];
}

/** The names of the fields of `obj` no route reads: a credential on any declaration in `hierarchy`. */
export function hiddenFieldNames(obj: MetaObject, hierarchy: readonly MetaObject[] = [obj]): string[] {
  return markedFieldNames([obj], hierarchy, isCredentialField);
}

/**
 * The names of the fields a route strips from a row of `obj` it sends. A TPH base answers its
 * subtypes' rows too, so a credential any of them declares counts there.
 */
export function sentRowHiddenNames(obj: MetaObject, root: MetaRoot): string[] {
  const hierarchy = tphHierarchy(obj, root);
  return markedJsonFieldNames(sentObjects(obj, hierarchy), hierarchy, isCredentialField);
}

/** The objects whose rows an answer of `obj` carries: a TPH base answers its subtypes' rows too. */
function sentObjects(obj: MetaObject, hierarchy: readonly MetaObject[]): readonly MetaObject[] {
  return hierarchy[0] === obj ? hierarchy : [obj];
}

/**
 * Refuse an answer that would carry a `@secret` member the routes cannot leave out. A route strips
 * the credential fields of the ROW it sends; an object inside that row, and an operation's
 * `object.value` answer, is sent whole. So a `@secret` member there, at any depth, in an array or a
 * map, would be sent. Only a generator that sends the object asks: the model loads, and every
 * generator that sends nothing still runs.
 *
 * `objects` are the objects one answer carries (a TPH base and its subtypes, else one), and
 * `hierarchy` widens the credential marks, as in {@link decimalColumnsMembers}.
 */
export function refuseSentSecrets(
  subject: string,
  objects: readonly MetaObject[],
  hierarchy: readonly MetaObject[] = objects,
): void {
  const stripped = new Set(markedFieldNames(objects, hierarchy, isCredentialField));
  for (const obj of objects) {
    const whole = obj.subType === OBJECT_SUBTYPE_VALUE;
    const fields = whole ? obj.fields() : flatSurfaceFields(obj).filter((f) => !stripped.has(f.name));
    // A row is not marked seen: the same entity held inside it is sent whole, so it is still judged.
    refuseSecretMembers(subject, obj, fields, obj.name, whole, new Set(whole ? [obj] : []));
  }
}

/** {@link refuseSentSecrets} for one declared operation's `@outputRef`. */
export function refuseSecretOutput(operation: string, output: MetaObject, root: MetaRoot): void {
  const subject = `operation "${operation}"`;
  if (output.subType === OBJECT_SUBTYPE_VALUE) return refuseSentSecrets(subject, [output]);
  const hierarchy = tphHierarchy(output, root);
  refuseSentSecrets(subject, sentObjects(output, hierarchy), hierarchy);
}

function refuseSecretMembers(
  subject: string,
  owner: MetaObject,
  fields: readonly MetaField[],
  path: string,
  whole: boolean,
  seen: Set<MetaObject>,
): void {
  for (const f of fields) {
    // ADR-0039: resolving. `@secret` and `@objectRef` may be inherited via extends.
    if (whole && f.attr(FIELD_ATTR_SECRET) === true) {
      throw new CodegenError(
        `${subject} would send the @secret member "${f.name}" of "${owner.name}" (${path}.${f.name}): ` +
          "an object inside an answer, or a value object, is sent whole. Move the secret to the entity, " +
          "as a field of its own, where the generated routes leave it out.",
      );
    }
    if (f.subType !== FIELD_SUBTYPE_OBJECT && f.subType !== FIELD_SUBTYPE_MAP) continue;
    const target = refTarget(f, FIELD_ATTR_OBJECT_REF);
    if (!isMetaObject(target) || seen.has(target)) continue;
    seen.add(target);
    refuseSecretMembers(subject, target, target.fields(), `${path}.${f.name}`, true, seen);
  }
}

/** The names of the fields of `obj` no route writes: denied on any declaration in `hierarchy`. */
export function writeDeniedFieldNames(obj: MetaObject, hierarchy: readonly MetaObject[] = [obj]): string[] {
  return markedFieldNames([obj], hierarchy, isApiWriteDenied);
}

/**
 * The `writeDeniedColumns` member of a mount that accepts writes, as `key: value,` lines: none
 * when no field is denied (a model with no `@formExclude` or credential field gets no key).
 * `hierarchy` is a TPH subtype's base and every subtype, when the mount serves one.
 */
export function writeDeniedColumnsMembers(entity: MetaObject, hierarchy: readonly MetaObject[] = [entity]): string[] {
  const names = markedJsonFieldNames([entity], hierarchy, isApiWriteDenied);
  return names.length === 0 ? [] : [`writeDeniedColumns: ${jsonLiteral(names)},`];
}

/** The declared shape of a value object, as a generated mount takes it (`ValueObjectShape` in runtime-ts). */
interface ValueObjectShapeData {
  members: string[];
  map?: true;
  nested?: Record<string, ValueObjectShapeData>;
}

/** The value object a `field.object` / `field.map` field references, or undefined. */
function valueObjectOf(field: MetaData): MetaData | undefined {
  if (field.subType !== FIELD_SUBTYPE_OBJECT && field.subType !== FIELD_SUBTYPE_MAP) return undefined;
  const target = refTarget(field, FIELD_ATTR_OBJECT_REF);
  return target?.subType === OBJECT_SUBTYPE_VALUE ? target : undefined;
}

function shapeOf(field: MetaData, vo: MetaData, path: readonly MetaData[]): ValueObjectShapeData {
  // ADR-0039: resolving. A value object's members may be inherited via extends.
  const fields = vo.children().filter((c): c is MetaField => c.type === TYPE_FIELD);
  const shape: ValueObjectShapeData = { members: fields.map((f) => f.effectiveJsonName) };
  if (field.subType === FIELD_SUBTYPE_MAP) shape.map = true;
  for (const f of fields) {
    const inner = valueObjectOf(f);
    // A value object that contains itself is walked once: the stored value is finite, and
    // shaping stops where the declaration repeats.
    if (inner === undefined || path.includes(inner)) continue;
    (shape.nested ??= {})[f.effectiveJsonName] = shapeOf(f, inner, [...path, inner]);
  }
  return shape;
}

/** The jsonb columns of `entity` that hold a value object (or an array / map of them), with their declared shape. */
export function valueObjectShapes(entity: MetaObject): Record<string, ValueObjectShapeData> {
  const out: Record<string, ValueObjectShapeData> = {};
  for (const f of flatSurfaceFields(entity)) {
    const vo = valueObjectOf(f);
    if (vo !== undefined) out[f.effectiveJsonName] = shapeOf(f, vo, [vo]);
  }
  return out;
}

/**
 * Every key a write body may carry: the declared fields of `hierarchy` (a TPH subtype's base and
 * every subtype, else the entity alone), in field order. A sibling subtype's column is declared,
 * so it is dropped on this subtype's routes rather than refused.
 */
export function knownFieldNames(hierarchy: readonly MetaObject[]): string[] {
  // The owner of a tenant's row (ADR-0072) is the server's to fill, so a body carrying it is
  // answered as one carrying any undeclared key.
  return [
    ...new Set(
      hierarchy.flatMap((o) => {
        const owner = tenantOwnerFieldOf(o);
        return flatSurfaceFields(o).filter((f) => f.name !== owner).map((f) => f.effectiveJsonName);
      }),
    ),
  ];
}

/**
 * ADR-0079: `columnMap` mount option for a non-TPH entity/projection whose fields declare
 * `@jsonName` overrides different from `field.name`. Empty when no field remaps (byte-identical).
 */
export function jsonNameColumnMapMembers(entity: MetaObject): string[] {
  const entries = flatSurfaceFields(entity)
    .filter((f) => f.effectiveJsonName !== f.name)
    .map((f) => `${JSON.stringify(f.effectiveJsonName)}: ${JSON.stringify(f.name)}`);
  if (entries.length === 0) return [];
  return [`columnMap: { fields: { ${entries.join(", ")} } },`];
}

/**
 * `idColumn: "<field>",` for a writable mount whose primary-key field is not `id`, else nothing.
 * The CRUD mount addresses `id` unless told otherwise, so an entity keyed on a natural `code`
 * or an int `rank` answered every item route with a 500 (the runtime read a column that is
 * not there).
 */
export function idColumnMembers(entity: MetaObject): string[] {
  const idField = itemRouteField(entity);
  return idField !== undefined && idField !== DEFAULT_ID_FIELD ? [`idColumn: ${JSON.stringify(idField)},`] : [];
}

/**
 * `keyColumns: [...],` for a composite-key object so list tie-breaking and marker paging end on
 * every component of the key. Single-key objects emit nothing (`idColumn` or `"id"` suffices).
 */
export function keyColumnsMembers(entity: MetaObject): string[] {
  if (isReport(entity)) return [];
  const fields = getPkFields(entity).filter((f) => entity.findField(f) !== undefined);
  return fields.length > 1 ? [`keyColumns: ${jsonLiteral(fields)},`] : [];
}

/**
 * The `knownFields` option of a mount that accepts writes: present when the project refuses
 * undeclared body keys (`api.unknownFields: reject`, the default), and absent under `drop`, which
 * keeps the mount dropping them silently. `root` is the loaded root the setting is read from.
 */
export function knownFieldsMembers(entity: MetaObject, root?: MetaData, hierarchy: readonly MetaObject[] = [entity]): string[] {
  if (apiUnknownFieldsOf(root ?? entity) !== UNKNOWN_FIELDS_REJECT) return [];
  return [`knownFields: ${jsonLiteral(knownFieldNames(hierarchy))},`];
}

/**
 * The `pagination` option of a list mount: the project's page size (`api.pagination` in
 * `.metaobjects/config.json`), or nothing when the project declares none, which keeps the output
 * byte-identical; the mount then answers 50 rows when `limit` is absent (`DEFAULT_PAGE_LIMIT`)
 * and refuses a `limit` above 1000 (`DEFAULT_MAX_PAGE_LIMIT`). `root` is the loaded root the
 * setting is read from (`ctx.loadedRoot`); without one the object's own root answers.
 */
export function paginationMembers(entity: MetaObject, root?: MetaData): string[] {
  const page = apiPaginationOf(root ?? entity);
  if (page === undefined) return [];
  return [`pagination: { defaultLimit: ${page.defaultLimit}, maxLimit: ${page.maxLimit} },`];
}

/**
 * The wire options a generated mount takes (ADR-0019 Amendment 2), one `key: value,` line
 * each, or none when the object needs none:
 *
 *  - `decimalColumns`: the object's `field.decimal` names (always, when it has any: under
 *    `native` the mount still renders a SQLite number at 15 digits);
 *  - `decimalWire: "string"`: only when the project asks for canonical strings;
 *  - `nullMembers` + `valueObjects`: only when the project asks to `emit` or `omit` null
 *    members and the object has a value-object column.
 *
 * The setting is the project's, read from the root. Several objects share one mount when a
 * single-table (TPH) base's polymorphic route serves its subtypes' rows too: pass them all,
 * so a decimal or value object only a subtype declares is still covered. `root` is the loaded
 * root the setting is read from (`ctx.loadedRoot`). `hierarchy` widens the credential marks to a
 * TPH subtype's base and every subtype, when the mount serves one.
 *
 * A route sends what these options describe, so this is also where a row that would carry a
 * `@secret` inside a value object is refused ({@link refuseSentSecrets}).
 */
export function decimalColumnsMembers(
  entity: MetaObject | readonly MetaObject[],
  root?: MetaData,
  hierarchy?: readonly MetaObject[],
): string[] {
  const objects: readonly MetaObject[] = Array.isArray(entity) ? entity : [entity as MetaObject];
  if (objects[0] !== undefined) refuseSentSecrets(`"${objects[0].name}"`, objects, hierarchy ?? objects);
  return wireOptionMembers(objects, root, hierarchy);
}

/**
 * {@link decimalColumnsMembers} without the refusal, for a generator that writes a wire mapper but
 * mounts no route: the `service` index. The transport that sends the rows refuses.
 */
export function wireOptionMembers(
  entity: MetaObject | readonly MetaObject[],
  root?: MetaData,
  hierarchy?: readonly MetaObject[],
): string[] {
  const objects: readonly MetaObject[] = Array.isArray(entity) ? entity : [entity as MetaObject];
  const first = objects[0];
  if (first === undefined) return [];
  // A report's read model is a detached object with no root of its own, so a generator passes the
  // loaded root; without one the object's own root answers.
  const wire = wireFormatOf(root ?? first);
  const names = [...new Set(objects.flatMap((o) => decimalFieldNames(o)))];
  const lines: string[] = [];
  const hidden = markedJsonFieldNames(objects, hierarchy ?? objects, isCredentialField);
  if (hidden.length > 0) lines.push(`hiddenColumns: ${jsonLiteral(hidden)},`);
  if (names.length > 0) {
    lines.push(`decimalColumns: ${jsonLiteral(names)},`);
    if (wire.decimals === WIRE_DECIMALS_STRING) lines.push(`decimalWire: ${JSON.stringify(wire.decimals)},`);
  }
  if (wire.nullMembers !== WIRE_NULL_MEMBERS_NATIVE) {
    const shapes: Record<string, ValueObjectShapeData> = {};
    for (const o of objects) for (const [column, shape] of Object.entries(valueObjectShapes(o))) shapes[column] ??= shape;
    if (Object.keys(shapes).length > 0) {
      lines.push(`nullMembers: ${JSON.stringify(wire.nullMembers)},`);
      lines.push(`valueObjects: ${jsonLiteral(shapes)},`);
    }
  }
  return lines;
}

/** The `export:` option of a list no export generator covers: `?format=json` is the normal list, `?format=csv` is refused. */
export const UNEXPORTED_LIST_SPEC = "{ maxRows: 0, json: false }";

/** The source of a list's `export:` option, or undefined when the target wires no export generator. */
export function listExportOption(
  ctx: { readonly includeReportExport: boolean; readonly exportsList: (obj: MetaObject) => boolean },
  obj: MetaObject,
  moduleRef: () => string,
): string | undefined {
  if (!ctx.includeReportExport) return undefined;
  return ctx.exportsList(obj) ? moduleRef() : UNEXPORTED_LIST_SPEC;
}

/**
 * The options of a read-only mount (`mountReadOnlyCrudRoutes`) past its fixed ones, as
 * `key: value,` lines, for a projection or a served report. Both route flavors take the same set.
 *
 *  - `idColumn` when the item route reads a key other than `id` (the view's key for that
 *    column, which is the field name);
 *  - `itemRoutes: false` for a keyless object (a projection with no identity, every report):
 *    no row to address, so no `/:id` route of any verb;
 *  - a report's `resource`, its row cap and, when the report-export generator is wired, the
 *    `export` module (`exportRef`, the name its import is bound to);
 *  - the wire options, and a projection's pagination (a report's list is capped instead).
 */
export function readOnlyMountMembers(
  entity: MetaObject,
  root: MetaData | undefined,
  opts: { reportMaxRows?: number | undefined; exportRef?: string | undefined },
): string[] {
  const idField = itemRouteField(entity);
  const report = isReport(entity);
  const lines: string[] = [];
  if (idField !== undefined && idField !== DEFAULT_ID_FIELD) lines.push(`idColumn: ${JSON.stringify(idField)},`);
  lines.push(...keyColumnsMembers(entity));
  if (idField === undefined) lines.push("itemRoutes: false,");
  if (report) {
    lines.push(`resource: "report",`);
    if (opts.reportMaxRows !== undefined) lines.push(`reportMaxRows: ${opts.reportMaxRows},`);
  }
  if (opts.exportRef !== undefined) lines.push(`export: ${opts.exportRef},`);
  lines.push(...decimalColumnsMembers(entity, root));
  lines.push(...jsonNameColumnMapMembers(entity));
  if (!report) lines.push(...paginationMembers(entity, root));
  return lines;
}

/**
 * True when the object is served by generated WRITE endpoints — so a form has
 * somewhere to submit. Requires a WRITABLE source: the same predicate the entity-file
 * generator uses to decide whether `Insert`/`Update` schemas exist at all, so a form
 * can never be emitted against schemas that were never generated.
 */
export function servesWriteApi(entity: MetaObject): boolean {
  return !isAbstract(entity) && hasWritableRdbSource(entity);
}

// `restPath` MOVED to templates/entity-ui-descriptor.ts, beside `resourcePath` and the
// descriptor that emits `$path` from it. Re-exported here because this module is where
// the package barrel and `generators/agent-ui-page.ts` import it from, and neither should
// have to care that the composition moved.
export { restPath } from "./templates/entity-ui-descriptor.js";

/**
 * The address the generated routes actually SERVE an object at: the mount prefix plus the
 * object's REST path.
 *
 * One function, because getting this wrong is the defect it exists to prevent, twice over.
 * `agent/ui.md` documented `/authors` for routes mounted at `/api/authors`; the API
 * reference did the same, separately, in two more places — three doors composing one
 * address, each free to drift from the others. `templates/routes-file-hono.ts` and
 * `routes-file.ts` compose the same thing into GENERATED code and remain the runtime
 * authority; this is the documentation side mirroring them.
 */
export function servedPath(entity: MetaObject, apiPrefix: string): string {
  return `${apiPrefix}${restPath(entity)}`;
}

/**
 * True when a FORM is generated for this object.
 *
 * `servesWriteApi` is NOT the same question, and the difference is a TPH hierarchy. The
 * discriminator BASE has a writable SOURCE — which is all `servesWriteApi` asks — but no
 * write ENDPOINT: `routes-file.ts` mounts it with `expose: ["list", "get"]`, because the
 * discriminated union has no single writable shape. So it gets no form, and there would be
 * nowhere to submit one. Each concrete SUBTYPE gets a form, even though it owns no writable
 * source of its own. A read-only projection gets none: it is instantiable for read, never
 * for write.
 *
 * This is the form generator's own filter, hoisted so `agent/ui.md` can say "there is
 * deliberately no form here" for the same set of objects the generator skips. Asking
 * `servesWriteApi` on the page instead announced a form for every discriminator base.
 */
export function hasGeneratedForm(entity: MetaObject): boolean {
  if (isTphSubtype(entity)) return true; // per-subtype form
  // A discriminator base is never form-rendered directly; `entity` is already known not
  // to be a subtype.
  if (declaresTphDiscriminator(entity)) return false;
  return servesWriteApi(entity) && !isProjection(entity);
}

/** One entry of a `group.views`, as either page builder reads it. */
export interface GroupLineEntry {
  readonly text: string;
  readonly field: string | undefined;
  readonly view: string | undefined;
  readonly validators: readonly { readonly name: string; readonly subType: string }[];
}

/**
 * The compact line of one `group.views` (unwritten defaults omitted): its views, the distinct
 * fields a save accepts (`accepts` is given for `create` and `update` only) and the validators
 * its views carry.
 */
export function groupLine(label: string, entries: readonly GroupLineEntry[], accepts?: (field: string) => boolean): string {
  const list = (names: readonly string[]): string => (names.length === 0 ? "none" : names.map((n) => `\`${n}\``).join(", "));
  const parts = [`\`${label}\``, `views: ${list(entries.map((e) => e.text))}`];
  if (accepts !== undefined) {
    const fields = new Set(entries.flatMap((e) => (e.field === undefined ? [] : [e.field])));
    parts.push(`accepts: ${list([...fields].filter(accepts))}`);
  }
  const checked = new Map<string, string>();
  for (const e of entries) {
    if (e.validators.length === 0) continue;
    const ref = e.field !== undefined && e.view ? `${e.field}.${e.view}` : e.text;
    checked.set(ref, `\`${ref}\` (${e.validators.map((v) => `${v.name && `\`${v.name}\` `}\`validator.${v.subType}\``).join(", ")})`);
  }
  if (checked.size > 0) parts.push(`view validators: ${[...checked.values()].join(", ")}`);
  return parts.join(" · ");
}

/** One line per declared or inherited `group.views` on `obj`, read through the resolving accessors. */
export function viewGroupLines(obj: MetaObject, prefix?: string): string[] {
  const discriminator = obj.attr(OBJECT_ATTR_DISCRIMINATOR);
  return obj
    .children()
    .filter((c) => c.type === TYPE_GROUP && c.subType === GROUP_SUBTYPE_VIEWS)
    .map(({ name }) => {
      const entries = groupViews(obj, name);
      const accepts = (mode: "create" | "update") => (fieldName: string): boolean => {
        if (mode === GROUP_NAME_UPDATE && isAppendOnlyObject(obj)) return false;
        const field = entries.find((e) => e.field?.name === fieldName)!.field!;
        return !(mode === GROUP_NAME_UPDATE && discriminator === fieldName) && takesInput(field, mode, obj) && !isApiWriteDenied(field);
      };
      return groupLine(
        prefix !== undefined ? `${prefix}.${name}` : name,
        entries.map((e) => ({
          text: e.text,
          field: e.field?.name,
          view: e.view?.name,
          validators: e.view?.children().filter((c) => c.type === TYPE_VALIDATOR) ?? [],
        })),
        name === GROUP_NAME_CREATE || name === GROUP_NAME_UPDATE ? accepts(name) : undefined,
      );
    });
}

/** `timerName: "<fqn>",` for a route mount when `timers.generate` is true; empty when off. */
export function timerNameMembers(entity: MetaObject, root?: MetaData): string[] {
  return timersGenerateOf(root ?? entity) ? [`timerName: ${JSON.stringify(entity.resolutionKey())},`] : [];
}

/**
 * A JSON value as a one-line TypeScript literal, spaced the way the rest of the generated code is:
 * `["a", "b"]`, `{ "members": ["x"] }`. (`JSON.stringify` writes them with no spaces.)
 */
function jsonLiteral(value: unknown): string {
  return flat(json(value));
}

// --- The 1.2 string forms ---------------------------------------------------------------
// An owned 1.2 routes generator splices these onto its mount calls (`\n<indent>key: value,`
// per member). They are kept so such a copy still loads and emits; new code spreads the
// `*Members` arrays into the writer instead.

/** @deprecated Spread {@link writeDeniedColumnsMembers} into the writer. */
export function writeDeniedColumnsLine(entity: MetaObject, indent: string, hierarchy: readonly MetaObject[] = [entity]): string {
  return legacyMemberLines(writeDeniedColumnsMembers(entity, hierarchy), indent);
}

/** @deprecated Spread {@link knownFieldsMembers} into the writer. */
export function knownFieldsLine(entity: MetaObject, indent: string, root?: MetaData, hierarchy: readonly MetaObject[] = [entity]): string {
  return legacyMemberLines(knownFieldsMembers(entity, root, hierarchy), indent);
}

/** @deprecated Spread {@link paginationMembers} into the writer. */
export function paginationLine(entity: MetaObject, indent: string, root?: MetaData): string {
  return legacyMemberLines(paginationMembers(entity, root), indent);
}

/** @deprecated Spread {@link decimalColumnsMembers} into the writer. */
export function decimalColumnsLine(
  entity: MetaObject | readonly MetaObject[],
  indent: string,
  root?: MetaData,
  hierarchy?: readonly MetaObject[],
): string {
  return legacyMemberLines(decimalColumnsMembers(entity, root, hierarchy), indent);
}
