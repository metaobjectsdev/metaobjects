- **`meta metadata-snapshot --environment <name>` records which environment a snapshot is about (Node
  `meta`, ADR-0071).** It takes the short or the full name of an `environment.stage` the project
  declares and writes its full name, purpose, lifespan and owner. A name that matches none is an
  error that lists the declared ones. A project that declares none may pass any name, and the file
  then says the purpose is not declared. With or without the option, the file lists every
  environment the project declares, in a new `environments` block. See
  `docs/features/metadata-snapshot-format.md`.
