// A reference over more than one column must join on EVERY column of the key, wherever the
// generators turn it into a relation or a join. The first column alone (a tenant, say) matches
// other rows of the same tenant.
//
// Executed on a real SQLite database: the generated Drizzle relations(), the generated
// many-to-many route, and the views `meta migrate` creates. Two rows share the first key column
// on purpose, and one key's second column repeats under another tenant.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Database } from "bun:sqlite";
import Fastify, { type FastifyInstance } from "fastify";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { runGen } from "../src/runner.js";
import { defineConfig } from "../src/metaobjects-config.js";
import { buildProjectionViews } from "../src/projection/build-projection-views.js";
import { entityFile } from "../src/reference/entity.js";
import { queriesFile } from "../src/reference/queries.js";
import { routesFile } from "../src/reference/routes.js";
import { contractTypes } from "../src/reference/contract-types.js";
import { serviceFile } from "../src/reference/service.js";
import { buildRelationMap } from "../src/relation-resolver.js";
import { makeRenderContext } from "../src/render-context.js";
import { buildRecordLayout } from "../src/templates/record-groups.js";
import { resolveWholeFormLayout } from "../src/templates/form-whole.js";
import { removeTree } from "../src/scratch-dir.js";

const entity = (name: string, table: string, fields: string[], children: unknown[]): unknown => ({
  "object.entity": {
    name,
    children: [
      { "source.rdb": { "@table": table } },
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

const META = {
  "metadata.root": {
    package: "acme",
    children: [
      entity("Student", "students", ["tenantId", "id", "name"], [
        primary("tenantId", "id"),
        association("courses", { "@cardinality": "many", "@objectRef": "Course", "@through": "Enrollment" }),
        association("mentors", { "@cardinality": "many", "@objectRef": "Student", "@through": "Mentorship", "@sourceRefField": "pupilId" }),
      ]),
      entity("Course", "courses", ["tenantId", "id", "name"], [primary("tenantId", "id")]),
      entity("Enrollment", "enrollments", ["tenantId", "studentId", "courseId"], [
        primary("tenantId", "studentId", "courseId"),
        reference("student", ["tenantId", "studentId"], "Student"),
        reference("course", ["tenantId", "courseId"], "Course"),
      ]),
      // The key's columns are named in another order than the referenced key declares them.
      entity("Mentorship", "mentorships", ["tenantId", "pupilId", "mentorId"], [
        primary("tenantId", "pupilId", "mentorId"),
        reference("pupil", ["pupilId", "tenantId"], "Student.id,tenantId"),
        reference("mentor", ["mentorId", "tenantId"], "Student.id,tenantId"),
      ]),
      entity("Catalog", "catalogs", ["id", "name"], [
        primary("id"),
        association("courses", { "@cardinality": "many", "@objectRef": "Course", "@through": "CatalogCourse" }),
      ]),
      entity("CatalogCourse", "catalog_courses", ["catalogId", "courseTenantId", "courseId"], [
        primary("catalogId", "courseTenantId", "courseId"),
        reference("catalog", ["catalogId"], "Catalog"),
        reference("course", ["courseTenantId", "courseId"], "Course"),
      ]),
      // An id that is unique by itself, beside its tenant: the route can address the row.
      entity("Person", "persons", ["id", "tenantId", "name"], [
        primary("id", "tenantId"),
        association("friends", { "@cardinality": "many", "@objectRef": "Person", "@through": "Friendship", "@symmetric": true }),
      ]),
      entity("Friendship", "friendships", ["aId", "aTenantId", "bId", "bTenantId"], [
        primary("aId", "aTenantId", "bId", "bTenantId"),
        reference("a", ["aId", "aTenantId"], "Person"),
        reference("b", ["bId", "bTenantId"], "Person"),
      ]),
      entity("Note", "notes", ["id", "tenantId", "studentId", "name"], [
        primary("id"),
        reference("studentRef", ["tenantId", "studentId"], "Student"),
        association("student", { "@cardinality": "one", "@objectRef": "Student" }),
      ]),
      { "object.projection": { name: "NoteView", children: [
        { "source.rdb": { "@kind": "view", "@view": "v_notes" } },
        { "field.long": { name: "id", extends: "Note.id" } },
        { "field.string": { name: "studentName", children: [
          { "origin.passthrough": { "@from": "Student.name", "@via": "Note.student" } }] } },
        { "identity.primary": { name: "pk", extends: "Note.pk" } },
      ] } },
      { "object.projection": { name: "StudentView", children: [
        { "source.rdb": { "@kind": "view", "@view": "v_students" } },
        { "field.long": { name: "tenantId", extends: "Student.tenantId" } },
        { "field.long": { name: "id", extends: "Student.id" } },
        { "field.int": { name: "noteCount", children: [
          { "origin.aggregate": { "@agg": "count", "@of": "Note.id", "@via": "Student.notes" } }] } },
        { "field.string": { name: "lastNote", children: [
          { "origin.first": { "@of": "Note.name", "@via": "Student.notes", "@orderBy": ["id:desc"] } }] } },
        { "identity.primary": { name: "pk", extends: "Student.pk" } },
      ] } },
    ],
  },
};

const ROWS = `
  INSERT INTO students VALUES (1, 10, 'Ada'), (1, 11, 'Ben'), (2, 10, 'Cy');
  INSERT INTO courses VALUES (1, 100, 'Algebra'), (1, 101, 'Biology'), (2, 100, 'Chess');
  INSERT INTO enrollments VALUES (1, 10, 100), (1, 11, 101), (2, 10, 100);
  INSERT INTO mentorships VALUES (1, 11, 10);
  INSERT INTO catalogs VALUES (7, 'Spring');
  INSERT INTO catalog_courses VALUES (7, 1, 101);
  INSERT INTO persons VALUES (1, 1, 'Eve'), (2, 1, 'Fay'), (2, 2, 'Gus');
  INSERT INTO friendships VALUES (1, 1, 2, 2), (2, 1, 3, 1);
  INSERT INTO notes VALUES (1, 1, 11, 'late'), (2, 2, 10, 'early');
`;
const DDL = `
  CREATE TABLE students (tenant_id INTEGER, id INTEGER, name TEXT, PRIMARY KEY (tenant_id, id));
  CREATE TABLE courses (tenant_id INTEGER, id INTEGER, name TEXT, PRIMARY KEY (tenant_id, id));
  CREATE TABLE enrollments (tenant_id INTEGER, student_id INTEGER, course_id INTEGER);
  CREATE TABLE mentorships (tenant_id INTEGER, pupil_id INTEGER, mentor_id INTEGER);
  CREATE TABLE catalogs (id INTEGER PRIMARY KEY, name TEXT);
  CREATE TABLE catalog_courses (catalog_id INTEGER, course_tenant_id INTEGER, course_id INTEGER);
  CREATE TABLE persons (id INTEGER, tenant_id INTEGER, name TEXT, PRIMARY KEY (id, tenant_id));
  CREATE TABLE friendships (a_id INTEGER, a_tenant_id INTEGER, b_id INTEGER, b_tenant_id INTEGER);
  CREATE TABLE notes (id INTEGER PRIMARY KEY, tenant_id INTEGER, student_id INTEGER, name TEXT);
`;

let repo: string;
let root: MetaRoot;
let sqlite: Database;
// biome-ignore lint/suspicious/noExplicitAny: the generated schema is loaded at run time
let db: any;
let app: FastifyInstance;

const source = (name: string): string => readFileSync(join(repo, "out", `${name}.ts`), "utf8");

describe("a reference over two columns, on a real database", () => {
  beforeAll(async () => {
    const loaded = await new MetaDataLoader({ strict: true }).load([new InMemoryStringSource(JSON.stringify(META))]);
    expect(loaded.errors).toEqual([]);
    root = loaded.root;
    // Beside the tests, so the generated modules resolve this package's dependencies.
    repo = mkdtempSync(join(import.meta.dir, ".composite-reference-"));
    writeFileSync(join(repo, "db.ts"), "export type Db = any;\nexport const db: any = new Proxy({}, { get: (_, k) => (globalThis as any).__compositeDb[k] });\n");
    await runGen({
      config: defineConfig({ outDir: join(repo, "out"), dialect: "sqlite", extStyle: "none", dbImport: "../db", generators: [entityFile(), queriesFile(), routesFile({ runtimeImport: "@metaobjectsdev/runtime-ts" })] }),
      metadata: root,
      projectRoot: repo,
    });
    await runGen({
      config: defineConfig({ outDir: join(repo, "service"), dialect: "sqlite", extStyle: "none", dbImport: "../db", generators: [entityFile(), contractTypes(), serviceFile()] }),
      metadata: root,
      projectRoot: repo,
    });
    sqlite = new Database(":memory:");
    sqlite.exec(DDL);
    sqlite.exec(ROWS);
    const load = (name: string): Promise<Record<string, unknown>> => import(pathToFileURL(join(repo, "out", `${name}.ts`)).href);
    const schema = Object.assign({}, ...await Promise.all(
      ["Student", "Course", "Enrollment", "Mentorship", "Catalog", "CatalogCourse", "Note"].map(load),
    ));
    db = drizzle(sqlite, { schema });
    (globalThis as Record<string, unknown>).__compositeDb = db;
    app = Fastify();
    const { catalogRoutes } = (await load("Catalog.routes")) as { catalogRoutes: (f: FastifyInstance) => Promise<void> };
    await catalogRoutes(app);
    const { personRoutes } = (await load("Person.routes")) as { personRoutes: (f: FastifyInstance) => Promise<void> };
    await personRoutes(app);
  });
  afterAll(async () => {
    await app?.close();
    sqlite?.close();
    if (repo !== undefined) removeTree(repo);
  });

  test("the relation of a belongs-to finds the one row its whole key names", async () => {
    const rows = await db.query.notes.findMany({ with: { student: true }, orderBy: (n: { id: unknown }) => n.id });
    expect(rows.map((r: { student: { name: string } }) => r.student.name)).toEqual(["Ben", "Cy"]);
  });

  test("both sides of the link table join on the whole key", async () => {
    const students = await db.query.students.findMany({ with: { courses: { with: { course: true, student: true } } } });
    const seen = students.map((s: { name: string; courses: { course: { name: string }; student: { name: string } }[] }) =>
      [s.name, s.courses.map((c) => `${c.course.name}/${c.student.name}`)]);
    expect(seen).toEqual([["Ada", ["Algebra/Ada"]], ["Ben", ["Biology/Ben"]], ["Cy", ["Chess/Cy"]]]);
  });

  test("a self-join pairs each column with the one its reference names", async () => {
    const rows = await db.query.mentorships.findMany({ with: { pupil: true, mentor: true } });
    expect(rows.map((r: { pupil: { name: string }; mentor: { name: string } }) => [r.pupil.name, r.mentor.name])).toEqual([["Ben", "Ada"]]);
    expect(source("Mentorship")).toContain("references: [students.id, students.tenantId]");
  });

  test("the many-to-many route answers only the linked rows", async () => {
    const res = await app.inject({ method: "GET", url: "/catalogs/7/courses" });
    expect(res.statusCode).toBe(200);
    expect(res.json().map((c: { name: string }) => c.name)).toEqual(["Biology"]);
  });

  test("a symmetric route joins both ends on the whole key", async () => {
    const res = await app.inject({ method: "GET", url: "/persons/1/friends" });
    expect(res.json().map((p: { name: string }) => p.name)).toEqual(["Gus"]);
    expect(source("Person.routes")).toContain("sourceKey: [");
  });

  test("the generated service reads the relation on the whole key", async () => {
    const files = readdirSync(join(repo, "service"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
    const service = files.map((f) => readFileSync(join(repo, "service", f), "utf8")).find((s) => s.includes("function coursesOfCatalog"));
    expect(service).toContain('targetKey: [{ junction: "course_tenant_id", target: "tenant_id" }, { junction: "course_id", target: "id" }],');
  });

  test("a view joins and correlates on the whole key", async () => {
    for (const view of buildProjectionViews(root, { dialect: "sqlite" })) sqlite.exec(`CREATE VIEW ${view.name} AS ${view.sql}`);
    expect(sqlite.query("SELECT id, student_name FROM v_notes ORDER BY id").all()).toEqual([
      { id: 1, student_name: "Ben" }, { id: 2, student_name: "Cy" },
    ]);
    expect(sqlite.query("SELECT tenant_id, id, note_count, last_note FROM v_students ORDER BY tenant_id, id").all()).toEqual([
      { tenant_id: 1, id: 10, note_count: 0, last_note: null },
      { tenant_id: 1, id: 11, note_count: 1, last_note: "late" },
      { tenant_id: 2, id: 10, note_count: 1, last_note: "early" },
    ]);
  });
});

test("a reference whose columns do not pair with the key gets no relation, and says why", async () => {
  const model = { "metadata.root": { package: "acme", children: [
    entity("Student", "students", ["id"], [primary("id")]),
    entity("Note", "notes", ["id", "tenantId", "studentId"], [
      primary("id"),
      reference("studentRef", ["tenantId", "studentId"], "Student"),
      association("student", { "@cardinality": "one", "@objectRef": "Student" }),
    ]),
  ] } };
  const loaded = await new MetaDataLoader({ strict: true }).load([new InMemoryStringSource(JSON.stringify(model))]);
  expect(loaded.errors).toEqual([]);
  const warnings: string[] = [];
  expect(buildRelationMap(loaded.root, (m) => warnings.push(m)).get("Note")).toBeUndefined();
  expect(warnings.join()).toContain('identity.reference "studentRef" on "Note" has 2 @fields (tenantId, studentId)');
});

test("view-group record and form layouts do not fall back to the first column of a composite reference", async () => {
  const model = { "metadata.root": { package: "acme", children: [
    entity("Student", "students", ["tenantId", "id", "name"], [
      primary("tenantId", "id"),
      { "group.views": { name: "summary", "@views": ["name"] } },
    ]),
    entity("Note", "notes", ["id", "tenantId", "studentId", "name"], [
      primary("id"),
      reference("studentRef", ["tenantId", "studentId"], "Student"),
      association("student", { "@cardinality": "one", "@objectRef": "Student" }),
      { "group.views": { name: "view", "@views": ["name", "student", "student.summary"] } },
      { "group.views": { name: "update", "@views": ["name", "student.summary"] } },
    ]),
  ] } };
  const loaded = await new MetaDataLoader({ strict: true }).load([new InMemoryStringSource(JSON.stringify(model))]);
  expect(loaded.errors).toEqual([]);
  const note = loaded.root.objects().find((o) => o.name === "Note")!;
  const ctx = makeRenderContext({
    dialect: "sqlite",
    loadedRoot: loaded.root,
    outDir: "out",
    dbImport: "../db",
    pkMap: new Map(),
    relationMap: buildRelationMap(loaded.root),
  });
  const recordLayout = buildRecordLayout(note, ctx);
  expect(recordLayout.referenceEntries).toEqual([]);
  expect(recordLayout.blocks).toEqual([]);
  expect(() => resolveWholeFormLayout(note, "update", undefined, note.fields())).toThrow(/no matching identity\.reference/);
});
