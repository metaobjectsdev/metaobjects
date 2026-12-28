import { defineConfig } from "@metaobjectsdev/cli";
import { entityFile, namesFile } from "@metaobjectsdev/codegen-ts/generators";
import { screensRoutes } from "@metaobjectsdev/codegen-ts-tanstack";

// Contract types, physical name constants, and the model-derived menu and routes
// (`screens.places.ts` + `screens.routes.tsx`). `runtime: false` keeps the entity
// modules contract-only (no Drizzle tables); `derivedScreens: "custom"` lets the
// generated router delegate derived list/record/form places to `<MetaList>`,
// `<MetaRecord>` and `<MetaForm>` so live metadata reloads still update columns and fields at runtime.
export default defineConfig({
  outDir: "src/generated",
  outputLayout: "flat",
  extStyle: "none",
  dialect: "sqlite",
  targets: {
    default: { outDir: "src/generated", outputLayout: "flat", runtime: false },
  },
  generators: [entityFile(), namesFile(), screensRoutes({ derivedScreens: "custom" })],
});
