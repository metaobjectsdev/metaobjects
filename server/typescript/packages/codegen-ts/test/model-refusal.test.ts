import { expect, test } from "bun:test";
import { CodegenError, isModelRefusal } from "../src/index.js";

test("a typed refusal is found through the errors that wrap it", () => {
  const refusal = new CodegenError("two entities take one name");
  expect(isModelRefusal(refusal)).toBe(true);
  expect(isModelRefusal(new Error("[entity-file] ...", { cause: new Error("mid", { cause: refusal }) }))).toBe(true);
});

test("a refusal thrown by another copy of the package counts", () => {
  const foreign = Object.assign(new Error("x"), { name: "CodegenError" });
  expect(isModelRefusal(foreign)).toBe(true);
});

test("a crash, a text that mentions a refusal, and a loop of causes do not count", () => {
  expect(isModelRefusal(new TypeError("x is undefined"))).toBe(false);
  expect(isModelRefusal(new Error("CodegenError: refused"))).toBe(false);
  expect(isModelRefusal("CodegenError")).toBe(false);
  const loop = new Error("a");
  loop.cause = loop;
  expect(isModelRefusal(loop)).toBe(false);
});
