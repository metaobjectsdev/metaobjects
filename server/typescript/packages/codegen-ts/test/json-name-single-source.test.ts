// Single-source guard for @jsonName (ADR-0079):
// Only the core json-name accessor (and loader own-attr validation + flattened stripping)
// may read the `jsonName` attribute directly. All generators, runtimes, CLI helpers, and
// web client packages must read `effectiveJsonName` / `effectiveJsonNameOf` / `fieldNamesOf`.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "../../../../..");
const ROOTS = [
  join(REPO_ROOT, "server/typescript/packages"),
  join(REPO_ROOT, "client/web/packages"),
];

const ALLOWED_FILES = new Set([
  "server/typescript/packages/metadata/src/core/field/field-constants.ts",
  "server/typescript/packages/metadata/src/core/field/field-definition.embedded.ts",
  "server/typescript/packages/metadata/src/core/field/json-name.ts",
  "server/typescript/packages/metadata/src/core/field/meta-field.ts",
  "server/typescript/packages/metadata/src/loader/validation-passes.ts",
  "server/typescript/packages/codegen-ts/src/flattened.ts",
]);

function walkSrcFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "dist" || entry === "node_modules" || entry === "test" || entry === "__tests__") continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walkSrcFiles(full, out);
    else if (/\.(ts|tsx)$/.test(entry) && !entry.endsWith(".test.ts") && !entry.endsWith(".test.tsx")) {
      out.push(full);
    }
  }
  return out;
}

const RAW_JSON_NAME_READ = /\bFIELD_ATTR_JSON_NAME\b|\battr\(\s*["']jsonName["']\s*\)|\bownAttrs\(\)\.get\(\s*["']jsonName["']\s*\)/;

describe("@jsonName single-source guard (TypeScript + Web)", () => {
  test("only the core jsonName accessor and loader validation read FIELD_ATTR_JSON_NAME", () => {
    const violations: string[] = [];
    for (const root of ROOTS) {
      for (const file of walkSrcFiles(root)) {
        const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
        if (ALLOWED_FILES.has(rel)) continue;
        const lines = readFileSync(file, "utf8").split("\n");
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i]!;
          if (line.trim().startsWith("//") || line.trim().startsWith("*")) continue;
          if (RAW_JSON_NAME_READ.test(line)) {
            violations.push(`${rel}:${i + 1}: ${line.trim()}`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
