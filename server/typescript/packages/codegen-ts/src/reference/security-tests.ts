// REFERENCE TEMPLATE — copy this into your repo (e.g. codegen/generators/security-tests.ts) and own it.
// Then import it LOCALLY in metaobjects.config.ts:
//   import { securityTests } from "./codegen/generators/security-tests.js";
//
// RUNTIME: this file executes under whatever runs `meta gen`, and the published CLI's
// shebang is `#!/usr/bin/env node` — so it runs under NODE even in a Bun project. Do not
// reach for `Bun.*` globals here; they are undefined and take the whole run down with
// `Bun is not defined`. Use `node:` builtins instead.
// targets:       the project's test runner (bun:test, vitest, or jest, read from package.json
//                or set with `framework`) and an adopter-owned harness file (`security.harness.ts`)
//                the generator never writes. The emitted test imports nothing from MetaObjects.
// use-when:      the project mounts generated REST routes under `api.guard: required` (or declares
//                guarded operations) and you want a generated HTTP test suite proving 401 without
//                an actor, 403 without the permission, non-401/403 with the exact permission,
//                400 `limit_too_large` above `maxLimit`, and no undeclared routes are served.
// emits:         <target>/security/security.test.ts (or `path`) — one runnable HTTP test file
//                calling the adopter's `harness` (`createApp`, `as`, `allow`, optional `sampleId`).
//                With `iam-policy` in the run, `security/policy.test.ts` too, which proves that
//                policy on the database the same harness file's `policyHarness` names.
// customize:     replace `renderSecurityTests` in `../templates/security-tests.js` to change the
//                test syntax or harness shape; keep `securityTestPlan` from the engine so the
//                route and case list stays aligned with every port.
// composes-with: routes.ts, routes-hono.ts, service-routes.ts, or service-routes-hono.ts. Auto-detects
//                the mounted surface when wired in the same run.

import { posix } from "node:path";
import {
  IAM_POLICY_TEST_FILE,
  assertRequirementTestFramework,
  assertSecurityTestSurface,
  detectRequirementTestFramework,
  iamPolicyModelOf,
  securityTestPlan,
  type EmittedFile,
  type ExposeOption,
  type GenContext,
  type Generator,
  type RequirementTestFramework,
  type SecurityTestSurface,
} from "@metaobjectsdev/codegen-ts/engine";
import {
  DEFAULT_SECURITY_TESTS_PATH,
  defaultHarnessImport,
  renderSecurityTests,
} from "../templates/security-tests.js";
import { renderIamPolicyTest } from "../templates/iam-policy.js";
import type { MetaObject } from "@metaobjectsdev/metadata";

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
        ...(ctx.libraries !== undefined && { libraries: ctx.libraries }),
        filter: (obj) => (ctx.select?.(obj.resolutionKey()) ?? true) && ctx.matches(obj),
      });
      const framework = opts.framework ?? detectRequirementTestFramework(ctx.inputRoot ?? ctx.projectRoot);
      const harnessImport = opts.harnessImport ?? defaultHarnessImport(ctx.config.extStyle);
      const path = opts.path ?? DEFAULT_SECURITY_TESTS_PATH;
      const files: EmittedFile[] = [];
      if (plan.routes.length > 0) files.push({ path, content: renderSecurityTests(plan, { framework, harnessImport }) });
      // The policy is asked by hand-written callers too, so its tests need no route in the plan.
      const policy = ctx.config.includeIamPolicy === true ? iamPolicyModelOf(ctx.loadedRoot, ctx.entityModuleCovers) : undefined;
      const rc = ctx.renderContext;
      if (policy !== undefined && rc !== undefined) {
        const testPath = posix.join(posix.dirname(path), IAM_POLICY_TEST_FILE);
        files.push({
          path: testPath,
          content: renderIamPolicyTest(policy, rc, { framework, harnessImport, path: testPath, self: rc.selfTarget }),
        });
      }
      return files;
    },
  };
  if (opts.filter !== undefined) generator.filter = opts.filter;
  if (opts.target !== undefined) generator.target = opts.target;
  return generator;
}
