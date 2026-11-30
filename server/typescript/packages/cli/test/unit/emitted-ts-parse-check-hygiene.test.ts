// The emitted-TypeScript parse check runs jiti's bundled Babel transformer, the same one the
// config loader falls back to. Babel's rewrite-stack-trace installs a `prepareStackTrace`
// wrapper the first time it runs in a process and never again, so if the parse check leaks
// it, no later restore can undo it. On Bun that wrapper delegates to Bun's native default,
// which throws `TypeError: First argument must be an Error object` for an ES5-style error
// constructor (libsql's `SqliteError` shape). This file pins that the check leaves the
// process's error hooks exactly as it found them.
import { describe, test, expect } from "bun:test";
import { emittedTypeScriptProblems } from "../../src/lib/emitted-ts-parse-check.js";

describe("emittedTypeScriptProblems — global hooks hygiene", () => {
  test("a parse check leaves Error.prepareStackTrace and Error.stackTraceLimit untouched", () => {
    const before = Error.prepareStackTrace;
    const limit = Error.stackTraceLimit;
    const problems = emittedTypeScriptProblems([
      { fullPath: "/x/Good.ts", content: "export const a = 1;\n", generatedBy: "probe" },
      { fullPath: "/x/Bad.ts", content: "export const = ;\n", generatedBy: "probe" },
    ]);
    expect(problems).toHaveLength(1);
    expect(Error.prepareStackTrace).toBe(before);
    expect(Error.stackTraceLimit).toBe(limit);
  });

  test("a legacy-constructor error still carries its own message after a parse check", () => {
    emittedTypeScriptProblems([{ fullPath: "/x/Bad.ts", content: "export const = ;\n", generatedBy: "probe" }]);

    function LegacyError(this: Record<string, unknown>, msg: string) {
      this["message"] = msg;
      Error.captureStackTrace(this, LegacyError);
    }
    LegacyError.prototype = Object.create(Error.prototype);

    const constructed = new (LegacyError as unknown as new (m: string) => { message: string })(
      "CHECK constraint failed: things",
    );
    expect(constructed.message).toMatch(/CHECK constraint failed/);
  });
});
