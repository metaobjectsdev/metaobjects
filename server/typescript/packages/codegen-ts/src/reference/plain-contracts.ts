// REFERENCE TEMPLATE — copy this into your repo (e.g. codegen/generators/plain-contracts.ts) and own it.
// Then import it LOCALLY in metaobjects.config.ts:
//   import { plainContracts } from "./codegen/generators/plain-contracts.js";
//
// RUNTIME: this file executes under whatever runs `meta gen`, and the published CLI's
// shebang is `#!/usr/bin/env node` — so it runs under NODE even in a Bun project. Do not
// reach for `Bun.*` globals here; use `node:` builtins instead.
// targets:       the emit step. Replace the renderers in `../templates/plain-contracts.js` to change
//                a module's SHAPE; keep `plainContractObjects` so which objects are covered stays
//                the packaged walk.
// use-when:      the package you ship may not take a run-time dependency, and still has to check
//                the JSON it is given.
// emits:         <Name>.plain.ts per entity, projection, value object and discriminator base (an
//                interface and a parse<Name>() per shape), plain-contracts.ts (the readers they
//                share) and, when objects share an enum, enums.plain.ts at the target root. No file
//                imports a package.
// customize:     name the members that travel as null with `nullable` and `nullableItems`; route
//                the layer to its own package with `target`.
// composes-with: any generator: its file names are its own.
//
// A SEPARATE generator, never a branch inside the entity generator: a project that does not list
// it sees no change (fixtures/codegen-noop/rules).
import {
  DEFAULT_OUTPUT_LAYOUT,
  PLAIN_CONTRACT_ENUMS_FILE,
  PLAIN_CONTRACT_READERS_FILE,
  claimModuleNames,
  plainContractObjects,
  plainContractPath,
  type EmittedFile,
  type GenContext,
  type Generator,
} from "@metaobjectsdev/codegen-ts/engine";
import {
  plainNulls,
  plainSharedEnums,
  renderPlainContract,
  renderPlainContractReaders,
  renderPlainEnums,
} from "../templates/plain-contracts.js";
import { isMetaObject, type MetaData, type MetaObject } from "@metaobjectsdev/metadata";

export interface PlainContractsFileOpts {
  /** Narrow which objects are covered. ANDed with the generator's own gates, so it can only
   *  narrow; what a covered object refers to is always written with it. */
  filter?: (entity: MetaObject) => boolean;
  /** Named output target, as on every other generator. */
  target?: string;
  /** Members sent as null rather than left out, as `Object.member` (or `pkg::Object.member`): the
   *  member is always there, typed `T | null`, and a parser reads a missing one as null. */
  nullable?: readonly string[];
  /** Arrays whose elements may be null, as `Object.member`. */
  nullableItems?: readonly string[];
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
      // Checked against the whole model, so narrowing a run never turns a right option into an error.
      const nulls = plainNulls(plainContractObjects(ctx.loadedRoot), opts?.nullable ?? [], opts?.nullableItems ?? []);
      const objects = plainContractObjects(ctx.loadedRoot, { matches });
      if (objects.length === 0) return [];

      const files: EmittedFile[] = objects.map((obj) => {
        claimModuleNames(ctx, obj);
        return { path: plainContractPath(layout, obj), content: renderPlainContract(obj, rc, nulls) };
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
