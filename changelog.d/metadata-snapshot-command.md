- **`meta metadata-snapshot` writes a project's metadata snapshot to one file (Node `meta`,
  ADR-0071).** The file holds the model, the definition of every type the build knows, your own
  providers' types included, and facts about the build. The application and organization names come
  from the system the project declares, or from `--application` and `--organization`, which win. It
  adds `.metaobjects/deps.lock.json` when there is one, and a saved `meta verify --format json`
  result given with `--checks`. It refuses a model with errors, writes no value from an
  environment's settings, and sends nothing. See `docs/features/metadata-snapshot-format.md`.
