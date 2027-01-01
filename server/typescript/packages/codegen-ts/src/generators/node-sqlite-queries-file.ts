// node-sqlite-queries-file.ts: data access over Node's built-in SQLite, for a package that ships with
// no added runtime dependency. See templates/node-sqlite-queries.ts for what a module holds.

import type { MetaObject } from "@metaobjectsdev/metadata";
import { servesReadApi } from "../api-surface.js";
import { effectivePackage } from "../docs-paths.js";
import type { EmittedFile, GenContext, Generator } from "../generator.js";
import { DEFAULT_OUTPUT_LAYOUT, entityOutputPath } from "../import-path.js";
import { claimModuleNames } from "../naming/name-claims.js";
import { renderNodeSqliteQueriesFile, storesRenamedDocuments } from "../templates/node-sqlite-queries.js";
import { NODE_SQLITE_SUPPORT_MODULE, renderNodeSqliteSupport } from "../templates/node-sqlite-support.js";
import { isTphSubtype } from "../tph.js";

/** The generator's name, as diagnostics and the catalog print it. */
export const NODE_SQLITE_QUERIES_GENERATOR_NAME = "node-sqlite-queries";

export interface NodeSqliteQueriesFileOpts {
  /** Which objects get a module, ANDed with "a queries module would cover it". */
  readonly filter?: (entity: MetaObject) => boolean;
  /** Named output target: the files land at its outDir. */
  readonly target?: string;
  /** Let list/count filter and sort on every non-secret stored field with no limit cap. Default: `false`. */
  readonly allFields?: boolean;
}

// The objects `queriesFile()` covers: backed by a source, concrete, and not a single-table
// subtype, whose functions are in its base's module.
const isQueryable = (e: MetaObject): boolean => servesReadApi(e) && !isTphSubtype(e);

function generateNodeSqliteFiles(entities: readonly MetaObject[], ctx: GenContext, allFields: boolean): EmittedFile[] {
  const renderContext = ctx.renderContext;
  if (renderContext === undefined) {
    throw new Error("node-sqlite-queries: renderContext is required (provided by runGen)");
  }
  if (ctx.config.dialect !== "sqlite") {
    throw new Error(
      `node-sqlite-queries writes SQL for SQLite, and the config's dialect is "${ctx.config.dialect}". Set dialect: "sqlite", or use queriesFile() for another database.`,
    );
  }
  if (entities.length === 0) return [];
  const layout = ctx.config.outputLayout ?? DEFAULT_OUTPUT_LAYOUT;
  return [
    ...entities.map((entity) => {
      claimModuleNames(ctx, entity);
      return {
        path: entityOutputPath(layout, effectivePackage(entity), `${entity.name}.sqlite.ts`),
        content: renderNodeSqliteQueriesFile(entity, renderContext, { allFields }),
      };
    }),
    { path: `${NODE_SQLITE_SUPPORT_MODULE}.ts`, content: renderNodeSqliteSupport({ documents: entities.some((e) => storesRenamedDocuments(e, ctx.loadedRoot)) }) },
  ];
}

/**
 * One `<Entity>.sqlite.ts` per object `queriesFile()` covers, with the same functions over a
 * node:sqlite `DatabaseSync` the caller passes in, and the `node-sqlite-support.ts` they share.
 * The generated files import no package. Needs `dialect: "sqlite"`.
 */
export function nodeSqliteQueriesFile(opts: NodeSqliteQueriesFileOpts = {}): Generator {
  const userFilter = opts.filter;
  const allFields = opts.allFields === true;
  const generator: Generator = {
    name: NODE_SQLITE_QUERIES_GENERATOR_NAME,
    filter: userFilter === undefined ? isQueryable : (e) => isQueryable(e) && userFilter(e),
    generate: (ctx) => generateNodeSqliteFiles(ctx.entities.filter(ctx.matches), ctx, allFields),
  };
  if (opts.target !== undefined) generator.target = opts.target;
  return generator;
}
