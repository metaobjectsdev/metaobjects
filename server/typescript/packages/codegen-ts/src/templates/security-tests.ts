// TypeScript security test suite template (PR 8 / ADR-0066 Amendment 1).
//
// Emits one runnable HTTP test file covering:
//   1. No actor -> 401 on every guarded route
//   2. Actor holding no permissions -> 403 on every guarded route
//   3. Actor holding the route's exact permission -> status not in (401, 403)
//   4. Paginated list routes with `limit = maxLimit + 1` -> 400 `limit_too_large`
//   5. Route inventory: every route the framework serves is generated or in `harness.allow`
//
// Zero MetaObjects runtime imports: the emitted file imports only the project's test runner
// (`bun:test`, `vitest`, or `@jest/globals`) and the adopter-owned harness file.

import { GENERATED_EDIT_NOTE, GENERATED_HEADER } from "../constants.js";
import type { ExtStyle } from "../render-context.js";
import type { RequirementTestFramework } from "../requirement-walk.js";
import type { SecurityTestPlan, SecurityTestRouteEntry } from "../security-tests-walk.js";
import { str, TsWriter } from "../writer/ts-writer.js";

/** Default output path relative to the generator's target `outDir`. */
export const DEFAULT_SECURITY_TESTS_PATH = "security/security.test.ts";

/** Default module specifier for the adopter-owned harness file beside the generated test. */
export function defaultHarnessImport(extStyle: ExtStyle): string {
  return extStyle === "js" ? "./security.harness.js" : "./security.harness";
}

/** The module each test runner's functions are imported from. */
export const TEST_RUNNER_MODULE: Readonly<Record<RequirementTestFramework, string>> = {
  bun: "bun:test",
  vitest: "vitest",
  jest: "@jest/globals",
};

export interface RenderSecurityTestsOpts {
  readonly framework: RequirementTestFramework;
  readonly harnessImport: string;
}

function requestExpr(
  route: SecurityTestRouteEntry,
  headersExpr: string,
  extraQuery?: Readonly<Record<string, string>>,
): string {
  const pathExpr =
    route.sampleParams !== undefined
      ? `resolvePath(${str(route.path)}, ${str(route.entityName ?? "")}, ${str(route.method)}, ${JSON.stringify(route.sampleParams)})`
      : str(route.path);
  const mergedQuery =
    route.sampleQuery !== undefined || extraQuery !== undefined
      ? { ...(route.sampleQuery ?? {}), ...(extraQuery ?? {}) }
      : undefined;
  const urlExpr =
    mergedQuery !== undefined
      ? `withQuery(${pathExpr}, ${JSON.stringify(mergedQuery)})`
      : pathExpr;
  const parts = [`method: ${str(route.method)}`, `path: ${urlExpr}`, `headers: ${headersExpr}`];
  if (route.sampleBody !== undefined) {
    parts.push(`body: ${JSON.stringify(route.sampleBody)}`);
  }
  return `{ ${parts.join(", ")} }`;
}

/** Render the complete TypeScript security test suite for `plan`. */
export function renderSecurityTests(plan: SecurityTestPlan, opts: RenderSecurityTestsOpts): string {
  const w = new TsWriter();
  w.line(`// ${GENERATED_HEADER} — ${GENERATED_EDIT_NOTE}`);
  w.line("// Generated HTTP security suite (ADR-0066 Amendment 1).");
  w.line("// Proves over HTTP that:");
  w.line("//   1. Every guarded route answers 401 when no actor is supplied.");
  w.line("//   2. Every guarded route answers 403 when the actor holds no permissions.");
  w.line("//   3. Every guarded route accepts an actor holding its exact permission (status not 401/403).");
  w.line(`//   4. Every paginated list route refuses limit=${plan.maxLimit + 1} with 400 limit_too_large.`);
  w.line("//   5. Every route the framework serves is declared in the model or listed in harness.allow.");
  const crossTenant = plan.routes.some((r) => r.crossTenant === true);
  if (crossTenant) {
    w.line("//   6. Another tenant's row, asked for by its id, answers 404 (ADR-0072).");
  }
  const rowChecked = plan.routes.some((r) => r.rowChecked === true);
  const libraryRuntimeRoutes = plan.libraryRuntimeRoutes ?? [];
  if (rowChecked) {
    w.line(`//   ${crossTenant ? 7 : 6}. A row the policy refuses answers 403 on every route that acts on one record (ADR-0073).`);
  }
  if (!plan.guarded) {
    w.line("//");
    w.line('// Note: api.guard is not "required" in .metaobjects/config.json, so derived CRUD routes');
    w.line('// are unguarded and have no 401/403 assertions here. Set `"api": { "guard": "required" }`');
    w.line("// to guard every generated CRUD route.");
  }
  if (libraryRuntimeRoutes.length > 0) {
    w.line("//");
    w.line("// Not covered by the 401/403 tests below (not mounted by the project's generated routes;");
    w.line("// mounted by hand and answered by a library's own runtime, allowed in route inventory):");
    for (const r of libraryRuntimeRoutes) {
      w.line(`//   ${r.method} ${r.path} — library "${r.library}" (${r.runtimePackages.join(", ")})`);
    }
  }
  w.line("//");
  w.line(
    rowChecked
      ? "// What a green run does NOT prove: that your policy refuses every row it should."
      : "// What a green run does NOT prove: that your policy logic is right, or row ownership.",
  );
  w.line(`// Adopter-owned harness (never written by this generator): ${opts.harnessImport}`);
  const members = ["createApp", "as", ...(crossTenant ? ["otherTenant"] : []), ...(rowChecked ? ["rowCheck"] : []), "allow"];
  w.line(`//   export const harness: SecurityHarness = { ${members.join(", ")} };`);
  if (crossTenant) {
    w.line("// `as` signs in an actor of one tenant; `otherTenant` names a real row of a second one.");
  }
  if (rowChecked) {
    w.line("// `rowCheck` names two real rows of an entity: one the policy refuses the actor `as` signs in, and");
    w.line("// one it allows the same actor. `refusedRowId` answers null for an entity whose rows your policy");
    w.line("// never refuses, and its tests then check nothing.");
  }
  w.line(`import { afterAll, beforeAll, describe, expect, test } from ${str(TEST_RUNNER_MODULE[opts.framework])};`);
  w.line(`import { harness } from ${str(opts.harnessImport)};`);
  w.blank();

  w.block("export interface SecurityTestResponse {", () => {
    w.line("readonly status: number;");
    w.line("json(): unknown | Promise<unknown>;");
  });
  w.blank();
  w.block("export interface SecurityTestRequest {", () => {
    w.line("readonly method: string;");
    w.line("readonly path: string;");
    w.line("readonly headers?: Record<string, string> | undefined;");
    w.line("readonly body?: unknown;");
  });
  w.blank();
  w.block("export interface SecurityTestRoute {", () => {
    w.line("readonly method: string;");
    w.line("readonly path: string;");
  });
  w.blank();
  w.block("export interface SecurityTestApp {", () => {
    w.line("request(req: SecurityTestRequest): Promise<SecurityTestResponse>;");
    w.line("routes(): readonly SecurityTestRoute[] | Promise<readonly SecurityTestRoute[]>;");
    w.line("close?(): void | Promise<void>;");
  });
  w.blank();
  w.block("export interface SecurityHarness {", () => {
    w.line("createApp(): SecurityTestApp | Promise<SecurityTestApp>;");
    w.line("as(grants: readonly string[] | null): Record<string, string> | Promise<Record<string, string>>;");
    if (crossTenant) {
      w.block("readonly otherTenant: {", () => {
        w.line("as(grants: readonly string[]): Record<string, string> | Promise<Record<string, string>>;");
        w.line("rowId(entity: string): string | Promise<string>;");
      }, "};");
    }
    if (rowChecked) {
      w.block("readonly rowCheck: {", () => {
        w.line("refusedRowId(entity: string): string | null | Promise<string | null>;");
        w.line("allowedRowId(entity: string): string | Promise<string>;");
      }, "};");
    }
    w.line("readonly allow?: readonly (string | SecurityTestRoute)[] | undefined;");
    w.line("sampleId?(entity: string, param: string, method: string): string;");
  });
  w.blank();

  w.line("const securityHarness: SecurityHarness = harness;");
  w.blank();

  w.block("const EXPECTED_ROUTES: readonly SecurityTestRoute[] = [", () => {
    for (const r of plan.routes) {
      w.line(`{ method: ${str(r.method)}, path: ${str(r.path)} },`);
    }
    if (libraryRuntimeRoutes.length > 0) {
      w.line("// Answered by a library's own runtime (not covered by the 401/403 tests below):");
      for (const r of libraryRuntimeRoutes) {
        w.line(`{ method: ${str(r.method)}, path: ${str(r.path)} },`);
      }
    }
  }, "];");
  w.blank();

  w.block("function normalizeRoutePath(path: string): string {", () => {
    w.line('const normalized = path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, "{}").replace(/\\{[^}]+\\}/g, "{}");');
    w.line('return normalized.length > 1 ? normalized.replace(/\\/+$/, "") : normalized;');
  });
  w.blank();

  w.block("function routeKey(method: string, path: string): string {", () => {
    w.line("return `${method.toUpperCase()} ${normalizeRoutePath(path)}`;");
  });
  w.blank();

  w.block("function parseAllowEntry(entry: string | SecurityTestRoute): SecurityTestRoute {", () => {
    w.block('if (typeof entry !== "string") {', () => {
      w.line("return entry;");
    });
    w.line("const space = entry.trim().indexOf(\" \");");
    w.block("if (space <= 0) {", () => {
      w.line('throw new Error(`security-tests: harness.allow entry "${entry}" must be "METHOD /path"`);');
    });
    w.line("return { method: entry.trim().slice(0, space), path: entry.trim().slice(space + 1).trim() };");
  });
  w.blank();

  const needsResolvePath = plan.routes.some((r) => r.sampleParams !== undefined);
  if (needsResolvePath) {
    w.block("function resolvePath(template: string, entity: string, method: string, defaults: Record<string, string>): string {", () => {
      w.line('return template.replace(/\\{([^}]+)\\}/g, (_m, param: string) => securityHarness.sampleId?.(entity, param, method) ?? defaults[param] ?? "1");');
    });
    w.blank();
  }

  const needsWithQuery = plan.routes.some((r) => r.paginated || r.sampleQuery !== undefined);
  if (needsWithQuery) {
    w.block("function withQuery(path: string, query: Record<string, string>): string {", () => {
      w.line("const params = new URLSearchParams(query).toString();");
      w.line('return params === "" ? path : `${path}${path.includes("?") ? "&" : "?"}${params}`;');
    });
    w.blank();
  }

  const needsAssertRowAllowed = plan.routes.some(
    (r) =>
      r.rowChecked === true &&
      r.permission !== null &&
      r.declaredOperation === true &&
      r.method === "GET" &&
      r.rowCheckNotCoveredReason === undefined,
  );
  if (needsAssertRowAllowed) {
    w.block("function assertRowAllowed(route: string, status: number): void {", () => {
      w.block("if (status < 200 || status === 401 || status === 403 || status >= 500) {", () => {
        w.line("throw new Error(`${route} — expected allowed row to pass the policy (not 401, 403, or 5xx), got ${status}`);");
      });
    });
    w.blank();
  }

  w.block('describe("generated route security", () => {', () => {
    w.line("let app: SecurityTestApp;");
    w.blank();
    w.block("beforeAll(async () => {", () => {
      w.line("app = await securityHarness.createApp();");
    }, "});");
    w.blank();
    w.block("afterAll(async () => {", () => {
      w.line("await app?.close?.();");
    }, "});");

    for (const r of plan.routes) {
      if (r.permission !== null) {
        const perm = r.permission;
        w.blank();
        w.block(`test(${str(`${r.method} ${r.path} — no actor -> 401`)}, async () => {`, () => {
          w.line(`const res = await app.request(${requestExpr(r, "await securityHarness.as(null)")});`);
          w.line("expect(res.status).toBe(401);");
        }, "});");

        w.blank();
        w.block(`test(${str(`${r.method} ${r.path} — actor without permission -> 403`)}, async () => {`, () => {
          w.line(`const res = await app.request(${requestExpr(r, "await securityHarness.as([])")});`);
          w.line("expect(res.status).toBe(403);");
        }, "});");

        w.blank();
        w.block(`test(${str(`${r.method} ${r.path} — actor with ${perm} -> allowed`)}, async () => {`, () => {
          w.line(`const res = await app.request(${requestExpr(r, `await securityHarness.as([${str(perm)}])`)});`);
          w.line("expect(res.status).not.toBe(401);");
          w.line("expect(res.status).not.toBe(403);");
        }, "});");
      }

      if (r.crossTenant === true) {
        const grants = r.permission !== null ? `[${str(r.permission)}]` : "[]";
        const body = r.sampleBody !== undefined ? `, body: ${JSON.stringify(r.sampleBody)}` : "";
        const request = (headers: string) => `await app.request({ method: ${str(r.method)}, path, headers: await ${headers}${body} })`;
        w.blank();
        w.block(`test(${str(`${r.method} ${r.path} — another tenant's row -> 404`)}, async () => {`, () => {
          w.line(`const id = await securityHarness.otherTenant.rowId(${str(r.entityName ?? "")});`);
          w.line(`const path = ${str(r.path)}.replace("{id}", encodeURIComponent(id));`);
          w.line(`const res = ${request(`securityHarness.as(${grants})`)};`);
          w.line("expect(res.status).toBe(404);");
          if (r.method === "GET") {
            w.line("// The row is real: its own tenant reads it.");
            w.line(`const own = ${request(`securityHarness.otherTenant.as(${grants})`)};`);
            w.line("expect(own.status).toBe(200);");
          }
        }, "});");
      }

      if (r.rowChecked === true && r.permission !== null) {
        if (r.rowCheckNotCoveredReason !== undefined) {
          const opLabel = r.operationName !== undefined ? `${r.method} ${r.path} (${r.operationName})` : `${r.method} ${r.path}`;
          w.blank();
          w.block(
            `test.skip(${str(`${opLabel} — a row the policy refuses -> 403 (not covered: ${r.rowCheckNotCoveredReason})`)}, () => {`,
            () => {
              w.line("// Sample input could not be synthesized from metadata; add a hand-written refused-row test for this operation.");
            },
            "});",
          );
        } else {
          const entity = str(r.entityName ?? "");
          const body = r.sampleBody !== undefined ? `, body: ${JSON.stringify(r.sampleBody)}` : "";
          const request = (id: string) => {
            const path = `${str(r.path)}.replace(${str(`{${r.keyParam ?? "id"}}`)}, encodeURIComponent(${id}))`;
            const url = r.sampleQuery === undefined ? path : `withQuery(${path}, ${JSON.stringify(r.sampleQuery)})`;
            return `await app.request({ method: ${str(r.method)}, path: ${url}, headers${body} })`;
          };
          w.blank();
          w.block(`test(${str(`${r.method} ${r.path} — a row the policy refuses -> 403`)}, async () => {`, () => {
            w.line(`const refused = await securityHarness.rowCheck.refusedRowId(${entity});`);
            w.line("if (refused === null) return;");
            w.line(`const headers = await securityHarness.as([${str(r.permission ?? "")}]);`);
            w.line(`const res = ${request("refused")};`);
            if (r.declaredOperation === true) {
              w.block("if (res.status === 400) {", () => {
                w.line(
                  `throw new Error(${str(`${r.method} ${r.path} — sample input was refused with 400 before the row policy could run (expected 403 for the refused row)`)});`,
                );
              });
            }
            w.line("expect(res.status).toBe(403);");
            if (r.method === "GET") {
              if (r.declaredOperation === true) {
                w.line("// The same actor, with the same permission, passes the policy on an allowed row; a hand-written body may answer 404 or 409.");
                w.line(`const allowed = await securityHarness.rowCheck.allowedRowId(${entity});`);
                w.line(`const own = ${request("allowed")};`);
                w.line(`assertRowAllowed(${str(`${r.method} ${r.path}`)}, own.status);`);
              } else {
                w.line("// The same actor, with the same permission, reads a row the policy allows.");
                w.line(`const allowed = await securityHarness.rowCheck.allowedRowId(${entity});`);
                w.line(`const own = ${request("allowed")};`);
                w.line("expect(own.status).toBe(200);");
              }
            }
          }, "});");
        }
      }

      if (r.paginated) {
        const overLimit = plan.maxLimit + 1;
        const grantsExpr = r.permission !== null
          ? `await securityHarness.as([${str(r.permission)}])`
          : "await securityHarness.as(null)";
        w.blank();
        w.block(`test(${str(`${r.method} ${r.path}?limit=${overLimit} -> 400 limit_too_large`)}, async () => {`, () => {
          w.line(`const res = await app.request(${requestExpr(r, grantsExpr, { limit: String(overLimit) })});`);
          w.line("expect(res.status).toBe(400);");
          w.line('const body = (await res.json()) as { error?: unknown } | null;');
          w.line('expect(body?.error).toBe("limit_too_large");');
        }, "});");
      }
    }

    if (libraryRuntimeRoutes.length > 0) {
      w.blank();
      w.line("// Not covered above (not mounted by generated routes; answered by a library's own runtime):");
      for (const r of libraryRuntimeRoutes) {
        w.line(`//   ${r.method} ${r.path} — library "${r.library}" (${r.runtimePackages.join(", ")})`);
      }
    }

    if (plan.routes.length > 0) {
      w.blank();
      w.block('test("route inventory — every served route is declared in the model or allowed", async () => {', () => {
        w.block("const allowed = new Set<string>([", () => {
          w.line("...EXPECTED_ROUTES.map((r) => routeKey(r.method, r.path)),");
          w.line("...(securityHarness.allow ?? []).map((entry) => { const r = parseAllowEntry(entry); return routeKey(r.method, r.path); }),");
        }, "]);");
        w.line("const served = await app.routes();");
        w.line("const unexpected: string[] = [];");
        w.block("for (const route of served) {", () => {
          w.line("const method = route.method.toUpperCase();");
          w.line("const key = routeKey(method, route.path);");
          w.line('if (allowed.has(key)) continue;');
          w.line('// Fastify registers HEAD mirrors for GET routes automatically.');
          w.line('if (method === "HEAD" && allowed.has(routeKey("GET", route.path))) continue;');
          w.line("unexpected.push(`${method} ${route.path}`);");
        });
        w.block("if (unexpected.length > 0) {", () => {
          w.block("throw new Error(", () => {
            w.line('`route inventory: undeclared route(s) served (declare an operation in the model or add to harness.allow): ${unexpected.join(", ")}`,');
          }, ");");
        });
        w.line("expect(unexpected).toEqual([]);");
      }, "});");
    }
  }, "});");

  return w.toString();
}
