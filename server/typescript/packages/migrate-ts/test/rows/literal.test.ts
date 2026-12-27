import { describe, expect, test } from "bun:test";
import { quoteText, renderIsSame, renderLiteral } from "../../src/rows/literal.js";

describe("a value as SQL text", () => {
  test("a text is quoted, whatever it holds", () => {
    for (const dialect of ["postgres", "sqlite", "d1"] as const) {
      expect(quoteText("It's open", dialect)).toBe("'It''s open'");
      expect(quoteText("'); DROP TABLE order_status; --", dialect)).toBe("'''); DROP TABLE order_status; --'");
      expect(quoteText("two\nlines \\n $1 $$ ü", dialect)).toBe("'two\nlines \\n $1 $$ ü'");
      expect(quoteText("", dialect)).toBe("''");
      expect(() => quoteText("a\0b", dialect)).toThrow("U+0000");
    }
  });

  test("a carriage return and Flyway's placeholder sign are never written as they are", () => {
    expect(quoteText("a\r\nb", "postgres")).toBe("E'a\\r\nb'");
    expect(quoteText("a\r\nb", "sqlite")).toBe("('a' || char(13) || '\nb')");
    expect(quoteText("it's ${name} \\", "postgres")).toBe("E'it''s $\\173name} \\\\'");
    expect(quoteText("it's ${name}", "sqlite")).toBe("('it''s ' || '$' || '{name}')");
  });

  test("the other kinds", () => {
    const at = (l: Parameters<typeof renderLiteral>[0]) => [renderLiteral(l, "postgres"), renderLiteral(l, "sqlite")];
    expect(at({ kind: "null" })).toEqual(["NULL", "NULL"]);
    expect(at({ kind: "boolean", value: true })).toEqual(["TRUE", "TRUE"]);
    expect(at({ kind: "number", text: "-9223372036854775808" })).toEqual(["-9223372036854775808", "-9223372036854775808"]);
    expect(at({ kind: "decimal", text: "0.10" })).toEqual(["0.10", "'0.10'"]);
    expect(at({ kind: "array", elements: ['a"b\\', "it's", null], json: '["x"]' }))
      .toEqual([`'{"a\\"b\\\\","it''s",NULL}'`, `'["x"]'`]);
    expect(() => renderLiteral({ kind: "number", text: "1; DROP TABLE x" }, "sqlite")).toThrow("not a number");
  });

  test("a comparison is true or false, also where the column is empty", () => {
    expect(renderIsSame('"note"', { kind: "null" }, "postgres")).toBe('"note" IS NULL');
    expect(renderIsSame('"days"', { kind: "number", text: "5" }, "postgres")).toBe(`"days" IS NOT DISTINCT FROM '5'`);
    expect(renderIsSame('"days"', { kind: "number", text: "5" }, "sqlite")).toBe('"days" IS 5');
  });
});
