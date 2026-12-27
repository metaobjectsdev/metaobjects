// ADR-0034 scaffold-and-own — locate + read the copyable reference generators that
// live (as raw source assets) in `src/reference/*.ts`. `meta init` reads them through
// here and writes them into the consumer's repo (e.g. `codegen/generators/*.ts`), which
// the consumer then OWNS. The templates import only `@metaobjectsdev/codegen-ts` (the
// stable engine), so a copied file works verbatim with no rewriting.
//
// The reference files are excluded from the tsc build (they are scaffold assets, not
// package source — see tsconfig.json). They ship to npm via the package `files: ["src"]`
// entry, so they are present at `<pkg>/src/reference/*.ts` in a published install.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Basenames (no extension) of the copyable reference generators shipped in `src/reference/`. */
export const REFERENCE_GENERATOR_NAMES = [
  "entity", "queries", "routes", "routes-hono", "barrel", "names",
  // The rules names (ADR-0067 layer 0): the file's shape is the adopter's, while the walk that
  // derives states, commands and permission names stays engine, shared with `meta verify`.
  "rules-names",
  // The contract types (ADR-0067 layer 1): the modules' shape is the adopter's, while which objects,
  // values and operations are covered stays the engine walk.
  "contract-types",
  // The contracts with no run-time dependency: the modules' shape is the adopter's, while which
  // objects are covered stays packaged.
  "plain-contracts",
  // The service layer and its Fastify and Hono transports (ADR-0067 layers 4 and 5): the operations'
  // and the routes' shape is the adopter's, while which entities get operations stays the engine walk.
  "service", "service-routes", "service-routes-hono",
  // The API client: a typed fetch client per api.operational over the routes the service serves;
  // which operations it calls, at which method and path, stays the engine walk.
  "api-client",
  // The report export (`?format=csv|json|xml` on a served report): which reports get a module, the
  // column list and the CSV/XML writers, handed over as one file.
  "report-export",
  // The prompt tier (ADR-0034 Amendment 3): an adopter owns WHICH prompts get a module and
  // where it lands, and (Amendment 8) the `render*` composer that writes the module.
  "prompt-render", "output-parser", "extractor", "output-prompt", "render-helper",
  // The requirement-test stubs: ONE file holding the generator and the default stub
  // renderer, because the stub text is what an application is most likely to change. The
  // requirement walk, each test's identity and the claim digest are engine, shared with
  // `meta verify`.
  "requirement-tests",
  // The generated HTTP security test suite (ADR-0066 Amendment 1): 401/403/granted per
  // guarded route, limit_too_large above maxLimit, and route inventory against the adopter's
  // harness file. The route/case plan stays engine, gated cross-port.
  "security-tests",
  // The write hook that records who changed what in the `audit` library's table. The walk, which
  // refuses an audit table generated code could change, stays engine.
  "audit-events",
  // The policy the generated services and routes ask, answered from the `iam` library's tables,
  // and the list of every permission the model asks about. The walk stays engine.
  "iam-policy",
  // The Cube exporter (FR-044 Plan 4): which entities get a cube, the file layout and the YAML,
  // with `buildCubeModel` and `renderCubeYaml` handed over beside it.
  "cube-model",
  // The Prisma schema (#479): which objects get a model, the file layout and the blocks above
  // the models, with `buildPrismaSchema` and the renderers handed over beside it.
  "prisma-schema",
  "node-sqlite-queries",
  "schema-module",
  // The contract emitters (FR-022): which objects get a schema or a route in the document, and where
  // the files land, with the field mapping and the document builder handed over beside them.
  "contract-schema", "openapi",
  // The stored-procedure / table-function wrapper and the LLM-call trace helper.
  "callable", "trace-helper",
  // The publisher's shared-model artifact: which source files may contribute and which version
  // is published, with the artifact builder (`buildSharedModel`, `renderSharedModelFiles`)
  // handed over beside it. A consumer's `meta deps sync` verifies what it publishes.
  "shared-model",
  // The documentation generators (ADR-0034 Amendments 7 to 9). Each decides which nodes get a
  // page, where it lands and how the index is laid out; the page payloads and renderers are
  // handed over beside it. They run like every other generator: listed in `generators`,
  // written by `meta gen` into the `docs` target. (`docs-site` has no reference: its builder
  // stays packaged, and `meta eject docs-site` copies the site's templates and assets.)
  "api-docs", "requirements", "agent-docs", "metamodel-docs", "screen-map",
] as const;
export type ReferenceGeneratorName = (typeof REFERENCE_GENERATOR_NAMES)[number];

/** A directory is a reference root iff it holds the first template the reader was told to expect. */
function isReferenceRoot(dir: string, sentinel: string): boolean {
  return existsSync(join(dir, `${sentinel}.ts`));
}

/**
 * FR-040 §4.1 — build a reference-template reader for ONE package. `moduleUrl` is the
 * calling module's `import.meta.url`, so each package resolves its OWN `src/reference/`.
 * `names[0]` is the sentinel that identifies the directory.
 *
 * Works in dev (module runs from `src/`, templates at `./reference/`) and in a published
 * install (module runs from `dist/`, templates at `../src/reference/`, since `src/` ships
 * alongside `dist/`). Walks up checking both layouts at each level.
 */
export function makeReferenceReader(moduleUrl: string, names: readonly [string, ...string[]]) {
  // A non-empty tuple type, so `names[0]` is `string` outright — this used to need a
  // runtime empty-check plus a re-bound const, because `noUncheckedIndexedAccess`
  // narrowing does not survive into the closures below. Every call site already passes
  // an `as const` tuple or an array literal, so the type costs nothing and deletes both.
  const sentinel: string = names[0];

  function resolveReferenceRoot(): string {
    let dir = dirname(fileURLToPath(moduleUrl));
    for (let i = 0; i < 8; i++) {
      for (const candidate of [join(dir, "reference"), join(dir, "src", "reference")]) {
        if (isReferenceRoot(candidate, sentinel)) return candidate;
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    throw new Error(
      "reference templates not found — looked for `reference/` and `src/reference/` " +
        `walking up from ${dir}.`,
    );
  }

  return {
    resolveReferenceRoot,
    /**
     * Read one template by name. The name is checked against `names` FIRST: this is a
     * public export, so `name` is an untrusted `string` at runtime (the per-package
     * wrappers narrow to a literal union, but types are erased). Without the check it
     * interpolates straight into a path, so any caller threading a CLI argument through
     * reads whatever file the string points at. The allowlist is already a parameter —
     * enforcing it here makes the guarantee structural instead of something every call
     * site has to remember, and it is the reason `meta eject` needs no check of its own.
     */
    readReferenceTemplate: (name: string): string => {
      if (!names.includes(name)) {
        throw new Error(
          `unknown reference template "${name}". Available: ${names.join(", ")}.`,
        );
      }
      return readFileSync(join(resolveReferenceRoot(), `${name}.ts`), "utf8");
    },
  };
}

// This package's own reader — the back-compatible named exports `meta init` uses.
const ownReader = makeReferenceReader(import.meta.url, REFERENCE_GENERATOR_NAMES);

/** Resolve the `src/reference/` directory holding this package's reference generators. */
export function resolveReferenceRoot(): string {
  return ownReader.resolveReferenceRoot();
}

/** Read the raw source of one reference generator (e.g. `"entity"` → the text of `entity.ts`). */
export function readReferenceTemplate(name: ReferenceGeneratorName): string {
  return ownReader.readReferenceTemplate(name);
}
