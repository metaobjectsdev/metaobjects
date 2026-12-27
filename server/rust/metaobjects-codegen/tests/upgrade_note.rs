//! Upgrading a project generated while the header carried an earlier note: `gen` rewrites
//! what nobody edited, a hand edit is still refused, and `verify` still fails but says that
//! only the note differs.

mod common;

use common::{Scratch, shop_files};
use metaobjects_codegen::fingerprint::FINGERPRINT_FILE;
use metaobjects_codegen::{
    EmittedFile, EntityGenerator, GENERATED_EDIT_NOTE, GenContext, GenError, Generator,
    RETIRED_EDIT_NOTES, RunError, RunOptions, VerifyReport, run, verify,
};

const EDITED: &str = "generated/shop/src/order.rs";

/// The entity generator as an earlier version wrote its files.
struct Earlier;

impl Generator for Earlier {
    fn name(&self) -> &str {
        "entity"
    }

    fn identity(&self) -> String {
        "entity, with an earlier note".to_string()
    }

    fn generate(&self, ctx: &GenContext<'_>) -> Result<Vec<EmittedFile>, GenError> {
        let mut files = EntityGenerator.generate(ctx)?;
        for f in &mut files {
            f.content = f
                .content
                .replacen(GENERATED_EDIT_NOTE, RETIRED_EDIT_NOTES[0], 1);
        }
        Ok(files)
    }
}

fn earlier_project(tag: &str) -> Scratch {
    let p = Scratch::project(tag, &shop_files());
    run(&RunOptions::new(p.path()), &[Box::new(Earlier)]).unwrap();
    assert!(p.read(EDITED).contains(RETIRED_EDIT_NOTES[0]));
    p
}

fn current() -> Vec<Box<dyn Generator>> {
    vec![Box::new(EntityGenerator)]
}

fn check(p: &Scratch) -> VerifyReport {
    let mut opts = RunOptions::new(p.path());
    opts.force = true;
    verify(&opts, &current()).unwrap()
}

#[test]
fn verify_fails_on_an_earlier_note_and_names_those_files_apart() {
    let p = earlier_project("note-verify");
    let r = check(&p);
    assert!(!r.in_sync());
    assert!(r.drifted.is_empty(), "{:?}", r.drifted);
    assert!(r.outdated_notes.contains(&EDITED.to_string()));

    // Any other difference is ordinary drift, whichever note the file carries.
    p.write(EDITED, &format!("{}// mine\n", p.read(EDITED)));
    let r = check(&p);
    assert_eq!(r.drifted, vec![EDITED.to_string()]);
    assert!(!r.outdated_notes.contains(&EDITED.to_string()));
}

#[test]
fn gen_rewrites_an_unedited_earlier_project_without_a_refusal() {
    let p = earlier_project("note-gen");
    run(&RunOptions::new(p.path()), &current()).unwrap();
    assert!(p.read(EDITED).contains(GENERATED_EDIT_NOTE));
    assert!(check(&p).in_sync());
}

#[test]
fn a_hand_edit_is_still_refused_and_kept_with_or_without_the_skip_key() {
    // The second round is a fresh clone: the committed hash manifest and no skip key.
    for (tag, clone) in [("note-edit", false), ("note-clone", true)] {
        let p = earlier_project(tag);
        if clone {
            std::fs::remove_file(
                p.path()
                    .join(".metaobjects/.gen-state")
                    .join(FINGERPRINT_FILE),
            )
            .unwrap();
        }
        let edited = format!("{}// mine\n", p.read(EDITED));
        p.write(EDITED, &edited);
        match run(&RunOptions::new(p.path()), &current()) {
            Err(RunError::Refused(r)) => assert_eq!(r.edited, vec![EDITED.to_string()]),
            other => panic!("expected a refusal, got {other:?}"),
        }
        assert_eq!(p.read(EDITED), edited);
    }
}
