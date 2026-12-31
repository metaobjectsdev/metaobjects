//! Rust lane of `fixtures/json-name-conformance` (ADR-0079):
//! loads, generates (`entity`, `names`, `client`), runs `rustfmt --check` and `cargo check`,
//! runs a probe binary that reads and writes `payload.json` verifying `@jsonName` wire keys
//! (`content-type`, `@type`, resolved clashes, inherited `created_at`), database column names,
//! and client filter/sort allowlists, and verifies duplicate JSON names fail at load with
//! `ERR_JSON_NAME_COLLISION` naming both fields.

mod common;
#[path = "../../test-support/proof.rs"]
mod proof;

use std::path::{Path, PathBuf};

use common::{Scratch, assert_builds, assert_formatted, generated_workspace, run_probe};
use metaobjects_codegen::engine::{RunOptions, run};
use metaobjects_codegen::generator::Generator;
use metaobjects_codegen::{ClientGenerator, EntityGenerator, ObjectNamesGenerator};

fn corpus_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/json-name-conformance")
}

fn fixture(rel: &str) -> String {
    let p = corpus_dir().join(rel);
    std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))
}

const LIST: (&str, &str) = (
    "metaobjects.config.json",
    r#"{ "generators": ["entity", "names", "client"] }"#,
);

const PROBE_DEPENDENCIES: &str = "acme_jsonname = { path = \"../out/acme_jsonname\" }\n\
    acme_jsonname_names = { path = \"../out/acme_jsonname_names\" }\n\
    acme_jsonname_client = { path = \"../out/acme_jsonname_client\" }\n\
    serde_json = \"1\"\n";

#[test]
fn loads_generates_compiles_and_round_trips_json_names() {
    let p = Scratch::project("json-name", &[LIST]);
    p.write(
        "metaobjects/meta.json-name.json",
        &fixture("model/meta.json-name.json"),
    );

    let mut opts = RunOptions::new(p.path());
    opts.out_dir = PathBuf::from("generated");
    let generators: Vec<Box<dyn Generator>> = vec![
        Box::new(EntityGenerator),
        Box::new(ObjectNamesGenerator),
        Box::new(ClientGenerator),
    ];
    let outcome = run(&opts, &generators).expect("generate Rust crates for json-name");
    let unexpected: Vec<&String> = outcome
        .warnings
        .iter()
        .filter(|w| !w.contains("filterable-without-index"))
        .collect();
    assert!(
        unexpected.is_empty(),
        "unexpected warnings: {:?}",
        unexpected
    );

    let payload_raw = fixture("payload.json");
    let probe_main = format!(
        r##"
use acme_jsonname::{{ApiEnvelope, ApiRecord}};
use acme_jsonname_client::ApiRecordQuery;
use acme_jsonname_names::api_record as record_names;

const PAYLOAD: &str = {payload_raw:?};

fn main() {{
    let doc: serde_json::Value = serde_json::from_str(PAYLOAD).expect("parse payload.json");

    let env_json = &doc["ApiEnvelope"];
    let env: ApiEnvelope = serde_json::from_value(env_json.clone()).expect("deserialize ApiEnvelope");
    let env_roundtrip = serde_json::to_value(&env).expect("serialize ApiEnvelope");
    assert_eq!(&env_roundtrip, env_json, "ApiEnvelope JSON round-trip mismatch");

    let rec_json = &doc["ApiRecord"];
    let rec: ApiRecord = serde_json::from_value(rec_json.clone()).expect("deserialize ApiRecord");
    let rec_roundtrip = serde_json::to_value(&rec).expect("serialize ApiRecord");
    assert_eq!(&rec_roundtrip, rec_json, "ApiRecord JSON round-trip mismatch");

    // Database columns stay derived from model field names (or @column), never @jsonName.
    let expected_cols = doc["expectedColumns"].as_object().expect("expectedColumns object");
    let actual_cols: &[(&str, &str)] = &[
        ("id", record_names::column::ID),
        ("createdAt", record_names::column::CREATED_AT),
        ("contentType", record_names::column::CONTENT_TYPE),
        ("atType", record_names::column::AT_TYPE),
        ("statusCode", record_names::column::STATUS_CODE),
        ("class", record_names::column::CLASS),
        ("classRaw", record_names::column::CLASS_RAW),
        ("from", record_names::column::FROM),
        ("fromRaw", record_names::column::FROM_RAW),
        ("self", record_names::column::SELF_),
        ("selfRaw", record_names::column::SELF_RAW),
        ("default", record_names::column::DEFAULT),
        ("defaultRaw", record_names::column::DEFAULT_RAW),
        ("apiRecord", record_names::column::API_RECORD),
        ("apiRecordRaw", record_names::column::API_RECORD_RAW),
    ];
    for (field, col) in expected_cols {{
        let actual = actual_cols
            .iter()
            .find(|(f, _)| *f == field.as_str())
            .map(|(_, c)| *c)
            .unwrap_or_else(|| panic!("missing column entry for field {{field}}"));
        assert_eq!(actual, col.as_str().unwrap(), "column mismatch for {{field}}");
    }}

    // Filter and sort allowlists use @jsonName.
    for f in doc["expectedFilterFields"].as_array().expect("expectedFilterFields") {{
        let name = f.as_str().unwrap();
        assert!(
            ApiRecordQuery::FILTERS.iter().any(|(k, _)| *k == name),
            "missing filter field {{name}} in {{:?}}",
            ApiRecordQuery::FILTERS
        );
    }}
    for s in doc["expectedSortFields"].as_array().expect("expectedSortFields") {{
        let name = s.as_str().unwrap();
        assert!(
            ApiRecordQuery::SORTS.contains(&name),
            "missing sort field {{name}} in {{:?}}",
            ApiRecordQuery::SORTS
        );
    }}

    println!("OK");
}}
"##
    );

    let ws = generated_workspace(
        "json-name-ws",
        &p,
        Some((PROBE_DEPENDENCIES, &probe_main)),
    );
    assert_formatted(&ws);
    assert_builds(&ws, "json-name conformance");
    let out = run_probe(&ws);
    assert_eq!(out.trim(), "OK");
    proof::prove("json-name-conformance/payload");
}

#[test]
fn rejects_duplicate_json_names_at_load_naming_both_fields() {
    let p = Scratch::project(
        "json-name-collision",
        &[("metaobjects.config.json", r#"{ "generators": ["entity"] }"#)],
    );
    p.write(
        "metaobjects/duplicate-json-name.json",
        &fixture("collisions/duplicate-json-name.json"),
    );

    let mut opts = RunOptions::new(p.path());
    opts.out_dir = PathBuf::from("generated");
    let generators: Vec<Box<dyn Generator>> = vec![Box::new(EntityGenerator)];
    let err = run(&opts, &generators)
        .expect_err("expected ERR_JSON_NAME_COLLISION for duplicate JSON name")
        .to_string();
    assert!(
        err.contains("ERR_JSON_NAME_COLLISION") && err.contains("code") && err.contains("statusCode"),
        "collision error must report ERR_JSON_NAME_COLLISION and name both fields: {err}"
    );
}

#[test]
fn single_source_reads_json_name_attribute() {
    let rust_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let crates = [
        "metaobjects",
        "metaobjects-codegen",
        "metaobjects-cli",
        "metaobjects-render",
    ];
    let allowed = [
        "metaobjects/src/naming.rs",
        "metaobjects/src/validate/persistence.rs",
    ];
    let mut violations = Vec::new();
    let mut saw_naming = false;

    fn walk(dir: &Path, root: &Path, allowed: &[&str], saw_naming: &mut bool, out: &mut Vec<String>) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(&path, root, allowed, saw_naming, out);
                continue;
            }
            if path.extension().and_then(|e| e.to_str()) != Some("rs") {
                continue;
            }
            let rel = path
                .strip_prefix(root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            let text = std::fs::read_to_string(&path).unwrap();
            let mentions = text.contains("\"jsonName\"") || text.contains("ATTR_JSON_NAME");
            if rel == "metaobjects/src/naming.rs" && mentions {
                *saw_naming = true;
            }
            if mentions && !allowed.contains(&rel.as_str()) {
                out.push(rel);
            }
        }
    }

    for c in crates {
        walk(&rust_root.join(c).join("src"), &rust_root, &allowed, &mut saw_naming, &mut violations);
    }
    assert!(
        saw_naming,
        "expected metaobjects/src/naming.rs to be the single accessor reading \"jsonName\" / ATTR_JSON_NAME"
    );
    assert!(
        violations.is_empty(),
        "only metaobjects/src/naming.rs (and validate/persistence.rs own-attr check) may read \"jsonName\" / ATTR_JSON_NAME; found: {:?}",
        violations
    );
}

#[test]
fn composite_m2m_traversal_uses_json_name_keys() {
    use metaobjects_codegen::generator::GenContext;
    use metaobjects_codegen::layers::store::stored_crates;
    use metaobjects_codegen::project::load_project;

    let model = r#"{ "metadata.root": { "package": "acme::compjn", "children": [
      { "object.entity": { "name": "TenantDoc", "children": [
        { "source.rdb": { "@table": "tenant_docs" } },
        { "field.long": { "name": "docId", "@jsonName": "doc_id", "@required": true } },
        { "field.string": { "name": "title", "@required": true } },
        { "identity.primary": { "name": "pk", "@fields": ["docId"] } },
        { "relationship.association": { "name": "tags", "@cardinality": "many", "@objectRef": "TenantTag", "@through": "DocTag" } }
      ] } },
      { "object.entity": { "name": "TenantTag", "children": [
        { "source.rdb": { "@table": "tenant_tags" } },
        { "field.long": { "name": "tenantId", "@jsonName": "tenant_id", "@required": true } },
        { "field.long": { "name": "tagId", "@jsonName": "tag_id", "@required": true } },
        { "field.string": { "name": "label", "@required": true } },
        { "identity.primary": { "name": "pk", "@fields": ["tenantId", "tagId"] } }
      ] } },
      { "object.entity": { "name": "DocTag", "children": [
        { "source.rdb": { "@table": "doc_tags" } },
        { "field.long": { "name": "docId", "@required": true } },
        { "field.long": { "name": "tenantId", "@required": true } },
        { "field.long": { "name": "tagId", "@required": true } },
        { "identity.primary": { "name": "pk", "@fields": ["docId", "tenantId", "tagId"] } },
        { "identity.reference": { "name": "fkDoc", "@fields": ["docId"], "@references": "TenantDoc.docId" } },
        { "identity.reference": { "name": "fkTag", "@fields": ["tenantId", "tagId"], "@references": "TenantTag.tenantId,tagId" } }
      ] } }
    ] } }"#;

    let p = Scratch::project("jn-comp-m2m", &[("metaobjects/meta.comp.json", model)]);
    let loaded = load_project(p.path(), None, false).expect("load composite m2m model");
    let ctx = GenContext {
        tree: &loaded.result.tree,
        root: loaded.result.root,
        entities: &[],
        collection: &loaded.collection,
        reference_nodes: &loaded.reference_nodes,
        generated_files: None,
        provided_packages: None,
        registry: &loaded.registry,
    };
    let crates = stored_crates(&ctx).expect("plan stored crates");
    let doc = crates[0]
        .entities
        .iter()
        .find(|e| e.object == "TenantDoc")
        .expect("TenantDoc stored entity");
    let trav = doc
        .traversals
        .iter()
        .find(|t| t.relation == "tags")
        .expect("tags traversal");
    let source_fields: Vec<&str> = trav.source_key.iter().map(|(_, f)| f.as_str()).collect();
    let target_fields: Vec<&str> = trav.target_key.iter().map(|(_, f)| f.as_str()).collect();
    assert_eq!(
        source_fields,
        vec!["doc_id"],
        "TraversalPlan.source_key must use json_name"
    );
    assert_eq!(
        target_fields,
        vec!["tenant_id", "tag_id"],
        "TraversalPlan.target_key must use json_name"
    );
}

#[test]
fn security_tests_use_json_names_and_uuid_renamed_pk() {
    use metaobjects_codegen::generator::GenContext;
    use metaobjects_codegen::layers::security_tests::{
        SecurityHttpMethod, SecurityTestPlanOptions, SecurityTestSurface,
        security_test_plan_for_ctx,
    };
    use metaobjects_codegen::project::load_project;

    let config = r#"{ "schema_version": 1, "api": { "guard": "required" } }"#;
    let model = r#"{ "metadata.root": { "package": "acme::secjn", "children": [
      { "object.entity": { "name": "Ticket", "children": [
        { "source.rdb": { "@table": "tickets" } },
        { "field.uuid": { "name": "ticketId", "@jsonName": "ticket_id", "@required": true } },
        { "field.string": { "name": "firstName", "@jsonName": "first_name", "@required": true } },
        { "field.enum": { "name": "state", "@jsonName": "ticket_state", "@values": ["open", "closed"], "@default": "open", "children": [
          { "transition.action": { "name": "close", "@from": ["open"], "@to": "closed" } }
        ] } },
        { "identity.primary": { "name": "pk", "@fields": ["ticketId"], "@generation": "uuid" } }
      ] } },
      { "object.value": { "name": "CloseInput", "children": [
        { "field.uuid": { "name": "ticketId", "extends": "Ticket.ticketId" } },
        { "field.string": { "name": "reasonText", "@jsonName": "reason_text", "@required": true } }
      ] } },
      { "object.value": { "name": "SearchInput", "children": [
        { "field.string": { "name": "queryText", "@jsonName": "query_text", "@required": true } }
      ] } },
      { "api.operational": { "name": "TicketApi", "children": [
        { "operation.command": { "name": "forceClose", "@inputRef": "CloseInput", "@outputRef": "Ticket" } },
        { "operation.query": { "name": "findTickets", "@inputRef": "SearchInput", "@outputRef": "Ticket", "@many": true } }
      ] } }
    ] } }"#;

    let p = Scratch::project(
        "jn-sec-tests",
        &[
            (".metaobjects/config.json", config),
            ("metaobjects/meta.sec.json", model),
        ],
    );
    let loaded = load_project(p.path(), None, false).expect("load security tests model");
    let ctx = GenContext {
        tree: &loaded.result.tree,
        root: loaded.result.root,
        entities: &[],
        collection: &loaded.collection,
        reference_nodes: &loaded.reference_nodes,
        generated_files: None,
        provided_packages: None,
        registry: &loaded.registry,
    };
    let plan = security_test_plan_for_ctx(
        &ctx,
        &SecurityTestPlanOptions {
            api_prefix: "/api".to_string(),
            surface: SecurityTestSurface::Service,
            ..Default::default()
        },
    )
    .expect("build security test plan");

    let create_route = plan
        .routes
        .iter()
        .find(|r| r.method == SecurityHttpMethod::Post && r.path == "/api/tickets")
        .expect("POST /api/tickets route");
    let create_body = create_route
        .sample_body
        .as_ref()
        .and_then(|v| v.as_object())
        .expect("POST sample_body object");
    assert!(
        create_body.contains_key("first_name"),
        "sample_payload_for_entity must use jsonName 'first_name': {create_body:?}"
    );
    assert!(
        !create_body.contains_key("firstName"),
        "sample_payload_for_entity must not use model name 'firstName': {create_body:?}"
    );

    let cmd_route = plan
        .routes
        .iter()
        .find(|r| r.method == SecurityHttpMethod::Post && r.path.ends_with("/forceClose"))
        .expect("POST forceClose route");
    let cmd_body = cmd_route
        .sample_body
        .as_ref()
        .and_then(|v| v.as_object())
        .expect("forceClose sample_body");
    assert!(
        cmd_body.contains_key("reason_text") && !cmd_body.contains_key("reasonText"),
        "sample_payload_for_input must use jsonName 'reason_text': {cmd_body:?}"
    );

    let query_route = plan
        .routes
        .iter()
        .find(|r| r.method == SecurityHttpMethod::Get && r.path.ends_with("/findTickets"))
        .expect("GET findTickets route");
    assert!(
        query_route.sample_query.contains_key("query_text")
            && !query_route.sample_query.contains_key("queryText"),
        "sample_query_for_input must use jsonName 'query_text': {:?}",
        query_route.sample_query
    );

    let transition_route = plan
        .routes
        .iter()
        .find(|r| r.method == SecurityHttpMethod::Post && r.path == "/api/tickets/{id}/close")
        .expect("POST /api/tickets/{id}/close route");
    assert_eq!(
        transition_route.sample_params.get("id").map(String::as_str),
        Some("00000000-0000-0000-0000-000000000000"),
        "transition route sample id for UUID PK with @jsonName must be UUID, not '1'"
    );
}

#[test]
fn special_json_names_compile_across_entity_render_parser_prompt() {
    use metaobjects_codegen::{
        OutputParserGenerator, OutputPromptGenerator, RenderHelperGenerator,
    };

    let model = r#"{ "metadata.root": { "package": "acme::specialjn", "children": [
      { "object.value": { "name": "NestedMeta", "children": [
        { "field.string": { "name": "tagVal", "@jsonName": "tag-val", "@required": true, "@maxLength": 5 } }
      ] } },
      { "object.value": { "name": "TrickyPayload", "children": [
        { "field.string": { "name": "code", "@jsonName": "legacy_code", "@required": true } },
        { "field.string": { "name": "statusLabel", "@jsonName": "code", "@required": true } },
        { "field.object": { "name": "metaAlpha", "@objectRef": "NestedMeta", "@jsonName": "@meta", "@required": true } },
        { "field.object": { "name": "metaBeta", "@objectRef": "NestedMeta", "@jsonName": "$meta", "@required": true } }
      ] } },
      { "object.value": { "name": "TrickyReply", "children": [
        { "field.string": { "name": "atId", "@jsonName": "@id", "@required": true } },
        { "field.string": { "name": "dollarId", "@jsonName": "$id", "@required": true } },
        { "field.string": { "name": "contentTypeDash", "@jsonName": "content-type", "@required": true } },
        { "field.string": { "name": "contentTypeUnder", "@jsonName": "content_type", "@required": true } },
        { "field.object": { "name": "atMeta", "@objectRef": "NestedMeta", "@jsonName": "@meta", "@required": true } },
        { "field.object": { "name": "dollarMeta", "@objectRef": "NestedMeta", "@jsonName": "$meta", "@required": true } }
      ] } },
      { "object.entity": { "name": "EscapedHolder", "children": [
        { "field.long": { "name": "id" } },
        { "field.object": { "name": "bracedItems", "@objectRef": "NestedMeta", "isArray": true, "@jsonName": "{items}" } },
        { "field.object": { "name": "quotedItems", "@objectRef": "NestedMeta", "isArray": true, "@jsonName": "a\"b" } },
        { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
      ] } },
      { "template.prompt": {
        "name": "TrickyPrompt",
        "@payloadRef": "TrickyPayload",
        "@responseRef": "TrickyReply",
        "@responseFormat": "json",
        "@textRef": "tricky"
      } }
    ] } }"#;

    let p = Scratch::project(
        "jn-special-compile",
        &[
            (
                "metaobjects.config.json",
                r#"{ "generators": ["entity", "render-helper", "output-parser", "output-prompt"] }"#,
            ),
            ("metaobjects/meta.special.json", model),
            (
                "prompts/tricky.mustache",
                "{{code}}|{{statusLabel}}|{{metaAlpha.tagVal}}|{{metaBeta.tagVal}}",
            ),
        ],
    );

    let mut opts = RunOptions::new(p.path());
    opts.out_dir = PathBuf::from("generated");
    let generators: Vec<Box<dyn Generator>> = vec![
        Box::new(EntityGenerator),
        Box::new(RenderHelperGenerator),
        Box::new(OutputParserGenerator),
        Box::new(OutputPromptGenerator),
    ];
    run(&opts, &generators).expect("generate special jsonName crates");

    let deps = r#"
acme_specialjn = { path = "../out/acme_specialjn" }
acme_specialjn_prompts = { path = "../out/acme_specialjn_prompts" }
acme_specialjn_parsers = { path = "../out/acme_specialjn_parsers" }
acme_specialjn_formats = { path = "../out/acme_specialjn_formats" }
serde_json = "1"
"#;
    let prompt_root = p.path().join("prompts");
    let prompt_root_str = prompt_root.to_str().unwrap();
    let probe_main = format!(
        r##"
use acme_specialjn::{{EscapedHolderCreate, NestedMeta, TrickyPayload}};
use acme_specialjn_parsers::{{ExtractOptions, extract_tricky_prompt}};
use acme_specialjn_formats::{{PromptOverrides, render_tricky_prompt_format}};
use acme_specialjn_prompts::{{FilesystemProvider, render_tricky_prompt}};

fn main() {{
    // 1. Array @jsonName with {{}} and " compiles and emits proper validation prefix.
    let holder = EscapedHolderCreate {{
        braced_items: Some(vec![NestedMeta {{ tag_val: "too-long-value".into() }}]),
        quoted_items: Some(vec![NestedMeta {{ tag_val: "also-too-long".into() }}]),
    }};
    let errs = holder.validate();
    assert!(
        errs.iter().any(|e| e.field == "{{items}}[0].tag-val"),
        "expected braced prefix error, got: {{errs:?}}"
    );
    assert!(
        errs.iter().any(|e| e.field == "a\"b[0].tag-val"),
        "expected quoted prefix error, got: {{errs:?}}"
    );

    // 2. Render helper remaps swapped and nested @jsonName keys back to model names.
    let payload = TrickyPayload {{
        code: "C1".into(),
        status_label: "L1".into(),
        meta_alpha: NestedMeta {{ tag_val: "t1".into() }},
        meta_beta: NestedMeta {{ tag_val: "t2".into() }},
    }};
    let provider = FilesystemProvider::new({prompt_root_str:?});
    let rendered = render_tricky_prompt(&payload, &provider).expect("render tricky prompt");
    assert_eq!(rendered, "C1|L1|t1|t2");

    // 3. Output parser extracts @id, $id, content-type, content_type, @meta, $meta.
    let reply = r#"{{"@id":"a1","$id":"d1","content-type":"ct1","content_type":"ct2","@meta":{{"tag-val":"m1"}},"$meta":{{"tag-val":"m2"}}}}"#;
    let extracted = extract_tricky_prompt(reply, &ExtractOptions::default());
    let val = extracted.value.expect("extracted TrickyReply");
    assert_eq!(val.at_id, "a1");
    assert_eq!(val.dollar_id, "d1");
    assert_eq!(val.content_type_dash, "ct1");
    assert_eq!(val.content_type_under, "ct2");
    assert_eq!(val.at_meta.tag_val, "m1");
    assert_eq!(val.dollar_meta.tag_val, "m2");

    // 4. Output prompt renders format spec containing all colliding wire names.
    let fmt = render_tricky_prompt_format(&PromptOverrides::default());
    for key in ["@id", "$id", "content-type", "content_type", "@meta", "$meta"] {{
        assert!(fmt.contains(key), "format spec missing {{key}}: {{fmt}}");
    }}

    println!("OK");
}}
"##
    );

    let ws = generated_workspace("jn-special-ws", &p, Some((deps, &probe_main)));
    assert_formatted(&ws);
    assert_builds(&ws, "special jsonName crates");
    let out = run_probe(&ws);
    assert_eq!(out.trim(), "OK");
}

#[test]
fn full_surface_conformance_end_to_end() {
    use metaobjects_codegen::{
        CommandsGenerator, ContractTypesGenerator, OutputParserGenerator, OutputPromptGenerator,
        RenderHelperGenerator, RepositoryGenerator, RulesNamesGenerator, ServiceGenerator,
        ServiceRoutesGenerator,
    };

    let full_dir = corpus_dir().join("full-surface");
    let model = std::fs::read_to_string(full_dir.join("model/meta.json-name-full.json")).unwrap();
    let cases_raw = std::fs::read_to_string(full_dir.join("cases.json")).unwrap();
    let p_sum = std::fs::read_to_string(full_dir.join("prompts/summarize.mustache")).unwrap();
    let p_xml = std::fs::read_to_string(full_dir.join("prompts/summarize-xml.mustache")).unwrap();

    // Note: meta.json-name-full.json declares `@textRef: "prompts/summarize.mustache"` while
    // Rust FilesystemProvider appends `.mustache` to the reference.
    let p = Scratch::project(
        "jn-full-surface",
        &[
            (
                "metaobjects.config.json",
                r#"{ "generators": ["entity", "names", "rules-names", "contract-types", "repository", "service", "service-routes", "client", "commands", "render-helper", "output-parser", "output-prompt"] }"#,
            ),
            ("metaobjects/meta.json-name-full.json", &model),
            ("prompts/prompts/summarize.mustache.mustache", &p_sum),
            ("prompts/prompts/summarize-xml.mustache.mustache", &p_xml),
        ],
    );

    let mut opts = RunOptions::new(p.path());
    opts.out_dir = PathBuf::from("generated");
    let generators: Vec<Box<dyn Generator>> = vec![
        Box::new(EntityGenerator),
        Box::new(ObjectNamesGenerator),
        Box::new(RulesNamesGenerator),
        Box::new(ContractTypesGenerator),
        Box::new(RepositoryGenerator),
        Box::new(ServiceGenerator),
        Box::new(ServiceRoutesGenerator),
        Box::new(ClientGenerator),
        Box::new(CommandsGenerator),
        Box::new(RenderHelperGenerator),
        Box::new(OutputParserGenerator),
        Box::new(OutputPromptGenerator),
    ];
    run(&opts, &generators).expect("generate full-surface crates");

    // Static check on generated commands crate for #5 (body_statements) and #6 (--help fields).
    let cmd_record = p.read("generated/acme_jsonnamefull_cli/src/record.rs");
    assert!(
        cmd_record.contains("\"content-type\"") && !cmd_record.contains("put(&mut body, \"contentType\""),
        "commands body_statements must write jsonName 'content-type', not model name 'contentType'"
    );
    assert!(
        cmd_record.contains("Fields: record_id, content-type")
            && !cmd_record.contains("Fields: id, contentType"),
        "commands --help filter/sort field lists must use jsonName"
    );

    let deps = r#"
acme_jsonnamefull = { path = "../out/acme_jsonnamefull" }
acme_jsonnamefull_cli = { path = "../out/acme_jsonnamefull_cli" }
acme_jsonnamefull_client = { path = "../out/acme_jsonnamefull_client" }
acme_jsonnamefull_contract = { path = "../out/acme_jsonnamefull_contract" }
acme_jsonnamefull_http = { path = "../out/acme_jsonnamefull_http" }
acme_jsonnamefull_names = { path = "../out/acme_jsonnamefull_names" }
acme_jsonnamefull_parsers = { path = "../out/acme_jsonnamefull_parsers" }
acme_jsonnamefull_formats = { path = "../out/acme_jsonnamefull_formats" }
acme_jsonnamefull_prompts = { path = "../out/acme_jsonnamefull_prompts" }
acme_jsonnamefull_rules = { path = "../out/acme_jsonnamefull_rules" }
acme_jsonnamefull_service = { path = "../out/acme_jsonnamefull_service" }
acme_jsonnamefull_store = { path = "../out/acme_jsonnamefull_store" }
axum = { version = "0.8", default-features = false, features = ["http1", "tokio"] }
clap = { version = "4", features = ["derive"] }
http-body-util = "0.1"
serde_json = "1"
sqlx = { version = "0.8", default-features = false, features = ["sqlite", "runtime-tokio"] }
tokio = { version = "1", features = ["rt", "macros"] }
tower = { version = "0.5", default-features = false, features = ["util"] }
"#;

    let prompt_root = p.path().join("prompts");
    let prompt_root_str = prompt_root.to_str().unwrap();
    let probe_main = format!(
        r##"
use acme_jsonnamefull::{{GroupedRecordCreate, PromptPayload, RecordCreate}};
use acme_jsonnamefull_parsers::{{ExtractOptions, extract_summarize_json, extract_summarize_xml}};
use acme_jsonnamefull_formats::{{PromptOverrides, render_summarize_json_format}};
use acme_jsonnamefull_prompts::{{FilesystemProvider, render_summarize_json, render_summarize_xml}};
use axum::body::Body;
use axum::http::Request;
use clap::Subcommand;
use http_body_util::BodyExt;
use serde_json::{{Value, json}};
use tower::ServiceExt;

const CASES: &str = {cases_raw:?};

struct AllowAll;

impl acme_jsonnamefull_service::JsonnamefullPolicy<(), sqlx::SqliteConnection> for AllowAll {{
    async fn allows<'a>(
        &'a self,
        _permission: acme_jsonnamefull_rules::Permission,
        _actor: Option<&'a ()>,
        _row: Option<&'a Value>,
        _input: Option<&'a Value>,
        _conn: &'a mut sqlx::SqliteConnection,
    ) -> Result<bool, acme_jsonnamefull_service::ServiceError> {{
        Ok(true)
    }}
}}

struct Bodies;

impl acme_jsonnamefull_service::JsonnamefullBodies<(), sqlx::SqliteConnection> for Bodies {{
    async fn archive_record<'a>(
        &'a self,
        _input: &'a acme_jsonnamefull::ArchiveInput,
        row: &'a acme_jsonnamefull::Record,
        _cx: acme_jsonnamefull_service::Cx<'a, (), sqlx::SqliteConnection>,
    ) -> acme_jsonnamefull_service::ArchiveRecordAnswer {{
        Ok(acme_jsonnamefull::ArchiveResult {{
            record_id: row.id,
            archived_at: "2026-12-31T00:00:00Z".into(),
        }})
    }}
}}

async fn call(app: &axum::Router, method: &str, uri: &str, body: &str) -> (u16, String) {{
    let req = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status().as_u16();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, String::from_utf8_lossy(&bytes).into_owned())
}}

fn encode_marker(values: &[Value]) -> String {{
    let raw = serde_json::to_vec(values).unwrap();
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::new();
    for chunk in raw.chunks(3) {{
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {{
            out.push(TABLE[((n >> 6) & 63) as usize] as char);
        }}
        if chunk.len() > 2 {{
            out.push(TABLE[(n & 63) as usize] as char);
        }}
    }}
    out
}}

#[tokio::main(flavor = "current_thread")]
async fn main() {{
    let cases: Value = serde_json::from_str(CASES).unwrap();

    // 1. Validation error paths use JSON names for scalar, grouped, nested single/array/map.
    let bad_nested: RecordCreate = serde_json::from_value(cases["record"]["invalidNested"].clone()).unwrap();
    let errs = bad_nested.validate();
    let fields: Vec<&str> = errs.iter().map(|e| e.field.as_str()).collect();
    assert!(fields.contains(&"api_envelope.mime-type"), "missing api_envelope.mime-type in {{fields:?}}");
    assert!(fields.contains(&"line_items[0].mime-type"), "missing line_items[0].mime-type in {{fields:?}}");
    let bad_grouped: GroupedRecordCreate = serde_json::from_value(json!({{ "display_name": "ab" }})).unwrap();
    let g_errs = bad_grouped.validate();
    assert!(g_errs.iter().any(|e| e.field == "display_name"), "grouped view error path: {{g_errs:?}}");

    // 2. SQLite + Axum service-routes end-to-end.
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::raw_sql(
        r#"CREATE TABLE "full_records" (
            "id" INTEGER PRIMARY KEY AUTOINCREMENT,
            "content_type" TEXT NOT NULL,
            "at_type" TEXT NOT NULL,
            "dollar_tag" TEXT,
            "created_at" TEXT,
            "updated_at" TEXT,
            "status_code" INTEGER DEFAULT 200,
            "unit_price" TEXT,
            "code" INTEGER,
            "status_label" TEXT,
            "class" TEXT,
            "public_class" TEXT,
            "envelope" TEXT,
            "items" TEXT,
            "labels" TEXT,
            "order_state" TEXT DEFAULT 'draft'
        );
        CREATE TABLE "grouped_records" (
            "id" INTEGER PRIMARY KEY AUTOINCREMENT,
            "display_name" TEXT NOT NULL,
            "envelope" TEXT
        );
        CREATE TABLE "assets" (
            "id" INTEGER PRIMARY KEY AUTOINCREMENT,
            "kind" TEXT,
            "created_at" TEXT NOT NULL,
            "span" INTEGER
        );"#,
    )
    .execute(&pool)
    .await
    .unwrap();

    let app = axum::Router::new().nest(
        "/api",
        acme_jsonnamefull_http::router(
            acme_jsonnamefull_service::JsonnamefullService::new(pool, AllowAll, Bodies),
            (),
        ),
    );

    // POST valid record
    let create_body = serde_json::to_string(&cases["record"]["createValid"]).unwrap();
    let (st, txt) = call(&app, "POST", "/api/records", &create_body).await;
    assert_eq!(st, 201, "POST /api/records failed: {{txt}}");
    let created: Value = serde_json::from_str(&txt).unwrap();
    let id = created["record_id"].as_i64().expect("record_id present");
    for k in cases["record"]["expectedReadKeys"].as_array().unwrap() {{
        let ks = k.as_str().unwrap();
        assert!(created.get(ks).is_some(), "missing expected key {{ks}} in {{created}}");
    }}
    for k in cases["record"]["forbiddenReadKeys"].as_array().unwrap() {{
        let ks = k.as_str().unwrap();
        assert!(created.get(ks).is_none(), "forbidden key {{ks}} leaked in {{created}}");
    }}
    assert_eq!(created["status-code"], json!(200));

    // POST with model name rejected
    let (st, _) = call(&app, "POST", "/api/records", r#"{{"contentType":"x","@type":"Y"}}"#).await;
    assert_eq!(st, 400, "model name contentType must be rejected");

    // PATCH null required rejected
    let patch_null = serde_json::to_string(&cases["record"]["patchNullRequired"]).unwrap();
    let (st, _) = call(&app, "PATCH", &format!("/api/records/{{id}}"), &patch_null).await;
    assert_eq!(st, 400, "PATCH null on required content-type must return 400");

    // CSV export headers + cells
    let (st, csv) = call(&app, "GET", "/api/records?format=csv", "").await;
    assert_eq!(st, 200, "CSV export failed: {{csv}}");
    let mut csv_lines = csv.lines();
    let header_line = csv_lines.next().expect("csv header");
    let headers: Vec<&str> = header_line.split(',').collect();
    for h in cases["record"]["csv"]["expectedHeaders"].as_array().unwrap() {{
        let hs = h.as_str().unwrap();
        assert!(headers.contains(&hs), "CSV missing header {{hs}} in {{headers:?}}");
    }}
    for h in cases["record"]["csv"]["forbiddenHeaders"].as_array().unwrap() {{
        let hs = h.as_str().unwrap();
        assert!(!headers.contains(&hs), "CSV has forbidden header {{hs}} in {{headers:?}}");
    }}
    let data_line = csv_lines.next().expect("csv row");
    assert!(data_line.contains("application/json"), "CSV row missing content-type cell: {{data_line}}");

    // Swapped filter + model name rejected + non_null_fields marker rejection (#4)
    let (st, txt) = call(&app, "GET", "/api/records?filter%5Bcode%5D%5Beq%5D=active-label", "").await;
    assert_eq!(st, 200, "swapped filter[code] failed: {{txt}}");
    let list_val: Value = serde_json::from_str(&txt).unwrap();
    let list_rows = list_val
        .as_array()
        .or_else(|| list_val.get("items").and_then(Value::as_array))
        .expect("list response array");
    assert_eq!(list_rows.len(), 1, "expected 1 matching row for filter[code]=active-label: {{txt}}");
    let (st, _) = call(&app, "GET", "/api/records?filter%5BcontentType%5D%5Beq%5D=application/json", "").await;
    assert_eq!(st, 400, "model name filter[contentType] must be rejected");
    // Forged marker carrying null for required non-PK renamed field `content-type` (#4)
    let forged = encode_marker(&[Value::Null, json!(id)]);
    let (st, txt) = call(&app, "GET", &format!("/api/records?sort=content-type:asc&after={{forged}}"), "").await;
    assert_eq!(st, 400, "null marker for required renamed field content-type must return 400, got {{st}}: {{txt}}");

    // Lifecycle transition with @condition on renamed field unitPrice -> unit_price (#2, #3)
    // First create a record with unit_price = 0.00 -> activate must fail condition (409).
    let mut zero_rec = cases["record"]["createValid"].clone();
    zero_rec["unit_price"] = json!("0.00");
    let (st, txt) = call(&app, "POST", "/api/records", &serde_json::to_string(&zero_rec).unwrap()).await;
    assert_eq!(st, 201, "create zero-price record: {{txt}}");
    let zero_id = serde_json::from_str::<Value>(&txt).unwrap()["record_id"].as_i64().unwrap();
    let (st, txt) = call(&app, "POST", &format!("/api/records/{{zero_id}}/activate"), "{{}}").await;
    assert_eq!(st, 409, "condition unit_price > 0 should fail with 409, got {{st}}: {{txt}}");

    // Now activate the record with unit_price = 12.50 -> must succeed (200) and move to active.
    let (st, txt) = call(&app, "POST", &format!("/api/records/{{id}}/activate"), "{{}}").await;
    assert_eq!(st, 200, "activate with unit_price > 0 should succeed, got {{st}}: {{txt}}");
    let moved: Value = serde_json::from_str(&txt).unwrap();
    assert_eq!(moved["order_state"], json!("active"));

    // Keyed command archiveRecord (returns ArchiveResult with @jsonName fields)
    let (st, txt) = call(&app, "POST", &format!("/api/records/{{id}}/archiveRecord"), r#"{{"archive_reason":"obsolete"}}"#).await;
    assert_eq!(st, 200, "archiveRecord failed: {{st}} {{txt}}");
    let archived: Value = serde_json::from_str(&txt).unwrap();
    assert_eq!(archived["record_id"], json!(id));
    assert_eq!(archived["archived_at"], json!("2026-12-31T00:00:00Z"));

    // 3. Commands CLI --help check (#6)
    let mut cmd = clap::Command::new("record");
    cmd = acme_jsonnamefull_cli::RecordCommand::augment_subcommands(cmd);
    let list_help = cmd.find_subcommand_mut("list").unwrap().render_help().to_string();
    assert!(list_help.contains("content-type"), "CLI list --help missing content-type: {{list_help}}");
    assert!(!list_help.contains("contentType"), "CLI list --help leaked contentType: {{list_help}}");

    // 4. Render helper keeps model names in template ({{contentType}}, {{createdAt}}) (#10)
    let provider = FilesystemProvider::new({prompt_root_str:?});
    let payload = PromptPayload {{
        content_type: cases["templatePrompt"]["payload"]["contentType"].as_str().unwrap().into(),
        created_at: cases["templatePrompt"]["payload"]["createdAt"].as_str().unwrap().into(),
    }};
    let rendered = render_summarize_json(&payload, &provider).expect("render SummarizeJson");
    assert_eq!(rendered.trim(), cases["templatePrompt"]["expectedRendered"].as_str().unwrap());
    let rendered_xml = render_summarize_xml(&payload, &provider).expect("render SummarizeXml");
    assert!(rendered_xml.contains("Type: application/json at 2026-12-31"));

    // 5. Output parser & output prompt (JSON uses @jsonName, XML keeps model names)
    let json_reply = cases["templatePrompt"]["jsonReply"].as_str().unwrap();
    let env_json = extract_summarize_json(json_reply, &ExtractOptions::default()).value.expect("extract JSON Envelope");
    assert_eq!(env_json.mime_type, "text/plain");
    assert_eq!(env_json.at_type, "Note");
    assert_eq!(env_json.dollar_tag.as_deref(), Some("ok"));

    let xml_reply = cases["templatePrompt"]["xmlReply"].as_str().unwrap();
    let env_xml = extract_summarize_xml(xml_reply, &ExtractOptions::default()).value.expect("extract XML Envelope");
    assert_eq!(env_xml.mime_type, "text/plain");
    assert_eq!(env_xml.at_type, "Note");
    assert_eq!(env_xml.dollar_tag.as_deref(), Some("ok"));

    let fmt = render_summarize_json_format(&PromptOverrides::default());
    assert!(fmt.contains("mime-type") && fmt.contains("@type") && fmt.contains("$tag"));

    println!("OK");
}}
"##
    );

    let ws = generated_workspace("jn-full-surface-ws", &p, Some((deps, &probe_main)));
    assert_builds(&ws, "full-surface jsonName conformance");
    let out = run_probe(&ws);
    assert_eq!(out.trim(), "OK");
    proof::prove("json-name-conformance/full-surface/cases");
}

#[test]
fn lifecycle_transition_and_condition_use_json_name() {
    use metaobjects_codegen::generator::GenContext;
    use metaobjects_codegen::layers::service::service_packages;
    use metaobjects_codegen::project::load_project;

    let model = r#"{ "metadata.root": { "package": "acme::lcjn", "children": [
      { "object.entity": { "name": "Order", "children": [
        { "source.rdb": { "@table": "orders" } },
        { "field.long": { "name": "id", "@jsonName": "order_id" } },
        { "field.decimal": { "name": "unitPrice", "@jsonName": "unit_price", "@precision": 8, "@scale": 2, "@required": true } },
        {
          "field.enum": {
            "name": "orderState",
            "@jsonName": "order_state",
            "@values": ["draft", "active"],
            "@default": "draft",
            "children": [
              {
                "transition.action": {
                  "name": "activate",
                  "@from": ["draft"],
                  "@to": "active",
                  "@condition": {
                    "op": "gt",
                    "left": { "field": "unitPrice" },
                    "right": { "value": 0 }
                  }
                }
              }
            ]
          }
        },
        { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
      ] } }
    ] } }"#;

    let p = Scratch::project("jn-lifecycle", &[("metaobjects/meta.lc.json", model)]);
    let loaded = load_project(p.path(), None, false).expect("load lifecycle model");
    let ctx = GenContext {
        tree: &loaded.result.tree,
        root: loaded.result.root,
        entities: &[],
        collection: &loaded.collection,
        reference_nodes: &loaded.reference_nodes,
        generated_files: None,
        provided_packages: None,
        registry: &loaded.registry,
    };
    let pkgs = service_packages(&ctx).expect("plan service packages");
    let order = &pkgs[0].entities[0];
    let cmd = order
        .commands
        .iter()
        .find(|c| c.transition.name == "activate")
        .expect("activate transition command");
    assert_eq!(
        cmd.transition.field, "order_state",
        "ServiceMove.field must use jsonName 'order_state' (#2)"
    );
    let cond = cmd
        .transition
        .condition
        .as_deref()
        .expect("activate condition");
    assert!(
        cond.contains("\"unit_price\"") && !cond.contains("\"unitPrice\""),
        "ServiceMove.condition must rewrite field leaf to jsonName 'unit_price' (#3), got: {cond}"
    );
    assert!(
        order.non_null_fields.iter().any(|f| f == "unit_price")
            && !order.non_null_fields.iter().any(|f| f == "unitPrice"),
        "ServiceEntity.non_null_fields must use jsonName (#4), got: {:?}",
        order.non_null_fields
    );
}
