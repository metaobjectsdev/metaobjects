// What `@appendOnly: true` (ADR-0074) takes from each object a generator writes data access for:
// every update and delete, and with them each lifecycle transition, which is an update. The
// insert path stays. `refusedVerb` is the one question a generator asks about a derived write,
// whether `@appendOnly` or `tenancy` is what takes it away.

import { isAppendOnly, type MetaObject, type MetaRoot } from "@metaobjectsdev/metadata";
import { CodegenError } from "./errors.js";
import type { CrudVerb } from "./routes-expose.js";
import { isProjection } from "./projection/projection-detector.js";
import { refusedByTenancy } from "./service-tenancy.js";

/** Whether `obj` is append-only (directly, via inheritance, or sharing a table with one). */
export function isAppendOnlyObject(obj: MetaObject): boolean {
  return isAppendOnly(obj, obj.root() as MetaRoot);
}

/** True when `@appendOnly` or `tenancy` takes the derived operation `verb` away from `obj`, so its route answers 405. */
export function refusedVerb(obj: MetaObject, root: MetaRoot, verb: CrudVerb): boolean {
  if ((verb === "update" || verb === "delete") && isAppendOnly(obj, root)) return true;
  return refusedByTenancy(obj, root, verb);
}

/**
 * Refuse an append-only object, for a flat route generator, unless its `expose` leaves out
 * `update` and `delete`: the mount emits an `expose` member, so a read-only-plus-create
 * expose really leaves no verb that changes or deletes a row. `expose` absent means all five
 * verbs mount, which is refused as before.
 */
export function refuseFlatAppendOnly(
  generator: string,
  obj: MetaObject,
  root: MetaRoot,
  service: string,
  expose?: readonly CrudVerb[],
): void {
  if (isProjection(obj) || !isAppendOnly(obj, root)) return;
  if (expose !== undefined && !expose.includes("update") && !expose.includes("delete")) return;
  throw new CodegenError(
    `${generator}: '${obj.resolutionKey()}' is @appendOnly, so its update and delete answer 405, and this generator would mount them. Use ${service}, or set this generator's \`expose\` to leave out \`update\` and \`delete\`, or leave the object out with this generator's \`filter\`.`,
  );
}
