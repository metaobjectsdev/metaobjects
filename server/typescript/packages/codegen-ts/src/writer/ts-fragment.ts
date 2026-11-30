// What a TypeScript template passes between functions when a piece of code carries its own
// imports (ADR-0063): a fragment is text plus the import symbols that text needs, and
// `TsWriter` collects those imports when the fragment is written. Nothing here prints; a
// fragment has no layout of its own, so it is only ever laid out by a writer.

/** One imported symbol: the name to write, where it comes from and how it is imported. */
export class TsImport {
  constructor(
    /** The local name the code uses. */
    readonly local: string,
    /** The module imported from. */
    readonly from: string,
    readonly typeOnly: boolean = false,
    /** The exported name when it differs from `local` (`import { exported as local }`). */
    readonly exported: string = local,
  ) {}

  /** The text a use of the symbol writes. */
  toString(): string {
    return this.local;
  }
}

/** `import { name } from "from"`: a value import. */
export const importName = (name: string, from: string, as: string = name): TsImport => new TsImport(as, from, false, name);

/** `import type { name } from "from"`: a type-only import. */
export const importType = (name: string, from: string, as: string = name): TsImport => new TsImport(as, from, true, name);

/** Imports that print nothing: attaches the imports a block of already-written text needs. */
export class Needs {
  constructor(readonly imports: readonly TsImport[]) {}
}

/**
 * A composed fragment: text, import symbols, nested fragments and writer pieces, in order.
 * An array inside it is concatenated.
 */
export class Frag {
  constructor(readonly parts: readonly unknown[]) {}

  /**
   * A fragment has no text until a writer lays it out, so turning one into a string (a
   * template literal, `+`, `join`) is refused here rather than writing `[object Object]` into
   * the generated file. ts-poet's `Code` printed itself, so a generator written against 1.2
   * that interpolates an engine fragment lands here.
   */
  toString(): string {
    throw new Error(
      "ERR_FRAG_AS_TEXT: a code fragment (Frag) was turned into a string, which would write " +
        "\"[object Object]\" into the generated file. Splice it into frag(...) or joinFrags(...), " +
        "or write it with a TsWriter (w.line(..., f), w.fragment(f)); to read one fragment's text, " +
        "use new TsWriter().fragment(f).toString().",
    );
  }
}

/** A fragment of the parts given, in order. */
export const frag = (...parts: readonly unknown[]): Frag => new Frag(parts);

/** The fragments joined by `on`. */
export function joinFrags(items: readonly unknown[], on = ""): Frag {
  const parts: unknown[] = [];
  items.forEach((item, n) => {
    if (n > 0) parts.push(on);
    parts.push(item);
  });
  return new Frag(parts);
}
