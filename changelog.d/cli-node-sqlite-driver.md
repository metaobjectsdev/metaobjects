- **cli: `meta migrate --db` and `meta verify --db` open a local SQLite file on Node with no driver
  installed.** When `@libsql/kysely-libsql` is not installed and the URL is a `file:` path or
  `:memory:`, the CLI now uses Node's built-in `node:sqlite` (Node 22.13 or later). An installed
  libsql driver still wins, and a remote `libsql:` URL still needs it. On an older Node the
  missing-driver error is the same and now also names the Node version that needs no driver.
  `meta verify --replay` still needs the libsql driver.
