### Rust: generate with `cargo meta gen`

1. **Config.** `metaobjects.config.json` at the project root is the generator list, by name.
   `cargo meta init` writes it with every shipped generator but the opt-in ones; edit the list to
   drop what you will not use:

   ```json
   { "generators": ["entity", "rules-names", "contract-types", "repository", "service", "client", "commands",
                   "render-helper", "output-parser", "output-prompt"] }
   ```

   `entity` writes the model crate. The server side builds on it: `repository` a store crate per
   package over sqlx (Postgres and SQLite), `rules-names` and `contract-types` the rules and
   operation contract crates, and `service` the service crate that runs each operation in one
   transaction with the declared rules (it needs the other three). `service-routes`, an axum
   router over the service, is opt-in (`cargo meta init --transport` lists it). `client` writes a
   typed client for the REST API and `commands` command-line commands over it. `render-helper`,
   `output-parser` and `output-prompt` are the prompt tier: render, reply parser and output-format
   fragment.
   `cargo meta gen --list` is the catalog, and names what each generator needs.
2. **Generate.** `cargo meta gen`. `cargo meta eject <name>` copies a generator into the repo
   to change what it emits.
