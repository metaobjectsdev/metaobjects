// `meta validate <Object> [file]`: does this JSON meet the rules the model declares for an object?
// For a script that writes or reads JSON and has no TypeScript of its own. `lib/json-input-check.ts`
// does the checking; this module finds the model, reads the document and reports.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { MetaobjectsGenConfig } from "@metaobjectsdev/codegen-ts";
import type { MetaRoot } from "@metaobjectsdev/metadata";
import { loadMemory, resolveCollection } from "@metaobjectsdev/sdk";
import { parseValidateArgs, type ValidateFlags } from "../lib/args.js";
import { collectionLoadOptions } from "../lib/collection-load-options.js";
import { describeError } from "../lib/error-text.js";
import { emitStructured, type OutputFormat } from "../lib/format.js";
import { checkJsonInput, JsonInputError, type JsonInputResult } from "../lib/json-input-check.js";
import { describeLoadError } from "../lib/load-error.js";
import { loadMemoryOptionsFrom, loadMetaobjectsConfig, resolveGenConfigDir } from "../lib/load-metaobjects-config.js";
import { log } from "../lib/log.js";

/** The rules checked here have no database in them, so a project without a config needs no choice. */
const DEFAULT_DIALECT = "sqlite";

/** The whole of stdin, as text. */
async function readStdin(): Promise<string> {
  if (process.stdin.isTTY === true) {
    throw new JsonInputError("no file was named and nothing is piped in. Run: meta validate <Object> <file>");
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
}

/** The project's model, loaded as `meta gen` loads it, and its generation config when it has one. */
async function loadModel(cwd: string, lax: boolean): Promise<{ root: MetaRoot; config: MetaobjectsGenConfig | undefined }> {
  const collection = await resolveCollection(cwd);
  const configDir = resolveGenConfigDir(cwd, collection.configDir);
  let config: MetaobjectsGenConfig | undefined;
  if (existsSync(join(configDir, "metaobjects.config.ts"))) {
    try {
      config = await loadMetaobjectsConfig(configDir);
    } catch (err) {
      throw new JsonInputError(`metaobjects.config.ts failed to load: ${describeError(err)}`);
    }
  }
  try {
    const root = await loadMemory(collection.configDir, {
      ...collectionLoadOptions(collection),
      ...loadMemoryOptionsFrom(config),
      strict: !lax,
    });
    return { root, config };
  } catch (err) {
    const report = describeLoadError(err);
    throw new JsonInputError([`failed to load metadata: ${report.text}`, ...(report.suggestions ?? [])].join("\n  "));
  }
}

/**
 * 0 when every document is valid, 1 when one is not, 2 when nothing was checked (bad usage, a model
 * that does not load, an unknown object, a file that cannot be read). One
 * `<file>:<line>: <path>: <reason>` per problem on stderr, and in a structured format the same as
 * one document on stdout.
 */
export async function validateCommand(args: string[], cwd: string, fmt: OutputFormat = "text"): Promise<number> {
  const unchecked = (message: string): number => {
    log.error(`meta validate: ${message}`);
    emitStructured({ error: message }, fmt);
    return 2;
  };
  let flags: ValidateFlags;
  let result: JsonInputResult;
  try {
    flags = parseValidateArgs(args);
    const { file, object, jsonl } = flags;
    const readInput = (): Promise<string> =>
      file === undefined
        ? readStdin()
        : readFile(resolve(cwd, file), "utf8").catch((err: unknown) => {
            throw new JsonInputError(`cannot read ${file}: ${describeError(err)}`);
          });
    const { root, config } = await loadModel(cwd, flags.lax);
    result = await checkJsonInput(root, object, readInput, { jsonl, dialect: config?.dialect ?? DEFAULT_DIALECT });
  } catch (err) {
    return unchecked(describeError(err));
  }
  const source = flags.file ?? "stdin";
  const { documents, problems } = result;
  for (const p of problems) console.error(`${source}:${p.line}: ${p.path === "" ? "" : `${p.path}: `}${p.message}`);
  const valid = problems.length === 0;
  if (fmt === "text" && valid) {
    log.info(`meta validate — ${source}: ${documents} document${documents === 1 ? "" : "s"} valid as ${flags.object}`);
  }
  emitStructured({ valid, object: flags.object, source, documents, problems }, fmt);
  return valid ? 0 : 1;
}
