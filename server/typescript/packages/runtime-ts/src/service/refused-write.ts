// The body both service transports answer a refused write with, so they cannot drift.

/** What was written to: an object with no writes at all, a shared one, the tenant itself, or one whose rows are only added. */
export type RefusedWriteResource = "projection" | "report" | "shared object" | "tenant" | "append-only object";

/** The body of a `405`: `{ "error": "method_not_allowed" }` and a message naming the method. */
export function refusedWriteBody(method: string, resource: RefusedWriteResource): { error: string; message: string } {
  // Neither is read-only: a tenant is updated and deleted here, and an append-only object is created.
  const why = resource === "tenant" || resource === "append-only object" ? "" : " (read-only)";
  return { error: "method_not_allowed", message: `${method} is not supported on a ${resource}${why}.` };
}
