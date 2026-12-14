/**
 * `meta verify` — the unindexed-foreign-key authoring lint.
 *
 * `meta migrate` emits a FOREIGN KEY for every enforced `identity.reference` and no index
 * for its columns: Postgres and SQLite index the referenced side only. Every join from the
 * parent, and every ON DELETE from it, then scans the child table. Generating that index
 * automatically would propose a migration to every existing adopter in a patch release, so
 * this is ADVISORY: it names each foreign key with no index covering its columns and says
 * how to declare one. It never changes the exit code.
 */
import { describe, test, expect, afterAll } from "bun:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyCommand } from "../src/commands/verify.js";

const dirs: string[] = [];
afterAll(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); });

const MODEL = JSON.stringify({
  "metadata.root": {
    package: "tracker",
    children: [
      { "object.entity": { name: "Project", children: [
        { "source.rdb": { "@table": "projects" } },
        { "field.long": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
      ] } },
      { "object.entity": { name: "Member", children: [
        { "source.rdb": { "@table": "members" } },
        { "field.long": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
      ] } },
      { "object.entity": { name: "Issue", children: [
        { "source.rdb": { "@table": "issues" } },
        { "field.long": { name: "id" } },
        // Unindexed: the lint must name it.
        { "field.long": { name: "projectId", "@required": true } },
        // Covered by an index.lookup whose leading field is the FK column.
        { "field.long": { name: "assigneeId" } },
        { "field.string": { name: "status" } },
        // Covered by @unique (an implicit unique index).
        { "field.long": { name: "ownerId", "@unique": true } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "identity.reference": { name: "fkProject", "@fields": ["projectId"], "@references": "Project" } },
        { "identity.reference": { name: "fkAssignee", "@fields": ["assigneeId"], "@references": "Member" } },
        { "identity.reference": { name: "fkOwner", "@fields": ["ownerId"], "@references": "Member" } },
        { "index.lookup": { name: "byAssignee", "@fields": ["assigneeId", "status"] } },
      ] } },
    ],
  },
});

async function project(migrate?: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "verify-fk-index-"));
  dirs.push(root);
  await mkdir(join(root, "metaobjects"), { recursive: true });
  await writeFile(join(root, "metaobjects", "meta.tracker.json"), MODEL, "utf8");
  if (migrate !== undefined) {
    await mkdir(join(root, ".metaobjects"), { recursive: true });
    await writeFile(join(root, ".metaobjects", "config.json"), JSON.stringify({ schema_version: 1, migrate }), "utf8");
  }
  return root;
}

async function capture(fn: () => Promise<number>): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const log = console.log;
  const err = console.error;
  console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  try {
    return { code: await fn(), out: lines.join("\n") };
  } finally {
    console.log = log;
    console.error = err;
  }
}

describe("meta verify — unindexed foreign keys (advisory)", () => {
  test("names the unindexed FK, says how to declare the index, and does not fail the build", async () => {
    const root = await project();
    const { code, out } = await capture(() => verifyCommand([], root));
    expect(code).toBe(0);
    expect(out).toMatch(/1 foreign key\(s\) with no index/);
    expect(out).toContain("Issue.fkProject");
    expect(out).toContain("index.lookup");
    expect(out).toContain("projectId");
    expect(out).not.toContain("Issue.fkAssignee");
    expect(out).not.toContain("Issue.fkOwner");
  });

  test("names migrate.foreignKeyIndexes as the way to index every one", async () => {
    const root = await project();
    const { out } = await capture(() => verifyCommand([], root));
    expect(out).toContain('"migrate": { "foreignKeyIndexes": true }');
  });

  test("with migrate.foreignKeyIndexes on, migrate indexes the key, so there is nothing to name", async () => {
    const root = await project({ foreignKeyIndexes: true });
    const { code, out } = await capture(() => verifyCommand([], root));
    expect(code).toBe(0);
    expect(out).not.toContain("Issue.fkProject");
    expect(out).not.toMatch(/foreign key\(s\) with no index/);
  });

  test("--no-antipatterns suppresses it with the rest of the advisory tier", async () => {
    const root = await project();
    const { out } = await capture(() => verifyCommand(["--no-antipatterns"], root));
    expect(out).not.toContain("Issue.fkProject");
  });

  test("the structured payload carries the finding as an advisory row", async () => {
    const root = await project();
    const lines: string[] = [];
    const log = console.log;
    const err = console.error;
    console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
    console.error = () => {};
    try {
      expect(await verifyCommand([], root, undefined, "json")).toBe(0);
    } finally {
      console.log = log;
      console.error = err;
    }
    const payload = JSON.parse(lines.join("\n")) as { antiPatterns: { rows: { rule: string; construct: string }[] } };
    const rows = payload.antiPatterns.rows.filter((r) => r.rule === "unindexed-foreign-key");
    expect(rows.map((r) => r.construct)).toEqual(["tracker::Issue.fkProject"]);
  });

  // A cold review of 1.0.9-rc.4: a project whose only advisories were three unindexed FKs
  // got `help: "3 authored site(s) hand-roll what MetaObjects can model"` and the summary
  // "3 advisory anti-pattern finding(s)" — neither true of a missing index. Each kind of
  // advisory row is now counted under its own label.
  test("the structured summary and help label the finding as an FK index, not hand-rolling", async () => {
    const root = await project();
    const lines: string[] = [];
    const log = console.log;
    const err = console.error;
    console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
    console.error = () => {};
    try {
      expect(await verifyCommand([], root, undefined, "json")).toBe(0);
    } finally {
      console.log = log;
      console.error = err;
    }
    const payload = JSON.parse(lines.join("\n")) as { summary: string; help: string[] };
    expect(payload.summary).toContain("1 advisory finding(s)");
    expect(payload.summary).not.toContain("anti-pattern");
    const help = payload.help.join("\n");
    expect(help).toContain("foreign key(s) with no covering index");
    expect(help).toContain("index.lookup");
    expect(help).not.toContain("hand-roll");
  });
});

// The suggested name was `by<Field>`. Postgres index names are schema-wide, so two entities
// with the same FK field were both told `byAuditEntryId`, and taking the advice verbatim made
// `meta migrate` fail with ERR_DUPLICATE_SQL_NAME (found applying the advisory on an adopter).
// The suggestion names the entity too.
describe("meta verify — the suggested FK index name is unique per table", () => {
  test("two entities with the same FK field get different suggested names", async () => {
    const root = await mkdtemp(join(tmpdir(), "verify-fk-index-names-"));
    dirs.push(root);
    await mkdir(join(root, "metaobjects"), { recursive: true });
    const entity = (name: string, table: string) => ({ "object.entity": { name, children: [
      { "source.rdb": { "@table": table } },
      { "field.long": { name: "id" } },
      { "field.long": { name: "auditEntryId", "@required": true } },
      { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
      { "identity.reference": { name: "fkAudit", "@fields": ["auditEntryId"], "@references": "AuditEntry" } },
    ] } });
    await writeFile(join(root, "metaobjects", "meta.audit.json"), JSON.stringify({ "metadata.root": {
      package: "audit",
      children: [
        { "object.entity": { name: "AuditEntry", children: [
          { "source.rdb": { "@table": "audit_entries" } },
          { "field.long": { name: "id" } },
          { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        ] } },
        entity("Citation", "citations"),
        entity("Approval", "approvals"),
      ],
    } }), "utf8");
    const { out } = await capture(() => verifyCommand([], root));
    expect(out).toContain("name: citationByAuditEntryId");
    expect(out).toContain("name: approvalByAuditEntryId");
    expect(out).not.toContain("name: byAuditEntryId");
  });

  test("the baseline and a decline judge each key, not the summary of them", async () => {
    const root = await mkdtemp(join(tmpdir(), "verify-fk-index-baseline-"));
    dirs.push(root);
    await mkdir(join(root, "metaobjects"), { recursive: true });
    const entity = (name: string, table: string) => ({ "object.entity": { name, children: [
      { "source.rdb": { "@table": table } },
      { "field.long": { name: "id" } },
      { "field.long": { name: "auditEntryId", "@required": true } },
      { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
      { "identity.reference": { name: "fkAudit", "@fields": ["auditEntryId"], "@references": "AuditEntry" } },
    ] } });
    const write = (...entities: object[]) =>
      writeFile(join(root, "metaobjects", "meta.audit.json"), JSON.stringify({ "metadata.root": {
        package: "audit",
        children: [
          { "object.entity": { name: "AuditEntry", children: [
            { "source.rdb": { "@table": "audit_entries" } },
            { "field.long": { name: "id" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
          ] } },
          ...entities,
        ],
      } }), "utf8");

    await write(entity("Citation", "citations"), entity("Approval", "approvals"));
    await capture(() => verifyCommand(["--write-advisory-baseline"], root));

    // One key fewer is nothing new.
    await write(entity("Citation", "citations"));
    const fewer = await capture(() => verifyCommand(["--new-only"], root));
    expect(fewer.out).not.toContain("Citation.fkAudit");

    // One key more reports that key alone.
    await write(entity("Citation", "citations"), entity("Review", "reviews"));
    const more = await capture(() => verifyCommand(["--new-only"], root));
    expect(more.out).toContain("Review.fkAudit");
    expect(more.out).not.toContain("Citation.fkAudit");
  });

  test("several unindexed keys are one summary finding that still names each", async () => {
    const root = await mkdtemp(join(tmpdir(), "verify-fk-index-summary-"));
    dirs.push(root);
    await mkdir(join(root, "metaobjects"), { recursive: true });
    const entity = (name: string, table: string) => ({ "object.entity": { name, children: [
      { "source.rdb": { "@table": table } },
      { "field.long": { name: "id" } },
      { "field.long": { name: "auditEntryId", "@required": true } },
      { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
      { "identity.reference": { name: "fkAudit", "@fields": ["auditEntryId"], "@references": "AuditEntry" } },
    ] } });
    await writeFile(join(root, "metaobjects", "meta.audit.json"), JSON.stringify({ "metadata.root": {
      package: "audit",
      children: [
        { "object.entity": { name: "AuditEntry", children: [
          { "source.rdb": { "@table": "audit_entries" } },
          { "field.long": { name: "id" } },
          { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        ] } },
        entity("Citation", "citations"),
        entity("Approval", "approvals"),
      ],
    } }), "utf8");
    const lines: string[] = [];
    const log = console.log;
    const err = console.error;
    console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
    console.error = () => {};
    try {
      expect(await verifyCommand([], root, undefined, "json")).toBe(0);
    } finally {
      console.log = log;
      console.error = err;
    }
    const payload = JSON.parse(lines.join("\n")) as { antiPatterns: { rows: { rule: string; construct: string; message: string }[] } };
    const rows = payload.antiPatterns.rows.filter((r) => r.rule === "unindexed-foreign-key");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.construct.split(", ").sort()).toEqual(["audit::Approval.fkAudit", "audit::Citation.fkAudit"]);
    expect(rows[0]!.message).toStartWith("2 foreign key(s) have no index");
    expect(rows[0]!.message).toContain("name: citationByAuditEntryId");
    expect(rows[0]!.message).toContain("name: approvalByAuditEntryId");
  });
});
