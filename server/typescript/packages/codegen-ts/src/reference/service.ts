// REFERENCE TEMPLATE — copy this into your repo (e.g. codegen/generators/service.ts) and own it.
// Then import it LOCALLY in metaobjects.config.ts:
//   import { serviceFile } from "./codegen/generators/service.js";
//
// RUNTIME: this file executes under whatever runs `meta gen`, and the published CLI's
// shebang is `#!/usr/bin/env node` — so it runs under NODE even in a Bun project. Do not
// reach for `Bun.*` globals here; use `node:` builtins instead.
// targets:       the emit step. Replace `renderServiceFiles` in `../templates/service-file.js` to
//                change an operation's SHAPE (an extra step, a different result type); keep
//                `serviceModelOf` so which entities get operations and what they are named stays
//                the packaged walk.
// use-when:      a route, a job, a queue consumer or an agent tool runs the model's writes, and
//                every write has to take the same transaction and the same write rules.
// emits:         <pkg path>/service/<operation>.ts (one function per derived list, get, create,
//                update and delete of every covered entity) and <pkg path>/service/index.ts (the
//                `<Pkg>Service` interface, `create<Pkg>Service(deps)` and each entity's wire
//                mapper), in either layout. A package with no covered entity gets no file.
// runtime:       the emitted files import the store mechanics (`service/` of
//                @metaobjectsdev/runtime-ts: the transaction, the row lock, the read-back, the
//                list query). `meta eject service` copies that source into `codegen/runtime/`
//                and the files import the copy; `runtimeImport: "@metaobjectsdev/runtime-ts"`
//                goes back to the package.
// customize:     swap the renderers; narrow with `filter`.
// composes-with: entity.ts (the Drizzle table and the allowlists) and contract-types.ts (the
//                shapes and schemas), both required in the same target; service-routes.ts mounts
//                the service on Fastify.
//
// A SEPARATE generator: a project that does not list it sees no change (fixtures/codegen-noop/rules).
import {
  ownedRuntimeImport,
  serviceMatcher,
  serviceModelOf,
  serviceRenderContext,
  type EmittedFile,
  type GenContext,
  type Generator,
} from "@metaobjectsdev/codegen-ts/engine";
import { renderServiceFiles } from "../templates/service-file.js";
import type { MetaObject } from "@metaobjectsdev/metadata";

export interface ServiceFileOpts {
  /** Narrow which entities get operations. ANDed with the generator's own gates, so it can only narrow. */
  filter?: (entity: MetaObject) => boolean;
  /**
   * Where the emitted files import the store mechanics from. Absent: the copy `meta eject service`
   * placed in `codegen/runtime/`. `"@metaobjectsdev/runtime-ts"` imports the package instead.
   */
  runtimeImport?: string;
  /** Named output target. It must be the entity module's target. */
  target?: string;
  /**
   * False for a store that cannot hold a transaction across application code (Cloudflare D1).
   * The service then opens no transaction: each derived write is its one statement, and a
   * transition is its guarded update, which holds on its own. There are no hooks and no event
   * hook, which would run inside the write's transaction, and a package that declares a command is
   * refused with `ERR_STORE_NO_INTERACTIVE_TX` (ADR-0067 §4). Default true.
   */
  interactiveTransactions?: boolean;
  /** The most rows a served report answers with no `limit` (the routes generator's option of the same name). Default 10000. */
  reportMaxRows?: number;
}

export function serviceFile(opts?: ServiceFileOpts): Generator {
  const generator: Generator = {
    name: "service",
    provides: { service: { interactiveTransactions: opts?.interactiveTransactions !== false, ...(opts?.filter && { filter: opts.filter }) } },
    generate: (ctx: GenContext): EmittedFile[] => {
      const matches = serviceMatcher(ctx, "service");
      const model = serviceModelOf(ctx.loadedRoot, {
        matches,
        skipRuntimeLibraryOperations: true,
        skipCallOnlyApis: true,
        warn: (msg) => ctx.warn(`service: ${msg}`),
        ...(ctx.libraries !== undefined && { libraries: ctx.libraries }),
      });
      if (model.length === 0) return [];
      const runtimeImport =
        opts?.runtimeImport ?? (ctx.renderContext && ownedRuntimeImport(ctx.projectRoot ?? ".", ctx.renderContext.selfTarget.outDir));
      const rc = serviceRenderContext(ctx, "service", runtimeImport);
      const interactiveTransactions = opts?.interactiveTransactions !== false;
      const reportMaxRows = opts?.reportMaxRows;
      return model.flatMap((pkg) => renderServiceFiles({ ...pkg, interactiveTransactions, ...(reportMaxRows === undefined ? {} : { reportMaxRows }) }, rc));
    },
  };
  if (opts?.filter) generator.filter = opts.filter;
  if (opts?.target) generator.target = opts.target;
  return generator;
}
