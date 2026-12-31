//! What `cargo meta` says to a user who asks for a feature that Rust does not have (ADR-0078).
//! Every text is in `port-gaps.json`, which is written from the capability list.

use std::collections::BTreeMap;
use std::sync::LazyLock;

use metaobjects::{NodeId, Tree};
use serde::Deserialize;

use crate::project::LoadedProject;

#[derive(Deserialize)]
struct Texts {
    generators: BTreeMap<String, String>,
    commands: BTreeMap<String, String>,
    stops: BTreeMap<String, String>,
    words: Vec<Word>,
}

#[derive(Deserialize)]
struct Word {
    #[serde(rename = "match")]
    matches: Vec<Match>,
    message: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Match {
    #[serde(rename = "type")]
    type_name: String,
    sub_type: Option<String>,
    attr: Option<String>,
    value: Option<String>,
    without: Option<String>,
}

static TEXTS: LazyLock<Texts> = LazyLock::new(|| {
    serde_json::from_str(include_str!("port-gaps.json")).expect("port-gaps.json is generated")
});

/// The message about a generator only another language ships.
pub fn generator(name: &str) -> Option<&'static str> {
    TEXTS.generators.get(name).map(String::as_str)
}

/// The message about a command only another language's tool has.
pub fn command(name: &str) -> Option<&'static str> {
    TEXTS.commands.get(name).map(String::as_str)
}

/// The first message about one of `names`, else what `otherwise` says.
pub fn generator_or(names: &[&str], otherwise: impl FnOnce() -> String) -> String {
    names
        .iter()
        .find_map(|n| generator(n))
        .map_or_else(otherwise, str::to_string)
}

/// The error for a setting under which `generators` must not run.
pub(crate) fn stop(setting: &str, generators: &[&str]) -> String {
    format!(
        "{} Stopped: {}.",
        TEXTS.stops[setting],
        generators.join(", ")
    )
}

/// One warning for each feature the project's own model asks for and Rust does not have.
pub(crate) fn word_warnings(loaded: &LoadedProject) -> Vec<String> {
    let tree = &loaded.result.tree;
    let children = tree.children(loaded.result.root);
    let objects: Vec<NodeId> = children
        .iter()
        .copied()
        .filter(|&id| {
            tree.node(id).type_name == "object"
                && loaded.collection.in_scope(&tree.resolution_key(id))
        })
        .collect();
    let mut warnings = Vec::new();
    for word in &TEXTS.words {
        let mut users = objects
            .iter()
            .filter(|&&o| uses(tree, o, word))
            .map(|&o| tree.node(o).name.as_str());
        if let Some(first) = users.next() {
            let object = match users.count() {
                0 => first.to_string(),
                more => format!("{first} and {more} more"),
            };
            warnings.push(word.message.replace("{object}", &object));
        }
    }
    warnings
}

fn uses(tree: &Tree, object: NodeId, word: &Word) -> bool {
    tree.children(object)
        .iter()
        .any(|&child| word.matches.iter().any(|m| m.fits(tree, child)))
}

impl Match {
    fn fits(&self, tree: &Tree, id: NodeId) -> bool {
        let node = tree.node(id);
        let value = |name: &str| tree.attr(id, name);
        node.type_name == self.type_name
            && self.sub_type.as_ref().is_none_or(|s| *s == node.sub_type)
            && self.attr.as_ref().is_none_or(|a| {
                value(a).is_some_and(|v| {
                    self.value
                        .as_deref()
                        .is_none_or(|want| v.as_str() == Some(want))
                })
            })
            && self.without.as_ref().is_none_or(|a| value(a).is_none())
    }
}
