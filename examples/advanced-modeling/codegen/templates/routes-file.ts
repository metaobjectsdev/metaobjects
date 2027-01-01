// Fastify route template — emits a per-entity routes file that delegates
// CRUD verbs to helpers from @metaobjectsdev/runtime-ts/drizzle-fastify.
//
// Dispatch logic:
//   isProjection(entity)  → mountReadOnlyCrudRoutes (GET list + GET :id; GET list alone
//                           for a keyless projection or a served report, FR-044)
//   vanilla / write-through entity → mountCrudRoutes (all 5 CRUD verbs)
//
// apiPrefix behaviour:
//   ""        → flat mount: mountCrudRoutes({ fastify, ... })
//   "/api"    → wrapped:    fastify.register(async (instance) => {
//                             mountCrudRoutes({ fastify: instance, ... });
//                           }, { prefix: "/api" });
//
// The user's Drizzle `db` instance is imported from ctx.dbImport (matching
// the existing queries-file template). The entity's Drizzle table const is
// imported alongside the Zod schemas + constants from the sibling Entity.ts.

import { frag, type Frag } from "@metaobjectsdev/codegen-ts/engine";
import type { MetaObject, ReferenceKeyPair } from "@metaobjectsdev/metadata";
import {
  API_GUARD_REQUIRED,
  TYPE_FIELD,
  apiGuardOf,
  crudPermission,
  resolveColumnName,
} from "@metaobjectsdev/metadata";
import { type RenderContext } from "@metaobjectsdev/codegen-ts/engine";
import { crossEntitySpecifier, entityModuleSpecifier, relativeModuleSpecifier, siblingSpecifier } from "@metaobjectsdev/codegen-ts/engine";
import { namesRef, columnExpr } from "@metaobjectsdev/codegen-ts/engine";
import { GENERATED_HEADER, GENERATED_EDIT_NOTE, sidecarComment } from "@metaobjectsdev/codegen-ts/engine";
import { routesHandlerName } from "@metaobjectsdev/codegen-ts/engine";
import { isProjection, isWriteThrough } from "@metaobjectsdev/codegen-ts/engine";
import { isReport } from "@metaobjectsdev/codegen-ts/engine";
import {
  compositeKeyItemRouteNote,
  decimalColumnsMembers,
  hasCompositeKey,
  itemRouteField,
  keyColumnsMembers,
  knownFieldsMembers,
  paginationMembers,
  readOnlyMountMembers,
  tphHierarchy,
  writeDeniedColumnsMembers,
  idColumnMembers,
  listExportOption,
  timerNameMembers,
} from "@metaobjectsdev/codegen-ts/engine";
import { pkInfoOf } from "@metaobjectsdev/codegen-ts/engine";
import type { RelationEntry } from "@metaobjectsdev/codegen-ts/engine";
import {
  formatPolymorphicColumnMap,
  formatSubtypeColumnMap,
  isTphDiscriminatorBase,
  tphColumnPlan,
  formatTargetColumnMap,
  tphPlan,
} from "./tph-discriminator.js";
import { jsonNamesConst, jsonNamesMembers } from "@metaobjectsdev/codegen-ts/engine";
import { createBodySchema } from "./zod-validators.js";
import { authSeamDoc, CRUD_VERBS, type CrudVerb, exposeMembers, intersectExpose, TPH_POLYMORPHIC_VERBS } from "@metaobjectsdev/codegen-ts/engine";
import { effectivePackage } from "@metaobjectsdev/codegen-ts/engine";
import { tphDiscriminatorPin, tphStorageObject } from "@metaobjectsdev/codegen-ts/engine";
import { httpRuntimeSpecifier } from "@metaobjectsdev/codegen-ts/engine";
import { refuseFlatAppendOnly } from "@metaobjectsdev/codegen-ts/engine";
import { refuseFlatRoutes } from "@metaobjectsdev/codegen-ts/engine";
import { str, TsWriter } from "@metaobjectsdev/codegen-ts/engine";

type M2mEntry = RelationEntry & { junctionEntity: string; junction: MetaObject };

export function renderRoutesFile(
  entity: MetaObject,
  ctx: RenderContext,
  // #348 — resolved by the generator from its `expose` option. undefined = all five verbs,
  // which emits no `expose` key at all and so keeps output byte-identical for projects
  // that do not use it.
  expose?: readonly CrudVerb[],
  // Row cap of a served report (`routesFile({ reportMaxRows })`). undefined emits no key.
  reportMaxRows?: number,
): string {
  const w = new TsWriter();
  writeRoutesFile(w, entity, ctx, expose, reportMaxRows);
  return w.toString();
}

/** Write {@link renderRoutesFile}'s module, header included, into `w`. */
export function writeRoutesFile(
  w: TsWriter,
  entity: MetaObject,
  ctx: RenderContext,
  expose?: readonly CrudVerb[],
  reportMaxRows?: number,
): void {
  refuseFlatRoutes("routes-file", entity, ctx.loadedRoot, "serviceFile() and serviceRoutesFile()");
  refuseFlatAppendOnly("routes-file", entity, ctx.loadedRoot, "serviceFile() and serviceRoutesFile()", expose);
  // FR-017 Tier 2 — a TPH discriminator base mounts polymorphic list/get at the
  // base path plus a full per-subtype CRUD route set scoped to each
  // discriminator value. (Subtype entities are filtered out of the routes
  // generator entirely — their routes live here.)
  if (isTphDiscriminatorBase(entity, ctx.loadedRoot)) {
    writeTphRoutesFile(w, entity, ctx, expose);
    return;
  }

  const entityName = entity.name;
  const handlerName = routesHandlerName(entityName);
  const entityPkg = effectivePackage(entity);
  // Import the entity's own file. Same target → relative "./Entity"; cross
  // target → importBase-qualified package path.
  const entityFileSpec = entityModuleSpecifier(
    ctx.selfTarget,
    ctx.entityModuleTarget,
    entityPkg,
    entityName,
    ctx.extStyle,
  );
  const fromEntity = (name: string): string => w.use(name, entityFileSpec);
  const jsonNames = jsonNamesMembers(entity, () => fromEntity(jsonNamesConst(entity)));

  w.header(
    `// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`,
    `// Source metadata: ${entityName} (${entity.fqn()})`,
    sidecarComment(`${entityName}.extra.ts`),
  );
  w.use("db", relativeModuleSpecifier(ctx.outputLayout, entityPkg, ctx.dbImport, ctx.extStyle));
  const fastifyType = w.useType("FastifyInstance", "fastify");
  const guarded = apiGuardOf(ctx.loadedRoot) === API_GUARD_REQUIRED;

  // Where the mount helpers come from: the package, or an owned copy (owned-runtime.ts).
  const runtimeSpec = httpRuntimeSpecifier("drizzle-fastify", ctx, entityPkg);
  const camelName = entityName.charAt(0).toLowerCase() + entityName.slice(1);

  // --- Projection / report path: read-only routes (GET list, + GET :id when keyed) ---
  if (isProjection(entity)) {
    const report = isReport(entity);
    const noun = report ? "report" : "projection";
    // A keyless read-only object (a projection with no identity and no `id` column, and
    // every report: FR-044) has no row to address, so it mounts GET list and the collection 405
    // and no `/:id` route of any verb.
    const keyed = itemRouteField(entity) !== undefined;
    const compositePk = hasCompositeKey(entity);
    const exposes = !keyed
      ? "Exposes GET list only. POST returns 405."
      : "Exposes GET list + GET :id only. POST/PATCH/DELETE return 405.";
    const constRef = fromEntity(entityName);
    const viewRef = fromEntity(`${camelName}View`);
    const filterRef = fromEntity(`${entityName}FilterAllowlist`);
    const sortRef = fromEntity(`${entityName}SortAllowlist`);
    // The report-export generator is wired for this target: mount its `?format=` branch with the
    // module it emitted beside this file. Absent, the file is byte-identical to before export existed.
    const exportRef = listExportOption(ctx, entity, () => w.use(`${entityName}Export`, siblingSpecifier(ctx.selfTarget, entityPkg, `${entityName}.export`, ctx.extStyle)));
    const mount = w.use("mountReadOnlyCrudRoutes", runtimeSpec);
    const readOnlyVerbs: readonly CrudVerb[] = keyed ? ["list", "get"] : ["list"];
    const optsType = guarded
      ? writeGuardedOptions(w, entityName, readOnlyVerbs.map((v) => crudPermission(entity, v)), runtimeSpec)
      : undefined;

    w.doc(
      `Mount read-only REST endpoints for ${entityName} (${noun} — view-backed, no writes).`,
      "",
      exposes,
      "Customize: register this as-is, or import individual route helpers from",
      `${runtimeSpec}.`,
      // A projection mount is read-only by construction, so `expose` cannot narrow it —
      // the paragraph drops the narrowing advice and keeps the auth seam.
      ...authSeamDoc({ framework: "fastify", handlerName, narrowable: false, guarded }),
      ...(compositePk ? ["", compositeKeyItemRouteNote(entity)] : []),
    );
    writeHandler(w, ctx, handlerName, fastifyType, optsType, (fastify) => {
      writeMount(w, mount, [
        fastify === "fastify" ? "fastify," : `fastify: ${fastify},`,
        `path: ${constRef}.$path,`,
        "db,",
        `view: ${viewRef},`,
        `filterAllowlist: ${filterRef},`,
        `sortAllowlist: ${sortRef},`,
        `dialect: ${str(ctx.dialect)},`,
        ...readOnlyMountMembers(entity, ctx.loadedRoot, { reportMaxRows, exportRef }),
        ...jsonNames,
        ...(guarded ? guardMembers("opts", entity, readOnlyVerbs) : []),
        ...timerNameMembers(entity, ctx.loadedRoot),
      ]);
    });
    return;
  }

  // --- Vanilla / write-through entity path: full CRUD routes ---
  // #214 — a write-through entity (writable table + replica @kind:view + derived
  // origin.passthrough fields) keeps FULL CRUD (writes → table) but its READS must
  // route through the replica view so the HTTP responses carry the derived field.
  // The entity file already exports `<camel>View` as an `.existing()` Drizzle view;
  // import it and pass it as `readView` to mountCrudRoutes. A vanilla entity omits both.
  const constRef = fromEntity(entityName);
  // An extended object writes the table of the entity it extends, from that entity's module.
  const storage = tphStorageObject(entity);
  const tableRef = w.use(ctx.collectionName(entity), entityModuleSpecifier(
    ctx.selfTarget, ctx.entityModuleTarget, effectivePackage(storage), storage.name, ctx.extStyle,
  ));
  const readView = isWriteThrough(entity) ? [`readView: ${fromEntity(`${camelName}View`)},`] : [];
  const insertRef = createBodySchema(entity, fromEntity, ctx.entityCreateBody);
  const updateRef = fromEntity(`${entityName}UpdateSchema`);
  const filterRef = fromEntity(`${entityName}FilterAllowlist`);
  const sortRef = fromEntity(`${entityName}SortAllowlist`);
  const exportRef = listExportOption(ctx, entity, () => w.use(`${entityName}Export`, siblingSpecifier(ctx.selfTarget, entityPkg, `${entityName}.export`, ctx.extStyle)));
  const mount = w.use("mountCrudRoutes", runtimeSpec);

  // FR-018 M:N traversal: for each many-to-many navigation declared on this
  // entity, emit a mountM2mRoute(...) that traverses the junction. The junction
  // FK columns were derived from the junction's identity.reference children (the
  // SSOT) by the relation-resolver pre-pass; here we resolve them to physical
  // column names for the Drizzle two-stage join.
  const compositePk = hasCompositeKey(entity);
  const m2mEntries = mountableM2mEntries(ctx, entity);
  const effectiveExpose = compositePk ? intersectExpose(["list", "create"], expose) : expose;
  const mountedVerbs = effectiveExpose ?? CRUD_VERBS;
  const optsType = guarded
    ? writeGuardedOptions(
      w,
      entityName,
      [
        ...mountedVerbs.map((v) => crudPermission(entity, v)),
        ...m2mEntries.map((m) => crudPermission(m.target, "list")),
      ],
      runtimeSpec,
    )
    : undefined;

  w.doc(
    compositePk
      ? `Mount collection REST endpoints (GET list, POST create) for ${entityName} using Drizzle directly.`
      : `Mount the 5 standard REST endpoints for ${entityName} using Drizzle directly.`,
    "",
    "Customize: register this as-is for stock CRUD, OR import the per-verb",
    "helpers (mountListRoute, mountGetRoute, ...) from",
    `${runtimeSpec} and mix with your own handlers`,
    "(auth, side effects, etc.).",
    ...authSeamDoc({ framework: "fastify", handlerName, narrowable: true, guarded }),
    ...(compositePk ? ["", compositeKeyItemRouteNote(entity, m2mEntriesOf(ctx, entity.name).length > 0)] : []),
  );
  writeHandler(w, ctx, handlerName, fastifyType, optsType, (fastify) => {
    writeMount(w, mount, [
      fastify === "fastify" ? "fastify," : `fastify: ${fastify},`,
      `path: ${constRef}.$path,`,
      "db,",
      `table: ${tableRef},`,
      ...idColumnMembers(entity),
      ...keyColumnsMembers(entity),
      ...readView,
      `insertSchema: ${insertRef},`,
      `updateSchema: ${updateRef},`,
      `filterAllowlist: ${filterRef},`,
      `sortAllowlist: ${sortRef},`,
      `dialect: ${str(ctx.dialect)},`,
      ...(exportRef !== undefined ? [`export: ${exportRef},`] : []),
      ...jsonNames,
      ...decimalColumnsMembers(entity, ctx.loadedRoot),
      ...writeDeniedColumnsMembers(entity),
      ...knownFieldsMembers(entity, ctx.loadedRoot),
      ...paginationMembers(entity, ctx.loadedRoot),
      ...exposeMembers(effectiveExpose),
      ...(guarded ? guardMembers("opts", entity, mountedVerbs) : []),
      ...timerNameMembers(entity, ctx.loadedRoot),
    ]);
    // Under an apiPrefix the mounts live inside the register-block (`instance`); otherwise
    // they bind directly to `fastify`.
    writeM2mMounts(w, m2mEntries, entity, ctx, fastify, { guarded });
  });
}

/** Emit `<Entity>Permission` and `<Entity>RoutesOptions<A>` under `api.guard: required`. */
function writeGuardedOptions(
  w: TsWriter,
  entityName: string,
  permissions: readonly string[],
  runtimeSpec: string,
): string {
  const unique = [...new Set(permissions)];
  const permType = `${entityName}Permission`;
  const optsType = `${entityName}RoutesOptions`;
  const routePolicy = w.useType("RoutePolicy", runtimeSpec);
  const fastifyRequest = w.useType("FastifyRequest", "fastify");
  w.doc(`Derived CRUD permission names asked by ${entityName}'s routes (\`api.guard: required\`).`);
  w.line(`export type ${permType} = ${unique.length === 0 ? "never" : unique.map(str).join(" | ")};`);
  w.blank();
  w.doc(`Required guard options for ${entityName}'s routes (\`api.guard: required\`).`);
  w.block(`export interface ${optsType}<A = unknown> {`, () => {
    w.line(`readonly policy: ${routePolicy}<${permType}, A>;`);
    w.line(`readonly getActor: (request: ${fastifyRequest}) => A | undefined | Promise<A | undefined>;`);
  });
  w.blank();
  return optsType;
}

/** The `guard: { ... },` member of a mount call under `api.guard: required`. */
function guardMembers(optsVar: string, obj: MetaObject, verbs: readonly CrudVerb[]): string[] {
  const perms = verbs.map((v) => `${v}: ${str(crudPermission(obj, v))}`).join(", ");
  return [`guard: { policy: ${optsVar}.policy, getActor: ${optsVar}.getActor, permissions: { ${perms} } },`];
}

/** `fn({ ...members })`: one member per line. */
function writeMount(w: TsWriter, fn: string, members: readonly unknown[]): void {
  w.block(`${fn}({`, () => {
    for (const m of members) w.line(m);
  }, "});");
}

/**
 * The exported handler. Under an `apiPrefix` its mounts are wrapped in
 * `fastify.register(..., { prefix })` and bind to `instance`; `body` is told which.
 */
function writeHandler(
  w: TsWriter,
  ctx: RenderContext,
  handlerName: string,
  fastifyType: string,
  optsType: string | undefined,
  body: (fastify: string) => void,
): void {
  const sig = optsType === undefined
    ? `export async function ${handlerName}(fastify: ${fastifyType}) {`
    : `export async function ${handlerName}<A = unknown>(fastify: ${fastifyType}, opts: ${optsType}<A>) {`;
  w.block(sig, () => {
    if (ctx.apiPrefix) {
      w.block("await fastify.register(async (instance) => {", () => body("instance"), `}, { prefix: ${str(ctx.apiPrefix)} });`);
    } else {
      body("fastify");
    }
  });
}

/**
 * The M:N entries that can be mounted under a single-id `GET /:id/<relation>` route.
 * A source entity with a composite primary key cannot be named by a single `:id` value, so
 * its traversal routes are omitted (noted in a comment above the entity's routes, with no warning)
 * rather than matching only the first key column.
 */
function mountableM2mEntries(ctx: RenderContext, entity: MetaObject): M2mEntry[] {
  return hasCompositeKey(entity) ? [] : m2mEntriesOf(ctx, entity.name);
}

/**
 * The M:N navigation entries of `name` — the ONE rule for which relationships get a
 * traversal mount. The vanilla entity path and the TPH path both go through it, so
 * they cannot drift apart: a rule change moves every mount at once, and the
 * independent oracle's route rule stays checkable against both emit paths alike.
 */
function m2mEntriesOf(ctx: RenderContext, name: string): M2mEntry[] {
  return (ctx.relationMap.get(name) ?? []).filter(
    (e): e is M2mEntry => e.junctionEntity !== undefined && e.junction !== undefined,
  );
}

/**
 * Write the M:N traversal mounts for an entity, one `mountM2mRoute(...)` each. `fastifyVar`
 * is the in-scope Fastify reference (`instance` under an apiPrefix register-block, else
 * `fastify`). Writes nothing when the entity has no M:N relationships; `separate` sets a
 * non-empty group off from the mount before it with a blank line.
 */
function writeM2mMounts(
  w: TsWriter,
  entries: readonly M2mEntry[],
  source: MetaObject,
  ctx: RenderContext,
  fastifyVar: string,
  opts: { separate?: boolean; tphSource?: TphM2mSource; guarded?: boolean } = {},
): void {
  if (opts.separate === true && entries.length > 0) w.blank();
  for (const e of entries) writeM2mMount(w, e, source, ctx, fastifyVar, opts.tphSource, opts.guarded === true);
}

/**
 * Where a TPH M:N mount hangs, and how it proves the source id is really ITS subtype's.
 *
 * Only `writeTphRoutesFile` supplies this, and only for a relationship declared ON a
 * subtype. The path gains that subtype's segment, and `sourceDiscriminator` gets the
 * check that makes the segment mean something: the junction FK points at the shared base
 * table, so without it a sibling subtype's id reaches the same junction rows and the
 * segment in the URL is decorative. A relationship declared on the BASE passes nothing
 * here — every row of the table is a legitimate source — so its mount is byte-identical
 * to a vanilla entity's.
 */
interface TphM2mSource {
  /** The subtype entity this M:N route belongs to (used for its timer name when timers are on). */
  entity: MetaObject;
  /** Appended to the base entity's `$path`, e.g. `"/bridge"`. */
  pathSuffix: string;
  /** The base table const this subtype's rows live in. */
  table: string;
  /** Physical PK column of the base table. */
  pkColumn: Frag | string;
  /** Physical discriminator column of the base table. */
  discriminatorColumn: Frag | string;
  /** This subtype's `@discriminatorValue`. */
  value: string;
}

/**
 * The object a M:N mount reads rows of, plus the subtypes of a TPH base target: its rows are
 * shared-table rows of every subtype, so a credential declared by any of them is hidden too.
 */
function m2mTargetObjects(target: MetaObject, ctx: RenderContext): MetaObject[] {
  const plan = ctx.loadedRoot === undefined ? null : tphPlan(target, ctx.loadedRoot);
  return plan === null ? [target] : [target, ...plan.subtypes.map((st) => st.entity)];
}

/**
 * Write one M:N traversal mount. The junction + target Drizzle table consts are
 * imported from their sibling entity files. The source/target FK columns + the target PK
 * are resolved to PHYSICAL column names via resolveColumnName (the runtime two-stage join
 * queries by column). mountM2mRoute appends `/:id/<relationName>` to the source $path.
 */
function writeM2mMount(
  w: TsWriter,
  entry: M2mEntry,
  source: MetaObject,
  ctx: RenderContext,
  fastifyVar: string,
  tphSource?: TphM2mSource,
  guarded = false,
): void {
  // `source` never changes across this function, so its effective package is computed
  // once and reused below (both crossEntitySpecifier calls, and the three
  // resolveJunctionColumn calls' `fromPackage` — see that comment for why it must be
  // SOURCE's package rather than the junction/target entity's own).
  const sourcePkg = effectivePackage(source);
  const junctionTable = w.use(
    ctx.collectionName(entry.junction),
    crossEntitySpecifier(ctx.outputLayout, sourcePkg, effectivePackage(entry.junction), entry.junctionEntity, ctx.extStyle),
  );
  // An M:N onto a TPH subtype traverses into its discriminator BASE's table — the
  // subtype has no table const, and the junction FK can only point at the base table —
  // and filters the rows to the subtype, because a Broker id in that FK column is not a
  // Carrier. Every other target binds to itself, and emits no filter.
  const target = tphStorageObject(entry.target);
  const pin = tphDiscriminatorPin(entry.target);
  // A self-join's target table IS the source table, which this file already imports from
  // the entity module; a second import of the same binding is TS2300, and a SyntaxError
  // when Node loads the module.
  const targetTable = target === tphStorageObject(source)
    ? ctx.collectionName(source)
    : w.use(
      ctx.collectionName(target),
      crossEntitySpecifier(ctx.outputLayout, sourcePkg, effectivePackage(target), target.name, ctx.extStyle),
    );
  const mount = w.use("mountM2mRoute", httpRuntimeSpecifier("drizzle-fastify", ctx, sourcePkg));
  const junction = entry.junction;
  // The relation-resolver pre-pass derives both join fields for every M:N entry.
  const { sourceJoinField, targetJoinField } = entry;
  if (sourceJoinField === undefined || targetJoinField === undefined) {
    throw new Error(`routes-file: M:N "${entry.name}" on ${source.name} has no derived join fields`);
  }
  // fromPackage = source.package: this routes file is SOURCE's own module, never the
  // junction's or the target's — see resolveJunctionColumn's doc comment (B1).
  const sourceStorage = tphStorageObject(source);
  const sourceColumn = resolveJunctionColumn(junction, sourceJoinField, ctx, sourcePkg);
  const targetColumn = resolveJunctionColumn(junction, targetJoinField, ctx, sourcePkg);
  const targetPkColumn = resolveJunctionColumn(target, pkInfoOf(target)?.fieldName ?? "id", ctx, sourcePkg);
  const needsSourceTable = entry.sourceKeyPairs !== undefined || (entry.symmetric === true && entry.targetKeyPairs !== undefined);
  const sourcePkColumn = needsSourceTable
    ? resolveJunctionColumn(sourceStorage, pkInfoOf(sourceStorage)?.fieldName ?? "id", ctx, sourcePkg)
    : undefined;

  // A composite key: every column pair of the join, the junction's and the referenced entity's.
  const keyMembers = (member: string, referenced: MetaObject, pairs: readonly ReferenceKeyPair[] | undefined): Frag[] =>
    pairs === undefined ? [] : [frag(
      `${member}: [`,
      ...pairs.flatMap((p, i) => [
        i === 0 ? "{ junction: " : ", { junction: ", resolveJunctionColumn(junction, p.field, ctx, sourcePkg),
        ", target: ", resolveJunctionColumn(referenced, p.targetField, ctx, sourcePkg), " }",
      ]),
      "],",
    )];

  // A subtype-declared M:N hangs under the subtype's segment; everything else hangs at
  // the source entity's own path. `$path` is read from the BASE const either way — a TPH
  // subtype's module exports no entity const of its own.
  const targetObjects = m2mTargetObjects(entry.target, ctx);
  const columnMap = formatTargetColumnMap(target, targetObjects, pin !== undefined, ctx.loadedRoot, ctx.columnNamingStrategy);
  const path = tphSource === undefined
    ? `${source.name}.$path`
    : `${source.name}.$path + ${str(tphSource.pathSuffix)}`;
  writeMount(w, mount, [
    `fastify: ${fastifyVar},`,
    `path: ${path},`,
    `relationName: ${str(entry.name)},`,
    "db,",
    `junctionTable: ${junctionTable},`,
    `targetTable: ${targetTable},`,
    ...(needsSourceTable ? [
      `sourceTable: ${tphSource !== undefined ? tphSource.table : ctx.collectionName(source)},`,
      ["sourcePkColumn: ", sourcePkColumn!, ","],
    ] : []),
    ["sourceColumn: ", sourceColumn, ","],
    ["targetColumn: ", targetColumn, ","],
    ["targetPkColumn: ", targetPkColumn, ","],
    ...keyMembers("sourceKey", sourceStorage, entry.sourceKeyPairs),
    ...keyMembers("targetKey", target, entry.targetKeyPairs),
    `symmetric: ${entry.symmetric ? "true" : "false"},`,
    ...jsonNamesMembers(entry.target, (o) => w.use(jsonNamesConst(o), o === source
      ? entityModuleSpecifier(ctx.selfTarget, ctx.entityModuleTarget, sourcePkg, o.name, ctx.extStyle)
      : crossEntitySpecifier(ctx.outputLayout, sourcePkg, effectivePackage(o), o.name, ctx.extStyle))),
    // The target rows are whole table rows, so a target in a hierarchy takes the hierarchy's options.
    ...decimalColumnsMembers(
      targetObjects,
      ctx.loadedRoot,
      ctx.loadedRoot === undefined ? undefined : tphHierarchy(entry.target, ctx.loadedRoot),
    ),
    ...paginationMembers(source, ctx.loadedRoot),
    ...(columnMap === undefined ? [] : [`columnMap: ${columnMap},`]),
    ...(pin !== undefined
      ? [["targetDiscriminator: { column: ", resolveJunctionColumn(target, pin.fieldName, ctx, sourcePkg), `, value: ${str(pin.value)} },`]]
      : []),
    ...(tphSource !== undefined
      ? [[
        `sourceDiscriminator: { table: ${tphSource.table}, pkColumn: `, tphSource.pkColumn,
        ", column: ", tphSource.discriminatorColumn, `, value: ${str(tphSource.value)} },`,
      ]]
      : []),
    ...(guarded
      ? [`guard: { policy: opts.policy, getActor: opts.getActor, permission: ${str(crudPermission(entry.target, "list"))} },`]
      : []),
    ...timerNameMembers(tphSource?.entity ?? source, ctx.loadedRoot),
  ]);
}

/**
 * Resolve a field's physical column name on an entity (defaults if missing), as a
 * `Frag` fragment (its `<Entity>Names` import is collected where it is written).
 *
 * §A6/§B2 — references `<Entity>Names.fields.<field>.column` whenever the names
 * artifact is in this run AND carries the field (the same two-condition shape as every
 * other §A6 site: is the artifact in the run, is the field in it — both PRESENCE
 * guards). A literal otherwise.
 *
 * B1 — `entity` here is the JUNCTION or TARGET object, never the routes file's own
 * SOURCE entity (see writeM2mMount) — so `fromPackage` MUST be the source entity's
 * package, not `entity`'s own. A same-package caller cannot tell the two apart (they're
 * equal), which is exactly how this went unnoticed until a package-layout M:N golden
 * existed: a plain sibling specifier (assuming fromPackage === entity.package, the
 * shape `namesRef`'s default deliberately does NOT special-case) silently produced a
 * same-directory import for a names artifact that lives in a DIFFERENT directory,
 * because the object whose file we're building and the object whose names we're
 * importing are two different objects.
 */
function resolveJunctionColumn(
  entity: MetaObject,
  fieldName: string,
  ctx: RenderContext,
  fromPackage: string | undefined,
): Frag | string {
  // ADR-0039: resolving — a junction FK field may be inherited via extends.
  const field = entity.children().find((c) => c.type === TYPE_FIELD && c.name === fieldName);
  if (!field) return str(fieldName);
  const dbCol = resolveColumnName(field, ctx.columnNamingStrategy);
  const names = namesRef(entity, ctx, fromPackage);
  return columnExpr(names, field.name, dbCol);
}

/**
 * FR-017 Tier 2 — the routes file for a TPH discriminator base.
 *
 * Mounts a polymorphic list/get route set at the base path (`GET /auths`,
 * `GET /auths/:id` — rows carry the discriminator by value), then a full
 * per-subtype CRUD route set at `<basePath>/<discriminatorValue lowercased>`
 * (`/auths/bridge`, ...). The per-subtype create body OMITS the discriminator
 * (the URL names the subtype); the runtime helper injects it. The per-subtype
 * route set is scoped to its discriminator value via the `discriminator` option
 * (cross-subtype get/update/delete 404; update strips the discriminator).
 *
 * Subtype route segment defaults to the lowercased `@discriminatorValue`
 * (`"Bridge"` → `bridge`) — a robust, value-derived path that matches the
 * FR-017 design's `/auths/bridge` examples. Fastify resolves the static
 * `/auths/bridge` ahead of the parametric `/auths/:id`, so the two coexist.
 */
function writeTphRoutesFile(
  w: TsWriter,
  base: MetaObject,
  ctx: RenderContext,
  expose?: readonly CrudVerb[],
): void {
  const baseName = base.name;
  const handlerName = routesHandlerName(baseName);
  // Single source of truth for the discriminator field + subtypes + route segments.
  const plan = tphPlan(base, ctx.loadedRoot);
  if (plan === null) {
    throw new Error(`routes-file: ${baseName} is not a TPH discriminator base`);
  }
  const discField = plan.discriminatorField;

  const basePkg = effectivePackage(base);
  const baseFileSpec = entityModuleSpecifier(
    ctx.selfTarget, ctx.entityModuleTarget, basePkg, baseName, ctx.extStyle,
  );
  w.header(
    `// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`,
    `// Source metadata: ${baseName} (${base.fqn()}) — TPH discriminator base`,
    sidecarComment(`${baseName}.extra.ts`),
  );
  const fastifyType = w.useType("FastifyInstance", "fastify");
  const guarded = apiGuardOf(ctx.loadedRoot) === API_GUARD_REQUIRED;
  const runtimeSpec = httpRuntimeSpecifier("drizzle-fastify", ctx, basePkg);
  const mount = w.use("mountCrudRoutes", runtimeSpec);
  const db = w.use("db", relativeModuleSpecifier(ctx.outputLayout, basePkg, ctx.dbImport, ctx.extStyle));
  const fromBase = (name: string): string => w.use(name, baseFileSpec);
  const table = fromBase(ctx.collectionName(baseName));
  const baseConst = fromBase(baseName);
  const dialect = `dialect: ${str(ctx.dialect)},`;
  const hierarchy = [base, ...plan.subtypes.map((st) => st.entity)];

  // FR-018 x FR-017 — M:N traversal inside a TPH hierarchy. This file never consulted
  // the relation map at all, so BOTH sides vanished from the generated API: a
  // relationship declared on the base (every row of the table is a legitimate source)
  // and one declared on a subtype (only that subtype's rows are). Neither is a compile
  // error — a route that is never mounted is an absence — which is why the codegen
  // compile gate stayed green while the endpoint 404'd.
  //
  // The physical columns stage 0 needs, resolved once against the base's own table.
  const basePkColumn = resolveJunctionColumn(base, pkInfoOf(base)?.fieldName ?? "id", ctx, basePkg);
  const baseDiscColumn = resolveJunctionColumn(base, discField, ctx, basePkg);

  const compositePk = hasCompositeKey(base);
  const baseVerbs = intersectExpose(compositePk ? ["list"] : [...TPH_POLYMORPHIC_VERBS], expose);
  const subExpose = compositePk ? intersectExpose(["list", "create"], expose) : expose;
  const subVerbs = subExpose ?? CRUD_VERBS;
  const baseM2m = mountableM2mEntries(ctx, base);
  const subM2mBySub = new Map(plan.subtypes.map(({ entity: sub }) => [sub, mountableM2mEntries(ctx, sub)]));
  const anyM2m = compositePk && (m2mEntriesOf(ctx, base.name).length > 0 || plan.subtypes.some(({ entity: sub }) => m2mEntriesOf(ctx, sub.name).length > 0));
  const optsType = guarded
    ? writeGuardedOptions(
      w,
      baseName,
      [
        ...baseVerbs.map((v) => crudPermission(base, v)),
        ...baseM2m.map((m) => crudPermission(m.target, "list")),
        ...plan.subtypes.flatMap(({ entity: sub }) => [
          ...subVerbs.map((v) => crudPermission(sub, v)),
          ...(subM2mBySub.get(sub) ?? []).map((m) => crudPermission(m.target, "list")),
        ]),
      ],
      runtimeSpec,
    )
    : undefined;

  const baseExportRef = listExportOption(ctx, base, () => w.use(`${baseName}Export`, siblingSpecifier(ctx.selfTarget, basePkg, `${baseName}.export`, ctx.extStyle)));
  const colPlan = tphColumnPlan(base, ctx.loadedRoot, ctx.columnNamingStrategy);
  const baseColMap = formatPolymorphicColumnMap(colPlan);

  w.doc(
    `Mount polymorphic + per-subtype REST endpoints for the ${baseName} TPH hierarchy.`,
    "",
    ...(compositePk
      ? [
          `GET ${baseName}.$path lists the discriminated union; each`,
          `/${baseName}.$path/<subtype> path mounts collection list and create endpoints.`,
        ]
      : [
          `GET ${baseName}.$path (+ /:id) lists/gets the discriminated union; each`,
          `/${baseName}.$path/<subtype> path is a full per-subtype CRUD set.`,
        ]),
    // The base path is read-only by construction (TPH_POLYMORPHIC_VERBS), but the
    // per-subtype mounts below it are full CRUD — so `expose` does narrow this file.
    ...authSeamDoc({ framework: "fastify", handlerName, narrowable: true, guarded }),
    ...(compositePk ? ["", compositeKeyItemRouteNote(base, anyM2m)] : []),
  );
  writeHandler(w, ctx, handlerName, fastifyType, optsType, (fastify) => {
    // The polymorphic mount is read-only BY CONSTRUCTION — the discriminated union has no
    // single writable shape — so an author-supplied `expose` intersects with that fixed set
    // rather than replacing it: it may narrow to just `list`, never widen to `create`.
    writeMount(w, mount, [
      `fastify: ${fastify},`,
      `path: ${baseConst}.$path,`,
      `db: ${db},`,
      `table: ${table},`,
      ...idColumnMembers(base),
      ...keyColumnsMembers(base),
      `insertSchema: ${fromBase(`${baseName}InsertSchema`)},`,
      `updateSchema: ${fromBase(`${baseName}UpdateSchema`)},`,
      `filterAllowlist: ${fromBase(`${baseName}FilterAllowlist`)},`,
      `sortAllowlist: ${fromBase(`${baseName}SortAllowlist`)},`,
      dialect,
      ...(baseExportRef !== undefined ? [`export: ${baseExportRef},`] : []),
      ...jsonNamesMembers(base, () => fromBase(jsonNamesConst(base))),
      ...(baseColMap !== undefined ? [`columnMap: ${baseColMap},`] : []),
      ...decimalColumnsMembers(hierarchy, ctx.loadedRoot),
      ...paginationMembers(base, ctx.loadedRoot),
      ...exposeMembers(baseVerbs),
      ...(guarded ? guardMembers("opts", base, baseVerbs) : []),
      ...timerNameMembers(base, ctx.loadedRoot),
    ]);
    writeM2mMounts(w, baseM2m, base, ctx, fastify, { separate: true, guarded });

    for (const { entity: sub, value, routeSegment: segment } of plan.subtypes) {
      const subFileSpec = entityModuleSpecifier(
        ctx.selfTarget, ctx.entityModuleTarget, effectivePackage(sub), sub.name, ctx.extStyle,
      );
      const fromSub = (name: string): string => w.use(name, subFileSpec);
      const insertBody = createBodySchema(sub, fromSub, ctx.entityCreateBody);
      const subExportRef = listExportOption(ctx, sub, () => w.use(`${sub.name}Export`, crossEntitySpecifier(ctx.outputLayout, basePkg, effectivePackage(sub), `${sub.name}.export`, ctx.extStyle)));
      const subColMap = formatSubtypeColumnMap(colPlan, sub);
      // FR-036 Program B: the per-subtype UPDATE must carry the FR-035 present-key
      // tristate (a non-@required subtype column accepts an explicit null → clears;
      // a @required column's explicit null is rejected). The subtype's own
      // UpdateSchema encodes exactly that (.optional() + .nullable() for non-required),
      // whereas insertSchema.partial() only makes fields optional, not nullable — so a
      // PATCH {col: null} on a nullable subtype column wrongly 400'd. The base
      // polymorphic mount already uses the base UpdateSchema; this aligns the subtypes.
      // FR-017 Tier 3: each subtype carries its OWN filter/sort allowlist
      // (discriminator excluded — it's pinned by this path).
      w.blank();
      writeMount(w, mount, [
        `fastify: ${fastify},`,
        `path: ${baseConst}.$path + ${str(`/${segment}`)},`,
        `db: ${db},`,
        `table: ${table},`,
        ...idColumnMembers(base),
        ...keyColumnsMembers(base),
        `insertSchema: ${insertBody},`,
        `updateSchema: ${fromSub(`${sub.name}UpdateSchema`)},`,
        `filterAllowlist: ${fromSub(`${sub.name}FilterAllowlist`)},`,
        `sortAllowlist: ${fromSub(`${sub.name}SortAllowlist`)},`,
        dialect,
        ...(subExportRef !== undefined ? [`export: ${subExportRef},`] : []),
        ...jsonNamesMembers(sub, (o) => (o === base ? fromBase : fromSub)(jsonNamesConst(o)), base),
        ...(subColMap !== undefined ? [`columnMap: ${subColMap},`] : []),
        ...decimalColumnsMembers(sub, ctx.loadedRoot, hierarchy),
        ...writeDeniedColumnsMembers(sub, hierarchy),
        ...knownFieldsMembers(sub, ctx.loadedRoot, hierarchy),
        ...paginationMembers(sub, ctx.loadedRoot),
        `discriminator: { column: ${str(discField)}, value: ${str(value)} },`,
        ...exposeMembers(subExpose),
        ...(guarded ? guardMembers("opts", sub, subVerbs) : []),
        ...timerNameMembers(sub, ctx.loadedRoot),
      ]);
      // This subtype's own M:N navigations, mounted beneath its segment and gated on the
      // discriminator so a sibling's id yields [] instead of the sibling's relations.
      //
      // Every relationship this subtype RESOLVES, inherited ones included — not just the
      // ones it declares. A subtype resource is a resource: `/auths/bridge/1` carries the
      // same sub-resources as any other, so it carries the base's relationships too, and
      // an abstract mid level's relationship has nowhere else to be served at all.
      //
      // The base mounts its own set separately, at its own path. The overlap is deliberate
      // and not redundant: `/auths/1/tags` accepts any row of the table, while
      // `/auths/bridge/1/tags` answers [] for a Coupon id — the segment is a type
      // assertion, which is exactly what sourceDiscriminator enforces below.
      writeM2mMounts(w, subM2mBySub.get(sub) ?? [], base, ctx, fastify, {
        separate: true,
        tphSource: { entity: sub, pathSuffix: `/${segment}`, table, pkColumn: basePkColumn, discriminatorColumn: baseDiscColumn, value },
        guarded,
      });
    }
  });
}
