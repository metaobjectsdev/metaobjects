// server/typescript/packages/sdk/src/rows-files.ts
//
// Finds and parses the files that hold a project's fixed rows. They stand in `rows/` beside each
// source root, not inside one: everything under a source root is read as metadata. What the rows
// mean is decided against the model, in @metaobjectsdev/migrate-ts.

import { readFile, readdir } from "node:fs/promises";
import { dirname, extname, join, relative, sep } from "node:path";
import { parseDocument } from "yaml";
import type { Collection } from "./collection.js";
import { METADATA_EXTENSIONS } from "./metadata-files.js";

/** The directory that holds fixed rows, beside a source root. */
export const ROWS_DIR = "rows";

export interface LoadedRowsFile {
  /** The path a message shows, relative to the project. */
  file: string;
  format: "yaml" | "json";
  /** The parsed document. Whole numbers are `bigint`, so none loses a digit. */
  data: unknown;
}

export interface RowsFiles {
  files: LoadedRowsFile[];
  /** Files that cannot be parsed, each a complete message. */
  problems: string[];
}

/** Every rows file of the project itself, in path order. A dependency's rows are its own. */
export async function loadRowsFiles(collection: Pick<Collection, "configDir" | "sourceRoots">): Promise<RowsFiles> {
  const dirs = [...new Set(collection.sourceRoots.map((root) => join(dirname(root), ROWS_DIR)))];
  const paths = new Set<string>();
  for (const dir of dirs) for (const path of await walk(dir)) paths.add(path);
  const files: LoadedRowsFile[] = [];
  const problems: string[] = [];
  const shown = (path: string): string => relative(collection.configDir, path).split(sep).join("/");
  for (const path of [...paths].sort((a, b) => (shown(a) < shown(b) ? -1 : 1))) {
    const file = shown(path);
    const format = extname(path).toLowerCase() === ".json" ? "json" : "yaml";
    const text = await readFile(path, "utf8");
    try {
      files.push({ file, format, data: parseRowsText(text, format) });
    } catch (err) {
      problems.push(`${file}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { files, problems };
}

/** The document of one rows file. Throws on bad syntax and on a key given twice. */
export function parseRowsText(text: string, format: "yaml" | "json"): unknown {
  const source = text.replace(/^\uFEFF/, "");
  if (format === "json") JSON.parse(source); // JSON's own rules first: YAML allows far more
  // JSON is YAML, and only this parser keeps a large whole number and sees a key given twice. YAML
  // does not indent with tabs, which JSON may; a tab inside a JSON string is always written `\t`.
  const document = parseDocument(format === "json" ? source.replace(/\t/g, " ") : source, { intAsBigInt: true });
  const problem = document.errors[0];
  if (problem !== undefined) throw new Error(problem.message.split("\n")[0]!.replace(/:$/, ""));
  return document.toJS();
}

async function walk(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as { code?: string }).code === "ENOENT" || (err as { code?: string }).code === "ENOTDIR") return [];
    throw err;
  }
  const out: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(path));
    else if (METADATA_EXTENSIONS.has(extname(entry.name).toLowerCase())) out.push(path);
  }
  return out;
}
