// REFERENCE TEMPLATE — copy this into your repo (e.g. codegen/generators/routes-hono.ts) and own it.
// Then import it LOCALLY in metaobjects.config.ts:
//   import { routesFileHono } from "./codegen/generators/routes-hono.js";
//
// RUNTIME: this file executes under whatever runs `meta gen`, and the published CLI's
// shebang is `#!/usr/bin/env node` — so it runs under NODE even in a Bun project. Do not
// reach for `Bun.*` globals here; they are undefined and take the whole run down with
// `Bun is not defined`.
// targets:       Hono + Drizzle. The emitted file calls `mountCrudRoutes` /
//                `mountReadOnlyCrudRoutes` and takes its persistence client as INJECTED DEPS
//                (`register<Entity>Routes(app, { db })`) rather than a module-singleton
//                import — which is what makes it portable to any host that can hand Hono a
//                request. If your framework is not Hono, its copied
//                ../templates/routes-file-hono.ts is the file to retarget: swap the mount
//                helper and the exported signature; the metadata walk is framework-neutral
//                and stays as-is.
// use-when:      you want generated Hono CRUD routes per entity.
// emits:         <target>/<Entity>.routes.hono.ts — full CRUD for write-through entities,
//                read-only (GET list + GET :id) for projections, GET list alone for a keyless
//                projection or a served report. Skipped for any sourceless
//                object and for TPH subtypes.
// owns:          ALL of it. The route COMPOSITION is `writeRoutesFileHono` in
//                ../templates/routes-file-hono.ts, which `meta eject routes-hono` copied beside
//                this file — edit it there. And the emitted file does not import its mount helpers from
//                `@metaobjectsdev/runtime-ts`: `meta eject routes-hono` also copied their
//                SOURCE (the Hono adapter, filter parser, error envelopes, pagination) into
//                `codegen/runtime/`, and the emitted imports point there. Fix an adapter
//                defect in that copy; nothing waits on a release. `runtimeImport` moves the
//                copy (relative to the output root, like `dbImport`, or a path alias);
//                `runtimeImport: "@metaobjectsdev/runtime-ts"` goes back to the package.
//                `meta eject --list` reports whether each copied file still matches the
//                package it came from.
// customize:     this generator is YOURS — edit it freely. Decide per generator what you
//                consume: wire only the generators whose output you actually import, and
//                narrow this one with its `filter`. There is no `@emit*` metadata
//                attribute — those were never registered vocabulary, so `meta verify`
//                rejects them (ERR_UNKNOWN_ATTR).
// composes-with: entity.ts (imports the table/schemas/allowlists), queries.ts.

import type { MetaObject } from "@metaobjectsdev/metadata";
import {
  perEntity,
  type Generator,
  type GeneratorFactory,
  type RenderContext,
  resolveExpose,
  type ExposeOption,
  servesReadApi,
  DEFAULT_OUTPUT_LAYOUT,
  entityOutputPath,
  effectivePackage,
  ownedRuntimeImport,
  isTphSubtype,
  claimRouteSegment,
} from "@metaobjectsdev/codegen-ts/engine";
import { renderRoutesFileHono } from "../templates/routes-file-hono.js";
import { renderRoutesIndex, routesIndexFileName } from "../templates/routes-index.js";

export interface RoutesFileHonoOpts {
  filter?: (entity: MetaObject) => boolean;
  /**
   * Which CRUD verbs the emitted file mounts (#348). Verbs, or a per-entity function;
   * absent means all five and emits byte-identical output.
   *
   *   routesFileHono({ expose: (e) => e.name === "AuditEntry" ? ["list", "get"] : undefined })
   *
   * A `filter` cannot express this — it decides whether the file emits AT ALL, so it can
   * only remove the whole surface, not restrict it to a subset of verbs.
   */
  expose?: ExposeOption;
  /**
   * Also emit `routes.index.hono.ts` at the target root: one `registerAllRoutes(...)` that registers every
   * entity this generator emitted a routes file for, so adding an entity needs no edit to
   * your host file. Off by default, so a project that does not ask gets no new file.
   */
  registerAll?: boolean;
  /**
   * The row cap of a report list route (default 10000, the same in every port). With no
   * `limit` a report answers every row up to the cap and is refused above it with
   * `400 { "error": "report_too_large", "maxRows": N }`; an explicit `limit` above it is
   * refused the same way. Absent emits no key, so the output stays byte-identical.
   */
  reportMaxRows?: number;
  /**
   * Where the emitted routes import their mount helpers from. Absent: the adapter copy
   * `meta eject routes-hono` placed in `codegen/runtime/`, by a path computed from the
   * target's output directory. A relative value is relative to the output root (like
   * `dbImport`); `"@metaobjectsdev/runtime-ts"` imports the package instead.
   */
  runtimeImport?: string;
  target?: string;
}

export const routesFileHono = function routesFileHono(opts?: RoutesFileHonoOpts): Generator {
  const userFilter = opts?.filter ?? (() => true);
  // Eligibility, minus the TPH question — stated ONCE so the emit set and the warn set
  // below cannot drift apart. They differ only by `!isTphSubtype` vs `isTphSubtype`, and
  // written out twice a later edit to one silently makes an entity either stop emitting
  // without being named as held back, or get warned about while still emitting.
  // (Same shape as tanstack's grid generator, which factors it the same way.)
  const passesOtherGates = (e: MetaObject): boolean =>
    servesReadApi(e) && userFilter(e);
  const generator: Generator = {
    name: "routes-file-hono",
    // Read by the api reference (`apiDocsFile()`): it lists the verbs this file mounts.
    provides: {
      routes: {
        framework: "hono",
        ...(opts?.expose !== undefined && { expose: opts.expose }),
        ...(opts?.filter !== undefined && { filter: opts.filter }),
      },
    },
    // TPH subtypes are EXCLUDED, matching the Fastify generator. A TPH subtype shares
    // its base's table, so mounting vanilla CRUD for it produced routes with no
    // discriminator scoping at all: the list returned EVERY subtype's rows, and
    // get/patch/delete by id happily operated on rows belonging to a different
    // subtype. Silently wrong data, which is worse than no route. Fastify dispatches
    // these to a discriminator-aware renderer; the Hono runtime has no discriminator
    // support yet, so this fails CLOSED and the run says so (see the warning below)
    // rather than shipping an artifact that returns the wrong rows.
    filter: (e: MetaObject) => passesOtherGates(e) && !isTphSubtype(e),
    generate: async (ctx) => {
      // One note per run naming every TPH subtype held back, so the gap is visible at
      // `meta gen` time rather than discovered as missing endpoints in production.
      const skipped = ctx.entities.filter((e) => (ctx.selected?.(e) ?? true) && passesOtherGates(e) && isTphSubtype(e));
      if (skipped.length > 0) {
        const why =
          "the Hono adapter has no discriminator scoping yet, so per-subtype CRUD would " +
          "return and mutate OTHER subtypes' rows. Use routesFile() (Fastify), which " +
          "dispatches TPH correctly, or hand-write the scoped routes.";
        const names = skipped.map((e) => e.name).join(", ");
        ctx.warn(`no Hono routes emitted for the TPH subtype(s) ${names} — ${why}`);
      }
      const files = await emit(ctx);
      if (!opts?.registerAll) return files;
      const matched = ctx.entities.filter(ctx.matches);
      if (matched.length === 0 || !ctx.renderContext) return files;
      const renderContext: RenderContext = {
        ...ctx.renderContext,
        httpRuntimeImport: opts?.runtimeImport
          ?? ownedRuntimeImport(ctx.projectRoot ?? ".", ctx.renderContext.selfTarget.outDir),
      };
      return [...files, {
        path: routesIndexFileName("hono"),
        content: renderRoutesIndex(matched, renderContext, "hono"),
      }];
    },
  };
  const emit = perEntity(async (entity, ctx) => {
    if (!ctx.renderContext) {
      throw new Error("routes-file-hono: renderContext is required (provided by runGen)");
    }
    claimRouteSegment(ctx, entity);
    const renderContext: RenderContext = {
      ...ctx.renderContext,
      httpRuntimeImport: opts?.runtimeImport
        ?? ownedRuntimeImport(ctx.projectRoot ?? ".", ctx.renderContext.selfTarget.outDir),
    };
    return {
      path: entityOutputPath(
        ctx.config.outputLayout ?? DEFAULT_OUTPUT_LAYOUT,
        effectivePackage(entity),
        `${entity.name}.routes.hono.ts`,
      ),
      content: renderRoutesFileHono(entity, renderContext, resolveExpose(entity, opts?.expose), opts?.reportMaxRows),
    };
  });
  if (opts?.target) {
    generator.target = opts.target;
  }
  return generator;
} as GeneratorFactory<RoutesFileHonoOpts>;
