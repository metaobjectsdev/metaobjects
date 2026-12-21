import type { MetaObject } from "@metaobjectsdev/metadata";
import type { EmittedFile, GenContext, Generator } from "../generator.js";
import {
  assertRequirementTestFramework,
  detectRequirementTestFramework,
  type RequirementTestFramework,
} from "../requirement-walk.js";
import type { ExposeOption } from "../routes-expose.js";
import {
  assertSecurityTestSurface,
  securityTestPlan,
  type SecurityTestSurface,
} from "../security-tests-walk.js";
import {
  DEFAULT_SECURITY_TESTS_PATH,
  defaultHarnessImport,
  renderSecurityTests,
} from "../templates/security-tests.js";

export interface SecurityTestsOpts {
  /** Generator name — surfaces in diagnostics and drift logs. */
  name?: string;
  /**
   * Module specifier for the adopter-owned harness file (`createApp`, `as`, `allow`, `sampleId`).
   * The generator never writes this file. Defaults to `"./security.harness.js"` (or
   * `"./security.harness"` under `extStyle: "none"`).
   */
  harnessImport?: string;
  /**
   * The test runner the generated suite imports from: `"bun"`, `"vitest"`, or `"jest"`.
   * Absent, read from the project's `package.json`: vitest, else jest, else bun.
   */
  framework?: RequirementTestFramework;
  /**
   * Which CRUD verbs are mounted. Absent: read from the run's routes generators
   * (`ctx.config.routesExpose`), else all five.
   */
  expose?: ExposeOption;
  /**
   * Which route surface to test: `"auto"` (default: matches the routes generator(s) in this run,
   * or `"all"` when standalone), `"all"`, `"routes"`, `"routes-hono"`, or `"service"`.
   */
  surface?: SecurityTestSurface | "auto";
  /** Narrow which objects are covered. */
  filter?: (entity: MetaObject) => boolean;
  /** Output path relative to the target `outDir`. Default `"security/security.test.ts"`. */
  path?: string;
  /** Named output target. */
  target?: string;
}

function resolveSurface(
  requested: SecurityTestSurface | "auto",
  ctx: GenContext,
): SecurityTestSurface {
  if (requested !== "auto") return requested;
  const hasService = ctx.config.includeServiceRoutes === true;
  const hasRest = ctx.config.includeRestRoutes === true;
  const hasHono = ctx.config.includeHonoRoutes === true;
  if (hasService && (hasRest || hasHono)) return "all";
  if (hasService) return "service";
  if (hasRest) return "routes";
  if (hasHono) return "routes-hono";
  return "all";
}

/**
 * Built-in twin of `src/reference/security-tests.ts`: emits an HTTP security test suite proving
 * every guarded route answers 401 with no actor, 403 without the permission, non-401/403 with
 * the exact permission, 400 `limit_too_large` above `maxLimit`, and no undeclared routes are served.
 */
export function securityTests(opts: SecurityTestsOpts = {}): Generator {
  const surfaceOpt = opts.surface ?? "auto";
  assertSecurityTestSurface(surfaceOpt);
  if (opts.framework !== undefined) assertRequirementTestFramework(opts.framework);

  const generator: Generator = {
    name: opts.name ?? "security-tests",
    generate: (ctx: GenContext): EmittedFile[] => {
      const surface = resolveSurface(surfaceOpt, ctx);
      const declared = ctx.config.routesExpose;
      const expose = opts.expose ?? (surface === "routes-hono" ? declared?.restHono : declared?.rest ?? declared?.restHono);
      const mounted = surface === "routes-hono" ? declared?.restHonoMounted : declared?.restMounted ?? declared?.restHonoMounted;
      const plan = securityTestPlan(ctx.loadedRoot, {
        apiPrefix: ctx.renderContext?.apiPrefix ?? "",
        surface,
        ...(ctx.renderContext?.relationMap !== undefined && { relationMap: ctx.renderContext.relationMap }),
        ...(expose !== undefined && { expose }),
        ...(mounted !== undefined && { mounted }),
        filter: (obj) => (ctx.select?.(obj.resolutionKey()) ?? true) && ctx.matches(obj),
      });
      if (plan.routes.length === 0) return [];
      const framework = opts.framework ?? detectRequirementTestFramework(ctx.inputRoot ?? ctx.projectRoot);
      const harnessImport = opts.harnessImport ?? defaultHarnessImport(ctx.config.extStyle);
      return [{
        path: opts.path ?? DEFAULT_SECURITY_TESTS_PATH,
        content: renderSecurityTests(plan, { framework, harnessImport }),
      }];
    },
  };
  if (opts.filter !== undefined) generator.filter = opts.filter;
  if (opts.target !== undefined) generator.target = opts.target;
  return generator;
}
