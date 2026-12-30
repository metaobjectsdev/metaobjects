/**
 * The objects that get a names file although no table, view or procedure stores them: a value
 * object, an entity or projection with no `source.rdb`, a report with no view. Their file
 * carries the two names and the field names only (`renderNamesDecl`'s `logical` form).
 *
 * Kept apart from `resolveObjectNames` on purpose. "Has a names entry there" means "takes part
 * in the database" to every binding that reads it (#248: an object with no source once became
 * a table nobody declared), so an object with no source must go on resolving to nothing there.
 */
import { isRdbSource, reportReadModel, SOURCE_ROLE_PRIMARY, type MetaObject } from "@metaobjectsdev/metadata";
import { selectedEntities, type GenContext } from "./generator.js";
import { namesArtifactSuperOf } from "./names.js";
import { isReport, servedReport } from "./source-detect.js";

export interface NamesOnlyObject {
  readonly object: MetaObject;
  /**
   * True when a stored object anywhere in the model extends this one. That object's names file
   * spreads this one, so it must be the fragment (columns, no source) whatever this run or this
   * generator's filter selects, and never the logical form at the same path.
   */
  readonly fragment: boolean;
}

/** `written` is what the caller has already written, by `resolutionKey()`. */
export function namesOnlyObjects(ctx: GenContext, written: ReadonlySet<string>): NamesOnlyObject[] {
  const ancestors = new Set<string>();
  for (const entity of ctx.entities) {
    // Asked without `resolveObjectNames`, which refuses an object whose primary sources disagree:
    // an object this run did not select must not fail it.
    if (!entity.children().some((c) => isRdbSource(c) && c.role === SOURCE_ROLE_PRIMARY)) continue;
    for (let sup = namesArtifactSuperOf(entity); sup !== undefined; sup = namesArtifactSuperOf(sup)) {
      const key = sup.resolutionKey();
      if (ancestors.has(key)) break;
      ancestors.add(key);
    }
  }
  // `ctx.entities` leaves out a report no view serves, because every other generator has
  // nothing to write for one. Its read model carries the fields it derives.
  const unserved = ctx.loadedRoot.objects()
    .filter((o) => isReport(o) && o.isAbstract !== true && !servedReport(o))
    .filter((o) => ctx.select?.(o.resolutionKey()) ?? true)
    .map((o) => reportReadModel(o, ctx.loadedRoot))
    .filter((o) => ctx.matches(o) && (ctx.selected?.(o) ?? true));
  // An abstract object is named only through what extends it, so it gets no file of its own here.
  return [...selectedEntities(ctx), ...unserved]
    .filter((o) => o.isAbstract !== true && !written.has(o.resolutionKey()))
    .map((object) => ({ object, fragment: ancestors.has(object.resolutionKey()) }));
}
