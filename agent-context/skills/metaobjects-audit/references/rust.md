# Rust port — audit reference

The Rust port runs through `cargo meta` (`gen`, `verify`, `eject`, `gen --list`). The port's
own generator list (`cargo meta gen --list`) is the catalog: read it before scoring a
hand-written shape as drift. Schema migration is the project's own tool or the Node
`meta migrate` reference helper.

## Calibration gaps (do NOT flag these)

<!-- shared:start port-gaps-rust — generated from agent-context/shared/capabilities.yaml; edit that, not this block -->
What Rust does not generate or run, derived from each port's real generator list. None
of it is an adopter defect: do NOT flag its absence.

- **Stored procedures and table functions** (generated in TypeScript, C# and Kotlin). A hand-written call wrapper in a port with no callable generator is expected; the declaration still drives the names artifact and `verify`.
- **Document-store and search-index sources** (no port has it). No generator writes from these sources yet; a hand-written adapter is expected.
- **Function-call derived fields** (read in TypeScript, C# and Python). The subtype is registered only in the ports that implement it; a model using it does not load elsewhere, so a hand-written column there is expected.
- **Web form widgets** (read in TypeScript). Audit the other widgets only where the web client consumes them.
- **Data grids from a layout** (generated in TypeScript). The declaration is valid metadata everywhere; nothing generates a server-rendered grid from it, so a hand-built grid outside the web client is expected.
- **Jinja template bodies** (available in TypeScript and Python). The other ports render Mustache and refuse a Jinja-only body with `ERR_TEMPLATE_ENGINE_UNSUPPORTED`.
- **Typed LLM call trace helpers** (generated in TypeScript, Java and Python). A hand-written function that records each LLM call to the project's trace entity is expected in a port without the generator; it is not an adopter defect.
- **A typed client of an API's declared operations** (generated in TypeScript). Only TypeScript generates it today; the other ports' clients are planned. A hand-written client in another port is expected, and is not an adopter defect.
- **Eventing and batch APIs** (no port has it). They load and verify; nothing is generated from them yet.
- **Deploy settings checked against the model (`meta verify` settings rules)** (available in TypeScript). Only TypeScript reads `.metaobjects/settings.json` (ADR-0070), so these rules run in the Node `meta verify`, for an estate whatever language its apps are written in.
- **The names an app reads, derived from the model (`names.json`, `addresses.md`)** (available in TypeScript). The delivery pack derives the names in TypeScript (ADR-0069); an emitter in another language reads the generated `names.json`, and an app in any language reads the variables it lists.
- **Each relational database's roles and grants as a PostgreSQL script that can run again** (available in TypeScript). The delivery pack writes the scripts in TypeScript (ADR-0069); the provisioning step runs them with psql, for an estate whatever language its apps are written in.
- **A Docker Compose project per site, with provisioning from the grants (compose pack)** (available in TypeScript). The compose pack is a TypeScript pack (ADR-0069) reading `.metaobjects/settings.json`, which only the Node `meta` reads (ADR-0070): it writes the Compose files for a project in any language.
- **A throwaway Docker Compose test stack per ephemeral test environment (compose pack `compose.test.yaml`)** (available in TypeScript). The compose pack is a TypeScript pack (ADR-0069) reading `.metaobjects/settings.json`, which only the Node `meta` reads (ADR-0070): tests in any language can start the file it writes.
- **A systemd service or timer per app on a Linux host, with a deploy script that checks health and rolls back (systemd pack)** (available in TypeScript). The systemd pack is a TypeScript pack (ADR-0069) reading `.metaobjects/settings.json`, which only the Node `meta` reads (ADR-0070): it writes the units and scripts for an app in any language.
- **A Railway project as Infrastructure as Code, with its databases, variables, deploy and check scripts, from the same model as Compose and systemd (railway pack)** (available in TypeScript). The railway pack is a TypeScript pack (ADR-0069) reading `.metaobjects/settings.json`, which only the Node `meta` reads (ADR-0070): it writes the files for an app in any language.
- **Cloudflare Workers and Pages projects, with a Worker's D1, KV, R2 and queue bindings from the grants, and its deploy, secret sync and check scripts, from the same model as Railway, Compose and systemd (cloudflare pack)** (available in TypeScript). The cloudflare pack is a TypeScript pack (ADR-0069) reading `.metaobjects/settings.json`, which only the Node `meta` reads (ADR-0070): it writes the files for an app in any language.
- **Secret-store files written from the settings (config pack `keys.manifest.json`, `.keys-axi.toml`)** (available in TypeScript). Only TypeScript reads `.metaobjects/settings.json` (ADR-0070), and the config pack is a TypeScript pack (ADR-0069): the files are written by the Node `meta gen` for a project in any language.
- **CSV, JSON and XML report export** (generated in TypeScript, C#, Java, Kotlin and Python). A port without the generator serves no report route either; a hand-written export there is expected.
- **Cube data model export** (generated in TypeScript). A project on another port can still run the Node `meta` CLI's generator over the same model.
- **The requirement gate in `verify`** (available in TypeScript, C#, Java, Kotlin and Python). Rust's `verify` gives only the empty-ledger advisory. A Rust project's ledger is still checked when the Node `meta verify` reads the same model.
- **One generated test per requirement claim** (generated in TypeScript, C#, Java, Kotlin and Python). A port without the generator has its claims' witnesses written by hand.
- **The requirement authoring lint** (available in TypeScript). Its findings are advisories that never fail a build; another port simply does not print them.
- **Systems, apps, resources, roles and grants** (no port has it). The vocabulary loads and verifies; the core generates no code from it.
- **Data residency rules and the address list** (available in TypeScript). The rule ships in the delivery pack, which runs in TypeScript's `meta verify` only (ADR-0069); in another port, a residency check written by hand is expected.
- **Generated-code API reference** (generated in TypeScript, C#, Java, Kotlin and Python). Read the generated code itself; the model explorer (`docs-site`) and `agent-docs` pages still describe the model.
- **Web forms, grids and data hooks** (generated in TypeScript). The web client generators run from the Node `meta` CLI for a project on any backend.
- **Record-admin screens through a UI component map** (generated in TypeScript). It belongs to the web client, which the Node `meta` CLI generates for a project on any backend; flag hand-built admin screens only where that client is in use.
- **Screens places, menus, routes and model-typed navigation** (generated in TypeScript). It belongs to the web client, which the Node `meta` CLI generates for a project on any backend; flag hand-built menus and routes only where that client is in use.
- **Audit history of the generated services' writes** (generated in TypeScript). Only TypeScript generates the rows. On another port the library's table is available and the application writes to it; check that it does so in the transaction of the change.
- **Generated authorization policy over the iam library's roles** (generated in TypeScript). Only TypeScript generates it. On another port the application's own policy behind the generated guard is expected; a hand-kept permission list is still worth checking against the generated code.
- **Physical-name constants** (generated in TypeScript, C#, Java, Kotlin and Python). Without the generator a physical-name literal has no constant to point at; score it, but route the fix to the port's typed ORM handle.
- **Generated constants for every metadata-derived value** (generated in TypeScript, C#, Java, Kotlin and Python). Without the `names` generator a physical-name literal has no constant to point at; score it, but route the fix to the port's typed ORM handle or to a project-owned generator.
- **Contracts and parsers with no run-time dependency** (generated in TypeScript). Not generated in that port yet; its generated types and validators are the contract, and some ports' validators need a validation library at run time. A hand-written parser in a package that may not ship one is expected there.
- **OpenAPI 3.1 and JSON Schema contract documents** (generated in TypeScript). A project on any port runs them through the Node `meta` CLI.
- **A metadata-driven runtime data-access tier (ObjectManager)** (available in TypeScript, Java, Kotlin and Python). C#'s runtime is EF Core over the generated `AppDbContext`; hand services over it are expected. Rust reads and writes through its generated store crates.
- **Hand-edit-preserving regeneration by three-way merge** (available in TypeScript). Every port decides whether `gen` may overwrite a file by the committed hash manifest; only TypeScript also merges a hand edit into the regenerated file. Elsewhere edit through an owned generator.
- **Schema migrations and live-database drift (`meta migrate`, `verify --db`)** (available in TypeScript). The Node `meta` CLI is the reference migration helper for every port (Postgres, SQLite, D1); no other port has a migrate command, and the project's own migration tool is equally first-class. `meta migrate` is correct in a non-TypeScript estate.
- **MySQL as a codegen dialect** (available in TypeScript). `meta migrate` does not own a MySQL schema in any port; the project keeps the DDL.
- **MySQL in the runtime data-access tier** (available in TypeScript, Java, Kotlin and Python). C# has no ObjectManager: its generated EF Core code reaches MySQL through the project's EF provider. Rust's store crates run on Postgres and SQLite only, so a hand-written MySQL data-access layer there is expected.
- **Cloudflare D1 as a migration target** (available in TypeScript). Codegen's `dialect` is `sqlite` for D1 (`d1` is refused there); `migrate.dialect: "d1"` targets it. Do NOT recommend porting D1 support to other languages.
<!-- shared:end port-gaps-rust -->
