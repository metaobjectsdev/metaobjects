// Typed errors for codegen-ts.

/** A generator refuses the loaded model: the author has to change the model, not the tool. */
export class CodegenError extends Error {
  readonly file?: string;
  constructor(message: string, opts?: { file?: string }) {
    super(message);
    this.name = "CodegenError";
    if (opts?.file !== undefined) this.file = opts.file;
  }
}

/**
 * The error types that say "this model cannot be generated from". Matched by `name` and not by
 * `instanceof`: a linked or global `meta` beside a project's own copy gives the same class two
 * identities, and `instanceof` is then false for a real refusal.
 */
const MODEL_REFUSALS: ReadonlySet<string> = new Set([
  "CodegenError",
  "ContractEmitError",
  "CubeModelError",
  "PrismaSchemaError",
  // Thrown by the metadata package while a generator reads the model.
  "AppendOnlyError",
  "M2MDerivationError",
  "MetaModelError",
  "TenancyError",
]);

/**
 * True when `err`, or an error it wraps as its `cause`, is a refusal of the model. Anything else
 * (a bug in a generator, a missing setting) says nothing about the model.
 */
export function isModelRefusal(err: unknown): boolean {
  const seen = new Set<unknown>();
  for (let e = err; e instanceof Error && !seen.has(e); e = e.cause) {
    if (MODEL_REFUSALS.has(e.name)) return true;
    seen.add(e);
  }
  return false;
}
