import type { MetaData } from "@metaobjectsdev/metadata";
import { isMetaObject, type MetaObject } from "@metaobjectsdev/metadata";
import type { EmittedFile, GenContext, Generator } from "../generator.js";
import { packageToPath } from "../import-path.js";
import { NAMES_FILE_SUFFIX } from "../constants.js";
import { toPascalCase } from "../naming.js";
import { namesFileTaken, rulesNamesOf, systemJobsOf, systemResourcesOf, warnUnplacedOperations } from "../rules-walk.js";
import { renderRulesNames, renderSystemJobs, renderSystemResources } from "../templates/rules-names.js";

/**
 * `rules.names.ts`: the rules names of one metadata package (ADR-0067 §1, layer 0) — its
 * lifecycles' states and transitions, its derived commands, its declared operations, and the
 * permissions and business errors they name — as constants a hand-written body, policy or
 * grant table imports instead of a string literal.
 *
 * The built-in twin of `src/reference/rules-names.ts` (ADR-0034 scaffold-and-own); the
 * reference-byte-identical gate holds the two to the same output.
 *
 * A SEPARATE generator, never a branch inside an existing one: a model with no rules vocabulary
 * gets no file from it, and no existing generator's output moves (`fixtures/codegen-noop/rules`).
 */
export interface RulesNamesFileOpts {
  /** Narrow which entities' lifecycles and operations are written. ANDed with the generator's own
   *  gates, so it can only narrow. An operation with no target that can be derived goes with its
   *  package: a filtered entry writes it only when the filter keeps an object of that package, and
   *  the run warns, naming it, when no entry writes it. */
  filter?: (entity: MetaObject) => boolean;
  /** Named output target, as on every other generator. */
  target?: string;
}

export function rulesNamesFile(opts?: RulesNamesFileOpts): Generator {
  const generator: Generator = {
    name: "rules-names",
    generate: (ctx: GenContext): EmittedFile[] => {
      const matches = (obj: MetaData): boolean => isMetaObject(obj) && ctx.matches(obj);
      warnUnplacedOperations(ctx, generator);
      const walkOpts = { matches, filtered: opts?.filter !== undefined };
      const rulesFiles = rulesNamesOf(ctx.loadedRoot, walkOpts).map((pkg) => {
        // One file per PACKAGE, under the package's directory in either layout: under the flat
        // layout two packages would otherwise both write `rules.names.ts`. The `.names.ts`
        // suffix is what makes `meta verify --codegen` hold it fail-closed, like `<Entity>.names.ts`.
        const dir = packageToPath(pkg.package);
        const file = `rules${NAMES_FILE_SUFFIX}`;
        return { path: dir === "" ? file : `${dir}/${file}`, content: renderRulesNames(pkg) };
      });
      const jobFiles = systemJobsOf(ctx.loadedRoot, walkOpts).map((sys) => {
        const dir = packageToPath(sys.package);
        const file = `${toPascalCase(sys.system)}Jobs${NAMES_FILE_SUFFIX}`;
        return { path: dir === "" ? file : `${dir}/${file}`, content: renderSystemJobs(sys) };
      });
      const resourceFiles = systemResourcesOf(ctx.loadedRoot, walkOpts).flatMap((sys) => {
        const dir = packageToPath(sys.package);
        const stem = `${toPascalCase(sys.system)}Resources`;
        if (namesFileTaken(ctx, sys.package, stem, `the resources of system "${sys.system}"`)) return [];
        const file = `${stem}${NAMES_FILE_SUFFIX}`;
        return [{ path: dir === "" ? file : `${dir}/${file}`, content: renderSystemResources(sys) }];
      });
      return [...rulesFiles, ...jobFiles, ...resourceFiles];
    },
  };
  if (opts?.filter) generator.filter = opts.filter;
  if (opts?.target) generator.target = opts.target;
  return generator;
}
