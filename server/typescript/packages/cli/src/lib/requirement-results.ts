// JUnit XML test-results reader and untouched-stub manifest helper for `meta verify`.
//
// `meta verify --requirement-results <file>` (repeatable) reads one or more JUnit XML files produced
// by a test runner (`bun test --reporter=junit`, `vitest --reporter=junit`, `jest-junit`,
// `pytest --junitxml`, Maven Surefire, `dotnet test --logger junit`, `cargo nextest`).
//
// Matching is strict exact equality against a requirement test's generated `id` or
// `witnessKey` (pinned by `fixtures/requirement-test-identity-conformance/`). No substring,
// regex, prefix stripping or prose matching ever runs here.

import { readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import {
  contentHash,
  readManifestState,
  type RequirementTestIdentity,
} from "@metaobjectsdev/codegen-ts";

export type TestOutcome = "passed" | "failed" | "skipped";

/** Raised when a `--requirement-results` file is missing, unreadable, or not JUnit XML. */
export class RequirementResultsError extends Error {
  readonly file: string;

  constructor(file: string, detail: string) {
    super(`requirement results file '${file}' ${detail}`);
    this.name = "RequirementResultsError";
    this.file = file;
  }
}

/** Combine two outcomes for the same test name: failed beats passed beats skipped. */
export function mergeTestOutcome(a: TestOutcome | undefined, b: TestOutcome): TestOutcome {
  if (a === undefined) return b;
  if (a === "failed" || b === "failed") return "failed";
  if (a === "passed" || b === "passed") return "passed";
  return "skipped";
}

function decodeXmlEntities(text: string, file: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);/g, (whole, ref: string) => {
    switch (ref) {
      case "amp": return "&";
      case "lt": return "<";
      case "gt": return ">";
      case "quot": return '"';
      case "apos": return "'";
      default: {
        if (ref.startsWith("#x") || ref.startsWith("#X")) {
          const code = Number.parseInt(ref.slice(2), 16);
          if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) {
            throw new RequirementResultsError(file, `is not valid JUnit XML: invalid character reference '${whole}'`);
          }
          return String.fromCodePoint(code);
        }
        if (ref.startsWith("#")) {
          const code = Number.parseInt(ref.slice(1), 10);
          if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) {
            throw new RequirementResultsError(file, `is not valid JUnit XML: invalid character reference '${whole}'`);
          }
          return String.fromCodePoint(code);
        }
        throw new RequirementResultsError(file, `is not valid JUnit XML: unknown XML entity '${whole}'`);
      }
    }
  });
}

function isWs(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
}

function isNameStart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || ch === "_" || ch === ":" || c >= 0x80;
}

function isNameChar(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return isNameStart(ch) || (c >= 48 && c <= 57) || ch === "-" || ch === ".";
}

interface TestcaseFrame {
  readonly name: string;
  failed: boolean;
  skipped: boolean;
}

/**
 * Parse one JUnit XML document into a map of testcase `name` → outcome.
 *
 * Accepts a root element of `<testsuites>` or `<testsuite>` (including nested `<testsuite>`
 * elements). Rejects missing/malformed XML and non-JUnit root elements with an error naming
 * `file`.
 */
export function parseJUnitXml(rawXml: string, file: string): Map<string, TestOutcome> {
  const xml = rawXml.startsWith("\uFEFF") ? rawXml.slice(1) : rawXml;
  const len = xml.length;
  let pos = 0;

  const fail = (reason: string): never => {
    throw new RequirementResultsError(file, `is not valid JUnit XML: ${reason}`);
  };

  const skipWs = (): void => {
    while (pos < len && isWs(xml[pos]!)) pos++;
  };

  const readName = (): string => {
    if (pos >= len || !isNameStart(xml[pos]!)) fail("expected XML element or attribute name");
    const start = pos;
    pos++;
    while (pos < len && isNameChar(xml[pos]!)) pos++;
    return xml.slice(start, pos);
  };

  const results = new Map<string, TestOutcome>();
  const stack: string[] = [];
  let rootName: string | undefined;
  let rootClosed = false;
  let activeCase: { depth: number; frame: TestcaseFrame } | undefined;

  const finishCase = (frame: TestcaseFrame): void => {
    if (frame.name === "") return;
    const outcome: TestOutcome = frame.failed ? "failed" : frame.skipped ? "skipped" : "passed";
    results.set(frame.name, mergeTestOutcome(results.get(frame.name), outcome));
  };

  while (pos < len) {
    if (xml[pos] !== "<") {
      const nextLt = xml.indexOf("<", pos);
      const text = nextLt === -1 ? xml.slice(pos) : xml.slice(pos, nextLt);
      if (stack.length === 0 && text.trim() !== "") {
        fail("unexpected text outside root element");
      }
      pos = nextLt === -1 ? len : nextLt;
      continue;
    }

    // Comment <!-- ... -->
    if (xml.startsWith("<!--", pos)) {
      const end = xml.indexOf("-->", pos + 4);
      if (end === -1) fail("unterminated XML comment");
      pos = end + 3;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (xml.startsWith("<![CDATA[", pos)) {
      if (stack.length === 0) fail("CDATA section outside root element");
      const end = xml.indexOf("]]>", pos + 9);
      if (end === -1) fail("unterminated CDATA section");
      pos = end + 3;
      continue;
    }

    // Processing instruction <? ... ?>
    if (xml.startsWith("<?", pos)) {
      const end = xml.indexOf("?>", pos + 2);
      if (end === -1) fail("unterminated processing instruction");
      pos = end + 2;
      continue;
    }

    // DOCTYPE / declaration — disallow DTD/entity declarations (safety + non-JUnit).
    if (xml.startsWith("<!", pos)) {
      fail("DTD or declaration is not permitted in JUnit XML");
    }

    // Closing tag </name>
    if (xml.startsWith("</", pos)) {
      pos += 2;
      const closeName = readName();
      skipWs();
      if (pos >= len || xml[pos] !== ">") fail(`expected '>' closing '</${closeName}>'`);
      pos++;
      const openName = stack.pop();
      if (openName !== closeName) {
        fail(`mismatched closing tag '</${closeName}>'${openName === undefined ? "" : ` (expected '</${openName}>')`}`);
      }
      if (activeCase !== undefined && stack.length === activeCase.depth) {
        finishCase(activeCase.frame);
        activeCase = undefined;
      }
      if (stack.length === 0) rootClosed = true;
      continue;
    }

    // Opening tag <name ...>
    if (rootClosed) fail("unexpected content after root element");
    pos++;
    const tagName = readName();
    if (rootName === undefined) {
      if (tagName !== "testsuites" && tagName !== "testsuite") {
        fail(`root element must be <testsuites> or <testsuite>, got <${tagName}>`);
      }
      rootName = tagName;
    }

    let nameAttr = "";
    let selfClosing = false;
    while (true) {
      skipWs();
      if (pos >= len) fail(`unterminated start tag '<${tagName}>'`);
      if (xml.startsWith("/>", pos)) {
        selfClosing = true;
        pos += 2;
        break;
      }
      if (xml[pos] === ">") {
        pos++;
        break;
      }
      const attrName = readName();
      skipWs();
      if (pos >= len || xml[pos] !== "=") fail(`expected '=' after attribute '${attrName}' on <${tagName}>`);
      pos++;
      skipWs();
      if (pos >= len || (xml[pos] !== '"' && xml[pos] !== "'")) {
        fail(`expected quoted value for attribute '${attrName}' on <${tagName}>`);
      }
      const quote = xml[pos]!;
      pos++;
      const valStart = pos;
      const valEnd = xml.indexOf(quote, valStart);
      if (valEnd === -1) fail(`unterminated attribute value for '${attrName}' on <${tagName}>`);
      const rawVal = xml.slice(valStart, valEnd);
      pos = valEnd + 1;
      if (tagName === "testcase" && attrName === "name") {
        nameAttr = decodeXmlEntities(rawVal, file);
      }
    }

    // Record direct children of <testcase> that decide failure/skip.
    if (activeCase !== undefined && stack.length === activeCase.depth + 1) {
      if (tagName === "failure" || tagName === "error") activeCase.frame.failed = true;
      else if (tagName === "skipped") activeCase.frame.skipped = true;
    }

    if (selfClosing) {
      if (tagName === "testcase" && activeCase === undefined) {
        finishCase({ name: nameAttr, failed: false, skipped: false });
      }
      if (stack.length === 0) rootClosed = true;
    } else {
      if (tagName === "testcase" && activeCase === undefined) {
        activeCase = { depth: stack.length, frame: { name: nameAttr, failed: false, skipped: false } };
      }
      stack.push(tagName);
    }
  }

  if (rootName === undefined) fail("document is empty");
  if (stack.length > 0) fail(`unclosed tag '<${stack[stack.length - 1]}>'`);
  return results;
}

/**
 * Read and merge one or more JUnit XML files. Throws {@link RequirementResultsError} naming
 * the offending file when any path cannot be read or is not valid JUnit XML.
 */
export function readJUnitResults(
  files: readonly string[],
  cwd?: string,
): Map<string, TestOutcome> {
  const merged = new Map<string, TestOutcome>();
  for (const file of files) {
    const resolved = cwd !== undefined && !isAbsolute(file) ? resolve(cwd, file) : file;
    let xml: string;
    try {
      xml = readFileSync(resolved, "utf8");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      const reason = code === "ENOENT"
        ? "does not exist"
        : `could not be read (${err instanceof Error ? err.message : String(err)})`;
      throw new RequirementResultsError(file, reason);
    }
    const parsed = parseJUnitXml(xml, file);
    for (const [name, outcome] of parsed) {
      merged.set(name, mergeTestOutcome(merged.get(name), outcome));
    }
  }
  return merged;
}

/**
 * Identify live L4/L5 functional requirements whose generated TypeScript test stub still
 * matches the hash recorded in `.metaobjects/.gen-state/.hashes/` (nobody edited it yet).
 *
 * Returns a set of requirement qualified paths (`<package>::<path>` or `<path>`). When no
 * manifest exists, returns an empty set — never fails.
 */
export function detectUntouchedRequirementStubs(
  projectRoot: string,
  identities: readonly RequirementTestIdentity[],
): Set<string> {
  const untouched = new Set<string>();
  if (identities.length === 0) return untouched;

  const genStateDir = join(projectRoot, ".metaobjects", ".gen-state");
  const state = readManifestState(genStateDir);
  const entries = Object.entries(state.entries);
  if (entries.length === 0) return untouched;

  // Build expected default stub path suffixes per requirement test identity:
  // `requirements/<path>.<unit>.test.ts` (or `requirements/<path>.test.ts` for unit `*`,
  // or mangled unit under member grain).
  const reqBySuffix = new Map<string, string>();
  for (const id of identities) {
    const qual = id.package === "" ? id.path : `${id.package}::${id.path}`;
    const suffix = id.unit === "*"
      ? `requirements/${id.path}.test.ts`
      : `requirements/${id.path}.${id.unit}.test.ts`;
    reqBySuffix.set(suffix, qual);
  }

  for (const [relPath, raw] of entries) {
    let hash: string | undefined;
    let sourceNode: string | undefined;
    let generatedBy: string | undefined;
    if (typeof raw === "string") {
      hash = raw;
    } else if (typeof raw === "object" && raw !== null) {
      const rec = raw as Record<string, unknown>;
      if (typeof rec.hash === "string") hash = rec.hash;
      if (typeof rec.sourceNode === "string") sourceNode = rec.sourceNode;
      if (typeof rec.generatedBy === "string") generatedBy = rec.generatedBy;
    }
    if (hash === undefined) continue;
    const norm = relPath.replace(/\\/g, "/");
    const isReqStub = generatedBy === "requirement-tests" || norm.includes("requirements/");
    if (!isReqStub) continue;

    // Match by sourceNode if recorded, else by stub filename suffix.
    let matchedQual: string | undefined = sourceNode;
    if (matchedQual === undefined) {
      for (const [suffix, qual] of reqBySuffix) {
        if (norm === suffix || norm.endsWith(`/${suffix}`)) {
          matchedQual = qual;
          break;
        }
      }
    }
    if (matchedQual === undefined) continue;

    const absPath = isAbsolute(relPath) ? relPath : join(projectRoot, relPath);
    try {
      const disk = readFileSync(absPath, "utf8");
      if (contentHash(disk) === hash) {
        untouched.add(matchedQual);
      }
    } catch {
      // Missing on disk — not an untouched stub.
    }
  }
  return untouched;
}
