// REFERENCE TEMPLATE — copy this into your repo (e.g. codegen/generators/hooks.ts) and own it.
// Then import it LOCALLY in metaobjects.config.ts:
//   import { tanstackQuery } from "./codegen/generators/hooks.js";
//
// RUNTIME: this file executes under whatever runs `meta gen` — NODE, even in a Bun
// project. Do not reach for `Bun.*` globals here.
// targets:       TanStack Query. The emitted hooks call `useEntityPathFetcher()` from
//                `@metaobjectsdev/tanstack`, so the module is a CLIENT component.
//                If your framework compiles server and client from one tree and resolves
//                each half under different conditions, the emitted file may need a marker
//                directive — prepend it to `renderHooksFile`'s result below. That is a
//                one-line change in THIS file and is the intended way to do it.
// use-when:      you want a query-key factory plus 2 query hooks and 3 mutation hooks,
//                backed by TanStack Query, per entity.
// emits:         <target>/<Entity>.hooks.ts, plus the DB-free <Entity>.meta.ts descriptor
//                the hooks module imports from. Emissions byte-identical to another UI
//                generator's copy of the same descriptor collapse to one file (#266).
// customize:     this generator is YOURS. `renderHooksFile` (copied beside this
//                file, `templates/hooks-file.ts`) produces the hooks body — wrap it,
//                prepend to it, or replace the call entirely with your own renderer.
// composes-with: entity.ts (imports the table/schemas these hooks fetch/validate against).

import type { MetaObject } from "@metaobjectsdev/metadata";
import {
  perEntity,
  type Generator,
  type GeneratorFactory,
  entityOutputPath,
  servesClientHooks,
  withClientDirective,
  namesRef,
  namesConstArg,
  effectivePackage,
} from "@metaobjectsdev/codegen-ts/engine";
import { commandsWithoutTarget } from "../templates/action-hooks.js";
import { renderCommandHooksFile, renderHooksFile } from "../templates/hooks-file.js";
import {
  entityMetaFileName,
  renderEntityMetaFile,
} from "@metaobjectsdev/codegen-ts/templates/entity-meta-file";
import { isTphSubtype } from "@metaobjectsdev/codegen-ts/engine";

export interface TanstackQueryOpts {
  filter?: (entity: MetaObject) => boolean;
  target?: string;
}

/**
 * Per-entity generator that emits <Entity>.hooks.ts — a query-key factory
 * plus 2 query hooks and 3 mutation hooks backed by useEntityPathFetcher().
 *
 * If the user supplies their own filter, it AND-composes with the built-in gates.
 *
 * Decide per generator what you consume: wire only the generators whose output you
 * actually import, and narrow this one with its `filter` option. There is no `@emit*`
 * metadata attribute — those were never registered vocabulary, so `meta verify` rejects
 * them (ERR_UNKNOWN_ATTR).
 */
export const tanstackQuery = function tanstackQuery(opts?: TanstackQueryOpts): Generator {
  const userFilter = opts?.filter ?? (() => true);
  const emit = perEntity(async (entity, ctx) => {
    if (!ctx.renderContext) {
      throw new Error(
        "tanstack-query: renderContext is required (provided by runGen)",
      );
    }      // Also emit the DB-free descriptor module this file imports from. Each UI
    // generator emits it rather than relying on the consumer wiring an extra
    // generator: the entity generator is scaffold-and-own (ADR-0034), so it cannot
    // be changed from the package. Emissions are byte-identical between generators,
    // which the runner collapses (#266).
    //
    // §A6/§B2 — same `namesRef` pair every other §A6 site builds, scoped to THIS
    // generator's own render context: `.meta.ts` is a UI-generator artifact that can
    // sit on a DIFFERENT target from `namesFile()` (unlike the entity module, which
    // shares a target with names by construction — see names-file.ts).
    // `ctx.renderContext.includeNames` is already computed per-target by the runner,
    // so it is false here whenever the names artifact does not land in THIS
    // generator's own target — no separate check needed.
    const rc = ctx.renderContext;
    const metaNames = namesRef(entity, rc);
    const pkg = effectivePackage(entity);
    const metaFile = {
      path: entityOutputPath(ctx.renderContext.outputLayout, pkg,
        entityMetaFileName(entity.name)),
      content: renderEntityMetaFile(
        entity,
        ctx.renderContext.apiPrefix,
        namesConstArg(metaNames),
      ),
    };
    return [metaFile, {
      path: entityOutputPath(ctx.renderContext.outputLayout, pkg, `${entity.name}.hooks.ts`),
      // The directive must stay the module's first
      // token; an adopter's formatter keeps a leading string expression where it is.
      content: withClientDirective(
        renderHooksFile(entity, ctx.renderContext),
        ctx.renderContext.clientDirective,
      ),
    }];
  });
  const generator: Generator = {
    name: "tanstack-query",
    // Marks this generator as part of the CLIENT UI tier — the runner aggregates it
    // into ctx.config.includeUiTier so `agent/ui.md` describes a tier that this run
    // actually emits, rather than one the metadata merely permits.
    provides: { uiTier: true },
    // AND-composes the framework instance-artifact guard (skips abstract types —
    // they contribute shape via inheritance only and have no instance to query)
    // with the optional user filter. Projections still pass here and get read-only
    // hooks via renderHooksFile's isProjection branch.
    // FR-017 Tier 3: TPH subtypes get no standalone hooks file — their per-subtype
    // hooks live in the discriminator base's hooks file (polymorphic + per-subtype).
    filter: (e: MetaObject) => servesClientHooks(e) && !isTphSubtype(e) && userFilter(e),
    generate: async (ctx) => {
      const files = await emit(ctx);
      const rc = ctx.renderContext;
      // A command that acts on no object has no entity's file to go in.
      const commands = rc === undefined ? [] : commandsWithoutTarget(rc);
      if (rc !== undefined && commands.length > 0) {
        files.push({ path: "commands.hooks.ts", content: withClientDirective(renderCommandHooksFile(commands, rc), rc.clientDirective) });
      }
      return files;
    },
  };
  if (opts?.target) {
    generator.target = opts.target;
  }
  return generator;
} as GeneratorFactory<TanstackQueryOpts | undefined>;
