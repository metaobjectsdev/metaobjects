// Hand-written views (`@sql`) whose column list is `*` — an advisory authoring lint.
//
// Postgres (and MySQL) expands `*` into the columns that exist when the view is CREATED and
// stores the expansion. A column added to a table later is in what `CREATE VIEW` would now
// produce but not in the live view, so `meta verify --db` reports drift although nobody
// touched the view. Listing the columns avoids it. Advice, never a gate: the view is valid.
//
// Not reported for SQLite / D1, which store the text and expand it when the view is read.
// Once a view HAS drifted this way, `--db` names the cause itself (allow.ts).

import { isMetaObject, isMetaSource, type MetaData } from "@metaobjectsdev/metadata";
import { SOURCE_KIND_VIEW } from "@metaobjectsdev/metadata/constants";
import { viewSelectsStar } from "@metaobjectsdev/migrate-ts";

export interface ViewStarFinding {
  /** The metadata file declaring the object ("" when the loader recorded none). */
  file: string;
  /** `<object FQN>.<view name>`. */
  construct: string;
  message: string;
}

export interface ViewStarOptions {
  /** The database the project targets, when it says. */
  dialect: string;
  /** Skip an object by FQN — imported (dependency) metadata is not the adopter's to edit. */
  skip?: (fqn: string) => boolean;
}

export function scanForStarViews(root: MetaData, opts: ViewStarOptions): ViewStarFinding[] {
  if (opts.dialect === "sqlite" || opts.dialect === "d1") return [];
  const out: ViewStarFinding[] = [];
  // An inherited source is one view, however many objects extend its declarer.
  const seen = new Set<MetaData>();
  // ADR-0039: effective children throughout — a source may be inherited via `extends`.
  for (const object of root.children()) {
    if (!isMetaObject(object) || object.isAbstract) continue;
    const fqn = object.resolutionKey();
    if (opts.skip?.(fqn) === true) continue;
    const files = "files" in object.source ? object.source.files : [];
    // A node a shipped library contributed is the library's design, not the adopter's.
    if (files.some((f) => f.startsWith("library:"))) continue;
    for (const source of object.children()) {
      if (!isMetaSource(source) || source.effectiveKind !== SOURCE_KIND_VIEW || seen.has(source)) continue;
      const body = source.sqlBody;
      if (body === undefined || !viewSelectsStar(body)) continue;
      seen.add(source);
      const view = source.physicalName;
      out.push({
        file: files[0] ?? "",
        construct: `${fqn}.${view}`,
        message:
          `view "${view}" (${fqn}) selects \`*\` in its @sql. The database expands \`*\` when the view is ` +
          "created, so a column added to a table later makes the live view drift. List the columns instead.",
      });
    }
  }
  return out;
}
