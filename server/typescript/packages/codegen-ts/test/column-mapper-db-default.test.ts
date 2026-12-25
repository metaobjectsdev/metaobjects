// @dbDefault is a SQL expression and @default a plain value; only the listed old spellings of
// @default are still read as expressions.
import { describe, expect, test } from "bun:test";
import { FIELD_SUBTYPE_STRING, FIELD_SUBTYPE_TIMESTAMP, FIELD_SUBTYPE_UUID } from "@metaobjectsdev/metadata";
import { mapColumnType } from "../src/column-mapper.js";
import { metaField } from "./_meta-build.js";

type Dialect = "postgres" | "sqlite" | "mysql";

function defaultOf(subType: string, attr: "default" | "dbDefault", value: string, dialect: Dialect = "postgres"): unknown {
  const field = metaField(subType, "value");
  field.setAttr(attr, value);
  return mapColumnType(field, dialect).defaultExpr;
}

describe("column defaults", () => {
  test("plain text that looks like a call stays text", () => {
    for (const text of ["Untitled()", "uuid_generate_v4()", "CURRENT_TIMESTAMP(3)"]) {
      expect(defaultOf(FIELD_SUBTYPE_STRING, "default", text)).toEqual({ kind: "literal", value: text });
    }
  });

  test("an old spelling and its @dbDefault give the same column", () => {
    for (const dialect of ["postgres", "sqlite", "mysql"] as const) {
      for (const text of ["now()", "CURRENT_TIMESTAMP"]) {
        expect(defaultOf(FIELD_SUBTYPE_TIMESTAMP, "dbDefault", text, dialect)).toEqual({ kind: "now" });
        expect(defaultOf(FIELD_SUBTYPE_TIMESTAMP, "default", text, dialect)).toEqual({ kind: "now" });
      }
      expect(defaultOf(FIELD_SUBTYPE_UUID, "dbDefault", "gen_random_uuid()", dialect))
        .toEqual(defaultOf(FIELD_SUBTYPE_UUID, "default", "gen_random_uuid()", dialect));
    }
  });

  test("now() on a column with no time type is SQLite's CURRENT_TIMESTAMP, which has no now()", () => {
    for (const attr of ["default", "dbDefault"] as const) {
      expect(defaultOf(FIELD_SUBTYPE_STRING, attr, "now()", "sqlite")).toEqual({ kind: "sqlExpr", raw: "CURRENT_TIMESTAMP" });
      expect(defaultOf(FIELD_SUBTYPE_STRING, attr, "now()", "postgres")).toEqual({ kind: "sqlExpr", raw: "now()" });
    }
  });

  test("an expression is written as given, in parentheses where the engine needs them", () => {
    const of = (d: Dialect, sql = "'a' || 'b'") => defaultOf(FIELD_SUBTYPE_STRING, "dbDefault", sql, d);
    expect(of("postgres")).toEqual({ kind: "sqlExpr", raw: "'a' || 'b'" });
    expect(of("sqlite")).toEqual({ kind: "sqlExpr", raw: "('a' || 'b')" });
    expect(of("mysql")).toEqual({ kind: "sqlExpr", raw: "('a' || 'b')" });
    expect(of("sqlite", "('a') || ('b')")).toEqual({ kind: "sqlExpr", raw: "(('a') || ('b'))" });
  });

  test("text that would end the sql template is escaped", () => {
    expect(defaultOf(FIELD_SUBTYPE_STRING, "dbDefault", "'`${x}\\'")).toEqual({ kind: "sqlExpr", raw: "'\\`\\${x}\\\\'" });
  });
});
