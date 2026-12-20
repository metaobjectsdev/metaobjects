// Derived CRUD route guard seam (ADR-0066 Amendment 1 §§2–3), shared by the Fastify and Hono
// flat-route mount helpers. A derived CRUD permission point passes only the permission name and
// the actor — never a row — and answers 401 `unauthenticated` when there is no actor or 403
// `forbidden` when an actor is present and the policy refuses.

export const UNAUTHENTICATED_BODY = { error: "unauthenticated" } as const;
export const FORBIDDEN_BODY = { error: "forbidden" } as const;

/**
 * Policy seam for generated flat-route mounts (ADR-0066 Amendment 1 §2).
 *
 * Structurally compatible with `@metaobjectsdev/runtime-ts/service`'s `Policy` whenever `allows`
 * inspects only `(permission, actor)`, so one policy object works across flat routes and services.
 */
export interface RoutePolicy<P extends string = string, A = unknown> {
  allows(permission: P, actor: A | undefined): boolean | Promise<boolean>;
}

export interface GuardDenial {
  readonly status: 401 | 403;
  readonly body: typeof UNAUTHENTICATED_BODY | typeof FORBIDDEN_BODY;
}

/**
 * Ask `policy` whether `actor` holds `permission`. Returns `undefined` when allowed; otherwise
 * `401 {"error": "unauthenticated"}` when there is no actor, or `403 {"error": "forbidden"}`
 * when an actor is present and the policy refuses.
 */
export async function evaluateRouteGuard<P extends string, A>(
  policy: RoutePolicy<P, A>,
  permission: P,
  actor: A | undefined,
): Promise<GuardDenial | undefined> {
  if (await policy.allows(permission, actor)) return undefined;
  if (actor === undefined || actor === null) {
    return { status: 401, body: UNAUTHENTICATED_BODY };
  }
  return { status: 403, body: FORBIDDEN_BODY };
}

/**
 * Resolve the permission name a guarded mount must ask for `verb`, failing closed at mount time
 * if a guard was configured without naming that verb's permission.
 */
export function requireVerbPermission(
  permissions: Partial<Record<string, string>>,
  verb: string,
): string {
  const perm = permissions[verb];
  if (perm === undefined || perm === "") {
    throw new Error(`route guard is enabled without a permission name for verb "${verb}"`);
  }
  return perm;
}
