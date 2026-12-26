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

describe("meta verify — unindexed @sortable/@filterable fields and symmetric M:N (advisory)", () => {
  const QUERY_MODEL = JSON.stringify({
    "metadata.root": {
      package: "shop",
      children: [
        { "object.value": { name: "Address", children: [
          { "field.string": { name: "city", "@filterable": true } },
        ] } },
        { "object.entity": { name: "Ghost", children: [
          // No source.rdb (no table) — must not be reported.
          { "field.long": { name: "id" } },
          { "field.string": { name: "label", "@sortable": true } },
          { "identity.primary": { name: "pk", "@fields": ["id"] } },
        ] } },
        { "object.entity": { name: "Category", children: [
          { "source.rdb": { "@table": "categories" } },
          { "field.long": { name: "id" } },
          { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        ] } },
        { "object.entity": { name: "Product", children: [
          { "source.rdb": { "@table": "products" } },
          // PK first column: covered.
          { "field.long": { name: "id", "@sortable": true } },
          // @unique field: covered by implicit unique index.
          { "field.string": { name: "sku", "@unique": true, "@filterable": true } },
          // First column of identity.secondary: covered.
          { "field.string": { name: "slug", "@filterable": true } },
          // Second column of identity.secondary: NOT leading, must be reported.
          { "field.string": { name: "region", "@filterable": true } },
          // First column of index.lookup: covered.
          { "field.string": { name: "status", "@filterable": true } },
          // Second column of index.lookup: NOT leading, must be reported.
          { "field.int": { name: "rank", "@sortable": true } },
          // Leading column of a PARTIAL index.lookup (@where): does NOT cover unfiltered queries, must be reported.
          { "field.string": { name: "kind", "@filterable": true } },
          // Unindexed @sortable + @filterable: must be reported.
          { "field.string": { name: "name", "@filterable": true, "@sortable": true } },
          // Marked @db.indexed: true: suppressed.
          { "field.string": { name: "tag", "@filterable": true, "@db.indexed": true } },
          // Unindexed FK also marked @filterable: reported by unindexed-foreign-key only, not twice.
          { "field.long": { name: "categoryId", "@required": true, "@filterable": true } },
          { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
          { "identity.secondary": { name: "bySlugRegion", "@fields": ["slug", "region"] } },
          { "identity.reference": { name: "fkCategory", "@fields": ["categoryId"], "@references": "Category" } },
          { "index.lookup": { name: "byStatusRank", "@fields": ["status", "rank"] } },
          { "index.lookup": { name: "byKindPartial", "@fields": ["kind"], "@where": "kind <> 'archived'" } },
        ] } },
        { "object.projection": { name: "ProductSummary", children: [
          { "source.rdb": { "@kind": "view", "@view": "v_product_summary" } },
          { "field.long": { name: "id", extends: "Product.id" } },
          { "field.string": { name: "name", "@sortable": true, "@filterable": true, children: [
            { "origin.passthrough": { "@from": "Product.name" } },
          ] } },
          { "identity.primary": { name: "pk", extends: "Product.pk" } },
        ] } },
      ],
    },
  });

  test("the suggested index name is not one a partial index already uses", async () => {
    const root = await queryProject();
    await writeFile(
      join(root, "metaobjects", "meta.shop.json"),
      QUERY_MODEL.replace("byKindPartial", "productByKind"),
      "utf8",
    );
    const { json } = await captureJson(() => verifyCommand([], root, undefined, "json"));
    const rows = (json.antiPatterns as { rows: { construct: string; message: string }[] }).rows;
    expect(rows.find((r) => r.construct === "shop::Product.kind")!.message)
      .toContain("index.lookup: { name: productByKind2, fields: kind }");
  });

  async function queryProject(migrate?: Record<string, unknown>, configTs?: string): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "verify-query-index-"));
    dirs.push(root);
    await mkdir(join(root, "metaobjects"), { recursive: true });
    await writeFile(join(root, "metaobjects", "meta.shop.json"), QUERY_MODEL, "utf8");
    if (migrate !== undefined) {
      await mkdir(join(root, ".metaobjects"), { recursive: true });
      await writeFile(join(root, ".metaobjects", "config.json"), JSON.stringify({ schema_version: 1, migrate }), "utf8");
    }
    if (configTs !== undefined) {
      await writeFile(join(root, "metaobjects.config.ts"), configTs, "utf8");
    }
    return root;
  }

  async function captureJson(fn: () => Promise<number>): Promise<{ code: number; json: Record<string, unknown> }> {
    const lines: string[] = [];
    const log = console.log;
    const err = console.error;
    console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
    console.error = () => {};
    let code = 0;
    try {
      code = await fn();
    } finally {
      console.log = log;
      console.error = err;
    }
    return { code, json: JSON.parse(lines.join("\n")) as Record<string, unknown> };
  }

  test("reports only unindexed table fields, excludes covered/views/sourceless/@db.indexed/unindexed-FKs, summarizes to 1 text line naming fields up to --limit, and lists all in JSON", async () => {
    const root = await queryProject();
    const text = await capture(() => verifyCommand([], root));
    expect(text.code).toBe(0);
    // Plain meta verify does not double-report via the loader's [filterable-without-index] warning.
    expect(text.out).not.toContain("[filterable-without-index]");
    // One header + one summary line naming all 4 fields, one exact edit, small-table note, and --format json.
    expect(text.out).toContain("4 @sortable/@filterable field(s) with no covering index");
    expect(text.out).toContain("Product.region, Product.rank, Product.kind, Product.name");
    expect(text.out).toContain("A small table does not need an index");
    expect(text.out).toContain("index.lookup: { name: productByRegion, fields: region }");
    expect(text.out).toContain("meta verify --format json");

    // --limit caps the named fields inside the single summary line and says how many more.
    const limited = await capture(() => verifyCommand(["--limit", "2"], root));
    expect(limited.code).toBe(0);
    expect(limited.out).toContain("Product.region, Product.rank, …and 2 more");
    expect(limited.out).not.toContain("Product.kind");

    const { code, json } = await captureJson(() => verifyCommand([], root, undefined, "json"));
    expect(code).toBe(0);
    const rows = (json.antiPatterns as { rows: { rule: string; construct: string; message: string }[] }).rows
      .filter((r) => r.rule === "unindexed-query-field");
    expect(rows.map((r) => r.construct)).toEqual([
      "shop::Product.region",
      "shop::Product.rank",
      "shop::Product.kind",
      "shop::Product.name",
    ]);
    for (const r of rows) {
      expect(r.message).toContain("A small table does not need an index");
      expect(r.message).toContain("index.lookup:");
    }
    // Views, value objects, sourceless entities, PK/unique/leading-index fields, @db.indexed, and unindexed FKs are excluded.
    const constructs = rows.map((r) => r.construct);
    expect(constructs).not.toContain("shop::Address.city");
    expect(constructs).not.toContain("shop::Ghost.label");
    expect(constructs).not.toContain("shop::ProductSummary.name");
    expect(constructs).not.toContain("shop::Product.id");
    expect(constructs).not.toContain("shop::Product.sku");
    expect(constructs).not.toContain("shop::Product.slug");
    expect(constructs).not.toContain("shop::Product.status");
    expect(constructs).not.toContain("shop::Product.tag");
    expect(constructs).not.toContain("shop::Product.categoryId");

    // Help line describes the rule accurately, never as hand-rolling.
    const help = (json.help as string[]).join("\n");
    expect(help).toContain('4 @sortable/@filterable field(s) with no covering index');
    expect(help).toContain("small table");
    expect(help).not.toContain("hand-roll");
  });

  test("baselines and declines judge each @sortable/@filterable field individually", async () => {
    const root = await queryProject();
    // Write baseline covering all 3 fields.
    await capture(() => verifyCommand(["--write-advisory-baseline"], root));
    const afterBaseline = await captureJson(() => verifyCommand(["--new-only"], root, undefined, "json"));
    const freshRows = (afterBaseline.json.antiPatterns as { rows: { rule: string }[] }).rows
      .filter((r) => r.rule === "unindexed-query-field");
    expect(freshRows).toHaveLength(0);

    // Add a 4th unindexed @sortable field — only the new field is reported under --new-only.
    const expanded = JSON.parse(QUERY_MODEL) as { "metadata.root": { children: Array<Record<string, { name: string; children: unknown[] }>> } };
    const prod = expanded["metadata.root"].children.find((c) => c["object.entity"]?.name === "Product")!["object.entity"]!;
    prod.children.push({ "field.string": { name: "brand", "@sortable": true } });
    await writeFile(join(root, "metaobjects", "meta.shop.json"), JSON.stringify(expanded), "utf8");

    const oneNew = await captureJson(() => verifyCommand(["--new-only"], root, undefined, "json"));
    const newFieldRows = (oneNew.json.antiPatterns as { rows: { rule: string; construct: string }[] }).rows
      .filter((r) => r.rule === "unindexed-query-field");
    expect(newFieldRows.map((r) => r.construct)).toEqual(["shop::Product.brand"]);

    // Declining one specific construct removes only that field.
    const declineRoot = await queryProject(
      undefined,
      `export default { outDir: "gen", generators: [], verify: { antiPatternIgnore: [{ rule: "unindexed-query-field", construct: "shop::Product.region", reason: "tiny lookup table" }] } };\n`,
    );
    const declined = await captureJson(() => verifyCommand([], declineRoot, undefined, "json"));
    const kept = (declined.json.antiPatterns as { rows: { rule: string; construct: string }[] }).rows
      .filter((r) => r.rule === "unindexed-query-field");
    expect(kept.map((r) => r.construct)).toEqual(["shop::Product.rank", "shop::Product.kind", "shop::Product.name"]);
  });

  test("reports a symmetric M:N table with no reverse-side index on its own line, and goes silent once indexed", async () => {
    const makeM2mModel = (withReverseIndex: boolean) => JSON.stringify({
      "metadata.root": {
        package: "social",
        children: [
          { "object.entity": { name: "Person", children: [
            { "source.rdb": { "@table": "people" } },
            { "field.long": { name: "id" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            { "relationship.association": { name: "friends", "@cardinality": "many", "@objectRef": "Person", "@through": "Friendship", "@symmetric": true } },
          ] } },
          { "object.entity": { name: "Friendship", children: [
            { "source.rdb": { "@table": "friendships" } },
            { "field.long": { name: "personAId", "@required": true } },
            { "field.long": { name: "personBId", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": ["personAId", "personBId"] } },
            { "identity.reference": { name: "refA", "@fields": ["personAId"], "@references": "Person" } },
            { "identity.reference": { name: "refB", "@fields": ["personBId"], "@references": "Person" } },
            ...(withReverseIndex ? [{ "index.lookup": { name: "friendshipByPersonBId", "@fields": ["personBId"] } }] : []),
          ] } },
        ],
      },
    });

    const root = await mkdtemp(join(tmpdir(), "verify-sym-m2m-"));
    dirs.push(root);
    await mkdir(join(root, "metaobjects"), { recursive: true });
    await writeFile(join(root, "metaobjects", "meta.social.json"), makeM2mModel(false), "utf8");

    const text = await capture(() => verifyCommand([], root));
    expect(text.code).toBe(0);
    expect(text.out).toContain("1 symmetric many-to-many table(s) with no index for the reverse side");
    expect(text.out).toContain("Friendship.personBId");
    expect(text.out).toContain("index.lookup: { name: friendshipByPersonBId, fields: personBId }");
    expect(text.out).toContain("A small table does not need an index");
    // personAId is the first column of the composite PK, so it must NOT be reported.
    expect(text.out).not.toContain("Friendship.personAId");

    const { json } = await captureJson(() => verifyCommand([], root, undefined, "json"));
    const rows = (json.antiPatterns as { rows: { rule: string; construct: string }[] }).rows
      .filter((r) => r.rule === "unindexed-symmetric-m2m");
    expect(rows.map((r) => r.construct)).toEqual(["social::Friendship.personBId"]);

    // Adding the declared index silences it.
    await writeFile(join(root, "metaobjects", "meta.social.json"), makeM2mModel(true), "utf8");
    const indexed = await capture(() => verifyCommand([], root));
    expect(indexed.code).toBe(0);
    expect(indexed.out).not.toContain("symmetric many-to-many table(s)");

    // Enabling migrate.foreignKeyIndexes also covers the reverse FK and silences it.
    await writeFile(join(root, "metaobjects", "meta.social.json"), makeM2mModel(false), "utf8");
    await mkdir(join(root, ".metaobjects"), { recursive: true });
    await writeFile(join(root, ".metaobjects", "config.json"), JSON.stringify({ schema_version: 1, migrate: { foreignKeyIndexes: true } }), "utf8");
    const withFkIdx = await capture(() => verifyCommand([], root));
    expect(withFkIdx.code).toBe(0);
    expect(withFkIdx.out).not.toContain("symmetric many-to-many table(s)");
  });

  test("a TPH subtype-only @filterable field suggests declaring index.lookup on the subtype, and goes silent once declared", async () => {
    const makeTphModel = (opts: { withBaseField?: boolean; withSubtypeIndex?: boolean; withSubtypeFk?: boolean; withSubtypeFkIndex?: boolean } = {}) => JSON.stringify({
      "metadata.root": {
        package: "billing",
        children: [
          ...(opts.withSubtypeFk ? [{ "object.entity": { name: "Campaign", children: [
            { "source.rdb": { "@table": "campaigns" } },
            { "field.long": { name: "id" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
          ] } }] : []),
          { "object.entity": { name: "Auth", "@discriminator": "kind", children: [
            { "source.rdb": { "@table": "auths" } },
            { "field.long": { name: "id" } },
            { "field.enum": { name: "kind", "@values": ["coupon", "card"], "@required": true } },
            ...(opts.withBaseField ? [{ "field.string": { name: "reference", "@sortable": true } }] : []),
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
          ] } },
          { "object.entity": { name: "CouponAuth", extends: "Auth", "@discriminatorValue": "coupon", children: [
            { "field.int": { name: "couponAmount", "@filterable": true } },
            ...(opts.withSubtypeIndex ? [{ "index.lookup": { name: "couponAuthByCouponAmount", "@fields": ["couponAmount"] } }] : []),
            ...(opts.withSubtypeFk ? [
              { "field.long": { name: "campaignId" } },
              { "identity.reference": { name: "fkCampaign", "@fields": ["campaignId"], "@references": "Campaign" } },
              ...(opts.withSubtypeFkIndex ? [{ "index.lookup": { name: "couponAuthByCampaignId", "@fields": ["campaignId"] } }] : []),
            ] : []),
          ] } },
        ],
      },
    });

    const root = await mkdtemp(join(tmpdir(), "verify-tph-query-index-"));
    dirs.push(root);
    await mkdir(join(root, "metaobjects"), { recursive: true });
    await writeFile(join(root, "metaobjects", "meta.billing.json"), makeTphModel(), "utf8");

    const text = await capture(() => verifyCommand([], root));
    expect(text.code).toBe(0);
    expect(text.out).toContain("CouponAuth.couponAmount");
    expect(text.out).toContain("A small table does not need an index");
    expect(text.out).toContain("declare on CouponAuth: index.lookup: { name: couponAuthByCouponAmount, fields: couponAmount }");
    expect(text.out).not.toContain("cannot be declared");
    expect(text.out).not.toContain("informational and can be declined");

    const { json } = await captureJson(() => verifyCommand([], root, undefined, "json"));
    const rows = (json.antiPatterns as { rows: { rule: string; construct: string; message: string }[] }).rows
      .filter((r) => r.rule === "unindexed-query-field");
    expect(rows.map((r) => r.construct)).toEqual(["billing::CouponAuth.couponAmount"]);
    expect(rows[0]!.message).toContain("declare on CouponAuth: index.lookup: { name: couponAuthByCouponAmount, fields: couponAmount }");

    // Declaring the suggested index.lookup on the subtype silences the advisory.
    await writeFile(join(root, "metaobjects", "meta.billing.json"), makeTphModel({ withSubtypeIndex: true }), "utf8");
    const silenced = await capture(() => verifyCommand([], root));
    expect(silenced.code).toBe(0);
    expect(silenced.out).not.toContain("CouponAuth.couponAmount");
    expect(silenced.out).not.toContain("@sortable/@filterable field(s) with no covering index");

    // When a base field is also unindexed, both are reported with working edits and no stale caveat.
    await writeFile(join(root, "metaobjects", "meta.billing.json"), makeTphModel({ withBaseField: true }), "utf8");
    const mixed = await capture(() => verifyCommand([], root));
    expect(mixed.code).toBe(0);
    expect(mixed.out).toContain("2 @sortable/@filterable field(s)");
    expect(mixed.out).toContain("index.lookup: { name: authByReference, fields: reference }");
    expect(mixed.out).not.toContain("can be declared for subtype-only fields today");

    // An unindexed FK on a subtype-only field suggests declaring index.lookup on the subtype, and goes silent once declared.
    await writeFile(join(root, "metaobjects", "meta.billing.json"), makeTphModel({ withSubtypeIndex: true, withSubtypeFk: true }), "utf8");
    const fkUnindexed = await capture(() => verifyCommand([], root));
    expect(fkUnindexed.code).toBe(0);
    expect(fkUnindexed.out).toContain("CouponAuth.fkCampaign");
    expect(fkUnindexed.out).toContain("name: couponAuthByCampaignId, fields: campaignId");

    await writeFile(join(root, "metaobjects", "meta.billing.json"), makeTphModel({ withSubtypeIndex: true, withSubtypeFk: true, withSubtypeFkIndex: true }), "utf8");
    const fkIndexed = await capture(() => verifyCommand([], root));
    expect(fkIndexed.code).toBe(0);
    expect(fkIndexed.out).not.toContain("CouponAuth.fkCampaign");
  });

  test("@textSortCase advises the exact expression or collation index and silences once declared", async () => {
    const makeGridModel = (mode: "insensitive" | "sensitive", extraIndexes: unknown[] = []) => JSON.stringify({
      "metadata.root": {
        package: "produce",
        children: [
          { "object.entity": { name: "Item", children: [
            { "source.rdb": { "@table": "items" } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "name", "@sortable": true } },
            { "field.int": { name: "rank", "@sortable": true } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            { "layout.dataGrid": { name: "default", "@columns": ["name", "rank"], "@textSortCase": mode } },
            ...extraIndexes,
          ] } },
        ],
      },
    });

    // Postgres insensitive: advises lower(name) COLLATE "C" on text field, plain fields on int field.
    const pgRoot = await mkdtemp(join(tmpdir(), "verify-text-sort-pg-"));
    dirs.push(pgRoot);
    await mkdir(join(pgRoot, "metaobjects"), { recursive: true });
    await writeFile(join(pgRoot, "metaobjects", "meta.produce.json"), makeGridModel("insensitive"), "utf8");

    const pgInsensitive = await captureJson(() => verifyCommand([], pgRoot, undefined, "json"));
    const pgInsRows = (pgInsensitive.json.antiPatterns as { rows: { rule: string; construct: string; message: string }[] }).rows
      .filter((r) => r.rule === "unindexed-query-field");
    expect(pgInsRows.find((r) => r.construct === "produce::Item.name")?.message).toContain(
      'index.lookup: { name: itemByNameLower, expr: "lower(name) COLLATE \\"C\\"" }',
    );
    expect(pgInsRows.find((r) => r.construct === "produce::Item.rank")?.message).toContain(
      "index.lookup: { name: itemByRank, fields: rank }",
    );

    // Declaring the advised expression index silences the insensitive finding.
    await writeFile(
      join(pgRoot, "metaobjects", "meta.produce.json"),
      makeGridModel("insensitive", [
        { "index.lookup": { name: "itemByNameLower", "@expr": 'lower(name) COLLATE "C"' } },
        { "index.lookup": { name: "itemByRank", "@fields": ["rank"] } },
      ]),
      "utf8",
    );
    const pgInsClean = await captureJson(() => verifyCommand([], pgRoot, undefined, "json"));
    const pgInsCleanRows = (pgInsClean.json.antiPatterns as { rows: { rule: string; construct: string }[] }).rows
      .filter((r) => r.rule === "unindexed-query-field");
    expect(pgInsCleanRows).toEqual([]);

    // Postgres sensitive: advises name COLLATE "C" and silences once declared.
    await writeFile(join(pgRoot, "metaobjects", "meta.produce.json"), makeGridModel("sensitive"), "utf8");
    const pgSensitive = await captureJson(() => verifyCommand([], pgRoot, undefined, "json"));
    const pgSensRows = (pgSensitive.json.antiPatterns as { rows: { rule: string; construct: string; message: string }[] }).rows
      .filter((r) => r.rule === "unindexed-query-field");
    expect(pgSensRows.find((r) => r.construct === "produce::Item.name")?.message).toContain(
      'index.lookup: { name: itemByNameSensitive, expr: "name COLLATE \\"C\\"" }',
    );
    await writeFile(
      join(pgRoot, "metaobjects", "meta.produce.json"),
      makeGridModel("sensitive", [
        { "index.lookup": { name: "itemByNameSensitive", "@expr": 'name COLLATE "C"' } },
        { "index.lookup": { name: "itemByRank", "@fields": ["rank"] } },
      ]),
      "utf8",
    );
    const pgSensClean = await captureJson(() => verifyCommand([], pgRoot, undefined, "json"));
    expect(
      (pgSensClean.json.antiPatterns as { rows: { rule: string }[] }).rows.filter((r) => r.rule === "unindexed-query-field"),
    ).toEqual([]);

    // SQLite: insensitive advises lower(name); sensitive is covered by a plain index on name.
    const sqRoot = await mkdtemp(join(tmpdir(), "verify-text-sort-sqlite-"));
    dirs.push(sqRoot);
    await mkdir(join(sqRoot, "metaobjects"), { recursive: true });
    await writeFile(
      join(sqRoot, "metaobjects.config.ts"),
      `export default { dialect: "sqlite", outDir: "gen", generators: [] };\n`,
      "utf8",
    );
    await writeFile(join(sqRoot, "metaobjects", "meta.produce.json"), makeGridModel("insensitive"), "utf8");
    const sqInsensitive = await captureJson(() => verifyCommand([], sqRoot, undefined, "json"));
    const sqInsRows = (sqInsensitive.json.antiPatterns as { rows: { rule: string; construct: string; message: string }[] }).rows
      .filter((r) => r.rule === "unindexed-query-field");
    expect(sqInsRows.find((r) => r.construct === "produce::Item.name")?.message).toContain(
      'index.lookup: { name: itemByNameLower, expr: "lower(name)" }',
    );

    await writeFile(
      join(sqRoot, "metaobjects", "meta.produce.json"),
      makeGridModel("sensitive", [
        { "index.lookup": { name: "itemByName", "@fields": ["name"] } },
        { "index.lookup": { name: "itemByRank", "@fields": ["rank"] } },
      ]),
      "utf8",
    );
    const sqSensClean = await captureJson(() => verifyCommand([], sqRoot, undefined, "json"));
    expect(
      (sqSensClean.json.antiPatterns as { rows: { rule: string }[] }).rows.filter((r) => r.rule === "unindexed-query-field"),
    ).toEqual([]);
  });

  test("a TPH subtype-only @sortable text field under @textSortCase advises the expression index on the subtype, and goes silent once declared", async () => {
    const makeTphGridModel = (withSubtypeIndex: boolean) => JSON.stringify({
      "metadata.root": {
        package: "fleet",
        children: [
          { "object.entity": { name: "Vehicle", "@discriminator": "kind", children: [
            { "source.rdb": { "@table": "vehicles" } },
            { "field.long": { name: "id" } },
            { "field.enum": { name: "kind", "@values": ["truck", "van"], "@required": true } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
          ] } },
          { "object.entity": { name: "Truck", extends: "Vehicle", "@discriminatorValue": "truck", children: [
            { "field.string": { name: "plate", "@sortable": true } },
            { "layout.dataGrid": { name: "default", "@columns": ["plate"], "@textSortCase": "insensitive" } },
            ...(withSubtypeIndex
              ? [{ "index.lookup": { name: "truckByPlateLower", "@expr": 'lower(plate) COLLATE "C"' } }]
              : []),
          ] } },
        ],
      },
    });

    const root = await mkdtemp(join(tmpdir(), "verify-tph-text-sort-"));
    dirs.push(root);
    await mkdir(join(root, "metaobjects"), { recursive: true });
    await writeFile(join(root, "metaobjects", "meta.fleet.json"), makeTphGridModel(false), "utf8");

    const { json } = await captureJson(() => verifyCommand([], root, undefined, "json"));
    const rows = (json.antiPatterns as { rows: { rule: string; construct: string; message: string }[] }).rows
      .filter((r) => r.rule === "unindexed-query-field");
    expect(rows.map((r) => r.construct)).toEqual(["fleet::Truck.plate"]);
    expect(rows[0]!.message).toContain(
      'declare on Truck: index.lookup: { name: truckByPlateLower, expr: "lower(plate) COLLATE \\"C\\"" }',
    );

    await writeFile(join(root, "metaobjects", "meta.fleet.json"), makeTphGridModel(true), "utf8");
    const silenced = await captureJson(() => verifyCommand([], root, undefined, "json"));
    expect(
      (silenced.json.antiPatterns as { rows: { rule: string }[] }).rows.filter((r) => r.rule === "unindexed-query-field"),
    ).toEqual([]);
  });
});
