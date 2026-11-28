//! Embeds the shipped agent files (`agent-context-shipped/`, a committed copy of the repo-root
//! tree that `scripts/sync-agent-context-shipped.sh` refreshes) so `cargo meta agent-docs`
//! writes them with no Node. Writes `$OUT_DIR/shipped_files.rs`: the manifest, and every stored
//! file under `files/` by name.

use std::fmt::Write as _;
use std::path::PathBuf;

fn main() {
    let manifest_dir = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("manifest dir"));
    let tree = manifest_dir.join("agent-context-shipped");
    println!("cargo:rerun-if-changed={}", tree.display());
    let files_dir = tree.join("files");
    let mut names: Vec<String> = std::fs::read_dir(&files_dir)
        .expect("agent-context-shipped/files (run scripts/sync-agent-context-shipped.sh)")
        .filter_map(Result::ok)
        .filter(|e| e.path().is_file())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    let mut out = String::new();
    let _ = writeln!(
        out,
        "/// The shipped tree's `manifest.json`.\npub(crate) const SHIPPED_MANIFEST: &str = include_str!({:?});",
        tree.join("manifest.json").display().to_string()
    );
    out.push_str("/// Every stored file under `files/`, by name, sorted.\npub(crate) const SHIPPED_FILES: &[(&str, &str)] = &[\n");
    for name in &names {
        let _ = writeln!(
            out,
            "    ({name:?}, include_str!({:?})),",
            files_dir.join(name).display().to_string()
        );
    }
    out.push_str("];\n");
    let dest =
        PathBuf::from(std::env::var_os("OUT_DIR").expect("out dir")).join("shipped_files.rs");
    std::fs::write(dest, out).expect("write shipped_files.rs");
}
