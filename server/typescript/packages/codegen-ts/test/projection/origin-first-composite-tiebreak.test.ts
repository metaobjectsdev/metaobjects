// origin.first deterministic tie-break over every column of a composite primary key (2-part and 3-part).
// Proves both emitted SQL ORDER BY and live SQLite execution where two tied rows share every leading
// key part and differ only in the last key column (inserted in reverse key order).

import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { extractViewSpec } from "../../src/projection/extract-view-spec.js";
import { emitViewDdl } from "../../src/projection/view-ddl-emit.js";

const MODEL = {
  "metadata.root": {
    package: "acme::queue",
    children: [
      {
        "object.entity": {
          name: "Job",
          children: [
            { "source.rdb": { "@table": "jobs" } },
            { "field.long": { name: "id", "@required": true } },
            { "field.string": { name: "title", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
            { "relationship.composition": { name: "attempts", "@cardinality": "many", "@objectRef": "Attempt" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Attempt",
          children: [
            { "source.rdb": { "@table": "attempts" } },
            { "field.long": { name: "tenantId", "@required": true } },
            { "field.long": { name: "bucketId", "@required": true } },
            { "field.long": { name: "seq", "@required": true } },
            { "field.long": { name: "jobId", "@required": true } },
            { "field.int": { name: "priority", "@required": true } },
            { "field.string": { name: "note", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": ["tenantId", "bucketId", "seq"] } },
            { "identity.reference": { name: "jobRef", "@fields": ["jobId"], "@references": "Job" } },
          ],
        },
      },
      {
        "object.projection": {
          name: "JobSummary",
          children: [
            { "source.rdb": { "@table": "v_job_summary", "@kind": "view" } },
            { "field.long": { name: "id", extends: "Job.id" } },
            { "identity.primary": { name: "pk", extends: "Job.pk" } },
            {
              "field.string": {
                name: "topNote",
                children: [
                  {
                    "origin.first": {
                      "@of": "Attempt.note",
                      "@via": "Job.attempts",
                      "@orderBy": ["priority:asc"],
                    },
                  },
                ],
              },
            },
          ],
        },
      },
    ],
  },
};

describe("origin.first composite-PK tie-break", () => {
  test("ORDER BY appends every child PK column in key order and breaks ties on the last key part in SQLite", async () => {
    const { root, errors } = await new MetaDataLoader().load([
      new InMemoryStringSource(JSON.stringify(MODEL), { id: "meta.queue.json" }),
    ]);
    expect(errors).toEqual([]);
    const proj = root.findObject("JobSummary")!;
    const spec = extractViewSpec(proj, root, { columnNamingStrategy: "snake_case" });
    const ddl = emitViewDdl(spec, {
      dialect: "sqlite",
      baseTableName: "jobs",
      joinTables: { "acme::queue::Attempt": "attempts" },
    });

    // All three PK columns must appear in key order as the ASC tie-breaker.
    expect(ddl).toContain("a.tenant_id ASC, a.bucket_id ASC, a.seq ASC LIMIT 1");

    // Execute on real SQLite: insert the HIGHER last key part (seq=20) BEFORE seq=10
    // with identical priority, tenant_id, and bucket_id. Without `a.seq ASC`, SQLite
    // returns insertion order ("later-row") instead of ("earlier-key").
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE jobs (id INTEGER PRIMARY KEY, title TEXT NOT NULL);
      CREATE TABLE attempts (
        tenant_id INTEGER NOT NULL,
        bucket_id INTEGER NOT NULL,
        seq INTEGER NOT NULL,
        job_id INTEGER NOT NULL,
        priority INTEGER NOT NULL,
        note TEXT NOT NULL,
        PRIMARY KEY (tenant_id, bucket_id, seq)
      );
      INSERT INTO jobs (id, title) VALUES (1, 'Export');
      INSERT INTO attempts (tenant_id, bucket_id, seq, job_id, priority, note) VALUES
        (1, 5, 20, 1, 10, 'seq-20'),
        (1, 5, 10, 1, 10, 'seq-10');
    `);
    db.exec(ddl);
    const row = db.query("SELECT id, top_note FROM v_job_summary WHERE id = 1").get() as {
      id: number;
      top_note: string;
    };
    expect(row.top_note).toBe("seq-10");
    db.close();
  });
});
