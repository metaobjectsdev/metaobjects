import { defineConfig } from "@metaobjectsdev/cli";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import { webScreens } from "@metaobjectsdev/codegen-ts-tanstack";

export default defineConfig({
  outDir: "src/generated",
  outputLayout: "flat",
  extStyle: "none",
  dialect: "postgres",
  dbImport: "../db",
  generators: [
    entityFile(),
    // Every screen, for these views. `forms: false`: this application only reads and acts.
    ...webScreens({ views: ["Course", "Lesson", "Teacher", "Tag"], screens: "../screens", forms: false }),
  ],
});
