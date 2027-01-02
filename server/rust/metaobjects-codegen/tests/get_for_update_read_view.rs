//! `meta_store::get_for_update` on a write-through entity with a required view-only field:
//! locking the base table row must not try to deserialize base-table columns into the full entity
//! type before reading the replica view, must keep the `FOR UPDATE` row lock on the base table
//! inside the transaction on Postgres, and must select from the base table only what is needed to
//! lock and find the row.

mod common;

use std::process::Command;

use common::{
    Scratch, assert_builds, assert_formatted, assert_pinned, generate_all, generated_workspace,
};
use metaobjects_codegen::generator_list::GENERATOR_LIST_FILE;

const MODEL: &str = r#"{
  "metadata.root": {
    "package": "acme::orders",
    "children": [
      {
        "object.entity": {
          "name": "Customer",
          "children": [
            { "source.rdb": { "@table": "customers" } },
            { "field.long": { "name": "id" } },
            { "field.string": { "name": "name", "@required": true, "@maxLength": 80 } },
            { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
          ]
        }
      },
      {
        "object.entity": {
          "name": "Order",
          "children": [
            { "source.rdb": { "@role": "primary", "@table": "orders" } },
            { "source.rdb": { "@role": "replica", "@kind": "view", "@view": "v_order_with_customer" } },
            { "field.long": { "name": "id" } },
            { "field.long": { "name": "customerId", "@required": true } },
            { "field.int": { "name": "amount", "@required": true } },
            {
              "field.enum": {
                "name": "status",
                "@values": ["open", "approved"],
                "@default": "open",
                "@required": true,
                "children": [
                  { "transition.action": { "name": "approve", "@from": ["open"], "@to": "approved", "@public": true } }
                ]
              }
            },
            {
              "field.string": {
                "name": "customerName",
                "@required": true,
                "children": [
                  { "origin.passthrough": { "@from": "Customer.name", "@via": "Order.customer" } }
                ]
              }
            },
            { "relationship.association": { "name": "customer", "@objectRef": "Customer", "@cardinality": "one" } },
            { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
            { "identity.reference": { "name": "fkCustomer", "@fields": ["customerId"], "@references": "Customer" } }
          ]
        }
      }
    ]
  }
}"#;

const CONFIG: &str = r#"{ "schema_version": 1 }"#;

const PROBE_DEPS: &str = r#"acme_orders = { path = "../out/acme_orders" }
acme_orders_store = { path = "../out/acme_orders_store" }
acme_orders_service = { path = "../out/acme_orders_service" }
meta_store = { path = "../out/meta_store" }
serde_json = "1"
sqlx = { version = "0.8", default-features = false, features = ["runtime-tokio", "sqlite", "postgres"] }
tokio = { version = "1", features = ["rt", "macros"] }
"#;

const PROBE_MAIN: &str = r##"
use acme_orders::Order;
use acme_orders_service::OrdersService;
use acme_orders_store::order;
use meta_store::{Bind, Column, Conn, Engine, StoreError};
use serde_json::{Map, Value};
use sqlx::postgres::PgPoolOptions;
use sqlx::sqlite::SqlitePoolOptions;

struct SpyConn<'a, C: Conn + ?Sized> {
    inner: &'a mut C,
    queries: Vec<(String, usize)>,
}

impl<'a, C: Conn + ?Sized> Conn for SpyConn<'a, C> {
    fn engine(&self) -> Engine {
        self.inner.engine()
    }

    async fn rows<'b>(
        &'b mut self,
        sql: &'b str,
        binds: Vec<Bind>,
        columns: &'b [Column],
    ) -> Result<Vec<Map<String, Value>>, StoreError> {
        self.queries.push((sql.to_string(), columns.len()));
        self.inner.rows(sql, binds, columns).await
    }

    async fn scalar<'b>(&'b mut self, sql: &'b str, binds: Vec<Bind>) -> Result<i64, StoreError> {
        self.inner.scalar(sql, binds).await
    }

    async fn execute<'b>(&'b mut self, sql: &'b str, binds: Vec<Bind>) -> Result<u64, StoreError> {
        self.inner.execute(sql, binds).await
    }
}

async fn test_sqlite() {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::raw_sql(
        r#"
        CREATE TABLE customers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL
        );
        CREATE TABLE orders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            customer_id INTEGER NOT NULL REFERENCES customers(id),
            amount INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'open'
        );
        CREATE VIEW v_order_with_customer AS
        SELECT o.id, o.customer_id, o.amount, o.status, c.name AS customer_name
        FROM orders o
        JOIN customers c ON c.id = o.customer_id;
        INSERT INTO customers (id, name) VALUES (1, 'Ada Lovelace'), (2, 'Grace Hopper');
        INSERT INTO orders (id, customer_id, amount, status) VALUES (1, 1, 100, 'open'), (2, 2, 200, 'open');
        "#,
    )
    .execute(&pool)
    .await
    .unwrap();

    // Direct get_for_update through SpyConn: checks base table without decoding all columns,
    // then reads the full row (including required view-only customer_name) from the view.
    let mut tx = pool.begin().await.unwrap();
    {
        let mut spy = SpyConn { inner: &mut *tx, queries: Vec::new() };
        let got: Option<Order> = meta_store::get_for_update(&mut spy, &order::TABLE, 1_i64)
            .await
            .expect("get_for_update must succeed for entity with required view-only field");
        let row = got.expect("row 1 exists");
        assert_eq!(row.id, 1);
        assert_eq!(row.customer_name, "Ada Lovelace");
        assert_eq!(spy.queries.len(), 2, "expected lock query then view read: {:?}", spy.queries);
        assert_eq!(
            spy.queries[0].1, 0,
            "base-table lock query should not decode base columns: {:?}",
            spy.queries[0]
        );
        assert!(
            spy.queries[0].0.contains(r#"FROM "orders""#) && !spy.queries[0].0.contains(r#""amount""#),
            "base-table query should select only what is needed to lock/find: {}",
            spy.queries[0].0
        );
        assert!(
            spy.queries[1].0.contains(r#"FROM "v_order_with_customer""#),
            "second query should read from view: {}",
            spy.queries[1].0
        );
    }
    // Missing row returns Ok(None) without hitting the view.
    {
        let mut spy = SpyConn { inner: &mut *tx, queries: Vec::new() };
        let missing: Option<Order> = meta_store::get_for_update(&mut spy, &order::TABLE, 999_i64)
            .await
            .expect("missing row returns Ok(None)");
        assert!(missing.is_none());
        assert_eq!(spy.queries.len(), 1);
    }
    tx.rollback().await.unwrap();

    // End-to-end generated service transition command (which calls get_for_update internally).
    let svc: OrdersService<_, ()> = OrdersService::new(pool.clone());
    let approved = svc
        .approve_order(None, 1)
        .await
        .expect("service transition approve_order succeeds with required view-only field");
    assert_eq!(approved.id, 1);
    assert_eq!(approved.customer_name, "Ada Lovelace");
}

async fn test_postgres(url: &str) {
    let pool = PgPoolOptions::new().max_connections(4).connect(url).await.unwrap();
    sqlx::raw_sql(
        r#"
        CREATE TABLE customers (
            id BIGSERIAL PRIMARY KEY,
            name TEXT NOT NULL
        );
        CREATE TABLE orders (
            id BIGSERIAL PRIMARY KEY,
            customer_id BIGINT NOT NULL REFERENCES customers(id),
            amount INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'open'
        );
        CREATE VIEW v_order_with_customer AS
        SELECT o.id, o.customer_id, o.amount, o.status, c.name AS customer_name
        FROM orders o
        JOIN customers c ON c.id = o.customer_id;
        INSERT INTO customers (id, name) VALUES (1, 'Ada Lovelace'), (2, 'Grace Hopper');
        INSERT INTO orders (id, customer_id, amount, status) VALUES (1, 1, 100, 'open'), (2, 2, 200, 'open');
        "#,
    )
    .execute(&pool)
    .await
    .unwrap();

    // Open tx1 and call get_for_update on row 1.
    let mut tx1 = pool.begin().await.unwrap();
    let got: Option<Order> = {
        let mut spy = SpyConn { inner: &mut *tx1, queries: Vec::new() };
        let res = meta_store::get_for_update(&mut spy, &order::TABLE, 1_i64)
            .await
            .expect("Postgres get_for_update must succeed with required view-only field");
        assert_eq!(spy.queries.len(), 2, "expected lock query then view read: {:?}", spy.queries);
        assert_eq!(spy.queries[0].1, 0, "base-table lock query should not decode base columns");
        assert!(
            spy.queries[0].0.contains(r#"FROM "orders""#) && spy.queries[0].0.ends_with(" FOR UPDATE"),
            "base-table query must lock with FOR UPDATE: {}",
            spy.queries[0].0
        );
        assert!(
            !spy.queries[0].0.contains(r#""amount""#),
            "base-table lock query should not select non-lock columns: {}",
            spy.queries[0].0
        );
        assert!(
            spy.queries[1].0.contains(r#"FROM "v_order_with_customer""#),
            "second query must read from view: {}",
            spy.queries[1].0
        );
        res
    };
    let row = got.expect("row 1 exists");
    assert_eq!(row.id, 1);
    assert_eq!(row.customer_name, "Ada Lovelace");

    // Prove on a second connection that tx1 actually holds the row lock on orders(id=1).
    let mut tx2 = pool.begin().await.unwrap();
    let lock_err = sqlx::query(r#"SELECT 1 FROM "orders" WHERE "id" = 1 FOR UPDATE NOWAIT"#)
        .fetch_one(&mut *tx2)
        .await
        .expect_err("row 1 must be locked by tx1's get_for_update");
    let db_err = lock_err.as_database_error().expect("database error");
    assert_eq!(
        db_err.code().as_deref(),
        Some("55P03"),
        "expected lock_not_available (55P03), got: {db_err}"
    );
    tx2.rollback().await.unwrap();

    // Row 2 is not locked.
    let mut tx3 = pool.begin().await.unwrap();
    sqlx::query(r#"SELECT 1 FROM "orders" WHERE "id" = 2 FOR UPDATE NOWAIT"#)
        .fetch_one(&mut *tx3)
        .await
        .expect("row 2 must remain unlocked");
    tx3.rollback().await.unwrap();

    // Release tx1 and confirm row 1 is unlocked again.
    tx1.rollback().await.unwrap();
    let mut tx4 = pool.begin().await.unwrap();
    sqlx::query(r#"SELECT 1 FROM "orders" WHERE "id" = 1 FOR UPDATE NOWAIT"#)
        .fetch_one(&mut *tx4)
        .await
        .expect("row 1 must be unlocked after tx1 ends");
    tx4.rollback().await.unwrap();

    // End-to-end generated service transition on Postgres.
    let svc: OrdersService<_, ()> = OrdersService::new(pool.clone());
    let approved = svc
        .approve_order(None, 1)
        .await
        .expect("Postgres service transition approve_order succeeds");
    assert_eq!(approved.id, 1);
    assert_eq!(approved.customer_name, "Ada Lovelace");
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    test_sqlite().await;
    if let Ok(url) = std::env::var("PG_URL") {
        test_postgres(&url).await;
    }
}
"##;

fn start_postgres() -> Option<(String, String)> {
    let docker = |args: &[&str]| -> Option<String> {
        let out = Command::new("docker").args(args).output().ok()?;
        out.status
            .success()
            .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
    };
    docker(&["info", "--format", "{{.ServerVersion}}"])?;
    let image = std::env::var("MO_RUST_PG_IMAGE").unwrap_or_else(|_| "postgres:18-alpine".into());
    let id = docker(&[
        "run",
        "-d",
        "--rm",
        "--label",
        "dev.metaobjects.rust-get-for-update-test=1",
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
        if started.elapsed() >= std::time::Duration::from_secs(90) {
            let _ = Command::new("docker")
                .args(["rm", "-f", "-v", &id])
                .output();
            panic!("Postgres did not come up");
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    Some((
        id,
        format!("postgres://postgres:test@127.0.0.1:{port}/postgres"),
    ))
}

#[test]
fn get_for_update_locks_base_row_and_reads_required_view_field_on_sqlite_and_postgres() {
    let gen_list = common::crate_generator_list();
    let project = Scratch::project(
        "get-for-update-view",
        &[
            ("metaobjects/meta.json", MODEL),
            (".metaobjects/config.json", CONFIG),
            (GENERATOR_LIST_FILE, gen_list.as_str()),
        ],
    );
    generate_all(&project, &[]);
    let ws = generated_workspace(
        "get-for-update-view-ws",
        &project,
        Some((PROBE_DEPS, PROBE_MAIN)),
    );
    assert_formatted(&ws);
    assert_builds(&ws, "get-for-update-view");
    assert_pinned(&ws);

    let pg = start_postgres();
    struct Guard(Option<String>);
    impl Drop for Guard {
        fn drop(&mut self) {
            if let Some(id) = self.0.take() {
                let _ = Command::new("docker")
                    .args(["rm", "-f", "-v", &id])
                    .output();
            }
        }
    }
    let _guard = Guard(pg.as_ref().map(|(id, _)| id.clone()));
    let mut cmd = Command::new(std::env::var_os("CARGO").unwrap_or_else(|| "cargo".into()));
    cmd.args(["run", "-q", "-p", "probe"])
        .current_dir(ws.path())
        .env("CARGO_TARGET_DIR", common::target_dir())
        .env_remove("CARGO_ENCODED_RUSTFLAGS");
    if let Some((_, ref url)) = pg {
        cmd.env("PG_URL", url);
    } else {
        eprintln!("docker unavailable; ran SQLite get_for_update test only");
    }
    let out = cmd.output().expect("probe runs");
    assert!(
        out.status.success(),
        "get_for_update probe failed:\n{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
}
