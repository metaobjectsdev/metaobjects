import { describe, test, expect } from "bun:test";
import type { MetaData } from "@metaobjectsdev/metadata";
import { TypeId, TYPE_OBJECT, TYPE_FIELD, TYPE_IDENTITY, TYPE_SOURCE,
         FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_STRING, FIELD_SUBTYPE_BOOLEAN,
         IDENTITY_SUBTYPE_PRIMARY, OBJECT_SUBTYPE_ENTITY,
         SOURCE_SUBTYPE_RDB, SOURCE_ATTR_TABLE } from "@metaobjectsdev/metadata";
import { meta } from "./_meta-build.js";
import {
  compileFilter, buildSelectSpec, buildInsertSpec, buildUpdateSpec,
  buildDeleteSpec, buildCountSpec, resolveTableName, resolvePkFields,
} from "../src/query-builder.js";
import { MetadataError } from "../src/errors.js";

function makePost(): MetaData {
  const post = meta(new TypeId(TYPE_OBJECT, OBJECT_SUBTYPE_ENTITY), "Post");
  post.addChild(meta(new TypeId(TYPE_FIELD, FIELD_SUBTYPE_LONG), "id"));
  const title = meta(new TypeId(TYPE_FIELD, FIELD_SUBTYPE_STRING), "title");
  post.addChild(title);
  const isPublished = meta(new TypeId(TYPE_FIELD, FIELD_SUBTYPE_BOOLEAN), "isPublished");
  post.addChild(isPublished);
  const primary = meta(new TypeId(TYPE_IDENTITY, IDENTITY_SUBTYPE_PRIMARY), "primary");
  primary.setAttr("fields", ["id"]);
  post.addChild(primary);
  return post;
}

describe("resolveTableName", () => {
  test("uses primary writable source's @table when present", () => {
    const e = makePost();
    const source = meta(new TypeId(TYPE_SOURCE, SOURCE_SUBTYPE_RDB), "");
    source.setAttr(SOURCE_ATTR_TABLE, "blog_posts");
    e.addChild(source);
    expect(resolveTableName(e)).toBe("blog_posts");
  });

  test("falls back to snake_case + plural", () => {
    expect(resolveTableName(makePost())).toBe("posts");
  });
});

describe("resolvePkFields", () => {
  test("returns pk field names from primary identity", () => {
    expect(resolvePkFields(makePost())).toEqual(["id"]);
  });

  test("throws MetadataError when no primary identity", () => {
    const e = meta(new TypeId(TYPE_OBJECT, OBJECT_SUBTYPE_ENTITY), "X");
    expect(() => resolvePkFields(e)).toThrow(MetadataError);
  });
});

describe("compileFilter — equality", () => {
  test("{ id: 42 } → eq", () => {
    expect(compileFilter(makePost(), { id: 42 })).toEqual({
      kind: "eq", column: "id", value: 42,
    });
  });

  test("multiple keys → and(eq, eq)", () => {
    const c = compileFilter(makePost(), { id: 42, title: "x" });
    expect(c).not.toBeNull();
    expect(c!.kind).toBe("and");
    if (c !== null && c.kind === "and") expect(c.clauses).toHaveLength(2);
  });

  test("{ field: null } → isNull", () => {
    expect(compileFilter(makePost(), { title: null })).toEqual({
      kind: "isNull", column: "title", not: false,
    });
  });

  test("{ field: [a, b] } → in(...)", () => {
    expect(compileFilter(makePost(), { id: [1, 2, 3] })).toEqual({
      kind: "in", column: "id", values: [1, 2, 3],
    });
  });
});

describe("compileFilter — operators", () => {
  test("$gt, $gte, $lt, $lte", () => {
    expect(compileFilter(makePost(), { id: { $gt: 5 } })).toEqual({
      kind: "gt", column: "id", value: 5,
    });
    expect(compileFilter(makePost(), { id: { $lte: 100 } })).toEqual({
      kind: "lte", column: "id", value: 100,
    });
  });

  test("$like", () => {
    expect(compileFilter(makePost(), { title: { $like: "%foo%" } })).toEqual({
      kind: "like", column: "title", pattern: "%foo%",
    });
  });

  test("$ne", () => {
    expect(compileFilter(makePost(), { id: { $ne: 1 } })).toEqual({
      kind: "ne", column: "id", value: 1,
    });
  });

  test("$isNull: true → isNull", () => {
    expect(compileFilter(makePost(), { title: { $isNull: true } })).toEqual({
      kind: "isNull", column: "title", not: false,
    });
  });

  test("$isNull: false → IS NOT NULL", () => {
    expect(compileFilter(makePost(), { title: { $isNull: false } })).toEqual({
      kind: "isNull", column: "title", not: true,
    });
  });

  test("$in operator (explicit)", () => {
    expect(compileFilter(makePost(), { id: { $in: [1, 2] } })).toEqual({
      kind: "in", column: "id", values: [1, 2],
    });
  });

  test("multiple operators on one field join with and (single operator stays unwrapped)", () => {
    expect(compileFilter(makePost(), { id: { $gte: 5 } })).toEqual({
      kind: "gte", column: "id", value: 5,
    });
    expect(compileFilter(makePost(), { id: { $gte: 5, $lte: 10 } })).toEqual({
      kind: "and",
      clauses: [
        { kind: "gte", column: "id", value: 5 },
        { kind: "lte", column: "id", value: 10 },
      ],
    });
    expect(compileFilter(makePost(), { id: { $gte: 5, $lte: 10, $ne: 7 } })).toEqual({
      kind: "and",
      clauses: [
        { kind: "gte", column: "id", value: 5 },
        { kind: "lte", column: "id", value: 10 },
        { kind: "ne", column: "id", value: 7 },
      ],
    });
  });

  test("undefined sibling operator is skipped; single remaining operator stays unwrapped", () => {
    expect(compileFilter(makePost(), { id: { $gte: 5, $lte: undefined } })).toEqual({
      kind: "gte", column: "id", value: 5,
    });
  });

  test("null under $eq and $ne compiles to isNull, alone or beside another operator", () => {
    expect(compileFilter(makePost(), { title: { $eq: null } })).toEqual({
      kind: "isNull", column: "title", not: false,
    });
    expect(compileFilter(makePost(), { title: { $ne: null } })).toEqual({
      kind: "isNull", column: "title", not: true,
    });
    expect(compileFilter(makePost(), { title: { $ne: null, $like: "%foo%" } })).toEqual({
      kind: "and",
      clauses: [
        { kind: "isNull", column: "title", not: true },
        { kind: "like", column: "title", pattern: "%foo%" },
      ],
    });
  });

  test("unknown operator alone or beside a known operator is refused by name", () => {
    expect(() => compileFilter(makePost(), { id: { $foo: 1 } as never })).toThrow(MetadataError);
    expect(() => compileFilter(makePost(), { id: { $foo: 1 } as never })).toThrow(/\$foo/);
    expect(() => compileFilter(makePost(), { id: { $gte: 5, $foo: 1 } as never })).toThrow(MetadataError);
    expect(() => compileFilter(makePost(), { id: { $gte: 5, $foo: 1 } as never })).toThrow(/\$foo/);
    expect(() => compileFilter(makePost(), { id: {} })).toThrow(MetadataError);
  });
});

describe("compileFilter — $and and $or", () => {
  test("explicit $and → and(...)", () => {
    const c = compileFilter(makePost(), { $and: [{ id: 1 }, { title: "x" }] });
    expect(c).not.toBeNull();
    expect(c!.kind).toBe("and");
    if (c !== null && c.kind === "and") expect(c.clauses).toHaveLength(2);
  });

  test("nested $and → flattened (single and-clause)", () => {
    const c = compileFilter(makePost(), { $and: [{ $and: [{ id: 1 }] }, { title: "x" }] });
    expect(c).not.toBeNull();
    expect(c!.kind).toBe("and");
  });

  test("$or beside a sibling field keeps both", () => {
    expect(compileFilter(makePost(), { $or: [{ id: 1 }, { id: 2 }], title: "x" })).toEqual({
      kind: "and",
      clauses: [
        {
          kind: "or",
          clauses: [
            { kind: "eq", column: "id", value: 1 },
            { kind: "eq", column: "id", value: 2 },
          ],
        },
        { kind: "eq", column: "title", value: "x" },
      ],
    });
  });

  test("$and beside a sibling field keeps all clauses", () => {
    expect(compileFilter(makePost(), { $and: [{ id: { $gte: 1 } }, { id: { $lte: 10 } }], isPublished: true })).toEqual({
      kind: "and",
      clauses: [
        { kind: "gte", column: "id", value: 1 },
        { kind: "lte", column: "id", value: 10 },
        { kind: "eq", column: "is_published", value: true },
      ],
    });
  });

  test("empty $or / $and beside a sibling field leaves the sibling intact", () => {
    expect(compileFilter(makePost(), { $or: [], title: "x" })).toEqual({
      kind: "eq", column: "title", value: "x",
    });
    expect(compileFilter(makePost(), { $and: [], title: "x" })).toEqual({
      kind: "eq", column: "title", value: "x",
    });
    expect(compileFilter(makePost(), { $or: [] })).toBeNull();
    expect(compileFilter(makePost(), { $and: [] })).toBeNull();
  });

  test("$and and $or together beside a field keep every key", () => {
    expect(
      compileFilter(makePost(), {
        $and: [{ id: { $gte: 1 } }],
        $or: [{ title: "a" }, { title: "b" }],
        isPublished: true,
      }),
    ).toEqual({
      kind: "and",
      clauses: [
        { kind: "gte", column: "id", value: 1 },
        {
          kind: "or",
          clauses: [
            { kind: "eq", column: "title", value: "a" },
            { kind: "eq", column: "title", value: "b" },
          ],
        },
        { kind: "eq", column: "is_published", value: true },
      ],
    });
  });

  test("$and: undefined and $or: undefined are refused by name, alone and beside a field", () => {
    expect(() => compileFilter(makePost(), { $and: undefined } as never)).toThrow(MetadataError);
    expect(() => compileFilter(makePost(), { $and: undefined } as never)).toThrow(/\$and/);
    expect(() => compileFilter(makePost(), { $or: undefined } as never)).toThrow(MetadataError);
    expect(() => compileFilter(makePost(), { $or: undefined } as never)).toThrow(/\$or/);
    expect(() => compileFilter(makePost(), { title: "x", $and: undefined } as never)).toThrow(/\$and/);
    expect(() => compileFilter(makePost(), { title: "x", $or: undefined } as never)).toThrow(/\$or/);
  });
});

describe("compileFilter — column name resolution", () => {
  test("uses @column attr when present", () => {
    const e = makePost();
    const title = e.ownChildren().find((c) => c.name === "title")!;
    title.setAttr("column", "post_title");
    expect(compileFilter(e, { title: "x" })).toEqual({
      kind: "eq", column: "post_title", value: "x",
    });
  });

  test("falls back to snake_case", () => {
    const e = meta(new TypeId(TYPE_OBJECT, OBJECT_SUBTYPE_ENTITY), "X");
    e.addChild(meta(new TypeId(TYPE_FIELD, FIELD_SUBTYPE_STRING), "firstName"));
    expect(compileFilter(e, { firstName: "x" })).toEqual({
      kind: "eq", column: "first_name", value: "x",
    });
  });
});

describe("compileFilter — unknown fields throw", () => {
  test("MetadataError for unknown field name", () => {
    expect(() => compileFilter(makePost(), { nonExistent: 1 })).toThrow(MetadataError);
  });
});

describe("buildSelectSpec", () => {
  test("default: all field columns + PK", () => {
    const spec = buildSelectSpec(makePost(), undefined, {});
    expect(spec.table).toBe("posts");
    expect(spec.columns).toContain("id");
    expect(spec.columns).toContain("title");
    expect(spec.where).toBeUndefined();
  });

  test("with limit + offset + orderBy", () => {
    const spec = buildSelectSpec(makePost(), undefined, {
      limit: 10, offset: 5, orderBy: ["title", "asc"],
    });
    expect(spec.limit).toBe(10);
    expect(spec.offset).toBe(5);
    expect(spec.orderBy).toEqual([{ column: "title", direction: "asc" }]);
  });

  test("orderBy multi-column", () => {
    const spec = buildSelectSpec(makePost(), undefined, {
      orderBy: [["title", "asc"], ["id", "desc"]],
    });
    expect(spec.orderBy).toHaveLength(2);
  });

  test("with view: project to view fields + PK", () => {
    // view fields would come from view.ts; we pass them in as `columns` override (caller does projection)
    const spec = buildSelectSpec(makePost(), undefined, {}, ["title"]);
    expect(spec.columns).toContain("title");
    expect(spec.columns).toContain("id"); // PK always included
  });
});

describe("buildInsertSpec", () => {
  test("table + values + returning columns (PK + all fields)", () => {
    const spec = buildInsertSpec(makePost(), { title: "x", isPublished: true });
    expect(spec.table).toBe("posts");
    expect(spec.values).toEqual({ title: "x", is_published: true });
    expect(spec.returning).toContain("id");
    expect(spec.returning).toContain("title");
  });
});

describe("buildUpdateSpec", () => {
  test("update by PK", () => {
    const spec = buildUpdateSpec(makePost(), { title: "new" }, 42);
    expect(spec.where).toEqual({ kind: "eq", column: "id", value: 42 });
    expect(spec.values).toEqual({ title: "new" });
  });
});

describe("buildDeleteSpec", () => {
  test("delete by PK", () => {
    const spec = buildDeleteSpec(makePost(), 42);
    expect(spec.where).toEqual({ kind: "eq", column: "id", value: 42 });
  });
});

describe("buildCountSpec", () => {
  test("with filter", () => {
    const spec = buildCountSpec(makePost(), { isPublished: true });
    expect(spec.table).toBe("posts");
    expect(spec.where?.kind).toBe("eq");
  });

  test("without filter", () => {
    const spec = buildCountSpec(makePost(), undefined);
    expect(spec.where).toBeUndefined();
  });
});
