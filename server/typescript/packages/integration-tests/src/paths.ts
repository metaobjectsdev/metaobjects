// Resolve the persistence-conformance corpus location relative to this package.
// Layout: <repo>/server/typescript/packages/integration-tests → <repo>/fixtures/persistence-conformance.

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// src → integration-tests → packages → typescript → server → repo-root
const repoRoot = resolve(here, "..", "..", "..", "..", "..");

// MO_CORPUS_DIR / MO_API_CONTRACT_DIR point the artifact generators at a working copy of a corpus,
// so a proposed corpus change can be regenerated and diffed without touching the committed one.
export const CORPUS_DIR = process.env["MO_CORPUS_DIR"] ?? resolve(repoRoot, "fixtures", "persistence-conformance");
export const CANONICAL_DIR = resolve(CORPUS_DIR, "canonical");
export const MIGRATIONS_DIR = resolve(CORPUS_DIR, "migrations");
export const QUERIES_DIR = resolve(CORPUS_DIR, "queries");
// The committed wire-shape artifact (Table B) the SQLite/MySQL/D1 lanes read to map a report
// column's driver spelling onto the corpus form. Declared here like every other artifact path.
export const REPORT_SHAPES_PATH = resolve(CORPUS_DIR, "report-shapes.json");

// fixtures/api-contract-conformance/ — cross-port REST API contract corpus.
export const API_CONTRACT_DIR = process.env["MO_API_CONTRACT_DIR"] ?? resolve(repoRoot, "fixtures", "api-contract-conformance");
export const API_CONTRACT_SCENARIOS_DIR = resolve(API_CONTRACT_DIR, "scenarios");

// fixtures/api-contract-conformance/m2m/ — FR-018 many-to-many traversal corpus
// (hetero / directed-self-join / symmetric over HTTP, both lanes).
export const API_CONTRACT_M2M_DIR = resolve(API_CONTRACT_DIR, "m2m");
export const API_CONTRACT_M2M_SCENARIOS_DIR = resolve(API_CONTRACT_M2M_DIR, "scenarios");

// fixtures/api-contract-conformance/tph/ — FR-017 table-per-hierarchy
// polymorphic CRUD corpus (polymorphic list/get + per-subtype CRUD over HTTP,
// both lanes).
export const API_CONTRACT_TPH_DIR = resolve(API_CONTRACT_DIR, "tph");
export const API_CONTRACT_TPH_SCENARIOS_DIR = resolve(API_CONTRACT_TPH_DIR, "scenarios");

// fixtures/api-contract-conformance/jsonb/ — `field.string @dbColumnType:jsonb`
// open-bag parsed-value corpus (POST a JSON object, read it back as an object —
// never a JSON-encoded string), both lanes.
export const API_CONTRACT_JSONB_DIR = resolve(API_CONTRACT_DIR, "jsonb");
export const API_CONTRACT_JSONB_SCENARIOS_DIR = resolve(API_CONTRACT_JSONB_DIR, "scenarios");

// #214 write-through read-your-writes subcorpus.
export const API_CONTRACT_WRITE_THROUGH_DIR = resolve(API_CONTRACT_DIR, "write-through");
export const API_CONTRACT_WRITE_THROUGH_SCENARIOS_DIR = resolve(API_CONTRACT_WRITE_THROUGH_DIR, "scenarios");
// An entity and the entity that extends it, over one table (GENERATED lane only).
export const API_CONTRACT_EXTENDED_DIR = resolve(API_CONTRACT_DIR, "extended");
export const API_CONTRACT_EXTENDED_SCENARIOS_DIR = resolve(API_CONTRACT_EXTENDED_DIR, "scenarios");
export const API_CONTRACT_EXTENDED_SCHEMA_SQL_PATH = resolve(API_CONTRACT_EXTENDED_DIR, "schema.postgres.sql");
// View groups (`group.views`) and view validators on generated create/update routes (GENERATED lane only).
export const API_CONTRACT_GROUPS_DIR = resolve(API_CONTRACT_DIR, "groups");
export const API_CONTRACT_GROUPS_SCENARIOS_DIR = resolve(API_CONTRACT_GROUPS_DIR, "scenarios");
export const API_CONTRACT_GROUPS_SCHEMA_SQL_PATH = resolve(API_CONTRACT_GROUPS_DIR, "schema.postgres.sql");
// F22 view-only projection subcorpus (GENERATED lane only, every port).
export const API_CONTRACT_SECRET_FIELDS_DIR = resolve(API_CONTRACT_DIR, "secret-fields");
export const API_CONTRACT_SECRET_FIELDS_SCENARIOS_DIR = resolve(API_CONTRACT_SECRET_FIELDS_DIR, "scenarios");

// fixtures/api-contract-conformance/secret-fields/tph/ — a TPH hierarchy whose subtypes share one
// column that one of them marks as a credential (the generated lane of the TPH harness).
export const API_CONTRACT_SECRET_FIELDS_TPH_DIR = resolve(API_CONTRACT_SECRET_FIELDS_DIR, "tph");
export const API_CONTRACT_SECRET_FIELDS_TPH_SCENARIOS_DIR = resolve(API_CONTRACT_SECRET_FIELDS_TPH_DIR, "scenarios");

// Enum @default applied on create subcorpus (GENERATED lane only, every port).
export const API_CONTRACT_ENUM_DEFAULT_DIR = resolve(API_CONTRACT_DIR, "enum-default");
export const API_CONTRACT_ENUM_DEFAULT_SCENARIOS_DIR = resolve(API_CONTRACT_ENUM_DEFAULT_DIR, "scenarios");

// Non-sequence primary keys (uuid, natural string, int) subcorpus (GENERATED lane only, every port).
// The root model and seed, sorting on declared fields only.
export const API_CONTRACT_DECLARED_SORT_SCENARIOS_DIR = resolve(API_CONTRACT_DIR, "declared-sort", "scenarios");
// Unmarked single-field PK and to-many back-references accept eq/in only.
export const API_CONTRACT_REQUEST_KEY_FILTERS_DIR = resolve(API_CONTRACT_DIR, "request-key-filters");
export const API_CONTRACT_REQUEST_KEY_FILTERS_SCENARIOS_DIR = resolve(API_CONTRACT_REQUEST_KEY_FILTERS_DIR, "scenarios");
export const API_CONTRACT_KEY_TYPES_DIR = resolve(API_CONTRACT_DIR, "key-types");
export const API_CONTRACT_KEY_TYPES_SCENARIOS_DIR = resolve(API_CONTRACT_KEY_TYPES_DIR, "scenarios");
export const API_CONTRACT_RULES_DIR = resolve(API_CONTRACT_DIR, "rules");
export const API_CONTRACT_RULES_SCENARIOS_DIR = resolve(API_CONTRACT_RULES_DIR, "scenarios");
export const API_CONTRACT_RULES_SETTINGS_DIR = resolve(API_CONTRACT_RULES_DIR, "settings");
export const API_CONTRACT_OPERATIONS_DIR = resolve(API_CONTRACT_DIR, "operations");
export const API_CONTRACT_OPERATIONS_SCENARIOS_DIR = resolve(API_CONTRACT_OPERATIONS_DIR, "scenarios");

// fixtures/api-contract-conformance/guarded/ — ADR-0066 Amendment 1 derived CRUD permission points
// and the 401/403 refusal contract under `api.guard: required` (GENERATED lane only).
export const API_CONTRACT_GUARDED_DIR = resolve(API_CONTRACT_DIR, "guarded");
export const API_CONTRACT_GUARDED_SCENARIOS_DIR = resolve(API_CONTRACT_GUARDED_DIR, "scenarios");
// guarded/row-check/ — ADR-0073 `api.rowCheck: on` (GENERATED service lanes only: the flat routes'
// policy takes no row, so they refuse).
export const API_CONTRACT_ROW_CHECK_DIR = resolve(API_CONTRACT_GUARDED_DIR, "row-check");
export const API_CONTRACT_ROW_CHECK_SCENARIOS_DIR = resolve(API_CONTRACT_ROW_CHECK_DIR, "scenarios");

// fixtures/api-contract-conformance/tenant/ — ADR-0072 tenant scoping (GENERATED service lanes only:
// the flat routes refuse an owned object).
export const API_CONTRACT_TENANT_DIR = resolve(API_CONTRACT_DIR, "tenant");
export const API_CONTRACT_TENANT_SCENARIOS_DIR = resolve(API_CONTRACT_TENANT_DIR, "scenarios");

// `api` settings subcorpus (GENERATED lane only): `api.pagination` and `api.unknownFields: drop`.
export const API_CONTRACT_API_SETTINGS_DIR = resolve(API_CONTRACT_DIR, "api-settings");
export const API_CONTRACT_API_SETTINGS_SCENARIOS_DIR = resolve(API_CONTRACT_API_SETTINGS_DIR, "scenarios");
export const API_CONTRACT_LIST_QUERY_DIR = resolve(API_CONTRACT_DIR, "list-query");
export const API_CONTRACT_LIST_QUERY_SCENARIOS_DIR = resolve(API_CONTRACT_LIST_QUERY_DIR, "scenarios");
export const API_CONTRACT_TEXT_SORT_CASE_DIR = resolve(API_CONTRACT_DIR, "text-sort-case");
export const API_CONTRACT_TEXT_SORT_CASE_SCENARIOS_DIR = resolve(API_CONTRACT_TEXT_SORT_CASE_DIR, "scenarios");
/** The shared parse cases of the REST standard's list handling (plan R0). */
export const LIST_QUERY_CONFORMANCE_DIR = resolve(repoRoot, "fixtures", "list-query-conformance");

export const API_CONTRACT_PROJECTION_DIR = resolve(API_CONTRACT_DIR, "projection");
export const API_CONTRACT_PROJECTION_SCENARIOS_DIR = resolve(API_CONTRACT_PROJECTION_DIR, "scenarios");
// ADR-0074 @appendOnly subcorpus (GENERATED lane only, every port).
export const API_CONTRACT_APPEND_ONLY_DIR = resolve(API_CONTRACT_DIR, "append-only");
export const API_CONTRACT_APPEND_ONLY_SCENARIOS_DIR = resolve(API_CONTRACT_APPEND_ONLY_DIR, "scenarios");
// FR-044 view-backed report subcorpus (GENERATED lane only, every port).
export const API_CONTRACT_REPORT_DIR = resolve(API_CONTRACT_DIR, "report");
export const API_CONTRACT_REPORT_SCENARIOS_DIR = resolve(API_CONTRACT_REPORT_DIR, "scenarios");
export const API_CONTRACT_REPORT_SCHEMA_SQL_PATH = resolve(API_CONTRACT_REPORT_DIR, "schema.postgres.sql");
export const API_CONTRACT_REPORT_SQLITE_SCHEMA_SQL_PATH = resolve(API_CONTRACT_REPORT_DIR, "schema.sqlite.sql");
export const API_CONTRACT_REPORT_MYSQL_SCHEMA_SQL_PATH = resolve(API_CONTRACT_REPORT_DIR, "schema.mysql.sql");

// fixtures/validation-conformance/ — cross-port generated input-validation corpus.
export const VALIDATION_DIR = resolve(repoRoot, "fixtures", "validation-conformance");

// fixtures/api-contract-conformance/decimal/ — ADR-0019 Amendment 1: a decimal is exact on the wire
// (read, filter, sort, write, report) over HTTP, generated lane only.
export const API_CONTRACT_DECIMAL_DIR = resolve(API_CONTRACT_DIR, "decimal");
export const API_CONTRACT_DECIMAL_SCENARIOS_DIR = resolve(API_CONTRACT_DECIMAL_DIR, "scenarios");
export const API_CONTRACT_DECIMAL_SCHEMA_SQL_PATH = resolve(API_CONTRACT_DECIMAL_DIR, "schema.postgres.sql");
export const API_CONTRACT_DECIMAL_SQLITE_SCHEMA_SQL_PATH = resolve(API_CONTRACT_DECIMAL_DIR, "schema.sqlite.sql");
export const API_CONTRACT_DECIMAL_MYSQL_SCHEMA_SQL_PATH = resolve(API_CONTRACT_DECIMAL_DIR, "schema.mysql.sql");

// fixtures/api-contract-conformance/duration/ — a field.duration is an ISO-8601 span on the wire and
// filters and sorts as a span (read, write, filter, sort) over HTTP, generated lane only.
export const API_CONTRACT_DURATION_DIR = resolve(API_CONTRACT_DIR, "duration");
export const API_CONTRACT_DURATION_SCENARIOS_DIR = resolve(API_CONTRACT_DURATION_DIR, "scenarios");
export const API_CONTRACT_DURATION_SCHEMA_SQL_PATH = resolve(API_CONTRACT_DURATION_DIR, "schema.postgres.sql");
export const API_CONTRACT_DURATION_SQLITE_SCHEMA_SQL_PATH = resolve(API_CONTRACT_DURATION_DIR, "schema.sqlite.sql");
export const API_CONTRACT_DURATION_MYSQL_SCHEMA_SQL_PATH = resolve(API_CONTRACT_DURATION_DIR, "schema.mysql.sql");
