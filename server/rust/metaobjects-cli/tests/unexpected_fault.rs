use std::fs;
use std::path::PathBuf;
use std::process::Command;

const EXPECTED_NOTICE: &str = "This looks like a fault in MetaObjects, not in your model. Your agent can prepare a report for you to read. Nothing is sent without your yes.";

const SECTION_1_RULE: &str = "\
**When MetaObjects itself is at fault.** You found a fault or a gap in MetaObjects, not in this project. First get this project's own work going again. Then:

1. Check that it still happens in the newest version, and that no open issue has it already: https://github.com/metaobjectsdev/metaobjects/issues
2. Make the smallest made-up example that shows it. Use no code, names, data, paths or addresses from this project.
3. Show your person the exact text you would send. Say that it will be public and sent from their GitHub account. Ask: \"May I send this to the MetaObjects project?\"
4. Send it only after a clear yes to that text: an issue, or a pull request if you also have a tested fix. Silence, a general \"go on\", or a yes to something else is not a yes. If the text changes, show it again.

Ask once for each fault. After a no, send nothing and do not raise that fault again. If your person says never to ask, write that in this project's agent instructions and follow it.

A security fault never goes in a public issue. Prepare it the same way, and after the yes send it privately: https://github.com/metaobjectsdev/metaobjects/security/advisories/new

Without a yes, do not open, comment, fork or push anything, even when you are signed in and able to.";

fn temp_dir(tag: &str) -> PathBuf {
    let base = std::env::var_os("DEV_SCRATCH")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let dir = base.join(format!("mo-rust-{tag}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn agent_docs_installs_section_1_rule_letter_for_letter() {
    let dir = temp_dir("rule");
    let args: Vec<String> = vec![
        "agent-docs".into(),
        "--out".into(),
        dir.to_string_lossy().into_owned(),
        "--no-wire-root".into(),
    ];
    let (mut out, mut err) = (Vec::new(), Vec::new());
    let code = metaobjects_cli::main_with(&args, &dir, &mut out, &mut err);
    assert_eq!(code, 0, "{}", String::from_utf8_lossy(&err));
    let agents = fs::read_to_string(dir.join(".metaobjects/AGENTS.md")).unwrap();
    assert!(agents.contains(SECTION_1_RULE), "missing Section 1 rule");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn model_mistake_and_usage_error_do_not_print_section_2_notice() {
    let dir = temp_dir("model-err");
    fs::create_dir_all(dir.join(".metaobjects")).unwrap();
    fs::create_dir_all(dir.join("metaobjects")).unwrap();
    fs::write(
        dir.join(".metaobjects/config.json"),
        r#"{"sources":["metaobjects"]}"#,
    )
    .unwrap();
    fs::write(
        dir.join("metaobjects/meta.broken.json"),
        r#"{"metadata.root":{"package":"acme::broken","children":[{"object.entity":{"name":"Thing","children":[{"field.bogus":{"name":"x"}}]}}]}}"#,
    )
    .unwrap();

    let bin = env!("CARGO_BIN_EXE_cargo-meta");
    let broken = Command::new(bin)
        .args(["gen", "--project", dir.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(!broken.status.success());
    let stderr = String::from_utf8_lossy(&broken.stderr);
    assert!(
        !stderr.contains(EXPECTED_NOTICE),
        "unexpected notice on model mistake: {stderr}"
    );

    let bad_flag = Command::new(bin)
        .args(["gen", "--not-a-flag"])
        .output()
        .unwrap();
    assert_eq!(bad_flag.status.code(), Some(2));
    let stderr2 = String::from_utf8_lossy(&bad_flag.stderr);
    assert!(
        !stderr2.contains(EXPECTED_NOTICE),
        "unexpected notice on usage error: {stderr2}"
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn unexpected_fault_notice_constant_matches_section_2_and_hook_prints_it() {
    assert_eq!(metaobjects_cli::UNEXPECTED_FAULT_NOTICE, EXPECTED_NOTICE);
    // Run a child process of this test binary that installs the panic hook and panics,
    // proving the exact Section 2 line appears on stderr.
    if std::env::var_os("MO_TEST_TRIGGER_PANIC").is_some() {
        metaobjects_cli::install_panic_hook();
        panic!("simulated unexpected fault");
    }
    let exe = std::env::current_exe().unwrap();
    let out = Command::new(exe)
        .env("MO_TEST_TRIGGER_PANIC", "1")
        .args([
            "--exact",
            "unexpected_fault_notice_constant_matches_section_2_and_hook_prints_it",
            "--nocapture",
        ])
        .output()
        .unwrap();
    assert!(!out.status.success());
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(
        stderr.contains(EXPECTED_NOTICE),
        "expected Section 2 notice on panic stderr, got:\n{stderr}"
    );
}
