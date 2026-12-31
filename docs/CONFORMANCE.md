# Conformance coverage

The MetaObjects standard ships **64 shared conformance corpora** under
[`fixtures/`](../fixtures/). Every port runs every corpus that is *applicable to
it* and asserts the same expected behaviour against the same fixtures. **This page
is the inverse index**: fixture → feature doc + per-port pass status, and it is the
single place per-corpus counts are maintained (the port READMEs deliberately point
here instead of restating them).

Not every corpus is a six-port corpus, and that asymmetry is deliberate rather
than a gap — the reference migration helper is TypeScript's ([ADR-0015](../spec/decisions/ADR-0015-single-shared-migrate-engine.md)),
Kotlin runs on the JVM and inherits the Java loader/render/extract engines instead
of re-implementing them, and a few corpora gate tooling that only one port ships.
The dark cells below say which is which.

If you are coming from a feature doc's `## Verified by` section, you are in the
right place. If you are wondering whether a particular fixture has a
human-readable explanation somewhere, look it up in the
"Fixture-to-doc mapping" table below.

## Per-corpus totals

Counts are fixture directories (or scenario files, where a corpus is file-shaped);
regenerate with `ls -d fixtures/<corpus>/*/ | wc -l` for directory-shaped corpora,
`find fixtures/<corpus> -name "*.yaml" | wc -l` for file-shaped ones.

| Corpus | Fixtures | TS | Java | Kotlin | C# | Python | Rust |
|---|---|---|---|---|---|---|---|
| [`fixtures/conformance/`](../fixtures/conformance/) (metamodel) | 724 | ✓ | ✓ | inherits via `metadata-ktx` | ✓ | ✓ | ✓ (724 / 724, empty ledger) |
| [`fixtures/yaml-conformance/`](../fixtures/yaml-conformance/) | 26 | 26 / 26 | 26 / 26 | inherits via Java | 25 / 26 (1 ledgered: `error-yaml-coerced-hex-in-string` — YamlDotNet doesn't coerce `0xFF`) | 26 / 26 | 26 / 26 |
| [`fixtures/verify-conformance/`](../fixtures/verify-conformance/) | 45 | ✓ | ✓ | inherits via Java | ✓ | ✓ | ✓ |
| [`fixtures/verify-strict-conformance/`](../fixtures/verify-strict-conformance/) | 1 | ✓ | — | — | — | ✓ | — |
| [`fixtures/render-conformance/`](../fixtures/render-conformance/) | 26 | ✓ | ✓ | inherits via Java | ✓ | ✓ | ✓ |
| [`fixtures/jinja-render-conformance/`](../fixtures/jinja-render-conformance/) (ADR-0061 — Jinja bodies render the same in jinja2 and nunjucks) | 16 | ✓ (nunjucks) | refuses Jinja (`ERR_TEMPLATE_ENGINE_UNSUPPORTED`) | refuses, via Java | refuses Jinja (`ERR_TEMPLATE_ENGINE_UNSUPPORTED`) | ✓ (jinja2) | refuses Jinja (`ERR_TEMPLATE_ENGINE_UNSUPPORTED`) |
| [`fixtures/jinja-verify-conformance/`](../fixtures/jinja-verify-conformance/) (ADR-0061 — the payload check over a Jinja body) | 31 | ✓ | refuses Jinja | refuses, via Java | refuses Jinja | ✓ | refuses Jinja |
| [`fixtures/extract-conformance/`](../fixtures/extract-conformance/) | 58 | ✓ | ✓ | inherits the shared JVM engine | ✓ | ✓ | ✓ |
| [`fixtures/output-prompt-conformance/`](../fixtures/output-prompt-conformance/) | 17 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| [`fixtures/persistence-conformance/`](../fixtures/persistence-conformance/) | 76 (62 query + 14 migration) | all 76; the 24 `report-*` and the `-15` decimal scenarios also on SQLite, MySQL and D1, `decimal-exact`, `guarded-update` and `update-many` also on MySQL (a scenario's `engines:` key is exact) | 61 query (migrations TS-only, ADR-0015; `guarded-update` deferred to L-JV-2); the `report-*` and `engines:` scenarios also on SQLite and MySQL | 60 query (via Exposed; `guarded-update` deferred to L-KT-2, `auto-set-stamps` deferred: stamping lives in the web/service layer); the `report-*` and `engines:` scenarios also on SQLite and MySQL | 60 query (`guarded-update` deferred to L-CS-2, `auto-set-stamps` deferred: stamping lives in the web/service layer); the `report-*` and `engines:` scenarios also on SQLite and MySQL | 60 query (pg8000; `guarded-update` deferred to L-PY-2, `tph-delete-many-one-subtype` skipped: no filtered delete); the `report-*` and `engines:` scenarios also on SQLite (`sqlite3`) and MySQL (PyMySQL) | 58 query, `guarded-update` included (`update-many`, `tph-update-many-one-subtype`, `tph-delete-many-one-subtype` and `auto-set-stamps` are on its ledger: no filtered update/delete and `@autoSet` stamping lives in the generated service), through the generated `repository` crates on Postgres (migrations TS-only) |
| [`fixtures/api-contract-conformance/`](../fixtures/api-contract-conformance/) | 307 (35 core + 2 declared-sort + 6 request-key-filters + 15 tph + 13 m2m + 6 jsonb + 2 write-through + 5 extended + 5 groups, generated lane only — all six ports wired + 4 secret-fields + 3 enum-default + 14 projection + 37 report + 11 decimal + 2 duration + 8 api-settings + 31 list-query + 7 text-sort-case + 19 rules + 12 operations + 12 key-types + 12 guarded, generated lane only — all six ports wired + 2 append-only, generated lane only — all six ports wired + 30 tenant and 14 guarded/row-check, generated lane only — TypeScript) | ✓ (Fastify reference + generated lane; service lanes on Fastify and Hono for the entity, `projection/`, `report/`, `write-through/`, `tph/`, `m2m/`, `decimal/`, `secret-fields/` and `guarded/` sub-corpora, plus flat Fastify and flat Hono on `guarded/`, see the [api-contract README](../fixtures/api-contract-conformance/README.md#ts-lanes-illustrative-detail)); `groups/` on the generated lane; `report/`, `decimal/` and `duration/` also on SQLite, MySQL and D1; `list-query/`, `text-sort-case/`, `declared-sort/`, `request-key-filters/` and `guarded/` run in all six ports (TypeScript, C#, Java, Kotlin, Python, Rust), `text-sort-case/` on real PostgreSQL (non-C collation), SQLite (`BINARY` and `NOCASE`), and MySQL 8.4 (`utf8mb4_0900_ai_ci`, in the five ports that support MySQL); `rules/` runs in TypeScript and Rust, and in no other port until that port's 1.3.0 service work; `operations/` runs in TypeScript, Java, Kotlin, C# and Python, and in Rust without two scenarios; `tenant/` and `guarded/row-check/` run in TypeScript (the generated service on Fastify and Hono) and in no other port, which refuses the setting | ✓ (embedded HTTP + JDBC); `list-query/` and `text-sort-case/` over the generated controller on Postgres (and SQLite and MySQL 8.4 for `text-sort-case/`); `declared-sort/` (`listSort=declared`) and `request-key-filters/` over the generated controllers; `operations/` over the generated `service-routes`; `guarded/` over the generated guarded controllers + `service`; `report/`, `decimal/` and `duration/` generated controllers over OMDB on Postgres, SQLite and MySQL | ✓ (embedded HTTP + Exposed); `list-query/` and `text-sort-case/` over the generated controller on Postgres (and SQLite and MySQL 8.4 for `text-sort-case/`); `declared-sort/` (`listSort=declared`) and `request-key-filters/` over the generated controllers; `operations/` over the generated `service-routes`; `guarded/` over the generated guarded controllers + `service`; `report/`, `decimal/` and `duration/` also on SQLite and MySQL | ✓ (Kestrel + Npgsql); `list-query/` and `text-sort-case/` over the generated routes on Postgres (and SQLite and MySQL 8.4 for `text-sort-case/`); `declared-sort/` (`RoutesSort.Declared`) and `request-key-filters/` over the generated routes; `operations/` over the generated `service-routes`; `guarded/` over the generated guarded `routes` + `service`; `report/`, `decimal/` and `duration/` also on SQLite and MySQL | ✓ (FastAPI + pg8000); `list-query/` and `text-sort-case/` over the generated router on Postgres (and SQLite and MySQL 8.4 for `text-sort-case/`); `declared-sort/` (`sort="declared"`) and `request-key-filters/` over the generated routers; `operations/` over the generated `service-routes`, both output layouts; `guarded/` over the generated `service` + `routes`, both output layouts; `report/`, `decimal/` and `duration/` also on SQLite and MySQL | generated lane only (generated `service-routes` over SQLite, plus real Postgres for `text-sort-case`): `core`, `declared-sort`, `request-key-filters`, `write-through`, `extended`, `groups`, `secret-fields`, `list-query`, `text-sort-case`, `key-types`, `guarded`, `operations` (10 of 12) and `rules` with its settings variants, 149 scenarios; the other sub-corpora are on the runner's ledger ([Rust port](ports/rust.md#what-does-not-exist-yet)) |
| [`fixtures/decimal-wire/`](../fixtures/decimal-wire/) | 1 vector file (format, parse, filter operand, 15-digit read) | ✓ (`runtime-ts` and the generated helper) | ✓ (`CanonicalDecimal`) | ✓ (the generated wire file) | ✓ (`DecimalWire`) | ✓ (`decimal_wire`) | ✓ (the generated support crate) |
| [`fixtures/duration-wire/`](../fixtures/duration-wire/) | 1 vector file: the `wire` vectors (parse, precision, refused) every port passes, and the `codecs` groups (Postgres text read and write, stored microseconds) each port passes only for the codecs it has | ✓ (`metadata` / `runtime-ts` and the generated helper) | ✓ | ✓ | ✓ | ✓ | ✓ (the `wire` vectors) |
| [`fixtures/validation-conformance/`](../fixtures/validation-conformance/) | 42 cases + 43 cross-field cases (`cross-field-cases.json`, generated record model only) | ✓ (generated Zod + run-time `runValidators`) | ✓ | ✓ | ✓ | ✓ (generated Pydantic + run-time `run_validators`) | ✓ (the generated `validate()`) |
| [`fixtures/registry-conformance/`](../fixtures/registry-conformance/) | 1 canonical manifest | ✓ (reference emitter) | ✓ | ✓ | ✓ | ✓ | ✓ |
| [`fixtures/object-model-conformance/`](../fixtures/object-model-conformance/) | 1 shared metadata fixture (per-port scenarios) | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| [`fixtures/codegen-conformance/`](../fixtures/codegen-conformance/) | 9 shared inputs; `provided-value-object-rules` carries the values a `@provided` value object must be refused for (`cases.json`); `shared-provided-enum` carries the enum-type decision table and `cross-package-binding` the reference-binding decision table (ADR-0059) every port answers; `xpkg-value-object-refs` (ruling R52) is run by every port but Rust (C# and TypeScript compile the routes, Java and Kotlin compile everything but the Spring controller and assert its type references, Python imports the package and runs ruff) | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| [`fixtures/template-codegen-conformance/`](../fixtures/template-codegen-conformance/) | 3 + the `docs-view/` case (16 files: the docs-view scopes, `{path}`, `subDir`, assets and the link check) | ✓ (both) | ✓ (root case; `docs-view/` planned) | ✓ (root case; `docs-view/` planned) | ✓ (root case; `docs-view/` planned) | ✓ (root case; `docs-view/` planned) | — |
| [`fixtures/template-output-render-conformance/`](../fixtures/template-output-render-conformance/) | 5 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ (generated `render-helper` crates) |
| [`fixtures/generator-registry-conformance/`](../fixtures/generator-registry-conformance/) | 1 canonical manifest | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| [`fixtures/full-name-conformance/`](../fixtures/full-name-conformance/) (the names each port's `names` generator writes for every object: short name, full name, fields, and a table or view only where one exists; and a renamed object breaks code that used the old name) | 1 model, 9 objects + 1 with no file | ✓ (`full-name-conformance.test.ts`) | ✓ (`SpringFullNameConformanceTest`) | ✓ (`KotlinFullNameConformanceTest`) | ✓ (`FullNameConformanceTests`) | ✓ (`test_full_name_conformance.py`) | ✓ (`full_name_conformance.rs`) |
| [`fixtures/rules-names-conformance/`](../fixtures/rules-names-conformance/) (the names each port generates for declared operations, permissions, errors, lifecycles, scheduled jobs and system resources; and a renamed operation breaks code that used the old name) | 1 model, 2 packages | ✓ (`rules-names-conformance.test.ts`) | ✓ (`SpringRulesNamesConformanceTest`) | ✓ (`KotlinRulesNamesConformanceTest`) | ✓ (`RulesNamesConformanceTests`) | ✓ (`test_rules_names_conformance.py`) | ✓ (`rules_names_conformance.rs`) |
| [`fixtures/api-field-names-conformance/`](../fixtures/api-field-names-conformance/) (outside API field names — leading underscore `_links`, field named like its class, reserved words across all six languages, and post-escape collision refusal: load, generate, compile, DB columns, and JSON round-trip keeping original wire names) | 1 model + 6 collision cases | ✓ (`api-field-names-conformance.test.ts`) | ✓ (`SpringApiFieldNamesConformanceTest`) | ✓ (`KotlinApiFieldNamesConformanceTest`) | ✓ (`ApiFieldNamesConformanceTests`) | ✓ (`test_api_field_names_conformance.py`) | ✓ (`api_field_names_conformance.rs`) |
| [`fixtures/json-name-conformance/`](../fixtures/json-name-conformance/) (`@jsonName` on `field.*`, ADR-0079 — foreign JSON keys `content-type` and `@type`, inherited `created_at`, resolved post-escape clashes held together, DB column independence, filter/sort allowlists, and `ERR_JSON_NAME_COLLISION` at load) | 1 model + 1 collision case | ✓ (`json-name-conformance.test.ts`) | ✓ (`SpringJsonNameConformanceTest`) | ✓ (`KotlinJsonNameConformanceTest`) | ✓ (`JsonNameConformanceTests`) | ✓ (`test_json_name_conformance.py`) | ✓ (`json_name_conformance.rs`) |
| [`fixtures/provider-composition-conformance/`](../fixtures/provider-composition-conformance/) | 18 (11 error-shape + 4 compose-load + 3 attr-ownership) | ✓ | ✓ | — (JVM registry via Java) | ✓ | ✓ | ✓ |
| [`fixtures/source-resolution-conformance/`](../fixtures/source-resolution-conformance/) | 30 cases | ✓ (reference implementation) | ✓ | inherits via Java | ✓ | ✓ | ✓ |
| [`fixtures/reference-source-conformance/`](../fixtures/reference-source-conformance/) | 6 cases | ✓ (reference implementation) | ✓ | inherits via Java (plus its own codegen exclusion test) | ✓ | ✓ | ✓ |
| [`fixtures/response-verify-conformance/`](../fixtures/response-verify-conformance/) | 7 cases | ✓ (reference implementation) | ✓ | inherits via Java | ✓ | ✓ | ✓ |
| [`fixtures/scope-conformance/`](../fixtures/scope-conformance/) | 10 cases | ✓ (reference implementation) | ✓ | inherits via Java | ✓ | ✓ | ✓ (`scope_conformance.rs`) |
| [`fixtures/dependency-conformance/`](../fixtures/dependency-conformance/) | 55 cases (44 resolution, 7 of them with a ledger arm, 1 with a rules arm and 3 with a codegen arm, + 11 check) + 32 transport cases | ✓ (reference implementation; all six arms) | ✓ (resolution arm, all 44, ledger, rules and codegen included; check arm, all 11) | inherits via Java (plus its own 3-case codegen arm) | ✓ (resolution arm, all 44, ledger, rules and codegen included; check arm, all 11, as `verify --deps`) | ✓ (resolution arm, all 44 identically, ledger, rules and codegen included; check arm, all 11, as `deps check` and `verify --deps`; the transport arm is Node-only) | ✓ (resolution arm, all 44, rules and codegen included, and the ledger through its scan: no requirement gate yet, RS-V2; check arm, all 11, as `verify --deps`) |
| [`fixtures/shared-model-conformance/`](../fixtures/shared-model-conformance/) | 15 cases (9 publish + 6 refusal) | ✓ (reference implementation) | ✓ (all 15; `SharedModelConformanceTest`) | inherits via Java (`KotlinSharedModelGeneratorTest` pins the generator) | ✓ (all 15; `SharedModelConformanceTests`) | ✓ (all 15; `test_shared_model_conformance.py`) | ✓ (all 15; `shared_model_conformance.rs`) |
| [`fixtures/systems-conformance/`](../fixtures/systems-conformance/) (ADR-0070: the Quillhaven systems half, six repositories loaded each from its own root) | 6 repositories, 7 publishes, 53 cases (24 `load`, 27 `verify`, 2 `rules`) | ✓ (reference implementation; `cli/test/systems-conformance.test.ts`) | partial: the rules arm, the 27 `verify` and the 2 `rules` cases (`SystemsRulesConformanceTest`); the rest planned (F1-java) | inherits via Java (the same `metaobjects:verify` goal) | partial: the rules arm, the 27 `verify` and the 2 `rules` cases (`SystemsRulesConformanceTests.cs`); the rest planned (F1-cs) | partial: the rules arm, the 27 `verify` and the 2 `rules` cases (`test_systems_rules_conformance.py`); the rest planned (F1-py) | partial: the rules arm, the 27 `verify` and the 2 `rules` cases (`systems_rules_conformance.rs`); the rest planned (F1-rs) |
| [`fixtures/agent-context-conformance/`](../fixtures/agent-context-conformance/) (the static agent files each port's `agent-docs` writes; every port runs all 6 stacks, not only its own) | 6 | ✓ (reference) | ✓ (`metaobjects:agent-docs`) | inherits via Java (the same Maven goal) | ✓ (`dotnet meta agent-docs`) | ✓ | ✓ (`cargo meta agent-docs`) |
| [`fixtures/agent-pages-pointer/`](../fixtures/agent-pages-pointer/) (the always-on agent file names the agent pages the last `gen` wrote, from the committed `.hashes/`) | 3 cases | ✓ (reference) | ✓ | inherits via Java | ✓ | ✓ | ✓ |
| [`fixtures/list-query-conformance/`](../fixtures/list-query-conformance/) (how a list route reads its query string: filter tree, search, multi-sort, paging flags/cursor, or the named 400) | 126 cases | ✓ (reference; the source of the expected answers) | ✓ (`ListQueryConformanceTest`) | ✓ (`ListQueryConformanceTest`) | ✓ (`ListQueryConformanceTests`) | ✓ (`test_list_query_conformance.py`) | ✓ (`list_query_conformance.rs`, the parser `meta_http` ships) |
| [`fixtures/docs-page-conformance/`](../fixtures/docs-page-conformance/) (the requirement pages and the model-only schema page, built from the docs view: each page's rows, data and bytes) | 5 cases | ✓ (reference; the source of the expected bytes) | ✓ (`DocsPageConformanceTest`) | ✓ (through Java: the Kotlin generators call the JVM page builder) | ✓ | ✓ | ✓ (rows from the view; requirement ledger not applied yet, RS-V2) |
| [`fixtures/metamodel-docs/`](../fixtures/metamodel-docs/) (the vocabulary reference pages: each page's data and bytes, shared `templates/metamodel/`) | 1 (33 pages) | ✓ (reference; the source of the expected bytes) | ✓ (`MetamodelDocsCorpusTest`) | ✓ (through Java's builder and emitter) | ✓ (`MetamodelDocsTests`) | ✓ (`test_metamodel_docs_conformance.py`) | ✓ (`tests/metamodel_docs.rs`) |
| [`fixtures/screen-map-conformance/`](../fixtures/screen-map-conformance/) (the canonical screen map of places and arrows — free and written — in one fixed order) | 1 model + expected map | ✓ (`places.test.ts`) | ✓ (`PlacesTest`) | ✓ (`PlacesKtxTest`) | ✓ (`PlacesTests`) | ✓ (`test_places.py`) | ✓ (`tests/places.rs`) |
| [`fixtures/fmt-conformance/`](../fixtures/fmt-conformance/) (#304 — `meta fmt`) | 13 | ✓ (reference) | ✓ | inherits via Java | ✓ | ✓ | — (no `fmt`) |
| [`fixtures/field-lint-conformance/`](../fixtures/field-lint-conformance/) (the `verify` field authoring lint; the unlinked-copy rules are TypeScript-only and tested in `cli/test/verify-field-lint.test.ts`) | 15 | ✓ (reference) | ✓ | inherits via Java | ✓ | ✓ | — |
| [`fixtures/model-lint-conformance/`](../fixtures/model-lint-conformance/) (the `verify` overlay, node-name and deprecated-reference authoring lints) | 17 | ✓ (reference) | planned | planned (through Java) | ✓ | planned | — |
| [`fixtures/hidden-field-writable-conformance/`](../fixtures/hidden-field-writable-conformance/) (the `verify` `WARN_HIDDEN_FIELD_WRITABLE` advisory for `view.hidden` fields accepted on write) | 5 cases | ✓ (reference; `cli/test/verify-hidden-field-writable.test.ts`) | — (`view.hidden` is TypeScript-only) | — | — | — | — |
| [`fixtures/requirement-check-conformance/`](../fixtures/requirement-check-conformance/) (the `verify` requirement gate, ADR-0057) | 67 cases | ✓ (reference) | ✓ | inherits via Java (one Maven `metaobjects:verify` goal) | ✓ | ✓ | ✓ (`requirement_ledger_conformance.rs`) |
| [`fixtures/requirement-test-identity-conformance/`](../fixtures/requirement-test-identity-conformance/) (the identity, skip state and digest of each generated requirement test, and the filter seam, ADR-0057) | 27 cases | ✓ (reference) | ✓ | identity function inherits via Java; emitted names asserted by its own generator test | ✓ | ✓ | ✓ (`requirement_test_identity_conformance.rs`) |
| [`fixtures/security-tests-conformance/`](../fixtures/security-tests-conformance/) (the generated HTTP security test plan: routes, derived/declared permissions, 401/403/granted cases, `limit_too_large` ceiling and route inventory, ADR-0066 Amendment 1) | 5 cases | ✓ (reference; `security-tests-conformance.test.ts`) | ✓ (`SecurityTestsConformanceTest`) | inherits via Java (`SecurityTestsWalk`); emitted Kotlin suite proved in `KotlinSecurityTestsGeneratorTest` | ✓ (`SecurityTestsConformanceTests.cs`) | ✓ (`test_security_tests_conformance.py`) | ✓ (`security_tests_conformance.rs`; no `route_inventory` on axum) |
| [`fixtures/rules-check-conformance/`](../fixtures/rules-check-conformance/) (the `verify` business-rules gate, ADR-0066) | 17 cases | ✓ (reference) | ✓ | inherits via Java (one Maven `metaobjects:verify` goal) | ✓ | ✓ | ✓ |
| [`fixtures/renamed-from-check-conformance/`](../fixtures/renamed-from-check-conformance/) (the `verify` rename advisories, ADR-0076) | 13 cases | ✓ (reference) | ✓ | inherits via Java (one Maven `metaobjects:verify` goal) | ✓ | ✓ | ✓ |
| [`fixtures/model-rules-conformance/`](../fixtures/model-rules-conformance/) (the `verify` hook that runs the whole-model rules a provider registers, round 2 call 16(a)) | 6 cases | ✓ (reference) | ✓ (`ModelRulesConformanceTest`) | inherits via Java (one Maven `metaobjects:verify` goal) | ✓ (`ModelRulesConformanceTests.cs`) | ✓ (`test_model_rules_conformance.py`) | ✓ (`model_rules_conformance.rs`) |
| [`fixtures/default-expression-conformance/`](../fixtures/default-expression-conformance/) (which defaults are SQL and which are a plain value, `@dbDefault`) | 23 fields + 9 advisories | ✓ (reference) | ✓ (`DefaultExpressionConformanceTest`) | inherits via `metadata`, plus `KotlinStringDefaultLiteralTest` | ✓ (`DefaultExpressionConformanceTests.cs`) | ✓ (`test_default_expression_conformance.py`) | ✓ (`default_expression_conformance.rs`) |
| [`fixtures/field-input-conformance/`](../fixtures/field-input-conformance/) (which fields take caller input on create and update, `takesInput(field, mode)`) | 29 cases across 8 objects | ✓ (reference; `field-input-conformance.test.ts`) | ✓ (`FieldInputConformanceTest`) | ✓ (`FieldInputConformanceTest.kt`, `metadata-ktx`) | ✓ (`FieldInputConformanceTests.cs`) | ✓ (`test_field_input_conformance.py`) | ✓ (`field_input_conformance.rs`) |
| [`fixtures/shared-table-conformance/`](../fixtures/shared-table-conformance/) (when an entity that extends a stored entity keeps its rows in the base's table) | 18 cases | ✓ (reference; `shared-table-conformance.test.ts` in `metadata` and `migrate-ts`, which also checks the refusal text) | ✓ (`SharedTableConformanceTest`) | inherits the shared JVM rule | ✓ (`SharedTableConformanceTests.cs`) | ✓ (`test_shared_table_conformance.py`) | ✓ (`shared_table_conformance.rs`) |
| [`fixtures/naming-conformance/`](../fixtures/naming-conformance/) | 8 cases + 23 collection segments (`@collectionName`, `naming.collections`) | ✓ | ✓ | inherits via Java (`RouteNaming.pluralize`, `RouteNaming.collectionSegment`) | ✓ | ✓ | ✓ |
| [`fixtures/wire-conformance/`](../fixtures/wire-conformance/) (the `wire` setting, ADR-0019 Amendment 2) | 6 cases + 8 refusals | ✓ | ✓ | inherits via Java (one config reader) | ✓ | ✓ | the config blocks (`wire_block_corpus`) |
| [`fixtures/enum-length-conformance/`](../fixtures/enum-length-conformance/) (a string-stored enum's column length: `@maxLength`, else `enums.maxLength`) | 5 cases + 1 overflow + 5 refusals; run by a port that sizes the column | ✓ | ✓ | inherits via Java (one config reader, one resolver) | ✓ | — (sizes no column: emits no DDL or column type; the config reader accepts and shape-checks the `enums` block) | the config blocks (`enums_block_corpus`) |
| [`fixtures/check-constraint-conformance/`](../fixtures/check-constraint-conformance/) (the CHECK constraints `meta migrate` derives: name and expression text per dialect) | 1 model, 5 expected files (postgres, sqlite, d1, and both skip-redundant variants) | ✓ (reference, `migrate-ts`) | — (no CHECK in a generated model) | — (same) | ✓ (the EF context declares them; live-Postgres `EnsureCreated` lane) | — (same) | — (no DDL) |
| [`fixtures/foreign-key-index-conformance/`](../fixtures/foreign-key-index-conformance/) (the indexes `migrate.foreignKeyIndexes` adds: which foreign keys are uncovered, and each index's name per dialect, a name over 63 bytes cut on Postgres; and the name each declared `identity.secondary` / `index.lookup` is created under) | 1 model, 4 expected files (FK and declared, postgres and sqlite) | ✓ (reference, `migrate-ts`; the Drizzle tables declare the declared names) | — (no index in a generated model) | ✓ (the Exposed tables declare them) | ✓ (the EF context declares them) | — (same as Java) | — |
| [`fixtures/codegen-skip-conformance/`](../fixtures/codegen-skip-conformance/) (when `gen` may skip and what a local `verify --codegen` may answer, ADR-0064) | one case table in `cases.json`, plus the manifest layout vectors in `manifests.json` (ADR-0064 Amendment 1) | ✓ | ✓ | ✓ (through the Java runner) | ✓ | ✓ | ✓ (every case but the three-way merge one) |
| [`fixtures/agent-check-conformance/`](../fixtures/agent-check-conformance/) (the opt-in end-of-turn check for Claude Code: what switching it on or off does to `.claude/settings.json`, and when it hands a failure back) | 20 settings cases and 23 decision cases | ✓ | ✓ (`metaobjects:agent-check`) | inherits via Java (same goal) | ✓ | ✓ | ✓ |
| [`fixtures/codegen-noop/`](../fixtures/codegen-noop/) (vocabulary with no lowering yet or unused on ordinary objects: FR-044 reporting, what is lowered and what stays inert; ADR-0066 business rules, inert everywhere; ADR-0074 `@appendOnly`, unchanged for unmarked objects; and `tenancy/` and `row-check/`, project settings whose absence changes nothing, ADR-0072 and ADR-0073) | 3 model pairs (`reporting/`, `rules/` and `append-only/`, each `with` vs `without`) and 2 config pairs (`tenancy/` and `row-check/`, TypeScript only) | ✓ (codegen + migrate) | ✓ | ✓ | ✓ | ✓ | `rules/` (the layer generators lower it; the flat ones stay inert) |
| [`fixtures/cube-model/`](../fixtures/cube-model/) (FR-044 Plan 4 — the `cube-model` generator's golden Cube files, plus the canonical model's golden) | 46 cases (36 trees + 10 errors) + 1 canonical golden | ✓ (the exporter is TypeScript-only, spec R6; its `cube` lane also loads the files into a real Cube) | — | — | — | — | — |
| [`fixtures/writer-conformance/`](../fixtures/writer-conformance/) (ADR-0063 — the code writer generators write through) | 93 cases (33 core + 10 TypeScript + 9 Java + 12 Kotlin + 8 C# + 13 Python + 8 Rust) | ✓ (the first writer; core and TypeScript dialect) | ✓ (core and Java dialect; `JavaWriter` in `codegen-base`) | ✓ (core and Kotlin dialect; `KotlinWriter` in `codegen-kotlin`) | ✓ (core and C# dialect) | ✓ (core and Python dialect) | ✓ (core and Rust dialect) |
| [`fixtures/contract-conformance/`](../fixtures/contract-conformance/) (FR-022 — the `contract-schema` and `openapi` generators' golden trees and refusals) | 26 cases (20 trees + 6 errors) | ✓ (one neutral engine, ADR-0034 Amendment 10; the generated API lanes also hold real traffic to the documents) | — | — | — | — | — |
| [`fixtures/explorer-conformance/`](../fixtures/explorer-conformance/) (the docs view: a loaded project + the verify payload, manifest and routes in, one `explorer.json` out) | 5 cases (`shop`, `crm`, `groups`, `model-alone`, `quillhaven`) | ✓ | ✓ (`DocsView`, and the `docs-site` generator end to end) | ✓ (the JVM builder, through `codegen-kotlin`'s `docs-site`) | ✓ (`MetaObjects.DocsView`, and the `docs-site` generator end to end) | ✓ (`metaobjects.docs_view`, and the `docs-site` generator end to end) | ✓ (`metaobjects::docs_view`, and the `docs-site` generator end to end) |
| [`fixtures/timers-endpoint-conformance/`](../fixtures/timers-endpoint-conformance/) (the `GET /timers` read surface of `metaobjects::timers`: constant-time env-var key guard, five filters, compact text, bare JSON and whole JSON envelope, 400/404 refusals) | 35 cases | ✓ (`runtime-ts`, Fastify) | ✓ (`TimersEndpointTest` + Spring `MockMvc` `TimersRouteTest`) | ✓ (Kotlin Spring `MockMvc` via `TimersRoute`, `KotlinTimersEndpointConformanceTest`) | ✓ (`TimersEndpointTests`, ASP.NET Core `MapTimersRoute`) | ✓ (`test_timers_endpoint.py`, FastAPI `TestClient`) | ✓ (`timers_endpoint` + axum `meta_http::timers_router`, `timers_endpoint_axum`) |

**Rust (ADR-0065)** joined the table with its service stack. Its ledgers (the metamodel
corpus's `server/rust/metaobjects/tests/conformance-expected-failures.json`, empty; the YAML
and render ledgers; the api-contract runner's list of sub-corpora not built yet) may only
shrink, and the corpora without one assert each case outright. A new fixture that fails in
Rust and is not on the ledger prints a warning and does not fail the lane; it becomes a hard
failure when ADR-0065 turns the warning off. A regression still fails: the ledger's
`minPassing` is the number of fixtures known to pass, and the run fails when fewer do.
Beside the corpora it runs the codegen-compile gate (below) with every shipped generator, a
scale gate over twenty copies of the fitness model, and `examples/rust-service/`'s HTTP test.
[The Rust port page](ports/rust.md#conformance) has the detail.

A ✓ means the port runs the corpus green; an explicit `n / m` is used where a port
carries a ledgered divergence. The ledgered YAML fixtures are documented divergences (see the
`_comment` or `notes` in each port's `yaml-conformance-expected-failures.json` for the full
reconciliation note). They are tracked as known-gaps rather than silently patched — the runner
treats listed fixtures as passing, but a future port-level reconciliation pass would close them.

### Core corpora and template quality checks

Since [ADR-0034 Amendments 3 and 11](../spec/decisions/ADR-0034-codegen-scaffold-and-own.md#amendment-11-2026-11-19--the-core-is-contracts-and-conformance-kits-and-generated-code-is-real-code),
the corpora above do two different jobs. Only the first is a promise to adopters: the core is
the contracts and the conformance corpora this repository runs against every port. An adopter reads them; they are not a tool an adopter runs.

- **Core — the contract.** `conformance/`, `yaml-conformance/`, `registry-conformance/`,
  `validation-conformance/`, `provider-composition-conformance/`,
  `source-resolution-conformance/`, `scope-conformance/`, `dependency-conformance/`,
  `shared-model-conformance/` (the artifact and manifest bytes a consumer verifies),
  `systems-conformance/` (the systems half of one estate, read the same from every repository),
  `object-model-conformance/`, `render-conformance/`, `template-codegen-conformance/` (the
  Mustache engine), `template-output-render-conformance/`, `output-prompt-conformance/`,
  `extract-conformance/`, `verify-conformance/`, `verify-strict-conformance/`,
  `jinja-render-conformance/` and `jinja-verify-conformance/` (the Jinja engine and its
  payload check, Python and TypeScript only, ADR-0061),
  `persistence-conformance/` (runtime reads and writes, and the migration scenarios of
  the TypeScript reference helper), `agent-context-conformance/`, `agent-pages-pointer/`, `metamodel-docs/`, `fmt-conformance/`
  (the canonical serializer, surfaced per-file — ADR-0034's "canonical format" is core),
  `field-lint-conformance/` (the advisory field lint every port's `verify` prints),
  `model-lint-conformance/` (the advisory overlay, node-name and deprecated-reference lints),
  `hidden-field-writable-conformance/` (the advisory check for `view.hidden` fields accepted on write, TypeScript only),
  `requirement-check-conformance/` (the requirement gate every port's `verify` runs; a
  drift gate is core, and it is not ejectable in any port),
  `rules-check-conformance/` (the business-rules gate every port's `verify` runs, ADR-0066),
  `renamed-from-check-conformance/` (the never-failing rename advisories every port's `verify` prints, ADR-0076),
  `model-rules-conformance/` (the hook `verify` runs a provider's whole-model rules through),
  `default-expression-conformance/` (how every port reads a field's `@default` and `@dbDefault`),
  `field-input-conformance/` (which fields take caller input on create and update, `takesInput`),
  `shared-table-conformance/` (when an extending entity keeps its rows in its base's table) and
  `codegen-skip-conformance/` (ADR-0064: which changes make `gen` render, and what a local `verify --codegen` may answer from the stored key), core for the same reason,
  `agent-check-conformance/` (the opt-in end-of-turn check that runs `verify --codegen`), and
  `list-query-conformance/` (how a list route reads its query string: the REST wire contract, which is core like the reference-server lane below).
  A red cell here is a MetaObjects bug.
- **Generator quality checks — a supported helper's tests, not a core promise.** The generated lane of
  `api-contract-conformance/`, `generator-registry-conformance/` (stable generator names),
  `full-name-conformance/` (the names every port's `names` generator writes for each object),
  `rules-names-conformance/` (the names every port writes for operations, permissions, errors, jobs
  and resources),
  `codegen-noop/` (vocabulary with no lowering yet emits nothing, an unmarked entity beside an
  `@appendOnly` entity gets unchanged output, and a project without `tenancy` or `api.rowCheck`
  gets unchanged output), `writer-conformance/` (the code
  writer the reference generators write through, ADR-0063), `contract-conformance/` (the JSON Schema and OpenAPI output), `cube-model/` (the Cube
  exporter's output, a TypeScript reference helper),
  `requirement-test-identity-conformance/` (which tests the `requirement-tests` reference
  generator yields from a ledger and what each is called; the text it writes is not
  pinned), `security-tests-conformance/` (which routes and cases the `security-tests` reference
  generator yields from a model), the codegen-compile gate and the eject contract (below). They check that the
  reference generators emit correct code; an adopter's ejected copy is theirs and is not gated. The hand-rolled
  reference-server lane of `api-contract-conformance/` still pins the wire contract that
  the runtimes and the client speak, which is core.

### Split coverage: where a feature is gated, and where it deliberately is not

The matrix is corpus-shaped, so a feature whose coverage splits — across several
corpora, or between its *vocabulary* and its *behaviour* — never gets a row of its
own, and its boundary ends up discoverable only from the feature doc. The split ones
are recorded here instead.

**`identity.primary @sequenceStart`** (one semantic in every port that writes DDL): on a fresh
database the identity or sequence begins at `@sequenceStart`; when the start changes on an
existing database, the change sets `START WITH n` and moves the counter FORWARD only, to
`GREATEST(n, max(id) + 1)` when it sits below that. It never `RESTART`s and never moves a counter
back, because live rows already hold the ids it handed out. Tracked in
[#544](https://github.com/metaobjectsdev/metaobjects/issues/544).

- *Honoured and pinned:* TypeScript (`meta migrate`). A fresh table is created `START WITH n`. A
  changed start writes `ALTER SEQUENCE … START WITH n` plus an advance-only `setval`. The
  persistence migration scenarios `sequence-start-change-moves-counter-forward` and
  `sequence-start-change-below-max-id` pin on live Postgres that the next id is the start, or the
  highest id plus one when a row already holds an id past the start.
- *Honoured, string-tested only:* the Drizzle schema template (`entityFile()`). It writes the
  start into the identity column's options (`startWith: n`), and a codegen unit test asserts that
  text (`codegen-ts/test/templates/drizzle-schema.test.ts`). No test creates a table from the
  Drizzle mapping and reads the first id, so the option's effect is not pinned.
- *Honoured and pinned:* C#. The generated context carries the start on Npgsql, and the generated
  `<Context>DesignTimeServices` makes `dotnet ef migrations add` scaffold a start-only change as
  `SET START WITH n` plus the same advance-only move (Npgsql alone writes `RESTART WITH n`).
  `EfModelGapsTests` pins the transitions, and on live Postgres the next id after the change.
- *Honoured and pinned:* Kotlin (Exposed 0.x and 1.x). A declared start or name generates
  `autoIncrement(Sequence("<name>", startWith = n))`; a live-Postgres test pins that a fresh
  table's first id is the start. Exposed generated code has no migration path, so a changed start
  is `meta migrate`'s job.
- *Not applicable:* Java (OMDB is pure data access with no DDL, ADR-0015) and Python (no DDL
  path). The vocabulary loads in both; schema comes from `meta migrate`.

**Vocabulary not every port acts on (`implementedIn` and `ports`).** Each entry below is in the
shared registry and the registry manifest. `implementedIn` marks cross-port vocabulary some
ports have not implemented yet (the others are pending); `ports`, on a type or an attr, marks
vocabulary that is language-specific by nature and is never pending. Either way, every port
registers it and loads it strictly (and then ignores what it does not act on); an unregistered
attr on it still fails. Gated by the conformance fixtures `view-kind1-controls`,
`object-kind1-jvm-binding-attrs` and `error-kind1-view-unregistered-attr`, and by the registry
canonical (`fixtures/registry-conformance/expected-registry.json`).

- *Implemented in C#, Python and TypeScript* (`implementedIn: ["csharp", "python",
  "typescript"]`): the rc.21 view vocabulary, `origin.function` and the `object.projection`
  attrs `@union`, `@unionAll`, `@grain`, `@grainOrdinal`. The TypeScript view emitter lowers
  them; the C# and Python loaders validate them (mirroring the TypeScript checks), gated by
  `error-origin-function-free-sql` and `projection-view-vocabulary-rc21`. Java (and so Kotlin)
  loads them strictly, validates the `@union` / `@unionAll` / `@grain` / `@grainOrdinal` shape
  rules and checks that an `origin.function` names plain identifiers, but does not yet resolve
  its `@args`, `@params` and `@returns`: Java and Kotlin are the pending ports. No port other
  than TypeScript lowers them to a view.
- *Language-specific to TypeScript* (`ports: ["typescript"]`): the generic `view.*` controls,
  which the TypeScript web client and TypeScript form codegen consume for every backend (a Java
  or Python server serving React still uses them).
  - `view.checkbox`, `view.date`, `view.dropdown`, `view.hidden`, `view.hotlink`, `view.month`,
    `view.number`, `view.password`, `view.radio`, `view.text`, `view.web` (types, no attrs)
  - `view.textarea`, and its `@rows`
  - `view.image`, and its `@accept`, `@aspectRatio`, `@maxBytes`, `@maxEdge`, `@store`
- *Language-specific to the JVM* (`ports: ["java", "kotlin"]`): `object.* @object` (ADR-0001),
  the native class an object binds to, and `@objectAdapter` (ADR-0005). The JVM runtime acts on
  them; Kotlin runs on the same `MetaObject` code.
- *Loads strictly in every port.* Each port registers the `metaobjects-ui-web` provider
  (`view.textarea @rows`, the `view.image` attrs) and `@object` / `@objectAdapter` on
  `object.*`, loads all three fixtures strictly, and emits `implementedIn` and `ports` in its
  manifest, which byte-matches the canonical in all six ports (`KindOneVocabularyTests` in C#;
  `registry-conformance.test.ts` in TypeScript; `RegistryManifestConformanceTest` in Java and
  Kotlin; `test_registry_conformance.py` in Python; `metaobjects/tests/registry_conformance.rs`
  in Rust).

**Generated paths keyed by package** (ruling R39). Every port's generated output is keyed by
the metadata package, so two packages that each declare an object of the same name never
collide on an output path. State per port:

- *Done, C#:* every per-object generator writes through `OutputPaths.Of`
  (`<package segments>/<file>` under `csharp.outputLayout: "package"`, opt-in; flat otherwise;
  root-level objects at the root). The path follows the metadata package, not `PackageNamespaces`.
  The namespace follows the package only with `csharp.packageNamespaces: true`, opt-in since
  1.3.0 (R64, R65; `acme::alpha` → `Acme.Alpha`), unless a binding maps it; every cross-namespace
  reference is `global::`-qualified. Tests: `OutputPathsTests`, `PackageNamespaceTests`.
- *Done, TypeScript:* `outputLayout` defaults to `"flat"`; `"package"` is opt-in (ruling
  R63). Tests: `barrel-layout.test.ts` (the barrel exports the same
  names in both layouts), `naming/name-claims.test.ts`.
- *Done, Python:* `outputLayout` mirrors TypeScript — `"flat"` the default, `"package"` opt-in,
  and `metaobjects init` writes `outputLayout: package` into a new project. Tests:
  `tests/codegen/test_package_layout.py`.
- *Done, Java and Kotlin:* every per-object file lands in the directory of its metadata package
  (`a::b` → `a/b`), and a run where two metadata packages would land in one directory is
  refused (`OutputPackageCollisions`), not silently overwritten. Tests: `PackageKeyedOutputTest`
  (spring, kotlin).
- Tracked in [#544](https://github.com/metaobjectsdev/metaobjects/issues/544)–#549.

**Native index vocabulary and `@description` in the ORM models.** `meta migrate` creates
every index (`identity.secondary`, `index.lookup`, a field's `@unique`, with `@where`, `@using`,
`@orders`, `@expr` and the resolved name) and writes `@description` as `COMMENT ON`. What each
port's ORM model carries beside it:

- *C# (EF Core):* every index, with `@where`, `@orders`, `@using` and its name, and the table and
  column comments. An `@expr` index is not an EF index; `meta migrate` creates it. Pinned by
  `EfModelGapsTests`.
- *TypeScript (Drizzle):* every index, with `@where`, `@orders`, `@using`, `@expr` and its name
  (`templates/drizzle-schema.ts`), and a TPH subtype unique key on Postgres and SQLite (refused
  on MySQL; see [migrations-and-drift.md](features/migrations-and-drift.md#unique-keys-on-tph-subtypes)).
  Not expressible: `@description`, which Drizzle has no API for;
  an `@expr` index on SQLite (Drizzle's `.on()` there takes columns only).
- *Kotlin (Exposed 0.55):* each index's name, `@using` (`indexType`) and `@where`
  (`filterCondition`). Pinned by `KotlinExposedIndexVocabularyTest`. Not expressible: `@orders`
  (an Exposed index has no per-column direction), `@expr` (it indexes columns or typed
  functions, not a raw expression) and `@description` (no comment API).
- *Java, Python:* no ORM model or DDL emitter; nothing to carry.

**The eject contract** ([ADR-0034](../spec/decisions/ADR-0034-codegen-scaffold-and-own.md)
Amendment 8). A gate, not a corpus: it has no fixtures of its own, and reads
`generator-registry-conformance/registry.json`.

- *Gated in every port.* Each port's eject-contract test asserts that every generator it
  ships is in the registry (census), that every registered generator ships eject source
  unless the shared file exempts it (completeness), and that each generator ejected alone
  compiles or loads, references nothing in the codegen packages outside the engine surface
  and emits what the packaged generator emits (depth). TypeScript:
  `cli/test/eject-contract.test.ts`. C#: `EjectContractTests`. Java: `EjectContractTest` in
  `maven-plugin`. Kotlin: `EjectContractTest` in `codegen-kotlin`. Python:
  `tests/conformance/test_eject_contract.py`. Rust holds its generators to
  the same assertions: census, completeness and the reference scan in
  `metaobjects-codegen/tests/generator_registry.rs`, and the ejected-alone build in
  `metaobjects-cli/tests/cli.rs`.
- *A gap is listed, never silent.* `eject.pending` lists every generator that still fails an
  assertion; it is empty (`[]`) for 1.1.0, so every reference passes every assertion. A port's
  test fails when an unlisted gap appears and when a listed one closes without its entry being
  removed, and a final release is refused while the list has entries (ADR-0034 Amendment 8).
- *Not gated: an adopter's owned copy.* The contract is about what the reference hands over.

**Capability requirements** ([features/requirements.md](features/requirements.md)):

- *Vocabulary — gated in all six ports.* The types, their attributes and their closed
  enums travel in `registry-conformance`'s byte-matched manifest, which every port
  reproduces exactly, and accept/reject behaviour is pinned by `requirement-*` fixtures
  in `fixtures/conformance/`. A port that drifts on what it will load fails.
- *Checks — gated in all six ports.* Every port's `verify` runs the requirement gate
  ([ADR-0057](../spec/decisions/ADR-0057-requirement-checks-and-tests-in-every-port.md),
  including Amendment 2 for `--requirement-results` JUnit XML verification and Rust parity).
  `requirement-check-conformance`
  pins each diagnostic's code, severity, path and message text and the summary counts
  against the TypeScript reference. Kotlin has no CLI of its own and runs the gate through
  the Java Maven goal. `verify-conformance` still holds no requirement cases: that corpus
  is template drift, and the gate has its own.
- *Generated tests — identity gated in all six ports, text in none.*
  `requirement-test-identity-conformance` pins which tests a ledger yields, each one's id,
  witness key, skip state and digest, and what a project's filter is shown. The file a
  port writes is its reference helper's output and is not a cross-port contract.
- *Authoring lint — TypeScript only, by decision.* The seven `WARN_REQUIREMENT_*`
  authoring advisories are printed by the Node `meta verify` and by no other port (ADR-0057,
  Consequences). They never fail a build, and no corpus holds them. The structured
  `--format json|toon` payload is TypeScript-only too.

Stated as mechanisms rather than as a list of attribute names on purpose — the
requirement vocabulary has a breaking change scheduled (FR-038), which moves what the
manifest contains without moving these boundaries.

**The Cube exporter** ([features/cube-export.md](features/cube-export.md)):

- *Mapping — gated in TypeScript only, by decision.* `fixtures/cube-model/` holds 46 cases, 36
  with the exact tree the generator writes and 10 with the exact error message, plus the
  canonical model's golden. `codegen-ts/test/cube/cube-model-corpus.test.ts` and
  `cube-model-canonical.test.ts` run them. No other port has an exporter (spec R6), so no other
  port makes a claim the corpus would have to check.
- *Cube accepts the output — queried on Postgres and MySQL, in development and production mode.* The `cube` lane
  (`scripts/ci-local.sh --only cube`, which needs Docker) loads the canonical golden and the 36
  cases that hold a tree into a pinned Cube (`cubejs/cube:v1.7.43`) and requires each to
  compile, the three MySQL cases included: compiling a model runs no SQL, so the lane's Postgres
  data source serves them too. For the canonical reports it compares the Cube query with the
  report view (a `@spine` report through its Cube view, its empty spine rows included), and for
  the `escaping` and `measure-default` cases it reads the SQL back from Cube's `/v1/sql`.
  A second live file (`cube-model-mysql.live.ts`) runs the MySQL path: the canonical golden
  generated with `dialect: "mysql"` is loaded into the same pinned Cube over a real MySQL 8.4
  holding the report views `buildReportViews` lowers (`fixtures/cube-model/canonical/seed.mysql.sql`),
  and each of the twenty-three served reports' Cube query is compared with `SELECT *` from its view, with the
  pre-aggregation used asserted. A third file (`cube-model-mysql-cases.live.ts`) executes the
  three MySQL *cases* (`dimension-time-mysql`, `measure-mysql`, `measure-boolean-mysql`) on a
  real MySQL 8.4 with seeded tables, comparing 14 queries with rows worked out by hand from the
  seed (the cases have no report view to compare with). A fourth (`cube-model-production.live.ts`)
  runs Cube in production mode (`CUBEJS_DEV_MODE=false`, a signed token, a separate
  `cubejs/cubestore:v1.7.43` container), on Postgres and on MySQL: it builds every rollup through
  the pre-aggregations jobs API, requires each served report with a rollup to be answered from
  Cube Store with the view's rows, and requires every rollup the model declares to answer at least
  one query, so a rollup no query can match fails the lane. A fifth
  (`cube-model-shapes.live.ts`) queries the shapes the canonical model does not carry (alias
  cubes, a TPH subtype, a one-to-one join, the int-backed enum's `CASE`, a two-hop `@spine`
  report) from their `fixtures/cube-model/` trees and compares the rows with plain SQL.
- *The lane is a gate, not a second corpus.* Like the codegen-compile gate, it reuses
  `fixtures/persistence-conformance/canonical/meta.fitness.json` and the committed
  `schema.postgres.sql` rather than adding a model beside them; only the seed rows are its own
  (`fixtures/cube-model/canonical/seed.sql`).

**Does the generated code compile** (`codegen-compile-conformance`, all six ports):

- *Not a corpus, so it has no row.* It reuses
  `fixtures/persistence-conformance/canonical/meta.fitness.json` rather than adding a
  kitchen sink beside the one that already exists — 18 entities, two view-backed
  projections (one restating an entity's enum through `extends`), M:N junctions including
  a self-join, a 5-entity TPH hierarchy whose subtypes are an FK and M:N target and declare
  an M:N of their own, a `@required` + `@default` subtype field, jsonb, isArray, currency,
  decimal, and `AllTypes` carrying every persistable field subtype. A second such model
  would drift from the first, and this one is maintained by the other corpora already.
  Shapes an adopter's build tripped over are folded INTO it, not into a second model.
- *Why it exists.* Every corpus above gates BEHAVIOUR. None asks whether the emitted
  code builds — so four "generated code does not compile" defects shipped in 1.0.4 with
  the whole matrix green, because `gen` exits 0 in all four cases and the adopter's
  build is the first thing that disagrees. The gate found five more across the ports on
  its first runs.
- *Each port uses its own compiler*, so it is the same question rather than the same
  code: `ts.createProgram`, Roslyn, `javac` via `ToolProvider`, `KotlinCompilation`, and
  — Python having no static compiler — importing the generated package (which is what
  resolves the imports BETWEEN modules) plus `ruff` F821 for the branches importing
  never executes.
- *Rust runs it too*, with `cargo check` and `rustfmt --check`, over every
  generator it ships: it has no framework-bound route tier to exclude, and its generated
  client and commands are driven over HTTP against a local stub in the same test. The
  generated prompt, parser and format crates build against the workspace's own
  `metaobjects-render`.
- *Every port excludes its framework-bound route tier* — TS `routesFile`, C#
  `RoutesGenerator`, Java `SpringControllerGenerator`, Kotlin
  `KotlinSpringControllerGenerator`. Those imports are not on an in-memory compile's
  classpath and stubbing them drowns the signal; that tier is compiled and booted over
  real HTTP in the api-contract integration lane instead. The boundary is one
  cross-port rule, not four local concessions.
- *The gate and the generated-server api-contract lanes run in both output layouts* —
  the engine default `flat` and `outputLayout: "package"` (which `meta init` writes) —
  so a defect only the non-default layout shows (a relative import one directory short,
  two packages landing in one directory) fails a gate rather than an adopter's build.
- *The prompt tier is out of scope here* because the fitness corpus declares no
  `template.*` nodes. Including those generators would emit nothing and read as
  coverage that is not there.

**Do features work in combination, judged independently** (TypeScript only, the
`integration-tests` package, real Postgres):

- *Why it exists.* Every corpus above exercises each feature on its own, and every one was
  green while the first real application found nine defects in an afternoon — each where
  two features meet (a reference onto a TPH subtype, a required default on one, an M:N
  declared on one). Two of them were invisible for a structural reason as well: `meta
  verify --db` diffs a database against the same `buildExpectedSchema` that wrote its
  migration, so a dropped FK looked in sync; and a dropped `.references()` compiles.
- *The independent oracle* (`src/independent-oracle.ts`) restates, from the metadata alone,
  which table stores each object's rows, which columns and FKs that table has, and which
  routes the API serves — and reads the answer from `pg_catalog`, from Drizzle's own
  `getTableConfig`, and from the booted Fastify app, never through migrate-ts or codegen.
  `independent-oracle-pg.test.ts` asks it of a hand-written TPH model, including an M:N
  traversal against real rows, and of the committed `canonical/schema.postgres.sql` every
  port's query runner executes.
- *The feature-combination gate* (`feature-combinations-pg.test.ts`) enumerates feature
  axes — hierarchy shape, where a link is declared, what it points at, link kind, link-table
  key, a required or defaulted field — and runs a pairwise covering set of models (23 today)
  through generate, `tsc` with routes included, migrate, and boot, judged by the oracle.
  It found three defects on its first run that no other gate could see.
- *Known defects are a ledger, not a skip.* A check that fails for a recorded defect passes
  only if every failure line matches that defect's signature, and a recorded defect that
  stops reproducing fails its case. The ledger can only shrink.

**How to tell a deliberate split from a real parity gap**, since the two look identical
in the matrix — both show one port covered and four blank. Ask what the uncovered ports
*claim*. For the requirement authoring lint they claim nothing: no other port's `verify`
prints one of those advisories, exactly as the feature doc says. (The requirement *checks*
were a split of this kind until ADR-0057 moved them into every port, and they stopped
being one the moment a second port made the claim.) Contrast `{{#hasField}}` in 0.23.1, where the JVM emitted `has<Field>()`
onto generated payload records **and** `verify` accepted the section, while no render engine
in any port implemented the other half — two ports shipping halves of one promise, with no
fixture that could see it. A split is deliberate when no port makes a claim the corpus would
have to check; it is a gap when some port already made one.

**A hazard for whoever removes an attribute — and it has now fired once.** Contract prose
lives *inside* attr descriptions in `expected-registry.json`, where six ports byte-match it
and nothing else gates it. `@trackedBy` still carries "NOT resolved by verify, which does not
reach the network". `@verifiedBy` carried "verify checks each name EXISTS and is not skipped;
it never runs them" — and that attribute was **retired in `0.24.0` (FR-038)**, which deleted
the only gated statement of that guarantee along with it.

That removal was done to the rule: the sentence was rehomed **in the same change**, to
[`spec/capability-ledger.md`](../spec/capability-ledger.md) (§ "`verifiedBy` — RETIRED") and
to the migration guide, before the description was deleted. Do the same for the next one.
Sweep every description being removed for contract prose and rehome it in the **same**
change, not after — the same class as the ADR-0047 renumbering trap, where a string that
reads like prose is actually a gated artifact.

Per-port runners + commands:

| Port | Metamodel + YAML + render + verify | Persistence | API contract |
|---|---|---|---|
| TypeScript | `cd server/typescript && bun test` (per-package, `~3s`) | `scripts/integration-test.sh ts` (needs Docker) | `cd server/typescript/packages/integration-tests && bun test test/api-contract.test.ts` (needs Docker) |
| Java | `cd server/java && mvn -pl metadata test` (and per-tier `-pl render`, etc.) | `scripts/integration-test.sh java` (needs Docker) | `mvn -f server/java/integration-tests/pom.xml test -Dtest=ApiContractConformanceTest` (needs Docker) |
| Kotlin | `cd server/java && mvn -pl codegen-kotlin test` (snapshot suite) | `mvn -f server/java/integration-tests-kotlin/pom.xml test` (needs Docker) | `mvn -f server/java/integration-tests-kotlin/pom.xml test -Dtest=ApiContractConformanceTest` (needs Docker) |
| C# | `dotnet test` (per project) | `scripts/integration-test.sh csharp` (needs Docker) | `dotnet test server/csharp/MetaObjects.IntegrationTests/MetaObjects.IntegrationTests.csproj --filter "FullyQualifiedName~ApiContractConformanceTest"` (needs Docker) |
| Python | `pytest` (per package) | `scripts/integration-test.sh python` (needs Docker) | `cd server/python && uv run --extra integration pytest tests/integration/test_api_contract.py` (needs Docker) |
| Rust | `cd server/rust && cargo test` (registry, metamodel, YAML, provider-composition, source-resolution, reference-source, scope, dependency, naming, skip, validation, wire-vector, writer, generator-registry, render, verify, response-verify, extract, output-prompt, template-output-render, list-query, persistence and api-contract corpora, and the `verify --templates` CLI test; the codegen-compile and scale gates, which run `cargo check` on generated crates and drive the generated client over HTTP against a local stub) | — | — |

The `persistence-conformance` corpus is intentionally **on-demand** — none of the
unit-test runners (`bun test`, `dotnet test`, `pytest`, `mvn test`) pull Docker.
`scripts/integration-test.sh` is the entry point and is wired into
[`docs/RELEASING.md`](RELEASING.md) §2b as the pre-`latest` gate.

### Independent packs: their own corpora, outside these counts

An independent pack ([ADR-0069](../spec/decisions/ADR-0069-independent-packs.md)) keeps its tests
in `packs/<name>/fixtures/`, never in `fixtures/`, so pack work moves none of the totals, rows or
matrix cells on this page. Each pack has a pinned vocabulary
(`packs/<name>/fixtures/expected-vocabulary.json`, the rows it adds to the default bundle, which
every port that carries the pack byte-matches) and load fixtures in the shared format
(`packs/<name>/fixtures/conformance/`), run in TypeScript through the corpus-root entry point
`runCorpus` of `@metaobjectsdev/conformance`. The `packs` lane runs them, blocking for the
pack's own change and as a canary on core changes. The port rule differs from the bundle's here,
and only here: a port either carries the pack's provider and passes its whole corpus, or does not
carry it, and a model that uses it fails there by name. There is no row per pack on this page.

## Fixture-to-doc mapping

### `fixtures/conformance/` — metamodel loader + canonical serializer (724)

| Fixture prefix | Feature doc |
|---|---|
| `loader-basic-*`, `error-parse-*` | [features/loaders.md](features/loaders.md) |
| `extends-*`, `error-extends-*` | [features/entities.md](features/entities.md) (inheritance) |
| `ref-*`, `error-ref-*`, `package-default-per-file`, `serialize-multi-package-document` | [features/abstracts-and-inheritance.md](features/abstracts-and-inheritance.md) (how a reference resolves: bare, `::`, `..::`, per-file package; ADR-0059) |
| `identity-*`, `subtype-entity-*`, `subtype-value-*` | [features/entities.md](features/entities.md) (identity / entity vs value) |
| `attr-*`, `error-attr-*`, `error-reserved-word-as-attr` | [features/entities.md](features/entities.md) (attributes) |
| `doc-common-attrs-*` | [features/entities.md](features/entities.md) (documentation common attrs) |
| `auto-set-on-*` | [features/entities.md](features/entities.md) (auto-set timestamps) |
| `attr-filter-*`, `loader-filterable-*`, `warning-filterable-*`, `layout-data-grid-*`, `error-data-grid-*` | [features/entities.md](features/entities.md) (filter / sort / grid) |
| `overlay-*` | [features/entities.md](features/entities.md) (overlay / merge) |
| `merge-three-way-no-conflict`, `error-merge-conflict-attr`, `merge-conflict-unmarked-attr-redeclaration`, `warning-duplicate-declaration` | [features/loaders.md](features/loaders.md) (multi-file merge attribution, FR5c) |
| `field-string-*`, `field-decimal-*`, `field-object-storage-*`, `error-field-object-storage-*`, `field-secret-*`, `error-field-secret-*`, `field-leading-underscore` | [features/field-types.md](features/field-types.md) |
| `currency-*` | [features/field-types.md](features/field-types.md) (currency) |
| `enum-*`, `error-enum-*`, `warning-enum-*` | [features/field-types.md](features/field-types.md) (enum) |
| `source-rdb-*`, `source-db-table-*`, `source-db-view-*`, `source-multi-source-*`, `error-source-*` | [features/source-kinds.md](features/source-kinds.md) |
| `relationship-*`, `error-unknown-relationship-*` | [features/relationships.md](features/relationships.md) |
| `template-*`, `error-template-*`, `prompt-payload-*`, `error-prompt-payload-*` | [features/templates-and-payloads.md](features/templates-and-payloads.md) |
| `origin-*`, `error-origin-*` | [features/templates-and-payloads.md](features/templates-and-payloads.md) (payload origins) |
| `projection-*`, `error-projection-*`, `field-readonly-on-view-projection` | [features/source-kinds.md](features/source-kinds.md) (projections + the object taxonomy, ADR-0028) |
| `requirement-*`, `error-unknown-attr-requirement` | [features/requirements.md](features/requirements.md) (vocabulary only — the gate has its own corpus, `requirement-check-conformance/`; see "Split coverage" above) |
| `systems-vocabulary`, `error-ref-wrong-kind-runsas`, `error-ref-unresolved-runsas`, `ref-target-type-list-heldby`, `error-ref-wrong-kind-heldby`, `error-ref-ambiguous-heldby`, `error-resource-residency-bad-value`, `error-app-two-builds`, `error-app-three-builds`, `error-app-build-beside-inherited`, `systems-grants-and-sources`, `error-ref-unresolved-grant-resource`, `error-ref-wrong-kind-grant-rdb-on-queue`, `error-ref-wrong-kind-grant-volume-on-rdb`, `error-ref-wrong-kind-source-rdb-on-document`, `error-ref-wrong-kind-grant-stream-on-other-system-queue`, `error-grant-crosses-system`, `error-runsas-other-system`, `error-duplicate-name-in-system`, `systems-duplicate-name-overlay-in-system`, `error-ref-ambiguous-heldby-bare-name`, `systems-rdb-with-search-copy`, `systems-role-grants-across-files`, `systems-document-only-lifecycle-inert`, `systems-sql-view-with-search-copy`, `systems-payload-ref-search-only-projection`, `error-ref-wrong-kind-carries-batch-on-stream` | [spec/metamodel-definitions.md](../spec/metamodel-definitions.md) (the systems vocabulary, ADR-0070: the reference facet's worked cases, including the target type list behind `@heldBy`, the closed `@residency` set, an app's one build, counting a build it inherits, the grants and their same-system rule, `@resource` on a source, one name per type within a system, a role redeclared in a second file keeping every grant, a search copy beside a SQL view leaving its columns unchecked, a lifecycle that stays inert when its entity has no relational source, and a projection kept only in a search index still serving as a template payload) |
| `reporting-*`, `error-dimension-*`, `error-measure-*`, `error-ratio-*`, `error-segment-*`, `error-report-*`, `error-relative-date-*` | [features/reporting.md](features/reporting.md) (the `dimension` / `measure` / `segment` / `object.report` vocabulary and its load-time rules; design in the [FR-044 spec](superpowers/specs/2026-10-02-fr-044-core-reporting-design.md)) |
| `systems-api-eventing-batch`, `error-api-export-available-by-weekly-no-day`, `error-api-binding-file-unknown-placeholder`, `error-api-event-under-operational`, `error-api-event-key-not-a-field`, `error-api-binding-file-format-fixed-width`, `error-api-export-frequency-unknown` | [features/business-rules.md](features/business-rules.md) ("Eventing and batch APIs": `api.eventing` and `api.batch`, their operations and bindings, what a resource carries and an app provides, and the `@availableBy` and `@fileName` rules D1 and D2, and the event `@key` rule D3) |
| `rules-*`, `error-rules-*` | [features/business-rules.md](features/business-rules.md) (operations, permission names and lifecycles: the vocabulary and its load-time rules, ADR-0066; the `verify` gate has its own corpus, `rules-check-conformance/`) |
| `provider-extension-*`, `provider-custom-vocabulary-*` | [features/extending-with-providers.md](features/extending-with-providers.md) (a project's own provider: a new subtype plus attributes on an existing type load with it and are refused without it, every port writing the provider in its own language) |
| `error-packs-left-out-*` | [features/extending-with-providers.md](features/extending-with-providers.md) ([Where vocabulary lives](features/extending-with-providers.md#where-vocabulary-lives): a model that uses a left-out pack's type fails to load, naming the unknown type or subtype) |
| `object-collection-name` | [features/migrations/physical-naming.md](features/migrations/physical-naming.md) (`@collectionName` and the `collections` pluralizer) |
| `group-*`, `error-group-*`, `error-action-confirm-*`, `no-groups-unchanged` | [spec/decisions/ADR-0075-view-groups.md](../spec/decisions/ADR-0075-view-groups.md) (named view groups `group.views`, field/view/relationship/section/action/place entries, `@confirm` on actions, validators under `view.*`, inheritance via `extends`, load checks including `ERR_GROUP_VIEW_AMBIGUOUS` and `ERR_GROUP_NESTING_CYCLE`, coexistence with custom app vocabulary, and 1.3.6 canonical byte-identity when no groups are declared) |
| `renamed-from-*`, `error-renamed-from-*`, `error-former-name-*` | [spec/decisions/ADR-0076-renamed-from.md](../spec/decisions/ADR-0076-renamed-from.md) (`@renamedFrom` on a field, an object and an inherited field, two old names in one string, a project's own marked attribute as a key, the five load checks, and the new name in an error that quotes an old one) |
| `place-*`, `error-place-unresolved` | [fixtures/screen-map-conformance/README.md](../fixtures/screen-map-conformance/README.md) (written `place.page` screens and nested steps, `@opens` on `place.page` / `view.hotlink` / `operation.command` / `transition.action`, place-name entries in `group.views` with object-member precedence, and `ERR_PLACE_UNRESOLVED`) |
| `smoke-empty-metadata` | [features/entities.md](features/entities.md) |

### `fixtures/yaml-conformance/` (25)

All 25 fixtures → [features/yaml-authoring.md](features/yaml-authoring.md). The corpus
splits into 17 happy-path fixtures (sigil-free attrs, array suffix, anchor/alias,
block scalars, mixed bare-and-prefixed, quoted leading zero, an overlay declared
before its base in one file, parent-relative and root-escape `ref`s, a bare `of`
on a reporting measure, etc.) and 8 `error-yaml-*` fixtures that pin the
YAML 1.1 coercion guards (bool / null / hex in string contexts; bool in int and
string-array contexts; numeric in enum contexts), reserved-as-attr, and a nested
object in a map attribute.

### `fixtures/render-conformance/` (26)

All 26 fixtures → [features/templates-and-payloads.md](features/templates-and-payloads.md)
(render engine output section). 5 are end-to-end shape and escape examples (prompt / email /
spreadsheet / CSV-injection escape / CSV numeric-literal exemption); 19 pin Mustache-engine
semantics — dotted-path lookup (including a shadowed prefix and a list's `length`), parent-context fallthrough, falsy/empty-array/zero section behavior,
inverted sections, nested partials, a comment tag beside a partial, standalone-tag whitespace
stripping (including two standalone tags in a row, a standalone tag at the end of the file and an
indented standalone tag, which shared docs templates rely on), raw-HTML bypass, trailing-newline preservation, unicode multibyte handling, the derived
`has` accessor, and the `-last` list-separator accessor. 2 are error cases: a fixture
that must refuse carries `expected-error.txt` in place of `expected.txt`, holding the error text
the render must raise (`render verify failed: ERR_VAR_NOT_ON_PAYLOAD (<name>)`). Every port that runs
this corpus reads that convention; every port requires it to appear in the raised message (Python's jinja runner compares it exactly).

Every port renders every case byte-identical to the shared baseline (the TypeScript renderer on
mustache.js). The C# and Rust runners keep a drift ledger, empty today: a case an engine reads
differently is ledgered rather than skipped, and asserted to STILL differ, so the ledger only
shrinks. C# resolves a dotted name whole against each context through Stubble's value getters;
the Rust crate renders with its own Mustache engine, which follows the baseline's name lookup,
truthiness and whitespace rules.

### `fixtures/jinja-render-conformance/` (16) and `fixtures/jinja-verify-conformance/` (31)

Both → [features/templates-and-payloads.md](features/templates-and-payloads.md) (Jinja
templates section, [ADR-0061](../spec/decisions/ADR-0061-per-port-template-engines.md)). Run by
Python (jinja2) and TypeScript (nunjucks) only; Java, Kotlin and C# refuse a Jinja body with
`ERR_TEMPLATE_ENGINE_UNSUPPORTED` instead. The render corpus holds 13 output cases and 3 error
cases (an include cycle, an unresolved include and a missing variable), each with the same
Mustache-path message.
The verify corpus reuses `verify-conformance/`'s `payload.json` field-tree shape; an
`ERR_TEMPLATE_SYNTAX` finding's path is the parser's own message, so runners compare it as
empty.

### `fixtures/verify-conformance/` (45)

All 45 fixtures → [features/migrations-and-drift.md](features/migrations-and-drift.md)
(template drift section — `Renderer.verify`). A node of a fixture's `payload.json` field tree
may carry `"isArray": true`; with `fields` it is a list of objects, without it a list of
scalars. The six `verify-positional-accessor-*` cases pin where `-last` is available.

### `fixtures/persistence-conformance/` (76 — 62 query + 14 migration)

- `migrations/*` (14) → [features/migrations-and-drift.md](features/migrations-and-drift.md) (schema migration section)
- `queries/*` (62) → [features/source-kinds.md](features/source-kinds.md) (query semantics against `source.rdb`)

**Engines beyond Postgres (FR-044 reports, decimals).** The twenty-four `queries/report-*.yaml`
scenarios also run on SQLite and MySQL 8.4 in every port, and on D1's local runtime in
TypeScript (no cloud account). A scenario that declares `engines:` runs on exactly those engines
(`decimal-exact-15`, `roundtrip-int-enum-array` and `roundtrip-db-default` on all four, `decimal-exact`, `guarded-update` and `update-many` on Postgres and MySQL). Java reads SQLite
through OMDB's `SQLiteDriver`, and Python through `SqliteDriver` (`sqlite3`) and `MySqlDriver`
(PyMySQL). Each engine executes an artifact
TypeScript produced (`canonical/schema.sqlite.sql` from `meta migrate --dialect sqlite`;
`canonical/schema.mysql.sql` from the adopter-written tables plus `buildReportViews`), held
equal to its generator by a test, so no port writes view SQL. The `expect` blocks stay the
Postgres wire ones; engine spelling is normalised on the actual side only (a SQLite ratio is a
REAL, a MySQL `DECIMAL` keeps its scale, a MySQL `DATETIME` is the UTC wall clock), and
`report-relative-date` carries a per-engine seed (`seed-data-engine`). `op: relate` and the
write ops stay Postgres-only. See [features/reporting.md](features/reporting.md#what-the-corpus-gates).

### `fixtures/api-contract-conformance/` (307)

All 305 scenarios → [features/api-contract.md](features/api-contract.md) (cross-port
REST API URL grammar + JSON wire format). Verifies every backend's emitted CRUD
routes answer identically over HTTP — list / get / create / patch+put / delete,
plus pagination (`limit`/`offset`), sort (`sort=field:dir`), the `withCount=1`
envelope, the `not_found` / `invalid_sort` error envelopes, and the 201 / 204
status codes.

The corpus also covers the 9 cross-port filter operators (`eq`, `ne`, `gt`,
`gte`, `lt`, `lte`, `in`, `like`, `isNull`) plus the implicit-AND combinator
and 2 error shapes (`invalid_filter_field` / `invalid_filter_op`) under the
URL grammar `?filter[<field>][<op>]=<value>` (FR-009). On top of the 35 core
scenarios (among them the write-input rules: server-owned keys dropped, an undeclared key
refused under the default `api.unknownFields: reject`, and every validation issue listed)
the corpus carries nineteen sub-corpora — `declared-sort/` (2, over the root model: a list that sorts only on the fields marked sortable; generated lane, all six ports: TypeScript and Rust as shipped, C# with `RoutesSort.Declared`, Java and Kotlin with `listSort=declared`, Python with `sort="declared"`), `request-key-filters/` (6: unmarked single-field primary keys and to-many back-references accept `eq` and `in` only, while other operators answer `400 invalid_filter_op` and ordinary unmarked references and credentials stay `400 invalid_filter_field`, with TPH routes answering strictly for their own entity; generated lane, all six ports), `tph/` (15, single-table
inheritance; a subtype decimal filters and refuses extra digits, and the input rules hold over
the whole hierarchy), `m2m/` (13 — 7 plain, 5 gating TPH x M:N together, the combination
each corpus alone could not reach, and 1 pinning the collection-URL spelling),
`jsonb/` (6, typed value-object columns; numbers inside them: a double stays a JSON number, a decimal is the canonical string; an undeclared member inside a value object is dropped),
`write-through/` (2, table-write + view-read entities), `extended/` (5, an entity that extends another saved entity and adds only a read view: both objects are created, read, changed and deleted over the one table, and the field the view adds is read-only), `groups/` (5, ADR-0075 reserved `create`/`update` view groups and view validators: fields outside the active group silently dropped while undeclared keys follow `api.unknownFields`, create/update view validators refusing invalid input, validators in non-reserved groups such as `review` not refusing on the server, inherited groups across abstract base and write-through extended objects, and objects without groups unchanged; generated lane, all six ports wired), `secret-fields/` (4, #484: a `@formExclude` or credential `@secret: true` / deprecated `view.password` field is ignored on create, PATCH and PUT, a credential is never returned, and a credential marked `@filterable` or `@sortable` is still on neither allowlist, so a filter or sort naming it is a 400; the `tph/` sub-directory is a TPH hierarchy whose subtypes share a column one of them marks as a credential, which is on no allowlist of the base or either subtype), `enum-default/` (3, a create that omits a `field.enum` with `@default` stores the default, a supplied value is kept, and an explicit null stores NULL), `projection/` (14, a
read-only view answers reads and refuses writes with 405; a projection with no declared
identity has no item route; a projection keyed on a field not named `id` is addressed by
it, whether its identity names `@fields` or derives them; decimal and float fields filter), `decimal/` (11, ADR-0019 Amendment 1: a decimal, array element and undeclared-precision column included, is one
canonical string, read exactly, filtered exactly and refused past its declared digits), `duration/` (2, a
`field.duration` under `"wire": { "durations": "iso" }` is one canonical ISO-8601 string, refused
in a calendar or clock spelling, and filtered and sorted as a span on every engine), `api-settings/` (8,
the project's `api` block: `api.pagination`'s default page, `limit_too_large` cap and refused
negative `limit`, an empty page for `limit=0`, and
`api.unknownFields: drop`), `rules/` (19, ADR-0066 through a generated service: derived and declared commands, a query, permission points, the three 409 codes, a declared error and a refusal rolling back, under the default settings and three `rules.*` variants; generated lane, TypeScript and Rust; the other ports from their 1.3.0 service work), `operations/` (12, ADR-0066 §1 declared operations as thin shells over a hand-written body: a command and a query at their `binding.rest` and at a derived path, input from the body or the query string, a keyed operation's key from the path, a command over a list of keys at the many-rows address and all or nothing, `unknown_fields` and `validation` before the permission point, `401 unauthenticated` / `403 forbidden`, a declared error as 409 204 for no output, and an entity answer that leaves out its `@secret` member; generated lane, TypeScript, Java, Kotlin, Python, C# and Rust), `tenant/` (30, ADR-0072: every generated read and write of a tenant's row carries the tenant of the signed-in actor; generated lane, TypeScript), `guarded/` (12, ADR-0066 Amendment 1 and ADR-0067 §7 derived CRUD permission points under `api.guard: required` and the 401 `unauthenticated` / 403 `forbidden` contract across entity verbs including PUT, M:N traversal target `list`, projection and report reads with 405 before permission on writes, and TPH base and subtype verbs; generated lane, all six ports wired), `list-query/` (31, the REST standard's list handling against a real store: search ignores case and `like` does not, backslash escaping of `%`, `_`, and `\` in `like` including escaped leading `%`, `filter[or]`/`filter[and]`, the nesting cap, bare fields, a leading `%`, value formats, a default page of 50, paging past 50, multi-key sort with identity tie-break, undeclared `@textSortCase` refusal, `withMore=1`, keyset cursor `withNext=1`/`after=<marker>` including nulls and concurrent mutations, entity `?format=csv`, and the `invalid_json`, `invalid_id`, `pagination.invalid_value` and `constraint_violation` refusals; generated lane, all six ports), `text-sort-case/` (7, collation-independent `:insensitive` and `:sensitive` text sorting declared via `layout.dataGrid @textSortCase`, multi-key sorts, keyset cursors with nulls, and refusals on undeclared modes, non-text columns, and unmarked columns under declared-only sort; generated lane, all six ports on real PostgreSQL non-C collation and SQLite, plus MySQL 8.4 in TypeScript, C#, Java, Kotlin, and Python) and `report/` (37,
FR-044: a view-backed `object.report` is listed, filtered, sorted and paged on
its derived fields, answers `POST` with 405 and mounts no `/{id}`; a `@spine` report keeps
a row with no facts, and a measure with `@default` filters and sorts as its default). The 5 ports with
a reference lane — TS, Java, Kotlin, C#, Python — run it in BOTH lanes: a hand-rolled reference server and
the port's own GENERATED API artifact booted over HTTP. Rust runs the generated lane alone
(see the matrix row above): a hand-rolled server would answer every scenario by construction, and
what is under test is the generator. `write-through/`, `extended/`,
`secret-fields/`, `enum-default/`, `projection/`, `decimal/`, `duration/`, `report/` and `key-types/` (12: list, get, 404, create, patch and delete for a client-assigned `field.uuid`, a natural `field.string` and a `field.int` primary key) run the generated lane only, on all five ports (Rust runs four of them, `write-through/`, `extended/`, `secret-fields/` and `key-types/`; the rest are on its runner's ledger): what
they test is whether a port's generator emits the routes. The `report/` sub-corpus is the one
that reads real views, so it runs full stack on Postgres, SQLite and MySQL
(`report/schema.sqlite.sql`, `report/schema.mysql.sql`, both TypeScript-produced) in every
port, and on D1's local runtime in TypeScript. The `decimal/` sub-corpus does the same over
decimal columns.

### `fixtures/source-resolution-conformance/` (30 cases)

All 30 cases → [features/metadata-sources.md](features/metadata-sources.md) (how a
declared `sources` set resolves to a file list). Companion to
`scope-conformance/` below — `sources` decides which files are read, `scope`
filters what is emitted from them. The corpus is file-shaped: one committed
`cases.json`, read directly by every port's runner, with no per-port fixture
and no ledger.

It pins the resolved file **SET** for a declared `sources` list — the default
directory, replacement-not-merge, the relative-path base (the directory
HOLDING `.metaobjects/`, never the process cwd), recursive directory walking,
case-insensitive extension matching, union-with-de-duplication, and every
error condition (an unresolvable path, an unsupported `resource`/`package`
kind, and a malformed config — `"expectError": true` pins only that
resolution RAISES, since which error code it raises with is deliberately NOT
a cross-port contract; see the corpus README). **All five CLI surfaces run
it** — TypeScript (the reference implementation), C#, Python, Java (Kotlin
inherits it, since Kotlin has no CLI entry point of its own and runs through
the same Maven plugin as Java), and Rust (`cargo meta`):
`server/typescript/packages/sdk/test/source-resolution-conformance.test.ts`,
`server/csharp/MetaObjects.Conformance.Tests/SourceResolutionConformanceTests.cs`,
`server/python/tests/conformance/test_source_resolution_conformance.py`,
`server/java/metadata/src/test/java/com/metaobjects/config/SourceResolutionConformanceTest.java`,
and `server/rust/metaobjects/tests/source_resolution_conformance.rs`.

### `fixtures/reference-source-conformance/` (6 cases)

All 6 cases → [features/metadata-sources.md](features/metadata-sources.md#reference-sources--loaded-to-resolve-against-never-generated).
A `sources` entry with `"reference": true` loads its files into the same tree, so a
prompt's `@responseRef` resolves against them, and its nodes are excluded from every
generator. The corpus pins the reference-node SET (every declaring file a reference file;
an ordinary declaration or an ordinary spec reaching the same file wins) and the refusal of
a reference-only template (`ERR_REFERENCE_SOURCE_TEMPLATE`). Runners:
`server/typescript/packages/sdk/test/reference-source-conformance.test.ts`, C#
`ReferenceSourceConformanceTests`, Java `ReferenceSourceConformanceTest` (Kotlin through the
same loader), Python `test_reference_source_conformance.py` and Rust
`metaobjects/tests/reference_source_conformance.rs`. That codegen emits no type for a
reference node while a local prompt's parser still emits is proven by a per-port codegen test
(TypeScript, C#, Java, Kotlin and Python; Rust, which emits no prompt code, proves the exclusion alone).

### `fixtures/response-verify-conformance/` (7 cases)

All 7 cases → [features/templates-and-payloads.md](features/templates-and-payloads.md#drift-detection-verify).
What the template gate reports about a prompt's reply: `ERR_RESPONSE_UNRESOLVED` and, for an
xml prompt, `ERR_RESPONSE_TAG_UNDECLARED`. Run by TypeScript, C#, Java (Kotlin through the
same Maven goal), Python and Rust (`server/rust/metaobjects-cli/tests/response_verify_conformance.rs`).

### `fixtures/scope-conformance/` (10 cases)

All 10 cases → [features/metadata-sources.md](features/metadata-sources.md) (the
`scope` pattern grammar). The corpus is file-shaped: one committed `cases.json`,
read directly by every port's runner, with no per-port fixture and no ledger.

It pins the semantics of a consumer's `include`/`exclude` scope over
fully-qualified names — **`*` matches within one `::` segment and never crosses
it; a segment that is exactly `**` matches one or more whole segments (so
`acme::**` does not match the bare `acme`); every other character is literal,
regex metacharacters included; an absent or empty `include` means everything;
multiple `include` patterns are a union and `exclude` is applied after it; and
matching is case-sensitive.** These are exactly the rules four independent
implementations would otherwise each get slightly wrong — the failure mode that
produced the cross-port `LIKE`/`ILIKE` divergence fixed in 0.21.6.

**TypeScript, Java, Kotlin, C#, Python and Rust run it.** The reference implementation is
[`server/typescript/packages/metadata/src/scope.ts`](../server/typescript/packages/metadata/src/scope.ts)
(`compilePattern` / `compileScope` / `matchesScope`; `@metaobjectsdev/sdk` re-exports
it unchanged, since it moved there from `sdk` when FR-023 needed it from
`codegen-ts` without a `sdk` dependency), and the corpus was authored against it.
Python's port (`server/python/src/metaobjects/scope.py`, `matches_scope` using
`re.fullmatch`) runs the same corpus. Java's (`com.metaobjects.config.Scope`, run by
`ScopeConformanceTest`) matches with `Matcher.matches()` and splits patterns with a
`-1` limit, because `String.split` would otherwise drop a trailing empty segment and
let `acme::` compile instead of failing. C#'s (`MetaObjects.Config.Scope`, run by
`ScopeConformanceTests`) anchors with `\A…\z` rather than `^…$`, since .NET's `$`
also matches before a trailing newline. Rust's (`metaobjects::scope`, run by
`tests/scope_conformance.rs`) matches segment by segment with no regular expression,
and its unit tests pin the invalid-pattern refusals. Kotlin has no runner of its own: it inherits
the Java loader. Each of those two guards is pinned by a test beside the corpus, since
the corpus asserts matches only and carries no invalid-pattern case.

### `fixtures/dependency-conformance/` (55 cases + 32 transport cases)

All 55 cases → [features/metadata-dependencies.md](features/metadata-dependencies.md)
(declaring a dependency, `meta deps sync`, the committed snapshot + lock, default
exclusion of imported metadata, reached dependency value objects, overlay/extends across the boundary, every load-
and resolution-time failure, the upstream check, and which imported requirements are the
project's own ledger, and which operations the business-rules gate judges). File-shaped like `scope-conformance/` above: one committed `cases.json`,
no per-port fixture. The corpus has six arms:

- **Resolution (44 cases).** Every case's `expectFiles`/`expectImported`/`expectSelected`/
  `expectMigrateGoverned`/`expectLoadError` assertions. **TypeScript (the reference
  implementation), Python, Java, C# and Rust all run all 44, identically**, with no exemption. The two
  overlay cases that need a view child as incidental content use `view.currency` (the one
  concrete `view.*` subtype registered cross-port), not `view.text` — a prior revision used
  `view.text`, which Python did not register then, and carried a since-discharged allowlist
  for it. Kotlin inherits the Java run through the same loader and Maven plugin.
- **Ledger (7 of the resolution cases, `expectLedger` / `expectCoverageMeasured`).** Which loaded
  requirements are this project's ledger (its own, plus a dependency's only when
  `requirements.inherit` names the dependency's package) with each one's effective `@status`, and
  whether object coverage is measured (never by an imported requirement). Each port asserts it
  through its requirement gate's scan and again through its requirement-tests walk: TypeScript in
  `cli/test/dependency-ledger-conformance.test.ts`, the other ports in their resolution runner.
  Rust asserts the ledger through `metaobjects::requirement_check::scan_requirements` in
  `tests/dependency_conformance.rs` (matching its requirement gate).
  An eighth case refuses a new requirement declared into a dependency's package
  (`ERR_DEPENDENCY_PACKAGE_NOT_OWNED`) before merge.
- **Rules (1 of the resolution cases, `expectRules`).** The business-rules gate (ADR-0066) over a
  project that loads a dependency, under `rules.permissions.names: require`: a dependency's
  operation and derived commands are the publisher's contract and are never reported, while the
  project's own with the same missing `@permission` still are. TypeScript runs it in
  `cli/test/dependency-rules-conformance.test.ts`, the other ports, Rust included, in their
  resolution runner.
- **Codegen (3 of the resolution cases, `expectGenerated` / `expectNotGenerated` /
  `expectGenerateError`).** An own entity holding a dependency's `object.value` (transitively
  through nested value objects and shared enums): under the default scope the reached value
  objects and their shared enums are generated and compile while unreached value objects and
  dependency entities are left out; when `scope.exclude` rules out a reached dependency value
  object, generation stops naming the field, value object and `scope.exclude`; when
  `scope.include` names the package, all of it is generated and compiles. Run in all six ports
  with a real compile/type-check proof: TypeScript
  (`cli/test/dependency-codegen-conformance.test.ts`), C# (`DependencyCodegenTests`), Java
  (`DependencyImportExclusionTest`), Kotlin (`KotlinDependencyImportExclusionTest`), Python
  (`tests/codegen/test_cli_dependencies.py`) and Rust
  (`metaobjects-codegen/tests/imported_nodes.rs`).
- **Check (11 cases, `expectCheck`).** For each declared dependency, `current`, `drifted` or
  `unresolved` (a missing path, a bad manifest, a hash mismatch, or not yet in the lock). Run
  by TypeScript, in `cli/test/dependency-check-conformance.test.ts`, by Java in
  `DependencyCheckConformanceTest` (the engine behind `metaobjects:verify -Dmeta.verify.mode=deps`;
  Kotlin runs the same goal), by **Python**, in `tests/conformance/test_dependency_conformance.py`
  (`metaobjects deps check` and `verify --deps`), by **C#**, in `DependencyConformanceTests`
  (`dotnet meta verify --deps`), and by **Rust**, in `tests/dependency_conformance.rs`
  (`cargo meta verify --deps`). The arm exists so that each port's check is written against the
  same edge cases (FR-023 Phase 2, #482, shipped).
- **Transport (32 cases, `transport-cases.json`).** The `npm`, `python`, `maven` and `nuget` transports
  `meta deps sync` uses to find an installed package: npm packages under a temp `node_modules`, Python
  packages on a temp import path, jars in a temp local Maven repository, packages in a temp NuGet cache,
  the directory each resolves to, the exact lock written, and each refusal. Run by
  Node only, in `cli/test/dependency-transport-conformance.test.ts`, because Node `meta deps sync` is
  the only writer of snapshots and the lock. `cases.json` also carries an `npm`, a `python`, a `maven` and a `nuget`
  dependency loading from their committed snapshot with nothing installed, which every port runs.

**C#** (S6 of FR-023 Phase 2) runs the resolution arm on two rungs of the source ladder: the
neutral one (`Resolve(null, dir)`), and the explicit metadata directory a
`dotnet meta gen <metadataDir>` takes, where the case has one. Its runner is
`DependencyConformanceTests`; it runs the 11 check cases through `DependencyResolver.CheckDependencies`
(S7) and skips the transport cases (C# never syncs).

### `fixtures/shared-model-conformance/` (15 cases)

→ [features/metadata-dependencies.md](features/metadata-dependencies.md) (the publisher's
`sharedModelFile()`). A source tree under `source/`, plus `files` / `include` / `exclude` /
`version` / `requirements`, must produce **exactly** the pinned artifact and manifest bytes (nine
cases), or be refused for the pinned reason (six: an empty selection, a requirement alone
without `requirements`, a requirement claiming a node outside the selection, a reference or
`extends` outside the selection with the `referrer → target` pairs named, and vocabulary only a
consumer provider registers). `template.*` nodes are always dropped and `requirement.*` nodes
unless `requirements` is set, and the order of `files` does not change the bytes. The manifest goldens carry the token `@@METAMODEL_VERSION@@` where
the manifest records the toolchain's `metamodelVersion`, so they do not move with it.

**TypeScript runs all 15**, in `codegen-ts/test/shared-model-conformance.test.ts`. **Python runs
all 15**, in `tests/conformance/test_shared_model_conformance.py`, against `metaobjects.shared_model`,
the engine its `shared-model` generator calls.
**Java runs all 15**, in `metadata`'s `SharedModelConformanceTest` against the `SharedModel` engine
the `shared-model` generator calls; **Kotlin** runs through that same engine and Maven goals and adds
only `KotlinSharedModelGeneratorTest`. **C# runs all 15**, in `SharedModelConformanceTests`.
**Rust runs all 15**, in `metaobjects/tests/shared_model_conformance.rs`, against
`metaobjects::shared_model`, the engine its `shared-model` generator calls; the codegen crate's
`tests/shared_model.rs` pins that the generator publishes the same bytes through the run engine.

> **ADR-0055 (deferred overlay application) — SHIPPED in every port.** The nine cases added
> for it (`overlay-mixed-file-base-in-later-file`, `overlay-mixed-file-base-in-earlier-file`,
> `overlay-same-file-before-base`, `overlay-nested-under-plain-parent-base-later`,
> `overlay-applies-after-all-plain-declarations`, `overlay-two-overlays-source-order`,
> `error-overlay-no-target`, `error-overlay-no-target-nested`, and the YAML twin
> `yaml-overlay-before-base-same-file`) are green on TypeScript, C#, Java, Kotlin (via the JVM
> loader) and Python, with **no entry in any expected-failures ledger** — they ran rather than
> being excused. The fixtures were committed while three ports were still red, and the red was
> recorded here rather than in a ledger, because ledgering a fixture the design intends to pass
> is how a port quietly stays behind.

### `fixtures/systems-conformance/` (6 repositories, 7 publishes, 53 cases: 24 `load`, 27 `verify`, 2 `rules`)

→ [features/metadata-dependencies.md](features/metadata-dependencies.md) and
[ADR-0070](../spec/decisions/ADR-0070-systems-estates-and-apis.md). One fictional carrier, Quillhaven,
and the companies around it: six repositories of systems and contracts under `quillhaven/repos/`,
each with its own `.metaobjects/config.json`, committed dependency snapshots and lock. A port runs
five arms. **Publish**: each `publish.json` entry, built by the port's shared-model engine from its
own repository alone, is byte-identical to the snapshot every consumer committed, and to the lock
entry that pins it; the three contract packages (`…::api`) publish from their own file with nothing
beside them. **Reader**: each repository loads from its own root with only its own dependencies, to
`expected/<repo>.canonical.json`. **Packages**: each package, cut from every root that loads it,
is `expected/packages/<package>.json`, byte for byte. **Rules**: each repository raises no `error`
finding from the model rules `verify` runs, matches the pinned baseline advisories in
`expected/base-findings.json`, and raises no finding from the business-rules gate (ADR-0066) under
its own `rules` and `verify` settings. **Cases**: `cases.json` applies one change to
one repository and names the code the load raises, or the canonical form it still produces (the
stub of a company that publishes nothing gives way to that company's own package with no reference
changed), or, for a `"verify"` case, every finding the core systems rules raise (ADR-0070
Amendment 5: one provider per API, one carrier per eventing or batch API, the extract chain, the
schedule against its promise, and the `security` rules: `ERR_CLIENT_STORE_GRANT`,
`WARN_SERVICE_RUNS_AS_OWNER`, `WARN_CREDENTIAL_SHARED`, `WARN_GRANT_ALL_OPERATIONS`), or, for a
`"rules"` case, every finding the business-rules gate raises
under the repository's settings (a derived permission name under `require`, an unreachable state under
`error`). A case marked `knownGap` is one the design asks for and main does not do yet; a runner skips it and reports why. The estate half (locations, environments, deployments) is in the delivery pack, TypeScript
only (ADR-0069), and so is its rule `WARN_ADOPTED_KEY_UNNAMED`. Format:
[the corpus README](../fixtures/systems-conformance/README.md).

**TypeScript runs all of it**, in `cli/test/systems-conformance.test.ts`. C# runs the rules arm and
the `"verify"` and `"rules"` cases (`MetaObjects.Conformance.Tests/SystemsRulesConformanceTests.cs`); its runner
for the rest is planned (F1-cs). Java does the same
(`metadata/src/test/java/com/metaobjects/conformance/SystemsRulesConformanceTest.java`; Kotlin runs
the same `metaobjects:verify` goal); its runner for the rest is planned (F1-java). So does Python
(`server/python/tests/conformance/test_systems_rules_conformance.py`); its runner for the rest is
planned (F1-py). So does Rust
(`server/rust/metaobjects-codegen/tests/systems_rules_conformance.rs`); its runner for the rest is
planned (F1-rs).

### `fixtures/naming-conformance/` (8 cases + 23 collection segments)

`collection-segments.json` (23 cases) pins the REST collection segment from an object's
`@collectionName` and the project's `naming.collections` pluralizer; every port runs it (see the
corpus README). It holds segment cases only. The collection-name clash refusal
(`ERR_COLLECTION_NAME_COLLISION`, two objects mounting one collection) is not in it: each port
gates the refusal with its own unit tests, which run the corpus's `collisionCases` pairs where
the README's runner table says so. Kotlin has no refusal of its own (the Maven goal runs the
shared JVM `RouteNaming` one before the Kotlin generators), and
`codegen-kotlin`'s `KotlinRouteNamingTest` checks it refuses a model the Kotlin facade loads,
for coinciding plurals and for a declared `@collectionName` that repeats another's segment. The pluralize cases:

All 8 cases → the already-plural pluralize fix (CHANGELOG `## [1.0.13]`):
an entity whose name is already a plural noun (`Stats`, `Settings`, `Series`)
used to get double-pluralized (`ProgramPurchaseStats` → `ProgramPurchaseStatses`)
in every port's REST collection path, generated hook/query/finder/list names,
and DbSet/collection names. File-shaped like `scope-conformance/` above: one
committed `already-plural-pluralize.json`, read directly by every port's
naming unit-test file, no per-port fixture, no ledger.

Each case carries BOTH axes the fix touches: `apiPlural` (the API/code-surface
pluralizer every generator-facing use now gets) and `legacyPlural` (the
FROZEN default-physical-table-name pluralizer, deliberately NOT fixed, so an
adopter's live database never sees a proposed rename). Three already-plural
cases (`Stats`, `Settings`, `Series`) prove the two axes now DIVERGE; three
look-alike cases (`Status`, `Address`, `Alias` — each ends in "...s" preceded
by one of the excluded letters s/u/i/a) prove both axes stay IDENTICAL to the
pre-fix behavior; two baseline cases (`Category`, `Box`) don't end in "s" at
all before pluralizing and are untouched by either axis.

No HTTP server, no database — this corpus is a pure function check. The
*route-spelling* half of the general pluralization rule is additionally
gated end-to-end over HTTP by
[`fixtures/api-contract-conformance/m2m/scenarios/route-spelling-multiword-collection.yaml`](../fixtures/api-contract-conformance/m2m/scenarios/route-spelling-multiword-collection.yaml)
(the `PostCategory` multi-word/consonant-y scenario, predating this fix); the
default-physical-table-name axis has no HTTP-observable surface at all, so it
can only be proven at the pluralizer-function level, which is what this
corpus does for both axes in one data file.

**All six ports run it** (Kotlin inherits, since `KotlinNaming.collectionSegment`
delegates to the same `RouteNaming.pluralize` Java runs):
`server/typescript/packages/metadata/test/naming.test.ts`,
`server/csharp/MetaObjects.Codegen.Tests/CSharpNamingTests.cs`,
`server/java/codegen-base/src/test/java/com/metaobjects/generator/util/RouteNamingTest.java`
+ `server/java/metadata/src/test/java/com/metaobjects/source/Fr016SourcePhysicalNameTest.java`
(API-surface and frozen-legacy halves split across the two modules that already
own those two functions),
`server/python/tests/codegen/test_route_path_naming.py` +
`server/python/tests/unit/test_fr016_source_name_and_kind_aliases.py` (same split), and
`server/rust/metaobjects/tests/naming_conformance.rs`.

### `fixtures/requirement-check-conformance/` (67 cases)

All 67 cases → [features/requirements.md](features/requirements.md) ("The gate in every
port"). Each case is a directory: `input/` metadata, an optional `options.json`
(`libraries`, `providers`, `requireImplementers`, `requireVerified`, `results`, `verify`) and an
`expected.json` holding the gate's diagnostics
(severity, code, requirement path, message text) and the ledger summary, or `null` for a
model with no requirement. The expectations are written from the TypeScript reference and
a port that disagrees with one is wrong. The case list, and what each pins, is in the
[corpus README](../fixtures/requirement-check-conformance/README.md).

**Every port's `verify` is held to it:**
`server/typescript/packages/cli/test/requirement-check-conformance.test.ts`,
`server/python/tests/conformance/test_requirement_check_conformance.py`,
`server/java/metadata/src/test/java/com/metaobjects/conformance/RequirementCheckConformanceTest.java`
(Kotlin inherits it, through the shared Maven goal),
`server/csharp/MetaObjects.Conformance.Tests/RequirementCheckConformanceTests.cs` and
`server/rust/metaobjects/tests/requirement_ledger_conformance.rs`.

### `fixtures/list-query-conformance/` (126 cases)

All 126 cases → [features/api-contract.md](features/api-contract.md) ("The list query: search,
combinators and refusals", "Sort + pagination", and the bad-request responses). Each case is a raw query string, and
what it pins is the answer a list route gives before any store is reached: the parsed query
(a filter tree in neutral values, the search term and the fields it covers, up to three sort keys,
paging bounds and `withMore`/`withNext`/`after`) or the exact 400 body. With several faults in one query, it also pins which is reported
first. The allowlist is not in the fixture: a runner derives it from `meta.json` the way its
generator does, so a port that derives a different allowlist fails here. What a parsed query
matches in a store is the `list-query/` sub-corpus of `api-contract-conformance/`.

**Held to it:** all six ports — `server/typescript/packages/integration-tests/test/list-query-conformance.test.ts`
(the source of the expected answers),
`server/csharp/MetaObjects.Codegen.Tests/ListQueryConformanceTests.cs`,
`server/java/integration-tests/src/test/java/com/metaobjects/integration/api/ListQueryConformanceTest.java`,
`server/java/integration-tests-kotlin/src/test/kotlin/com/metaobjects/integration/kotlin/api/listquery/ListQueryConformanceTest.kt`,
`server/python/tests/codegen/test_list_query_conformance.py`, and
`server/rust/metaobjects-codegen/tests/list_query_conformance.rs`. The decision is
[ADR-0068](../spec/decisions/ADR-0068-list-query-cross-port-contract.md).

### `fixtures/docs-page-conformance/` (5 cases)

All 5 cases → [features/requirements.md](features/requirements.md) (the documentation
surfaces) and [features/templates-and-payloads.md](features/templates-and-payloads.md) (the
shared templates). Each case is a model under `input/` and, under `expected/`, every page it
yields (`requirements.toon`, `agent/requirements.md`, the model-only `agent/schema.md`) plus the
data each page's shared template is fed and, under `rows/`, the ledger and model-only schema
rows that data is built from (the shapes the docs site reuses). Every builder reads the docs view
alone, its `storage` section included, so no port walks the model for a page. The TypeScript
builders are the source of the expected bytes. The human `requirements.md` page is retired: the
explorer shows the ledger. The corpus README writes down what a model-only schema page contains
and what it leaves out.

**Held to it, in every port** (rows, page data, then bytes, and the set of files written):
`server/typescript/packages/cli/test/docs-page-conformance.test.ts`,
`server/csharp/MetaObjects.Codegen.Tests/DocsPageConformanceTests.cs`,
`server/java/codegen-base/src/test/java/com/metaobjects/docs/pages/DocsPageConformanceTest.java`
(Kotlin's generators call the same JVM page builder),
`server/python/tests/conformance/test_docs_page_conformance.py` and
`server/rust/metaobjects-codegen/tests/docs_page_conformance.rs`. Rust's page generators do not
apply the requirement ledger yet (RS-V2), so its pages list every requirement the view carries.

### `fixtures/agent-pages-pointer/` (3 cases)

All 3 cases → [features/cli.md](features/cli.md#agent-context-scaffold). Each case is a project
root and the section the always-on `.metaobjects/AGENTS.md` gains above `## Rules`: the agent
pages the committed `.metaobjects/.gen-state/.hashes/` record, in a fixed order, and nothing at
all when none is recorded. **Held to it:**
`server/typescript/packages/sdk/test/agent-context/agent-pages.test.ts`,
`server/python/tests/unit/test_agent_docs.py`,
`server/csharp/MetaObjects.Cli.Tests/AgentDocsCommandTests.cs`,
`server/java/maven-plugin/src/test/java/com/metaobjects/mojo/AgentDocsWriterTest.java` (Kotlin
runs the same Maven goal) and `server/rust/metaobjects-cli/tests/agent_docs.rs`. The same tests
reproduce every case of `fixtures/agent-context-conformance/` byte for byte, so each port's
`agent-docs` writes the files the TypeScript assembler writes, for any stack.

### `fixtures/requirement-test-identity-conformance/` (27 cases)

All 27 cases → [features/requirements.md](features/requirements.md) ("Generated
requirement tests and witnesses"). It pins the *identity* of every test the
`requirement-tests` generator yields from a ledger (package, path, unit, id, witness key,
status, skip state and digest), witness-key collisions, and the view a project's filter
receives, through eight named filters each port's runner implements in its own language.
It does not pin the text of a generated file, the uncovered warning, or a requirement name
outside ASCII. The case list is in the
[corpus README](../fixtures/requirement-test-identity-conformance/README.md).

**All six ports run it:**
`server/typescript/packages/codegen-ts/test/requirement-test-identity-conformance.test.ts`,
`server/java/metadata/src/test/java/com/metaobjects/conformance/RequirementTestIdentityConformanceTest.java`,
`server/python/tests/conformance/test_requirement_test_identity_conformance.py`,
`server/csharp/MetaObjects.Conformance.Tests/RequirementTestIdentityConformanceTests.cs` and
`server/rust/metaobjects/tests/requirement_test_identity_conformance.rs`.
Kotlin's identity function is the Java one; the names its generator emits are asserted by
`server/java/codegen-kotlin/src/test/kotlin/com/metaobjects/generator/kotlin/KotlinRequirementTestsGeneratorTest.kt`.

### `fixtures/security-tests-conformance/` (5 cases)

All 5 cases → [features/api-contract.md](features/api-contract.md) ("Guarded CRUD routes:
`api.guard`"). It pins the route list, per-route permission name, pagination flag, `maxLimit`,
and generated test case list (`unauthenticated`, `forbidden`, `granted`, `limit_too_large`, and
`route_inventory`) that every port's `security-tests` generator derives from a model and config.
All six ports run it: TypeScript (`security-tests-conformance.test.ts`), C#
(`SecurityTestsConformanceTests.cs`), Java/Kotlin (shared `SecurityTestsConformanceTest` on
`SecurityTestsWalk`), Python (`test_security_tests_conformance.py`), and Rust
(`security_tests_conformance.rs`, omitting `route_inventory` because axum exposes no route table).

### `fixtures/rules-check-conformance/` (17 cases)

All 17 cases → [features/business-rules.md](features/business-rules.md) ("What `verify`
reports"). Each case is a directory: `input/` metadata, an optional `options.json` (the
`rules` and `verify` blocks of `.metaobjects/config.json`, read through each port's own config
reader) and an `expected.json` holding the gate's diagnostics (severity, code, node address,
message text) and its summary counts, or `null` for a model with no operation and no
transition. The expectations are written from the TypeScript reference
(`scripts/write-requirement-corpus-expected.ts rules`). The case list is in the
[corpus README](../fixtures/rules-check-conformance/README.md).

**Every port's `verify` is held to it:**
`server/typescript/packages/cli/test/rules-check-conformance.test.ts`,
`server/csharp/MetaObjects.Conformance.Tests/RulesCheckConformanceTests.cs`,
`server/java/metadata/src/test/java/com/metaobjects/conformance/RulesCheckConformanceTest.java`
and `server/python/tests/conformance/test_rules_check_conformance.py` and
`server/rust/metaobjects/tests/rules_check_conformance.rs`. Kotlin inherits the Java
gate through the shared Maven goal.

### `fixtures/renamed-from-check-conformance/` (13 cases)

All 13 cases → [features/migrations-and-drift.md](features/migrations-and-drift.md#renames-and-populated-tables)
("Some old names no tool here changes"). Each case is `input/` metadata, an optional
`options.json` (the `rules` and `api` blocks, and a named test provider) and an `expected.json`
holding the advisories, message text included. The expectations are written from the TypeScript
reference (`scripts/write-requirement-corpus-expected.ts renames`). The case list is in the
[corpus README](../fixtures/renamed-from-check-conformance/README.md).

**Every port's `verify` is held to it:**
`server/typescript/packages/cli/test/renamed-from-check-conformance.test.ts`,
`server/csharp/MetaObjects.Conformance.Tests/RenamedFromCheckConformanceTests.cs`,
`server/java/metadata/src/test/java/com/metaobjects/conformance/RenamesCheckConformanceTest.java`,
`server/python/tests/conformance/test_renamed_from_check_conformance.py` and
`server/rust/metaobjects/tests/renamed_from_check_conformance.rs`. Kotlin inherits the Java
check through the shared Maven goal.

### `fixtures/default-expression-conformance/` (23 fields, 9 advisories)

How a port reads a field's starting value. `model.json` declares one field per case and
`expected.json` says, for each, the SQL expression or the plain value it stands for: a plain
`@default` that looks like a call (`Untitled()`), a `@dbDefault` with an argument
(`CURRENT_TIMESTAMP(3)`), and every old spelling `@default` still accepts. It also holds that
list of spellings and the text of the `WARN_DEFAULT_IS_EXPRESSION` advisory each one gets. The
load error for a field with both attributes is a `fixtures/conformance/` case, and the create that
comes back filled in is `persistence-conformance/queries/roundtrip-db-default.yaml`. See
[features/field-types.md](features/field-types.md) and the
[corpus README](../fixtures/default-expression-conformance/README.md).

### `fixtures/model-rules-conformance/` (6 cases)

The hook, not any rule: a provider registers whole-model rules (`TypeRegistry.registerModelRule`),
`verify` runs each once over the loaded model and reports its findings at `error` or `warn`, and a
rule that throws or returns a finding with an unknown severity becomes `ERR_MODEL_RULE_FAILED`. Each case is a
directory: `input/` metadata, an `options.json` naming rules from the README's probe catalogue and
the provider each registers under, and an `expected.json` holding the diagnostics (severity, code,
address, message text) and the summary counts, or `null` when no rule is registered. The
expectations are hand-written; the contract, the probe rules and the case list are in the
[corpus README](../fixtures/model-rules-conformance/README.md).

TypeScript (`server/typescript/packages/cli/test/model-rules-conformance.test.ts`), C#
(`server/csharp/MetaObjects.Conformance.Tests/ModelRulesConformanceTests.cs`), Java
(`server/java/metadata/src/test/java/com/metaobjects/conformance/ModelRulesConformanceTest.java`;
Kotlin runs the same `metaobjects:verify` goal), Python
(`server/python/tests/conformance/test_model_rules_conformance.py`) and Rust
(`server/rust/metaobjects/tests/model_rules_conformance.rs`) have the hook. The format names
nothing language-specific.

### `fixtures/hidden-field-writable-conformance/` (5 cases)

→ [features/cli.md](features/cli.md#verify--drift-detection). Each case is a model under `input/`
and an `expected.json` listing the `WARN_HIDDEN_FIELD_WRITABLE` advisories `verify` emits when a
`view.hidden` field on a concrete writable entity is still accepted by the generated API on write
(and an empty array when `@formExclude`, `@mutability: "readOnly"`, `@autoSet`, or a read-only
projection excludes it from writes). TypeScript only (`view.hidden` is TypeScript-only), run in
`server/typescript/packages/cli/test/verify-hidden-field-writable.test.ts`.

### `fixtures/cube-model/` (46 cases)

All 46 cases and the canonical golden → [features/cube-export.md](features/cube-export.md).
Each case is the smallest model for one mapping rule (an entity's cube, a join, an alias cube, a
dimension type, a measure, a measure's `@default`, a segment, a relative date, a rollup, a
`@spine` report's Cube view, the escaping rules) or for one
`ERR_CUBE_*` refusal, and holds exactly one of an expected file tree and an expected error
message. The case list, with the rule each pins, is the
[corpus README](../fixtures/cube-model/README.md).

**One port runs it:** TypeScript, in
`server/typescript/packages/codegen-ts/test/cube/cube-model-corpus.test.ts`. The `cube` lane
(`server/typescript/packages/integration-tests/cube-live/cube-model.live.ts`) loads the same
files into a real Cube.

### `fixtures/explorer-conformance/` (5 cases)

The docs view → [features/docs-view.md](features/docs-view.md). Each case is a `project/` and
its optional committed inputs (`verify.json`, what `meta verify --format json` writes for it;
`hashes.json`, a hand-written manifest with node provenance; `routes.json`), and `expected.json`
is the docs view a port builds from the LOADED project and those inputs, compared byte for byte.
`shop` is a small model with inheritance, a value object, a reference, a prompt with a payload
and a reply, and a five-level requirement tree that has a resolved member claim, a dangling
planned claim and a live requirement nothing implements. `crm` adds a `provider.json`, a
data-driven provider for vocabulary the core does not register (`page.list`, `block.table`,
`capability.module`): its members and references must appear with no docs code that names them.
It also pins three id rules: a page declared before the entity it shares a name with leaves the
entity its claims, a reference and a claim naming an inherited member land on the owner's row,
and a nameless member keeps its index in its label. `model-alone` carries no optional input:
its `expected.json` is the body the running application's `GET {apiPrefix}/_meta/docs` serves.
`quillhaven` uses the systems vocabulary (ADR-0070), whose references (a system's `@owner`, an app's
`@runsAs`) are declared by a reference facet: the view links each one because the loader resolved it.
`groups` carries declared, inherited, replaced and extended `group.views` alongside validators on views and a control entity with no groups, pinning `/_meta` and `/_meta/docs` across all six ports.
Java (`metadata`'s `DocsViewConformanceTest`, and `codegen-base`'s `ExplorerSiteTest` through the
generator) and Kotlin (`KotlinDocsSiteConformanceTest`, through its registry's `docs-site`) build
every case byte for byte; the JVM has one builder, which Kotlin calls rather than re-implements.
C# (`MetaObjects.DocsView`, through `DocsSiteGenerator` and `MetaEndpoint.MetaDocs`) and Python
(`metaobjects.docs_view`, through `docs-site` and `meta_docs`) build every case byte for byte too; and Rust
(`metaobjects::docs_view`, through `docs-site` and `meta_endpoint::docs`) does too.

**TypeScript runs it** in
`server/typescript/packages/metadata/test/docs-view-conformance.test.ts` (the view) and
`server/typescript/packages/cli/test/explorer-fixture.test.ts` (the committed `verify.json` files
are what the gate writes today) and `server/typescript/packages/runtime-ts/test/meta-docs-route.test.ts`
(the docs view route serves `model-alone/expected.json`). A port loads the project with the provider applied, builds its
own view and compares; the view reads the port's own loaded model, so it is a port's step, not a
shared input.

## Orphaned fixtures (tested but not yet documented)

The fixtures in the nine corpora mapped above (metamodel 724 + yaml 26 + verify 45
+ render 26 + persistence 76 + api-contract 307 + source-resolution 30 + scope 10 +
dependency 55) each map to a feature doc, and so do the two requirement corpora, `field-input-conformance`, `api-field-names-conformance`, `json-name-conformance`, `shared-table-conformance`, `rules-check-conformance`, `renamed-from-check-conformance`, `model-rules-conformance`, `default-expression-conformance`, `shared-model-conformance`, `screen-map-conformance`, the
`cube-model` corpus, `explorer-conformance` and `list-query-conformance`, whose case lists live in their own READMEs. None are orphaned today. The remaining
corpora in the totals table gate tooling contracts (registry manifests, provider
composition, agent context, docs emit) rather than user-facing metamodel behaviour,
so they have no feature-doc row.

If you add a new fixture and don't see a clear home for it, either:

1. Add a section to the closest matching feature doc and reference it from its
   `## Verified by` block, or
2. Open an issue if the fixture exercises behavior the feature docs haven't yet
   described.

## Orphaned docs (documented but no fixture coverage)

None of the 8 feature docs lack fixture coverage. The closest case is the
high-level overview material in each doc (e.g., the "Anatomy of an entity"
explainer in `entities.md`) — these are pedagogical, not behavioral, and don't
require pinning.

## See also

- [features/](features/) — the per-feature reference, each with its own `## Verified by`
- [`spec/conformance-tests.md`](../spec/conformance-tests.md) — fixture format + canonical serializer contract
- [`spec/cross-language-porting-guide.md`](../spec/cross-language-porting-guide.md) — how a new port wires up against the corpora
- [`fixtures/conformance/ERROR-CODES.json`](../fixtures/conformance/ERROR-CODES.json) — the enumerated error codes every `error-*` fixture pins
- [`docs/RELEASING.md`](RELEASING.md) — `scripts/integration-test.sh` runs `persistence-conformance` per port pre-release
