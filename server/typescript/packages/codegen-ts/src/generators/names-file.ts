import type { Generator, GenContext, EmittedFile } from "../generator.js";
import { selectedEntities } from "../generator.js";
import { DEFAULT_OUTPUT_LAYOUT, entityOutputPath, crossEntitySpecifier } from "../import-path.js";
import { NAMES_FILE_SUFFIX } from "../constants.js";
import { renderNamesDecl } from "../templates/names-decl.js";
import { namesArtifactSuperOf, resolveObjectNames } from "../names.js";
import { namesOnlyObjects } from "../names-only.js";
import type { MetaObject } from "@metaobjectsdev/metadata";
import { effectivePackage } from "../docs-paths.js";

/**
 * §A1/§A2/§A6 — `<Entity>Names`: one object's short and full name, its field names and, for a
 * stored object, its physical database names, as constants a hand-written consumer references
 * instead of a string literal.
 *
 * This is the built-in twin of `src/reference/names.ts` (ADR-0034 scaffold-and-own —
 * `meta init` copies the reference file into the adopter's repo; this one stays the
 * engine's internal composer and the reference-byte-identical gate's other half). Same
 * `generate` body; only the import paths differ (relative package-internal here, the
 * public `@metaobjectsdev/codegen-ts` barrel there).
 *
 * Deliberately a SEPARATE generator, never a boolean on the entity generator — a new
 * artifact is a MINOR under docs/compatibility-policy.md and adds zero bytes to existing
 * files, where a flag would move every $table-carrying golden for the same functionality.
 */
export interface NamesFileOpts {
  /**
   * Narrow which objects get a names artifact. ANDed with the generator's own
   * gates, so it can only narrow.
   *
   * A multi-package model is the reason this exists: one metadata tree can drive
   * several consumers (a TypeScript data layer, a wire protocol, a JVM rail), and
   * only some of those objects belong to the tier being generated. Without a
   * filter, wiring this generator emits an artifact for every object
   * in the tree, including the ones another rail owns.
   *
   * Note the abstract bases a MATCHED object extends are still emitted, filter or
   * not: the matched object's own artifact `extends` them, so excluding them would
   * emit an artifact whose import does not resolve.
   */
  filter?: (entity: MetaObject) => boolean;
  /** Named output target, as on every other generator. */
  target?: string;
}

export function namesFile(opts?: NamesFileOpts): Generator {
  const generator: Generator = {
    name: "names",
    // §A6 — the marker the runner aggregates into ResolvedGenConfig.includeNames, so the
    // entity generator can tell whether this artifact will exist. Exactly the mechanism
    // routesFileHono already uses via provides.routes/includeHonoRoutes.
    provides: { names: true },
    generate: (ctx: GenContext): EmittedFile[] => {
      const layout = ctx.config.outputLayout ?? DEFAULT_OUTPUT_LAYOUT;
      const extStyle = ctx.config.extStyle ?? "js";
      // The strategy lives on the RENDER CONTEXT, not on ResolvedGenConfig — `ctx.config`
      // carries outDir/extStyle/dbImport/dialect and nothing about naming.
      const strategy = ctx.renderContext?.columnNamingStrategy;

      const pathOf = (obj: MetaObject): string =>
        // entityOutputPath, not a bare filename: §A6 makes the entity module IMPORT these
        // constants, so the artifact has to land in the same directory the entity module
        // does. Under outputLayout: "package" a bare name puts it at the target ROOT while
        // its entity sits at <pkg>/<Entity>.ts — an unresolvable import, and a hard
        // conflicting-duplicate-path failure as soon as two packages declare a
        // same-bare-named entity.
        entityOutputPath(layout, effectivePackage(obj), `${obj.name}${NAMES_FILE_SUFFIX}`);

      const superSpecifierFor = (obj: MetaObject): string | undefined => {
        const sup = namesArtifactSuperOf(obj);
        return sup === undefined
          ? undefined
          : crossEntitySpecifier(layout, effectivePackage(obj), effectivePackage(sup), `${sup.name}.names`, extStyle);
      };

      const out: EmittedFile[] = [];
      // Pass 1 — every matched object that participates in the database (#248).
      // `emitted` tracks what pass 1 actually WROTE, not what it looked at: a matched
      // abstract base emits nothing here, and seeding it as already-emitted is what would
      // make pass 2 skip the very object it exists to produce.
      const emitted = new Set<string>();
      // The objects `meta gen <Entity>` named (all of them on a full run): one file each.
      const participants = selectedEntities(ctx);
      for (const entity of participants) {
        const content = renderNamesDecl(entity, {
          strategy, superSpecifier: superSpecifierFor(entity),
        });
        if (content === "") continue;   // no primary source: pass 3 (#248)
        emitted.add(entity.resolutionKey());
        out.push({ path: pathOf(entity), content });
      }

      const namesOnly = namesOnlyObjects(ctx, emitted);
      // Pass 2 — the abstract bases those participants, and pass 3's fragments, EXTEND. Each
      // carries the columns it declares, so a child states them once rather than restating its
      // parent's.
      //
      // Reached by walking UP from a participant, never by scanning for abstracts: that is
      // what keeps #248 intact. A sourceless object nothing persistable extends — an
      // `object.value`, say — is not reached, so it acquires no column and no phantom
      // participation. Two children of one base both reach it and emit the same file at
      // the same path with the same bytes; the runner collapses byte-identical duplicates
      // (#266), so it is written once. `emitted` keeps that from even arising, and keeps
      // the walk from re-rendering the same base once per child.
      const extending = [
        ...participants.filter((e) => resolveObjectNames(e, strategy) !== undefined),
        ...namesOnly.filter((n) => n.fragment).map((n) => n.object),
      ];
      for (const entity of extending) {
        for (let sup = namesArtifactSuperOf(entity); sup !== undefined;
             sup = namesArtifactSuperOf(sup)) {
          const key = sup.resolutionKey();
          if (emitted.has(key)) break;   // already emitted, and so is everything above it
          emitted.add(key);
          // `fragment` says "this is an ancestor render", not which shape to render:
          // `renderNamesDecl` derives that from the object itself, so a TPH base reached
          // by this walk keeps the shared table it owns. Deciding it there rather than
          // here is what makes the EJECTED copy of this generator correct too.
          const content = renderNamesDecl(sup, {
            strategy, superSpecifier: superSpecifierFor(sup), fragment: true,
          });
          if (content === "") continue;
          out.push({ path: pathOf(sup), content });
        }
      }
      // Pass 3 — every object stored nowhere: a value object, a report with no view. Its file
      // holds its type, its two names and its field names, and no source or column (#248).
      const taken = new Set(out.map((f) => f.path));
      for (const { object, fragment } of namesOnly) {
        if (emitted.has(object.resolutionKey())) continue;
        const path = pathOf(object);
        if (taken.has(path)) {
          ctx.warn(
            `no names file for "${object.resolutionKey()}": another object's names file is already at ` +
            `${path}. Set outputLayout: "package", or leave one of the two out with namesFile({ filter }).`,
          );
          continue;
        }
        const content = renderNamesDecl(object, fragment
          ? { strategy, superSpecifier: superSpecifierFor(object), fragment: true }
          : { logical: true });
        taken.add(path);
        out.push({ path, content });
      }
      return out;
    },
  };
  if (opts?.filter) {
    generator.filter = opts.filter;
  }
  if (opts?.target) {
    generator.target = opts.target;
  }
  return generator;
}
