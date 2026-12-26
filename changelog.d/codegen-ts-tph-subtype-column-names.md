- **codegen-ts, runtime-ts: keep every distinct subtype `@column` in generated TPH Drizzle tables**
  when sibling subtypes sharing one table map the same logical field to different physical column
  names (TypeScript only). The base Drizzle table now declares each physical column `meta migrate`
  creates under its camelCase column name (falling back to `<declarer><Field>` when taken), while
  generated queries, Fastify routes, service operations, and `parse<Base>` map each subtype's
  reads, writes, filters, sorts, search, paging, and polymorphic base reads back to the logical
  field name so physical column names never reach the wire. Hierarchies where subtypes share one
  column name emit byte-identical output.
  Generated-output change — regenerate to pick it up; three-way merge preserves hand edits.
