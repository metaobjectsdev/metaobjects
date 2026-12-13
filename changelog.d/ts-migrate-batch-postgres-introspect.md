- **TypeScript: reading the schema of a Postgres database is many times faster, with the same result.**
  `meta verify --db`, and `meta migrate` with `--from-db` or `--apply`, read the live schema before they
  compare it. Against a real Postgres, that read went from 3.0-3.4 s to 0.10-0.13 s for 250 tables (2,502 queries to 10), and from
  0.24-0.33 s to 0.03-0.04 s for a model of 21 tables and 27 views (210 queries to 37). The figures are the
  schema read alone, on a shared, busy machine; the rest of the command is unchanged. It asked the database
  about each table separately, and now asks once for all of them. The schema it reads was identical in
  every test. SQLite and D1 are unchanged, and so are the SQL that is written and generated output.
