import type { MetaObject } from "@metaobjectsdev/metadata";
import {
  oncePerRun,
  type Generator,
  type GeneratorFactory,
  packageToPath,
  servesClientTier,
  effectivePackage,
} from "@metaobjectsdev/codegen-ts";
import { hasGeneratedFormTarget, isOperationInputObject } from "@metaobjectsdev/codegen-ts/templates/form-whole";
import {
  GENERATED_HEADER,
  GENERATED_EDIT_NOTE,
  str,
  TsWriter,
} from "@metaobjectsdev/codegen-ts";
import { LAYOUT_SUBTYPE_DATA_GRID } from "@metaobjectsdev/metadata";

export interface AngularBarrelOpts {
  target?: string;
}

function specifierFor(layout: string, pkg: string | undefined, stem: string): string {
  if (layout === "flat") return `./${stem}`;
  const dir = packageToPath(pkg);
  return dir === "" ? `./${stem}` : `./${dir}/${stem}`;
}

function hasDataGridLayout(entity: MetaObject): boolean {
  return entity.layouts().some((l) => l.subType === LAYOUT_SUBTYPE_DATA_GRID);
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
      for (const e of eligible) {
        const pkg = effectivePackage(e);
        // Each line mirrors its generator's filter exactly — a re-export of a file
        // that was never emitted is a hard build break in the consumer app.
        if (servesClientTier(e)) {
          reExport(`${e.name}.service`, pkg);
          reExport(`${e.name}.record.component`, pkg);
        }
        if (hasGeneratedFormTarget(e, ctx.loadedRoot)) {
          const outName = isOperationInputObject(e, ctx.loadedRoot)
            ? ctx.renderContext.valueObjectEmittedName(e)
            : e.name;
          reExport(`${outName}.form.component`, pkg);
        }
        if (servesClientTier(e) && hasDataGridLayout(e)) {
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
