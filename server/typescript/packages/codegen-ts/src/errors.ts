// Typed errors for codegen-ts.

/**
 * A Drizzle table cannot express an index the model declares on this dialect (for example a TPH
 * subtype's unique key on MySQL, which has no partial indexes). Generator-level refusal; not a
 * cross-port loader code and not listed in `fixtures/conformance/ERROR-CODES.json`.
 */
export const ERR_DRIZZLE_UNSUPPORTED_INDEX = "ERR_DRIZZLE_UNSUPPORTED_INDEX";

export const CODEGEN_ERROR_CODES = [
  ERR_DRIZZLE_UNSUPPORTED_INDEX,
] as const;
export type CodegenErrorCode = (typeof CODEGEN_ERROR_CODES)[number];

/** A generator refuses the loaded model: the author has to change the model, not the tool. */
export class CodegenError extends Error {
  readonly file?: string;
  readonly code?: string;
  constructor(message: string, opts?: { file?: string; code?: string }) {
    super(message);
    this.name = "CodegenError";
    if (opts?.file !== undefined) this.file = opts.file;
    if (opts?.code !== undefined) this.code = opts.code;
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
