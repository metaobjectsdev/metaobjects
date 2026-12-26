import { oncePerRun, type Generator, type GeneratorFactory } from "../generator.js";
import { renderBarrel } from "../templates/barrel.js";
import { effectivePackage } from "../docs-paths.js";
import { isProvidedValueObject } from "../enum-import.js";
import { claimBarrelNames } from "../naming/name-claims.js";

export interface BarrelOpts {
  target?: string;
}

export const barrel = function barrel(opts?: BarrelOpts): Generator {
  const generator: Generator = {
    name: "barrel",
    generate: oncePerRun(async (entities, ctx) => {
      // A model with no emitted entity has nothing to re-export.
      const emitted = entities.filter((e) => !isProvidedValueObject(e));
      if (ctx.entities.length === 0 || emitted.length === 0) return [];
      // every name the barrel re-exports lives in its one namespace.
      for (const e of emitted) claimBarrelNames(ctx, e);
      return {
      path: "index.ts",
      content: renderBarrel(
          emitted.map((e) => ({ name: e.name, package: effectivePackage(e) })),
          ctx.renderContext!.extStyle,
          ctx.renderContext!.selfTarget,
          ctx.renderContext!.entityModuleTarget,
        ),
      };
    }),
  };
  if (opts?.target) {
    generator.target = opts.target;
  }
  return generator;
} as GeneratorFactory<BarrelOpts>;
