// The body both service transports answer a refused write with, so they cannot drift.

/** What was written to: an object with no writes at all, a shared one, or the tenant itself. */
export type RefusedWriteResource = "projection" | "report" | "shared object" | "tenant";

/** The body of a `405`: `{ "error": "method_not_allowed" }` and a message naming the method. */
export function refusedWriteBody(method: string, resource: RefusedWriteResource): { error: string; message: string } {
  // A tenant is updated and deleted here; only its create is refused.
  const why = resource === "tenant" ? "" : " (read-only)";
  return { error: "method_not_allowed", message: `${method} is not supported on a ${resource}${why}.` };
}
