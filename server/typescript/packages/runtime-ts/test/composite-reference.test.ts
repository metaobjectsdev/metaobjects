// A reference over more than one column: the ObjectManager must look related rows up by EVERY
// column of the key, in `relate` and in an include. Real SQLite. Students 10 and 11 share the
// first key column, and student 10 exists under both tenants.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LibsqlDialect } from "@libsql/kysely-libsql";
import { Kysely, sql } from "kysely";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { ObjectManager } from "../src/index.js";
import { kyselyDriver } from "../src/drivers/index.js";
import type { Row } from "../src/persistence-driver.js";

const entity = (name: string, fields: string[], children: unknown[]): unknown => ({
  "object.entity": {
    name,
    children: [
      { "source.rdb": { "@table": `${name.toLowerCase()}s` } },
      ...fields.map((f) => ({ [f === "name" ? "field.string" : "field.long"]: { name: f } })),
      ...children,
    ],
  },
});
const primary = (...fields: string[]): unknown => ({ "identity.primary": { name: "pk", "@fields": fields } });
const reference = (name: string, fields: string[], references: string): unknown =>
  ({ "identity.reference": { name, "@fields": fields, "@references": references } });
const association = (name: string, attrs: Record<string, unknown>): unknown =>
  ({ "relationship.association": { name, ...attrs } });

const META = { "metadata.root": { package: "acme", children: [
  entity("Student", ["tenantId", "id", "name"], [
    primary("tenantId", "id"),
    association("courses", { "@cardinality": "many", "@objectRef": "Course", "@through": "Enrollment" }),
    association("friends", { "@cardinality": "many", "@objectRef": "Student", "@through": "Friendship", "@symmetric": true }),
  ]),
  entity("Course", ["tenantId", "id", "name"], [primary("tenantId", "id")]),
  entity("Enrollment", ["tenantId", "studentId", "courseId"], [
    primary("tenantId", "studentId", "courseId"),
    reference("student", ["tenantId", "studentId"], "Student"),
    reference("course", ["tenantId", "courseId"], "Course"),
  ]),
  entity("Friendship", ["tenantId", "aId", "bId"], [
    primary("tenantId", "aId", "bId"),
    reference("a", ["tenantId", "aId"], "Student"),
    reference("b", ["tenantId", "bId"], "Student"),
  ]),
  entity("Note", ["id", "tenantId", "studentId", "name"], [
    primary("id"),
    reference("studentRef", ["tenantId", "studentId"], "Student"),
    association("student", { "@cardinality": "one", "@objectRef": "Student" }),
  ]),
  entity("Member", ["tenantId", "id", "name"], [
    primary("tenantId", "id"),
    association("allies", { "@cardinality": "many", "@objectRef": "Member", "@through": "Alliance", "@symmetric": true }),
  ]),
  entity("Alliance", ["aId", "aTenantId", "bTenantId", "bId"], [
    primary("aId", "aTenantId", "bTenantId", "bId"),
    reference("a", ["aId", "aTenantId"], "Member.id,tenantId"),
    reference("b", ["bTenantId", "bId"], "Member.tenantId,id"),
  ]),
] } };

const STATEMENTS = [
  "CREATE TABLE students (tenant_id INTEGER, id INTEGER, name TEXT)",
  "CREATE TABLE courses (tenant_id INTEGER, id INTEGER, name TEXT)",
  "CREATE TABLE enrollments (tenant_id INTEGER, student_id INTEGER, course_id INTEGER)",
  "CREATE TABLE friendships (tenant_id INTEGER, a_id INTEGER, b_id INTEGER)",
  "CREATE TABLE notes (id INTEGER, tenant_id INTEGER, student_id INTEGER, name TEXT)",
  "CREATE TABLE members (tenant_id INTEGER, id INTEGER, name TEXT)",
  "CREATE TABLE alliances (a_id INTEGER, a_tenant_id INTEGER, b_tenant_id INTEGER, b_id INTEGER)",
  "INSERT INTO students VALUES (1, 10, 'Ada'), (1, 11, 'Ben'), (1, 12, 'Dee'), (2, 10, 'Cy')",
  "INSERT INTO courses VALUES (1, 100, 'Algebra'), (1, 101, 'Biology'), (2, 100, 'Chess')",
  "INSERT INTO enrollments VALUES (1, 10, 100), (1, 11, 101), (2, 10, 100)",
  "INSERT INTO friendships VALUES (1, 11, 10), (1, 10, 11)",
  "INSERT INTO notes VALUES (1, 1, 11, 'late'), (2, 2, 10, 'early'), (3, 1, NULL, 'loose')",
  "INSERT INTO members VALUES (9, 1, 'Ida'), (3, 2, 'Jo'), (2, 3, 'Kim')",
  "INSERT INTO alliances VALUES (1, 9, 3, 2), (2, 3, 9, 1), (3, 2, 9, 1)",
];

let dir: string;
let db: Kysely<Record<string, Row>>;
let om: ObjectManager;

const names = (rows: unknown): string[] => (rows as { name: string }[]).map((r) => r.name).sort();

describe("ObjectManager: a reference over two columns", () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "composite-reference-"));
    db = new Kysely<Record<string, Row>>({ dialect: new LibsqlDialect({ url: `file:${join(dir, "test.db")}` }) });
    for (const s of STATEMENTS) await sql.raw(s).execute(db);
    const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(JSON.stringify(META))]);
    expect(errors).toEqual([]);
    om = new ObjectManager({ metadata: root, driver: kyselyDriver({ db, dialect: "sqlite" }) });
  });
  afterAll(async () => {
    await db?.destroy();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  test("a belongs-to, alone and included", async () => {
    const notes = await om.findMany("Note", {}, { include: ["student"], orderBy: ["id", "asc"] });
    expect(notes.map((n) => (n.student as { name: string } | null)?.name ?? null)).toEqual(["Ben", "Cy", null]);
    expect(((await om.relate("Note", notes[0]!, "student")) as { name: string }).name).toBe("Ben");
    expect(await om.relate("Note", notes[2]!, "student")).toBeNull();
  });

  test("its inverse", async () => {
    const students = await om.findMany("Student", {}, { include: ["notes"] });
    expect(Object.fromEntries(students.map((s) => [s.name, names(s.notes)]))).toEqual({
      Ada: [], Ben: ["late"], Dee: [], Cy: ["early"],
    });
  });

  test("a link table, alone and included", async () => {
    const students = await om.findMany("Student", {}, { include: ["courses"] });
    expect(Object.fromEntries(students.map((s) => [s.name, names(s.courses)]))).toEqual({
      Ada: ["Algebra"], Ben: ["Biology"], Dee: [], Cy: ["Chess"],
    });
    expect(names(await om.relate("Student", { tenantId: 1, id: 11 }, "courses"))).toEqual(["Biology"]);
  });

  test("a symmetric self-join, from both ends", async () => {
    const students = await om.findMany("Student", {}, { include: ["friends"] });
    expect(Object.fromEntries(students.map((s) => [s.name, names(s.friends)]))).toEqual({
      Ada: ["Ben"], Ben: ["Ada"], Dee: [], Cy: [],
    });
    expect(names(await om.relate("Student", { tenantId: 1, id: 10 }, "friends"))).toEqual(["Ben"]);
  });

  test("a symmetric self-join with reordered composite references deduplicates by field name without collapsing distinct rows", async () => {
    expect(names(await om.relate("Member", { tenantId: 9, id: 1 }, "allies"))).toEqual(["Jo", "Kim"]);
    expect(names(await om.relate("Member", { tenantId: 3, id: 2 }, "allies"))).toEqual(["Ida"]);
    const members = await om.findMany("Member", {}, { include: ["allies"] });
    expect(Object.fromEntries(members.map((m) => [m.name, names(m.allies)]))).toEqual({
      Ida: ["Jo", "Kim"],
      Jo: ["Ida"],
      Kim: ["Ida"],
    });
  });

  test("findById refuses composite PKs while load finds the exact two-part row", async () => {
    await expect(om.findById("Student", 1)).rejects.toThrow(/single-column primary key/i);
    expect((await om.load("Student:1,10"))?.name).toBe("Ada");
    expect((await om.load("Student:2,10"))?.name).toBe("Cy");
  });

  test("an include keeps one entry per link row, except on a symmetric self-join", async () => {
    await sql.raw("INSERT INTO enrollments VALUES (1, 10, 100)").execute(db);
    const [ada] = await om.findMany("Student", { tenantId: 1, id: 10 }, { include: ["courses", "friends"] });
    expect(names(ada!.courses)).toEqual(["Algebra", "Algebra"]);
    expect(names(ada!.friends)).toEqual(["Ben"]);
  });
});
