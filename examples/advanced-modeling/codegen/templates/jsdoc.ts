import {
  DOC_ATTR_ALIASES,
  DOC_ATTR_DEPRECATED,
  DOC_ATTR_DESCRIPTION,
  DOC_ATTR_REPLACED_BY,
  DOC_ATTR_SEE_ALSO,
  DOC_ATTR_TITLE,
} from "@metaobjectsdev/metadata";
import { TsWriter } from "@metaobjectsdev/codegen-ts/engine";

export interface DocAttrs {
  description?: string;
  title?: string;
  /** Internal-only; NEVER emitted by this helper (D5 contract). */
  notes?: string;
  deprecated?: string;
  replacedBy?: string;
  seeAlso?: string[];
  aliases?: string[];
}

/**
 * The lines of the JSDoc block for the seven doc common attrs, or `[]` when no relevant attr is
 * set. `notes` is intentionally NEVER emitted — it is the internal-only rationale slot per the
 * Documentation Provider design (D5). One body line and no tags is the one-line `/** … *\/`
 * form; otherwise a block, with an empty ` *` line between the body and the tags.
 */
export function jsDocLines(attrs: DocAttrs): string[] {
  const bodyLines: string[] = [];

  // Description (primary text), falling back to title-only if no description.
  if (attrs.description) {
    bodyLines.push(...attrs.description.split(/\r\n?|\n/));
  } else if (attrs.title) {
    bodyLines.push(attrs.title);
  }

  // Tags
  const tagLines: string[] = [];
  if (attrs.deprecated !== undefined) {
    const replaced = attrs.replacedBy ? ` Replaced by ${attrs.replacedBy}.` : "";
    tagLines.push(`@deprecated ${attrs.deprecated}${replaced}`);
  }
  for (const url of attrs.seeAlso ?? []) tagLines.push(`@see ${url}`);
  for (const alias of attrs.aliases ?? []) tagLines.push(`@alias ${alias}`);

  if (bodyLines.length === 0 && tagLines.length === 0) return [];

  // One-line shorthand: single body line + no tags
  if (bodyLines.length === 1 && tagLines.length === 0) {
    return [`/** ${bodyLines[0]} */`];
  }

  const out: string[] = ["/**"];
  for (const line of bodyLines) out.push(line === "" ? " *" : ` * ${line}`);
  if (bodyLines.length > 0 && tagLines.length > 0) out.push(" *");
  for (const line of tagLines) out.push(` * ${line}`);
  out.push(" */");
  return out;
}

/** Write a node's JSDoc block (nothing when it has no doc attrs), one line at a time. */
export function writeDocsFor(w: TsWriter, node: { attr: (n: string) => unknown }): void {
  for (const l of jsDocLines(readDocAttrs(node))) w.commentLine(l);
}

/**
 * The block as text, for a template still built from `code` fragments: laid out by the writer,
 * with no final line break. Returns "" if no relevant attrs are set.
 */
export function renderJsDocBlock(attrs: DocAttrs): string {
  const w = new TsWriter();
  for (const l of jsDocLines(attrs)) w.commentLine(l);
  return w.toString().trimEnd();
}

/** Read the seven doc attrs from a MetaData node's `.attrs()` (effective). */
export function readDocAttrs(node: { attr: (n: string) => unknown }): DocAttrs {
  const str = (v: unknown): string | undefined =>
    typeof v === "string" ? v : undefined;
  const arr = (v: unknown): string[] | undefined =>
    Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : undefined;

  const description = str(node.attr(DOC_ATTR_DESCRIPTION));
  const title = str(node.attr(DOC_ATTR_TITLE));
  const deprecated = str(node.attr(DOC_ATTR_DEPRECATED));
  const replacedBy = str(node.attr(DOC_ATTR_REPLACED_BY));
  const seeAlso = arr(node.attr(DOC_ATTR_SEE_ALSO));
  const aliases = arr(node.attr(DOC_ATTR_ALIASES));
  // notes intentionally NOT read here — codegen consumers should never receive it
  return {
    ...(description !== undefined && { description }),
    ...(title !== undefined && { title }),
    ...(deprecated !== undefined && { deprecated }),
    ...(replacedBy !== undefined && { replacedBy }),
    ...(seeAlso !== undefined && { seeAlso }),
    ...(aliases !== undefined && { aliases }),
  };
}

/** Convenience: `renderJsDocBlock(readDocAttrs(node))`. Returns "" if no doc attrs. */
export function renderDocsFor(node: { attr: (n: string) => unknown }): string {
  return renderJsDocBlock(readDocAttrs(node));
}
