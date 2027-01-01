//! The throwaway Postgres the conformance tests run against: `docker run --rm` on a capped tmpfs
//! with durability off, removed when the test ends, pass or fail.

use std::process::Command;
use std::time::{Duration, Instant};

/// A Postgres container, removed on drop.
pub struct Postgres {
    id: String,
    /// The server's URL, with no database named.
    pub url: String,
}

impl Drop for Postgres {
    fn drop(&mut self) {
        let _ = Command::new("docker")
            .args(["rm", "-f", "-v", &self.id])
            .output();
    }
}

pub fn docker(args: &[&str]) -> Option<String> {
    let out = Command::new("docker").args(args).output().ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// The image `MO_RUST_PG_IMAGE` names, by default `postgres:18-alpine`, whose data directory is
/// under `/var/lib/postgresql`: that is where the tmpfs goes.
pub fn start_postgres() -> Option<Postgres> {
    docker(&["info", "--format", "{{.ServerVersion}}"])?;
    let image = std::env::var("MO_RUST_PG_IMAGE").unwrap_or_else(|_| "postgres:18-alpine".into());
    let id = docker(&[
        "run",
        "-d",
        "--rm",
        "--label",
        "dev.metaobjects.rust-conformance=1",
        "--tmpfs",
        "/var/lib/postgresql:rw,size=2g",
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
    .unwrap_or_else(|| panic!("docker could not start {image}"));
    let mut pg = Postgres {
        id,
        url: String::new(),
    };
    let port = docker(&["port", &pg.id, "5432/tcp"]).expect("the published port");
    let port = port
        .lines()
        .next()
        .unwrap()
        .rsplit(':')
        .next()
        .unwrap()
        .to_string();
    let started = Instant::now();
    // Over TCP: the image's first, init-time server listens on the socket only.
    while docker(&[
        "exec",
        &pg.id,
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
            started.elapsed() < Duration::from_secs(90),
            "Postgres did not come up"
        );
        std::thread::sleep(Duration::from_millis(250));
    }
    pg.url = format!("postgres://postgres:test@127.0.0.1:{port}");
    Some(pg)
}
