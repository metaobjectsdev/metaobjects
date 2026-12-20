// The aggregate route registration: ONE module that registers every generated entity's
// routes, so adding an entity to the model does not also mean editing the host file.
//
// Opt-in (`routesFile({ registerAll: true })` / `routesFileHono({ registerAll: true })`):
// a project that does not ask for it gets no new file, so `meta verify --codegen` does not
// start reporting a missing one after an upgrade.
//
// The handler names come from the same derivations the per-entity renderers use
// (`routesHandlerName` for Fastify, `register<Entity>Routes` for Hono), so a rename there
// breaks this file's imports at compile time instead of drifting silently.
import { API_GUARD_REQUIRED, apiGuardOf, type MetaObject } from "@metaobjectsdev/metadata";
import { GENERATED_HEADER, GENERATED_EDIT_NOTE } from "@metaobjectsdev/codegen-ts/engine";
import { effectivePackage } from "@metaobjectsdev/codegen-ts/engine";
import { barrelEntrySpecifier } from "@metaobjectsdev/codegen-ts/engine";
import { routesHandlerName } from "@metaobjectsdev/codegen-ts/engine";
import { httpRuntimeSpecifier } from "@metaobjectsdev/codegen-ts/engine";
import type { RenderContext } from "@metaobjectsdev/codegen-ts/engine";
import { TsWriter } from "@metaobjectsdev/codegen-ts/engine";

/** Which route flavor the index registers. */
export type RoutesIndexFlavor = "fastify" | "hono";

/** File name of the aggregate module, at the target root. */
export function routesIndexFileName(flavor: RoutesIndexFlavor): string {
  return flavor === "hono" ? "routes.index.hono.ts" : "routes.index.ts";
}

/**
 * Render the aggregate route module for `entities` — exactly the entities the routes
 * generator emitted a file for (the caller passes its own matched set). Entities are
 * registered in name order so the output is stable whatever order the model loads in.
 */
export function renderRoutesIndex(
  entities: readonly MetaObject[],
  ctx: RenderContext,
  flavor: RoutesIndexFlavor,
): string {
  const w = new TsWriter();
  writeRoutesIndex(w, entities, ctx, flavor);
  return w.toString();
}

/** Write {@link renderRoutesIndex}'s module, header included, into `w`. */
export function writeRoutesIndex(
  w: TsWriter,
  entities: readonly MetaObject[],
  ctx: RenderContext,
  flavor: RoutesIndexFlavor,
): void {
  const sorted = [...entities].sort((a, b) => a.name.localeCompare(b.name));
  const suffix = flavor === "hono" ? ".routes.hono" : ".routes";
  const handler = (e: MetaObject): string => {
    const spec = barrelEntrySpecifier(ctx.outputLayout, effectivePackage(e), `${e.name}${suffix}`, ctx.extStyle);
    return w.use(flavor === "hono" ? `register${e.name}Routes` : routesHandlerName(e.name), spec);
  };
  w.header(`// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`);
  const guarded = ctx.loadedRoot !== undefined && apiGuardOf(ctx.loadedRoot) === API_GUARD_REQUIRED;
  if (flavor === "hono") {
    const hono = w.useType("Hono", "hono");
    const handlers = sorted.map(handler);
    if (guarded) {
      const runtimeSpec = httpRuntimeSpecifier("hono", ctx, undefined);
      const routePolicy = w.useType("RoutePolicy", runtimeSpec);
      const contextType = w.useType("Context", "hono");
      w.doc("Required dependencies and guard options for all generated Hono routes (`api.guard: required`).");
      w.block("export interface AllHonoRoutesDeps<A = unknown> {", () => {
        w.line("readonly db: unknown;");
        w.line(`readonly policy: ${routePolicy}<string, A>;`);
        w.line(`readonly getActor: (c: ${contextType}) => A | undefined | Promise<A | undefined>;`);
      });
      w.blank();
      w.doc(
        "Register every generated entity's routes on `app`.",
        "",
        "Auth: guarded (`api.guard: required`). Every mounted verb asks `deps.policy` for",
        "`<package>.<Entity>.<verb>` with the actor from `deps.getActor`.",
      );
      w.block(`export function registerAllRoutes<A = unknown>(app: ${hono}<any, any, any>, deps: AllHonoRoutesDeps<A>): void {`, () => {
        for (const h of handlers) w.line(`${h}(app, deps);`);
      });
    } else {
      w.doc(
        "Register every generated entity's routes on `app`.",
        "",
        "Auth: every endpoint registered here is unauthenticated. Guard them with middleware",
        "on the mount paths before calling this. An entity that needs a row-ownership rule",
        "should not be registered: filter it out of the routes and service generators and",
        "declare an `operation.query` with `@permission` and an `object.value` `@outputRef`.",
      );
      w.block(`export function registerAllRoutes(app: ${hono}<any, any, any>, deps: { db: unknown }): void {`, () => {
        for (const h of handlers) w.line(`${h}(app, deps);`);
      });
    }
  } else {
    const fastify = w.useType("FastifyInstance", "fastify");
    const handlers = sorted.map(handler);
    if (guarded) {
      const runtimeSpec = httpRuntimeSpecifier("drizzle-fastify", ctx, undefined);
      const routePolicy = w.useType("RoutePolicy", runtimeSpec);
      const fastifyRequest = w.useType("FastifyRequest", "fastify");
      w.doc("Required guard options for all generated Fastify routes (`api.guard: required`).");
      w.block("export interface AllRoutesOptions<A = unknown> {", () => {
        w.line(`readonly policy: ${routePolicy}<string, A>;`);
        w.line(`readonly getActor: (request: ${fastifyRequest}) => A | undefined | Promise<A | undefined>;`);
      });
      w.blank();
      w.doc(
        "Register every generated entity's routes on `fastify`.",
        "",
        "Auth: guarded (`api.guard: required`). Every mounted verb asks `opts.policy` for",
        "`<package>.<Entity>.<verb>` with the actor from `opts.getActor`.",
      );
      w.block(`export async function registerAllRoutes<A = unknown>(fastify: ${fastify}, opts: AllRoutesOptions<A>): Promise<void> {`, () => {
        for (const h of handlers) w.line(`await ${h}(fastify, opts);`);
      });
    } else {
      w.doc(
        "Register every generated entity's routes on `fastify`.",
        "",
        "Auth: every endpoint registered here is unauthenticated. Register this inside a",
        "scope that carries your hook to guard all of them at once. An entity that needs a",
        "row-ownership rule should not be registered: filter it out of the routes and service",
        "generators and declare an `operation.query` with `@permission` and an `object.value`",
        "`@outputRef`.",
      );
      w.block(`export async function registerAllRoutes(fastify: ${fastify}): Promise<void> {`, () => {
        for (const h of handlers) w.line(`await ${h}(fastify);`);
      });
    }
  }
}
