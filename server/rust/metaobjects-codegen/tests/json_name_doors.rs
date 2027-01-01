//! The doors of `@jsonName` (`fixtures/json-name-conformance/doors/`, ADR-0079): one model whose
//! JSON names are each another field's model name, sent through every place where a value of the
//! generated code crosses the border.
//!
//! The HTTP cases run against the generated router on SQLite, the text cases call the generated
//! parsers, formats and prompts. The last check compares the routes that exist with the routes the
//! run called, so a route without a case fails.

#[path = "../../test-support/proof.rs"]
mod proof;

mod common;

use std::collections::{BTreeMap, BTreeSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};

use common::{
    Scratch, Workspace, assert_formatted, assert_pinned, cargo, generate_all, generated_workspace,
    listed_gaps, target_dir,
};
use metaobjects_codegen::generator_list::GENERATOR_LIST_FILE;
use metaobjects_codegen::names::snake;
use metaobjects_codegen::{DocsSiteGenerator, Generator, RunOptions, run};
use serde_json::{Map, Value, json};

const PROOFS: &str = "json-name-conformance/doors/cases";
/// The cases only Rust runs.
const OWN_PROOFS: &str = "json-name-conformance/doors/language";

fn doors_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/json-name-conformance/doors")
}

fn read_json(file: &str) -> Value {
    let text = std::fs::read_to_string(doors_dir().join(file)).unwrap();
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("{file}: {e}"))
}

/// The names of the doors model: what turns the model names of a case into columns and into the
/// JSON a stored document keeps.
struct Model(BTreeMap<String, Vec<Map<String, Value>>>);

impl Model {
    fn read() -> Model {
        let root = read_json("meta.json");
        let mut declared = BTreeMap::new();
        for child in root["metadata.root"]["children"].as_array().unwrap() {
            let (kind, object) = child.as_object().unwrap().iter().next().unwrap();
            if kind.starts_with("object.") {
                declared.insert(object["name"].as_str().unwrap().to_string(), object.clone());
            }
        }
        let fields = declared
            .keys()
            .map(|name| (name.clone(), Self::fields(&declared, name)))
            .collect();
        Model(fields)
    }

    fn fields(declared: &BTreeMap<String, Value>, name: &str) -> Vec<Map<String, Value>> {
        let object = &declared[name];
        let mut out = object["extends"]
            .as_str()
            .map_or_else(Vec::new, |base| Self::fields(declared, base));
        for child in object["children"].as_array().unwrap() {
            let (kind, field) = child.as_object().unwrap().iter().next().unwrap();
            if kind.starts_with("field.") {
                let mut field = field.as_object().unwrap().clone();
                field.insert("kind".to_string(), json!(kind));
                out.push(field);
            }
        }
        out
    }

    /// A value of `object` in model names, as its stored document holds it: in JSON names.
    fn document(&self, object: &str, value: &Value) -> Value {
        let value = value.as_object().unwrap();
        let mut out = Map::new();
        for field in &self.0[object] {
            let name = field["name"].as_str().unwrap();
            if let Some(held) = value.get(name) {
                let json_name = field.get("@jsonName").and_then(Value::as_str);
                out.insert(json_name.unwrap_or(name).to_string(), held.clone());
            }
        }
        Value::Object(out)
    }

    /// One column of a row: its name, and the value the database holds.
    fn column(&self, object: &str, name: &str, value: &Value) -> (String, Value) {
        let field = self.0[object]
            .iter()
            .find(|f| f["name"] == name)
            .unwrap_or_else(|| panic!("{object} has no field {name}"));
        let nested = ["@objectRef", "@valueType"]
            .iter()
            .find_map(|attr| field.get(*attr)?.as_str())
            .map(|to| to.rsplit("::").next().unwrap())
            .filter(|to| self.0.contains_key(*to));
        let held = match (nested, value) {
            (None, _) | (_, Value::Null) => value.clone(),
            (Some(to), Value::Array(items)) => {
                items.iter().map(|item| self.document(to, item)).collect()
            }
            (Some(to), Value::Object(entries)) if field["kind"] == "field.map" => entries
                .iter()
                .map(|(key, item)| (key.clone(), self.document(to, item)))
                .collect::<Map<_, _>>()
                .into(),
            (Some(to), _) => self.document(to, value),
        };
        (snake(name), held)
    }
}

/// The table of an object of the model. A subtype's rows are in its hierarchy's table.
fn table(object: &str) -> &'static str {
    match object {
        "Item" => "items",
        "Stamp" => "stamps",
        "Asset" | "Bridge" | "Tunnel" | "Road" => "assets",
        "Site" => "sites",
        "SiteAsset" => "site_assets",
        other => panic!("{other} has no table"),
    }
}

const TABLES: &str = r#"CREATE TABLE "items" (
    "id" INTEGER PRIMARY KEY, "a" TEXT NOT NULL, "b" TEXT, "num" INTEGER, "txt" TEXT, "code" TEXT,
    "label" TEXT, "content_type" TEXT NOT NULL, "hidden" TEXT, "shown" TEXT, "geo_lat" TEXT,
    "one" TEXT, "many" TEXT, "bag" TEXT
);
CREATE TABLE "stamps" ("id" INTEGER PRIMARY KEY, "created_at" TEXT NOT NULL, "note" TEXT);
CREATE TABLE "assets" (
    "id" INTEGER PRIMARY KEY, "kind" TEXT NOT NULL, "tag" TEXT, "span" INTEGER, "pin" TEXT,
    "x" TEXT, "title" TEXT, "y" TEXT, "lane" TEXT
);
CREATE TABLE "sites" ("id" INTEGER PRIMARY KEY, "name" TEXT);
CREATE TABLE "site_assets" (
    "id" INTEGER PRIMARY KEY, "site_id" INTEGER NOT NULL, "asset_id" INTEGER NOT NULL
);
"#;

/// The tables, the views and the seed rows, as SQL.
fn database(model: &Model, cases: &Value) -> String {
    let mut sql = TABLES.to_string();
    for (view, body) in cases["views"].as_object().unwrap() {
        sql.push_str(&format!(
            "CREATE VIEW \"{view}\" AS {};\n",
            body.as_str().unwrap()
        ));
    }
    for (object, rows) in cases["seed"].as_object().unwrap() {
        for row in rows.as_array().unwrap() {
            let row = row.as_object().unwrap();
            // A row of a hierarchy is seeded by the type its discriminator names.
            let of = row.get("kind").and_then(Value::as_str).unwrap_or(object);
            let (columns, values): (Vec<String>, Vec<String>) = row
                .iter()
                .map(|(name, value)| {
                    let (column, held) = model.column(of, name, value);
                    let literal = match held {
                        Value::Number(n) => n.to_string(),
                        Value::String(s) => format!("'{}'", s.replace('\'', "''")),
                        other => format!("'{}'", other.to_string().replace('\'', "''")),
                    };
                    (format!("\"{column}\""), literal)
                })
                .unzip();
            sql.push_str(&format!(
                "INSERT INTO \"{}\" ({}) VALUES ({});\n",
                table(object),
                columns.join(", "),
                values.join(", ")
            ));
        }
    }
    sql
}

/// The probe: the generated router under `/api` on a fresh database, `/_sql` which answers the one
/// text value of a query, `/_received` which answers what the operations received; or, with
/// arguments, one text case. Every value of the generated code is read by its model name.
const PROBE_MAIN: &str = r#"
use std::sync::{Arc, Mutex};

use acme_doors as model;
use acme_doors_contract::operations as contract;
use acme_doors_service::{Cx, DoorsBodies, DoorsService, RelabelAnswer, SearchLabelsAnswer};
use metaobjects_render::FilesystemProvider;
use metaobjects_render::extract::ExtractOptions;
use metaobjects_render::prompt::PromptOverrides;
use serde_json::{Value, json};
use sqlx::SqliteConnection;

#[derive(Clone, Default)]
struct Received(Arc<Mutex<Value>>);

impl Received {
    fn note(&self, operation: &str, input: Value) {
        *self.0.lock().unwrap() = json!({ "operation": operation, "input": input });
    }
}

impl DoorsBodies<(), SqliteConnection> for Received {
    async fn relabel(
        &self,
        input: &contract::RelabelInput,
        _row: &model::Item,
        _cx: Cx<'_, (), SqliteConnection>,
    ) -> RelabelAnswer {
        self.note("relabel", json!({ "itemId": input.item_id, "p": input.p, "q": input.q }));
        Ok(model::RelabelResult {
            item_id: input.item_id,
            p: Some(input.p.clone()),
            q: input.q.clone(),
        })
    }

    async fn search_labels(
        &self,
        input: &contract::SearchLabelsInput,
        _cx: Cx<'_, (), SqliteConnection>,
    ) -> SearchLabelsAnswer {
        self.note("searchLabels", json!({ "p": input.p, "q": input.q }));
        Ok(model::RelabelResult { item_id: None, p: input.p.clone(), q: input.q.clone() })
    }
}

fn inner(v: &model::Inner) -> Value {
    json!({ "p": v.p, "q": v.q, "plain": v.plain })
}

fn reply(v: &model::Reply) -> Value {
    json!({
        "p": v.p,
        "q": v.q,
        "one": v.one.as_ref().map(inner),
        "many": v.many.as_ref().map(|many| many.iter().map(inner).collect::<Vec<_>>()),
    })
}

fn inner_of(v: &Value) -> model::Inner {
    model::Inner {
        p: v["p"].as_str().map(str::to_string),
        q: v["q"].as_str().map(str::to_string),
        plain: v["plain"].as_str().unwrap().to_string(),
    }
}

fn reply_of(v: &Value) -> model::Reply {
    model::Reply {
        p: v["p"].as_str().unwrap().to_string(),
        q: v["q"].as_str().unwrap().to_string(),
        one: Some(inner_of(&v["one"])),
        many: Some(v["many"].as_array().unwrap().iter().map(inner_of).collect()),
    }
}

/// `<kind> <template> [<text> | <templates directory>]`.
fn text_case(args: &[String]) -> String {
    let words: Vec<&str> = args.iter().map(String::as_str).collect();
    match words[..] {
        ["parse", "Describe", text] => {
            let exact = acme_doors_parsers::parse_describe(text).unwrap();
            let read = acme_doors_parsers::extract_describe(text, &ExtractOptions::default());
            let read = read.value.expect("the reply is complete");
            assert_eq!(exact, read, "the strict and the tolerant reader agree");
            reply(&read).to_string()
        }
        ["parse", "DescribeXml", text] => {
            let read = acme_doors_parsers::extract_describe_xml(text, &ExtractOptions::default());
            reply(&read.value.expect("the reply is complete")).to_string()
        }
        ["output-format", "Describe"] => {
            acme_doors_formats::render_describe_format(&PromptOverrides::default())
        }
        ["render", template, payload, templates] => {
            let payload = reply_of(&serde_json::from_str(payload).unwrap());
            let provider = FilesystemProvider::new(templates);
            match template {
                "Describe" => acme_doors_prompts::render_describe(&payload, &provider),
                "DescribeXml" => acme_doors_prompts::render_describe_xml(&payload, &provider),
                "Notice" => acme_doors_prompts::render_notice(&payload, &provider),
                other => panic!("no template {other}"),
            }
            .unwrap()
        }
        _ => panic!("no text case {words:?}"),
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if !args.is_empty() {
        print!("{}", text_case(&args));
        return;
    }
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .min_connections(1)
        .idle_timeout(None)
        .max_lifetime(None)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::raw_sql(include_str!("../database.sql")).execute(&pool).await.unwrap();
    let received = Received::default();
    let told = received.clone();
    let rows = pool.clone();
    let app = axum::Router::new()
        .nest("/api", acme_doors_http::router(DoorsService::new(pool, received), ()))
        .route(
            "/_received",
            axum::routing::get(move || async move { told.0.lock().unwrap().to_string() }),
        )
        .route(
            "/_sql",
            axum::routing::post(move |sql: String| async move {
                let row = sqlx::query_scalar::<_, String>(&sql).fetch_optional(&rows).await;
                row.unwrap().unwrap_or_else(|| "{}".to_string())
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    println!("{}", listener.local_addr().unwrap());
    use std::io::Write;
    std::io::stdout().flush().unwrap();
    axum::serve(listener, app).await.unwrap();
}
"#;

const PROBE_DEPENDENCIES: &str = r#"acme_doors = { path = "../out/acme_doors" }
acme_doors_contract = { path = "../out/acme_doors_contract" }
acme_doors_formats = { path = "../out/acme_doors_formats" }
acme_doors_http = { path = "../out/acme_doors_http" }
acme_doors_parsers = { path = "../out/acme_doors_parsers" }
acme_doors_prompts = { path = "../out/acme_doors_prompts" }
acme_doors_service = { path = "../out/acme_doors_service" }
axum = { version = "0.8", default-features = false, features = ["http1", "tokio"] }
metaobjects-render = "1"
serde_json = "1"
sqlx = { version = "0.8", default-features = false, features = ["sqlite", "runtime-tokio"] }
tokio = { version = "1", features = ["rt", "macros", "net"] }
"#;

/// The doors project: the model, the template body and the corpus's settings, over which a case may
/// lay its own.
fn doors_project(tag: &str, cases: &Value, settings: Option<&Value>) -> Scratch {
    let mut config = cases["config"].as_object().unwrap().clone();
    config.insert("schema_version".to_string(), json!(1));
    for (key, value) in settings.and_then(Value::as_object).into_iter().flatten() {
        config.insert(key.clone(), value.clone());
    }
    let model = std::fs::read_to_string(doors_dir().join("meta.json")).unwrap();
    let template =
        std::fs::read_to_string(doors_dir().join("templates/doors/describe.mustache")).unwrap();
    Scratch::project(
        tag,
        &[
            (
                ".metaobjects/config.json",
                &Value::Object(config).to_string(),
            ),
            ("metaobjects/meta.json", &model),
            ("prompts/doors/describe.mustache", &template),
            (GENERATOR_LIST_FILE, &common::crate_generator_list()),
        ],
    )
}

/// The project's crates and the probe over them, built: the workspace, and the probe's binary.
fn built_probe(
    tag: &str,
    project: &Scratch,
    database: &str,
    (dependencies, main): (&str, &str),
) -> (Workspace, PathBuf) {
    let ws = generated_workspace(tag, project, Some((dependencies, main)));
    // Its own package, so no other test's binary is overwritten.
    let package = format!("probe_{}", tag.replace('-', "_"));
    ws.write(
        "probe/Cargo.toml",
        &format!(
            "[package]\nname = \"{package}\"\nversion = \"0.0.0\"\nedition = \"2024\"\npublish = false\n\n[dependencies]\n{dependencies}"
        ),
    );
    ws.write("probe/database.sql", database);
    let built = cargo(ws.path(), &["build", "-q", "-p", &package]);
    assert!(
        built.status.success(),
        "{}",
        String::from_utf8_lossy(&built.stderr)
    );
    let binary = target_dir().join("debug").join(&package);
    (ws, binary)
}

/// A served probe, stopped when dropped.
struct Server {
    child: Child,
    addr: String,
}

impl Server {
    fn start(binary: &Path) -> Server {
        let mut child = Command::new(binary)
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("the probe starts");
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        Server {
            child,
            addr: line.trim().to_string(),
        }
    }

    /// One HTTP/1.0 exchange, whose answer is never chunked: the status and the body.
    fn send(&self, method: &str, path: &str, body: Option<&str>) -> (u16, String) {
        let body = body.unwrap_or_default();
        let path = path.replace('[', "%5B").replace(']', "%5D");
        let mut stream = TcpStream::connect(&self.addr).unwrap();
        write!(
            stream,
            "{method} {path} HTTP/1.0\r\nHost: probe\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        let (head, text) = answer.split_once("\r\n\r\n").unwrap();
        let status = head.split(' ').nth(1).unwrap().parse().unwrap();
        (status, text.to_string())
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// `value` without its null members: a reply may leave a null out or write it.
fn without_nulls(value: &Value) -> Value {
    match value {
        Value::Object(members) => members
            .iter()
            .filter(|(_, held)| !held.is_null())
            .map(|(key, held)| (key.clone(), without_nulls(held)))
            .collect::<Map<_, _>>()
            .into(),
        Value::Array(items) => items.iter().map(without_nulls).collect(),
        other => other.clone(),
    }
}

/// Whether `actual` is `expected`. `"$any"` takes any value, and with `partial` the top object, or
/// each row, may hold more members.
fn matches(expected: &Value, actual: &Value, partial: bool) -> bool {
    match (expected, actual) {
        (Value::String(any), held) if any == "$any" => !held.is_null(),
        (Value::Array(wanted), Value::Array(held)) => {
            wanted.len() == held.len()
                && wanted.iter().zip(held).all(|(w, h)| matches(w, h, partial))
        }
        (Value::Object(wanted), Value::Object(held)) => {
            (partial || wanted.len() == held.len())
                && wanted
                    .iter()
                    .all(|(key, w)| held.get(key).is_some_and(|h| matches(w, h, false)))
        }
        _ => expected == actual,
    }
}

fn rows(reply: &Value) -> Vec<&Value> {
    reply
        .as_array()
        .map_or_else(|| vec![reply], |rows| rows.iter().collect())
}

fn ids(rows: &Value, key: &str) -> Value {
    rows.as_array()
        .map(|rows| rows.iter().map(|row| row[key].clone()).collect())
        .unwrap_or(Value::Null)
}

/// Every fault of one answer, against what the case says.
fn faults_of(request: &Value, status: u16, text: &str) -> Vec<String> {
    let mut faults = Vec::new();
    if request["status"] != status {
        faults.push(format!("status {status}"));
    }
    if let Some(wanted) = request["text"].as_str() {
        if wanted != text {
            faults.push("another text".to_string());
        }
        return faults;
    }
    if let Some(wanted) = request["textHas"].as_array() {
        for part in wanted.iter().filter_map(Value::as_str) {
            if !text.contains(part) {
                faults.push(format!("no {part} in the text"));
            }
        }
        return faults;
    }
    let raw: Value = serde_json::from_str(text).unwrap_or(Value::Null);
    let mut reply = without_nulls(&raw);
    if let Some(key) = request["anyOrder"].as_str()
        && let Some(rows) = reply.as_array_mut()
    {
        rows.sort_by_key(|row| row[key].as_i64());
    }
    if let Some(wanted) = request.get("reply")
        && !matches(wanted, &reply, request["partial"] == true)
    {
        faults.push(format!("expected the reply {wanted}"));
    }
    for (key, refused) in request["notReply"].as_object().into_iter().flatten() {
        if reply[key] == *refused {
            faults.push(format!("{key} is {refused}"));
        }
    }
    let held = |row: &Value, key: &Value| row.get(key.as_str().unwrap()).is_some();
    for key in request["absent"].as_array().into_iter().flatten() {
        if rows(&raw).iter().any(|row| held(row, key)) {
            faults.push(format!("{key} is in the reply"));
        }
    }
    if let Some(per_row) = request["absentPerRow"].as_array() {
        for (row, keys) in rows(&reply).iter().zip(per_row) {
            for key in keys.as_array().unwrap() {
                if held(row, key) {
                    faults.push(format!("{key} is in the row {row}"));
                }
            }
        }
    }
    let mut same_ids = |wanted: &Value, rows: &Value| {
        if !wanted.is_null() && ids(rows, wanted[0].as_str().unwrap()) != wanted[1] {
            faults.push(format!("expected the rows {wanted}"));
        }
    };
    same_ids(&request["ids"], &reply);
    same_ids(&request["envelope"]["ids"], &reply["rows"]);
    if let Some(total) = request["envelope"].get("total")
        && reply["total"] != *total
    {
        faults.push(format!("expected the total {total}"));
    }
    for path in request["paths"].as_array().into_iter().flatten() {
        let issues = reply["issues"].as_array().cloned().unwrap_or_default();
        if !issues.iter().any(|issue| issue["path"] == *path) {
            faults.push(format!("no issue at {path}"));
        }
    }
    faults
}

/// What the run has to check the whole of: every route that was called.
#[derive(Default)]
struct Called(BTreeSet<(String, String)>);

/// Sends a case's requests in order, from a fresh seed, and returns every fault.
fn http_case(binary: &Path, model: &Model, case: &Value, called: &mut Called) -> Vec<String> {
    let server = Server::start(binary);
    let mut next = String::new();
    let mut faults = Vec::new();
    for request in case["requests"].as_array().unwrap() {
        let method = request["method"].as_str().unwrap();
        let path = request["path"].as_str().unwrap().replace("$next", &next);
        let body = request.get("body").map(Value::to_string);
        let (status, text) = server.send(method, &path, body.as_deref());
        let route = path.split('?').next().unwrap().trim_start_matches("/api");
        called.0.insert((method.to_string(), route.to_string()));
        let mut found = faults_of(request, status, &text);
        if request["keepNext"] == true {
            let reply: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
            next = reply["next"].as_str().unwrap_or_default().to_string();
        }
        if let Some(stored) = request.get("stored") {
            let object = stored["object"].as_str().unwrap();
            let wanted: BTreeMap<String, Value> = stored["row"]
                .as_object()
                .unwrap()
                .iter()
                .map(|(name, value)| model.column(object, name, value))
                .collect();
            let held = stored_row(&server, model, object, &stored["row"]["id"]);
            if held != wanted {
                found.push(format!("the database holds {held:?}, not {wanted:?}"));
            }
        }
        if let Some(wanted) = request.get("received") {
            let received: Value =
                serde_json::from_str(&server.send("GET", "/_received", None).1).unwrap();
            if without_nulls(&received) != *wanted {
                found.push(format!("the operation received {received}, not {wanted}"));
            }
        }
        for fault in found {
            faults.push(format!(
                "{method} {path}: {fault}\n    answered {status} {text}"
            ));
        }
    }
    faults
}

/// The columns of one row that are not null, with each stored document read as JSON.
fn stored_row(server: &Server, model: &Model, object: &str, id: &Value) -> BTreeMap<String, Value> {
    let columns: Vec<String> = model.0[object]
        .iter()
        .map(|field| snake(field["name"].as_str().unwrap()))
        .map(|column| format!("'{column}', \"{column}\""))
        .collect();
    let sql = format!(
        "SELECT json_object({}) FROM \"{}\" WHERE \"id\" = {id}",
        columns.join(", "),
        table(object)
    );
    let row: Value = serde_json::from_str(&server.send("POST", "/_sql", Some(&sql)).1).unwrap();
    row.as_object()
        .unwrap()
        .iter()
        .filter(|(_, held)| !held.is_null())
        .map(|(column, held)| {
            let document = held
                .as_str()
                .filter(|text| text.starts_with(['{', '[']))
                .and_then(|text| serde_json::from_str(text).ok());
            (column.clone(), document.unwrap_or_else(|| held.clone()))
        })
        .collect()
}

fn text_case(binary: &Path, args: &[&str]) -> String {
    let out = Command::new(binary).args(args).output().unwrap();
    assert!(
        out.status.success(),
        "{args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).unwrap()
}

fn strings(list: &Value) -> Vec<&str> {
    list.as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect()
}

/// The routes the generated security tests list, which are all routes of the router.
fn routes(project: &Scratch) -> Vec<(String, String)> {
    let source = project.read("generated/meta_security_tests/src/lib.rs");
    let word = |line: &str, key: &str| -> String {
        let (_, rest) = line.split_once(&format!("{key}: \"")).unwrap();
        rest.split_once('"').unwrap().0.to_string()
    };
    let found: Vec<_> = source
        .lines()
        .filter(|line| line.trim_start().starts_with("RouteSpec { method: \""))
        .map(|line| (word(line, "method"), word(line, "path")))
        .collect();
    assert!(
        !found.is_empty(),
        "the generated security tests list no routes"
    );
    found
}

/// Whether a path is this route's, and not a more specific route's.
fn is_route(route: &str, path: &str) -> bool {
    let (route, path): (Vec<&str>, Vec<&str>) =
        (route.split('/').collect(), path.split('/').collect());
    route.len() == path.len()
        && route
            .iter()
            .zip(&path)
            .all(|(r, p)| r == p || (r.starts_with('{') && p.chars().all(|c| c.is_ascii_digit())))
}

#[test]
fn every_door_exchanges_the_two_names() {
    let corpus = read_json("cases.json");
    let model = Model::read();
    let database = database(&model, &corpus);
    let own = read_json("language.json");
    let own_cases = own["cases"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|case| case["language"] == "rust");
    let gaps = listed_gaps(&format!("{PROOFS}#"));
    let cases: Vec<&Value> = corpus["cases"]
        .as_array()
        .unwrap()
        .iter()
        .chain(own_cases)
        .filter(|case| !gaps.contains(case["name"].as_str().unwrap()))
        .collect();

    let mut called = Called::default();
    let mut faults = Vec::new();
    let mut proven = Vec::new();
    let mut run_http = |binary: &Path, case: &Value, called: &mut Called| {
        let name = case["name"].as_str().unwrap();
        let found = http_case(binary, &model, case, called);
        if found.is_empty() {
            proven.push(name.to_string());
        }
        faults.extend(found.iter().map(|fault| format!("{name}: {fault}")));
    };

    let project = doors_project("doors", &corpus, None);
    generate_all(&project, &[]);
    {
        let probe = (PROBE_DEPENDENCIES, PROBE_MAIN);
        let (ws, binary) = built_probe("doors-ws", &project, &database, probe);
        assert_pinned(&ws);
        for case in &cases {
            if case["kind"] == "http" && case.get("settings").is_none() {
                run_http(&binary, case, &mut called);
            }
        }
        let templates = project.path().join("prompts");
        for case in &cases {
            let name = case["name"].as_str().unwrap();
            let template = case["template"].as_str().unwrap_or_default();
            match case["kind"].as_str().unwrap() {
                "parse" => {
                    let text = case["text"].as_str().unwrap();
                    let read = text_case(&binary, &["parse", template, text]);
                    let read: Value = serde_json::from_str(&read).unwrap();
                    assert_eq!(read, case["value"], "{name}");
                }
                "output-format" => {
                    let format = text_case(&binary, &["output-format", template]);
                    for word in strings(&case["has"]) {
                        assert!(format.contains(word), "{name}: no {word} in {format}");
                    }
                    for word in strings(&case["hasNot"]) {
                        assert!(!format.contains(word), "{name}: {word} in {format}");
                    }
                }
                "render" => {
                    for template in strings(&case["templates"]) {
                        let payload = case["payload"].to_string();
                        let directory = templates.to_str().unwrap();
                        let text = text_case(&binary, &["render", template, &payload, directory]);
                        assert_eq!(text, case["text"], "{name}: {template}");
                    }
                }
                _ => continue,
            }
            proof::prove(&format!("{PROOFS}#{name}"));
        }
    }
    for case in &cases {
        if let Some(settings) = case.get("settings") {
            let name = case["name"].as_str().unwrap();
            let other = doors_project(&format!("doors-{name}"), &corpus, Some(settings));
            generate_all(&other, &[]);
            let probe = (PROBE_DEPENDENCIES, PROBE_MAIN);
            let (_ws, binary) = built_probe("doors-settings-ws", &other, &database, probe);
            run_http(&binary, case, &mut called);
        }
    }

    // A route that no case called is a door without a case. One that only refuses has no door.
    let all = routes(&project);
    let most_specific = |method: &str, path: &str| {
        all.iter()
            .filter(|(m, route)| m == method && is_route(route, path))
            .max_by_key(|(_, route)| route.split('/').filter(|s| !s.starts_with('{')).count())
    };
    let reached: BTreeSet<&(String, String)> = called
        .0
        .iter()
        .filter_map(|(method, path)| most_specific(method, path))
        .collect();
    let refusing = |route: &(String, String)| {
        route.0 != "GET"
            && ["/item_views", "/item_totals"]
                .iter()
                .any(|p| route.1.starts_with(p))
    };
    for route in &all {
        if !reached.contains(route) && !refusing(route) {
            faults.push(format!("no case calls {} {}", route.0, route.1));
        }
    }
    for name in &proven {
        let file = if name.starts_with("rust-") {
            OWN_PROOFS
        } else {
            PROOFS
        };
        proof::prove(&format!("{file}#{name}"));
    }
    assert!(faults.is_empty(), "{}", faults.join("\n"));
}

/// The probe of the hand-written pieces: a policy and an event hook that note what they are
/// handed, over one write of each kind. Its arguments are the create body, the patch and the input.
const HAND_MAIN: &str = r#"
use std::sync::{Arc, Mutex};

use acme_hand as model;
use acme_hand_contract::operations as contract;
use acme_hand_rules::Permission;
use acme_hand_service::{
    AnnotateAnswer, Cx, HandBodies, HandEvents, HandPolicy, HandService, ServiceError, WriteEvent,
};
use serde_json::{Value, json};
use sqlx::SqliteConnection;

#[derive(Clone, Default)]
struct Seen(Arc<Mutex<Vec<Value>>>);

impl HandPolicy<(), SqliteConnection> for Seen {
    async fn allows<'a>(
        &'a self,
        permission: Permission,
        _actor: Option<&'a ()>,
        row: Option<&'a Value>,
        input: Option<&'a Value>,
        _conn: &'a mut SqliteConnection,
    ) -> Result<bool, ServiceError> {
        let point = if input.is_some() { "annotate" } else { "close" };
        let _ = permission;
        self.0.lock().unwrap().push(json!({ "policy": point, "row": row, "input": input }));
        Ok(true)
    }
}

impl HandEvents<(), SqliteConnection> for Seen {
    async fn on_write<'a>(
        &'a self,
        event: &'a WriteEvent<'a, ()>,
        _conn: &'a mut SqliteConnection,
    ) -> Result<(), ServiceError> {
        self.0.lock().unwrap().push(json!({
            "event": event.kind.as_str(),
            "lifecycle": event.lifecycle,
            "row": event.row,
            "previous": event.previous,
        }));
        Ok(())
    }
}

struct Bodies;

impl HandBodies<(), SqliteConnection> for Bodies {
    async fn annotate<'a>(
        &'a self,
        _input: &'a contract::AnnotateInput,
        _row: &'a model::Ticket,
        _cx: Cx<'a, (), SqliteConnection>,
    ) -> AnnotateAnswer {
        Ok(())
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::raw_sql(include_str!("../database.sql")).execute(&pool).await.unwrap();
    let seen = Seen::default();
    let service = HandService::new(pool, seen.clone(), Bodies).with_events(seen.clone());
    let create = serde_json::from_str(&args[0]).unwrap();
    let id = service.create_ticket(None, create).await.unwrap().id;
    let patch = serde_json::from_str(&args[1]).unwrap();
    service.update_ticket(None, id, patch).await.unwrap();
    service.close_ticket(None, id).await.unwrap();
    let input = serde_json::from_str(&args[2]).unwrap();
    service.annotate(None, id, input).await.unwrap();
    service.delete_ticket(None, id).await.unwrap();
    print!("{}", Value::from(seen.0.lock().unwrap().clone()));
}
"#;

const HAND_DEPENDENCIES: &str = r#"acme_hand = { path = "../out/acme_hand" }
acme_hand_contract = { path = "../out/acme_hand_contract" }
acme_hand_rules = { path = "../out/acme_hand_rules" }
acme_hand_service = { path = "../out/acme_hand_service" }
serde_json = "1"
sqlx = { version = "0.8", default-features = false, features = ["sqlite", "runtime-tokio"] }
tokio = { version = "1", features = ["rt", "macros"] }
"#;

#[test]
fn hand_written_code_reads_the_model_names() {
    let own = read_json("language.json");
    let case = case_of(&own, "hand-written");
    let config = json!({ "schema_version": 1 }).to_string();
    let project = Scratch::project(
        "doors-hand",
        &[
            (".metaobjects/config.json", &config),
            ("metaobjects/meta.json", &case["model"].to_string()),
            (
                GENERATOR_LIST_FILE,
                r#"{ "generators": ["entity", "rules-names", "contract-types", "repository", "service"] }"#,
            ),
        ],
    );
    generate_all(&project, &[]);
    let database = r#"CREATE TABLE "tickets" (
        "id" INTEGER PRIMARY KEY, "rank" INTEGER NOT NULL, "state" TEXT NOT NULL,
        "note" TEXT, "history" TEXT, "notes" TEXT
    );"#;
    let probe = (HAND_DEPENDENCIES, HAND_MAIN);
    let (ws, binary) = built_probe("doors-hand-ws", &project, database, probe);
    assert_formatted(&ws);
    let [create, patch, input] = ["create", "patch", "input"].map(|key| case[key].to_string());
    let seen = text_case(&binary, &[&create, &patch, &input]);
    let seen: Value = serde_json::from_str(&seen).unwrap();

    let mut expected = case["seen"].clone();
    for entry in expected.as_array_mut().unwrap() {
        for member in entry.as_object_mut().unwrap().values_mut() {
            if let Some(row) = member.as_str().and_then(|name| case["rows"].get(name)) {
                *member = row.clone();
            }
        }
    }
    assert_eq!(without_nulls(&seen), expected);
    proof::prove(&format!(
        "{OWN_PROOFS}#{}",
        case["name"].as_str().unwrap()
    ));
}

/// The case of a kind that only one generator has.
fn case_of<'a>(corpus: &'a Value, kind: &str) -> &'a Value {
    let cases = corpus["cases"].as_array().unwrap();
    cases.iter().find(|case| case["kind"] == kind).unwrap()
}

#[test]
fn the_docs_site_shows_both_names() {
    let corpus = read_json("cases.json");
    let case = case_of(&corpus, "api-pages");
    let project = doors_project("doors-pages", &corpus, None);
    project.write(GENERATOR_LIST_FILE, r#"{ "generators": ["docs-site"] }"#);
    let mut opts = RunOptions::new(project.path());
    opts.out_dir = PathBuf::from("generated");
    let generators: [Box<dyn Generator>; 1] = [Box::new(DocsSiteGenerator)];
    run(&opts, &generators).unwrap_or_else(|e| panic!("gen failed: {e}"));
    let site = project.read("generated/site/explorer.json");
    for pair in case["names"].as_array().unwrap() {
        for name in strings(pair) {
            assert!(
                site.contains(&format!("\"{name}\"")),
                "no {name} on the site"
            );
        }
    }
    proof::prove(&format!("{PROOFS}#{}", case["name"].as_str().unwrap()));
}

#[test]
fn the_security_tests_send_json_names() {
    let corpus = read_json("cases.json");
    let case = case_of(&corpus, "security-tests");
    // Only a guarded route is sent a body.
    let guarded = json!({ "api": { "guard": "required" } });
    let project = doors_project("doors-security", &corpus, Some(&guarded));
    generate_all(&project, &[]);
    let source = project.read("generated/meta_security_tests/src/lib.rs");
    let (_, check) = source
        .split_once("POST /items (no actor)")
        .expect("no security test of POST /items");
    let (before, _) = source.split_at(source.len() - check.len());
    let (_, body) = before.rsplit_once("None, Some(\"").unwrap();
    let body = body.split_once("\")).await").unwrap().0;
    let sent: Value = serde_json::from_str(&body.replace("\\\"", "\"")).unwrap();
    let keys: BTreeSet<&str> = sent
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(keys, strings(&case["createBodyKeys"]).into_iter().collect());
    proof::prove(&format!("{PROOFS}#{}", case["name"].as_str().unwrap()));
}
