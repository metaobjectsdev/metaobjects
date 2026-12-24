//! ADR-0072 section 6: this port refuses to generate data access when the project sets
//! `tenancy`, and writes nothing.

mod common;

use std::path::PathBuf;

use common::{Scratch, shop_files};
use metaobjects_codegen::generator::ERR_TENANCY_UNSUPPORTED;
use metaobjects_codegen::{
    EmittedFile, GenContext, GenError, Generator, RunError, RunOptions, run,
};

/// A generator that runs under the name of a real one: the refusal is by name, so an owned
/// copy is refused too.
struct Named(&'static str);

impl Generator for Named {
    fn name(&self) -> &str {
        self.0
    }
    fn identity(&self) -> String {
        format!("{}:1", self.0)
    }
    fn generate(&self, _: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        Ok(vec![EmittedFile::new(
            format!("{}.txt", self.0),
            "ok\n".to_string(),
        )])
    }
}

fn gen_with(tag: &str, names: &[&'static str]) -> (Scratch, Result<(), RunError>) {
    let mut files = shop_files();
    files.push((
        ".metaobjects/config.json",
        r#"{"schema_version": 1, "tenancy": {"tenant": "acme::shop::Shop"}, "verify": {"tenancy": {"globalKeys": []}}}"#,
    ));
    let p = Scratch::project(tag, &files);
    // The service generators are opt-in: they run only when the project lists them.
    p.write(
        "metaobjects.config.json",
        &format!(r#"{{ "generators": {names:?} }}"#),
    );
    let mut opts = RunOptions::new(p.path());
    opts.out_dir = PathBuf::from("generated");
    let generators: Vec<Box<dyn Generator>> = names
        .iter()
        .map(|n| Box::new(Named(n)) as Box<dyn Generator>)
        .collect();
    let result = run(&opts, &generators).map(|_| ());
    (p, result)
}

#[test]
fn a_data_access_generator_is_refused_and_writes_nothing() {
    // Each is listed with the generators it builds on, as a project lists them.
    let chain = [
        "entity",
        "rules-names",
        "contract-types",
        "repository",
        "service",
        "service-routes",
    ];
    for last in 3..chain.len() {
        let name = chain[last];
        let (p, result) = gen_with(&format!("tenancy-{name}"), &chain[..=last]);
        match result {
            Err(RunError::Generator(e)) => {
                assert_eq!(e.code, ERR_TENANCY_UNSUPPORTED);
                assert!(e.message.contains(name), "{}", e.message);
            }
            other => panic!("expected ERR_TENANCY_UNSUPPORTED, got {other:?}"),
        }
        assert!(!p.exists("generated"));
    }
}

#[test]
fn the_types_still_generate() {
    let (p, result) = gen_with("tenancy-entity", &["entity"]);
    result.unwrap();
    assert!(p.exists("generated/entity.txt"));
}
