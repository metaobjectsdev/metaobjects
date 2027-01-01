// REFERENCE TEMPLATE — copy this into your repo (e.g. codegen/generators/api-client.ts) and own it.
// Then import it LOCALLY in metaobjects.config.ts:
//   import { apiClientFile } from "./codegen/generators/api-client.js";
//
// RUNTIME: this file executes under whatever runs `meta gen`, and the published CLI's
// shebang is `#!/usr/bin/env node` — so it runs under NODE even in a Bun project. Do not
// reach for `Bun.*` globals here; use `node:` builtins instead.
// targets:       the emit step. Replace `renderApiClient` in `../templates/api-client-file.js` to
//                change the client's SHAPE (retries, another error mapping, another transport);
//                keep `apiClientsOf` so the client calls exactly the routes the service serves.
// use-when:      an app calls an api.operational over REST, from TypeScript.
// emits:         <pkg path>/client/<Api>Client.ts per api.operational: `create<Api>Client(options)`
//                and the `<Api>Client` interface, one method per declared operation, each answering
//                `{ ok: true, value }` or `{ ok: false, error }` typed by the contract types. The base
//                URL defaults to `<API>_ADDRESS`, the bearer token (when a grant.api gives a role the
//                API) to `<API>_CREDENTIAL`, the variables the names contract gives the API.
// runtime:       none: the emitted file imports only the contract types and calls `fetch`.
// customize:     swap the renderer; narrow with `filter` (keep it the same as the service's).
// composes-with: contract-types.ts, in the same target; service-routes.ts serves what it calls.
import { apiClientsOf, type EmittedFile, type GenContext, type Generator } from "@metaobjectsdev/codegen-ts/engine";
import { renderApiClient } from "../templates/api-client-file.js";
import { isMetaObject, type MetaData, type MetaObject } from "@metaobjectsdev/metadata";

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
