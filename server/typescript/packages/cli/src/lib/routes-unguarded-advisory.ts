// Generated routes mounted without `api.guard` (ADR-0066 Amendment 1 §1).
//
// When a project wires a routes or service-routes generator and `.metaobjects/config.json` does
// not declare `api.guard`, derived CRUD routes stay open on upgrade. This advisory flags that
// absence (`WARN_ROUTES_UNGUARDED`) without failing the build. Setting `"api": { "guard": "required" }`
// turns on per-verb permission points; setting `"api": { "guard": "open" }` records an explicit
// choice and silences this advisory.

import type { ApiGuardMode } from "@metaobjectsdev/metadata";

/** Advisory code emitted when routes or service-routes are wired and `api.guard` is absent. */
export const WARN_ROUTES_UNGUARDED = "WARN_ROUTES_UNGUARDED";

/**
 * Stable registry names and implementation names of every TypeScript routes or service-routes
 * generator (`routesFile()` reports `"routes-file"` and `routesFileHono()` reports
 * `"routes-file-hono"`, both packaged and ejected).
 */
export const ROUTE_GENERATOR_NAMES: ReadonlySet<string> = new Set([
  "routes",
  "routes-file",
  "routes-hono",
  "routes-file-hono",
  "service-routes",
  "service-routes-hono",
]);

export interface UnguardedRoutesFinding {
  file: string;
  construct: string;
  message: string;
}

/**
 * Emit one `WARN_ROUTES_UNGUARDED` finding when at least one routes or service-routes generator
 * is active and `api.guard` is absent from `.metaobjects/config.json`. Explicit `"required"` or
 * `"open"` returns `[]`.
 */
export function scanForUnguardedRoutes(
  apiGuard: ApiGuardMode | undefined,
  activeGeneratorNames: readonly string[],
  configFile = ".metaobjects/config.json",
): UnguardedRoutesFinding[] {
  if (apiGuard !== undefined) return [];
  const wired = [...new Set(activeGeneratorNames.filter((n) => ROUTE_GENERATOR_NAMES.has(n)))].sort();
  if (wired.length === 0) return [];
  return [
    {
      file: configFile,
      construct: "api.guard",
      message:
        `${WARN_ROUTES_UNGUARDED}: ${wired.join(", ")} is wired and "api.guard" is absent from ${configFile}, ` +
        `so derived CRUD routes mount unguarded. Set "api": { "guard": "required" } to require a policy ` +
        `and actor resolver on every verb, or "api": { "guard": "open" } to keep them open intentionally.`,
    },
  ];
}
