import { isMetaObject, type MetaData, type MetaObject } from "@metaobjectsdev/metadata";
import type { EmittedFile, GenContext, Generator } from "../generator.js";
import {
  PLAIN_CONTRACT_ENUMS_FILE,
  PLAIN_CONTRACT_READERS_FILE,
  plainContractObjects,
  plainContractPath,
} from "../contract-walk.js";
import { DEFAULT_OUTPUT_LAYOUT } from "../import-path.js";
import { claimModuleNames } from "../naming/name-claims.js";
import {
  plainSharedEnums,
  renderPlainContract,
  renderPlainContractReaders,
  renderPlainEnums,
} from "../templates/plain-contracts.js";

/**
 * The contracts with no run-time dependency: a TypeScript interface and a `parse<Name>()` per
 * shape, for a package that may not add a validation library to what it ships.
 *
 * Writes, beside where the entity generator writes `<Name>.ts`:
 *   - `<Name>.plain.ts` for each entity (with a store or without), projection, value object and
 *     discriminator base: `<Name>`, for an entity `<Name>Create` and `<Name>Patch`, and for a
 *     value object `<Name>Create`, the shape it is sent in;
 *   - `plain-contracts.ts` at the target root: the readers they share;
 *   - `enums.plain.ts` at the target root, when objects share an enum.
 * The rules are the ones the Zod schemas enforce. Every import is of another generated file.
 *
 * The built-in twin of `src/reference/plain-contracts.ts` (ADR-0034 scaffold-and-own); the
 * reference-byte-identical gate holds the two to the same output.
 */
export interface PlainContractsFileOpts {
  /** Narrow which objects are covered. ANDed with the generator's own gates, so it can only
   *  narrow; what a covered object refers to is always written with it. */
  filter?: (entity: MetaObject) => boolean;
  /** Named output target, as on every other generator. */
  target?: string;
}

export function plainContracts(opts?: PlainContractsFileOpts): Generator {
  const generator: Generator = {
    name: "plain-contracts",
    generate: (ctx: GenContext): EmittedFile[] => {
      const rc = ctx.renderContext;
      if (!rc) throw new Error("plain-contracts: renderContext is required (provided by runGen)");
      const layout = ctx.config.outputLayout ?? DEFAULT_OUTPUT_LAYOUT;
      const matches = (obj: MetaData): boolean =>
        isMetaObject(obj) && ctx.matches(obj) && (ctx.selected?.(obj) ?? true);
      const objects = plainContractObjects(ctx.loadedRoot, { matches });
      if (objects.length === 0) return [];

      const files: EmittedFile[] = objects.map((obj) => {
        claimModuleNames(ctx, obj);
        return { path: plainContractPath(layout, obj), content: renderPlainContract(obj, rc) };
      });
      files.push({ path: PLAIN_CONTRACT_READERS_FILE, content: renderPlainContractReaders() });
      const enums = plainSharedEnums(objects);
      if (enums.length > 0) files.push({ path: PLAIN_CONTRACT_ENUMS_FILE, content: renderPlainEnums(enums) });
      return files;
    },
  };
  if (opts?.filter) generator.filter = opts.filter;
  if (opts?.target) generator.target = opts.target;
  return generator;
}
