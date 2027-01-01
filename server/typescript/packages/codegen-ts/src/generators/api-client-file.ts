import { isMetaObject, type MetaData, type MetaObject } from "@metaobjectsdev/metadata";
import type { EmittedFile, GenContext, Generator } from "../generator.js";
import { apiClientsOf } from "../service-walk.js";
import { renderApiClient } from "../templates/api-client-file.js";

/**
 * A typed `fetch` client per `api.operational`: `<pkg>/client/<Api>Client.ts`, whose methods call
 * the declared operations at the routes the API serves (which a call-only API's host serves, not this
 * project), with the contract types' shapes,
 * and answer the output or the typed error body. The base URL comes from the API's address variable
 * (`<API>_ADDRESS`) and, when a `grant.api` gives a role the API, the bearer token from its
 * credential variable (`<API>_CREDENTIAL`); options win over both. The file imports only the
 * contract types. The built-in twin of `src/reference/api-client.ts`.
 */
export interface ApiClientFileOpts {
  /** Narrow which target entities' operations the clients call. Keep it the same as the service's. */
  filter?: (entity: MetaObject) => boolean;
  /** Named output target. It must be the contract types' target: the client imports them by a relative path. */
  target?: string;
}

export function apiClientFile(opts?: ApiClientFileOpts): Generator {
  const generator: Generator = {
    name: "api-client",
    generate: (ctx: GenContext): EmittedFile[] => {
      const rc = ctx.renderContext;
      if (!rc) throw new Error("api-client: renderContext is required (provided by runGen)");
      const matches = (obj: MetaData): boolean => isMetaObject(obj) && ctx.matches(obj) && (ctx.selected?.(obj) ?? true);
      return apiClientsOf(ctx.loadedRoot, { matches, warn: (msg) => ctx.warn(msg) }).map((client) => renderApiClient(client, rc));
    },
  };
  if (opts?.filter) generator.filter = opts.filter;
  if (opts?.target) generator.target = opts.target;
  return generator;
}
