import { defineConfig } from "@metaobjectsdev/cli";
import { docsSiteFile, entityFile, jsonSchemaFile, renderHelper } from "@metaobjectsdev/codegen-ts/generators";
import { constantsFile } from "./codegen/constants-generator";
import { constantsProvider } from "./codegen/constants-provider";

export default defineConfig({
  outDir: "src/generated",
  // The modules sit in one directory, which this example's own code imports from.
  outputLayout: "flat",
  providers: [constantsProvider],
  targets: {
    // Zod schemas, types and constants only: no ORM, no database driver, no dialect.
    contract: { outDir: "src/generated", runtime: false },
    // JSON Schema, for a writer in a language with no MetaObjects port (the shell script).
    schema: { outDir: "schema" },
    docs: { outDir: "docs/generated" },
  },
  generators: [
    entityFile({ target: "contract" }),
    constantsFile({ target: "contract" }),
    renderHelper({ target: "contract" }),
    jsonSchemaFile({ target: "schema" }),
    docsSiteFile(),
  ],
});
