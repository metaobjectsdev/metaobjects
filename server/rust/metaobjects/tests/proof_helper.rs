//! The proof-line helper the shared fixture runners call (`server/rust/test-support/proof.rs`).

#[path = "../../test-support/proof.rs"]
mod proof;

use std::path::PathBuf;

#[test]
fn a_passing_case_leaves_one_line_and_no_folder_means_nothing() {
    let dir = std::env::var_os("DEV_SCRATCH")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join(format!("mo-proof-helper-{}", std::process::id()));
    proof::prove_to(None, "some-corpus/unset");
    assert!(!dir.exists());

    proof::prove_to(Some(&dir), "some-corpus/one-case");
    let written = std::fs::read_to_string(dir.join("rust.tsv")).unwrap();
    std::fs::remove_dir_all(&dir).unwrap();
    assert_eq!(written, "rust\tsome-corpus/one-case\n");
}
