//! A generator that turns an object into text writes `[object Object]` where code belongs. It
//! often still compiles, so `run` (gen) and `verify` both refuse any output carrying it, before
//! anything is written or compared. The exact quoted string literal is code on purpose (the
//! emitted query-string encoder mirrors JavaScript's), so it is allowed.

mod common;

use std::path::PathBuf;

use common::{Scratch, shop_files};
use metaobjects_codegen::generator::ERR_GEN_STRINGIFIED_OBJECT;
use metaobjects_codegen::{
    EmittedFile, GenContext, GenError, Generator, RunError, RunOptions, run, verify,
};

struct Emits(&'static str);

impl Generator for Emits {
    fn name(&self) -> &str {
        "stringify-helper"
    }
    fn identity(&self) -> String {
        format!("stringify-helper:1:{}", self.0)
    }
    fn generate(&self, _: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        Ok(vec![EmittedFile::new("helper.ts", self.0.to_string())])
    }
}

fn opts(p: &Scratch) -> RunOptions {
    let mut opts = RunOptions::new(p.path());
    opts.out_dir = PathBuf::from("generated");
    opts
}

fn refused(r: Result<(), RunError>) {
    match r {
        Err(RunError::Generator(e)) => {
            assert_eq!(e.code, ERR_GEN_STRINGIFIED_OBJECT);
            assert!(
                e.message
                    .contains("helper.ts (generator \"stringify-helper\")"),
                "{}",
                e.message
            );
        }
        other => panic!("expected ERR_GEN_STRINGIFIED_OBJECT, got {other:?}"),
    }
}

#[test]
fn gen_refuses_output_containing_a_stringified_object_and_writes_nothing() {
    let p = Scratch::project("stringified-gen", &shop_files());
    let g: Vec<Box<dyn Generator>> = vec![Box::new(Emits("export const x = [object Object];\n"))];
    refused(run(&opts(&p), &g).map(|_| ()));
    assert!(!p.exists("generated/helper.ts"));
}

#[test]
fn verify_refuses_output_containing_a_stringified_object() {
    let p = Scratch::project("stringified-verify", &shop_files());
    let good: Vec<Box<dyn Generator>> = vec![Box::new(Emits("export const x = 1;\n"))];
    run(&opts(&p), &good).unwrap();
    let bad: Vec<Box<dyn Generator>> = vec![Box::new(Emits("export const x = [object Object];\n"))];
    refused(verify(&opts(&p), &bad).map(|_| ()));
}

#[test]
fn the_quoted_string_literal_is_written() {
    let p = Scratch::project("stringified-quoted", &shop_files());
    let g: Vec<Box<dyn Generator>> =
        vec![Box::new(Emits("export const t = \"[object Object]\";\n"))];
    run(&opts(&p), &g).unwrap();
    assert!(p.exists("generated/helper.ts"));
}

const PROSE: &str = "Fixes the [object Object] label bug";

/// Copies the first object's `@description` into a doc comment, the way documentation does.
struct Describes;

impl Generator for Describes {
    fn name(&self) -> &str {
        "describe-entities"
    }
    fn identity(&self) -> String {
        "describe-entities:1".to_string()
    }
    fn generate(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        let described: Vec<String> = ctx
            .tree
            .own_children(ctx.root)
            .iter()
            .filter_map(|&id| ctx.tree.attr(id, "description"))
            .filter_map(|v| v.as_str().map(|s| format!("// {s}\n")))
            .collect();
        Ok(vec![EmittedFile::new("described.ts", described.concat())])
    }
}

#[test]
fn text_a_model_string_carries_is_written() {
    let model = format!(
        r#"{{ "metadata.root": {{ "package": "acme", "children": [
          {{ "object.value": {{ "name": "Widget", "@description": "{PROSE}", "children": [
            {{ "field.string": {{ "name": "label" }} }} ] }} }} ] }} }}"#
    );
    let p = Scratch::project(
        "stringified-prose",
        &[("metaobjects/meta.widget.json", model.as_str())],
    );
    let g: Vec<Box<dyn Generator>> = vec![Box::new(Describes)];
    run(&opts(&p), &g).unwrap();
    assert!(p.read("generated/described.ts").contains(PROSE));
}

#[test]
fn the_refusal_says_no_model_string_carries_the_marker() {
    let p = Scratch::project("stringified-message", &shop_files());
    let g: Vec<Box<dyn Generator>> = vec![Box::new(Emits("export const x = [object Object];\n"))];
    match run(&opts(&p), &g) {
        Err(RunError::Generator(e)) => assert!(
            e.message.contains("which no string in the model carries"),
            "{}",
            e.message
        ),
        other => panic!("expected ERR_GEN_STRINGIFIED_OBJECT, got {other:?}"),
    }
}
