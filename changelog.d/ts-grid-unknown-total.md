- **codegen-ts-tanstack, tanstack: a grid no longer shows a total of 0 while the total is
  loading.** The generated grid hook returned `rowCount: 0` until the first response, and
  `<EntityGrid>` showed it as the total. The hook now returns `undefined` until the total is
  known, and the grid shows no total, or "Total unknown" past the first page. A real 0 still
  shows 0. Generated-output change — regenerate to pick it
  up; three-way merge preserves hand edits.

  Upgrading: upgrade `@metaobjectsdev/tanstack` together with the generators, because an older
  `<EntityGrid>` does not accept an undefined `rowCount`. Code of your own that reads `rowCount`
  from a generated grid hook must now handle `undefined`.
