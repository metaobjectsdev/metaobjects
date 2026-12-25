//! An object inside an answer, and a value object an operation answers, is sent whole: a `@secret`
//! member there refuses `service-routes`, and only it. An entity's own credential is left out of
//! every answer and of the text of the generated structs.

mod common;

use std::path::PathBuf;

use common::{Scratch, assert_builds, assert_formatted, generated_workspace, run_probe};
use metaobjects_codegen::generator_list::GENERATOR_LIST_FILE;
use metaobjects_codegen::{RunOptions, run};

const CONTACT: &str = r#"{ "object.value": { "name": "Contact", "children": [
  { "field.string": { "name": "city" } }, { "field.string": { "name": "pin", "@secret": true } } ] } }"#;
const BOX: &str = r#"{ "object.value": { "name": "Box", "children": [
  { "field.object": { "name": "contact", "@objectRef": "Contact" } } ] } }"#;
const NODE: &str = r#"{ "object.value": { "name": "Node", "children": [
  { "field.object": { "name": "next", "@objectRef": "Node" } }, { "field.string": { "name": "pin", "@secret": true } } ] } }"#;

fn entity(name: &str, fields: &str) -> String {
    let comma = if fields.is_empty() { "" } else { "," };
    format!(
        r#"{{ "object.entity": {{ "name": "{name}", "children": [
  {{ "source.rdb": {{ "@table": "t_{}" }} }}, {{ "field.long": {{ "name": "id" }} }}, {fields}{comma}
  {{ "identity.primary": {{ "name": "pk", "@fields": ["id"], "@generation": "increment" }} }} ] }} }}"#,
        name.to_lowercase()
    )
}

fn held(name: &str, target: &str, more: &str) -> String {
    format!(
        r#"{{ "field.object": {{ "name": "{name}", "@objectRef": "{target}", "@storage": "jsonb"{more} }} }}"#
    )
}

fn operation(name: &str, path: &str, output: &str, many: bool) -> String {
    format!(
        r#"{{ "api.operational": {{ "name": "Ops{name}", "children": [ {{ "operation.query": {{ "name": "{name}", "@outputRef": "{output}", "@many": {many}, "@public": true,
  "children": [ {{ "binding.rest": {{ "@method": "GET", "@path": "{path}" }} }} ] }} }} ] }} }}"#
    )
}

fn generate(tag: &str, package: &str, routes: bool, objects: &[String]) -> Result<Scratch, String> {
    let model = format!(
        r#"{{ "metadata.root": {{ "package": "{package}", "children": [ {} ] }} }}"#,
        objects.join(",\n")
    );
    let p = Scratch::project(tag, &[("metaobjects/meta.secrets.json", &model)]);
    if routes {
        p.write(GENERATOR_LIST_FILE, &common::crate_generator_list());
    } else {
        p.write(
            "metaobjects.config.json",
            r#"{ "generators": ["entity", "rules-names", "contract-types", "repository", "service"] }"#,
        );
    }
    let mut opts = RunOptions::new(p.path());
    opts.out_dir = PathBuf::from("generated");
    run(&opts, &common::crate_generators())
        .map(|_| p)
        .map_err(|e| e.to_string())
}

fn files(p: &Scratch) -> Vec<String> {
    let mut out: Vec<String> = std::fs::read_dir(p.path().join("generated"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    out.sort();
    out
}

fn refused(tag: &str, subject: &str, owner: &str, path: &str, objects: &[String]) {
    let e = generate(tag, "secrets", true, objects)
        .map(|p| panic!("{path} is refused, wrote {:?}", files(&p)))
        .unwrap_err();
    let expected = format!(
        "{subject} would send the @secret member \"pin\" of \"{owner}\" ({path}): an object inside an answer, or a value object, is sent whole. Move the secret to the entity, as a field of its own, where the generated routes leave it out."
    );
    assert!(e.contains(&expected), "expected {expected}\ngot {e}");
    generate(&format!("{tag}-rest"), "secrets", false, objects)
        .unwrap_or_else(|e| panic!("what does not send it still generates: {e}"));
}

#[test]
fn rows_holding_a_secret_member_are_refused_at_any_depth() {
    let account = |field: String| entity("Account", &field);
    let contact = CONTACT.to_string();
    let many = r#", "isArray": true"#;
    let s = "\"Account\"";
    let one = [contact.clone(), account(held("contact", "Contact", ""))];
    refused("sent-one", s, "Contact", "Account.contact.pin", &one);
    let list = [contact.clone(), account(held("contacts", "Contact", many))];
    refused("sent-many", s, "Contact", "Account.contacts.pin", &list);
    let map = r#"{ "field.map": { "name": "contacts", "@objectRef": "Contact" } }"#;
    let map = [contact.clone(), account(map.to_string())];
    refused("sent-map", s, "Contact", "Account.contacts.pin", &map);
    let deep = [contact, BOX.to_string(), account(held("box", "Box", ""))];
    refused("sent-deep", s, "Contact", "Account.box.contact.pin", &deep);
    let node = [NODE.to_string(), account(held("node", "Node", ""))];
    refused("sent-node", s, "Node", "Account.node.pin", &node);
}

#[test]
fn a_relation_and_an_operation_are_refused_for_what_they_answer() {
    let team = entity(
        "Team",
        r#"{ "relationship.association": { "name": "accounts", "@cardinality": "many", "@objectRef": "Account", "@through": "Membership" } }"#,
    );
    let membership = r#"{ "object.entity": { "name": "Membership", "children": [
      { "source.rdb": { "@table": "memberships" } },
      { "field.long": { "name": "teamId" } }, { "field.long": { "name": "accountId" } },
      { "identity.primary": { "name": "pk", "@fields": ["teamId", "accountId"] } },
      { "identity.reference": { "name": "team", "@fields": ["teamId"], "@references": "Team" } },
      { "identity.reference": { "name": "account", "@fields": ["accountId"], "@references": "Account" } } ] } }"#;
    // The relation's own entity comes first, so its answer is the first one refused.
    let objects = [
        team,
        CONTACT.to_string(),
        membership.to_string(),
        entity("Account", &held("contact", "Contact", "")),
    ];
    let e = generate("sent-m2m", "secrets", true, &objects)
        .err()
        .expect("refused");
    assert!(
        e.contains("\"Team.accounts\" would send") && e.contains("(Account.contact.pin)"),
        "{e}"
    );

    // A package needs a stored entity to have a service, and so a route.
    let grant = [
        entity("Account", ""),
        CONTACT.replace("Contact", "Grant"),
        operation("getGrant", "/grant", "Grant", false),
    ];
    refused(
        "sent-op",
        "operation \"getGrant\"",
        "Grant",
        "Grant.pin",
        &grant,
    );
}

const PROBE: &str = r###"
fn main() {
    let row: secret_text::Account =
        serde_json::from_str(r##"{"id":1,"email":"a@b.c","pinHash":"s3cret"}"##).unwrap();
    println!("{row:?}");
}
"###;

#[test]
fn a_credential_is_left_out_of_an_operations_answer_and_of_a_structs_text() {
    let fields = format!(
        r#"{{ "field.string": {{ "name": "email" }} }}, {{ "field.string": {{ "name": "pinHash", "@secret": true }} }}, {}"#,
        held("contact", "Contact", r#", "@secret": true"#)
    );
    let objects = [
        entity("Account", &fields),
        CONTACT.to_string(),
        operation("current", "/current/{id}", "Account", false),
        operation("recent", "/recent", "Account", true),
    ];
    let p = generate("sent-strip", "secret_text", true, &objects)
        .unwrap_or_else(|e| panic!("a stripped object is not refused: {e}"));
    let lib = p.read("generated/secret_text_http/src/lib.rs");
    for op in ["current", "recent"] {
        let handler = lib
            .split(&format!("a.service.{op}("))
            .nth(1)
            .unwrap_or_else(|| panic!("{op}:\n{lib}"));
        let answer = &handler[..handler.find("});").unwrap_or(200)];
        assert!(
            answer.contains(r#"&["pinHash", "contact"]"#),
            "{op}: {answer}"
        );
    }
    let ws = generated_workspace(
        "sent-strip-ws",
        &p,
        Some((
            "secret_text = { path = \"../out/secret_text\" }\nserde_json = \"1\"\n",
            PROBE,
        )),
    );
    assert_builds(&ws, "an answer without its credentials");
    assert_formatted(&ws);
    let text = run_probe(&ws);
    assert!(text.contains("a@b.c") && !text.contains("s3cret"), "{text}");
}
