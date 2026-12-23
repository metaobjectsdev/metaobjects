- **A file format for sending an application's metadata to a server, and `providerFromManifest` to
  read it (TypeScript, ADR-0071).** A metadata snapshot holds the model, the definitions of every
  type the sender's build knows, and named blocks of facts about the build and its environment.
  `providerFromManifest(manifest)` in `@metaobjectsdev/metadata` turns a registry manifest back into
  a provider, so the normal loader reads a model that uses a company's own types without that
  company's provider code. No command writes the file yet. The format, its JSON schema and a sample
  are in `docs/features/metadata-snapshot-format.md`. No metadata or generated code changes.
