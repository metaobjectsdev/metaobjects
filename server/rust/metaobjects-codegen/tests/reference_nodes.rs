//! Reference sources (`{ "path": …, "reference": true }`): a reference node loads and
//! resolves, and the entity generator emits nothing for it.

mod common;

use common::Scratch;
use metaobjects_codegen::generator::GenContext;
use metaobjects_codegen::project::load_project;
use metaobjects_codegen::{AgentDocsGenerator, EntityGenerator, Generator};

const CONFIG: &str = r#"{ "schema_version": 1, "sources": [
  { "path": "model" }, { "path": "replies", "reference": true } ] }"#;

const OWN: &str = r#"{ "metadata.root": { "package": "acme", "children": [
  { "object.value": { "name": "Request", "children": [ { "field.string": { "name": "question" } } ] } },
  { "object.entity": { "name": "Ticket", "children": [
    { "field.long": { "name": "id" } },
    { "identity.primary": { "name": "pk", "@fields": ["id"] } }
  ] } }
] } }"#;

const REPLY: &str = r#"{ "metadata.root": { "package": "acme", "children": [
  { "object.value": { "name": "Answer", "children": [ { "field.string": { "name": "text" } } ] } }
] } }"#;

#[test]
fn a_reference_node_is_loaded_and_not_generated() {
    let project = Scratch::project(
        "reference",
        &[
            (".metaobjects/config.json", CONFIG),
            ("model/meta.own.json", OWN),
            ("replies/meta.replies.json", REPLY),
        ],
    );
    let loaded = load_project(project.path(), None, false).expect("the model loads clean");
    assert_eq!(
        loaded.reference_nodes.iter().cloned().collect::<Vec<_>>(),
        vec!["acme::Answer".to_string()]
    );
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
    let files = EntityGenerator.generate(&ctx).expect("generates");
    let all: String = files.iter().map(|f| f.content.as_str()).collect();
    assert!(
        all.contains("Ticket"),
        "the project's own entity is emitted"
    );
    assert!(
        all.contains("Request"),
        "the project's own value object is emitted"
    );
    assert!(
        !all.contains("Answer"),
        "the reference value object is not emitted:\n{all}"
    );
}

const OWN_TABLES: &str = r#"{ "metadata.root": { "package": "acme", "children": [
  { "object.entity": { "name": "Ticket", "children": [
    { "source.rdb": { "@table": "tickets" } },
    { "field.long": { "name": "id" } },
    { "identity.primary": { "name": "pk", "@fields": ["id"] } }
  ] } }
] } }"#;

const REPLY_TABLES: &str = r#"{ "metadata.root": { "package": "acme", "children": [
  { "object.entity": { "name": "Archive", "children": [
    { "source.rdb": { "@table": "archives" } },
    { "field.long": { "name": "id" } },
    { "identity.primary": { "name": "pk", "@fields": ["id"] } }
  ] } }
] } }"#;

#[test]
fn the_agent_schema_page_leaves_a_reference_node_out() {
    // agent/schema.md documents the project's own storage; a reference node is another run's.
    let project = Scratch::project(
        "reference-schema",
        &[
            (".metaobjects/config.json", CONFIG),
            ("model/meta.own.json", OWN_TABLES),
            ("replies/meta.replies.json", REPLY_TABLES),
        ],
    );
    let loaded = load_project(project.path(), None, false).expect("the model loads clean");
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
    let files = AgentDocsGenerator.generate(&ctx).expect("generates");
    let schema = files
        .iter()
        .find(|f| f.path == "agent/schema.md")
        .expect("agent-docs writes the schema page");
    assert!(
        schema.content.contains("acme::Ticket"),
        "the project's own table is listed"
    );
    assert!(
        !schema.content.contains("Archive") && !schema.content.contains("archives"),
        "the reference node's table is not listed:\n{}",
        schema.content
    );
}
