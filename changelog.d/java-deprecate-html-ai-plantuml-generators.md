- **Java: `html-docs`, `ai-docs` and `plantuml` are deprecated and will be removed in Maven 8.5.0 (ADR-0034 Amendment 13).**
  `MetaDataHtmlDocumentationGenerator`, `MetaDataAIDocumentationGenerator` and `PlantUMLGenerator`
  are now marked `@Deprecated(since = "8.4.2", forRemoval = true)` and emit one warning line per
  generator per run in `mvn metaobjects:generate`, `mvn metaobjects:verify` and the standalone
  Java CLI (`metaobjects-codegen-spring` `cli` jar) while keeping their generated files unchanged.
  Builds that do not configure them print nothing new, and an ejected copy belongs to its project
  and does not warn.

  Upgrading: replace `html-docs` (`MetaDataHtmlDocumentationGenerator`) and `ai-docs`
  (`MetaDataAIDocumentationGenerator`) with `metamodel-docs`
  (`com.metaobjects.generator.MetamodelDocsGenerator`). Replace `plantuml` (`PlantUMLGenerator`)
  with `docs-site` (`com.metaobjects.generator.DocsSiteGenerator`) for model diagrams — note that
  `docs-site` builds an interactive HTML model explorer and does not write a plain `.puml` file.
  If you need to keep the old output past Maven 8.5.0, eject the generator first with
  `mvn metaobjects:eject -Dnames=html-docs|ai-docs|plantuml`.
