- **Java: the `entity` generator writes through the Java code writer, and the `mustache`
  generator is removed** (ADR-0063). `JavaObjectCodeGenerator`'s four writers
  (`BaseObjectCodeWriter`, `JavaCodeWriter`, `PojoAwareCodeWriter`, `ValueObjectCodeWriter`) now
  write lines and blocks on `JavaWriter` instead of printing through an indentor. The output
  changes in layout only: no trailing whitespace, no blank line straight after a class opens or
  before it closes, and a one-sentence Javadoc fits on one line. Checked against a capture of
  the interface, `pojoAware` and `valueObject` flavors over the fitness corpus: identical with
  whitespace ignored, apart from that one Javadoc. The layout ratchet gains an `indented-print`
  rule (`println(true, ...)`), the call that typed indentation without a literal and let this
  family go unseen. Generated-output change — regenerate to pick it up; three-way merge
  preserves hand edits.

  The deprecated `mustache` generator (`MustacheTemplateGenerator`) and its module
  `metaobjects-codegen-mustache` are removed; `template` (`TemplateScopeGenerator`, in
  `codegen-base`) replaces them. A pom that still names `MustacheTemplateGenerator` fails the build
  with a message naming `template`, instead of a `ClassNotFoundException`.

  Upgrading: replace a `MustacheTemplateGenerator` `<generator>` with
  `com.metaobjects.generator.template.TemplateScopeGenerator` and its args `templatesDir`,
  `template`, `scope` and `outputPattern` (docs/features/codegen-concepts.md), and drop any
  `metaobjects-codegen-mustache` dependency. An owned copy of the `entity` writers (from
  `mvn metaobjects:eject -Dnames=entity`) keeps working as it is; to take the new layout,
  re-eject, or write through `out()` (a `CodeWriter`; `java()` in `JavaCodeWriter`) instead of
  `println`/`inc`/`dec`, which the entity writers no longer have.

  The deprecated shims in the documentation generators are removed too: the attribute-name
  constants and `register*Attributes` methods on `MetaDataAIDocumentationGenerator` and
  `MetaDataFileJsonSchemaGenerator` (use the same names on `CodeGenMetaDataProvider`),
  `MetaDataFileSchemaWriter.addConstraintFile` (a no-op since registry-based discovery), and the
  old `SingleHtmlDirectGeneratorBase.writeHtml(MetaDataHtmlDocumentationWriter)` hook (override
  `writeHtml(HtmlDirectWriter)`).

  So are the 1.0.x forwarding shims in `codegen-spring`. The static field and annotation helpers
  on `SpringDtoGenerator` (`settableFields`, `scalarFields`, `dtoComponentFields`,
  `valueObjectJsonbFields`, `valueObjectMapFields`, `isValueObjectJsonbField`, `componentType`,
  `isRequired`, `originGuaranteedNonNull`, `validationAnnotations`, `sizeAnnotation`, `attrBool`,
  `attrInt`, `hasValidator`, `escapeJavaString`) and on `SpringRepositoryGenerator`
  (`m2mFinderName`, `m2mFinderNameForSubtype`, `targetSubtypeParam`) are gone: call the same name
  on `SpringGeneratorSupport`, and `SpringGeneratorSupport.repositoryAppliesTo` for
  `SpringRepositoryGenerator.appliesTo`. The `AutoSetSupport` selectors `stampFields`,
  `onUpdateFields`, `hasAutoSetFields` and `hasOnUpdateFields` move the same way, to
  `SpringGeneratorSupport`.
