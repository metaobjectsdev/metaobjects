import { relative, isAbsolute } from "node:path";
import type { LoaderError } from "@metaobjectsdev/metadata";

/**
 * The trailing advice on every unknown-attribute warning `meta gen` prints. `meta verify`
 * and `meta gen --strict` are the strict doors (ADR-0023); a plain `gen` stays lenient.
 */
export const UNKNOWN_ATTR_GEN_ADVICE =
  "meta gen loads leniently and generated anyway, but `meta verify` rejects this metadata " +
  "(ADR-0023): fix or remove the attribute or the value — a typo'd attribute (`isAbstrakt`, " +
  "`@requird`) or a stray unquoted comma part (`hello, world`) is dropped silently and changes " +
  "what is generated. `meta gen --strict` stops the run instead.";

/** What `meta gen --strict` adds when the strict load rejects the model. Nothing was written. */
export const STRICT_GEN_HINT =
  "meta gen --strict loads strictly, as `meta verify` does (ADR-0023): every authored @attr must " +
  "be declared, and nothing was written. Fix: register the attr on a metadata provider, OR move " +
  "arbitrary author-supplied properties into an `attr.properties` bag, OR drop `--strict`.";

/**
 * `meta gen`'s unknown-attribute warnings: one line per ADR-0023 finding a STRICT load of
 * the same collection raises (`loadMemoryWithFindings`), naming the attribute, the node and
 * the file. Empty when the model is clean; the caller prints {@link UNKNOWN_ATTR_GEN_ADVICE}
 * once after them.
 *
 * `gen` itself keeps loading leniently and keeps its exit code; this only ends the silence
 * between it and `meta verify`, which fails on the very same file. Files are printed
 * relative to `projectRoot` when the loader recorded an absolute path.
 */
export function unknownAttrWarnings(
  findings: readonly (Error & LoaderError)[],
  projectRoot: string,
): string[] {
  return findings.map((f) => {
    const source = f.source as { files?: readonly string[]; jsonPath?: string };
    const files = (source.files ?? [])
      .filter((p) => p.length > 0)
      .map((p) => (isAbsolute(p) ? relative(projectRoot, p) : p));
    const where = [
      files.length > 0 ? files.join(", ") : undefined,
      source.jsonPath !== undefined && source.jsonPath.length > 0 ? `at ${source.jsonPath}` : undefined,
    ].filter((w): w is string => w !== undefined).join(" ");
    const head = `${f.code}: ${f.message}`;
    return where.length > 0 ? `${head}\n  in ${where}` : head;
  });
}
