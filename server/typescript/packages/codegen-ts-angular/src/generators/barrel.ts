import { OBJECT_SUBTYPE_VALUE, type MetaObject } from "@metaobjectsdev/metadata";
import {
  oncePerRun,
  type Generator,
  type GeneratorFactory,
  packageToPath,
  servesClientTier,
  effectivePackage,
} from "@metaobjectsdev/codegen-ts";
import { hasGeneratedFormTarget, isOperationInputObject } from "@metaobjectsdev/codegen-ts/templates/form-whole";
import { hasAngularGridSurface } from "./angular-grid.js";
import {
  GENERATED_HEADER,
  GENERATED_EDIT_NOTE,
  str,
  TsWriter,
} from "@metaobjectsdev/codegen-ts";

export interface AngularBarrelOpts {
  target?: string;
  /** The predicate passed to `angularFormFile({ inputs })`, so the barrel exports those forms too. */
  inputs?: (object: MetaObject) => boolean;
}

function specifierFor(layout: string, pkg: string | undefined, stem: string): string {
  if (layout === "flat") return `./${stem}`;
  const dir = packageToPath(pkg);
  return dir === "" ? `./${stem}` : `./${dir}/${stem}`;
}

/**
 * Aggregate re-export barrel for all per-entity Angular outputs (service +
 * form + grid). Each re-export line mirrors its generator's filter: service +
 * grid require a READ endpoint, the form a WRITE endpoint on a non-projection,
 * and the grid additionally a `layout.dataGrid` child.
 *
 * Emits `index.ts` at the target's outDir root. Stable alphabetical order.
 */
export const barrel = function barrel(opts?: AngularBarrelOpts): Generator {
  const generator: Generator = {
    name: "angular-barrel",
    generate: oncePerRun(async (entities, ctx) => {
      if (ctx.entities.length === 0) return [];
      if (!ctx.renderContext) {
        throw new Error("angular-barrel: renderContext is required (provided by runGen)");
      }
      const layout = ctx.renderContext.outputLayout;
      const w = new TsWriter();
      w.header(`// ${GENERATED_HEADER}-angular — ${GENERATED_EDIT_NOTE}`);
      const reExport = (stem: string, pkg: string | undefined): void => {
        w.line(`export * from ${str(specifierFor(layout, pkg, stem))};`);
      };
      const eligible = [...entities].sort((a, b) => a.name.localeCompare(b.name));
      const gens = ctx.generators;
      const configured = (name: string): Generator | undefined =>
        gens?.find((g) => g.name === name && g.target === opts?.target);
      const wants = (name: string, entity: MetaObject, fallback: boolean): boolean => {
        if (gens === undefined) return fallback;
        const g = configured(name);
        return g !== undefined && (g.filter?.(entity) ?? true);
      };
      for (const e of eligible) {
        const pkg = effectivePackage(e);
        // Each line mirrors both its generator's presence in the run and its filter —
        // a re-export of a file that was never emitted is a hard build break in the consumer app.
        if (servesClientTier(e) && wants("angular-service", e, true)) {
          reExport(`${e.name}.service`, pkg);
        }
        if (servesClientTier(e) && wants("angular-record", e, false)) {
          reExport(`${e.name}.record.component`, pkg);
        }
        const namedInput = e.subType === OBJECT_SUBTYPE_VALUE && !e.isAbstract && opts?.inputs?.(e) === true;
        if ((namedInput || hasGeneratedFormTarget(e, ctx.loadedRoot)) && wants("angular-form", e, true)) {
          const outName = namedInput || isOperationInputObject(e, ctx.loadedRoot)
            ? ctx.renderContext.valueObjectEmittedName(e)
            : e.name;
          reExport(`${outName}.form.component`, pkg);
        }
        if (servesClientTier(e) && hasAngularGridSurface(e) && wants("angular-grid", e, true)) {
          reExport(`${e.name}.grid.component`, pkg);
        }
      }
      return {
        path: "index.ts",
        content: w.toString(),
      };
    }),
  };
  if (opts?.target) generator.target = opts.target;
  return generator;
} as GeneratorFactory<AngularBarrelOpts | void>;
