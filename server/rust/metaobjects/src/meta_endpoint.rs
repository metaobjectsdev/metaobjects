//! The running application's metadata routes, framework-free: `GET /_meta` (the effective
//! canonical model) and `GET /_meta/docs` (the docs view the explorer reads), as
//! `docs/features/metadata-api.md` specifies them. The same symbols as TypeScript's
//! `@metaobjectsdev/runtime-ts` and Java's `MetaEndpoint`.
//!
//! Both routes are opt-in: nothing here mounts anything. The host mounts them on its own web
//! framework, behind the guard the rest of its API uses, so this crate takes no web dependency.
//! With axum, for example:
//!
//! ```text
//! // root: the model this app loaded. Built once: the model does not change after load.
//! let docs = Arc::new(meta_endpoint::docs(&tree, root, None));
//! let route = format!("/api{}", meta_endpoint::META_DOCS_ROUTE_PATH);
//! app.route(&route, get(move |headers: HeaderMap| async move {
//!     let tag = headers.get(IF_NONE_MATCH).and_then(|v| v.to_str().ok());
//!     let common = [(ETAG, docs.etag.clone()), (CACHE_CONTROL, "no-cache".into())];
//!     if docs.matches(tag) {
//!         (StatusCode::NOT_MODIFIED, common).into_response()
//!     } else {
//!         (common, [(CONTENT_TYPE, "application/json")], docs.body.clone()).into_response()
//!     }
//! }));
//! ```

use serde_json::Value;

use crate::docs_view;
use crate::node::{NodeId, Tree};
use crate::serializer::canonical_serialize_effective;

/// Where the model is served, under the application's API prefix.
pub const META_ROUTE_PATH: &str = "/_meta";
/// Where the docs view is served, beside the model.
pub const META_DOCS_ROUTE_PATH: &str = "/_meta/docs";

/// The `/_meta` body: the model as the effective canonical serializer writes it.
pub fn meta_json(tree: &Tree, root: NodeId) -> String {
    canonical_serialize_effective(tree, root)
}

/// The `/_meta/docs` body: the docs view of the loaded model, with the routes the application
/// mounts when it names them (`[{ node, method, path }]`, `node` a resolution key). It carries no
/// requirement ledger and no generated files: those are build facts, which the docs-site
/// generator reads.
pub fn meta_docs_json(tree: &Tree, root: NodeId, routes: Option<&Value>) -> String {
    docs_view::serialize(&docs_view::build(tree, root, None, None, routes))
}

/// The docs view body, built once, with its ETag.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Docs {
    pub body: String,
    pub etag: String,
}

impl Docs {
    /// Whether a request's `If-None-Match` names this body, so the answer is a 304.
    pub fn matches(&self, if_none_match: Option<&str>) -> bool {
        etag_matches(if_none_match, &self.etag)
    }
}

/// The docs view of the loaded model and its ETag ([`meta_docs_json`]).
pub fn docs(tree: &Tree, root: NodeId, routes: Option<&Value>) -> Docs {
    let body = meta_docs_json(tree, root, routes);
    let etag = meta_docs_etag(&body);
    Docs { body, etag }
}

/// A strong ETag for a docs view body: its length and the 32-bit FNV-1a hash of its UTF-16 code
/// units, quoted, the value TypeScript's mount sends. A client compares it and never parses it.
pub fn meta_docs_etag(body: &str) -> String {
    let mut h: u32 = 0x811c_9dc5;
    let mut units: usize = 0;
    for c in body.encode_utf16() {
        h ^= u32::from(c);
        h = h.wrapping_mul(0x0100_0193);
        units += 1;
    }
    format!("\"{units:x}-{h:08x}\"")
}

/// Whether an `If-None-Match` header value names `etag` (or is `*`).
pub fn etag_matches(if_none_match: Option<&str>, etag: &str) -> bool {
    if_none_match.is_some_and(|v| {
        v.split(',').any(|t| {
            let t = t.trim();
            let t = t.strip_prefix("W/").unwrap_or(t);
            t == "*" || t == etag
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_etag_counts_utf16_units() {
        // metaDocsEtag("é😀") in TypeScript: three UTF-16 units.
        assert_eq!(meta_docs_etag("é\u{1F600}"), "\"3-44cc4da1\"");
    }

    #[test]
    fn if_none_match_lists_weak_tags_and_the_wildcard() {
        let tag = "\"3-44cc4da1\"";
        assert!(etag_matches(Some("\"x\", W/\"3-44cc4da1\""), tag));
        assert!(etag_matches(Some("*"), tag));
        assert!(!etag_matches(Some("\"x\""), tag));
        assert!(!etag_matches(None, tag));
        assert!(!etag_matches(Some(""), tag));
    }
}
