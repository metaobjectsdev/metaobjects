//! Reading a project the way the other ports read it: find its collection, read its
//! config, gather its files (YAML and JSON, plus the opted-in libraries), and load them.

use std::collections::BTreeSet;
use std::path::Path;

use metaobjects::collection::{Collection, resolve_collection};
use metaobjects::dependencies::refuse_unowned_packages;
use metaobjects::errors::MetaError;
use metaobjects::loader::{LoadResult, Loader};
use metaobjects::naming::NamingRegistry;
use metaobjects::parser::TYPE_OBJECT;
use metaobjects::providers::{Provider, registry_with};
use metaobjects::reference::reference_nodes_of;
use metaobjects::registry::TypeRegistry;

/// A loaded project: the resolved collection and the model it loaded.
#[derive(Debug)]
pub struct LoadedProject {
    pub collection: Collection,
    pub result: LoadResult,
    /// The resolution keys of the top-level nodes this run loads and resolves and does not
    /// generate: the reference nodes (declared only in reference sources), and the objects a
    /// metadata dependency exports that `scope.include` does not name.
    pub reference_nodes: BTreeSet<String>,
    /// The vocabulary it was loaded with, sealed.
    pub registry: TypeRegistry,
}

/// Resolve and load the project that `start_dir` belongs to (or `explicit_dir`, when given).
/// Every load error (and every unreadable file) comes back together; the model is only
/// returned when there are none. A new node declared into a package a dependency owns is
/// refused after the loader's own errors (`ERR_DEPENDENCY_PACKAGE_NOT_OWNED`).
pub fn load_project(
    start_dir: &Path,
    explicit_dir: Option<&Path>,
    strict: bool,
) -> Result<LoadedProject, Vec<MetaError>> {
    load_project_with(start_dir, explicit_dir, strict, &[])
}

/// [`load_project`] with the project's own metamodel providers, composed after the built-in
/// ones.
pub fn load_project_with(
    start_dir: &Path,
    explicit_dir: Option<&Path>,
    strict: bool,
    providers: &[Provider],
) -> Result<LoadedProject, Vec<MetaError>> {
    let naming = NamingRegistry::builtin();
    let collection = resolve_collection(start_dir, explicit_dir, &naming).map_err(|e| vec![e])?;
    let (sources, mut read_errors) = collection.read_sources();
    let registry = registry_with(providers).map_err(|e| vec![e])?;
    let mut result = Loader::new(&registry)
        .naming(naming, collection.physical_naming.clone())
        .strict(strict)
        .load_sources(&sources);
    read_errors.append(&mut result.errors);
    if !read_errors.is_empty() {
        return Err(read_errors);
    }
    refuse_unowned_packages(
        &result.tree,
        result.root,
        &collection.imported_packages,
        &collection.imported_nodes,
    )
    .map_err(|e| vec![e])?;
    let mut reference_nodes =
        reference_nodes_of(&result.tree, result.root, &collection.reference_ids)
            .map_err(|e| vec![e])?;
    // ADR-0039 sanctioned own: the metadata root has no super chain, so its own children
    // are its top-level nodes.
    for &id in result.tree.own_children(result.root) {
        let key = result.tree.resolution_key(id);
        if result.tree.node(id).type_name == TYPE_OBJECT && !collection.in_scope(&key) {
            reference_nodes.insert(key);
        }
    }
    Ok(LoadedProject {
        collection,
        result,
        reference_nodes,
        registry,
    })
}
