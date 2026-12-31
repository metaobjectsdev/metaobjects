import { resolve, sep } from "node:path";
import { isModelRefusal } from "@metaobjectsdev/codegen-ts";
import { describeError, describeErrorCause } from "./error-text.js";
import { log } from "./log.js";

/**
 * Printed on stderr only when the CLI stops on an error it did not expect — never on a
 * mistake in the user's own model, a missing setting, a usage error, or a user-owned generator.
 */
export const UNEXPECTED_FAULT_NOTICE =
  "This looks like a fault in MetaObjects, not in your model. Your agent can prepare a report for you to read. Nothing is sent without your yes.";

const EXPECTED_ERROR_NAMES = new Set<string>([
  "ParseError",
  "MetaModelError",
  "SettingsError",
  "RemovedNamingConfigError",
  "GitMissingError",
  "WriterError",
  "SyntaxError",
  "YAMLParseError",
  "YamlParseError",
  "ExtractError",
  "RequirementResultsError",
  "JsonInputError",
  "ZipError",
  "OwnerConnectError",
  "NonTypeScriptInitError",
  "MigrationApplyError",
  "MigrationOwnerError",
  "BlockedChangesError",
  "PrimaryKeyChangeError",
  "DeclaredRenameError",
  "ModelRenameError",
  "DuplicateSqlNameError",
  "InvalidCheckNameError",
  "UnknownSchemaConventionsError",
  "InvalidSchemaConventionsError",
  "FkTargetNotUniqueError",
  "SetNullNotNullableError",
  "RowsFileError",
  "ValueRefused",
]);

const FS_ERROR_CODES = new Set<string>([
  "ENOENT",
  "EACCES",
  "EPERM",
  "EISDIR",
  "ENOTDIR",
  "EEXIST",
  "ENOSPC",
  "EROFS",
  "EBUSY",
]);

function isLoaderEnvelope(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    typeof (err as { code?: unknown }).code === "string" &&
    typeof (err as { source?: unknown }).source === "object"
  );
}

function isFsError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" && FS_ERROR_CODES.has(code);
}

function firstStackFramePath(err: Error): string | undefined {
  if (typeof err.stack !== "string") return undefined;
  for (const raw of err.stack.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("at ")) continue;
    const paren = /\(([^()]+)\)$/.exec(line);
    const loc = paren ? paren[1]! : line.slice(3).trim();
    const cleaned = loc.replace(/^file:\/\//, "").replace(/:\d+:\d+$/, "");
    if (cleaned.length > 0) return cleaned;
  }
  return undefined;
}

function isInUserProject(err: Error, projectRoot?: string): boolean {
  if (projectRoot === undefined) return false;
  const framePath = firstStackFramePath(err);
  if (framePath === undefined) return false;
  const normalizedFrame = framePath.replace(/\\/g, "/");
  if (normalizedFrame.includes("/node_modules/")) return false;
  const normalizedRoot = resolve(projectRoot).replace(/\\/g, "/").replace(/\/$/, "");
  return (
    normalizedFrame === normalizedRoot ||
    normalizedFrame.startsWith(`${normalizedRoot}/`) ||
    normalizedFrame.startsWith(`${normalizedRoot}${sep}`)
  );
}

/**
 * True when a caught error inside a command's broad catch (load / codegen) is a JS runtime
 * fault (`TypeError`, `RangeError`, `ReferenceError`, `URIError`, `EvalError`) originating
 * outside the user's own project files, rather than a model mistake, missing setting, or
 * expected refusal.
 */
export function isUnexpectedRuntimeFault(err: unknown, projectRoot?: string): boolean {
  if (isModelRefusal(err)) return false;
  const seen = new Set<unknown>();
  let root: unknown = err;
  for (let cur: unknown = err; cur !== undefined && cur !== null && !seen.has(cur); ) {
    seen.add(cur);
    if (isLoaderEnvelope(cur) || isFsError(cur)) return false;
    if (cur instanceof Error && EXPECTED_ERROR_NAMES.has(cur.name)) return false;
    root = cur;
    cur = cur instanceof Error ? cur.cause : undefined;
  }
  if (
    !(
      root instanceof TypeError ||
      root instanceof RangeError ||
      root instanceof ReferenceError ||
      root instanceof URIError ||
      root instanceof EvalError
    )
  ) {
    return false;
  }
  return !isInUserProject(root, projectRoot);
}

/**
 * Report an error that escaped command handling, followed by the agreed fault notice on
 * stderr when it is an unexpected runtime fault.
 */
export function reportUnexpectedFault(
  err: unknown,
  logger: { error: (msg: string) => void } = log,
): void {
  logger.error(describeError(err));
  for (const line of describeErrorCause(err, true)) logger.error(line);
  if (isUnexpectedRuntimeFault(err)) logger.error(UNEXPECTED_FAULT_NOTICE);
}
