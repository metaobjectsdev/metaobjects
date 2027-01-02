//! The shared REST contract (`fixtures/api-contract-conformance/`) over HTTP, through the
//! generated transport: each sub-corpus is generated with the shipped generators, its
//! `service-routes` router is served by a probe on SQLite (the corpus's seed applied fresh for
//! every scenario), and every scenario's requests are sent to it and checked against what the
//! scenario expects.
//!
//! Which sub-corpora this lane does not run, and why, is in `agent-context/shared/capabilities.yaml`
//! under each feature's `gaps`. The last job of a pull request compares that list with the proof lines
//! written here, so a sub-corpus nobody runs cannot go unnamed.

#[path = "../../test-support/proof.rs"]
mod proof;

mod common;

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};

use common::{
    Scratch, assert_builds, assert_formatted, assert_pinned, cargo, generate_all,
    generated_workspace, listed_gaps, target_dir,
};
use metaobjects_codegen::generator_list::GENERATOR_LIST_FILE;
use saphyr::{LoadableYamlNode, Scalar, Yaml};
use serde_json::Value;

fn corpus_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/api-contract-conformance")
}

/// One sub-corpus as the runner serves it.
struct Corpus {
    tag: &'static str,
    /// Its directory under the corpus root (`""` for the root corpus).
    dir: &'static str,
    /// The `.metaobjects/config.json` the project takes, relative to the corpus root.
    config: Option<&'static str>,
    /// The scenarios' directory, relative to the corpus root.
    scenarios: &'static str,
    /// The SQLite tables (and views) the model's sources name.
    schema: &'static str,
    /// The probe's `corpus` module: `TABLES` (each seed key and the store's table) and `app`.
    module: &'static str,
    crates: &'static [&'static str],
}

const ROOT_CONFIG: &str = ".metaobjects/config.json";

const CORE_SCHEMA: &str = r#"CREATE TABLE "authors" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL,
    "bio" TEXT,
    "createdAt" TEXT NOT NULL,
    "issuedCurrency" TEXT,
    "autoCreatedAt" TEXT,
    "autoUpdatedAt" TEXT
);
"#;

const CORE_MODULE: &str = r#"
pub const TABLES: &[(&str, &meta_store::Table)] = &[("rows", &acme_blog_store::author::TABLE)];

pub fn app(pool: sqlx::SqlitePool) -> axum::Router {
    acme_blog_http::router(acme_blog_service::BlogService::<_, ()>::new(pool), ())
}
"#;

const WRITE_THROUGH_SCHEMA: &str = r#"CREATE TABLE "customers" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL
);
CREATE TABLE "orders" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "customerId" INTEGER NOT NULL REFERENCES "customers" ("id")
);
CREATE VIEW "v_order_with_customer" AS
    SELECT o."id" AS "id", o."customerId" AS "customerId", c."name" AS "customerName"
    FROM "orders" o JOIN "customers" c ON c."id" = o."customerId";
"#;

const WRITE_THROUGH_MODULE: &str = r#"
pub const TABLES: &[(&str, &meta_store::Table)] = &[
    ("customers", &acme_orders_store::customer::TABLE),
    ("orders", &acme_orders_store::order::TABLE),
];

pub fn app(pool: sqlx::SqlitePool) -> axum::Router {
    acme_orders_http::router(acme_orders_service::OrdersService::<_, ()>::new(pool), ())
}
"#;

const EXTENDED_SCHEMA: &str = r#"CREATE TABLE "customers" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL
);
CREATE TABLE "orders" (
    "id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    "customerId" INTEGER NOT NULL REFERENCES "customers" ("id"),
    "note" TEXT
);
CREATE VIEW "v_order_listing" AS
    SELECT o."id" AS "id", o."customerId" AS "customerId", o."note" AS "note",
        c."name" AS "customerName"
    FROM "orders" o LEFT OUTER JOIN "customers" c ON c."id" = o."customerId";
"#;

const GROUPS_SCHEMA: &str = r#"CREATE TABLE "categories" (
    "id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    "name" TEXT NOT NULL
);
CREATE TABLE "contacts" (
    "id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "note" TEXT,
    "internalCode" TEXT
);
CREATE TABLE "articles" (
    "id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    "categoryId" INTEGER NOT NULL REFERENCES "categories" ("id"),
    "title" TEXT NOT NULL,
    "tag" TEXT,
    "internalFlag" TEXT,
    "internalNote" TEXT
);
CREATE TABLE "plain_notes" (
    "id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT
);
CREATE VIEW "v_article_listing" AS
    SELECT a."id" AS "id", a."categoryId" AS "categoryId", a."title" AS "title",
        a."tag" AS "tag", a."internalFlag" AS "internalFlag", a."internalNote" AS "internalNote",
        c."name" AS "categoryName"
    FROM "articles" a LEFT OUTER JOIN "categories" c ON c."id" = a."categoryId";
"#;

const GROUPS_MODULE: &str = r#"
pub const TABLES: &[(&str, &meta_store::Table)] = &[
    ("categories", &acme_groups_store::category::TABLE),
    ("contacts", &acme_groups_store::contact::TABLE),
    ("articles", &acme_groups_store::article::TABLE),
    ("plain_notes", &acme_groups_store::plain_note::TABLE),
];

pub fn app(pool: sqlx::SqlitePool) -> axum::Router {
    acme_groups_http::router(acme_groups_service::GroupsService::<_, ()>::new(pool), ())
}
"#;

const REQUEST_KEY_FILTERS_SCHEMA: &str = r#"CREATE TABLE "programs" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL
);
CREATE TABLE "instructors" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL
);
CREATE TABLE "vaults" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL
);
CREATE TABLE "lessons" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "programId" INTEGER NOT NULL REFERENCES "programs"("id"),
    "instructorId" INTEGER REFERENCES "instructors"("id"),
    "secretVaultId" INTEGER REFERENCES "vaults"("id"),
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL
);
CREATE TABLE "customers" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL
);
CREATE TABLE "auths" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "type" TEXT NOT NULL,
    "customerId" INTEGER NOT NULL REFERENCES "customers"("id"),
    "name" TEXT NOT NULL
);
"#;

const REQUEST_KEY_FILTERS_MODULE: &str = r#"
pub const TABLES: &[(&str, &meta_store::Table)] = &[
    ("programs", &acme_keys_store::program::TABLE),
    ("instructors", &acme_keys_store::instructor::TABLE),
    ("vaults", &acme_keys_store::vault::TABLE),
    ("lessons", &acme_keys_store::lesson::TABLE),
    ("customers", &acme_keys_store::customer::TABLE),
    ("auths", &acme_keys_store::auth::TABLE),
];

pub fn app(pool: sqlx::SqlitePool) -> axum::Router {
    acme_keys_http::router(acme_keys_service::KeysService::<_, ()>::new(pool), ())
}
"#;

const SECRET_SCHEMA: &str = r#"CREATE TABLE "accounts" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT,
    "pinHash" TEXT,
    "role" TEXT
);
"#;

const SECRET_MODULE: &str = r#"
pub const TABLES: &[(&str, &meta_store::Table)] = &[("rows", &acme_secrets_store::account::TABLE)];

pub fn app(pool: sqlx::SqlitePool) -> axum::Router {
    acme_secrets_http::router(acme_secrets_service::SecretsService::<_, ()>::new(pool), ())
}
"#;

const LIST_QUERY_SCHEMA: &str = r#"CREATE TABLE "parts" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL,
    "sku" TEXT NOT NULL UNIQUE,
    "category" TEXT NOT NULL,
    "stock" INTEGER NOT NULL,
    "notes" TEXT,
    "priority" INTEGER
);
"#;

const LIST_QUERY_MODULE: &str = r#"
pub const TABLES: &[(&str, &meta_store::Table)] = &[("rows", &acme_stockroom_store::part::TABLE)];

pub fn app(pool: sqlx::SqlitePool) -> axum::Router {
    acme_stockroom_http::router_with_export_max_rows(
        acme_stockroom_service::StockroomService::<_, ()>::new(pool),
        (),
        60,
    )
}
"#;

const TEXT_SORT_CASE_SCHEMA: &str = r#"CREATE TABLE "items" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL,
    "aisle" TEXT NOT NULL,
    "rank" INTEGER NOT NULL,
    "note" TEXT,
    "memo" TEXT,
    "grade" TEXT NOT NULL,
    "tier" INTEGER NOT NULL
);
CREATE TABLE "labels" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL
);
"#;

const TEXT_SORT_CASE_NOCASE_SCHEMA: &str = r#"CREATE TABLE "items" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "name" TEXT COLLATE NOCASE NOT NULL,
    "aisle" TEXT COLLATE NOCASE NOT NULL,
    "rank" INTEGER NOT NULL,
    "note" TEXT COLLATE NOCASE,
    "memo" TEXT COLLATE NOCASE,
    "grade" TEXT COLLATE NOCASE NOT NULL,
    "tier" INTEGER NOT NULL
);
CREATE TABLE "labels" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "name" TEXT COLLATE NOCASE NOT NULL
);
"#;

const TEXT_SORT_CASE_MODULE: &str = r#"
pub const TABLES: &[(&str, &meta_store::Table)] = &[
    ("items", &acme_produce_store::item::TABLE),
    ("labels", &acme_produce_store::label::TABLE),
];

pub fn app(pool: sqlx::SqlitePool) -> axum::Router {
    acme_produce_http::router(acme_produce_service::ProduceService::<_, ()>::new(pool), ())
}
"#;

const KEY_TYPES_SCHEMA: &str = r#"CREATE TABLE "devices" (
    "id" TEXT PRIMARY KEY NOT NULL,
    "label" TEXT NOT NULL
);
CREATE TABLE "countries" (
    "code" TEXT PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL
);
CREATE TABLE "levels" (
    "rank" INTEGER PRIMARY KEY NOT NULL,
    "title" TEXT NOT NULL
);
"#;

const KEY_TYPES_MODULE: &str = r#"
pub const TABLES: &[(&str, &meta_store::Table)] = &[
    ("devices", &acme_keys_store::device::TABLE),
    ("countries", &acme_keys_store::country::TABLE),
    ("levels", &acme_keys_store::level::TABLE),
];

pub fn app(pool: sqlx::SqlitePool) -> axum::Router {
    acme_keys_http::router(acme_keys_service::KeysService::<_, ()>::new(pool), ())
}
"#;

const RULES_SCHEMA: &str = r#"CREATE TABLE "purchase_requests" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "title" TEXT NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "limit_cents" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'draft'
);
CREATE TABLE "audit_entries" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "kind" TEXT NOT NULL,
    "detail" TEXT NOT NULL
);
"#;

/// The rules corpus's actor, read from `x-actor` and `x-grants`, and its service.
const RULES_MODULE: &str = r#"
pub const TABLES: &[(&str, &meta_store::Table)] =
    &[("purchaseRequests", &acme_purchasing_store::purchase_request::TABLE)];

fn header(h: &axum::http::HeaderMap, name: &str) -> String {
    h.get(name).and_then(|v| v.to_str().ok()).unwrap_or("").to_string()
}

/// `x-actor` names the actor (absent or empty: none), `x-grants` lists what it holds.
fn read_actor(h: &axum::http::HeaderMap) -> Option<Actor> {
    let name = header(h, "x-actor");
    if name.is_empty() {
        return None;
    }
    let grants = header(h, "x-grants");
    let grants: Vec<&str> = grants.split(',').map(str::trim).filter(|g| !g.is_empty()).collect();
    Some(actor(&name, &grants))
}

pub fn app(pool: sqlx::SqlitePool) -> axum::Router {
    let service =
        PurchasingService::new(pool, Grants, Bodies).with_hooks(Hooks).with_events(Audit);
    acme_purchasing_http::router(service, meta_http::ActorFn(read_actor))
}
"#;

const RULES_CRATES: &[&str] = &[
    "acme_purchasing",
    "acme_purchasing_contract",
    "acme_purchasing_rules",
    "acme_purchasing_service",
    "acme_purchasing_store",
    "acme_purchasing_http",
];

const GUARDED_SCHEMA: &str = r#"CREATE TABLE "items" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "priceCents" INTEGER NOT NULL
);
CREATE TABLE "tags" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "name" TEXT NOT NULL
);
CREATE TABLE "item_tags" (
    "itemId" INTEGER NOT NULL REFERENCES "items" ("id"),
    "tagId" INTEGER NOT NULL REFERENCES "tags" ("id"),
    PRIMARY KEY ("itemId", "tagId")
);
CREATE TABLE "assets" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "pages" INTEGER,
    "durationSec" INTEGER
);
CREATE VIEW "v_item_summary" AS
    SELECT "id", "name", "priceCents" FROM "items";
CREATE VIEW "v_category_totals" AS
    SELECT "category", COUNT("id") AS "items", SUM("priceCents") AS "totalPriceCents"
    FROM "items" GROUP BY "category";
"#;

/// The guarded corpus's actor (`x-actor`, `x-grants`) and policy (exact permission match; asserts
/// derived CRUD points pass no row and no input).
const GUARDED_MODULE: &str = r#"
pub const TABLES: &[(&str, &meta_store::Table)] = &[
    ("items", &acme_catalog_store::item::TABLE),
    ("tags", &acme_catalog_store::tag::TABLE),
    ("item_tags", &acme_catalog_store::item_tag::TABLE),
    ("assets", &acme_catalog_store::asset::TABLE),
];

struct Actor {
    grants: Vec<String>,
}

fn header(h: &axum::http::HeaderMap, name: &str) -> String {
    h.get(name).and_then(|v| v.to_str().ok()).unwrap_or("").to_string()
}

fn read_actor(h: &axum::http::HeaderMap) -> Option<Actor> {
    if header(h, "x-actor").is_empty() {
        return None;
    }
    let grants = header(h, "x-grants")
        .split(',')
        .map(str::trim)
        .filter(|g| !g.is_empty())
        .map(str::to_string)
        .collect();
    Some(Actor { grants })
}

struct Grants;

impl acme_catalog_service::CatalogPolicy<Actor, sqlx::SqliteConnection> for Grants {
    async fn allows<'a>(
        &'a self,
        permission: acme_catalog_rules::Permission,
        actor: Option<&'a Actor>,
        row: Option<&'a serde_json::Value>,
        input: Option<&'a serde_json::Value>,
        _conn: &'a mut sqlx::SqliteConnection,
    ) -> Result<bool, acme_catalog_service::CatalogError> {
        assert!(row.is_none(), "derived CRUD point must not pass a row: {row:?}");
        assert!(input.is_none(), "derived CRUD point must not pass an input: {input:?}");
        Ok(actor.is_some_and(|a| a.grants.iter().any(|g| g == permission.name())))
    }
}

pub fn app(pool: sqlx::SqlitePool) -> axum::Router {
    let service = acme_catalog_service::CatalogService::new(pool, Grants);
    acme_catalog_http::router(service, meta_http::ActorFn(read_actor))
}
"#;

const GUARDED_CRATES: &[&str] = &[
    "acme_catalog",
    "acme_catalog_rules",
    "acme_catalog_service",
    "acme_catalog_store",
    "acme_catalog_http",
];

const APPEND_ONLY_SCHEMA: &str = r#"CREATE TABLE "audit_entries" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "actor" TEXT NOT NULL,
    "message" TEXT NOT NULL
);
CREATE TABLE "inherited_entries" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "origin" TEXT NOT NULL,
    "detail" TEXT NOT NULL
);
CREATE TABLE "notes" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "body" TEXT NOT NULL
);
"#;

const APPEND_ONLY_MODULE: &str = r#"
pub const TABLES: &[(&str, &meta_store::Table)] = &[
    ("audit_entries", &acme_audit_store::audit_entry::TABLE),
    ("inherited_entries", &acme_audit_store::inherited_entry::TABLE),
    ("notes", &acme_audit_store::note::TABLE),
];

pub fn app(pool: sqlx::SqlitePool) -> axum::Router {
    acme_audit_http::router(acme_audit_service::AuditService::<_, ()>::new(pool), ())
}
"#;

const APPEND_ONLY_CRATES: &[&str] = &["acme_audit_store", "acme_audit_service", "acme_audit_http"];

const OPERATIONS_SCHEMA: &str = r#"CREATE TABLE "notes" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "title" TEXT NOT NULL,
    "pinned" INTEGER NOT NULL,
    "editKey" TEXT
);
"#;

/// The operations corpus's hand-written pieces (its README): the actor, the policy and the bodies.
const OPERATIONS_MODULE: &str = r#"
use acme_notes::{
    MessageReceipt, Note, NoteCount, NoteDigest, NoteRef, PinNotesInput, PostMessageInput, SearchHits, SearchInput,
};
use acme_notes_contract::operations::{PostMessageBusinessError, RenameNoteBusinessError, RenameNoteInput};
use acme_notes_service::{
    BodyError, ClearDraftsAnswer, Cx, NoteCountAnswer, NoteDigestAnswer, NoteRecordAnswer, NoteRecordsAnswer,
    NotesBodies, NotesError, NotesPolicy, NotesService, PinNotesAnswer, PostMessageAnswer, RenameNoteAnswer,
    SearchNotesAnswer,
};
use sqlx::SqliteConnection;

pub const TABLES: &[(&str, &meta_store::Table)] = &[("notes", &acme_notes_store::note::TABLE)];

pub struct Actor {
    grants: Vec<String>,
}

fn header(h: &axum::http::HeaderMap, name: &str) -> String {
    h.get(name).and_then(|v| v.to_str().ok()).unwrap_or("").to_string()
}

fn read_actor(h: &axum::http::HeaderMap) -> Option<Actor> {
    if header(h, "x-actor").is_empty() {
        return None;
    }
    let grants = header(h, "x-grants");
    Some(Actor { grants: grants.split(',').map(|g| g.trim().to_string()).collect() })
}

struct Grants;

impl NotesPolicy<Actor, SqliteConnection> for Grants {
    async fn allows<'a>(
        &'a self,
        permission: acme_notes_rules::Permission,
        actor: Option<&'a Actor>,
        _row: Option<&'a serde_json::Value>,
        _input: Option<&'a serde_json::Value>,
        _conn: &'a mut SqliteConnection,
    ) -> Result<bool, NotesError> {
        Ok(actor.is_some_and(|a| a.grants.iter().any(|g| g == permission.name())))
    }
}

struct Bodies;
async fn count(conn: &mut SqliteConnection) -> NoteCount {
    let sql = "SELECT count(*), coalesce(sum(\"pinned\"), 0) FROM \"notes\"";
    let (count, pinned): (i64, i64) = sqlx::query_as(sql).fetch_one(conn).await.unwrap();
    NoteCount { count: Some(count), pinned: Some(pinned) }
}

fn digest(id: i64, title: &str) -> NoteDigest {
    NoteDigest { id: Some(id), title: Some(title.to_string()), length: Some(title.chars().count() as i64) }
}

impl NotesBodies<Actor, SqliteConnection> for Bodies {
    async fn note_count<'a>(&'a self, cx: Cx<'a, Actor, SqliteConnection>) -> NoteCountAnswer {
        Ok(count(cx.conn).await)
    }

    async fn search_notes<'a>(
        &'a self,
        input: &'a SearchInput,
        cx: Cx<'a, Actor, SqliteConnection>,
    ) -> SearchNotesAnswer {
        let sql = "SELECT count(*) FROM \"notes\" WHERE instr(lower(\"title\"), lower(?)) > 0";
        let hits: i64 = sqlx::query_scalar(sql).bind(&input.q).fetch_one(cx.conn).await.unwrap();
        Ok(SearchHits { hits: Some(hits) })
    }

    async fn post_message<'a>(
        &'a self,
        input: &'a PostMessageInput,
        _cx: Cx<'a, Actor, SqliteConnection>,
    ) -> PostMessageAnswer {
        if input.to == "nobody" {
            return Err(BodyError::Business(PostMessageBusinessError::RecipientUnknown));
        }
        let length = input.text.chars().count() as i64;
        Ok(MessageReceipt { to: Some(input.to.clone()), length: Some(length) })
    }

    async fn clear_drafts<'a>(&'a self, _cx: Cx<'a, Actor, SqliteConnection>) -> ClearDraftsAnswer {
        Ok(())
    }

    async fn rename_note<'a>(
        &'a self,
        input: &'a RenameNoteInput,
        row: &'a Note,
        cx: Cx<'a, Actor, SqliteConnection>,
    ) -> RenameNoteAnswer {
        if row.title == input.title {
            return Err(BodyError::Business(RenameNoteBusinessError::TitleUnchanged));
        }
        let sql = "UPDATE \"notes\" SET \"title\" = ? WHERE \"id\" = ?";
        sqlx::query(sql).bind(&input.title).bind(row.id).execute(cx.conn).await.unwrap();
        Ok(digest(row.id, &input.title))
    }

    async fn pin_notes<'a>(
        &'a self,
        _input: &'a PinNotesInput,
        rows: &'a [Note],
        cx: Cx<'a, Actor, SqliteConnection>,
    ) -> PinNotesAnswer {
        for row in rows {
            let sql = "UPDATE \"notes\" SET \"pinned\" = 1 WHERE \"id\" = ?";
            sqlx::query(sql).bind(row.id).execute(&mut *cx.conn).await.unwrap();
        }
        Ok(count(cx.conn).await)
    }

    async fn note_digest<'a>(
        &'a self,
        _input: &'a NoteRef,
        row: &'a Note,
        _cx: Cx<'a, Actor, SqliteConnection>,
    ) -> NoteDigestAnswer {
        Ok(digest(row.id, &row.title))
    }

    async fn note_record<'a>(
        &'a self,
        _input: &'a NoteRef,
        row: &'a Note,
        _cx: Cx<'a, Actor, SqliteConnection>,
    ) -> NoteRecordAnswer {
        Ok(row.clone())
    }

    async fn note_records<'a>(
        &'a self,
        query: &'a meta_store::Query,
        cx: Cx<'a, Actor, SqliteConnection>,
    ) -> NoteRecordsAnswer {
        Ok(acme_notes_store::note::list(cx.conn, query).await.unwrap())
    }
}
pub fn app(pool: sqlx::SqlitePool) -> axum::Router {
    acme_notes_http::router(NotesService::new(pool, Grants, Bodies), meta_http::ActorFn(read_actor))
}
"#;

fn corpora() -> Vec<Corpus> {
    let rules = |tag, config, scenarios| Corpus {
        tag,
        dir: "rules",
        config,
        scenarios,
        schema: RULES_SCHEMA,
        module: RULES_MODULE,
        crates: RULES_CRATES,
    };
    vec![
        Corpus {
            tag: "core",
            dir: "",
            config: Some(ROOT_CONFIG),
            scenarios: "scenarios",
            schema: CORE_SCHEMA,
            module: CORE_MODULE,
            crates: &["acme_blog_store", "acme_blog_service", "acme_blog_http"],
        },
        Corpus {
            tag: "append-only",
            dir: "append-only",
            config: Some(ROOT_CONFIG),
            scenarios: "append-only/scenarios",
            schema: APPEND_ONLY_SCHEMA,
            module: APPEND_ONLY_MODULE,
            crates: APPEND_ONLY_CRATES,
        },
        Corpus {
            tag: "declared-sort",
            dir: "",
            config: Some(ROOT_CONFIG),
            scenarios: "declared-sort/scenarios",
            schema: CORE_SCHEMA,
            module: CORE_MODULE,
            crates: &["acme_blog_store", "acme_blog_service", "acme_blog_http"],
        },
        Corpus {
            tag: "extended",
            dir: "extended",
            config: Some(ROOT_CONFIG),
            scenarios: "extended/scenarios",
            schema: EXTENDED_SCHEMA,
            module: WRITE_THROUGH_MODULE,
            crates: &[
                "acme_orders_store",
                "acme_orders_service",
                "acme_orders_http",
            ],
        },
        Corpus {
            tag: "groups",
            dir: "groups",
            config: Some(ROOT_CONFIG),
            scenarios: "groups/scenarios",
            schema: GROUPS_SCHEMA,
            module: GROUPS_MODULE,
            crates: &[
                "acme_groups_store",
                "acme_groups_service",
                "acme_groups_http",
            ],
        },
        Corpus {
            tag: "write-through",
            dir: "write-through",
            config: Some(ROOT_CONFIG),
            scenarios: "write-through/scenarios",
            schema: WRITE_THROUGH_SCHEMA,
            module: WRITE_THROUGH_MODULE,
            crates: &[
                "acme_orders_store",
                "acme_orders_service",
                "acme_orders_http",
            ],
        },
        Corpus {
            tag: "secret-fields",
            dir: "secret-fields",
            config: Some(ROOT_CONFIG),
            scenarios: "secret-fields/scenarios",
            schema: SECRET_SCHEMA,
            module: SECRET_MODULE,
            crates: &[
                "acme_secrets_store",
                "acme_secrets_service",
                "acme_secrets_http",
            ],
        },
        Corpus {
            tag: "request-key-filters",
            dir: "request-key-filters",
            config: Some(ROOT_CONFIG),
            scenarios: "request-key-filters/scenarios",
            schema: REQUEST_KEY_FILTERS_SCHEMA,
            module: REQUEST_KEY_FILTERS_MODULE,
            crates: &["acme_keys_store", "acme_keys_service", "acme_keys_http"],
        },
        Corpus {
            tag: "list-query",
            dir: "list-query",
            config: Some(ROOT_CONFIG),
            scenarios: "list-query/scenarios",
            schema: LIST_QUERY_SCHEMA,
            module: LIST_QUERY_MODULE,
            crates: &[
                "acme_stockroom_store",
                "acme_stockroom_service",
                "acme_stockroom_http",
            ],
        },
        Corpus {
            tag: "text-sort-case",
            dir: "text-sort-case",
            config: Some(ROOT_CONFIG),
            scenarios: "text-sort-case/scenarios",
            schema: TEXT_SORT_CASE_SCHEMA,
            module: TEXT_SORT_CASE_MODULE,
            crates: &[
                "acme_produce_store",
                "acme_produce_service",
                "acme_produce_http",
            ],
        },
        Corpus {
            tag: "text-sort-case-nocase",
            dir: "text-sort-case",
            config: Some(ROOT_CONFIG),
            scenarios: "text-sort-case/scenarios",
            schema: TEXT_SORT_CASE_NOCASE_SCHEMA,
            module: TEXT_SORT_CASE_MODULE,
            crates: &[
                "acme_produce_store",
                "acme_produce_service",
                "acme_produce_http",
            ],
        },
        Corpus {
            tag: "key-types",
            dir: "key-types",
            config: Some(ROOT_CONFIG),
            scenarios: "key-types/scenarios",
            schema: KEY_TYPES_SCHEMA,
            module: KEY_TYPES_MODULE,
            crates: &["acme_keys_store", "acme_keys_service", "acme_keys_http"],
        },
        Corpus {
            tag: "guarded",
            dir: "guarded",
            config: Some("guarded/.metaobjects/config.json"),
            scenarios: "guarded/scenarios",
            schema: GUARDED_SCHEMA,
            module: GUARDED_MODULE,
            crates: GUARDED_CRATES,
        },
        Corpus {
            tag: "operations",
            dir: "operations",
            config: Some(ROOT_CONFIG),
            scenarios: "operations/scenarios",
            schema: OPERATIONS_SCHEMA,
            module: OPERATIONS_MODULE,
            crates: &[
                "acme_notes",
                "acme_notes_contract",
                "acme_notes_rules",
                "acme_notes_service",
                "acme_notes_store",
                "acme_notes_http",
            ],
        },
        rules("rules", None, "rules/scenarios"),
        rules(
            "rules-commands-all",
            Some("rules/settings/commands-all/.metaobjects/config.json"),
            "rules/settings/commands-all/scenarios",
        ),
        rules(
            "rules-commands-none",
            Some("rules/settings/commands-none/.metaobjects/config.json"),
            "rules/settings/commands-none/scenarios",
        ),
        rules(
            "rules-create-any",
            Some("rules/settings/create-any/.metaobjects/config.json"),
            "rules/settings/create-any/scenarios",
        ),
    ]
}

/// What every probe runs: a fresh in-memory database holding the corpus's tables and seed, and
/// the corpus's router under `/api`, on a port it prints.
const PROBE_MAIN: &str = r#"
mod corpus;

use serde_json::Value;
use sqlx::sqlite::{SqlitePool, SqlitePoolOptions};

async fn seed(pool: &SqlitePool) {
    let seed: Value = serde_json::from_str(include_str!("../seed.json")).unwrap();
    for (key, table) in corpus::TABLES {
        let Some(rows) = seed[*key].as_array() else { continue };
        for row in rows {
            let row = row.as_object().unwrap();
            let columns: Vec<String> = row
                .keys()
                .map(|k| {
                    let col = table
                        .columns
                        .iter()
                        .find(|c| c.field == k)
                        .map_or(k.as_str(), |c| c.column);
                    format!("\"{col}\"")
                })
                .collect();
            let marks = vec!["?"; columns.len()].join(", ");
            let sql =
                format!("INSERT INTO \"{}\" ({}) VALUES ({marks})", table.name, columns.join(", "));
            let mut q = sqlx::query(&sql);
            for (k, v) in row {
                let kind = table.columns.iter().find(|c| c.field == k).map(|c| c.kind);
                q = match v {
                    Value::String(s) if matches!(kind, Some(meta_store::Kind::IntEnum(_))) => {
                        let Some(meta_store::Kind::IntEnum(members)) = kind else { unreachable!() };
                        q.bind(members.iter().find(|m| m.0 == s).map(|m| m.1))
                    }
                    Value::Null => q.bind(None::<String>),
                    Value::Bool(b) => q.bind(i64::from(*b)),
                    Value::Number(n) if n.is_i64() => q.bind(n.as_i64().unwrap()),
                    Value::Number(n) => q.bind(n.as_f64().unwrap()),
                    Value::String(s) => q.bind(s.clone()),
                    other => q.bind(other.to_string()),
                };
            }
            q.execute(pool).await.unwrap();
        }
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .min_connections(1)
        .idle_timeout(None)
        .max_lifetime(None)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::raw_sql(include_str!("../schema.sql")).execute(&pool).await.unwrap();
    if std::env::var_os("PROBE_EMPTY").is_none() {
        seed(&pool).await;
    }
    if let Ok(spec) = std::env::var("PROBE_EXTRA_POST_TAGS") {
        let mut parts = spec.split(':');
        let post_id: i64 = parts.next().unwrap().parse().unwrap();
        let count: i64 = parts.next().unwrap().parse().unwrap();
        sqlx::query("INSERT OR IGNORE INTO \"posts\" (\"id\", \"title\") VALUES (?, ?)")
            .bind(post_id)
            .bind(format!("Bulk post {post_id}"))
            .execute(&pool)
            .await
            .unwrap();
        let mut tx = pool.begin().await.unwrap();
        for i in 1..=count {
            let tag_id = 1000 + i;
            sqlx::query("INSERT INTO \"tags\" (\"id\", \"name\") VALUES (?, ?)")
                .bind(tag_id)
                .bind(format!("bulk-{i}"))
                .execute(&mut *tx)
                .await
                .unwrap();
            sqlx::query("INSERT INTO \"post_tags\" (\"postId\", \"tagId\") VALUES (?, ?)")
                .bind(post_id)
                .bind(tag_id)
                .execute(&mut *tx)
                .await
                .unwrap();
        }
        tx.commit().await.unwrap();
    }
    let mut api = corpus::app(pool);
    if let Ok(meta_path) = std::env::var("PROBE_META_FILE") {
        let body = std::sync::Arc::new(std::fs::read_to_string(&meta_path).unwrap());
        api = api.route(
            "/_meta",
            axum::routing::get(move || {
                let body = body.clone();
                async move {
                    (
                        [(axum::http::header::CONTENT_TYPE, "application/json")],
                        (*body).clone(),
                    )
                }
            }),
        );
    }
    let app = axum::Router::new().nest("/api", api);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    println!("{}", listener.local_addr().unwrap());
    use std::io::Write;
    std::io::stdout().flush().unwrap();
    axum::serve(listener, app).await.unwrap();
}
"#;

fn probe_dependencies(c: &Corpus) -> String {
    let mut deps: Vec<String> = c
        .crates
        .iter()
        .chain(&["meta_http", "meta_store"])
        .map(|name| format!("{name} = {{ path = \"../out/{name}\" }}\n"))
        .collect();
    deps.push(
        "axum = { version = \"0.8\", default-features = false, features = [\"http1\", \"tokio\"] }\n"
            .to_string(),
    );
    deps.push("serde = \"1\"\nserde_json = \"1\"\n".to_string());
    deps.push(
        "sqlx = { version = \"0.8\", default-features = false, features = [\"sqlite\", \"runtime-tokio\"] }\n"
            .to_string(),
    );
    deps.push(
        "tokio = { version = \"1\", features = [\"rt\", \"macros\", \"net\"] }\n".to_string(),
    );
    deps.concat()
}

fn json_of(y: &Yaml) -> Value {
    match y {
        Yaml::Value(Scalar::Null) => Value::Null,
        Yaml::Value(Scalar::Boolean(b)) => Value::Bool(*b),
        Yaml::Value(Scalar::Integer(i)) => Value::from(*i),
        Yaml::Value(Scalar::FloatingPoint(f)) => Value::from(f.into_inner()),
        Yaml::Value(Scalar::String(s)) => Value::String(s.to_string()),
        Yaml::Sequence(items) => Value::Array(items.iter().map(json_of).collect()),
        Yaml::Mapping(map) => Value::Object(
            map.iter()
                .map(|(k, v)| {
                    let key = match json_of(k) {
                        Value::String(s) => s,
                        other => other.to_string(),
                    };
                    (key, json_of(v))
                })
                .collect(),
        ),
        other => panic!("a scenario holds no {other:?}"),
    }
}

/// Every scenario of a directory, by file stem, in name order.
fn scenarios(dir: &Path) -> Vec<(String, Value)> {
    let mut out = Vec::new();
    for e in std::fs::read_dir(dir).unwrap() {
        let path = e.unwrap().path();
        if path.extension().and_then(|x| x.to_str()) != Some("yaml") {
            continue;
        }
        let text = std::fs::read_to_string(&path).unwrap();
        let docs = Yaml::load_from_str(&text).unwrap_or_else(|e| panic!("{path:?}: {e}"));
        let stem = path.file_stem().unwrap().to_string_lossy().into_owned();
        out.push((stem, json_of(&docs[0])));
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

/// A served probe, stopped when dropped.
struct Server {
    child: Child,
    addr: String,
}

impl Server {
    fn start(binary: &Path, empty: bool, extra_post_tags: Option<(i64, i64)>) -> Server {
        let mut cmd = Command::new(binary);
        cmd.stdout(Stdio::piped()).stderr(Stdio::inherit());
        if empty {
            cmd.env("PROBE_EMPTY", "1");
        }
        if let Some((post_id, count)) = extra_post_tags {
            cmd.env("PROBE_EXTRA_POST_TAGS", format!("{post_id}:{count}"));
        }
        let mut child = cmd.spawn().expect("the probe starts");
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        Server {
            child,
            addr: line.trim().to_string(),
        }
    }

    fn start_with_meta(binary: &Path, meta_file: &Path) -> Server {
        let mut cmd = Command::new(binary);
        cmd.stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .env("PROBE_META_FILE", meta_file);
        let mut child = cmd.spawn().expect("the probe starts");
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        Server {
            child,
            addr: line.trim().to_string(),
        }
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// One HTTP/1.1 exchange: status, lower-cased response headers, and body.
fn send(
    addr: &str,
    method: &str,
    path: &str,
    headers: &[(String, String)],
    body: Option<&str>,
) -> (u16, std::collections::HashMap<String, String>, String) {
    let mut stream = TcpStream::connect(addr).unwrap();
    let mut req = format!("{method} {path} HTTP/1.1\r\nHost: probe\r\nConnection: close\r\n");
    for (k, v) in headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    if let Some(b) = body {
        req.push_str(&format!(
            "Content-Type: application/json\r\nContent-Length: {}\r\n",
            b.len()
        ));
    }
    req.push_str("\r\n");
    if let Some(b) = body {
        req.push_str(b);
    }
    stream.write_all(req.as_bytes()).unwrap();
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).unwrap();
    let text = String::from_utf8_lossy(&raw).into_owned();
    let (head, rest) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    let status = head
        .split(' ')
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let mut resp_headers = std::collections::HashMap::new();
    for line in head.lines().skip(1) {
        if let Some((k, v)) = line.split_once(':') {
            resp_headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    let chunked = resp_headers
        .get("transfer-encoding")
        .is_some_and(|v| v.to_ascii_lowercase().contains("chunked"));
    let body = if chunked {
        dechunk(rest)
    } else {
        rest.to_string()
    };
    (status, resp_headers, body)
}

fn dechunk(mut rest: &str) -> String {
    let mut out = String::new();
    while let Some((size, after)) = rest.split_once("\r\n") {
        let n = usize::from_str_radix(size.trim(), 16).unwrap_or(0);
        if n == 0 {
            break;
        }
        out.push_str(&after[..n]);
        rest = &after[n + 2..];
    }
    out
}

/// What a response breaks of `expect`, or nothing.
fn check(
    status: u16,
    resp_headers: &std::collections::HashMap<String, String>,
    text: &str,
    expect: &Value,
) -> Vec<String> {
    let mut faults = Vec::new();
    let want = expect["status"].as_u64().unwrap_or(0) as u16;
    if status != want {
        faults.push(format!("status {status}, expected {want}; body: {text}"));
    }
    if let Some(want_headers) = expect.get("headers").and_then(Value::as_object) {
        for (k, v) in want_headers {
            let got = resp_headers.get(&k.to_ascii_lowercase());
            match v {
                Value::Null => {
                    if let Some(g) = got {
                        faults.push(format!("header {k}={g:?}, expected absent"));
                    }
                }
                Value::String(s) => {
                    if got.map(String::as_str) != Some(s.as_str()) {
                        faults.push(format!("header {k}={got:?}, expected {s:?}"));
                    }
                }
                _ => {}
            }
        }
    }
    let Some(spec) = expect.get("body").and_then(Value::as_object) else {
        return faults;
    };
    if let Some(want_text) = spec.get("text").and_then(Value::as_str) {
        if text != want_text {
            faults.push(format!("text {text:?}, expected {want_text:?}"));
        }
        return faults;
    }
    if spec.get("empty") == Some(&Value::Bool(true)) {
        if !text.trim().is_empty() {
            faults.push(format!("a body where none was expected: {text}"));
        }
        return faults;
    }
    let body: Value = match serde_json::from_str(text) {
        Ok(v) => v,
        Err(_) => {
            faults.push(format!("the body is not JSON: {text:?}"));
            return faults;
        }
    };
    let mut fault = |ok: bool, what: String| {
        if !ok {
            faults.push(what);
        }
    };
    for (key, want) in spec {
        match key.as_str() {
            "equals" => fault(&body == want, format!("body {body}, expected {want}")),
            "length" => fault(
                body.as_array().map(Vec::len) == want.as_u64().map(|n| n as usize),
                format!("length of {body}, expected {want}"),
            ),
            "ids" | "names" => {
                let field = if key == "ids" { "id" } else { "name" };
                let got: Vec<Value> = body
                    .as_array()
                    .map(|rows| rows.iter().map(|r| r[field].clone()).collect())
                    .unwrap_or_default();
                fault(
                    &Value::Array(got.clone()) == want,
                    format!("{key} {got:?}, expected {want}"),
                );
            }
            "namesUnordered" => {
                let mut got: Vec<String> = body
                    .as_array()
                    .map(|rows| {
                        rows.iter()
                            .filter_map(|r| r["name"].as_str().map(str::to_string))
                            .collect()
                    })
                    .unwrap_or_default();
                let mut want_list: Vec<String> = want
                    .as_array()
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|v| v.as_str().map(str::to_string))
                            .collect()
                    })
                    .unwrap_or_default();
                got.sort();
                want_list.sort();
                fault(
                    got == want_list,
                    format!("namesUnordered {got:?}, expected {want_list:?}"),
                );
            }
            "row" => {
                for (k, v) in want.as_object().unwrap() {
                    fault(
                        &body[k] == v,
                        format!("row.{k} is {}, expected {v}", body[k]),
                    );
                }
            }
            "hasId" => fault(body["id"].is_number(), format!("no numeric id in {body}")),
            "envelope" => fault(body["rows"].is_array(), format!("not an envelope: {body}")),
            "rowsLength" => fault(
                body["rows"].as_array().map(Vec::len) == want.as_u64().map(|n| n as usize),
                format!("rows length of {body}, expected {want}"),
            ),
            "rowsIds" => {
                let got: Vec<Value> = body["rows"]
                    .as_array()
                    .map(|rows| rows.iter().map(|r| r["id"].clone()).collect())
                    .unwrap_or_default();
                fault(
                    &Value::Array(got.clone()) == want,
                    format!("rowsIds {got:?}, expected {want}"),
                );
            }
            "total" => fault(
                &body["total"] == want,
                format!("total {}, expected {want}", body["total"]),
            ),
            "more" => fault(
                &body["more"] == want,
                format!("more {}, expected {want}", body["more"]),
            ),
            "nextIsString" => fault(
                body["next"].as_str().is_some_and(|s| !s.is_empty()),
                format!("expected non-empty string next in {body}"),
            ),
            "nextIsNull" => fault(
                body.as_object()
                    .is_some_and(|m| m.get("next") == Some(&Value::Null)),
                format!("expected next=null in {body}"),
            ),
            "error" => fault(
                &body["error"] == want,
                format!("error {}, expected {want}", body["error"]),
            ),
            "field" => fault(
                &body["field"] == want,
                format!("field {}, expected {want}", body["field"]),
            ),
            "limit" => fault(
                &body["limit"] == want,
                format!("limit {}, expected {want}", body["limit"]),
            ),
            "param" => fault(
                &body["param"] == want,
                format!("param {}, expected {want}", body["param"]),
            ),
            "absent" => {
                let keys: Vec<&str> = want
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|k| k.as_str().unwrap())
                    .collect();
                match &body {
                    Value::Object(map) => {
                        for k in &keys {
                            fault(!map.contains_key(*k), format!("{k} is present in {body}"));
                        }
                    }
                    Value::Array(rows) => {
                        for (i, row) in rows.iter().enumerate() {
                            let Some(map) = row.as_object() else {
                                fault(false, format!("row {i} is not an object for absent: {row}"));
                                continue;
                            };
                            for k in &keys {
                                fault(
                                    !map.contains_key(*k),
                                    format!("{k} is present in row {i}: {row}"),
                                );
                            }
                        }
                    }
                    _ => fault(
                        false,
                        format!("expected object or array for absent, got {body}"),
                    ),
                }
            }
            "rowsAbsent" => {
                let keys: Vec<&str> = want
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|k| k.as_str().unwrap())
                    .collect();
                let Some(rows) = body["rows"].as_array() else {
                    fault(
                        false,
                        format!("expected envelope rows array for rowsAbsent: {body}"),
                    );
                    continue;
                };
                for (i, row) in rows.iter().enumerate() {
                    let Some(map) = row.as_object() else {
                        fault(
                            false,
                            format!("row {i} is not an object for rowsAbsent: {row}"),
                        );
                        continue;
                    };
                    for k in &keys {
                        fault(
                            !map.contains_key(*k),
                            format!("{k} is present in rows[{i}]: {row}"),
                        );
                    }
                }
            }
            "unset" => {
                for k in want.as_array().unwrap() {
                    let k = k.as_str().unwrap();
                    fault(body[k].is_null(), format!("{k} is set in {body}"));
                }
            }
            "fieldsEqual" | "fieldsNotEqual" => {
                let names: Vec<&str> = want
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter_map(Value::as_str)
                    .collect();
                let same = names.windows(2).all(|w| body[w[0]] == body[w[1]]);
                let ok = if key == "fieldsEqual" { same } else { !same };
                fault(ok, format!("{key} {names:?} in {body}"));
            }
            "issues" => {
                let issues = body["issues"].as_array().cloned().unwrap_or_default();
                for w in want.as_array().unwrap() {
                    let found = issues
                        .iter()
                        .any(|i| w.as_object().unwrap().iter().all(|(k, v)| &i[k] == v));
                    fault(found, format!("no issue {w} in {body}"));
                }
            }
            other => panic!("the runner does not know the assertion {other:?}"),
        }
    }
    faults
}

fn run_scenario(binary: &Path, name: &str, doc: &Value) -> Vec<String> {
    let empty = doc["setup"]["truncate"] == Value::Bool(true);
    let extra = doc["setup"]["extraPostTags"]
        .as_object()
        .map(|m| (m["postId"].as_i64().unwrap(), m["count"].as_i64().unwrap()));
    let server = Server::start(binary, empty, extra);
    let mut faults = Vec::new();
    let mut vars: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    for r in doc["requests"].as_array().unwrap() {
        let id = r["id"].as_str().unwrap_or("?");
        let method = r["method"].as_str().unwrap();
        let raw_path = r["path"].as_str().unwrap();
        let mut path = raw_path.to_string();
        for (k, v) in &vars {
            path = path.replace(&format!("{{{{{k}}}}}"), v);
        }
        let headers: Vec<(String, String)> = r["headers"]
            .as_object()
            .map(|h| {
                h.iter()
                    .map(|(k, v)| {
                        (
                            k.clone(),
                            v.as_str().map_or_else(|| v.to_string(), str::to_string),
                        )
                    })
                    .collect()
            })
            .unwrap_or_default();
        let body = match (r.get("rawBody"), r.get("body")) {
            (Some(raw), _) => Some(raw.as_str().unwrap().to_string()),
            (None, Some(b)) => Some(b.to_string()),
            _ => None,
        };
        let (status, resp_headers, text) =
            send(&server.addr, method, &path, &headers, body.as_deref());
        for f in check(status, &resp_headers, &text, &r["expect"]) {
            faults.push(format!("{name} {id} {method} {path}: {f}"));
        }
        if let Some(cap) = r.get("capture").and_then(Value::as_object)
            && let Ok(parsed) = serde_json::from_str::<Value>(&text)
        {
            for (field, var_name) in cap {
                if let (Some(val), Some(var)) = (parsed[field].as_str(), var_name.as_str()) {
                    vars.insert(var.to_string(), val.to_string());
                }
            }
        }
    }
    faults
}

fn run_corpus(c: &Corpus) {
    let root = corpus_dir();
    let dir = root.join(c.dir);
    let mut files = vec![(
        "metaobjects/meta.json".to_string(),
        std::fs::read_to_string(dir.join("meta.json")).unwrap(),
    )];
    if let Some(config) = c.config {
        files.push((
            ROOT_CONFIG.to_string(),
            std::fs::read_to_string(root.join(config)).unwrap(),
        ));
    }
    // The transport is opt-in: the project lists it, as `cargo meta init --transport` does.
    files.push((
        GENERATOR_LIST_FILE.to_string(),
        common::crate_generator_list(),
    ));
    let files: Vec<(&str, &str)> = files
        .iter()
        .map(|(p, t)| (p.as_str(), t.as_str()))
        .collect();
    let project = Scratch::project(&format!("api-{}", c.tag), &files);
    generate_all(&project, &[]);
    let deps = probe_dependencies(c);
    let ws = generated_workspace(
        &format!("api-{}-ws", c.tag),
        &project,
        Some((&deps, PROBE_MAIN)),
    );
    // Each corpus's probe is its own package, so their binaries never overwrite each other.
    let package = format!("probe_{}", c.tag.replace('-', "_"));
    ws.write(
        "probe/Cargo.toml",
        &format!(
            "[package]\nname = \"{package}\"\nversion = \"0.0.0\"\nedition = \"2021\"\npublish = false\n\n[dependencies]\n{deps}"
        ),
    );
    let pieces = if c.dir == "rules" {
        include_str!("common/rules_pieces.rs")
    } else {
        ""
    };
    ws.write(
        "probe/src/corpus.rs",
        &format!("#![allow(dead_code, unused_imports)]\n{pieces}{}", c.module),
    );
    ws.write("probe/schema.sql", c.schema);
    ws.write(
        "probe/seed.json",
        &std::fs::read_to_string(dir.join("seed.json")).unwrap(),
    );
    if c.tag == "core" || c.tag == "guarded" {
        assert_formatted(&ws);
    }
    assert_builds(&ws, &format!("the {} corpus", c.tag));
    let built = cargo(ws.path(), &["build", "-q", "-p", &package]);
    assert!(
        built.status.success(),
        "{}",
        String::from_utf8_lossy(&built.stderr)
    );
    assert_pinned(&ws);
    let binary = target_dir().join("debug").join(&package);
    let mut faults = Vec::new();
    let mut list = scenarios(&root.join(c.scenarios));
    let gaps = listed_gaps(&format!("api-contract-conformance/{}/", c.scenarios));
    list.retain(|(name, _)| !gaps.contains(name));
    assert!(!list.is_empty(), "{} has no scenarios", c.scenarios);
    let mut requests = 0;
    for (name, doc) in &list {
        requests += doc["requests"].as_array().map_or(0, Vec::len);
        let failed = run_scenario(&binary, name, doc);
        if failed.is_empty() {
            proof::prove(&format!("api-contract-conformance/{}/{name}", c.scenarios));
        }
        faults.extend(failed);
    }
    eprintln!("{}: {} scenarios, {requests} requests", c.tag, list.len());
    assert!(
        faults.is_empty(),
        "{} corpus:\n{}",
        c.tag,
        faults.join("\n")
    );
    if c.tag == "list-query" {
        proof::prove("own/list-query-generated");
    }
}

#[test]
fn the_generated_transport_answers_the_shared_rest_contract() {
    for c in corpora() {
        run_corpus(&c);
    }
}

fn find_bun_executable() -> Option<PathBuf> {
    let path_env = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_env) {
        let candidate = dir.join(if cfg!(windows) { "bun.exe" } else { "bun" });
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

#[test]
fn runtime_screen_against_live_generated_server() {
    let Some(bun) = find_bun_executable() else {
        if std::env::var("MO_RUNTIME_SCREEN_EXPECT").as_deref() == Ok("1") {
            panic!("MO_RUNTIME_SCREEN_EXPECT=1 but `bun` is not on PATH");
        }
        eprintln!("skipping runtime_screen_against_live_generated_server: `bun` not on PATH");
        return;
    };

    let root = corpus_dir();
    let repo_root = root
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .canonicalize()
        .unwrap();
    let script = repo_root.join("examples/dynamic-grid/scripts/prove-runtime-screen.tsx");
    assert!(
        script.is_file(),
        "missing proof script: {}",
        script.display()
    );

    let meta_text = std::fs::read_to_string(root.join("meta.json")).unwrap();
    let mut registry =
        metaobjects::providers::compose_registry(&metaobjects::providers::core_providers())
            .unwrap();
    registry.seal();
    let loaded = metaobjects::loader::Loader::new(&registry)
        .strict(true)
        .load_sources(&[("meta.json".to_string(), meta_text.clone())]);
    assert!(loaded.errors.is_empty(), "{:?}", loaded.errors);
    let served_meta = metaobjects::meta_endpoint::meta_json(&loaded.tree, loaded.root);

    let c = corpora()
        .into_iter()
        .find(|c| c.tag == "core")
        .expect("core corpus present");
    let config_text = std::fs::read_to_string(root.join(ROOT_CONFIG)).unwrap();
    let gen_list = common::crate_generator_list();
    let project = Scratch::project(
        "api-core-runtime-screen",
        &[
            ("metaobjects/meta.json", &meta_text),
            (ROOT_CONFIG, &config_text),
            (GENERATOR_LIST_FILE, &gen_list),
        ],
    );
    generate_all(&project, &[]);
    let deps = probe_dependencies(&c);
    let ws = generated_workspace(
        "api-core-runtime-screen-ws",
        &project,
        Some((&deps, PROBE_MAIN)),
    );
    let package = "probe_core_runtime_screen";
    ws.write(
        "probe/Cargo.toml",
        &format!(
            "[package]\nname = \"{package}\"\nversion = \"0.0.0\"\nedition = \"2021\"\npublish = false\n\n[dependencies]\n{deps}"
        ),
    );
    ws.write(
        "probe/src/corpus.rs",
        &format!("#![allow(dead_code, unused_imports)]\n{}", c.module),
    );
    ws.write("probe/schema.sql", c.schema);
    ws.write(
        "probe/seed.json",
        &std::fs::read_to_string(root.join("seed.json")).unwrap(),
    );
    ws.write("served-meta.json", &served_meta);

    let built = cargo(ws.path(), &["build", "-q", "-p", package]);
    assert!(
        built.status.success(),
        "{}",
        String::from_utf8_lossy(&built.stderr)
    );
    let binary = target_dir().join("debug").join(package);
    let server = Server::start_with_meta(&binary, &ws.path().join("served-meta.json"));
    let base_url = format!("http://{}/api", server.addr);

    let out = Command::new(&bun)
        .arg("run")
        .arg(&script)
        .current_dir(&repo_root)
        .env("MO_LIVE_BASE_URL", &base_url)
        .env("MO_LIVE_BACKEND", "rust")
        .output()
        .expect("spawn bun runtime screen proof");
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    if !stdout.trim().is_empty() {
        println!("{}", stdout.trim());
    }
    assert!(
        out.status.success(),
        "runtime screen proof failed:\nstdout:\n{stdout}\nstderr:\n{stderr}"
    );
    assert!(
        stdout.contains("[runtime-screen] backend=rust "),
        "missing proof summary line:\n{stdout}"
    );
}

#[test]
fn the_generated_transport_answers_the_m2m_limit_and_traversal_scenarios() {
    let root = corpus_dir();
    let dir = root.join("m2m");
    let mut meta: Value =
        serde_json::from_str(&std::fs::read_to_string(dir.join("meta.json")).unwrap()).unwrap();
    // Keep the non-TPH entities of the shared m2m corpus (the TPH cases are a listed gap).
    const TPH_ONLY: &[&str] = &[
        "Account",
        "ScopedAccount",
        "MemberAccount",
        "GuestAccount",
        "AccountTag",
        "ScopedAccountTag",
        "MemberAccountTag",
        "PostReviewer",
    ];
    let children = meta["metadata.root"]["children"].as_array_mut().unwrap();
    children.retain(|entry| {
        let Some(name) = entry["object.entity"]["name"].as_str() else {
            return true;
        };
        !TPH_ONLY.contains(&name)
    });
    for entry in children.iter_mut() {
        if entry["object.entity"]["name"].as_str() == Some("Post")
            && let Some(post_children) = entry["object.entity"]["children"].as_array_mut()
        {
            post_children
                .retain(|c| c["relationship.association"]["name"].as_str() != Some("reviewers"));
        }
    }
    let meta_text = serde_json::to_string_pretty(&meta).unwrap();
    let config_text = std::fs::read_to_string(root.join(ROOT_CONFIG)).unwrap();
    let gen_list = common::crate_generator_list();
    let project = Scratch::project(
        "api-m2m-non-tph",
        &[
            ("metaobjects/meta.json", &meta_text),
            (ROOT_CONFIG, &config_text),
            (GENERATOR_LIST_FILE, &gen_list),
        ],
    );
    generate_all(&project, &[]);
    let c = Corpus {
        tag: "m2m-non-tph",
        dir: "m2m",
        config: Some(ROOT_CONFIG),
        scenarios: "m2m/scenarios",
        schema: r#"CREATE TABLE "posts" ("id" INTEGER PRIMARY KEY NOT NULL, "title" TEXT NOT NULL);
CREATE TABLE "tags" ("id" INTEGER PRIMARY KEY NOT NULL, "name" TEXT NOT NULL);
CREATE TABLE "post_tags" ("postId" INTEGER NOT NULL, "tagId" INTEGER NOT NULL, PRIMARY KEY ("postId", "tagId"));
CREATE TABLE "people" ("id" INTEGER PRIMARY KEY NOT NULL, "name" TEXT NOT NULL);
CREATE TABLE "follows" ("followerId" INTEGER NOT NULL, "followeeId" INTEGER NOT NULL, PRIMARY KEY ("followerId", "followeeId"));
CREATE TABLE "friendships" ("personAId" INTEGER NOT NULL, "personBId" INTEGER NOT NULL, PRIMARY KEY ("personAId", "personBId"));
CREATE TABLE "blog_categories" ("id" INTEGER PRIMARY KEY NOT NULL, "name" TEXT NOT NULL);
"#,
        module: r#"
pub const TABLES: &[(&str, &meta_store::Table)] = &[
    ("posts", &acme_social_store::post::TABLE),
    ("tags", &acme_social_store::tag::TABLE),
    ("post_tags", &acme_social_store::post_tag::TABLE),
    ("people", &acme_social_store::person::TABLE),
    ("follows", &acme_social_store::follow::TABLE),
    ("friendships", &acme_social_store::friendship::TABLE),
    ("blog_categories", &acme_social_store::post_category::TABLE),
];

pub fn app(pool: sqlx::SqlitePool) -> axum::Router {
    acme_social_http::router(acme_social_service::SocialService::<_, ()>::new(pool), ())
}
"#,
        crates: &[
            "acme_social_store",
            "acme_social_service",
            "acme_social_http",
        ],
    };
    let deps = probe_dependencies(&c);
    let ws = generated_workspace("api-m2m-non-tph-ws", &project, Some((&deps, PROBE_MAIN)));
    let package = "probe_m2m_non_tph";
    ws.write(
        "probe/Cargo.toml",
        &format!(
            "[package]\nname = \"{package}\"\nversion = \"0.0.0\"\nedition = \"2021\"\npublish = false\n\n[dependencies]\n{deps}"
        ),
    );
    ws.write(
        "probe/src/corpus.rs",
        &format!("#![allow(dead_code, unused_imports)]\n{}", c.module),
    );
    ws.write("probe/schema.sql", c.schema);
    ws.write(
        "probe/seed.json",
        &std::fs::read_to_string(dir.join("seed.json")).unwrap(),
    );
    assert_builds(&ws, "the m2m non-tph corpus");
    let built = cargo(ws.path(), &["build", "-q", "-p", package]);
    assert!(
        built.status.success(),
        "{}",
        String::from_utf8_lossy(&built.stderr)
    );
    assert_pinned(&ws);
    let binary = target_dir().join("debug").join(package);
    let mut faults = Vec::new();
    let list: Vec<_> = scenarios(&root.join(c.scenarios))
        .into_iter()
        .filter(|(name, _)| !name.starts_with("tph-"))
        .collect();
    assert!(!list.is_empty(), "m2m has no non-tph scenarios");
    let mut requests = 0;
    for (name, doc) in &list {
        requests += doc["requests"].as_array().map_or(0, Vec::len);
        let failed = run_scenario(&binary, name, doc);
        if failed.is_empty() {
            proof::prove(&format!("api-contract-conformance/m2m/scenarios/{name}"));
        }
        faults.extend(failed);
    }
    eprintln!("m2m-non-tph: {} scenarios, {requests} requests", list.len());
    assert!(
        faults.is_empty(),
        "m2m-non-tph corpus:\n{}",
        faults.join("\n")
    );
}

#[test]
fn the_generated_transport_handles_composite_identity_format_field_and_marker_types() {
    // Proves F13 (wrong typed value in Rust's own marker -> 400 pagination.invalid_value),
    // F15 (entity with @filterable field named `format` serves ?format=csv & ?filter[format]=pdf),
    // and F16 (entity with composite primary identity pages with withNext/after + tie-break).
    let meta_text = r#"{
  "metadata.root": {
    "package": "acme::catalog",
    "children": [
      {
        "object.entity": {
          "name": "Asset",
          "children": [
            { "source.rdb": { "@table": "assets" } },
            { "field.long": { "name": "id", "@filterable": true, "@sortable": true } },
            { "field.string": { "name": "format", "@filterable": true, "@sortable": true } },
            { "field.int": { "name": "size", "@filterable": true, "@sortable": true } },
            {
              "field.enum": {
                "name": "kind",
                "@values": ["doc", "img", "vid"],
                "@intValueMap": { "doc": 1, "img": 2, "vid": 3 },
                "@filterable": true,
                "@sortable": true
              }
            },
            { "identity.primary": { "name": "pk", "@fields": "id" } }
          ]
        }
      },
      {
        "object.entity": {
          "name": "LineItem",
          "children": [
            { "source.rdb": { "@table": "line_items" } },
            { "field.string": { "name": "orderCode", "@filterable": true, "@sortable": true } },
            { "field.int": { "name": "seq", "@filterable": true, "@sortable": true } },
            { "field.string": { "name": "tier", "@filterable": true, "@sortable": true } },
            { "identity.primary": { "name": "pk", "@fields": ["orderCode", "seq"] } }
          ]
        }
      }
    ]
  }
}"#;
    let config_text = std::fs::read_to_string(corpus_dir().join(ROOT_CONFIG)).unwrap();
    let gen_list = common::crate_generator_list();
    let project = Scratch::project(
        "api-list-14-edge",
        &[
            ("metaobjects/meta.json", meta_text),
            (ROOT_CONFIG, &config_text),
            (GENERATOR_LIST_FILE, &gen_list),
        ],
    );
    generate_all(&project, &[]);
    let c = Corpus {
        tag: "list-14-edge",
        dir: "",
        config: Some(ROOT_CONFIG),
        scenarios: "",
        schema: r#"CREATE TABLE "assets" (
    "id" INTEGER PRIMARY KEY NOT NULL,
    "format" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "kind" INTEGER NOT NULL
);
CREATE TABLE "line_items" (
    "orderCode" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "tier" TEXT NOT NULL,
    PRIMARY KEY ("orderCode", "seq")
);
"#,
        module: r#"
pub const TABLES: &[(&str, &meta_store::Table)] = &[
    ("assets", &acme_catalog_store::asset::TABLE),
    ("line_items", &acme_catalog_store::line_item::TABLE),
];

pub fn app(pool: sqlx::SqlitePool) -> axum::Router {
    acme_catalog_http::router_with_export_max_rows(
        acme_catalog_service::CatalogService::<_, ()>::new(pool),
        (),
        60,
    )
}
"#,
        crates: &[
            "acme_catalog_store",
            "acme_catalog_service",
            "acme_catalog_http",
        ],
    };
    let deps = probe_dependencies(&c);
    let ws = generated_workspace("api-list-14-edge-ws", &project, Some((&deps, PROBE_MAIN)));
    let package = "probe_list_14_edge";
    ws.write(
        "probe/Cargo.toml",
        &format!(
            "[package]\nname = \"{package}\"\nversion = \"0.0.0\"\nedition = \"2021\"\npublish = false\n\n[dependencies]\n{deps}"
        ),
    );
    ws.write(
        "probe/src/corpus.rs",
        &format!("#![allow(dead_code, unused_imports)]\n{}", c.module),
    );
    ws.write("probe/schema.sql", c.schema);
    ws.write(
        "probe/seed.json",
        r#"{
  "assets": [
    { "id": 1, "format": "pdf", "size": 100, "kind": "doc" },
    { "id": 2, "format": "png", "size": 200, "kind": "img" }
  ],
  "line_items": [
    { "orderCode": "B", "seq": 1, "tier": "gold" },
    { "orderCode": "A", "seq": 2, "tier": "gold" },
    { "orderCode": "A", "seq": 1, "tier": "gold" },
    { "orderCode": "A", "seq": 3, "tier": "silver" }
  ]
}"#,
    );
    assert_formatted(&ws);
    assert_builds(&ws, "list-14 edge cases");
    let built = cargo(ws.path(), &["build", "-q", "-p", package]);
    assert!(
        built.status.success(),
        "{}",
        String::from_utf8_lossy(&built.stderr)
    );
    assert_pinned(&ws);
    let binary = target_dir().join("debug").join(package);

    // Rust's own marker format with wrong int and wrong enum values:
    // {"s":[["size","asc"],["id","asc"]],"v":["not-an-int",1]}
    let bad_int_marker =
        "eyJzIjpbWyJzaXplIiwiYXNjIl0sWyJpZCIsImFzYyJdXSwidiI6WyJub3QtYW4taW50IiwxXX0";
    // {"s":[["kind","asc"],["id","asc"]],"v":["bogus",1]}
    let bad_enum_marker = "eyJzIjpbWyJraW5kIiwiYXNjIl0sWyJpZCIsImFzYyJdXSwidiI6WyJib2d1cyIsMV19";

    let scenario: Value = serde_json::json!({
        "name": "rust-list-14-edge",
        "requests": [
            {
                "id": "f15-csv",
                "method": "GET",
                "path": "/api/assets?format=csv",
                "expect": {
                    "status": 200,
                    "body": { "text": "id,format,size,kind\r\n1,pdf,100,doc\r\n2,png,200,img\r\n" }
                }
            },
            {
                "id": "f15-filter-format",
                "method": "GET",
                "path": "/api/assets?filter[format]=pdf",
                "expect": {
                    "status": 200,
                    "body": { "ids": [1] }
                }
            },
            {
                "id": "f13-bad-int-marker",
                "method": "GET",
                "path": format!("/api/assets?sort=size:asc&after={bad_int_marker}"),
                "expect": {
                    "status": 400,
                    "body": { "error": "pagination.invalid_value", "param": "after" }
                }
            },
            {
                "id": "f13-bad-enum-marker",
                "method": "GET",
                "path": format!("/api/assets?sort=kind:asc&after={bad_enum_marker}"),
                "expect": {
                    "status": 400,
                    "body": { "error": "pagination.invalid_value", "param": "after" }
                }
            },
            {
                "id": "f16-tie-break-order",
                "method": "GET",
                "path": "/api/line_items?sort=tier:asc&format=csv",
                "expect": {
                    "status": 200,
                    "body": { "text": "orderCode,seq,tier\r\nA,1,gold\r\nA,2,gold\r\nB,1,gold\r\nA,3,silver\r\n" }
                }
            },
            {
                "id": "f16-page1",
                "method": "GET",
                "path": "/api/line_items?sort=tier:asc&limit=2&withNext=1",
                "capture": { "next": "m1" },
                "expect": {
                    "status": 200,
                    "body": {
                        "envelope": true,
                        "rowsLength": 2,
                        "nextIsString": true
                    }
                }
            },
            {
                "id": "f16-page2",
                "method": "GET",
                "path": "/api/line_items?sort=tier:asc&limit=2&after={{m1}}",
                "expect": {
                    "status": 200,
                    "body": {
                        "equals": {
                            "rows": [
                                { "orderCode": "B", "seq": 1, "tier": "gold" },
                                { "orderCode": "A", "seq": 3, "tier": "silver" }
                            ],
                            "next": null
                        }
                    }
                }
            }
        ]
    });
    let faults = run_scenario(&binary, "rust-list-14-edge", &scenario);
    assert!(
        faults.is_empty(),
        "rust-list-14-edge:\n{}",
        faults.join("\n")
    );
}

#[test]
fn text_sort_case_on_postgres_with_non_c_collation() {
    let docker = |args: &[&str]| -> Option<String> {
        let out = Command::new("docker").args(args).output().ok()?;
        out.status
            .success()
            .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
    };
    if docker(&["info", "--format", "{{.ServerVersion}}"]).is_none() {
        eprintln!("docker unavailable; skipping Rust Postgres text-sort-case test");
        return;
    }
    let image = std::env::var("MO_RUST_PG_IMAGE").unwrap_or_else(|_| "postgres:18-alpine".into());
    let id = docker(&[
        "run",
        "-d",
        "--rm",
        "--label",
        "dev.metaobjects.rust-text-sort-case=1",
        "--tmpfs",
        "/var/lib/postgresql:rw,size=1g",
        "-e",
        "POSTGRES_PASSWORD=test",
        "-p",
        "127.0.0.1::5432",
        &image,
        "-c",
        "fsync=off",
        "-c",
        "synchronous_commit=off",
        "-c",
        "full_page_writes=off",
    ])
    .expect("docker started postgres");
    struct Guard(String);
    impl Drop for Guard {
        fn drop(&mut self) {
            let _ = Command::new("docker")
                .args(["rm", "-f", "-v", &self.0])
                .output();
        }
    }
    let _guard = Guard(id.clone());
    let port = docker(&["port", &id, "5432/tcp"])
        .expect("published port")
        .lines()
        .next()
        .unwrap()
        .rsplit(':')
        .next()
        .unwrap()
        .to_string();
    let started = std::time::Instant::now();
    while docker(&[
        "exec",
        &id,
        "pg_isready",
        "-q",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
    ])
    .is_none()
    {
        assert!(
            started.elapsed() < std::time::Duration::from_secs(90),
            "Postgres did not come up"
        );
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    let pg_url = format!("postgres://postgres:test@127.0.0.1:{port}/postgres");

    let root = corpus_dir();
    let dir = root.join("text-sort-case");
    let meta = std::fs::read_to_string(dir.join("meta.json")).unwrap();
    let cfg = std::fs::read_to_string(root.join(ROOT_CONFIG)).unwrap();
    let gen_list = common::crate_generator_list();
    let project = Scratch::project(
        "api-text-sort-case-pg",
        &[
            ("metaobjects/meta.json", meta.as_str()),
            (ROOT_CONFIG, cfg.as_str()),
            (GENERATOR_LIST_FILE, gen_list.as_str()),
        ],
    );
    generate_all(&project, &[]);

    let pg_main = r##"
use serde_json::Value;
use sqlx::postgres::PgPoolOptions;

const PG_SCHEMA: &str = r#"
DROP TABLE IF EXISTS "items";
DROP TABLE IF EXISTS "labels";
CREATE TABLE "items" (
    "id" BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    "name" VARCHAR(100) COLLATE "en-x-icu" NOT NULL,
    "aisle" VARCHAR(40) COLLATE "en-x-icu" NOT NULL,
    "rank" INTEGER NOT NULL,
    "note" VARCHAR(100) COLLATE "en-x-icu",
    "memo" VARCHAR(100) COLLATE "en-x-icu",
    "grade" TEXT COLLATE "en-x-icu" NOT NULL,
    "tier" INTEGER NOT NULL
);
CREATE TABLE "labels" (
    "id" BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    "name" VARCHAR(100) COLLATE "en-x-icu" NOT NULL
);
"#;

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let url = std::env::var("PG_URL").unwrap();
    let pool = PgPoolOptions::new().max_connections(4).connect(&url).await.unwrap();
    sqlx::raw_sql(PG_SCHEMA).execute(&pool).await.unwrap();
    let seed: Value = serde_json::from_str(include_str!("../seed.json")).unwrap();
    for row in seed["items"].as_array().unwrap() {
        let tier = if row["tier"].as_str().unwrap() == "high" { 2i32 } else { 1i32 };
        sqlx::query(
            r#"INSERT INTO "items" ("id","name","aisle","rank","note","grade","tier") VALUES ($1,$2,$3,$4,$5,$6,$7)"#,
        )
        .bind(row["id"].as_i64().unwrap())
        .bind(row["name"].as_str().unwrap())
        .bind(row["aisle"].as_str().unwrap())
        .bind(row["rank"].as_i64().unwrap() as i32)
        .bind(row["note"].as_str())
        .bind(row["grade"].as_str().unwrap())
        .bind(tier)
        .execute(&pool)
        .await
        .unwrap();
    }
    for row in seed["labels"].as_array().unwrap() {
        sqlx::query(r#"INSERT INTO "labels" ("id","name") VALUES ($1,$2)"#)
            .bind(row["id"].as_i64().unwrap())
            .bind(row["name"].as_str().unwrap())
            .execute(&pool)
            .await
            .unwrap();
    }
    let app = axum::Router::new().nest(
        "/api",
        acme_produce_http::router(acme_produce_service::ProduceService::<_, ()>::new(pool), ()),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    println!("{}", listener.local_addr().unwrap());
    use std::io::Write;
    std::io::stdout().flush().unwrap();
    axum::serve(listener, app).await.unwrap();
}
"##;

    let deps = [
        "acme_produce_store = { path = \"../out/acme_produce_store\" }\n",
        "acme_produce_service = { path = \"../out/acme_produce_service\" }\n",
        "acme_produce_http = { path = \"../out/acme_produce_http\" }\n",
        "meta_http = { path = \"../out/meta_http\" }\n",
        "meta_store = { path = \"../out/meta_store\" }\n",
        "axum = { version = \"0.8\", default-features = false, features = [\"http1\", \"tokio\"] }\n",
        "serde = \"1\"\nserde_json = \"1\"\n",
        "sqlx = { version = \"0.8\", default-features = false, features = [\"postgres\", \"runtime-tokio\"] }\n",
        "tokio = { version = \"1\", features = [\"rt\", \"macros\", \"net\"] }\n",
    ]
    .concat();
    let ws = generated_workspace("api-text-sort-case-pg-ws", &project, Some((&deps, pg_main)));
    let package = "probe_text_sort_case_pg";
    ws.write(
        "probe/Cargo.toml",
        &format!(
            "[package]\nname = \"{package}\"\nversion = \"0.0.0\"\nedition = \"2021\"\npublish = false\n\n[dependencies]\n{deps}"
        ),
    );
    ws.write(
        "probe/seed.json",
        &std::fs::read_to_string(dir.join("seed.json")).unwrap(),
    );
    assert_builds(&ws, "text-sort-case-pg");
    let built = cargo(ws.path(), &["build", "-q", "-p", package]);
    assert!(
        built.status.success(),
        "{}",
        String::from_utf8_lossy(&built.stderr)
    );
    let binary = target_dir().join("debug").join(package);

    let mut child = Command::new(&binary)
        .env("PG_URL", &pg_url)
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("spawn pg probe");
    let mut addr = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut addr)
        .unwrap();
    let addr = addr.trim().to_string();
    assert!(!addr.is_empty(), "pg probe exited without printing a port");

    let mut faults = Vec::new();
    for (name, doc) in scenarios(&root.join("text-sort-case/scenarios")) {
        let mut vars: std::collections::HashMap<String, String> = std::collections::HashMap::new();
        for r in doc["requests"].as_array().unwrap() {
            let id = r["id"].as_str().unwrap_or("?");
            let method = r["method"].as_str().unwrap();
            let mut path = r["path"].as_str().unwrap().to_string();
            for (k, v) in &vars {
                path = path.replace(&format!("{{{{{k}}}}}"), v);
            }
            let headers: Vec<(String, String)> = r["headers"]
                .as_object()
                .map(|h| {
                    h.iter()
                        .map(|(k, v)| {
                            (
                                k.clone(),
                                v.as_str().map_or_else(|| v.to_string(), str::to_string),
                            )
                        })
                        .collect()
                })
                .unwrap_or_default();
            let body = match (r.get("rawBody"), r.get("body")) {
                (Some(raw), _) => Some(raw.as_str().unwrap().to_string()),
                (None, Some(b)) => Some(b.to_string()),
                _ => None,
            };
            let (status, resp_headers, text) =
                send(&addr, method, &path, &headers, body.as_deref());
            for f in check(status, &resp_headers, &text, &r["expect"]) {
                faults.push(format!(
                    "postgres(en-x-icu) {name} {id} {method} {path}: {f}"
                ));
            }
            if let Some(cap) = r.get("capture").and_then(Value::as_object)
                && let Ok(parsed) = serde_json::from_str::<Value>(&text)
            {
                for (field, var_name) in cap {
                    if let (Some(val), Some(var)) = (parsed[field].as_str(), var_name.as_str()) {
                        vars.insert(var.to_string(), val.to_string());
                    }
                }
            }
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    assert!(
        faults.is_empty(),
        "text-sort-case on Postgres (en-x-icu):\n{}",
        faults.join("\n")
    );
}

#[test]
fn the_generated_transport_answers_secret_fields_tph() {
    run_corpus(&Corpus {
        tag: "secret-fields-tph",
        dir: "secret-fields/tph",
        config: Some(ROOT_CONFIG),
        scenarios: "secret-fields/tph/scenarios",
        schema: r#"CREATE TABLE "auths" (
    "id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
    "type" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "issuedCurrency" TEXT,
    "autoCreatedAt" TEXT,
    "autoUpdatedAt" TEXT,
    "quantity" INTEGER,
    "couponAmount" TEXT,
    "approver" TEXT
);
"#,
        module: r#"
pub const TABLES: &[(&str, &meta_store::Table)] = &[("auths", &acme_auth_store::auth::TABLE)];

pub fn app(pool: sqlx::SqlitePool) -> axum::Router {
    acme_auth_http::router(acme_auth_service::AuthService::<_, ()>::new(pool), ())
}
"#,
        crates: &["acme_auth_store", "acme_auth_service", "acme_auth_http"],
    });
}
