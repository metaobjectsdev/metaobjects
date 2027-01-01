- **cli: `meta verify --db-from-env` — the database check takes its address from `DATABASE_URL`.**
  `meta verify --db <url>` took the database address, with its password, only on the command line,
  so the password showed in the process list. `--db-from-env` runs the schema-drift gate — and
  feeds `--uuid-values` — from the address in `DATABASE_URL` instead, keeping the password out of
  the process list. The flag is refused beside `--db` and with `--dialect d1`, and when
  `DATABASE_URL` is unset or empty; no refusal prints the address. `meta migrate` already read
  `DATABASE_URL` by itself, and `meta verify` reads it only with `--db-from-env`: a verify that
  was not asked for a database still checks none when the variable is set.
