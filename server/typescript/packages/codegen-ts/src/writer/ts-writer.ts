// The TypeScript dialect of the code writer (ADR-0063; contract: spec/code-writer.md).
//
// Adds what is TypeScript's own: imports collected while the body is written and printed
// first, string quoting, object literals and doc comments. It also accepts fragments
// (`Frag`, `TsImport`: src/writer/ts-fragment.ts), collecting the imports they carry, so a
// template can hand a piece of code to another one together with what it imports.

import { compareCodeUnits } from "../code-unit-order.js";
import { Frag, Needs, TsImport } from "./ts-fragment.js";
import { CodeWriter, type CodeWriterOptions, flat, Group, type Piece, WRITER_ERRORS, WriterError } from "./code-writer.js";

/** A correctly quoted TypeScript string literal. */
export const str = (value: string): string => JSON.stringify(value);

/** An array literal: `[a, b]`. */
export const arr = (items: readonly unknown[]): Group => new Group("[", items as Piece[], "]");

/** A call: `fn(a, b)`. */
export const call = (fn: string, args: readonly unknown[]): Group => new Group(`${fn}(`, args as Piece[], ")");

/**
 * A JSON value as a TypeScript literal: an array or object is a breakable list (an object padded,
 * `{ "k": v }`), and object keys stay quoted, as JSON writes them. Scalars print as JSON does. A
 * fragment inside the value is code, and prints as it is.
 */
export function json(value: unknown): Piece {
  if (value instanceof Frag) return value as unknown as Piece;
  if (Array.isArray(value)) return arr(value.map(json));
  if (value !== null && typeof value === "object") {
    return new Group("{", Object.entries(value).map(([k, v]): Piece => [str(k), ": ", json(v)]), "}", true);
  }
  return JSON.stringify(value) ?? "undefined";
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** An object key: bare when it is an identifier, quoted otherwise. */
export const key = (name: string): string => (IDENTIFIER.test(name) ? name : str(name));

/**
 * The 1.2 string form of a list of members: each one on its own line at `indent`, with the line
 * break BEFORE it rather than after, so the string splices onto the end of an opening line. Kept
 * for the `*Line` helpers an owned 1.2 routes generator still calls; new code writes members.
 */
export function legacyMemberLines(members: readonly string[], indent: string): string {
  if (members.length === 0) return "";
  const w = new CodeWriter({ indent });
  w.block("", () => {
    for (const m of members) w.line(m);
  }, "");
  // The writer ends every line with its break; move the last one to the front.
  const text = w.toString();
  return text.slice(-1) + text.slice(0, -1);
}

/**
 * A code sample for a doc comment (`TsWriter.doc`): the sample's lines, each set in by two indents,
 * the margin JSDoc gives a code block. Lay the sample out with its own writer.
 */
export const docSample = (sample: CodeWriter): string[] =>
  sample.toString().trimEnd().split("\n").map((l) => (l === "" ? "" : `    ${l}`));

/** An object literal under construction; members print in the order they are set. */
export class Props extends Group {
  protected readonly entries: Piece[];
  constructor() {
    const entries: Piece[] = [];
    super("{", entries, "}", true);
    this.entries = entries;
  }
  /** `name: value`. The name is written as given; use `key()` for one that may need quotes. */
  set(name: string, value: unknown): this {
    this.entries.push([name, ": ", value as Piece]);
    return this;
  }
  /** One member per entry of `members`: its name quoted where it must be, its value as `json()` prints it. */
  setAll(members: Readonly<Record<string, unknown>>): this {
    for (const [name, value] of Object.entries(members)) this.set(key(name), json(value));
    return this;
  }
  /** A member written whole: a shorthand `name`, a spread `...rest` or a method. */
  add(member: unknown): this {
    this.entries.push(member as Piece);
    return this;
  }
}

/** A new, empty object literal. */
export const props = (): Props => new Props();

/** One named import, keyed by its local name. */
export interface NamedImport {
  readonly exported: string;
  typeOnly: boolean;
}

/** Everything imported from one module. */
export interface ModuleImports {
  readonly named: Map<string, NamedImport>;
  defaultName?: string;
  readonly namespaces: Set<string>;
  sideEffect: boolean;
}

export interface TsWriterOptions extends CodeWriterOptions {}

/**
 * The TypeScript writer. Like `CodeWriter` it is built to be extended: each section of the
 * file (`writeHeader`, `writeImports`, `writeImport`, `orderModules`) is its own overridable
 * method, and none of them is a stability contract.
 */
export class TsWriter extends CodeWriter {
  protected readonly modules = new Map<string, ModuleImports>();
  /** Local name -> the module it was imported from, so one name cannot come from two. */
  protected readonly locals = new Map<string, string>();
  protected readonly headLines: string[] = [];
  /** The `first(...)` sections, in the order they were finished. */
  protected readonly firstSections: string[] = [];

  constructor(options: TsWriterOptions = {}) {
    super({ indent: "  ", width: 120, trailingComma: true, ...options });
  }

  /** Reference a value import, bound locally as `as` when given (`import { name as as }`); returns the name to write. */
  use(name: string, from: string, as: string = name): string {
    return this.addNamed(name, as, from, false);
  }

  /** Reference a type-only import, bound locally as `as` when given; returns the name to write. */
  useType(name: string, from: string, as: string = name): string {
    return this.addNamed(name, as, from, true);
  }

  /** Reference a module's default export under `name`; returns the name to write. */
  useDefault(name: string, from: string): string {
    this.claim(name, from);
    const m = this.module(from);
    if (m.defaultName !== undefined && m.defaultName !== name) {
      throw new WriterError(WRITER_ERRORS.importConflict, `default of ${str(from)} imported as both ${m.defaultName} and ${name}`);
    }
    m.defaultName = name;
    return name;
  }

  /** Reference a whole module as `import * as name`; returns the name to write. */
  useNamespace(name: string, from: string): string {
    this.claim(name, from);
    this.module(from).namespaces.add(name);
    return name;
  }

  /** Reference an import symbol (`importName`, `importType`): its import is collected; returns the name to write. */
  useImport(symbol: TsImport): string {
    this.record(symbol);
    return symbol.local;
  }

  /** Import a module for its side effects only: `import "from";`. */
  useSideEffect(from: string): void {
    this.module(from).sideEffect = true;
  }

  /**
   * Close the open block and open the next one on the same line: dedent, write the line, indent
   * again. For a line that ends one block and starts another, such as
   * `}).superRefine((row, ctx) => {` or `} else {`.
   */
  reopen(...parts: readonly unknown[]): this {
    const p = this.unindented(this.piece(parts), "reopen");
    this.closePiece(p);
    this.openers.push(flat(p).trim());
    this.atBlockStart = true;
    return this;
  }

  /** Lines printed at the very top, before the imports: a banner comment or a `"use client";` directive. */
  header(...lines: readonly string[]): this {
    this.headLines.push(...lines);
    return this;
  }

  /**
   * Declarations that print between the imports and the body, whenever the body finds it needs
   * them: a constant read by an expression in the middle of a block. `write` gets a writer of its
   * own; the imports it collects join this file's.
   */
  first(write: (w: TsWriter) => void): this {
    const section = new TsWriter({ indent: this.indent, width: this.width, trailingComma: this.trailingComma });
    write(section);
    this.firstSections.push(`${flat(this.piece(section.toFrag()))}\n`);
    return this;
  }

  /**
   * One line inside a block comment, such as ` * text`: it starts with whitespace by design, and
   * the writer still indents it from the open blocks. `line()` refuses such text.
   */
  commentLine(...parts: readonly unknown[]): this {
    return this.put(this.piece(parts));
  }

  /** A doc comment: one line when it fits, otherwise a block with one ` * ` line per entry. */
  doc(...lines: readonly string[]): this {
    if (lines.length === 0) return this;
    const safe = lines.map((l) => l.replaceAll("*/", "*\\/"));
    const one = `/** ${safe[0]} */`;
    // put, not line(): the ` * ` lines of a doc comment start with whitespace by design.
    if (safe.length === 1 && this.fits(one)) return this.put(one);
    this.put("/**");
    for (const l of safe) this.put(l === "" ? " *" : ` * ${l}`);
    return this.put(" */");
  }

  /** A fragment, possibly many lines: its imports are collected, its text re-indented. */
  fragment(fragment: unknown): this {
    return this.text(flat(this.piece(fragment)));
  }

  /**
   * The body written so far (no header, no imports) as a fragment that carries the collected
   * imports: the `render*` functions of a template return this, so another template can splice
   * the code into its own output and bring the imports with it.
   */
  toFrag(): Frag {
    const imports: TsImport[] = [];
    for (const [from, m] of this.modules) {
      for (const ns of m.namespaces) imports.push(new NamespaceImport(ns, from));
      if (m.defaultName !== undefined) imports.push(new DefaultImport(m.defaultName, from));
      for (const [local, n] of m.named) imports.push(new TsImport(local, from, n.typeOnly, n.exported));
      if (m.sideEffect) imports.push(new SideEffectImport(from));
    }
    // No final newline: a fragment is spliced into a larger one, often mid-line.
    return new RenderedFrag([this.bodyText().trimEnd(), new Needs(imports)]);
  }

  override toString(): string {
    const head = this.sectionWriter();
    this.writeHeader(head);
    head.blank();
    this.writeImports(head);
    const top = head.toString();
    const body = this.bodyText();
    if (top === "") return body;
    if (body === "") return top;
    return `${top}\n${body}`;
  }

  /** The `first(...)` sections, then what was written. */
  protected bodyText(): string {
    return [...this.firstSections, super.toString()].filter((t) => t !== "").join("\n");
  }

  /** The writer the header and import sections are laid out with: same options, no dialect. */
  protected sectionWriter(): CodeWriter {
    return new CodeWriter({ indent: this.indent, width: this.width, trailingComma: this.trailingComma });
  }

  /** The `header(...)` lines, as given. */
  protected writeHeader(w: CodeWriter): void {
    // verbatim, not line(): a header line is written as given, even one that starts with whitespace.
    for (const l of this.headLines) {
      if (l.trim() === "") w.blank();
      else w.verbatim(l);
    }
  }

  /** Every collected import, one module at a time in `orderModules` order. */
  protected writeImports(w: CodeWriter): void {
    for (const from of this.orderModules([...this.modules.keys()])) this.writeImport(w, from, this.modules.get(from)!);
  }

  /** Package imports first, then relative ones; each group in code-unit order. */
  protected orderModules(modules: readonly string[]): string[] {
    const relative = (m: string) => m.startsWith(".");
    return [...modules.filter((m) => !relative(m)).sort(compareCodeUnits), ...modules.filter(relative).sort(compareCodeUnits)];
  }

  protected override piece(p: unknown): Piece {
    if (typeof p === "number") return String(p);
    if (p instanceof Frag) return p.parts.map((x) => this.piece(x));
    if (p instanceof Needs) {
      for (const i of p.imports) this.record(i);
      return "";
    }
    if (p instanceof TsImport) {
      this.record(p);
      return p.local;
    }
    return super.piece(p);
  }

  protected record(i: TsImport): void {
    if (i instanceof NamespaceImport) this.useNamespace(i.local, i.from);
    else if (i instanceof DefaultImport) this.useDefault(i.local, i.from);
    else if (i instanceof SideEffectImport) this.useSideEffect(i.from);
    else this.addNamed(i.exported, i.local, i.from, i.typeOnly);
  }

  protected addNamed(exported: string, local: string, from: string, typeOnly: boolean): string {
    this.claim(local, from);
    const named = this.module(from).named;
    const seen = named.get(local);
    if (seen === undefined) named.set(local, { exported, typeOnly });
    else if (seen.exported !== exported) {
      throw new WriterError(WRITER_ERRORS.importConflict, `${local} from ${str(from)} names both ${seen.exported} and ${exported}`);
    } else seen.typeOnly &&= typeOnly;
    return local;
  }

  protected claim(local: string, from: string): void {
    const owner = this.locals.get(local);
    if (owner !== undefined && owner !== from) {
      throw new WriterError(WRITER_ERRORS.importConflict, `${local} is imported from both ${str(owner)} and ${str(from)}`);
    }
    this.locals.set(local, from);
  }

  protected module(from: string): ModuleImports {
    let m = this.modules.get(from);
    if (m === undefined) {
      m = { named: new Map(), namespaces: new Set(), sideEffect: false };
      this.modules.set(from, m);
    }
    return m;
  }

  protected writeImport(w: CodeWriter, from: string, m: ModuleImports): void {
    const tail = ` from ${str(from)};`;
    for (const ns of [...m.namespaces].sort(compareCodeUnits)) w.line(`import * as ${ns}${tail}`);
    const names = [...m.named].sort(([a], [b]) => compareCodeUnits(a, b));
    const typeOnly = m.defaultName === undefined && names.length > 0 && names.every(([, n]) => n.typeOnly);
    const items = names.map(([local, n]) => {
      const spec = n.exported === local ? local : `${n.exported} as ${local}`;
      return n.typeOnly && !typeOnly ? `type ${spec}` : spec;
    });
    const lead = typeOnly ? "import type " : "import ";
    if (items.length > 0) {
      // One name never breaks: `import { X } from "a/long/module"` stays on one line.
      const braces: Piece = items.length === 1 ? `{ ${items[0]} }` : new Group("{", items, "}", true);
      w.line(lead, m.defaultName === undefined ? "" : `${m.defaultName}, `, braces, tail);
    } else if (m.defaultName !== undefined) {
      w.line(`import ${m.defaultName}${tail}`);
    } else if (m.namespaces.size === 0 && m.sideEffect) {
      w.line(`import ${str(from)};`);
    }
  }
}

/**
 * What `toFrag()` returns: a fragment that also prints as a standalone file, imports first, so
 * a caller that wants the text of one `render*` function reads it with `toString()`.
 */
class RenderedFrag extends Frag {
  override toString(): string {
    return new TsWriter().fragment(this).toString();
  }
}

/** `import * as local from "from"`, as `toFrag()` carries it. */
class NamespaceImport extends TsImport {}

/** `import local from "from"`, as `toFrag()` carries it. */
class DefaultImport extends TsImport {}

/** `import "from"`, as `toFrag()` carries it. */
class SideEffectImport extends TsImport {
  constructor(from: string) {
    super(from, from);
  }
}
