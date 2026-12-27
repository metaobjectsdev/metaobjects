// The 18 samples of the approved fixed-rows design: the file somebody writes, the
// Postgres script `meta migrate` writes from it, the rows afterwards, and what `meta verify --db`
// says. `loaded` and `seed` give the database each sample starts from.

export interface Sample {
  number: number;
  title: string;
  /** Samples whose files were migrated before this one, in order. */
  loaded: number[];
  /** What people put in the database by hand, after that. */
  seed: string[];
  files: Record<string, string>;
  /** `meta migrate` stops with this message, and writes no script. */
  refused?: string;
  script?: string;
  /** The script stops with this message, and changes nothing. */
  stops?: string;
  /** Queries and their rows, one `|`-separated line each, after the script. */
  after: { query: string; rows: string[] }[];
  verify: { failures: string[]; lines: string[] };
}

export const SAMPLES: Sample[] = [
  {
    number: 1,
    title: "First load, with a delete",
    loaded: [],
    seed: ["INSERT INTO order_status (code, label) VALUES ('lost', 'Lost')"],
    files: {
      "rows/OrderStatus.yaml": `shop::OrderStatus:
  rows:
    - { code: new,         label: New }
    - { code: shipped,     label: Shipped }
    - { code: backordered, label: Backordered }
  delete:
    - { code: lost }
`,
    },
    script: `INSERT INTO "order_status" ("code", "label")
VALUES ('new', 'New'),
       ('shipped', 'Shipped'),
       ('backordered', 'Backordered')
ON CONFLICT ("code") DO UPDATE
  SET "label" = excluded."label";
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "shipping_rule" WHERE "status_id" IN
      (SELECT "id" FROM "order_status" WHERE "code" = 'lost')) THEN
    RAISE EXCEPTION 'shipping_rule still uses order_status lost';
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "customer_order" WHERE "status_id" IN
      (SELECT "id" FROM "order_status" WHERE "code" = 'lost')) THEN
    RAISE EXCEPTION 'customer_order still uses order_status lost';
  END IF;
END $$;
DELETE FROM "order_status" WHERE "code" = 'lost';`,
    after: [
      { query: "SELECT code, label FROM order_status ORDER BY code", rows: ["backordered|Backordered", "new|New", "shipped|Shipped"] },
    ],
    verify: { failures: [], lines: ["OrderStatus: 3 rows match, 1 deleted row is gone"] },
  },
  {
    number: 2,
    title: "Change a value, add a row",
    loaded: [1],
    seed: [],
    files: {
      "rows/OrderStatus.yaml": `shop::OrderStatus:
  rows:
    - { code: new,         label: New }
    - { code: shipped,     label: On its way }   # changed
    - { code: backordered, label: Backordered }
    - { code: delivered,   label: Delivered }    # added
  delete:
    - { code: lost }
`,
    },
    script: `INSERT INTO "order_status" ("code", "label")
VALUES ('new', 'New'),
       ('shipped', 'On its way'),
       ('backordered', 'Backordered'),
       ('delivered', 'Delivered')
ON CONFLICT ("code") DO UPDATE
  SET "label" = excluded."label";
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "shipping_rule" WHERE "status_id" IN
      (SELECT "id" FROM "order_status" WHERE "code" = 'lost')) THEN
    RAISE EXCEPTION 'shipping_rule still uses order_status lost';
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "customer_order" WHERE "status_id" IN
      (SELECT "id" FROM "order_status" WHERE "code" = 'lost')) THEN
    RAISE EXCEPTION 'customer_order still uses order_status lost';
  END IF;
END $$;
DELETE FROM "order_status" WHERE "code" = 'lost';`,
    after: [
      { query: "SELECT code, label FROM order_status ORDER BY code", rows: ["backordered|Backordered", "delivered|Delivered", "new|New", "shipped|On its way"] },
    ],
    verify: { failures: [], lines: ["OrderStatus: 4 rows match, 1 deleted row is gone"] },
  },
  {
    number: 3,
    title: "Delete a row we loaded before",
    loaded: [1, 2],
    seed: [],
    files: {
      "rows/OrderStatus.yaml": `shop::OrderStatus:
  rows:
    - { code: new,       label: New }
    - { code: shipped,   label: On its way }
    - { code: delivered, label: Delivered }
  delete:
    - { code: lost }
    - { code: backordered }                      # moved here
`,
    },
    script: `INSERT INTO "order_status" ("code", "label")
VALUES ('new', 'New'),
       ('shipped', 'On its way'),
       ('delivered', 'Delivered')
ON CONFLICT ("code") DO UPDATE
  SET "label" = excluded."label";
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "shipping_rule" WHERE "status_id" IN
      (SELECT "id" FROM "order_status" WHERE "code" = 'lost')) THEN
    RAISE EXCEPTION 'shipping_rule still uses order_status lost';
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "customer_order" WHERE "status_id" IN
      (SELECT "id" FROM "order_status" WHERE "code" = 'lost')) THEN
    RAISE EXCEPTION 'customer_order still uses order_status lost';
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "shipping_rule" WHERE "status_id" IN
      (SELECT "id" FROM "order_status" WHERE "code" = 'backordered')) THEN
    RAISE EXCEPTION 'shipping_rule still uses order_status backordered';
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "customer_order" WHERE "status_id" IN
      (SELECT "id" FROM "order_status" WHERE "code" = 'backordered')) THEN
    RAISE EXCEPTION 'customer_order still uses order_status backordered';
  END IF;
END $$;
DELETE FROM "order_status" WHERE "code" IN ('lost', 'backordered');`,
    after: [
      { query: "SELECT code, label FROM order_status ORDER BY code", rows: ["delivered|Delivered", "new|New", "shipped|On its way"] },
    ],
    verify: { failures: [], lines: ["OrderStatus: 3 rows match, 2 deleted rows are gone"] },
  },
  {
    number: 4,
    title: "Rename a row's own key",
    loaded: [1, 2, 3],
    seed: ["INSERT INTO customer_order (status_id) SELECT id FROM order_status WHERE code = 'new'"],
    files: {
      "rows/OrderStatus.yaml": `shop::OrderStatus:
  rows:
    - { code: open,      label: Open, "@renamedFrom": new }
    - { code: shipped,   label: On its way }
    - { code: delivered, label: Delivered }
  delete:
    - { code: lost }
    - { code: backordered }
`,
    },
    script: `DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "order_status" WHERE "code" = 'new')
     AND EXISTS (SELECT 1 FROM "order_status" WHERE "code" = 'open') THEN
    RAISE EXCEPTION 'order_status has both new and open';
  END IF;
END $$;
UPDATE "order_status" SET "code" = 'open' WHERE "code" = 'new';
INSERT INTO "order_status" ("code", "label")
VALUES ('open', 'Open'),
       ('shipped', 'On its way'),
       ('delivered', 'Delivered')
ON CONFLICT ("code") DO UPDATE
  SET "label" = excluded."label";
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "shipping_rule" WHERE "status_id" IN
      (SELECT "id" FROM "order_status" WHERE "code" = 'lost')) THEN
    RAISE EXCEPTION 'shipping_rule still uses order_status lost';
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "customer_order" WHERE "status_id" IN
      (SELECT "id" FROM "order_status" WHERE "code" = 'lost')) THEN
    RAISE EXCEPTION 'customer_order still uses order_status lost';
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "shipping_rule" WHERE "status_id" IN
      (SELECT "id" FROM "order_status" WHERE "code" = 'backordered')) THEN
    RAISE EXCEPTION 'shipping_rule still uses order_status backordered';
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "customer_order" WHERE "status_id" IN
      (SELECT "id" FROM "order_status" WHERE "code" = 'backordered')) THEN
    RAISE EXCEPTION 'customer_order still uses order_status backordered';
  END IF;
END $$;
DELETE FROM "order_status" WHERE "code" IN ('lost', 'backordered');`,
    after: [
      { query: "SELECT code, label FROM order_status ORDER BY code", rows: ["delivered|Delivered", "open|Open", "shipped|On its way"] },
      { query: "SELECT o.id, s.code AS status FROM customer_order o JOIN order_status s ON s.id = o.status_id ORDER BY o.id", rows: ["1|open"] },
    ],
    verify: { failures: [], lines: ["OrderStatus: 3 rows match, 2 deleted rows are gone, no row is still called new"] },
  },
  {
    number: 5,
    title: "Point at a row in another table",
    loaded: [4],
    seed: [],
    files: {
      "rows/ShippingRule.yaml": `shop::ShippingRule:
  rows:
    - { name: hold-open,  status: open,    days: 2 }
    - { name: trace-late, status: shipped, days: 9 }
`,
    },
    script: `INSERT INTO "shipping_rule" ("name", "status_id", "days")
VALUES ('hold-open', (SELECT "id" FROM "order_status" WHERE "code" = 'open'), 2),
       ('trace-late', (SELECT "id" FROM "order_status" WHERE "code" = 'shipped'), 9)
ON CONFLICT ("name") DO UPDATE
  SET "status_id" = excluded."status_id",
      "days" = excluded."days";`,
    after: [
      { query: "SELECT r.name, s.code AS status, r.days FROM shipping_rule r JOIN order_status s ON s.id = r.status_id ORDER BY r.name", rows: ["hold-open|open|2", "trace-late|shipped|9"] },
    ],
    verify: { failures: [], lines: ["ShippingRule: 2 rows match"] },
  },
  {
    number: 6,
    title: "Point at a row in the same table",
    loaded: [],
    seed: [],
    files: {
      "rows/Category.yaml": `shop::Category:
  rows:
    - { code: boots,    parent: shoes }
    - { code: shoes,    parent: clothing }
    - { code: clothing, parent: null }
`,
    },
    script: `INSERT INTO "category" ("code", "parent_id")
VALUES ('clothing', NULL)
ON CONFLICT ("code") DO UPDATE
  SET "parent_id" = excluded."parent_id";
INSERT INTO "category" ("code", "parent_id")
VALUES ('shoes', (SELECT "id" FROM "category" WHERE "code" = 'clothing'))
ON CONFLICT ("code") DO UPDATE
  SET "parent_id" = excluded."parent_id";
INSERT INTO "category" ("code", "parent_id")
VALUES ('boots', (SELECT "id" FROM "category" WHERE "code" = 'shoes'))
ON CONFLICT ("code") DO UPDATE
  SET "parent_id" = excluded."parent_id";`,
    after: [
      { query: "SELECT c.code, p.code AS parent FROM category c LEFT JOIN category p ON p.id = c.parent_id ORDER BY c.code", rows: ["boots|shoes", "clothing|null", "shoes|clothing"] },
    ],
    verify: { failures: [], lines: ["Category: 3 rows match"] },
  },
  {
    number: 7,
    title: "Primary key given by hand",
    loaded: [],
    seed: [],
    files: {
      "rows/Country.yaml": `shop::Country:
  rows:
    - { code: US, name: United States }
    - { code: CA, name: Canada }
`,
    },
    script: `INSERT INTO "country" ("code", "name")
VALUES ('US', 'United States'),
       ('CA', 'Canada')
ON CONFLICT ("code") DO UPDATE
  SET "name" = excluded."name";`,
    after: [
      { query: "SELECT code, name FROM country ORDER BY code", rows: ["CA|Canada", "US|United States"] },
    ],
    verify: { failures: [], lines: ["Country: 2 rows match"] },
  },
  {
    number: 8,
    title: "A key made of two fields",
    loaded: [7],
    seed: ["INSERT INTO region (country_code, code, name) VALUES ('US', 'XX', 'Nowhere')"],
    files: {
      "rows/Region.yaml": `shop::Region:
  rows:
    - { country: US, code: WA, name: Washington }
    - { country: CA, code: WA, name: Western Area }
  delete:
    - { country: US, code: XX }
`,
      "rows/Warehouse.yaml": `shop::Warehouse:
  rows:
    - { code: seattle, region: { country: US, code: WA } }
`,
    },
    script: `INSERT INTO "region" ("country_code", "code", "name")
VALUES ('US', 'WA', 'Washington'),
       ('CA', 'WA', 'Western Area')
ON CONFLICT ("country_code", "code") DO UPDATE
  SET "name" = excluded."name";
INSERT INTO "warehouse" ("code", "region_id")
VALUES ('seattle', (SELECT "id" FROM "region" WHERE "country_code" = 'US' AND "code" = 'WA'))
ON CONFLICT ("code") DO UPDATE
  SET "region_id" = excluded."region_id";
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "warehouse" WHERE "region_id" IN
      (SELECT "id" FROM "region" WHERE "country_code" = 'US' AND "code" = 'XX')) THEN
    RAISE EXCEPTION 'warehouse still uses region US XX';
  END IF;
END $$;
DELETE FROM "region" WHERE "country_code" = 'US' AND "code" = 'XX';`,
    after: [
      { query: "SELECT country_code, code, name FROM region ORDER BY country_code", rows: ["CA|WA|Western Area", "US|WA|Washington"] },
      { query: "SELECT w.code, r.country_code, r.code AS region FROM warehouse w JOIN region r ON r.id = w.region_id", rows: ["seattle|US|WA"] },
    ],
    verify: { failures: [], lines: ["Region: 2 rows match, 1 deleted row is gone", "Warehouse: 1 row matches"] },
  },
  {
    number: 9,
    title: "Two unique keys",
    loaded: [],
    seed: [],
    files: {
      "rows/PaymentMethod.yaml": `shop::PaymentMethod:
  key: paymentByCode
  rows:
    - { code: card,    name: Credit or debit card }
    - { code: invoice, name: Invoice }
`,
    },
    script: `INSERT INTO "payment_method" ("code", "name")
VALUES ('card', 'Credit or debit card'),
       ('invoice', 'Invoice')
ON CONFLICT ("code") DO UPDATE
  SET "name" = excluded."name";`,
    after: [
      { query: "SELECT code, name FROM payment_method ORDER BY code", rows: ["card|Credit or debit card", "invoice|Invoice"] },
    ],
    verify: { failures: [], lines: ["PaymentMethod: 2 rows match"] },
  },
  {
    number: 10,
    title: "A table that only links two others",
    loaded: [7, 9],
    seed: ["INSERT INTO country_payment (country_code, payment_method_id) SELECT 'CA', id FROM payment_method WHERE code = 'invoice'"],
    files: {
      "rows/CountryPayment.yaml": `shop::CountryPayment:
  rows:
    - { country: US, paymentMethod: card }
    - { country: CA, paymentMethod: card }
  delete:
    - { country: CA, paymentMethod: invoice }
`,
    },
    script: `INSERT INTO "country_payment" ("country_code", "payment_method_id")
VALUES ('US', (SELECT "id" FROM "payment_method" WHERE "code" = 'card')),
       ('CA', (SELECT "id" FROM "payment_method" WHERE "code" = 'card'))
ON CONFLICT ("country_code", "payment_method_id") DO NOTHING;
DELETE FROM "country_payment"
WHERE "country_code" = 'CA' AND "payment_method_id" = (SELECT "id" FROM "payment_method" WHERE "code" = 'invoice');`,
    after: [
      { query: "SELECT c.country_code, m.code AS method FROM country_payment c JOIN payment_method m ON m.id = c.payment_method_id ORDER BY 1", rows: ["CA|card", "US|card"] },
    ],
    verify: { failures: [], lines: ["CountryPayment: 2 rows match, 1 deleted row is gone"] },
  },
  {
    number: 11,
    title: "The key is an enum",
    loaded: [],
    seed: [],
    files: {
      "rows/DeliverySpeed.yaml": `shop::DeliverySpeed:
  rows:
    - { speed: standard, maxDays: 7 }
    - { speed: express,  maxDays: 2 }
`,
    },
    script: `INSERT INTO "delivery_speed" ("speed", "max_days")
VALUES ('standard', 7),
       ('express', 2)
ON CONFLICT ("speed") DO UPDATE
  SET "max_days" = excluded."max_days";`,
    after: [
      { query: "SELECT speed, max_days FROM delivery_speed ORDER BY speed", rows: ["express|2", "standard|7"] },
    ],
    verify: { failures: [], lines: ["DeliverySpeed: 2 rows match", "DeliverySpeed: the value overnight has no row"] },
  },
  {
    number: 12,
    title: "Empty values, dates and yes/no",
    loaded: [],
    seed: ["INSERT INTO holiday (name, day, closed, note) VALUES ('Labor Day', '2026-09-07', TRUE, 'Phones open')"],
    files: {
      "rows/Holiday.yaml": `shop::Holiday:
  rows:
    - { name: New Year,  day: 2027-01-01, closed: true,  note: null }
    - { name: Labor Day, day: 2027-09-06, closed: false }
`,
    },
    script: `INSERT INTO "holiday" ("name", "day", "closed", "note")
VALUES ('New Year', '2027-01-01', TRUE, NULL)
ON CONFLICT ("name") DO UPDATE
  SET "day" = excluded."day",
      "closed" = excluded."closed",
      "note" = excluded."note";
INSERT INTO "holiday" ("name", "day", "closed")
VALUES ('Labor Day', '2027-09-06', FALSE)
ON CONFLICT ("name") DO UPDATE
  SET "day" = excluded."day",
      "closed" = excluded."closed";`,
    after: [
      { query: "SELECT name, CAST(day AS TEXT) AS day, CASE WHEN closed THEN 'yes' ELSE 'no' END AS closed, note FROM holiday ORDER BY name", rows: ["Labor Day|2027-09-06|no|Phones open", "New Year|2027-01-01|yes|null"] },
    ],
    verify: { failures: [], lines: ["Holiday: 2 rows match", "Holiday Labor Day: note is not in the file, so it is not checked"] },
  },
  {
    number: 13,
    title: "Load once, then people may edit",
    loaded: [],
    seed: ["INSERT INTO message_template (code, subject) VALUES ('welcome', 'Hi there, friend')"],
    files: {
      "rows/MessageTemplate.yaml": `shop::MessageTemplate:
  once: true
  rows:
    - { code: welcome, subject: Welcome to the shop }
    - { code: shipped, subject: Your order is on its way }
`,
    },
    script: `INSERT INTO "message_template" ("code", "subject")
VALUES ('welcome', 'Welcome to the shop'),
       ('shipped', 'Your order is on its way')
ON CONFLICT ("code") DO NOTHING;`,
    after: [
      { query: "SELECT code, subject FROM message_template ORDER BY code", rows: ["shipped|Your order is on its way", "welcome|Hi there, friend"] },
    ],
    verify: { failures: [], lines: ["MessageTemplate: 2 rows are there (loaded once, values not checked)"] },
  },
  {
    number: 14,
    title: "A long list in several files",
    loaded: [],
    seed: [],
    files: {
      "rows/Country.americas.yaml": `shop::Country:
  rows:
    - { code: US, name: United States }
    - { code: CA, name: Canada }
`,
      "rows/Country.europe.yaml": `shop::Country:
  rows:
    - { code: FR, name: France }
    - { code: DE, name: Germany }
`,
    },
    script: `INSERT INTO "country" ("code", "name")
VALUES ('US', 'United States'),
       ('CA', 'Canada'),
       ('FR', 'France'),
       ('DE', 'Germany')
ON CONFLICT ("code") DO UPDATE
  SET "name" = excluded."name";`,
    after: [
      { query: "SELECT code, name FROM country ORDER BY code", rows: ["CA|Canada", "DE|Germany", "FR|France", "US|United States"] },
    ],
    verify: { failures: [], lines: ["Country: 4 rows match (2 files)"] },
  },
  {
    number: 15,
    title: "A row is taken out and not listed under delete",
    loaded: [4],
    seed: [],
    files: {
      "rows/OrderStatus.yaml": `shop::OrderStatus:
  rows:
    - { code: open,    label: Open }
    - { code: shipped, label: On its way }
  delete:
    - { code: lost }
    - { code: backordered }
`,
    },
    refused: `OrderStatus: the row delivered was in this file before and is now in neither list.
To delete it everywhere, add under delete:
    - { code: delivered }`,
    after: [],
    verify: { failures: [], lines: [] },
  },
  {
    number: 16,
    title: "The same row in both lists",
    loaded: [],
    seed: [],
    files: {
      "rows/OrderStatus.yaml": `shop::OrderStatus:
  rows:
    - { code: shipped, label: On its way }
  delete:
    - { code: shipped }
`,
    },
    refused: `OrderStatus: the row shipped is under both rows and delete. Keep one.`,
    after: [],
    verify: { failures: [], lines: [] },
  },
  {
    number: 17,
    title: "Customer data still uses a deleted row",
    loaded: [4],
    seed: ["INSERT INTO customer_order (status_id) SELECT id FROM order_status WHERE code = 'open'"],
    files: {
      "rows/OrderStatus.yaml": `shop::OrderStatus:
  rows:
    - { code: shipped,   label: On its way }
    - { code: delivered, label: Delivered }
  delete:
    - { code: lost }
    - { code: backordered }
    - { code: open }                             # an order uses this
`,
    },
    // The page shows the checks for `open` only; every delete is checked, as in samples 3 and 4.
    script: `INSERT INTO "order_status" ("code", "label")
VALUES ('shipped', 'On its way'),
       ('delivered', 'Delivered')
ON CONFLICT ("code") DO UPDATE
  SET "label" = excluded."label";
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "shipping_rule" WHERE "status_id" IN
      (SELECT "id" FROM "order_status" WHERE "code" = 'lost')) THEN
    RAISE EXCEPTION 'shipping_rule still uses order_status lost';
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "customer_order" WHERE "status_id" IN
      (SELECT "id" FROM "order_status" WHERE "code" = 'lost')) THEN
    RAISE EXCEPTION 'customer_order still uses order_status lost';
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "shipping_rule" WHERE "status_id" IN
      (SELECT "id" FROM "order_status" WHERE "code" = 'backordered')) THEN
    RAISE EXCEPTION 'shipping_rule still uses order_status backordered';
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "customer_order" WHERE "status_id" IN
      (SELECT "id" FROM "order_status" WHERE "code" = 'backordered')) THEN
    RAISE EXCEPTION 'customer_order still uses order_status backordered';
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "shipping_rule" WHERE "status_id" IN
      (SELECT "id" FROM "order_status" WHERE "code" = 'open')) THEN
    RAISE EXCEPTION 'shipping_rule still uses order_status open';
  END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "customer_order" WHERE "status_id" IN
      (SELECT "id" FROM "order_status" WHERE "code" = 'open')) THEN
    RAISE EXCEPTION 'customer_order still uses order_status open';
  END IF;
END $$;
DELETE FROM "order_status" WHERE "code" IN ('lost', 'backordered', 'open');`,
    stops: "customer_order still uses order_status open",
    after: [
      { query: "SELECT code, label FROM order_status ORDER BY code", rows: ["delivered|Delivered", "open|Open", "shipped|On its way"] },
      { query: "SELECT o.id, s.code AS status FROM customer_order o JOIN order_status s ON s.id = o.status_id ORDER BY o.id", rows: ["1|open"] },
    ],
    verify: { failures: ["OrderStatus open: must be deleted, but is still there"], lines: [] },
  },
  {
    number: 18,
    title: "The row it points at does not exist",
    loaded: [],
    seed: [],
    files: {
      "rows/ShippingRule.yaml": `shop::ShippingRule:
  rows:
    - { name: refund, status: returned, days: 1 }
`,
    },
    script: `DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM "order_status" WHERE "code" = 'returned') THEN
    RAISE EXCEPTION 'ShippingRule refund: no order_status returned';
  END IF;
END $$;
INSERT INTO "shipping_rule" ("name", "status_id", "days")
VALUES ('refund', (SELECT "id" FROM "order_status" WHERE "code" = 'returned'), 1)
ON CONFLICT ("name") DO UPDATE
  SET "status_id" = excluded."status_id",
      "days" = excluded."days";`,
    stops: "ShippingRule refund: no order_status returned",
    after: [
      { query: "SELECT name FROM shipping_rule", rows: [] },
    ],
    verify: { failures: ["ShippingRule refund: the row is missing"], lines: [] },
  },
];
