import { defineConfig } from "@metaobjectsdev/cli";
// ADR-0034 scaffold-and-own: this example OWNS its four core generators, as local copies
// under codegen/generators/ — what `meta eject entity queries routes barrel` writes. That
// is the customization path. Importing the same four from
// `@metaobjectsdev/codegen-ts/generators` runs them as shipped and works too (removed at
// 1.0, restored in 1.1 — ADR-0034 Amendment 5).
import { entityFile } from "./codegen/generators/entity";
import { queriesFile } from "./codegen/generators/queries";
import { routesFile } from "./codegen/generators/routes";
import { barrel } from "./codegen/generators/barrel";
// React form, record and typed screens-model codegen (PATTERN 2 — entity views and
// PATTERN 5 — app-owned `view.badge` drawn from `src/screens.tsx`).
import { formFile, recordFile, screensModelFile } from "@metaobjectsdev/codegen-ts-react";
import { tanstackGrid, tanstackQuery } from "@metaobjectsdev/codegen-ts-tanstack";
// Template/payload codegen (PATTERN 4 — LLM/document payloads).
import {
  promptRender,
  outputParser,
  extractor,
  outputPrompt,
  renderHelper,
  reportExport,
} from "@metaobjectsdev/codegen-ts/generators";
import { catalogViewsProvider } from "./src/views-provider";

// `entityFile`/`queriesFile`/`routesFile`/`formFile` derive participation from the
// model: pure non-input value objects (`SyllabusSection`, `InstructorProfile`) and
// sourceless projections (`ProgramDescriptionPayload`) emit shape-only types in
// `entityFile` and are skipped by `queriesFile`/`routesFile`/`formFile`, while an
// operation's `@inputRef` (`RefundPurchaseInput`) emits a form automatically.

export default defineConfig({
  outDir: "src/generated",
  // The modules sit in one directory, which this example's own code imports from; the
  // package layout would put them in a directory per package.
  outputLayout: "flat",
  extStyle: "none",
  dbImport: "../db",
  dialect: "postgres",
  apiPrefix: "/api",
  providers: [catalogViewsProvider],
  generators: [
    entityFile(),
    queriesFile(),
    // Answers `?format=csv` on the purchase list, for a list drawn with `exports={["csv"]}`.
    reportExport({ filter: (e) => e.name === "Purchase" }),
    routesFile(),
    screensModelFile(),
    formFile({ screens: "../screens" }),
    tanstackGrid({ screens: "../screens" }),
    // Typed hooks, and a function and a hook for each command and state change of a purchase.
    tanstackQuery({ filter: (e) => e.name === "Purchase" }),
    recordFile({ filter: (e) => e.name === "Purchase", screens: "../screens" }),
    promptRender(),
    outputParser(),
    extractor(),
    outputPrompt(),
    renderHelper(),
    barrel(),
  ],
});
