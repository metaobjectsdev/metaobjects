- **codegen-ts: `nodeSqliteQueriesFile()` writes the query functions for Node's built-in
  `node:sqlite`, with no package to install.** It is a new, opt-in generator (`node-sqlite-queries`)
  for `dialect: "sqlite"`. Each `<Entity>.sqlite.ts` has the functions `queriesFile()` writes, as
  parameterised SQL over a `DatabaseSync` you pass in. Its list functions take the filters, sorts and
  page ceiling the generated routes do. `meta eject node-sqlite-queries` copies it into your repo.
