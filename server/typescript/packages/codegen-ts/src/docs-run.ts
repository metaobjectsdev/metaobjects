// The facts the documentation pages of one run must agree on (ADR-0034 Amendment 9).
//
// Documentation is written by generators the project lists, like every other output. The runner
// states what they must agree on once, per target, and hands it to each on `ctx.docs`: today the
// schema `agent/schema.md` describes, computed by the caller that owns the schema builder
// (`meta gen` and `meta verify --codegen`), which codegen-ts cannot import.
//
// ENGINE: a model of the run, not emitted text, so an owned docs generator keeps reading it
// from the package.
import type { AgentSchemaInput } from "./generators/agent-schema-input.js";

/**
 * The target every documentation generator writes to unless its `target` option names
 * another. A run that lists one while `targets` declares no such entry is refused, naming the
 * generator: documentation is never written into the code's output directory by default.
 */
export const DOCS_TARGET_NAME = "docs";

/** `ctx.docs`: what the documentation generators in one target must agree on. */
export interface DocsRunFacts {
  /**
   * The physical schema for `agent/schema.md`, built on first call by the caller that owns
   * the schema builder, with the project's dialect and column naming. Undefined when the
   * caller supplied none (a programmatic `runGen()`), or when the schema cannot be described
   * truthfully, in which case the caller has said why.
   */
  readonly agentSchema?: () => AgentSchemaInput | undefined;
}

/** The facts for the generators that write into one target. */
export function docsRunFacts(agentSchema: (() => AgentSchemaInput | undefined) | undefined): DocsRunFacts {
  return { ...(agentSchema !== undefined && { agentSchema }) };
}

/**
 * Memoize a schema builder so it runs at most once per run, on first demand. `agentDocsFile()`
 * and every generator that builds the docs view (`docsSiteFile()`, a view-scoped template) ask,
 * so a run with a dialect and any one of them may build the schema and print the reasons one
 * could not be built. A run that lists none of them never builds it.
 */
export function onceAgentSchema(
  build: () => AgentSchemaInput | undefined,
): () => AgentSchemaInput | undefined {
  let done = false;
  let value: AgentSchemaInput | undefined;
  return () => {
    if (!done) {
      value = build();
      done = true;
    }
    return value;
  };
}
