// The query-string reader of the service transports: a declared GET or DELETE operation's input,
// each member read as the kind the generated transport names before the input schema checks it.
import { describe, expect, test } from "bun:test";
import { listQueryBeside, queryInput } from "../src/service/query-input.js";
import { queryInput as fromFastify } from "../src/service/fastify.js";
import { queryInput as fromHono } from "../src/service/hono.js";

describe("queryInput", () => {
  test("reads numbers, booleans, arrays and JSON members as their kind", () => {
    const raw = "limit=5&pinned=false&ratio=-1.5e2&tags=x&tags=y+z&ids=3&ids=1&range=%7B%22from%22%3A1%7D&q=a%26b";
    expect(queryInput(raw, { limit: "number", pinned: "boolean", ratio: "number", tags: "string[]", ids: "number[]", range: "json" })).toEqual({
      limit: 5, pinned: false, ratio: -150, tags: ["x", "y z"], ids: [3, 1], range: { from: 1 }, q: "a&b",
    });
  });

  test("one occurrence of an array member is an array", () => {
    expect(queryInput("ids=7", { ids: "number[]" })).toEqual({ ids: [7] });
  });

  test("a value that does not read as its kind stays text, for the schema to refuse", () => {
    expect(queryInput("limit=many&pinned=yes&range=%7Bnope&n=", { limit: "number", pinned: "boolean", range: "json", n: "number" })).toEqual({
      limit: "many", pinned: "yes", range: "{nope", n: "",
    });
    // Not a JSON-number literal: hex, a leading +, Infinity.
    expect(queryInput("a=0x10&b=%2B1&c=Infinity", { a: "number", b: "number", c: "number" })).toEqual({ a: "0x10", b: "+1", c: "Infinity" });
  });

  test("a member it does not name is a string; a repeated scalar keeps every value", () => {
    expect(queryInput("cc=carol&to=a&to=b", { to: "string" })).toEqual({ cc: "carol", to: ["a", "b"] });
    expect(queryInput("", {})).toEqual({});
  });

  test("a @many operation's input and list query each read their own keys", () => {
    const raw = "status=open&limit=10&offset=0&sort=title%3Adesc&withCount=1&filter%5Btitle%5D%5Beq%5D=a&search=x&extra=1";
    expect(queryInput(raw, {}, ["status", "search"])).toEqual({ status: "open", search: "x", extra: "1" });
    expect(listQueryBeside({ status: "open", search: "x", limit: "10" }, ["status", "search"])).toEqual({ search: "x", limit: "10" });
  });

  test("both transports' entries export it", () => {
    expect(fromFastify).toBe(queryInput);
    expect(fromHono).toBe(queryInput);
  });
});
