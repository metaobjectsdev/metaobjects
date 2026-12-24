import type { MetaObject } from "@metaobjectsdev/metadata";
import { providesOf, type Generator, type GeneratorRoutes } from "./generator.js";
import { CRUD_VERBS, resolveExpose, type CrudVerb, type ExposeOption, type RoutesExpose } from "./routes-expose.js";

/**
 * Does this run emit a client UI tier (a generator declaring `provides.uiTier`)?
 *
 * `agent/ui.md` gates on the answer: its own predicate was metadata-only (`servesReadApi`),
 * which says a UI *could* be generated for an object and never that this run generates one —
 * so a project with `generators: []` was handed a confident page naming endpoints nothing serves.
 */
export function runEmitsUiTier(generators: readonly Generator[]): boolean {
  return generators.some((g) => providesOf(g).uiTier === true);
}

/**
 * Does this run emit the OPT-IN Hono routes surface?
 *
 * Lives beside `runEmitsUiTier` for one reason: both are "aggregate a marker across the
 * suite", and both were once re-derived from the RAW config, where a generator wired by
 * stable name (`generators: ["routes-hono"]`, legal under ADR-0021 #1) is a string carrying
 * no marker at all. So `api-docs` omitted the Hono surface for a project that had wired it.
 * One helper, called after the strings are resolved, is what keeps the answer single.
 */
export function runEmitsHonoRoutes(generators: readonly Generator[]): boolean {
  return generators.some((g) => providesOf(g).routes?.framework === "hono");
}

/**
 * Does this run write the query modules (`provides.queries`)? The api reference documents the
 * query helpers only when it does: it used to describe the stock queries whatever the generator
 * list held, so a project that wired none, or its own, got pages naming functions nothing exports.
 */
export function runEmitsQueries(generators: readonly Generator[]): boolean {
  return generators.some((g) => providesOf(g).queries === true);
}

/** Does this run write the entity modules (`<Entity>.ts`: the model, its Zod schemas and its
 *  `relations()`)? Same reasoning as {@link runEmitsQueries}. */
export function runEmitsEntityModule(generators: readonly Generator[]): boolean {
  return generators.some((g) => providesOf(g).entityModule === true);
}

/** Does this run mount the Fastify REST routes? Same reasoning as {@link runEmitsQueries}. */
export function runEmitsRestRoutes(generators: readonly Generator[]): boolean {
  return generators.some((g) => providesOf(g).routes?.framework === "fastify");
}

/**
 * The `expose` option of each routes surface the run mounts, for the api reference to apply (a docs
 * page that lists DELETE for a route the adopter does not mount is a lie).
 *
 * Per surface, because the Fastify and Hono routes files are separate generators with their
 * own option: several generators on one surface union their verbs, and a generator with no
 * `expose` mounts all five. A generator's own `filter` removes the entities it rejects, so an
 * entity no generator on the surface accepts is documented with no routes. `entityModuleCovers`
 * (the run's entity-module generators) narrows every surface the same way: a routes file imports
 * the entity module, so the run skips an object whose module it does not write. Undefined when no
 * generator on any surface carries an `expose` or a `filter` and no `entityModuleCovers` is given.
 */
export function runRoutesExpose(
  generators: readonly Generator[],
  entityModuleCovers?: (entity: MetaObject) => boolean,
): RoutesExpose | undefined {
  const routes = generators.map((g) => providesOf(g).routes).filter((r): r is GeneratorRoutes => r !== undefined);
  const rest = surfaceExpose(routes.filter((r) => r.framework === "fastify"), entityModuleCovers);
  const restHono = surfaceExpose(routes.filter((r) => r.framework === "hono"), entityModuleCovers);
  if (rest === undefined && restHono === undefined) return undefined;
  return {
    ...(rest?.expose !== undefined && { rest: rest.expose }),
    ...(rest !== undefined && { restMounted: rest.mounted }),
    ...(restHono?.expose !== undefined && { restHono: restHono.expose }),
    ...(restHono !== undefined && { restHonoMounted: restHono.mounted }),
  };
}

/**
 * The CRUD verbs the run's routes generators expose for an entity, over every surface together:
 * what a generated client hook may call. `undefined` for an entity means "not narrowed": a
 * generator that accepts it sets no `expose`, a service-routes generator serves it, or no
 * generator here accepts it (its routes, if any, are the project's own). The whole answer is
 * undefined when no routes generator sets `expose`.
 */
export function runExposedVerbs(
  generators: readonly Generator[],
): ((entity: MetaObject) => readonly CrudVerb[] | undefined) | undefined {
  const routes = generators.map((g) => providesOf(g).routes).filter((r): r is GeneratorRoutes => r !== undefined);
  if (routes.every((r) => r.expose === undefined)) return undefined;
  const services = generators.filter(isServiceRoutes);
  return (entity) => {
    if (services.some((g) => g.filter === undefined || g.filter(entity))) return undefined;
    const accepting = routes.filter((r) => r.filter === undefined || r.filter(entity));
    if (accepting.length === 0) return undefined;
    const union = new Set<CrudVerb>();
    for (const r of accepting) {
      for (const v of resolveExpose(entity, r.expose) ?? CRUD_VERBS) union.add(v);
    }
    return CRUD_VERBS.filter((v) => union.has(v));
  };
}

/** Is this one of the service-layer routes generators? They mount every write a service has. */
export function isServiceRoutes(g: Generator): boolean {
  return g.name === "service-routes" || g.name === "service-routes-hono";
}

function surfaceExpose(
  mounts: readonly GeneratorRoutes[],
  covers: ((entity: MetaObject) => boolean) | undefined,
): { expose?: ExposeOption; mounted: (entity: MetaObject) => boolean } | undefined {
  if (mounts.length === 0) return undefined;
  const unnarrowed = mounts.some((m) => m.expose === undefined && m.filter === undefined);
  if (unnarrowed) return covers === undefined ? undefined : { mounted: covers };
  const accepts = (m: (typeof mounts)[number], entity: MetaObject): boolean =>
    (covers?.(entity) ?? true) && (m.filter === undefined || m.filter(entity));
  return {
    mounted: (entity) => mounts.some((m) => accepts(m, entity)),
    expose: (entity) => {
      const union = new Set<CrudVerb>();
      for (const m of mounts) {
        if (!accepts(m, entity)) continue;
        for (const v of resolveExpose(entity, m.expose) ?? CRUD_VERBS) union.add(v);
      }
      return CRUD_VERBS.filter((v) => union.has(v));
    },
  };
}
