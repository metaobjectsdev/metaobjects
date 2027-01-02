// The eleven untested combinations of base vs extending entity, declared vs backward vs
// multi-step paths, and shared vs own table storage — holding both the joined SQL on
// PostgreSQL and SQLite and the exact refusal words where a shape is refused.

import { describe, expect, test } from "bun:test";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { buildProjectionViews } from "../../src/projection/build-projection-views.js";

const pk = { "identity.primary": { name: "pk", "@fields": ["id"] } };
const id = { "field.long": { name: "id" } };
const table = (name: string) => ({ "source.rdb": { "@kind": "table", "@table": name } });
const replicaView = (name: string) => ({ "source.rdb": { "@kind": "view", "@role": "replica", "@view": name } });
const ref = (name: string, fk: string, target: string) => [
  { "field.long": { name: fk } },
  { "identity.reference": { name, "@fields": [fk], "@references": target } },
];

async function tryLoad(doc: unknown) {
  return new MetaDataLoader().load([
    new InMemoryStringSource(JSON.stringify(doc), { id: "meta.accounts.json" }),
  ]);
}

async function loadClean(doc: unknown) {
  const res = await tryLoad(doc);
  expect(res.errors).toEqual([]);
  return res.root;
}

interface CombinationOpts {
  declaredOn: "base" | "extending";
  pathKind: "declared" | "backwards" | "several-steps";
  vipTable: "shared" | "own";
  noteKeys: "base" | "extending" | "both";
}

function buildModel(opts: CombinationOpts): unknown {
  const head = opts.declaredOn === "base" ? "Account" : "Vip";
  const via = opts.pathKind === "several-steps" ? `${head}.notes.tags` : `${head}.notes`;
  const ofField = opts.pathKind === "several-steps" ? "Tag.id" : "Note.id";
  const fieldName = opts.pathKind === "several-steps" ? "tagCount" : "noteCount";
  const countField = {
    "field.long": {
      name: fieldName,
      children: [{ "origin.aggregate": { "@agg": "count", "@of": ofField, "@via": via } }],
    },
  };

  const noteRefs = [
    ...(opts.noteKeys === "base" || opts.noteKeys === "both" ? ref("accountRef", "accountId", "Account") : []),
    ...(opts.noteKeys === "extending" || opts.noteKeys === "both" ? ref("vipRef", "vipId", "Vip") : []),
  ];

  return {
    "metadata.root": {
      package: "acme::accounts",
      children: [
        {
          "object.entity": {
            name: "Account",
            children: [
              table("accounts"),
              ...(opts.declaredOn === "base" ? [replicaView("v_account")] : []),
              pk,
              id,
              ...(opts.pathKind !== "backwards"
                ? [{ "relationship.association": { name: "notes", "@objectRef": "Note", "@cardinality": "many" } }]
                : []),
              ...(opts.declaredOn === "base" ? [countField] : []),
            ],
          },
        },
        {
          "object.entity": {
            name: "Vip",
            extends: "Account",
            children: [
              ...(opts.vipTable === "own" ? [table("vip_accounts")] : []),
              replicaView("v_vip"),
              ...(opts.declaredOn === "extending" ? [countField] : []),
            ],
          },
        },
        {
          "object.entity": {
            name: "Note",
            children: [
              table("notes"),
              pk,
              id,
              ...noteRefs,
              ...(opts.pathKind === "several-steps"
                ? [{ "relationship.association": { name: "tags", "@objectRef": "Tag", "@cardinality": "many" } }]
                : []),
            ],
          },
        },
        ...(opts.pathKind === "several-steps"
          ? [
              {
                "object.entity": {
                  name: "Tag",
                  children: [table("tags"), pk, id, ...ref("noteRef", "noteId", "Note")],
                },
              },
            ]
          : []),
      ],
    },
  };
}

describe("eleven count path combinations across base/extending entities and shared/own tables", () => {
  for (const dialect of ["postgres", "sqlite"] as const) {
    test(`${dialect}: 1. base + declared + own table with key to each entity -> joined`, async () => {
      const root = await loadClean(
        buildModel({ declaredOn: "base", pathKind: "declared", vipTable: "own", noteKeys: "both" }),
      );
      const views = buildProjectionViews(root, { dialect });
      expect(views.find((v) => v.name === "v_account")!.sql).toContain("LEFT OUTER JOIN notes n ON n.account_id = a.id");
      expect(views.find((v) => v.name === "v_vip")!.sql).toContain("LEFT OUTER JOIN notes n ON n.vip_id = v.id");
    });

    test(`${dialect}: 2. base + backwards + own table with key to each entity -> joined`, async () => {
      const root = await loadClean(
        buildModel({ declaredOn: "base", pathKind: "backwards", vipTable: "own", noteKeys: "both" }),
      );
      const views = buildProjectionViews(root, { dialect });
      expect(views.find((v) => v.name === "v_account")!.sql).toContain("LEFT OUTER JOIN notes n ON n.account_id = a.id");
      expect(views.find((v) => v.name === "v_vip")!.sql).toContain("LEFT OUTER JOIN notes n ON n.vip_id = v.id");
    });

    test(`${dialect}: 3. base + several steps + shared table -> joined`, async () => {
      const root = await loadClean(
        buildModel({ declaredOn: "base", pathKind: "several-steps", vipTable: "shared", noteKeys: "base" }),
      );
      const views = buildProjectionViews(root, { dialect });
      const vipSql = views.find((v) => v.name === "v_vip")!.sql;
      expect(vipSql).toContain("LEFT OUTER JOIN notes n ON n.account_id = v.id");
      expect(vipSql).toContain("LEFT OUTER JOIN tags t ON t.note_id = n.id");
      expect(vipSql).toContain("COUNT(DISTINCT t.id) AS tag_count");
    });

    test(`${dialect}: 4. base + several steps + own table with key to base -> refused by name`, async () => {
      const root = await loadClean(
        buildModel({ declaredOn: "base", pathKind: "several-steps", vipTable: "own", noteKeys: "base" }),
      );
      expect(() => buildProjectionViews(root, { dialect })).toThrow(
        /Vip\.tagCount \(@via "acme::accounts::Account\.notes\.tags"\): view join to "Vip" refused: identity\.reference "Note\.accountRef" references "Account", whose foreign key does not point at the one table storing "Vip"/,
      );
    });

    test(`${dialect}: 5. base + several steps + own table with key to each entity -> joined`, async () => {
      const root = await loadClean(
        buildModel({ declaredOn: "base", pathKind: "several-steps", vipTable: "own", noteKeys: "both" }),
      );
      const views = buildProjectionViews(root, { dialect });
      const accountSql = views.find((v) => v.name === "v_account")!.sql;
      const vipSql = views.find((v) => v.name === "v_vip")!.sql;
      expect(accountSql).toContain("LEFT OUTER JOIN notes n ON n.account_id = a.id");
      expect(accountSql).toContain("LEFT OUTER JOIN tags t ON t.note_id = n.id");
      expect(vipSql).toContain("LEFT OUTER JOIN notes n ON n.vip_id = v.id");
      expect(vipSql).toContain("LEFT OUTER JOIN tags t ON t.note_id = n.id");
    });

    test(`${dialect}: 8. extending + backwards + own table with key to extending entity -> joined`, async () => {
      const root = await loadClean(
        buildModel({ declaredOn: "extending", pathKind: "backwards", vipTable: "own", noteKeys: "extending" }),
      );
      const views = buildProjectionViews(root, { dialect });
      expect(views.find((v) => v.name === "v_vip")!.sql).toContain("LEFT OUTER JOIN notes n ON n.vip_id = v.id");
    });

    test(`${dialect}: 9. extending + several steps + shared table -> joined`, async () => {
      const root = await loadClean(
        buildModel({ declaredOn: "extending", pathKind: "several-steps", vipTable: "shared", noteKeys: "base" }),
      );
      const views = buildProjectionViews(root, { dialect });
      const vipSql = views.find((v) => v.name === "v_vip")!.sql;
      expect(vipSql).toContain("LEFT OUTER JOIN notes n ON n.account_id = v.id");
      expect(vipSql).toContain("LEFT OUTER JOIN tags t ON t.note_id = n.id");
      expect(vipSql).toContain("COUNT(DISTINCT t.id) AS tag_count");
    });

    test(`${dialect}: 10. extending + several steps + own table with key to base -> refused by name`, async () => {
      const root = await loadClean(
        buildModel({ declaredOn: "extending", pathKind: "several-steps", vipTable: "own", noteKeys: "base" }),
      );
      expect(() => buildProjectionViews(root, { dialect })).toThrow(
        /Vip\.tagCount \(@via "acme::accounts::Vip\.notes\.tags"\): view join to "Vip" refused: identity\.reference "Note\.accountRef" references "Account", whose foreign key does not point at the one table storing "Vip"/,
      );
    });

    test(`${dialect}: 11. extending + several steps + own table with key to extending entity -> joined`, async () => {
      const root = await loadClean(
        buildModel({ declaredOn: "extending", pathKind: "several-steps", vipTable: "own", noteKeys: "extending" }),
      );
      const views = buildProjectionViews(root, { dialect });
      const vipSql = views.find((v) => v.name === "v_vip")!.sql;
      expect(vipSql).toContain("LEFT OUTER JOIN notes n ON n.vip_id = v.id");
      expect(vipSql).toContain("LEFT OUTER JOIN tags t ON t.note_id = n.id");
      expect(vipSql).toContain("COUNT(DISTINCT t.id) AS tag_count");
    });
  }

  test("6. extending + backwards + shared table with key to base -> refused by loader", async () => {
    const res = await tryLoad(
      buildModel({ declaredOn: "extending", pathKind: "backwards", vipTable: "shared", noteKeys: "base" }),
    );
    expect(res.errors.length).toBeGreaterThan(0);
    expect((res.errors[0] as { code?: string }).code).toBe("ERR_INVALID_ORIGIN");
    expect(res.errors[0]!.message).toBe(
      'origin.@via "Vip.notes" on Vip.noteCount: no such relationship or reference "notes" on Vip. Deepest valid prefix was "Vip".',
    );
  });

  test("7. extending + backwards + own table with key to base -> refused by loader", async () => {
    const res = await tryLoad(
      buildModel({ declaredOn: "extending", pathKind: "backwards", vipTable: "own", noteKeys: "base" }),
    );
    expect(res.errors.length).toBeGreaterThan(0);
    expect((res.errors[0] as { code?: string }).code).toBe("ERR_INVALID_ORIGIN");
    expect(res.errors[0]!.message).toBe(
      'origin.@via "Vip.notes" on Vip.noteCount: no such relationship or reference "notes" on Vip. Deepest valid prefix was "Vip".',
    );
  });
});
