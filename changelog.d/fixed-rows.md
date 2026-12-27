- **migrate, verify: fixed rows.** Order statuses, countries, message texts and other rows an app
  needs go in a `rows/` file beside the model: rows that must be there, and rows to delete.
  `meta migrate` writes them into the migration on Postgres, SQLite and D1, matched by the model's
  unique key and ordered by its references. A delete stops, and undoes the migration, while any
  other row still uses the row, also where the reference cascades. `meta verify --db` fails on a
  missing row, a changed value or a deleted row that is still there. `once: true` loads rows that
  people may then edit. A rows file only adds rows to an `@appendOnly` table: it needs `once: true`,
  and a delete or a renamed row is refused. The committed snapshot gains an optional `rows`; older
  snapshots still load. The model gets no new words ([Fixed rows](docs/features/fixed-rows.md)).
