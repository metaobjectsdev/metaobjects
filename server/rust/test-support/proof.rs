//! Proof lines for the shared fixture runners: a shared case that passed leaves one line in
//! `$MO_CI_PROOF_DIR/rust.tsv`, so a later check knows it really ran in Rust. Test code only,
//! shared by the crates' `tests/` through `#[path]`.

#![allow(dead_code)]

use std::collections::BTreeMap;
use std::io::Write;
use std::path::Path;
use std::sync::Mutex;

/// Record that `case` passed. Call it after the last assertion, never for a skipped,
/// known-gap or partly asserted case. Does nothing when `MO_CI_PROOF_DIR` is unset or empty.
pub fn prove(case: &str) {
    let dir = std::env::var_os("MO_CI_PROOF_DIR").filter(|d| !d.is_empty());
    prove_to(dir.as_deref().map(Path::new), case);
}

/// For a case that `parts` tests of one binary assert between them: the line is written once
/// all of them have passed.
pub fn prove_together(case: &str, parts: usize) {
    static PASSED: Mutex<BTreeMap<String, usize>> = Mutex::new(BTreeMap::new());
    let mut passed = PASSED.lock().unwrap_or_else(|e| e.into_inner());
    let count = passed.entry(case.to_string()).or_insert(0);
    *count += 1;
    if *count == parts {
        prove(case);
    }
}

pub fn prove_to(dir: Option<&Path>, case: &str) {
    let Some(dir) = dir else {
        return;
    };
    std::fs::create_dir_all(dir).expect("the proof folder");
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("rust.tsv"))
        .expect("the proof file");
    // One small write in append mode, so lines of parallel tests do not mix.
    file.write_all(format!("rust\t{case}\n").as_bytes())
        .expect("the proof line");
}
