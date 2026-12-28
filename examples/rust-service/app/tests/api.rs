//! The tasks API over HTTP: a create, the list's REST-standard query, a refused body, and the
//! lifecycle with its permission points.

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

/// The app on a free port, served for the rest of the test.
async fn serve() -> String {
    let pool = tasks_app::database("sqlite::memory:").await.unwrap();
    let app = axum::Router::new().nest("/api", tasks_app::app(pool));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap().to_string();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    addr
}

/// One request: the status and the body read as JSON (`null` for an empty body).
async fn send(addr: &str, method: &str, path: &str, user: &[(&str, &str)], body: Option<Value>) -> (u16, Value) {
    let mut req = format!("{method} {path} HTTP/1.1\r\nHost: tasks\r\nConnection: close\r\n");
    for (k, v) in user {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    let body = body.map(|b| b.to_string()).unwrap_or_default();
    req.push_str(&format!("Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", body.len()));
    let mut stream = TcpStream::connect(addr).await.unwrap();
    stream.write_all(req.as_bytes()).await.unwrap();
    let mut raw = String::new();
    stream.read_to_string(&mut raw).await.unwrap();
    let (head, rest) = raw.split_once("\r\n\r\n").unwrap();
    let status = head.split(' ').nth(1).unwrap().parse().unwrap();
    // axum sends a JSON body with a length, so the body is the rest as it is.
    (status, serde_json::from_str(rest).unwrap_or(Value::Null))
}

const ADA: &[(&str, &str)] = &[("x-user", "ada")];
const LEAD: &[(&str, &str)] = &[("x-user", "grace"), ("x-role", "lead")];

#[tokio::test(flavor = "current_thread")]
async fn a_task_is_written_listed_and_moved_through_its_lifecycle() {
    let addr = serve().await;

    let (status, task) = send(&addr, "POST", "/api/tasks", ADA, Some(json!({ "title": "Write the docs" }))).await;
    assert_eq!(status, 201, "{task}");
    assert_eq!(task["status"], "todo", "a create starts the lifecycle in its initial state");
    let id = task["id"].as_i64().unwrap();
    send(&addr, "POST", "/api/tasks", ADA, Some(json!({ "title": "Ship it" }))).await;

    // The list query is the REST standard's: a filter, a sort, a page and the total.
    let (status, page) = send(&addr, "GET", "/api/tasks?filter[title][like]=Ship%25&sort=title:desc&withCount=true", &[], None).await;
    assert_eq!(status, 200, "{page}");
    assert_eq!((page["total"].clone(), page["rows"][0]["title"].clone()), (json!(1), json!("Ship it")));

    // What the model refuses, the route refuses with a named body.
    let (status, refused) = send(&addr, "POST", "/api/tasks", ADA, Some(json!({ "title": "x", "owner": "ada" }))).await;
    assert_eq!((status, refused["error"].clone()), (400, json!("unknown_fields")), "{refused}");
    let (status, refused) = send(&addr, "GET", "/api/tasks?filter[notes][eq]=x", &[], None).await;
    assert_eq!((status, refused["error"].clone()), (400, json!("invalid_filter_field")), "{refused}");

    // Starting needs a caller; finishing needs a lead; the service checks, not the route.
    let start = format!("/api/tasks/{id}/start");
    let finish = format!("/api/tasks/{id}/finish");
    assert_eq!(send(&addr, "POST", &start, &[], None).await.0, 401);
    let (status, task) = send(&addr, "POST", &start, ADA, None).await;
    assert_eq!((status, task["status"].clone()), (200, json!("doing")), "{task}");
    let (status, refused) = send(&addr, "POST", &start, ADA, None).await;
    assert_eq!((status, refused["error"].clone()), (409, json!("invalid_transition")), "{refused}");
    assert_eq!(send(&addr, "POST", &finish, ADA, None).await.0, 403);
    let (status, task) = send(&addr, "POST", &finish, LEAD, None).await;
    assert_eq!((status, task["status"].clone()), (200, json!("done")), "{task}");

    // A generic update never moves a lifecycle.
    let (status, refused) = send(&addr, "PATCH", &format!("/api/tasks/{id}"), ADA, Some(json!({ "status": "todo" }))).await;
    assert_eq!((status, refused["error"].clone()), (409, json!("state_managed")), "{refused}");
    // Reopening is public.
    let (status, task) = send(&addr, "POST", &format!("/api/tasks/{id}/reopen"), &[], None).await;
    assert_eq!((status, task["status"].clone()), (200, json!("todo")), "{task}");
}

#[tokio::test(flavor = "current_thread")]
async fn written_values_holding_code_and_words_are_never_classified_as_constraint_violation() {
    let pool = tasks_app::database("sqlite::memory:").await.unwrap();
    // A non-constraint failure (SQLITE_CONSTRAINT_TRIGGER -> sqlx ErrorKind::Other) whose message
    // holds both 23505 and "unique constraint", with a row carrying those values too.
    sqlx::raw_sql(
        "CREATE TRIGGER reject_written_values BEFORE INSERT ON tasks \
         BEGIN SELECT RAISE(ABORT, 'value too long: id=23505 title=unique constraint'); END;",
    )
    .execute(&pool)
    .await
    .unwrap();
    let app = axum::Router::new().nest("/api", tasks_app::app(pool));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap().to_string();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let (status, body) = send(
        &addr,
        "POST",
        "/api/tasks",
        ADA,
        Some(json!({ "title": "unique constraint", "notes": "23505" })),
    )
    .await;
    assert_eq!(status, 500, "written values must not turn an unrelated error into 409: {body}");
    assert_eq!(body["error"], json!("internal"), "{body}");
}

#[tokio::test(flavor = "current_thread")]
async fn real_sqlite_unique_violation_still_answers_409_constraint_violation() {
    let pool = tasks_app::database("sqlite::memory:").await.unwrap();
    sqlx::raw_sql("CREATE UNIQUE INDEX tasks_title_uq ON tasks (title);")
        .execute(&pool)
        .await
        .unwrap();
    let app = axum::Router::new().nest("/api", tasks_app::app(pool));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap().to_string();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let (first, _) =
        send(&addr, "POST", "/api/tasks", ADA, Some(json!({ "title": "only once" }))).await;
    assert_eq!(first, 201);
    let (dup, body) =
        send(&addr, "POST", "/api/tasks", ADA, Some(json!({ "title": "only once" }))).await;
    assert_eq!(dup, 409, "{body}");
    assert_eq!(body, json!({ "error": "constraint_violation", "constraint": "unique" }));
}

#[tokio::test(flavor = "current_thread")]
async fn sqlite_restrict_delete_answers_409_and_user_trigger_stays_500() {
    let pool = tasks_app::database("sqlite::memory:").await.unwrap();
    sqlx::raw_sql(
        "PRAGMA foreign_keys = ON;\n\
         CREATE TABLE subtasks (\n\
           id INTEGER PRIMARY KEY NOT NULL,\n\
           task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT\n\
         );",
    )
    .execute(&pool)
    .await
    .unwrap();
    let app = axum::Router::new().nest("/api", tasks_app::app(pool.clone()));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap().to_string();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    let (status, task) =
        send(&addr, "POST", "/api/tasks", ADA, Some(json!({ "title": "parent" }))).await;
    assert_eq!(status, 201, "{task}");
    let id = task["id"].as_i64().unwrap();
    sqlx::query("INSERT INTO subtasks (task_id) VALUES (?)").bind(id).execute(&pool).await.unwrap();

    let (status, body) = send(&addr, "DELETE", &format!("/api/tasks/{id}"), ADA, None).await;
    assert_eq!(status, 409, "ON DELETE RESTRICT must answer 409: {body}");
    assert_eq!(body, json!({ "error": "constraint_violation", "constraint": "foreign_key" }));

    // A user-defined trigger also reports SQLite code 1811, even when its text contains
    // "FOREIGN KEY constraint failed" as a substring or "23001"; it must remain 500 internal.
    let (status, task2) =
        send(&addr, "POST", "/api/tasks", ADA, Some(json!({ "title": "trigger-blocked" }))).await;
    assert_eq!(status, 201, "{task2}");
    let id2 = task2["id"].as_i64().unwrap();
    sqlx::raw_sql(
        "CREATE TRIGGER block_specific_delete BEFORE DELETE ON tasks \
         WHEN OLD.title = 'trigger-blocked' \
         BEGIN SELECT RAISE(ABORT, 'app trigger 23001: FOREIGN KEY constraint failed here'); END;",
    )
    .execute(&pool)
    .await
    .unwrap();

    let (status, body) = send(&addr, "DELETE", &format!("/api/tasks/{id2}"), ADA, None).await;
    assert_eq!(status, 500, "user trigger error must stay 500: {body}");
    assert_eq!(body, json!({ "error": "internal" }));
}
