import type { MetaObject } from "@metaobjectsdev/metadata";
import { perEntity, type EmittedFile, type GenContext, type Generator, type GeneratorFactory } from "../generator.js";
import { EntityFileWriter, type EntityFileWriterClass } from "../templates/entity-file.js";
import { renderSharedEnumsFile, SHARED_ENUMS_BASENAME } from "../templates/enums-file.js";
import { DEFAULT_OUTPUT_LAYOUT, entityOutputPath } from "../import-path.js";
import { isAbstract } from "../instance-artifacts.js";
import { isProvidedValueObject } from "../enum-import.js";
import { effectivePackage } from "../docs-paths.js";
import { claimModuleNames } from "../naming/name-claims.js";

export interface EntityFileOpts {
  filter?: (entity: MetaObject) => boolean;
  target?: string;
  /**
   * Whether generated entity files include the Fastify-flavored
   * `<Entity>FilterAllowlist` + `<Entity>SortAllowlist` blocks (and the
   * `@metaobjectsdev/runtime-ts/drizzle-fastify` type-only imports they
   * require). Default `true` for back-compat.
   *
   * Set to `false` for Worker/Lambda-style consumers that don't mount
   * Fastify-style server routes — the generated entity file then has no
   * `runtime-ts/drizzle-fastify` imports at all and `@metaobjectsdev/runtime-ts`
   * can be omitted from the consumer's dependency tree.
   *
   * The client-side `<Entity>Filter` type is always emitted — it's a pure
   * client-side type with no runtime-ts dependency.
   */
  allowlists?: boolean;
  /**
   * The composer: `EntityFileWriter`, or a subclass that overrides one method per section it
   * changes (spec/code-writer.md, "Extension by subclassing").
   */
  writer?: EntityFileWriterClass;
}

export const entityFile = function entityFile(opts?: EntityFileOpts): Generator {
  const allowlists = opts?.allowlists ?? true;
  const Writer = opts?.writer ?? EntityFileWriter;
  const perEntityEmit = perEntity(async (entity, ctx) => {
    if (!ctx.renderContext) {
      throw new Error("entity-file: renderContext is required (provided by runGen)");
    }
    // Abstract entities contribute shape only. When emitAbstractShapes is off
    // (cross-port knob; default on) the entity-file generator emits nothing for
    // them. Instance/write generators skip abstract unconditionally elsewhere.
    if (isAbstract(entity) && !ctx.renderContext.emitAbstractShapes) {
      return [];
    }
    // FR-019 / ADR-0026: a @provided value object is supplied by external code;
    // emit no file or type declaration for it.
    if (isProvidedValueObject(entity)) {
      return [];
    }
    // The module's file name and its type name are claimed in its directory; two
    // objects emitting one name there are refused, naming both. Nothing is renamed.
    claimModuleNames(ctx, entity);
    return {
      path: entityOutputPath(ctx.config.outputLayout ?? DEFAULT_OUTPUT_LAYOUT, effectivePackage(entity), `${entity.name}.ts`),
      content: new Writer(entity, ctx.renderContext, { allowlists }).compose().toString(),
    };
  });

  const generator: Generator = {
    name: "entity-file",
    // A `writer` that overrides the validators section writes its own schemas, so it is not taken
    // to declare the ones with nulls.
    provides: { entityModule: true, createBody: EntityFileWriter.writesCreateBody(Writer) },
    generate: async (ctx: GenContext): Promise<EmittedFile[]> => {
      const files = await perEntityEmit(ctx);
      // FR-019: emit the shared-enums module ONCE per run, into the entity-module
      // target root. Returns null (no file) when the model uses no materialized
      // shared enums — keeping the inline-enum default byte-identical (no new file).
      // FR-023 §11.1 item 2: `select` (never `ctx.matches` — this renders from the
      // WHOLE root, not this generator's filtered subset) excludes an enum used
      // only by an imported, out-of-scope entity.
      const sharedEnums = renderSharedEnumsFile(
        ctx.loadedRoot,
        ctx.select !== undefined ? { select: ctx.select } : undefined,
      );
      if (sharedEnums !== null) {
        files.push({
          path: `${SHARED_ENUMS_BASENAME}.ts`,
          content: sharedEnums,
        });
      }
      return files;
    },
  };
  if (opts?.filter) {
    generator.filter = opts.filter;
  }
  if (opts?.target) {
    generator.target = opts.target;
  }
  return generator;
} as GeneratorFactory<EntityFileOpts>;
