import { defineConfig } from "@metaobjectsdev/cli";
import { docsSiteFile, entityFile, jsonSchemaFile, renderHelper } from "@metaobjectsdev/codegen-ts/generators";

export default defineConfig({
  outDir: "src/generated",
  // The modules sit in one directory, which this example's own code imports from.
  outputLayout: "flat",
  targets: {
    // Zod schemas and types only: no ORM, no database driver, no dialect.
    contract: { outDir: "src/generated", runtime: false },
    // JSON Schema, for a writer in a language with no MetaObjects port (the shell script).
    schema: { outDir: "schema" },
    docs: { outDir: "docs/generated" },
  },
  generators: [
    entityFile({ target: "contract" }),
    renderHelper({ target: "contract" }),
    jsonSchemaFile({ target: "schema" }),
    docsSiteFile(),
  ],
});
