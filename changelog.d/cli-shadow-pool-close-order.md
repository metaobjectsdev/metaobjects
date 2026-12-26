- **cli: wait for Postgres pool connections to close before dropping scratch databases** so `meta
  verify --db` and `meta migrate` do not trigger unhandled `57P01` pool errors during teardown.
  `buildKyselyFromUrl` now closes its `pg.Pool` through `pgPoolCloser`, which waits for every
  connected client to finish `client.end()` (`remove`) before resolving and absorbs pool errors only
  after closing has begun (errors arriving before shutdown still surface).
