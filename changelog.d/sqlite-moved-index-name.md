- **migrate-ts: an index name can move from one table to another on SQLite and D1.** SQLite keeps
  index names per database, so a migration that gave a table the index name another table held
  could stop with `index … already exists`, and so could its rollback, most often when either
  table was also rebuilt. The migration now drops every moved name first, in both directions, and
  its down gives the index back to the table that had it. Two tables may swap names. On D1 the down
  of such a migration also reverses the foreign-key cascade rebuild, instead of leaving it to be
  done by hand. A migration that moves no index name is unchanged, byte for byte.
