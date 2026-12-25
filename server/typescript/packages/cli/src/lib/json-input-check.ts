// `meta validate <Object>`: does this JSON meet the rules the model declares for an
// object? The rules are not restated here. The check runs the validators `plainContracts()` writes,
// rendered from the loaded model into a temporary directory, so the answer is the one the generated
// contracts give (and the one the Zod contracts give: a differential test holds the two together).
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runGen, type Dialect } from "@metaobjectsdev/codegen-ts";
import { plainContractObjects, plainContractPath } from "@metaobjectsdev/codegen-ts/engine";
import { plainContracts } from "@metaobjectsdev/codegen-ts/generators";
import { OBJECT_SUBTYPE_ENTITY, type MetaObject, type MetaRoot } from "@metaobjectsdev/metadata";
import { createJiti } from "jiti";
import { JsonPositions } from "./json-positions.js";

interface Problem {
  readonly path: readonly (string | number)[];
  readonly message: string;
}

type Parsed = { readonly ok: true } | { readonly ok: false; readonly problems: readonly Problem[] };
type Parser = (input: unknown) => Parsed;

/** One thing wrong with the input, at a line of it. */
export interface JsonInputProblem {
  line: number;
  /** `customer.tags[2]`; empty for the document itself. */
  path: string;
  message: string;
}

export interface JsonInputResult {
  /** Documents read: one, or the non-blank lines of a JSON-lines input. */
  documents: number;
  problems: JsonInputProblem[];
}

/** The input could not be checked at all: a usage problem, not a verdict on the document. */
export class JsonInputError extends Error {}

/** By package, so two objects of one name do not meet in one file. */
const LAYOUT = "package";

/** How many names an unknown-object error lists. */
const LISTED_NAMES = 30;

/** The object `name` means: its full name, or its short one when only one object has it. */
function objectNamed(root: MetaRoot, name: string): MetaObject {
  const objects = plainContractObjects(root);
  const matches = objects.filter((o) => o.resolutionKey() === name || o.name === name);
  const exact = matches.find((o) => o.resolutionKey() === name);
  if (exact !== undefined) return exact;
  if (matches.length === 1) return matches[0]!;
  if (matches.length > 1) {
    throw new JsonInputError(`"${name}" names ${matches.length} objects; use the full name: ${matches.map((o) => o.resolutionKey()).join(", ")}`);
  }
  const names = objects.map((o) => o.name).sort();
  const more = names.length > LISTED_NAMES ? `, and ${names.length - LISTED_NAMES} more` : "";
  throw new JsonInputError(
    `the model has no concrete entity, projection or value object named "${name}"` +
      (names.length === 0 ? "" : `; it has ${names.slice(0, LISTED_NAMES).join(", ")}${more}`),
  );
}

/** The parser the generated contracts have for `obj`: an entity is checked as a caller sends one to
 *  create it, and any other object as itself. */
async function parserFor(root: MetaRoot, obj: MetaObject, dialect: Dialect): Promise<Parser> {
  const dir = await mkdtemp(join(process.env.DEV_SCRATCH || tmpdir(), "meta-validate-"));
  try {
    const { rendered } = await runGen({
      config: { outDir: dir, dialect, extStyle: "none", outputLayout: LAYOUT, generators: [plainContracts()] },
      metadata: root,
      projectRoot: dir,
      dryRun: true,
    });
    for (const [path, content] of rendered ?? []) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content);
    }
    const jiti = createJiti(import.meta.url, { fsCache: false, moduleCache: false });
    const module = await jiti.import<Record<string, unknown>>(join(dir, plainContractPath(LAYOUT, obj)));
    const create = module[`parse${obj.name}CreateWithNulls`] ?? module[`parse${obj.name}Create`];
    const parse = (obj.subType === OBJECT_SUBTYPE_ENTITY ? create : undefined) ?? module[`parse${obj.name}`];
    if (typeof parse === "function") return parse as Parser;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  throw new JsonInputError(`no validator could be built for "${obj.resolutionKey()}"`);
}

function pathText(path: Problem["path"]): string {
  return path.reduce<string>((text, part) => {
    if (typeof part === "number") return `${text}[${part}]`;
    if (!/^[A-Za-z_$][\w$]*$/.test(part)) return `${text}[${JSON.stringify(part)}]`;
    return text === "" ? part : `${text}.${part}`;
  }, "");
}

/** Every problem in one JSON text whose first line is line `firstLine` of the input. */
function problemsIn(text: string, firstLine: number, parse: Parser): JsonInputProblem[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    const line = firstLine + new JsonPositions(text).errorLine() - 1;
    return [{ line, path: "", message: text.trim() === "" ? "not JSON: the input is empty" : `not JSON: ${(err as Error).message}` }];
  }
  const result = parse(value);
  if (result.ok) return [];
  const positions = new JsonPositions(text);
  return result.problems.map((p) => ({ line: firstLine + positions.lineOf(p.path) - 1, path: pathText(p.path), message: p.message }));
}

/**
 * Check `readInput()` against the object `name` of the loaded model: one JSON document, or with
 * `jsonl` one per line (blank lines are skipped). The name is settled before the input is read, so a
 * wrong one fails at once rather than after a pipe has finished. Throws {@link JsonInputError} when
 * there is nothing to check against.
 */
export async function checkJsonInput(
  root: MetaRoot,
  name: string,
  readInput: () => Promise<string>,
  opts: { jsonl: boolean; dialect: Dialect },
): Promise<JsonInputResult> {
  const parse = await parserFor(root, objectNamed(root, name), opts.dialect);
  const text = (await readInput()).replace(/^\uFEFF/, "");
  if (!opts.jsonl) return { documents: 1, problems: problemsIn(text, 1, parse) };
  const result: JsonInputResult = { documents: 0, problems: [] };
  text.split("\n").forEach((line, i) => {
    if (line.trim() === "") return;
    result.documents++;
    result.problems.push(...problemsIn(line, i + 1, parse));
  });
  return result;
}
