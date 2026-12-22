- **codegen-ts: `nodeSqliteQueriesFile()` writes the query functions for Node's built-in
  `node:sqlite`, with no package to install.** It is a new, opt-in generator (`node-sqlite-queries`)
  in preview, for `dialect: "sqlite"`. Each `<Entity>.sqlite.ts` has functions named as
  `queriesFile()` names them, as parameterised SQL over a `DatabaseSync` you pass in. Its list
  functions also apply the filters, sorts and page ceiling of the generated routes, where
  `queriesFile()`'s take only `limit` and `offset`. `meta eject node-sqlite-queries` copies it into your repo.
