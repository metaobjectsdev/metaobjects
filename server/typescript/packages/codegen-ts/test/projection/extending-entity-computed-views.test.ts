// An entity that extends another entity and adds computed fields (origin.aggregate,
// origin.first, origin.passthrough) gets a database view carrying BOTH its own and its
// inherited computed fields — across abstract bases, bases with their own tables, and
// two levels of extending, on both PostgreSQL and SQLite/D1.

import { describe, expect, test } from "bun:test";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { buildProjectionViews } from "../../src/projection/build-projection-views.js";

async function load(docs: Record<string, unknown>) {
  const sources = Object.entries(docs).map(
    ([id, doc]) => new InMemoryStringSource(JSON.stringify(doc), { id }),
  );
  const { root, errors } = await new MetaDataLoader().load(sources);
  expect(errors).toEqual([]);
  return root;
}

const CONCRETE_BASE_MODEL = {
  "meta.orders.json": {
    "metadata.root": {
      package: "acme::orders",
      children: [
        {
          "object.entity": {
            name: "Order",
            children: [
              { "source.rdb": { "@kind": "table", "@table": "orders" } },
              { "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_order" } },
              { "identity.primary": { name: "pk", "@fields": ["id"] } },
              { "field.long": { name: "id" } },
              { "field.string": { name: "code", "@required": true } },
              { "relationship.association": { name: "notes", "@objectRef": "OrderNote", "@cardinality": "many" } },
              {
                "field.string": {
                  name: "latestNote",
                  children: [
                    {
                      "origin.first": {
                        "@of": "OrderNote.body",
                        "@via": "Order.notes",
                        "@orderBy": ["recordedAt:desc"],
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
        {
          "object.entity": {
            name: "OrderNote",
            children: [
              { "source.rdb": { "@kind": "table", "@table": "order_notes" } },
              { "identity.primary": { name: "pk", "@fields": ["id"] } },
              { "identity.reference": { name: "orderRef", "@fields": ["orderId"], "@references": "Order" } },
              { "field.long": { name: "id" } },
              { "field.long": { name: "orderId", "@required": true } },
              { "field.string": { name: "body", "@required": true } },
              { "field.timestamp": { name: "recordedAt", "@required": true } },
            ],
          },
        },
      ],
    },
  },
  "meta.fulfillment.json": {
    "metadata.root": {
      package: "acme::fulfillment",
      children: [
        {
          "object.entity": {
            name: "OrderLine",
            children: [
              { "source.rdb": { "@kind": "table", "@table": "order_lines" } },
              { "identity.primary": { name: "pk", "@fields": ["id"] } },
              { "identity.reference": { name: "orderRef", "@fields": ["orderId"], "@references": "acme::orders::Order" } },
              { "field.long": { name: "id" } },
              { "field.long": { name: "orderId", "@required": true } },
              { "field.string": { name: "sku", "@required": true } },
              { "field.string": { name: "status", "@required": true } },
            ],
          },
        },
        {
          "object.entity": {
            name: "Shipment",
            children: [
              { "source.rdb": { "@kind": "table", "@table": "shipments" } },
              { "identity.primary": { name: "pk", "@fields": ["id"] } },
              { "identity.reference": { name: "orderRef", "@fields": ["orderId"], "@references": "acme::orders::Order" } },
              { "field.long": { name: "id" } },
              { "field.long": { name: "orderId", "@required": true } },
              { "field.string": { name: "carrier", "@required": true } },
            ],
          },
        },
      ],
    },
  },
  "meta.board.json": {
    "metadata.root": {
      package: "acme::board",
      children: [
        {
          "object.entity": {
            name: "OrderListing",
            extends: "acme::orders::Order",
            children: [
              { "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_order_listing" } },
              { "relationship.association": { name: "lines", "@objectRef": "acme::fulfillment::OrderLine", "@cardinality": "many" } },
              {
                "field.long": {
                  name: "lineCount",
                  children: [
                    {
                      "origin.aggregate": {
                        "@agg": "count",
                        "@of": "acme::fulfillment::OrderLine.id",
                        "@via": "OrderListing.lines",
                      },
                    },
                  ],
                },
              },
              {
                "field.long": {
                  name: "openLineCount",
                  children: [
                    {
                      "origin.aggregate": {
                        "@agg": "count",
                        "@of": "acme::fulfillment::OrderLine.id",
                        "@via": "OrderListing.lines",
                        "@filter": { status: "open" },
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
        {
          "object.entity": {
            name: "OrderBoardRow",
            extends: "OrderListing",
            children: [
              { "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_order_board_row" } },
              { "relationship.association": { name: "shipments", "@objectRef": "acme::fulfillment::Shipment", "@cardinality": "many" } },
              {
                "field.long": {
                  name: "shipmentCount",
                  children: [
                    {
                      "origin.aggregate": {
                        "@agg": "count",
                        "@of": "acme::fulfillment::Shipment.id",
                        "@via": "OrderBoardRow.shipments",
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
  },
};

const ABSTRACT_BASE_MODEL = {
  "meta.common.json": {
    "metadata.root": {
      package: "acme::common",
      children: [
        {
          "object.entity": {
            name: "Customer",
            children: [
              { "source.rdb": { "@kind": "table", "@table": "customers" } },
              { "identity.primary": { name: "pk", "@fields": ["id"] } },
              { "field.long": { name: "id" } },
              { "field.string": { name: "name", "@required": true } },
            ],
          },
        },
        {
          "object.entity": {
            name: "AbstractOrder",
            abstract: true,
            children: [
              { "identity.primary": { name: "pk", "@fields": ["id"] } },
              { "identity.reference": { name: "customerRef", "@fields": ["customerId"], "@references": "Customer" } },
              { "field.long": { name: "id" } },
              { "field.long": { name: "customerId", "@required": true } },
              { "field.string": { name: "code", "@required": true } },
              { "relationship.association": { name: "customer", "@objectRef": "acme::common::Customer", "@cardinality": "one" } },
            ],
          },
        },
        {
          "object.entity": {
            name: "AuditEntry",
            children: [
              { "source.rdb": { "@kind": "table", "@table": "audit_entries" } },
              { "identity.primary": { name: "pk", "@fields": ["id"] } },
              { "identity.reference": { name: "orderRef", "@fields": ["orderId"], "@references": "AbstractOrder" } },
              { "field.long": { name: "id" } },
              { "field.long": { name: "orderId", "@required": true } },
              { "field.string": { name: "summary", "@required": true } },
              { "field.timestamp": { name: "recordedAt", "@required": true } },
            ],
          },
        },
      ],
    },
  },
  "meta.orders.json": {
    "metadata.root": {
      package: "acme::orders",
      children: [
        {
          "object.entity": {
            name: "Order",
            extends: "acme::common::AbstractOrder",
            children: [
              { "source.rdb": { "@kind": "table", "@table": "orders" } },
              { "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_order" } },
              { "relationship.association": { name: "auditEntries", "@objectRef": "acme::common::AuditEntry", "@cardinality": "many" } },
              {
                "field.string": {
                  name: "customerName",
                  children: [
                    { "origin.passthrough": { "@from": "acme::common::Customer.name", "@via": "Order.customer" } },
                  ],
                },
              },
              {
                "field.string": {
                  name: "latestAudit",
                  children: [
                    {
                      "origin.first": {
                        "@of": "acme::common::AuditEntry.summary",
                        "@via": "Order.auditEntries",
                        "@orderBy": ["recordedAt:desc"],
                      },
                    },
                  ],
                },
              },
              {
                "field.long": {
                  name: "auditCount",
                  children: [
                    {
                      "origin.aggregate": {
                        "@agg": "count",
                        "@of": "acme::common::AuditEntry.id",
                        "@via": "Order.auditEntries",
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
  },
};

describe("views of extending entities carry own and inherited computed fields", () => {
  for (const dialect of ["postgres", "sqlite", "d1"] as const) {
    test(`${dialect}: base with its own table -> extending entity keeps inherited origin.first and own origin.aggregate`, async () => {
      const root = await load(CONCRETE_BASE_MODEL);
      const views = buildProjectionViews(root, { dialect });
      const listing = views.find((v) => v.name === "v_order_listing");
      expect(listing).toBeDefined();

      expect(listing!.sql).toContain("AS id");
      expect(listing!.sql).toContain("AS code");
      expect(listing!.sql).toMatch(/SELECT .*\.body FROM order_notes .* WHERE .*\.order_id = o\.id .* LIMIT 1\) AS latest_note/);
      expect(listing!.sql).toContain("COUNT(DISTINCT o0.id) AS line_count");
      if (dialect === "postgres") {
        expect(listing!.sql).toContain("COUNT(DISTINCT o0.id) FILTER (WHERE o0.status = 'open') AS open_line_count");
      } else {
        expect(listing!.sql).toContain("COUNT(DISTINCT CASE WHEN o0.status = 'open' THEN o0.id END) AS open_line_count");
      }
      expect(listing!.sql).toContain("FROM orders o");
      expect(listing!.sql).toContain("LEFT OUTER JOIN order_lines o0 ON o0.order_id = o.id");
      expect(listing!.sql).toContain("GROUP BY o.id, o.code");
      expect(new Set(listing!.dependsOn)).toEqual(new Set(["orders", "order_lines", "order_notes"]));
    });

    test(`${dialect}: two levels of extending carry grandparent origin.first, parent origin.aggregate, and own origin.aggregate`, async () => {
      const root = await load(CONCRETE_BASE_MODEL);
      const views = buildProjectionViews(root, { dialect });
      const boardRow = views.find((v) => v.name === "v_order_board_row");
      expect(boardRow).toBeDefined();

      expect(boardRow!.sql).toContain("AS id");
      expect(boardRow!.sql).toContain("AS code");
      expect(boardRow!.sql).toMatch(/SELECT .*\.body FROM order_notes .* WHERE .*\.order_id = o\.id .* LIMIT 1\) AS latest_note/);
      expect(boardRow!.sql).toContain("COUNT(DISTINCT o0.id) AS line_count");
      expect(boardRow!.sql).toContain("COUNT(DISTINCT s.id) AS shipment_count");
      expect(boardRow!.sql).toContain("LEFT OUTER JOIN order_lines o0 ON o0.order_id = o.id");
      expect(boardRow!.sql).toContain("LEFT OUTER JOIN shipments s ON s.order_id = o.id");
      expect(boardRow!.sql).toContain("GROUP BY o.id, o.code");
      expect(new Set(boardRow!.dependsOn)).toEqual(new Set(["orders", "order_lines", "order_notes", "shipments"]));
    });

    test(`${dialect}: abstract base -> concrete entity carries inherited reference passthrough, origin.first, and origin.aggregate`, async () => {
      const root = await load(ABSTRACT_BASE_MODEL);
      const views = buildProjectionViews(root, { dialect });
      const order = views.find((v) => v.name === "v_order");
      expect(order).toBeDefined();

      expect(order!.sql).toContain("c.name AS customer_name");
      expect(order!.sql).toMatch(/SELECT .*\.summary FROM audit_entries .* WHERE .*\.order_id = o\.id .* LIMIT 1\) AS latest_audit/);
      expect(order!.sql).toContain("COUNT(DISTINCT a.id) AS audit_count");
      expect(order!.sql).toContain("LEFT OUTER JOIN customers c ON c.id = o.customer_id");
      expect(order!.sql).toContain("LEFT OUTER JOIN audit_entries a ON a.order_id = o.id");
      expect(order!.sql).toContain("GROUP BY o.id, o.customer_id, o.code, c.name");
      expect(new Set(order!.dependsOn)).toEqual(new Set(["orders", "customers", "audit_entries"]));
    });
  }
});

const ref = (name: string, fk: string, target: string) => ({
  "identity.reference": { name, "@fields": [fk], "@references": target },
});
const pk = { "identity.primary": { name: "pk", "@fields": ["id"] } };
const id = { "field.long": { name: "id" } };
const table = (name: string) => ({ "source.rdb": { "@table": name } });
const view = (name: string) => ({ "source.rdb": { "@kind": "view", "@view": name } });

describe("references and origins reached through an extending entity", () => {
  test("a to-one relationship to a subtype pairs by name among references to its base", async () => {
    const root = await load({
      "meta.fleet.json": {
        "metadata.root": {
          package: "acme::fleet",
          children: [
            { "object.entity": { name: "Asset", children: [table("assets"), pk, id, { "field.string": { name: "plate" } }] } },
            { "object.entity": { name: "Vehicle", extends: "Asset" } },
            {
              "object.entity": {
                name: "Log",
                children: [
                  table("logs"), pk, id,
                  { "field.long": { name: "trailerId" } },
                  { "field.long": { name: "vehicleId" } },
                  ref("trailerRef", "trailerId", "Asset"),
                  ref("vehicleRef", "vehicleId", "Asset"),
                  { "relationship.association": { name: "vehicle", "@objectRef": "Vehicle", "@cardinality": "one" } },
                ],
              },
            },
            {
              "object.projection": {
                name: "LogCard",
                children: [
                  view("v_log_card"),
                  { "field.long": { name: "id", extends: "Log.id" } },
                  {
                    "field.string": {
                      name: "plate",
                      children: [{ "origin.passthrough": { "@from": "Vehicle.plate", "@via": "Log.vehicle" } }],
                    },
                  },
                  { "identity.primary": { name: "pk", extends: "Log.pk" } },
                ],
              },
            },
          ],
        },
      },
    });

    const card = buildProjectionViews(root, { dialect: "postgres" }).find((v) => v.name === "v_log_card");
    expect(card!.sql).toMatch(/LEFT OUTER JOIN assets (\w+) ON \1\.id = \w+\.vehicle_id/);
  });

  test("an inherited origin.first inlined through a projection resolves in its declaring package", async () => {
    const root = await load({
      "meta.base.json": {
        "metadata.root": {
          package: "acme::base",
          children: [
            {
              "object.entity": {
                name: "Ticket",
                children: [
                  table("tickets"), pk, id,
                  { "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_ticket" } },
                  { "relationship.association": { name: "notes", "@objectRef": "Note", "@cardinality": "many" } },
                  {
                    "field.string": {
                      name: "latestNote",
                      children: [{ "origin.first": { "@of": "Note.body", "@via": "Ticket.notes", "@orderBy": ["id:desc"] } }],
                    },
                  },
                ],
              },
            },
            {
              "object.entity": {
                name: "Note",
                children: [
                  table("notes"), pk, id,
                  { "field.long": { name: "ticketId" } },
                  { "field.string": { name: "body" } },
                  ref("ticketRef", "ticketId", "Ticket"),
                ],
              },
            },
          ],
        },
      },
      "meta.desk.json": {
        "metadata.root": {
          package: "acme::desk",
          children: [
            { "object.entity": { name: "DeskTicket", extends: "acme::base::Ticket" } },
            {
              "object.projection": {
                name: "DeskTicketCard",
                children: [
                  view("v_desk_ticket_card"),
                  { "field.long": { name: "id", extends: "DeskTicket.id" } },
                  { "field.string": { name: "latestNote", extends: "DeskTicket.latestNote" } },
                  { "identity.primary": { name: "pk", extends: "DeskTicket.pk" } },
                ],
              },
            },
          ],
        },
      },
    });

    const card = buildProjectionViews(root, { dialect: "postgres" }).find((v) => v.name === "v_desk_ticket_card");
    expect(card!.sql).toMatch(/\.body FROM notes .* LIMIT 1\) AS latest_note/);
  });
});

/** An extending entity on its own table, counting notes whose reference targets its base. */
const accounts = (noteRefs: unknown[]) => ({
  "meta.accounts.json": {
    "metadata.root": {
      package: "acme::accounts",
      children: [
        { "object.entity": { name: "Account", children: [table("accounts"), pk, id] } },
        {
          "object.entity": {
            name: "PremiumAccount",
            extends: "Account",
            children: [
              table("premium_accounts"),
              { "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_premium_account" } },
              { "relationship.association": { name: "notes", "@objectRef": "Note", "@cardinality": "many" } },
              {
                "field.long": {
                  name: "noteCount",
                  children: [{ "origin.aggregate": { "@agg": "count", "@of": "Note.id", "@via": "PremiumAccount.notes" } }],
                },
              },
            ],
          },
        },
        { "object.entity": { name: "Note", children: [table("notes"), pk, id, ...noteRefs] } },
      ],
    },
  },
});

describe("refusals by name instead of a wrong or missing column", () => {
  test("a reference to a base stored in another table is not joined", async () => {
    const root = await load(accounts([{ "field.long": { name: "accountId" } }, ref("accountRef", "accountId", "Account")]));
    expect(() => buildProjectionViews(root, { dialect: "postgres" })).toThrow(
      /identity\.reference "Note\.accountRef" references "Account".*"PremiumAccount"/,
    );
  });

  test("a reference to the extending entity itself joins its own table", async () => {
    const root = await load(
      accounts([
        { "field.long": { name: "accountId" } },
        { "field.long": { name: "premiumId" } },
        ref("accountRef", "accountId", "Account"),
        ref("premiumRef", "premiumId", "PremiumAccount"),
      ]),
    );
    const views = buildProjectionViews(root, { dialect: "postgres" });
    const premium = views.find((v) => v.name === "v_premium_account");
    expect(premium!.sql).toContain("LEFT OUTER JOIN notes n ON n.premium_id = p.id");
  });

  test("a count over a relationship no reference backs names the entity, field and path", async () => {
    const root = await load(accounts([]));
    expect(() => buildProjectionViews(root, { dialect: "postgres" })).toThrow(
      /PremiumAccount: field "noteCount".*@via "acme::accounts::PremiumAccount\.notes" does not reach "Note"/,
    );
  });

  // #560: `Account.notes` is no relationship here; it walks Note.accountRef backwards.
  const reverseHopModel = (extenderTable: unknown[]) => ({
    "meta.accounts.json": {
      "metadata.root": {
        package: "acme::accounts",
        children: [
          {
            "object.entity": {
              name: "Account",
              children: [
                table("accounts"),
                { "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_account" } },
                pk,
                id,
                {
                  "field.long": {
                    name: "noteCount",
                    children: [{ "origin.aggregate": { "@agg": "count", "@of": "Note.id", "@via": "Account.notes" } }],
                  },
                },
              ],
            },
          },
          {
            "object.entity": {
              name: "PremiumAccount",
              extends: "Account",
              children: [
                ...extenderTable,
                { "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_premium_account" } },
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
                { "field.long": { name: "accountId" } },
                ref("accountRef", "accountId", "Account"),
              ],
            },
          },
        ],
      },
    },
  });

  test("an inherited reverse hop joins the table a shared-table extender reads", async () => {
    const root = await load(reverseHopModel([]));
    const views = buildProjectionViews(root, { dialect: "postgres" });
    const premium = views.find((v) => v.name === "v_premium_account");
    expect(premium!.sql).toContain("LEFT OUTER JOIN notes n ON n.account_id = p.id");
  });

  test("an inherited reverse hop is refused on a separate-table extender", async () => {
    const root = await load(reverseHopModel([table("premium_accounts")]));
    expect(() => buildProjectionViews(root, { dialect: "postgres" })).toThrow(
      /PremiumAccount\.noteCount \(@via "acme::accounts::Account\.notes"\):.*refused/,
    );
  });

  // Step 4: all 7 origin forms × 2 @via heads (base entity vs extending entity itself)
  // on an extending entity with its own table, where Note.accountRef targets only the base.
  const formsModel = (
    head: "Account" | "PremiumAccount",
    fieldDecl: (viaPrefix: string) => unknown,
  ) => {
    const onBase = head === "Account";
    const field = fieldDecl(head);
    return {
      "meta.accounts.json": {
        "metadata.root": {
          package: "acme::accounts",
          children: [
            {
              "object.value": {
                name: "NoteSummary",
                children: [{ "field.string": { name: "body" } }],
              },
            },
            {
              "object.entity": {
                name: "Account",
                children: [
                  table("accounts"),
                  ...(onBase ? [{ "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_account" } }] : []),
                  pk,
                  id,
                  { "relationship.association": { name: "notes", "@objectRef": "Note", "@cardinality": "many" } },
                  { "relationship.association": { name: "primaryNote", "@objectRef": "Note", "@cardinality": "one" } },
                  ...(onBase ? [field] : []),
                ],
              },
            },
            {
              "object.entity": {
                name: "PremiumAccount",
                extends: "Account",
                children: [
                  table("premium_accounts"),
                  { "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_premium_account" } },
                  ...(onBase ? [] : [field]),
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
                  { "field.long": { name: "accountId" } },
                  { "field.string": { name: "body" } },
                  ref("accountRef", "accountId", "Account"),
                  { "relationship.association": { name: "tags", "@objectRef": "NoteTag", "@cardinality": "many" } },
                ],
              },
            },
            {
              "object.entity": {
                name: "NoteTag",
                children: [
                  table("note_tags"),
                  pk,
                  id,
                  { "field.long": { name: "noteId" } },
                  { "field.string": { name: "label" } },
                  ref("noteRef", "noteId", "Note"),
                ],
              },
            },
          ],
        },
      },
    };
  };

  const FORMS: ReadonlyArray<{
    label: string;
    fieldName: string;
    viaSuffix: string;
    decl: (head: string) => unknown;
  }> = [
    {
      label: "passthrough via",
      fieldName: "primaryNoteBody",
      viaSuffix: "primaryNote",
      decl: (h) => ({
        "field.string": {
          name: "primaryNoteBody",
          children: [{ "origin.passthrough": { "@from": "Note.body", "@via": `${h}.primaryNote` } }],
        },
      }),
    },
    {
      label: "any",
      fieldName: "hasOpenNote",
      viaSuffix: "notes",
      decl: (h) => ({
        "field.boolean": {
          name: "hasOpenNote",
          children: [{ "origin.aggregate": { "@agg": "any", "@via": `${h}.notes`, "@filter": { body: "open" } } }],
        },
      }),
    },
    {
      label: "all",
      fieldName: "allNotesOpen",
      viaSuffix: "notes",
      decl: (h) => ({
        "field.boolean": {
          name: "allNotesOpen",
          children: [{ "origin.aggregate": { "@agg": "all", "@via": `${h}.notes`, "@filter": { body: "open" } } }],
        },
      }),
    },
    {
      label: "collect whole objects",
      fieldName: "noteItems",
      viaSuffix: "notes",
      decl: (h) => ({
        "field.object": {
          name: "noteItems",
          "@objectRef": "NoteSummary",
          isArray: true,
          children: [{ "origin.aggregate": { "@agg": "collect", "@via": `${h}.notes` } }],
        },
      }),
    },
    {
      label: "collect values",
      fieldName: "noteBodies",
      viaSuffix: "notes",
      decl: (h) => ({
        "field.string": {
          name: "noteBodies",
          isArray: true,
          children: [{ "origin.aggregate": { "@agg": "collect", "@of": "Note.body", "@via": `${h}.notes` } }],
        },
      }),
    },
    {
      label: "count",
      fieldName: "noteCount",
      viaSuffix: "notes",
      decl: (h) => ({
        "field.long": {
          name: "noteCount",
          children: [{ "origin.aggregate": { "@agg": "count", "@of": "Note.id", "@via": `${h}.notes` } }],
        },
      }),
    },
    {
      label: "latest row (single-hop origin.first)",
      fieldName: "latestNote",
      viaSuffix: "notes",
      decl: (h) => ({
        "field.string": {
          name: "latestNote",
          children: [{ "origin.first": { "@of": "Note.body", "@via": `${h}.notes`, "@orderBy": ["id:desc"] } }],
        },
      }),
    },
    {
      label: "latest row over several steps (multi-hop origin.first)",
      fieldName: "latestTag",
      viaSuffix: "notes.tags",
      decl: (h) => ({
        "field.string": {
          name: "latestTag",
          children: [{ "origin.first": { "@of": "NoteTag.label", "@via": `${h}.notes.tags`, "@orderBy": ["id:desc"] } }],
        },
      }),
    },
  ];

  for (const form of FORMS) {
    for (const head of ["Account", "PremiumAccount"] as const) {
      test(`${form.label} (@via starting at ${head}) is refused on separate-table extender naming entity, field and path`, async () => {
        const root = await load(formsModel(head, form.decl));
        const expectedVia = `acme::accounts::${head}.${form.viaSuffix}`;
        expect(() => buildProjectionViews(root, { dialect: "postgres" })).toThrow(
          new RegExp(`PremiumAccount\\.${form.fieldName} \\(@via "${expectedVia.replace(/\./g, "\\.")}"\\):.*refused`),
        );
      });
    }
  }

  for (const head of ["AbstractAccount", "RetailAccount"] as const) {
    test(`abstract base with two concrete tables (@via starting at ${head}) is refused naming entity, field and path`, async () => {
      const root = await load({
        "meta.accounts.json": {
          "metadata.root": {
            package: "acme::accounts",
            children: [
              {
                "object.entity": {
                  name: "AbstractAccount",
                  abstract: true,
                  children: [
                    pk,
                    id,
                    { "relationship.association": { name: "notes", "@objectRef": "Note", "@cardinality": "many" } },
                  ],
                },
              },
              {
                "object.entity": {
                  name: "RetailAccount",
                  extends: "AbstractAccount",
                  children: [
                    table("retail_accounts"),
                    { "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_retail_account" } },
                    {
                      "field.long": {
                        name: "noteCount",
                        children: [
                          { "origin.aggregate": { "@agg": "count", "@of": "Note.id", "@via": `${head}.notes` } },
                        ],
                      },
                    },
                  ],
                },
              },
              {
                "object.entity": {
                  name: "BusinessAccount",
                  extends: "AbstractAccount",
                  children: [table("business_accounts")],
                },
              },
              {
                "object.entity": {
                  name: "Note",
                  children: [
                    table("notes"),
                    pk,
                    id,
                    { "field.long": { name: "accountId" } },
                    ref("accountRef", "accountId", "AbstractAccount"),
                  ],
                },
              },
            ],
          },
        },
      });
      const expectedVia = `acme::accounts::${head}.notes`;
      expect(() => buildProjectionViews(root, { dialect: "postgres" })).toThrow(
        new RegExp(`RetailAccount\\.noteCount \\(@via "${expectedVia.replace(/\./g, "\\.")}"\\):.*refused`),
      );
    });
  }
});
