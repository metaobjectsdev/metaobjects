// server/typescript/packages/codegen-ts/src/generators/api-model.ts
//
// ApiModel — an intermediate representation (IR) of the PUBLIC API surface an
// adopter's codegen produces from their metadata. The whole point is to be
// ACCURATE BY CONSTRUCTION: every symbol NAME here is derived by REUSING the
// real generators' own naming/signature logic (the same helpers the generators
// call when they emit code), never invented. The Task-4 accuracy gate runs the
// real generators and asserts each ApiModel symbol name actually appears in the
// generated output — so this builder must agree with them by construction.
//
// What it documents, per node:
//   • ENTITY (object.entity, queryable):
//       - model        : the entity type/const (entity-file emits `<Name>`)
//       - data-access  : findById / list / create / update / deleteById helpers
//                        (templates/queries.ts — exact spellings via naming.ts)
//       - rest         : the 5 CRUD endpoints the routes generator mounts at the
//                        entity's $path (read-only set for projections)
//       - validation   : <Name>InsertSchema / <Name>InsertWithNullsSchema (where a create
//                        takes null) / <Name>UpdateSchema (zod-validators)
//   • template.output:
//       - extractor    : extract<Name> / extractLenient<Name> (templates/extractor.ts)
//                        — ONLY when @format is json/xml (extractor generator gate)
//       - render       : render<Name> (templates/render-helper.ts) — document →
//                        string, email → EmailDocument (@kind gate)
//   • ENTITY (additional, T5 — relationships / callable / Hono):
//       - relation     : the `<var>Relations` drizzle relations() export the
//                        entity file composes (relations-block.ts), one per entity
//                        that has relations; the per-navigation accessors (1:N
//                        one() / M:N many(junction)) ride in its field shape, named
//                        + cardinality-tagged + target-tagged. ONLY when the
//                        relation-resolver derives a relations() block for it.
//       - callable     : call<Entity> (templates/callable-file.ts) — ONLY when the
//                        entity is backed by a stored-proc / table-function source
//                        (isCallableEntity); the typed proc wrapper.
//       - rest-hono    : the Hono CRUD registrar register<Entity>Routes
//                        (templates/routes-file-hono.ts) — the OPT-IN Hono variant
//                        of the Fastify REST surface. Documented ONLY when the
//                        adopter wires routesFileHono() (ctx.includeHonoRoutes), and
//                        gated by the SAME source + TPH rules as the Fastify surface.
//   • template.prompt (T5):
//       - prompt       : render<Name> (payload, provider): string — the prompt
//                        render handle promptRender() emits into a single
//                        aggregated `prompts.ts`, typed by the @payloadRef value
//                        object's own interface (ADR-0056).
//                        ONLY for TOP-LEVEL template.prompt nodes (matching
//                        prompt-render-file.ts's top-level template collection).
//
// DEFERRALS (tracked follow-ups — NOT documented by this builder yet, stated here
// so the gap is known + intentional):
//   • TanStack / React generator surface — formFile / tanstackQuery / grid + hooks
//     are framework ADD-ONS (a separate front-end-codegen effort); their emitted
//     symbols are out of scope for the back-end public-API IR this builder models.
//   • TPH BASE per-subtype write helpers (create<Sub> / update<Sub>ById /
//     delete<Sub>ById scoped to the shared table) + the subtype REST subpaths —
//     the prior deliberate deferral (see the TPH skip note below). Under-documented
//     (allowed), never invented.
//
// SKIP rules honored (matching the real generators' filters):
//   • object.value records have no primary identity → the queries generator skips
//     them entirely (queries-file.ts `skipNonQueryable` = subType !== "value" &&
//     !isTphSubtype), and they get no CRUD/routes/validation. So value objects
//     contribute ONLY a model symbol here.
//   • TPH subtypes (a @discriminatorValue under a @discriminator base) are ALSO
//     skipped by the queries + routes generators (isTphSubtype, from
//     templates/zod-validators.ts) — their query/route/validation surface lives
//     in the discriminator BASE's polymorphic file, NOT their own. So a TPH
//     subtype likewise contributes ONLY a model symbol here.
//     The discriminator BASE itself stays queryable, but its data-access surface
//     is REDUCED: the queries generator emits only the polymorphic reads
//     find<Base>ById + list<Base>s on the base — create/update/delete are emitted
//     PER CONCRETE SUBTYPE (create<Sub> …), since a base row can't be inserted
//     without choosing a subtype. So the builder documents only those two reads
//     (plus the base's validation schemas + base-path REST, which ARE emitted);
//     documenting create<Base>/update<Base>/delete<Base>ById would be
//     over-documentation (the Task-4 accuracy gate catches exactly that).
//     DEFERRAL: the TPH BASE's per-subtype polymorphic write helpers (create<Sub>
//     / update<Sub>ById / delete<Sub>ById scoped to the shared table) and the
//     subtype REST subpaths are NOT YET documented by this builder — that fuller
//     TPH modeling is a tracked follow-up (under-documentation, allowed).
//
//   • object.report (FR-044): a unit exists only for a SERVED report (Table A: not
//     abstract, read source of @kind view), built from its read model. It carries the
//     row model, `list<Plural>` and `GET <served path>` (plus the Hono GET when wired)
//     and nothing else: a report has no identity, so no by-id query and no `/:id`; no
//     write helper; no insert/update schema. No hook is documented for any object here
//     (see DEFERRALS); a report does get a generated list hook (`servesClientHooks`).
//   • A READ-ONLY object (a read-only-kind source and no writable one: a view-backed
//     projection, a report's read model) documents reads only: no create/update/delete,
//     no write verb, no insert/update schema, because its generated files carry none
//     (`isReadOnlySurface`). A write-through object is not read-only and keeps them all.
//   • A KEYLESS read-only object (no identity and no `id` column) also documents no
//     `find<Name>ById` and no `/:id`: the read-only generators emit neither
//     (`hasItemRoute`).
//
// NOT modelled here (stated so the gap is known + intentional): a generator's own
// `filter` option. `routesFile({ filter })` narrows what the routes generator emits,
// and this builder reads the MODEL, not the wired generator set, so it cannot see
// that narrowing and will over-document REST for a filtered-out entity. That is
// under-documentation's opposite and it is a real limitation — but it is inherent to
// a docs pass that runs off metadata, and it applies equally to every generator's
// filter. (It used to be dodged for routes ALONE via an @emitRoutes:false metadata
// read; that attribute was never registered vocabulary, so `meta verify` rejected the
// very models this builder was reading it from. The read is gone — see
// constants.ts.)

import { CRUD_VERBS, TPH_POLYMORPHIC_VERBS, intersectExpose, resolveExpose, type CrudVerb, type ExposeOption, type RoutesExpose } from "../routes-expose.js";
import {
  type MetaRoot,
  type MetaObject,
  type MetaData,
  OBJECT_SUBTYPE_VALUE,
  TYPE_TEMPLATE,
  TEMPLATE_SUBTYPE_OUTPUT,
  TEMPLATE_SUBTYPE_PROMPT,
  TEMPLATE_ATTR_PAYLOAD_REF,
  TEMPLATE_ATTR_RESPONSE_REF,
  TEMPLATE_ATTR_FORMAT,
  TEMPLATE_ATTR_KIND,
  TEMPLATE_KIND_EMAIL,
  TEMPLATE_KIND_DEFAULT,
  TYPE_SOURCE,
  SOURCE_ATTR_PARAMETER_REF,
  refTarget,
  stripPackage,
} from "@metaobjectsdev/metadata";
import {
  findByIdFnName,
  listFnName,
  createFnName,
  updateFnName,
  deleteByIdFnName,
  routesHandlerName,
  templateSymbolBase,
  variableNameFromEntity,
} from "../naming.js";
import { getPkInfo } from "../pk-resolver.js";
import { isAppendOnlyObject, refusedVerb } from "../append-only.js";
import { responseShape } from "../templates/find-inbound.js";
import { extendedTableOwner, isTphSubtype } from "../tph.js";
import { createTakesNull } from "../templates/zod-validators.js";
import { isTphDiscriminatorBase } from "../templates/tph-discriminator.js";
import { isCallableEntity } from "../templates/callable-file.js";
import { hasCompositeKey, hasItemRoute, servedPath, servesReadApi, viewGroupLines } from "../api-surface.js";
import { isProjection } from "../projection/projection-detector.js";
import { buildPkMap, getPkFields, subTypeToTsType } from "../pk-resolver.js";
import { buildRelationMap, type RelationEntry, type RelationMap } from "../relation-resolver.js";
import { generatableObjects, isReport } from "../source-detect.js";
import { effectivePackage } from "../docs-paths.js";
import { isProvidedValueObject } from "../enum-import.js";
import { DEFAULT_OUTPUT_LAYOUT, entityOutputPath, type OutputLayout } from "../import-path.js";
import type { RenderContext } from "../render-context.js";
import type { GenContext } from "../generator.js";
import type { PkInfo } from "../pk-resolver.js";
import {
  modelFieldShapes,
  createFieldShapes,
  updateFieldShapes,
  payloadFieldShapes,
  type FieldShape,
} from "./api-field-shape.js";

// ---------------------------------------------------------------------------
// Public IR shape.
// ---------------------------------------------------------------------------

export type ApiSymbolKind =
  | "model"
  | "data-access"
  | "rest"
  | "validation"
  | "extractor"
  | "render"
  // T5 additions:
  | "relation" // the drizzle relations() export + per-nav accessors (1:N / M:N)
  | "callable" // call<Entity> stored-proc / table-function wrapper
  | "rest-hono" // the opt-in Hono CRUD registrar variant
  | "prompt"; // render<Name> prompt-render handle for a template.prompt

export interface ApiSymbol {
  /** The exact symbol the real generator emits (function/type/schema name, or
   *  a "METHOD /path" for a REST endpoint). Never invented. */
  name: string;
  kind: ApiSymbolKind;
  /**
   * The module specifier an adopter imports this symbol from — the generated
   * file's path WITHOUT the `.ts` extension, exactly as the EMITTING generator
   * writes it (so it can't drift): e.g. `Product.queries`, `Product`,
   * `ProductSummary.extractor`, `ProductSummary.render`. Package layout folds
   * entity-derived modules under the package path (`acme/shop/Product.queries`)
   * iff the emitting generator does (it keys off the entity's EFFECTIVE package
   * — own, else the one its file declares at the root; see entityModulePath).
   *
   * REST symbols are NOT importable functions — their importPath is the entity's
   * routes MODULE; `registrar` carries the camelCase `<entity>Routes` handler an
   * adopter mounts (`await <registrar>(fastify)`) to wire the endpoints.
   */
  importPath: string;
  /** REST-only: the route-registrar function exported from `importPath` that an
   *  adopter mounts to wire the endpoints (`<entity>Routes`). Undefined for
   *  importable-symbol kinds (their `name` IS the import). */
  registrar?: string;
  /** A human-readable one-line signature (composed; the param/return SHAPE
   *  mirrors the generated code). For REST symbols this is "METHOD /path". */
  signature: string;
  /** Parameter descriptions, when meaningful. */
  params?: string[];
  /** Return-type description (e.g. "Product | null", "string", "EmailDocument"). */
  returns?: string;
  /** When/why the symbol throws, if it does. */
  throws?: string;
  /** One-line "what you use this for" prose. */
  usage: string;
  /** Optional usage example snippet. */
  example?: string;
  /**
   * The field SHAPE this symbol's payload carries — name + TS type + optionality
   * per field — so both renderers (human field table + agent inline shape) can
   * show WHAT fields to pass, not just the type NAME. Accurate by construction:
   * derived by REUSING the real generators' field walks (api-field-shape.ts), so
   * the api-docs accuracy gate can assert the documented field set == the emitted
   * one. Attached to:
   *   • model            → the entity's inferred fields (model line / GET response);
   *   • create payload    → the InsertSchema field set (create<Name> / POST body);
   *   • update payload    → the UpdateSchema field set (update<Name> / PATCH body);
   *   • extractor payload → the @payloadRef VO interface (extract<Name>'s return).
   * Undefined for symbols with no documented payload shape (e.g. deleteById, list).
   */
  fields?: FieldShape[];
}

export interface ApiUnitDoc {
  /** The metadata node name (entity or template). */
  node: string;
  /** The node's EFFECTIVE package (own package OR the file-default captured at
   *  parse time), used to place the unit's doc page + compute collision-safe
   *  links to it in package layout. Undefined for a package-less node. */
  package?: string | undefined;
  nodeKind: "entity" | "template";
  symbols: ApiSymbol[];
  /** One compact line per declared or inherited `group.views` on this unit (absent when none). */
  viewGroups?: string[];
  /**
   * ONE worked, runnable example per unit — a concrete call site an agent (or a
   * human) can copy. ACCURATE BY CONSTRUCTION: it is composed from the SAME
   * symbol NAMES + importPaths this builder already documents (never invented)
   * and the SAME field SHAPES (T2) attached to the unit's payload symbols, with
   * example VALUES derived from each field's TS type (string→"…", number→1,
   * enum→a real member, …) — not entity-hardcoded. The body lines (without
   * imports) are what the agent form shows; the human page wraps the full block
   * (imports + body) in a fenced ```ts.
   *
   * For an ENTITY: a create→find→update→delete flow over the entity's own
   * CRUD helpers. For a TEMPLATE: an extract (parse LLM text) and/or render
   * (produce the document) call. Undefined when a unit has no runnable surface
   * (e.g. a bare value-object model with no queries/template).
   */
  example?: UnitExample;
}

/** A worked example for a unit: the imports it needs (one `import { … } from "…"`
 *  per module, in first-appearance order) + the body statements. Split so the
 *  human page can render a full fenced block and the agent form can show a tight
 *  body. */
export interface UnitExample {
  /** `import { a, b } from "Mod"` lines, deduped by module, reusing the symbols'
   *  own importPaths (never re-derived). */
  imports: string[];
  /** The worked-flow statements (no imports), e.g.
   *  `const created = await createProduct(db, { name: "…" });`. */
  body: string[];
}

export interface ApiModel {
  units: ApiUnitDoc[];
}

/** Minimal context the builder needs. Accepts a full RenderContext OR just the
 *  loaded root (pkMap is derived when absent). Keeping it structural means the
 *  builder runs both inside a gen run and from a thin docs entrypoint. */
export interface ApiModelContext {
  loadedRoot: MetaRoot;
  pkMap?: Map<string, PkInfo>;
  /** The relation map (relation-resolver) the entity file's relations() block is
   *  derived from. Derived from `loadedRoot` when absent — keeps the builder
   *  callable from a thin docs entrypoint. */
  relationMap?: RelationMap;
  /** The output layout the codegen run uses. The per-symbol `importPath` mirrors
   *  the emitting generator's own path computation under this layout (flat →
   *  `Product.queries`; package → folded under the entity's package path iff the
   *  generator folds). Defaults to `DEFAULT_OUTPUT_LAYOUT` ("package", R63). */
  outputLayout?: OutputLayout;
  /** Whether to ALSO document the OPT-IN Hono CRUD variant (routesFileHono).
   *  Hono is not in the default generator suite — it is an alternative wired by
   *  the adopter — so its symbols are documented ONLY when the adopter opts in
   *  (mirrors "match the generator's filters": don't over-document a surface the
   *  run didn't configure). The Fastify REST surface is always documented (it is
   *  the default-suite routes generator). Defaults to false. */
  includeHonoRoutes?: boolean;
  /** Whether a generator in the run writes the entity modules. The model, its Zod schemas and its
   *  `relations()` are documented only when it does; a caller that is not a run leaves it out
   *  and gets them. Default true. */
  includeEntityModule?: boolean;
  /** Whether a generator in the run writes the query modules. The query helpers are documented
   *  only when it does; a caller that is not a run leaves it out and gets them. Default true. */
  includeQueries?: boolean;
  /** Likewise for the Fastify REST routes. Default true. */
  includeRestRoutes?: boolean;
  /** The project's `apiPrefix`. Every generated route is mounted inside
   *  `fastify.register(…, { prefix: apiPrefix })`, so it is part of the address a
   *  documented endpoint is served at — a page that omits it is one path segment
   *  short. Threaded explicitly rather than read off the RenderContext below,
   *  which is a `{ pkMap }` shim and carries nothing else. Defaults to "". */
  apiPrefix?: string;
  /** The `expose` option of each routes surface (`runRoutesExpose`). A routes generator
   *  mounts only its own verbs, so each surface documents the same subset. A surface left
   *  out means every verb, which documents byte-identically to before. */
  expose?: RoutesExpose;
  /** Does the run write this object's entity module? The query helpers import it, so an object
   *  the run leaves out gets none documented. Absent ⇒ every object is covered. */
  entityModuleCovers?: (entity: MetaObject) => boolean;
  /** Whether the run's entity modules declare `<Name>InsertWithNullsSchema`
   *  ({@link RenderContext.entityCreateBody}). Default true. */
  entityCreateBody?: boolean;
}

// ---------------------------------------------------------------------------
// Builder.
// ---------------------------------------------------------------------------

export function buildApiModel(root: MetaRoot, ctx: ApiModelContext): ApiModel {
  const pkMap = ctx.pkMap ?? buildPkMap(root);
  // The unit builders read `.pkMap` and `.entityCreateBody` only, so a structural
  // shim is sufficient (and avoids forcing callers to build a full context).
  const pkCtx = {
    pkMap,
    ...(ctx.entityCreateBody !== undefined && { entityCreateBody: ctx.entityCreateBody }),
  } as RenderContext;
  const layout = ctx.outputLayout ?? DEFAULT_OUTPUT_LAYOUT;
  const apiPrefix = ctx.apiPrefix ?? "";
  const relationMap = ctx.relationMap ?? buildRelationMap(root);
  const includeHono = ctx.includeHonoRoutes ?? false;
  const surfaces = {
    entity: ctx.includeEntityModule ?? true,
    queries: ctx.includeQueries ?? true,
    rest: ctx.includeRestRoutes ?? true,
  };
  const expose = ctx.expose ?? {};

  const units: ApiUnitDoc[] = [];

  // FR-044 (Table G): a report has a unit exactly when it is served (Table A), and the
  // unit is built from its READ MODEL: the declared node has no fields, so the row shape
  // every symbol documents is the derived one. `generatableObjects` is the same swap
  // `runGen` hands the generators, so the units are the objects code was emitted for.
  for (const obj of generatableObjects(root.objects(), root)) {
    if (isProvidedValueObject(obj)) continue;
    // An object whose entity module no generator in this run emits has neither that module
    // nor the query helpers built on it, so the reference must not tell readers to import
    // either (the runner skips its queries and routes for the same reason).
    const covered = ctx.entityModuleCovers?.(obj) ?? true;
    const objSurfaces = { ...surfaces, entity: surfaces.entity && covered, queries: surfaces.queries && covered };
    units.push(buildEntityUnit(obj, pkCtx, root, layout, relationMap, includeHono, objSurfaces, apiPrefix, expose));
  }

  for (const tmpl of templateOutputs(root)) {
    units.push(buildTemplateUnit(tmpl, root, layout));
  }

  for (const tmpl of templatePrompts(root)) {
    units.push(buildPromptUnit(tmpl, root));
  }

  return { units };
}

// ---------------------------------------------------------------------------
// importPath derivation — the SINGLE place a documented symbol's import module
// is computed. It mirrors the EMITTING generator's own path logic exactly so a
// documented import can never drift from where the code actually lands:
//
//   • entity / queries / routes files use
//       entityOutputPath(layout, effectivePackage(entity), "<Name>.<suffix>.ts")
//     (queries-file.ts / entity-file.ts / routes-file.ts). `effectivePackage`,
//     NOT the entity's own bare `.package`: a package declared once at the file
//     root is the common authoring form the docs teach, and it lives on the
//     ROOT, not on each object — so a bare `.package` read is `undefined` for
//     every one of those objects and package layout silently did not fold.
//     This comment previously said the opposite and instructed the reader to
//     pass `obj.package` "for consistency with the emitter". That is how the
//     defect propagated: consistency with a wrong emitter was chosen over
//     correcting it, and the barrel copies kept the bare read for another
//     release, emitting import specifiers that pointed at the wrong directory.
//   • extractor / render-helper files emit a FLAT `<Name>.extractor.ts` /
//     `<Name>.render.ts` regardless of layout (extractor-file.ts /
//     render-helper-file.ts: `${t.name}.<suffix>.ts`, no package folding).
//
// The importPath is the emitted path WITHOUT the trailing `.ts`.
// ---------------------------------------------------------------------------

/** Extension-less module specifier for an entity-derived file
 *  (`<Name>` / `<Name>.queries` / `<Name>.routes`), folded by the SAME
 *  entityOutputPath logic the emitting generator uses. */
function entityModulePath(layout: OutputLayout, obj: MetaObject, basename: string): string {
  return stripTs(entityOutputPath(layout, effectivePackage(obj), `${basename}.ts`));
}

/** Extension-less module specifier for a template-derived file
 *  (`<Name>.extractor` / `<Name>.render`) — always flat (the generators do not
 *  fold these by package). */
function templateModulePath(basename: string): string {
  return basename;
}

function stripTs(path: string): string {
  return path.endsWith(".ts") ? path.slice(0, -3) : path;
}

// ---------------------------------------------------------------------------
// Entities.
// ---------------------------------------------------------------------------

/** Mirror of the queries generator's filter (queries-file.ts `skipNonQueryable`
 *  = `servesReadApi(e) && !isTphSubtype(e)`, #248 R2). A queryable object is
 *  any source-backed, non-abstract, non-TPH-subtype object:
 *   • An abstract object has no table of its own, only a type-only shape.
 *   • An object with no declared/inherited source.rdb (of ANY kind) isn't
 *     backed by any store → the queries/routes/validation generators emit no
 *     CRUD for it. Value objects are subsumed here: value purity (ADR-0028)
 *     bans sources on values, loader-enforced, so no loadable value ever has
 *     hasAnyRdbSource === true.
 *   • TPH subtypes (@discriminatorValue under a @discriminator base) emit no
 *     standalone queries/routes file — their surface lives in the discriminator
 *     BASE's polymorphic file (routes-file.ts:27 + queries-file.ts:21-22).
 *  Either way the object contributes only a model symbol here. (The TPH base's
 *  per-subtype polymorphic helpers + subpaths are a documented deferral — see
 *  the module header.) */
function isQueryable(obj: MetaObject): boolean {
  return servesReadApi(obj) && !isTphSubtype(obj);
}

/**
 * True when the generators emit the READ-ONLY surface for the object: reads only, no
 * create/update/delete helper, no write verb, no insert or update schema.
 *
 * This is `isProjection` from `projection/projection-detector.ts`, the exact test
 * `entity-file.ts`, `queries-file.ts`, `routes-file.ts` and `routes-file-hono.ts`
 * dispatch on, and it is a test of SOURCES, not of the `object.projection` subtype: the
 * object declares a read-only-kind source and no writable one. So it is true for a
 * view-backed projection and for a report's read model, and FALSE for a write-through
 * object (a writable table plus a replica view), whose generated files really do carry
 * the write helpers, the write verbs and both schemas. Documenting writes for a
 * read-only object published functions and endpoints that were never generated.
 */
function isReadOnlySurface(obj: MetaObject): boolean {
  return isProjection(obj);
}

/**
 * True for a read-only object the generators give no item surface: no `/:id` route and
 * no by-id query. That is a projection with no identity and no `id` column, and every
 * report (FR-044). `hasItemRoute` is the generators' own predicate, and only the
 * read-only surface asks it (a writable entity's by-id helpers are unconditional).
 */
function lacksItemSurface(obj: MetaObject): boolean {
  return isReadOnlySurface(obj) && !hasItemRoute(obj);
}

function buildEntityUnit(
  obj: MetaObject,
  ctx: RenderContext,
  root: MetaRoot,
  layout: OutputLayout,
  relationMap: RelationMap,
  includeHono: boolean,
  surfaces: { entity: boolean; queries: boolean; rest: boolean },
  apiPrefix: string,
  expose: RoutesExpose,
): ApiUnitDoc {
  const name = obj.name;
  const symbols: ApiSymbol[] = [];

  // The entity MODEL + its zod schemas are emitted into `<Name>.ts` (entity-file
  // composes drizzle-schema + inferred-types + zod-validators), so model AND
  // validation share the entity module's importPath.
  const entityMod = entityModulePath(layout, obj, name);

  // --- model: the entity type/const the entity-file generator emits (bare name). ---
  if (surfaces.entity) symbols.push({
    name,
    kind: "model",
    importPath: entityMod,
    signature: `interface ${name}`,
    returns: name,
    usage: `The typed shape of a ${name} row, generated from its metadata.`,
    fields: modelFieldShapes(obj),
  });

  if (isQueryable(obj)) {
    if (surfaces.queries) symbols.push(...dataAccessSymbols(obj, ctx, root, layout));
    // A read-only object's entity module exports a read schema only: no insert or update
    // schema exists to document.
    if (surfaces.entity && !isReadOnlySurface(obj)) symbols.push(...validationSymbols(obj, entityMod, ctx));
    // REST needs no gate of its own: the routes generator's built-in filter is
    // `servesReadApi && !isTphSubtype` — exactly isQueryable — so every queryable
    // object gets routes. (Its `filter` option can narrow that further; this builder
    // reads the model, not the wired generator set, and cannot see it. See the module
    // header.)
    if (surfaces.rest && expose.restMounted?.(obj) !== false) symbols.push(...restSymbols(obj, ctx, layout, root, apiPrefix, expose.rest));
    // The OPT-IN Hono variant mounts the SAME CRUD verbs under the same rules —
    // documented only when the adopter wired it.
    if (includeHono && expose.restHonoMounted?.(obj) !== false) {
      symbols.push(...restHonoSymbols(obj, ctx, layout, apiPrefix, expose.restHono));
    }
  }

  // --- relation: the drizzle relations() export, when the resolver files entries
  //     under this entity (1:N belongs-to + inverse many, M:N @through). The map
  //     keys by the entity whose module renders the block — the discriminator
  //     base, for a TPH subtype; an abstract entity emits a value-object module
  //     and never carries one. Independent of isQueryable. ---
  const relationSym = surfaces.entity ? relationSymbol(obj, entityMod, relationMap) : undefined;
  if (relationSym !== undefined) symbols.push(relationSym);

  // --- callable: call<Entity>, only when the entity is backed by a stored-proc /
  //     table-function source (matching the callable generator's isCallableEntity
  //     filter). ---
  const callableSym = callableSymbol(obj, root, layout);
  if (callableSym !== undefined) symbols.push(callableSym);

  const unit: ApiUnitDoc = {
    node: name,
    package: effectivePackage(obj),
    nodeKind: "entity",
    symbols,
  };
  const viewGroups = viewGroupLines(obj);
  if (viewGroups.length > 0) unit.viewGroups = viewGroups;
  // The worked example reads the row back by its REAL primary key (e.g.
  // `created.code`), not a hard-coded `id` — reuse the same getPkInfo the
  // data-access symbols were named from so the example is accurate-by-
  // construction for any PK field name.
  const pkFields = getPkFields(obj);
  const pkNames = pkFields.length > 1 ? pkFields : [getPkInfo(obj, ctx).fieldName];
  const example = entityExample(name, pkNames, symbols);
  if (example !== undefined) unit.example = example;
  return unit;
}

/** The CRUD helpers templates/queries.ts emits, named via the SHARED naming
 *  helpers the template itself uses (so the names cannot drift). The PK field +
 *  TS type come from the real getPkInfo.
 *
 *  TPH discriminator BASE divergence: when `obj` is a discriminator base, the
 *  queries generator does NOT emit standalone create<Base>/update<Base>/
 *  delete<Base>ById — a base row can't be inserted without choosing a concrete
 *  subtype, so write helpers are emitted PER CONCRETE SUBTYPE (create<Sub> …),
 *  not on the base. The base file emits only the polymorphic reads find<Base>ById
 *  + list<Base>s. Documenting create<Base>/update<Base>/delete<Base>ById would be
 *  OVER-documentation (the api-docs accuracy gate catches exactly this). The
 *  per-subtype write helpers themselves are a tracked deferral (module header),
 *  so we under-document (allowed) rather than invent names. */
function dataAccessSymbols(
  obj: MetaObject,
  ctx: RenderContext,
  root: MetaRoot,
  layout: OutputLayout,
): ApiSymbol[] {
  const name = obj.name;
  const { fieldName: pk, tsType: pkType } = getPkInfo(obj, ctx);
  const pkFields = getPkFields(obj);
  const pkParamsList = pkFields.length > 1
    ? pkFields.map((f) => `${f}: ${subTypeToTsType(obj.findField(f)?.subType ?? "long")}`)
    : [`${pk}: ${pkType}`];
  const pkSig = pkParamsList.join(", ");

  // All CRUD helpers are emitted into `<Name>.queries.ts` (queries-file.ts).
  const mod = entityModulePath(layout, obj, `${name}.queries`);

  const find = findByIdFnName(name);
  const list = listFnName(obj);
  const create = createFnName(name);
  const update = updateFnName(name);
  const del = deleteByIdFnName(name);

  const findSymbol: ApiSymbol = {
    name: find,
    kind: "data-access",
    importPath: mod,
    signature: `${find}(db: Db, ${pkSig}): Promise<${name} | null>`,
    params: [`db: Db`, ...pkParamsList],
    returns: `Promise<${name} | null>`,
    usage: `Fetch a single ${name} by its primary key; null when not found.`,
  };
  const listSymbol: ApiSymbol = {
    name: list,
    kind: "data-access",
    importPath: mod,
    signature: `${list}(db: Db, opts?: { limit?: number; offset?: number }): Promise<${name}[]>`,
    params: [`db: Db`, `opts?: { limit?: number; offset?: number }`],
    returns: `Promise<${name}[]>`,
    usage: `List ${name} rows with optional limit/offset paging.`,
  };

  // A read-only object with no column to address a row by gets the list alone: the
  // read-only queries file emits `find<Name>ById` when all declared key fields exist on
  // the projection (including composite keys). Only keyless projections and reports lack one.
  const hasQueryKey = !isReport(obj) && pkFields.length > 0 && pkFields.every((f) => obj.findField(f) !== undefined);
  const reads: ApiSymbol[] = isReadOnlySurface(obj) && !hasQueryKey ? [listSymbol] : [findSymbol, listSymbol];

  // A read-only object is served by its reads and nothing else: the read-only queries
  // file emits no create, update or delete, so none is documented.
  if (isReadOnlySurface(obj)) {
    return reads;
  }

  // A TPH discriminator base emits ONLY the polymorphic reads — the write
  // helpers are per concrete subtype (create<Sub> …), not on the base.
  if (isTphDiscriminatorBase(obj, root)) {
    return reads;
  }

  // Create/update payload shapes — the EXACT InsertSchema/UpdateSchema field sets
  // (api-field-shape reuses the zod emitter's own walk), so the typed
  // `data: <Name>Create` / `patch: <Name>Patch` shapes are documented + gate-verified
  // against the emitted schema.
  const createShape = createFieldShapes(obj);
  const updateShape = updateFieldShapes(obj);

  return [
    ...reads,
    {
      name: create,
      kind: "data-access",
      importPath: mod,
      signature: `${create}(db: Db, data: ${name}Create): Promise<${name}>`,
      params: [`db: Db`, `data: ${name}Create`],
      returns: `Promise<${name}>`,
      throws: `ZodError when data fails ${createSchemaName(obj, ctx)} validation.`,
      usage: `Validate (via ${createSchemaName(obj, ctx)}) and insert a new ${name}.`,
      fields: createShape,
    },
    ...(isAppendOnlyObject(obj) ? [] : [
      {
        name: update,
        kind: "data-access",
        importPath: mod,
        signature: `${update}(db: Db, ${pkSig}, patch: ${name}Patch): Promise<${name} | null>`,
        params: [`db: Db`, ...pkParamsList, `patch: ${name}Patch`],
        returns: `Promise<${name} | null>`,
        throws: `ZodError when the patch fails ${name}UpdateSchema validation.`,
        usage: `Partially update a ${name} by primary key — writes only the assigned fields; null when not found. A renamed/dropped field is a compile error.`,
        fields: updateShape,
      },
      {
        name: del,
        kind: "data-access",
        importPath: mod,
        signature: `${del}(db: Db, ${pkSig}): Promise<boolean>`,
        params: [`db: Db`, ...pkParamsList],
        returns: `Promise<boolean>`,
        usage: `Delete a ${name} by primary key; true when a row was removed.`,
      },
    ] satisfies ApiSymbol[]),
  ];
}

/** The schema a create of `obj` is validated with, as the zod-validators section names it. */
function createSchemaName(obj: MetaObject, ctx: RenderContext): string {
  return `${obj.name}${ctx.entityCreateBody !== false && createTakesNull(obj) ? "InsertWithNullsSchema" : "InsertSchema"}`;
}

/** The zod schemas the validator generator emits per entity. The route +
 *  queries generators import these exact names (<Name>InsertSchema or
 *  <Name>InsertWithNullsSchema, and <Name>UpdateSchema), so the spelling is verified
 *  against their usage. */
function validationSymbols(obj: MetaObject, entityMod: string, ctx: RenderContext): ApiSymbol[] {
  const name = obj.name;
  // The zod schemas are composed INTO the entity file (entity-file.ts calls
  // renderZodValidators), so they import from the same `<Name>` module. The
  // documented field shapes ARE those schemas' accepted shapes.
  const createSchema = createSchemaName(obj, ctx);
  const takesNull = createSchema !== `${name}InsertSchema`;
  return [
    {
      name: `${name}InsertSchema`,
      kind: "validation",
      importPath: entityMod,
      signature: `${name}InsertSchema: ZodType`,
      returns: `ZodType`,
      usage: takesNull
        ? `Zod schema to build your own create rules on (auto-generated PKs excluded). Takes no null.`
        : `Zod schema validating the body of a create<${name}> / POST request (auto-generated PKs excluded).`,
      fields: createFieldShapes(obj),
    },
    ...(takesNull ? [{
      name: createSchema,
      kind: "validation" as const,
      importPath: entityMod,
      signature: `${createSchema}: ZodType`,
      returns: `ZodType`,
      usage: `Zod schema validating the body of a create<${name}> / POST request: ${name}InsertSchema, and an explicit null where the column may hold none.`,
      fields: createFieldShapes(obj),
    }] : []),
    ...(isAppendOnlyObject(obj) ? [] : [
      {
        name: `${name}UpdateSchema`,
        kind: "validation",
        importPath: entityMod,
        signature: `${name}UpdateSchema: ZodType`,
        returns: `ZodType`,
        usage: `Zod schema validating the body of an update / PATCH request (all fields optional).`,
        fields: updateFieldShapes(obj),
      },
    ] satisfies ApiSymbol[]),
  ];
}

/**
 * The REST endpoints the routes generator mounts for an entity. The routes
 * generator does NOT emit one function per verb — it emits a single
 * `<name>Routes(fastify)` handler that mounts the standard CRUD verb set at the
 * entity's $path via mountCrudRoutes (or the read-only subset via
 * mountReadOnlyCrudRoutes for a projection). The verb→path mapping mirrors the
 * runtime mountCrudRoutes contract referenced in routes-file.ts's comments.
 *
 * THE DOCUMENTED PATH IS THE ADDRESS THE ROUTES ACTUALLY SERVE, which takes two
 * things this comment used to claim it got from one. It said it reused
 * `resourcePath()` — "the same function entity-constants.ts uses to compute
 * $path" — and both halves of that had stopped being true:
 *
 *   • `$path` is `restPath()` now, not `resourcePath()`. A TPH subtype is mounted
 *     at `<base>/<segment>`, so `resourcePath` named an address nothing serves —
 *     the defect fixed for `$path` itself, still live here.
 *   • Every mount sits inside `fastify.register(…, { prefix: apiPrefix })`, so a
 *     project configuring "/api" was documented one path segment short.
 *
 * A TPH DISCRIMINATOR BASE serves only `TPH_POLYMORPHIC_VERBS` at its own path, and that
 * set is imported rather than restated. `isProjection` alone was the read-only test, so a
 * base — which is not a projection — was documented with POST/PATCH/DELETE against a mount
 * `routes-file.ts` builds as `intersectExpose(TPH_POLYMORPHIC_VERBS, expose)`: three verbs
 * that 404, published in the file an adopter is told to call generated code from, under the
 * comment three lines above claiming these paths match the routes exactly. The per-subtype
 * mounts at `<base path>/<segment>`, which is where writes actually live, remain a
 * documented deferral (see the module header).
 */
function restSymbols(
  obj: MetaObject, ctx: RenderContext, layout: OutputLayout, root: MetaRoot, apiPrefix: string,
  expose: ExposeOption | undefined,
): ApiSymbol[] {
  const name = obj.name;
  const path = servedPath(obj, apiPrefix);
  const mounted = mountedVerbs(obj, isTphDiscriminatorBase(obj, root), expose);

  // REST endpoints are not importable functions — to WIRE them an adopter
  // imports the entity's route registrar (`<entity>Routes`) from the routes
  // module the routes generator emits (`<Name>.routes.ts`) and mounts it:
  //   import { <registrar> } from "<routesMod>"; await <registrar>(fastify);
  // Every endpoint of one entity shares that single registrar import.
  const routesMod = entityModulePath(layout, obj, `${name}.routes`);
  const registrar = routesHandlerName(name);

  // The REST bodies/responses ARE the same gate-verified shapes: a GET returns
  // the model shape, POST takes the create shape, PATCH takes the update shape.
  const modelShape = modelFieldShapes(obj);
  const createShape = createFieldShapes(obj);
  const updateShape = updateFieldShapes(obj);

  const ep = restEndpointFactory("rest", routesMod, registrar);

  const symbols: ApiSymbol[] = [];
  if (mounted.has("list")) {
    symbols.push(ep("GET", path, `List ${name} (supports filter/sort/paging query params).`, modelShape));
  }
  // `/:id` is mounted only when a row can be addressed (`hasItemRoute`): not for a
  // keyless projection, and never for a report.
  if (mounted.has("get") && !lacksItemSurface(obj)) {
    symbols.push(ep("GET", `${path}/:id`, `Fetch a single ${name} by id (404 when not found).`, modelShape));
  }
  if (mounted.has("create")) {
    symbols.push(ep("POST", path, `Create a ${name} (body validated by ${createSchemaName(obj, ctx)}).`, createShape));
  }
  if (mounted.has("update")) {
    symbols.push(
      ep("PATCH", `${path}/:id`, `Partially update a ${name} by id (body validated by ${name}UpdateSchema).`, updateShape),
      ep("PUT", `${path}/:id`, `PUT alias of PATCH — the same handler and partial body (validated by ${name}UpdateSchema).`, updateShape),
    );
  }
  if (mounted.has("delete")) {
    symbols.push(ep("DELETE", `${path}/:id`, `Delete a ${name} by id.`));
  }

  return symbols;
}

/**
 * The CRUD verbs the routes generator mounts for `obj`, as `routes-file.ts` decides them.
 *
 * A read-only surface (a projection or a report) mounts `list` and `get` and `expose` cannot
 * narrow it. A TPH discriminator base is read-only by construction and an author's `expose`
 * INTERSECTS with that set. Any other entity mounts all five, narrowed by `expose`: the
 * option the run reads off the configured routes generator, so a page never lists a
 * verb the adopter did not mount (and overrides by hand).
 */
function mountedVerbs(
  obj: MetaObject, tphBase: boolean, expose: ExposeOption | undefined,
): ReadonlySet<CrudVerb> {
  const compositePk = hasCompositeKey(obj);
  if (isReadOnlySurface(obj)) return new Set<CrudVerb>(compositePk ? ["list"] : ["list", "get"]);
  const base = tphBase ? TPH_POLYMORPHIC_VERBS : CRUD_VERBS;
  const fixed = compositePk ? base.filter((v) => v === "list" || v === "create") : base;
  // A verb `tenancy` or `appendOnly` takes away answers 405 (ADR-0072, ADR-0074), so the page does not list it.
  return new Set<CrudVerb>(intersectExpose(fixed, resolveExpose(obj, expose)).filter((v) => !refusedVerb(obj, obj.root() as MetaRoot, v)));
}

/** Build a REST endpoint symbol factory bound to one route surface (kind +
 *  route module + registrar). The Fastify and Hono REST builders share this so a
 *  `METHOD /path` endpoint is shaped one way; only the surface-level kind/module/
 *  registrar and the per-endpoint description differ between them. */
function restEndpointFactory(
  kind: ApiSymbolKind,
  routesMod: string,
  registrar: string,
): (method: string, p: string, desc: string, fields?: FieldShape[]) => ApiSymbol {
  return (method, p, desc, fields) => {
    const sym: ApiSymbol = {
      name: `${method} ${p}`,
      kind,
      importPath: routesMod,
      registrar,
      signature: `${method} ${p}`,
      usage: desc,
    };
    if (fields !== undefined) sym.fields = fields;
    return sym;
  };
}

// ---------------------------------------------------------------------------
// T5: relations / callable / Hono (entity-level), then prompt (template.prompt).
// ---------------------------------------------------------------------------

/**
 * The drizzle relations() export the entity file composes for an entity that has
 * relations. The relations-block generator emits
 *   `export const <var>Relations = relations(<var>, ({ one, many }) => ({ … }))`
 * where `<var> = variableNameFromEntity(name)` (so `Post` → `postRelations`) and
 * the body is one accessor per RelationEntry the resolver derived — `author:
 * one(User, …)` for a 1:N belongs-to, `tags: many(PostTag)` for an M:N @through,
 * and the inverse `posts: many(…)` registered on the target. We document the
 * EXPORT (the importable symbol) and ride each navigation in the field shape
 * (name → cardinality-tagged target), all derived from the SAME RelationMap the
 * generator emits from — never invented. Returns undefined when the resolver
 * derived no relations() block for this entity (the entity file emits none).
 */
function relationSymbol(
  obj: MetaObject,
  entityMod: string,
  relationMap: RelationMap,
): ApiSymbol | undefined {
  // An entity on another entity's table emits no relations() block of its own.
  if (extendedTableOwner(obj) !== undefined) return undefined;
  const entries = relationMap.get(obj.name);
  if (entries === undefined || entries.length === 0) return undefined;

  const varName = variableNameFromEntity(obj.name);
  const relationsExport = `${varName}Relations`;

  // One field-shape row per navigation: name is the relation accessor key the
  // block emits; type carries the cardinality + the entity you traverse to; note
  // explains how to query it via the relational API.
  const navFields: FieldShape[] = entries.map((e) => relationNavField(e));

  return {
    name: relationsExport,
    kind: "relation",
    importPath: entityMod,
    signature: `const ${relationsExport}: Relations<"${tableName(varName)}", …>`,
    returns: relationsExport,
    usage:
      `Drizzle relations() for ${obj.name} — register it with your schema, then ` +
      `traverse via the relational query API (db.query.${varName}.findMany({ with: { … } })).`,
    fields: navFields,
  };
}

/** Drizzle's relations() first arg is the table var; we only need a stable label
 *  here for the signature, so reuse the entity's table var name. */
function tableName(varName: string): string {
  return varName;
}

/** A field-shape row describing ONE relation navigation: accessor name + a
 *  cardinality-tagged target "type" + a how-to-traverse note. Mirrors the
 *  RelationEntry the resolver produced (1:N one() / M:N many(junction) / inverse
 *  many()), never restated. */
function relationNavField(e: RelationEntry): FieldShape {
  if (e.cardinality === "one") {
    return {
      name: e.name,
      type: `${e.targetEntity} (1:1 / N:1)`,
      optional: true,
      note: `belongs-to → ${e.targetEntity}${e.fkField ? ` via ${e.fkField}` : ""}`,
    };
  }
  // many — either a M:N through a junction or a 1:N inverse.
  if (e.junctionEntity !== undefined) {
    return {
      name: e.name,
      type: `${e.targetEntity}[] (M:N via ${e.junctionEntity})`,
      optional: true,
      note: `many-to-many → ${e.targetEntity} through ${e.junctionEntity}`,
    };
  }
  return {
    name: e.name,
    type: `${e.targetEntity}[] (1:N)`,
    optional: true,
    note: `has-many → ${e.targetEntity}`,
  };
}

/**
 * The callable wrapper `call<Entity>` the callable generator emits for an entity
 * backed by a stored-proc / table-function source (isCallableEntity — the SAME
 * filter the generator factory uses). The wrapper takes `(db, args: <argsVO>)`
 * (or just `(db)` for a zero-arg proc) and returns `Promise<<Entity>[]>`, emitted
 * into a FLAT-OR-PACKAGE-FOLDED `<Entity>.callable.ts` (entityOutputPath, same as
 * the generator). Returns undefined for a non-callable entity (no file emitted).
 */
function callableSymbol(
  obj: MetaObject,
  root: MetaRoot,
  layout: OutputLayout,
): ApiSymbol | undefined {
  if (!isCallableEntity(obj)) return undefined;

  const name = obj.name;
  const fn = `call${name}`;
  const mod = entityModulePath(layout, obj, `${name}.callable`);

  // Resolve the @parameterRef args value-object name (same resolution the
  // callable template uses) to type the `args` param — undefined ⇒ zero-arg proc.
  const argsRef = callableArgsRef(obj, root);
  const signature = argsRef
    ? `${fn}(db: PgDatabase, args: ${argsRef}): Promise<${name}[]>`
    : `${fn}(db: PgDatabase): Promise<${name}[]>`;
  const params = argsRef
    ? [`db: PgDatabase`, `args: ${argsRef}`]
    : [`db: PgDatabase`];

  return {
    name: fn,
    kind: "callable",
    importPath: mod,
    signature,
    params,
    returns: `${name}[]`,
    usage: `Call the ${name} stored procedure / table function and parse each row into a typed ${name}.`,
  };
}

/** The @parameterRef value-object name for a callable entity's source, or
 *  undefined for a zero-arg proc. Mirrors the callable template's resolution
 *  (the source child's SOURCE_ATTR_PARAMETER_REF). */
function callableArgsRef(obj: MetaObject, root: MetaRoot): string | undefined {
  // ADR-0039: resolving — a callable entity's source (and its @parameterRef) may
  // be inherited via extends.
  for (const child of obj.children()) {
    if (child.type !== TYPE_SOURCE) continue;
    const ref = child.attr(SOURCE_ATTR_PARAMETER_REF);
    if (typeof ref === "string" && ref !== "") {
      // Only count it when it resolves to a value object (the template's guard).
      // ADR-0039: resolving — root has no super (children()==ownChildren()).
      // ADR-0059 R7: the bound target, resolved where @parameterRef was declared.
      const vo = refTarget(child, SOURCE_ATTR_PARAMETER_REF);
      if (vo?.subType === OBJECT_SUBTYPE_VALUE) return ref;
    }
  }
  return undefined;
}

/**
 * The OPT-IN Hono CRUD registrar `register<Entity>Routes(app, deps)` the
 * routesFileHono generator emits into `<Entity>.routes.hono.ts`. Parallels the
 * Fastify restSymbols (same verb set, same served address, read-only for
 * projections) but carries the Hono registrar name + import module. Documented
 * only when the adopter opts into the Hono variant (includeHonoRoutes).
 */
function restHonoSymbols(
  obj: MetaObject, ctx: RenderContext, layout: OutputLayout, apiPrefix: string, expose: ExposeOption | undefined,
): ApiSymbol[] {
  const name = obj.name;
  const path = servedPath(obj, apiPrefix);
  const mounted = mountedVerbs(obj, false, expose);

  const honoMod = entityModulePath(layout, obj, `${name}.routes.hono`);
  const registrar = `register${name}Routes`;

  const modelShape = modelFieldShapes(obj);
  const createShape = createFieldShapes(obj);
  const updateShape = updateFieldShapes(obj);

  const ep = restEndpointFactory("rest-hono", honoMod, registrar);

  const symbols: ApiSymbol[] = [];
  if (mounted.has("list")) {
    symbols.push(ep("GET", path, `[Hono] List ${name} (filter/sort/paging query params).`, modelShape));
  }
  // The same rule as the Fastify surface: no `/:id` without an addressable row.
  if (mounted.has("get") && !lacksItemSurface(obj)) {
    symbols.push(ep("GET", `${path}/:id`, `[Hono] Fetch a single ${name} by id (404 when not found).`, modelShape));
  }
  if (mounted.has("create")) {
    symbols.push(ep("POST", path, `[Hono] Create a ${name} (body validated by ${createSchemaName(obj, ctx)}).`, createShape));
  }
  if (mounted.has("update")) {
    symbols.push(
      ep("PATCH", `${path}/:id`, `[Hono] Partially update a ${name} by id (body validated by ${name}UpdateSchema).`, updateShape),
      ep("PUT", `${path}/:id`, `[Hono] PUT alias of PATCH — the same handler and partial body (validated by ${name}UpdateSchema).`, updateShape),
    );
  }
  if (mounted.has("delete")) {
    symbols.push(ep("DELETE", `${path}/:id`, `[Hono] Delete a ${name} by id.`));
  }

  return symbols;
}

// ---------------------------------------------------------------------------
// template.output nodes.
// ---------------------------------------------------------------------------

function templateOutputs(root: MetaRoot): MetaData[] {
  // ADR-0039: resolving — root has no super (children()==ownChildren()).
  return root
    .children()
    .filter((c) => c.type === TYPE_TEMPLATE && c.subType === TEMPLATE_SUBTYPE_OUTPUT);
}

function buildTemplateUnit(tmpl: MetaData, root: MetaRoot, _layout: OutputLayout): ApiUnitDoc {
  const name = tmpl.name;
  // The emitters name every template-derived symbol through templateSymbolBase(); the
  // reference has to agree or it documents a symbol nothing exports. `name` stays the
  // authored name for prose, node ids and the FLAT file paths below, which are raw.
  const symbolBase = templateSymbolBase(name);
  const symbols: ApiSymbol[] = [];
  // The render-helper generator emits a FLAT `<Name>.render.ts` (no package
  // folding), so importPath ignores layout.
  const renderMod = templateModulePath(`${name}.render`);

  // ADR-0039: resolving — a template may inherit @payloadRef/@kind via extends.
  const payloadRef = tmpl.attr(TEMPLATE_ATTR_PAYLOAD_REF);
  const payload = typeof payloadRef === "string" ? payloadRef : undefined;
  const payloadType = payload !== undefined ? valueObjectTypeName(tmpl, payload) : undefined;
  const kind = ((tmpl.attr(TEMPLATE_ATTR_KIND) as string | undefined) ?? TEMPLATE_KIND_DEFAULT).toLowerCase();

  // ADR-0052: a template.output documents its RENDER and nothing else. The
  // extractor symbols used to be built here, gated on @format ∈ {json,xml} and
  // typed on @payloadRef — so the reference documented functions this subtype no
  // longer emits, named the REQUEST shape as the parse result, and said nothing
  // about the prompts that actually do emit them. They now live in
  // buildPromptUnit, keyed on @responseRef.

  // --- render: render<Name>; document → string, email → EmailDocument
  //     (matches render-helper.ts's @kind branch). Render is emitted for any
  //     @format (the helper wraps render() regardless), so it is NOT format-gated. ---
  if (payload) {
    const render = `render${symbolBase}`;
    const isEmail = kind === TEMPLATE_KIND_EMAIL;
    const returns = isEmail ? "EmailDocument" : "string";
    const renderSym: ApiSymbol = {
      name: render,
      kind: "render",
      importPath: renderMod,
      signature: `${render}(payload: ${payloadType}, provider: Provider): ${returns}`,
      params: [`payload: ${payloadType}`, `provider: Provider`],
      returns,
      usage: isEmail
        ? `Render the ${name} email (subject + bodies) from a typed ${payloadType} payload.`
        : `Render the ${name} document from a typed ${payloadType} payload.`,
    };
    // The payload shape used to reach this unit only via the extractor symbol.
    // ADR-0052 moved that away, which left the render example with no field shape
    // to build from — it degraded to `render<Name>({}, provider)`. Attach it here,
    // where it always belonged: this is the payload the render handle takes.
    const renderShape = payloadFieldShapes(tmpl, TEMPLATE_ATTR_PAYLOAD_REF);
    if (renderShape !== undefined) renderSym.fields = renderShape;
    symbols.push(renderSym);
  }

  const unit: ApiUnitDoc = {
    node: name,
    package: effectivePackage(tmpl),
    nodeKind: "template",
    symbols,
  };
  const example = templateExample(symbolBase, symbols);
  if (example !== undefined) unit.example = example;
  return unit;
}

// ---------------------------------------------------------------------------
// template.prompt nodes — the prompt-render handle.
// ---------------------------------------------------------------------------

/** TOP-LEVEL template.prompt nodes — matching the promptRender generator's
 *  top-level collection (root children filtered to TYPE_TEMPLATE +
 *  TEMPLATE_SUBTYPE_PROMPT). A prompt nested INSIDE an entity is not collected by
 *  the generator, so the builder must not document it either (no over-doc). */
function templatePrompts(root: MetaRoot): MetaData[] {
  // ADR-0039: resolving — root has no super (children()==ownChildren()).
  return root
    .children()
    .filter((c) => c.type === TYPE_TEMPLATE && c.subType === TEMPLATE_SUBTYPE_PROMPT);
}

/**
 * The TS type name a template's payload is documented under — the bound value object's own
 * name (ADR-0056: it IS the type, ADR-0059 R7), falling back to the ref's short name when the
 * ref does not resolve.
 */
function valueObjectTypeName(tmpl: MetaData, ref: string): string {
  const vo = refTarget(tmpl, TEMPLATE_ATTR_PAYLOAD_REF);
  return vo !== undefined ? vo.name : stripPackage(ref);
}

/**
 * The render handle promptRender() emits per template.prompt —
 *   `export function render<Name>(payload: <Vo>, provider: Provider): string`
 * — aggregated into a SINGLE file (default outFile "prompts.ts"), so the import module is the
 * bare `prompts` (no package folding; the generator writes the outFile verbatim). `<Vo>` is the
 * @payloadRef value object's OWN interface (ADR-0056), and its field shape is documented so an
 * agent sees what to pass.
 */
function buildPromptUnit(tmpl: MetaData, root: MetaRoot): ApiUnitDoc {
  const name = tmpl.name;
  const symbolBase = templateSymbolBase(name);
  const symbols: ApiSymbol[] = [];
  // promptRender writes the aggregated handles to `outFile` (default "prompts.ts").
  const promptsMod = templateModulePath("prompts");

  // ADR-0039: resolving — a template may inherit @payloadRef via extends.
  const payloadRef = tmpl.attr(TEMPLATE_ATTR_PAYLOAD_REF);
  const payload = typeof payloadRef === "string" ? payloadRef : undefined;

  if (payload) {
    const render = `render${symbolBase}`;
    const payloadType = valueObjectTypeName(tmpl, payload);
    const sym: ApiSymbol = {
      name: render,
      kind: "prompt",
      importPath: promptsMod,
      signature: `${render}(payload: ${payloadType}, provider: Provider): string`,
      params: [`payload: ${payloadType}`, `provider: Provider`],
      returns: "string",
      usage: `Render the ${name} prompt text from a typed ${payloadType} payload (ready to send to an LLM).`,
    };
    const payloadShape = payloadFieldShapes(tmpl, TEMPLATE_ATTR_PAYLOAD_REF);
    if (payloadShape !== undefined) sym.fields = payloadShape;
    symbols.push(sym);
  }

  // --- ADR-0052 inbound half: a prompt declaring @responseRef also owns the
  //     parser-on-receipt and the tolerant extract. Gated on @responseRef
  //     PRESENCE, matching extractor-file.ts / output-parser-file.ts — never on
  //     a format value, and never on @payloadRef, which types the REQUEST. ---
  const shape = responseShape(root, tmpl);
  if (shape) {
    const { vo, format } = shape;
    // The extractor generator emits a FLAT `<Name>.extractor.ts`.
    const extractorMod = templateModulePath(`${name}.extractor`);
    const extract = `extract${symbolBase}`;
    const extractLenient = `extractLenient${symbolBase}`;
    // The strict return IS the @responseRef value-object's own interface (ADR-0056) —
    // document its field shape so an agent sees what `extract<Name>` yields, not just a
    // type name. `vo` is the resolved node; `responseRef` is the authored ref.
    const responseType = vo.name;
    const responseFieldShape = payloadFieldShapes(tmpl, TEMPLATE_ATTR_RESPONSE_REF);
    const extractSym: ApiSymbol = {
      name: extract,
      kind: "extractor",
      importPath: extractorMod,
      signature: `${extract}(root: MetaRoot, text: string): ${responseType}`,
      params: [`root: MetaRoot`, `text: string`],
      returns: responseType,
      throws: `Error when a @required field is lost (the strict opt-in gate).`,
      usage: `Parse the model's ${format} reply to ${name} into a strict, fully-typed ${responseType} graph.`,
    };
    if (responseFieldShape !== undefined) extractSym.fields = responseFieldShape;
    symbols.push(extractSym, {
      name: extractLenient,
      kind: "extractor",
      importPath: extractorMod,
      signature: `${extractLenient}(root: MetaRoot, text: string): ExtractionResult<${responseType}Extracted>`,
      params: [`root: MetaRoot`, `text: string`],
      returns: `ExtractionResult<${responseType}Extracted>`,
      usage: `Never-throwing extract of the ${name} reply; inspect report for lost/defaulted fields.`,
    });
  }

  const unit: ApiUnitDoc = {
    node: name,
    package: effectivePackage(tmpl),
    nodeKind: "template",
    symbols,
  };
  // ADR-0052: the extractor symbols moved here, so their worked example must move
  // with them. Without this the page documents `extract<Name>(root, …)` but the
  // setup preamble never introduces `root`, because the preamble derives its
  // handles from the rendered EXAMPLE text.
  const example = templateExample(symbolBase, symbols);
  if (example !== undefined) unit.example = example;
  return unit;
}

// ---------------------------------------------------------------------------
// Worked examples — composed from the symbols already documented above (their
// real names + importPaths) and the field SHAPES (T2) attached to the payload
// symbols, with VALUES derived from each field's TS type. Nothing is invented:
// a symbol that isn't in `symbols` is never called, and an import never names a
// module a documented symbol doesn't already point at.
// ---------------------------------------------------------------------------

/** A sample literal for a documented field, derived from its TS type STRING
 *  (T2's `FieldShape.type`) — never from the entity. Enum unions yield a real
 *  member; arrays an empty list; scalars a type-appropriate placeholder. */
function sampleValueForType(type: string): string {
  const t = type.trim();
  // Enum / string-literal union (`"active" | "archived"`): use the first member
  // verbatim so the example is a REAL accepted value.
  const firstLiteral = t.match(/^"([^"]*)"/);
  if (firstLiteral) return `"${firstLiteral[1]}"`;
  if (t.endsWith("[]")) return "[]";
  if (t === "number") return "1";
  if (t === "bigint") return "1n";
  if (t === "boolean") return "true";
  if (t === "Date") return "new Date()";
  if (t === "string") return `"…"`;
  // Unknown / object / nested type: a typed-object placeholder keeps the call
  // shape intact without inventing a fake member set.
  return "{}";
}

/** Build a `{ field: value; … }` object literal from a payload field shape,
 *  using only the REQUIRED fields plus the first optional (so an agent sees a
 *  minimal-but-real body) — values derived from each field's TS type. */
function objectLiteralFromFields(fields: FieldShape[] | undefined): string {
  if (fields === undefined || fields.length === 0) return "{}";
  const required = fields.filter((f) => !f.optional);
  // If nothing is strictly required, show the first field so the body isn't `{}`.
  const chosen = required.length > 0 ? required : fields.slice(0, 1);
  const parts = chosen.map((f) => `${f.name}: ${sampleValueForType(f.type)}`);
  return `{ ${parts.join(", ")} }`;
}

/** One `import { … } from "<mod>"` line per module, deduped, reusing each
 *  symbol's OWN importPath (so the example import can't drift from the docs). */
function importLines(picks: { name: string; importPath: string }[]): string[] {
  const order: string[] = [];
  const byMod = new Map<string, string[]>();
  for (const p of picks) {
    let names = byMod.get(p.importPath);
    if (names === undefined) {
      names = [];
      byMod.set(p.importPath, names);
      order.push(p.importPath);
    }
    if (!names.includes(p.name)) names.push(p.name);
  }
  return order.map((mod) => `import { ${byMod.get(mod)!.join(", ")} } from "${mod}";`);
}

/** A worked create→find→update→delete flow over an entity's documented CRUD
 *  helpers. Only emitted when the entity actually carries those data-access
 *  symbols (a value object / TPH subtype has only a model → no example).
 *
 *  `pkName` is the entity's REAL primary-key field (from getPkInfo) — the
 *  find/update/delete calls read it back as `created.<pkName>`, so the example
 *  stays accurate-by-construction for an entity whose PK is not named `id`. */
function entityExample(name: string, pkNames: readonly string[], symbols: ApiSymbol[]): UnitExample | undefined {
  const da = (fn: string) => symbols.find((s) => s.kind === "data-access" && s.name === fn);
  const create = da(createFnName(name));
  const find = da(findByIdFnName(name));
  const update = da(updateFnName(name));
  const del = da(deleteByIdFnName(name));
  // Need at least create+find to have a meaningful worked flow.
  if (create === undefined || find === undefined) return undefined;

  const createBody = objectLiteralFromFields(create.fields);
  // The handle returned by create<Name> exposes the row's real PK accessor(s).
  const createdPk = pkNames.map((p) => `created.${p}`).join(", ");
  const picks: { name: string; importPath: string }[] = [
    { name: create.name, importPath: create.importPath },
    { name: find.name, importPath: find.importPath },
  ];
  const body: string[] = [
    `const created = await ${create.name}(db, ${createBody});`,
    `const found = await ${find.name}(db, ${createdPk});`,
  ];
  if (update !== undefined) {
    picks.push({ name: update.name, importPath: update.importPath });
    body.push(`const updated = await ${update.name}(db, ${createdPk}, ${objectLiteralFromFields(update.fields)});`);
  }
  if (del !== undefined) {
    picks.push({ name: del.name, importPath: del.importPath });
    body.push(`const removed = await ${del.name}(db, ${createdPk});`);
  }
  return { imports: importLines(picks), body };
}

/** A worked extract / render example for a template unit, over whichever of the
 *  two surfaces the template actually exposes (extract is json/xml-gated). */
function templateExample(symbolBase: string, symbols: ApiSymbol[]): UnitExample | undefined {
  const extract = symbols.find((s) => s.kind === "extractor" && s.name === `extract${symbolBase}`);
  const renderSym = symbols.find((s) => s.kind === "render" && s.name === `render${symbolBase}`);
  if (extract === undefined && renderSym === undefined) return undefined;

  const picks: { name: string; importPath: string }[] = [];
  const body: string[] = [];
  if (extract !== undefined) {
    picks.push({ name: extract.name, importPath: extract.importPath });
    body.push(`const extracted = ${extract.name}(root, llmText);`);
  }
  if (renderSym !== undefined) {
    picks.push({ name: renderSym.name, importPath: renderSym.importPath });
    // Render's payload object literal comes from the @payloadRef VO shape the
    // render symbol consumes. Prefer the render symbol's OWN fields — it borrowed
    // the extractor's before ADR-0052, which silently degraded the example to
    // `render<Name>({}, provider)` the moment the extractor moved to the prompt.
    const payloadFields = renderSym.fields ?? extract?.fields;
    const payloadLit = objectLiteralFromFields(payloadFields);
    body.push(`const output = ${renderSym.name}(${payloadLit}, provider);`);
  }
  return { imports: importLines(picks), body };
}

/**
 * The API model for a RUN: {@link buildApiModel} with its context read off the run rather
 * than restated by the caller.
 *
 * Which facts of a run the documented API depends on is this package's knowledge: the page
 * layout, whether a Hono routes generator is wired (the runner aggregates each generator's
 * `provides.routes` (framework "hono") declaration into `ctx.config.includeHonoRoutes`, so the Hono surface is
 * documented exactly when it is emitted), the verbs each routes generator mounts
 * (`ctx.config.routesExpose`, from `routesFile({ expose })`), the project's `apiPrefix`
 * (every route is mounted inside it, so without it a page documents `/authors` for routes
 * served at `/api/authors`), and the run's primary-key map. The `api-docs` generator and its reference template both
 * call this, so when the model learns to read another fact of the run, an owned copy reads
 * it too on its next package upgrade instead of quietly documenting less than the packaged
 * generator does.
 */
export function buildApiModelForRun(ctx: GenContext): ApiModel {
  return buildApiModel(ctx.loadedRoot, {
    loadedRoot: ctx.loadedRoot,
    outputLayout: ctx.config.outputLayout ?? DEFAULT_OUTPUT_LAYOUT,
    includeHonoRoutes: ctx.config.includeHonoRoutes ?? false,
    ...(ctx.config.includeEntityModule !== undefined && { includeEntityModule: ctx.config.includeEntityModule }),
    ...(ctx.config.includeQueries !== undefined && { includeQueries: ctx.config.includeQueries }),
    ...(ctx.config.includeRestRoutes !== undefined && { includeRestRoutes: ctx.config.includeRestRoutes }),
    // The verbs the routes generators actually mount (`expose`), so a page never lists a
    // route the project does not serve.
    ...(ctx.config.routesExpose !== undefined && { expose: ctx.config.routesExpose }),
    ...(ctx.entityModuleCovers !== undefined && { entityModuleCovers: ctx.entityModuleCovers }),
    apiPrefix: ctx.renderContext?.apiPrefix ?? "",
    ...(ctx.renderContext?.entityCreateBody !== undefined && { entityCreateBody: ctx.renderContext.entityCreateBody }),
    ...(ctx.renderContext?.pkMap !== undefined && { pkMap: ctx.renderContext.pkMap }),
  });
}
