# Calibration — port gaps and non-defects (do NOT flag these as adopter fault)

## Contents
- Port gaps
- Never in any port
- Non-defects: version-number skew, stale upstream prose, include-only templates, owned
  generator copies with lines of their own, enum-member literals at a checked position

## Port gaps

Each row's ports are derived from each port's real generator list, or from the conformance tests
that prove the behaviour. A capability a port lacks is never the adopter's fault there; its
absence is what the last column says to do. A capability absent from this table ships in every
port, with one exception: a few TypeScript-only alternatives (`queries`, `barrel`,
`prisma-schema`, `routes-hono`) sit inside capabilities the other ports also have. So check that
the port's `gen --list` shows the generator, then flag a hand-written copy of it (hand-rolled
filter parsing beside generated routes, a hand parser for a responding `template.prompt`).

<!-- shared:start port-gaps — generated from agent-context/shared/capabilities.yaml; edit that, not this block -->
| Capability | In | Not in | When it is missing |
|---|---|---|---|
| Stored procedures and table functions | TypeScript, C#, Kotlin | Java, Python, Rust | A hand-written call wrapper in a port with no callable generator is expected; the declaration still drives the names artifact and `verify`. |
| Document-store and search-index sources | none | TypeScript, C#, Java, Kotlin, Python, Rust | No generator writes from these sources yet; a hand-written adapter is expected. |
| One-to-many and many-to-one relationships | TypeScript, C#, Java, Kotlin, Python | Rust | Declare the relationship all the same: projections and the generated foreign keys read it. The hand-written read of the related records is expected. |
| Web form widgets | TypeScript | C#, Java, Kotlin, Python, Rust | Audit the other widgets only where the web client consumes them. |
| Data grids from a layout | TypeScript | C#, Java, Kotlin, Python, Rust | The declaration is valid metadata everywhere; nothing generates a server-rendered grid from it, so a hand-built grid outside the web client is expected. |
| Jinja template bodies | TypeScript, Python | C#, Java, Kotlin, Rust | The other ports render Mustache and refuse a Jinja-only body with `ERR_TEMPLATE_ENGINE_UNSUPPORTED`. |
| Typed LLM call trace helpers | TypeScript, Java, Python | C#, Kotlin, Rust | A hand-written function that records each LLM call to the project's trace entity is expected in a port without the generator; it is not an adopter defect. |
| Business rules enforced in a generated service layer | TypeScript, Rust | C#, Java, Kotlin, Python | The vocabulary still loads and `verify` still checks it; a hand-written service is expected in a port with no service generator, and is not an adopter defect. Do NOT audit for the generated shape there. |
| A typed client of an API's declared operations | TypeScript | C#, Java, Kotlin, Python, Rust | Only TypeScript generates it today; the other ports' clients are planned. A hand-written client in another port is expected, and is not an adopter defect. |
| Persistence-free contract types | TypeScript, C#, Rust | Java, Kotlin, Python | A port without this generator has no contract types to point at: hand-written operation input and output types there are expected. The declarations still drive `verify`. |
| Eventing and batch APIs | none | TypeScript, C#, Java, Kotlin, Python, Rust | They load and verify; nothing is generated from them yet. |
| Deploy settings checked against the model (`meta verify` settings rules) | TypeScript | C#, Java, Kotlin, Python, Rust | Only TypeScript reads `.metaobjects/settings.json` (ADR-0070), so these rules run in the Node `meta verify`, for an estate whatever language its apps are written in. |
| The names an app reads, derived from the model (`names.json`, `addresses.md`) | TypeScript | C#, Java, Kotlin, Python, Rust | The delivery pack derives the names in TypeScript (ADR-0069); an emitter in another language reads the generated `names.json`, and an app in any language reads the variables it lists. |
| Each relational database's roles and grants as a PostgreSQL script that can run again | TypeScript | C#, Java, Kotlin, Python, Rust | The delivery pack writes the scripts in TypeScript (ADR-0069); the provisioning step runs them with psql, for an estate whatever language its apps are written in. |
| A Docker Compose project per site, with provisioning from the grants (compose pack) | TypeScript | C#, Java, Kotlin, Python, Rust | The compose pack is a TypeScript pack (ADR-0069) reading `.metaobjects/settings.json`, which only the Node `meta` reads (ADR-0070): it writes the Compose files for a project in any language. |
| A throwaway Docker Compose test stack per ephemeral test environment (compose pack `compose.test.yaml`) | TypeScript | C#, Java, Kotlin, Python, Rust | The compose pack is a TypeScript pack (ADR-0069) reading `.metaobjects/settings.json`, which only the Node `meta` reads (ADR-0070): tests in any language can start the file it writes. |
| A systemd service or timer per app on a Linux host, with a deploy script that checks health and rolls back (systemd pack) | TypeScript | C#, Java, Kotlin, Python, Rust | The systemd pack is a TypeScript pack (ADR-0069) reading `.metaobjects/settings.json`, which only the Node `meta` reads (ADR-0070): it writes the units and scripts for an app in any language. |
| A Railway project as Infrastructure as Code, with its databases, variables, deploy and check scripts, from the same model as Compose and systemd (railway pack) | TypeScript | C#, Java, Kotlin, Python, Rust | The railway pack is a TypeScript pack (ADR-0069) reading `.metaobjects/settings.json`, which only the Node `meta` reads (ADR-0070): it writes the files for an app in any language. |
| Cloudflare Workers and Pages projects, with a Worker's D1, KV, R2 and queue bindings from the grants, and its deploy, secret sync and check scripts, from the same model as Railway, Compose and systemd (cloudflare pack) | TypeScript | C#, Java, Kotlin, Python, Rust | The cloudflare pack is a TypeScript pack (ADR-0069) reading `.metaobjects/settings.json`, which only the Node `meta` reads (ADR-0070): it writes the files for an app in any language. |
| Secret-store files written from the settings (config pack `keys.manifest.json`, `.keys-axi.toml`) | TypeScript | C#, Java, Kotlin, Python, Rust | Only TypeScript reads `.metaobjects/settings.json` (ADR-0070), and the config pack is a TypeScript pack (ADR-0069): the files are written by the Node `meta gen` for a project in any language. |
| Terraform for AWS (one stack per environment, target and system - Aurora, S3 and SQS), from the same model as Railway, Compose and systemd (terraform-aws pack, preview) | TypeScript | C#, Java, Kotlin, Python, Rust | The terraform-aws pack is a TypeScript pack (ADR-0069) that the Node `meta gen` runs for an app in any language. It writes no compute for the apps themselves, and is a preview: no test applies its files to a real AWS account. |
| Readers and writers for record files - JSON, JSONL, key=value and Markdown lists (files pack `recordCodecFile()`, preview) | TypeScript | C#, Java, Kotlin, Python, Rust | The files pack is a TypeScript pack (ADR-0069) and writes TypeScript: in another language, read and write these files by hand. |
| CSV, JSON and XML report export | TypeScript, C#, Java, Kotlin, Python | Rust | Rust has no `report-export`: its report list route answers `?format=csv`, and a hand-written XML export there is expected. |
| Cube data model export | TypeScript | C#, Java, Kotlin, Python, Rust | A project on another port can still run the Node `meta` CLI's generator over the same model. |
| The requirement authoring lint | TypeScript | C#, Java, Kotlin, Python, Rust | Its findings are advisories that never fail a build; another port simply does not print them. |
| Systems, apps, resources, roles and grants | none | TypeScript, C#, Java, Kotlin, Python, Rust | The vocabulary loads and verifies; the core generates no code from it. |
| Data residency rules and the address list | TypeScript | C#, Java, Kotlin, Python, Rust | The rule ships in the delivery pack, which runs in TypeScript's `meta verify` only (ADR-0069); in another port, a residency check written by hand is expected. |
| Generated-code API reference | TypeScript, C#, Java, Kotlin, Python | Rust | Read the generated code itself; the model explorer (`docs-site`) and `agent-docs` pages still describe the model. |
| Web forms, grids and data hooks | TypeScript | C#, Java, Kotlin, Python, Rust | The web client generators run from the Node `meta` CLI for a project on any backend. |
| Screens places, menus, routes and model-typed navigation | TypeScript | C#, Java, Kotlin, Python, Rust | It belongs to the web client, which the Node `meta` CLI generates for a project on any backend; flag hand-built menus and routes only where that client is in use. |
| Whole list and record pages with a drawer, tabs and addresses | TypeScript | C#, Java, Kotlin, Python, Rust | The pages are React and belong to the web client, which the Node `meta` CLI generates for a project on any backend; flag hand-written pages only where that client is in use. |
| Audit history of the generated services' writes | TypeScript | C#, Java, Kotlin, Python, Rust | Only TypeScript generates the rows. On another port the library's table is available and the application writes to it; check that it does so in the transaction of the change. |
| Generated authorization policy over the iam library's roles | TypeScript | C#, Java, Kotlin, Python, Rust | Only TypeScript generates it. On another port the application's own policy behind the generated guard is expected; a hand-kept permission list is still worth checking against the generated code. |
| ORM tables and data-access wiring | TypeScript, C#, Java, Kotlin, Rust | Python | Python generates no ORM layer: the `routes` generator emits an `APIRouter` and a repository `Protocol`, and the consumer writes the repository implementation and mounts the router. Those are intentional seams, not defects. |
| Contracts and parsers with no run-time dependency | TypeScript | C#, Java, Kotlin, Python, Rust | Not generated in that port yet; its generated types and validators are the contract, and some ports' validators need a validation library at run time. A hand-written parser in a package that may not ship one is expected there. |
| OpenAPI 3.1 and JSON Schema contract documents | TypeScript | C#, Java, Kotlin, Python, Rust | A project on any port runs them through the Node `meta` CLI. |
| A metadata-driven runtime data-access tier (ObjectManager) | TypeScript, Java, Kotlin, Python | C#, Rust | C#'s runtime is EF Core over the generated `AppDbContext`; hand services over it are expected. Rust reads and writes through its generated store crates. |
| Hand-edit-preserving regeneration by three-way merge | TypeScript | C#, Java, Kotlin, Python, Rust | Every port decides whether `gen` may overwrite a file by the committed hash manifest; only TypeScript also merges a hand edit into the regenerated file. Elsewhere edit through an owned generator. |
| Schema migrations and live-database drift (`meta migrate`, `verify --db`) | TypeScript | C#, Java, Kotlin, Python, Rust | The Node `meta` CLI is the reference migration helper for every port (Postgres, SQLite, D1); no other port has a migrate command, and the project's own migration tool is equally first-class. `meta migrate` is correct in a non-TypeScript estate. |
| MySQL as a codegen dialect | TypeScript, C#, Kotlin | Java, Python, Rust | `meta migrate` does not own a MySQL schema in any port; the project keeps the DDL. |
| MySQL in the runtime data-access tier | TypeScript, Java, Kotlin, Python | C#, Rust | C# has no ObjectManager: its generated EF Core code reaches MySQL through the project's EF provider. Rust's store crates run on Postgres and SQLite only, so a hand-written MySQL data-access layer there is expected. |
| Cloudflare D1 as a migration target | TypeScript | C#, Java, Kotlin, Python, Rust | Codegen's `dialect` is `sqlite` for D1 (`d1` is refused there); `migrate.dialect: "d1"` targets it. Do NOT recommend porting D1 support to other languages. |
| A second check of the stored row before a guarded write (`rowCheck`) | TypeScript | C#, Java, Kotlin, Python, Rust | Only TypeScript generates it. Every other port refuses the setting, so the check belongs in the application's own policy there. |
| Tenant scoping of generated reads and writes (the `tenancy` block) | TypeScript | C#, Java, Kotlin, Python, Rust | Only TypeScript generates it. Every other port refuses a model with a `tenancy` block, so hand-written tenant filters are expected there. |
| Database CHECK constraints from the model's validators | TypeScript, C# | Java, Kotlin, Python, Rust | `meta migrate` writes the constraints for a database any port uses; a port that declares no constraint in its own generated model is not a finding. |
| The column length of an enum stored as text (`enums.maxLength`) | TypeScript, C#, Java, Kotlin | Python, Rust | Python and Rust put no column length in generated code, so the length lives in the project's own migrations. |
| A project template that reads the documentation view, with pages and assets | TypeScript | C#, Java, Kotlin, Python, Rust | Run the template with the Node `meta` CLI, which reads the same model. |
| Reading a published model from a package manager (`verify --deps`) | TypeScript | C#, Java, Kotlin, Python, Rust | Run `npx meta deps sync` and `npx meta deps check`. The port's own check compares a dependency it can reach by `path`, and reads the committed snapshot of any other. |
| One layout for every model file (`fmt`) | TypeScript, C#, Java, Kotlin, Python | Rust | Run `npx meta fmt`: a model file reads the same in every language. |
| Rewriting a model that an older release accepted (`meta upgrade`) | TypeScript | C#, Java, Kotlin, Python, Rust | Run `npx meta upgrade`: a model file reads the same in every language. |
| Advice in `verify` about names and deprecations in the model | TypeScript, C# | Java, Kotlin, Python, Rust | Run `npx meta verify`: the advice is about the model, not about one language's code. |
| Advice in `verify` about a hidden field the API still accepts | TypeScript | C#, Java, Kotlin, Python, Rust | Run `npx meta verify`: the advice is about the model, not about one language's code. |
<!-- shared:end port-gaps -->

## Never in any port

- `index.fulltext` / `index.vector` / `index.spatial` are reserved names, not registered;
  MCP exposure of declared prompts and tools is planned and not in the registry. Never claim one
  of these chartered names for a project-local type.
- `field.byte`, `field.short` and `field.class` were removed as non-functional stubs. Never
  audit for them or recommend them.

## Non-defects

- **Cross-port version-NUMBER skew is by design** — the Maven line is always the npm major plus 7
  (npm, PyPI and NuGet at `1.x` beside Maven at `8.x`); never flag the *number lines* differing.
  But that is exactly why you can't eyeball cross-language drift: compare **`metamodelVersion`**
  (Phase 0 cross-language consistency item), not the package numbers. A `metamodelVersion`
  MISMATCH across ports *is* a finding; so is a port lagging its ecosystem's latest release. A
  MATCH does not prove parity: added vocabulary does not move `metamodelVersion`, so ports on one
  metamodel version can still disagree on which attributes they know. Also flag *intra-port* drift
  (mixed versions within one port, or a runtime package in `devDependencies`).
- **Stale upstream prose** — older advice to "hand-write the Spring controller" (Java/Kotlin) is out of date; trust the port's `gen --list`, not stale prose.
- **Include-only templates are not duplicates.** A prompt template whose body is only `{{> partial }}` includes is already the shared-partial fix the template-duplication check recommends. Identical stubs are the shape to want, never a byte-identical cluster to report (`references/prompt-anti-patterns.md`, template-text duplication).
- **An owned generator copy with lines of its own is not thereby customized.** The listing prints `DIFFERS` for a deliberate customization and for a copy stale by version, and counts lines the reference later removed as "of your own". Check the copy's history before calling either (Phase 0, owned-generators check).
- **An enum-member literal at a position the type checker verifies is not drift.** A value narrowed by the generated union or enum type breaks the build when the member is renamed. Signature 13 scores only a literal in a position nothing checks: a string-typed parameter, raw SQL, a JSON payload, an event name (`references/drift-signatures.md`).
