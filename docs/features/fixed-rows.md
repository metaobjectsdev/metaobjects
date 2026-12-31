# Fixed rows: load the rows an app needs

Order statuses, countries and message texts are rows the app cannot run without, and every
environment needs the same ones. Write them in a file beside the model. `meta migrate` puts them in
the migration, and `meta verify --db` checks a database against the file.

```
metaobjects/
└── meta.shop.yaml
rows/
├── OrderStatus.yaml
└── ShippingRule.yaml
```

Keep `rows/` beside `metaobjects/`, not inside it: everything under a metadata source root is read
as metadata, so putting `rows/` inside `metaobjects/` fails `meta verify` and `meta migrate` with
`ERR_UNKNOWN_TYPE`.

A rows file maps an entity's full name to two lists: rows that must be there, and rows to delete.
The key, the references, the load order and the column types come from the model. YAML and JSON both
work, one file may hold several entities, and one entity's rows may be split over several files.

A file has three words of its own, all of them rare:

| Word | Where | What it does |
|---|---|---|
| `key:` | the entity | Names the unique key to match rows by. Needed only when the rows give every field of more than one |
| `once: true` | the entity | Adds missing rows and never changes one that is there |
| `"@renamedFrom"` | a row | The key the row had before. The row keeps its id, so what points at it follows |

## First load, with a delete

The table already holds `lost`, put there by hand long ago.

```yaml
# rows/OrderStatus.yaml
shop::OrderStatus:
  rows:
    - { code: new,         label: New }
    - { code: shipped,     label: Shipped }
    - { code: backordered, label: Backordered }
  delete:
    - { code: lost }
```

`meta migrate --slug order-statuses` writes, on Postgres:

```sql
INSERT INTO "order_status" ("code", "label")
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

DELETE FROM "order_status" WHERE "code" = 'lost';
```

`meta verify --db` then says `OrderStatus: 3 rows match, 1 deleted row is gone`.

The script holds the whole list each time, so a new environment and an old one end with the same
rows. Running it again changes nothing. A field a row leaves out is not touched; `null` empties it.

## Delete a row that was loaded before

Move the line from `rows` to `delete`, and leave it there: an environment that is far behind still
needs the delete.

```yaml
shop::OrderStatus:
  rows:
    - { code: new,       label: New }
    - { code: shipped,   label: On its way }
    - { code: delivered, label: Delivered }
  delete:
    - { code: lost }
    - { code: backordered }                      # moved here
```

A row that is taken out of `rows` and not listed under `delete` stops `meta migrate`, which prints
the line to paste:

```
OrderStatus: the row backordered was in this file before and is now in neither list.
To delete it everywhere, add under delete:
    - { code: backordered }
```

## Point at a row in another table

`status` is a reference in the model. Write the other row's key, never its id.

```yaml
# rows/ShippingRule.yaml
shop::ShippingRule:
  rows:
    - { name: hold-open,  status: open,    days: 2 }
    - { name: trace-late, status: shipped, days: 9 }
```

```sql
INSERT INTO "shipping_rule" ("name", "status_id", "days")
VALUES ('hold-open', (SELECT "id" FROM "order_status" WHERE "code" = 'open'), 2),
       ('trace-late', (SELECT "id" FROM "order_status" WHERE "code" = 'shipped'), 9)
ON CONFLICT ("name") DO UPDATE
  SET "status_id" = excluded."status_id",
      "days" = excluded."days";
```

Rows that others point at load first and are deleted last. In a table that points at itself, parents
load before children. A circle that no order can load stops `meta migrate`, which names it.

When the target has a rows file, the row must be in it. When it has none, people add those rows
themselves, and the script stops if the row is not there. Where the target's key has several fields,
give a map: `address: { country: NL, city: Utrecht }`.

## Load once, then people may edit

```yaml
# rows/MessageTemplate.yaml
shop::MessageTemplate:
  once: true
  rows:
    - { code: welcome, subject: Welcome to the shop }
    - { code: shipped, subject: Your order is on its way }
```

```sql
INSERT INTO "message_template" ("code", "subject")
VALUES ('welcome', 'Welcome to the shop'),
       ('shipped', 'Your order is on its way')
ON CONFLICT ("code") DO NOTHING;
```

A text that somebody rewrote stays as it is. A row that somebody deleted comes back the next time
the file changes, unless you list it under `delete`. `meta verify --db` checks only that the rows
are there: `MessageTemplate: 2 rows are there (loaded once, values not checked)`.

## Rows of an append-only table

A rows file only adds rows to an entity with [`@appendOnly: true`](audit.md#append-only-objects), so
it needs `once: true`. `meta migrate` refuses `delete`, `"@renamedFrom"`, and rows without
`once: true`:

```
Reason: its table is append-only, so a rows file may add rows and never change one. Add once: true.
```

A row that was loaded stays in the file. When a row in another table gets a new key, and an
append-only row holds the old one, the script stops, also where the reference has
`@onUpdate: cascade`.

## Customer data still uses a deleted row

Here an order still has the status `open`:

```yaml
shop::OrderStatus:
  rows:
    - { code: shipped,   label: On its way }
    - { code: delivered, label: Delivered }
  delete:
    - { code: lost }
    - { code: backordered }
    - { code: open }                             # an order uses this
```

The script checks every reference to the table before it deletes, stops, and undoes all it did:

```
ERROR:  customer_order still uses order_status open
```

References that cascade or set null are checked too, so a customer's row never goes with a fixed
row. Decide what happens to those orders first, in a migration of your own.

## The order of a migration

Schema changes come first, then renamed rows, then rows, then deletes, in one file that runs in one
transaction. With `--migration-format flyway` the same script is a Flyway file. A rollback leaves
the fixed rows as they are: change the file and migrate again.

Run the script through `meta migrate`, Wrangler or your migration tool. A plain `sqlite3` shell goes
on after an error, so there use its `-bail` option.

## What stops `meta migrate`

Nothing is written when a file is wrong, and all problems are listed in one run with their file, row
and field: a field the model does not have, a value of the wrong type, an enum value that does not
exist, a required field without a value, a reference to a row no file has, one row in both lists,
rows that give no complete unique key, or a change to a row of an
[append-only table](#rows-of-an-append-only-table). A generated primary key is not a key to match
by, and a `@secret` field never goes in a rows file.

## What `meta verify --db` says

It fails on a missing row, a value that differs, a deleted row that is still there, and a row still
under its old name. Rows in the table that no file mentions are listed with their delete line and
fail nothing.

## Where the last rows are remembered

The committed snapshot (`.metaobjects/migrations/.schema.<dialect>.json`) records the rows of the
last migration, under [`rows`](schema-snapshot-format.md#rows). D1 keeps no snapshot, so there the
record is `.rows.d1.json` in the migrations directory. Commit it with the migration. On an existing
database without a snapshot, run `meta migrate baseline --from-db` first.

## Limits

- Postgres, SQLite and Cloudflare D1. MySQL is refused, because `meta migrate` does not write it.
- The checks before a delete cover the references in the model. A foreign key that exists only in
  the database is not checked.
- One `rows/` directory beside each of the project's own `sources`. Rows files of a
  [dependency](metadata-dependencies.md) are not read.
- Subtypes that share one table cannot have rows files.
- Two rows cannot swap the values of a second unique column in one migration.
- A required column added to a table that already has rows needs a default, as in
  [any migration](migrations-and-drift.md#renames-and-populated-tables): it is added before the rows
  load.
- Not for large data sets, or for values that differ per environment.

## See also

- [migrations-and-drift.md](migrations-and-drift.md): `meta migrate` and `meta verify --db`
- [schema-snapshot-format.md](schema-snapshot-format.md): the committed snapshot
