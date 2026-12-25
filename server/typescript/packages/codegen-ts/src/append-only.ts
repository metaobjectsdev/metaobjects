// What the project's `appendOnly` setting (ADR-0074, preview) takes from each object a generator
// writes data access for: every update and delete, and with them each lifecycle transition, which
// is an update. The insert path stays. `refusedVerb` is the one question a generator asks about a
// derived write, whether `appendOnly` or `tenancy` is what takes it away.

import { CONFIG_KEY_APPEND_ONLY, isAppendOnly, type MetaObject, type MetaRoot } from "@metaobjectsdev/metadata";
import { CodegenError } from "./errors.js";
import type { CrudVerb } from "./routes-expose.js";
import { isProjection } from "./projection/projection-detector.js";
import { refusedByTenancy } from "./service-tenancy.js";

/** Whether the project lists `obj` as append-only, asked of the tree it belongs to. */
export function isAppendOnlyObject(obj: MetaObject): boolean {
  return isAppendOnly(obj, obj.root() as MetaRoot);
}

/** True when a project setting takes the derived operation `verb` away from `obj`, so its route answers 405. */
export function refusedVerb(obj: MetaObject, root: MetaRoot, verb: CrudVerb): boolean {
  if ((verb === "update" || verb === "delete") && isAppendOnly(obj, root)) return true;
  return refusedByTenancy(obj, root, verb);
}

/** Refuse a listed object, for a flat route generator: its mount updates and deletes. */
export function refuseFlatAppendOnly(generator: string, obj: MetaObject, root: MetaRoot, service: string): void {
  if (isProjection(obj) || !isAppendOnly(obj, root)) return;
  throw new CodegenError(
    `${generator}: '${obj.resolutionKey()}' is listed in ${CONFIG_KEY_APPEND_ONLY} (.metaobjects/config.json), so its update and delete answer 405, and this generator would mount them. Use ${service}, or leave the object out with this generator's \`filter\`.`,
  );
}
