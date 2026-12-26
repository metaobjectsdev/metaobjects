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
import { tanstackGrid } from "@metaobjectsdev/codegen-ts-tanstack";
// Template/payload codegen (PATTERN 4 — LLM/document payloads).
import {
  promptRender,
  outputParser,
  extractor,
  outputPrompt,
  renderHelper,
} from "@metaobjectsdev/codegen-ts/generators";
import { TYPE_SOURCE, type MetaObject } from "@metaobjectsdev/metadata";
import { catalogViewsProvider } from "./src/views-provider";

// `entityFile`/`queriesFile`/`routesFile` derive DB participation from a
// declared/inherited `source.*` child (the #248 persistability contract), so
// the sourceless shapes here need no filter for them: `entityFile` renders a
// sourceless shape as SHAPE-ONLY output (interface + Zod, no Drizzle table —
// see ProgramDescriptionPayload.ts in src/generated/), while `queriesFile`/
// `routesFile` skip it outright. The sourceless shapes: the pure
// `object.value`s (SyllabusSection / InstructorProfile — a value can never
// declare a source, loader-enforced) and the SOURCELESS `object.projection`
// payload (ProgramDescriptionPayload, #210 — assembly origins live on
// projections; a template payloadRef may target a sourceless projection).
// `formFile` is the one generator that does NOT yet make that distinction —
// it assumes every passing entity is form-submittable — so it alone needs the
// config-level `filter` (the option exists for exactly this): only a PERSISTED
// object is form-submitted in this domain.
const isPersisted = (e: MetaObject): boolean =>
  e.children().some((c) => c.type === TYPE_SOURCE);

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
    routesFile(),
    screensModelFile(),
    formFile({ filter: isPersisted, screens: "../screens" }),
    tanstackGrid({ screens: "../screens" }),
    recordFile({ filter: (e) => e.name === "Purchase", screens: "../screens" }),
    promptRender(),
    outputParser(),
    extractor(),
    outputPrompt(),
    renderHelper(),
    barrel(),
  ],
});
